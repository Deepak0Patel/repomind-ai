/**
 * Local BM25 retrieval — the no-API-key fallback. This is real information
 * retrieval (the same family of ranking Elasticsearch uses by default),
 * tuned for code: identifiers are split on camelCase/snake_case so a query
 * for "auth middleware" matches `verifyAuthToken` and `auth_middleware`.
 */
export function tokenize(text) {
  return String(text)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1);
}

const STOP = new Set(['the', 'a', 'an', 'is', 'are', 'how', 'where', 'what', 'does', 'do', 'in', 'of', 'to', 'and', 'or', 'this', 'that', 'with', 'for', 'on', 'it', 'me', 'show', 'explain', 'code', 'file', 'files', 'repo', 'repository', 'project']);

const EXPANSIONS = [
  [/architecture|overview|structure|organised|organized/, ['entry', 'server', 'app', 'routes', 'models', 'components', 'readme', 'stack', 'middleware']],
  [/auth|login|permission/, ['auth', 'token', 'jwt', 'password', 'middleware', 'login']],
  [/database|stored|storage|persist/, ['model', 'schema', 'mongoose', 'database', 'collection']],
  [/route|endpoint|api/, ['router', 'route', 'api', 'endpoint', 'get', 'post']],
  [/start|run|entry|bootstrap/, ['entry', 'server', 'listen', 'main', 'app']],
];

export function bm25Search(chunks, query, topK = 6) {
  const base = tokenize(query).filter((t) => !STOP.has(t));
  for (const [pattern, extra] of EXPANSIONS) {
    if (pattern.test(query.toLowerCase())) base.push(...extra);
  }
  const terms = [...new Set(base)];
  if (!terms.length || !chunks.length) return [];
  const docs = chunks.map((c) => {
    // Path tokens get extra weight: file names are strong relevance signals.
    const tokens = [...tokenize(c.path), ...tokenize(c.path), ...tokenize(c.text)];
    const tf = new Map();
    for (const t of tokens) tf.set(t, (tf.get(t) || 0) + 1);
    return { chunk: c, tf, len: tokens.length };
  });
  const avgLen = docs.reduce((s, d) => s + d.len, 0) / docs.length || 1;
  const df = new Map();
  for (const term of terms) df.set(term, docs.filter((d) => d.tf.has(term)).length);
  const N = docs.length;
  const k1 = 1.5, b = 0.75;
  return docs
    .map((d) => {
      let score = 0;
      for (const term of terms) {
        const f = d.tf.get(term) || 0;
        if (!f) continue;
        const idf = Math.log(1 + (N - df.get(term) + 0.5) / (df.get(term) + 0.5));
        score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.len) / avgLen)));
      }
      // Docs mention everything, so they rank spuriously high for code
      // questions; dampen Markdown unless the query asks about docs/overview.
      const isDoc = /\.md$/i.test(d.chunk.path);
      const wantsDocs = /readme|documentation|docs|overview|architecture|structure/.test(query.toLowerCase());
      if (isDoc && !wantsDocs) score *= 0.25;
      const isConfig = /(package\.json|\.ya?ml|\.toml)$/i.test(d.chunk.path);
      if (isConfig && !/package|config|dependencies|scripts|setup|install/.test(query.toLowerCase())) score *= 0.5;
      return { chunk: d.chunk, score };
    })
    .filter((r) => r.score > 0)
    .sort((a, b2) => b2.score - a.score)
    .slice(0, topK);
}

export function cosine(a, b) {
  if (!a?.length || !b?.length || a.length !== b.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0;
}

export function embeddingSearch(chunks, queryVector, topK = 6) {
  return chunks
    .filter((c) => Array.isArray(c.embedding) && c.embedding.length)
    .map((c) => ({ chunk: c, score: cosine(queryVector, c.embedding) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}
