import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import apiRouter from './routes/api.js';
import { initStore } from './store.js';

const app = express();
app.set('trust proxy', 1);
app.use(helmet());
app.use(cors({ origin: process.env.CLIENT_URL ? process.env.CLIENT_URL.split(',').map((s) => s.trim()) : true }));
app.use(express.json({ limit: '1mb' }));
app.use('/api', rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false }));
app.use('/api/chat', rateLimit({ windowMs: 60_000, limit: 30 }));
app.use('/api', apiRouter);
app.get('/', (req, res) => res.json({ service: 'RepoMind AI API', health: '/api/health' }));
app.use((req, res) => res.status(404).json({ error: 'Not found' }));
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

const PORT = process.env.PORT || 5000;
initStore()
  .then((mode) => app.listen(PORT, () => console.log(`RepoMind API on :${PORT} (store: ${mode}, AI: ${process.env.GEMINI_API_KEY ? 'gemini' : 'demo-local'})`)))
  .catch((err) => { console.error('Failed to initialise store', err); process.exit(1); });

export default app;
