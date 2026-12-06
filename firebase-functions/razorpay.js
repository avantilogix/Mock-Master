import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import Razorpay from 'razorpay';
import { fail } from './documents.js';

export const MIN_ORDER_PAISE = 100;

export function razorpayGateway({ keyId, keySecret } = {}) {
  keyId = keyId?.trim();
  keySecret = keySecret?.trim();
  if (!keyId || !keySecret) return null;
  const client = new Razorpay({ key_id: keyId, key_secret: keySecret });
  return {
    keyId,
    async createOrder({ amount, notes }) {
      try {
        return await client.orders.create({
          amount, currency: 'INR', receipt: `ms_${randomUUID().replaceAll('-', '')}`, notes,
        });
      } catch (error) {
        const code = error?.error?.code || error?.code || 'UNKNOWN';
        const description = error?.error?.description || error?.description || error?.message || '';
        console.error('Razorpay order failed:', error?.statusCode, code, description);
        if (error?.statusCode === 401) fail(503, 'Online payments are temporarily unavailable.');
        fail(500, 'Razorpay could not create the order.');
      }
    },
    isValidSignature({ orderId, paymentId, signature }) {
      const expected = createHmac('sha256', keySecret).update(`${orderId}|${paymentId}`).digest();
      const received = Buffer.from(signature, 'hex');
      return received.length === expected.length && timingSafeEqual(received, expected);
    },
    // Confirms directly with Razorpay whether an order was paid, for orders whose
    // in-app confirmation never arrived (for example when Android killed the app mid-UPI).
    async capturedPayment(orderId) {
      try {
        const result = await client.orders.fetchPayments(orderId);
        const payments = Array.isArray(result?.items) ? result.items : [];
        return payments.find(payment => payment?.status === 'captured' && typeof payment?.id === 'string') || null;
      } catch (error) {
        const code = error?.error?.code || error?.code || 'UNKNOWN';
        console.error('Razorpay payment lookup failed:', error?.statusCode, code);
        return null;
      }
    },
  };
}

// Orders a user abandoned mid-checkout (or cancelled locally after the money left their bank)
// can still hold a captured payment at Razorpay; these are the ones worth reconciling.
export const RECOVERABLE_RAZORPAY_STATUSES = ['created', 'cancelled'];
export const PAYMENT_RECOVERY_LIMIT = 8;

export function recoverablePayments(orders) {
  return orders
    .filter(order => RECOVERABLE_RAZORPAY_STATUSES.includes(order.status))
    .sort((a, b) => String(b.createdAt || b.created_at || '').localeCompare(String(a.createdAt || a.created_at || '')))
    .slice(0, PAYMENT_RECOVERY_LIMIT);
}

export function requireRazorpay(gateway) {
  if (!gateway) fail(503, 'Online payments are not configured.');
  return gateway;
}

export function requireOrderAmount(amount) {
  if (!Number.isInteger(amount) || amount < MIN_ORDER_PAISE) {
    fail(422, 'The amount to pay online must be at least ₹1.');
  }
}

export function razorpayCheckoutFields(body) {
  const fields = {
    orderId: body?.razorpay_order_id,
    paymentId: body?.razorpay_payment_id,
    signature: body?.razorpay_signature,
  };
  for (const item of Object.values(fields)) {
    if (typeof item !== 'string' || !item || item.length > 200) fail(400, 'Missing payment verification details.');
  }
  return fields;
}

export function requireValidSignature(gateway, fields) {
  if (!gateway.isValidSignature(fields)) fail(400, 'Payment signature verification failed.');
}
