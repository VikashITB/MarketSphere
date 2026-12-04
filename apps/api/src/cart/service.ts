import crypto from 'node:crypto';
import { PoolClient } from 'pg';
import { pool, withTransaction } from '../db/client';
import { AppError } from '../http/errors';

type CartItemInput = { skuId: string; quantity: number };
const cartSelect = `SELECT ci.id, ci.sku_id AS "skuId", ci.quantity, k.sku_code AS "skuCode", k.price, k.currency,
 k.stock_on_hand AS "stockOnHand", k.reserved_qty AS "reservedQty", p.id AS "productId", p.name AS "productName", p.category,
 s.id AS "sellerId", s.display_name AS "sellerDisplayName" FROM cart_items ci JOIN carts c ON c.id=ci.cart_id JOIN skus k ON k.id=ci.sku_id
 JOIN products p ON p.id=k.product_id JOIN sellers s ON s.id=p.seller_id WHERE c.customer_id=$1 AND c.status='active'`;

async function activeCart(db: PoolClient, customerId: string) {
  const existing = await db.query<{ id: string }>('SELECT id FROM carts WHERE customer_id=$1 AND status=\'active\' FOR UPDATE', [customerId]);
  if (existing.rowCount) return existing.rows[0].id;
  return (await db.query<{ id: string }>('INSERT INTO carts(id,customer_id,status) VALUES ($1,$2,\'active\') RETURNING id', [crypto.randomUUID(), customerId])).rows[0].id;
}
function mapItem(row: Record<string, unknown>) { return { id: row.id, skuId: row.skuId, quantity: row.quantity, skuCode: row.skuCode, price: row.price, currency: row.currency, availableQty: Number(row.stockOnHand)-Number(row.reservedQty), product: { id: row.productId, name: row.productName, category: row.category }, seller: { id: row.sellerId, displayName: row.sellerDisplayName }, lineTotal: Number(row.price)*Number(row.quantity) }; }
async function readCart(db: PoolClient, customerId: string) { const items = (await db.query(cartSelect, [customerId])).rows.map(mapItem); return { items, currency: items[0]?.currency ?? 'INR', subtotal: items.reduce((sum, item) => sum + item.lineTotal, 0) }; }
async function validateSku(db: PoolClient, skuId: string, quantity: number) {
  const result = await db.query<{ stockOnHand: number; reservedQty: number }>(`SELECT k.stock_on_hand AS "stockOnHand", k.reserved_qty AS "reservedQty" FROM skus k JOIN products p ON p.id=k.product_id JOIN sellers s ON s.id=p.seller_id JOIN users u ON u.id=s.user_id WHERE k.id=$1 AND p.status='active' AND s.status='active' AND u.is_active=true FOR UPDATE`, [skuId]);
  if (!result.rowCount) throw new AppError(404, 'NOT_FOUND', 'SKU not found');
  if (result.rows[0].stockOnHand - result.rows[0].reservedQty < quantity) throw new AppError(409, 'INSUFFICIENT_STOCK', 'Insufficient available stock');
}
export async function getCart(customerId: string) { return withTransaction(async (db) => { await activeCart(db, customerId); return readCart(db, customerId); }); }
export async function addCartItem(customerId: string, input: CartItemInput) { return withTransaction(async (db) => { const cartId = await activeCart(db, customerId); const existing = await db.query<{ quantity: number }>('SELECT quantity FROM cart_items WHERE cart_id=$1 AND sku_id=$2 FOR UPDATE', [cartId, input.skuId]); const quantity = (existing.rows[0]?.quantity ?? 0) + input.quantity; await validateSku(db, input.skuId, quantity); if (existing.rowCount) await db.query('UPDATE cart_items SET quantity=$1,updated_at=now() WHERE cart_id=$2 AND sku_id=$3', [quantity, cartId, input.skuId]); else await db.query('INSERT INTO cart_items(id,cart_id,sku_id,quantity) VALUES ($1,$2,$3,$4)', [crypto.randomUUID(), cartId, input.skuId, input.quantity]); return readCart(db, customerId); }); }
export async function updateCartItem(customerId: string, itemId: string, quantity: number) { return withTransaction(async (db) => { const item = await db.query<{ skuId: string }>('SELECT ci.sku_id AS "skuId" FROM cart_items ci JOIN carts c ON c.id=ci.cart_id WHERE ci.id=$1 AND c.customer_id=$2 AND c.status=\'active\' FOR UPDATE', [itemId, customerId]); if (!item.rowCount) throw new AppError(404, 'NOT_FOUND', 'Cart item not found'); await validateSku(db, item.rows[0].skuId, quantity); await db.query('UPDATE cart_items SET quantity=$1,updated_at=now() WHERE id=$2', [quantity, itemId]); return readCart(db, customerId); }); }
export async function deleteCartItem(customerId: string, itemId: string) { const result = await pool.query('DELETE FROM cart_items ci USING carts c WHERE ci.id=$1 AND ci.cart_id=c.id AND c.customer_id=$2 AND c.status=\'active\'', [itemId, customerId]); if (!result.rowCount) throw new AppError(404, 'NOT_FOUND', 'Cart item not found'); return getCart(customerId); }
