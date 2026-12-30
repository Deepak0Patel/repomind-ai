/**
 * AI provider layer.
 * With GEMINI_API_KEY: Gemini embeddings for retrieval + Gemini generation
 * with citations. Without a key: the caller falls back to local BM25
 * retrieval + the deterministic extractive composer below. The product is
 * fully demoable either way; the mode is always labelled in API responses.
 */
export const hasGemini = () => Boolean(process.env.GEMINI_API_KEY);
const model = () => process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const embedModel = () => process.env.GEMINI_EMBED_MODEL || 'gemini-embedding-001';
const BASE = 'https://generativelanguage.googleapis.com/v1beta';

export async function embedText(text) {
  const res = await fetch(`${BASE}/models/${embedModel()}:embedContent?key=${process.env.GEMINI_API_KEY}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: `models/${embedModel()}`, content: { parts: [{ text: text.slice(0, 8000) }] } }),
  });
  if (!res.ok) throw new Error(`Gemini embedding failed (${res.status})`);
  const data = await res.json();
  return data.embedding?.values || null;
}

export async function embedChunks(chunks, onProgress) {
  let done = 0;
  for (const chunk of chunks) {
    try {
      chunk.embedding = await embedText(`${chunk.path}\n${chunk.text}`);
    } catch {
      chunk.embedding = null; // BM25 still covers this chunk
    }
    onProgress?.(++done, chunks.length);
  }
  return chunks;
}

function contextBlock(results) {
  return results
    .map(({ chunk }, i) => `[${i + 1}] ${chunk.path}:${chunk.startLine}-${chunk.endLine}\n${chunk.text}`)
    .join('\n\n---\n\n');
}

export async function generateAnswer(question, results, repoName) {
  const prompt = `You are RepoMind AI, answering questions about the codebase "${repoName}" for a developer onboarding to it.
Use ONLY the code context below. Cite files like \`path/to/file.js:10-25\` for every claim.
If the context is insufficient, say so plainly and suggest which files to inspect next.
Be concise, structured with short headings or bullets, and include small code references where helpful.

CODE CONTEXT:
${contextBlock(results)}

QUESTION: ${question}`;
  const res = await fetch(`${BASE}/models/${model()}:generateContent?key=${process.env.GEMINI_API_KEY}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.2 } }),
  });
  if (!res.ok) { const body=await res.text().catch(()=> ''); console.error('Gemini generation failed',res.status,body.slice(0,300)); throw new Error(`Gemini generation failed (${res.status})`); }
  const data = await res.json();
  const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text).join('') || '';
  if (!text) throw new Error('Gemini returned an empty answer');
  return text;
}

export async function generateArchitectureSummary(heuristic, sampleChunks, repoName) {
  const prompt = `Summarise the architecture of "${repoName}" for a new developer in under 250 words: stack, entry points, main modules, data flow, and where to start reading. Base it only on this detected structure and code samples. Cite file paths.

DETECTED STRUCTURE: ${JSON.stringify(heuristic)}

SAMPLES:
${contextBlock(sampleChunks.map((chunk) => ({ chunk })))}`;
  const res = await fetch(`${BASE}/models/${model()}:generateContent?key=${process.env.GEMINI_API_KEY}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.2 } }),
  });
  if (!res.ok) { const body=await res.text().catch(()=> ''); console.error('Gemini generation failed',res.status,body.slice(0,300)); throw new Error(`Gemini generation failed (${res.status})`); }
  const data = await res.json();
  return data.candidates?.[0]?.content?.parts?.map((p) => p.text).join('') || '';
}

/**
 * Deterministic extractive answer used in demo mode (no API key).
 * It does not pretend to be an LLM: it surfaces the most relevant code,
 * explains what each cited chunk contains heuristically, and suggests
 * next steps. Labelled as demo mode in the UI.
 */
export function extractiveAnswer(question, results, repoName) {
  if (!results.length) {
    return `I couldn't find code in **${repoName}** that matches "${question}". Try naming a feature, file, function, or technology (for example "auth", "routes", or "database model"), or check the file tree to see what this repo contains.`;
  }
  const files = [...new Map(results.map(({ chunk }) => [chunk.path, chunk])).values()];
  const lines = [];
  lines.push(`Here's what I found in **${repoName}** for: "${question}"`);
  lines.push('');
  lines.push('**Most relevant files**');
  for (const { chunk, score } of results.slice(0, 5)) {
    lines.push(`- \`${chunk.path}:${chunk.startLine}-${chunk.endLine}\` (${chunk.language}, relevance ${score.toFixed(2)}) — ${describeChunk(chunk)}`);
  }
  lines.push('');
  lines.push('**Key code**');
  const top = results[0].chunk;
  lines.push(`From \`${top.path}:${top.startLine}-${top.endLine}\`:`);
  lines.push('```' + top.language.toLowerCase());
  lines.push(snippet(top.text, 14));
  lines.push('```');
  if (results[1]) {
    const second = results[1].chunk;
    lines.push(`And from \`${second.path}:${second.startLine}-${second.endLine}\`:`);
    lines.push('```' + second.language.toLowerCase());
    lines.push(snippet(second.text, 10));
    lines.push('```');
  }
  lines.push('');
  lines.push('**Suggested next steps**');
  lines.push(`- Open ${files.slice(0, 3).map((f) => `\`${f.path}\``).join(', ')} in the file tree to read the full flow.`);
  lines.push('- Ask a follow-up naming a specific function or route for a narrower answer.');
  lines.push('');
  lines.push('_Demo mode: local BM25 retrieval + extractive summary. Add a Gemini API key on the server for full AI-generated answers._');
  return lines.join('\n');
}

function describeChunk(chunk) {
  const text = chunk.text;
  const hints = [];
  if (/router\.(get|post|put|delete|patch)/.test(text)) hints.push('defines API routes');
  if (/jwt|token|bcrypt|password/i.test(text)) hints.push('handles authentication');
  if (/mongoose|Schema|model\(/.test(text)) hints.push('defines a data model');
  if (/useState|useEffect|return\s*\(?\s*</.test(text)) hints.push('is a React component');
  if (/fetch\(|axios/.test(text)) hints.push('calls APIs');
  if (/middleware|next\(\)/.test(text)) hints.push('contains middleware');
  if (/app\.(use|listen)/.test(text)) hints.push('wires up the server');
  if (/^#\s/m.test(text)) hints.push('is documentation');
  return hints.length ? hints.join(', ') : 'contains related implementation';
}

export function snippet(text, maxLines = 12) {
  const lines = String(text).split('\n').filter((l) => l.trim().length);
  return lines.slice(0, maxLines).join('\n') + (lines.length > maxLines ? '\n// …' : '');
}
