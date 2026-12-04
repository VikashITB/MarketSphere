let accessToken: string | undefined;
export function setAccessToken(token?: string) { accessToken = token; }
export async function api<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
  const headers = new Headers(init.headers); if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json'); if (accessToken) headers.set('authorization', `Bearer ${accessToken}`);
  const response = await fetch(`/api${path}`, { ...init, headers, credentials: 'include' });
  if (response.status === 401 && retry && path !== '/auth/refresh') { const refreshed = await fetch('/api/auth/refresh', { method: 'POST', credentials: 'include' }); if (refreshed.ok) { const data = await refreshed.json(); setAccessToken(data.accessToken); return api<T>(path, init, false); } }
  if (!response.ok) { const body = await response.json().catch(() => ({})); throw new Error(body.error?.message || body.message || 'Something went wrong'); }
  if (response.status === 204) return undefined as T; return response.json();
}
export const money = (value: number | string, currency = 'INR') => new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(Number(value));
