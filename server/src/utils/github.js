/**
 * SSRF-safe GitHub URL handling: only github.com/<owner>/<repo> URLs are
 * accepted, and all network calls go to api.github.com /
 * raw.githubusercontent.com with the parsed owner/repo — never to a
 * user-supplied host.
 */
export function parseGitHubUrl(input) {
  if (typeof input !== 'string' || !input.trim()) return null;
  let url;
  try {
    url = new URL(input.trim());
  } catch {
    // Allow "owner/repo" shorthand.
    const m = input.trim().match(/^([\w.-]+)\/([\w.-]+)$/);
    if (m) return { owner: m[1], repo: m[2].replace(/\.git$/, '') };
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.hostname !== 'github.com' && url.hostname !== 'www.github.com') return null;
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const [owner, rawRepo] = parts;
  if (!/^[\w.-]+$/.test(owner) || !/^[\w.-]+$/.test(rawRepo)) return null;
  return { owner, repo: rawRepo.replace(/\.git$/, '') };
}

const ALLOWED_EXT = new Set([
  'js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs', 'py', 'java', 'go', 'rb', 'php',
  'cs', 'c', 'h', 'cpp', 'hpp', 'rs', 'swift', 'kt', 'html', 'css', 'scss',
  'json', 'md', 'yml', 'yaml', 'toml', 'sql', 'sh', 'vue', 'svelte',
]);
const SKIP_DIRS = ['node_modules/', 'dist/', 'build/', '.git/', 'vendor/', 'coverage/', '__pycache__/', '.next/', 'target/'];
const SKIP_FILES = new Set(['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'composer.lock', 'Gemfile.lock', 'poetry.lock']);

export function isIndexableFile(path, size = 0, maxSize = 100_000) {
  if (size > maxSize) return false;
  if (SKIP_DIRS.some((d) => path.includes(d) || path.startsWith(d))) return false;
  const base = path.split('/').pop();
  if (SKIP_FILES.has(base)) return false;
  if (base === 'Dockerfile' || base === '.env.example') return true;
  const ext = base.includes('.') ? base.split('.').pop().toLowerCase() : '';
  return ALLOWED_EXT.has(ext);
}

function ghHeaders() {
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'RepoMind-AI' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  return headers;
}

export async function fetchRepoFiles(owner, repo, { maxFiles = 120, maxSize = 100_000, onProgress } = {}) {
  const metaRes = await fetch(`https://api.github.com/repos/${owner}/${repo}`, { headers: ghHeaders() });
  if (metaRes.status === 404) throw new Error('Repository not found or is private. RepoMind indexes public repos (or set GITHUB_TOKEN for private access).');
  if (metaRes.status === 403) throw new Error('GitHub API rate limit reached. Set GITHUB_TOKEN on the server to raise the limit.');
  if (!metaRes.ok) throw new Error(`GitHub API error (${metaRes.status}) while fetching repository metadata.`);
  const meta = await metaRes.json();
  const branch = meta.default_branch || 'main';

  const treeRes = await fetch(
    `https://api.github.com/repos/${owner}/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
    { headers: ghHeaders() },
  );
  if (!treeRes.ok) throw new Error(`GitHub API error (${treeRes.status}) while fetching the file tree.`);
  const tree = await treeRes.json();

  const candidates = (tree.tree || [])
    .filter((n) => n.type === 'blob' && isIndexableFile(n.path, n.size || 0, maxSize))
    // Prefer source + docs over config noise when we must cap.
    .sort((a, b) => scorePath(b.path) - scorePath(a.path))
    .slice(0, maxFiles);

  const files = [];
  const batch = 8;
  for (let i = 0; i < candidates.length; i += batch) {
    const slice = candidates.slice(i, i + batch);
    const results = await Promise.all(slice.map(async (node) => {
      const rawPath = node.path.split('/').map(encodeURIComponent).join('/');
      const res = await fetch(`https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(branch)}/${rawPath}`, { headers: ghHeaders() });
      if (!res.ok) return null;
      const text = await res.text();
      if (text.includes('\u0000')) return null; // binary guard
      return { path: node.path, content: text };
    }));
    files.push(...results.filter(Boolean));
    onProgress?.(files.length, candidates.length);
  }
  return {
    meta: {
      fullName: meta.full_name, description: meta.description || '',
      defaultBranch: branch, stars: meta.stargazers_count || 0,
      language: meta.language || '', htmlUrl: meta.html_url,
    },
    files,
    truncated: Boolean(tree.truncated) || candidates.length >= maxFiles,
  };
}

function scorePath(path) {
  let s = 0;
  if (path === 'README.md') s += 50;
  if (path === 'package.json') s += 40;
  if (/(^|\/)(src|app|server|client|lib)\//.test(path)) s += 20;
  if (/\.(js|jsx|ts|tsx|py|go|java)$/.test(path)) s += 10;
  if (/(test|spec|__tests__)/i.test(path)) s -= 5;
  s -= path.split('/').length; // shallower first
  return s;
}
