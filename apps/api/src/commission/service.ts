import { PoolClient } from 'pg';
import { z } from 'zod';
import { env } from '../config/env';

const calculation = z.object({ gross_amount: z.number().nonnegative(), commission_rate: z.number().min(0).max(1), commission_amount: z.number().nonnegative(), currency: z.string().length(3) });

function fallback(grossAmount: number, rate: number, currency: string) {
  return { gross_amount: Number(grossAmount.toFixed(2)), commission_rate: rate, commission_amount: Number((grossAmount * rate).toFixed(2)), currency };
}

export async function calculateCommission(grossAmount: number, rate: number, currency: string, serviceUrl = env.COMMISSION_SERVICE_URL) {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), env.COMMISSION_SERVICE_TIMEOUT_MS);
    try {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (env.ANALYTICS_API_KEY) headers['x-analytics-key'] = env.ANALYTICS_API_KEY;
      const response = await fetch(`${serviceUrl}/commission/calculate`, { method: 'POST', headers, body: JSON.stringify({ gross_amount: grossAmount, commission_rate: rate, currency }), signal: controller.signal });
      if (!response.ok) throw new Error('commission service unavailable');
      return calculation.parse(await response.json());
    } finally { clearTimeout(timeout); }
  } catch { return fallback(grossAmount, rate, currency); }
}

export async function ensureCommissions(db: PoolClient, orderId: string, currency = 'INR') {
  const items = await db.query<{ id: string; unitPrice: string; quantity: number; commissionRate: string; sellerId: string }>(
    `SELECT id, unit_price AS "unitPrice", quantity, commission_rate AS "commissionRate", seller_id AS "sellerId" FROM order_items WHERE order_id = $1 ORDER BY id`, [orderId]
  );
  for (const item of items.rows) {
    const gross = Number(item.unitPrice) * item.quantity;
    const calculated = await calculateCommission(gross, Number(item.commissionRate), currency);
    await db.query(
      `INSERT INTO commissions(order_item_id, seller_id, gross_amount, commission_rate, commission_amount, status)
       VALUES ($1, $2, $3, $4, $5, 'pending') ON CONFLICT (order_item_id) DO NOTHING`,
      [item.id, item.sellerId, calculated.gross_amount.toFixed(2), calculated.commission_rate, calculated.commission_amount.toFixed(2)]
    );
  }
}
