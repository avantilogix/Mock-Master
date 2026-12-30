import {test, expect} from '@playwright/test';
import {signIn} from './helpers.js';

const admin = {Authorization: 'Bearer dummy:+919999999999'};
const activeEditor = page => page.locator('.admin-edit-screen:not([hidden])');

function pdfFixture() {
  const contents = 'BT /F1 14 Tf 40 700 Td (Demo fixture) Tj ET\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${contents.length} >>\nstream\n${contents}endstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((value, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${value}\nendobj\n`;
    return `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  return Buffer.from(`${pdf}xref\n0 6\n0000000000 65535 f \n${offsets.join('')}trailer\n` +
    `<< /Size 6 /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`);
}

for (const width of [390, 1280]) {
  test(`admin editing hides lists, preserves failed drafts and refreshes saved courses at ${width}px`, async ({page, request}) => {
    await page.setViewportSize({width, height: 900});
    const title = `Edit screen ${Date.now()} ${width}`;
    const created = await request.post('/api/admin/courses', {headers: admin,
      data: {title, description: 'Original description', price: 25000}});
    expect(created.status()).toBe(201);
    const {id} = await created.json();
    try {
      await signIn(page, '99999 99999');
      await page.goto('/#admin');
      await page.getByRole('button', {name: /^Courses Course list/}).click();
      const row = page.locator('.manage-item').filter({hasText: title});
      await page.getByRole('button', {name: 'Add Course', exact: true}).click();
      await row.locator('summary').first().click();
      await row.getByRole('button', {name: 'Edit', exact: true}).click();
      const editor = activeEditor(page);
      await expect(editor).toBeVisible();
      await expect(page.locator('.manage-item:visible')).toHaveCount(0);
      await expect(page.locator('.manager .manage-count')).toBeHidden();
      await expect(page.getByRole('button', {name: 'Add Course', exact: true})).toBeHidden();
      await expect(page.getByRole('button', {name: 'Filter Courses', exact: true})).toBeHidden();
      await expect(page.locator('.admin-open-form:visible')).toHaveCount(0);
      await editor.getByLabel('Course Title').fill('Discard this draft');
      await editor.getByRole('button', {name: 'Cancel', exact: true}).click();
      await expect(row).toBeVisible();
      await expect(row.getByRole('button', {name: 'Edit', exact: true})).toBeFocused();
      await row.getByRole('button', {name: 'Edit', exact: true}).click();
      await expect(editor.getByLabel('Course Title')).toHaveValue(title);
      await editor.getByLabel('Course Title').fill(`${title} updated`);
      await page.route(`**/api/admin/published/courses/${id}`, route => route.fulfill({
        status: 422, contentType: 'application/json', body: JSON.stringify({error: 'Please retry this course update.'}),
      }));
      await editor.getByRole('button', {name: 'Save Changes', exact: true}).click();
      await expect(editor).toContainText('Please retry this course update.');
      await expect(editor.getByLabel('Course Title')).toHaveValue(`${title} updated`);
      await expect(page.locator('.manage-item:visible')).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.unroute(`**/api/admin/published/courses/${id}`);
      const saved = page.waitForRequest(req => req.method() === 'PUT' && req.url().endsWith(`/published/courses/${id}`));
      await editor.getByRole('button', {name: 'Save Changes', exact: true}).click();
      expect((await saved).postDataJSON()).toMatchObject({
        title: `${title} updated`, description: 'Original description', price: 25000, isVisible: true, downloadsEnabled: false,
      });
      await expect(activeEditor(page)).toHaveCount(0);
      await expect(row).toBeVisible();
      await expect(row).toContainText(`${title} updated`);
      await expect(page.getByRole('button', {name: 'Add Course', exact: true})).toBeVisible();
      const back = width === 1280 ? page.locator('main > .page-heading-row > .page-back') :
        page.locator('.site-header').getByRole('button', {name: 'All Areas', exact: true});
      await row.getByRole('button', {name: 'Edit', exact: true}).click();
      await editor.getByLabel('Description').fill('Unsaved navigation draft');
      await back.click();
      await expect(row).toBeVisible();
      await row.getByRole('button', {name: 'Edit', exact: true}).click();
      await expect(editor.getByLabel('Description')).toHaveValue('Original description');
      await editor.getByRole('button', {name: 'Cancel', exact: true}).click();
      await back.click();
      await expect(page.getByRole('button', {name: /^Courses Course list/})).toBeVisible();
    } finally {
      await request.delete(`/api/admin/published/courses/${id}`, {headers: admin});
    }
  });
}

test('e-book details and demo editors hide the catalog and return to updated entries', async ({page, request}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({width: 390, height: 844});
  const pdf = pdfFixture();
  const title = `Edit e-book ${Date.now()}`;
  const query = new URLSearchParams({title, description: 'Original e-book', price: '10000'});
  const created = await request.post(`/api/admin/ebooks?${query}`, {headers: {...admin, 'Content-Type': 'application/octet-stream'}, data: pdf});
  expect(created.status()).toBe(201);
  const {id} = await created.json();
  try {
    await signIn(page, '99999 99999');
    await page.goto('/#admin');
    await page.getByRole('button', {name: /^E-Books Upload/}).click();
    const row = page.locator('.ebook-manager-item').filter({hasText: title});
    await row.locator(':scope > summary').click();
    await row.getByRole('button', {name: `Edit ${title}`, exact: true}).click();
    const editor = activeEditor(page);
    await expect(page.locator('.ebook-list')).toBeHidden();
    await editor.getByLabel('Description').fill('Discard e-book draft');
    await editor.getByRole('button', {name: 'Cancel', exact: true}).click();
    await row.getByRole('button', {name: `Edit ${title}`, exact: true}).click();
    await expect(editor.getByLabel('Description')).toHaveValue('Original e-book');
    await editor.getByLabel('E-Book Title').fill(`${title} updated`);
    const largePdf = Buffer.alloc(25 * 1024 * 1024, ' ');
    pdf.copy(largePdf);
    await editor.getByLabel('Replace Full PDF (optional)').setInputFiles({
      name: 'full-book.pdf', mimeType: 'application/pdf', buffer: largePdf,
    });
    await editor.getByRole('button', {name: 'Save E-Book Changes', exact: true}).click();
    await expect(activeEditor(page)).toHaveCount(0);
    await expect(row.locator(':scope > summary')).toHaveText(`${title} updated`);
    await row.locator(':scope > summary').click();
    await row.locator('.ebook-demo-summary').click();
    await expect(editor.getByRole('heading', {name: `Demo PDF: ${title} updated`})).toBeVisible();
    await expect(page.locator('.ebook-list')).toBeHidden();
    await editor.getByLabel('Demo PDF', {exact: true}).setInputFiles({
      name: 'demo-upload', mimeType: 'application/pdf', buffer: pdf,
    });
    await editor.getByRole('button', {name: 'Upload Demo', exact: true}).click();
    await expect(activeEditor(page)).toHaveCount(0);
    await expect(row).toBeVisible();
    await row.locator(':scope > summary').click();
    await expect(row.locator('.ebook-demo-summary')).toContainText('Demo PDF · 1 pages');
  } finally {
    await request.delete(`/api/admin/ebooks/${id}`, {headers: admin});
  }
});

test('learning resource editors hide all grouped lists until the updated entry is ready', async ({page, request}) => {
  const resources = [];
  try {
    for (const kind of ['current-affairs', 'pyqs', 'syllabus']) {
      const title = `Edit ${kind} ${Date.now()}`;
      const response = await request.post(`/api/admin/content/${kind}`, {headers: admin,
        data: {title, publishedAt: '2026-01-15'}});
      expect(response.status()).toBe(201);
      resources.push({...(await response.json()), title});
    }
    await signIn(page, '99999 99999');
    await page.goto('/#admin');
    await page.getByRole('button', {name: /^Learning Resources /}).click();
    for (const resource of resources) {
      const row = page.locator('.manage-item').filter({hasText: resource.title});
      const group = page.locator('.manage-test-course').filter({has: row});
      await group.locator(':scope > summary').click();
      await row.getByRole('button', {name: 'Edit', exact: true}).click();
      await expect(page.locator('.manage-test-course:visible')).toHaveCount(0);
      const editor = activeEditor(page);
      await expect(editor.getByLabel('Publish Date')).toHaveValue('2026-01-15');
      await editor.getByLabel('Resource Title').fill(`${resource.title} updated`);
      await editor.getByRole('button', {name: 'Save Changes', exact: true}).click();
      await expect(activeEditor(page)).toHaveCount(0);
      await expect(row).toBeVisible();
      await expect(row).toContainText(`${resource.title} updated`);
    }
  } finally {
    for (const resource of resources) {
      await request.delete(`/api/admin/published/resources/${resource.id}`, {headers: admin});
    }
  }
});

test('isolated test editing preserves questions and marking settings when enabling paper downloads', async ({page, request}) => {
  const title = `Edit test settings ${Date.now()}`;
  const course = await request.post('/api/admin/courses', {headers: admin,
    data: {title, description: 'Test edit verification', price: 10000}});
  expect(course.status()).toBe(201);
  const {id: courseId} = await course.json();
  let testId;
  try {
    const created = await request.post(`/api/admin/courses/${courseId}/tests`, {headers: admin,
      data: {title, questions: [{prompt: 'Two plus two?', options: ['3', '4'], answer: 1}],
        durationMinutes: 45, marksPerQuestion: 2, negativeMark: 0.5, questionPaperDownload: false}});
    expect(created.status()).toBe(201);
    testId = (await created.json()).id;
    const original = (await (await request.get('/api/admin/published', {headers: admin})).json()).tests.find(item => item.id === testId);
    await signIn(page, '99999 99999');
    await page.goto('/#admin');
    await page.getByRole('button', {name: /^Mock Tests /}).click();
    const row = page.locator('.manage-item').filter({hasText: title});
    await page.locator('.manage-test-course').filter({has: row}).locator(':scope > summary').click();
    await row.locator(':scope > summary').click();
    await row.getByRole('button', {name: 'Edit', exact: true}).click();
    await expect(page.locator('.manage-test-course:visible')).toHaveCount(0);
    const editor = activeEditor(page);
    await editor.getByRole('checkbox', {name: 'Enable Question Paper Download after first completed attempt'}).check();
    const saved = page.waitForRequest(req => req.method() === 'PUT' && req.url().endsWith(`/published/tests/${testId}`));
    await editor.getByRole('button', {name: 'Save Changes', exact: true}).click();
    expect((await saved).postDataJSON()).toMatchObject({
      live: false, questionPaperDownload: true, durationMinutes: 45, marksPerQuestion: 2, negativeMark: 0.5,
    });
    await expect(activeEditor(page)).toHaveCount(0);
    await expect(row).toBeVisible();
    const updated = (await (await request.get('/api/admin/published', {headers: admin})).json()).tests.find(item => item.id === testId);
    expect(updated).toMatchObject({
      title, course: courseId, questions: original.questions, durationMinutes: 45,
      marksPerQuestion: 2, negativeMark: 0.5, live: original.live, questionPaperDownload: 1,
    });
  } finally {
    if (testId) await request.delete(`/api/admin/published/tests/${testId}`, {headers: admin});
    await request.delete(`/api/admin/published/courses/${courseId}`, {headers: admin});
  }
});
