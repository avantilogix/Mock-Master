import assert from 'node:assert/strict';
import {once} from 'node:events';
import test from 'node:test';
import {createApp} from '../server/app.js';
import {openDatabase} from '../server/database.js';
import {DEFAULT_REFERRAL_REWARD, firebaseReferralReward, rewardInput} from '../firebase-functions/referral-reward.js';

async function start(t) {
  const db = openDatabase(':memory:');
  const phones = {referrer: '+919000000001', friend: '+919000000002', admin: '+919000000099'};
  const server = createApp({db, adminUids: ['admin'], verifyToken: async uid => ({uid, phone: phones[uid]})})
    .listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
  return (path, uid, method = 'GET', body) => fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
    method, headers: {Authorization: `Bearer ${uid}`, 'Content-Type': 'application/json'},
    body: body === undefined ? undefined : JSON.stringify(body)});
}

test('reward input accepts whole rupees from 0 to 10,000 only', () => {
  for (const amount of [0, 1, 250, 10_000]) assert.equal(rewardInput({amount}), amount);
  for (const amount of [-1, 10_001, 2.5, '100', null, undefined]) assert.throws(() => rewardInput({amount}), {status: 422});
});

test('admins set, read and reset the referral reward and students are credited with the current value', async t => {
  const request = await start(t);
  assert.equal((await request('/admin/referral-reward', 'referrer')).status, 403);
  assert.deepEqual(await (await request('/admin/referral-reward', 'admin')).json(),
    {amount: 100, isDefault: true, defaultAmount: 100, max: 10000});

  const {code, rewardAmount} = await (await request('/referral', 'referrer')).json();
  assert.equal(rewardAmount, DEFAULT_REFERRAL_REWARD);

  assert.equal((await request('/admin/referral-reward', 'admin', 'PUT', {amount: 'many'})).status, 422);
  const saved = await request('/admin/referral-reward', 'admin', 'PUT', {amount: 250});
  assert.deepEqual(await saved.json(), {amount: 250, isDefault: false, defaultAmount: 100, max: 10000});
  assert.equal((await (await request('/referral', 'referrer')).json()).rewardAmount, 250);
  assert.equal((await request('/referral/apply', 'friend', 'POST', {code})).status, 204);
  assert.equal((await (await request('/referral', 'referrer')).json()).credits, 250);

  const reset = await request('/admin/referral-reward', 'admin', 'DELETE');
  assert.deepEqual(await reset.json(), {amount: 100, isDefault: true, defaultAmount: 100, max: 10000});
  assert.equal((await (await request('/referral', 'friend')).json()).rewardAmount, 100);
});

test('a zero reward pauses referral credits without blocking the code', async t => {
  const request = await start(t);
  const {code} = await (await request('/referral', 'referrer')).json();
  await request('/admin/referral-reward', 'admin', 'PUT', {amount: 0});
  assert.equal((await request('/referral/apply', 'friend', 'POST', {code})).status, 204);
  assert.equal((await (await request('/referral', 'referrer')).json()).credits, 0);
});

test('Firebase reward store reads, writes and clears one settings document', async () => {
  const data = new Map();
  const db = {collection: name => ({doc: id => ({
    async get() { return {data: () => data.get(`${name}/${id}`)}; },
    async set(value) { data.set(`${name}/${id}`, value); },
    async delete() { data.delete(`${name}/${id}`); },
  })})};
  const store = firebaseReferralReward(db);
  assert.equal(await store.read(), null);
  await store.write(300);
  assert.equal(await store.read(), 300);
  await store.clear();
  assert.equal(await store.read(), null);
});
