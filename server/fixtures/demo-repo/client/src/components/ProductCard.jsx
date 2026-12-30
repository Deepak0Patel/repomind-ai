// ProductCard displays one catalogue item. Price arrives in paise from the
// API and is formatted to rupees for display.
export default function ProductCard({ product }) {
  const price = (product.pricePaise / 100).toLocaleString('en-IN', {
    style: 'currency', currency: 'INR',
  });
  return (
    <article className="card">
      {product.imageUrl && <img src={product.imageUrl} alt={product.name} />}
      <h3>{product.name}</h3>
      <p>{product.description}</p>
      <strong>{price}</strong>
      <span>{product.stock > 0 ? 'In stock' : 'Out of stock'}</span>
    </article>
  );
}
