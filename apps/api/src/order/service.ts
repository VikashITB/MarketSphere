import crypto from 'node:crypto';
import { PoolClient } from 'pg';
import { pool, withTransaction } from '../db/client';
import { AppError } from '../http/errors';
import { releaseLockedReservation } from '../reservation/service';

export type CheckoutRequest = { reservationIds: string[]; idempotencyKey: string };

const orderItemsJson = `COALESCE(jsonb_agg(jsonb_build_object(
  'id', oi.id, 'sellerId', oi.seller_id, 'productId', oi.product_id, 'skuId', oi.sku_id,
  'productName', oi.product_name, 'skuCode', oi.sku_code, 'unitPrice', oi.unit_price,
  'quantity', oi.quantity, 'lineTotal', oi.line_total, 'commissionRate', oi.commission_rate
) ORDER BY oi.id) FILTER (WHERE oi.id IS NOT NULL), '[]'::jsonb)`;

function mapOrder(row: Record<string, unknown>) {
  return {
    id: row.id, orderNumber: row.orderNumber, customerId: row.customerId, status: row.status,
    currency: row.currency, subtotal: row.subtotal, total: row.total, createdAt: row.createdAt, updatedAt: row.updatedAt,
    items: row.items ?? []
  };
}

async function orderForCustomer(db: PoolClient, customerId: string, orderId: string) {
  const result = await db.query(
    `SELECT o.id, o.order_number AS "orderNumber", o.customer_id AS "customerId", o.status, o.currency,
            o.subtotal, o.total, o.created_at AS "createdAt", o.updated_at AS "updatedAt", ${orderItemsJson} AS items
     FROM orders o LEFT JOIN order_items oi ON oi.order_id = o.id
     WHERE o.id = $1 AND o.customer_id = $2 GROUP BY o.id`, [orderId, customerId]
  );
  if (!result.rowCount) throw new AppError(404, 'NOT_FOUND', 'Resource not found');
  return mapOrder(result.rows[0]);
}

async function orderForCustomerPool(customerId: string, orderId: string) {
  const result = await pool.query(
    `SELECT o.id, o.order_number AS "orderNumber", o.customer_id AS "customerId", o.status, o.currency,
            o.subtotal, o.total, o.created_at AS "createdAt", o.updated_at AS "updatedAt", ${orderItemsJson} AS items
     FROM orders o LEFT JOIN order_items oi ON oi.order_id = o.id
     WHERE o.id = $1 AND o.customer_id = $2 GROUP BY o.id`, [orderId, customerId]
  );
  if (!result.rowCount) throw new AppError(404, 'NOT_FOUND', 'Resource not found');
  return mapOrder(result.rows[0]);
}

function sameIds(left: string[], right: string[]) {
  return left.length === right.length && [...left].sort().every((value, index) => value === [...right].sort()[index]);
}

export async function checkout(customerId: string, input: CheckoutRequest) {
  return withTransaction(async (db) => {
    const existing = await db.query<{ id: string; customerId: string }>(
      'SELECT id, customer_id AS "customerId" FROM orders WHERE checkout_idempotency_key = $1 FOR UPDATE', [input.idempotencyKey]
    );
    if (existing.rowCount) {
      if (existing.rows[0].customerId !== customerId) throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Checkout key belongs to another customer');
      const linked = await db.query<{ id: string }>('SELECT id FROM reservations WHERE order_id = $1 ORDER BY id', [existing.rows[0].id]);
      if (!sameIds(input.reservationIds, linked.rows.map((row) => row.id))) throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Checkout key was used with different reservations');
      return { order: await orderForCustomer(db, customerId, existing.rows[0].id), idempotent: true };
    }

    const reservations = await db.query<{
      id: string; skuId: string; quantity: number; status: string; expiresAt: Date; productId: string; productName: string;
      skuCode: string; price: string; currency: string; sellerId: string; commissionRate: string;
    }>(
      `SELECT r.id, r.sku_id AS "skuId", r.quantity, r.status, r.expires_at AS "expiresAt", p.id AS "productId", p.name AS "productName",
              k.sku_code AS "skuCode", k.price, k.currency, s.id AS "sellerId", s.commission_rate AS "commissionRate"
       FROM reservations r JOIN skus k ON k.id = r.sku_id JOIN products p ON p.id = k.product_id
       JOIN sellers s ON s.id = p.seller_id
       WHERE r.customer_id = $1 AND r.id = ANY($2::uuid[]) ORDER BY k.id FOR UPDATE`, [customerId, input.reservationIds]
    );
    if (reservations.rowCount !== input.reservationIds.length) throw new AppError(404, 'NOT_FOUND', 'Reservation not found');
    if (reservations.rows.some((row) => row.status !== 'active' || row.expiresAt.getTime() <= Date.now())) throw new AppError(409, 'RESERVATION_NOT_ACTIVE', 'All reservations must be active and unexpired');
    const currencies = new Set(reservations.rows.map((row) => row.currency));
    if (currencies.size !== 1) throw new AppError(409, 'CURRENCY_MISMATCH', 'All checkout items must use the same currency');
    const subtotal = reservations.rows.reduce((sum, row) => sum + Number(row.price) * row.quantity, 0);
    const orderId = crypto.randomUUID();
    const orderNumber = `MS-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    await db.query(
      `INSERT INTO orders(id, customer_id, order_number, checkout_idempotency_key, status, currency, subtotal, total)
       VALUES ($1, $2, $3, $4, 'pending', $5, $6, $6)`,
      [orderId, customerId, orderNumber, input.idempotencyKey, reservations.rows[0].currency, subtotal.toFixed(2)]
    );
    for (const row of reservations.rows) {
      const lineTotal = (Number(row.price) * row.quantity).toFixed(2);
      await db.query(
        `INSERT INTO order_items(order_id, seller_id, product_id, sku_id, product_name, sku_code, unit_price, quantity, line_total, commission_rate)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [orderId, row.sellerId, row.productId, row.skuId, row.productName, row.skuCode, row.price, row.quantity, lineTotal, row.commissionRate]
      );
    }
    await db.query('UPDATE reservations SET order_id = $1, updated_at = now() WHERE id = ANY($2::uuid[]) AND customer_id = $3', [orderId, input.reservationIds, customerId]);
    return { order: await orderForCustomer(db, customerId, orderId), idempotent: false };
  });
}

export async function listCustomerOrders(customerId: string, page: number, limit: number) {
  const count = await pool.query<{ count: string }>('SELECT count(*)::text AS count FROM orders WHERE customer_id = $1', [customerId]);
  const result = await pool.query(
    `SELECT o.id, o.order_number AS "orderNumber", o.customer_id AS "customerId", o.status, o.currency, o.subtotal, o.total,
            o.created_at AS "createdAt", o.updated_at AS "updatedAt", ${orderItemsJson} AS items
     FROM orders o LEFT JOIN order_items oi ON oi.order_id = o.id WHERE o.customer_id = $1 GROUP BY o.id
     ORDER BY o.created_at DESC LIMIT $2 OFFSET $3`, [customerId, limit, (page - 1) * limit]
  );
  return { orders: result.rows.map(mapOrder), total: Number(count.rows[0].count), page, limit, totalPages: Math.ceil(Number(count.rows[0].count) / limit) };
}

export async function getCustomerOrder(customerId: string, orderId: string) { return orderForCustomerPool(customerId, orderId); }

export async function listSellerOrders(sellerId: string, page: number, limit: number) {
  const count = await pool.query<{ count: string }>(`SELECT count(DISTINCT o.id)::text AS count FROM orders o JOIN order_items oi ON oi.order_id=o.id WHERE oi.seller_id = $1`, [sellerId]);
  const result = await pool.query(
    `SELECT o.id, o.order_number AS "orderNumber", o.status, o.currency, o.created_at AS "createdAt", o.updated_at AS "updatedAt",
            ${orderItemsJson.replace("FILTER (WHERE oi.id IS NOT NULL)", 'FILTER (WHERE oi.id IS NOT NULL AND oi.seller_id = $1)')} AS items
     FROM orders o JOIN order_items own ON own.order_id=o.id LEFT JOIN order_items oi ON oi.order_id=o.id
     WHERE own.seller_id = $1 GROUP BY o.id ORDER BY o.created_at DESC LIMIT $2 OFFSET $3`, [sellerId, limit, (page - 1) * limit]
  );
  return { orders: result.rows.map(mapOrder), total: Number(count.rows[0].count), page, limit, totalPages: Math.ceil(Number(count.rows[0].count) / limit) };
}

export async function listAdminOrders(page: number, limit: number) {
  const count = await pool.query<{ count: string }>('SELECT count(*)::text AS count FROM orders');
  const result = await pool.query(
    `SELECT o.id, o.order_number AS "orderNumber", o.customer_id AS "customerId", o.status, o.currency, o.subtotal, o.total,
            o.created_at AS "createdAt", o.updated_at AS "updatedAt", ${orderItemsJson} AS items
     FROM orders o LEFT JOIN order_items oi ON oi.order_id=o.id GROUP BY o.id ORDER BY o.created_at DESC LIMIT $1 OFFSET $2`, [limit, (page - 1) * limit]
  );
  return { orders: result.rows.map(mapOrder), total: Number(count.rows[0].count), page, limit, totalPages: Math.ceil(Number(count.rows[0].count) / limit) };
}

const transitions: Record<string, string[]> = { pending: ['cancelled'], paid: ['shipped'], shipped: ['delivered'] };

export async function transitionOrder(orderId: string, status: 'shipped' | 'delivered' | 'cancelled') {
  return withTransaction(async (db) => {
    const current = await db.query<{ status: string; customerId: string }>('SELECT status, customer_id AS "customerId" FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    if (!current.rowCount) throw new AppError(404, 'NOT_FOUND', 'Resource not found');
    if (!transitions[current.rows[0].status]?.includes(status)) throw new AppError(409, 'INVALID_ORDER_TRANSITION', `Cannot transition order from ${current.rows[0].status} to ${status}`);
    if (status === 'cancelled') await releaseOrderReservations(db, orderId, 'cancelled');
    await db.query('UPDATE orders SET status = $1, updated_at = now() WHERE id = $2', [status, orderId]);
    const result = await db.query('SELECT id, order_number AS "orderNumber", status, customer_id AS "customerId" FROM orders WHERE id = $1', [orderId]);
    return result.rows[0];
  });
}

export async function consumeOrderReservations(db: PoolClient, orderId: string, customerId: string) {
  const reservations = await db.query<{ id: string; skuId: string; quantity: number; status: string; expiresAt: Date }>(
    `SELECT id, sku_id AS "skuId", quantity, status, expires_at AS "expiresAt" FROM reservations WHERE order_id = $1 AND customer_id = $2 ORDER BY sku_id FOR UPDATE`, [orderId, customerId]
  );
  if (!reservations.rowCount || reservations.rows.some((row) => row.status !== 'active' || row.expiresAt.getTime() <= Date.now())) return false;
  for (const reservation of reservations.rows) {
    const updated = await db.query(
      `UPDATE skus SET stock_on_hand = stock_on_hand - $1, reserved_qty = reserved_qty - $1
       WHERE id = $2 AND stock_on_hand >= $1 AND reserved_qty >= $1 RETURNING id`, [reservation.quantity, reservation.skuId]
    );
    if (!updated.rowCount) throw new AppError(409, 'INSUFFICIENT_STOCK', 'Inventory is no longer available');
    const sale = await db.query(
      `INSERT INTO stock_ledger(sku_id, quantity_delta, movement_type, reference_id, idempotency_key, created_by)
       VALUES ($1, $2, 'sale', $3, $4, $5) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
      [reservation.skuId, -reservation.quantity, orderId, `order-sale-${orderId}-${reservation.id}`, customerId]
    );
    if (!sale.rowCount) throw new AppError(500, 'INVENTORY_INTEGRITY_ERROR', 'Sale movement was already recorded');
    await db.query(`UPDATE reservations SET status = 'converted', updated_at = now() WHERE id = $1`, [reservation.id]);
  }
  return true;
}

export async function releaseOrderReservations(db: PoolClient, orderId: string, status: 'cancelled' | 'expired') {
  const reservations = await db.query<{ id: string; customerId: string; skuId: string; quantity: number; status: string }>(
    `SELECT id, customer_id AS "customerId", sku_id AS "skuId", quantity, status FROM reservations WHERE order_id = $1 FOR UPDATE`, [orderId]
  );
  for (const reservation of reservations.rows) if (reservation.status === 'active') await releaseLockedReservation(db, reservation, status);
}
