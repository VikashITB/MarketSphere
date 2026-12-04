import express, { Request, Response } from 'express';
import { z } from 'zod';
import { env } from '../config/env';
import { login, logout, refresh, register, currentAccount } from '../auth/service';
import { AppError } from './errors';
import { authenticate, errorHandler, requireRole, requestId, validate } from './middleware';
import { catalogRouter } from '../catalog/routes';
import { reservationRouter } from '../reservation/routes';
import { orderRouter } from '../order/routes';
import { mockPaymentRouter, mockPaymentSimulationRouter } from '../payment/routes';
import { returnRouter } from '../return/routes';
import { recommendationRouter } from '../recommendation/routes';
import { cartRouter } from '../cart/routes';

const credentials = z.object({
  email: z.string().email().transform((value) => value.trim().toLowerCase()),
  password: z.string().min(8).max(128)
});
const registration = credentials.extend({ fullName: z.string().trim().min(1).max(120), role: z.string().optional() });

function refreshCookie(token: string): string {
  const secure = env.NODE_ENV === 'production' ? '; Secure' : '';
  // The browser talks to the API through the Next.js /api proxy. A /auth cookie
  // would not be sent to the browser-visible /api/auth/refresh path after a
  // full navigation, so scope the HttpOnly session cookie to the application.
  return `refresh_token=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${env.REFRESH_TOKEN_TTL_SECONDS}${secure}`;
}

function clearRefreshCookie(): string {
  return 'refresh_token=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0';
}

function readRefreshCookie(req: Request): string | undefined {
  const header = req.header('Cookie');
  const match = header?.split(';').map((part) => part.trim()).find((part) => part.startsWith('refresh_token='));
  return match ? decodeURIComponent(match.slice('refresh_token='.length)) : undefined;
}

function accountResponse(user: Awaited<ReturnType<typeof currentAccount>>) {
  return { id: user.id, fullName: user.fullName, email: user.email, role: user.role };
}

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(requestId);
  app.use('/webhooks/payments/mock', mockPaymentRouter);
  app.use(express.json({ limit: '32kb' }));
  app.use(mockPaymentSimulationRouter);

  app.get('/health', (_req, res) => res.json({ status: 'ok' }));

  app.post('/auth/register', validate(registration), async (req, res, next) => {
    try {
      const result = await register(req.body.fullName, req.body.email, req.body.password);
      res.setHeader('Set-Cookie', refreshCookie(result.tokens.refreshToken));
      res.status(201).json({ user: accountResponse(result.user), accessToken: result.tokens.accessToken });
    } catch (error) { next(error); }
  });

  app.post('/auth/login', validate(credentials), async (req, res, next) => {
    try {
      const result = await login(req.body.email, req.body.password);
      res.setHeader('Set-Cookie', refreshCookie(result.tokens.refreshToken));
      res.json({ user: accountResponse(result.user), accessToken: result.tokens.accessToken });
    } catch (error) { next(error); }
  });

  app.post('/auth/refresh', async (req, res, next) => {
    try {
      const token = readRefreshCookie(req);
      if (!token) throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token is invalid or expired');
      const result = await refresh(token);
      res.setHeader('Set-Cookie', refreshCookie(result.tokens.refreshToken));
      res.json({ user: accountResponse(result.user), accessToken: result.tokens.accessToken });
    } catch (error) { next(error); }
  });

  app.post('/auth/logout', async (req, res, next) => {
    try {
      await logout(readRefreshCookie(req));
      res.setHeader('Set-Cookie', clearRefreshCookie());
      res.status(204).send();
    } catch (error) { next(error); }
  });

  app.get('/auth/me', authenticate, (req, res) => res.json({ user: accountResponse(req.user!) }));
  app.get('/admin/check', authenticate, requireRole('admin'), (_req, res) => res.json({ authorized: true }));
  app.use(catalogRouter);
  app.use(cartRouter);
  app.use(reservationRouter);
  app.use(orderRouter);
  app.use(returnRouter);
  app.use(recommendationRouter);

  app.use((_req, _res, next) => next(new AppError(404, 'NOT_FOUND', 'Resource not found')));
  app.use(errorHandler);
  return app;
}

export const app = createApp();
