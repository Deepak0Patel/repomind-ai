import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { api, tokenStore, Architecture, Citation, Message, Repo, User } from './api';

/* ---------- Auth context (simple state + localStorage token) ---------- */
function useAuth() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(Boolean(tokenStore.get()));
  useEffect(() => {
    if (!tokenStore.get()) return;
    api.me().then((d) => setUser(d.user)).catch(() => tokenStore.clear()).finally(() => setLoading(false));
  }, []);
  const signIn = (token: string, u: User) => { tokenStore.set(token); setUser(u); };
  const signOut = () => { tokenStore.clear(); setUser(null); };
  return { user, loading, signIn, signOut };
}
type Auth = ReturnType<typeof useAuth>;

export default function App() {
  const auth = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <>
      <header className="topbar">
        <Link to="/" className="brand" aria-label="RepoMind AI home">🧠 RepoMind <span>AI</span></Link>
        <button className="menu-btn" aria-label={menuOpen ? 'Close menu' : 'Open menu'} aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>{menuOpen ? '✕' : '☰'}</button>
        <nav aria-label="Main" className={menuOpen ? 'open' : ''} onClick={() => setMenuOpen(false)}>
          {auth.user ? (
            <>
              <Link to="/dashboard">My repos</Link>
              <span className="muted">{auth.user.name}</span>
              <button className="btn ghost" onClick={auth.signOut}>Sign out</button>
            </>
          ) : (
            <>
              <Link to="/login">Sign in</Link>
              <Link to="/register" className="btn primary small">Get started</Link>
            </>
          )}
        </nav>
      </header>
      <Routes>
        <Route path="/" element={<Landing auth={auth} />} />
        <Route path="/login" element={<AuthPage auth={auth} mode="login" />} />
        <Route path="/register" element={<AuthPage auth={auth} mode="register" />} />
        <Route path="/dashboard" element={auth.loading ? <p className="page muted">Loading…</p> : auth.user ? <Dashboard /> : <Navigate to="/login" />} />
        <Route path="/repos/:id" element={auth.loading ? <p className="page muted">Loading…</p> : auth.user ? <Workspace /> : <Navigate to="/login" />} />
        <Route path="*" element={<Navigate to="/" />} />
      </Routes>
      <footer className="footer">
        RepoMind AI — built by Deepak Patel · MERN + RAG (Gemini embeddings / local BM25) · Answers cite real files, never invented ones.
      </footer>
    </>
  );
}

/* ---------- Landing ---------- */
function Landing({ auth }: { auth: Auth }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const tryDemo = async () => {
    setBusy(true); setError('');
    try {
      const data = await api.demo();
      auth.signIn(data.token, data.user);
      navigate(`/repos/${data.demoRepoId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Demo failed — is the API running?');
    } finally { setBusy(false); }
  };
  return (
    <main className="page">
      <section className="hero">
        <p className="eyebrow">For developers joining a new codebase</p>
        <h1>Chat with any GitHub codebase.</h1>
        <p className="lede">
          Paste a public repo URL. RepoMind indexes the code, then answers questions like
          “Where is auth handled?” and “How do I add a new API route?” — with citations to the
          exact files and lines, so you can verify every answer.
        </p>
        <div className="cta-row">
          <button className="btn primary large" onClick={tryDemo} disabled={busy}>
            {busy ? 'Preparing demo…' : '▶ Try the live demo — no sign-up'}
          </button>
          <Link to="/register" className="btn ghost large">Index your own repo</Link>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="hero-card" aria-hidden="true">
          <p className="q">You: Where is auth handled?</p>
          <p className="a">
            JWT verification lives in <code>src/middleware/auth.js:8-22</code> (<code>requireAuth</code>),
            tokens are issued in <code>src/routes/auth.js:10-12</code> after bcrypt password checks,
            and protected routes opt in per-route, e.g. <code>src/routes/products.js:32</code>.
          </p>
        </div>
      </section>

      <section className="grid3" aria-label="How it works">
        <article className="card"><h2>1 · Index</h2><p>RepoMind fetches the repo tree from GitHub, filters binaries/lockfiles/vendored code, and splits source files into overlapping chunks that keep exact line ranges.</p></article>
        <article className="card"><h2>2 · Retrieve (RAG)</h2><p>Chunks are embedded with Gemini when an API key is configured; otherwise a local BM25 engine with code-aware tokenisation ranks them. The mode is always labelled.</p></article>
        <article className="card"><h2>3 · Answer with citations</h2><p>The top chunks become grounded context. Answers cite <code>path:start-end</code> and you can open the exact snippet — no hallucinated file names.</p></article>
      </section>

      <section className="card wide" aria-label="Features and architecture">
        <h2>Built like a real product</h2>
        <ul className="features">
          <li>🔐 JWT auth, per-user repos, rate limiting, SSRF-safe GitHub-only ingestion</li>
          <li>🧩 Chunking with line-accurate citations · embeddings + cosine similarity, BM25 fallback</li>
          <li>🏗️ Architecture summary: detected stack, entry points, routes, models, components</li>
          <li>📂 File tree, language stats, chat history per repo, suggested questions</li>
          <li>🚀 Deploy-ready: Vercel frontend · Render API · MongoDB Atlas · Gemini</li>
          <li>🎓 Helps new joiners, freelancers inheriting client code, and students reading open source</li>
        </ul>
        <pre className="arch" aria-label="Architecture diagram">{`React (Vercel) ──► Express API (Render) ──► GitHub REST API
                       │        │
                       │        ├─► Chunking ─► Gemini embeddings ─┐
                       │        └─► BM25 fallback retrieval        │
                       ├─► MongoDB Atlas (users, repos, chunks)    ▼
                       └─► Chat: retrieve top-k ─► Gemini / extractive answer + citations`}</pre>
      </section>
    </main>
  );
}

/* ---------- Auth pages ---------- */
function AuthPage({ auth, mode }: { auth: Auth; mode: 'login' | 'register' }) {
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError('');
    try {
      const data = mode === 'register' ? await api.register(name, email, password) : await api.login(email, password);
      auth.signIn(data.token, data.user);
      navigate('/dashboard');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally { setBusy(false); }
  };
  const demo = async () => {
    setBusy(true);
    try {
      const data = await api.demo();
      auth.signIn(data.token, data.user);
      navigate(`/repos/${data.demoRepoId}`);
    } catch (err) { setError(err instanceof Error ? err.message : 'Demo failed'); }
    finally { setBusy(false); }
  };

  return (
    <main className="page narrow">
      <h1>{mode === 'register' ? 'Create your account' : 'Welcome back'}</h1>
      <form onSubmit={submit} className="form card">
        {mode === 'register' && (
          <label>Full name<input value={name} onChange={(e) => setName(e.target.value)} required autoComplete="name" /></label>
        )}
        <label>Email<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" /></label>
        <label>Password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={6} autoComplete={mode === 'register' ? 'new-password' : 'current-password'} /></label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="btn primary" disabled={busy}>{busy ? 'Please wait…' : mode === 'register' ? 'Create account' : 'Sign in'}</button>
        <button type="button" className="btn ghost" onClick={demo} disabled={busy}>▶ One-click demo instead</button>
      </form>
      <p className="muted center">
        {mode === 'register' ? <>Already have an account? <Link to="/login">Sign in</Link></> : <>New here? <Link to="/register">Create an account</Link></>}
      </p>
    </main>
  );
}

/* ---------- Dashboard ---------- */
function Dashboard() {
  const [repos, setRepos] = useState<Repo[]>([]);
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();

  const load = useCallback(async () => {
    try { setRepos((await api.listRepos()).repos); } catch (err) { setError(err instanceof Error ? err.message : 'Failed to load repos'); }
  }, []);
  useEffect(() => { load(); }, [load]);
  // Poll while anything is indexing.
  useEffect(() => {
    if (!repos.some((r) => r.status === 'pending' || r.status === 'indexing')) return;
    const t = setInterval(load, 2500);
    return () => clearInterval(t);
  }, [repos, load]);

  const add = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError('');
    try {
      const { repo } = await api.addRepo(url.trim());
      setUrl('');
      navigate(`/repos/${repo.id}`);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not add repo'); }
    finally { setBusy(false); }
  };
  const addDemo = async () => {
    setBusy(true);
    try { navigate(`/repos/${(await api.addDemoRepo()).repo.id}`); }
    catch (err) { setError(err instanceof Error ? err.message : 'Demo failed'); }
    finally { setBusy(false); }
  };
  const remove = async (id: string) => { await api.deleteRepo(id); load(); };

  return (
    <main className="page">
      <h1>Your indexed repos</h1>
      <form onSubmit={add} className="card add-repo">
        <label htmlFor="repo-url">Public GitHub repository URL</label>
        <div className="row">
          <input id="repo-url" placeholder="https://github.com/owner/repo" value={url} onChange={(e) => setUrl(e.target.value)} required />
          <button className="btn primary" disabled={busy}>{busy ? 'Starting…' : 'Index repo'}</button>
          <button type="button" className="btn ghost" onClick={addDemo} disabled={busy}>Load demo repo</button>
        </div>
        <p className="muted small">Up to 120 source files, 100 KB each. Binaries, lockfiles and vendored code are skipped.</p>
        {error && <p className="error" role="alert">{error}</p>}
      </form>

      {repos.length === 0 ? (
        <p className="muted">No repos yet — index one above or load the demo.</p>
      ) : (
        <div className="repo-grid">
          {repos.map((r) => (
            <article key={r.id} className="card repo-card">
              <div className="row between">
                <h2>{r.fullName}</h2>
                <span className={`badge ${r.status}`}>{r.status}</span>
              </div>
              <p className="muted">{r.description || 'No description'}</p>
              {r.stats && <p className="small">{r.stats.fileCount} files · {r.stats.chunkCount} chunks · {r.stats.totalLines.toLocaleString()} lines · {r.stats.retrievalMode}</p>}
              {r.error && <p className="error small">{r.error}</p>}
              <div className="row">
                <Link className="btn primary small" to={`/repos/${r.id}`}>Open workspace</Link>
                <button className="btn ghost small" onClick={() => remove(r.id)}>Delete</button>
              </div>
            </article>
          ))}
        </div>
      )}
    </main>
  );
}

/* ---------- Repo workspace ---------- */
function Workspace() {
  const { id = '' } = useParams();
  const [repo, setRepo] = useState<Repo | null>(null);
  const [arch, setArch] = useState<Architecture | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState('');
  const snippetRef = useRef<HTMLDivElement>(null);
  const [activeCitation, setActiveCitation] = useState<Citation | null>(null);
  const [modeLabel, setModeLabel] = useState('');
  const [showFiles, setShowFiles] = useState(false);
  const chatEndRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const { repo: r } = await api.getRepo(id);
      setRepo(r);
      if (r.status === 'ready') {
        const [a, m, s] = await Promise.all([api.architecture(id), api.messages(id), api.suggestions(id)]);
        setArch(a.architecture); setMessages(m.messages); setSuggestions(s.suggestedQuestions);
      }
    } catch (err) { setError(err instanceof Error ? err.message : 'Failed to load repo'); }
  }, [id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!repo || repo.status === 'ready' || repo.status === 'failed') return;
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
  }, [repo, load]);
  useEffect(() => { chatEndRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages, asking]);

  const ask = async (q: string) => {
    const text = q.trim();
    if (!text || asking) return;
    setAsking(true); setError(''); setQuestion('');
    setMessages((prev) => [...prev, { id: `tmp-${Date.now()}`, role: 'user', content: text, citations: [], createdAt: new Date().toISOString() }]);
    try {
      const data = await api.chat(id, text);
      setModeLabel(`${data.retrievalMode} retrieval · ${data.answerMode} answer`);
      // Typing effect: reveal the answer progressively.
      const full = data.answer;
      const msgId = `tmp-a-${Date.now()}`;
      setMessages((prev) => [...prev, { id: msgId, role: 'assistant', content: '', citations: data.citations, createdAt: new Date().toISOString() }]);
      const step = Math.max(4, Math.floor(full.length / 60));
      for (let i = step; i <= full.length; i += step) {
        const slice = full.slice(0, i);
        setMessages((prev) => prev.map((m) => (m.id === msgId ? { ...m, content: slice } : m)));
        await new Promise((r) => setTimeout(r, 12));
      }
      setMessages((prev) => prev.map((m) => (m.id === msgId ? { ...m, content: full } : m)));
      if (data.suggestedQuestions?.length) setSuggestions(data.suggestedQuestions);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Chat failed');
    } finally { setAsking(false); }
  };

  if (!repo) return <main className="page"><p className="muted">{error || 'Loading workspace…'}</p></main>;

  return (
    <main className="page workspace">
      <div className="row between wrap">
        <div>
          <h1>{repo.fullName}</h1>
          <p className="muted">{repo.description}</p>
        </div>
        <span className={`badge ${repo.status}`}>{repo.status}</span>
      </div>
      {repo.status !== 'ready' && (
        <div className="card" role="status">
          {repo.status === 'failed'
            ? <p className="error">Indexing failed: {repo.error}</p>
            : <p>⏳ Indexing this repository — fetching files, chunking code{repo.stats ? '' : ''}… this page refreshes automatically.</p>}
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}

      {repo.stats && (
        <section className="stats" aria-label="Repository statistics">
          <div className="stat"><strong>{repo.stats.fileCount}</strong><span>files</span></div>
          <div className="stat"><strong>{repo.stats.chunkCount}</strong><span>chunks</span></div>
          <div className="stat"><strong>{repo.stats.totalLines.toLocaleString()}</strong><span>lines</span></div>
          <div className="stat"><strong>{Object.keys(repo.stats.languages).length}</strong><span>file types</span></div>
          <div className="stat"><strong>{repo.stats.retrievalMode}</strong><span>retrieval</span></div>
        </section>
      )}

      <div className="workspace-grid">
        <aside className={`card sidebar ${showFiles ? 'open' : ''}`} aria-label="File tree and architecture">
          <button className="btn ghost sidebar-toggle" aria-expanded={showFiles} onClick={() => setShowFiles(!showFiles)}>{showFiles ? 'Hide files & architecture' : '📂 Files & architecture'}</button>
          <div className="sidebar-body">
          <h2>Files</h2>
          <ul className="file-tree">
            {repo.files.map((f) => <li key={f}><code>{f}</code></li>)}
          </ul>
          {arch && (
            <>
              <h2>Architecture</h2>
              {arch.stack.length > 0 && <p>{arch.stack.map((s) => <span key={s} className="chip">{s}</span>)}</p>}
              <p className="small">{arch.summary}</p>
              {arch.entryPoints.length > 0 && <p className="small muted">Entry: {arch.entryPoints.join(', ')}</p>}
            </>
          )}
          {activeCitation && (
            <div className="snippet" aria-label="Cited code snippet" ref={snippetRef}>
              <div className="row between">
                <code>{activeCitation.path}:{activeCitation.startLine}-{activeCitation.endLine}</code>
                <button className="btn ghost small" onClick={() => setActiveCitation(null)}>Close</button>
              </div>
              <pre>{activeCitation.snippet}</pre>
            </div>
          )}
          </div>
        </aside>

        <section className="card chat" aria-label="Chat with this codebase">
          <div className="row between">
            <h2>Chat with this codebase</h2>
            {modeLabel && <span className="muted small">{modeLabel}</span>}
          </div>
          <div className="suggestions" aria-label="Suggested questions">
            {suggestions.map((s) => (
              <button key={s} className="chip-btn" onClick={() => ask(s)} disabled={asking || repo.status !== 'ready'}>{s}</button>
            ))}
          </div>
          <div className="messages" aria-live="polite">
            {messages.length === 0 && <p className="muted">Ask about architecture, auth, routes, models — answers cite the exact files.</p>}
            {messages.map((m) => (
              <article key={m.id} className={`msg ${m.role}`}>
                <header>{m.role === 'user' ? 'You' : '🧠 RepoMind'}</header>
                <Markdownish text={m.content} />
                {m.citations.length > 0 && (
                  <div className="citations">
                    <span className="muted small">Sources:</span>
                    {m.citations.map((c, i) => (
                      <button key={i} className="cite" onClick={() => { setActiveCitation(c); setTimeout(() => snippetRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50); setShowFiles(true); }} title={`Relevance ${c.score}`}>
                        {c.path}:{c.startLine}-{c.endLine}
                      </button>
                    ))}
                  </div>
                )}
              </article>
            ))}
            {asking && <p className="muted">Retrieving relevant code…</p>}
            <div ref={chatEndRef} />
          </div>
          <form className="row" onSubmit={(e) => { e.preventDefault(); ask(question); }}>
            <label className="sr-only" htmlFor="chat-q">Ask a question about this codebase</label>
            <input id="chat-q" value={question} onChange={(e) => setQuestion(e.target.value)}
              placeholder="Where is auth handled?" disabled={repo.status !== 'ready'} />
            <button className="btn primary" disabled={asking || repo.status !== 'ready' || !question.trim()}>Ask</button>
          </form>
        </section>
      </div>
    </main>
  );
}

/* Minimal markdown-ish renderer: headings, bold, inline code, bullets, code fences. */
function Markdownish({ text }: { text: string }) {
  const blocks = text.split(/```(\w*)\n([\s\S]*?)(?:```|$)/g);
  return (
    <div className="md">
      {blocks.map((block, i) => {
        if (i % 3 === 2) return <pre key={i} className="codeblock">{block}</pre>;
        if (i % 3 === 1) return null;
        return block.split('\n').map((line, j) => {
          const key = `${i}-${j}`;
          if (!line.trim()) return null;
          if (line.startsWith('### ')) return <h4 key={key}>{inline(line.slice(4))}</h4>;
          if (line.startsWith('## ')) return <h3 key={key}>{inline(line.slice(3))}</h3>;
          if (/^[-*] /.test(line)) return <li key={key}>{inline(line.slice(2))}</li>;
          if (/^\d+\. /.test(line)) return <li key={key}>{inline(line.replace(/^\d+\. /, ''))}</li>;
          return <p key={key}>{inline(line)}</p>;
        });
      })}
    </div>
  );
}
function inline(text: string) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((p, i) => {
    if (p.startsWith('**') && p.endsWith('**')) return <strong key={i}>{p.slice(2, -2)}</strong>;
    if (p.startsWith('`') && p.endsWith('`')) return <code key={i}>{p.slice(1, -1)}</code>;
    return <span key={i}>{p}</span>;
  });
}
