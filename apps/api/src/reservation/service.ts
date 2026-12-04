import crypto from 'node:crypto';
import { PoolClient } from 'pg';
import { env } from '../config/env';
import { pool, withTransaction } from '../db/client';
import { AppError } from '../http/errors';

export type ReservationRequest = { skuId: string; quantity: number; idempotencyKey: string };

const reservationSelect = `
  SELECT r.id, r.customer_id AS "customerId", r.sku_id AS "skuId", r.quantity, r.status,
         r.idempotency_key AS "idempotencyKey", r.expires_at AS "expiresAt", r.created_at AS "createdAt", r.order_id AS "orderId",
         p.name AS "productName", k.sku_code AS "skuCode"
  FROM reservations r JOIN skus k ON k.id = r.sku_id JOIN products p ON p.id = k.product_id`;

function mapReservation(row: Record<string, unknown>) {
  return {
    id: row.id, skuId: row.skuId, quantity: row.quantity, status: row.status,
    expiresAt: row.expiresAt, createdAt: row.createdAt,
    product: { name: row.productName, skuCode: row.skuCode }
  };
}

async function reservationById(db: PoolClient, customerId: string, reservationId: string) {
  const result = await db.query(reservationSelect + ' WHERE r.id = $1 AND r.customer_id = $2', [reservationId, customerId]);
  if (!result.rowCount) throw new AppError(404, 'NOT_FOUND', 'Resource not found');
  return mapReservation(result.rows[0]);
}

export async function createReservation(customerId: string, input: ReservationRequest) {
  return withTransaction(async (db) => {
    const reservationId = crypto.randomUUID();
    const inserted = await db.query<{ id: string }>(
      `INSERT INTO reservations(id, customer_id, sku_id, quantity, idempotency_key, expires_at)
       VALUES ($1, $2, $3, $4, $5, now() + ($6 * interval '1 second'))
       ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
      [reservationId, customerId, input.skuId, input.quantity, input.idempotencyKey, env.RESERVATION_TTL_SECONDS]
    );
    if (!inserted.rowCount) {
      const existing = await db.query<{ id: string; customerId: string; skuId: string; quantity: number }>(
        'SELECT id, customer_id AS "customerId", sku_id AS "skuId", quantity FROM reservations WHERE idempotency_key = $1', [input.idempotencyKey]
      );
      const row = existing.rows[0];
      if (!row || row.customerId !== customerId || row.skuId !== input.skuId || row.quantity !== input.quantity) {
        throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency key was used with different reservation data');
      }
      return { reservation: await reservationById(db, customerId, row.id), idempotent: true };
    }

    const updated = await db.query(
      `UPDATE skus k SET reserved_qty = k.reserved_qty + $1
       FROM products p JOIN sellers s ON s.id = p.seller_id JOIN users u ON u.id = s.user_id
       WHERE k.id = $2 AND k.product_id = p.id AND p.status = 'active' AND s.status = 'active' AND u.is_active = true
         AND k.stock_on_hand - k.reserved_qty >= $1
       RETURNING k.id, k.stock_on_hand AS "stockOnHand", k.reserved_qty AS "reservedQty"`,
      [input.quantity, input.skuId]
    );
    if (!updated.rowCount) throw new AppError(409, 'INSUFFICIENT_STOCK', 'Insufficient available stock');
    await db.query(
      `INSERT INTO stock_ledger(sku_id, quantity_delta, movement_type, reference_id, idempotency_key, created_by)
       VALUES ($1, $2, 'reservation', $3, $4, $5)`,
      [input.skuId, input.quantity, reservationId, `reservation-${input.idempotencyKey}`, customerId]
    );
    return { reservation: await reservationById(db, customerId, reservationId), idempotent: false };
  });
}

export async function listReservations(customerId: string) {
  const result = await pool.query(reservationSelect + ' WHERE r.customer_id = $1 ORDER BY r.created_at DESC', [customerId]);
  return result.rows.map(mapReservation);
}

export async function getReservation(customerId: string, reservationId: string) {
  const result = await pool.query(reservationSelect + ' WHERE r.id = $1 AND r.customer_id = $2', [reservationId, customerId]);
  if (!result.rowCount) throw new AppError(404, 'NOT_FOUND', 'Resource not found');
  return mapReservation(result.rows[0]);
}

export async function releaseLockedReservation(db: PoolClient, reservation: { id: string; customerId: string; skuId: string; quantity: number }, status: 'cancelled' | 'expired') {
  const updated = await db.query(
    `UPDATE skus SET reserved_qty = reserved_qty - $1
     WHERE id = $2 AND reserved_qty >= $1
     RETURNING reserved_qty AS "reservedQty"`, [reservation.quantity, reservation.skuId]
  );
  if (!updated.rowCount) throw new AppError(500, 'INVENTORY_INTEGRITY_ERROR', 'Reservation inventory is inconsistent');
  const movementKey = `reservation-release-${reservation.id}`;
  const movement = await db.query(
    `INSERT INTO stock_ledger(sku_id, quantity_delta, movement_type, reference_id, idempotency_key, created_by)
     VALUES ($1, $2, 'reservation_release', $3, $4, $5) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
    [reservation.skuId, -reservation.quantity, reservation.id, movementKey, reservation.customerId]
  );
  if (!movement.rowCount) throw new AppError(500, 'INVENTORY_INTEGRITY_ERROR', 'Reservation release was already recorded');
  await db.query('UPDATE reservations SET status = $1, updated_at = now() WHERE id = $2', [status, reservation.id]);
}

export async function cancelReservation(customerId: string, reservationId: string) {
  return withTransaction(async (db) => {
    const result = await db.query<{ id: string; customerId: string; skuId: string; quantity: number; status: string }>(
      `SELECT id, customer_id AS "customerId", sku_id AS "skuId", quantity, status FROM reservations WHERE id = $1 AND customer_id = $2 FOR UPDATE`, [reservationId, customerId]
    );
    const row = result.rows[0];
    if (!row) throw new AppError(404, 'NOT_FOUND', 'Resource not found');
    if (row.status === 'cancelled') return { reservation: await reservationById(db, customerId, reservationId), idempotent: true };
    if (row.status !== 'active') throw new AppError(409, 'RESERVATION_NOT_CANCELLABLE', 'Reservation is no longer active');
    await releaseLockedReservation(db, row, 'cancelled');
    return { reservation: await reservationById(db, customerId, reservationId), idempotent: false };
  });
}

export async function releaseExpiredReservations(batchSize = env.RESERVATION_WORKER_BATCH_SIZE) {
  return withTransaction(async (db) => {
    const result = await db.query<{ id: string; customerId: string; skuId: string; quantity: number; orderId: string | null }>(
      `SELECT id, customer_id AS "customerId", sku_id AS "skuId", quantity, order_id AS "orderId"
       FROM reservations WHERE status = 'active' AND expires_at <= now()
       ORDER BY expires_at, id LIMIT $1 FOR UPDATE SKIP LOCKED`, [batchSize]
    );
    for (const row of result.rows) {
      await releaseLockedReservation(db, row, 'expired');
      if (row.orderId) {
        const order = await db.query<{ id: string }>(`UPDATE orders SET status = 'cancelled', updated_at = now() WHERE id = $1 AND status = 'pending' RETURNING id`, [row.orderId]);
        if (order.rowCount) {
          const linked = await db.query<{ id: string; customerId: string; skuId: string; quantity: number }>(
            `SELECT id, customer_id AS "customerId", sku_id AS "skuId", quantity FROM reservations WHERE order_id = $1 AND status = 'active' FOR UPDATE`, [row.orderId]
          );
          for (const linkedReservation of linked.rows) await releaseLockedReservation(db, linkedReservation, 'expired');
        }
      }
    }
    return result.rowCount;
  });
}
