import { inflateRawSync } from 'node:zlib';

/**
 * SSRF-safe GitHub URL handling: only github.com/<owner>/<repo> URLs are
 * accepted, and all network calls go to api.github.com /
 * raw.githubusercontent.com / codeload.github.com with the parsed
 * owner/repo — never to a user-supplied host.
 *
 * Ingestion strategy: GitHub REST API first (rich metadata, and the only
 * path that can read private repos when GITHUB_TOKEN is set). If the API
 * rate-limits us (403/429 — common on shared hosting IPs such as Render's
 * free tier, where the unauthenticated 60 req/hour budget is shared), fall
 * back to downloading the public repo archive ZIP from codeload.github.com,
 * which is not subject to the REST API rate limit. No token required.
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

class GitHubRateLimitError extends Error {
  constructor(status, meta = null) {
    super(`GitHub API rate limit reached (${status}).`);
    this.name = 'GitHubRateLimitError';
    this.status = status;
    this.meta = meta; // metadata already fetched before the limit hit, if any
  }
}

const isRateLimited = (status) => status === 403 || status === 429;

export async function fetchRepoFiles(owner, repo, { maxFiles = 120, maxSize = 100_000, onProgress, fetchImpl = fetch } = {}) {
  // Defence in depth: callers parse via parseGitHubUrl, but never build
  // URLs from unvalidated segments.
  if (!/^[\w.-]+$/.test(owner || '') || !/^[\w.-]+$/.test(repo || '')) {
    throw new Error('Invalid GitHub owner/repository.');
  }
  try {
    return await fetchRepoFilesViaApi(owner, repo, { maxFiles, maxSize, onProgress, fetchImpl });
  } catch (err) {
    if (!(err instanceof GitHubRateLimitError)) throw err;
    // Rate-limited (typical on shared-IP hosting without a token): the
    // codeload archive endpoint serves public repos without the REST API
    // rate limit, so indexing still works with no GITHUB_TOKEN configured.
    try {
      return await fetchRepoFilesViaArchive(owner, repo, { maxFiles, maxSize, onProgress, fetchImpl, meta: err.meta });
    } catch (archiveErr) {
      throw new Error(
        `GitHub API rate limit reached and the archive fallback failed: ${archiveErr.message} ` +
        'Set GITHUB_TOKEN on the server to raise the API limit.',
      );
    }
  }
}

async function fetchRepoFilesViaApi(owner, repo, { maxFiles, maxSize, onProgress, fetchImpl }) {
  const metaRes = await fetchImpl(`https://api.github.com/repos/${owner}/${repo}`, { headers: ghHeaders() });
  if (metaRes.status === 404) throw new Error('Repository not found or is private. RepoMind indexes public repos (or set GITHUB_TOKEN for private access).');
  if (isRateLimited(metaRes.status)) throw new GitHubRateLimitError(metaRes.status);
  if (!metaRes.ok) throw new Error(`GitHub API error (${metaRes.status}) while fetching repository metadata.`);
  const metaJson = await metaRes.json();
  const branch = metaJson.default_branch || 'main';
  const meta = {
    fullName: metaJson.full_name, description: metaJson.description || '',
    defaultBranch: branch, stars: metaJson.stargazers_count || 0,
    language: metaJson.language || '', htmlUrl: metaJson.html_url,
    source: 'github-api',
  };

  const treeRes = await fetchImpl(
    `https://api.github.com/repos/${owner}/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
    { headers: ghHeaders() },
  );
  if (isRateLimited(treeRes.status)) throw new GitHubRateLimitError(treeRes.status, meta);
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
      const res = await fetchImpl(`https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(branch)}/${rawPath}`, { headers: ghHeaders() });
      if (isRateLimited(res.status)) throw new GitHubRateLimitError(res.status, meta);
      if (!res.ok) return null;
      const text = await res.text();
      if (text.includes('\u0000')) return null; // binary guard
      return { path: node.path, content: text };
    }));
    files.push(...results.filter(Boolean));
    onProgress?.(files.length, candidates.length);
  }
  return {
    meta,
    files,
    truncated: Boolean(tree.truncated) || candidates.length >= maxFiles,
  };
}

/* ------------------------------------------------------------------ */
/* Archive (codeload ZIP) fallback                                     */
/* ------------------------------------------------------------------ */

// Hard cap on the downloaded archive so a huge repo cannot exhaust memory
// on a small instance. Indexable content is separately capped by
// maxFiles * maxSize; this only bounds the transfer itself.
export const MAX_ARCHIVE_BYTES = 50 * 1024 * 1024;
const ARCHIVE_TIMEOUT_MS = 60_000;

export async function fetchRepoFilesViaArchive(owner, repo, { maxFiles = 120, maxSize = 100_000, onProgress, fetchImpl = fetch, meta = null } = {}) {
  const url = `https://codeload.github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/zip/HEAD`;
  let res;
  try {
    res = await fetchImpl(url, {
      // No Authorization header: this path is for public repos and must
      // work with no token configured.
      headers: { 'User-Agent': 'RepoMind-AI' },
      signal: AbortSignal.timeout(ARCHIVE_TIMEOUT_MS),
    });
  } catch (err) {
    throw new Error(`Could not download repository archive (${err.message}).`);
  }
  if (res.status === 404) throw new Error('Repository not found or is private. RepoMind indexes public repos (or set GITHUB_TOKEN for private access).');
  if (!res.ok) throw new Error(`Archive download failed (${res.status}).`);

  const buffer = await readBodyWithCap(res, MAX_ARCHIVE_BYTES);
  const { files, truncated } = extractFilesFromZip(buffer, { maxFiles, maxSize, onProgress });
  if (!files.length) throw new Error('No indexable source files found in the repository archive.');
  return {
    meta: meta || {
      fullName: `${owner}/${repo}`, description: '',
      defaultBranch: 'HEAD', stars: 0, language: '',
      htmlUrl: `https://github.com/${owner}/${repo}`,
      source: 'github-archive',
    },
    files,
    truncated,
  };
}

async function readBodyWithCap(res, cap) {
  const declared = Number(res.headers?.get?.('content-length') || 0);
  if (declared > cap) throw new Error(`Repository archive is too large (${Math.round(declared / 1024 / 1024)} MB, limit ${Math.round(cap / 1024 / 1024)} MB).`);
  if (!res.body?.getReader) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > cap) throw new Error('Repository archive is too large.');
    return buf;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > cap) {
      await reader.cancel().catch(() => {});
      throw new Error(`Repository archive is too large (limit ${Math.round(cap / 1024 / 1024)} MB).`);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total);
}

/**
 * Extract indexable text files from a GitHub archive ZIP, entirely in
 * memory (nothing is written to disk, so zip-slip cannot touch the
 * filesystem; entry paths are additionally validated and the archive's
 * top-level `<repo>-<ref>/` folder is stripped).
 *
 * Safety: central-directory sizes are checked against maxSize before any
 * decompression, inflate output is capped at maxSize, CRC-32 is verified,
 * symlinks/encrypted/unsupported entries are skipped, and at most
 * maxFiles files (highest path score first, same as the API path) are
 * returned.
 */
export function extractFilesFromZip(buffer, { maxFiles = 120, maxSize = 100_000, onProgress } = {}) {
  const entries = readCentralDirectory(buffer);
  const seen = new Set();
  const candidates = [];
  for (const entry of entries) {
    const path = stripArchiveRoot(entry.name);
    if (!path || seen.has(path)) continue;
    if (!isIndexableFile(path, entry.uncompressedSize, maxSize)) continue;
    seen.add(path);
    candidates.push({ ...entry, path });
  }
  candidates.sort((a, b) => scorePath(b.path) - scorePath(a.path));
  const selected = candidates.slice(0, maxFiles);

  const files = [];
  for (const entry of selected) {
    const content = extractEntry(buffer, entry, maxSize);
    if (content === null) continue;
    files.push({ path: entry.path, content });
    onProgress?.(files.length, selected.length);
  }
  return { files, truncated: candidates.length > maxFiles };
}

function stripArchiveRoot(name) {
  if (typeof name !== 'string' || name.endsWith('/')) return null; // directory
  const normalised = name.replace(/\\/g, '/');
  const firstSlash = normalised.indexOf('/');
  if (firstSlash === -1) return null; // GitHub archives always nest under <repo>-<ref>/
  const path = normalised.slice(firstSlash + 1);
  if (!path) return null;
  // Zip-slip / absolute-path guard (defence in depth; we never write to disk).
  if (path.startsWith('/') || /^[a-zA-Z]:/.test(path)) return null;
  if (path.split('/').some((seg) => seg === '..' || seg === '')) return null;
  return path;
}

const SIG_EOCD = 0x06054b50;
const SIG_EOCD64 = 0x06064b50;
const SIG_EOCD64_LOCATOR = 0x07064b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

function readCentralDirectory(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) throw new Error('Downloaded archive is not a valid ZIP file.');
  // Locate End Of Central Directory record (scan back over the comment).
  let eocd = -1;
  const minPos = Math.max(0, buffer.length - 22 - 0xffff);
  for (let i = buffer.length - 22; i >= minPos; i--) {
    if (buffer.readUInt32LE(i) === SIG_EOCD) { eocd = i; break; }
  }
  if (eocd === -1) throw new Error('Downloaded archive is not a valid ZIP file.');

  let count = buffer.readUInt16LE(eocd + 10);
  let cdSize = buffer.readUInt32LE(eocd + 12);
  let cdOffset = buffer.readUInt32LE(eocd + 16);

  // ZIP64: real values live in the ZIP64 EOCD record pointed to by the locator.
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const locator = eocd - 20;
    if (locator < 0 || buffer.readUInt32LE(locator) !== SIG_EOCD64_LOCATOR) {
      throw new Error('Downloaded archive is not a valid ZIP file.');
    }
    const eocd64 = Number(buffer.readBigUInt64LE(locator + 8));
    if (eocd64 + 56 > buffer.length || buffer.readUInt32LE(eocd64) !== SIG_EOCD64) {
      throw new Error('Downloaded archive is not a valid ZIP file.');
    }
    count = Number(buffer.readBigUInt64LE(eocd64 + 32));
    cdSize = Number(buffer.readBigUInt64LE(eocd64 + 40));
    cdOffset = Number(buffer.readBigUInt64LE(eocd64 + 48));
  }
  if (cdOffset + cdSize > buffer.length || count > 200_000) {
    throw new Error('Downloaded archive is not a valid ZIP file.');
  }

  const entries = [];
  let pos = cdOffset;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > buffer.length || buffer.readUInt32LE(pos) !== SIG_CENTRAL) break;
    const flags = buffer.readUInt16LE(pos + 8);
    const method = buffer.readUInt16LE(pos + 10);
    const crc = buffer.readUInt32LE(pos + 16);
    let compressedSize = buffer.readUInt32LE(pos + 20);
    let uncompressedSize = buffer.readUInt32LE(pos + 24);
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    const externalAttrs = buffer.readUInt32LE(pos + 38);
    let localOffset = buffer.readUInt32LE(pos + 42);
    const nameStart = pos + 46;
    const name = buffer.toString('utf8', nameStart, nameStart + nameLen);

    // ZIP64 extra field (0x0001): values appear, in order, only for the
    // fields that were saturated at 0xffffffff in the central record.
    const extraStart = nameStart + nameLen;
    let p = extraStart;
    while (p + 4 <= extraStart + extraLen) {
      const tag = buffer.readUInt16LE(p);
      const len = buffer.readUInt16LE(p + 2);
      if (tag === 0x0001) {
        let q = p + 4;
        if (uncompressedSize === 0xffffffff) { uncompressedSize = Number(buffer.readBigUInt64LE(q)); q += 8; }
        if (compressedSize === 0xffffffff) { compressedSize = Number(buffer.readBigUInt64LE(q)); q += 8; }
        if (localOffset === 0xffffffff) { localOffset = Number(buffer.readBigUInt64LE(q)); }
      }
      p += 4 + len;
    }

    const unixMode = externalAttrs >>> 16;
    const isSymlink = (unixMode & 0o170000) === 0o120000;
    entries.push({
      name, flags, method, crc, compressedSize, uncompressedSize, localOffset,
      encrypted: Boolean(flags & 0x1), isSymlink,
    });
    pos = nameStart + nameLen + extraLen + commentLen;
  }
  return entries;
}

function extractEntry(buffer, entry, maxSize) {
  if (entry.encrypted || entry.isSymlink) return null;
  if (entry.method !== 0 && entry.method !== 8) return null; // stored / deflate only
  if (entry.uncompressedSize > maxSize) return null;
  const pos = entry.localOffset;
  if (pos + 30 > buffer.length || buffer.readUInt32LE(pos) !== SIG_LOCAL) return null;
  const nameLen = buffer.readUInt16LE(pos + 26);
  const extraLen = buffer.readUInt16LE(pos + 28);
  const dataStart = pos + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buffer.length) return null;
  const compressed = buffer.subarray(dataStart, dataEnd);

  let data;
  try {
    data = entry.method === 0
      ? Buffer.from(compressed)
      // maxOutputLength caps decompression (zip-bomb guard).
      : inflateRawSync(compressed, { maxOutputLength: maxSize + 1 });
  } catch {
    return null;
  }
  if (data.length !== entry.uncompressedSize || data.length > maxSize) return null;
  if (crc32(data) !== entry.crc) return null;
  const text = data.toString('utf8');
  if (text.includes('\u0000')) return null; // binary guard
  return text;
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

export function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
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
