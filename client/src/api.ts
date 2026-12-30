const API_URL = (import.meta.env.VITE_API_URL as string | undefined) || '';

export interface User { id: string; name: string; email: string }
export interface RepoStats { fileCount: number; chunkCount: number; totalLines: number; languages: Record<string, number>; retrievalMode: string }
export interface Repo {
  id: string; name: string; fullName: string; url: string; description: string;
  status: 'pending' | 'indexing' | 'ready' | 'failed'; error: string | null;
  isDemo: boolean; stats: RepoStats | null; files: string[]; createdAt: string;
}
export interface Citation { path: string; startLine: number; endLine: number; language: string; score: number; snippet: string }
export interface Message { id: string; role: 'user' | 'assistant'; content: string; citations: Citation[]; mode?: string; createdAt: string }
export interface Architecture {
  stack: string[]; topFolders: Record<string, number>; entryPoints: string[];
  routeFiles: string[]; modelFiles: string[]; componentFiles: string[];
  readmeExcerpt: string; summary: string;
}

export const tokenStore = {
  get: () => localStorage.getItem('repomind_token'),
  set: (t: string) => localStorage.setItem('repomind_token', t),
  clear: () => localStorage.removeItem('repomind_token'),
};

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = tokenStore.get();
  const res = await fetch(`${API_URL}${path}`, {
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...options,
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data as T;
}

export const api = {
  health: () => request<{ status: string; aiMode: string; retrievalMode: string; store: string }>('/api/health'),
  register: (name: string, email: string, password: string) =>
    request<{ token: string; user: User }>('/api/auth/register', { method: 'POST', body: JSON.stringify({ name, email, password }) }),
  login: (email: string, password: string) =>
    request<{ token: string; user: User }>('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }),
  demo: () => request<{ token: string; user: User; demoRepoId: string }>('/api/auth/demo', { method: 'POST' }),
  me: () => request<{ user: User }>('/api/me'),
  listRepos: () => request<{ repos: Repo[] }>('/api/repos'),
  addRepo: (url: string) => request<{ repo: Repo }>('/api/repos', { method: 'POST', body: JSON.stringify({ url }) }),
  addDemoRepo: () => request<{ repo: Repo }>('/api/repos/demo', { method: 'POST' }),
  getRepo: (id: string) => request<{ repo: Repo }>(`/api/repos/${id}`),
  repoStatus: (id: string) => request<{ status: Repo['status']; error: string | null }>(`/api/repos/${id}/status`),
  deleteRepo: (id: string) => request<void>(`/api/repos/${id}`, { method: 'DELETE' }),
  architecture: (id: string) => request<{ architecture: Architecture; mode: string }>(`/api/repos/${id}/architecture`),
  messages: (id: string) => request<{ messages: Message[] }>(`/api/repos/${id}/messages`),
  suggestions: (id: string) => request<{ suggestedQuestions: string[] }>(`/api/repos/${id}/suggestions`),
  chat: (id: string, question: string) =>
    request<{ answer: string; citations: Citation[]; retrievalMode: string; answerMode: string; suggestedQuestions: string[] }>(
      `/api/repos/${id}/chat`, { method: 'POST', body: JSON.stringify({ question }) }),
};
