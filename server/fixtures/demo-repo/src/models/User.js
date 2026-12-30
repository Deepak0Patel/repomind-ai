import mongoose from 'mongoose';

// User model: credentials are never stored in plain text — only the bcrypt
// passwordHash created in routes/auth.js. Role drives admin authorisation.
const userSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  email: { type: String, required: true, unique: true, lowercase: true },
  passwordHash: { type: String, required: true },
  role: { type: String, enum: ['customer', 'admin'], default: 'customer' },
}, { timestamps: true });

export default mongoose.model('User', userSchema);
