'use client';
import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { api, setAccessToken } from '@/lib/api';
import type { User } from '@/lib/types';
type Auth = { user?: User; loading: boolean; login: (email: string, password: string) => Promise<void>; register: (fullName: string, email: string, password: string) => Promise<void>; logout: () => Promise<void>; };
const Context = createContext<Auth | null>(null);
export function AuthProvider({ children }: { children: React.ReactNode }) { const [user, setUser] = useState<User>(); const [loading, setLoading] = useState(true);
  useEffect(() => { api<{ user: User; accessToken: string }>('/auth/refresh', { method: 'POST' }).then((data) => { setAccessToken(data.accessToken); setUser(data.user); }).catch(() => undefined).finally(() => setLoading(false)); }, []);
  const value = useMemo<Auth>(() => ({ user, loading, login: async (email, password) => { const data = await api<{ user: User; accessToken: string }>('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }, false); setAccessToken(data.accessToken); setUser(data.user); }, register: async (fullName, email, password) => { const data = await api<{ user: User; accessToken: string }>('/auth/register', { method: 'POST', body: JSON.stringify({ fullName, email, password }) }, false); setAccessToken(data.accessToken); setUser(data.user); }, logout: async () => { await api('/auth/logout', { method: 'POST' }, false).catch(() => undefined); setAccessToken(); setUser(undefined); } }), [user, loading]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useAuth() { const value = useContext(Context); if (!value) throw new Error('useAuth must be used inside AuthProvider'); return value; }
