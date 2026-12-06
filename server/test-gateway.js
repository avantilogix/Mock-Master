import { randomUUID } from 'node:crypto';
import { razorpayGateway } from '../firebase-functions/razorpay.js';

// Used only by the local dummy server in PLAYWRIGHT_TEST_MODE so browser tests can complete Razorpay purchases
// without contacting Razorpay: the order id is local and the signing secret is public and test-only.
export const E2E_RAZORPAY_SECRET = 'e2e-razorpay-secret';

export const e2eGateway = () => ({
  ...razorpayGateway({ keyId: 'rzp_test_e2e', keySecret: E2E_RAZORPAY_SECRET }),
  createOrder: async ({ amount }) => ({ id: `order_e2e_${randomUUID().replaceAll('-', '')}`, amount, currency: 'INR' }),
  // Local orders have no payments at Razorpay, so recovery never finds anything to reconcile.
  capturedPayment: async () => null,
});
