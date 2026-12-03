import assert from 'node:assert/strict';
import test from 'node:test';
import {firebaseAccountDeletion, isDeletedAccountId} from '../firebase-functions/account-deletion.js';

function fakeFirestore() {
  const data = new Map();
  const docRef = path => ({
    path, id: path.split('/').at(-1),
    async get() { const stored = data.get(path); return {id: this.id, exists: stored !== undefined, data: () => stored, ref: this}; },
    async set(value, options) { data.set(path, options?.merge ? {...data.get(path), ...value} : value); },
    async create(value) { assert.equal(data.has(path), false); data.set(path, value); },
    collection: name => collectionRef(`${path}/${name}`),
  });
  const collectionRef = (path, filters = []) => {
    const query = {
      doc: id => docRef(`${path}/${id}`),
      where(field, op, expected) { assert.equal(op, '=='); return collectionRef(path, [...filters, [field, expected]]); },
      limit() { return query; },
      async get() {
        const docs = [...data.keys()].filter(key => key.startsWith(`${path}/`) && !key.slice(path.length + 1).includes('/'))
          .map(key => ({id: key.slice(path.length + 1), ref: docRef(key), exists: true, data: () => data.get(key)}))
          .filter(doc => filters.every(([field, expected]) => doc.data()[field] === expected));
        return {docs, size: docs.length, empty: docs.length === 0};
      },
    };
    return query;
  };
  const db = {
    collection: name => collectionRef(name),
    batch() {
      const operations = [];
      return {
        set: (ref, value) => operations.push(() => data.set(ref.path, value)),
        update: (ref, patch) => operations.push(() => data.set(ref.path, {...data.get(ref.path), ...patch})),
        delete: ref => operations.push(() => data.delete(ref.path)),
        async commit() { operations.forEach(run => run()); },
      };
    },
  };
  return {db, data};
}

const value = snapshot => snapshot?.exists ? {id: snapshot.id, ...snapshot.data()} : null;

test('Firebase deletion erases personal records, re-owns payments, removes the login and is repeatable', async () => {
  const {db, data} = fakeFirestore();
  const deleted = [];
  const auth = {deleteUser: async uid => { deleted.push(uid); }};
  data.set('students/u1', {phone: '+919000000001', name: 'Asha'});
  data.set('referrals/u1', {code: 'MSX'});
  data.set('orders/o1', {uid: 'u1', amount: 100, couponCode: 'SAVE', transactionRef: 'UPI1'});
  data.set('coupons/SAVE/redemptions/u1', {orderId: 'o1'});
  data.set('physicalOrders/p1', {uid: 'u1', address: '1 Road', amount: 50});
  data.set('ebookOrders/e1', {uid: 'u1', amount: 70});
  data.set('attempts/a1', {uid: 'u1', test: 't'});
  data.set('attemptReviews/a1', {questions: []});
  data.set('messages/m1', {uid: 'u1', text: 'hi'});
  data.set('reviews/r1', {uid: 'u1'});
  data.set('tickets/k1', {uid: 'u1', text: 'help'});
  data.set('examSessions/s1', {uid: 'u1'});
  data.set('attempts/a2', {uid: 'someone-else'});
  const store = firebaseAccountDeletion({db, auth, value});

  assert.equal(await store.findUidByPhone('+919000000001'), 'u1');
  await store.deleteAccount('u1');
  for (const key of ['students/u1', 'referrals/u1', 'attempts/a1', 'attemptReviews/a1', 'messages/m1', 'reviews/r1',
    'tickets/k1', 'examSessions/s1', 'coupons/SAVE/redemptions/u1']) assert.equal(data.has(key), false, key);
  assert.equal(data.has('attempts/a2'), true);
  const owner = data.get('orders/o1').uid;
  assert.equal(isDeletedAccountId(owner), true);
  assert.equal(data.get('orders/o1').transactionRef, 'UPI1');
  assert.equal(data.get(`coupons/SAVE/redemptions/${owner}`).orderId, 'o1');
  assert.deepEqual({...data.get('physicalOrders/p1')}, {uid: owner, address: '', amount: 50});
  assert.equal(data.get('ebookOrders/e1').uid, owner);
  assert.equal(data.get(`students/${owner}`).deleted, true);
  assert.deepEqual(deleted, ['u1']);
  assert.equal(await store.findUidByPhone('+919000000001'), null);

  await store.deleteAccount('u1');
  assert.deepEqual(deleted, ['u1', 'u1']);
});

test('Firebase deletion requests are deduplicated, listed pending first and resolved once', async () => {
  const {db} = fakeFirestore();
  const store = firebaseAccountDeletion({db, auth: {}, value});
  await store.createRequest({phone: '+919000000001', note: 'a'});
  await store.createRequest({phone: '+919000000001', note: 'again'});
  await store.createRequest({phone: '+919000000002', note: ''});
  let list = await store.listRequests();
  assert.equal(list.length, 2);
  await store.resolveRequest(list[0].id, {status: 'completed', resolution: 'deleted', by: 'admin', note: ''});
  list = await store.listRequests();
  assert.deepEqual(list.map(item => item.status), ['pending', 'completed']);
  assert.equal((await store.getRequest(list[1].id)).resolution, 'deleted');
  assert.equal(await store.getRequest('missing'), null);
});
