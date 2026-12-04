import assert from 'node:assert/strict';
import {once} from 'node:events';
import test from 'node:test';
import {createApp} from '../server/app.js';
import {openDatabase} from '../server/database.js';
import {deletionRequestInput, hasRecentLogin} from '../firebase-functions/account-deletion.js';

async function start(t, {dummyLogin = false} = {}) {
  const db = openDatabase(':memory:');
  const phones = {student: '+919000000001', other: '+919000000002', admin: '+919000000099'};
  const sessions = new Map();
  const server = createApp({db, dummyLogin, adminUids: ['admin'],
    verifyToken: async uid => ({uid, phone: phones[uid], authTime: sessions.get(uid)})}).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
  const request = (path, uid, method = 'GET', body) => fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
    method, headers: {...(uid ? {Authorization: `Bearer ${uid}`} : {}), 'Content-Type': 'application/json'},
    body: body === undefined ? undefined : JSON.stringify(body)});
  const freshLogin = uid => sessions.set(uid, Math.floor(Date.now() / 1000));
  return {db, request, freshLogin, sessions};
}

function seedLearner(db, uid) {
  db.prepare('INSERT INTO users (uid, phone, name) VALUES (?, ?, ?) ON CONFLICT (uid) DO UPDATE SET name=excluded.name')
    .run(uid, '+919000000001', 'Asha');
  db.prepare("INSERT INTO courses (id, title, description, price) VALUES ('c1', 'Course', 'Notes', 10000)").run();
  db.prepare(`INSERT INTO tests (id, course, title, questions) VALUES ('t1', 'c1', 'Test', '[]')`).run();
  db.prepare(`INSERT INTO orders (id, uid, course, amount, payment, payment_status, transaction_ref)
    VALUES ('o1', ?, 'c1', 10000, 'manual:o1', 'approved', 'UPI1234')`).run(uid);
  db.prepare('INSERT INTO attempts (id, uid, course, test, title, score, total, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run('a1', uid, 'c1', 't1', 'Test', 1, 1, new Date().toISOString());
  db.prepare("INSERT INTO messages (course, uid, text) VALUES ('c1', ?, 'hello')").run(uid);
  db.prepare("INSERT INTO reviews (course, uid, rating, text) VALUES ('c1', ?, 5, 'great')").run(uid);
  db.prepare("INSERT INTO tickets (uid, text) VALUES (?, 'help')").run(uid);
  db.prepare("INSERT INTO referrals (uid, code, credits) VALUES (?, 'MSTEST', 200)").run(uid);
}

test('deletion request input accepts Indian mobiles and rejects bad data', () => {
  assert.deepEqual(deletionRequestInput({phone: '98765 43210', note: ' bye '}), {phone: '+919876543210', note: 'bye'});
  assert.deepEqual(deletionRequestInput({phone: '+919876543210'}), {phone: '+919876543210', note: ''});
  for (const body of [{}, {phone: '12345'}, {phone: '5876543210'}, {phone: '9876543210', note: 'x'.repeat(501)}]) {
    assert.throws(() => deletionRequestInput(body), {status: 422});
  }
});

test('recent login window is five minutes', () => {
  const now = Date.parse('2026-01-01T00:10:00Z');
  assert.equal(hasRecentLogin(now / 1000 - 299, now), true);
  assert.equal(hasRecentLogin(now / 1000 - 301, now), false);
  assert.equal(hasRecentLogin(undefined, now), false);
});

test('DELETE /me needs confirmation and a fresh sign-in, then erases personal data but keeps anonymised payments', async t => {
  const {db, request, freshLogin} = await start(t);
  await request('/me', 'student');
  seedLearner(db, 'student');
  assert.equal((await request('/me', 'student', 'DELETE')).status, 422);
  assert.equal((await request('/me', 'student', 'DELETE', {confirm: 'delete'})).status, 422);
  const stale = await request('/me', 'student', 'DELETE', {confirm: 'DELETE'});
  assert.equal(stale.status, 403);
  assert.equal((await stale.json()).code, 'recent-login-required');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users WHERE uid=?').get('student').n, 1);

  freshLogin('student');
  assert.equal((await request('/me', 'student', 'DELETE', {confirm: 'DELETE'})).status, 204);
  for (const table of ['attempts', 'messages', 'reviews', 'tickets', 'referrals', 'exam_sessions', 'user_schedules']) {
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE uid=?`).get('student').n, 0, table);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users WHERE uid=?').get('student').n, 0);
  const order = db.prepare("SELECT uid, amount, transaction_ref AS ref FROM orders WHERE id='o1'").get();
  assert.match(order.uid, /^deleted-/);
  assert.equal(order.amount, 10000);
  assert.equal(order.ref, 'UPI1234');
  assert.deepEqual({...db.prepare('SELECT phone, name, disabled FROM users WHERE uid=?').get(order.uid)},
    {phone: 'deleted', name: 'Deleted account', disabled: 1});

  // The same number can register again, but starts with nothing.
  const me = await (await request('/me', 'student')).json();
  assert.deepEqual(me.purchases, []);
  const admin = await (await request('/admin/users', 'admin')).json();
  assert.deepEqual(admin.map(item => item.uid).sort(), ['admin', 'student']);
  assert.equal(admin.some(item => item.uid.startsWith('deleted-')), false);
});

test('admins can permanently delete only disabled, non-admin accounts', async t => {
  const {db, request} = await start(t);
  await request('/me', 'student');
  await request('/me', 'other');
  seedLearner(db, 'student');
  assert.equal((await request('/admin/users/student', 'other', 'DELETE')).status, 403);
  assert.equal((await request('/admin/users/student', 'admin', 'DELETE')).status, 409);
  assert.equal((await request('/admin/users/missing', 'admin', 'DELETE')).status, 404);
  assert.equal((await request('/admin/users/admin/status', 'admin', 'POST', {disabled: true})).status, 403);
  assert.equal((await request('/admin/users/student/status', 'admin', 'POST', {disabled: true})).status, 204);
  assert.equal((await request('/admin/users/student', 'admin', 'DELETE')).status, 204);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE uid='student'").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM orders WHERE uid='student'").get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 1);
  const listed = await (await request('/admin/users', 'admin')).json();
  assert.equal(listed.some(item => item.uid === 'student' || item.uid.startsWith('deleted-')), false);
});

test('administrators cannot delete themselves and the dummy sign-in skips the fresh-login check', async t => {
  const {request, freshLogin} = await start(t);
  freshLogin('admin');
  assert.equal((await request('/me', 'admin', 'DELETE', {confirm: 'DELETE'})).status, 403);
  const local = await start(t, {dummyLogin: true});
  await local.request('/me', 'student');
  assert.equal((await local.request('/me', 'student', 'DELETE', {confirm: 'DELETE'})).status, 204);
});

test('a deleted account can complete signup again with the same email and username', async t => {
  const {db, request, freshLogin} = await start(t, {dummyLogin: true});
  db.prepare(`INSERT INTO users (uid, phone, name, email, username, mobile)
    VALUES ('student', '+919000000001', 'Asha', 'asha@example.com', 'asha', '9000000001')`).run();
  freshLogin('student');
  assert.equal((await request('/me', 'student', 'DELETE', {confirm: 'DELETE'})).status, 204);

  const signup = await request('/auth/email-otp/send', null, 'POST', {
    email: 'asha@example.com', username: 'asha', purpose: 'signup',
  });
  assert.equal(signup.status, 200);
  const body = await signup.json();
  assert.equal(body.dummyCode, '123456');
  assert.equal(typeof body.challengeId, 'string');
});

test('public deletion requests are generic, deduplicated and handled by admins', async t => {
  const {db, request, freshLogin} = await start(t);
  freshLogin('student');
  await request('/me', 'student');
  seedLearner(db, 'student');
  const body = {phone: '90000 00001', note: 'Please delete'};
  assert.equal((await request('/account-deletion-requests', null, 'POST', {phone: '1'})).status, 422);
  for (let index = 0; index < 2; index++) {
    const response = await request('/account-deletion-requests', null, 'POST', body);
    assert.equal(response.status, 202);
    assert.match((await response.json()).message, /received/);
  }
  // Unknown numbers get the same answer so accounts cannot be probed.
  assert.equal((await request('/account-deletion-requests', null, 'POST', {phone: '9111111111'})).status, 202);

  assert.equal((await request('/admin/deletion-requests', null)).status, 401);
  assert.equal((await request('/admin/deletion-requests', 'student')).status, 403);
  const list = await (await request('/admin/deletion-requests', 'admin')).json();
  assert.equal(list.length, 2);
  const mine = list.find(item => item.phone === '+919000000001');
  assert.equal(mine.status, 'pending');

  assert.equal((await request(`/admin/deletion-requests/${mine.id}/complete`, 'student', 'POST')).status, 403);
  const done = await request(`/admin/deletion-requests/${mine.id}/complete`, 'admin', 'POST');
  assert.deepEqual(await done.json(), {resolution: 'deleted'});
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users WHERE phone=?').get('+919000000001').n, 0);
  assert.equal((await request(`/admin/deletion-requests/${mine.id}/complete`, 'admin', 'POST')).status, 409);

  const unknown = list.find(item => item.phone === '+919111111111');
  assert.equal((await request(`/admin/deletion-requests/${unknown.id}/reject`, 'admin', 'POST', {note: 'Could not verify'})).status, 204);
  const after = await (await request('/admin/deletion-requests', 'admin')).json();
  assert.deepEqual(after.map(item => [item.phone, item.status, item.resolution]).sort(),
    [['+919000000001', 'completed', 'deleted'], ['+919111111111', 'rejected', 'rejected']]);
  assert.equal((await request('/admin/deletion-requests/missing/complete', 'admin', 'POST')).status, 404);
});
