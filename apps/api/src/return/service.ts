import crypto from 'node:crypto';
import { PoolClient } from 'pg';
import { pool, withTransaction } from '../db/client';
import { AppError } from '../http/errors';
import { ensureCommissions } from '../commission/service';

const returnSelect = `
  SELECT r.id, r.customer_id AS "customerId", r.order_item_id AS "orderItemId", r.quantity, r.reason, r.status,
         r.idempotency_key AS "idempotencyKey", r.created_at AS "createdAt", oi.order_id AS "orderId",
         oi.product_name AS "productName", oi.sku_code AS "skuCode", oi.unit_price AS "unitPrice"
  FROM returns r JOIN order_items oi ON oi.id = r.order_item_id`;

function mapReturn(row: Record<string, unknown>) {
  return { id: row.id, orderId: row.orderId, orderItemId: row.orderItemId, quantity: row.quantity, reason: row.reason, status: row.status, createdAt: row.createdAt, refund: row.refund ?? null, productName: row.productName, skuCode: row.skuCode };
}

async function returnForCustomer(db: PoolClient, customerId: string, returnId: string) {
  const result = await db.query(returnSelect + ` WHERE r.id = $1 AND r.customer_id = $2`, [returnId, customerId]);
  if (!result.rowCount) throw new AppError(404, 'NOT_FOUND', 'Resource not found');
  return mapReturn(result.rows[0]);
}

export async function requestReturn(customerId: string, input: { orderItemId: string; quantity: number; reason: string; idempotencyKey: string }) {
  return withTransaction(async (db) => {
    const existing = await db.query<{ id: string; customerId: string; orderItemId: string; quantity: number; reason: string }>(
      `SELECT id, customer_id AS "customerId", order_item_id AS "orderItemId", quantity, reason FROM returns WHERE idempotency_key = $1 FOR UPDATE`, [input.idempotencyKey]
    );
    if (existing.rowCount) {
      const row = existing.rows[0];
      if (row.customerId !== customerId || row.orderItemId !== input.orderItemId || row.quantity !== input.quantity || row.reason !== input.reason) throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Return key was used with different data');
      return { return: await returnForCustomer(db, customerId, row.id), idempotent: true };
    }
    const item = await db.query<{ orderId: string; quantity: number; unitPrice: string; status: string }>(
      `SELECT oi.order_id AS "orderId", oi.quantity, oi.unit_price AS "unitPrice", o.status
       FROM order_items oi JOIN orders o ON o.id = oi.order_id
       WHERE oi.id = $1 AND o.customer_id = $2 FOR UPDATE`, [input.orderItemId, customerId]
    );
    if (!item.rowCount) throw new AppError(404, 'NOT_FOUND', 'Resource not found');
    if (!['paid', 'delivered'].includes(item.rows[0].status)) throw new AppError(409, 'RETURN_NOT_ELIGIBLE', 'Only paid or delivered orders can be returned');
    const used = await db.query<{ quantity: string }>(
      `SELECT COALESCE(sum(quantity), 0)::text AS quantity FROM returns WHERE order_item_id = $1 AND status IN ('requested','approved','received','refunded')`, [input.orderItemId]
    );
    if (input.quantity > item.rows[0].quantity - Number(used.rows[0].quantity)) throw new AppError(409, 'RETURN_QUANTITY_EXCEEDED', 'Return quantity exceeds the remaining refundable quantity');
    const result = await db.query<{ id: string }>(
      `INSERT INTO returns(id, order_item_id, customer_id, quantity, reason, idempotency_key) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [crypto.randomUUID(), input.orderItemId, customerId, input.quantity, input.reason, input.idempotencyKey]
    );
    return { return: await returnForCustomer(db, customerId, result.rows[0].id), idempotent: false };
  });
}

export async function listCustomerReturns(customerId: string) {
  const result = await pool.query(returnSelect + ' WHERE r.customer_id = $1 ORDER BY r.created_at DESC', [customerId]);
  return result.rows.map(mapReturn);
}

export async function getCustomerReturn(customerId: string, returnId: string) {
  const result = await pool.query(returnSelect + ' WHERE r.id = $1 AND r.customer_id = $2', [returnId, customerId]);
  if (!result.rowCount) throw new AppError(404, 'NOT_FOUND', 'Resource not found');
  return mapReturn(result.rows[0]);
}

async function refundForReturn(db: PoolClient, returnId: string) {
  const result = await db.query(`SELECT id, return_id AS "returnId", amount, currency, commission_reversal AS "commissionReversal", status FROM refunds WHERE return_id = $1`, [returnId]);
  return result.rows[0] ?? null;
}

async function markOrderReturnedIfComplete(db: PoolClient, orderId: string) {
  const remaining = await db.query<{ remaining: string }>(
    `SELECT count(*) FILTER (WHERE oi.quantity > COALESCE((SELECT sum(r.quantity) FROM returns r WHERE r.order_item_id=oi.id AND r.status='refunded'),0))::text AS remaining
     FROM order_items oi WHERE oi.order_id = $1`, [orderId]
  );
  if (remaining.rows[0].remaining === '0') await db.query(`UPDATE orders SET status = 'returned', updated_at = now() WHERE id = $1 AND status IN ('paid','delivered')`, [orderId]);
}

export async function approveReturn(returnId: string) {
  return withTransaction(async (db) => {
    const current = await db.query<{ id: string; customerId: string; orderItemId: string; orderId: string; quantity: number; status: string; unitPrice: string; itemQuantity: number; orderStatus: string; currency: string; paymentId: string }>(
      `SELECT r.id, r.customer_id AS "customerId", r.order_item_id AS "orderItemId", r.quantity, r.status,
              oi.order_id AS "orderId", oi.unit_price AS "unitPrice", oi.quantity AS "itemQuantity", o.status AS "orderStatus", o.currency,
              (SELECT p.id FROM payments p WHERE p.order_id=o.id AND p.status='succeeded' ORDER BY p.created_at DESC LIMIT 1) AS "paymentId"
       FROM returns r JOIN order_items oi ON oi.id=r.order_item_id JOIN orders o ON o.id=oi.order_id
       WHERE r.id = $1 FOR UPDATE`, [returnId]
    );
    const row = current.rows[0];
    if (!row) throw new AppError(404, 'NOT_FOUND', 'Resource not found');
    if (row.status === 'refunded') return { refund: await refundForReturn(db, returnId), idempotent: true };
    if (row.status === 'rejected') throw new AppError(409, 'RETURN_NOT_APPROVABLE', 'Return was rejected');
    if (row.status !== 'requested' || !['paid', 'delivered'].includes(row.orderStatus) || !row.paymentId) throw new AppError(409, 'RETURN_NOT_APPROVABLE', 'Return is not eligible for approval');
    await ensureCommissions(db, row.orderId, row.currency);
    const commission = await db.query<{ id: string; commissionAmount: string; commissionRate: string }>(
      `SELECT id, commission_amount AS "commissionAmount", commission_rate AS "commissionRate" FROM commissions WHERE order_item_id = $1 FOR UPDATE`, [row.orderItemId]
    );
    if (!commission.rowCount) throw new AppError(500, 'COMMISSION_ERROR', 'Commission record is missing');
    const amount = Number(row.unitPrice) * row.quantity;
    const commissionReversal = Math.min(Number(commission.rows[0].commissionAmount), Number((amount * Number(commission.rows[0].commissionRate)).toFixed(2)));
    const refund = await db.query<{ id: string }>(
      `INSERT INTO refunds(return_id, order_item_id, payment_id, amount, currency, commission_reversal, provider_refund_id, idempotency_key, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'succeeded') RETURNING id`,
      [returnId, row.orderItemId, row.paymentId, amount.toFixed(2), row.currency, commissionReversal.toFixed(2), `mock_refund_${returnId}`, `return-${returnId}`]
    );
    const remainingCommission = Number(commission.rows[0].commissionAmount) - commissionReversal;
    await db.query(`UPDATE commissions SET commission_amount = $1, status = $2, updated_at = now() WHERE id = $3`, [remainingCommission.toFixed(2), remainingCommission === 0 ? 'cancelled' : 'pending', commission.rows[0].id]);
    await db.query(`UPDATE returns SET status = 'refunded', updated_at = now() WHERE id = $1`, [returnId]);
    await markOrderReturnedIfComplete(db, row.orderId);
    return { refund: { id: refund.rows[0].id, amount, currency: row.currency, commissionReversal }, idempotent: false };
  });
}

export async function rejectReturn(returnId: string) {
  return withTransaction(async (db) => {
    const current = await db.query<{ status: string }>('SELECT status FROM returns WHERE id = $1 FOR UPDATE', [returnId]);
    if (!current.rowCount) throw new AppError(404, 'NOT_FOUND', 'Resource not found');
    if (current.rows[0].status === 'rejected') return { status: 'rejected', idempotent: true };
    if (current.rows[0].status !== 'requested') throw new AppError(409, 'RETURN_NOT_REJECTABLE', 'Return is no longer requestable');
    await db.query(`UPDATE returns SET status='rejected', updated_at=now() WHERE id=$1`, [returnId]);
    return { status: 'rejected', idempotent: false };
  });
}

export async function listAdminReturns() {
  const result = await pool.query(returnSelect + ' ORDER BY r.created_at DESC');
  return result.rows.map(mapReturn);
}
