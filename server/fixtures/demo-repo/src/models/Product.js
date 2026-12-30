import mongoose from 'mongoose';

// Product model for the ShopLite catalogue. Prices are stored in paise
// (integer) to avoid floating-point rounding on money.
const productSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  description: String,
  pricePaise: { type: Number, required: true, min: 0 },
  category: { type: String, index: true },
  stock: { type: Number, default: 0 },
  imageUrl: String,
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });

productSchema.virtual('priceRupees').get(function () {
  return this.pricePaise / 100;
});

export default mongoose.model('Product', productSchema);
