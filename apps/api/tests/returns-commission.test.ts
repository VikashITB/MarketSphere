import request from 'supertest';
import { app } from '../src/http/app';
import { migrate } from '../src/db/migrate';
import { seed } from '../src/db/seed';
import { pool } from '../src/db/client';
import { createMockPaymentEvent, signMockPaymentEvent } from '../src/services/payment-mock';
import { calculateCommission } from '../src/commission/service';

const password = process.env.SEED_PASSWORD as string;
let sellerToken: string;
let adminToken: string;
let customerToken: string;
let foreignCustomerToken: string;
let productId: string;
let paidSku: string;
let rejectSku: string;
let paidOrder: string;
let paidOrderItem: string;

async function login(email: string) {
  const response = await request(app).post('/auth/login').send({ email, password });
  expect(response.status).toBe(200);
  return response.body.accessToken as string;
}

async function register(name: string) {
  const response = await request(app).post('/auth/register').send({ fullName: `Phase 6 ${name}`, email: `phase6-${name}@example.test`, password: 'Phase6-password-123' });
  expect(response.status).toBe(201);
  return response.body.accessToken as string;
}

async function reserve(skuId: string, key: string, quantity: number) {
  const response = await request(app).post('/checkout/reservations').set('Authorization', `Bearer ${customerToken}`).set('Idempotency-Key', key).send({ skuId, quantity });
  expect(response.status).toBe(201);
  return response.body.reservation.id as string;
}

async function createPaidOrder(skuId: string, reservationKey: string, checkoutKey: string, quantity = 1) {
  const reservationId = await reserve(skuId, reservationKey, quantity);
  const checkout = await request(app).post('/checkout').set('Authorization', `Bearer ${customerToken}`).set('Idempotency-Key', checkoutKey).send({ reservationIds: [reservationId] });
  expect(checkout.status).toBe(201);
  const event = createMockPaymentEvent(checkout.body.order.id, 125 * quantity, 'INR', 'succeeded');
  const body = JSON.stringify(event);
  const payment = await request(app).post('/webhooks/payments/mock').set('Content-Type', 'application/json').set('X-Mock-Payment-Signature', signMockPaymentEvent(body)).send(body);
  expect(payment.status).toBe(200);
  return { orderId: checkout.body.order.id as string, itemId: checkout.body.order.items[0].id as string };
}

beforeAll(async () => {
  await migrate();
  await seed();
  await pool.query(`DELETE FROM refunds WHERE return_id IN (SELECT id FROM returns WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase6-%@example.test'))`);
  await pool.query(`DELETE FROM reservations WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase6-%@example.test') OR order_id IN (SELECT id FROM orders WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase6-%@example.test'))`);
  await pool.query(`DELETE FROM returns WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase6-%@example.test')`);
  await pool.query(`DELETE FROM payments WHERE order_id IN (SELECT id FROM orders WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase6-%@example.test'))`);
  await pool.query(`DELETE FROM commissions WHERE order_item_id IN (SELECT id FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase6-%@example.test')))`);
  await pool.query(`DELETE FROM stock_ledger WHERE sku_id IN (SELECT id FROM skus WHERE product_id IN (SELECT id FROM products WHERE slug LIKE 'phase6-%'))`);
  await pool.query(`DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase6-%@example.test'))`);
  await pool.query(`DELETE FROM orders WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase6-%@example.test')`);
  await pool.query(`DELETE FROM skus WHERE product_id IN (SELECT id FROM products WHERE slug LIKE 'phase6-%')`);
  await pool.query(`DELETE FROM products WHERE slug LIKE 'phase6-%'`);
  await pool.query(`DELETE FROM refresh_sessions WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'phase6-%@example.test')`);
  await pool.query(`DELETE FROM users WHERE email LIKE 'phase6-%@example.test'`);
  sellerToken = await login('seller1@marketsphere.test');
  adminToken = await login('admin@marketsphere.test');
  customerToken = await register('customer');
  foreignCustomerToken = await register('foreign');
  const product = await request(app).post('/seller/products').set('Authorization', `Bearer ${sellerToken}`).send({ name: 'Phase 6 Return Product', slug: 'phase6-return-product', category: 'phase6', status: 'active' });
  expect(product.status).toBe(201);
  productId = product.body.product.id;
  const firstSku = await request(app).post(`/seller/products/${productId}/skus`).set('Authorization', `Bearer ${sellerToken}`).send({ skuCode: 'PHASE6-RETURN-SKU', price: 125, stockOnHand: 10 });
  const secondSku = await request(app).post(`/seller/products/${productId}/skus`).set('Authorization', `Bearer ${sellerToken}`).send({ skuCode: 'PHASE6-REJECT-SKU', price: 125, stockOnHand: 10 });
  paidSku = firstSku.body.sku.id; rejectSku = secondSku.body.sku.id;
  const paid = await createPaidOrder(paidSku, 'phase6-paid-reservation', 'phase6-paid-checkout', 3);
  paidOrder = paid.orderId; paidOrderItem = paid.itemId;
});

afterAll(async () => {
  await pool.query(`DELETE FROM refunds WHERE return_id IN (SELECT id FROM returns WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase6-%@example.test'))`);
  await pool.query(`DELETE FROM reservations WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase6-%@example.test') OR order_id IN (SELECT id FROM orders WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase6-%@example.test'))`);
  await pool.query(`DELETE FROM returns WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase6-%@example.test')`);
  await pool.query(`DELETE FROM payments WHERE order_id IN (SELECT id FROM orders WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase6-%@example.test'))`);
  await pool.query(`DELETE FROM commissions WHERE order_item_id IN (SELECT id FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase6-%@example.test')))`);
  await pool.query(`DELETE FROM stock_ledger WHERE sku_id IN (SELECT id FROM skus WHERE product_id = $1)`, [productId]);
  await pool.query(`DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase6-%@example.test'))`);
  await pool.query(`DELETE FROM orders WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase6-%@example.test')`);
  await pool.query(`DELETE FROM skus WHERE product_id = $1`, [productId]);
  await pool.query(`DELETE FROM products WHERE id = $1`, [productId]);
  await pool.query(`DELETE FROM refresh_sessions WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'phase6-%@example.test')`);
  await pool.query(`DELETE FROM users WHERE email LIKE 'phase6-%@example.test'`);
  await pool.end();
});

test('customer can request a partial return and list only own returns', async () => {
  const response = await request(app).post('/returns').set('Authorization', `Bearer ${customerToken}`).set('Idempotency-Key', 'phase6-return-1').send({ orderItemId: paidOrderItem, quantity: 1, reason: 'Damaged packaging' });
  const repeat = await request(app).post('/returns').set('Authorization', `Bearer ${customerToken}`).set('Idempotency-Key', 'phase6-return-1').send({ orderItemId: paidOrderItem, quantity: 1, reason: 'Damaged packaging' });
  const list = await request(app).get('/returns').set('Authorization', `Bearer ${customerToken}`);
  const foreign = await request(app).get(`/returns/${response.body.return.id}`).set('Authorization', `Bearer ${foreignCustomerToken}`);
  expect(response.status).toBe(201); expect(repeat.status).toBe(200); expect(repeat.body.return.id).toBe(response.body.return.id); expect(list.body.returns[0].quantity).toBe(1); expect(foreign.status).toBe(404);
});

test('return validation, eligibility and refundable quantity are enforced', async () => {
  const tooMuch = await request(app).post('/returns').set('Authorization', `Bearer ${customerToken}`).set('Idempotency-Key', 'phase6-too-much').send({ orderItemId: paidOrderItem, quantity: 3, reason: 'Too much' });
  const invalid = await request(app).post('/returns').set('Authorization', `Bearer ${customerToken}`).set('Idempotency-Key', 'phase6-invalid').send({ orderItemId: paidOrderItem, quantity: 0, reason: '' });
  const pendingReservation = await request(app).post('/checkout/reservations').set('Authorization', `Bearer ${customerToken}`).set('Idempotency-Key', 'phase6-pending-reservation').send({ skuId: rejectSku, quantity: 1 });
  const pendingCheckout = await request(app).post('/checkout').set('Authorization', `Bearer ${customerToken}`).set('Idempotency-Key', 'phase6-pending-checkout').send({ reservationIds: [pendingReservation.body.reservation.id] });
  const ineligible = await request(app).post('/returns').set('Authorization', `Bearer ${customerToken}`).set('Idempotency-Key', 'phase6-ineligible').send({ orderItemId: pendingCheckout.body.order.items[0].id, quantity: 1, reason: 'Pending' });
  expect(tooMuch.status).toBe(409); expect(invalid.status).toBe(400); expect(ineligible.status).toBe(409);
});

test('admin approval is MOCK-idempotent and reverses commission proportionally', async () => {
  const returnId = (await request(app).get('/returns').set('Authorization', `Bearer ${customerToken}`)).body.returns.find((item: { status: string }) => item.status === 'requested').id;
  const nonAdmin = await request(app).post(`/admin/returns/${returnId}/approve`).set('Authorization', `Bearer ${customerToken}`);
  const responses = await Promise.all(Array.from({ length: 5 }, () => request(app).post(`/admin/returns/${returnId}/approve`).set('Authorization', `Bearer ${adminToken}`)));
  const refunds = await pool.query<{ count: string }>('SELECT count(*)::text AS count FROM refunds WHERE return_id = $1', [returnId]);
  const commission = await pool.query<{ amount: string; rate: string }>('SELECT commission_amount AS amount, commission_rate AS rate FROM commissions WHERE order_item_id = $1', [paidOrderItem]);
  expect(nonAdmin.status).toBe(403); expect(responses.every((response) => response.status === 200)).toBe(true); expect(new Set(responses.map((response) => response.body.refund.id)).size).toBe(1); expect(refunds.rows[0].count).toBe('1'); expect(commission.rows[0]).toEqual({ amount: '25.00', rate: '0.1000' });
});

test('different idempotency keys cannot exceed remaining refundable quantity', async () => {
  const first = await request(app).post('/returns').set('Authorization', `Bearer ${customerToken}`).set('Idempotency-Key', 'phase6-return-2').send({ orderItemId: paidOrderItem, quantity: 2, reason: 'Remaining items' });
  const excess = await request(app).post('/returns').set('Authorization', `Bearer ${customerToken}`).set('Idempotency-Key', 'phase6-return-excess').send({ orderItemId: paidOrderItem, quantity: 1, reason: 'Excess' });
  expect(first.status).toBe(201); expect(excess.status).toBe(409);
  const approved = await request(app).post(`/admin/returns/${first.body.return.id}/approve`).set('Authorization', `Bearer ${adminToken}`);
  const order = await pool.query<{ status: string }>('SELECT status FROM orders WHERE id = $1', [paidOrder]);
  const stock = await pool.query<{ stock: number }>('SELECT stock_on_hand AS stock FROM skus WHERE id = $1', [paidSku]);
  expect(approved.status).toBe(200); expect(order.rows[0].status).toBe('returned'); expect(stock.rows[0].stock).toBe(7);
});

test('admin rejection creates no refund and returned goods are not restocked', async () => {
  const paid = await createPaidOrder(rejectSku, 'phase6-reject-reservation', 'phase6-reject-checkout');
  const created = await request(app).post('/returns').set('Authorization', `Bearer ${customerToken}`).set('Idempotency-Key', 'phase6-reject-return').send({ orderItemId: paid.itemId, quantity: 1, reason: 'Not needed' });
  const rejected = await request(app).post(`/admin/returns/${created.body.return.id}/reject`).set('Authorization', `Bearer ${adminToken}`);
  const refunds = await pool.query<{ count: string }>('SELECT count(*)::text AS count FROM refunds WHERE return_id = $1', [created.body.return.id]);
  const stock = await pool.query<{ stock: number }>('SELECT stock_on_hand AS stock FROM skus WHERE id = $1', [rejectSku]);
  expect(rejected.status).toBe(200); expect(refunds.rows[0].count).toBe('0'); expect(stock.rows[0].stock).toBe(9);
});

test('commission fallback is deterministic when FastAPI is unavailable', async () => {
  const result = await calculateCommission(19.99, 0.125, 'INR', 'http://127.0.0.1:9');
  expect(result).toEqual({ gross_amount: 19.99, commission_rate: 0.125, commission_amount: 2.5, currency: 'INR' });
});
