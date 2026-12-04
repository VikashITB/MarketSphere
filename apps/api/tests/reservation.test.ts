import request from 'supertest';
import { app } from '../src/http/app';
import { migrate } from '../src/db/migrate';
import { seed } from '../src/db/seed';
import { pool } from '../src/db/client';
import { releaseExpiredReservations } from '../src/reservation/service';

const password = process.env.SEED_PASSWORD as string;
const customerEmails: string[] = [];
let sellerToken: string;
let customerToken: string;
let foreignCustomerToken: string;
let parallelSku: string;
let normalSku: string;
let idempotentSku: string;
let duplicateSku: string;
let expirySku: string;
let cancelSku: string;
let compatibilitySku: string;
let productId: string;

async function login(email: string) {
  const response = await request(app).post('/auth/login').send({ email, password });
  expect(response.status).toBe(200);
  return response.body.accessToken as string;
}

async function registerCustomer(index: number) {
  const email = `phase4-customer-${index}@example.test`;
  customerEmails.push(email);
  const response = await request(app).post('/auth/register').send({ fullName: `Phase 4 Customer ${index}`, email, password: 'Phase4-password-123' });
  expect(response.status).toBe(201);
  return response.body.accessToken as string;
}

async function createSku(skuCode: string, stockOnHand: number) {
  const response = await request(app).post(`/seller/products/${productId}/skus`).set('Authorization', `Bearer ${sellerToken}`).send({ skuCode, price: 100, stockOnHand });
  expect(response.status).toBe(201);
  return response.body.sku.id as string;
}

beforeAll(async () => {
  await migrate();
  await seed();
  await pool.query(`DELETE FROM reservations WHERE idempotency_key LIKE 'phase4-%'`);
  await pool.query(`DELETE FROM stock_ledger WHERE idempotency_key LIKE 'phase4-%' OR idempotency_key LIKE 'reservation-phase4-%'`);
  await pool.query(`DELETE FROM stock_ledger WHERE sku_id IN (SELECT id FROM skus WHERE product_id IN (SELECT id FROM products WHERE slug = 'phase4-reservation-product'))`);
  await pool.query(`DELETE FROM skus WHERE product_id IN (SELECT id FROM products WHERE slug = 'phase4-reservation-product')`);
  await pool.query(`DELETE FROM products WHERE slug = 'phase4-reservation-product'`);
  await pool.query(`DELETE FROM refresh_sessions WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'phase4-customer-%@example.test')`);
  await pool.query(`DELETE FROM users WHERE email LIKE 'phase4-customer-%@example.test'`);
  sellerToken = await login('seller1@marketsphere.test');
  customerToken = await registerCustomer(0);
  foreignCustomerToken = await registerCustomer(1);
  const product = await request(app).post('/seller/products').set('Authorization', `Bearer ${sellerToken}`).send({ name: 'Phase 4 Reservation Product', slug: 'phase4-reservation-product', category: 'outdoors', status: 'active' });
  expect(product.status).toBe(201);
  productId = product.body.product.id;
  parallelSku = await createSku('PHASE4-PARALLEL', 1);
  normalSku = await createSku('PHASE4-NORMAL', 2);
  idempotentSku = await createSku('PHASE4-IDEMPOTENT', 3);
  duplicateSku = await createSku('PHASE4-DUPLICATE', 1);
  expirySku = await createSku('PHASE4-EXPIRY', 1);
  cancelSku = await createSku('PHASE4-CANCEL', 1);
  compatibilitySku = await createSku('PHASE4-COMPATIBILITY', 1);
});

afterAll(async () => {
  await pool.query(`DELETE FROM reservations WHERE sku_id IN (SELECT id FROM skus WHERE product_id = $1)`, [productId]);
  await pool.query(`DELETE FROM stock_ledger WHERE sku_id IN (SELECT id FROM skus WHERE product_id = $1)`, [productId]);
  await pool.query(`DELETE FROM skus WHERE product_id = $1`, [productId]);
  await pool.query(`DELETE FROM products WHERE id = $1`, [productId]);
  await pool.query(`DELETE FROM refresh_sessions WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'phase4-customer-%@example.test')`);
  await pool.query(`DELETE FROM users WHERE email LIKE 'phase4-customer-%@example.test'`);
  await pool.end();
});

test('20 concurrent checkout attempts for one available item yield exactly one reservation', async () => {
  const tokens = await Promise.all(Array.from({ length: 20 }, (_, index) => registerCustomer(index + 2)));
  const responses = await Promise.all(tokens.map((token, index) => request(app).post('/checkout/reservations').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', `phase4-parallel-${index}`).send({ skuId: parallelSku, quantity: 1 })));
  const successes = responses.filter((response) => response.status === 201);
  const conflicts = responses.filter((response) => response.status === 409);
  const balance = await pool.query<{ stockOnHand: number; reservedQty: number; available: number }>('SELECT stock_on_hand AS "stockOnHand", reserved_qty AS "reservedQty", stock_on_hand - reserved_qty AS available FROM skus WHERE id = $1', [parallelSku]);
  const reservations = await pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM reservations WHERE sku_id = $1 AND status = 'active'`, [parallelSku]);
  const ledger = await pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM stock_ledger WHERE sku_id = $1 AND movement_type = 'reservation'`, [parallelSku]);
  expect(successes).toHaveLength(1); expect(conflicts).toHaveLength(19); expect(balance.rows[0]).toEqual({ stockOnHand: 1, reservedQty: 1, available: 0 }); expect(reservations.rows[0].count).toBe('1'); expect(ledger.rows[0].count).toBe('1');
});

test('normal reservation succeeds and insufficient stock returns 409', async () => {
  const success = await request(app).post('/checkout/reservations').set('Authorization', `Bearer ${customerToken}`).set('Idempotency-Key', 'phase4-normal-1').send({ skuId: normalSku, quantity: 2 });
  const insufficient = await request(app).post('/checkout/reservations').set('Authorization', `Bearer ${customerToken}`).set('Idempotency-Key', 'phase4-normal-2').send({ skuId: normalSku, quantity: 1 });
  expect(success.status).toBe(201); expect(success.body.reservation.status).toBe('active'); expect(insufficient.status).toBe(409);
});

test('same idempotency key returns the original reservation and conflicting payload returns 409', async () => {
  const first = await request(app).post('/checkout/reservations').set('Authorization', `Bearer ${customerToken}`).set('Idempotency-Key', 'phase4-idempotent').send({ skuId: idempotentSku, quantity: 1 });
  const repeat = await request(app).post('/checkout/reservations').set('Authorization', `Bearer ${customerToken}`).set('Idempotency-Key', 'phase4-idempotent').send({ skuId: idempotentSku, quantity: 1 });
  const conflict = await request(app).post('/checkout/reservations').set('Authorization', `Bearer ${customerToken}`).set('Idempotency-Key', 'phase4-idempotent').send({ skuId: idempotentSku, quantity: 2 });
  expect(first.status).toBe(201); expect(repeat.status).toBe(200); expect(repeat.body.reservation.id).toBe(first.body.reservation.id); expect(conflict.status).toBe(409);
});

test('concurrent duplicate requests reserve only once', async () => {
  const responses = await Promise.all(Array.from({ length: 8 }, () => request(app).post('/checkout/reservations').set('Authorization', `Bearer ${customerToken}`).set('Idempotency-Key', 'phase4-concurrent-duplicate').send({ skuId: duplicateSku, quantity: 1 })));
  const reservations = new Set(responses.map((response) => response.body.reservation?.id));
  const ledger = await pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM stock_ledger WHERE idempotency_key = 'reservation-phase4-concurrent-duplicate'`);
  expect(responses.filter((response) => response.status === 201)).toHaveLength(1); expect(responses.filter((response) => response.status === 200)).toHaveLength(7); expect(reservations.size).toBe(1); expect(ledger.rows[0].count).toBe('1');
});

test('customers can list/read only their own reservations', async () => {
  const own = await request(app).get('/reservations').set('Authorization', `Bearer ${customerToken}`);
  const reservationId = own.body.reservations.find((reservation: { id: string }) => reservation.id)?.id;
  const foreign = await request(app).get(`/reservations/${reservationId}`).set('Authorization', `Bearer ${foreignCustomerToken}`);
  expect(own.status).toBe(200); expect(foreign.status).toBe(404);
});

test('cancellation releases reserved inventory exactly once and is safely repeatable', async () => {
  const created = await request(app).post('/checkout/reservations').set('Authorization', `Bearer ${customerToken}`).set('Idempotency-Key', 'phase4-cancel').send({ skuId: cancelSku, quantity: 1 });
  const id = created.body.reservation.id;
  const cancelled = await request(app).post(`/reservations/${id}/cancel`).set('Authorization', `Bearer ${customerToken}`);
  const repeated = await request(app).post(`/reservations/${id}/cancel`).set('Authorization', `Bearer ${customerToken}`);
  const balance = await pool.query<{ reservedQty: number }>('SELECT reserved_qty AS "reservedQty" FROM skus WHERE id = $1', [cancelSku]);
  const ledger = await pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM stock_ledger WHERE idempotency_key = 'reservation-release-${id}'`);
  expect(cancelled.status).toBe(200); expect(cancelled.body.reservation.status).toBe('cancelled'); expect(repeated.status).toBe(200); expect(balance.rows[0].reservedQty).toBe(0); expect(ledger.rows[0].count).toBe('1');
});

test('customer cannot cancel another customer reservation and invalid quantity is rejected', async () => {
  const created = await request(app).post('/checkout/reservations').set('Authorization', `Bearer ${customerToken}`).set('Idempotency-Key', 'phase4-foreign').send({ skuId: expirySku, quantity: 1 });
  const foreignCancel = await request(app).post(`/reservations/${created.body.reservation.id}/cancel`).set('Authorization', `Bearer ${foreignCustomerToken}`);
  await request(app).post(`/reservations/${created.body.reservation.id}/cancel`).set('Authorization', `Bearer ${customerToken}`);
  const invalid = await request(app).post('/checkout/reservations').set('Authorization', `Bearer ${customerToken}`).set('Idempotency-Key', 'phase4-invalid').send({ skuId: expirySku, quantity: 0 });
  expect(foreignCancel.status).toBe(404); expect(invalid.status).toBe(400);
});

test('expiry release is transactional, idempotent, and does not change physical stock', async () => {
  const created = await request(app).post('/checkout/reservations').set('Authorization', `Bearer ${customerToken}`).set('Idempotency-Key', 'phase4-expiry').send({ skuId: expirySku, quantity: 1 });
  const id = created.body.reservation.id;
  const before = await pool.query<{ stockOnHand: number }>('SELECT stock_on_hand AS "stockOnHand" FROM skus WHERE id = $1', [expirySku]);
  await pool.query('UPDATE reservations SET expires_at = now() - interval \'1 second\' WHERE id = $1', [id]);
  expect(await releaseExpiredReservations()).toBe(1); expect(await releaseExpiredReservations()).toBe(0);
  const after = await pool.query<{ stockOnHand: number; reservedQty: number }>('SELECT stock_on_hand AS "stockOnHand", reserved_qty AS "reservedQty" FROM skus WHERE id = $1', [expirySku]);
  const status = await pool.query<{ status: string }>('SELECT status FROM reservations WHERE id = $1', [id]);
  const ledger = await pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM stock_ledger WHERE idempotency_key = 'reservation-release-${id}'`);
  expect(after.rows[0]).toEqual({ stockOnHand: before.rows[0].stockOnHand, reservedQty: 0 }); expect(status.rows[0].status).toBe('expired'); expect(ledger.rows[0].count).toBe('1');
});

test('failed reservation leaves no partial reservation and Phase 3 inventory adjustments remain compatible', async () => {
  const failed = await request(app).post('/checkout/reservations').set('Authorization', `Bearer ${customerToken}`).set('Idempotency-Key', 'phase4-no-stock').send({ skuId: parallelSku, quantity: 1 });
  const adjustment = await request(app).post(`/seller/skus/${compatibilitySku}/inventory-adjustments`).set('Authorization', `Bearer ${sellerToken}`).set('Idempotency-Key', 'phase4-compatibility-adjustment').send({ quantityDelta: 2 });
  const balance = await pool.query<{ reservedQty: number; stockOnHand: number }>('SELECT reserved_qty AS "reservedQty", stock_on_hand AS "stockOnHand" FROM skus WHERE id = $1', [parallelSku]);
  expect(failed.status).toBe(409); expect(adjustment.status).toBe(200); expect(adjustment.body.inventory.stockOnHand).toBe(3); expect(balance.rows[0]).toEqual({ reservedQty: 1, stockOnHand: 1 });
});
