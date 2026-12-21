import {test, expect} from '@playwright/test';
import {signIn, submitExam} from './helpers.js';
import {legacyOrder, payCourse} from './orders.js';

const admin = {Authorization: 'Bearer dummy:+919999999999'};
const student = {Authorization: 'Bearer dummy:+919876543210'};
const savedMessage = /(?:Saved|Already saved) in Downloads → Saved on this device/;
const resultSavedMessage = /(?:Result saved in Downloads\. Open Downloads to view it\.|Result is already saved in Downloads\.)/;
const money = value => new Intl.NumberFormat('en-IN', {style: 'currency', currency: 'INR'}).format(value / 100);

function monitor(page) {
  const errors = [], failures = [], downloads = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('response', response => {
    if (response.url().includes('/api/') && response.status() >= 400) failures.push(`${response.status()} ${response.url()}`);
  });
  page.on('requestfailed', request => {
    if (!request.failure()?.errorText.includes('ERR_ABORTED')) failures.push(request.url());
  });
  page.on('download', item => downloads.push(item.suggestedFilename()));
  return () => {
    expect(errors).toEqual([]);
    expect(failures).toEqual([]);
    expect(downloads.every(name => /\.(pdf|mp4|webm|mov)$/i.test(name))).toBe(true);
  };
}

async function area(page, name) {
  await page.goto('/#admin');
  await page.reload();
  await page.getByRole('button', {name: new RegExp(`^${name} `)}).click();
}

async function openRow(page, title) {
  const row = page.locator('.manage-item').filter({hasText: title});
  await expect(row).toBeVisible();
  if (!await row.evaluate(node => node.open)) await row.locator(':scope > summary').click();
  return row;
}

async function createCourse(page, request, title, visibility) {
  await area(page, 'Courses');
  await page.getByRole('button', {name: 'Add Course', exact: true}).click();
  await page.getByLabel('Course Title', {exact: true}).fill(title);
  await page.getByLabel('Description', {exact: true}).fill('Local workflow course');
  await page.getByLabel('Price (₹)', {exact: true}).fill('100');
  await page.getByLabel('Course Visibility').selectOption(visibility);
  await page.getByRole('button', {name: 'Create Live Course', exact: true}).click();
  await expect(page.locator('.manage-item').filter({hasText: title})).toBeVisible();
  return (await (await request.get('/api/admin/courses', {headers: admin})).json()).find(item => item.title === title).id;
}

// Analytics needs duplicate references and pending/rejected requests, which only exist as legacy manual orders now.
async function purchase(request, courseId, headers, reference, approve = true) {
  return legacyOrder({headers, course: courseId, status: approve ? 'approved' : 'pending', reference});
}

for (const width of [1280, 390]) {
  test(`course SHOW/HIDE and app-only receipts preserve purchaser access at ${width}px`, async ({page, request, browser}) => {
    test.setTimeout(90_000);
    const checkAdmin = monitor(page);
    const context = await browser.newContext({baseURL: 'http://127.0.0.1:3011', viewport: {width, height: 900}});
    const learner = await context.newPage(), checkStudent = monitor(learner);
    const title = `Visibility ${width} ${Date.now()}`, hiddenTitle = `Initially hidden ${Date.now()}`;
    const ids = [];
    try {
      await page.setViewportSize({width, height: 900});
      await signIn(page, '99999 99999');
      const shown = await createCourse(page, request, title, 'show');
      ids.push(shown);
      const hidden = await createCourse(page, request, hiddenTitle, 'hide');
      ids.push(hidden);
      expect((await (await request.get('/api/courses')).json()).some(item => item.id === hidden)).toBe(false);
      expect((await request.post('/api/create-order', {headers: student, data: {courseId: hidden}})).status()).toBe(404);
      await payCourse(request, shown, student);
      await area(page, 'Courses');
      const row = await openRow(page, title);
      await row.getByRole('button', {name: `Hide ${title}`, exact: true}).click();
      await expect(row.getByRole('button', {name: `Show ${title}`, exact: true})).toBeVisible();
      await signIn(learner);
      await learner.goto('/#home');
      await expect(learner.getByRole('region', {name: 'Explore courses'}).getByRole('link', {name: `View course: ${title}`})).toHaveCount(0);
      await learner.goto('/#catalog');
      await expect(learner.getByRole('link', {name: `Open course: ${title}`, exact: true})).toHaveCount(0);
      expect((await (await request.get('/api/courses')).json()).some(item => item.id === shown)).toBe(false);
      await learner.goto('/#my-courses');
      await expect(learner.getByRole('heading', {name: title, exact: true})).toBeVisible();
      await learner.goto(`/#course/${shown}`);
      await expect(learner.getByRole('heading', {name: title, exact: true})).toBeVisible();
      await learner.getByRole('button', {name: 'Download Purchase Receipt', exact: true}).click();
      await expect(learner.getByText(savedMessage)).toBeVisible();
      await learner.goto('/#orders');
      await learner.locator('.receipt-row').filter({hasText: title}).getByRole('button', {name: 'Download Receipt'}).click();
      await expect(learner.getByText(/Already saved in Downloads/)).toBeVisible();
      await learner.goto('/#downloads');
      const receipt = learner.locator('.download-row').filter({hasText: `${title} - Purchase Receipt`});
      await expect(receipt).toHaveCount(1);
      await learner.reload();
      await receipt.getByRole('link', {name: `Open ${title} - Purchase Receipt`, exact: true}).click();
      await expect(learner.locator('.pdf-reader-pages img').first()).toBeVisible();
      await expect(learner.locator('iframe, object, embed')).toHaveCount(0);
      expect(await learner.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await area(page, 'Courses');
      const persisted = await openRow(page, title);
      await expect(persisted.getByRole('button', {name: `Show ${title}`, exact: true})).toBeVisible();
      await persisted.getByRole('button', {name: 'Edit', exact: true}).click();
      const editor = page.locator('.admin-edit-screen:not([hidden])');
      await expect(persisted).toBeHidden();
      await expect(editor.getByLabel('Course Visibility')).toHaveValue('hide');
      await editor.getByLabel('Course Visibility').selectOption('show');
      await editor.getByRole('button', {name: 'Save Changes', exact: true}).click();
      await expect(persisted.getByRole('button', {name: `Hide ${title}`, exact: true})).toBeVisible();
      await learner.goto('/#catalog');
      await expect(learner.getByRole('link', {name: `Open course: ${title}`, exact: true})).toBeVisible();
      checkAdmin(); checkStudent();
    } finally {
      for (const id of ids) await request.delete(`/api/admin/published/courses/${id}`, {headers: admin});
      await context.close();
    }
  });
}

test('live visibility keeps schedules, active submissions, saved results and admin exports intact', async ({page, request, browser}) => {
  test.setTimeout(120_000);
  const checkAdmin = monitor(page);
  const context = await browser.newContext({baseURL: 'http://127.0.0.1:3011', viewport: {width: 390, height: 844}});
  const learner = await context.newPage(), checkStudent = monitor(learner);
  const suffix = Date.now(), upcoming = `Upcoming ${suffix}`, hidden = `Hidden live ${suffix}`, active = `Active live ${suffix}`;
  const ids = [];
  const ist = time => new Date(time + 330 * 60_000).toISOString().slice(0, 16);
  const publish = async (title, visibility, start) => {
    await page.getByRole('button', {name: 'Add Free Test', exact: true}).click();
    const form = page.locator('.publish-test-panel');
    await form.getByLabel('Test Creation Method').selectOption('manual');
    await form.getByLabel('Test Type', {exact: true}).selectOption('live');
    await form.getByRole('button', {name: 'Continue to Import File', exact: true}).click();
    await form.getByRole('button', {name: 'Continue to Review', exact: true}).click();
    const manual = form.locator('.manual-questions:not(.imported-question-review)');
    await manual.getByLabel('Question Text').fill('What is 2 + 2?');
    for (const [letter, value] of [['A', '3'], ['B', '4'], ['C', '5'], ['D', '6']]) await manual.getByLabel(`Option ${letter}`, {exact: true}).fill(value);
    await manual.getByLabel('Correct Answer').selectOption('1');
    await form.getByRole('button', {name: 'Continue to Final', exact: true}).click();
    await form.getByLabel('Test Title', {exact: true}).fill(title);
    await form.getByLabel('Test Visibility').selectOption(visibility);
    await form.getByLabel('Live Start Date and Time (IST)').fill(ist(start));
    await form.getByLabel('Live Window Expiry Date and Time (IST)').fill(ist(start + 3600_000));
    await form.getByRole('checkbox', {name: 'Enable Question Paper Download after first completed attempt'}).check();
    await form.getByRole('button', {name: 'Publish Test', exact: true}).click();
    await expect(page.locator('.manage-item').filter({hasText: title})).toBeVisible();
    const item = (await (await request.get('/api/admin/published', {headers: admin})).json()).freeTests.find(item => item.title === title);
    ids.push(item.id);
    return item;
  };
  try {
    await signIn(page, '99999 99999');
    await area(page, 'Free Test Series');
    const future = await publish(upcoming, 'show', Date.now() + 24 * 3600_000);
    await publish(hidden, 'hide', Date.now() + 24 * 3600_000);
    const current = await publish(active, 'show', Date.now() - 60_000);
    await signIn(learner);
    await learner.goto('/#free-tests');
    await expect(learner.getByRole('heading', {name: upcoming, exact: true})).toBeVisible();
    await expect(learner.getByRole('heading', {name: hidden, exact: true})).toHaveCount(0);
    expect((await request.post(`/api/tests/${future.id}/start`, {headers: student, data: {}})).status()).toBe(423);
    await learner.goto(`/#test/free-tests/${current.id}`);
    await learner.getByRole('radio', {name: 'B 4', exact: true}).check();
    const row = await openRow(page, active);
    await row.getByRole('button', {name: `Hide ${active}`, exact: true}).click();
    await expect(row.getByRole('button', {name: `Show ${active}`, exact: true})).toBeVisible();
    await submitExam(learner);
    await expect(learner.getByRole('heading', {name: 'Your Result', exact: true})).toBeVisible();
    await learner.getByRole('button', {name: 'Download Result PDF', exact: true}).click();
    await expect(learner.getByText(resultSavedMessage)).toBeVisible();
    await learner.getByRole('button', {name: 'Download Question Paper', exact: true}).click();
    await expect(learner.getByText(savedMessage)).toBeVisible();
    await learner.goto('/#progress');
    const trendBar = learner.locator('.trend-point > span').first();
    await expect(trendBar).toBeVisible();
    expect((await trendBar.boundingBox()).height).toBeGreaterThan(2);
    await learner.getByRole('button', {name: `Download ${active} result`, exact: true}).click();
    await expect(learner.getByText('Result is already saved in Downloads.')).toBeVisible();
    await learner.goto('/#downloads');
    await expect(learner.locator('.download-row').filter({hasText: `${active} - Result`})).toHaveCount(1);
    await learner.locator('.download-row').filter({hasText: `${active} - Result`})
      .getByRole('link', {name: `Open ${active} - Result`, exact: true}).click();
    await expect(learner.locator('.pdf-reader-pages img').first()).toBeVisible();
    expect((await request.post(`/api/tests/${current.id}/start`, {headers: student, data: {}})).status()).toBe(404);
    await row.getByRole('button', {name: 'View Results', exact: true}).click();
    await expect(row.getByText('1 submissions')).toBeVisible();
    await row.getByRole('button', {name: 'Export PDF', exact: true}).click();
    await expect(row.getByText(savedMessage)).toBeVisible();
    await page.goto('/#downloads');
    await page.locator('.download-row').filter({hasText: `${active} - Student Results`})
      .getByRole('link', {name: `Open ${active} - Student Results`, exact: true}).click();
    await expect(page.locator('.pdf-reader-pages img').first()).toBeVisible();
    await area(page, 'Free Test Series');
    const futureRow = await openRow(page, upcoming);
    await futureRow.getByRole('button', {name: `Hide ${upcoming}`, exact: true}).click();
    await expect(futureRow.getByRole('button', {name: `Show ${upcoming}`, exact: true})).toBeVisible();
    await futureRow.getByRole('button', {name: `Show ${upcoming}`, exact: true}).click();
    await expect(futureRow.getByRole('button', {name: `Hide ${upcoming}`, exact: true})).toBeVisible();
    const refreshed = (await (await request.get('/api/admin/published', {headers: admin})).json()).freeTests.find(item => item.id === future.id);
    expect(refreshed.startsAt).toBe(future.startsAt);
    expect(refreshed.expiresAt).toBe(future.expiresAt);
    checkAdmin(); checkStudent();
  } finally {
    for (const id of ids) await request.delete(`/api/admin/published/tests/${id}`, {headers: admin});
    await context.close();
  }
});

test('course-wise analytics show basic payments, readable mobile columns, search, dates and pagination', async ({page, request}) => {
  test.setTimeout(120_000);
  const check = monitor(page), suffix = Date.now();
  const mathTitle = `Mathematics ${suffix}`, scienceTitle = `Science ${suffix}`, lateTitle = `Added later ${suffix}`;
  const create = async (title, price) => {
    const response = await request.post('/api/admin/courses', {headers: admin, data: {title, description: 'Analytics workflow', price}});
    expect(response.status()).toBe(201);
    return (await response.json()).id;
  };
  const math = await create(mathTitle, 10000), science = await create(scienceTitle, 20000);
  const archived = [], ids = [math, science];
  try {
    for (const title of ['Prelims', 'Test', 'Test', 'Testing', 'Demo Test']) {
      const id = await create(title, 10000);
      archived.push(id);
      ids.push(id);
      expect((await request.delete(`/api/admin/published/courses/${id}`, {headers: admin})).status()).toBe(200);
    }
    let firstOrder;
    for (let index = 0; index < 14; index++) {
      const headers = {Authorization: `Bearer dummy:+91${9700000000 + index}`};
      expect((await request.put('/api/me', {headers, data: {name: index === 0 ? 'Alpha Student' : `Student ${index}`, email: `student${index}@example.test`}})).status()).toBe(200);
      const id = await purchase(request, math, headers, index === 11 ? `MATH-${suffix}-0` : `MATH-${suffix}-${index}`, index < 12);
      if (index === 13) {
        // Manual rejection is read-only through the API now, so the rejected state is written directly.
        expect((await request.post(`/api/admin/payments/${id}/reject`, {headers: admin, data: {note: 'Unverified reference'}})).status()).toBe(410);
        legacyOrder({headers, course: math, status: 'rejected', reference: `MATH-${suffix}-${index}`, note: 'Unverified reference'});
      }
      if (index === 0) {
        firstOrder = id;
        await purchase(request, science, headers, `SCIENCE-${suffix}`);
      }
    }
    await signIn(page, '99999 99999');
    await area(page, 'Course-Wise Analytics');
    await expect(page.getByLabel('Select course').locator(`option[value="${math}"]`)).toHaveCount(1);
    await expect(page.getByLabel('Select course').locator(`option[value="${science}"]`)).toHaveCount(1);
    let courseOptions = await page.getByLabel('Select course').locator('option').evaluateAll(options =>
      options.map(option => option.value));
    expect(courseOptions).toContain(math);
    expect(courseOptions).toContain(science);
    for (const id of archived) expect(courseOptions).not.toContain(id);
    const archivedCourses = await (await request.get('/api/admin/courses?includeArchived=1', {headers: admin})).json();
    for (const id of archived) expect(Boolean(archivedCourses.find(item => item.id === id)?.archived)).toBe(true);

    const addedLater = await create(lateTitle, 30000);
    ids.push(addedLater);
    await area(page, 'Course-Wise Analytics');
    await expect(page.getByLabel('Select course').locator(`option[value="${addedLater}"]`)).toHaveCount(1);
    courseOptions = await page.getByLabel('Select course').locator('option').evaluateAll(options =>
      options.map(option => option.value));
    expect(courseOptions).toContain(addedLater);

    await page.getByLabel('Search courses', {exact: true}).fill('Mathematics');
    await page.getByLabel('Select course', {exact: true}).selectOption(math);
    const summary = label => page.locator('.course-analytics-report article').filter({has: page.getByRole('heading', {name: label, exact: true})});
    await expect(summary('Total Revenue')).toContainText(money(110000));
    await expect(page.locator('main').getByText(/refund|fees|partner share/i)).toHaveCount(0);
    await expect(page.locator('.course-analytics-table th')).toHaveText(['User Name', 'Email', 'Phone', 'Course Name',
      'Purchase Date', 'Amount Paid', 'Payment Status', 'Transaction ID']);
    await expect(page.locator('.course-analytics-table button')).toHaveCount(0);
    const filterBadge = page.locator('.filter-count');
    const openFilters = async () => {
      await expect(page.locator('.course-analytics-filterbox')).toBeHidden();
      await page.getByRole('button', {name: /^Filters/}).click();
      await expect(page.getByRole('button', {name: 'Apply Filters'})).toBeVisible();
    };
    await expect(filterBadge).toBeHidden();
    await openFilters();
    await page.getByLabel('Rows per page').selectOption('10');
    await page.getByRole('button', {name: 'Apply Filters'}).click();
    await expect(page.locator('.course-analytics-filterbox')).toBeHidden();
    await expect(filterBadge).toBeHidden();
    await expect(page.getByText(/Page 1 of 2/)).toBeVisible();
    await page.getByRole('button', {name: 'Next page'}).click();
    await expect(page.getByText(/Page 2 of 2/)).toBeVisible();
    await openFilters();
    await page.getByLabel('Search users').fill('student0@example.test');
    await page.getByRole('button', {name: 'Apply Filters'}).click();
    await expect(filterBadge).toHaveText('1');
    await expect(page.locator('.course-analytics-table tbody tr')).toHaveCount(1);
    await expect(page.locator('.course-analytics-table')).toContainText('Alpha Student');
    await expect(summary('Total Revenue')).toContainText(money(10000));
    await openFilters();
    await page.getByLabel('Search users').fill('');
    await page.getByRole('button', {name: 'Apply Filters'}).click();
    await expect(filterBadge).toBeHidden();
    await expect(summary('Total Revenue')).toContainText(money(110000));
    await openFilters();
    await page.getByLabel('From date (IST)').fill('2000-01-01');
    await page.getByLabel('To date (IST)').fill('2000-01-31');
    await page.getByRole('button', {name: 'Apply Filters'}).click();
    await expect(filterBadge).toHaveText('2');
    await expect(page.getByText('No payment records match these filters.')).toBeVisible();
    await openFilters();
    await page.getByRole('button', {name: 'Clear Filters'}).click();
    await expect(filterBadge).toBeHidden();
    await expect(summary('Total Revenue')).toContainText(money(110000));
    await page.getByLabel('Search courses', {exact: true}).fill('Science');
    await page.getByLabel('Select course', {exact: true}).selectOption(science);
    await expect(summary('Total Revenue')).toContainText(money(20000));
    await expect(page.locator('.course-analytics-table')).not.toContainText(mathTitle);
    for (const width of [1280, 768, 390, 320]) {
      await page.setViewportSize({width, height: 900});
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      for (const header of await page.locator('.course-analytics-table th').all()) {
        expect((await header.boundingBox()).height).toBeLessThan(60);
      }
      if (width < 768) {
        const records = page.getByRole('region', {name: 'Course purchase records'});
        expect(await records.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
        await records.evaluate(node => { node.scrollLeft = node.scrollWidth; });
        expect(await records.evaluate(node => node.scrollLeft)).toBeGreaterThan(0);
      }
    }
    expect(firstOrder).toBeTruthy();
    check();
  } finally {
    for (const id of ids) await request.delete(`/api/admin/published/courses/${id}`, {headers: admin});
  }
});
