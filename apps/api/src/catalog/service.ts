import crypto from 'node:crypto';
import { PoolClient } from 'pg';
import { pool, withTransaction } from '../db/client';
import { AppError } from '../http/errors';

export type ProductInput = { name: string; slug: string; description?: string; category: string; status?: 'draft' | 'active' | 'archived' };
export type ProductPatch = Partial<ProductInput>;
export type SkuInput = { skuCode: string; price: number; currency?: string; attributes?: Record<string, unknown>; stockOnHand?: number };
export type SkuPatch = Partial<Omit<SkuInput, 'stockOnHand'>>;

function conflict(error: unknown, message: string): never {
  if (error instanceof Error && 'code' in error && (error as { code?: string }).code === '23505') {
    throw new AppError(409, 'CONFLICT', message);
  }
  throw error;
}

const productSelect = `
  SELECT p.id, p.seller_id AS "sellerId", p.name, p.slug, p.description, p.category, p.status,
         p.created_at AS "createdAt", p.updated_at AS "updatedAt",
         s.display_name AS "sellerDisplayName", s.slug AS "sellerSlug",
         COALESCE(jsonb_agg(jsonb_build_object(
           'id', k.id, 'skuCode', k.sku_code, 'price', k.price, 'currency', k.currency,
           'attributes', k.attributes, 'stockOnHand', k.stock_on_hand,
           'reservedQty', k.reserved_qty, 'availableQty', k.stock_on_hand - k.reserved_qty
         ) ORDER BY k.sku_code) FILTER (WHERE k.id IS NOT NULL), '[]'::jsonb) AS skus
  FROM products p JOIN sellers s ON s.id = p.seller_id JOIN users u ON u.id = s.user_id
  LEFT JOIN skus k ON k.product_id = p.id`;

function productQuery(where: string): string {
  return `${productSelect} WHERE ${where} GROUP BY p.id, s.display_name, s.slug`;
}

function mapProduct(row: Record<string, unknown>) {
  return {
    id: row.id, sellerId: row.sellerId, name: row.name, slug: row.slug, description: row.description,
    category: row.category, status: row.status,
    seller: { displayName: row.sellerDisplayName, slug: row.sellerSlug },
    skus: row.skus ?? []
  };
}

export async function listSellerProducts(sellerId: string) {
  const result = await pool.query(productQuery('p.seller_id = $1'), [sellerId]);
  return result.rows.map(mapProduct);
}

export async function getSellerProduct(sellerId: string, productId: string) {
  const result = await pool.query(productQuery('p.seller_id = $1 AND p.id = $2'), [sellerId, productId]);
  if (!result.rowCount) throw new AppError(404, 'NOT_FOUND', 'Resource not found');
  return mapProduct(result.rows[0]);
}

export async function createProduct(sellerId: string, input: ProductInput) {
  try {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO products(seller_id, name, slug, description, category, status)
       VALUES ($1, $2, $3, $4, $5, COALESCE($6, 'active')) RETURNING id`,
      [sellerId, input.name, input.slug, input.description ?? null, input.category, input.status ?? null]
    );
    return getSellerProduct(sellerId, result.rows[0].id);
  } catch (error) { return conflict(error, 'Product slug already exists for this seller'); }
}

export async function updateProduct(sellerId: string, productId: string, input: ProductPatch) {
  const fields: string[] = [];
  const values: unknown[] = [];
  for (const [column, value] of [['name', input.name], ['slug', input.slug], ['description', input.description], ['category', input.category], ['status', input.status]] as const) {
    if (value !== undefined) { values.push(value); fields.push(`${column} = $${values.length}`); }
  }
  if (!fields.length) throw new AppError(400, 'VALIDATION_ERROR', 'At least one product field is required');
  values.push(productId, sellerId);
  try {
    const result = await pool.query(
      `UPDATE products SET ${fields.join(', ')} WHERE id = $${values.length - 1} AND seller_id = $${values.length} RETURNING id`, values
    );
    if (!result.rowCount) throw new AppError(404, 'NOT_FOUND', 'Resource not found');
    return getSellerProduct(sellerId, productId);
  } catch (error) { return conflict(error, 'Product slug already exists for this seller'); }
}

async function productBelongsToSeller(db: PoolClient, sellerId: string, productId: string): Promise<void> {
  const result = await db.query('SELECT 1 FROM products WHERE id = $1 AND seller_id = $2', [productId, sellerId]);
  if (!result.rowCount) throw new AppError(404, 'NOT_FOUND', 'Resource not found');
}

export async function createSku(sellerId: string, productId: string, input: SkuInput) {
  try {
    const skuId = crypto.randomUUID();
    await withTransaction(async (db) => {
      await productBelongsToSeller(db, sellerId, productId);
      await db.query(
        `INSERT INTO skus(id, product_id, sku_code, price, currency, attributes, stock_on_hand)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
        [skuId, productId, input.skuCode, input.price, input.currency ?? 'INR', JSON.stringify(input.attributes ?? {}), input.stockOnHand ?? 0]
      );
      if ((input.stockOnHand ?? 0) > 0) {
        await db.query(
          `INSERT INTO stock_ledger(sku_id, quantity_delta, movement_type, idempotency_key, created_by)
           VALUES ($1, $2, 'opening', $3, (SELECT user_id FROM sellers WHERE id = $4))`,
          [skuId, input.stockOnHand, `sku-opening-${skuId}`, sellerId]
        );
      }
    });
    return getSkuForSeller(sellerId, skuId);
  } catch (error) { return conflict(error, 'SKU code already exists'); }
}

export async function getSkuForSeller(sellerId: string, skuId: string) {
  const result = await pool.query(
    `SELECT k.id, k.product_id AS "productId", k.sku_code AS "skuCode", k.price, k.currency, k.attributes,
            k.stock_on_hand AS "stockOnHand", k.reserved_qty AS "reservedQty", k.stock_on_hand - k.reserved_qty AS "availableQty"
     FROM skus k JOIN products p ON p.id = k.product_id WHERE k.id = $1 AND p.seller_id = $2`, [skuId, sellerId]
  );
  if (!result.rowCount) throw new AppError(404, 'NOT_FOUND', 'Resource not found');
  return result.rows[0];
}

export async function updateSku(sellerId: string, skuId: string, input: SkuPatch) {
  const fields: string[] = [];
  const values: unknown[] = [];
  for (const [column, value] of [['sku_code', input.skuCode], ['price', input.price], ['currency', input.currency], ['attributes', input.attributes === undefined ? undefined : JSON.stringify(input.attributes)]] as const) {
    if (value !== undefined) { values.push(value); fields.push(`${column} = $${values.length}${column === 'attributes' ? '::jsonb' : ''}`); }
  }
  if (!fields.length) throw new AppError(400, 'VALIDATION_ERROR', 'At least one SKU field is required');
  values.push(skuId, sellerId);
  try {
    const result = await pool.query(
      `UPDATE skus k SET ${fields.join(', ')} FROM products p WHERE k.id = $${values.length - 1} AND k.product_id = p.id AND p.seller_id = $${values.length} RETURNING k.id`, values
    );
    if (!result.rowCount) throw new AppError(404, 'NOT_FOUND', 'Resource not found');
    return getSkuForSeller(sellerId, skuId);
  } catch (error) { return conflict(error, 'SKU code already exists'); }
}

export async function adjustInventory(sellerId: string, skuId: string, input: { quantityDelta: number; idempotencyKey: string; movementType: string; referenceId?: string }, userId: string) {
  return withTransaction(async (db) => {
    const sku = await db.query<{ productId: string }>(
      `SELECT k.product_id AS "productId" FROM skus k JOIN products p ON p.id = k.product_id WHERE k.id = $1 AND p.seller_id = $2`, [skuId, sellerId]
    );
    if (!sku.rowCount) throw new AppError(404, 'NOT_FOUND', 'Resource not found');
    const inserted = await db.query<{ id: string }>(
      `INSERT INTO stock_ledger(sku_id, quantity_delta, movement_type, reference_id, idempotency_key, created_by)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
      [skuId, input.quantityDelta, input.movementType, input.referenceId ?? null, input.idempotencyKey, userId]
    );
    if (!inserted.rowCount) {
      const existing = await db.query<{ skuId: string; quantityDelta: number; movementType: string; referenceId: string | null }>(
        `SELECT sku_id AS "skuId", quantity_delta AS "quantityDelta", movement_type AS "movementType", reference_id AS "referenceId" FROM stock_ledger WHERE idempotency_key = $1`, [input.idempotencyKey]
      );
      const row = existing.rows[0];
      if (!row || row.skuId !== skuId || row.quantityDelta !== input.quantityDelta || row.movementType !== input.movementType || row.referenceId !== (input.referenceId ?? null)) {
        throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency key was used with different data');
      }
      const balance = await db.query('SELECT stock_on_hand AS "stockOnHand", reserved_qty AS "reservedQty", stock_on_hand - reserved_qty AS "availableQty" FROM skus WHERE id = $1', [skuId]);
      return { ...balance.rows[0], idempotent: true };
    }
    const updated = await db.query(
      `UPDATE skus SET stock_on_hand = stock_on_hand + $1
       WHERE id = $2 AND stock_on_hand + $1 >= 0 AND stock_on_hand + $1 >= reserved_qty
       RETURNING stock_on_hand AS "stockOnHand", reserved_qty AS "reservedQty", stock_on_hand - reserved_qty AS "availableQty"`,
      [input.quantityDelta, skuId]
    );
    if (!updated.rowCount) throw new AppError(409, 'INSUFFICIENT_STOCK', 'Stock cannot become negative or fall below reserved quantity');
    return { ...updated.rows[0], idempotent: false };
  });
}

export async function listPublicProducts(filters: { search?: string; category?: string; page: number; limit: number }) {
  const conditions = [`p.status = 'active'`, `s.status = 'active'`, `u.is_active = true`];
  const values: unknown[] = [];
  if (filters.search) { values.push(`%${filters.search}%`); conditions.push(`p.name ILIKE $${values.length}`); }
  if (filters.category) { values.push(filters.category); conditions.push(`p.category = $${values.length}`); }
  const where = conditions.join(' AND ');
  const count = await pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM products p JOIN sellers s ON s.id=p.seller_id JOIN users u ON u.id=s.user_id WHERE ${where}`, values);
  values.push(filters.limit, (filters.page - 1) * filters.limit);
  const result = await pool.query(productQuery(where) + ` ORDER BY p.created_at DESC LIMIT $${values.length - 1} OFFSET $${values.length}`, values);
  return { products: result.rows.map(mapProduct), total: Number(count.rows[0].count), page: filters.page, limit: filters.limit, totalPages: Math.ceil(Number(count.rows[0].count) / filters.limit) };
}

export async function getPublicProduct(productId: string) {
  const result = await pool.query(productQuery("p.id = $1 AND p.status = 'active' AND s.status = 'active' AND u.is_active = true"), [productId]);
  if (!result.rowCount) throw new AppError(404, 'NOT_FOUND', 'Resource not found');
  return mapProduct(result.rows[0]);
}
