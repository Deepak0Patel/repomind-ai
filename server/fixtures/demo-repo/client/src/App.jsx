import { useEffect, useState } from 'react';
import { api } from './api.js';
import ProductCard from './components/ProductCard.jsx';

// ShopLite root component: loads the product catalogue, supports search,
// and renders a grid of ProductCard components.
export default function App() {
  const [products, setProducts] = useState([]);
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    api.listProducts(search)
      .then((data) => setProducts(data.products))
      .catch((err) => setError(err.message));
  }, [search]);

  return (
    <main>
      <header>
        <h1>ShopLite</h1>
        <input
          aria-label="Search products"
          placeholder="Search products…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </header>
      {error && <p role="alert">{error}</p>}
      <section className="grid">
        {products.map((p) => <ProductCard key={p._id} product={p} />)}
      </section>
    </main>
  );
}
