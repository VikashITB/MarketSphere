import crypto from 'node:crypto';
import express from 'express';

type MockEvent = { id: string; type: 'payment.succeeded' | 'payment.failed'; data: { orderId: string; paymentId: string; amount: number; currency: string } };
type PaymentOutcome = 'succeeded' | 'failed';

function requireApiKey(req: express.Request, res: express.Response, next: express.NextFunction) {
  const expected = process.env.PAYMENT_MOCK_API_KEY;
  const supplied = req.header('X-Payment-Mock-Api-Key');
  if (!expected || expected.length < 16 || !supplied || supplied.length !== expected.length ||
      !crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  return next();
}

function createMockPaymentEvent(orderId: string, amount: number, currency: string, outcome: PaymentOutcome): MockEvent {
  return {
    id: `mock_evt_${crypto.randomBytes(12).toString('hex')}`,
    type: `payment.${outcome}`,
    data: {
      orderId,
      amount,
      currency,
      paymentId: `mock_pay_${crypto.randomBytes(10).toString('hex')}`
    }
  };
}

async function sendMockPaymentEvent(event: MockEvent, endpoint: string, secret: string) {
  const body = JSON.stringify(event);
  const signature = crypto.createHmac('sha256', secret).update(body).digest('hex');
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-mock-payment-signature': signature },
    body
  });
  return { status: response.status, body: await response.text() };
}

const app = express();
app.use(express.json({ limit: '16kb' }));
app.get('/health', (_req, res) => res.json({ status: 'ok', mock: true }));
app.post('/simulate', requireApiKey, async (req, res) => {
  try {
    const body = req.body as { orderId?: unknown; amount?: unknown; currency?: unknown; outcome?: unknown } | undefined;
    const { orderId, amount, currency = 'INR', outcome = 'succeeded' } = body ?? {};
    if (
      typeof orderId !== 'string' ||
      typeof amount !== 'number' ||
      !Number.isFinite(amount) ||
      amount < 0 ||
      typeof currency !== 'string' ||
      !/^[A-Z]{3}$/.test(currency) ||
      (outcome !== 'succeeded' && outcome !== 'failed')
    ) {
      return res.status(400).json({ error: 'orderId, amount, currency and a valid outcome are required' });
    }
    const endpoint = `${process.env.API_WEBHOOK_URL ?? 'http://api:3000'}/webhooks/payments/mock`;
    const event = createMockPaymentEvent(orderId, amount, currency, outcome);
    const secret = process.env.MOCK_PAYMENT_WEBHOOK_SECRET;
    if (!secret || secret.length < 16) throw new Error('MOCK_PAYMENT_WEBHOOK_SECRET must be configured');
    const delivered = await sendMockPaymentEvent(event, endpoint, secret);
    res.status(delivered.status).type('application/json').send(delivered.body);
  } catch (error) {
    console.error('MOCK payment delivery failed:', error);
    res.status(502).json({ error: 'MOCK payment delivery failed' });
  }
});
const port = Number(process.env.PORT ?? 3002);
if (!process.env.MOCK_PAYMENT_WEBHOOK_SECRET || process.env.MOCK_PAYMENT_WEBHOOK_SECRET.length < 16) {
  throw new Error('MOCK_PAYMENT_WEBHOOK_SECRET must be configured with at least 16 characters');
}
if (!process.env.PAYMENT_MOCK_API_KEY || process.env.PAYMENT_MOCK_API_KEY.length < 16) {
  throw new Error('PAYMENT_MOCK_API_KEY must be configured with at least 16 characters');
}
const server = app.listen(port, () => console.log(`MarketSphere MOCK payment service listening on port ${port}`));
process.once('SIGINT', () => server.close());
process.once('SIGTERM', () => server.close());
