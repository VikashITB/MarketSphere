import { PoolClient } from 'pg';
import { pool, withTransaction } from '../db/client';
import { AppError } from '../http/errors';
import { consumeOrderReservations, releaseOrderReservations } from '../order/service';
import { ensureCommissions } from '../commission/service';

export type MockPaymentEvent = {
  id: string;
  type: 'payment.succeeded' | 'payment.failed';
  data: { orderId: string; paymentId?: string; amount: number; currency: string };
};

function amountMatches(expected: string, actual: number) {
  return Number(expected).toFixed(2) === actual.toFixed(2);
}

async function insertPayment(db: PoolClient, event: MockPaymentEvent, orderId: string, status: 'succeeded' | 'failed') {
  await db.query(
    `INSERT INTO payments(order_id, provider, provider_payment_id, provider_event_id, amount, currency, status)
     VALUES ($1, 'mock', $2, $3, $4, $5, $6)`,
    [orderId, event.data.paymentId ?? `mock-${event.id}`, event.id, event.data.amount.toFixed(2), event.data.currency, status]
  );
}

export async function processMockPayment(event: MockPaymentEvent) {
  return withTransaction(async (db) => {
    const knownEvent = await db.query<{ id: string; status: string; orderId: string }>(
      `SELECT id, status, order_id AS "orderId" FROM payments WHERE provider = 'mock' AND provider_event_id = $1`, [event.id]
    );
    if (knownEvent.rowCount) return { duplicate: true, accepted: true, orderId: knownEvent.rows[0].orderId, paymentStatus: knownEvent.rows[0].status };

    const orderResult = await db.query<{ id: string; customerId: string; status: string; total: string; currency: string }>(
      `SELECT id, customer_id AS "customerId", status, total, currency FROM orders WHERE id = $1 FOR UPDATE`, [event.data.orderId]
    );
    const order = orderResult.rows[0];
    if (!order) throw new AppError(404, 'NOT_FOUND', 'Order not found');
    const knownAfterLock = await db.query<{ id: string; status: string; orderId: string }>(
      `SELECT id, status, order_id AS "orderId" FROM payments WHERE provider = 'mock' AND provider_event_id = $1`, [event.id]
    );
    if (knownAfterLock.rowCount) return { duplicate: true, accepted: true, orderId: knownAfterLock.rows[0].orderId, paymentStatus: knownAfterLock.rows[0].status };
    if (!amountMatches(order.total, event.data.amount) || order.currency !== event.data.currency) throw new AppError(409, 'PAYMENT_MISMATCH', 'Payment amount or currency does not match the order');

    if (order.status !== 'pending') {
      await insertPayment(db, event, order.id, 'failed');
      return { duplicate: false, accepted: false, orderId: order.id, paymentStatus: 'failed' };
    }

    if (event.type === 'payment.failed') {
      await releaseOrderReservations(db, order.id, 'cancelled');
      await insertPayment(db, event, order.id, 'failed');
      await db.query(`UPDATE orders SET status = 'cancelled', updated_at = now() WHERE id = $1`, [order.id]);
      return { duplicate: false, accepted: true, orderId: order.id, paymentStatus: 'failed' };
    }

    const consumed = await consumeOrderReservations(db, order.id, order.customerId);
    if (!consumed) {
      await releaseOrderReservations(db, order.id, 'expired');
      await insertPayment(db, event, order.id, 'failed');
      await db.query(`UPDATE orders SET status = 'cancelled', updated_at = now() WHERE id = $1 AND status = 'pending'`, [order.id]);
      return { duplicate: false, accepted: false, orderId: order.id, paymentStatus: 'failed' };
    }
    await ensureCommissions(db, order.id, order.currency);
    await insertPayment(db, event, order.id, 'succeeded');
    await db.query(`UPDATE orders SET status = 'paid', updated_at = now() WHERE id = $1 AND status = 'pending'`, [order.id]);
    return { duplicate: false, accepted: true, orderId: order.id, paymentStatus: 'succeeded' };
  });
}
