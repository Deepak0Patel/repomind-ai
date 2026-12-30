import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chunkFile } from '../src/utils/chunker.js';
import { bm25Search, tokenize } from '../src/utils/retrieval.js';
import { parseGitHubUrl, isIndexableFile } from '../src/utils/github.js';

test('chunker keeps exact line ranges and overlaps', () => {
  const content = Array.from({ length: 150 }, (_, i) => `line ${i + 1} code`).join('\n');
  const chunks = chunkFile('src/app.js', content, { maxLines: 60, overlap: 10 });
  assert.ok(chunks.length >= 3);
  assert.equal(chunks[0].startLine, 1);
  assert.equal(chunks[chunks.length - 1].endLine, 150);
  for (const c of chunks) {
    assert.equal(c.path, 'src/app.js');
    assert.equal(c.language, 'JavaScript');
    assert.ok(c.endLine >= c.startLine);
  }
  // Overlap: next chunk starts before previous ends.
  assert.ok(chunks[1].startLine <= chunks[0].endLine);
});

test('chunker returns single chunk for small files', () => {
  const chunks = chunkFile('README.md', '# Hello\n\nWorld');
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].language, 'Markdown');
});

test('tokenizer splits camelCase and snake_case identifiers', () => {
  const tokens = tokenize('verifyAuthToken auth_middleware');
  assert.ok(tokens.includes('auth'));
  assert.ok(tokens.includes('token'));
  assert.ok(tokens.includes('middleware'));
});

test('BM25 ranks the auth middleware chunk first for an auth query', () => {
  const chunks = [
    { path: 'src/routes/products.js', text: 'router.get products list catalogue price stock', startLine: 1, endLine: 10 },
    { path: 'src/middleware/auth.js', text: 'requireAuth verifies JWT Bearer token authentication middleware', startLine: 1, endLine: 20 },
    { path: 'client/src/App.jsx', text: 'React component renders product grid search input', startLine: 1, endLine: 15 },
  ];
  const results = bm25Search(chunks, 'Where is auth handled?', 3);
  assert.ok(results.length > 0);
  assert.equal(results[0].chunk.path, 'src/middleware/auth.js');
});

test('GitHub URL parser accepts only github.com owner/repo', () => {
  assert.deepEqual(parseGitHubUrl('https://github.com/facebook/react'), { owner: 'facebook', repo: 'react' });
  assert.deepEqual(parseGitHubUrl('https://github.com/owner/repo.git'), { owner: 'owner', repo: 'repo' });
  assert.deepEqual(parseGitHubUrl('owner/repo'), { owner: 'owner', repo: 'repo' });
  assert.equal(parseGitHubUrl('https://evil.example.com/owner/repo'), null);
  assert.equal(parseGitHubUrl('https://github.com/onlyowner'), null);
  assert.equal(parseGitHubUrl('not a url at all!!'), null);
  assert.equal(parseGitHubUrl(''), null);
});

test('indexable file filter skips binaries, lockfiles and vendored code', () => {
  assert.equal(isIndexableFile('src/app.js', 1000), true);
  assert.equal(isIndexableFile('README.md', 1000), true);
  assert.equal(isIndexableFile('node_modules/react/index.js', 1000), false);
  assert.equal(isIndexableFile('package-lock.json', 1000), false);
  assert.equal(isIndexableFile('assets/logo.png', 1000), false);
  assert.equal(isIndexableFile('src/huge.js', 500_000), false);
});

/* Archive fallback (codeload ZIP) — no GITHUB_TOKEN required */

import { deflateRawSync } from 'node:zlib';
import { crc32, extractFilesFromZip, fetchRepoFiles } from '../src/utils/github.js';

// Build a minimal ZIP (stored or deflated entries) like a GitHub archive:
// every path nested under a top-level "<repo>-HEAD/" folder.
function buildZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, content, method = 8 } of entries) {
    const data = Buffer.from(content, 'utf8');
    const compressed = method === 8 ? deflateRawSync(data) : data;
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + compressed.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const sampleArchive = () => buildZip([
  { name: 'repomind-ai-HEAD/README.md', content: '# RepoMind\nChat with code.' },
  { name: 'repomind-ai-HEAD/src/routes/auth.js', content: 'router.post("/login", handler);' },
  { name: 'repomind-ai-HEAD/src/stored.js', content: 'stored entry', method: 0 },
  { name: 'repomind-ai-HEAD/node_modules/react/index.js', content: 'vendored' },
  { name: 'repomind-ai-HEAD/package-lock.json', content: '{}' },
  { name: 'repomind-ai-HEAD/assets/logo.png', content: 'not really a png' },
  { name: 'repomind-ai-HEAD/dist/bundle.js', content: 'built output' },
  { name: 'repomind-ai-HEAD/src/huge.js', content: 'x'.repeat(5000) },
  { name: 'repomind-ai-HEAD/../evil.js', content: 'zip-slip attempt' },
]);

test('archive extraction strips top folder and applies the same filters/caps', () => {
  const { files, truncated } = extractFilesFromZip(sampleArchive(), { maxFiles: 120, maxSize: 1000 });
  const paths = files.map((f) => f.path).sort();
  assert.deepEqual(paths, ['README.md', 'src/routes/auth.js', 'src/stored.js']);
  assert.equal(files.find((f) => f.path === 'src/routes/auth.js').content, 'router.post("/login", handler);');
  assert.equal(truncated, false);

  const capped = extractFilesFromZip(sampleArchive(), { maxFiles: 1, maxSize: 1000 });
  assert.equal(capped.files.length, 1);
  assert.equal(capped.files[0].path, 'README.md'); // highest path score first
  assert.equal(capped.truncated, true);
});

test('archive extraction rejects non-ZIP data', () => {
  assert.throws(() => extractFilesFromZip(Buffer.from('not a zip at all, honestly')), /not a valid ZIP/);
});

test('fetchRepoFiles falls back to codeload archive on API rate limit (403)', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.startsWith('https://api.github.com/')) return new Response('rate limited', { status: 403 });
    if (url === 'https://codeload.github.com/Deepak0Patel/repomind-ai/zip/HEAD') {
      return new Response(sampleArchive(), { status: 200, headers: { 'content-type': 'application/zip' } });
    }
    throw new Error(`unexpected URL ${url}`);
  };
  const { meta, files } = await fetchRepoFiles('Deepak0Patel', 'repomind-ai', { maxSize: 1000, fetchImpl });
  assert.equal(meta.fullName, 'Deepak0Patel/repomind-ai');
  assert.equal(meta.source, 'github-archive');
  assert.ok(files.some((f) => f.path === 'src/routes/auth.js'));
  assert.equal(calls.length, 2);
});

test('fetchRepoFiles keeps API path (and metadata) when not rate-limited', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url === 'https://api.github.com/repos/owner/repo') {
      return Response.json({ full_name: 'owner/repo', description: 'd', default_branch: 'main', stargazers_count: 3, language: 'JavaScript', html_url: 'https://github.com/owner/repo' });
    }
    if (url.includes('/git/trees/')) {
      return Response.json({ truncated: false, tree: [{ type: 'blob', path: 'src/app.js', size: 10 }] });
    }
    if (url.startsWith('https://raw.githubusercontent.com/')) return new Response('const a = 1;', { status: 200 });
    throw new Error(`unexpected URL ${url}`);
  };
  const { meta, files } = await fetchRepoFiles('owner', 'repo', { fetchImpl });
  assert.equal(meta.source, 'github-api');
  assert.equal(meta.stars, 3);
  assert.deepEqual(files, [{ path: 'src/app.js', content: 'const a = 1;' }]);
  assert.ok(!calls.some((u) => u.includes('codeload')));
});

test('fetchRepoFiles falls back when the tree call is rate-limited, keeping metadata', async () => {
  const fetchImpl = async (url) => {
    if (url === 'https://api.github.com/repos/owner/repo') {
      return Response.json({ full_name: 'owner/repo', description: 'kept', default_branch: 'main', stargazers_count: 7, language: 'JavaScript', html_url: 'https://github.com/owner/repo' });
    }
    if (url.includes('/git/trees/')) return new Response('slow down', { status: 429 });
    if (url.startsWith('https://codeload.github.com/')) return new Response(sampleArchive(), { status: 200 });
    throw new Error(`unexpected URL ${url}`);
  };
  const { meta, files } = await fetchRepoFiles('owner', 'repo', { maxSize: 1000, fetchImpl });
  assert.equal(meta.description, 'kept');
  assert.equal(meta.stars, 7);
  assert.ok(files.length > 0);
});
