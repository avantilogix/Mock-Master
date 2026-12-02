import {test, expect} from '@playwright/test';
import {signIn} from './helpers.js';

const admin = {Authorization: 'Bearer dummy:+919999999999'};
const ist = time => new Date(time + 330 * 60_000).toISOString().slice(0, 16);
const questionFile = count => ({
  name: 'questions.txt', mimeType: 'text/plain',
  buffer: Buffer.from(Array.from({length: count}, (_, index) =>
    `Q${index + 1}. Question ${index + 1}?\nA. First\nB. Second\nAnswer: B`).join('\n\n')),
});

for (const width of [390, 1280]) {
  test(`test creation steps preserve imports, edits and live settings at ${width}px`, async ({page, request}) => {
    await page.setViewportSize({width, height: 900});
    const courseResponse = await request.post('/api/admin/courses', {headers: admin,
      data: {title: `Wizard ${Date.now()} ${width}`, description: 'Wizard test course', price: 10000}});
    expect(courseResponse.status()).toBe(201);
    const {id} = await courseResponse.json();
    await signIn(page, '99999 99999');
    await page.goto('/#admin');
    await page.getByRole('button', {name: /^Mock Tests /}).click();
    await page.getByRole('button', {name: 'Add Mock Test', exact: true}).click();
    const panel = page.locator('.publish-test-panel');
    const heading = panel.locator('.test-wizard-title');
    await expect(heading).toContainText('Step 1');
    await expect(panel.getByRole('button', {name: 'Step 4: Final', exact: true})).toBeDisabled();
    await expect(panel.getByRole('button', {name: 'Publish Test', exact: true})).toBeHidden();
    await panel.getByLabel('Test Type', {exact: true}).selectOption('live');
    await panel.getByRole('button', {name: 'Continue to Import File', exact: true}).click();
    let imports = 0;
    let publications = 0;
    page.on('request', request => {
      if (request.method() === 'POST' && request.url().includes('/api/admin/import?')) imports++;
      if (request.method() === 'POST' && request.url().endsWith(`/courses/${id}/tests`)) publications++;
    });
    await panel.locator('.publish-test-import').getByLabel('Question File').setInputFiles(questionFile(1));
    await expect(panel.locator('.publish-test-import')).toContainText('questions.txt selected. Choose Import to continue.');
    expect(imports).toBe(0);
    await expect(heading).toContainText('Step 2');
    await panel.locator('.publish-test-import').getByRole('button', {name: 'Import', exact: true}).click();
    await expect(heading).toContainText('Step 3');
    expect(imports).toBe(1);
    const imported = panel.locator('.imported-question').first();
    await imported.locator('summary').click();
    await imported.getByLabel('Question Text').fill('Edited imported question?');
    await panel.getByRole('button', {name: 'Back', exact: true}).click();
    await expect(heading).toContainText('Step 2');
    await page.route('**/api/admin/import?*', route => route.fulfill({
      status: 422, contentType: 'application/json', body: JSON.stringify({error: 'Unable to import this file.'}),
    }));
    await panel.locator('.publish-test-import').getByRole('button', {name: 'Import', exact: true}).click();
    await expect(panel.locator('.publish-test-import')).toContainText('Unable to import this file.');
    await expect(heading).toContainText('Step 2');
    await page.unroute('**/api/admin/import?*');
    await panel.getByRole('button', {name: 'Continue to Review', exact: true}).click();
    await expect(imported.getByLabel('Question Text')).toHaveValue('Edited imported question?');
    await panel.getByRole('button', {name: 'Continue to Final', exact: true}).click();
    await panel.getByLabel('Course', {exact: false}).first().selectOption(id);
    const title = `Wizard live ${Date.now()} ${width}`;
    const startsAt = ist(Date.now() + 3600_000);
    const expiresAt = ist(Date.now() + 7200_000);
    await panel.getByLabel('Test Title').fill(title);
    await panel.getByLabel('Test Visibility').selectOption('hide');
    await panel.getByLabel('Live Start Date and Time (IST)').fill(startsAt);
    await panel.getByLabel('Live Window Expiry Date and Time (IST)').fill(expiresAt);
    await panel.getByLabel('Attempts Allowed Until Expiry').fill('3');
    await panel.getByLabel('Duration (minutes)').fill('30');
    await panel.getByLabel('Marks Per Correct Answer').fill('2');
    await panel.getByLabel('Negative Mark Per Wrong Answer').fill('0.5');
    await panel.getByRole('checkbox', {name: 'Enable Question Paper Download after first completed attempt'}).check();
    await panel.getByRole('button', {name: 'Back', exact: true}).click();
    await panel.locator('.publish-test-form').evaluate(form => form.requestSubmit());
    await expect(heading).toContainText('Step 3');
    await expect(panel.getByRole('button', {name: 'Continue to Final', exact: true})).toBeEnabled();
    expect(publications).toBe(0);
    await panel.getByRole('button', {name: 'Continue to Final', exact: true}).click();
    await expect(panel.getByLabel('Test Title')).toHaveValue(title);
    await expect(panel.getByLabel('Attempts Allowed Until Expiry')).toHaveValue('3');
    const bounds = await panel.locator('.test-wizard-progress').boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
    const submitted = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith(`/courses/${id}/tests`));
    await panel.getByRole('button', {name: 'Publish Test', exact: true}).click();
    expect((await submitted).postDataJSON()).toEqual({
      title, questions: [{prompt: 'Edited imported question?', options: ['First', 'Second'], answer: 1,
        section: 'General', questionNumber: '1'}],
      isVisible: false, live: true, startsAt, expiresAt, durationMinutes: 30, attemptsLimit: 3,
      questionPaperDownload: true, marksPerQuestion: 2, negativeMark: 0.5,
    });
    await expect(panel.getByText('Test published.', {exact: true})).toBeVisible();
    expect(publications).toBe(1);
    await expect(heading).toContainText('Step 1');
  });
}

test('JSON-only drafts remain available and invalid review cannot advance to Final', async ({page}) => {
  await signIn(page, '99999 99999');
  await page.goto('/#admin');
  await page.getByRole('button', {name: /^Mock Tests /}).click();
  await page.getByRole('button', {name: 'Add Mock Test', exact: true}).click();
  const panel = page.locator('.publish-test-panel');
  await panel.getByRole('button', {name: 'Continue to Import File', exact: true}).click();
  await panel.getByRole('button', {name: 'Continue to Review', exact: true}).click();
  await panel.getByRole('button', {name: 'Continue to Final', exact: true}).click();
  const json = panel.getByLabel('Questions (JSON)', {exact: false});
  await expect(json).toBeVisible();
  await expect(json).toHaveAttribute('aria-invalid', 'true');
  await expect(panel.locator('.test-wizard-title')).toContainText('Step 3');
  await json.fill(JSON.stringify([{prompt: 'JSON draft?', options: ['Yes', 'No'], answer: 0}]));
  await panel.getByRole('button', {name: 'Continue to Final', exact: true}).click();
  await expect(panel.locator('.test-wizard-title')).toContainText('Step 4');
  await expect(panel.locator('.test-wizard-summary')).toContainText('1 question ready');
  await panel.getByRole('button', {name: 'Back', exact: true}).click();
  await expect(json).toHaveValue(JSON.stringify([{prompt: 'JSON draft?', options: ['Yes', 'No'], answer: 0}]));
});

for (const size of [50, 100, 150]) {
test(`section-wise ${size}-question publishing checks the count and destination`, async ({page, request}) => {
  test.setTimeout(90_000);
  const created = await request.post('/api/admin/courses', {headers: admin,
    data: {title: `Section wizard ${Date.now()}`, description: 'Section wizard course', price: 10000}});
  const {id} = await created.json();
  const folderResponse = await request.post(`/api/admin/courses/${id}/folders`, {headers: admin,
    data: {kind: 'tests', name: 'Practice'}});
  const {id: folderId} = await folderResponse.json();
  await signIn(page, '99999 99999');
  await page.goto(`/#admin-publish-test/${id}/${folderId}`);
  const panel = page.locator('.publish-test-panel');
  await panel.getByLabel('Test Creation Method').selectOption('sectionwise');
  const sizeSelect = panel.getByLabel('Section-Wise Mock Size');
  await expect(sizeSelect.locator('option')).toHaveText([
    '50 questions · 50 marks', '100 questions · 100 marks', '150 questions · 150 marks', '200 questions · 200 marks',
  ]);
  await sizeSelect.selectOption(String(size));
  await panel.getByRole('button', {name: 'Continue to Import File', exact: true}).click();
  const section = panel.locator('.subject-question-card').first();
  await section.getByLabel('Question File').setInputFiles(questionFile(size - 1));
  await section.getByRole('button', {name: /Import questions for/}).click();
  await expect(section).toContainText(`${size - 1} questions imported into`);
  await expect(panel.locator('.test-wizard-title')).toContainText('Step 2');
  await panel.getByRole('button', {name: 'Continue to Review', exact: true}).click();
  await panel.getByRole('button', {name: 'Continue to Final', exact: true}).click();
  await expect(panel).toContainText(`needs exactly ${size} imported questions`);
  await expect(panel.locator('.test-wizard-title')).toContainText('Step 3');
  await panel.getByRole('button', {name: 'Back', exact: true}).click();
  await section.getByLabel('Question File').setInputFiles(questionFile(size));
  await section.getByRole('button', {name: /Import questions for/}).click();
  await expect(section).toContainText(`${size} questions imported into`);
  await panel.getByRole('button', {name: 'Continue to Review', exact: true}).click();
  await panel.getByRole('button', {name: 'Continue to Final', exact: true}).click();
  await expect(panel.getByLabel('Course', {exact: false}).first()).toHaveValue(id);
  await expect(panel.getByLabel('Course', {exact: false}).first()).toBeDisabled();
  await panel.getByLabel('Test Title').fill(`Section draft ${Date.now()}`);
  const submitted = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith(`/courses/${id}/tests`));
  await panel.getByRole('button', {name: 'Publish Test', exact: true}).click();
  const payload = (await submitted).postDataJSON();
  expect(payload.folderId).toBe(folderId);
  expect(payload.questions).toHaveLength(size);
  expect(payload.live).toBe(false);
  expect(payload.marksPerQuestion).toBe(1);
  expect(payload.attemptsLimit).toBe(0);
  await expect(panel.getByText('Test published.', {exact: true})).toBeVisible();
});
}
