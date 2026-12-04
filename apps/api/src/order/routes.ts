import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requireActiveSeller, requireRole, validate, validateParams, validateQuery } from '../http/middleware';
import { AppError } from '../http/errors';
import { checkout, getCustomerOrder, listAdminOrders, listCustomerOrders, listSellerOrders, transitionOrder } from './service';

const orderParams = z.object({ orderId: z.string().uuid() });
const pageQuery = z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(50).default(20) });
const checkoutInput = z.object({ reservationIds: z.array(z.string().uuid()).min(1).max(50).refine((ids) => new Set(ids).size === ids.length, 'reservationIds must be unique') });
const statusInput = z.object({ status: z.enum(['shipped', 'delivered', 'cancelled']) });

export const orderRouter = Router();

orderRouter.post('/checkout', authenticate, requireRole('customer'), validate(checkoutInput), async (req, res, next) => {
  try {
    const idempotencyKey = req.header('Idempotency-Key');
    if (!idempotencyKey || idempotencyKey.length > 200) throw new AppError(400, 'VALIDATION_ERROR', 'Idempotency-Key header is required');
    const result = await checkout(req.user!.id, { ...req.body, idempotencyKey });
    res.status(result.idempotent ? 200 : 201).json({ order: result.order });
  } catch (error) { next(error); }
});

orderRouter.get('/orders', authenticate, requireRole('customer'), validateQuery(pageQuery), async (req, res, next) => {
  try { res.json(await listCustomerOrders(req.user!.id, (req.validatedQuery as z.infer<typeof pageQuery>).page, (req.validatedQuery as z.infer<typeof pageQuery>).limit)); } catch (error) { next(error); }
});
orderRouter.get('/orders/:orderId', authenticate, requireRole('customer'), validateParams(orderParams), async (req, res, next) => {
  try { res.json({ order: await getCustomerOrder(req.user!.id, req.params.orderId as string) }); } catch (error) { next(error); }
});

orderRouter.get('/seller/orders', authenticate, requireRole('seller'), requireActiveSeller, validateQuery(pageQuery), async (req, res, next) => {
  try { const query = req.validatedQuery as z.infer<typeof pageQuery>; res.json(await listSellerOrders(req.sellerId!, query.page, query.limit)); } catch (error) { next(error); }
});

orderRouter.get('/admin/orders', authenticate, requireRole('admin'), validateQuery(pageQuery), async (req, res, next) => {
  try { const query = req.validatedQuery as z.infer<typeof pageQuery>; res.json(await listAdminOrders(query.page, query.limit)); } catch (error) { next(error); }
});
orderRouter.patch('/admin/orders/:orderId/status', authenticate, requireRole('admin'), validateParams(orderParams), validate(statusInput), async (req, res, next) => {
  try { res.json({ order: await transitionOrder(req.params.orderId as string, req.body.status) }); } catch (error) { next(error); }
});
