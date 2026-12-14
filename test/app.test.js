import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PDFDocument } from 'pdf-lib';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import sharp from 'sharp';
import { createApp } from '../server/app.js';
import { openDatabase } from '../server/database.js';
import { importQuestions, pageCount, renderDemoPage, renderPage } from '../server/documents.js';

const source = '1. What is 2 + 2?\nA. 3\nB. 4\nAnswer: B';
const questions = [{ prompt: 'What is 2 + 2?', options: ['3', '4'], answer: 1, section: 'General' }];
const importedQuestions = [{...questions[0], questionNumber: '1'}];
const has = command => {
  try { execFileSync('which', [command]); return true; } catch { return false; }
};

test('Coming Soon image is admin-only, validated, singleton and persistent without changing courses', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'coming-soon-'));
  const path = join(directory, 'app.sqlite');
  const db = openDatabase(path);
  const users = new Map([
    ['student', {uid: 'student', phone: '+919000000001'}],
    ['admin', {uid: 'admin', phone: '+919000000002'}],
  ]);
  const server = createApp({db, verifyToken: async token => users.get(token), adminUids: ['admin']})
    .listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
    rmSync(directory, {recursive: true, force: true});
  });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const request = (route, user, method = 'GET', body) => fetch(base + route, {
    method, headers: {...(user ? {Authorization: `Bearer ${user}`} : {}),
      ...(body === undefined ? {} : {'Content-Type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json'})},
    body: Buffer.isBuffer(body) ? body : body === undefined ? undefined : JSON.stringify(body),
  });
  const route = '/admin/coming-soon-course';
  const courses = await (await request('/courses')).json();
  assert.deepEqual(await (await request('/coming-soon-course')).json(), {image: null});
  assert.equal((await request(route, null, 'PUT', {image: 'a'.repeat(64)})).status, 401);
  assert.equal((await request(route, 'student', 'DELETE')).status, 403);
  assert.equal((await request('/admin/publishing-images', 'student', 'POST', Buffer.from('image'))).status, 403);
  assert.equal((await request(route, 'admin', 'PUT', {image: 'bad'})).status, 422);
  assert.equal((await request(route, 'admin', 'PUT', {image: 'a'.repeat(64)})).status, 422);
  assert.equal((await request('/admin/publishing-images', 'admin', 'POST', Buffer.from('not an image'))).status, 422);
  assert.equal((await request('/admin/publishing-images', 'admin', 'POST', Buffer.alloc(6 * 1024 * 1024 + 1))).status, 413);
  const images = [];
  for (const background of ['#3254a0', '#df6920']) {
    const bytes = await sharp({create: {width: 640, height: 360, channels: 3, background}}).png().toBuffer();
    const uploaded = await request('/admin/publishing-images', 'admin', 'POST', bytes);
    assert.equal(uploaded.status, 201);
    const {id} = await uploaded.json();
    images.push(id);
    assert.equal((await request('/coming-soon-course')).headers.get('cache-control'), 'no-store');
    assert.equal((await request(route, 'admin', 'PUT', {image: id})).status, 200);
    assert.deepEqual(await (await request('/coming-soon-course')).json(), {image: id});
    const persisted = openDatabase(path);
    try {
      assert.equal(persisted.prepare("SELECT value FROM settings WHERE key='coming-soon-course'").get().value, id);
      assert.equal(persisted.prepare('SELECT COUNT(*) AS count FROM publishing_images').get().count, images.length);
    } finally { persisted.close(); }
    const image = await request(`/publishing-images/${id}`);
    assert.equal(image.headers.get('content-type'), 'image/webp');
    assert.equal((await sharp(Buffer.from(await image.arrayBuffer())).metadata()).width, 640);
    const repeat = await (await request('/admin/publishing-images', 'admin', 'POST', bytes)).json();
    assert.equal(repeat.id, id);
  }
  assert.notEqual(images[0], images[1]);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM settings WHERE key='coming-soon-course'").get().count, 1);
  assert.equal((await request(route, 'admin', 'DELETE')).status, 204);
  assert.equal((await request(route, 'admin', 'DELETE')).status, 204);
  assert.deepEqual(await (await request('/coming-soon-course')).json(), {image: null});
  assert.deepEqual(await (await request('/courses')).json(), courses);
});

function fixturePdf(mediaBox = '0 0 612 792') {
  const contents = `BT /F1 14 Tf 40 700 Td 20 TL ${source.split('\n').map(line => `(${line}) Tj T*`).join('\n')} ET\n`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [${mediaBox}] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${contents.length} >>\nstream\n${contents}endstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((value, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${value}\nendobj\n`;
    return `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  return Buffer.from(`${pdf}xref\n0 6\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`);
}

test('free study material enforces admin uploads and download permission', async t => {
  const db = openDatabase(':memory:');
  const users = new Map([
    ['student', {uid: 'student', phone: '+919000000001'}],
    ['admin', {uid: 'admin', phone: '+919000000002'}],
  ]);
  const server = createApp({db, verifyToken: async token => users.get(token), adminUids: ['admin']})
    .listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(() => { db.close(); resolve(); })));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const request = (path, user, method = 'GET', body, type = 'application/json') => fetch(base + path, {
    method, headers: {...(user ? {Authorization: `Bearer ${user}`} : {}),
      ...(body === undefined ? {} : {'Content-Type': type})},
    body: Buffer.isBuffer(body) ? body : body === undefined ? undefined : JSON.stringify(body),
  });
  const pdf = fixturePdf();
  const create = '/admin/free-materials?title=Free%20PDF&downloadsEnabled=false';
  assert.equal((await request(create, 'student', 'POST', pdf, 'application/octet-stream')).status, 403);
  assert.equal((await request(create, 'admin', 'POST', Buffer.from('not pdf'), 'application/octet-stream')).status, 422);
  const response = await request(create, 'admin', 'POST', pdf, 'application/octet-stream');
  assert.equal(response.status, 201);
  const {id} = await response.json();
  assert.equal((await request('/free-materials', null)).status, 401);
  assert.equal((await request(`/free-materials/${id}/pages/1`, 'student')).headers.get('content-type'), 'image/png');
  assert.equal((await request(`/free-materials/${id}/download`, 'student')).status, 403);
  assert.equal((await request(`/admin/free-materials/${id}`, 'admin', 'PUT',
    {title: 'Updated PDF', downloadsEnabled: true})).status, 204);
  const download = await request(`/free-materials/${id}/download`, 'student');
  assert.equal(download.status, 200);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), pdf);
  assert.equal((await (await request('/free-materials', 'student')).json())[0].title, 'Updated PDF');
  assert.equal((await request(`/admin/free-materials/${id}`, 'admin', 'DELETE')).status, 204);
  assert.equal((await request(`/free-materials/${id}/download`, 'student')).status, 404);
});

test('free material folders isolate course content and cascade only their own PDFs', async t => {
  const db = openDatabase(':memory:');
  const users = new Map([['admin', {uid: 'a', phone: '+919000000001'}],
    ['student', {uid: 's', phone: '+919000000002'}]]);
  const server = createApp({db, verifyToken: async token => users.get(token), adminUids: ['a']}).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(() => { db.close(); resolve(); })));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const request = (path, method = 'GET', body, user = 'admin') => fetch(base + path, {
    method, headers: {...(user ? {Authorization: `Bearer ${user}`} : {}),
      ...(body === undefined ? {} : {'Content-Type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json'})},
    body: Buffer.isBuffer(body) ? body : body === undefined ? undefined : JSON.stringify(body),
  });
  const create = async (name, parentId = null) => {
    const response = await request('/admin/free-materials/folders', 'POST', {kind: 'content', name, parentId});
    assert.equal(response.status, 201, await response.clone().text());
    return response.json();
  };
  db.prepare("INSERT INTO courses (id,title,description,price) VALUES ('c','Course','Description',100)").run();
  db.prepare("INSERT INTO course_folders (id,course,kind,name,parent_id) VALUES ('course-folder','c','content','Science',NULL)").run();
  assert.equal((await request('/free-materials/workspace', 'GET', undefined, null)).status, 401);
  assert.equal((await request('/admin/free-materials/folders', 'POST', {kind: 'content', name: 'Denied'}, 'student')).status, 403);
  const root = await create('Science');
  const chapter = await create('Chapter 1', root.id);
  const leaf = await create('Biology', chapter.id);
  assert.ok(root.createdAt);
  assert.equal(root.updatedAt, root.createdAt);
  assert.equal((await request('/admin/free-materials/folders', 'POST', {kind: 'content', name: 'Science'})).status, 409);
  assert.equal((await request('/admin/free-materials/folders', 'POST',
    {kind: 'content', name: 'Wrong scope', parentId: 'course-folder'})).status, 422);
  assert.equal((await request(`/admin/free-materials/folders/${root.id}`, 'PATCH', {parentId: leaf.id})).status, 422);
  assert.equal((await request('/admin/free-materials/folders/course-folder', 'DELETE')).status, 404);
  const renamed = await request(`/admin/free-materials/folders/${chapter.id}`, 'PATCH', {name: 'Chapter One'});
  assert.equal(renamed.status, 200);
  assert.equal((await renamed.json()).parentId, root.id);
  const pdf = fixturePdf();
  const upload = async (title, folderId, allowed) => {
    const query = new URLSearchParams({title, folderId: folderId || '', downloadsEnabled: String(allowed)});
    const response = await request(`/admin/free-materials?${query}`, 'POST', pdf);
    assert.equal(response.status, 201, await response.clone().text());
    return (await response.json()).id;
  };
  assert.equal((await request('/admin/free-materials?title=Invalid&downloadsEnabled=true&folderId=course-folder', 'POST', pdf)).status, 422);
  const animal = await upload('Animal', leaf.id, true);
  const plants = await upload('Plants', leaf.id, false);
  const rootPdf = await upload('Legacy root PDF', null, false);
  assert.equal((await request(`/free-materials/${plants}/download`, 'GET', undefined, 'student')).status, 403);
  assert.equal((await request(`/free-materials/${plants}/pages/1`, 'GET', undefined, 'student')).headers.get('content-type'), 'image/png');
  assert.equal((await request(`/free-materials/${animal}/download`, 'GET', undefined, 'student')).status, 200);
  assert.equal((await request(`/admin/free-materials/${animal}`, 'PUT',
    {title: 'Animal', downloadsEnabled: true, folderId: false})).status, 422);
  const replacement = await PDFDocument.create();
  replacement.addPage();
  replacement.addPage();
  const bytes = Buffer.from(await replacement.save());
  assert.equal((await request(`/admin/free-materials/${animal}?title=Animal&downloadsEnabled=false`, 'PUT', bytes)).status, 204);
  const metadata = await (await request(`/free-materials/${animal}`, 'GET', undefined, 'student')).json();
  assert.equal(metadata.pages, 2);
  assert.equal(metadata.folderId, leaf.id);
  assert.ok(metadata.updatedAt >= metadata.createdAt);
  assert.equal((await request(`/free-materials/${animal}/download`, 'GET', undefined, 'student')).status, 403);
  assert.equal((await request(`/free-materials/${animal}/pages/2`, 'GET', undefined, 'student')).status, 200);
  const workspace = await (await request('/free-materials/workspace', 'GET', undefined, 'student')).json();
  assert.deepEqual(workspace.folders.map(folder => folder.name), ['Science', 'Chapter One', 'Biology']);
  assert.equal(workspace.items.filter(item => item.folderId === leaf.id).length, 2);
  assert.equal(workspace.items.find(item => item.id === rootPdf).folderId, null);
  assert.equal((await request(`/admin/free-materials/folders/${root.id}`, 'DELETE', undefined, 'student')).status, 403);
  assert.equal((await request(`/admin/free-materials/${plants}`, 'DELETE')).status, 204);
  assert.equal((await request(`/admin/free-materials/folders/${root.id}`, 'DELETE')).status, 200);
  assert.equal((await request(`/free-materials/${animal}`, 'GET', undefined, 'student')).status, 404);
  assert.equal((await request(`/free-materials/${rootPdf}`, 'GET', undefined, 'student')).status, 200);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM course_folders WHERE course='c'").get().count, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM course_folders WHERE scope='free-materials'").get().count, 0);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('free tests stay separate from paid courses and enforce publication on every attempt', async t => {
  const db = openDatabase(':memory:');
  const users = new Map([
    ['student', {uid: 'student', phone: '+919000000001'}],
    ['admin', {uid: 'admin', phone: '+919000000002'}],
  ]);
  const server = createApp({db, verifyToken: async token => users.get(token), adminUids: ['admin']})
    .listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(() => { db.close(); resolve(); })));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const request = (path, user, method = 'GET', body) => fetch(base + path, {method,
    headers: {...(user ? {Authorization: `Bearer ${user}`} : {}),
      ...(body === undefined ? {} : {'Content-Type': 'application/json'})},
    body: body === undefined ? undefined : JSON.stringify(body)});
  const input = {title: 'Free practice', questions, durationMinutes: 60, marksPerQuestion: 1, negativeMark: 0};
  assert.equal((await request('/admin/free-tests', 'student', 'POST', input)).status, 403);
  const created = await request('/admin/free-tests', 'admin', 'POST', input);
  assert.equal(created.status, 201);
  const {id} = await created.json();
  assert.deepEqual(await (await request('/courses')).json(), []);
  assert.equal((await (await request('/free-tests', 'student')).json())[0].id, id);
  assert.equal((await request(`/tests/${id}/start`, 'student', 'POST')).status, 201);
  const submitted = await request(`/tests/${id}/submit`, 'student', 'POST', {answers: [1]});
  assert.equal((await submitted.json()).score, 1);
  assert.equal((await (await request('/progress', 'student')).json()).attempts[0].test, id);
  const timed = await request('/admin/free-tests', 'admin', 'POST', {...input, title: 'Timed free practice',
    durationMinutes: 10});
  const timedId = (await timed.json()).id;
  await request(`/tests/${timedId}/start`, 'student', 'POST');
  await request(`/tests/${timedId}/progress`, 'student', 'PUT', {answers: [0], marked: []});
  db.prepare('UPDATE exam_sessions SET started_at=? WHERE test=?')
    .run(new Date(Date.now() - 601_000).toISOString(), timedId);
  assert.equal((await request(`/tests/${timedId}/progress`, 'student', 'PUT', {answers: [1], marked: []})).status, 409);
  const timedResult = await (await request(`/tests/${timedId}/submit`, 'student', 'POST', {answers: [1]})).json();
  assert.equal(timedResult.timedOut, true);
  assert.equal(timedResult.elapsedSeconds, 600);
  assert.equal(timedResult.score, 0);
  assert.equal((await request(`/admin/free-tests/${timedId}/publication`, 'admin', 'PUT', {published: false})).status, 204);
  assert.equal((await request(`/admin/free-tests/${id}/publication`, 'admin', 'PUT', {published: false})).status, 204);
  assert.deepEqual(await (await request('/free-tests', 'student')).json(), []);
  assert.equal((await request(`/tests/${id}`, 'student')).status, 404);
  assert.equal((await request(`/tests/${id}/start`, 'student', 'POST')).status, 404);
  assert.equal((await request(`/tests/${id}/submit`, 'student', 'POST', {answers: [1]})).status, 404);
  assert.equal((await request(`/admin/free-tests/${id}/publication`, 'admin', 'PUT', {published: true})).status, 204);
  assert.equal((await request(`/tests/${id}`, 'student')).status, 200);
  const ist = timestamp => new Date(timestamp + 330 * 60_000).toISOString().slice(0, 16);
  const live = await request('/admin/free-tests', 'admin', 'POST', {...input, title: 'Free live', live: true,
    startsAt: ist(Date.now() - 60_000), expiresAt: ist(Date.now() + 600_000), attemptsLimit: 1});
  assert.equal(live.status, 201);
  const liveId = (await live.json()).id;
  assert.equal((await request(`/tests/${liveId}/start`, 'student', 'POST')).status, 201);
  assert.equal((await request(`/tests/${liveId}/submit`, 'student', 'POST', {answers: [1]})).status, 200);
  const liveCard = (await (await request('/free-tests', 'student')).json()).find(item => item.id === liveId);
  assert.equal(liveCard.attempts, 1);
  assert.equal(liveCard.attemptsLimit, 1);
  assert.equal((await request(`/tests/${liveId}/start`, 'student', 'POST')).status, 409);
  assert.equal((await request(`/admin/published/tests/${id}`, 'admin', 'DELETE')).status, 200);
  assert.equal((await request(`/tests/${id}`, 'student')).status, 404);
});

test('imports formatted text and flags questions without a valid answer for review', async () => {
  assert.deepEqual(await importQuestions(Buffer.from(source), 'txt'), importedQuestions);
  assert.equal((await importQuestions(Buffer.from(source.replace('1.', '23.')), 'txt'))[0].questionNumber, '23');
  const [unresolved] = await importQuestions(Buffer.from(source.replace('Answer: B', 'Answer: F')), 'txt');
  assert.equal(unresolved.answer, null);
  assert.match(unresolved.reviewIssues.join(' '), /invalid or conflicting/);
  await assert.rejects(importQuestions(Buffer.from('not a test'), 'txt'), { status: 422 });
});

test('extracts Word paragraphs from a DOCX', { skip: !has('zip') || !has('unzip') }, async t => {
  const path = mkdtempSync(join(tmpdir(), 'mock-master-test-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  mkdirSync(join(path, 'word'));
  const lines = source.split('\n').map(line => `<w:p><w:r><w:t>${line}</w:t></w:r></w:p>`);
  writeFileSync(join(path, 'word/document.xml'), `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${lines.join('')}</w:body></w:document>`);
  execFileSync('zip', ['-q', 'test.docx', 'word/document.xml'], { cwd: path });
  assert.deepEqual(await importQuestions(readFileSync(join(path, 'test.docx')), 'docx'), importedQuestions);
});

test('extracts PDF questions and bakes a viewer-specific watermark into pages', async () => {
  const pdf = fixturePdf();
  assert.deepEqual(await importQuestions(pdf, 'pdf'), importedQuestions);
  const [first, second] = await Promise.all([renderPage(pdf, 1, '+919000000001'), renderPage(pdf, 1, '+919000000002')]);
  assert.equal(first.subarray(1, 4).toString(), 'PNG');
  assert.notDeepEqual(first, second);
});

test('counts and securely renders PDF books without OS tools', async () => {
  const pdf = fixturePdf();
  assert.equal(await pageCount(pdf), 1);
  const [first, second] = await Promise.all([renderPage(pdf, 1, '+919000000001'), renderPage(pdf, 1, '+919000000002')]);
  assert.equal(first.subarray(1, 4).toString(), 'PNG');
  assert.notDeepEqual(first, second);
});

test('renders A4 and tall PDF pages within the watermark pixel limit', async () => {
  for (const mediaBox of ['0 0 595 842', '0 0 600 3000']) {
    const png = await renderPage(fixturePdf(mediaBox), 1, '+919000000001');
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
  }
});

test.skip('legacy admin approval grants only the confirmed student access to their course, test and discussion', async t => {
  const db = openDatabase(':memory:');
  const users = new Map([
    ['buyer', { uid: 'buyer', phone: '+919000000001' }],
    ['other', { uid: 'other', phone: '+919000000002' }],
    ['admin', { uid: 'admin', phone: '+919000000003' }],
  ]);
  const server = createApp({ db, verifyToken: async token => users.get(token), adminUids: ['admin'] })
    .listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(() => { db.close(); resolve(); })));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const request = (path, user, method = 'GET', body, headers = {}) => fetch(base + path, {
    method,
    headers: {
      ...(user ? { Authorization: ['Bearer', user].join(' ') } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...headers,
    },
    body: Buffer.isBuffer(body) ? body : body === undefined ? undefined : JSON.stringify(body),
  });
  const course = { title: 'Maths', description: 'Practice', price: 14900 };
  assert.equal((await request('/admin/courses', 'buyer', 'POST', course)).status, 403);
  const created = await request('/admin/courses', 'admin', 'POST', course);
  assert.equal(created.status, 201);
  const { id } = await created.json();
  const path = `/courses/${id}`;
  assert.deepEqual(await (await request('/courses')).json(), [{ id, ...course, downloadsEnabled: 0 }]);
  const testFolder = await (await request(`/admin${path}/folders`, 'admin', 'POST', {kind: 'tests', name: 'Tests'})).json();
  const numberedQuestions = [{...questions[0], questionNumber: '15'}];
  const createdTest = await request(`/admin${path}/tests`, 'admin', 'POST',
    { title: 'Practice test', questions: numberedQuestions, folderId: testFolder.id });
  assert.equal(createdTest.status, 201);
  const createdTestId = (await createdTest.json()).id;
  const testPath = `/tests/${createdTestId}`;
  const withPdf = true;
  let pagePath;
  let bookDownloadPath;
  let bookId;
  if (withPdf) {
    const folderResponse = await request(`/admin${path}/folders`, 'admin', 'POST', {kind: 'content', name: 'Guides'});
    const folder = await folderResponse.json();
    assert.equal((await request(`/admin${path}/tests`, 'admin', 'POST',
      {title: 'Invalid folder', questions, folderId: folder.id})).status, 422);
    const invalidUpload = await request(`/admin${path}/books?title=Guide&folderId=${testFolder.id}`, 'admin', 'POST', fixturePdf(),
      { 'Content-Type': 'application/octet-stream' });
    assert.equal(invalidUpload.status, 422);
    const upload = await request(`/admin${path}/books?title=Guide&folderId=${folder.id}`, 'admin', 'POST', fixturePdf(),
      { 'Content-Type': 'application/octet-stream' });
    assert.equal(upload.status, 201);
    bookId = (await upload.json()).id;
    pagePath = `/books/${bookId}/pages/1`;
    bookDownloadPath = `/books/${bookId}/download`;
    const replacementPdf = await PDFDocument.create();
    replacementPdf.addPage();
    replacementPdf.addPage();
    const replacementQuery = new URLSearchParams({
      title: 'Updated Guide', subject: 'Mathematics', chapter: 'Chapter 2',
    });
    const replaced = await request(`/admin${path}/books/${bookId}?${replacementQuery}`, 'admin', 'PUT',
      Buffer.from(await replacementPdf.save()), {'Content-Type': 'application/octet-stream'});
    assert.equal(replaced.status, 200);
    const managedBook = (await (await request('/admin/published', 'admin')).json()).books[0];
    assert.deepEqual([managedBook.title, managedBook.subject, managedBook.chapter, managedBook.pages],
      ['Updated Guide', 'Mathematics', 'Chapter 2', 2]);
    // Course study books accept PDFs up to 25 MB; anything larger is rejected before processing.
    const largePdf = await PDFDocument.create();
    largePdf.addPage();
    await largePdf.attach(new Uint8Array(13 * 1024 * 1024), 'padding.bin');
    const largeBytes = Buffer.from(await largePdf.save());
    assert.ok(largeBytes.length > 12 * 1024 * 1024 && largeBytes.length < 25 * 1024 * 1024);
    const largeUpload = await request(`/admin${path}/books?title=Big%20Guide&folderId=${folder.id}`, 'admin', 'POST',
      largeBytes, {'Content-Type': 'application/octet-stream'});
    assert.equal(largeUpload.status, 201);
    const oversized = await request(`/admin${path}/books?title=Too%20Big&folderId=${folder.id}`, 'admin', 'POST',
      Buffer.alloc(26 * 1024 * 1024, 1), {'Content-Type': 'application/octet-stream'});
    assert.equal(oversized.status, 413);
    assert.equal((await request(`/admin/published/books/${(await largeUpload.json()).id}`, 'admin', 'DELETE')).status, 204);
    const workspace = await (await request(`/admin${path}/workspace?kind=content`, 'admin')).json();
    assert.equal(workspace.items.find(item => item.id === bookId).folderId, folder.id);
    assert.equal((await request(pagePath, 'buyer')).status, 403);
    assert.equal((await request(bookDownloadPath, 'buyer')).status, 403);
  }
  assert.equal((await request(path)).status, 401);
  assert.equal((await request(path, 'buyer')).status, 403);
  assert.equal((await request(testPath, 'buyer')).status, 403);
  assert.equal((await request(`${path}/messages`, 'buyer', 'POST', { text: 'Hello' })).status, 403);
  db.prepare("INSERT INTO resources (id,kind,title,summary,body,created_at) VALUES ('public-resource','current-affairs','Public','','','')").run();
  db.prepare("UPDATE tests SET resource_id='public-resource' WHERE id=?").run(createdTestId);
  assert.equal((await request(testPath, 'buyer')).status, 403);
  db.prepare('UPDATE tests SET resource_id=NULL WHERE id=?').run(createdTestId);

  db.prepare(`INSERT INTO referrals (uid, code, credits) VALUES (?, ?, ?)
    ON CONFLICT (uid) DO UPDATE SET credits=excluded.credits`).run('buyer', 'MSBUYER1', 100);
  // Manual UPI proof is gone: new purchases are paid through Razorpay, so this lifecycle starts from a legacy request.
  const manual = await request(`${path}/payment`, 'buyer', 'POST', { reference: 'UPI123456789' });
  assert.equal(manual.status, 409);
  assert.match((await manual.json()).error, /Razorpay/);
  const requestId = 'legacy-manual-order';
  const legacyRequest = reference => db.prepare(`INSERT INTO orders (id, uid, course, amount, original_amount, credits_used,
    payment_status, transaction_ref, payment_note, submitted_at) VALUES (?, 'buyer', ?, 4900, 14900, 100, 'pending', ?, 'Paid in app', ?)
    ON CONFLICT (uid, course) DO UPDATE SET payment_status='pending', transaction_ref=excluded.transaction_ref,
      review_note='', reviewed_at='', reviewed_by=''`).run(requestId, id, reference, new Date().toISOString());
  legacyRequest('UPI123456789');
  assert.equal((await request(`${path}/payment`, 'buyer', 'POST', { reference: 'UPI123456789' })).status, 409);
  assert.equal((await request(path, 'buyer')).status, 403);
  const pending = await (await request('/admin/payments', 'admin')).json();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].reference, 'UPI123456789');
  assert.equal((await request(`/admin/payments/${requestId}/reject`, 'admin', 'POST', { note: '' })).status, 410);
  assert.equal((await request(`/admin/payments/${requestId}/approve`, 'other', 'POST')).status, 403);
  assert.equal((await request(`/admin/payments/${requestId}/approve`, 'admin', 'POST')).status, 410);
  assert.deepEqual((await (await request('/me', 'buyer')).json()).purchases, []);
  assert.equal((await request(path, 'buyer')).status, 403);
  if (bookId) assert.equal((await request(`/books/${bookId}/pages/2`, 'buyer')).status, 403);
  assert.equal((await request(path, 'buyer')).status, 403);
  assert.equal((await request(testPath, 'other')).status, 403);
  assert.equal((await request(testPath, 'buyer')).status, 403);
  assert.equal((await request(`${testPath}/start`, 'buyer', 'POST')).status, 201);
  const result = await (await request(`${testPath}/submit`, 'buyer', 'POST', { answers: [1] })).json();
  assert.equal(result.score, 1);
  assert.equal(result.total, 1);
  assert.equal(result.correct, 1);
  assert.equal(result.unanswered, 0);
  assert.deepEqual(result.correctAnswers, [1]);
  assert.deepEqual(JSON.parse(db.prepare('SELECT review_questions FROM attempts WHERE id=?').get(result.attemptId).review_questions),
    [{...questions[0], questionNumber: '15'}]);
  db.prepare('UPDATE tests SET questions=? WHERE id=?').run(JSON.stringify([{...questions[0], prompt: 'Changed later'}]), createdTestId);
  const resultPdf = await request(`/attempts/${result.attemptId}/result.pdf`, 'buyer');
  assert.equal(resultPdf.headers.get('content-type'), 'application/pdf');
  const resultDocument = await getDocument({data: new Uint8Array(await resultPdf.arrayBuffer())}).promise;
  const resultText = (await (await resultDocument.getPage(1)).getTextContent()).items.map(item => item.str).join(' ');
  assert.match(resultText, /What is 2 \+ 2/);
  assert.doesNotMatch(resultText, /Changed later/);
  await resultDocument.destroy();
  db.prepare('UPDATE tests SET questions=? WHERE id=?').run(JSON.stringify([{...questions[0], questionNumber: '15'}]), createdTestId);
  assert.equal((await request(`/attempts/${result.attemptId}/result.pdf`, 'other')).status, 404);
  const resultPath = `/attempts/${result.attemptId}/result.pdf`;
  const resultPreview = await request(`${resultPath}?preview=info`, 'buyer');
  assert.equal(resultPreview.status, 200);
  const {pages: resultPages} = await resultPreview.json();
  assert.ok(Number.isSafeInteger(resultPages) && resultPages >= 1);
  const resultImage = await request(`${resultPath}?preview=page&page=1`, 'buyer');
  assert.equal(resultImage.headers.get('content-type'), 'image/png');
  assert.equal((await sharp(Buffer.from(await resultImage.arrayBuffer())).metadata()).format, 'png');
  assert.equal((await request(`${resultPath}?preview=page&page=1`, 'other')).status, 404);
  assert.equal((await request(`${resultPath}?preview=page&page=0`, 'buyer')).status, 422);
  assert.equal((await request(`${resultPath}?preview=page&page=${resultPages + 1}`, 'buyer')).status, 404);
  assert.equal((await request(`${resultPath}?preview=unsupported`, 'buyer')).status, 422);
  const receiptPdf = await request(`${path}/receipt.pdf`, 'buyer');
  assert.equal(receiptPdf.headers.get('content-type'), 'application/pdf');
  assert.equal(Buffer.from(await receiptPdf.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
  assert.equal((await request('/receipts', 'buyer')).status, 200);
  assert.equal((await request(`/admin/payments/${requestId}/receipt.pdf`, 'admin')).status, 200);
  assert.equal((await request(`/admin/payments/${requestId}/receipt.pdf`, 'buyer')).status, 403);
  const progress = await (await request('/progress', 'buyer')).json();
  assert.deepEqual(progress.summary, { attempts: 1, questions: 1, correct: 1, accuracy: 100, best: 100, courses: 1 });
  assert.equal(progress.attempts[0].course, id);
  assert.equal((await request('/content/syllabus', 'buyer')).status, 200);
  assert.equal((await request('/admin/payment-settings', 'buyer')).status, 403);
  assert.equal((await request('/admin/content/syllabus', 'buyer', 'POST', {
    title: 'Not allowed', summary: 'Denied', body: 'Denied',
  })).status, 403);
  assert.equal((await request('/admin/videos', 'buyer', 'POST', {
    title: 'Denied', description: 'Denied', url: 'https://youtu.be/dQw4w9WgXcQ',
  })).status, 403);
  assert.equal((await request('/admin/videos', 'admin', 'POST', {
    title: 'Lesson', description: 'Practice lesson', url: 'https://youtu.be/dQw4w9WgXcQ', course: id,
  })).status, 201);
  assert.equal((await (await request('/videos')).json()).length, 0);
  assert.equal((await (await request('/videos/accessible', 'other')).json()).length, 0);
  assert.equal((await (await request('/videos/accessible', 'buyer')).json())[0].videoId, 'dQw4w9WgXcQ');
  assert.deepEqual(Object.keys(progress.summary).sort(),
    ['accuracy', 'attempts', 'best', 'correct', 'courses', 'questions'].sort());
  const schedule = await request('/admin/timetable', 'admin', 'POST', {
    title: 'Evening practice', day: 'Monday', startsAt: '19:00', duration: '60 minutes', description: 'Mock review',
  });
  assert.equal(schedule.status, 201);
  assert.equal((await (await request('/timetable', 'buyer')).json()).length, 1);
  assert.equal((await request(`${path}/messages`, 'buyer', 'POST', { text: 'Hello' })).status, 204);
  assert.equal((await request(`${path}/reviews`, 'buyer', 'PUT', { rating: 5, text: 'Helpful' })).status, 204);
  assert.deepEqual(await (await request(`${path}/reviews`)).json(), [{ name: 'Student', rating: 5, text: 'Helpful' }]);
  assert.equal((await request('/me', 'buyer', 'PUT', { name: 'A Student' })).status, 200);
  assert.deepEqual(await (await request(`${path}/reviews`)).json(), [{ name: 'A Student', rating: 5, text: 'Helpful' }]);
  // Admin-authored messages are labelled "Admin", never with a student-style name.
  assert.equal((await request(`${path}/messages`, 'admin', 'POST', { text: 'The first mock test is live now.' })).status, 204);
  const community = await (await request(path, 'buyer')).json();
  assert.deepEqual(community.messages, [
    { name: 'A Student', text: 'Hello' },
    { name: 'Admin', text: 'The first mock test is live now.' },
  ]);
  assert.equal((await request('/support', 'buyer', 'POST', { text: 'Question about my course' })).status, 204);
  assert.equal((await request('/admin/support', 'other')).status, 403);
  const supportInbox = await (await request('/admin/support', 'admin')).json();
  assert.equal(supportInbox.length, 1);
  assert.equal(supportInbox[0].phone, users.get('buyer').phone);
  assert.equal(supportInbox[0].text, 'Question about my course');
  assert.ok(supportInbox[0].id);
  assert.equal((await request(`/admin/support/${supportInbox[0].id}`, 'other', 'DELETE')).status, 403);
  assert.equal((await request('/admin/support/not-a-ticket', 'admin', 'DELETE')).status, 404);
  assert.equal((await request(`/admin/support/${supportInbox[0].id}`, 'admin', 'DELETE')).status, 204);
  assert.equal((await request(`/admin/support/${supportInbox[0].id}`, 'admin', 'DELETE')).status, 404);
  assert.deepEqual(await (await request('/admin/support', 'admin')).json(), []);
  if (withPdf) {
    assert.equal((await request(pagePath, 'other')).status, 403);
    const page = await request(pagePath, 'buyer');
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.equal(page.headers.get('content-type'), 'image/png');
    const marked = Buffer.from(await page.arrayBuffer());
    assert.equal(marked.subarray(1, 4).toString(), 'PNG');
    const markedAdmin = Buffer.from(await (await request(pagePath, 'admin')).arrayBuffer());
    assert.notDeepEqual(marked, markedAdmin);
    const downloadPath = `${pagePath}/download`;
    assert.equal((await request(downloadPath, 'buyer')).status, 403);
    assert.equal((await request(bookDownloadPath, 'buyer')).status, 403);
    assert.equal((await request(`/admin/published/courses/${id}`, 'admin', 'PUT',
      {...course, downloadsEnabled: true})).status, 204);
    assert.equal((await request(downloadPath, 'buyer')).status, 403);
    assert.equal((await request(bookDownloadPath, 'other')).status, 403);
    const download = await request(bookDownloadPath, 'buyer');
    assert.equal(download.status, 200);
    assert.equal(download.headers.get('content-type'), 'application/pdf');
    const clean = Buffer.from(await (await request(pagePath, 'buyer')).arrayBuffer());
    const cleanOtherPhone = Buffer.from(await (await request(pagePath, 'admin')).arrayBuffer());
    assert.deepEqual(clean, cleanOtherPhone);
  }
  assert.equal((await request(`/admin/payments/${requestId}/reject`, 'admin', 'POST',
    {note: 'Payment reversed'})).status, 410);
  assert.equal((await request(path, 'buyer')).status, 403);
  assert.equal((await request(bookDownloadPath, 'buyer')).status, 403);
  assert.equal((await request(testPath, 'buyer')).status, 403);
  assert.ok(!(await (await request('/me', 'buyer')).json()).purchases.includes(id));
});

test('credit-covered course purchases unlock immediately and admin rejection restores the credits', async t => {
  const db = openDatabase(':memory:');
  const users = {
    admin: {uid: 'admin', phone: '+919000000001'},
    buyer: {uid: 'buyer', phone: '+919000000002'},
    other: {uid: 'other', phone: '+919000000003'},
  };
  const server = createApp({db, verifyToken: async token => users[token], adminUids: ['admin']})
    .listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(() => { db.close(); resolve(); })));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const request = (path, user, method = 'GET', body) => fetch(base + path, {
    method, headers: {Authorization: `Bearer ${user}`, ...(body === undefined ? {} : {'Content-Type': 'application/json'})},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const course = await (await request('/admin/courses', 'admin', 'POST',
    {title: 'Course', description: 'Description', price: 10000})).json();
  const test = await (await request(`/admin/courses/${course.id}/tests`, 'admin', 'POST',
    {title: 'Test', questions})).json();
  await request('/me', 'buyer');
  db.prepare('INSERT INTO referrals (uid,code,credits) VALUES (?,?,?)').run('buyer', 'CODE', 100);
  assert.deepEqual((await (await request('/me', 'buyer')).json()).purchases, []);
  assert.equal((await request(`/courses/${course.id}`, 'buyer')).status, 403);

  // Without credits the purchase needs money, which only Razorpay can take.
  const unpaid = await request(`/courses/${course.id}/payment`, 'other', 'POST', {});
  assert.equal(unpaid.status, 409);
  assert.match((await unpaid.json()).error, /Razorpay/);
  assert.equal((await request(`/courses/${course.id}/payment`, 'buyer', 'POST', {})).status, 409);

  const submitted = await request(`/courses/${course.id}/payment`, 'buyer', 'POST', {useCredits: true});
  assert.equal(submitted.status, 201);
  const order = await submitted.json();
  assert.equal(order.amount, 0);
  assert.equal(order.status, 'approved');
  assert.deepEqual((await (await request('/me', 'buyer')).json()).purchases, [course.id]);
  assert.equal((await request(`/courses/${course.id}`, 'buyer')).status, 200);
  assert.equal((await request(`/tests/${test.id}`, 'buyer')).status, 200);
  assert.equal(db.prepare('SELECT credits FROM referrals WHERE uid=?').get('buyer').credits, 0);
  assert.equal((await request(`/courses/${course.id}/payment`, 'buyer', 'POST', {useCredits: true})).status, 409);

  // A blank payment marker never counts as an entitlement.
  db.prepare("UPDATE orders SET payment='   ' WHERE id=?").run(order.id);
  assert.equal((await request(`/courses/${course.id}`, 'buyer')).status, 403);
  db.prepare("UPDATE orders SET payment=? WHERE id=?").run(`free:${order.id}`, order.id);
  assert.equal((await request(`/admin/payments/${order.id}/reject`, 'buyer', 'POST', {note: 'Nope'})).status, 403);
  assert.equal((await request(`/admin/payments/${order.id}/reject`, 'admin', 'POST', {note: 'Revoked'})).status, 410);
  assert.equal((await request(`/courses/${course.id}`, 'buyer')).status, 200);
  assert.equal(db.prepare('SELECT credits FROM referrals WHERE uid=?').get('buyer').credits, 0);
});

test('chapter videos upload for admins and stream only through signed links for buyers', async t => {
  const db = openDatabase(':memory:');
  const videoDir = mkdtempSync(join(tmpdir(), 'mock-master-video-test-'));
  const users = new Map([
    ['buyer', { uid: 'buyer', phone: '+919000000001' }],
    ['other', { uid: 'other', phone: '+919000000002' }],
    ['admin', { uid: 'admin', phone: '+919000000003' }],
  ]);
  const server = createApp({ db, verifyToken: async token => users.get(token), adminUids: ['admin'], videoDir })
    .listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(() => { db.close(); rmSync(videoDir, { recursive: true, force: true }); resolve(); })));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = (path, user, method = 'GET', body, type) => fetch(`${origin}/api${path}`, {
    method,
    headers: { ...(user ? { Authorization: `Bearer ${user}` } : {}), ...(type ? { 'Content-Type': type } : {}) },
    body,
  });
  const created = await request('/admin/courses', 'admin', 'POST',
    JSON.stringify({ title: 'Maths', description: 'Practice', price: 14900 }), 'application/json');
  const { id } = await created.json();
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(64, 1)]);
  const folderResponse = await request(`/admin/courses/${id}/folders`, 'admin', 'POST',
    JSON.stringify({kind: 'content', name: 'Video folder'}), 'application/json');
  const folder = await folderResponse.json();
  const testFolderResponse = await request(`/admin/courses/${id}/folders`, 'admin', 'POST',
    JSON.stringify({kind: 'tests', name: 'Test folder'}), 'application/json');
  const testFolder = await testFolderResponse.json();
  const uploadPath = `/admin/courses/${id}/videos?title=Algebra%20Lesson&subject=Maths&chapter=Chapter%204&folderId=${folder.id}`;

  assert.equal((await request(uploadPath, 'buyer', 'POST', mp4, 'video/mp4')).status, 403);
  assert.equal((await request(uploadPath.replace(folder.id, testFolder.id), 'admin', 'POST', mp4, 'video/mp4')).status, 422);
  assert.equal((await request(uploadPath, 'admin', 'POST', mp4, 'application/pdf')).status, 415);
  assert.equal((await request(uploadPath, 'admin', 'POST', Buffer.from('not a video at all'), 'video/mp4')).status, 422);
  const upload = await request(uploadPath, 'admin', 'POST', mp4, 'video/mp4');
  assert.equal(upload.status, 201);
  const { id: videoId } = await upload.json();
  const replacementVideo = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(80, 2)]);
  const replacementPath = `/admin/courses/${id}/videos?${new URLSearchParams({
    title: 'Updated Algebra Lesson', subject: 'Mathematics', chapter: 'Chapter 5', replaceId: videoId,
  })}`;
  const replacement = await request(replacementPath, 'admin', 'POST', replacementVideo, 'video/mp4');
  assert.equal(replacement.status, 201);
  assert.equal((await replacement.json()).id, videoId);

  const material = await (await request(`/courses/${id}`, 'admin')).json();
  assert.deepEqual(material.videos, [{ id: videoId, title: 'Updated Algebra Lesson', subject: 'Mathematics', chapter: 'Chapter 5',
    type: 'video/mp4', size: replacementVideo.length, folderId: folder.id }]);
  assert.equal((await request(`/videos/${videoId}/link`, 'buyer')).status, 403);

  for (const uid of ['buyer', 'other']) db.prepare('INSERT OR IGNORE INTO users (uid, phone) VALUES (?, ?)').run(uid, users.get(uid).phone);
  db.prepare("INSERT INTO orders (id, uid, course, amount, payment, payment_status) VALUES (?, ?, ?, ?, ?, 'approved')").run('order-1', 'buyer', id, 14900, 'pay-1');
  const linked = await request(`/videos/${videoId}/link`, 'buyer');
  assert.equal(linked.status, 200);
  const { url } = await linked.json();
  const file = await fetch(origin + url);
  assert.equal(file.status, 200);
  assert.equal(file.headers.get('content-type'), 'video/mp4');
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), replacementVideo);
  assert.equal((await fetch(`${origin}${url}&download=1`)).status, 403);
  assert.equal((await request(`/admin/published/courses/${id}`, 'admin', 'PUT',
    JSON.stringify({title: 'Video Course', description: 'Secure videos', price: 14900, downloadsEnabled: true}),
    'application/json')).status, 204);
  assert.equal((await request(`/videos/${videoId}/link?download=1`, 'buyer')).status, 403);
  assert.equal((await fetch(origin + url, { headers: { Range: 'bytes=0-3' } })).status, 206);

  assert.equal((await fetch(origin + url.replace(/signature=[^&]+/, 'signature=forged'))).status, 403);
  assert.equal((await fetch(origin + url.replace('uid=buyer', 'uid=other'))).status, 403);
  const expired = new URL(origin + url);
  expired.searchParams.set('expires', '1');
  assert.equal((await fetch(expired)).status, 403);
});
test('Current Affairs publishes completed media, protects viewing and enforces download switches', async t => {
  const db = openDatabase(':memory:');
  const dataDir = mkdtempSync(join(tmpdir(), 'mock-affairs-'));
  const videoDir = join(dataDir, '.private');
  const users = new Map([
    ['admin', {uid: 'admin', phone: '+919000000091'}],
    ['admin2', {uid: 'admin2', phone: '+919000000092'}],
    ['student', {uid: 'student', phone: '+919000000093'}],
  ]);
  const server = createApp({db, videoDir, verifyToken: async token => users.get(token), adminUids: ['admin', 'admin2']})
    .listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(() => {
    db.close(); rmSync(dataDir, {recursive: true, force: true}); resolve();
  })));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = (path, user = 'admin', method = 'GET', body) => fetch(`${origin}/api${path}`, {
    method, headers: {...(user ? {Authorization: `Bearer ${user}`} : {}),
      ...(body === undefined ? {} : {'Content-Type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json'})},
    body: Buffer.isBuffer(body) ? body : body === undefined ? undefined : JSON.stringify(body),
  });
  const pdf = fixturePdf();
  const video = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(64)]);
  const files = {pdf: {size: pdf.length, type: 'application/pdf'}, video: {size: video.length, type: 'video/mp4'}};
  const draftPath = '/admin/current-affairs/uploads';
  const publishPath = '/admin/content/current-affairs';
  assert.equal((await request(draftPath, 'student', 'POST', files)).status, 403);
  for (const invalid of [{}, {pdf: {size: 13 * 1024 * 1024, type: 'application/pdf'}},
    {video: {size: 301 * 1024 * 1024, type: 'video/mp4'}}, {video: {size: 100, type: 'text/html'}}]) {
    assert.equal((await request(draftPath, 'admin', 'POST', invalid)).status, 422);
  }
  const draft = await request(draftPath, 'admin', 'POST', files);
  assert.equal(draft.status, 201);
  const {id} = await draft.json();
  const input = {uploadId: id, title: 'Daily Affairs', publishedAt: '2026-02-28', downloadsEnabled: false};
  assert.equal((await request(publishPath, 'admin2', 'POST', input)).status, 404);
  assert.equal((await request(publishPath, 'admin', 'POST', {...input, publishedAt: '2026-02-30'})).status, 422);
  assert.equal((await request(publishPath, 'admin', 'POST', input)).status, 409);
  assert.deepEqual(await (await request('/content/current-affairs', 'student')).json(), []);
  assert.equal((await request(`${draftPath}/${id}/pdf`, 'admin2', 'PUT', pdf)).status, 404);
  assert.equal((await request(`${draftPath}/${id}/pdf`, 'admin', 'PUT', pdf)).status, 204);
  assert.equal((await request(publishPath, 'admin', 'POST', input)).status, 409);
  assert.equal((await request(`${draftPath}/${id}/video`, 'admin', 'PUT', video)).status, 204);
  assert.equal((await request(publishPath, 'admin', 'POST', input)).status, 201);
  assert.equal((await request(publishPath, 'admin', 'POST', input)).status, 404);
  assert.equal((await request(`/resources/${id}`, null)).status, 401);
  assert.equal((await request(`/resources/${id}/pdf/pages/1`, null)).status, 401);
  const list = await (await request('/content/current-affairs', 'student')).json();
  assert.equal(list[0].publishedAt, '2026-02-28');
  assert.equal(list[0].media.pdf.pages, 1);
  assert.equal(list[0].media.video.size, video.length);
  assert.equal(list[0].downloadsEnabled, false);
  const page = await request(`/resources/${id}/pdf/pages/1`, 'student');
  assert.equal(page.status, 200);
  assert.equal(Buffer.from(await page.arrayBuffer()).subarray(1, 4).toString(), 'PNG');
  assert.equal((await request(`/resources/${id}/pdf/pages/2`, 'student')).status, 404);
  assert.equal((await request(`/resources/${id}/pdf/download`, 'student')).status, 403);
  assert.equal((await request(`/resources/${id}/video/link?download=1`, 'student')).status, 403);
  const {url} = await (await request(`/resources/${id}/video/link`, 'student')).json();
  assert.equal((await fetch(origin + url, {headers: {Range: 'bytes=0-3'}})).status, 206);
  assert.equal((await fetch(origin + url.replace('download=0', 'download=1'))).status, 403);
  const editPath = `/admin/published/resources/${id}`;
  const edit = {title: 'Updated Affairs', publishedAt: '2026-03-01', downloadsEnabled: true};
  assert.equal((await request(editPath, 'admin', 'PUT', edit)).status, 200);
  const replacementPdf = await PDFDocument.create();
  replacementPdf.addPage();
  replacementPdf.addPage();
  const replacementBytes = Buffer.from(await replacementPdf.save());
  const replacementDraft = await request(draftPath, 'admin', 'POST',
    {pdf: {size: replacementBytes.length, type: 'application/pdf'}});
  const replacementId = (await replacementDraft.json()).id;
  assert.equal((await request(`${draftPath}/${replacementId}/pdf`, 'admin', 'PUT', replacementBytes)).status, 204);
  const replacementEdit = await request(editPath, 'admin', 'PUT', {...edit, uploadId: replacementId});
  assert.equal(replacementEdit.status, 200);
  const replacedResource = await (await request(`/resources/${id}`, 'student')).json();
  assert.equal(replacedResource.id, id);
  assert.equal(replacedResource.media.pdf.pages, 2);
  assert.equal(replacedResource.media.video.size, video.length);
  assert.equal((await request(`/resources/${id}/pdf/pages/2`, 'student')).status, 200);
  const resourceDownload = await request(`/resources/${id}/pdf/download`, 'student');
  assert.equal(resourceDownload.status, 200);
  assert.equal(resourceDownload.headers.get('content-type'), 'application/pdf');
  assert.equal((await request(`/resources/${id}/video/link?download=1`, 'student')).status, 403);
  assert.equal((await request(editPath, 'admin', 'PUT', {...edit, downloadsEnabled: false})).status, 200);
  const managed = await (await request('/admin/published')).json();
  assert.equal(managed.resources[0].media.pdf.pages, 2);
  assert.equal(managed.resources[0].title, 'Updated Affairs');
  assert.equal((await request(editPath, 'admin', 'DELETE')).status, 200);
  assert.equal((await request(`/resources/${id}`, 'student')).status, 404);

  const badDraft = await (await request(draftPath, 'admin', 'POST', {video: files.video})).json();
  assert.equal((await request(`${draftPath}/${badDraft.id}/video`, 'admin', 'PUT', Buffer.alloc(video.length))).status, 204);
  assert.equal((await request(publishPath, 'admin', 'POST', {...input, uploadId: badDraft.id})).status, 422);
  db.prepare('UPDATE resource_uploads SET expires=0 WHERE id=?').run(badDraft.id);
  assert.equal((await request(publishPath, 'admin', 'POST', {...input, uploadId: badDraft.id})).status, 410);

  const text = {title: 'Syllabus', summary: 'Existing summary', body: 'Existing content', publishedAt: '2026-01-02'};
  for (const kind of ['syllabus', 'pyqs', 'current-affairs']) {
    const created = await request(`/admin/content/${kind}`, 'admin', 'POST', text);
    assert.equal(created.status, 201);
    const {id: legacyId} = await created.json();
    const patch = kind === 'current-affairs' ? {...edit, downloadsEnabled: false} : {...text, title: 'Updated Syllabus'};
    assert.equal((await request(`/admin/published/resources/${legacyId}`, 'admin', 'PUT', patch)).status,
      kind === 'current-affairs' ? 200 : 204);
    const rows = await (await request(`/content/${kind}`, 'student')).json();
    assert.equal(rows[0].summary, text.summary);
    assert.equal(rows[0].body, text.body);
    if (kind === 'syllabus') {
      assert.equal((await request(`/admin/published/resources/${legacyId}`, 'admin', 'PUT', edit)).status, 200);
      const updated = await (await request(`/resources/${legacyId}`, 'student')).json();
      assert.equal(updated.summary, text.summary);
      assert.equal(updated.body, text.body);
    }
  }

  const pyqDraft = await (await request(draftPath, 'admin', 'POST',
    {pdf: {size: pdf.length, type: 'application/pdf'}})).json();
  assert.equal((await request(`${draftPath}/${pyqDraft.id}/pdf`, 'admin', 'PUT', pdf)).status, 204);
  const pyq = {uploadId: pyqDraft.id, title: 'PYQ PDF', summary: 'Past questions',
    body: 'Review these questions.', publishedAt: '2026-03-02', downloadsEnabled: true};
  const publishedPyq = await request('/admin/content/pyqs', 'admin', 'POST', pyq);
  assert.equal(publishedPyq.status, 201);
  const {id: pyqId} = await publishedPyq.json();
  const pyqResource = (await (await request(`/resources/${pyqId}`, 'student')).json());
  assert.equal(pyqResource.kind, 'pyqs');
  assert.equal(pyqResource.summary, pyq.summary);
  assert.equal(pyqResource.media.pdf.pages, 1);
  assert.equal(pyqResource.downloadsEnabled, true);
  assert.equal((await request(`/resources/${pyqId}/pdf/pages/1`, 'student')).status, 200);
  const pyqDownload = await request(`/resources/${pyqId}/pdf/download`, 'student');
  assert.equal(pyqDownload.status, 200);
  assert.equal(pyqDownload.headers.get('content-type'), 'application/pdf');
  const pyqEdit = await request(`/admin/published/resources/${pyqId}`, 'admin', 'PUT',
    {...pyq, uploadId: undefined, title: 'Updated PYQ PDF', summary: 'Updated summary', downloadsEnabled: false});
  assert.equal(pyqEdit.status, 200);
  const updatedPyq = await (await request(`/resources/${pyqId}`, 'student')).json();
  assert.equal(updatedPyq.title, 'Updated PYQ PDF');
  assert.equal(updatedPyq.summary, 'Updated summary');
  assert.equal(updatedPyq.media.pdf.pages, 1);
  assert.equal(updatedPyq.downloadsEnabled, false);
});

function jsonServer(t, users, options = {}) {
  const db = openDatabase(':memory:');
  const server = createApp({ db, verifyToken: async token => users.get(token), adminUids: ['admin'], ...options }).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(() => { db.close(); resolve(); })));
  const request = async (path, user, method = 'GET', body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
      method,
      headers: { Authorization: `Bearer ${user}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body && JSON.stringify(body),
    });
    return { status: response.status, body: response.status === 204 ? null : await response.json() };
  };
  return { db, server, request };
}

test('users manage a personal timetable that other users cannot see or change', async t => {
  const users = new Map([['asha', { uid: 'asha', phone: '+919000000011' }], ['ravi', { uid: 'ravi', phone: '+919000000012' }]]);
  const { server, request } = jsonServer(t, users);
  await once(server, 'listening');
  const session = { day: 'Tuesday', title: 'Polity Revision', startsAt: '07:30', duration: 60, description: 'Chapter 4' };

  assert.equal((await request('/timetable/mine', 'asha', 'POST', { ...session, startsAt: '25:00' })).status, 422);
  assert.equal((await request('/timetable/mine', 'asha', 'POST', { ...session, day: 'Someday' })).status, 422);
  assert.equal((await request('/timetable/mine', 'asha', 'POST', { ...session, duration: 2 })).status, 422);
  const { status, body: { id } } = await request('/timetable/mine', 'asha', 'POST', session);
  assert.equal(status, 201);
  await request('/timetable/mine', 'asha', 'POST', { ...session, day: 'Monday', title: 'Maths' });

  const mine = (await request('/timetable/mine', 'asha')).body;
  assert.deepEqual(mine.map(item => item.title), ['Maths', 'Polity Revision']);
  assert.deepEqual((await request('/timetable/mine', 'ravi')).body, []);
  assert.equal((await request(`/timetable/mine/${id}`, 'ravi', 'PUT', session)).status, 404);
  assert.equal((await request(`/timetable/mine/${id}`, 'ravi', 'DELETE')).status, 404);

  assert.equal((await request(`/timetable/mine/${id}`, 'asha', 'PUT', { ...session, title: 'Polity Mock Test' })).status, 204);
  assert.equal((await request(`/timetable/mine/${id}`, 'asha', 'DELETE')).status, 204);
  assert.deepEqual((await request('/timetable/mine', 'asha')).body.map(item => item.title), ['Maths']);
});

test('admins view and delete support requests that students cannot manage', async t => {
  const users = new Map([['admin', { uid: 'admin', phone: '+919000000031' }], ['asha', { uid: 'asha', phone: '+919000000032' }]]);
  const { server, request } = jsonServer(t, users);
  await once(server, 'listening');
  assert.equal((await request('/support', 'asha', 'POST', { text: 'Having a glitch' })).status, 204);
  assert.equal((await request('/support', 'asha', 'POST', { text: 'Payment options not available' })).status, 204);
  assert.equal((await request('/admin/support', 'asha')).status, 403);
  const inbox = (await request('/admin/support', 'admin')).body;
  assert.deepEqual(inbox.map(item => item.text), ['Payment options not available', 'Having a glitch']);
  assert.ok(inbox.every(item => Number.isInteger(item.id) && item.phone === users.get('asha').phone));
  assert.equal((await request(`/admin/support/${inbox[0].id}`, 'asha', 'DELETE')).status, 403);
  assert.equal((await request('/admin/support/not-a-ticket', 'admin', 'DELETE')).status, 404);
  assert.equal((await request(`/admin/support/${inbox[0].id}`, 'admin', 'DELETE')).status, 204);
  assert.equal((await request(`/admin/support/${inbox[0].id}`, 'admin', 'DELETE')).status, 404);
  assert.deepEqual((await request('/admin/support', 'admin')).body.map(item => item.text), ['Having a glitch']);
});

test('admins list published content with dates, edit it, and delete it safely', async t => {
  const users = new Map([['admin', { uid: 'admin', phone: '+919000000021' }], ['student', { uid: 'student', phone: '+919000000022' }]]);
  const { db, server, request } = jsonServer(t, users);
  await once(server, 'listening');
  db.prepare(`INSERT INTO resources (id,kind,title,summary,body,created_at,published_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run('legacy-free-test', 'free-tests', 'Legacy Free Test', 'summary', 'body',
    new Date().toISOString(), '2026-01-01');
  const course = { title: 'Reasoning', description: 'Daily practice', price: 50000, downloadsEnabled: true };
  const { body: { id } } = await request('/admin/courses', 'admin', 'POST', course);
  const questions = [{ prompt: '2 + 2?', options: ['3', '4'], answer: 1, section: 'General' }];
  const { body: { id: testId } } = await request(`/admin/courses/${id}/tests`, 'admin', 'POST', { title: 'Mock 1', questions });

  assert.equal((await request('/admin/published', 'student')).status, 403);
  const listed = (await request('/admin/published', 'admin')).body;
  assert.ok(!listed.resources.some(item => item.kind === 'free-tests'));
  assert.equal((await request('/content/free-tests', 'student')).status, 404);
  const resourceText = {title: 'Legacy Free Test', summary: 'summary', body: 'body', publishedAt: '2026-01-01'};
  assert.equal((await request('/admin/content/free-tests', 'admin', 'POST', resourceText)).status, 422);
  assert.equal((await request('/admin/published/resources/legacy-free-test', 'admin', 'PUT', resourceText)).status, 404);
  assert.equal((await request('/admin/published/resources/legacy-free-test', 'admin', 'DELETE')).status, 404);
  assert.ok(db.prepare('SELECT id FROM resources WHERE id=?').get('legacy-free-test'));
  assert.equal(listed.courses[0].title, 'Reasoning');
  assert.equal(listed.courses[0].downloadsEnabled, true);
  assert.ok(!Number.isNaN(Date.parse(listed.courses[0].createdAt)));
  assert.equal(listed.tests[0].courseTitle, 'Reasoning');
  assert.deepEqual(listed.tests[0].questions, questions);

  assert.equal((await request(`/admin/published/courses/${id}`, 'admin', 'PUT', { ...course, price: 50 })).status, 422);
  assert.equal((await request(`/admin/published/courses/${id}`, 'student', 'PUT', course)).status, 403);
  assert.equal((await request(`/admin/published/courses/${id}`, 'admin', 'PUT', { ...course, title: 'Reasoning Pro' })).status, 204);
  assert.equal((await request(`/admin/published/tests/${testId}`, 'admin', 'PUT', { title: 'Mock 1', questions: [] })).status, 422);
  const liveEdit = {title: 'Mock 1', questions, live: true, startsAt: '2099-01-01T10:00',
    expiresAt: '2099-01-01T11:00', attemptsLimit: 3, questionPaperDownload: true};
  assert.equal((await request(`/admin/published/tests/${testId}`, 'admin', 'PUT', liveEdit)).status, 204);
  const liveTest = (await request('/admin/published', 'admin')).body.tests.find(item => item.id === testId);
  assert.equal(liveTest.live, 1);
  assert.equal(liveTest.attemptsLimit, 3);
  assert.ok(Date.parse(liveTest.expiresAt) > Date.parse(liveTest.startsAt));
  assert.equal((await request(`/admin/published/tests/${testId}`, 'admin', 'PUT',
    {...liveEdit, live: false})).status, 204);
  const mockTest = (await request('/admin/published', 'admin')).body.tests.find(item => item.id === testId);
  assert.equal(mockTest.live, 0);
  assert.equal(mockTest.startsAt, '');
  assert.equal(mockTest.attemptsLimit, 0);
  assert.equal(mockTest.questionPaperDownload, 1);
  assert.equal((await request('/admin/published/unknown/x', 'admin', 'DELETE')).status, 404);

  db.prepare(`INSERT INTO attempts (id, uid, course, test, title, score, total, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run('attempt-1', 'student', id, testId, 'Mock 1', 1, 1, new Date().toISOString());
  db.prepare('INSERT INTO exam_sessions (id, uid, test, started_at) VALUES (?, ?, ?, ?)')
    .run('session-1', 'student', testId, new Date().toISOString());
  assert.equal((await request(`/admin/published/tests/${testId}`, 'student', 'DELETE')).status, 403);
  assert.equal((await request(`/admin/published/tests/${testId}`, 'admin', 'DELETE')).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM attempts WHERE test=?').get(testId).n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM exam_sessions WHERE test=?').get(testId).n, 0);
  assert.equal((await request(`/tests/${testId}`, 'student')).status, 404);

  db.prepare(`INSERT INTO orders (id, uid, course, amount, payment, payment_status)
    VALUES (?, ?, ?, ?, ?, ?)`).run('order-1', 'student', id, 50000, 'payment-1', 'approved');
  assert.equal((await request(`/courses/${id}`, 'student')).status, 200);
  assert.equal((await request(`/admin/published/courses/${id}`, 'admin', 'DELETE')).status, 200);
  const after = (await request('/admin/published', 'admin')).body;
  assert.deepEqual([after.courses.length, after.tests.length], [0, 0]);
  assert.ok(db.prepare('SELECT id FROM orders WHERE id=?').get('order-1'));
  assert.equal((await request(`/courses/${id}`, 'student')).status, 404);
  assert.equal((await request(`/courses/${id}/payment`, 'student')).status, 404);
  assert.ok(!(await request('/courses', 'student')).body.some(item => item.id === id));
});

test('full e-book uploads and replacements accept 25 MB but reject larger PDFs', async t => {
  const {server, db} = jsonServer(t, new Map([['admin', {uid: 'admin', phone: '+919000000032'}]]));
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const upload = (path, method, body) => fetch(base + path, {
    method, headers: {Authorization: 'Bearer admin', 'Content-Type': 'application/octet-stream'}, body,
  });
  const query = new URLSearchParams({title: 'Large e-book', description: 'Upload size boundary', price: '9900'});
  const pdf = Buffer.alloc(25 * 1024 * 1024, ' ');
  fixturePdf().copy(pdf);
  const created = await upload(`/admin/ebooks?${query}`, 'POST', pdf);
  assert.equal(created.status, 201);
  const {id} = await created.json();
  assert.equal(db.prepare('SELECT length(pdf) AS size FROM ebooks WHERE id=?').get(id).size, pdf.length);
  const replaced = await upload(`/admin/ebooks/${id}?${query}`, 'PUT', pdf);
  assert.equal(replaced.status, 200);
  assert.deepEqual(await replaced.json(), {pages: 1});
  const oversized = Buffer.concat([pdf, Buffer.from(' ')]);
  assert.equal((await upload(`/admin/ebooks?${query}`, 'POST', oversized)).status, 413);
  assert.equal((await upload(`/admin/ebooks/${id}?${query}`, 'PUT', oversized)).status, 413);
  assert.equal((await upload(`/admin/ebooks/${id}/demo`, 'PUT', pdf)).status, 413);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ebooks').get().count, 1);
  assert.equal(db.prepare('SELECT length(pdf) AS size FROM ebooks WHERE id=?').get(id).size, pdf.length);
});

test('standalone e-books are paid online only and downloads are protected multi-page PDFs', async t => {
  const db = openDatabase(':memory:');
  const users = new Map([
    ['buyer', { uid: 'buyer', phone: '+919000000031' }],
    ['admin', { uid: 'admin', phone: '+919000000032' }],
  ]);
  const server = createApp({ db, verifyToken: async token => users.get(token), adminUids: ['admin'] }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(() => { db.close(); resolve(); })));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const request = (path, user, method = 'GET', body, headers = {}) => fetch(base + path, {
    method,
    headers: {
      ...(user ? { Authorization: ['Bearer', user].join(' ') } : {}),
      ...(Buffer.isBuffer(body) ? { 'Content-Type': 'application/octet-stream' } :
        body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...headers,
    },
    body: Buffer.isBuffer(body) ? body : body === undefined ? undefined : JSON.stringify(body),
  });
  const query = new URLSearchParams({ title: 'Complete Guide', description: 'Protected revision book', price: '9900' });
  const upload = await request(`/admin/ebooks?${query}`, 'admin', 'POST', fixturePdf());
  assert.equal(upload.status, 201);
  const { id } = await upload.json();
  assert.equal((await (await request('/ebooks')).json())[0].id, id);
  assert.equal((await request(`/ebooks/${id}/pages/1`, 'buyer')).status, 403);
  assert.equal((await request(`/ebooks/${id}/payment`, 'buyer', 'POST', { reference: 'UPI123456789' })).status, 410);
  assert.equal((await (await request(`/ebooks/${id}/payment`, 'buyer')).json()).onlinePayment, false);
  // Orders submitted before e-books became Razorpay-only can still be reviewed by an admin.
  const orderId = 'legacy-manual-order';
  db.prepare(`INSERT INTO ebook_orders (id, uid, ebook, amount, transaction_ref, submitted_at)
    VALUES (?, 'buyer', ?, 9900, 'UPI123456789', ?)`).run(orderId, id, new Date().toISOString());
  const payments = await (await request('/admin/payments', 'admin')).json();
  assert.equal(payments.find(item => item.id === orderId).type, 'ebook');
  assert.equal((await request(`/admin/payments/${orderId}/approve`, 'admin', 'POST', {})).status, 410);
  assert.equal((await request(`/ebooks/${id}/pages/1`, 'buyer')).status, 403);
  assert.equal((await request(`/ebooks/${id}/download`, 'buyer')).status, 403);
  const updated = {title: 'Complete Guide Updated', description: 'Updated revision book', price: 10900};
  assert.equal((await request(`/admin/ebooks/${id}`, 'buyer', 'PUT', updated)).status, 403);
  assert.equal((await request(`/admin/ebooks/${id}`, 'admin', 'PUT', updated)).status, 200);
  const metadata = (await (await request('/admin/ebooks', 'admin')).json())[0];
  assert.deepEqual([metadata.title, metadata.description, metadata.price, metadata.pages],
    [updated.title, updated.description, updated.price, 1]);
  const replacementPdf = await PDFDocument.create();
  replacementPdf.addPage();
  replacementPdf.addPage();
  const replacementQuery = new URLSearchParams({...updated, price: '10900'});
  const replaced = await request(`/admin/ebooks/${id}?${replacementQuery}`, 'admin', 'PUT',
    Buffer.from(await replacementPdf.save()));
  assert.equal(replaced.status, 200);
  assert.deepEqual(await replaced.json(), {pages: 2});
  assert.equal((await request(`/ebooks/${id}/pages/2`, 'buyer')).status, 403);
  db.prepare("UPDATE ebook_orders SET payment_status='approved', payment='razorpay:pay-ebook' WHERE id=?")
    .run(orderId);
  const [download, ...pages] = await Promise.all([
    request(`/ebooks/${id}/download`, 'buyer'),
    ...Array.from({length: 7}, (_, index) => request(`/ebooks/${id}/pages/${index % 2 + 1}`, 'buyer')),
  ]);
  assert.deepEqual(pages.map(response => response.status), Array(7).fill(200));
  assert.equal(download.status, 200);
  assert.match(download.headers.get('content-type'), /application\/pdf/);
  const buyerPdf = Buffer.from(await download.arrayBuffer());
  assert.equal(await pageCount(buyerPdf), 2);
  const adminDownload = await request(`/ebooks/${id}/download`, 'admin');
  assert.equal(adminDownload.status, 200);
  assert.notDeepEqual(Buffer.from(await adminDownload.arrayBuffer()), buyerPdf);
  db.prepare("UPDATE ebook_orders SET payment_status='pending', payment='' WHERE id=?").run(orderId);
  assert.equal((await request(`/ebooks/${id}/download`, 'buyer')).status, 403);
  assert.equal((await request(`/admin/payments/${orderId}/reject`, 'admin', 'POST',
    {note: 'Transaction could not be verified'})).status, 410);
  assert.equal((await request(`/ebooks/${id}/pages/1`, 'buyer')).status, 403);
  const removed = await request(`/admin/ebooks/${id}`, 'admin', 'DELETE');
  assert.deepEqual(await removed.json(), {deleted: false, archived: true});
  assert.equal((await (await request('/ebooks')).json()).some(book => book.id === id), false);
  assert.equal((await request(`/ebooks/${id}/pages/1`, 'buyer')).status, 404);
  assert.equal((await request(`/ebooks/${id}/payment`, 'buyer')).status, 404);
  assert.ok((await (await request('/admin/payments', 'admin')).json()).some(order => order.id === orderId));
});

test('e-book demos are separate public page images managed only by admins', async t => {
  const db = openDatabase(':memory:');
  const users = new Map([
    ['buyer', { uid: 'buyer', phone: '+919000000041' }],
    ['admin', { uid: 'admin', phone: '+919000000042' }],
  ]);
  const server = createApp({ db, verifyToken: async token => users.get(token), adminUids: ['admin'] })
    .listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(() => { db.close(); resolve(); })));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const request = (path, user, method = 'GET', body) => fetch(base + path, {
    method,
    headers: {
      ...(user ? { Authorization: `Bearer ${user}` } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/octet-stream' }),
    },
    body,
  });
  const fullPdf = fixturePdf();
  const demoDocument = await PDFDocument.create();
  demoDocument.addPage().drawText('Public demo sample - page one');
  demoDocument.addPage().drawText('Public demo sample - page two');
  const demoPdf = Buffer.from(await demoDocument.save());
  const query = new URLSearchParams({ title: 'Preview Guide', description: 'Full paid book', price: '9900' });
  const { id } = await (await request(`/admin/ebooks?${query}`, 'admin', 'POST', fullPdf)).json();
  const path = `/ebooks/${id}/demo`;
  const adminPath = `/admin/ebooks/${id}/demo`;
  assert.equal((await request(path)).status, 404);
  assert.equal((await (await request('/ebooks')).json())[0].demoPages, 0);
  assert.equal((await request(adminPath, undefined, 'PUT', demoPdf)).status, 401);
  assert.equal((await request(adminPath, 'buyer', 'PUT', demoPdf)).status, 403);
  assert.equal((await request('/admin/ebooks/missing/demo', 'admin', 'PUT', demoPdf)).status, 404);
  const upload = await request(adminPath, 'admin', 'PUT', demoPdf);
  assert.equal(upload.status, 200);
  assert.deepEqual(await upload.json(), { pages: 2 });
  assert.deepEqual(await (await request(path)).json(), { id, title: 'Preview Guide', pages: 2 });
  const listed = (await (await request('/ebooks')).json())[0];
  assert.equal(listed.demoPages, 2);
  assert.equal(listed.pages, 1);
  assert.equal('pdf' in listed || 'demo_pdf' in listed, false);
  const page = await request(`${path}/pages/1`);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('content-type'), 'image/png');
  const png = Buffer.from(await page.arrayBuffer());
  assert.deepEqual(png, await renderDemoPage(demoPdf, 1));
  assert.notDeepEqual(png, await renderDemoPage(fullPdf, 1));
  assert.equal((await request(`${path}/pages/2`)).status, 200);
  for (const invalid of ['0', '3', '1.5', 'not-a-page']) {
    assert.equal((await request(`${path}/pages/${invalid}`)).status, 404);
  }
  assert.equal((await request(`/ebooks/${id}/pages/1`)).status, 401);
  assert.equal((await request(`/ebooks/${id}/pages/1`, 'buyer')).status, 403);
  assert.equal((await request(`/ebooks/${id}/download`, 'buyer')).status, 403);
  await assert.doesNotReject(renderPage(fullPdf, 1, ''));
  assert.equal((await request(adminPath, 'admin', 'PUT', Buffer.from('not a PDF'))).status, 422);
  assert.equal((await (await request(path)).json()).pages, 2);
  assert.equal((await request(adminPath, 'admin', 'PUT', fullPdf)).status, 200);
  assert.equal((await (await request(path)).json()).pages, 1);
  assert.equal((await request(`${path}/pages/2`)).status, 404);
  assert.equal((await request(adminPath, 'buyer', 'DELETE')).status, 403);
  assert.equal((await request(adminPath, 'admin', 'DELETE')).status, 204);
  assert.equal((await request(path)).status, 404);
  assert.equal((await request(`${path}/pages/1`)).status, 404);
  assert.equal((await (await request('/ebooks')).json())[0].demoPages, 0);
  assert.deepEqual(Buffer.from(db.prepare('SELECT pdf FROM ebooks WHERE id=?').get(id).pdf), fullPdf);
});

test('live test schedule is stored and returned in a stable IST-derived instant', async t => {
  const users = new Map([['admin', { uid: 'admin', phone: '+919000000041' }]]);
  const { server, request, db } = jsonServer(t, users);
  await once(server, 'listening');
  const { body: { id } } = await request('/admin/courses', 'admin', 'POST', {
    title: 'IST Mission', description: 'Timing check', price: 10000,
  });
  const response = await request(`/admin/courses/${id}/tests`, 'admin', 'POST', {
    title: 'IST Live Test',
    questions: [{prompt: 'One?', options: ['A', 'B'], answer: 0, section: 'General'}],
    live: true,
    startsAt: '2026-11-24T09:00',
    expiresAt: '2026-11-25T21:00',
    durationMinutes: 60,
    attemptsLimit: 2,
    marksPerQuestion: 1,
    negativeMark: 0.25,
  });
  assert.equal(response.status, 201);
  const row = db.prepare('SELECT starts_at, expires_at FROM tests WHERE id=?').get(response.body.id);
  assert.equal(row.starts_at, '2026-11-24T03:30:00.000Z');
  assert.equal(row.expires_at, '2026-11-25T15:30:00.000Z');
});

test('upcoming free tests show the admin-scheduled IST time to students', async t => {
  const users = new Map([
    ['student', {uid: 'student', phone: '+919000000043'}],
    ['admin', {uid: 'admin', phone: '+919000000044'}],
  ]);
  const {server, request, db} = jsonServer(t, users);
  await once(server, 'listening');
  for (const [startsAt, expectedInstant, expectedMessage] of [
    ['2099-12-11T08:00:00', '2099-12-11T02:30:00.000Z', '11/12/2099, 8:00:00 am'],
    ['2099-12-11T00:15:00', '2099-12-10T18:45:00.000Z', '11/12/2099, 12:15:00 am'],
  ]) {
    const created = await request('/admin/free-tests', 'admin', 'POST', {
      title: 'Scheduled free test', questions, live: true, startsAt,
      expiresAt: '2099-12-12T08:00:00', durationMinutes: 60, attemptsLimit: 2,
    });
    assert.equal(created.status, 201);
    const id = created.body.id;
    assert.equal(db.prepare('SELECT starts_at FROM tests WHERE id=?').get(id).starts_at, expectedInstant);
    const locked = await request(`/tests/${id}`, 'student');
    assert.equal(locked.status, 423);
    assert.equal(locked.body.error, `This live test opens on ${expectedMessage}.`);
    assert.equal((await request(`/tests/${id}/start`, 'student', 'POST')).status, 423);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM exam_sessions WHERE test=?').get(id).count, 0);
  }
});

test('upcoming course tests show the admin-scheduled IST time to enrolled students', async t => {
  const users = new Map([
    ['student', {uid: 'student', phone: '+919000000045'}],
    ['admin', {uid: 'admin', phone: '+919000000046'}],
  ]);
  const {server, request, db} = jsonServer(t, users);
  await once(server, 'listening');
  const course = await request('/admin/courses', 'admin', 'POST',
    {title: 'Mock test course', description: 'Timing check', price: 10000});
  assert.equal(course.status, 201);
  const courseId = course.body.id;
  for (const [startsAt, expectedInstant, expectedMessage] of [
    ['2099-12-11T18:00:00', '2099-12-11T12:30:00.000Z', '11/12/2099, 6:00:00 pm'],
    ['2099-12-11T00:15:00', '2099-12-10T18:45:00.000Z', '11/12/2099, 12:15:00 am'],
  ]) {
    const created = await request(`/admin/courses/${courseId}/tests`, 'admin', 'POST', {
      title: 'Scheduled mock test', questions, live: true, startsAt,
      expiresAt: '2099-12-12T20:00:00', durationMinutes: 60, attemptsLimit: 2,
    });
    assert.equal(created.status, 201);
    const id = created.body.id;
    assert.equal(db.prepare('SELECT starts_at FROM tests WHERE id=?').get(id).starts_at, expectedInstant);
    if (startsAt.endsWith('18:00:00')) {
      assert.equal((await request(`/tests/${id}`, 'student')).status, 403);
      db.prepare(`INSERT INTO orders (id,uid,course,amount,payment,payment_status)
        VALUES (?, ?, ?, ?, ?, 'approved')`).run('order-mock', 'student', courseId, 10000, 'manual:order-mock');
    }
    const locked = await request(`/tests/${id}`, 'student');
    assert.equal(locked.status, 423);
    assert.equal(locked.body.error, `This live test opens on ${expectedMessage}.`);
    assert.equal((await request(`/tests/${id}/start`, 'student', 'POST')).status, 423);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM exam_sessions WHERE test=?').get(id).count, 0);
    db.prepare('UPDATE tests SET starts_at=? WHERE id=?').run('2020-01-01T00:00:00.000Z', id);
    assert.equal((await request(`/tests/${id}`, 'student')).status, 200);
    assert.equal((await request(`/tests/${id}/start`, 'student', 'POST')).status, 201);
  }
});

test('practice tests allow repeated attempts without a live attempt limit', async t => {
  const users = new Map([
    ['buyer', { uid: 'buyer', phone: '+919000000051' }],
    ['admin', { uid: 'admin', phone: '+919000000052' }],
  ]);
  const { server, request, db } = jsonServer(t, users);
  await once(server, 'listening');
  const { body: { id: courseId } } = await request('/admin/courses', 'admin', 'POST',
    {title: 'Unlimited Practice', description: 'Practice', price: 10000});
  const { body: { id: testId } } = await request(`/admin/courses/${courseId}/tests`, 'admin', 'POST',
    {title: 'Practice', questions: [{prompt: 'A?', options: ['Yes', 'No'], answer: 0, section: 'General'}],
      live: false, durationMinutes: 30, attemptsLimit: 0, marksPerQuestion: 1, negativeMark: 0});
  db.prepare('INSERT OR IGNORE INTO users (uid, phone) VALUES (?, ?)').run('buyer', users.get('buyer').phone);
  db.prepare('INSERT INTO orders (id, uid, course, amount, payment, payment_status) VALUES (?, ?, ?, ?, ?, ?)')
    .run('order-unlimited', 'buyer', courseId, 10000, 'manual:order-unlimited', 'approved');
  for (let attempt = 0; attempt < 3; attempt++) {
    assert.equal((await request(`/tests/${testId}/start`, 'buyer', 'POST')).status, 201);
    assert.equal((await request(`/tests/${testId}/submit`, 'buyer', 'POST', {answers: [0]})).status, 200);
  }
  const test = (await request(`/tests/${testId}`, 'buyer')).body;
  assert.equal(test.attemptsLimit, 0);
  assert.equal(test.limited, false);
});

test('only the two Super Admin usernames receive admin access', async t => {
  const db = openDatabase(':memory:');
  const users = new Map([
    ['admin-login', {uid: 'admin-uid', phone: '', username: 'admin'}],
    ['khilraj-login', {uid: 'khilraj-uid', phone: '', username: 'khilraj'}],
    ['ordinary-login', {uid: 'ordinary-uid', phone: '+919131463747', username: 'ordinary'}],
  ]);
  const server = createApp({db, verifyToken: async token => users.get(token)}).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(() => { db.close(); resolve(); })));
  for (const token of ['admin-login', 'khilraj-login']) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/me`, {
      headers: {Authorization: ['Bearer', token].join(' ')},
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).admin, true);
  }
  const ordinary = await fetch(`http://127.0.0.1:${server.address().port}/api/me`, {
    headers: {Authorization: ['Bearer', 'ordinary-login'].join(' ')},
  });
  assert.equal(ordinary.status, 200);
  assert.equal((await ordinary.json()).admin, false);
});

test('profile stores and returns multiple validated target exams', async t => {
  const users = new Map([['student', {uid: 'student', phone: '+919000000081'}]]);
  const {server, request} = jsonServer(t, users);
  await once(server, 'listening');
  const selected = ['CCE', 'TET 1', 'PSI - Constable'];
  const saved = await request('/me', 'student', 'PUT', {name: 'Asha', examPreferences: selected});
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.examPreferences, selected);
  assert.deepEqual((await request('/me', 'student')).body.examPreferences, selected);
  assert.equal((await request('/me', 'student', 'PUT', {examPreferences: ['Invalid Exam']})).status, 422);
});

test('accounts must have first name, last name, mobile and email before using the app', async t => {
  const users = new Map([['solanki', { uid: 'solanki', phone: '', username: 'solanki' }]]);
  const { server, request } = jsonServer(t, users, { requireProfile: true });
  await once(server, 'listening');

  const me = await request('/me', 'solanki');
  assert.equal(me.status, 200);
  assert.equal(me.body.profileComplete, false);
  assert.deepEqual(me.body.missingFields, ['firstName', 'lastName', 'mobile', 'email']);
  const blocked = await request('/my-courses', 'solanki');
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.code, 'profile-incomplete');

  const partial = await request('/me', 'solanki', 'PUT', { firstName: 'Asha', lastName: 'Solanki', mobile: '9000000042' });
  assert.equal(partial.status, 422);
  assert.deepEqual(partial.body.missing, ['email']);

  const saved = await request('/me', 'solanki', 'PUT', {
    firstName: 'Asha', lastName: 'Solanki', mobile: '9000000042', email: 'asha@example.com',
    examPreferences: ['CCE'],
  });
  assert.equal(saved.status, 200);
  assert.equal((await request('/me', 'solanki')).body.profileComplete, true);
  assert.equal((await request('/my-courses', 'solanki')).status, 200);
});

test('live leaderboard shows full names, ranks first attempts, and is locked until expiry', async t => {
  const db = openDatabase(':memory:');
  const users = new Map([
    ['one', {uid: 'one', phone: '+919000000061'}],
    ['two', {uid: 'two', phone: '+919000000062'}],
  ]);
  const server = createApp({db, verifyToken: async token => users.get(token)}).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(() => {db.close(); resolve();})));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  db.prepare('INSERT INTO users (uid,phone,name) VALUES (?,?,?)').run('one', users.get('one').phone, 'Aarav Sharma');
  db.prepare('INSERT INTO users (uid,phone,name) VALUES (?,?,?)').run('two', users.get('two').phone, 'Bhavin Patel');
  db.prepare('INSERT INTO courses (id,title,description,price) VALUES (?,?,?,?)').run('c', 'Live', 'Live', 100);
  db.prepare(`INSERT INTO tests (id,course,title,questions,live,starts_at,expires_at,duration_minutes)
    VALUES (?,?,?,?,?,?,?,?)`).run('t', 'c', 'Final Live', JSON.stringify([{prompt:'A?', options:['A','B'], answer:0}]),
  1, '2026-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z', 60);
  db.prepare("INSERT INTO orders (id,uid,course,amount,payment,payment_status) VALUES (?,?,?,?,?,'approved')").run('o1', 'one', 'c', 100, 'paid-one');
  db.prepare("INSERT INTO orders (id,uid,course,amount,payment,payment_status) VALUES (?,?,?,?,?,'approved')").run('o2', 'two', 'c', 100, 'paid-two');
  for (const [id, uid, score, elapsed, created] of [
    ['a1', 'one', 4, 60, '2026-01-02T00:00:00.000Z'],
    ['a2', 'two', 2, 40, '2026-01-02T00:00:00.000Z'],
    ['a3', 'two', 5, 20, '2026-01-02T01:00:00.000Z'],
    ['a4', 'one', 6, 10, '2026-01-04T00:00:00.000Z'],
  ]) db.prepare(`INSERT INTO attempts (id,uid,course,test,title,score,total,created_at,max_marks,elapsed_seconds)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(id, uid, 'c', 't', 'Final Live', score, 1, created, 6, elapsed);
  let response = await fetch(`${base}/tests/t/leaderboard`, {headers:{Authorization:'Bearer one'}});
  assert.equal(response.status, 423);
  db.prepare('UPDATE tests SET expires_at=? WHERE id=?').run('2026-01-03T00:00:00.000Z', 't');
  response = await fetch(`${base}/tests/t/leaderboard`, {headers:{Authorization:'Bearer one'}});
  assert.equal(response.status, 200);
  const board = await response.json();
  assert.equal(board.rows[0].rank, 1);
  assert.equal(board.rows[0].name, 'Aarav Sharma');
  assert.equal(board.rows[0].isCurrentUser, true);
  assert.equal(board.rows[1].name, 'Bhavin Patel');
  assert.equal(board.rows[1].isCurrentUser, false);
  assert.equal(board.rows[1].score, 2);
  assert.equal(board.rows[1].attempts, 2);
  assert.equal(JSON.stringify(board).includes('+919000000062'), false);
  const otherBoard = await (await fetch(`${base}/tests/t/leaderboard`, {headers:{Authorization:'Bearer two'}})).json();
  assert.equal(otherBoard.rows[0].name, 'Aarav Sharma');
  assert.equal(otherBoard.rows[0].isCurrentUser, false);
  assert.equal(otherBoard.mine.name, 'Bhavin Patel');
  const details = await (await fetch(`${base}/courses/c`, {headers:{Authorization:'Bearer two'}})).json();
  assert.deepEqual(details.tests[0].firstAttempt, {score: 2, maxMarks: 6});
  const progress = await (await fetch(`${base}/progress`, {headers:{Authorization:'Bearer two'}})).json();
  assert.equal(progress.attempts.length, 2);
  db.prepare('INSERT INTO courses (id,title,description,price) VALUES (?,?,?,?)')
    .run('public-current-affairs', 'Current Affairs', '', 0);
  db.prepare(`INSERT INTO resources (id,kind,title,summary,body,created_at,published_at)
    VALUES (?,?,?,?,?,?,?)`).run('resource', 'current-affairs', 'Daily Test', '', '', '2026-01-01', '2026-01-01');
  db.prepare(`INSERT INTO tests (id,course,title,questions,resource_id) VALUES (?,?,?,?,?)`)
    .run('resource-test', 'public-current-affairs', 'Daily Test', '[]', 'resource');
  db.prepare(`INSERT INTO attempts (id,uid,course,test,title,score,total,created_at,max_marks)
    VALUES (?,?,?,?,?,?,?,?,?)`).run('resource-attempt', 'two', 'public-current-affairs', 'resource-test',
    'Daily Test', 0, 1, '2026-01-01T00:00:00.000Z', 1);
  const resources = await (await fetch(`${base}/content/current-affairs`, {headers:{Authorization:'Bearer two'}})).json();
  assert.deepEqual(resources[0].test.firstAttempt, {score: 0, maxMarks: 1});
});

test('mock and live question paper switches require a completed attempt and preserve access controls', async t => {
  const db = openDatabase(':memory:');
  const users = new Map([['student', {uid: 'student', phone: '+919000000071'}],
    ['admin', {uid: 'admin', phone: '+919000000072'}],
    ['other', {uid: 'other', phone: '+919000000073'}]]);
  const server = createApp({db, verifyToken: async token => users.get(token), adminUids: ['admin']})
    .listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(() => {db.close(); resolve();})));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const request = (path, user, method = 'GET', body) => fetch(base + path, {
    method,
    headers: {Authorization: ['Bearer', user].join(' '), ...(body === undefined ? {} : {'Content-Type':'application/json'})},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  db.prepare('INSERT OR IGNORE INTO users (uid,phone) VALUES (?,?)').run('student', users.get('student').phone);
  const createdCourse = await request('/admin/courses', 'admin', 'POST',
    {title: 'Live Download', description: 'Test', price: 10000});
  const {id: courseId} = await createdCourse.json();
  db.prepare("INSERT INTO orders (id,uid,course,amount,payment,payment_status) VALUES (?,?,?,?,?,'approved')")
    .run('download-order', 'student', courseId, 10000, 'paid');
  const question = [{prompt: 'Capital of India?', options: ['Delhi', 'Mumbai'], answer: 0, section: 'General'}];
  for (const live of [false, true]) {
    const input = {title: live ? 'Live Final' : 'Manual Mock', questions: question, live, startsAt: '2026-01-01T09:00',
      expiresAt: '2099-01-01T09:00', durationMinutes: 30, attemptsLimit: 3,
      marksPerQuestion: 1, negativeMark: 0, questionPaperDownload: true};
    assert.equal((await request(`/admin/courses/${courseId}/tests`, 'student', 'POST', input)).status, 403);
    assert.equal((await request(`/admin/courses/${courseId}/tests`, 'admin', 'POST',
      {...input, questionPaperDownload: 'true'})).status, 422);
    const createdTest = await request(`/admin/courses/${courseId}/tests`, 'admin', 'POST', input);
    assert.equal(createdTest.status, 201);
    const {id: testId} = await createdTest.json();
    const path = `/tests/${testId}`;
    assert.equal((await request(`${path}/question-paper.pdf`, 'student')).status, 403);
    assert.equal((await request(`${path}/question-paper.pdf`, 'other')).status, 403);
    assert.equal((await request(`${path}/question-paper.pdf?preview=info`, 'student')).status, 403);
    const visible = await (await request(path, 'student')).json();
    assert.equal(visible.questionPaperDownload, true);
    assert.equal(visible.questions[0].answer, undefined);
    assert.equal((await request(`${path}/start`, 'student', 'POST')).status, 201);
    const result = await request(`${path}/submit`, 'student', 'POST', {answers:[0]});
    assert.equal(result.status, 200);
    assert.equal((await result.json()).questionPaperDownload, true);
    const before = db.prepare('SELECT COUNT(*) AS count FROM attempts WHERE uid=? AND test=?').get('student', testId).count;
    const paper = await request(`${path}/question-paper.pdf`, 'student');
    assert.equal(paper.status, 200);
    assert.equal(paper.headers.get('content-type'), 'application/pdf');
    assert.equal(Buffer.from(await paper.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
    const preview = await request(`${path}/question-paper.pdf?preview=info`, 'student');
    assert.ok((await preview.json()).pages >= 1);
    const image = await request(`${path}/question-paper.pdf?preview=page&page=1`, 'student');
    assert.equal(image.headers.get('content-type'), 'image/png');
    assert.equal((await sharp(Buffer.from(await image.arrayBuffer())).metadata()).format, 'png');
    assert.equal((await request(`${path}/question-paper.pdf?preview=page&page=1`, 'other')).status, 403);
    const after = db.prepare('SELECT COUNT(*) AS count FROM attempts WHERE uid=? AND test=?').get('student', testId).count;
    assert.equal(after, before);
    const edit = {title: input.title, questions: question, questionPaperDownload: false};
    assert.equal((await request(`/admin/published/tests/${testId}`, 'admin', 'PUT', edit)).status, 204);
    assert.equal((await request(`${path}/question-paper.pdf`, 'student')).status, 403);
    assert.equal((await request(`${path}/question-paper.pdf?preview=info`, 'student')).status, 403);
    assert.equal((await request(`${path}/question-paper.pdf?preview=page&page=1`, 'student')).status, 403);
    assert.equal((await request(`/admin/published/tests/${testId}`, 'admin', 'PUT',
      {...edit, questionPaperDownload: true})).status, 204);
    assert.equal((await request(`${path}/question-paper.pdf`, 'student')).status, 200);
  }
});