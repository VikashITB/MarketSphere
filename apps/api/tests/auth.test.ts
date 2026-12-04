import request from 'supertest';
import jwt from 'jsonwebtoken';
import { app } from '../src/http/app';
import { env } from '../src/config/env';
import { migrate } from '../src/db/migrate';
import { seed } from '../src/db/seed';
import { pool } from '../src/db/client';
import { customerOrderOwnership, sellerOwnership } from '../src/http/middleware';

const prefix = 'phase2-auth';
const email = (name: string) => `${prefix}-${name}@example.test`;
const cookieFrom = (response: request.Response) => response.headers['set-cookie']?.[0]?.split(';')[0] as string;
const expectRequestId = (response: request.Response) => expect(response.headers['x-request-id']).toBeTruthy();

async function register(name: string) {
  return request(app).post('/auth/register').send({ fullName: `Phase 2 ${name}`, email: email(name), password: 'Phase2-password-123' });
}

function invoke(middleware: typeof sellerOwnership, req: unknown): Promise<unknown> {
  return new Promise((resolve) => middleware(req as never, {} as never, (error) => resolve(error ?? null)));
}

beforeAll(async () => {
  await migrate();
  await seed();
  await pool.query(`DELETE FROM orders WHERE order_number LIKE 'PHASE2-%'`);
  await pool.query(`DELETE FROM refresh_sessions`);
  await pool.query(`DELETE FROM users WHERE email LIKE '${prefix}-%'`);
});

afterAll(async () => {
  await pool.query(`DELETE FROM orders WHERE order_number LIKE 'PHASE2-%'`);
  await pool.query(`DELETE FROM refresh_sessions`);
  await pool.query(`DELETE FROM users WHERE email LIKE '${prefix}-%'`);
  await pool.end();
});

test('registers customers, ignores requested privileged role, and returns request ID', async () => {
  const response = await request(app).post('/auth/register').send({ fullName: 'Customer', email: email('register'), password: 'Phase2-password-123', role: 'admin' });
  expect(response.status).toBe(201); expect(response.body.user.role).toBe('customer'); expect(response.body.user.passwordHash).toBeUndefined();
  expect(response.body.accessToken).toEqual(expect.any(String)); expect(cookieFrom(response)).toContain('refresh_token='); expectRequestId(response);
});

test('rejects duplicate email and invalid Zod input with safe errors', async () => {
  const duplicate = await register('duplicate');
  const response = await request(app).post('/auth/register').send({ fullName: 'Again', email: email('duplicate'), password: 'Phase2-password-123' });
  expect(duplicate.status).toBe(201); expect(response.status).toBe(409); expect(response.body.error.code).toBe('EMAIL_IN_USE'); expectRequestId(response);
  const invalid = await request(app).post('/auth/register').send({ fullName: '', email: 'not-an-email', password: 'short' });
  expect(invalid.status).toBe(400); expect(invalid.body.error.code).toBe('VALIDATION_ERROR'); expect(JSON.stringify(invalid.body)).not.toMatch(/stack|password|secret/i); expectRequestId(invalid);
});

test('logs in with bcrypt verification and rejects wrong passwords', async () => {
  await register('login');
  const success = await request(app).post('/auth/login').send({ email: email('login'), password: 'Phase2-password-123' });
  expect(success.status).toBe(200); expect(success.body.user.role).toBe('customer'); expectRequestId(success);
  const wrong = await request(app).post('/auth/login').send({ email: email('login'), password: 'wrong-password' });
  expect(wrong.status).toBe(401); expect(wrong.body.error.message).toBe('Invalid email or password'); expectRequestId(wrong);
});

test('rejects expired and invalid access tokens and protects admin routes by role', async () => {
  const expired = jwt.sign({ sub: '00000000-0000-0000-0000-000000000004' }, env.JWT_ACCESS_SECRET, { expiresIn: -1 });
  const invalid = await request(app).get('/auth/me').set('Authorization', 'Bearer not-a-jwt');
  const expiredResponse = await request(app).get('/auth/me').set('Authorization', `Bearer ${expired}`);
  expect(invalid.status).toBe(401); expect(expiredResponse.status).toBe(401); expectRequestId(invalid); expectRequestId(expiredResponse);
  const customer = await request(app).post('/auth/login').send({ email: 'customer@marketsphere.test', password: process.env.SEED_PASSWORD });
  const seller = await request(app).post('/auth/login').send({ email: 'seller1@marketsphere.test', password: process.env.SEED_PASSWORD });
  const admin = await request(app).post('/auth/login').send({ email: 'admin@marketsphere.test', password: process.env.SEED_PASSWORD });
  expect((await request(app).get('/admin/check').set('Authorization', `Bearer ${customer.body.accessToken}`)).status).toBe(403);
  expect((await request(app).get('/admin/check').set('Authorization', `Bearer ${seller.body.accessToken}`)).status).toBe(403);
  expect((await request(app).get('/admin/check').set('Authorization', `Bearer ${admin.body.accessToken}`)).status).toBe(200);
});

test('rotates refresh tokens and revokes the entire family on reuse', async () => {
  const first = await register('rotate');
  const oldCookie = cookieFrom(first);
  const rotated = await request(app).post('/auth/refresh').set('Cookie', oldCookie);
  expect(rotated.status).toBe(200); expect(cookieFrom(rotated)).not.toBe(oldCookie); expectRequestId(rotated);
  const reuse = await request(app).post('/auth/refresh').set('Cookie', oldCookie);
  expect(reuse.status).toBe(401); expect(reuse.body.error.code).toBe('INVALID_REFRESH_TOKEN');
  const familyRevoked = await request(app).post('/auth/refresh').set('Cookie', cookieFrom(rotated));
  expect(familyRevoked.status).toBe(401); expectRequestId(familyRevoked);
});

test('logout invalidates the refresh session', async () => {
  const registered = await register('logout');
  const cookie = cookieFrom(registered);
  const logout = await request(app).post('/auth/logout').set('Cookie', cookie);
  expect(logout.status).toBe(204); expectRequestId(logout);
  const refresh = await request(app).post('/auth/refresh').set('Cookie', cookie);
  expect(refresh.status).toBe(401); expectRequestId(refresh);
});

test('inactive accounts cannot authenticate', async () => {
  await register('inactive');
  await pool.query('UPDATE users SET is_active = false WHERE email = $1', [email('inactive')]);
  const response = await request(app).post('/auth/login').send({ email: email('inactive'), password: 'Phase2-password-123' });
  expect(response.status).toBe(401); expect(response.body.error.code).toBe('ACCOUNT_INACTIVE'); expectRequestId(response);
});

test('current user endpoint never exposes password hashes', async () => {
  const registered = await register('me');
  const response = await request(app).get('/auth/me').set('Authorization', `Bearer ${registered.body.accessToken}`);
  expect(response.status).toBe(200); expect(response.body.user.password_hash).toBeUndefined(); expect(response.body.user.passwordHash).toBeUndefined(); expectRequestId(response);
});

test('ownership policies return safe 404 for foreign seller and customer resources', async () => {
  const sellers = await pool.query<{ id: string; userId: string }>(`SELECT s.id, s.user_id AS "userId" FROM sellers s JOIN users u ON u.id=s.user_id WHERE u.email IN ('seller1@marketsphere.test','seller2@marketsphere.test') ORDER BY u.email`);
  const foreignSellerError = await invoke(sellerOwnership, { params: { sellerId: sellers.rows[1].id }, user: { id: sellers.rows[0].userId, role: 'seller' } });
  expect((foreignSellerError as { status: number }).status).toBe(404);

  const foreign = await register('foreign-order');
  const foreignId = (await pool.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [email('foreign-order')])).rows[0].id;
  const orderId = '90000000-0000-0000-0000-000000000002';
  await pool.query(`INSERT INTO orders(id, customer_id, order_number, checkout_idempotency_key, subtotal, total) VALUES ($1,$2,'PHASE2-ORDER-2','PHASE2-CHECKOUT-2',10,10)`, [orderId, foreignId]);
  const customerId = (await pool.query<{ id: string }>(`SELECT id FROM users WHERE email='customer@marketsphere.test'`)).rows[0].id;
  const foreignOrderError = await invoke(customerOrderOwnership, { params: { orderId }, user: { id: customerId, role: 'customer' } });
  expect((foreignOrderError as { status: number }).status).toBe(404);
  expect(foreign.body.accessToken).toEqual(expect.any(String));
});

test('health, not-found, and every tested response include request IDs without stack traces', async () => {
  const health = await request(app).get('/health');
  const notFound = await request(app).get('/does-not-exist');
  expect(health.status).toBe(200); expect(notFound.status).toBe(404); expectRequestId(health); expectRequestId(notFound);
  expect(JSON.stringify(notFound.body)).not.toMatch(/Error:|at |stack/i);
});
