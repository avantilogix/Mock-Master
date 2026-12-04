import assert from 'node:assert/strict';
import test from 'node:test';
import {createDocumentQueue, createFileCache} from '../firebase-functions/document-limits.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

test('page renders beyond the limit wait for a free slot instead of failing', async () => {
  const run = createDocumentQueue({max: 2, waitMs: 1000});
  let active = 0;
  let peak = 0;
  const job = async id => {
    active++;
    peak = Math.max(peak, active);
    await sleep(20);
    active--;
    return id;
  };
  const results = await Promise.all(Array.from({length: 8}, (_, id) => run(() => job(id))));
  assert.deepEqual(results, [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(peak, 2);
});

test('a render that waits too long is refused as busy and the queue keeps working', async () => {
  const run = createDocumentQueue({max: 1, waitMs: 30});
  const slow = run(() => sleep(120));
  await assert.rejects(run(() => 'late'), {status: 503});
  await slow;
  assert.equal(await run(() => 'ok'), 'ok');
});

test('a failed render frees its slot', async () => {
  const run = createDocumentQueue({max: 1});
  await assert.rejects(run(() => { throw new Error('bad page'); }), /bad page/);
  assert.equal(await run(() => 'next'), 'next');
});

test('book files are loaded once for many pages and the cache stays small', async () => {
  const cached = createFileCache({entries: 2, maxBytes: 10});
  let loads = 0;
  const load = text => async () => { loads++; return Buffer.from(text); };
  await cached('a#1', load('aaaa'));
  await cached('a#1', load('aaaa'));
  await cached('a#1', load('aaaa'));
  assert.equal(loads, 1);

  await cached('b#1', load('bbbb'));
  await cached('c#1', load('cccc'));
  assert.equal(loads, 3);
  await cached('a#1', load('aaaa'));
  assert.equal(loads, 4, 'the least recently used file was evicted');

  const oversized = async () => { loads++; return Buffer.alloc(11); };
  await cached('big#1', oversized);
  await cached('big#1', oversized);
  assert.equal(loads, 6, 'files over the size limit are never kept');
});

test('simultaneous requests share a file load and failed loads can be retried', async () => {
  const cached = createFileCache();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let loads = 0;
  const load = async () => { loads++; await gate; return Buffer.from('protected PDF'); };
  const first = cached('book-version:user', load);
  const second = cached('book-version:user', load);
  await Promise.resolve();
  assert.equal(loads, 1);
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a, b);
  let failures = 0;
  const fail = async () => { failures++; throw new Error('Storage unavailable'); };
  const failed = await Promise.allSettled([cached('other-version:user', fail), cached('other-version:user', fail)]);
  assert.equal(failures, 1);
  assert.ok(failed.every(result => result.status === 'rejected' && result.reason.message === 'Storage unavailable'));
  assert.equal((await cached('other-version:user', async () => Buffer.from('retry'))).toString(), 'retry');
});
