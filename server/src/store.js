import mongoose from 'mongoose';
import crypto from 'node:crypto';

/**
 * Persistence abstraction with two interchangeable backends:
 *  - MongoDB via Mongoose when MONGO_URI is set (production / Atlas)
 *  - In-memory Maps when it is not (local demo, zero setup)
 * Both expose the same async API so routes never care which is active.
 * NOTE: in-memory data resets on restart — fine for demos, not production.
 */
const id = () => crypto.randomUUID();
let mode = 'memory';

const mem = { users: new Map(), repos: new Map(), chunks: new Map(), messages: new Map() };

const schemas = {
  users: new mongoose.Schema({ _id: String, name: String, email: { type: String, index: true }, passwordHash: String, createdAt: Date }, { versionKey: false }),
  repos: new mongoose.Schema({ _id: String, ownerId: { type: String, index: true }, name: String, fullName: String, url: String, description: String, status: String, error: String, isDemo: Boolean, stats: mongoose.Schema.Types.Mixed, files: [String], architecture: mongoose.Schema.Types.Mixed, createdAt: Date, updatedAt: Date }, { versionKey: false }),
  chunks: new mongoose.Schema({ _id: String, repoId: { type: String, index: true }, path: String, language: String, startLine: Number, endLine: Number, text: String, embedding: [Number] }, { versionKey: false }),
  messages: new mongoose.Schema({ _id: String, repoId: { type: String, index: true }, ownerId: String, role: String, content: String, citations: mongoose.Schema.Types.Mixed, mode: String, createdAt: Date }, { versionKey: false }),
};
const models = {};

export async function initStore() {
  if (process.env.MONGO_URI) {
    await mongoose.connect(process.env.MONGO_URI);
    for (const [name, schema] of Object.entries(schemas)) {
      models[name] = mongoose.models[name] || mongoose.model(name, schema, name);
    }
    mode = 'mongodb';
  }
  return mode;
}
export const storeMode = () => mode;

async function create(coll, doc) {
  const record = { _id: id(), createdAt: new Date(), ...doc };
  if (mode === 'mongodb') await models[coll].create(record);
  else mem[coll].set(record._id, record);
  return record;
}
async function find(coll, filter = {}) {
  if (mode === 'mongodb') return models[coll].find(filter).lean();
  return [...mem[coll].values()].filter((r) => Object.entries(filter).every(([k, v]) => r[k] === v));
}
async function findOne(coll, filter) {
  const rows = await find(coll, filter);
  return rows[0] || null;
}
async function update(coll, _id, patch) {
  if (mode === 'mongodb') return models[coll].findByIdAndUpdate(_id, { ...patch, updatedAt: new Date() }, { new: true }).lean();
  const existing = mem[coll].get(_id);
  if (!existing) return null;
  const next = { ...existing, ...patch, updatedAt: new Date() };
  mem[coll].set(_id, next);
  return next;
}
async function removeWhere(coll, filter) {
  if (mode === 'mongodb') { await models[coll].deleteMany(filter); return; }
  for (const [k, v] of mem[coll]) {
    if (Object.entries(filter).every(([f, val]) => v[f] === val)) mem[coll].delete(k);
  }
}

export const store = {
  createUser: (doc) => create('users', doc),
  userByEmail: (email) => findOne('users', { email }),
  userById: (_id) => findOne('users', { _id }),
  createRepo: (doc) => create('repos', doc),
  repoById: (_id) => findOne('repos', { _id }),
  reposByOwner: (ownerId) => find('repos', { ownerId }),
  updateRepo: (_id, patch) => update('repos', _id, patch),
  deleteRepo: async (_id) => {
    await removeWhere('chunks', { repoId: _id });
    await removeWhere('messages', { repoId: _id });
    await removeWhere('repos', { _id });
  },
  addChunks: async (chunks) => {
    if (mode === 'mongodb') {
      const docs = chunks.map((c) => ({ _id: id(), ...c }));
      await models.chunks.insertMany(docs);
      return docs;
    }
    return Promise.all(chunks.map((c) => create('chunks', c)));
  },
  chunksByRepo: (repoId) => find('chunks', { repoId }),
  addMessage: (doc) => create('messages', doc),
  messagesByRepo: async (repoId) => (await find('messages', { repoId })).sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt)),
};
