import {createHmac} from 'node:crypto';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {expect} from '@playwright/test';

// The local test server (PLAYWRIGHT_TEST_MODE) signs payments with this public, test-only secret instead of calling Razorpay.
export const razorpaySecret = 'e2e-razorpay-secret';
export const signPayment = (orderId, paymentId) =>
  createHmac('sha256', razorpaySecret).update(`${orderId}|${paymentId}`).digest('hex');

const databasePath = () =>
  join(process.cwd(), process.env.PLAYWRIGHT_DATA_DIR || './data/playwright-admin-audit-tests', 'mock-master.sqlite');

// Completes a course purchase exactly like the browser does: create the Razorpay order, then verify the signed payment.
export async function payCourse(request, courseId, headers, data = {}) {
  const created = await request.post('/api/create-order', {headers, data: {courseId, ...data}});
  expect(created.status(), await created.text()).toBe(201);
  const {order_id: orderId} = await created.json();
  const paymentId = `pay_${orderId}`;
  const verified = await request.post('/api/verify-payment', {headers, data: {
    razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signPayment(orderId, paymentId)}});
  expect(verified.status(), await verified.text()).toBe(200);
  const state = await (await request.get(`/api/courses/${courseId}/payment`, {headers})).json();
  return state.order.id;
}

// Orders from before Razorpay-only checkout (manual UPI proof) can no longer be created through the API,
// so tests that exercise them, such as admin review and analytics, write the finished row directly.
export function legacyOrder({headers, course, status = 'approved', reference, note = ''}) {
  const phone = headers.Authorization.split('dummy:')[1];
  const uid = `dummy-${phone.slice(1)}`;
  const db = new DatabaseSync(databasePath());
  try {
    db.exec('PRAGMA busy_timeout=5000');
    db.prepare('INSERT OR IGNORE INTO users (uid, phone) VALUES (?, ?)').run(uid, phone);
    const {price} = db.prepare('SELECT price FROM courses WHERE id=?').get(course);
    const id = `legacy-${uid}-${course}`;
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO orders (id, uid, course, amount, original_amount, payment_status, transaction_ref, payment_note,
      review_note, submitted_at, payment, reviewed_at, reviewed_by) VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?)
      ON CONFLICT (uid, course) DO UPDATE SET payment_status=excluded.payment_status, transaction_ref=excluded.transaction_ref,
        review_note=excluded.review_note, payment=excluded.payment, submitted_at=excluded.submitted_at`)
      .run(id, uid, course, price, price, status, reference, note, now, status === 'approved' ? `manual:${id}` : null,
        status === 'approved' ? now : '', status === 'approved' ? 'admin' : '');
    return id;
  } finally {
    db.close();
  }
}

// Replaces Razorpay's hosted checkout in the browser: "paying" signs the order with the test secret and calls the handler.
export async function installFakeRazorpayCheckout(page) {
  await page.addInitScript(secret => {
    window.Razorpay = class {
      constructor(options) { this.options = options; }
      on() {}
      open() {
        const encoder = new TextEncoder();
        const paymentId = `pay_${this.options.order_id}`;
        crypto.subtle.importKey('raw', encoder.encode(secret), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign'])
          .then(key => crypto.subtle.sign('HMAC', key, encoder.encode(`${this.options.order_id}|${paymentId}`)))
          .then(signature => this.options.handler({
            razorpay_order_id: this.options.order_id, razorpay_payment_id: paymentId,
            razorpay_signature: [...new Uint8Array(signature)].map(byte => byte.toString(16).padStart(2, '0')).join(''),
          }));
      }
    };
  }, razorpaySecret);
}
