import {expect, test} from '@playwright/test';

test('the privacy policy is a public page that explains data use, sharing and deletion', async ({page}) => {
  const response = await page.goto('/privacy.html');
  expect(response.status()).toBe(200);
  await expect(page).toHaveURL(/\/privacy\.html$/);
  await expect(page.getByRole('heading', {name: 'Privacy Policy', level: 1})).toBeVisible();
  for (const heading of ['Our commitment', 'Information we collect', 'Sharing and service providers',
    'Retention and deleting your data', 'Contact']) {
    await expect(page.getByRole('heading', {name: heading})).toBeVisible();
  }
  await expect(page.getByText('Razorpay').first()).toBeVisible();
  await expect(page.getByRole('link', {name: 'missionselection@gmail.com'})).toBeVisible();
  await page.getByRole('link', {name: 'delete-account page'}).click();
  await expect(page).toHaveURL(/\/delete-account\.html$/);
  await page.getByRole('link', {name: 'Privacy Policy'}).click();
  await expect(page).toHaveURL(/\/privacy\.html$/);
});

test('public pages work without signing in and need no script to be readable', async ({browser}) => {
  const context = await browser.newContext({baseURL: 'http://127.0.0.1:3011', javaScriptEnabled: false});
  const page = await context.newPage();
  for (const path of ['/privacy.html', '/delete-account.html']) {
    await page.goto(path);
    await expect(page.locator('h1')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await context.close();
});
