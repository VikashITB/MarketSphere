import request from 'supertest';
import { app } from '../src/http/app';
import { migrate } from '../src/db/migrate';
import { seed } from '../src/db/seed';
import { pool } from '../src/db/client';

const password = process.env.SEED_PASSWORD as string;
let seller1Token: string;
let seller2Token: string;
let p1: string;
let p2: string;
let archivedProduct: string;
let sku1: string;
let sku2: string;

async function login(email: string) {
  const response = await request(app).post('/auth/login').send({ email, password });
  expect(response.status).toBe(200);
  return response.body.accessToken as string;
}

async function product(token: string, body: Record<string, unknown>) {
  return request(app).post('/seller/products').set('Authorization', `Bearer ${token}`).send(body);
}

beforeAll(async () => {
  await migrate();
  await seed();
  await pool.query(`DELETE FROM stock_ledger WHERE sku_id IN (SELECT id FROM skus WHERE product_id IN (SELECT id FROM products WHERE slug LIKE 'phase3-%'))`);
  await pool.query(`DELETE FROM skus WHERE product_id IN (SELECT id FROM products WHERE slug LIKE 'phase3-%')`);
  await pool.query(`DELETE FROM products WHERE slug LIKE 'phase3-%'`);
  seller1Token = await login('seller1@marketsphere.test');
  seller2Token = await login('seller2@marketsphere.test');
  p1 = (await product(seller1Token, { name: 'Phase 3 Alpine Bottle', slug: 'phase3-alpine-bottle', description: 'Catalog fixture', category: 'outdoors', status: 'active' })).body.product.id;
  p2 = (await product(seller2Token, { name: 'Phase 3 Office Lamp', slug: 'phase3-office-lamp', description: 'Catalog fixture', category: 'home', status: 'active' })).body.product.id;
  archivedProduct = (await product(seller1Token, { name: 'Phase 3 Archived Item', slug: 'phase3-archived-item', category: 'outdoors', status: 'archived' })).body.product.id;
  sku1 = (await request(app).post(`/seller/products/${p1}/skus`).set('Authorization', `Bearer ${seller1Token}`).send({ skuCode: 'PHASE3-BOTTLE-001', price: 799, currency: 'INR', attributes: { color: 'blue' } })).body.sku.id;
  sku2 = (await request(app).post(`/seller/products/${p2}/skus`).set('Authorization', `Bearer ${seller2Token}`).send({ skuCode: 'PHASE3-LAMP-001', price: 999, currency: 'INR' })).body.sku.id;
});

afterAll(async () => {
  await pool.query(`DELETE FROM stock_ledger WHERE sku_id IN (SELECT id FROM skus WHERE product_id IN (SELECT id FROM products WHERE slug LIKE 'phase3-%'))`);
  await pool.query(`DELETE FROM skus WHERE product_id IN (SELECT id FROM products WHERE slug LIKE 'phase3-%')`);
  await pool.query(`DELETE FROM products WHERE slug LIKE 'phase3-%'`);
  await pool.end();
});

test('customer/public discovery lists active products with seller information', async () => {
  const response = await request(app).get('/products?search=Phase%203');
  expect(response.status).toBe(200); expect(response.body.total).toBe(2); expect(response.body.products.map((item: { id: string }) => item.id)).toEqual(expect.arrayContaining([p1, p2]));
  expect(response.body.products[0].seller.displayName).toEqual(expect.any(String));
});

test('product search and category filtering work', async () => {
  const search = await request(app).get('/products?search=Alpine');
  const category = await request(app).get('/products?category=home&search=Phase%203');
  expect(search.body.total).toBe(1); expect(search.body.products[0].id).toBe(p1);
  expect(category.body.total).toBe(1); expect(category.body.products[0].id).toBe(p2);
});

test('pagination returns metadata and inactive products stay hidden', async () => {
  const first = await request(app).get('/products?search=Phase%203&limit=1&page=1');
  const second = await request(app).get('/products?search=Phase%203&limit=1&page=2');
  const hidden = await request(app).get('/products?search=Archived');
  expect(first.body.total).toBe(2); expect(first.body.totalPages).toBe(2); expect(first.body.products).toHaveLength(1); expect(second.body.products).toHaveLength(1);
  expect(hidden.body.total).toBe(0); expect(hidden.body.products).toHaveLength(0);
});

test('product detail includes seller and SKU availability; unavailable detail is 404', async () => {
  const detail = await request(app).get(`/products/${p1}`);
  const hidden = await request(app).get(`/products/${archivedProduct}`);
  expect(detail.status).toBe(200); expect(detail.body.product.seller.displayName).toEqual(expect.any(String)); expect(detail.body.product.skus[0].skuCode).toBe('PHASE3-BOTTLE-001');
  expect(hidden.status).toBe(404);
});

test('seller can create and update own products', async () => {
  const created = await product(seller1Token, { name: 'Phase 3 Created Product', slug: 'phase3-created-product', category: 'home' });
  expect(created.status).toBe(201);
  const updated = await request(app).patch(`/seller/products/${created.body.product.id}`).set('Authorization', `Bearer ${seller1Token}`).send({ status: 'draft', name: 'Phase 3 Updated Product' });
  expect(updated.status).toBe(200); expect(updated.body.product.status).toBe('draft'); expect(updated.body.product.name).toBe('Phase 3 Updated Product');
});

test('seller A cannot read or modify seller B product', async () => {
  const read = await request(app).get(`/seller/products/${p2}`).set('Authorization', `Bearer ${seller1Token}`);
  const update = await request(app).patch(`/seller/products/${p2}`).set('Authorization', `Bearer ${seller1Token}`).send({ name: 'forbidden' });
  expect(read.status).toBe(404); expect(update.status).toBe(404);
});

test('seller can list own products and create/update own SKUs', async () => {
  const list = await request(app).get('/seller/products').set('Authorization', `Bearer ${seller1Token}`);
  const created = await request(app).post(`/seller/products/${p1}/skus`).set('Authorization', `Bearer ${seller1Token}`).send({ skuCode: 'PHASE3-BOTTLE-002', price: 899, attributes: { size: 'large' } });
  const updated = await request(app).patch(`/seller/skus/${sku1}`).set('Authorization', `Bearer ${seller1Token}`).send({ price: 849, attributes: { color: 'green' } });
  expect(list.status).toBe(200); expect(list.body.products.some((item: { id: string }) => item.id === p1)).toBe(true);
  expect(created.status).toBe(201); expect(updated.status).toBe(200); expect(updated.body.sku.price).toBe('849.00');
});

test('seller cannot create a SKU for another seller or update another seller SKU', async () => {
  const create = await request(app).post(`/seller/products/${p2}/skus`).set('Authorization', `Bearer ${seller1Token}`).send({ skuCode: 'PHASE3-FORBIDDEN', price: 10 });
  const update = await request(app).patch(`/seller/skus/${sku2}`).set('Authorization', `Bearer ${seller1Token}`).send({ price: 10 });
  expect(create.status).toBe(404); expect(update.status).toBe(404);
});

test('inventory addition and reduction update stock and ledger transactionally', async () => {
  const addition = await request(app).post(`/seller/skus/${sku1}/inventory-adjustments`).set('Authorization', `Bearer ${seller1Token}`).set('Idempotency-Key', 'phase3-add-1').send({ quantityDelta: 10, movementType: 'purchase' });
  const reduction = await request(app).post(`/seller/skus/${sku1}/inventory-adjustments`).set('Authorization', `Bearer ${seller1Token}`).set('Idempotency-Key', 'phase3-sale-1').send({ quantityDelta: -3, movementType: 'sale' });
  const ledger = await pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM stock_ledger WHERE idempotency_key IN ('phase3-add-1','phase3-sale-1')`);
  expect(addition.status).toBe(200); expect(addition.body.inventory.stockOnHand).toBe(10); expect(reduction.status).toBe(200); expect(reduction.body.inventory.stockOnHand).toBe(7); expect(ledger.rows[0].count).toBe('2');
});

test('inventory rejects negative resulting stock and stock below reserved quantity', async () => {
  const negative = await request(app).post(`/seller/skus/${sku1}/inventory-adjustments`).set('Authorization', `Bearer ${seller1Token}`).set('Idempotency-Key', 'phase3-too-low').send({ quantityDelta: -100 });
  await pool.query('UPDATE skus SET reserved_qty = 5 WHERE id = $1', [sku1]);
  const belowReserved = await request(app).post(`/seller/skus/${sku1}/inventory-adjustments`).set('Authorization', `Bearer ${seller1Token}`).set('Idempotency-Key', 'phase3-reserved-low').send({ quantityDelta: -5 });
  await pool.query('UPDATE skus SET reserved_qty = 0 WHERE id = $1', [sku1]);
  expect(negative.status).toBe(409); expect(belowReserved.status).toBe(409);
});

test('duplicate inventory idempotency key does not apply stock twice', async () => {
  const first = await request(app).post(`/seller/skus/${sku1}/inventory-adjustments`).set('Authorization', `Bearer ${seller1Token}`).set('Idempotency-Key', 'phase3-idempotent').send({ quantityDelta: 2 });
  const second = await request(app).post(`/seller/skus/${sku1}/inventory-adjustments`).set('Authorization', `Bearer ${seller1Token}`).set('Idempotency-Key', 'phase3-idempotent').send({ quantityDelta: 2 });
  const ledger = await pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM stock_ledger WHERE idempotency_key = 'phase3-idempotent'`);
  expect(first.body.inventory.idempotent).toBe(false); expect(second.body.inventory.idempotent).toBe(true); expect(second.body.inventory.stockOnHand).toBe(first.body.inventory.stockOnHand); expect(ledger.rows[0].count).toBe('1');
});

test('invalid product and SKU input is rejected', async () => {
  const invalidProduct = await product(seller1Token, { name: '', slug: 'bad slug', category: '' });
  const invalidSku = await request(app).post(`/seller/products/${p1}/skus`).set('Authorization', `Bearer ${seller1Token}`).send({ skuCode: '', price: -1 });
  expect(invalidProduct.status).toBe(400); expect(invalidSku.status).toBe(400);
});

test('inactive seller cannot manage inventory', async () => {
  await pool.query(`UPDATE sellers SET status = 'inactive' WHERE user_id = (SELECT id FROM users WHERE email = 'seller2@marketsphere.test')`);
  const response = await request(app).post(`/seller/skus/${sku2}/inventory-adjustments`).set('Authorization', `Bearer ${seller2Token}`).set('Idempotency-Key', 'phase3-inactive-seller').send({ quantityDelta: 1 });
  await pool.query(`UPDATE sellers SET status = 'active' WHERE user_id = (SELECT id FROM users WHERE email = 'seller2@marketsphere.test')`);
  expect(response.status).toBe(403);
});
