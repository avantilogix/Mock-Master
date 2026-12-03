import assert from 'node:assert/strict';
import {once} from 'node:events';
import test from 'node:test';
import {createApp} from '../server/app.js';
import {openDatabase} from '../server/database.js';
import {DEVICE_IN_USE_MESSAGE, DEVICE_LEASE_MS, deviceIdFrom, evaluateDevice, firebaseDeviceStore}
  from '../firebase-functions/device-session.js';

const phone = '2026-01-01T10:00:00.000Z';
const base = Date.parse(phone);
const A = 'device-aaaaaaaaaaaaaaaa';
const B = 'device-bbbbbbbbbbbbbbbb';

test('device ids must look like generated identifiers', () => {
  assert.equal(deviceIdFrom(A), A);
  for (const bad of ['', 'short', 'has spaces in it 123456', 'x'.repeat(65), undefined]) assert.equal(deviceIdFrom(bad), '');
});

test('device rules: first device claims, others are blocked until sign-out, reset or lease expiry', () => {
  const owned = {owner: A, seenAt: phone};
  assert.equal(evaluateDevice({owner: '', seenAt: '', deviceId: A, now: base}), 'claim');
  assert.equal(evaluateDevice({owner: '', seenAt: '', deviceId: '', now: base}), 'allow');
  assert.equal(evaluateDevice({...owned, deviceId: A, now: base + 60_000}), 'allow');
  assert.equal(evaluateDevice({...owned, deviceId: A, now: base + 10 * 60_000}), 'claim');
  assert.equal(evaluateDevice({...owned, deviceId: B, now: base + 60_000}), 'block');
  assert.equal(evaluateDevice({...owned, deviceId: '', now: base + 60_000}), 'missing');
  assert.equal(evaluateDevice({...owned, deviceId: B, now: base + DEVICE_LEASE_MS + 1}), 'claim');
});

async function start(t, options = {}) {
  const db = openDatabase(':memory:');
  const phones = {student: '+919000000001', admin: '+919000000099', other: '+919000000002'};
  const server = createApp({db, adminUids: ['admin'], verifyToken: async uid => ({uid, phone: phones[uid]}), ...options})
    .listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
  const request = (path, uid, {device, method = 'GET', body} = {}) => fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
    method, headers: {Authorization: `Bearer ${uid}`, 'Content-Type': 'application/json',
      ...(device ? {'X-Device-Id': device} : {}), 'User-Agent': 'MissionSelectionSecureApp/26 Pixel'},
    body: body === undefined ? undefined : JSON.stringify(body)});
  return {db, request};
}

test('a second device is refused with a clear message until the first signs out', async t => {
  const {request} = await start(t);
  assert.equal((await request('/me', 'student', {device: A})).status, 200);
  assert.equal((await request('/courses', 'student', {device: A})).status, 200);

  const blocked = await request('/me', 'student', {device: B});
  assert.equal(blocked.status, 403);
  assert.deepEqual(await blocked.json(), {error: DEVICE_IN_USE_MESSAGE, code: 'device-in-use'});
  assert.match(DEVICE_IN_USE_MESSAGE, /already logged in on another device/);

  // Requests that cannot identify a device are refused while one is active.
  const unknown = await request('/me', 'student');
  assert.equal(unknown.status, 403);
  assert.equal((await unknown.json()).code, 'device-required');

  assert.equal((await request('/session/release', 'student', {device: B, method: 'POST'})).status, 403);
  assert.equal((await request('/me', 'student', {device: A})).status, 200);
  assert.equal((await request('/session/release', 'student', {device: A, method: 'POST'})).status, 204);
  assert.equal((await request('/me', 'student', {device: B})).status, 200);
  assert.equal((await request('/me', 'student', {device: A})).status, 403);
});

test('other students and admins are unaffected, and an admin can free a stuck device', async t => {
  const {db, request} = await start(t);
  assert.equal((await request('/me', 'student', {device: A})).status, 200);
  assert.equal((await request('/me', 'other', {device: B})).status, 200);
  assert.equal((await request('/me', 'admin', {device: A})).status, 200);
  assert.equal((await request('/me', 'admin', {device: B})).status, 200);

  const listed = (await (await request('/admin/students', 'admin')).json()).find(item => item.uid === 'student');
  assert.equal(listed.device.name, 'MissionSelectionSecureApp/26 Pixel');
  assert.equal((await request('/admin/students/student/device', 'student', {device: A, method: 'DELETE'})).status, 403);
  assert.equal((await request('/me', 'student', {device: B})).status, 403);
  assert.equal((await request('/admin/students/student/device', 'admin', {device: A, method: 'DELETE'})).status, 204);
  assert.equal((await request('/me', 'student', {device: B})).status, 200);
  const afterReset = (await (await request('/admin/students', 'admin')).json()).find(item => item.uid === 'student');
  assert.equal(afterReset.device.name, 'MissionSelectionSecureApp/26 Pixel');
  assert.equal(db.prepare("SELECT device_id AS id FROM students WHERE uid='student'").get().id, B);
});

test('an abandoned device expires after the lease and disabling or deleting frees the account', async t => {
  const {db, request} = await start(t);
  await request('/me', 'student', {device: A});
  db.prepare("UPDATE students SET device_seen_at=? WHERE uid='student'")
    .run(new Date(Date.now() - DEVICE_LEASE_MS - 1000).toISOString());
  assert.equal((await request('/me', 'student', {device: B})).status, 200);

  assert.equal((await request('/me/disable', 'student', {device: B, method: 'POST'})).status, 204);
  assert.equal(db.prepare("SELECT device_id AS id FROM students WHERE uid='student'").get().id, '');
  // Account deletion works from any device, even with another one active.
  db.prepare("UPDATE students SET disabled=0, device_id=? WHERE uid='student'").run(A);
  const deleted = await request('/me', 'student', {device: B, method: 'DELETE', body: {confirm: 'DELETE'}});
  assert.equal(deleted.status, 403);
  assert.equal((await deleted.json()).code, 'recent-login-required');
});

test('the dummy sign-in does not enforce the one-device rule unless asked', async t => {
  const local = await start(t, {dummyLogin: true, verifyToken: async uid => ({uid, phone: '+919000000001'})});
  assert.equal((await local.request('/me', 'student', {device: A})).status, 200);
  assert.equal((await local.request('/me', 'student', {device: B})).status, 200);
  const strict = await start(t, {dummyLogin: true, singleDevice: true});
  assert.equal((await strict.request('/me', 'student', {device: A})).status, 200);
  assert.equal((await strict.request('/me', 'student', {device: B})).status, 403);
});

test('Firebase device store claims atomically, releases only for the owner and resets', async () => {
  const data = new Map([['students/u1', {phone: '+919000000001'}]]);
  const db = {
    collection: name => ({doc: id => ({path: `${name}/${id}`,
      async set(value, options) { data.set(`${name}/${id}`, options?.merge ? {...data.get(`${name}/${id}`), ...value} : value); }})}),
    async runTransaction(work) {
      const writes = [];
      const result = await work({
        async get(ref) { return {exists: data.has(ref.path), id: ref.path.split('/').at(-1), data: () => data.get(ref.path)}; },
        set(ref, value, options) { writes.push(() => data.set(ref.path, options?.merge ? {...data.get(ref.path), ...value} : value)); },
      });
      writes.forEach(write => write());
      return result;
    },
  };
  const value = snapshot => snapshot.exists ? {id: snapshot.id, ...snapshot.data()} : null;
  const store = firebaseDeviceStore({db, value});
  assert.equal(await store.claim('u1', A, 'Pixel', base), true);
  assert.equal(await store.claim('u1', B, 'iPhone', base + 1000), false);
  assert.equal(await store.claim('u1', A, 'Pixel', base + 600_000), true);
  await store.release('u1', B);
  assert.equal(data.get('students/u1').deviceId, A);
  await store.release('u1', A);
  assert.equal(data.get('students/u1').deviceId, '');
  assert.equal(await store.claim('u1', B, 'iPhone', base + 2000), true);
  await store.reset('u1');
  assert.deepEqual({...data.get('students/u1')}, {phone: '+919000000001', deviceId: '', deviceSeenAt: '', deviceName: ''});
});
