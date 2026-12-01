import {expect} from '@playwright/test';

const signedInPages = new WeakSet();

export async function submitExam(page) {
  await page.getByRole('button', {name: 'Submit Exam', exact: true}).click();
  await page.getByRole('dialog').getByRole('button', {name: 'Submit test', exact: true}).click();
}

export async function signIn(page, phone = '98765 43210') {
  if (signedInPages.has(page)) {
    await page.evaluate(() => localStorage.removeItem('mission-selection-dummy-phone'));
    await page.reload({waitUntil: 'domcontentloaded'});
  } else {
    await page.goto('/#signin', {waitUntil: 'domcontentloaded'});
  }
  await page.getByLabel('Mobile Number').fill(phone);
  await page.getByRole('checkbox', {name: 'CCE'}).check();
  await page.getByRole('button', {name: 'Send OTP'}).click();
  await page.getByLabel('6-Digit OTP').fill('123456');
  await page.getByRole('button', {name: 'Verify and Sign In'}).click();
  await expect(page).not.toHaveURL(/#signin/);
  signedInPages.add(page);
}
