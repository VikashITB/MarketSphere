import crypto from 'node:crypto';
import { env } from '../../config/env';
import { MockPaymentEvent } from '../../payment/service';

export function createMockPaymentEvent(orderId: string, amount: number, currency: string, outcome: 'succeeded' | 'failed'): MockPaymentEvent {
  return {
    id: `mock_evt_${crypto.randomBytes(12).toString('hex')}`,
    type: `payment.${outcome}` as MockPaymentEvent['type'],
    data: { orderId, amount, currency, paymentId: `mock_pay_${crypto.randomBytes(10).toString('hex')}` }
  };
}

export function signMockPaymentEvent(body: string | Buffer) {
  return crypto.createHmac('sha256', env.MOCK_PAYMENT_WEBHOOK_SECRET).update(body).digest('hex');
}

export async function sendMockPaymentEvent(event: MockPaymentEvent, endpoint = 'http://localhost:3000/webhooks/payments/mock') {
  const body = JSON.stringify(event);
  const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', 'x-mock-payment-signature': signMockPaymentEvent(body) }, body });
  return { status: response.status, body: await response.text() };
}
