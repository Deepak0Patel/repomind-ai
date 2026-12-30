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
