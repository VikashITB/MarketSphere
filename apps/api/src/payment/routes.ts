import crypto from 'node:crypto';
import express, { Request, Response, NextFunction, Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env';
import { AppError } from '../http/errors';
import { processMockPayment } from './service';
import { authenticate, requireRole, validate } from '../http/middleware';
import { pool } from '../db/client';

const eventSchema = z.object({
  id: z.string().min(1).max(200),
  type: z.enum(['payment.succeeded', 'payment.failed']),
  data: z.object({ orderId: z.guid(), paymentId: z.string().min(1).max(200).optional(), amount: z.number().nonnegative(), currency: z.string().length(3).regex(/^[A-Z]{3}$/) })
});

function signatureFor(raw: Buffer) {
  return crypto.createHmac('sha256', env.MOCK_PAYMENT_WEBHOOK_SECRET).update(raw).digest('hex');
}

export const mockPaymentRouter = Router();
mockPaymentRouter.post('/', express.raw({ type: 'application/json', limit: '32kb' }), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const supplied = req.header('X-Mock-Payment-Signature');
    const expected = signatureFor(req.body as Buffer);
    if (!supplied || supplied.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) throw new AppError(401, 'INVALID_SIGNATURE', 'Invalid payment signature');
    let payload: unknown;
    try { payload = JSON.parse((req.body as Buffer).toString('utf8')); } catch { throw new AppError(400, 'INVALID_EVENT', 'Invalid payment event'); }
    const event = eventSchema.parse(payload);
    const result = await processMockPayment(event);
    if (!result.accepted) throw new AppError(409, 'PAYMENT_REJECTED', 'Payment could not be applied to this order');
    res.json({ mock: true, duplicate: result.duplicate, orderId: result.orderId, paymentStatus: result.paymentStatus });
  } catch (error) { next(error); }
});

export { signatureFor };

export const mockPaymentSimulationRouter = Router();
mockPaymentSimulationRouter.post('/payments/mock/simulate', authenticate, requireRole('customer'), validate(z.object({ orderId: z.guid(), outcome: z.enum(['succeeded', 'failed']).default('succeeded') })), async (req, res, next) => {
  try {
    if (env.NODE_ENV === 'production') throw new AppError(404, 'NOT_FOUND', 'Resource not found');
    const order = await pool.query<{ total: string; currency: string }>('SELECT total, currency FROM orders WHERE id=$1 AND customer_id=$2', [req.body.orderId, req.user!.id]);
    if (!order.rowCount) throw new AppError(404, 'NOT_FOUND', 'Resource not found');
    const delivered = await fetch(`${env.PAYMENT_MOCK_SERVICE_URL}/simulate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-payment-mock-api-key': env.PAYMENT_MOCK_API_KEY },
      body: JSON.stringify({ orderId: req.body.orderId, amount: Number(order.rows[0].total), currency: order.rows[0].currency, outcome: req.body.outcome }),
      signal: AbortSignal.timeout(5000)
    });
    if (!delivered.ok) throw new AppError(409, 'PAYMENT_REJECTED', 'MOCK payment was rejected');
    res.json(await delivered.json());
  } catch (error) { next(error); }
});
