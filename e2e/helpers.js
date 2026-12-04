import {expect} from '@playwright/test';

const signedInPages = new WeakSet();

export async function submitExam(page) {
  await page.getByRole('button', {name: 'Submit Exam', exact: true}).click();
  await page.getByRole('dialog').getByRole('button', {name: 'Submit test', exact: true}).click();
}

// The local dummy sign-in keeps the signed-in identity in localStorage, so tests choose an account by phone
// without driving the sign-up screens (those are covered by password-login.spec.js).
export async function signIn(page, phone = '98765 43210') {
  const digits = phone.replace(/\D/g, '');
  if (!signedInPages.has(page)) await page.goto('/#signin', {waitUntil: 'domcontentloaded'});
  await page.evaluate(value => localStorage.setItem('mission-selection-dummy-phone', value), `+91${digits}`);
  await page.goto('/#home', {waitUntil: 'domcontentloaded'});
  await page.reload({waitUntil: 'domcontentloaded'});
  await expect(page).not.toHaveURL(/#signin/);
  signedInPages.add(page);
}
