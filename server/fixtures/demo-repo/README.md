# ShopLite — Demo Store API

A small full-stack demo store used as RepoMind AI's bundled sample codebase.
It demonstrates a typical MERN structure so you can ask questions like
"Where is auth handled?" or "How do I add a new API route?" and get cited answers.

## Stack
- Backend: Node.js, Express, MongoDB with Mongoose, JWT authentication
- Frontend: React with hooks, fetch-based API client

## Structure
- `src/server.js` — Express app entry point, mounts routes and middleware
- `src/routes/auth.js` — register and login endpoints
- `src/routes/products.js` — product CRUD endpoints
- `src/middleware/auth.js` — JWT verification middleware (requireAuth)
- `src/models/User.js` / `src/models/Product.js` — Mongoose schemas
- `client/src/App.jsx` — React root component
- `client/src/api.js` — API client helpers
- `client/src/components/ProductCard.jsx` — product display component

## Running locally
1. `npm install`
2. Set `MONGO_URI` and `JWT_SECRET` in `.env`
3. `npm run dev` — API on http://localhost:5000
