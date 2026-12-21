import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {expect, test} from '@playwright/test';
import {signIn} from './helpers.js';

const admin = {Authorization: 'Bearer dummy:+919999999999'};
const databasePath = join(process.cwd(), process.env.PLAYWRIGHT_DATA_DIR || './data/playwright-admin-audit-tests',
  'mock-master.sqlite');

function seedPaymentRequests({suffix, courseIds, activeCourseId, ebookId, count}) {
  const db = new DatabaseSync(databasePath);
  db.exec('PRAGMA busy_timeout=5000');
  const insertUser = db.prepare('INSERT INTO users (uid, phone, name) VALUES (?, ?, ?)');
  const insertOrder = db.prepare(`INSERT INTO orders (id, uid, course, amount, original_amount, payment_status,
    transaction_ref, payment_note, review_note, submitted_at, payment, reviewed_at, reviewed_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?)`);
  const addUser = (uid, index, name) =>
    insertUser.run(uid, `+9198${String(index).padStart(8, '0')}`, name);
  const addOrder = ({id, uid, course, index, status = 'pending'}) => {
    const now = new Date(Date.now() + index).toISOString();
    addUser(uid, index + 1, `Demo Student ${String(index + 1).padStart(3, '0')}`);
    insertOrder.run(id, uid, course, 10000, 10000, status, `DEMO-${suffix}-${index}`,
      status === 'rejected' ? 'Unverified test reference' : '',
      now, status === 'approved' ? `manual:${id}` : null,
      status === 'approved' ? now : '', status === 'approved' ? 'admin' : '');
  };
  try {
    db.exec('BEGIN IMMEDIATE');
    for (let index = 0; index < count; index++) {
      addOrder({id: `payment-${suffix}-${index}`, uid: `payment-student-${suffix}-${index}`,
        course: activeCourseId, index, status: index < 3 ? 'approved' : index === 3 ? 'rejected' : 'pending'});
    }
    for (let index = 0; index < courseIds.length; index++) {
      addOrder({id: `archived-payment-${suffix}-${index}`, uid: `archived-student-${suffix}-${index}`,
        course: courseIds[index], index: count + index});
    }
    const ebookUid = `archived-ebook-student-${suffix}`;
    insertUser.run(ebookUid, `+9199${String(count + courseIds.length + 1).padStart(8, '0')}`, 'Archived E-book Student');
    db.prepare(`INSERT INTO ebooks (id, title, description, price, pages, pdf, created_at)
      VALUES (?, 'Testing', 'Archived test e-book', 10000, 1, ?, ?)`)
      .run(ebookId, Buffer.from('local test PDF data'), new Date().toISOString());
    db.prepare(`INSERT INTO ebook_orders (id, uid, ebook, amount, transaction_ref, payment_note, payment,
      payment_status, review_note, submitted_at) VALUES (?, ?, ?, 10000, ?, '', '', 'pending', '', ?)`)
      .run(`archived-ebook-payment-${suffix}`, ebookUid, ebookId, `EBOOK-${suffix}`, new Date().toISOString());
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  } finally {
    db.close();
  }
}

function cleanupPaymentRequests({suffix, courseIds, ebookId}) {
  const db = new DatabaseSync(databasePath);
  try {
    db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
    for (const id of courseIds) {
      db.prepare('DELETE FROM orders WHERE course=?').run(id);
      db.prepare('DELETE FROM courses WHERE id=?').run(id);
    }
    db.prepare('DELETE FROM ebook_orders WHERE ebook=?').run(ebookId);
    db.prepare('DELETE FROM ebooks WHERE id=?').run(ebookId);
    db.prepare('DELETE FROM users WHERE uid LIKE ?').run(`%${suffix}%`);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  } finally {
    db.close();
  }
}

test('course payments hide archived catalog entries and paginate large request groups', async ({page, request}) => {
  test.setTimeout(120_000);
  const suffix = Date.now(), title = `Pagination Course ${suffix}`, ebookId = `archived-ebook-${suffix}`;
  const createCourse = async courseTitle => {
    const response = await request.post('/api/admin/courses', {headers: admin, data: {
      title: courseTitle, description: 'Local payment pagination fixture', price: 10000,
    }});
    expect(response.status()).toBe(201);
    return (await response.json()).id;
  };
  const activeCourseId = await createCourse(title);
  const obsoleteCourses = [];
  try {
    for (const obsoleteTitle of ['Prelims', 'Test', 'Testing', 'Demo Test']) {
      obsoleteCourses.push({id: await createCourse(`${obsoleteTitle} ${suffix}`), title: obsoleteTitle});
    }
    seedPaymentRequests({suffix, courseIds: obsoleteCourses.map(item => item.id),
      activeCourseId, ebookId, count: 400});
    for (const item of obsoleteCourses) {
      expect((await request.delete(`/api/admin/published/courses/${item.id}`, {headers: admin})).status()).toBe(200);
    }
    const archivedEbook = await request.delete(`/api/admin/ebooks/${ebookId}`, {headers: admin});
    expect(archivedEbook.status()).toBe(200);
    expect((await archivedEbook.json()).archived).toBe(true);

    const payments = await (await request.get('/api/admin/payments', {headers: admin})).json();
    expect(payments.filter(row => row.courseId === activeCourseId)).toHaveLength(400);
    for (const item of obsoleteCourses) {
      expect(Boolean(payments.find(row => row.courseId === item.id)?.archived)).toBe(true);
    }
    expect(Boolean(payments.find(row => row.ebookId === ebookId)?.archived)).toBe(true);
    const db = new DatabaseSync(databasePath);
    try {
      expect(db.prepare('SELECT COUNT(*) AS count FROM orders WHERE course=?').get(obsoleteCourses[0].id).count).toBe(1);
      expect(db.prepare('SELECT archived FROM ebooks WHERE id=?').get(ebookId).archived).toBe(1);
      expect(db.prepare('SELECT COUNT(*) AS count FROM ebook_orders WHERE ebook=?').get(ebookId).count).toBe(1);
    } finally {
      db.close();
    }

    await signIn(page, '99999 99999');
    await page.goto('/#admin');
    await page.getByRole('button', {name: /Course Payments/}).click();
    const group = page.locator('.admin-payment-group').filter({hasText: title});
    await expect(group).toBeVisible();
    for (const item of obsoleteCourses) {
      await expect(page.locator('.admin-payment-group').filter({hasText: item.title})).toHaveCount(0);
    }
    await expect(page.locator('.admin-payment-group').filter({hasText: 'Testing'})).toHaveCount(0);
    await group.locator(':scope > summary').click();
    await expect(group.locator('.payment-request')).toHaveCount(10);
    await expect(group.locator('.admin-payment-page-info')).toHaveText('Page 1 of 40 · 400 requests');
    await group.getByRole('button', {name: 'Next page'}).click();
    await expect(group.locator('.admin-payment-page-info')).toHaveText('Page 2 of 40 · 400 requests');

    await group.locator('.admin-payment-group-search').fill(`DEMO-${suffix}-399`);
    await expect(group.locator('.payment-request')).toHaveCount(1);
    await expect(group.locator('.admin-payment-page-info')).toHaveText('Page 1 of 1 · 1 request');
    await group.locator('.admin-payment-group-search').fill('');
    await group.locator('.admin-payment-group-status').selectOption('approved');
    await expect(group.locator('.payment-request')).toHaveCount(3);
    await expect(group.locator('.admin-payment-page-info')).toHaveText('Page 1 of 1 · 3 requests');
    await group.locator('.admin-payment-group-status').selectOption('all');
    await group.locator('.admin-payment-group-page-size').selectOption('50');
    await expect(group.locator('.payment-request')).toHaveCount(50);
    await expect(group.locator('.admin-payment-page-info')).toHaveText('Page 1 of 8 · 400 requests');

    await page.setViewportSize({width: 390, height: 844});
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally {
    cleanupPaymentRequests({suffix, courseIds: [activeCourseId, ...obsoleteCourses.map(item => item.id)], ebookId});
  }
});
