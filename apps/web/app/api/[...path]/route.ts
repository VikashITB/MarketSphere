import { NextRequest } from 'next/server';

const hopByHopHeaders = new Set(['connection', 'content-length', 'content-encoding', 'host', 'keep-alive', 'transfer-encoding', 'upgrade']);

async function proxy(request: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  const apiUrl = process.env.API_URL;
  if (!apiUrl) return Response.json({ error: 'API_URL is not configured' }, { status: 503 });

  const { path } = await context.params;
  const target = new URL(path.join('/'), `${apiUrl.replace(/\/$/, '')}/`);
  target.search = request.nextUrl.search;
  const headers = new Headers();
  request.headers.forEach((value, key) => { if (!hopByHopHeaders.has(key.toLowerCase())) headers.set(key, value); });
  const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.arrayBuffer();
  const upstream = await fetch(target, { method: request.method, headers, body, redirect: 'manual', cache: 'no-store' });
  const responseHeaders = new Headers();
  upstream.headers.forEach((value, key) => { if (!hopByHopHeaders.has(key.toLowerCase())) responseHeaders.set(key, value); });
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: responseHeaders });
}

export const GET = proxy;
export const HEAD = proxy;
export const POST = proxy;
export const PUT = proxy;
export const PATCH = proxy;
export const DELETE = proxy;
