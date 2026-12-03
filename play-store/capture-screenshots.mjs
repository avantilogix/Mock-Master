// Captures Google Play phone screenshots (1080x1920, 9:16) from a local dummy-login server.
// Start the server on port 3012 (see README in this folder), then run `node play-store/capture-screenshots.mjs`.
import { chromium } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { demoPhone, prepareDemoData } from './prepare-demo-data.mjs';

const base = process.env.BASE_URL || 'http://127.0.0.1:3012';
const output = join(dirname(fileURLToPath(import.meta.url)), 'screenshots');
await mkdir(output, { recursive: true });
await prepareDemoData();

const auth = { Authorization: `Bearer dummy:+91${demoPhone}` };
const [ebook] = await (await fetch(`${base}/api/ebooks`, { headers: auth })).json();
const [freeMaterial] = await (await fetch(`${base}/api/free-materials`, { headers: auth })).json();

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 360, height: 640 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, locale: 'en-IN',
  userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36',
});

const first = await context.newPage();
await first.goto(`${base}/#signin`, { waitUntil: 'domcontentloaded' });
await first.getByLabel('Mobile Number').fill(demoPhone);
await first.getByRole('checkbox', { name: 'CCE' }).check();
await first.getByRole('button', { name: 'Send OTP' }).click();
await first.getByLabel('6-Digit OTP').fill('123456');
await first.getByRole('button', { name: 'Verify and Sign In' }).click();
await first.waitForFunction(() => !location.hash.includes('signin'));
await first.close();

// A fresh page per screen avoids the "leave test" dialog and carried-over scroll positions.
async function shoot(name, hash, prepare) {
  const page = await context.newPage();
  await page.goto(`${base}/#${hash}`, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1500);
  if (prepare) await prepare(page);
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(output, `${name}.png`) });
  console.log(`${name}.png`);
  await page.close();
}

// The app uses smooth scrolling, so use instant jumps to keep captures deterministic.
const scrollToText = (text, gap = 24) => page => page.getByText(text, { exact: true }).first()
  .evaluate((node, offset) => window.scrollTo({ top: node.getBoundingClientRect().top + scrollY - offset, behavior: 'instant' }), gap);
const scrollDown = pixels => page => page.evaluate(distance => window.scrollTo({ top: distance, behavior: 'instant' }), pixels);

async function saveToDownloads(hash) {
  const page = await context.newPage();
  await page.goto(`${base}/#${hash}`, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: /Download|Save/ }).first().click();
  await page.waitForTimeout(3000);
  await page.close();
}

await shoot('01-home', 'home');
await shoot('02-all-courses', 'catalog');
await shoot('03-mock-test', 'test/sample-bank-exam/sample-bank-exam-test-01', async page => {
  await page.getByText('120', { exact: true }).first().click();
  await scrollToText('Question 1 of 5', 24)(page);
});
await shoot('04-progress-reports', 'progress', scrollToText('Mission Performance', 24));
await shoot('05-ebook-reader', `ebook/${ebook.id}`, scrollDown(1150));
await saveToDownloads(`free-material/${freeMaterial.id}`);
await saveToDownloads(`ebook/${ebook.id}`);
await shoot('06-downloads', 'downloads', scrollDown(200));
await browser.close();
