import request from 'supertest';

process.env.NODE_ENV = 'production';

jest.mock('../src/db/client', () => ({ pool: { query: jest.fn() } }));
jest.mock('../src/http/middleware', () => {
  const actual = jest.requireActual('../src/http/middleware');
  return {
    ...actual,
    authenticate: (req: any, _res: any, next: () => void) => {
      req.user = { id: '00000000-0000-0000-0000-000000000004', role: 'customer' };
      next();
    },
    requireRole: () => (_req: any, _res: any, next: () => void) => next(),
    validate: () => (req: any, _res: any, next: () => void) => next()
  };
});

const { app } = require('../src/http/app') as typeof import('../src/http/app');
const { pool } = require('../src/db/client') as typeof import('../src/db/client');

test('forwards the browser payment simulation route in production', async () => {
  (pool.query as jest.Mock).mockResolvedValue({ rowCount: 1, rows: [{ total: '125.00', currency: 'INR' }] });
  const fetchMock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ mock: true, paymentStatus: 'succeeded' }) });
  global.fetch = fetchMock as typeof fetch;

  const response = await request(app)
    .post('/payments/mock/simulate')
    .send({ orderId: '00000000-0000-0000-0000-000000000010', outcome: 'succeeded' });

  expect(response.status).toBe(200);
  expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/simulate$/), expect.objectContaining({
    method: 'POST',
    headers: expect.objectContaining({ 'x-payment-mock-api-key': expect.any(String) }),
    body: JSON.stringify({ orderId: '00000000-0000-0000-0000-000000000010', amount: 125, currency: 'INR', outcome: 'succeeded' })
  }));
});
