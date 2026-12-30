# 🧠 RepoMind AI — Chat with your codebase

Paste a public GitHub repo URL. RepoMind indexes the code and answers questions like
**“Where is auth handled?”**, **“Explain the architecture”** and **“How do I add a new API route?”**
— with citations to the exact files and line ranges, so every answer can be verified.

![RepoMind AI landing page](docs/screenshot-landing.png)
<!-- Add screenshots after first deploy: landing, dashboard, repo workspace chat with citations. -->

## The problem

Joining a new codebase is slow. New developers, freelancers inheriting client code, and students
reading open source spend days grepping files to answer basic questions: where is auth, how does
data flow, where do I add a route? RepoMind turns that into a conversation grounded in the actual
code — retrieval first, generation second, citations always.

## Features

- **GitHub ingestion** — SSRF-safe (github.com owner/repo only), repo tree via GitHub REST API
  with automatic fallback to the codeload archive ZIP when the API rate-limits (shared-IP
  hosting), so public repos index with no token; strict limits (120 files / 100 KB each),
  skips binaries, lockfiles, `node_modules`, vendored code
- **Code chunking** — overlapping line windows that break on natural boundaries and keep exact
  `path:start-end` line ranges for citations
- **RAG retrieval, two modes** — Gemini embeddings + cosine similarity when `GEMINI_API_KEY` is set;
  a local **BM25** engine with code-aware tokenisation (camelCase/snake_case splitting, path
  weighting, query expansion, docs/config dampening) when it is not. Mode is always labelled in the UI
- **Grounded answers** — Gemini generation instructed to cite files and admit insufficient context;
  without a key, a deterministic extractive composer surfaces the most relevant code, clearly
  labelled demo mode. No invented file names either way
- **Architecture summary** — detected stack (from `package.json`/config), entry points, routes,
  models, components, plus an AI or heuristic overview
- **Repo workspace** — file tree, stats (files/chunks/lines/languages), suggested questions,
  chat history per repo, clickable citations with code snippet viewer, typing-effect answers
- **Auth & safety** — JWT + bcrypt, per-user repo isolation, Helmet, CORS allowlist, rate limiting,
  input validation
- **Instant demo** — one-click demo login indexes a bundled sample MERN store (ShopLite) with no
  GitHub account or API key required
- **Persistence** — MongoDB Atlas via Mongoose in production; in-memory fallback for zero-setup local runs

## Architecture

```
React + Vite + TS (Vercel)
        │  REST + JWT
        ▼
Express API (Render) ─────────────► GitHub REST API (metadata, tree, raw files)
        │
        ├─ Ingestion: filter files → chunk (line ranges) → embed (Gemini) ─┐
        ├─ Retrieval: cosine similarity  OR  local BM25 fallback          │
        ├─ Answer: Gemini generateContent  OR  extractive composer        ▼
        └─ MongoDB Atlas: users · repos · chunks (+embeddings) · messages
```

### RAG pipeline

1. **Ingest** — fetch repo tree, keep indexable source/docs files within size/count caps,
   download raw contents in parallel batches. On GitHub API rate limit (403/429), fall back
   to the `codeload.github.com` archive ZIP and extract the same filtered files in memory.
2. **Chunk** — 60-line windows, 10-line overlap, break preferred at blank lines/declarations;
   each chunk stores path, language, start/end lines.
3. **Embed / index** — Gemini `gemini-embedding-001` per chunk when a key exists; otherwise chunks
   are searchable immediately via BM25.
4. **Retrieve** — embed the question and rank by cosine similarity, or BM25-rank with expanded
   domain terms (e.g. “architecture” → entry/server/routes/models/components).
5. **Generate** — top-6 chunks as grounded context; answer must cite `path:start-end` and say when
   context is insufficient. Demo mode composes an extractive answer from the same retrieved chunks.

## Local setup

```bash
# Terminal 1 — API (http://localhost:5000)
cd server && npm install && npm start

# Terminal 2 — Web (http://localhost:5173, proxies /api to :5000)
cd client && npm install && npm run dev
```

No `.env` needed for the demo: open the site and click **“Try the live demo”**.
Copy `server/.env.example` to `server/.env` to enable MongoDB/Gemini/GitHub token.

Run tests:

```bash
cd server && npm test        # chunker, BM25, GitHub URL parser (6 tests)
cd client && npm run build   # type-check + production build
```

## Environment variables

| Variable | Where | Purpose |
|---|---|---|
| `MONGO_URI` | server | MongoDB Atlas connection string. Empty = in-memory demo store |
| `JWT_SECRET` | server | Token signing secret (long random string) |
| `GEMINI_API_KEY` | server | Enables Gemini embeddings + AI answers. Empty = local BM25 + extractive demo mode |
| `GEMINI_MODEL` | server | Generation model, default `gemini-3.5-flash-lite` |
| `GEMINI_EMBED_MODEL` | server | Embedding model, default `gemini-embedding-001` |
| `GITHUB_TOKEN` | server | Optional; raises GitHub API rate limits, enables private repos the token can read. Public repos index without it via the archive fallback |
| `CLIENT_URL` | server | Comma-separated CORS allowlist, e.g. your Vercel URL |
| `MAX_FILES` / `MAX_FILE_SIZE` | server | Ingestion caps (default 120 / 100000 bytes) |
| `VITE_API_URL` | client | Backend base URL in production; empty locally (Vite proxy) |

## Deploy (free tiers)

1. **MongoDB Atlas** — create a free M0 cluster, a database user, allow network access
   (`0.0.0.0/0` for Render free tier), copy the connection string.
2. **Gemini API key** — create one in Google AI Studio (free tier). Optional but recommended.
3. **Render (backend)** — New Web Service from this repo, root directory `server`,
   build `npm install`, start `npm start` (or use the included `server/render.yaml` blueprint).
   Set `MONGO_URI`, `JWT_SECRET`, `GEMINI_API_KEY`, `GITHUB_TOKEN` (optional),
   and `CLIENT_URL` after step 4. Health check: `/api/health`.
4. **Vercel (frontend)** — Import the repo, root directory `client`, framework Vite.
   Set `VITE_API_URL` to the Render URL. `client/vercel.json` handles SPA routing.
5. Back in Render, set `CLIENT_URL` to the Vercel domain and redeploy the API.
6. Open the Vercel URL → **Try the live demo** → then index a real repo to verify end to end.

> Render free tier sleeps when idle; the first request after sleep takes ~30–60s. Mention this
> in demos or use a keep-alive ping.

## API

| Method | Endpoint | Auth | Purpose |
|---|---|---|---|
| GET | `/api/health` | – | Status, store and AI/retrieval mode |
| POST | `/api/auth/register` | – | Create account |
| POST | `/api/auth/login` | – | Sign in |
| POST | `/api/auth/demo` | – | One-click demo user + bundled demo repo |
| GET | `/api/me` | ✓ | Current user |
| GET | `/api/repos` | ✓ | List my repos |
| POST | `/api/repos` | ✓ | Index a GitHub repo `{ url }` (202, async) |
| POST | `/api/repos/demo` | ✓ | Index bundled demo repo |
| GET | `/api/repos/:id` | ✓ | Repo detail + file list + stats |
| GET | `/api/repos/:id/status` | ✓ | Indexing status polling |
| DELETE | `/api/repos/:id` | ✓ | Delete repo, chunks, messages |
| GET | `/api/repos/:id/architecture` | ✓ | Stack, entry points, routes, models, summary |
| GET | `/api/repos/:id/suggestions` | ✓ | Suggested questions |
| GET | `/api/repos/:id/messages` | ✓ | Chat history |
| POST | `/api/repos/:id/chat` | ✓ | Ask `{ question }` → answer + citations + modes |

## Design decisions & trade-offs

- **Dual-mode AI** — the product demos fully without any API key (BM25 + extractive answers),
  and upgrades to embeddings + LLM generation when a key is added. Honest labelling over fake AI.
- **Citations as a data model** — chunks carry line ranges from ingestion through retrieval to UI,
  so sources are clickable and verifiable, not decorative.
- **In-process indexing job** — simple and deployable on one free instance; the `indexFiles`
  boundary is where a BullMQ/Redis worker slots in. Status endpoint already supports async UX.
- **Store abstraction** — one async API over MongoDB or in-memory Maps; routes never branch on backend.
- **Caps over completeness** — 120 files / 100 KB keeps free-tier indexing fast and predictable;
  path scoring prioritises `src/`, README and `package.json` when truncating.
- **SSRF safety** — only `github.com/owner/repo` is accepted and all fetches go to GitHub hosts
  built from the parsed owner/repo, never a user-supplied URL.

## Scaling notes

- Move indexing to a queue (BullMQ + Redis) with progress events over SSE/WebSockets
- Store embeddings in a vector database (Atlas Vector Search, pgvector, Qdrant) with ANN indexing
  instead of in-process cosine over all chunks
- Incremental re-indexing via GitHub webhooks / commit SHAs; only re-embed changed files
- AST-aware chunking (functions/classes) for languages beyond line windows
- Per-repo embedding cache, answer caching for repeated questions, usage quotas per user

## Interview talking points (for Deepak)

- “I built a RAG system end to end: ingestion, chunking with line-accurate citations, embeddings,
  retrieval, grounded generation — plus a BM25 fallback so it works with zero API keys.”
- Chunking trade-offs: window size vs context quality, overlap, natural break points.
- Why BM25 still matters: exact identifier search beats embeddings for symbol names; hybrid
  retrieval is the production answer.
- Security: SSRF-safe URL parsing, JWT isolation per user, rate limits, secret handling via env.
- What I'd do next at scale: queue workers, vector DB, incremental indexing, AST chunking.

## Résumé bullets (truthful, no invented metrics)

- Built RepoMind AI, a MERN + RAG platform that indexes public GitHub repositories and answers
  codebase questions with file-and-line citations (React/TypeScript, Node/Express, MongoDB).
- Implemented GitHub ingestion with safety limits, overlapping code chunking, Gemini embeddings
  with cosine-similarity retrieval, and a local BM25 fallback with code-aware tokenisation.
- Added JWT auth with per-user isolation, architecture detection, chat history, and deploy-ready
  configuration for Vercel, Render and MongoDB Atlas.

## Limitations

- Public repos by default; private repos need a `GITHUB_TOKEN` with access.
- Indexing caps (120 files) mean very large monorepos are partially indexed, prioritised by path score.
- Demo-mode answers are extractive summaries of retrieved code, not LLM reasoning — labelled as such.
- In-memory store resets on restart; set `MONGO_URI` for persistence.
- Chat is request/response with a client typing effect, not token streaming (SSE is the next step).
