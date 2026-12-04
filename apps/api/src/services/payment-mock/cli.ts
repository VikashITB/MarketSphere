import { createMockPaymentEvent, sendMockPaymentEvent } from './index';

const [, , orderId, outcome = 'succeeded', amountText, currency = 'INR', endpoint] = process.argv;
if (!orderId || !amountText || !['succeeded', 'failed'].includes(outcome)) {
  console.error('Usage: npm run payment:mock -- <order-id> <succeeded|failed> <amount> [currency] [endpoint]');
  process.exitCode = 1;
} else {
  const event = createMockPaymentEvent(orderId, Number(amountText), currency, outcome as 'succeeded' | 'failed');
  sendMockPaymentEvent(event, endpoint).then((response) => {
    console.log(`MOCK payment event ${event.id} delivered: HTTP ${response.status}`);
    console.log(response.body);
  }).catch(() => {
    console.error('MOCK payment delivery failed');
    process.exitCode = 1;
  });
}
