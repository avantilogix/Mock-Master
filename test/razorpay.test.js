import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {once} from 'node:events';
import test from 'node:test';
import {PDFDocument} from 'pdf-lib';
import {createApp} from '../server/app.js';
import {openDatabase} from '../server/database.js';
import {fakeGateway} from './online-payment.js';
import {razorpayCheckoutFields, razorpayGateway, recoverablePayments, requireOrderAmount} from '../firebase-functions/razorpay.js';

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
  for (const uid of ['student', 'other']) db.prepare('INSERT INTO users(uid,phone) VALUES (?,?)').run(uid, uid);
  db.prepare('INSERT INTO courses(id,title,description,price) VALUES (?,?,?,?)').run('one', 'Course one', 'Notes', 10000);
  db.prepare('INSERT INTO courses(id,title,description,price) VALUES (?,?,?,?)').run('cheap', 'Cheap', 'Notes', 50);
  let created = 0;
  const gateway = {...razorpayGateway({keyId: 'rzp_test_key', keySecret: secret}),
      createOrder: async ({amount}) => ({id: `order_${++created}`, amount, currency: 'INR'}),
      capturedPayment: async () => null};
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

test('recoverable payments pick only abandoned or cancelled orders, newest first, with a bound', () => {
  const orders = [
    {id: 'a', status: 'created', createdAt: '2026-01-01'},
    {id: 'b', status: 'paid', createdAt: '2026-01-02'},
    {id: 'c', status: 'cancelled', createdAt: '2026-01-03'},
  ];
  assert.deepEqual(recoverablePayments(orders).map(order => order.id), ['c', 'a']);
  const many = Array.from({length: 20}, (_, index) => ({id: index, status: 'created', created_at: `2026-02-${String(index + 1).padStart(2, '0')}`}));
  const picked = recoverablePayments(many);
  assert.equal(picked.length, 8);
  assert.equal(picked[0].id, 19);
});

test('a captured payment whose confirmation never arrived is recovered without double charging', async t => {
  const db = openDatabase(':memory:');
  db.prepare('INSERT INTO users(uid,phone) VALUES (?,?)').run('student', 'student');
  db.prepare('INSERT INTO courses(id,title,description,price) VALUES (?,?,?,?)').run('one', 'Course one', 'Notes', 10000);
  const pdf = await PDFDocument.create();
  pdf.addPage();
  db.prepare('INSERT INTO ebooks(id,title,description,price,pages,pdf,created_at) VALUES (?,?,?,?,?,?,?)')
    .run('book', 'E-book', 'Notes', 7500, 1, Buffer.from(await pdf.save()), '2025-01-01');
  const captured = new Set();
  const gateway = fakeGateway({capturedPayment: async orderId =>
    captured.has(orderId) ? {id: `pay_${orderId}`, status: 'captured'} : null});
  const server = createApp({db, verifyToken: async uid => ({uid, phone: '+919000000001'}), razorpay: gateway})
    .listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
  const request = (path, uid, method = 'GET', body) => fetch(`http://127.0.0.1:${server.address().port}/api${path}`,
    {method, headers: {Authorization: `Bearer ${uid}`, 'Content-Type': 'application/json'},
      body: body === undefined ? undefined : JSON.stringify(body)});

  // The app died before /verify-payment, leaving the paid order stuck in 'created'.
  assert.equal((await request('/create-order', 'student', 'POST', {courseId: 'one'})).status, 201);
  const empty = await request('/recover-payments', 'student', 'POST');
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), {recovered: 0, courses: 0, ebooks: 0});
  assert.equal((await request('/courses/one', 'student')).status, 403);

  captured.add('order_1');
  const recovered = await request('/recover-payments', 'student', 'POST');
  assert.deepEqual(await recovered.json(), {recovered: 1, courses: 1, ebooks: 0});
  assert.equal((await request('/courses/one', 'student')).status, 200);
  const order = db.prepare('SELECT payment_status, payment, amount FROM orders').get();
  assert.deepEqual({...order}, {payment_status: 'approved', payment: 'razorpay:pay_order_1', amount: 10000});
  assert.equal(db.prepare('SELECT status, payment_id FROM razorpay_orders').get().status, 'paid');
  assert.deepEqual(await (await request('/recover-payments', 'student', 'POST')).json(),
    {recovered: 0, courses: 0, ebooks: 0});

  // A stuck-but-paid e-book order also recovers, including ones the client marked cancelled.
  assert.equal((await request('/ebooks/book/razorpay-order', 'student', 'POST', {expectedAmount: 7500})).status, 201);
  assert.equal((await request('/cancel-payment', 'student', 'POST', {orderId: 'order_2'})).status, 200);
  captured.add('order_2');
  assert.deepEqual(await (await request('/recover-payments', 'student', 'POST')).json(),
    {recovered: 1, courses: 0, ebooks: 1});
  assert.equal((await request('/ebooks/book/pages/1', 'student')).status, 200);
});

test('retrying a purchase after an unreported captured payment unlocks instead of charging twice', async t => {
  const db = openDatabase(':memory:');
  db.prepare('INSERT INTO users(uid,phone) VALUES (?,?)').run('student', 'student');
  db.prepare('INSERT INTO courses(id,title,description,price) VALUES (?,?,?,?)').run('one', 'Course one', 'Notes', 10000);
  const captured = new Set();
  const gateway = fakeGateway({capturedPayment: async orderId =>
    captured.has(orderId) ? {id: `pay_${orderId}`, status: 'captured'} : null});
  const server = createApp({db, verifyToken: async uid => ({uid, phone: '+919000000001'}), razorpay: gateway})
    .listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
  const request = (path, uid, method = 'GET', body) => fetch(`http://127.0.0.1:${server.address().port}/api${path}`,
    {method, headers: {Authorization: `Bearer ${uid}`, 'Content-Type': 'application/json'},
      body: body === undefined ? undefined : JSON.stringify(body)});

  assert.equal((await request('/create-order', 'student', 'POST', {courseId: 'one'})).status, 201);
  captured.add('order_1');
  const retry = await request('/create-order', 'student', 'POST', {courseId: 'one'});
  assert.equal(retry.status, 409);
  assert.match((await retry.json()).error, /already own this course/);
  assert.equal((await request('/courses/one', 'student')).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM razorpay_orders').get().count, 1);
});

test('online payments report 503 when Razorpay is not configured', async t => {
  const db = openDatabase(':memory:');
  db.prepare('INSERT INTO users(uid,phone) VALUES (?,?)').run('student', 'student');
  const server = createApp({db, verifyToken: async uid => ({uid, phone: '+919000000001'})}).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/create-order`, {method: 'POST',
    headers: {Authorization: 'Bearer student', 'Content-Type': 'application/json'}, body: JSON.stringify({courseId: 'one'})});
  assert.equal(response.status, 503);
});

test('e-book online payments use the book price and unlock only for the verified buyer', async t => {
  const db = openDatabase(':memory:');
  for (const uid of ['student', 'other', 'pending', 'rejected']) {
    db.prepare('INSERT INTO users(uid,phone) VALUES (?,?)').run(uid, uid);
  }
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const addBook = db.prepare('INSERT INTO ebooks(id,title,description,price,pages,pdf,created_at) VALUES (?,?,?,?,?,?,?)');
  addBook.run('book', 'E-book', 'Notes', 7500, 1, Buffer.from(await pdf.save()), '2025-01-01');
  addBook.run('cheap', 'Cheap', 'Notes', 50, 1, Buffer.from('pdf'), '2025-01-01');
  for (const status of ['pending', 'rejected']) {
    db.prepare(`INSERT INTO ebook_orders(id,uid,ebook,amount,transaction_ref,payment_status,submitted_at)
      VALUES (?,?,?,?,?,?,?)`).run(status, status, 'book', 7500, 'OLDREF', status, '2025-01-01');
  }
  let created = 0;
  const gateway = {...razorpayGateway({keyId: 'rzp_test_key', keySecret: secret}),
    createOrder: async ({amount}) => ({id: `ebook_order_${++created}`, amount, currency: 'INR'}),
    capturedPayment: async () => null};
  const server = createApp({db, verifyToken: async uid => ({uid, phone: '+919000000001'}), razorpay: gateway})
    .listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
  const request = (path, uid, method = 'GET', body) => fetch(`http://127.0.0.1:${server.address().port}/api${path}`,
    {method, headers: {Authorization: `Bearer ${uid}`, 'Content-Type': 'application/json'},
      body: body === undefined ? undefined : JSON.stringify(body)});

  assert.equal((await (await request('/ebooks/book/payment', 'student')).json()).onlinePayment, true);
  assert.equal((await request('/ebooks/cheap/razorpay-order', 'student', 'POST', {})).status, 422);
  assert.equal((await request('/ebooks/book/razorpay-order', 'pending', 'POST', {})).status, 409);
  assert.equal((await request('/ebooks/book/razorpay-order', 'student', 'POST', {expectedAmount: 1})).status, 409);
  const createdOrder = await request('/ebooks/book/razorpay-order', 'student', 'POST', {amount: 1, expectedAmount: 7500});
  assert.equal(createdOrder.status, 201);
  assert.deepEqual(await createdOrder.json(),
    {order_id: 'ebook_order_1', amount: 7500, currency: 'INR', key_id: 'rzp_test_key', description: 'E-book'});
  const payload = {razorpay_order_id: 'ebook_order_1', razorpay_payment_id: 'pay_1',
    razorpay_signature: sign('ebook_order_1', 'pay_1')};
  assert.equal((await request('/ebooks/razorpay-verify', 'student', 'POST', {...payload, razorpay_signature: 'invalid'})).status, 400);
  assert.equal((await request('/ebooks/razorpay-verify', 'other', 'POST', payload)).status, 404);
  assert.equal((await request('/ebooks/book/pages/1', 'student')).status, 403);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM ebook_orders WHERE uid='student'").get().count, 0);
  assert.equal((await request('/ebooks/razorpay-verify', 'student', 'POST', payload)).status, 200);
  assert.equal((await request('/ebooks/book/pages/1', 'student')).status, 200);
  assert.equal((await request('/ebooks/book/pages/1', 'other')).status, 403);
  assert.equal((await request('/ebooks/razorpay-verify', 'student', 'POST', payload)).status, 200);
  const differentPayment = {...payload, razorpay_payment_id: 'pay_2', razorpay_signature: sign('ebook_order_1', 'pay_2')};
  assert.equal((await request('/ebooks/razorpay-verify', 'student', 'POST', differentPayment)).status, 409);
  assert.equal((await request('/ebooks/book/razorpay-order', 'student', 'POST', {})).status, 409);
  const order = db.prepare("SELECT payment_status, payment, amount FROM ebook_orders WHERE uid='student'").get();
  assert.deepEqual({...order}, {payment_status: 'approved', payment: 'razorpay:pay_1', amount: 7500});

  assert.equal((await request('/ebooks/book/razorpay-order', 'rejected', 'POST', {})).status, 201);
  const retry = {razorpay_order_id: 'ebook_order_2', razorpay_payment_id: 'pay_3',
    razorpay_signature: sign('ebook_order_2', 'pay_3')};
  assert.equal((await request('/ebooks/razorpay-verify', 'rejected', 'POST', retry)).status, 200);
  assert.equal(db.prepare("SELECT payment_status FROM ebook_orders WHERE uid='rejected'").get().payment_status, 'approved');
  assert.equal(db.prepare("SELECT payment_status FROM ebook_orders WHERE uid='pending'").get().payment_status, 'pending');
});

test('e-book checkout reports an unconfigured online gateway', async t => {
  const db = openDatabase(':memory:');
  db.prepare('INSERT INTO users(uid,phone) VALUES (?,?)').run('student', 'student');
  db.prepare('INSERT INTO ebooks(id,title,description,price,pages,pdf,created_at) VALUES (?,?,?,?,?,?,?)')
    .run('book', 'E-book', 'Notes', 100, 1, Buffer.from('pdf'), '2025-01-01');
  const server = createApp({db, verifyToken: async uid => ({uid, phone: '+919000000001'})}).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
  const base = `http://127.0.0.1:${server.address().port}/api/ebooks/book`;
  const headers = {Authorization: 'Bearer student', 'Content-Type': 'application/json'};
  assert.equal((await (await fetch(`${base}/payment`, {headers})).json()).onlinePayment, false);
  assert.equal((await fetch(`${base}/razorpay-order`, {method: 'POST', headers, body: '{}'})).status, 503);
});
