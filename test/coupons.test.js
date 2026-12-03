import assert from 'node:assert/strict';
import {once} from 'node:events';
import test from 'node:test';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {createApp} from '../server/app.js';
import {openDatabase} from '../server/database.js';
import {checkoutAmounts, couponDiscount, couponInput, firebaseCoupons, INACTIVE_COUPON} from '../firebase-functions/coupons.js';
import {fakeGateway, payOnline} from './online-payment.js';

const offer = (patch = {}) => ({code: 'LEARN20', discountType: 'percent', discountValue: 20,
  startsAt: '2020-01-01T00:00:00Z', endsAt: '2099-01-01T00:00:00Z',
  maxUsers: 1, enabled: true, ...patch});

test('coupon validation enforces dates, inclusive start, exclusive end, cap and discount rounding', () => {
  const coupon = {...couponInput(offer({code: ' learn20 '})), usedCount: 0};
  assert.equal(coupon.code, 'LEARN20');
  assert.equal(couponDiscount(coupon, false, 10001, Date.parse(coupon.startsAt)), 2000);
  for (const [patch, now] of [
    [{}, Date.parse(coupon.startsAt) - 1], [{}, Date.parse(coupon.endsAt)],
    [{usedCount: 1}, Date.now()], [{enabled: false}, Date.now()],
  ]) assert.throws(() => couponDiscount({...coupon, ...patch}, false, 10000, now), {message: INACTIVE_COUPON});
  assert.throws(() => couponDiscount(coupon, true, 10000), /already redeemed/);
  assert.equal(couponDiscount({...coupon, discountType: 'fixed', discountValue: 20000}, false, 10000), 10000);
  assert.deepEqual(checkoutAmounts(10001, 2000, 100, true),
    {originalAmount: 10001, discountAmount: 2000, creditsUsed: 81, amount: 0});
  for (const patch of [{endsAt: '2019-01-01T00:00:00Z'}, {startsAt: '2026-02-31T00:00:00Z'},
    {startsAt: '2026-01-01T12:00'}, {discountValue: 101}, {maxUsers: 0}, {enabled: 'true'},
    {code: '../invalid'}]) assert.throws(() => couponInput(offer(patch)));
});

test('online course payments reserve coupons once per student, enforce the cap, and release only on rejection', async t => {
  const db = openDatabase(':memory:');
  for (const uid of ['admin', 'student', 'other']) db.prepare('INSERT INTO students(uid,phone) VALUES (?,?)').run(uid, uid);
  for (const id of ['one', 'two']) {
    db.prepare('INSERT INTO courses(id,title,description,price) VALUES (?,?,?,?)').run(id, `Course ${id}`, 'Notes', 10000);
  }
  const server = createApp({db, verifyToken: async uid => ({uid, phone: '+919000000001'}),
    adminUids: ['admin'], razorpay: fakeGateway()}).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
  const request = (path, uid = 'admin', method = 'GET', body) => fetch(`http://127.0.0.1:${server.address().port}/api${path}`,
    {method, headers: {Authorization: `Bearer ${uid}`, 'Content-Type': 'application/json'},
      body: body === undefined ? undefined : JSON.stringify(body)});
  assert.equal((await request('/admin/coupons', 'student')).status, 403);
  assert.equal((await request('/admin/coupons', 'admin', 'POST', offer())).status, 201);
  assert.equal((await request('/admin/coupons', 'admin', 'POST', offer())).status, 409);
  const checkout = await request('/courses/one/checkout', 'student', 'POST', {couponCode: 'learn20'});
  const quote = await checkout.json();
  assert.equal(checkout.status, 200);
  assert.equal(quote.amount, 8000);
  assert.equal(quote.discountAmount, 2000);
  assert.equal('qr' in quote, false);
  assert.equal(db.prepare('SELECT used_count FROM coupons').get().used_count, 0);
  const pay = (uid, course = 'one', extra = {}) => payOnline(request, uid,
    {courseId: course, couponCode: 'LEARN20', expectedAmount: 8000, amount: 1, discountAmount: 9999, ...extra});
  assert.equal((await pay('student', 'one', {expectedAmount: 1})).status, 409);
  assert.equal(db.prepare('SELECT used_count FROM coupons').get().used_count, 0);
  assert.equal((await pay('student')).status, 200);
  const order = db.prepare("SELECT id, amount, coupon_code AS coupon, payment_status AS status FROM orders WHERE uid='student'").get();
  assert.deepEqual({...order, id: undefined}, {id: undefined, amount: 8000, coupon: 'LEARN20', status: 'approved'});
  assert.equal(db.prepare('SELECT used_count FROM coupons').get().used_count, 1);
  const full = await pay('other');
  assert.equal(full.status, 409);
  assert.equal((await full.json()).error, INACTIVE_COUPON);
  const receipt = await request('/courses/one/receipt.pdf', 'student');
  assert.equal(receipt.status, 200);
  const pdf = await getDocument({data: new Uint8Array(await receipt.arrayBuffer()), useSystemFonts: true}).promise;
  const page = await pdf.getPage(1);
  const receiptText = (await page.getTextContent()).items.map(item => item.str).join(' ');
  assert.match(receiptText, /Coupon LEARN20/);
  assert.match(receiptText, /Discount INR 20.00/);
  await pdf.destroy();
  assert.equal((await request('/admin/coupons/LEARN20', 'admin', 'PUT', offer({maxUsers: 2}))).status, 200);
  const repeat = await pay('student', 'two');
  assert.equal(repeat.status, 409);
  assert.match((await repeat.json()).error, /already redeemed/);
  const paymentList = await (await request('/admin/payments')).json();
  assert.equal(paymentList[0].couponCode, 'LEARN20');
  assert.equal(paymentList[0].discountAmount, 2000);
  assert.equal((await request(`/admin/payments/${order.id}/reject`, 'admin', 'POST', {note: 'Payment not received'})).status, 204);
  assert.equal((await request(`/admin/payments/${order.id}/reject`, 'admin', 'POST', {note: 'Again'})).status, 409);
  assert.equal(db.prepare('SELECT used_count FROM coupons').get().used_count, 0);
  assert.equal((await pay('other')).status, 200);
  assert.equal((await request('/admin/coupons/LEARN20', 'admin', 'PUT', offer({enabled: false}))).status, 200);
  const inactive = await request('/courses/two/checkout', 'student', 'POST', {couponCode: 'LEARN20'});
  assert.equal((await inactive.json()).error, INACTIVE_COUPON);
  assert.equal((await request('/admin/coupons', 'admin', 'POST', offer({code: 'SHORTLIVED'}))).status, 201);
  assert.equal((await request('/courses/two/checkout', 'student', 'POST', {couponCode: 'SHORTLIVED'})).status, 200);
  assert.equal((await request('/admin/coupons/SHORTLIVED', 'admin', 'PUT',
    offer({code: 'SHORTLIVED', endsAt: '2021-01-01T00:00:00Z'}))).status, 200);
  const expiredAtSubmit = await pay('student', 'two', {couponCode: 'SHORTLIVED', expectedAmount: undefined});
  assert.equal(expiredAtSubmit.status, 409);
  assert.equal((await expiredAtSubmit.json()).error, INACTIVE_COUPON);
  assert.equal(db.prepare("SELECT used_count FROM coupons WHERE code='SHORTLIVED'").get().used_count, 0);
});

test('coupon-covered and credit-covered course purchases unlock immediately and rejection restores credits', async t => {
  const db = openDatabase(':memory:');
  const server = createApp({db, verifyToken: async uid => ({uid, phone: '+919000000001'}), adminUids: ['admin']}).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
  db.prepare('INSERT INTO courses(id,title,description,price) VALUES (?,?,?,?)').run('one', 'Course', 'Notes', 10000);
  const request = (path, uid, body) => fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
    method: 'POST', headers: {Authorization: `Bearer ${uid}`, 'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  assert.equal((await request('/admin/coupons', 'admin', offer({code: 'FREE100', discountValue: 100}))).status, 201);
  const free = await request('/courses/one/payment', 'student', {couponCode: 'FREE100'});
  assert.equal(free.status, 201);
  assert.equal((await free.json()).status, 'approved');
  assert.equal(db.prepare("SELECT payment_status AS s FROM orders WHERE uid='student'").get().s, 'approved');
  assert.equal((await request('/admin/coupons', 'admin', offer({code: 'FIXED', discountType: 'fixed', discountValue: 2500}))).status, 201);
  db.prepare('INSERT INTO students(uid,phone) VALUES (?,?)').run('credit', 'credit');
  db.prepare('INSERT INTO referrals(uid,code,credits) VALUES (?,?,?)').run('credit', 'REF123', 75);
  const credited = await request('/courses/one/payment', 'credit', {couponCode: 'FIXED', useCredits: true});
  assert.equal(credited.status, 201);
  const result = await credited.json();
  assert.equal(result.amount, 0);
  assert.equal(result.creditsUsed, 75);
  assert.equal(result.discountAmount, 2500);
  assert.equal(result.status, 'approved');
  assert.equal(db.prepare("SELECT credits FROM referrals WHERE uid='credit'").get().credits, 0);
  // Anything that still costs money is refused here and must go through Razorpay.
  const unpaid = await request('/courses/one/payment', 'other', {});
  assert.equal(unpaid.status, 409);
  assert.match((await unpaid.json()).error, /Razorpay/);
  assert.equal((await request(`/admin/payments/${result.id}/reject`, 'admin', {note: 'Cancelled'})).status, 204);
  assert.equal(db.prepare("SELECT credits FROM referrals WHERE uid='credit'").get().credits, 75);
});

function firestoreFixture() {
  const data = new Map();
  let queue = Promise.resolve();
  const snap = ref => ({id: ref.id, exists: data.has(ref.path), data: () => structuredClone(data.get(ref.path))});
  const collection = path => ({
    doc: id => ({path: `${path}/${id}`, id, get: async function () { return snap(this); },
      collection: name => collection(`${path}/${id}/${name}`)}),
    get: async () => ({docs: [...data.keys()].filter(key => key.split('/').slice(0, -1).join('/') === path)
      .map(key => snap({path: key, id: key.split('/').at(-1)}))}),
  });
  const db = {collection, runTransaction(work) {
    const operation = queue.then(async () => {
      const writes = [];
      const tx = {
        get: async ref => { assert.equal(writes.length, 0, 'Firestore reads must precede all writes'); return snap(ref); },
        set: (ref, value) => writes.push(() => data.set(ref.path, structuredClone(value))),
        update: (ref, patch) => writes.push(() => data.set(ref.path, {...data.get(ref.path), ...patch})),
        delete: ref => writes.push(() => data.delete(ref.path)),
      };
      const result = await work(tx);
      writes.forEach(write => write());
      return result;
    });
    queue = operation.catch(() => {});
    return operation;
  }};
  return {db, data};
}

test('Firebase coupon transactions serialize the final slot and release the exact order reservation', async () => {
  const {db, data} = firestoreFixture();
  const store = firebaseCoupons(db, snap => snap.exists ? {id: snap.id, ...snap.data()} : null);
  await store.save(couponInput(offer()), true);
  const reserve = uid => db.runTransaction(async tx => {
    const {coupon, used} = await store.read('LEARN20', uid, tx);
    const discount = couponDiscount(coupon, used, 10000);
    store.reserve(tx, 'LEARN20', uid, `order-${uid}`, coupon);
    return discount;
  });
  const results = await Promise.allSettled([reserve('one'), reserve('two')]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(data.get('coupons/LEARN20').usedCount, 1);
  const uid = results[0].status === 'fulfilled' ? 'one' : 'two';
  await assert.rejects(() => db.runTransaction(tx => store.readRelease(tx, {id: 'wrong', uid, couponCode: 'LEARN20'})),
    /could not be verified/);
  await db.runTransaction(async tx => {
    const reservation = await store.readRelease(tx, {id: `order-${uid}`, uid, couponCode: 'LEARN20'});
    store.release(tx, reservation);
  });
  assert.equal(data.get('coupons/LEARN20').usedCount, 0);
  assert.equal((await store.read('LEARN20', uid)).used, false);
  assert.equal(await reserve(uid), 2000);
  await assert.rejects(() => store.save(couponInput(offer()), true), /already exists/);
});
