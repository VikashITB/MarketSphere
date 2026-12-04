import request from 'supertest';
import { app } from '../src/http/app';
import { migrate } from '../src/db/migrate';
import { seed } from '../src/db/seed';
import { pool } from '../src/db/client';
import { releaseExpiredReservations } from '../src/reservation/service';
import { createMockPaymentEvent, signMockPaymentEvent } from '../src/services/payment-mock';

const password = process.env.SEED_PASSWORD as string;
let seller1Token: string;
let seller2Token: string;
let adminToken: string;
let customerToken: string;
let foreignCustomerToken: string;
let product1: string;
let product2: string;
let checkoutSku: string;
let multiSellerSku: string;
let webhookSku: string;
let failureSku: string;
let invalidSignatureSku: string;
let expirySku: string;

async function login(email: string) {
  const response = await request(app).post('/auth/login').send({ email, password });
  expect(response.status).toBe(200);
  return response.body.accessToken as string;
}

async function register(name: string) {
  const response = await request(app).post('/auth/register').send({ fullName: `Phase 5 ${name}`, email: `phase5-${name}@example.test`, password: 'Phase5-password-123' });
  expect(response.status).toBe(201);
  return response.body.accessToken as string;
}

async function createProduct(token: string, slug: string, name: string) {
  const response = await request(app).post('/seller/products').set('Authorization', `Bearer ${token}`).send({ name, slug, category: 'phase5', status: 'active' });
  expect(response.status).toBe(201);
  return response.body.product.id as string;
}

async function createSku(token: string, productId: string, code: string, stock = 10) {
  const response = await request(app).post(`/seller/products/${productId}/skus`).set('Authorization', `Bearer ${token}`).send({ skuCode: code, price: 125, currency: 'INR', stockOnHand: stock });
  expect(response.status).toBe(201);
  return response.body.sku.id as string;
}

async function reserve(token: string, skuId: string, key: string, quantity = 1) {
  const response = await request(app).post('/checkout/reservations').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', key).send({ skuId, quantity });
  expect(response.status).toBe(201);
  return response.body.reservation.id as string;
}

async function checkout(token: string, reservationIds: string[], key: string) {
  return request(app).post('/checkout').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', key).send({ reservationIds });
}

async function webhook(event: ReturnType<typeof createMockPaymentEvent>, signature = signMockPaymentEvent(JSON.stringify(event))) {
  return request(app).post('/webhooks/payments/mock').set('Content-Type', 'application/json').set('X-Mock-Payment-Signature', signature).send(JSON.stringify(event));
}

beforeAll(async () => {
  await migrate();
  await seed();
  await pool.query(`DELETE FROM reservations WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase5-%@example.test') OR order_id IN (SELECT id FROM orders WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase5-%@example.test')) OR idempotency_key LIKE 'phase5-%'`);
  await pool.query(`DELETE FROM payments WHERE order_id IN (SELECT id FROM orders WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase5-%@example.test'))`);
  await pool.query(`DELETE FROM commissions WHERE order_item_id IN (SELECT id FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase5-%@example.test')))`);
  await pool.query(`DELETE FROM stock_ledger WHERE sku_id IN (SELECT id FROM skus WHERE product_id IN (SELECT id FROM products WHERE slug LIKE 'phase5-%'))`);
  await pool.query(`DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase5-%@example.test'))`);
  await pool.query(`DELETE FROM orders WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase5-%@example.test')`);
  await pool.query(`DELETE FROM skus WHERE product_id IN (SELECT id FROM products WHERE slug LIKE 'phase5-%')`);
  await pool.query(`DELETE FROM products WHERE slug LIKE 'phase5-%'`);
  await pool.query(`DELETE FROM refresh_sessions WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'phase5-%@example.test')`);
  await pool.query(`DELETE FROM users WHERE email LIKE 'phase5-%@example.test'`);
  seller1Token = await login('seller1@marketsphere.test');
  seller2Token = await login('seller2@marketsphere.test');
  adminToken = await login('admin@marketsphere.test');
  customerToken = await register('customer');
  foreignCustomerToken = await register('foreign');
  product1 = await createProduct(seller1Token, 'phase5-seller-one', 'Phase 5 Seller One Product');
  product2 = await createProduct(seller2Token, 'phase5-seller-two', 'Phase 5 Seller Two Product');
  checkoutSku = await createSku(seller1Token, product1, 'PHASE5-CHECKOUT');
  multiSellerSku = await createSku(seller2Token, product2, 'PHASE5-MULTI-SELLER');
  webhookSku = await createSku(seller1Token, product1, 'PHASE5-WEBHOOK');
  failureSku = await createSku(seller1Token, product1, 'PHASE5-FAILURE');
  invalidSignatureSku = await createSku(seller1Token, product1, 'PHASE5-SIGNATURE');
  expirySku = await createSku(seller1Token, product1, 'PHASE5-EXPIRY');
});

afterAll(async () => {
  await pool.query(`DELETE FROM reservations WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase5-%@example.test') OR order_id IN (SELECT id FROM orders WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase5-%@example.test')) OR idempotency_key LIKE 'phase5-%'`);
  await pool.query(`DELETE FROM payments WHERE order_id IN (SELECT id FROM orders WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase5-%@example.test'))`);
  await pool.query(`DELETE FROM commissions WHERE order_item_id IN (SELECT id FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase5-%@example.test')))`);
  await pool.query(`DELETE FROM stock_ledger WHERE sku_id IN (SELECT id FROM skus WHERE product_id IN (SELECT id FROM products WHERE slug LIKE 'phase5-%'))`);
  await pool.query(`DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase5-%@example.test'))`);
  await pool.query(`DELETE FROM orders WHERE customer_id IN (SELECT id FROM users WHERE email LIKE 'phase5-%@example.test')`);
  await pool.query(`DELETE FROM skus WHERE product_id IN (SELECT id FROM products WHERE slug LIKE 'phase5-%')`);
  await pool.query(`DELETE FROM products WHERE slug LIKE 'phase5-%'`);
  await pool.query(`DELETE FROM refresh_sessions WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'phase5-%@example.test')`);
  await pool.query(`DELETE FROM users WHERE email LIKE 'phase5-%@example.test'`);
  await pool.end();
});

test('valid checkout creates one pending order and snapshots server-side price data', async () => {
  const reservationId = await reserve(customerToken, checkoutSku, 'phase5-checkout-1', 2);
  const response = await checkout(customerToken, [reservationId], 'phase5-checkout-key-1');
  expect(response.status).toBe(201); expect(response.body.order.status).toBe('pending'); expect(response.body.order.items[0].quantity).toBe(2); expect(response.body.order.items[0].unitPrice).toBe(125); expect(response.body.order.total).toBe('250.00');
});

test('checkout is idempotent and conflicting payloads return 409', async () => {
  const firstReservation = await reserve(customerToken, checkoutSku, 'phase5-idem-reservation-1');
  const first = await checkout(customerToken, [firstReservation], 'phase5-checkout-idem');
  const repeat = await checkout(customerToken, [firstReservation], 'phase5-checkout-idem');
  const secondReservation = await reserve(customerToken, failureSku, 'phase5-idem-reservation-2');
  const conflict = await checkout(customerToken, [secondReservation], 'phase5-checkout-idem');
  await request(app).post(`/reservations/${secondReservation}/cancel`).set('Authorization', `Bearer ${customerToken}`);
  const orders = await pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM orders WHERE checkout_idempotency_key = 'phase5-checkout-idem'`);
  expect(first.status).toBe(201); expect(repeat.status).toBe(200); expect(repeat.body.order.id).toBe(first.body.order.id); expect(conflict.status).toBe(409); expect(orders.rows[0].count).toBe('1');
});

test('foreign and expired reservations cannot be checked out', async () => {
  const foreignReservation = await reserve(foreignCustomerToken, failureSku, 'phase5-foreign-reservation');
  const foreignCheckout = await checkout(customerToken, [foreignReservation], 'phase5-foreign-checkout');
  await request(app).post(`/reservations/${foreignReservation}/cancel`).set('Authorization', `Bearer ${foreignCustomerToken}`);
  const expiredReservation = await reserve(customerToken, expirySku, 'phase5-expired-reservation');
  await pool.query('UPDATE reservations SET expires_at = now() - interval \'1 second\' WHERE id = $1', [expiredReservation]);
  const expiredCheckout = await checkout(customerToken, [expiredReservation], 'phase5-expired-checkout');
  expect(foreignCheckout.status).toBe(404); expect(expiredCheckout.status).toBe(409);
});

test('customer ownership and seller-scoped order visibility are enforced', async () => {
  const first = await reserve(customerToken, checkoutSku, 'phase5-multi-1');
  const second = await reserve(customerToken, multiSellerSku, 'phase5-multi-2');
  const created = await checkout(customerToken, [first, second], 'phase5-multi-checkout');
  const customerOrder = await request(app).get(`/orders/${created.body.order.id}`).set('Authorization', `Bearer ${customerToken}`);
  const foreignOrder = await request(app).get(`/orders/${created.body.order.id}`).set('Authorization', `Bearer ${foreignCustomerToken}`);
  const sellerOne = await request(app).get('/seller/orders').set('Authorization', `Bearer ${seller1Token}`);
  const sellerTwo = await request(app).get('/seller/orders').set('Authorization', `Bearer ${seller2Token}`);
  const admin = await request(app).get('/admin/orders').set('Authorization', `Bearer ${adminToken}`);
  expect(customerOrder.status).toBe(200); expect(customerOrder.body.order.items).toHaveLength(2); expect(foreignOrder.status).toBe(404); expect(sellerOne.body.orders[0].items).toHaveLength(1); expect(sellerTwo.body.orders[0].items).toHaveLength(1); expect(sellerOne.body.orders[0].items[0].sellerId).not.toBe(sellerTwo.body.orders[0].items[0].sellerId); expect(admin.body.orders.some((order: { id: string }) => order.id === created.body.order.id)).toBe(true);
});

test('admin order transitions are explicit and invalid transitions are rejected', async () => {
  const reservationId = await reserve(customerToken, failureSku, 'phase5-transition');
  const created = await checkout(customerToken, [reservationId], 'phase5-transition-checkout');
  const invalid = await request(app).patch(`/admin/orders/${created.body.order.id}/status`).set('Authorization', `Bearer ${adminToken}`).send({ status: 'shipped' });
  const customerAttempt = await request(app).patch(`/admin/orders/${created.body.order.id}/status`).set('Authorization', `Bearer ${customerToken}`).send({ status: 'cancelled' });
  const cancelled = await request(app).patch(`/admin/orders/${created.body.order.id}/status`).set('Authorization', `Bearer ${adminToken}`).send({ status: 'cancelled' });
  expect(invalid.status).toBe(409); expect(customerAttempt.status).toBe(403); expect(cancelled.status).toBe(200); expect(cancelled.body.order.status).toBe('cancelled');
});

test('five duplicate signed success webhooks consume payment and inventory exactly once', async () => {
  const reservationId = await reserve(customerToken, webhookSku, 'phase5-webhook-reservation', 2);
  const created = await checkout(customerToken, [reservationId], 'phase5-webhook-checkout');
  const event = createMockPaymentEvent(created.body.order.id, 250, 'INR', 'succeeded');
  const body = JSON.stringify(event);
  const responses = await Promise.all(Array.from({ length: 5 }, () => webhook(event, signMockPaymentEvent(body))));
  const payment = await pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM payments WHERE provider_event_id = $1`, [event.id]);
  const sale = await pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM stock_ledger WHERE idempotency_key LIKE $1`, [`order-sale-${created.body.order.id}-%`]);
  const state = await pool.query<{ status: string; stockOnHand: number; reservedQty: number }>(`SELECT o.status, k.stock_on_hand AS "stockOnHand", k.reserved_qty AS "reservedQty" FROM orders o JOIN reservations r ON r.order_id=o.id JOIN skus k ON k.id=r.sku_id WHERE o.id=$1`, [created.body.order.id]);
  const shipped = await request(app).patch(`/admin/orders/${created.body.order.id}/status`).set('Authorization', `Bearer ${adminToken}`).send({ status: 'shipped' });
  const delivered = await request(app).patch(`/admin/orders/${created.body.order.id}/status`).set('Authorization', `Bearer ${adminToken}`).send({ status: 'delivered' });
  expect(responses.every((response) => response.status === 200)).toBe(true); expect(payment.rows[0].count).toBe('1'); expect(sale.rows[0].count).toBe('1'); expect(state.rows[0]).toEqual({ status: 'paid', stockOnHand: 8, reservedQty: 0 }); expect(shipped.status).toBe(200); expect(delivered.status).toBe(200);
});

test('invalid webhook signature makes no database changes', async () => {
  const reservationId = await reserve(customerToken, invalidSignatureSku, 'phase5-invalid-signature-reservation');
  const created = await checkout(customerToken, [reservationId], 'phase5-invalid-signature-checkout');
  const event = createMockPaymentEvent(created.body.order.id, 125, 'INR', 'succeeded');
  const response = await webhook(event, '00'.repeat(32));
  const state = await pool.query<{ status: string; reservedQty: number }>(`SELECT o.status, k.reserved_qty AS "reservedQty" FROM orders o JOIN reservations r ON r.order_id=o.id JOIN skus k ON k.id=r.sku_id WHERE o.id=$1`, [created.body.order.id]);
  const payment = await pool.query<{ count: string }>('SELECT count(*)::text AS count FROM payments WHERE provider_event_id = $1', [event.id]);
  expect(response.status).toBe(401); expect(state.rows[0]).toEqual({ status: 'pending', reservedQty: 1 }); expect(payment.rows[0].count).toBe('0');
});

test('payment failure cancels the order and releases reservations', async () => {
  const reservationId = await reserve(customerToken, failureSku, 'phase5-payment-failure-reservation');
  const created = await checkout(customerToken, [reservationId], 'phase5-payment-failure-checkout');
  const event = createMockPaymentEvent(created.body.order.id, 125, 'INR', 'failed');
  const response = await webhook(event);
  const state = await pool.query<{ status: string; reservedQty: number; stockOnHand: number }>(`SELECT o.status, k.reserved_qty AS "reservedQty", k.stock_on_hand AS "stockOnHand" FROM orders o JOIN reservations r ON r.order_id=o.id JOIN skus k ON k.id=r.sku_id WHERE o.id=$1`, [created.body.order.id]);
  expect(response.status).toBe(200); expect(state.rows[0]).toEqual({ status: 'cancelled', reservedQty: 0, stockOnHand: 10 });
});

test('unknown events, missing signatures, amount mismatch, and currency mismatch are rejected', async () => {
  const reservationId = await reserve(customerToken, checkoutSku, 'phase5-payment-validation-reservation');
  const created = await checkout(customerToken, [reservationId], 'phase5-payment-validation-checkout');
  const unknown = { id: 'phase5-unknown', type: 'payment.refunded', data: { orderId: created.body.order.id, amount: 125, currency: 'INR' } };
  const unknownResponse = await request(app).post('/webhooks/payments/mock').set('Content-Type', 'application/json').set('X-Mock-Payment-Signature', signMockPaymentEvent(JSON.stringify(unknown))).send(JSON.stringify(unknown));
  const missing = await request(app).post('/webhooks/payments/mock').set('Content-Type', 'application/json').send(JSON.stringify(createMockPaymentEvent(created.body.order.id, 125, 'INR', 'succeeded')));
  const amountEvent = createMockPaymentEvent(created.body.order.id, 126, 'INR', 'succeeded');
  const currencyEvent = createMockPaymentEvent(created.body.order.id, 125, 'USD', 'succeeded');
  expect(unknownResponse.status).toBe(400); expect(missing.status).toBe(401); expect((await webhook(amountEvent)).status).toBe(409); expect((await webhook(currencyEvent)).status).toBe(409);
});

test('expired pending order is cancelled and late payment cannot mark it paid', async () => {
  const reservationId = await reserve(customerToken, expirySku, 'phase5-order-expiry-reservation');
  const created = await checkout(customerToken, [reservationId], 'phase5-order-expiry-checkout');
  await pool.query('UPDATE reservations SET expires_at = now() - interval \'1 second\' WHERE id = $1', [reservationId]);
  expect(await releaseExpiredReservations()).toBeGreaterThanOrEqual(1);
  const event = createMockPaymentEvent(created.body.order.id, 125, 'INR', 'succeeded');
  expect((await webhook(event)).status).toBe(409);
  const state = await pool.query<{ status: string; reservedQty: number }>(`SELECT o.status, k.reserved_qty AS "reservedQty" FROM orders o JOIN reservations r ON r.order_id=o.id JOIN skus k ON k.id=r.sku_id WHERE o.id=$1`, [created.body.order.id]);
  expect(state.rows[0]).toEqual({ status: 'cancelled', reservedQty: 0 });
});
