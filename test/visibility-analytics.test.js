import assert from 'node:assert/strict';
import {once} from 'node:events';
import test from 'node:test';
import {createApp} from '../server/app.js';
import {openDatabase} from '../server/database.js';

async function setup(t) {
  const db = openDatabase(':memory:');
  const users = new Map(['admin', 'one', 'two', 'duplicate', 'pending', 'failed'].map((uid, index) =>
    [uid, {uid, phone: `+91${9000000000 + index}`}]));
  const server = createApp({db, verifyToken: async token => users.get(token), adminUids: ['admin']}).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(() => { db.close(); resolve(); })));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const request = (path, method = 'GET', body, user = 'admin') => fetch(base + path, {
    method, headers: {Authorization: `Bearer ${user}`, ...(body === undefined ? {} : {'Content-Type': 'application/json'})},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = async (path, method = 'GET', body, user = 'admin', expected = 200) => {
    const response = await request(path, method, body, user);
    assert.equal(response.status, expected, await response.clone().text());
    return response.json();
  };
  const course = async (title, isVisible = true, price = 10000) => (await json('/admin/courses', 'POST',
    {title, description: 'Local course', price, isVisible, downloadsEnabled: true}, 'admin', 201)).id;
  // New purchases are paid through Razorpay, so these tests record the finished order directly.
  const purchase = async (id, user, reference, status = 'approved') => {
    await request('/me', 'GET', undefined, user);
    const orderId = `order-${user}-${id}`;
    const price = db.prepare('SELECT price FROM courses WHERE id=?').get(id).price;
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO orders (id, uid, course, amount, original_amount, payment_status, transaction_ref, payment_note,
      submitted_at, payment, reviewed_at, reviewed_by, review_note) VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?)`)
      .run(orderId, user, id, price, price, status, reference, now, status === 'approved' ? `manual:${orderId}` : null,
        status === 'pending' ? '' : now, status === 'pending' ? '' : 'admin', status === 'rejected' ? 'Payment not verified' : '');
    return orderId;
  };
  return {db, request, json, course, purchase};
}

test('course visibility blocks discovery and purchases without revoking existing access', async t => {
  const {db, request, json, course, purchase} = await setup(t);
  const shown = await course('Shown'), hidden = await course('Hidden', false);
  assert.deepEqual((await json('/courses')).map(row => row.id), [shown]);
  assert.equal((await request(`/courses/${hidden}/payment`, 'POST', {reference: 'HIDDEN-001'}, 'one')).status, 404);
  assert.equal((await request(`/admin/published/courses/${shown}/visibility`, 'PATCH', {isVisible: false}, 'one')).status, 403);
  await purchase(shown, 'one', 'REAL-LOCAL-001');
  const before = db.prepare('SELECT * FROM orders WHERE course=?').get(shown);
  await json(`/admin/published/courses/${shown}/visibility`, 'PATCH', {isVisible: false});
  assert.deepEqual(await json('/courses'), []);
  assert.equal((await request(`/courses/${shown}`, 'GET', undefined, 'one')).status, 200);
  assert.equal((await json('/my-courses', 'GET', undefined, 'one'))[0].id, shown);
  assert.equal((await request(`/courses/${shown}`, 'GET', undefined, 'two')).status, 404);
  assert.equal((await request(`/courses/${shown}/payment`, 'POST', {reference: 'HIDDEN-002'}, 'two')).status, 404);
  assert.equal((await request(`/courses/${shown}/receipt.pdf?preview=info`, 'GET', undefined, 'one')).status, 200);
  assert.deepEqual(db.prepare('SELECT * FROM orders WHERE course=?').get(shown), before);
  await json(`/admin/published/courses/${shown}/visibility`, 'PATCH', {isVisible: true});
  assert.equal((await json('/courses'))[0].id, shown);
  assert.equal((await request(`/admin/published/courses/${shown}/visibility`, 'PATCH', {isVisible: 'hide'})).status, 422);
});

test('test visibility respects scheduled clocks and preserves active submissions and history', async t => {
  const {db, request, json, course, purchase} = await setup(t);
  const id = await course('Scheduled course');
  await purchase(id, 'one', 'CLOCK-LOCAL-001');
  await purchase(id, 'two', 'CLOCK-LOCAL-002');
  const start = Date.now() + 24 * 60 * 60 * 1000;
  const end = start + 60 * 60 * 1000;
  const ist = time => new Date(time + 330 * 60_000).toISOString().slice(0, 19);
  const body = {title: 'Tomorrow live', live: true, startsAt: ist(start), expiresAt: ist(end), attemptsLimit: 2,
    durationMinutes: 10, questions: [{prompt: 'Two plus two?', options: ['Four', 'Five'], answer: 0}],
    questionPaperDownload: true, isVisible: true};
  const live = (await json(`/admin/courses/${id}/tests`, 'POST', body, 'admin', 201)).id;
  const before = db.prepare('SELECT * FROM tests WHERE id=?').get(live);
  assert.equal((await request(`/tests/${live}/start`, 'POST', {}, 'one')).status, 423);
  assert.equal((await json(`/courses/${id}`, 'GET', undefined, 'one')).tests[0].id, live);
  await json(`/admin/published/tests/${live}/visibility`, 'PATCH', {isVisible: false});
  assert.deepEqual((await json(`/courses/${id}`, 'GET', undefined, 'one')).tests, []);
  assert.equal((await request(`/tests/${live}`, 'GET', undefined, 'one')).status, 404);
  t.mock.timers.enable({apis: ['Date'], now: start + 1000});
  assert.equal((await request(`/tests/${live}/start`, 'POST', {}, 'one')).status, 404);
  await json(`/admin/published/tests/${live}/visibility`, 'PATCH', {isVisible: true});
  await json(`/tests/${live}/start`, 'POST', {}, 'one', 201);
  await json(`/admin/published/tests/${live}/visibility`, 'PATCH', {isVisible: false});
  assert.equal((await request(`/tests/${live}/progress`, 'PUT', {answers: [0], marked: []}, 'one')).status, 204);
  assert.equal((await request(`/tests/${live}`, 'GET', undefined, 'one')).status, 200);
  const result = await json(`/tests/${live}/submit`, 'POST', {answers: [0]}, 'one');
  assert.equal(result.score, 1);
  assert.equal((await request(`/tests/${live}/start`, 'POST', {}, 'one')).status, 404);
  assert.equal((await request(`/tests/${live}/start`, 'POST', {}, 'two')).status, 404);
  assert.equal((await request(`/attempts/${result.attemptId}/result.pdf?preview=page&page=1`, 'GET', undefined, 'one')).status, 200);
  assert.equal((await request(`/tests/${live}/question-paper.pdf`, 'GET', undefined, 'one')).status, 200);
  assert.equal((await request(`/admin/tests/${live}/results`)).status, 200);
  assert.equal((await request(`/admin/tests/${live}/results.pdf?preview=info`)).status, 200);
  const after = db.prepare('SELECT * FROM tests WHERE id=?').get(live);
  assert.deepEqual({...after, is_visible: before.is_visible}, {...before});
  assert.equal(db.prepare('SELECT answers FROM attempts WHERE id=?').get(result.attemptId).answers, '[0]');
});

test('course analytics use approved records, deduplication and filters without accounting controls', async t => {
  const {db, request, json, course, purchase} = await setup(t);
  const math = await course('Mathematics'), science = await course('Science', true, 20000);
  for (const user of ['one', 'two', 'duplicate', 'pending', 'failed']) {
    assert.equal((await request('/me', 'PUT', {name: `Student ${user}`, email: `${user}@example.test`}, user)).status, 200);
  }
  const one = await purchase(math, 'one', 'MATH-001');
  const two = await purchase(math, 'two', 'MATH-002');
  await purchase(math, 'duplicate', 'MATH-001');
  await purchase(math, 'pending', 'MATH-PENDING', 'pending');
  await purchase(math, 'failed', 'MATH-FAILED', 'rejected');
  await purchase(science, 'one', 'SCIENCE-001');
  const result = await json(`/admin/courses/${math}/analytics?pageSize=2`);
  assert.deepEqual(result.summary, {students: 2, successfulPurchases: 2, grossRevenue: 20000,
    averageRevenue: 10000, duplicates: 1});
  assert.equal(result.total, 5);
  assert.equal(result.pages, 3);
  assert.equal((await json(`/admin/courses/${science}/analytics`)).summary.grossRevenue, 20000);
  assert.equal((await json(`/admin/courses/${math}/analytics?search=one%40example.test`)).total, 1);
  assert.equal((await json(`/admin/courses/${math}/analytics?search=Student%20two`)).purchases[0].status, 'Successful');
  assert.equal((await json(`/admin/courses/${math}/analytics?from=2000-01-01&to=2000-01-31`)).total, 0);
  assert.equal((await request(`/admin/courses/${math}/analytics?from=2026-02-30`)).status, 422);
  assert.equal((await request(`/admin/courses/${math}/analytics`, 'GET', undefined, 'one')).status, 403);
  assert.equal((await request(`/admin/payments/${one}/accounting`, 'PATCH', {})).status, 404);
  assert.deepEqual(Object.keys(result.purchases[0]).sort(), ['id', 'uid', 'name', 'email', 'phone', 'courseName', 'date',
    'amount', 'transactionId', 'status', 'successful', 'duplicate'].sort());
  assert.equal((await request(`/courses/${math}`, 'GET', undefined, 'two')).status, 200);
  assert.equal(db.prepare('SELECT payment_status FROM orders WHERE id=?').get(two).payment_status, 'approved');
});
