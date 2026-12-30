import { Router } from 'express';
import Product from '../models/Product.js';
import { requireAuth, requireAdmin } from '../middleware/auth.js';

const router = Router();

// GET /api/products — public product listing with optional search query.
// To add a new API route, define it here (or in a new routes file) and
// mount the router in src/server.js with app.use('/api/...', router).
router.get('/', async (req, res, next) => {
  try {
    const filter = {};
    if (req.query.search) filter.name = { $regex: req.query.search, $options: 'i' };
    if (req.query.category) filter.category = req.query.category;
    const products = await Product.find(filter).sort({ createdAt: -1 }).limit(50);
    res.json({ products });
  } catch (err) { next(err); }
});

// GET /api/products/:id — single product detail.
router.get('/:id', async (req, res, next) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) return res.status(404).json({ error: 'Product not found' });
    res.json({ product });
  } catch (err) { next(err); }
});

// POST /api/products — admin-only product creation, protected by JWT auth.
router.post('/', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const product = await Product.create({ ...req.body, createdBy: req.userId });
    res.status(201).json({ product });
  } catch (err) { next(err); }
});

// DELETE /api/products/:id — admin-only delete.
router.delete('/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    await Product.findByIdAndDelete(req.params.id);
    res.status(204).end();
  } catch (err) { next(err); }
});

export default router;
