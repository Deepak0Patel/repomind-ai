const LANG = {
  js: 'JavaScript', jsx: 'JavaScript', ts: 'TypeScript', tsx: 'TypeScript',
  py: 'Python', java: 'Java', go: 'Go', rb: 'Ruby', php: 'PHP', cs: 'C#',
  c: 'C', h: 'C', cpp: 'C++', rs: 'Rust', swift: 'Swift', kt: 'Kotlin',
  html: 'HTML', css: 'CSS', scss: 'CSS', json: 'JSON', md: 'Markdown',
  yml: 'YAML', yaml: 'YAML', toml: 'TOML', sql: 'SQL', sh: 'Shell',
};

export function languageFor(path) {
  const ext = path.split('.').pop()?.toLowerCase() || '';
  return LANG[ext] || 'Text';
}

/**
 * Split a file into overlapping line-window chunks, preferring to break on
 * blank lines / top-level declarations near the window edge so chunks stay
 * semantically coherent. Each chunk keeps exact 1-based line ranges so the
 * UI can cite `path:start-end`.
 */
export function chunkFile(path, content, { maxLines = 60, overlap = 10 } = {}) {
  const lines = String(content).replace(/\r\n/g, '\n').split('\n');
  const language = languageFor(path);
  const chunks = [];
  if (lines.length <= maxLines) {
    const text = lines.join('\n').trim();
    if (text) chunks.push({ path, language, startLine: 1, endLine: lines.length, text });
    return chunks;
  }
  let start = 0;
  while (start < lines.length) {
    let end = Math.min(start + maxLines, lines.length);
    if (end < lines.length) {
      // Walk back up to 12 lines looking for a natural break.
      for (let i = end; i > end - 12 && i > start + 10; i--) {
        const line = lines[i - 1] ?? '';
        if (/^\s*$/.test(line) || /^(export |function |class |const |app\.|router\.|def |public |private )/.test(line)) {
          end = i;
          break;
        }
      }
    }
    const text = lines.slice(start, end).join('\n').trim();
    if (text) chunks.push({ path, language, startLine: start + 1, endLine: end, text });
    if (end >= lines.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return chunks;
}
