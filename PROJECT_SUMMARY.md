# RepoMind AI — Project Summary

**What it is:** A portfolio-grade MERN + AI platform. Paste a public GitHub repo URL, it indexes
the code, and you chat with the codebase — “Where is auth handled?”, “Explain the architecture”,
“How do I add a new API route?” — with answers citing exact files and line ranges. Built to help
developers onboard to unfamiliar codebases and to demonstrate real RAG engineering to recruiters.

## What was built

- **Client** (`client/`): React + Vite + TypeScript, dark developer-tool UI — landing page with
  problem/how-it-works/architecture, auth screens, repo dashboard with indexing status polling,
  repo workspace (file tree, stats, architecture panel, suggested questions, chat with typing
  effect, clickable citations + snippet viewer). Responsive, labelled controls, focus states.
- **Server** (`server/`): Node + Express ESM, JWT auth (bcrypt), one-click demo login, Helmet,
  CORS allowlist, rate limiting, validation, per-user repo isolation.
- **Ingestion**: SSRF-safe GitHub URL parsing, GitHub REST tree + raw file download, strict
  file/size caps, skips binaries/lockfiles/vendored code, async indexing with status endpoint.
- **RAG**: overlapping line-window chunking with exact line ranges; Gemini embeddings + cosine
  similarity when `GEMINI_API_KEY` is set; local BM25 retrieval (code-aware tokenisation, path
  weighting, query expansion, docs/config dampening) otherwise. Gemini grounded generation with
  citations, or deterministic extractive answers in clearly-labelled demo mode.
- **Architecture summary**: heuristic stack/entry-point/route/model/component detection, upgraded
  to an AI summary when a key is present.
- **Bundled demo repo**: ShopLite sample MERN store under `server/fixtures/demo-repo`, indexed
  instantly by demo login — full product demo offline, no keys.
- **Persistence**: Mongoose/MongoDB when `MONGO_URI` is set, in-memory fallback otherwise, same API.
- **Deployment config**: `client/vercel.json`, `server/render.yaml`, `.env.example` both sides,
  `.gitignore`, full README with deploy steps, API table, trade-offs, scaling notes, talking points.

## Run locally (3 commands)

```bash
cd server && npm install && npm start     # API on :5000
cd client && npm install && npm run dev   # Web on :5173
# open http://localhost:5173 and click "Try the live demo"
```

## Verified

- `cd server && npm test` — 6/6 unit tests pass (chunker, BM25 ranking, tokeniser, GitHub URL
  parser, file filter).
- `cd client && npm run build` — TypeScript + Vite production build passes.
- Smoke test against running API: health, demo login, demo repo indexed (11 files, 11 chunks),
  chat answers with citations for auth/architecture/API-route questions, architecture summary,
  repo listing — all returned correctly in local BM25 + extractive demo mode.
- Real GitHub repo indexed live: `lukeed/clsx` → ready (14 files, 23 chunks), chat returned cited
  chunks from source files.

## What Deepak must provide for live deploy

1. **GitHub** — push this folder to a new repo (e.g. `repomind-ai`) under github.com/Deepak0Patel.
2. **MongoDB Atlas** — free cluster + database user + connection string (`MONGO_URI`).
3. **Gemini API key** — free from Google AI Studio (`GEMINI_API_KEY`) for embeddings + AI answers.
4. **Render** — web service from `server/` (blueprint included), env vars set, note the API URL.
5. **Vercel** — project from `client/`, set `VITE_API_URL` to the Render URL; then set Render
   `CLIENT_URL` to the Vercel domain and redeploy API.
6. Optional: `GITHUB_TOKEN` to raise GitHub rate limits / index private repos.
7. Add screenshots to README (`docs/screenshot-landing.png` etc.) and pin the repo + live link
   on GitHub profile, LinkedIn Featured, and résumé projects.

## Honest limitations

- Demo-mode answers are extractive, not LLM-generated (labelled in UI/API).
- 120-file indexing cap; large monorepos are partially indexed by path priority.
- In-memory store resets on restart without `MONGO_URI`.
- No token streaming yet (typing effect over JSON); SSE is the documented next step.
- Render free tier cold-starts after idle.
