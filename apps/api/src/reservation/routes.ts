import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../http/errors';
import { authenticate, requireRole, validate, validateParams } from '../http/middleware';
import { cancelReservation, createReservation, getReservation, listReservations } from './service';

const createInput = z.object({ skuId: z.string().uuid(), quantity: z.coerce.number().int().positive() });
const reservationParams = z.object({ reservationId: z.string().uuid() });

export const reservationRouter = Router();
const customerOnly = [authenticate, requireRole('customer')];

reservationRouter.post('/checkout/reservations', ...customerOnly, validate(createInput), async (req, res, next) => {
  try {
    const idempotencyKey = req.header('Idempotency-Key');
    if (!idempotencyKey || idempotencyKey.length > 200) throw new AppError(400, 'VALIDATION_ERROR', 'Idempotency-Key header is required');
    const result = await createReservation(req.user!.id, { ...req.body, idempotencyKey });
    res.status(result.idempotent ? 200 : 201).json({ reservation: result.reservation });
  } catch (error) { next(error); }
});

reservationRouter.get('/reservations', ...customerOnly, async (req, res, next) => {
  try { res.json({ reservations: await listReservations(req.user!.id) }); } catch (error) { next(error); }
});

reservationRouter.get('/reservations/:reservationId', ...customerOnly, validateParams(reservationParams), async (req, res, next) => {
  try { res.json({ reservation: await getReservation(req.user!.id, req.params.reservationId as string) }); } catch (error) { next(error); }
});

reservationRouter.post('/reservations/:reservationId/cancel', ...customerOnly, validateParams(reservationParams), async (req, res, next) => {
  try { res.json({ reservation: (await cancelReservation(req.user!.id, req.params.reservationId as string)).reservation }); } catch (error) { next(error); }
});
