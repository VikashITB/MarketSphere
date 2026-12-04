import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../http/errors';
import { authenticate, requireRole, validate, validateParams } from '../http/middleware';
import { approveReturn, getCustomerReturn, listAdminReturns, listCustomerReturns, rejectReturn, requestReturn } from './service';

const returnParams = z.object({ returnId: z.string().uuid() });
const requestInput = z.object({ orderItemId: z.string().uuid(), quantity: z.coerce.number().int().positive(), reason: z.string().trim().min(1).max(1000) });

export const returnRouter = Router();
returnRouter.post('/returns', authenticate, requireRole('customer'), validate(requestInput), async (req, res, next) => {
  try {
    const idempotencyKey = req.header('Idempotency-Key');
    if (!idempotencyKey || idempotencyKey.length > 200) throw new AppError(400, 'VALIDATION_ERROR', 'Idempotency-Key header is required');
    const result = await requestReturn(req.user!.id, { ...req.body, idempotencyKey });
    res.status(result.idempotent ? 200 : 201).json({ return: result.return });
  } catch (error) { next(error); }
});
returnRouter.get('/returns', authenticate, requireRole('customer'), async (req, res, next) => {
  try { res.json({ returns: await listCustomerReturns(req.user!.id) }); } catch (error) { next(error); }
});
returnRouter.get('/returns/:returnId', authenticate, requireRole('customer'), validateParams(returnParams), async (req, res, next) => {
  try { res.json({ return: await getCustomerReturn(req.user!.id, req.params.returnId as string) }); } catch (error) { next(error); }
});

returnRouter.get('/admin/returns', authenticate, requireRole('admin'), async (_req, res, next) => {
  try { res.json({ returns: await listAdminReturns() }); } catch (error) { next(error); }
});
returnRouter.post('/admin/returns/:returnId/approve', authenticate, requireRole('admin'), validateParams(returnParams), async (req, res, next) => {
  try { res.json({ refund: (await approveReturn(req.params.returnId as string)).refund }); } catch (error) { next(error); }
});
returnRouter.post('/admin/returns/:returnId/reject', authenticate, requireRole('admin'), validateParams(returnParams), async (req, res, next) => {
  try { res.json(await rejectReturn(req.params.returnId as string)); } catch (error) { next(error); }
});
