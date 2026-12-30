import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { store, storeMode } from '../store.js';
import { parseGitHubUrl, fetchRepoFiles } from '../utils/github.js';
import { bm25Search, embeddingSearch } from '../utils/retrieval.js';
import { hasGemini, embedText, generateAnswer, generateArchitectureSummary, extractiveAnswer, snippet } from '../services/ai.js';
import { loadDemoFiles, indexFiles, detectArchitecture } from '../services/indexer.js';

const router = Router();
const JWT_SECRET = () => process.env.JWT_SECRET || 'dev-only-secret-change-me';

function sign(user) {
  return jwt.sign({ sub: user._id, email: user.email, name: user.name }, JWT_SECRET(), { expiresIn: '7d' });
}
function publicUser(u) { return { id: u._id, name: u.name, email: u.email }; }

export function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Authentication required' });
  try {
    req.user = jwt.verify(token, JWT_SECRET());
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

router.get('/health', (req, res) => res.json({
  status: 'ok', service: 'RepoMind AI API', store: storeMode(),
  aiMode: hasGemini() ? 'gemini' : 'demo-local',
  retrievalMode: hasGemini() ? 'embeddings' : 'local-bm25',
}));

// ---------- Auth ----------
router.post('/auth/register', async (req, res, next) => {
  try {
    const { name, email, password } = req.body || {};
    if (!name?.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email || '') || (password || '').length < 6) {
      return res.status(400).json({ error: 'Name, a valid email and a password of 6+ characters are required' });
    }
    const normalised = email.toLowerCase();
    if (await store.userByEmail(normalised)) return res.status(409).json({ error: 'Email already registered' });
    const user = await store.createUser({ name: name.trim(), email: normalised, passwordHash: await bcrypt.hash(password, 10) });
    res.status(201).json({ token: sign(user), user: publicUser(user) });
  } catch (err) { next(err); }
});

router.post('/auth/login', async (req, res, next) => {
  try {
    const { email, password } = req.body || {};
    const user = await store.userByEmail((email || '').toLowerCase());
    if (!user || !(await bcrypt.compare(password || '', user.passwordHash))) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }
    res.json({ token: sign(user), user: publicUser(user) });
  } catch (err) { next(err); }
});

// One-click demo: creates/reuses the demo account and indexes the bundled
// sample repo instantly — no GitHub, no API key, no setup.
router.post('/auth/demo', async (req, res, next) => {
  try {
    let user = await store.userByEmail('demo@repomind.ai');
    if (!user) {
      user = await store.createUser({ name: 'Demo Developer', email: 'demo@repomind.ai', passwordHash: await bcrypt.hash('demo-password-not-used', 10) });
    }
    const repos = await store.reposByOwner(user._id);
    let demoRepo = repos.find((r) => r.isDemo && r.status === 'ready');
    if (!demoRepo) demoRepo = await createDemoRepo(user._id);
    res.json({ token: sign(user), user: publicUser(user), demoRepoId: demoRepo._id });
  } catch (err) { next(err); }
});

router.get('/me', requireAuth, async (req, res) => {
  const user = await store.userById(req.user.sub);
  if (!user) return res.status(404).json({ error: 'User not found' });
  res.json({ user: publicUser(user) });
});

// ---------- Repos ----------
async function createDemoRepo(ownerId) {
  const files = await loadDemoFiles();
  const repo = await store.createRepo({
    ownerId, name: 'ShopLite (Demo)', fullName: 'demo/shoplite', url: '',
    description: 'Bundled sample MERN store — indexed instantly for the live demo.',
    status: 'indexing', isDemo: true, files: files.map((f) => f.path),
  });
  const { stats } = await indexFiles(repo._id, files);
  return store.updateRepo(repo._id, { status: 'ready', stats, architecture: detectArchitecture(files) });
}

function publicRepo(r) {
  return {
    id: r._id, name: r.name, fullName: r.fullName, url: r.url, description: r.description,
    status: r.status, error: r.error || null, isDemo: Boolean(r.isDemo),
    stats: r.stats || null, files: r.files || [], createdAt: r.createdAt,
  };
}

router.get('/repos', requireAuth, async (req, res) => {
  const repos = await store.reposByOwner(req.user.sub);
  res.json({ repos: repos.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).map(publicRepo) });
});

router.post('/repos/demo', requireAuth, async (req, res, next) => {
  try {
    const repos = await store.reposByOwner(req.user.sub);
    const existing = repos.find((r) => r.isDemo && r.status === 'ready');
    const repo = existing || await createDemoRepo(req.user.sub);
    res.status(201).json({ repo: publicRepo(repo) });
  } catch (err) { next(err); }
});

router.post('/repos', requireAuth, async (req, res, next) => {
  try {
    const parsed = parseGitHubUrl(req.body?.url || '');
    if (!parsed) return res.status(400).json({ error: 'Enter a valid public GitHub repository URL, e.g. https://github.com/owner/repo' });
    const repo = await store.createRepo({
      ownerId: req.user.sub, name: parsed.repo, fullName: `${parsed.owner}/${parsed.repo}`,
      url: `https://github.com/${parsed.owner}/${parsed.repo}`,
      description: '', status: 'pending', isDemo: false, files: [],
    });
    // Async in-process indexing job; poll /status. A queue worker can
    // replace this call without changing the API (see README).
    indexGitHubRepo(repo._id, parsed).catch(() => {});
    res.status(202).json({ repo: publicRepo(repo) });
  } catch (err) { next(err); }
});

async function indexGitHubRepo(repoId, { owner, repo: repoName }) {
  try {
    await store.updateRepo(repoId, { status: 'indexing' });
    const { meta, files } = await fetchRepoFiles(owner, repoName, {
      maxFiles: Number(process.env.MAX_FILES || 120),
      maxSize: Number(process.env.MAX_FILE_SIZE || 100_000),
    });
    if (!files.length) throw new Error('No indexable code files found in this repository.');
    const { stats } = await indexFiles(repoId, files);
    await store.updateRepo(repoId, {
      status: 'ready', description: meta.description, files: files.map((f) => f.path),
      stats, architecture: detectArchitecture(files),
    });
  } catch (err) {
    await store.updateRepo(repoId, { status: 'failed', error: err.message });
  }
}

async function ownedRepo(req, res) {
  const repo = await store.repoById(req.params.id);
  if (!repo || repo.ownerId !== req.user.sub) {
    res.status(404).json({ error: 'Repository not found' });
    return null;
  }
  return repo;
}

router.get('/repos/:id', requireAuth, async (req, res) => {
  const repo = await ownedRepo(req, res);
  if (repo) res.json({ repo: publicRepo(repo) });
});

router.get('/repos/:id/status', requireAuth, async (req, res) => {
  const repo = await ownedRepo(req, res);
  if (repo) res.json({ id: repo._id, status: repo.status, error: repo.error || null, stats: repo.stats || null });
});

router.delete('/repos/:id', requireAuth, async (req, res) => {
  const repo = await ownedRepo(req, res);
  if (!repo) return;
  await store.deleteRepo(repo._id);
  res.status(204).end();
});

router.get('/repos/:id/architecture', requireAuth, async (req, res, next) => {
  try {
    const repo = await ownedRepo(req, res);
    if (!repo) return;
    if (repo.status !== 'ready') return res.status(409).json({ error: `Repository is ${repo.status}` });
    const architecture = repo.architecture || {};
    let summary = architecture.summary || '';
    let mode = 'heuristic';
    if (hasGemini()) {
      try {
        const chunks = await store.chunksByRepo(repo._id);
        const samples = bm25Search(chunks, 'entry point routes models architecture main app server', 5).map((r) => r.chunk);
        summary = await generateArchitectureSummary(architecture, samples, repo.fullName) || summary;
        mode = 'gemini';
      } catch { /* keep heuristic summary */ }
    }
    res.json({ architecture: { ...architecture, summary }, mode });
  } catch (err) { next(err); }
});

// ---------- Chat (RAG) ----------
router.get('/repos/:id/messages', requireAuth, async (req, res) => {
  const repo = await ownedRepo(req, res);
  if (!repo) return;
  const messages = await store.messagesByRepo(repo._id);
  res.json({ messages: messages.map((m) => ({ id: m._id, role: m.role, content: m.content, citations: m.citations || [], mode: m.mode, createdAt: m.createdAt })) });
});

router.post('/repos/:id/chat', requireAuth, async (req, res, next) => {
  try {
    const repo = await ownedRepo(req, res);
    if (!repo) return;
    const question = (req.body?.question || '').trim();
    if (!question || question.length > 1000) return res.status(400).json({ error: 'Ask a question of up to 1000 characters' });
    if (repo.status !== 'ready') return res.status(409).json({ error: `Repository is still ${repo.status}. Wait for indexing to finish.` });

    const chunks = await store.chunksByRepo(repo._id);
    let results;
    let retrievalMode = 'local-bm25';
    if (hasGemini() && chunks.some((c) => c.embedding?.length)) {
      try {
        const vector = await embedText(question);
        results = embeddingSearch(chunks, vector, 6);
        retrievalMode = 'embeddings';
      } catch { results = bm25Search(chunks, question, 6); }
    } else {
      results = bm25Search(chunks, question, 6);
    }

    let answer;
    let answerMode = 'demo-extractive';
    if (hasGemini() && results.length) {
      try {
        answer = await generateAnswer(question, results, repo.fullName);
        answerMode = 'gemini';
      } catch {
        answer = extractiveAnswer(question, results, repo.fullName);
      }
    } else {
      answer = extractiveAnswer(question, results, repo.fullName);
    }

    const citations = results.map(({ chunk, score }) => ({
      path: chunk.path, startLine: chunk.startLine, endLine: chunk.endLine,
      language: chunk.language, score: Number(score.toFixed(3)), snippet: snippet(chunk.text, 16),
    }));

    await store.addMessage({ repoId: repo._id, ownerId: req.user.sub, role: 'user', content: question, citations: [], mode: retrievalMode });
    const saved = await store.addMessage({ repoId: repo._id, ownerId: req.user.sub, role: 'assistant', content: answer, citations, mode: answerMode });

    res.json({
      answer, citations, retrievalMode, answerMode,
      messageId: saved._id,
      suggestedQuestions: suggestedQuestions(repo),
    });
  } catch (err) { next(err); }
});

function suggestedQuestions(repo) {
  if (repo.isDemo) {
    return [
      'Where is auth handled?',
      'Explain the architecture of this project',
      'How do I add a new API route?',
      'How are products stored in the database?',
      'How does the React frontend call the API?',
    ];
  }
  return [
    'Explain the architecture of this project',
    'Where is the entry point and how does the app start?',
    'Where is auth handled?',
    'What are the main API routes?',
    'How is data stored and modelled?',
  ];
}

router.get('/repos/:id/suggestions', requireAuth, async (req, res) => {
  const repo = await ownedRepo(req, res);
  if (repo) res.json({ suggestedQuestions: suggestedQuestions(repo) });
});

export default router;
