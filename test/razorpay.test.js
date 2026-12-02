import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {once} from 'node:events';
import test from 'node:test';
import {createApp} from '../server/app.js';
import {openDatabase} from '../server/database.js';
import {razorpayCheckoutFields, razorpayGateway, requireOrderAmount} from '../firebase-functions/razorpay.js';

const secret = 'test-secret';
const sign = (orderId, paymentId) => createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');

test('Razorpay signatures use HMAC-SHA256 of order and payment ids', () => {
  const gateway = razorpayGateway({keyId: 'rzp_test_key', keySecret: secret});
  const fields = {orderId: 'order_1', paymentId: 'pay_1', signature: sign('order_1', 'pay_1')};
  assert.equal(gateway.isValidSignature(fields), true);
  for (const signature of [sign('order_1', 'pay_2'), 'not-hex', '', fields.signature.slice(2)]) {
    assert.equal(gateway.isValidSignature({...fields, signature}), false);
  }
  assert.equal(razorpayGateway({keyId: 'rzp_test_key'}), null);
});

test('Razorpay input validation rejects missing fields and amounts under one rupee', () => {
  assert.throws(() => razorpayCheckoutFields({razorpay_order_id: 'o', razorpay_payment_id: 'p'}), {status: 400});
  assert.throws(() => requireOrderAmount(99), {status: 422});
  assert.doesNotThrow(() => requireOrderAmount(100));
});

test('online course payment creates a server-priced order and unlocks access only after a valid signature', async t => {
  const db = openDatabase(':memory:');
  for (const uid of ['student', 'other']) db.prepare('INSERT INTO students(uid,phone) VALUES (?,?)').run(uid, uid);
  db.prepare('INSERT INTO courses(id,title,description,price) VALUES (?,?,?,?)').run('one', 'Course one', 'Notes', 10000);
  db.prepare('INSERT INTO courses(id,title,description,price) VALUES (?,?,?,?)').run('cheap', 'Cheap', 'Notes', 50);
  let created = 0;
  const gateway = {...razorpayGateway({keyId: 'rzp_test_key', keySecret: secret}),
    createOrder: async ({amount}) => ({id: `order_${++created}`, amount, currency: 'INR'})};
  const server = createApp({db, verifyToken: async uid => ({uid, phone: '+919000000001'}), razorpay: gateway})
    .listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
  const request = (path, uid, method = 'GET', body) => fetch(`http://127.0.0.1:${server.address().port}/api${path}`,
    {method, headers: {Authorization: `Bearer ${uid}`, 'Content-Type': 'application/json'},
      body: body === undefined ? undefined : JSON.stringify(body)});

  assert.equal((await request('/create-order', 'student', 'POST', {courseId: 'cheap'})).status, 422);
  const created1 = await request('/create-order', 'student', 'POST', {courseId: 'one', amount: 1});
  assert.equal(created1.status, 201);
  assert.deepEqual(await created1.json(),
    {order_id: 'order_1', amount: 10000, currency: 'INR', key_id: 'rzp_test_key', description: 'Course one'});

  assert.equal((await request('/courses/one/payment', 'student', 'POST', {reference: 'PAYMENT123', expectedAmount: 10000})).status, 409);

  const payload = {razorpay_order_id: 'order_1', razorpay_payment_id: 'pay_1', razorpay_signature: sign('order_1', 'pay_1')};
  assert.equal((await request('/verify-payment', 'student', 'POST', {razorpay_order_id: 'order_1'})).status, 400);
  assert.equal((await request('/verify-payment', 'student', 'POST', {...payload, razorpay_signature: sign('order_1', 'pay_x')})).status, 400);
  assert.equal((await request('/courses/one', 'student')).status, 403);
  assert.equal((await request('/verify-payment', 'other', 'POST', payload)).status, 404);

  assert.equal((await request('/verify-payment', 'student', 'POST', payload)).status, 200);
  assert.equal((await request('/courses/one', 'student')).status, 200);
  assert.equal((await request('/verify-payment', 'student', 'POST', payload)).status, 200);
  assert.equal((await request('/create-order', 'student', 'POST', {courseId: 'one'})).status, 409);
  const order = db.prepare('SELECT payment_status, payment, amount FROM orders').get();
  assert.deepEqual({...order}, {payment_status: 'approved', payment: 'razorpay:pay_1', amount: 10000});
});

test('online payments report 503 when Razorpay is not configured', async t => {
  const db = openDatabase(':memory:');
  db.prepare('INSERT INTO students(uid,phone) VALUES (?,?)').run('student', 'student');
  const server = createApp({db, verifyToken: async uid => ({uid, phone: '+919000000001'})}).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/create-order`, {method: 'POST',
    headers: {Authorization: 'Bearer student', 'Content-Type': 'application/json'}, body: JSON.stringify({courseId: 'one'})});
  assert.equal(response.status, 503);
});
