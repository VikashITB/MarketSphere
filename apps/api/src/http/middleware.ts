import { NextFunction, Request, RequestHandler, Response } from 'express';
import jwt from 'jsonwebtoken';
import { ZodError, ZodType } from 'zod';
import { env } from '../config/env';
import { currentAccount, Role } from '../auth/service';
import { AppError } from './errors';
import { pool } from '../db/client';

declare global {
  namespace Express { interface Request { requestId: string; user?: Awaited<ReturnType<typeof currentAccount>> } }
}

export const requestId: RequestHandler = (req, res, next) => {
  const id = req.header('X-Request-ID') || cryptoRandomId();
  req.requestId = id;
  res.setHeader('X-Request-ID', id);
  next();
};

const cryptoRandomId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

export function validate<T>(schema: ZodType<T>): RequestHandler {
  return (req, _res, next) => {
    try { req.body = schema.parse(req.body); next(); } catch (error) { next(error); }
  };
}

export const authenticate: RequestHandler = async (req, _res, next) => {
  try {
    const header = req.header('Authorization');
    if (!header?.startsWith('Bearer ')) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
    const payload = jwt.verify(header.slice(7), env.JWT_ACCESS_SECRET) as jwt.JwtPayload;
    if (typeof payload.sub !== 'string') throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
    req.user = await currentAccount(payload.sub);
    next();
  } catch (error) {
    next(error instanceof AppError ? error : new AppError(401, 'UNAUTHENTICATED', 'Authentication required'));
  }
};

export const requireRole = (...roles: Role[]): RequestHandler => (req, _res, next) => {
  if (!req.user) return next(new AppError(401, 'UNAUTHENTICATED', 'Authentication required'));
  if (!roles.includes(req.user.role)) return next(new AppError(403, 'FORBIDDEN', 'Insufficient permissions'));
  next();
};

export const sellerOwnership: RequestHandler = async (req, _res, next) => {
  try {
    if (!req.user) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
    if (req.user.role === 'admin') return next();
    const result = await pool.query('SELECT 1 FROM sellers WHERE id = $1 AND user_id = $2', [req.params.sellerId, req.user.id]);
    if (!result.rowCount) throw new AppError(404, 'NOT_FOUND', 'Resource not found');
    next();
  } catch (error) { next(error); }
};

export const customerOrderOwnership: RequestHandler = async (req, _res, next) => {
  try {
    if (!req.user) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
    if (req.user.role === 'admin') return next();
    const result = await pool.query('SELECT 1 FROM orders WHERE id = $1 AND customer_id = $2', [req.params.orderId, req.user.id]);
    if (!result.rowCount) throw new AppError(404, 'NOT_FOUND', 'Resource not found');
    next();
  } catch (error) { next(error); }
};

export function errorHandler(error: unknown, req: Request, res: Response, _next: NextFunction): void {
  const requestIdValue = req.requestId || 'unknown';
  if (error instanceof ZodError) {
    res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid request', requestId: requestIdValue } });
    return;
  }
  const appError = error instanceof AppError ? error : new AppError(500, 'INTERNAL_ERROR', 'Internal server error');
  res.status(appError.status).json({ error: { code: appError.code, message: appError.message, requestId: requestIdValue } });
}
