import assert from 'node:assert/strict';
import {once} from 'node:events';
import test from 'node:test';
import {createApp} from '../server/app.js';
import {openDatabase} from '../server/database.js';
import {physicalQuantity, shippingAddress} from '../firebase-functions/physical-orders.js';
import {fakeGateway, razorpaySignature} from './online-payment.js';

const address = {fullName: 'A Student', phone: '90000 00001', line1: '1 Main Road', city: 'Mumbai', state: 'Maharashtra', pin: '400001'};

test('shipping address and quantity validation', () => {
  assert.equal(shippingAddress(address), 'A Student\n1 Main Road\nMumbai\nMaharashtra\n400001\n9000000001');
  for (const bad of [null, {...address, phone: '123'}, {...address, city: ''}, {...address, pin: '1234567'}]) {
    assert.throws(() => shippingAddress(bad), {status: 422});
  }
  assert.equal(physicalQuantity(2, 3), 2);
  for (const quantity of [0, 4, 6, 1.5, '1']) assert.throws(() => physicalQuantity(quantity, 3), {status: 422});
});

async function start(t, options = {}) {
  const db = openDatabase(':memory:');
  db.prepare("INSERT INTO physical_books (id, title, description, price, stock, active, created_at) VALUES ('book', 'Printed Guide', 'Notes', 9900, 3, 1, '2026-01-01')").run();
  const server = createApp({db, verifyToken: async uid => ({uid, phone: '+919000000001'}), adminUids: ['admin'], ...options})
    .listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
  const request = (path, uid, method = 'GET', body) => fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
    method, headers: {Authorization: `Bearer ${uid}`, 'Content-Type': 'application/json'},
    body: body === undefined ? undefined : JSON.stringify(body)});
  return {db, request};
}

test('physical books are paid online: the server prices the order and stock is taken only after a valid signature', async t => {
  const {db, request} = await start(t, {razorpay: fakeGateway()});
  assert.equal((await request('/physical-orders', 'student', 'POST', {bookId: 'book', quantity: 1})).status, 410);
  assert.equal((await request('/physical-orders/razorpay-order', 'student', 'POST', {bookId: 'missing', quantity: 1, address})).status, 404);
  assert.equal((await request('/physical-orders/razorpay-order', 'student', 'POST', {bookId: 'book', quantity: 9, address})).status, 422);
  assert.equal((await request('/physical-orders/razorpay-order', 'student', 'POST', {bookId: 'book', quantity: 2})).status, 422);
  assert.equal((await request('/physical-orders/razorpay-order', 'student', 'POST',
    {bookId: 'book', quantity: 2, address, expectedAmount: 1})).status, 409);

  const created = await request('/physical-orders/razorpay-order', 'student', 'POST',
    {bookId: 'book', quantity: 2, address, amount: 1, expectedAmount: 19800});
  assert.equal(created.status, 201);
  assert.deepEqual(await created.json(),
    {order_id: 'order_1', amount: 19800, currency: 'INR', key_id: 'rzp_test_key', description: 'Printed Guide'});
  const payload = {razorpay_order_id: 'order_1', razorpay_payment_id: 'pay_1', razorpay_signature: razorpaySignature('order_1', 'pay_1')};
  assert.equal((await request('/physical-orders/razorpay-verify', 'student', 'POST', {...payload, razorpay_signature: 'bad'})).status, 400);
  assert.equal((await request('/physical-orders/razorpay-verify', 'other', 'POST', payload)).status, 404);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM physical_orders').get().n, 0);
  assert.equal(db.prepare("SELECT stock FROM physical_books WHERE id='book'").get().stock, 3);

  const verified = await request('/physical-orders/razorpay-verify', 'student', 'POST', payload);
  assert.equal(verified.status, 200);
  const {id, status} = await verified.json();
  assert.equal(status, 'approved');
  assert.deepEqual({...db.prepare('SELECT quantity, amount, status, transaction_ref AS ref, address FROM physical_orders WHERE id=?').get(id)},
    {quantity: 2, amount: 19800, status: 'approved', ref: 'pay_1', address: shippingAddress(address)});
  assert.equal(db.prepare("SELECT stock FROM physical_books WHERE id='book'").get().stock, 1);
  // Verifying again is idempotent; a different payment id for the same order is refused.
  assert.equal((await (await request('/physical-orders/razorpay-verify', 'student', 'POST', payload)).json()).id, id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM physical_orders').get().n, 1);
  assert.equal(db.prepare("SELECT stock FROM physical_books WHERE id='book'").get().stock, 1);
  assert.equal((await request('/physical-orders/razorpay-verify', 'student', 'POST',
    {...payload, razorpay_payment_id: 'pay_2', razorpay_signature: razorpaySignature('order_1', 'pay_2')})).status, 409);
  assert.equal((await (await request('/physical-orders', 'student')).json()).length, 1);
});

test('a physical book that sells out between checkout and payment becomes a pending order for the admin', async t => {
  const {db, request} = await start(t, {razorpay: fakeGateway()});
  const order = id => request('/physical-orders/razorpay-order', 'student', 'POST', {bookId: 'book', quantity: 3, address})
    .then(response => response.json()).then(body => ({razorpay_order_id: body.order_id, razorpay_payment_id: id,
      razorpay_signature: razorpaySignature(body.order_id, id)}));
  const first = await order('pay_a');
  const second = await order('pay_b');
  assert.equal((await (await request('/physical-orders/razorpay-verify', 'student', 'POST', first)).json()).status, 'approved');
  const late = await (await request('/physical-orders/razorpay-verify', 'student', 'POST', second)).json();
  assert.equal(late.status, 'pending');
  assert.equal(db.prepare("SELECT stock FROM physical_books WHERE id='book'").get().stock, 0);
  assert.match(db.prepare('SELECT review_note AS note FROM physical_orders WHERE id=?').get(late.id).note, /stock ran out/);
});

test('physical-book payments report 503 when Razorpay is not configured', async t => {
  const {request} = await start(t);
  assert.equal((await request('/physical-orders/razorpay-order', 'student', 'POST', {bookId: 'book', quantity: 1, address})).status, 503);
});
