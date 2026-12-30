import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chunkFile } from '../utils/chunker.js';
import { embedChunks, hasGemini } from './ai.js';
import { store } from '../store.js';

const DEMO_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../fixtures/demo-repo');

export async function loadDemoFiles() {
  const files = [];
  async function walk(dir, prefix = '') {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(path.join(dir, entry.name), rel);
      else files.push({ path: rel, content: await readFile(path.join(dir, entry.name), 'utf8') });
    }
  }
  await walk(DEMO_DIR);
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

export function computeStats(files, chunks) {
  const languages = {};
  for (const f of files) {
    const ext = f.path.split('.').pop()?.toLowerCase() || 'other';
    languages[ext] = (languages[ext] || 0) + 1;
  }
  return {
    fileCount: files.length,
    chunkCount: chunks.length,
    totalLines: files.reduce((s, f) => s + f.content.split('\n').length, 0),
    languages,
    retrievalMode: hasGemini() ? 'embeddings' : 'local-bm25',
  };
}

/**
 * Index a set of files for a repo: chunk -> (embed if key) -> persist.
 * Runs in-process today; the function boundary is where a queue worker
 * (BullMQ/Redis) would slot in for scale — see README scaling notes.
 */
export async function indexFiles(repoId, files) {
  const chunks = files.flatMap((f) => chunkFile(f.path, f.content));
  if (hasGemini()) await embedChunks(chunks);
  await store.addChunks(chunks.map((c) => ({ repoId, ...c })));
  return { chunks, stats: computeStats(files, chunks) };
}

const STACK_HINTS = [
  ['react', 'React'], ['next', 'Next.js'], ['vue', 'Vue'], ['@angular/core', 'Angular'],
  ['express', 'Express'], ['@nestjs/core', 'NestJS'], ['fastify', 'Fastify'],
  ['mongoose', 'MongoDB/Mongoose'], ['prisma', 'Prisma'], ['pg', 'PostgreSQL'],
  ['mysql2', 'MySQL'], ['redis', 'Redis'], ['socket.io', 'Socket.io'],
  ['jsonwebtoken', 'JWT auth'], ['tailwindcss', 'Tailwind CSS'], ['typescript', 'TypeScript'],
  ['vite', 'Vite'], ['jest', 'Jest'], ['vitest', 'Vitest'],
];

export function detectArchitecture(files) {
  const paths = files.map((f) => f.path);
  const stack = new Set();
  const pkg = files.find((f) => f.path === 'package.json' || f.path.endsWith('/package.json'));
  if (pkg) {
    try {
      const parsed = JSON.parse(pkg.content);
      const deps = { ...parsed.dependencies, ...parsed.devDependencies };
      for (const [dep, label] of STACK_HINTS) if (deps[dep]) stack.add(label);
      if (parsed.scripts) stack.add('Node.js');
    } catch { /* ignore malformed package.json */ }
  }
  if (paths.some((p) => p.endsWith('.py'))) stack.add('Python');
  if (paths.some((p) => /requirements\.txt|pyproject\.toml/.test(p))) stack.add('Python');
  if (paths.some((p) => p === 'Dockerfile')) stack.add('Docker');

  const topFolders = {};
  for (const p of paths) {
    const top = p.includes('/') ? p.split('/')[0] : '(root)';
    topFolders[top] = (topFolders[top] || 0) + 1;
  }
  const entryPoints = paths.filter((p) => /(^|\/)(index|main|app|server)\.(js|jsx|ts|tsx|py)$/.test(p)).slice(0, 8);
  const routeFiles = paths.filter((p) => /(routes?|controllers?|api)\//i.test(p) && /\.(js|ts|py)$/.test(p)).slice(0, 12);
  const modelFiles = paths.filter((p) => /(models?|schemas?|entities)\//i.test(p)).slice(0, 12);
  const componentFiles = paths.filter((p) => /(components?|pages?|views?)\//i.test(p) && /\.(jsx|tsx|vue)$/.test(p)).slice(0, 12);
  const readme = files.find((f) => /^readme\.md$/i.test(f.path));

  return {
    stack: [...stack],
    topFolders,
    entryPoints,
    routeFiles,
    modelFiles,
    componentFiles,
    readmeExcerpt: readme ? readme.content.split('\n').slice(0, 12).join('\n') : '',
    summary: heuristicSummary({ stack: [...stack], entryPoints, routeFiles, modelFiles, componentFiles, fileCount: paths.length }),
  };
}

function heuristicSummary({ stack, entryPoints, routeFiles, modelFiles, componentFiles, fileCount }) {
  const parts = [];
  parts.push(`This repository contains ${fileCount} indexed files${stack.length ? ` built with ${stack.join(', ')}` : ''}.`);
  if (entryPoints.length) parts.push(`Start reading at the entry point${entryPoints.length > 1 ? 's' : ''}: ${entryPoints.map((p) => `\`${p}\``).join(', ')}.`);
  if (routeFiles.length) parts.push(`API routes/controllers live in ${routeFiles.slice(0, 4).map((p) => `\`${p}\``).join(', ')}${routeFiles.length > 4 ? ` and ${routeFiles.length - 4} more files` : ''}.`);
  if (modelFiles.length) parts.push(`Data models are defined in ${modelFiles.slice(0, 4).map((p) => `\`${p}\``).join(', ')}.`);
  if (componentFiles.length) parts.push(`UI components/pages are under ${componentFiles.slice(0, 3).map((p) => `\`${p}\``).join(', ')}.`);
  parts.push('Ask the chat "Explain the architecture" or "Where is auth handled?" for a cited walkthrough.');
  return parts.join(' ');
}
