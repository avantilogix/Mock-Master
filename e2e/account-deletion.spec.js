import {expect, test} from '@playwright/test';
import {signIn} from './helpers.js';

const unique = () => `9${String(Date.now()).slice(-9)}`;

test('a student deletes their account from Profile and can register again with nothing left', async ({page}) => {
  const phone = unique();
  await signIn(page, phone);
  await page.goto('/#profile');
  await page.getByRole('button', {name: 'Delete My Account'}).click();
  const dialog = page.getByRole('dialog', {name: 'Delete your account?'});
  await dialog.getByRole('button', {name: 'Permanently Delete'}).click();
  await expect(dialog.getByText('Please correct the fields highlighted in red.')).toBeVisible();
  await dialog.getByLabel('Type DELETE to confirm').fill('DELETE');
  await dialog.getByRole('button', {name: 'Permanently Delete'}).click();
  await expect(page).toHaveURL(/#signin/);
  await expect(page.getByText('Your account has been deleted.')).toBeVisible();

  const token = {Authorization: `Bearer dummy:+91${phone}`};
  const me = await (await page.request.get('/api/me', {headers: token})).json();
  expect(me.purchases).toEqual([]);
});

test('the public page deletes an account after OTP verification without signing in', async ({page}) => {
  const phone = unique();
  await page.request.get('/api/me', {headers: {Authorization: `Bearer dummy:+91${phone}`}});
  await page.goto('/#delete-account');
  await expect(page.getByRole('heading', {name: 'Delete your account'})).toBeVisible();
  await page.getByLabel('Mobile Number').fill(phone);
  await page.getByRole('button', {name: 'Send OTP'}).click();
  await page.getByLabel('6-Digit OTP').fill('123456');
  await page.getByRole('button', {name: 'Verify'}).click();
  await expect(page.getByText(`Verified +91${phone}`)).toBeVisible();
  await page.getByLabel('Type DELETE to confirm').fill('DELETE');
  await page.getByRole('button', {name: 'Permanently Delete'}).click();
  await expect(page.getByRole('heading', {name: 'Account deleted'})).toBeVisible();
  await expect(page.getByRole('link', {name: 'Back to Sign In'})).toBeVisible();
});

test('the static page records a request that an admin can review', async ({page, request}) => {
  const phone = unique();
  await request.get('/api/me', {headers: {Authorization: `Bearer dummy:+91${phone}`}});
  await page.goto('/delete-account.html');
  await expect(page.getByRole('heading', {name: 'Delete your Mission Selection account'})).toBeVisible();
  await page.getByLabel('Mobile number linked to your account').fill('123');
  await page.getByRole('button', {name: 'Send deletion request'}).click();
  await expect(page.getByRole('status')).toContainText('10-digit mobile number');
  await page.getByLabel('Mobile number linked to your account').fill(phone);
  await page.getByLabel('Reason (optional)').fill('No longer needed');
  await page.getByRole('button', {name: 'Send deletion request'}).click();
  await expect(page.getByRole('status')).toContainText('request was received');

  const admin = {Authorization: 'Bearer dummy:+919999999999'};
  const list = await (await request.get('/api/admin/deletion-requests', {headers: admin})).json();
  const mine = list.find(item => item.phone === `+91${phone}`);
  expect(mine).toMatchObject({status: 'pending', note: 'No longer needed'});

  await signIn(page, '99999 99999');
  await page.goto('/#admin');
  await page.getByRole('button', {name: /Deletion Requests/}).click();
  const card = page.locator('.deletion-request', {hasText: `+91${phone}`});
  await card.getByRole('button', {name: 'Delete Account'}).click();
  await card.getByRole('button', {name: 'Confirm permanent deletion'}).click();
  await expect(card.getByText('Account deleted')).toBeVisible();
});
