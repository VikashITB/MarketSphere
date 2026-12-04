import request from 'supertest';
import { app } from '../src/http/app';
import { migrate } from '../src/db/migrate';
import { seed } from '../src/db/seed';
import { pool } from '../src/db/client';
import { getRecommendations } from '../src/recommendation/service';

const password = process.env.SEED_PASSWORD as string;
let sellerToken: string;
let customerToken: string;
let foreignToken: string;
let customerId: string;
let purchasedProduct: string;
let sameCategoryProduct: string;
let otherCategoryProduct: string;
let archivedProduct: string;
let productId: string;

async function login(email: string) {
  const response = await request(app).post('/auth/login').send({ email, password });
  expect(response.status).toBe(200);
  return response.body.accessToken as string;
}

async function register(name: string) {
  const response = await request(app).post('/auth/register').send({ fullName: `Phase 7 ${name}`, email: `phase7-${name}@example.test`, password: 'Phase7-password-123' });
  expect(response.status).toBe(201);
  return response.body.accessToken as string;
}

async function createProduct(slug: string, name: string, category: string, status = 'active') {
  const response = await request(app).post('/seller/products').set('Authorization', `Bearer ${sellerToken}`).send({ name, slug, category, status });
  expect(response.status).toBe(201);
  const sku = await request(app).post(`/seller/products/${response.body.product.id}/skus`).set('Authorization', `Bearer ${sellerToken}`).send({ skuCode: `${slug}-sku`, price: 100, stockOnHand: 10 });
  expect(sku.status).toBe(201);
  return response.body.product.id as string;
}

beforeAll(async () => {
  await migrate();
  await seed();
  await pool.query(`DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase7-%@example.test'))`);
  await pool.query(`DELETE FROM orders WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase7-%@example.test')`);
  await pool.query(`DELETE FROM stock_ledger WHERE sku_id IN (SELECT id FROM skus WHERE product_id IN (SELECT id FROM products WHERE slug LIKE 'phase7-%'))`);
  await pool.query(`DELETE FROM skus WHERE product_id IN (SELECT id FROM products WHERE slug LIKE 'phase7-%')`);
  await pool.query(`DELETE FROM products WHERE slug LIKE 'phase7-%'`);
  await pool.query(`DELETE FROM refresh_sessions WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'phase7-%@example.test')`);
  await pool.query(`DELETE FROM users WHERE email LIKE 'phase7-%@example.test'`);
  sellerToken = await login('seller1@marketsphere.test');
  customerToken = await register('customer');
  foreignToken = await register('foreign');
  customerId = (await pool.query<{ id: string }>(`SELECT id FROM users WHERE email='phase7-customer@example.test'`)).rows[0].id;
  purchasedProduct = await createProduct('phase7-purchased', 'Phase 7 Purchased Tent', 'outdoors');
  productId = purchasedProduct;
  sameCategoryProduct = await createProduct('phase7-same-category', 'Phase 7 Hiking Bottle', 'outdoors');
  otherCategoryProduct = await createProduct('phase7-other-category', 'Phase 7 Desk Lamp', 'home');
  archivedProduct = await createProduct('phase7-archived', 'Phase 7 Archived Product', 'outdoors', 'archived');
  const purchasedSku = (await pool.query<{ id: string }>('SELECT id FROM skus WHERE product_id=$1', [purchasedProduct])).rows[0].id;
  await pool.query(`INSERT INTO orders(id, customer_id, order_number, checkout_idempotency_key, status, currency, subtotal, total) VALUES ('a7000000-0000-0000-0000-000000000001',$1::uuid,'MS-PHASE7-1','phase7-checkout-1','paid','INR',100,100)`, [customerId]);
  await pool.query(`INSERT INTO order_items(order_id, seller_id, product_id, sku_id, product_name, sku_code, unit_price, quantity, line_total, commission_rate) VALUES ('a7000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001',$1,$2,'Phase 7 Purchased Tent','phase7-purchased-sku',100,1,100,.10)`, [purchasedProduct, purchasedSku]);
});

afterAll(async () => {
  await pool.query(`DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase7-%@example.test'))`);
  await pool.query(`DELETE FROM orders WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase7-%@example.test')`);
  await pool.query(`DELETE FROM stock_ledger WHERE sku_id IN (SELECT id FROM skus WHERE product_id IN (SELECT id FROM products WHERE slug LIKE 'phase7-%'))`);
  await pool.query(`DELETE FROM skus WHERE product_id IN (SELECT id FROM products WHERE slug LIKE 'phase7-%')`);
  await pool.query(`DELETE FROM products WHERE slug LIKE 'phase7-%'`);
  await pool.query(`DELETE FROM refresh_sessions WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'phase7-%@example.test')`);
  await pool.query(`DELETE FROM users WHERE email LIKE 'phase7-%@example.test'`);
  await pool.end();
});

test('authenticated customer receives personalized recommendations from own purchase history', async () => {
  const response = await request(app).get('/recommendations?limit=3').set('Authorization', `Bearer ${customerToken}`);
  const ids = response.body.recommendations.map((item: { product_id: string }) => item.product_id);
  expect(response.status).toBe(200); expect(ids).not.toContain(purchasedProduct); expect(ids).toContain(sameCategoryProduct); expect(response.body.recommendations[0].reason).toEqual(expect.any(String));
});

test('client customer IDs are ignored and inactive products are excluded', async () => {
  const own = await request(app).get('/recommendations?limit=10&customerId=00000000-0000-0000-0000-000000000001').set('Authorization', `Bearer ${customerToken}`);
  const ids = own.body.recommendations.map((item: { product_id: string }) => item.product_id);
  expect(ids).not.toContain(archivedProduct); expect(ids).toEqual(expect.arrayContaining([sameCategoryProduct, otherCategoryProduct]));
});

test('customer without history receives deterministic popular or cold-start fallback', async () => {
  const response = await request(app).get('/recommendations?limit=2').set('Authorization', `Bearer ${foreignToken}`);
  expect(['database_popular_item_fallback', 'database_cold_start_catalog_fallback', 'popular_item_fallback', 'cold_start_catalog_fallback']).toContain(response.body.strategy);
  expect(response.body.recommendations[0].reason).toEqual(expect.any(String));
});

test('invalid limits return validation errors and FastAPI timeout uses database fallback', async () => {
  const invalid = await request(app).get('/recommendations?limit=0');
  const fallback = await getRecommendations(undefined, 2, 'http://127.0.0.1:9');
  expect(invalid.status).toBe(400); expect(fallback.strategy).toMatch(/^database_/); expect(fallback.recommendations.length).toBeLessThanOrEqual(2);
});
