// API client helpers for the ShopLite frontend. The JWT from login is kept
// in localStorage and attached as a Bearer token on protected requests.
const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000';

async function request(path, options = {}) {
  const token = localStorage.getItem('shoplite_token');
  const res = await fetch(`${API_URL}${path}`, {
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...options,
  });
  if (!res.ok) throw new Error((await res.json()).error || 'Request failed');
  return res.status === 204 ? null : res.json();
}

export const api = {
  login: (email, password) => request('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }),
  register: (name, email, password) => request('/api/auth/register', { method: 'POST', body: JSON.stringify({ name, email, password }) }),
  listProducts: (search = '') => request(`/api/products${search ? `?search=${encodeURIComponent(search)}` : ''}`),
  createProduct: (product) => request('/api/products', { method: 'POST', body: JSON.stringify(product) }),
};
