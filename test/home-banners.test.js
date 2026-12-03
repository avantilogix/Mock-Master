import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import sharp from 'sharp';
import {createApp} from '../server/app.js';
import {openDatabase} from '../server/database.js';
import {defaultHomeBanners, encodeBanner} from '../firebase-functions/home-banners.js';

test('all four supplied banners are exactly 1600 by 900 and uploads preserve those dimensions', async () => {
  for (const image of defaultHomeBanners) {
    const bytes = await readFile(new URL(`../public/assets/home-banners/${image.id}.webp`, import.meta.url));
    const metadata = await sharp(bytes).metadata();
    assert.deepEqual([metadata.width, metadata.height], [1600, 900]);
  }
  const portrait = await sharp({create: {width: 900, height: 1600, channels: 3, background: '#125588'}})
    .jpeg().withMetadata({orientation: 6}).toBuffer();
  const metadata = await sharp(await encodeBanner(portrait)).metadata();
  assert.deepEqual([metadata.width, metadata.height], [1600, 900]);
  const wrong = await sharp({create: {width: 800, height: 450, channels: 3, background: '#125588'}}).png().toBuffer();
  await assert.rejects(encodeBanner(wrong), /exactly 1600/);
  await assert.rejects(encodeBanner(Buffer.from('not an image')), /could not be read/);
});

test('admin gallery uploads and removals persist independently of courses, including an empty gallery', async t => {
  const db = openDatabase(':memory:');
  db.prepare('INSERT INTO courses(id,title,description,price) VALUES (?,?,?,?)')
    .run('existing', 'Existing course', 'Keep this course', 10000);
  const app = () => createApp({db, verifyToken: async token => ({uid: token, phone: '+919876543210'}), adminUids: ['admin']});
  let server = app().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(() => {db.close(); resolve();})));
  const request = (path, method = 'GET', body, token = 'admin') =>
    fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
      method, headers: {Authorization: `Bearer ${token}`, ...(body ? {'Content-Type': 'application/octet-stream'} : {})}, body,
    });
  const images = async () => (await (await request('/home-banners')).json()).images;
  assert.equal((await images()).length, 4);
  assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/api/admin/home-banners/mission`,
    {method: 'DELETE'})).status, 401);
  const coursesBefore = db.prepare('SELECT * FROM courses').all();
  const bytes = await sharp({create: {width: 1600, height: 900, channels: 3, background: '#287654'}}).png().toBuffer();
  assert.equal((await request('/admin/home-banners?title=Denied', 'POST', bytes, 'student')).status, 403);
  assert.equal((await request('/admin/home-banners/mission', 'DELETE', undefined, 'student')).status, 403);
  assert.equal((await request('/admin/home-banners?title=Invalid', 'POST', Buffer.from('broken'))).status, 422);
  const response = await request('/admin/home-banners?title=New%20banner', 'POST', bytes);
  assert.equal(response.status, 201);
  const uploaded = await response.json();
  assert.deepEqual((await images()).map(image => image.id), [uploaded.id, ...defaultHomeBanners.map(image => image.id)]);
  assert.equal((await request('/admin/home-banners?title=Duplicate', 'POST', bytes)).status, 409);
  const stored = await sharp(Buffer.from(await (await request(uploaded.url.replace('/api', ''))).arrayBuffer())).metadata();
  assert.deepEqual([stored.width, stored.height], [1600, 900]);
  const secondBytes = await sharp({create: {width: 1600, height: 900, channels: 3, background: '#7a3142'}}).png().toBuffer();
  const secondResponse = await request('/admin/home-banners?title=Second', 'POST', secondBytes);
  assert.equal(secondResponse.status, 201);
  const second = await secondResponse.json();
  const expectedOrder = [second.id, uploaded.id, ...defaultHomeBanners.map(image => image.id)];
  assert.deepEqual((await images()).map(image => image.id), expectedOrder);
  await new Promise(resolve => server.close(resolve));
  server = app().listen(0, '127.0.0.1');
  await once(server, 'listening');
  assert.deepEqual((await images()).map(image => image.id), expectedOrder);
  const extra = await Promise.all(['#543298', '#987623'].map(async background => {
    const body = await sharp({create: {width: 1600, height: 900, channels: 3, background}}).png().toBuffer();
    return request('/admin/home-banners?title=Concurrent', 'POST', body);
  }));
  assert.deepEqual(extra.map(response => response.status), [201, 201]);
  const concurrentOrder = (await images()).map(image => image.id);
  assert.equal(concurrentOrder.length, 8);
  assert.deepEqual(concurrentOrder.slice(2), expectedOrder);
  for (const image of await images()) {
    assert.equal((await request(`/admin/home-banners/${image.id}`, 'DELETE')).status, 204);
  }
  assert.deepEqual(await images(), []);
  await new Promise(resolve => server.close(resolve));
  server = app().listen(0, '127.0.0.1');
  await once(server, 'listening');
  assert.deepEqual(await images(), []);
  assert.deepEqual(db.prepare('SELECT * FROM courses').all(), coursesBefore);
  assert.equal((await request('/admin/home-banners/missing', 'DELETE')).status, 404);
});
