import { test, expect } from '@playwright/test';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {signIn, submitExam} from './helpers.js';
import {installFakeRazorpayCheckout, legacyOrder, payCourse} from './orders.js';

const sharp = createRequire(import.meta.url)('sharp');

test('e-book saving exports the protected PDF through the direct authenticated endpoint', async ({page}) => {
  const downloadBase = 'https://asia-south1-mission-selection-ba819.cloudfunctions.net/api/api';
  const png = await sharp({create: {width: 32, height: 32, channels: 3, background: '#ffffff'}}).png().toBuffer();
  await page.route('**/api/config', route => route.fulfill({json: {dummyLogin: true,
    ebookDownloadBase: downloadBase}}));
  await page.route('**/api/ebooks', route => route.fulfill({json: [{id: 'progress-book', title: 'Book', pages: 1}]}));
  await page.route('**/api/ebooks/progress-book/pages/1', route => route.fulfill({contentType: 'image/png', body: png}));
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let exports = 0;
  let failExport = false;
  await page.route(`${downloadBase}/ebooks/progress-book/download**`, async route => {
    const cors = {'Access-Control-Allow-Origin': 'http://127.0.0.1:3011',
      'Access-Control-Allow-Headers': 'authorization,x-device-id', 'Access-Control-Allow-Methods': 'GET'};
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({status: 204, headers: cors});
      return;
    }
    expect(route.request().headers().authorization).toBe('Bearer diagnostic-test-token');
    expect(route.request().headers()['x-device-id']).toBeTruthy();
    if (failExport) {
      await route.abort('failed');
      return;
    }
    exports++;
    await gate;
    await route.fulfill({headers: cors, json: {url: 'https://storage.example/signed-export.pdf'}});
  });
  await page.route('https://storage.example/signed-export.pdf', route => route.fulfill({
    headers: {'Access-Control-Allow-Origin': 'http://127.0.0.1:3011'},
    contentType: 'application/pdf', body: '%PDF-diagnostic',
  }));
  await page.goto('/privacy.html');
  await page.evaluate(async () => {
    const {firebaseAuth} = await import('/assets/services.js');
    await firebaseAuth();
    const {saveControl} = await import('/assets/saved-content.js?v=merge-resolved-v1');
    const controller = new AbortController();
    window.MissionSelectionDownloads = {
      begin: () => true, append: () => true, finish: () => {}, abort: () => {},
    };
    document.body.replaceChildren(saveControl({
      user: {uid: 'diagnostic', getIdToken: async () => 'diagnostic-test-token'},
      signal: controller.signal, current: () => true,
    }, {type: 'ebook', id: 'progress-book', title: 'Book', pages: 1,
      pagePath: '/ebooks/progress-book/pages', deviceDownloadPath: '/ebooks/progress-book/download'}));
  });
  try {
    await page.getByRole('button', {name: 'Save to Downloads'}).click();
    await expect(page.getByText('Preparing the file for your device…')).toBeVisible();
    await expect.poll(() => exports).toBe(1);
    release();
    await expect(page.getByText(/Saved in Downloads → Saved on this device/)).toBeVisible();
    failExport = true;
    await page.getByRole('button', {name: 'Save to Downloads'}).click();
    await expect(page.getByText('The E-Book export connection was interrupted while the file was being prepared. Please retry.')).toBeVisible();
    const connected = await page.evaluate(async () => (await import('/assets/connection.js')).isConnected());
    expect(connected).toBe(true);
  } finally { release(); }
});

test('PDF reader retains loaded pages when scrolling back and releases them on exit', async ({page}) => {
  await page.goto('/privacy.html');
  await page.evaluate(async () => {
    const {pdfReader} = await import('/assets/ebooks.js?v=pdf-pinch-pan-v1');
    const main = document.createElement('main');
    main.style.width = '500px';
    document.body.replaceChildren(main);
    const controller = new AbortController();
    const canvas = document.createElement('canvas');
    canvas.width = 500;
    canvas.height = 700;
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    const calls = {};
    const revoked = [];
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = url => { revoked.push(url); revoke(url); };
    window.readerTest = {controller, calls, revoked};
    pdfReader(main, {signal: controller.signal, current: () => !controller.signal.aborted}, {
      title: 'Scrolling book', pages: 12,
      getPage: async number => {
        calls[number] = (calls[number] || 0) + 1;
        return blob;
      },
    });
  });
  const secondPage = page.locator('.pdf-page-shell[data-page="2"]');
  await secondPage.scrollIntoViewIfNeeded();
  await expect(secondPage.locator('img')).toBeVisible();
  const originalUrl = await secondPage.locator('img').getAttribute('src');
  const tenthPage = page.locator('.pdf-page-shell[data-page="10"]');
  await tenthPage.scrollIntoViewIfNeeded();
  await expect(tenthPage.locator('img')).toBeVisible();
  await expect(secondPage.locator('img')).toHaveAttribute('src', originalUrl);
  await secondPage.scrollIntoViewIfNeeded();
  await expect(secondPage.locator('img')).toBeVisible();
  expect(await page.evaluate(() => window.readerTest.calls[2])).toBe(1);
  await expect(secondPage.locator('.pdf-page-placeholder')).toHaveCount(0);
  const cleanup = await page.evaluate(() => {
    const state = window.readerTest;
    const loaded = [...document.querySelectorAll('.book-page')].map(image => image.src);
    state.controller.abort();
    return {loaded, released: state.revoked};
  });
  expect(cleanup.loaded.length).toBeGreaterThan(0);
  expect(cleanup.released.sort()).toEqual(cleanup.loaded.sort());
});

function samplePdf(label = 'Sample resource') {
  const content = `BT /F1 18 Tf 72 720 Td (${label}) Tj ET`;
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `5 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`,
  ];
  let document = '%PDF-1.4\n';
  const offsets = [0];
  for (const object of objects) {
    offsets.push(Buffer.byteLength(document));
    document += object;
  }
  const xrefOffset = Buffer.byteLength(document);
  document += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  document += offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  document += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(document);
}

function questionPdf() {
  const content = 'BT /F1 14 Tf 50 750 Td (1. What is 2 + 2?) Tj 0 -25 Td (A. 3) Tj 0 -25 Td (B. 4) Tj 0 -25 Td (Answer: B) Tj ET';
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `5 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`,
  ];
  let document = '%PDF-1.4\n';
  const offsets = [0];
  for (const object of objects) {
    offsets.push(Buffer.byteLength(document));
    document += object;
  }
  const xrefOffset = Buffer.byteLength(document);
  document += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  document += offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  document += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(document);
}

async function swipeLeft(page, target, expectedDot) {
  await expect(page.getByRole('status', {name: 'Opening Mission Selection'})).toBeHidden();
  await target.scrollIntoViewIfNeeded();
  const touch = await page.context().newCDPSession(page);
  await touch.send('Emulation.setTouchEmulationEnabled', {enabled: true, maxTouchPoints: 1});
  const bounds = await target.boundingBox();
  const y = bounds.y + bounds.height / 2;
  await touch.send('Input.dispatchTouchEvent', {type: 'touchStart',
    touchPoints: [{x: bounds.x + bounds.width * .8, y}]});
  for (const fraction of [.65, .5, .35, .2]) {
    await touch.send('Input.dispatchTouchEvent', {type: 'touchMove',
      touchPoints: [{x: bounds.x + bounds.width * fraction, y}]});
  }
  await touch.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
  await expect(expectedDot).toHaveAttribute('aria-current', 'true');
  await touch.send('Emulation.setTouchEmulationEnabled', {enabled: false});
  await touch.detach();
}

test('startup splash waits only for authentication and clears for sign-in and navigation', async ({page}) => {
  await page.setViewportSize({width: 320, height: 740});
  await page.emulateMedia({reducedMotion: 'reduce'});
  let releaseAuth;
  const ready = new Promise(resolve => { releaseAuth = resolve; });
  await page.route('**/api/config', async route => { await ready; await route.continue(); });
  await page.goto('/#signin', {waitUntil: 'domcontentloaded'});
  const splash = page.getByRole('status', {name: 'Opening Mission Selection'});
  const logo = splash.getByRole('img', {name: 'Mission Selection logo'});
  await expect(splash).toBeVisible();
  await expect(logo).toBeVisible();
  await expect(splash.getByText('With you until the selection')).toBeVisible();
  await expect.poll(() => logo.evaluate(image => image.complete && image.naturalWidth > 0)).toBe(true);
  const bounds = await logo.boundingBox();
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(320);
  releaseAuth();
  await expect(page.getByLabel('Mobile Number')).toBeVisible();
  await expect(splash).toBeHidden();
  await page.getByLabel('Mobile Number').fill('98765 43210');
  await page.getByRole('checkbox', {name: 'CCE'}).check();
  await page.getByRole('button', {name: 'Send OTP'}).click();
  await page.getByLabel('6-Digit OTP').fill('123456');
  await page.getByRole('button', {name: 'Verify and Sign In'}).click();
  await expect(page).not.toHaveURL(/#signin/);
  await page.getByRole('link', {name: 'Notifications'}).click();
  await expect(page).toHaveURL(/#notifications$/);
  await expect(splash).toBeHidden();
  await page.reload({waitUntil: 'domcontentloaded'});
  await expect(splash).toBeHidden({timeout: 5000});
  await expect(page.getByRole('heading', {name: 'Notifications'})).toBeVisible();
});

test('startup authentication failure dismisses the logo and allows sign-in initialization retry', async ({page}) => {
  let first = true;
  await page.route('**/api/config', route => {
    if (!first) return route.continue();
    first = false;
    return route.fulfill({status: 503, json: {error: 'Temporarily unavailable'}});
  });
  await page.goto('/');
  await expect(page.getByRole('status', {name: 'Opening Mission Selection'})).toBeHidden();
  await expect(page.getByText('Phone sign-in could not load.', {exact: true})).toBeVisible();
  await page.getByRole('button', {name: 'Retry Sign-In', exact: true}).click();
  await expect(page.getByLabel('Mobile Number')).toBeVisible();
  await expect(page.getByText('Phone sign-in could not load.', {exact: true})).toHaveCount(0);
});

test('OTP resend and phone-number change are separate actions', async ({page}) => {
  await page.goto('/#signin', {waitUntil: 'domcontentloaded'});
  await page.getByLabel('Mobile Number').fill('98765 43210');
  await page.getByRole('checkbox', {name: 'CCE'}).check();
  const sendOtp = page.getByRole('button', {name: 'Send OTP', exact: true});
  await expect(sendOtp.locator('.button-icon')).toHaveCount(1);
  await sendOtp.click();

  const changeNumber = page.getByRole('button', {name: 'Change Number', exact: true});
  const resendOtp = page.getByRole('button', {name: 'Resend OTP', exact: true});
  await expect(changeNumber).toBeVisible();
  await expect(changeNumber.locator('.button-icon')).toHaveCount(1);
  await expect(resendOtp.locator('.button-icon')).toHaveCount(1);
  await changeNumber.click();
  await expect(page.getByLabel('Mobile Number')).toBeVisible();
  await page.getByRole('button', {name: 'Send OTP'}).click();

  await page.getByRole('button', {name: 'Resend OTP', exact: true}).click();
  await expect(page.locator('#auth-form .status')).toContainText('A new code has been sent.');
  await page.getByLabel('6-Digit OTP').fill('123456');
  await page.getByRole('button', {name: 'Verify and Sign In'}).click();
  await expect(page).not.toHaveURL(/#signin/);
  await page.goto('/#profile');
  for (const label of ['Sign Out', 'Disable My Account']) {
    await expect(page.getByRole('button', {name: label, exact: true}).locator('.button-icon')).toHaveCount(1);
  }
});

for (const [role, phone] of [['student', '98765 43210'], ['admin', '99999 99999']]) {
  test(`cold mobile Home startup stays within 3000 ms for ${role}`, async ({page, context}) => {
    await page.setViewportSize({width: 390, height: 844});
    await context.addInitScript(phone => {
      localStorage.setItem('mission-selection-dummy-phone', `+91${phone.replace(/\s/g, '')}`);
      const observer = new MutationObserver(() => {
        if (document.body && !document.body.classList.contains('app-starting') &&
            document.querySelector('#main[data-page="home"] .shortcut-grid')) {
          observer.disconnect();
          requestAnimationFrame(() => requestAnimationFrame(() => performance.mark('home-visible')));
        }
      });
      observer.observe(document, {subtree: true, childList: true, attributes: true});
    }, phone);
    const mobile = await context.newCDPSession(page);
    await mobile.send('Network.enable');
    await mobile.send('Network.emulateNetworkConditions', {
      offline: false, latency: 100, downloadThroughput: 1_250_000, uploadThroughput: 625_000,
    });
    await mobile.send('Emulation.setCPUThrottlingRate', {rate: 4});
    await page.goto('/', {waitUntil: 'domcontentloaded'});
    await expect(page.getByRole('heading', {name: 'Quick Access', exact: true})).toBeVisible();
    await expect(page.getByRole('status', {name: 'Opening Mission Selection'})).toBeHidden();
    await expect.poll(() => page.evaluate(() => performance.getEntriesByName('home-visible').length)).toBe(1);
    const elapsed = await page.evaluate(() => performance.getEntriesByName('home-visible')[0].startTime);
    expect(elapsed, `${role} Home visible after ${Math.round(elapsed)} ms`).toBeLessThanOrEqual(3000);
    console.log(`${role} cold Home startup: ${Math.round(elapsed)} ms (100 ms RTT, 10 Mbps, 4x CPU slowdown)`);
  });

  test(`mobile app launch opens Home for ${role} after sign-in and session restoration`, async ({page}) => {
    await page.setViewportSize({width: 390, height: 844});
    await signIn(page, phone);
    await expect(page).toHaveURL(/#home$/);
    await expect(page.getByRole('heading', {name: 'Quick Access', exact: true})).toBeVisible();
    const nav = page.locator('#nav');
    await expect(nav.getByRole('link', {name: 'Admin', exact: true})).toHaveCount(role === 'admin' ? 1 : 0);
    if (role === 'admin') {
      await nav.getByRole('link', {name: 'Admin', exact: true}).click();
      await expect(page.getByRole('heading', {name: 'Admin workspace', exact: true})).toBeVisible();
    } else {
      await nav.getByRole('link', {name: 'Downloads', exact: true}).click();
      await expect(page).toHaveURL(/#downloads$/);
    }
    let releaseAuth;
    let releaseProfile;
    const authReady = new Promise(resolve => { releaseAuth = resolve; });
    const profileReady = new Promise(resolve => { releaseProfile = resolve; });
    await page.route('**/api/config', async route => { await authReady; await route.continue(); });
    await page.route('**/api/me', async route => { await profileReady; await route.continue(); });
    try {
      await page.goto('/', {waitUntil: 'domcontentloaded'});
      const splash = page.getByRole('status', {name: 'Opening Mission Selection'});
      await expect.poll(() => page.evaluate(() => performance.now())).toBeGreaterThan(1200);
      await expect(splash).toBeVisible();
      await expect(page.locator('.auth-layout')).toHaveCount(0);
      const loadingProfile = page.waitForRequest(request => request.url().endsWith('/api/me'));
      releaseAuth();
      await loadingProfile;
      await expect(splash).toBeVisible();
      await expect(page.locator('.auth-layout')).toHaveCount(0);
      await expect(page.getByText(/Preparing.*sign.in|Preparing your account|You’re signed in/i)).toHaveCount(0);
      releaseProfile();
      await expect(splash).toBeHidden();
    } finally {
      releaseAuth();
      releaseProfile();
    }
    await expect(page).toHaveURL(/#home$/);
    await expect(page.getByRole('heading', {name: 'Quick Access', exact: true})).toBeVisible();
    await expect(nav.getByRole('link', {name: 'Home', exact: true})).toHaveAttribute('aria-current', 'page');
    await page.goto('/#catalog');
    await page.reload();
    await expect(page).toHaveURL(/#catalog$/);
    await expect(page.getByRole('heading', {name: 'All courses', exact: true})).toBeVisible();
  });
}

test('deferred page errors are visible and can be retried', async ({page}) => {
  let fail = true;
  await page.route('**/assets/admin.js?*', route => fail ?
    route.fulfill({status: 503, body: 'Temporarily unavailable'}) : route.continue());
  await signIn(page, '99999 99999');
  await page.locator('#nav').getByRole('link', {name: 'Admin', exact: true}).click();
  await expect(page.getByText('Something went wrong. Please try again.', {exact: true})).toBeVisible();
  fail = false;
  await page.getByRole('button', {name: 'Try Again', exact: true}).click();
  await expect(page.getByRole('button', {name: /^Courses Course list/})).toBeVisible();
});

test('leaving a deferred page before it loads does not replace Home later', async ({page}) => {
  await signIn(page);
  let release;
  const ready = new Promise(resolve => { release = resolve; });
  await page.route('**/assets/engagement.js?*', async route => { await ready; await route.continue(); });
  const requested = page.waitForRequest(request => request.url().includes('/assets/engagement.js?'));
  await page.getByRole('link', {name: /YouTube Videos Watch focused lessons/}).click();
  await requested;
  await page.locator('#nav').getByRole('link', {name: 'Home', exact: true}).click();
  release();
  await page.evaluate(() => import('/assets/engagement.js?v=page-navigation-v1').then(() => null));
  await expect(page.locator('#main')).toHaveAttribute('data-page', 'home');
  await expect(page.getByRole('heading', {name: 'Quick Access', exact: true})).toBeVisible();
  await expect(page.getByRole('heading', {name: 'YouTube videos', exact: true})).toHaveCount(0);
});

test('navigation requires sign-in and About uses the application logo', async ({page}) => {
  await page.setViewportSize({width: 390, height: 800});
  await page.goto('/#home', {waitUntil: 'domcontentloaded'});
  const nav = page.locator('#nav');
  await expect(page.getByLabel('Mobile Number')).toBeVisible();
  await expect(nav).toBeHidden();
  await page.getByLabel('Mobile Number').fill('98765 43210');
  await page.getByRole('checkbox', {name: 'CCE'}).check();
  await page.getByRole('button', {name: 'Send OTP'}).click();
  await expect(nav).toBeHidden();
  await page.getByLabel('6-Digit OTP').fill('123456');
  await page.getByRole('button', {name: 'Verify and Sign In'}).click();
  await expect(page).not.toHaveURL(/#signin/);
  for (const label of ['Home', 'All Courses', 'My Courses', 'Downloads', 'Profile']) {
    await expect(nav.getByRole('link', {name: label, exact: true})).toBeVisible();
  }
  await page.reload({waitUntil: 'domcontentloaded'});
  await expect(nav.getByRole('link', {name: 'Profile'})).toBeVisible();
  await page.goto('/#about');
  const logo = page.locator('.about-hero').getByRole('img', {name: 'Mission Selection logo'});
  await expect(logo).toBeVisible();
  await expect.poll(() => logo.evaluate(image => image.complete && image.naturalWidth > 0)).toBe(true);
  await page.goto('/#profile');
  await page.getByRole('button', {name: 'Sign Out'}).click();
  await expect(page.getByLabel('Mobile Number')).toBeVisible();
  await expect(nav).toBeHidden();
  await page.setViewportSize({width: 1024, height: 800});
  await expect(nav).toBeHidden();
});

test('test series tiles have a consistent collapsed height and expand only overflowing text', async ({page}) => {
  const description = 'Detailed course material for competitive examinations. '.repeat(12);
  await page.route('**/api/courses', route => route.fulfill({json: [
    {id: 'short-tile', title: 'Short course', description: 'Short description.', price: 10000},
    {id: 'long-tile', title: 'Long course', description, price: 20000},
    {id: 'owned-tile', title: 'Purchased course', description: 'Owned.', price: 10000},
  ]}));
  await page.route('**/api/me', async route => {
    const response = await route.fetch();
    if (route.request().method() !== 'GET' || !response.ok()) return route.fulfill({response});
    await route.fulfill({response, json: {...await response.json(), purchases: ['owned-tile']}});
  });
  await page.route('**/api/courses/owned-tile', route => route.fulfill({json:
    {tests: [], books: [], videos: [], folders: []}}));
  await page.route('**/api/content/current-affairs', route => route.fulfill({json: [
    {id: 'dated', title: 'Dated', publishedAt: '2025-07-25'},
  ]}));
  await signIn(page);
  await page.goto('/#test-series');
  const short = page.locator('.library-preview').filter({hasText: 'Short course'});
  const long = page.locator('.library-preview').filter({hasText: 'Long course'});
  for (const width of [320, 390, 1024]) {
    await page.setViewportSize({width, height: 800});
    await expect(short).toBeVisible();
    await expect(long.getByRole('button', {name: 'Read more about Long course'})).toBeVisible();
    await expect(short.getByRole('button', {name: 'Read more about Short course'})).toBeHidden();
    expect((await short.boundingBox()).height).toBe(176);
    expect((await long.boundingBox()).height).toBe(176);
    expect((await page.getByRole('button', {name: 'Open tests for Purchased course'}).boundingBox()).height).toBe(176);
    const bounds = await long.boundingBox();
    for (const control of [long.getByRole('button', {name: 'Read more about Long course'}), long.getByRole('link')]) {
      const box = await control.boundingBox();
      expect(box.y + box.height).toBeLessThanOrEqual(bounds.y + bounds.height);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  }
  await long.getByRole('button', {name: 'Read more about Long course'}).click();
  await expect(long.getByRole('button', {name: 'Show less about Long course'})).toHaveAttribute('aria-expanded', 'true');
  expect((await long.boundingBox()).height).toBeGreaterThan(176);
  expect(await long.locator('.tile-summary').evaluate(node => node.scrollHeight <= node.clientHeight + 1)).toBe(true);
  await long.getByRole('button', {name: 'Show less about Long course'}).click();
  expect((await long.boundingBox()).height).toBe(176);
  await page.goto('/#current-affairs');
  await page.getByRole('button', {name: '2025', exact: true}).click();
  expect((await page.getByRole('button', {name: /July-2025/}).boundingBox()).height).toBe(176);
});

test('test series folders preserve first attempt scores without an Attempts button', async ({page}) => {
  await page.route('**/api/courses', route => route.fulfill({json: [
    {id: 'folder-course', title: 'Folder course', description: 'Owned course', price: 10000},
    {id: 'locked-course', title: 'Locked course', description: 'Not purchased', price: 10000},
  ]}));
  await page.route('**/api/me', async route => {
    const response = await route.fetch();
    if (route.request().method() !== 'GET' || !response.ok()) return route.fulfill({response});
    await route.fulfill({response, json: {...await response.json(), purchases: ['folder-course']}});
  });
  await page.route('**/api/courses/folder-course', route => route.fulfill({json: {
    books: [], videos: [], folders: [
      {id: 'parent', name: 'Subject', kind: 'tests'},
      {id: 'child', name: 'Chapter', parentId: 'parent', kind: 'tests'},
      {id: 'empty', name: 'Empty folder', kind: 'tests'},
    ],
    tests: [
      {id: 'root-test', title: 'Root mock', live: false, questionCount: 2,
        firstAttempt: {score: 1, maxMarks: 2}},
      {id: 'live-test', title: 'Finished live', folderId: 'child', live: true,
        startsAt: '2020-01-01T10:00:00Z', expiresAt: '2020-01-01T11:00:00Z', durationMinutes: 60,
        questionCount: 4, firstAttempt: {score: 3, maxMarks: 4}},
      {id: 'upcoming', title: 'Upcoming live', folderId: 'child', live: true,
        startsAt: '2099-01-01T10:00:00Z', expiresAt: '2099-01-01T11:00:00Z', durationMinutes: 60,
        questionCount: 10},
    ],
  }}));
  await page.route('**/api/tests/live-test/leaderboard', route => route.fulfill({json: {
    title: 'Finished live', expiresAt: '2020-01-01T11:00:00Z', participants: 2,
    rows: [
      {rank: 1, name: 'Bhavin Patel', score: 4, maxMarks: 4, elapsedSeconds: 60, attempts: 1, isCurrentUser: false},
      {rank: 2, name: 'Aarav Sharma', score: 3, maxMarks: 4, elapsedSeconds: 90, attempts: 1, isCurrentUser: true},
    ],
  }}));
  await signIn(page);
  await page.goto('/#test-series');
  await expect(page.locator('.library-preview').filter({hasText: 'Locked course'})).toBeVisible();
  await page.getByRole('button', {name: 'Open tests for Folder course'}).click();
  const rootEntry = page.getByRole('button', {name: 'Open test Root mock, 2 questions'});
  await expect(rootEntry).toBeVisible();
  await rootEntry.click();
  const root = page.locator('.test-folder-card').filter({hasText: 'Root mock'});
  await expect(root.getByRole('button', {name: /Leaderboard: Available for live tests only/})).toBeDisabled();
  await expect(root.getByText('2 questions')).toBeVisible();
  await expect(root.getByText('First attempt: 1/2')).toBeVisible();
  await expect(root.getByRole('button', {name: 'Attempts'})).toHaveCount(0);
  await expect(root.getByRole('link', {name: 'Start test'})).toHaveAttribute('href', '#test/folder-course/root-test');
  const detailBack = page.locator('.test-folder-detail-back');
  await expect(detailBack).toHaveAccessibleName('Back to tests');
  await expect(detailBack.locator('.line-icon')).toBeVisible();
  await expect(detailBack).not.toContainText('Back to tests');
  await detailBack.click();
  await page.getByRole('button', {name: /Open folder Empty folder/}).click();
  await expect(page.getByText('No tests in this folder yet.')).toBeVisible();
  await page.locator('.page-heading-row').getByRole('link', {name: 'Back'}).click();
  await page.getByRole('button', {name: /Open folder Subject/}).click();
  await page.getByRole('button', {name: /Open folder Chapter/}).click();
  await expect(page.getByRole('heading', {name: 'Chapter'})).toBeFocused();
  await page.getByRole('button', {name: 'Open test Upcoming live, 10 questions'}).click();
  await expect(page.locator('.test-folder-card').filter({hasText: 'Upcoming live'})
    .getByRole('button', {name: /Leaderboard: Available after the live test ends/})).toBeDisabled();
  await page.locator('.test-folder-detail-back').click();
  const liveEntry = page.getByRole('button', {name: 'Open test Finished live, 4 questions'});
  await expect(liveEntry).toBeVisible();
  await liveEntry.click();
  const live = page.locator('.test-folder-card').filter({hasText: 'Finished live'});
  await expect(live.getByText('4 questions')).toBeVisible();
  await expect(live.getByRole('link', {name: 'Leaderboard'}))
    .toHaveAttribute('href', '#leaderboard/folder-course/live-test');
  for (const width of [320, 1024]) {
    await page.setViewportSize({width, height: 800});
    await expect(live.getByRole('link', {name: 'Leaderboard'})).toBeVisible();
    await expect(live.getByText('First attempt: 3/4')).toBeVisible();
    await expect(live.getByRole('button', {name: 'Attempts'})).toHaveCount(0);
    await expect(live.getByRole('link', {name: 'Start test'})).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  }
  await live.getByRole('link', {name: 'Leaderboard'}).click();
  await expect(page.getByRole('heading', {name: 'Final Rankings'})).toBeVisible();
  await expect(page.locator('.leaderboard-podium')).toContainText('Bhavin Patel');
  await expect(page.locator('.leaderboard-list')).toContainText('Bhavin Patel');
  await expect(page.locator('.leaderboard-list')).toContainText('Aarav Sharma (You)');
});

test('video tiles use compact previews and an accessible landscape icon', async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  await page.route('**/api/videos/accessible', route => route.fulfill({json: [
    {id: 'video-one', title: 'Video one', videoId: 'abcdefghijk', description: 'A short lesson.'},
    {id: 'video-two', title: 'Video two', videoId: 'lmnopqrstuv', description: 'Long lesson. '.repeat(40)},
  ]}));
  await page.route('**/vi/*/mqdefault.jpg', route => route.fulfill({
    contentType: 'image/png',
    body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL+0AAAAASUVORK5CYII=', 'base64'),
  }));
  await page.route('**/youtube-nocookie.com/**', route => route.abort());
  await signIn(page);
  await page.goto('/#videos');
  const cards = page.locator('.video-card');
  await expect(cards).toHaveCount(2);
  for (const card of await cards.all()) expect((await card.boundingBox()).height).toBe(176);
  const rotate = cards.first().getByRole('button', {name: 'Rotate for landscape'});
  await expect(rotate).toBeVisible();
  expect(await rotate.textContent()).toBe('');
  const rotateBox = await rotate.boundingBox();
  const cardBox = await cards.first().boundingBox();
  expect(rotateBox.x + rotateBox.width).toBeGreaterThan(cardBox.x + cardBox.width * .8);
  await expect(cards.first().getByRole('button', {name: 'Read more about Video one'})).toBeHidden();
  await cards.nth(1).getByRole('button', {name: 'Read more about Video two'}).click();
  expect((await cards.nth(1).boundingBox()).height).toBeGreaterThan(176);
  await cards.first().getByRole('button', {name: 'Play Video one'}).click();
  await expect(cards.first().locator('iframe')).toHaveAttribute('src', /abcdefghijk\?autoplay=1/);
  expect((await cards.first().locator('.video-frame').boundingBox()).width).toBeGreaterThan(300);
  await page.evaluate(() => {
    HTMLElement.prototype.requestFullscreen = function() { return Promise.resolve(); };
  });
  await cards.nth(1).getByRole('button', {name: 'Rotate for landscape'}).click();
  await expect(cards.nth(1).locator('iframe')).toHaveAttribute('src', /lmnopqrstuv/);
  await expect(cards.nth(1).getByRole('status')).toContainText(/Fullscreen opened|Landscape mode enabled/);
});

test('home course descriptions expand inside their tile', async ({page}) => {
  const description = 'Detailed information about this course. '.repeat(15);
  await page.route('**/api/courses', route => route.fulfill({json: [
    {id: 'home-long', title: 'Long home course', description, price: 10000, expired: false},
  ]}));
  await page.route('**/api/me', async route => {
    const response = await route.fetch();
    if (route.request().method() !== 'GET' || !response.ok()) return route.fulfill({response});
    await route.fulfill({response, json: {...await response.json(), purchases: []}});
  });
  await signIn(page);
  await page.goto('/#home');
  const card = page.locator('.home-course-section .card');
  await card.getByRole('button', {name: 'Read more about Long home course'}).click();
  await expect(page).toHaveURL(/#home$/);
  await expect(card.getByRole('button', {name: 'Show less about Long home course'})).toBeVisible();
  expect(await card.locator('.tile-summary').evaluate(node => node.scrollHeight <= node.clientHeight + 1)).toBe(true);
});

test('profile groups learning, community, security and about links', async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  await signIn(page);
  await page.goto('/#profile');
  await expect(page.getByRole('heading', {name: 'Profile', exact: true})).toBeVisible();
  const headings = page.locator('#main > section > h2');
  await expect(headings).toHaveText(['Account', 'My Learning', 'Community', 'Account & Security', 'About & Legal']);
  await page.getByRole('button', {name: 'Edit profile'}).click();
  await expect(page.getByLabel('Display Name')).toBeVisible();
  await page.getByRole('button', {name: 'Cancel', exact: true}).click();
  await expect(page.getByRole('link', {name: /Your Orders/})).toHaveAttribute('href', '#orders');
  await expect(page.getByRole('button', {name: 'Change Password'})).toBeVisible();
  await expect(page.getByRole('button', {name: 'Sign Out'})).toBeVisible();
  await expect(page.getByRole('link', {name: /About Us/})).toHaveAttribute('href', '#about');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test('Your Orders opens approved course receipts and returns to Profile', async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  let receipts = [{course: 'course-one', title: 'Sample course', amount: 12500, reference: 'UPI123'}];
  let requests = 0;
  await page.route('**/api/receipts', route => {
    requests++;
    return route.fulfill({json: receipts});
  });
  await page.route('**/api/courses/course-one/receipt.pdf', route => route.fulfill({
    contentType: 'application/pdf', body: samplePdf(),
  }));
  await signIn(page);
  await page.goto('/#profile');
  await expect(page.getByRole('link', {name: /Your Orders/})).toHaveClass(/profile-menu-row/);
  expect(requests).toBe(0);
  await page.getByRole('link', {name: /Your Orders/}).click();
  await expect(page).toHaveURL(/#orders$/);
  await expect(page.getByRole('heading', {name: 'Your Orders'}).last()).toBeVisible();
  const order = page.locator('.receipt-row');
  await expect(order).toContainText('Sample course');
  await expect(order).toContainText('125.00');
  await expect(order).toContainText('UPI123');
  await order.getByRole('button', {name: 'Download Receipt'}).click();
  await expect(order.getByRole('status')).toHaveText(/Saved in Downloads → Saved on this device/);
  await page.locator('.header-page-back').click();
  await expect(page).toHaveURL(/#profile$/);
  receipts = [];
  await page.getByRole('link', {name: /Your Orders/}).click();
  await expect(page.getByText('Approved course receipts will appear here.')).toBeVisible();
});

test('disabling an account requires confirmation and reports errors', async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  let attempts = 0;
  await page.route('**/api/me/disable', route => {
    attempts++;
    return attempts === 1 ? route.fulfill({status: 500, json: {error: 'Unable to disable account.'}}) :
      route.fulfill({status: 204});
  });
  await signIn(page);
  await page.goto('/#profile');
  const open = page.getByRole('button', {name: 'Disable My Account'});
  const dialog = page.getByRole('dialog', {name: 'Disable your account?'});
  await open.click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('contact support to reactivate');
  await expect(dialog.getByRole('button', {name: 'Cancel'})).toBeFocused();
  await dialog.getByRole('button', {name: 'Cancel'}).click();
  await expect(dialog).toBeHidden();
  expect(attempts).toBe(0);
  await open.click();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  expect(attempts).toBe(0);
  await open.click();
  await dialog.getByRole('button', {name: 'Disable Account', exact: true}).click();
  await expect(dialog.getByRole('status')).toContainText('Something went wrong. Please try again later.');
  expect(attempts).toBe(1);
  await dialog.getByRole('button', {name: 'Disable Account', exact: true}).click();
  await expect(page.getByLabel('Mobile Number')).toBeVisible();
  expect(attempts).toBe(2);
  await expect(page.locator('#nav')).toBeHidden();
});

test('disabled accounts are signed out and shown support contacts at sign-in', async ({page, request}) => {
  const phone = `8${String(Date.now() % 1000000000).padStart(9, '0')}`;
  const phoneNumber = `+91${phone}`;
  const token = {Authorization: `Bearer dummy:${phoneNumber}`};
  await signIn(page, phone);
  await page.goto('/#profile');
  await page.getByRole('button', {name: 'Disable My Account'}).click();
  await page.getByRole('dialog', {name: 'Disable your account?'}).getByRole('button', {name: 'Disable Account', exact: true}).click();
  await expect(page).toHaveURL(/#signin$/);
  await expect(page.getByLabel('Mobile Number')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('mission-selection-dummy-phone'))).toBeNull();
  const denied = await request.get('/api/me', {headers: token});
  expect(denied.status()).toBe(403);
  expect((await denied.json()).code).toBe('account-disabled');
  await page.getByLabel('Mobile Number').fill(phone);
  await page.getByRole('button', {name: 'Send OTP'}).click();
  await page.getByLabel('6-Digit OTP').fill('123456');
  await page.getByRole('button', {name: 'Verify and Sign In'}).click();
  await expect(page.getByText('Your account is disabled. Kindly contact the Support Team.')).toBeVisible();
  await expect(page.getByRole('link', {name: 'missionselection@gmail.com'})).toHaveAttribute('href', 'mailto:missionselection@gmail.com');
  await expect(page.getByRole('link', {name: '+91 8347575241'})).toHaveAttribute('href', 'tel:+918347575241');
  await expect(page.locator('#nav')).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('mission-selection-dummy-phone'))).toBeNull();
  await page.evaluate(number => localStorage.setItem('mission-selection-dummy-phone', number), phoneNumber);
  await page.goto('/#home');
  await page.reload();
  await expect(page.getByText('Your account is disabled. Kindly contact the Support Team.')).toBeVisible();
  await expect(page).toHaveURL(/#signin$/);
  expect(await page.evaluate(() => localStorage.getItem('mission-selection-dummy-phone'))).toBeNull();
});

test('account verification failure does not keep a signed-in session', async ({page}) => {
  await page.goto('/#signin');
  let checks = 0;
  await page.route('**/api/me', route => {
    checks++;
    return route.fulfill({status: 503, json: {error: 'Account verification unavailable.'}});
  });
  await page.getByLabel('Mobile Number').fill('98765 43215');
  await page.getByRole('checkbox', {name: 'CCE'}).check();
  await page.getByRole('button', {name: 'Send OTP'}).click();
  await page.getByLabel('6-Digit OTP').fill('123456');
  await page.getByRole('button', {name: 'Verify and Sign In'}).click();
  await expect.poll(() => checks).toBeGreaterThan(0);
  await expect(page.getByText('Something went wrong. Please try again later.')).toBeVisible();
  await expect(page.getByLabel('Mobile Number')).toBeVisible();
  await expect(page.locator('#nav')).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('mission-selection-dummy-phone'))).toBeNull();
});

test('learner course tiles hide expired courses and show owned expiry dates', async ({page, request}) => {
  await page.setViewportSize({width: 390, height: 844});
  const courses = [
    {id: 'active-owned', title: 'Active owned', price: 12000, description: 'Active', expiresOn: '2028-02-29', expired: false},
    {id: 'expired-owned', title: 'Expired owned', price: 12000, description: 'Expired', expiresOn: '2026-01-01', expired: true},
    {id: 'active-other', title: 'Active other', price: 12000, description: 'Other', expiresOn: '2028-02-29', expired: false},
  ];
  await page.route('**/api/courses', route => route.fulfill({json: courses}));
  await page.route('**/api/my-courses', route => route.fulfill({json: courses.filter(course => course.id !== 'active-other')}));
  await page.route('**/api/me', async route => {
    const response = await route.fetch();
    if (route.request().method() !== 'GET' || !response.ok()) return route.fulfill({response});
    await route.fulfill({response, json: {...await response.json(), purchases: ['active-owned', 'expired-owned']}});
  });
  await signIn(page);
  for (const hash of ['#home', '#catalog', '#my-courses']) {
    await page.goto(`/${hash}`);
    await expect(page.getByText('Active owned', {exact: true}).first()).toBeVisible();
    await expect(page.getByText('Expired owned', {exact: true})).toHaveCount(0);
    await expect(page.getByText('Access closed', {exact: true})).toHaveCount(0);
    const tile = page.locator(hash === '#catalog' ? '.catalog-course-card' : '.card')
      .filter({hasText: 'Active owned'}).first();
    await expect(tile.getByText(/Expires on .*2028/)).toBeVisible();
    const expiry = await tile.locator('.course-expiry').boundingBox();
    const bounds = await tile.boundingBox();
    expect(expiry.x + expiry.width).toBeGreaterThan(bounds.x + bounds.width / 2);
  }
  await page.goto('/#test-series');
  await expect(page.getByText('Expired owned', {exact: true})).toHaveCount(0);
  await page.goto('/#course/expired-owned');
  await expect(page.getByText('This course is no longer listed in the catalog.').first()).toBeVisible();
  const student = {Authorization: 'Bearer dummy:+919876543210'};
  const admin = {Authorization: 'Bearer dummy:+919999999999'};
  expect((await request.get('/api/admin/courses', {headers: student})).status()).toBe(403);
  expect((await request.get('/api/admin/courses', {headers: admin})).status()).toBe(200);
});

test('free material cards stay compact and reader back opens its parent', async ({page}) => {
  await page.setViewportSize({width: 320, height: 844});
  const longTitle = 'Very long study material title '.repeat(8).trim();
  await page.route('**/api/free-materials/workspace', route => route.fulfill({json: {folders: [], items: [
    {id: 'one', title: 'One material', pages: 1, downloadsEnabled: false},
    {id: 'long', title: longTitle, pages: 3, downloadsEnabled: true},
  ]}}));
  await page.route('**/api/free-materials/one', route => route.fulfill({json:
    {id: 'one', title: 'One material', pages: 1, downloadsEnabled: false}}));
  await signIn(page);
  await page.goto('/#free-materials');
  const card = page.locator('#main .card').filter({hasText: 'One material'});
  const long = page.locator('#main .card').filter({hasText: longTitle});
  await expect(card).toBeVisible();
  expect((await card.boundingBox()).height).toBeCloseTo(176, 2);
  expect((await long.boundingBox()).height).toBeCloseTo(176, 2);
  await expect(card.getByRole('button', {name: 'Read more about One material'})).toBeHidden();
  const readMore = long.getByRole('button', {name: `Read more about ${longTitle}`});
  await expect(readMore).toBeVisible();
  const bounds = await long.boundingBox();
  const viewPdf = long.getByRole('link', {name: 'View PDF'});
  await expect(viewPdf).toBeVisible();
  await expect(viewPdf).toHaveAttribute('href', '#free-material/long');
  await expect(viewPdf.locator('svg')).toBeVisible();
  const viewBounds = await viewPdf.boundingBox();
  const cardBounds = await long.boundingBox();
  expect(viewBounds.x + viewBounds.width).toBeLessThanOrEqual(cardBounds.x + cardBounds.width);
  expect(viewBounds.x + viewBounds.width).toBeGreaterThan(cardBounds.x + cardBounds.width - 56);
  expect(viewBounds.y).toBeLessThan(cardBounds.y + 20);
  const titleBounds = await long.locator('.tile-expandable').boundingBox();
  expect(viewBounds.y + viewBounds.height).toBeLessThan(titleBounds.y + titleBounds.height);
  for (const control of [readMore, viewPdf, long.getByRole('button', {name: 'Download'})]) {
    const box = await control.boundingBox();
    expect(box.y + box.height).toBeLessThanOrEqual(bounds.y + bounds.height);
  }
  await readMore.click();
  expect((await long.boundingBox()).height).toBeGreaterThan(176);
  await page.setViewportSize({width: 1024, height: 844});
  expect((await card.boundingBox()).width).toBeLessThanOrEqual(448);
  await page.setViewportSize({width: 390, height: 844});
  await page.evaluate(() => { location.hash = '#catalog'; });
  await expect(page).toHaveURL(/#catalog$/);
  await page.evaluate(() => { location.hash = '#free-material/one'; });
  await expect(page.locator('.site-header').getByRole('heading', {name: 'One material'})).toBeVisible();
  const back = page.locator('.site-header').getByRole('button', {name: 'Back to Free study material'});
  await expect(back).toBeVisible();
  await back.click();
  await expect(page).toHaveURL(/#free-materials$/);
});

test('free material reader omits missing download controls without displaying null', async ({page}) => {
  for (const enabled of [false, true]) {
    const id = enabled ? 'reader-enabled' : 'reader-disabled';
    await page.route(`**/api/free-materials/${id}`, route => route.fulfill({json:
      {id, title: 'Reader test', pages: 1, downloadsEnabled: enabled}}));
    await page.route(`**/api/free-materials/${id}/pages/1`, route => route.fulfill({
      contentType: 'image/png',
      body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'),
    }));
    if (!enabled) await signIn(page);
    await page.goto(`/#free-material/${id}`);
    await expect(page.locator('.pdf-reader-pages img').first()).toBeVisible();
    await expect(page.locator('#main')).not.toContainText('null');
    await expect(page.getByRole('button', {name: 'Download', exact: true})).toHaveCount(enabled ? 1 : 0);
  }
});

test('book reader does not display null when there is no cover gallery', async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  await page.route('**/api/courses/material-course', route => route.fulfill({json: {
    books: [{id: 'material-book', title: 'Chapter notes', pages: 1}],
    videos: [], tests: [], messages: [], folders: [],
  }}));
  await page.route('**/api/books/material-book/pages/1', route => route.fulfill({
    contentType: 'image/png',
    body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'),
  }));
  await signIn(page);
  await page.goto('/#book/material-course/material-book');
  await expect(page.locator('.site-header').getByRole('heading', {name: 'Chapter notes'})).toBeVisible();
  await expect(page.locator('#main')).not.toContainText('null');
  await expect(page.locator('.book-reader .book-page')).toBeVisible();
});

test('study material reader and native Back return to the containing chapter', async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  await page.route('**/api/courses', route => route.fulfill({json: [
    {id: 'material-course', title: 'Materials course', price: 10000, expired: false},
  ]}));
  await page.route('**/api/my-courses', route => route.fulfill({json: [
    {id: 'material-course', title: 'Materials course', price: 10000, expired: false},
  ]}));
  await page.route('**/api/me', async route => {
    const response = await route.fetch();
    if (route.request().method() !== 'GET' || !response.ok()) return route.fulfill({response});
    await route.fulfill({response, json: {...await response.json(), purchases: ['material-course']}});
  });
  await page.route('**/api/courses/material-course', route => route.fulfill({json: {
    books: [{id: 'material-book', title: 'Chapter notes', subject: 'History', chapter: 'Chapter 1',
      folderId: 'folder-a', pages: 1}],
    videos: [{id: 'material-video', title: 'Chapter lesson', subject: 'History', chapter: 'Chapter 1',
      folderId: 'folder-a'}], tests: [], messages: [], folders: [{id: 'folder-a', name: 'Folder A', kind: 'content'}],
  }}));
  await page.route('**/api/courses/material-course/reviews', route => route.fulfill({json: []}));
  await page.route('**/api/videos/material-video/link', route => route.fulfill({json: {url: '/example.mp4'}}));
  await signIn(page);
  await page.goto('/#materials');
  await page.getByRole('button', {name: 'Open study materials for Materials course'}).click();
  await page.getByRole('button', {name: /Open folder Folder A/}).click();
  await page.getByRole('button', {name: /Open subject History/}).click();
  await page.getByRole('button', {name: /Open chapter Chapter 1/}).click();
  await expect(page.locator('#main .course-folder-back')).toHaveCount(2);
  await expect(page.locator('#main .course-folder-back').first()).toBeHidden();
  await page.getByRole('link', {name: 'Open PDF Chapter notes'}).click();
  await expect(page.locator('.site-header').getByRole('heading', {name: 'Chapter notes'})).toBeVisible();
  expect(await page.evaluate(() => window.__missionSelectionBack())).toBe(true);
  await expect(page.getByRole('link', {name: 'Open PDF Chapter notes'})).toBeVisible();
  await page.getByRole('link', {name: 'Open Video Chapter lesson'}).click();
  await expect(page.locator('.site-header').getByRole('heading', {name: 'Chapter lesson'})).toBeVisible();
  expect(await page.evaluate(() => window.__missionSelectionBack())).toBe(true);
  await expect(page.getByRole('link', {name: 'Open PDF Chapter notes'})).toBeVisible();
  await page.locator('.site-header').getByRole('button', {name: 'Back'}).click();
  await expect(page.getByRole('button', {name: /Open chapter Chapter 1/})).toBeVisible();
  await page.locator('.site-header').getByRole('button', {name: 'Back'}).click();
  await expect(page.getByRole('button', {name: /Open subject History/})).toBeVisible();
  await page.goto('/#course/material-course');
  await page.getByRole('button', {name: /Open folder Folder A/}).click();
  await page.getByRole('button', {name: /Open subject History/}).click();
  await page.getByRole('button', {name: /Open chapter Chapter 1/}).click();
  await page.getByRole('link', {name: 'Open PDF Chapter notes'}).click();
  await page.locator('.site-header').getByRole('button', {name: 'Back to Course'}).click();
  await expect(page.getByRole('link', {name: 'Open PDF Chapter notes'})).toBeVisible();
});

test('chapter video streams through private redirects and renews without fetching a whole-file Blob', async ({page}) => {
  await page.goto('/privacy.html');
  const bytes = Buffer.from(await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 32;
    const drawing = canvas.getContext('2d');
    const stream = canvas.captureStream(10);
    const recorder = new MediaRecorder(stream, {mimeType: 'video/webm;codecs=vp8'});
    const chunks = [];
    recorder.ondataavailable = event => chunks.push(event.data);
    const stopped = new Promise(resolve => { recorder.onstop = resolve; });
    recorder.start(100);
    for (let frame = 0; frame < 12; frame++) {
      drawing.fillStyle = frame % 2 ? 'white' : 'black';
      drawing.fillRect(0, 0, 32, 32);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    recorder.stop();
    await stopped;
    stream.getTracks().forEach(track => track.stop());
    return [...new Uint8Array(await new Blob(chunks).arrayBuffer())];
  }));
  let links = 0;
  const ranges = [];
  const storage = createServer((request, response) => {
    const range = request.headers.range;
    ranges.push(range);
    const match = /^bytes=(\d+)-(\d*)$/.exec(range || '');
    const start = match ? Number(match[1]) : 0;
    const end = match?.[2] ? Math.min(Number(match[2]), bytes.length - 1) : bytes.length - 1;
    response.writeHead(match ? 206 : 200, {'Content-Type': 'video/webm', 'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      ...(match ? {'Content-Range': `bytes ${start}-${end}/${bytes.length}`} : {})});
    response.end(bytes.subarray(start, end + 1));
  }).listen(0, '127.0.0.1');
  await once(storage, 'listening');
  page.once('close', () => storage.close());
  const storageUrl = `http://127.0.0.1:${storage.address().port}/private-lesson.webm`;
  await page.route('**/api/courses/stream-course', route => route.fulfill({json: {
    videos: [{id: 'stream-video', title: 'Private lesson', subject: 'Maths', chapter: 'One',
      size: 300 * 1024 * 1024}],
  }}));
  await page.route('**/api/videos/stream-video/link', route => route.fulfill({
    json: {url: `/api/videos/stream-video/file?ticket=${++links}`},
  }));
  await page.route('**/api/videos/stream-video/file?*', route => route.fulfill({
    status: 307, headers: {Location: storageUrl, 'Cache-Control': 'private, no-store'},
  }));
  await page.evaluate(async () => {
    const {showVideo} = await import('/assets/study.js');
    window.videoController = new AbortController();
    const fetch = window.fetch;
    window.wholeVideoFetches = 0;
    window.fetch = (...args) => {
      if (/\/file\?|private-lesson\.webm/.test(String(args[0]))) window.wholeVideoFetches++;
      return fetch(...args);
    };
    const main = document.createElement('main');
    document.body.replaceChildren(main);
    showVideo(main, {
      user: {uid: 'stream-buyer', getIdToken: async () => 'test-token'},
      signal: window.videoController.signal,
      current: () => !window.videoController.signal.aborted,
    }, 'stream-course', 'stream-video', new URLSearchParams());
  });
  const player = page.locator('video.chapter-video');
  await expect.poll(() => player.evaluate(video => video.readyState)).toBeGreaterThanOrEqual(1);
  expect(ranges.some(range => range?.startsWith('bytes='))).toBe(true);
  await player.evaluate(video => { video.currentTime = 0.2; });
  await expect.poll(() => player.evaluate(video => video.currentTime)).toBeGreaterThanOrEqual(0.19);
  await player.evaluate(video => video.dispatchEvent(new Event('error')));
  await expect.poll(() => links).toBe(2);
  await expect.poll(() => player.evaluate(video => video.readyState)).toBeGreaterThanOrEqual(1);
  await expect.poll(() => player.evaluate(video => video.currentTime)).toBeGreaterThanOrEqual(0.19);
  await player.evaluate(video => video.dispatchEvent(new Event('error')));
  await page.getByRole('button', {name: 'Retry video'}).click();
  await expect.poll(() => links).toBe(3);
  await expect.poll(() => player.evaluate(video => video.readyState)).toBeGreaterThanOrEqual(1);
  expect(await page.evaluate(() => window.wholeVideoFetches)).toBe(0);
  await page.evaluate(() => window.videoController.abort());
  await expect(player).not.toHaveAttribute('src');
});

test('home course slider and device-local recent interest respect course availability and ownership', async ({page}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({width: 320, height: 740});
  const firstTitle = 'Railway Selection Mission 2027';
  const courses = [
    {id: 'slider-a', title: firstTitle, price: 12000, images: [], expired: false},
    {id: 'slider-b', title: 'Second course', price: 24000, images: ['slider-image'], expired: false},
    {id: 'slider-c', title: 'Third course', price: 36000, images: [], expired: false},
    {id: 'slider-d', title: 'Fourth course', price: 48000, images: [], expired: false},
    {id: 'slider-expired', title: 'Expired course', price: 10000, images: [], expired: true},
  ];
  let visibleCourses = courses;
  let purchases = [];
  await page.route('**/api/courses', route => route.fulfill({json: visibleCourses}));
  await page.route('**/api/home-banners', route => route.fulfill({json: {images: courses.slice(0, 4)
    .map(course => ({id: course.id, title: course.title, url: '/api/publishing-images/slider-image', width: 1600, height: 900}))}}));
  await page.route('**/api/courses/*/reviews', route => route.fulfill({json: []}));
  await page.route('**/api/publishing-images/slider-image', route => route.fulfill({
    contentType: 'image/png',
    body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL+0AAAAASUVORK5CYII=', 'base64'),
  }));
  await page.route('**/api/me', async route => {
    const response = await route.fetch();
    if (route.request().method() !== 'GET' || !response.ok()) return route.fulfill({response});
    const me = await response.json();
    await route.fulfill({response, json: {...me, purchases}});
  });
  await signIn(page, '98765 43295');
  await page.goto('/#home');
  const carousel = page.getByRole('region', {name: 'Home banners'});
  const recent = page.locator('.home-recent-course');
  await expect(carousel.locator('.home-course-slide')).toHaveCount(4);
  await expect(recent).toHaveCount(0);
  await expect(page.getByRole('link', {name: /^Browse all$/i})).toHaveCount(0);
  await expect(page.getByRole('button', {name: /^(Previous|Next) course$/})).toHaveCount(0);
  await expect(carousel.locator('img')).toHaveCount(4);
  await expect(carousel.locator('.catalog-course-placeholder')).toHaveCount(0);
  await page.evaluate(() => localStorage.setItem('mission-selection-recent-course:dummy-919876543295', 'slider-a'));
  await page.reload();
  await expect(recent.getByRole('heading', {name: firstTitle})).toBeVisible();
  const dismiss = recent.getByRole('button', {name: 'Dismiss recently viewed courses'});
  const dismissBounds = await dismiss.boundingBox();
  const titleBounds = await recent.getByRole('heading', {name: 'You are almost there'}).boundingBox();
  expect(dismissBounds.width).toBeGreaterThanOrEqual(44);
  expect(dismissBounds.height).toBeGreaterThanOrEqual(44);
  expect(titleBounds.x + titleBounds.width).toBeLessThanOrEqual(dismissBounds.x);
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key.startsWith('mission-selection-recent-courses-dismissed:')) {
        throw new DOMException('Storage unavailable', 'QuotaExceededError');
      }
      return setItem.call(this, key, value);
    };
  });
  await dismiss.click();
  await expect(recent.getByRole('status')).toHaveText('Could not hide this section. Please try again.');
  await page.reload();
  await expect(recent.getByRole('heading', {name: firstTitle})).toBeVisible();
  await dismiss.click();
  await expect(recent).toHaveCount(0);
  await expect(carousel).toBeFocused();
  await page.reload();
  await expect(carousel.locator('.home-course-slide')).toHaveCount(4);
  await expect(recent).toHaveCount(0);
  await page.goto('/#course/slider-expired');
  await expect(page.getByText('This course is no longer listed in the catalog.').first()).toBeVisible();
  await page.goto('/#home');
  await expect(carousel.locator('.home-course-slide')).toHaveCount(4);
  await expect(recent).toHaveCount(0);
  await page.goto('/#course/slider-a');
  await expect(page.locator('.course-overview h1')).toHaveText(firstTitle);
  await page.goto('/#home');
  await expect(recent.getByRole('heading', {name: firstTitle})).toBeVisible();
  await swipeLeft(page, carousel, page.getByRole('button', {name: 'Show banner 2 of 4: Second course'}));
  const fourthDot = page.getByRole('button', {name: 'Show banner 4 of 4: Fourth course'});
  const coverFrame = page.locator('.home-cover-slider');
  await expect(coverFrame.locator('.home-slider-dots')).toBeVisible();
  const coverBounds = await coverFrame.boundingBox();
  const dotBounds = await fourthDot.boundingBox();
  expect(dotBounds.y).toBeGreaterThanOrEqual(coverBounds.y);
  expect(dotBounds.y + dotBounds.height).toBeLessThanOrEqual(coverBounds.y + coverBounds.height);
  await fourthDot.click();
  await expect(fourthDot).toHaveAttribute('aria-current', 'true');
  await carousel.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('button', {name: 'Show banner 3 of 4: Third course'}))
    .toHaveAttribute('aria-current', 'true');
  for (const width of [320, 360, 390, 1024]) {
    await page.setViewportSize({width, height: 800});
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    const bounds = await carousel.boundingBox();
    expect(bounds.width).toBeLessThanOrEqual(width);
  }
  await page.setViewportSize({width: 320, height: 740});
  await fourthDot.click();
  await page.goto('/#course/slider-d');
  await expect(page).toHaveURL(/#course\/slider-d$/);
  await expect(page.getByRole('heading', {name: 'Fourth course'})).toBeVisible();
  await page.goto('/#home');
  const recentCards = recent.locator('.home-recent-card');
  await expect(recentCards).toHaveCount(2);
  await expect(recentCards.nth(0).getByRole('heading', {name: 'Fourth course'})).toBeVisible();
  await expect(recentCards.nth(0).getByRole('link', {name: 'Buy Now'})).toHaveAttribute('href', '#course/slider-d');
  await recentCards.nth(0).getByRole('link', {name: 'Buy Now'}).click();
  await expect(page).toHaveURL(/#course\/slider-d$/);
  await page.goto('/#course/slider-b');
  await expect(page.getByRole('heading', {name: 'Second course', exact: true})).toBeVisible();
  await page.goto('/#home');
  await expect(recentCards).toHaveCount(3);
  await expect(recentCards.nth(0).getByRole('heading', {name: 'Second course'})).toBeVisible();
  for (const width of [320, 360, 375, 390, 1024]) {
    await page.setViewportSize({width, height: 800});
    const layout = await dismiss.evaluate(element => ({
      right: element.getBoundingClientRect().right,
      width: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
    }));
    expect(layout.right).toBeLessThanOrEqual(layout.width);
    expect(layout.scrollWidth).toBeLessThanOrEqual(layout.width);
  }
  await page.setViewportSize({width: 320, height: 740});
  const recentTrack = page.getByRole('region', {name: 'Recently viewed courses'});
  const recentFourthDot = recent.getByRole('button', {name: 'Show recently viewed course 2 of 3: Fourth course'});
  await swipeLeft(page, recentTrack, recentFourthDot);
  await expect(recent.locator('.home-recent-slider .home-slider-dots')).toBeVisible();
  await recentCards.nth(1).getByRole('link', {name: 'Buy Now'}).click();
  await expect(page).toHaveURL(/#course\/slider-d$/);
  await expect(page.locator('.course-overview h1')).toHaveText('Fourth course');
  await page.goto('/#course/slider-expired');
  await expect(page.getByText('This course is no longer listed in the catalog.').first()).toBeVisible();
  await page.goto('/#home');
  await expect(recentCards).toHaveCount(3);
  await expect(recentCards.nth(0).getByRole('heading', {name: 'Fourth course'})).toBeVisible();

  purchases = ['slider-d'];
  await page.reload();
  await expect(carousel.locator('.home-course-slide')).toHaveCount(4);
  await expect(recentCards).toHaveCount(2);
  await expect(recent.getByRole('heading', {name: 'Fourth course'})).toHaveCount(0);
  purchases = [];
  visibleCourses = courses.map(course => course.id === 'slider-d' ? {...course, expired: true} : course);
  await page.reload();
  await expect(carousel.locator('.home-course-slide')).toHaveCount(4);
  await expect(recentCards).toHaveCount(2);
  await expect(recent.getByRole('heading', {name: 'Fourth course'})).toHaveCount(0);
  visibleCourses = courses.filter(course => course.id !== 'slider-d');
  await page.reload();
  await expect(carousel.locator('.home-course-slide')).toHaveCount(4);
  await expect(recentCards).toHaveCount(2);
  await expect(recent.getByRole('heading', {name: 'Fourth course'})).toHaveCount(0);
  visibleCourses = courses;
  await page.reload();
  await expect(recentCards.nth(0).getByRole('heading', {name: 'Fourth course'})).toBeVisible();

  await page.goto('/#signin');
  await signIn(page, '98765 43296');
  await page.goto('/#home');
  await expect(carousel.locator('.home-course-slide')).toHaveCount(4);
  await expect(recent).toHaveCount(0);
  await page.goto('/#course/slider-c');
  await expect(page.locator('.course-overview h1')).toHaveText('Third course');
  await page.goto('/#home');
  await expect(recent.getByRole('heading', {name: 'Third course'})).toBeVisible();
  await dismiss.click();
  await expect(recent).toHaveCount(0);
  await page.goto('/#signin');
  await signIn(page, '98765 43295');
  await page.goto('/#home');
  await expect(recent.getByRole('heading', {name: 'Fourth course'})).toBeVisible();
});

test('notification bell is in the mobile header instead of quick access', async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  await signIn(page);
  await page.goto('/#home');
  const bell = page.locator('.site-header').getByRole('link', {name: 'Notifications'});
  await expect(bell.locator('use')).toHaveAttribute('href', /#bell$/);
  await expect(bell).toBeVisible();
  await expect(page.locator('.shortcut-grid').getByRole('link', {name: /Notifications/})).toHaveCount(0);
  const bounds = await bell.boundingBox();
  expect(bounds.x + bounds.width).toBeGreaterThan(330);
  await bell.click();
  await expect(page).toHaveURL(/#notifications$/);
  const heading = page.locator('.site-header').getByRole('heading', {name: 'Notifications'});
  const back = page.locator('.site-header').getByRole('button', {name: 'Back'});
  await expect(heading).toBeVisible();
  await expect(back).toBeVisible();
  const headingBox = await heading.boundingBox();
  const backBox = await back.boundingBox();
  expect(headingBox.x).toBeGreaterThan(backBox.x + backBox.width);
  expect(Math.abs((headingBox.y + headingBox.height / 2) - (backBox.y + backBox.height / 2))).toBeLessThan(8);
});

for (const width of [390, 1280]) {
  test(`exam navigation uses top arrow-only controls and preserves answers at ${width}px`, async ({page, request}) => {
    await page.setViewportSize({width, height: 900});
    const admin = {Authorization: 'Bearer dummy:+919999999999'};
    const created = await request.post('/api/admin/free-tests', {headers: admin, data: {
      title: `Top arrows ${Date.now()} ${width}`,
      questions: Array.from({length: 3}, (_, index) => ({
        prompt: `Practice question ${index + 1}?`, options: ['First choice', 'Second choice'], answer: 1,
        section: index === 2 ? 'Science' : 'Basics',
      })),
    }});
    expect(created.status()).toBe(201);
    const {id} = await created.json();
    try {
      await signIn(page);
      await page.goto(`/#test/free-tests/${id}`);
      const previous = page.getByRole('button', {name: 'Previous question', exact: true});
      const next = page.getByRole('button', {name: 'Next question', exact: true});
      const question = page.locator('#exam-question-panel');
      await expect(previous).toBeDisabled();
      await expect(next).toBeEnabled();
      await expect(previous).toHaveText('');
      await expect(next).toHaveText('');
      await expect(previous.locator('use')).toHaveAttribute('href', /#back$/);
      await expect(next.locator('use')).toHaveAttribute('href', /#arrow-right$/);
      await expect(page.locator('.exam-actions .exam-nav-button')).toHaveCount(0);
      const questionBox = await question.boundingBox();
      for (const control of [previous, next]) {
        const bounds = await control.boundingBox();
        expect(bounds.y + bounds.height).toBeLessThanOrEqual(questionBox.y);
        expect(bounds.width).toBeGreaterThanOrEqual(44);
        expect(bounds.height).toBeGreaterThanOrEqual(44);
        expect(bounds.x).toBeGreaterThanOrEqual(0);
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      }
      const firstPrompt = await question.locator('h2').textContent();
      const saved = page.waitForResponse(response => response.request().method() === 'PUT' &&
        response.url().endsWith(`/tests/${id}/progress`) && response.ok());
      await question.getByRole('radio').nth(1).check();
      await saved;
      const marked = page.waitForResponse(response => response.request().method() === 'PUT' &&
        response.url().endsWith(`/tests/${id}/progress`) && response.ok());
      await page.getByRole('button', {name: 'Mark for Review', exact: true}).click();
      await marked;
      await next.click();
      await expect(question.locator('h2')).not.toHaveText(firstPrompt);
      await previous.click();
      await expect(question.locator('h2')).toHaveText(firstPrompt);
      await expect(question.getByRole('radio').nth(1)).toBeChecked();
      await expect(page.getByRole('button', {name: 'Unmark Review', exact: true})).toBeVisible();
      await next.click();
      await question.getByRole('radio').nth(0).check();
      await next.click();
      await expect(next).toBeDisabled();
      await expect(previous).toBeEnabled();
      await expect(page.getByRole('tab', {name: 'Science 1 question', exact: true})).toHaveAttribute('aria-selected', 'true');
      const submitted = page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith(`/tests/${id}/submit`));
      const nativeDialogs = [];
      page.on('dialog', async dialog => { nativeDialogs.push(dialog.type()); await dialog.dismiss(); });
      await page.getByRole('button', {name: 'Submit Exam', exact: true}).click();
      const confirmation = page.getByRole('dialog', {name: 'Ready to submit?'});
      await expect(confirmation).toBeVisible();
      await expect(confirmation).not.toContainText(/https?:\/\/|web\.app/);
      await expect(confirmation.locator('.exam-confirm-summary strong')).toHaveText(['2', '1', '1']);
      await expect(confirmation.getByRole('button', {name: 'Keep working'})).toBeFocused();
      const dialogBox = await confirmation.boundingBox();
      expect(dialogBox.x).toBeGreaterThanOrEqual(0);
      expect(dialogBox.x + dialogBox.width).toBeLessThanOrEqual(width);
      expect(dialogBox.y).toBeGreaterThanOrEqual(0);
      expect(dialogBox.y + dialogBox.height).toBeLessThanOrEqual(900);
      if (width === 390) {
        await page.setViewportSize({width: 844, height: 390});
        const rotatedBox = await confirmation.boundingBox();
        expect(rotatedBox.y).toBeGreaterThanOrEqual(0);
        expect(rotatedBox.y + rotatedBox.height).toBeLessThanOrEqual(390);
        await page.setViewportSize({width, height: 900});
      }
      await confirmation.getByRole('button', {name: 'Keep working'}).click();
      await expect(confirmation).toBeHidden();
      await page.getByRole('button', {name: 'Submit Exam', exact: true}).click();
      await page.keyboard.press('Escape');
      await expect(confirmation).toBeHidden();
      await submitExam(page);
      expect((await submitted).postDataJSON()).toEqual({answers: [1, 0, null]});
      expect(nativeDialogs).toEqual([]);
      await expect(page.getByRole('heading', {name: 'Your Result', exact: true})).toBeVisible();
      await expect(page.getByRole('img', {name: 'Score 1 out of 3 marks', exact: true})).toBeVisible();
    } finally {
      await request.delete(`/api/admin/published/tests/${id}`, {headers: admin});
    }
  });
}

test('exam navigation asks before submitting and protects browser back', async ({page, request}) => {
  const admin = {Authorization: 'Bearer dummy:+919999999999'};
  const student = {Authorization: 'Bearer dummy:+919876543210'};
  const created = await request.post('/api/admin/free-tests', {headers: admin,
    data: {title: `Exit guard ${Date.now()}`, questions: [{prompt: 'Pick four', options: ['3', '4'], answer: 1}]}});
  expect(created.status()).toBe(201);
  const {id} = await created.json();
  try {
    await signIn(page);
    await page.goto('/#free-tests');
    await page.locator('article').filter({hasText: 'Exit guard'}).getByRole('link', {name: 'Start Test'}).click();
    await page.locator('.exam-option').nth(1).click();
    const confirmation = page.getByRole('dialog', {name: 'Submit before leaving?'});
    await page.getByRole('link', {name: 'Back to Free Test Series'}).click();
    await confirmation.getByRole('button', {name: 'Keep working'}).click();
    await expect(page.getByRole('button', {name: 'Submit Exam'})).toBeVisible();
    await page.goBack();
    await expect(confirmation).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', {name: 'Submit Exam'})).toBeVisible();
    expect((await (await request.get('/api/progress', {headers: student})).json()).attempts
      .filter(attempt => attempt.test === id)).toHaveLength(0);
    await page.locator('.site-header').getByRole('link', {name: 'Notifications'}).click();
    await confirmation.getByRole('button', {name: 'Keep working'}).click();
    await expect(page.getByRole('button', {name: 'Submit Exam'})).toBeVisible();
    await page.goBack();
    await confirmation.getByRole('button', {name: 'Submit test', exact: true}).click();
    await expect(page.getByRole('heading', {name: 'Your Result'})).toBeVisible();
    await expect(page.getByRole('img', {name: 'Score 1 out of 1 marks'})).toBeVisible();
    await page.locator('.site-header').getByRole('link', {name: 'Notifications'}).click();
    await expect(page).toHaveURL(/#notifications$/);
  } finally {
    await request.delete(`/api/admin/published/tests/${id}`, {headers: admin});
  }
});

test('an active test attempt is reserved for one browser tab', async ({page, request}) => {
  const admin = {Authorization: 'Bearer dummy:+919999999999'};
  const created = await request.post('/api/admin/free-tests', {headers: admin,
    data: {title: `Single tab ${Date.now()}`, questions: [{prompt: 'Pick four', options: ['3', '4'], answer: 1}]}});
  expect(created.status()).toBe(201);
  const {id} = await created.json();
  let secondPage;
  try {
    await signIn(page);
    await page.goto('/#free-tests');
    await page.locator('article').filter({hasText: 'Single tab'}).getByRole('link', {name: 'Start Test'}).click();
    await expect(page.getByRole('button', {name: 'Submit Exam'})).toBeVisible();

    secondPage = await page.context().newPage();
    await secondPage.goto(`/#test/free-tests/${id}`);
    await expect(secondPage.getByRole('heading', {name: 'Test already open in another tab'})).toBeVisible();
    await expect(secondPage.getByRole('button', {name: 'Submit Exam'})).toHaveCount(0);
    await expect(page.getByRole('button', {name: 'Submit Exam'})).toBeEnabled();
  } finally {
    if (secondPage) await secondPage.close();
    await request.delete(`/api/admin/published/tests/${id}`, {headers: admin});
  }
});

test('submitted results show correct, incorrect, and unanswered question details', async ({page, request}) => {
  const admin = {Authorization: 'Bearer dummy:+919999999999'};
  const created = await request.post('/api/admin/free-tests', {headers: admin,
    data: {title: `Detailed review ${Date.now()}`, questions: [
      {prompt: 'Which option is correct?', options: ['Correct choice', 'Other choice'], answer: 0, section: 'Basics'},
      {prompt: 'Which option should be corrected?', options: ['Wrong choice', 'Correct choice'], answer: 1, section: 'Basics'},
      {prompt: 'Which question was left blank?', options: ['Other choice', 'Correct choice'], answer: 1, section: 'Basics'},
    ]}});
  expect(created.status()).toBe(201);
  const {id} = await created.json();
  try {
    await signIn(page);
    await page.goto('/#free-tests');
    await page.locator('article').filter({hasText: 'Detailed review'}).getByRole('link', {name: 'Start Test'}).click();
    for (let index = 0; index < 3; index++) {
      const prompt = await page.locator('#exam-question-panel h2').textContent();
      if (prompt === 'Which option is correct?') {
        await page.locator('#exam-question-panel .exam-option').filter({hasText: 'Correct choice'}).click();
      } else if (prompt === 'Which option should be corrected?') {
        await page.locator('#exam-question-panel .exam-option').filter({hasText: 'Wrong choice'}).click();
      }
      if (index < 2) await page.getByRole('button', {name: 'Next'}).click();
    }
    await submitExam(page);

    await expect(page.getByRole('heading', {name: 'Question-by-question review'})).toBeVisible();
    const cards = page.locator('.question-review-card');
    await expect(cards).toHaveCount(3);
    await expect(cards.nth(0).locator('.question-review-status')).toHaveText('Correct');
    await expect(cards.nth(0).getByText('Your answer')).toBeVisible();
    await expect(cards.nth(0).getByText('Correct answer')).toBeVisible();
    await expect(cards.nth(1).locator('.question-review-status')).toHaveText('Incorrect');
    await expect(cards.nth(1).getByText('Your answer')).toBeVisible();
    await expect(cards.nth(1).getByText('Correct answer')).toBeVisible();
    await expect(cards.nth(2).locator('.question-review-status')).toHaveText('Unattempted');
    await expect(cards.nth(2).getByText('You did not select an answer.')).toBeVisible();
    await expect(cards.nth(2).getByText('Correct answer')).toBeVisible();
  } finally {
    await request.delete(`/api/admin/published/tests/${id}`, {headers: admin});
  }
});

test('a submitted attempt remains completed when the server omits review answers', async ({page, request}) => {
  const admin = {Authorization: 'Bearer dummy:+919999999999'};
  const created = await request.post('/api/admin/free-tests', {headers: admin,
    data: {title: `Older submit response ${Date.now()}`, questions: [{prompt: 'Pick four', options: ['3', '4'], answer: 1}]}});
  expect(created.status()).toBe(201);
  const {id} = await created.json();
  try {
    await signIn(page);
    await page.goto('/#free-tests');
    await page.locator('article').filter({hasText: 'Older submit response'}).getByRole('link', {name: 'Start Test'}).click();
    await page.locator('.exam-option').nth(1).click();
    await page.route(`**/api/tests/${id}/submit`, async route => {
      const response = await route.fetch();
      const body = await response.json();
      delete body.correctAnswers;
      await route.fulfill({response, json: body});
    });
    await submitExam(page);
    await expect(page.getByRole('heading', {name: 'Your Result'})).toBeVisible();
    await expect(page.locator('.question-review-unavailable')).toContainText('Your test was submitted and your score was saved');
    await expect(page.getByRole('button', {name: 'Submit Exam'})).toHaveCount(0);
    await expect(page.getByRole('img', {name: 'Score 1 out of 1 marks'})).toBeVisible();
  } finally {
    await request.delete(`/api/admin/published/tests/${id}`, {headers: admin});
  }
});

test('mobile header back preserves the exam submission confirmation', async ({page, request}) => {
  await page.setViewportSize({width: 390, height: 844});
  const admin = {Authorization: 'Bearer dummy:+919999999999'};
  const created = await request.post('/api/admin/free-tests', {headers: admin,
    data: {title: `Mobile exit ${Date.now()}`, questions: [{prompt: 'Pick four', options: ['3', '4'], answer: 1}]}});
  expect(created.status()).toBe(201);
  const {id} = await created.json();
  try {
    await signIn(page);
    await page.goto('/#free-tests');
    await page.locator(`a[href="#test/free-tests/${id}"]`).click();
    await page.locator('.exam-option').nth(1).click();
    const confirmation = page.getByRole('dialog', {name: 'Submit before leaving?'});
    expect(await page.evaluate(() => window.__missionSelectionBack())).toBe(true);
    await expect(confirmation).toBeVisible();
    expect(await page.evaluate(() => window.__missionSelectionBack())).toBe(true);
    await expect(confirmation).not.toBeVisible();
    await expect(page.getByRole('button', {name: 'Submit Exam'})).toBeVisible();
    await page.locator('.site-header').getByRole('button', {name: 'Back to Free Test Series'}).click();
    await confirmation.getByRole('button', {name: 'Keep working'}).click();
    await expect(page.getByRole('button', {name: 'Submit Exam'})).toBeVisible();
    await page.locator('.site-header').getByRole('button', {name: 'Back to Free Test Series'}).click();
    await confirmation.getByRole('button', {name: 'Submit test', exact: true}).click();
    await expect(page.getByRole('heading', {name: 'Your Result'})).toBeVisible();
    await expect(page.getByRole('img', {name: 'Score 1 out of 1 marks'})).toBeVisible();
  } finally {
    await request.delete(`/api/admin/published/tests/${id}`, {headers: admin});
  }
});

test('second background switch submits once and retries a failed submission', async ({page, request}) => {
  const admin = {Authorization: 'Bearer dummy:+919999999999'};
  const student = {Authorization: 'Bearer dummy:+919876543210'};
  const created = await request.post('/api/admin/free-tests', {headers: admin,
    data: {title: `Switch guard ${Date.now()}`, questions: [{prompt: 'Pick four', options: ['3', '4'], answer: 1}]}});
  expect(created.status()).toBe(201);
  const {id} = await created.json();
  try {
    await signIn(page);
    await page.goto('/#free-tests');
    await page.locator('article').filter({hasText: 'Switch guard'}).getByRole('link', {name: 'Start Test'}).click();
    await page.locator('.exam-option').nth(1).click();
    const visibility = state => page.evaluate(value => {
      Object.defineProperty(document, 'visibilityState', {configurable: true, get: () => value});
      document.dispatchEvent(new Event('visibilitychange'));
    }, state);
    await visibility('hidden');
    await visibility('hidden');
    await visibility('visible');
    await expect(page.getByRole('alert')).toContainText('A second switch will submit');
    expect((await (await request.get('/api/progress', {headers: student})).json()).attempts
      .filter(attempt => attempt.test === id)).toHaveLength(0);
    page.once('dialog', dialog => dialog.accept());
    await page.reload();
    await expect(page.getByRole('alert')).toContainText('A second switch will submit');
    let failed = false;
    await page.route(`**/api/tests/${id}/submit`, async route => {
      if (!failed) {
        failed = true;
        await route.fulfill({status: 503, contentType: 'application/json', body: JSON.stringify({error: 'Test failure'})});
      } else await route.continue();
    });
    await page.getByRole('button', {name: 'Submit Exam', exact: true}).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await visibility('hidden');
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(page.getByRole('button', {name: 'Retry Submission'})).toBeVisible();
    await expect(page.locator('.exam-option input').first()).toBeDisabled();
    await visibility('visible');
    await expect(page.getByRole('heading', {name: 'Your Result'})).toBeVisible();
    await expect(page.getByText('Your test was submitted automatically after a second tab or app switch.')).toBeVisible();
    await expect(page.getByRole('img', {name: 'Score 1 out of 1 marks'})).toBeVisible();
    expect((await (await request.get('/api/progress', {headers: student})).json()).attempts
      .filter(attempt => attempt.test === id)).toHaveLength(1);
  } finally {
    await request.delete(`/api/admin/published/tests/${id}`, {headers: admin});
  }
});

test('free study material can be published, viewed, updated and deleted', async ({page, request}) => {
  await page.setViewportSize({width: 390, height: 844});
  const title = `Free PDF ${Date.now()}`;
  const admin = {Authorization: 'Bearer dummy:+919999999999'};
  const student = {Authorization: 'Bearer dummy:+919876543210'};
  await signIn(page, '99999 99999');
  await page.goto('/#admin');
  await page.getByRole('button', {name: /Free Study Material/}).click();
  await page.getByRole('button', {name: 'Add Free Study Material'}).click();
  await page.getByLabel('Title', {exact: true}).fill(title);
  await page.getByLabel('Choose File').setInputFiles({name: 'sample.pdf', mimeType: 'application/pdf', buffer: samplePdf()});
  await page.getByRole('button', {name: 'Publish Material'}).click();
  const card = page.locator('.manage-item').filter({hasText: title});
  await expect(card).toBeVisible();
  const item = (await (await request.get('/api/free-materials', {headers: admin})).json()).find(row => row.title === title);
  expect(item).toBeTruthy();
  expect((await request.get(`/api/free-materials/${item.id}/download`, {headers: student})).status()).toBe(403);
  await card.getByRole('button', {name: 'Edit'}).click();
  const editor = page.locator('.admin-edit-screen:not([hidden])');
  await expect(card).toBeHidden();
  await editor.getByLabel('Title', {exact: true}).fill(`${title} edited`);
  await editor.getByLabel('Replace PDF (optional)').setInputFiles({name: 'replacement.pdf', mimeType: 'application/pdf', buffer: samplePdf()});
  await editor.getByRole('switch', {name: 'Allow PDF download'}).check();
  await editor.getByRole('button', {name: 'Save Changes'}).click();
  const edited = page.locator('.manage-item').filter({hasText: `${title} edited`});
  await expect(edited).toBeVisible();
  expect((await request.get(`/api/free-materials/${item.id}/download`, {headers: student})).status()).toBe(200);
  await signIn(page);
  await page.goto('/#home');
  await page.getByRole('link', {name: /Free Study Material/}).click();
  await expect(page.locator('.site-header').getByRole('heading', {name: 'Free study material'})).toBeVisible();
  await expect(page.locator('.site-header .brand')).toBeHidden();
  const material = page.locator('article').filter({hasText: `${title} edited`});
  await expect(material.getByRole('button', {name: 'Download'})).toBeVisible();
  expect((await material.boundingBox()).height).toBeLessThan(350);
  await material.getByRole('button', {name: 'Download'}).click();
  await expect(material.getByRole('status')).toHaveText(/Saved in Downloads → Saved on this device/);
  await material.getByRole('link', {name: 'View PDF'}).click();
  await expect(page.locator('.site-header').getByRole('heading', {name: `${title} edited`})).toBeVisible();
  await expect(page.getByRole('region', {name: `${title} edited PDF pages`})).toBeVisible();
  await expect(page.locator('.pdf-reader-pages img').first()).toBeVisible();
  await page.locator('.site-header').getByRole('button', {name: 'Back to Free study material'}).click();
  await expect(page).toHaveURL(/#free-materials$/);
  await expect(page.locator('article').filter({hasText: `${title} edited`})).toBeVisible();
  await signIn(page, '99999 99999');
  await page.goto('/#admin');
  await page.getByRole('button', {name: /Free Study Material/}).click();
  const toDelete = page.locator('.manage-item').filter({hasText: `${title} edited`});
  await toDelete.getByRole('button', {name: 'Edit'}).click();
  await editor.getByRole('switch', {name: 'Allow PDF download'}).uncheck();
  await editor.getByRole('button', {name: 'Save Changes'}).click();
  await expect(toDelete).toContainText('View only');
  expect((await request.get(`/api/free-materials/${item.id}/download`, {headers: student})).status()).toBe(403);
  await signIn(page);
  await page.goto('/#free-materials');
  const viewOnly = page.locator('article').filter({hasText: `${title} edited`});
  await expect(viewOnly).toBeVisible();
  await expect(viewOnly.getByRole('button', {name: 'Download'})).toHaveCount(0);
  await viewOnly.getByRole('link', {name: 'View PDF'}).click();
  await expect(page.locator('.pdf-reader-pages img').first()).toBeVisible();
  await signIn(page, '99999 99999');
  await page.goto('/#admin');
  await page.getByRole('button', {name: /Free Study Material/}).click();
  const finalCard = page.locator('.manage-item').filter({hasText: `${title} edited`});
  await finalCard.getByRole('button', {name: 'Delete'}).click();
  await finalCard.getByRole('button', {name: 'Yes, Delete'}).click();
  await expect(finalCard).toHaveCount(0);
  expect((await request.get(`/api/free-materials/${item.id}`, {headers: student})).status()).toBe(404);
});

test('free material folders support the complete admin and student hierarchy workflow', async ({page, request, browser, baseURL}) => {
  test.setTimeout(120_000);
  page.setDefaultTimeout(10_000);
  const suffix = Date.now();
  const science = `Science ${suffix}`;
  const chapter = `Chapter 1 ${suffix}`;
  const biology = `Biology ${suffix}`;
  const renamed = `Life Science ${suffix}`;
  const emptyFolder = `Empty ${suffix}`;
  const animal = `Animal ${suffix}`;
  const plants = `Plants ${suffix}`;
  const rootTitle = `Root PDF ${suffix}`;
  const admin = {Authorization: 'Bearer dummy:+919999999999'};
  const student = {Authorization: 'Bearer dummy:+919876543210'};
  const errors = [];
  const failures = [];
  const nativeDownloads = [];
  const monitor = target => {
    target.on('download', item => nativeDownloads.push(item.suggestedFilename()));
    target.on('pageerror', error => errors.push(error.message));
    target.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    target.on('response', response => {
      if (response.url().includes('/api/') && response.status() >= 400) failures.push(`${response.status()} ${response.url()}`);
    });
    target.on('requestfailed', req => {
      if (!req.failure()?.errorText.includes('ERR_ABORTED')) failures.push(`${req.url()} ${req.failure()?.errorText}`);
    });
  };
  monitor(page);
  const studentContext = await browser.newContext({baseURL});
  const learner = await studentContext.newPage();
  monitor(learner);
  const openFolder = (target, name) => target.getByRole('button', {name: new RegExp(`^Open folder ${name},`)}).click();
  const folderBack = target => target.locator('.course-folder-browser > .course-folder-header > .course-folder-back');
  const root = async target => {
    while (await folderBack(target).count()) await folderBack(target).click();
  };
  const card = (target, title) => target.locator('article').filter({hasText: title});
  const createFolder = async name => {
    await page.getByLabel('New Folder Name').fill(name);
    await page.getByRole('button', {name: 'Create Folder', exact: true}).click();
    await expect(page.getByRole('button', {name: new RegExp(`^Open folder ${name},`)})).toBeVisible();
  };
  const upload = async (title, enabled) => {
    await page.getByRole('button', {name: 'Add Free Study Material', exact: true}).click();
    const form = page.getByRole('heading', {name: 'Publish Free Study Material', exact: true}).locator('..');
    await form.getByLabel('Title', {exact: true}).fill(title);
    await form.getByLabel('Choose File').setInputFiles({name: `${title}.pdf`, mimeType: 'application/pdf', buffer: samplePdf()});
    await form.getByRole('switch', {name: 'Allow PDF download'}).setChecked(enabled);
    await form.getByRole('button', {name: 'Publish Material'}).click();
    await expect(card(page, title)).toBeVisible();
  };
  const downloadedBytes = async target => {
    await target.getByRole('button', {name: 'Download', exact: true}).click();
    await expect(target.getByRole('status')).toHaveText(/Saved in Downloads → Saved on this device/);
    const title = await target.locator('h2').textContent();
    return Buffer.from(await target.page().evaluate(async title => {
      const {savedItems, savedPart} = await import('/assets/saved-content.js?v=merge-resolved-v1');
      const item = (await savedItems('dummy-919876543210')).find(item => item.type === 'free-material' && item.title === title);
      return Array.from(new Uint8Array(await (await savedPart(item, 1)).arrayBuffer()));
    }, title));
  };
  try {
    await page.setViewportSize({width: 1280, height: 900});
    await signIn(page, '99999 99999');
    await page.goto('/#admin');
    await page.getByRole('button', {name: /^Free Study Material Publish/}).click();
    await expect(page.getByRole('navigation', {name: 'Folder path'})).toHaveCount(0);
    await upload(rootTitle, true);
    await createFolder(science);
    await createFolder(emptyFolder);
    await expect(card(page, rootTitle)).toBeVisible();
    await openFolder(page, science);
    await createFolder(chapter);
    await openFolder(page, chapter);
    await createFolder(biology);
    await openFolder(page, biology);
    await expect(page.getByText('No study materials in this folder yet.')).toBeVisible();
    await upload(animal, true);
    await upload(plants, false);
    for (const width of [1280, 768, 390, 320]) {
      await page.setViewportSize({width, height: 900});
      await expect(page.getByRole('button', {name: 'Create Folder', exact: true})).toBeVisible();
      const toolbar = page.locator('.free-material-folder-toolbar');
      const folderControls = await toolbar.evaluate(element => {
        const bounds = node => node.getBoundingClientRect();
        const panel = bounds(element.closest('.panel'));
        const create = bounds(element.querySelector('button[type="submit"]'));
        const edit = bounds(element.querySelector('[aria-label="Edit Folder"]'));
        const remove = bounds(element.querySelector('[aria-label="Delete Folder"]'));
        return {sameRow: Math.abs(create.top - edit.top) <= 1 && Math.abs(edit.top - remove.top) <= 1,
          ordered: create.right <= edit.left && edit.right <= remove.left,
          inside: create.left >= panel.left && remove.right <= panel.right};
      });
      expect(folderControls).toEqual({sameRow: true, ordered: true, inside: true});
      const headingAlignment = await page.locator('.course-folder-header-with-back').evaluate(header => {
        const back = header.querySelector('.course-folder-back').getBoundingClientRect();
        const heading = header.querySelector('.course-folder-heading').getBoundingClientRect();
        return {offset: Math.abs((back.top + back.bottom - heading.top - heading.bottom) / 2),
          ordered: back.right <= heading.left};
      });
      expect(headingAlignment.offset).toBeLessThanOrEqual(1);
      expect(headingAlignment.ordered).toBe(true);
      const item = card(page, animal);
      const editButton = item.getByRole('button', {name: 'Edit', exact: true});
      await expect(editButton).toHaveText('');
      await expect(editButton.locator('svg use')).toHaveAttribute('href', /#edit$/);
      const alignment = await item.evaluate(row => {
        const bounds = node => node.getBoundingClientRect();
        const cardBounds = bounds(row);
        const title = bounds(row.querySelector('h3'));
        const description = bounds(row.querySelector('p.muted'));
        const edit = bounds(row.querySelector('[aria-label="Edit"]'));
        const remove = bounds(row.querySelector('[aria-label="Delete"]'));
        const padding = parseFloat(getComputedStyle(row).paddingTop);
        return {leftPadding: title.left - cardBounds.left, topPadding: title.top - cardBounds.top,
          buttonOffset: Math.abs(edit.top - remove.top), buttonWidthDifference: Math.abs(edit.width - remove.width),
          buttonsToRight: title.right <= edit.left && remove.right <= cardBounds.right,
          extraHeight: cardBounds.height - 2 * padding - Math.max(title.height + description.height + 3.2, edit.height)};
      });
      expect(alignment.leftPadding).toBeGreaterThanOrEqual(12);
      expect(alignment.topPadding).toBeGreaterThanOrEqual(12);
      expect(alignment.buttonOffset).toBeLessThanOrEqual(1);
      expect(alignment.buttonWidthDifference).toBeLessThanOrEqual(1);
      expect(alignment.buttonsToRight).toBe(true);
      expect(alignment.extraHeight).toBeLessThanOrEqual(3);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await page.getByRole('button', {name: 'Delete Folder', exact: true}).click();
    const prompt = page.getByRole('alert');
    await expect(prompt).toContainText('all its subfolders and PDFs');
    expect(await prompt.evaluate(element => {
      const alert = element.getBoundingClientRect();
      const panel = element.closest('.panel').getBoundingClientRect();
      return alert.left >= panel.left && alert.right <= panel.right;
    })).toBe(true);
    await prompt.getByRole('button', {name: 'Cancel', exact: true}).click();
    await page.reload();
    await page.getByRole('button', {name: /^Free Study Material Publish/}).click();
    await expect(page.getByRole('button', {name: new RegExp(`^Open folder ${science},`)})).toBeVisible();
    await openFolder(page, science);
    await openFolder(page, chapter);
    await openFolder(page, biology);
    await expect(card(page, animal)).toContainText('Downloads on');
    await expect(card(page, plants)).toContainText('View only');
    const workspace = await (await request.get('/api/free-materials/workspace', {headers: admin})).json();
    const animalId = workspace.items.find(item => item.title === animal).id;
    const plantsId = workspace.items.find(item => item.title === plants).id;
    const leafId = workspace.folders.find(folder => folder.name === biology).id;
    expect((await request.get(`/api/free-materials/${plantsId}/download`, {headers: student})).status()).toBe(403);
    await signIn(learner);
    await learner.goto('/#home');
    await learner.getByRole('link', {name: /Free Study Material/}).click();
    await expect(card(learner, rootTitle)).toBeVisible();
    await expect(card(learner, animal)).toHaveCount(0);
    await openFolder(learner, emptyFolder);
    await expect(learner.getByText('No study materials in this folder yet.')).toBeVisible();
    await root(learner);
    await openFolder(learner, science);
    await openFolder(learner, chapter);
    await openFolder(learner, biology);
    await expect(learner).toHaveURL(new RegExp(`#free-materials\\?folder=${leafId}$`));
    await learner.reload();
    await expect(card(learner, animal)).toBeVisible();
    await expect(learner.getByRole('navigation', {name: 'Folder path'})).toHaveCount(0);
    await expect(learner.locator('.course-folder-heading')).toHaveText(biology);
    await expect(folderBack(learner)).toBeVisible();
    for (const width of [1280, 768, 390, 320]) {
      await learner.setViewportSize({width, height: 900});
      await expect(card(learner, animal).getByRole('button', {name: 'Download'})).toBeVisible();
      await expect(card(learner, plants).getByRole('button', {name: 'Download'})).toHaveCount(0);
      expect(await learner.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    expect(await downloadedBytes(card(learner, animal))).toEqual(await (await request.get(`/api/free-materials/${animalId}/pages/1`, {headers: student})).body());
    await card(learner, plants).getByRole('link', {name: 'View PDF'}).click();
    await expect(learner.locator('.pdf-reader-pages img').first()).toBeVisible();
    await expect(learner.getByRole('button', {name: 'Download', exact: true})).toHaveCount(0);
    await learner.locator('.site-header').getByRole('button', {name: 'Back to Free study material'}).click();
    await expect(learner).toHaveURL(new RegExp(`#free-materials\\?folder=${leafId}$`));
    await folderBack(learner).click();
    await folderBack(learner).click();
    await expect(learner.getByRole('button', {name: new RegExp(`^Open folder ${chapter},`)})).toBeVisible();
    await expect(card(learner, animal)).toHaveCount(0);
    await openFolder(learner, chapter);
    await openFolder(learner, biology);
    await card(page, animal).getByRole('button', {name: 'Edit', exact: true}).click();
    const editor = page.locator('.admin-edit-screen:not([hidden])');
    await expect(card(page, animal)).toBeHidden();
    await editor.getByRole('switch', {name: 'Allow PDF download'}).uncheck();
    await editor.getByRole('button', {name: 'Save Changes'}).click();
    await expect(card(page, animal)).toContainText('View only');
    await learner.reload();
    await expect(card(learner, animal).getByRole('button', {name: 'Download'})).toHaveCount(0);
    expect((await request.get(`/api/free-materials/${animalId}/download`, {headers: student})).status()).toBe(403);
    await card(learner, animal).getByRole('link', {name: 'View PDF'}).click();
    await expect(learner.locator('.pdf-reader-pages img').first()).toBeVisible();
    await learner.locator('.site-header').getByRole('button', {name: 'Back to Free study material'}).click();
    await card(page, animal).getByRole('button', {name: 'Edit', exact: true}).click();
    const replacement = samplePdf('Replaced free study material');
    await editor.getByLabel('Replace PDF (optional)').setInputFiles({name: 'replacement.pdf', mimeType: 'application/pdf', buffer: replacement});
    await editor.getByRole('switch', {name: 'Allow PDF download'}).check();
    await editor.getByRole('button', {name: 'Save Changes'}).click();
    await expect(card(page, animal)).toContainText('Downloads on');
    await learner.reload();
    expect(await downloadedBytes(card(learner, animal))).toEqual(await (await request.get(`/api/free-materials/${animalId}/pages/1`, {headers: student})).body());
    const editFolder = page.getByRole('button', {name: 'Edit Folder', exact: true});
    await expect(editFolder).toHaveText('');
    await expect(editFolder.locator('svg use')).toHaveAttribute('href', /#edit$/);
    await editFolder.click();
    await page.getByLabel('Folder Name', {exact: true}).fill(renamed);
    await page.getByRole('button', {name: 'Save Folder', exact: true}).click();
    await expect(page.locator('.course-folder-heading')).toHaveText(renamed);
    await learner.reload();
    await expect(learner.locator('.course-folder-heading')).toHaveText(renamed);
    await card(page, plants).getByRole('button', {name: 'Delete', exact: true}).click();
    expect(await card(page, plants).getByRole('alert').evaluate(element => {
      const prompt = element.getBoundingClientRect();
      const container = element.closest('.manage-item').getBoundingClientRect();
      return prompt.left >= container.left && prompt.right <= container.right;
    })).toBe(true);
    await card(page, plants).getByRole('button', {name: 'Yes, Delete'}).click();
    await expect(card(page, plants)).toHaveCount(0);
    await learner.reload();
    await expect(card(learner, plants)).toHaveCount(0);
    await root(page);
    await openFolder(page, science);
    await page.getByRole('button', {name: 'Delete Folder', exact: true}).click();
    await expect(page.getByRole('alert')).toContainText('all its subfolders and PDFs');
    await page.getByRole('button', {name: 'Cancel', exact: true}).click();
    await expect(page.getByRole('button', {name: 'Delete Folder', exact: true})).toBeVisible();
    await page.getByRole('button', {name: 'Delete Folder', exact: true}).click();
    await page.getByRole('button', {name: 'Yes, Delete'}).click();
    await expect(page.getByRole('button', {name: new RegExp(`^Open folder ${science},`)})).toHaveCount(0);
    await learner.reload();
    await expect(learner).toHaveURL(/#free-materials$/);
    await expect(card(learner, animal)).toHaveCount(0);
    await expect(card(learner, rootTitle)).toBeVisible();
    expect((await request.get(`/api/free-materials/${animalId}`, {headers: student})).status()).toBe(404);
    expect(errors).toEqual([]);
    expect(failures).toEqual([]);
    expect(nativeDownloads).toHaveLength(2);
    expect(nativeDownloads.every(name => name === `${animal}.pdf`)).toBe(true);
  } finally {
    const response = await request.get('/api/free-materials/workspace', {headers: admin});
    const workspace = await response.json();
    for (const folder of workspace.folders.filter(item => [science, emptyFolder].includes(item.name))) {
      await request.delete(`/api/admin/free-materials/folders/${folder.id}`, {headers: admin});
    }
    for (const item of workspace.items.filter(item => item.title === rootTitle)) {
      await request.delete(`/api/admin/free-materials/${item.id}`, {headers: admin});
    }
    await studentContext.close();
  }
});

test('mobile page and admin back buttons return to the correct level', async ({page}) => {
  await page.setViewportSize({width: 320, height: 740});
  await signIn(page, '99999 99999');
  await page.goto('/#home');
  await page.getByRole('link', {name: /Free Test Series/}).click();
  await expect(page.locator('.site-header').getByRole('heading', {name: 'Free test series'})).toBeVisible();
  expect(await page.evaluate(() => {
    window.__missionPaymentInProgress = true;
    return window.__missionSelectionBack();
  })).toBe(true);
  await expect(page).toHaveURL(/#free-tests$/);
  await expect(page.locator('#notice')).toContainText('Payment is in progress');
  await page.evaluate(() => { window.__missionPaymentInProgress = false; });
  expect(await page.evaluate(() => window.__missionSelectionBack())).toBe(true);
  await expect(page).toHaveURL(/#home$/);
  await expect(page.locator('.site-header .brand')).toBeVisible();
  expect(await page.evaluate(() => window.__missionSelectionBack())).toBe(false);
  await page.goto('/#admin');
  const area = page.getByRole('button', {name: /Free Study Material/});
  await expect(page.locator('.admin-analytics')).toBeVisible();
  await expect(page.locator('.admin-stat-icon').first()).toHaveCSS('color', 'rgb(255, 255, 255)');
  for (const width of [320, 1024]) {
    await page.setViewportSize({width, height: 740});
    const alignment = await page.locator('.admin-area-card').evaluateAll(cards => cards.map(card => {
      const bounds = node => node.getBoundingClientRect();
      const container = bounds(card);
      const title = bounds(card.querySelector('strong'));
      const description = bounds(card.querySelector('small'));
      const icon = bounds(card.querySelector('.admin-area-icon'));
      const arrow = bounds(card.querySelector('.admin-area-arrow'));
      return {
        textGap: description.top - title.bottom,
        iconOffset: Math.abs((icon.top + icon.bottom - container.top - container.bottom) / 2),
        arrowOffset: Math.abs((arrow.top + arrow.bottom - container.top - container.bottom) / 2),
        fits: title.right <= arrow.left && description.right <= arrow.left,
      };
    }));
    for (const card of alignment) {
      expect(card.textGap).toBeLessThanOrEqual(4);
      expect(card.iconOffset).toBeLessThanOrEqual(1);
      expect(card.arrowOffset).toBeLessThanOrEqual(1);
      expect(card.fits).toBe(true);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  }
  await page.setViewportSize({width: 320, height: 740});
  await area.hover();
  await expect(area.locator('small')).toHaveCSS('color', 'rgb(255, 255, 255)');
  await area.click();
  await expect(page.locator('.site-header').getByRole('heading', {name: 'Free Study Material'})).toBeVisible();
  await expect(page.locator('.admin-analytics')).toBeHidden();
  await expect(page.locator('main > .lead')).toBeHidden();
  await page.getByRole('button', {name: 'Filter Free Study Material'}).click();
  await expect(page.getByRole('searchbox', {name: 'Filter Free Study Material'})).toBeVisible();
  await page.getByRole('button', {name: 'Filter Free Study Material'}).click();
  await page.getByRole('button', {name: 'Add Free Study Material'}).click();
  await expect(page.getByRole('button', {name: 'Publish Material'})).toBeVisible();
  expect(await page.evaluate(() => window.__missionSelectionBack())).toBe(true);
  await expect(page.getByRole('button', {name: 'Publish Material'})).toBeHidden();
  await expect(page.getByRole('button', {name: 'Add Free Study Material'})).toBeVisible();
  await page.locator('.site-header').getByRole('button', {name: 'All Areas'}).click();
  await expect(page.getByRole('button', {name: /Free Study Material/})).toBeVisible();
  await expect(page.locator('.admin-analytics')).toBeVisible();
  await expect(page.locator('.site-header').getByRole('heading', {name: 'Admin workspace'})).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test('desktop admin sections have one back button and return through each level', async ({page}) => {
  await page.setViewportSize({width: 1024, height: 768});
  await signIn(page, '99999 99999');
  await page.goto('/#admin');
  const workspaceBack = page.locator('main > .page-heading-row > .page-back');
  await expect(workspaceBack).toBeVisible();
  for (const label of ['Free Study Material', 'Courses', 'Free Test Series', 'Support']) {
    await page.locator('.admin-area-card').filter({has: page.getByText(label, {exact: true})}).click();
    await expect(workspaceBack).toBeVisible();
    await expect(workspaceBack).toHaveAttribute('aria-label', 'All Areas');
    await expect(page.locator('.admin-section-toolbar .admin-back-button')).toBeHidden();
    if (label === 'Free Study Material') {
      await page.getByRole('button', {name: 'Add Free Study Material'}).click();
      await expect(page.getByRole('button', {name: 'Publish Material'})).toBeVisible();
      await workspaceBack.click();
      await expect(page.getByRole('button', {name: 'Publish Material'})).toBeHidden();
      await expect(page.getByRole('button', {name: 'Add Free Study Material'})).toBeVisible();
    }
    await workspaceBack.click();
    await expect(workspaceBack).toBeVisible();
    await expect(page.locator('.admin-area-grid')).toBeVisible();
  }
});

test('mobile home shortcuts remain readable without clipping', async ({page}) => {
  await signIn(page);
  for (const width of [320, 360, 390]) {
    await page.setViewportSize({width, height: 800});
    await page.goto('/#home');
    const descriptions = page.locator('.shortcut-grid .shortcut small');
    await expect(descriptions).toHaveCount(11);
    for (const description of await descriptions.all()) {
      const layout = await description.evaluate(element => ({
        fontSize: parseFloat(getComputedStyle(element).fontSize),
        clipped: element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight,
      }));
      expect(layout.fontSize).toBeGreaterThanOrEqual(12.8);
      expect(layout.clipped).toBe(false);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  }
});

test('mobile back follows the current affairs archive levels', async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  await signIn(page);
  await page.route('**/api/content/current-affairs', route => route.fulfill({json: [
    {id: 'archive-example', title: 'Archive example', publishedAt: '2026-03-10'},
  ]}));
  await page.goto('/#home');
  await page.getByRole('link', {name: /Current Affairs/}).click();
  await page.getByRole('button', {name: '2026', exact: true}).click();
  await page.getByRole('button', {name: /March-2026/}).click();
  await expect(page.getByText('Archive example')).toBeVisible();
  await expect(page.locator('#main .affairs-back')).toBeHidden();
  await page.locator('.site-header').getByRole('button', {name: '2026 Months'}).click();
  await expect(page.getByRole('button', {name: /March-2026/})).toBeVisible();
  await page.locator('.site-header').getByRole('button', {name: 'All Years'}).click();
  await expect(page.getByRole('button', {name: '2026', exact: true})).toBeVisible();
  await page.locator('.site-header').getByRole('button', {name: 'Back'}).click();
  await expect(page).toHaveURL(/#home$/);
});

test('current affairs has one parent back and separate PDF and video actions', async ({page}) => {
  await page.setViewportSize({width: 1024, height: 844});
  const item = {id: 'archive-media', title: 'Daily update', kind: 'current-affairs',
    publishedAt: '2025-07-25', media: {pdf: {pages: 3}, video: {}}};
  await page.route('**/api/content/current-affairs', route => route.fulfill({json: [item]}));
  await page.route('**/api/resources/archive-media', route => route.fulfill({json: item}));
  await page.route('**/api/resources/archive-media/video/link', route => route.fulfill({json: {url: '/example.mp4'}}));
  await signIn(page);
  await page.goto('/#current-affairs');
  await page.getByRole('button', {name: '2025', exact: true}).click();
  await expect(page.locator('#main .affairs-back')).toBeHidden();
  await page.locator('#main .page-back').click();
  await expect(page.getByRole('button', {name: '2025', exact: true})).toBeVisible();
  await page.getByRole('button', {name: '2025', exact: true}).click();
  await page.getByRole('button', {name: /July-2025/}).click();
  const card = page.locator('.affairs-resource-card');
  await expect(card.getByText('3 PDF pages')).toHaveCount(0);
  await expect(card.getByRole('link', {name: 'View PDF'})).toBeVisible();
  await expect(card.getByRole('link', {name: 'Watch Video'})).toBeVisible();
  await card.getByRole('link', {name: 'Watch Video'}).click();
  await expect(page.getByRole('heading', {name: 'Watch Video'})).toBeVisible();
  await expect(page.locator('#main')).not.toContainText('null');
  await expect(page.locator('.video-download-action')).toHaveCount(0);
  await expect(page.locator('.affairs-pdf')).toHaveCount(0);
  await page.locator('#main .page-back').click();
  await expect(page.locator('.affairs-resource-card')).toBeVisible();
  await page.locator('.affairs-resource-card').getByRole('link', {name: 'View PDF'}).click();
  await expect(page.getByRole('heading', {name: 'Read PDF'})).toBeVisible();
  await expect(page.getByRole('heading', {name: 'Watch Video'})).toHaveCount(0);
});

test('ebook details keep the page heading and back button after loading', async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  await signIn(page);
  await page.route('**/api/ebooks', route => route.fulfill({json: [
    {id: 'ebook-example', title: 'Example e-book', description: 'Study notes', price: 10000, pages: 1},
  ]}));
  await page.route('**/api/ebook-orders', route => route.fulfill({json: [
    {ebook: 'ebook-example', status: 'pending', reference: 'TEST123'},
  ]}));
  await page.route('**/api/ebooks/ebook-example/payment', route => route.fulfill({json: {
    amount: 10000, order: {status: 'pending', reference: 'TEST123'},
  }}));
  await page.goto('/#book-store');
  await page.getByRole('link', {name: 'View Payment Status'}).click();
  await expect(page.locator('.site-header').getByRole('heading', {name: 'Example e-book'})).toBeVisible();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('dialog').getByText('Payment Under Review')).toBeVisible();
  await expect(page.getByRole('dialog').getByText('Pay online with Razorpay')).toHaveCount(0);
  await page.getByRole('button', {name: 'Close payment options'}).click();
  await page.locator('.site-header').getByRole('button', {name: 'Back'}).click();
  await expect(page).toHaveURL(/#book-store$/);
  await expect(page.getByRole('link', {name: 'View Payment Status'})).toBeVisible();
});

test('mobile e-book checkout offers Razorpay and unlocks after verification', async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  await page.addInitScript(() => {
    window.Razorpay = class {
      constructor(options) { this.options = options; }
      on() {}
      open() {
        window.cancelEbookPayment = () => this.options.modal.ondismiss();
        window.completeEbookPayment = () => this.options.handler({
          razorpay_order_id: 'order_ebook', razorpay_payment_id: 'pay_ebook', razorpay_signature: 'signature',
        });
      }
    };
  });
  await signIn(page);
  let purchased = false;
  await page.route('**/api/ebooks', route => route.fulfill({json: [
    {id: 'ebook-example', title: 'Example e-book', description: 'Study notes', price: 10000, pages: 0},
  ]}));
  await page.route('**/api/ebook-orders', route => route.fulfill({json: purchased ?
    [{ebook: 'ebook-example', status: 'approved'}] : []}));
  await page.route('**/api/ebooks/ebook-example/payment', route => route.fulfill({json: {
    amount: 10000, onlinePayment: true, payment: {configured: false}, order: null,
  }}));
  await page.route('**/api/ebooks/ebook-example/checkout', route => route.fulfill({json: {
    amount: 10000, originalAmount: 10000, discountAmount: 0, couponCode: '',
  }}));
  await page.route('**/api/ebooks/ebook-example/razorpay-order', route => {
    expect(route.request().postDataJSON()).toEqual({expectedAmount: 10000});
    return route.fulfill({json: {
      order_id: 'order_ebook', amount: 10000, currency: 'INR', key_id: 'test_key', description: 'Example e-book',
    }});
  });
  await page.route('**/api/ebooks/razorpay-verify', route => {
    expect(route.request().postDataJSON().razorpay_payment_id).toBe('pay_ebook');
    purchased = true;
    return route.fulfill({json: {success: true, status: 'approved'}});
  });
  let cancelled = false;
  await page.route('**/api/cancel-payment', route => {
    expect(route.request().postDataJSON()).toEqual({
      orderId: 'order_ebook', ebookId: 'ebook-example', courseId: null,
    });
    cancelled = true;
    return route.fulfill({json: {success: true, status: 'cancelled'}});
  });
  await page.goto('/#ebook/ebook-example');
  const dialog = page.getByRole('dialog');
  const pay = dialog.getByRole('button', {name: /Make payment/});
  await expect(pay).toBeVisible();
  const bounds = await pay.boundingBox();
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  await pay.click();
  await expect(dialog).toBeHidden();
  await page.evaluate(() => window.cancelEbookPayment());
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Payment cancelled');
  await expect.poll(() => cancelled).toBe(true);
  await pay.click();
  await expect(dialog).toBeHidden();
  await page.evaluate(() => window.completeEbookPayment());
  await expect(page.locator('.pdf-reader')).toBeVisible();
});

test('e-book checkout is Razorpay-only and explains when Razorpay is unavailable', async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  await signIn(page);
  let onlinePayment = true;
  await page.route('**/api/ebooks', route => route.fulfill({json: [
    {id: 'ebook-example', title: 'Example e-book', price: 10000, pages: 1},
  ]}));
  await page.route('**/api/ebook-orders', route => route.fulfill({json: []}));
  await page.route('**/api/ebooks/ebook-example/payment', route => route.fulfill({json: {
    amount: 10000, onlinePayment, order: null,
  }}));
  await page.goto('/#ebook/ebook-example');
  let dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', {name: /Make payment/})).toBeVisible();
  await expect(dialog.getByLabel('UPI Transaction Reference')).toHaveCount(0);
  onlinePayment = false;
  await page.reload();
  dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Online payment is not available right now.')).toBeVisible();
  await expect(dialog.getByRole('link', {name: 'Contact Support'})).toBeVisible();
  await expect(dialog.getByLabel('UPI Transaction Reference')).toHaveCount(0);
});

test('Home and admin hide only the removed shortcuts', async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  await signIn(page, '99999 99999');
  await page.goto('/#home');
  await expect(page.locator('a[href="#materials"]')).toHaveCount(0);
  await expect(page.locator('a[href="#free-materials"]')).toBeVisible();
  await page.goto('/#admin');
  await expect(page.getByRole('button', {name: /Payment Settings/})).toHaveCount(0);
  await expect(page.getByRole('button', {name: /Course Payments/})).toBeVisible();
});

test('upcoming course mock test shows the scheduled IST opening time', async ({page, request}) => {
  await page.setViewportSize({width: 390, height: 844});
  const admin = {Authorization: 'Bearer dummy:+919999999999'};
  const student = {Authorization: 'Bearer dummy:+919876543210'};
  const courseId = 'sample-bank-exam';
  const created = await request.post(`/api/admin/courses/${courseId}/tests`, {headers: admin, data: {
    title: 'Scheduled mock test', questions: [{prompt: 'One?', options: ['A', 'B'], answer: 0}],
    live: true, startsAt: '2099-12-11T18:00:00', expiresAt: '2099-12-11T20:00:00',
    durationMinutes: 60, attemptsLimit: 2,
  }});
  expect(created.status()).toBe(201);
  const {id} = await created.json();
  try {
    await payCourse(request, courseId, student);
    await signIn(page);
    await page.goto(`/#test/${courseId}/${id}`);
    await expect(page.getByText('This live test opens on 11/12/2099, 6:00:00 pm.')).toBeVisible();
    await page.getByRole('button', {name: 'Try Again'}).click();
    await expect(page.getByText('This live test opens on 11/12/2099, 6:00:00 pm.')).toBeVisible();
  } finally {
    await request.delete(`/api/admin/published/tests/${id}`, {headers: admin});
  }
});

test('upcoming free test shows the scheduled IST opening time', async ({page, request}) => {
  await page.setViewportSize({width: 390, height: 844});
  const admin = {Authorization: 'Bearer dummy:+919999999999'};
  const created = await request.post('/api/admin/free-tests', {headers: admin, data: {
    title: 'Scheduled free test', questions: [{prompt: 'One?', options: ['A', 'B'], answer: 0}],
    live: true, startsAt: '2099-12-11T08:00:00', expiresAt: '2099-12-11T10:00:00',
    durationMinutes: 60, attemptsLimit: 2,
  }});
  expect(created.status()).toBe(201);
  const {id} = await created.json();
  try {
    await signIn(page);
    await page.goto('/#free-tests');
    await page.locator(`a[href="#test/free-tests/${id}"]`).click();
    await expect(page.getByText('This live test opens on 11/12/2099, 8:00:00 am.')).toBeVisible();
    await page.getByRole('button', {name: 'Try Again'}).click();
    await expect(page.getByText('This live test opens on 11/12/2099, 8:00:00 am.')).toBeVisible();
  } finally {
    await request.delete(`/api/admin/published/tests/${id}`, {headers: admin});
  }
});

test('free tests reuse manual and imported questions and respect publication', async ({page, request}) => {
  await page.setViewportSize({width: 390, height: 844});
  const suffix = Date.now();
  const manualTitle = `Free manual ${suffix}`;
  const importTitle = `Free import ${suffix}`;
  const admin = {Authorization: 'Bearer dummy:+919999999999'};
  const student = {Authorization: 'Bearer dummy:+919876543210'};
  try {
    await signIn(page, '99999 99999');
    await page.goto('/#admin');
    await page.getByRole('button', {name: /Free Test Series/}).click();
    await page.getByRole('button', {name: 'Add Free Test'}).click();
    const form = page.locator('.publish-test-panel');
    await form.getByLabel('Test Creation Method').selectOption('manual');
    await form.getByRole('button', {name: 'Continue to Import File', exact: true}).click();
    await form.getByRole('button', {name: 'Continue to Review', exact: true}).click();
    const manual = form.locator('.manual-questions:not(.imported-question-review)');
    await manual.getByLabel('Question Text').fill('What is 2 + 2?');
    await manual.getByLabel('Option A', {exact: true}).fill('3');
    await manual.getByLabel('Option B', {exact: true}).fill('4');
    await manual.getByLabel('Option C', {exact: true}).fill('5');
    await manual.getByLabel('Option D', {exact: true}).fill('6');
    await manual.getByLabel('Correct Answer').selectOption('1');
    await form.getByRole('button', {name: 'Continue to Final', exact: true}).click();
    await form.getByLabel('Test Title').fill(manualTitle);
    await form.getByRole('button', {name: 'Publish Test'}).click();
    const manualCard = page.locator('.manage-item').filter({hasText: manualTitle});
    await expect(manualCard).toBeVisible();
    await manualCard.locator('summary').click();
    await manualCard.getByRole('button', {name: 'Unpublish'}).click();
    await expect(manualCard.getByRole('button', {name: 'Publish', exact: true})).toBeVisible();
    const adminList = await (await request.get('/api/admin/published', {headers: admin})).json();
    const id = adminList.freeTests.find(item => item.title === manualTitle).id;
    expect(adminList.tests.some(item => item.id === id)).toBe(false);
    expect((await request.get(`/api/tests/${id}`, {headers: student})).status()).toBe(404);
    await manualCard.getByRole('button', {name: 'Publish', exact: true}).click();
    await expect(manualCard.getByRole('button', {name: 'Unpublish'})).toBeVisible();
    await manualCard.getByRole('button', {name: 'Edit', exact: true}).click();
    const editor = page.locator('.admin-edit-screen:not([hidden])');
    await editor.getByLabel('Test Title').fill(`${manualTitle} edited`);
    await editor.getByRole('button', {name: 'Save Changes'}).click();
    await expect(page.locator('.manage-item').filter({hasText: `${manualTitle} edited`})).toBeVisible();

    await page.getByRole('button', {name: 'Add Free Test', exact: true}).click();
    await form.getByLabel('Test Creation Method').selectOption('existing');
    await form.getByRole('button', {name: 'Continue to Import File', exact: true}).click();
    await form.getByLabel('Question File', {exact: false}).first().setInputFiles({
      name: 'questions.txt', mimeType: 'text/plain',
      buffer: Buffer.from('1. What is 2 + 2?\nA. 3\nB. 4\nAnswer: B'),
    });
    await form.locator('.publish-test-import').getByRole('button', {name: 'Import', exact: true}).click();
    await expect(form.locator('.test-wizard-title')).toContainText('Step 3');
    await form.getByRole('button', {name: 'Continue to Final', exact: true}).click();
    await form.getByLabel('Test Title').fill(importTitle);
    await form.getByRole('button', {name: 'Publish Test'}).click();
    await expect(page.locator('.manage-item').filter({hasText: importTitle})).toBeVisible();

    await signIn(page);
    await page.goto('/#home');
    await page.getByRole('link', {name: /Free Test Series/}).click();
    const card = page.locator('article').filter({hasText: `${manualTitle} edited`});
    await expect(card).toContainText('1 question');
    await card.getByRole('link', {name: 'Start Test'}).click();
    await page.getByText('4', {exact: true}).click();
    await submitExam(page);
    await expect(page.getByRole('heading', {name: 'Your Result'})).toBeVisible();
    await expect(page.getByRole('img', {name: 'Score 1 out of 1 marks'})).toBeVisible();
    await page.getByRole('button', {name: 'Return to Free Test Series'}).click();
    await expect(page.locator('article').filter({hasText: `${manualTitle} edited`})).toContainText('First attempt: 1/1');
    await signIn(page, '99999 99999');
    await page.goto('/#admin');
    await page.getByRole('button', {name: /Free Test Series/}).click();
    const deleteCard = page.locator('.manage-item').filter({hasText: `${manualTitle} edited`});
    await deleteCard.locator('summary').click();
    await deleteCard.getByRole('button', {name: 'Delete', exact: true}).click();
    await deleteCard.getByRole('button', {name: 'Yes, Delete'}).click();
    await expect(deleteCard).toHaveCount(0);
    expect((await request.get(`/api/tests/${id}`, {headers: student})).status()).toBe(404);
  } finally {
    const response = await request.get('/api/admin/published', {headers: admin});
    if (response.ok()) {
      const data = await response.json();
      for (const item of data.freeTests.filter(row => row.title.includes(String(suffix)))) {
        await request.delete(`/api/admin/published/tests/${item.id}`, {headers: admin});
      }
    }
  }
});

test('admin can remove a test with results and hide its course', async ({page, request}) => {
  const suffix = Date.now().toString();
  const title = `Deletion Course ${suffix}`;
  const admin = {Authorization: 'Bearer dummy:+919999999999'};
  const created = await request.post('/api/admin/courses', {headers: admin,
    data: {title, description: 'Deletion workflow', price: 14900}});
  expect(created.status()).toBe(201);
  const {id} = await created.json();
  const madeTest = await request.post(`/api/admin/courses/${id}/tests`, {headers: admin,
    data: {title: 'Completed test', questions: [{prompt: '2 + 2?', options: ['3', '4'], answer: 1}]}});
  const testId = (await madeTest.json()).id;
  expect((await request.post(`/api/tests/${testId}/start`, {headers: admin})).status()).toBe(201);
  expect((await request.post(`/api/tests/${testId}/submit`, {headers: admin, data: {answers: [1]}})).status()).toBe(200);
  await signIn(page, '99999 99999');
  await page.goto('/#admin');
  await page.getByRole('button', {name: /Mock Tests/}).click();
  const testGroup = page.locator('.manage-test-course').filter({hasText: title});
  await testGroup.locator(':scope > summary').click();
  const testCard = testGroup.locator('.manage-item').filter({hasText: 'Completed test'});
  await testCard.locator('summary').click();
  await expect(testCard.getByText('1 student attempt')).toBeVisible();
  await testCard.getByRole('button', {name: 'Delete', exact: true}).click();
  await expect(testCard.getByRole('alert')).toContainText('student attempts, results and active sessions');
  await testCard.getByRole('button', {name: 'Yes, Delete'}).click();
  await expect(testCard).toHaveCount(0);
  expect((await request.get(`/api/tests/${testId}`, {headers: admin})).status()).toBe(404);
  await page.locator('[aria-label="All Areas"]:visible').first().click();
  await page.getByRole('button', {name: /^Courses/}).click();
  const courseCard = page.locator('.manage-item').filter({hasText: title});
  await courseCard.locator('summary').click();
  await courseCard.getByRole('button', {name: 'Delete', exact: true}).click();
  await expect(courseCard.getByRole('alert')).toContainText('payment records will be retained');
  await courseCard.getByRole('button', {name: 'Yes, Delete'}).click();
  await expect(courseCard).toHaveCount(0);
  expect((await (await request.get('/api/courses')).json()).some(course => course.id === id)).toBe(false);
});

test('first test score stays beside start while later attempts reach progress', async ({page, request}) => {
  const suffix = Date.now().toString();
  const phone = `98768${suffix.slice(-5)}`;
  const admin = {Authorization: 'Bearer dummy:+919999999999'};
  const student = {Authorization: `Bearer dummy:+91${phone}`};
  const title = `First Score ${suffix}`;
  const created = await request.post('/api/admin/courses', {headers: admin,
    data: {title, description: 'First score workflow', price: 14900}});
  const {id} = await created.json();
  const madeTest = await request.post(`/api/admin/courses/${id}/tests`, {headers: admin,
    data: {title: 'First score test', questions: [{prompt: '2 + 2?', options: ['3', '4'], answer: 1}]}});
  const testId = (await madeTest.json()).id;
  expect((await request.get('/api/me', {headers: student})).status()).toBe(200);
  await payCourse(request, id, student);
  for (const answer of [0, 1]) {
    expect((await request.post(`/api/tests/${testId}/start`, {headers: student})).status()).toBe(201);
    expect((await request.post(`/api/tests/${testId}/submit`, {headers: student, data: {answers: [answer]}})).status()).toBe(200);
  }
  const courseDetails = await request.get(`/api/courses/${id}`, {headers: student});
  expect((await courseDetails.json()).tests.find(test => test.id === testId).questionCount).toBe(1);
  await signIn(page, phone);
  await page.goto(`/#course/${id}`);
  await page.getByRole('tab', {name: 'Test', exact: true}).click();
  const courseTestEntry = page.getByRole('button', {name: 'Open test First score test, 1 question'});
  await expect(courseTestEntry).toBeVisible();
  await courseTestEntry.click();
  const courseTestDetails = page.locator('.test-folder-card').filter({hasText: 'First score test'});
  await expect(courseTestDetails.getByText('First attempt: 0/1')).toBeVisible();
  await expect(courseTestDetails.getByRole('link', {name: 'Start test'})).toBeVisible();
  await page.goto('/#test-series');
  await page.getByRole('button', {name: `Open tests for ${title}`}).click();
  await page.getByRole('button', {name: 'Open test First score test, 1 question'}).click();
  const testDetails = page.locator('.test-folder-card').filter({hasText: 'First score test'});
  await expect(testDetails.getByText('1 question')).toBeVisible();
  await expect(testDetails.getByText('First attempt: 0/1')).toBeVisible();
  const progress = await (await request.get('/api/progress', {headers: student})).json();
  expect(progress.attempts.filter(attempt => attempt.test === testId)).toHaveLength(2);
  await page.locator('.test-folder-card').filter({hasText: 'First score test'})
    .getByRole('link', {name: 'Start test'}).click();
  await expect(page.getByRole('heading', {name: 'Exam room'})).toBeVisible();
});

test('study timetable shows admin-published sessions only', async ({ page }) => {
  await signIn(page);
  await page.route('**/api/timetable', route => route.fulfill({json: [{
    title: 'Admin Study Session', day: 'Monday', startsAt: '09:00', duration: '60 minutes', description: 'Revision',
  }]}));
  await page.goto('/#timetable');
  await expect(page.getByRole('heading', { name: 'Study timetable' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Published Sessions' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Admin Study Session' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Add a Study Session' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Add to Timetable/ })).toHaveCount(0);
});

test('locked course tabs keep their labels on one line on mobile', async ({page}) => {
  await signIn(page);
  for (const width of [320, 360, 390]) {
    await page.setViewportSize({width, height: 800});
    await page.goto('/#course/sample-bank-exam');
    const tabs = page.getByRole('tablist', {name: 'Course sections'}).getByRole('tab');
    await expect(tabs).toHaveCount(3);
    for (const tab of await tabs.all()) {
      const layout = await tab.evaluate(element => {
        const range = document.createRange();
        range.selectNodeContents(element.firstChild);
        const text = [...range.getClientRects()];
        const box = element.getBoundingClientRect();
        return {lines: text.length, left: text[0]?.left, right: text[0]?.right,
          boxLeft: box.left, boxRight: box.right};
      });
      expect(layout.lines).toBe(1);
      expect(layout.left).toBeGreaterThanOrEqual(layout.boxLeft);
      expect(layout.right).toBeLessThanOrEqual(layout.boxRight);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await page.getByRole('tab', {name: 'Content - locked'}).click();
    await expect(page.getByText('Course Content', {exact: true})).toBeVisible();
  }
});

test('admins can discover all available courses and open one without a purchase', async ({page, request}) => {
  const admin = {Authorization: 'Bearer dummy:+919999999999'};
  const createdCourses = [];
  for (let index = 0; index < 4; index++) {
    const title = `Admin discovery ${Date.now()} ${index}`;
    const response = await request.post('/api/admin/courses', {headers: admin,
      data: {title, description: 'Admin discovery course', price: 10000}});
    expect(response.status()).toBe(201);
    createdCourses.push({title, id: (await response.json()).id});
  }
  await page.route('**/api/me', async route => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    await route.fulfill({response, json: {...await response.json(), purchases: []}});
  });
  let protectedRequests = 0;
  const courseId = createdCourses[0].id;
  const testResponse = await request.post(`/api/admin/courses/${courseId}/tests`, {headers: admin,
    data: {title: 'Admin practice', questions: [{prompt: 'Two plus two?', options: ['3', '4'], answer: 1}]}});
  expect(testResponse.status()).toBe(201);
  let denyAccess = true;
  await page.route(`**/api/courses/${courseId}`, route => {
    protectedRequests++;
    if (denyAccess) return route.fulfill({status: 403, json: {error: 'Access denied.'}});
    return route.continue();
  });
  await signIn(page, '99999 99999');
  await page.goto('/#home');
  for (const course of createdCourses) {
    await expect(page.locator('.home-course-section .card').filter({hasText: course.title})).toBeVisible();
  }
  await page.goto(`/#course/${courseId}`);
  await expect(page.getByRole('button', {name: 'Buy Now', exact: true})).toBeVisible();
  await page.getByRole('tab', {name: 'Content - locked', exact: true}).click();
  await expect(page.locator('.course-content .course-locked-folder')).toBeVisible();
  await page.getByRole('tab', {name: 'Test - locked', exact: true}).click();
  await expect(page.locator('.course-test-panel .course-locked-folder')).toBeVisible();
  expect(protectedRequests).toBe(0);
  await page.getByRole('tab', {name: 'Overview', exact: true}).click();
  await page.getByRole('button', {name: 'Buy Now', exact: true}).click();
  await expect(page.locator('.course-purchase-notice')).toContainText('Access denied.');
  await expect(page.getByRole('tab', {name: 'Content - locked'})).toBeVisible();
  denyAccess = false;
  await page.getByRole('button', {name: 'Buy Now', exact: true}).click();
  await expect(page.getByRole('tab', {name: 'Content', exact: true})).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('heading', {name: 'Study Materials'})).toBeVisible();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByRole('button', {name: 'Download Purchase Receipt'})).toHaveCount(0);
  await page.getByRole('tab', {name: 'Test', exact: true}).click();
  await expect(page.getByRole('heading', {name: 'Practice & Live Tests'})).toBeVisible();
  await page.getByRole('button', {name: /Open test Admin practice/}).click();
  await page.getByRole('link', {name: 'Start test'}).click();
  await expect(page.getByText('Two plus two?')).toBeVisible();
  await page.getByRole('link', {name: 'Back to Course'}).click();
  await page.getByRole('dialog', {name: 'Submit before leaving?'}).getByRole('button', {name: 'Submit test'}).click();
  await page.getByRole('button', {name: 'Return to Course'}).click();
  await expect(page.getByRole('heading', {name: 'Study Materials'})).toBeVisible();
  await expect(page.getByText('Admin Access', {exact: true})).toBeVisible();
  await expect(page.getByRole('button', {name: 'Download Purchase Receipt'})).toHaveCount(0);
  expect(protectedRequests).toBeGreaterThan(0);
  const profile = await (await request.get('/api/me', {headers: admin})).json();
  expect(profile.purchases).not.toContain(courseId);
});

test('dummy student sign-in and protected course access', async ({ page, request }) => {
  await signIn(page);
  await page.goto('/#catalog');
  await expect(page.getByRole('heading', { name: 'All courses' })).toBeVisible();
  await page.goto('/#course/sample-bank-exam');
  await page.getByRole('tab', { name: 'Content - locked' }).click();
  await expect(page.getByText('Course Content', {exact: true})).toBeVisible();
  await expect(page.getByText(/You need to purchase .* to unlock its study materials and discussions\./)).toBeVisible();
  await expect(page.locator('.course-content .course-locked-folder')).toHaveAttribute('aria-disabled', 'true');
  await expect(page.locator('.course-content .course-locked-folder a, .course-content .course-locked-folder button')).toHaveCount(0);
  await expect(page.locator('.course-content .course-lock-thumbnail')).toBeVisible();
  await expect(page.locator('.course-content .course-lock-icon use')).toHaveAttribute('href', /#lock$/);
  await expect(page.locator('.course-tab[aria-label="Content - locked"] svg use')).toHaveAttribute('href', /#lock$/);
  await page.getByRole('tab', { name: 'Test - locked' }).click();
  await expect(page.getByText(/You need to purchase .* to access practice and live tests\./)).toBeVisible();
  await expect(page.locator('.course-test-panel .course-lock-thumbnail')).toBeVisible();
  await expect(page.locator('.course-tab[aria-label="Test - locked"] svg use')).toHaveAttribute('href', /#lock$/);
  await page.getByRole('tab', { name: 'Content - locked' }).click();
  await page.locator('.course-content .course-content-buy').click();
  await expect(page.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.course-purchase-notice')).toContainText('Select Buy Now on the overview to continue.');
  await expect(page.getByRole('button', { name: 'Buy Now' }).first()).toBeVisible();
  const direct = await request.get('/api/courses/sample-bank-exam', {
    headers: { Authorization: 'Bearer dummy:+919876543210' },
  });
  expect(direct.status()).toBe(403);
});

test('student pays with Razorpay and the course unlocks immediately', async ({ page, request }) => {
  await installFakeRazorpayCheckout(page);
  const phone = `98765${Date.now().toString().slice(-5)}`;
  const headers = { Authorization: `Bearer dummy:+91${phone}` };
  await signIn(page, phone);
  expect((await request.get('/api/courses/sample-bank-exam', { headers })).status()).toBe(403);
  await page.goto('/#course/sample-bank-exam');
  await page.getByRole('button', { name: 'Buy Now' }).first().click();
  await expect(page.getByLabel('UPI Transaction Reference')).toHaveCount(0);
  await page.getByRole('button', { name: /Make payment/ }).click();
  await expect(page.getByText('Purchased · Approved')).toBeVisible();
  expect((await request.get('/api/courses/sample-bank-exam', { headers })).status()).toBe(200);
});

test('legacy course payment records are read-only and cannot be approved manually', async ({ page, request }) => {
  const phone = `98766${Date.now().toString().slice(-5)}`;
  const headers = { Authorization: `Bearer dummy:+91${phone}` };
  const admin = {Authorization: 'Bearer dummy:+919999999999'};
  const reference = Date.now().toString().slice(-12);
  await signIn(page, phone);
  legacyOrder({ headers, course: 'sample-bank-exam', status: 'pending', reference });
  await page.goto('/#course/sample-bank-exam');
  await page.getByRole('button', { name: 'Buy Now' }).first().click();
  await expect(page.getByRole('heading', { name: 'Payment Submitted' })).toBeVisible();
  expect((await request.get('/api/courses/sample-bank-exam', { headers })).status()).toBe(403);
  await signIn(page, '99999 99999');
  await page.goto('/#admin');
  await expect(page.getByRole('heading', { name: 'Admin workspace' })).toBeVisible();
  await page.getByRole('button', { name: /Course Payments/ }).click();
  await page.locator('.admin-payment-group').filter({hasText: reference}).locator(':scope > summary').click();
  const payment = page.locator('.payment-request').filter({ hasText: reference });
  await payment.locator('summary').first().click();
  await expect(payment.getByRole('button', { name: 'Approve and Unlock' })).toHaveCount(0);
  expect((await request.post(`/api/admin/payments/${reference}/approve`, {headers: admin, data: {}})).status()).toBe(410);

  await signIn(page, phone);
  await page.goto('/#course/sample-bank-exam');
  await expect(page.getByRole('button', { name: 'Buy Now' })).toBeVisible();
  const owned = await request.get('/api/courses/sample-bank-exam', {
    headers: { Authorization: `Bearer dummy:+91${phone}` },
  });
  expect(owned.status()).toBe(403);
});

test('another student cannot access direct course, test, PDF or video APIs', async ({ request }) => {
  const unauthorized = [
    '/api/courses/sample-bank-exam',
    '/api/courses/sample-bank-exam/receipt.pdf',
    '/api/tests/sample-bank-exam-test-01',
    '/api/tests/sample-bank-exam-test-01/question-paper.pdf',
  ];
  for (const path of unauthorized) {
    const response = await request.get(path, {
      headers: { Authorization: 'Bearer dummy:+919876543299' },
    });
    expect([403, 404]).toContain(response.status());
  }
});

test('course payment approval controls every course resource after refresh and sign-out', async ({ page, request }) => {
  test.setTimeout(90_000);
  const suffix = Date.now().toString();
  const title = `Approval Course ${suffix}`;
  const phone = `98767${suffix.slice(-5)}`;
  const buyer = {Authorization: `Bearer dummy:+91${phone}`};
  const other = {Authorization: 'Bearer dummy:+919876543298'};
  const admin = {Authorization: 'Bearer dummy:+919999999999'};
  const created = await request.post('/api/admin/courses', {headers: admin,
    data: {title, description: 'Protected course content', price: 14900, downloadsEnabled: true}});
  expect(created.status()).toBe(201);
  const {id} = await created.json();
  const coursePath = `/api/courses/${id}`;
  const createFolder = await request.post(`/api/admin/courses/${id}/folders`, {headers: admin,
    data: {kind: 'content', name: 'Private folder'}});
  const folderId = (await createFolder.json()).id;
  const bookResponse = await request.post(`/api/admin/courses/${id}/books?title=Private%20PDF&folderId=${folderId}`,
    {headers: {...admin, 'Content-Type': 'application/octet-stream'}, data: samplePdf()});
  expect(bookResponse.status()).toBe(201);
  const bookId = (await bookResponse.json()).id;
  const videoResponse = await request.post(`/api/admin/courses/${id}/videos?title=Private%20Video&subject=General&chapter=One&folderId=${folderId}`,
    {headers: {...admin, 'Content-Type': 'video/mp4'},
      data: Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(64, 1)])});
  expect(videoResponse.status()).toBe(201);
  const videoId = (await videoResponse.json()).id;
  const testResponse = await request.post(`/api/admin/courses/${id}/tests`, {headers: admin,
    data: {title: 'Private Test', questions: [{prompt: 'What is 2 + 2?', options: ['3', '4'], answer: 1}]}});
  expect(testResponse.status()).toBe(201);
  const testId = (await testResponse.json()).id;
  const youtube = await request.post('/api/admin/videos', {headers: admin,
    data: {course: id, title: 'Private YouTube lesson', description: 'Course lesson', url: 'https://youtu.be/dQw4w9WgXcQ'}});
  expect(youtube.status()).toBe(201);
  const youtubeId = (await youtube.json()).id;
  const protectedPaths = [coursePath, `/api/tests/${testId}`, `/api/tests/${testId}/question-paper.pdf`,
    `/api/tests/${testId}/leaderboard`, `/api/books/${bookId}/pages/1`, `/api/videos/${videoId}/link`];
  const blocked = async headers => {
    for (const path of protectedPaths) expect((await request.get(path, {headers})).status(), path).toBe(403);
    expect((await request.post(`/api/tests/${testId}/start`, {headers})).status()).toBe(403);
    expect((await request.put(`/api/tests/${testId}/progress`, {headers, data: {answers: []}})).status()).toBe(403);
    expect((await request.post(`/api/tests/${testId}/submit`, {headers, data: {answers: [1]}})).status()).toBe(403);
    expect((await request.post(`${coursePath}/messages`, {headers, data: {text: 'Denied'}})).status()).toBe(403);
    const list = await (await request.get('/api/videos/accessible', {headers})).json();
    expect(list.some(video => video.id === youtubeId)).toBe(false);
  };
  for (const path of protectedPaths) expect((await request.get(path)).status(), path).toBe(401);
  expect((await request.get(`/api/videos/${videoId}/file`)).status()).toBe(403);
  expect((await (await request.get('/api/videos')).json()).some(video => video.id === youtubeId)).toBe(false);
  await blocked(buyer);
  await blocked(other);
  expect((await request.get(`/api/admin/courses/${id}/workspace?kind=content`, {headers: buyer})).status()).toBe(403);
  expect((await request.get(coursePath, {headers: admin})).status()).toBe(200);

  await signIn(page, phone);
  await page.goto('/#catalog');
  await page.getByRole('link', {name: `Open course: ${title}`}).click();
  await page.getByRole('button', {name: 'Buy Now'}).first().click();
  await expect(page.getByRole('heading', {name: 'Payment summary'})).toBeVisible();
  for (const route of [`book/${id}/${bookId}`, `video/${id}/${videoId}`, `test/${id}/${testId}`]) {
    await page.goto(`/#${route}`);
    await expect(page.getByText('Purchase this course to unlock it.')).toBeVisible();
  }
  // A request that is still waiting for review (an older manual payment) unlocks nothing.
  const reference = `UPI${suffix}`;
  legacyOrder({headers: buyer, course: id, status: 'pending', reference});
  await page.goto(`/#course/${id}`);
  await page.getByRole('button', {name: 'Buy Now'}).first().click();
  await expect(page.getByText('Awaiting Admin Approval')).toBeVisible();
  await page.reload();
  await page.getByRole('button', {name: 'Buy Now'}).first().click();
  await expect(page.getByText('Awaiting Admin Approval')).toBeVisible();
  await blocked(buyer);

  await signIn(page, '99999 99999');
  await page.goto('/#admin');
  await page.getByRole('button', {name: /Course Payments/}).click();
  await page.locator('.admin-payment-group').filter({hasText: reference}).locator(':scope > summary').click();
  let payment = page.locator('.payment-request').filter({hasText: reference});
  await payment.locator('summary').first().click();
  await expect(payment.getByText(`+91${phone}`).first()).toBeVisible();
  await expect(payment.getByRole('button', {name: 'Reject', exact: true})).toHaveCount(0);
  expect((await request.post(`/api/admin/payments/${reference}/reject`, {headers: admin, data: {note: 'Reference not verified'}})).status()).toBe(410);

  // Manual rejection is read-only through the API now, so the rejected legacy state is written directly.
  legacyOrder({headers: buyer, course: id, status: 'rejected', reference, note: 'Reference not verified'});
  await signIn(page, phone);
  await page.goto(`/#course/${id}`);
  await page.getByRole('button', {name: 'Buy Now'}).first().click();
  await expect(page.getByText('Previous payment not approved')).toBeVisible();
  await expect(page.getByText('Reference not verified')).toBeVisible();
  await blocked(buyer);
  await expect(page.getByLabel('UPI Transaction Reference')).toHaveCount(0);
  await installFakeRazorpayCheckout(page);
  await page.reload();
  await page.getByRole('button', {name: 'Buy Now'}).first().click();
  await page.getByRole('button', {name: /Make payment/}).click();
  await expect(page.getByText('Purchased · Approved')).toBeVisible();
  await signIn(page, phone);
  await page.goto(`/#course/${id}`);
  await expect(page.getByText('Purchased · Approved')).toBeVisible();
  await expect(page.getByRole('heading', {name: 'Study Materials', exact: true})).toBeVisible();
  await page.getByLabel('Your Review').fill('A helpful course.');
  await page.getByRole('button', {name: 'Save Review'}).click();
  await expect(page.getByText('Choose a rating before saving your review.')).toBeVisible();
  await page.getByRole('radio', {name: '5 stars'}).check();
  await page.getByRole('button', {name: 'Save Review'}).click();
  await expect(page.getByText('Review saved.')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Private folder')).toBeVisible();
  for (const path of [coursePath, `/api/tests/${testId}`, `/api/books/${bookId}/pages/1`, `/api/videos/${videoId}/link`]) {
    expect((await request.get(path, {headers: buyer})).status(), path).toBe(200);
  }
  const link = await (await request.get(`/api/videos/${videoId}/link`, {headers: buyer})).json();
  expect((await request.get(link.url)).status()).toBe(200);
  const studentStatus = `/api/admin/users/dummy-91${phone}/status`;
  expect((await request.post(studentStatus, {headers: admin, data: {disabled: true}})).status()).toBe(204);
  expect((await request.get(coursePath, {headers: buyer})).status()).toBe(403);
  expect((await request.get(link.url)).status()).toBe(403);
  expect((await request.post(studentStatus, {headers: admin, data: {disabled: false}})).status()).toBe(204);
  expect((await request.get(coursePath, {headers: buyer})).status()).toBe(200);
  expect((await request.post(`/api/tests/${testId}/start`, {headers: buyer})).status()).toBe(201);
  const submittedAttempt = await request.post(`/api/tests/${testId}/submit`, {headers: buyer, data: {answers: [1]}});
  expect(submittedAttempt.status()).toBe(200);
  const {attemptId} = await submittedAttempt.json();
  expect((await request.get(`/api/attempts/${attemptId}/result.pdf`, {headers: buyer})).status()).toBe(200);
  expect((await request.post(`/api/tests/${testId}/start`, {headers: buyer})).status()).toBe(201);
  expect((await (await request.get('/api/videos/accessible', {headers: buyer})).json()).some(video => video.id === youtubeId)).toBe(true);
  await blocked(other);
  await page.goto('/#profile');
  await page.getByRole('button', {name: 'Sign Out'}).click();
  await page.goto('/#signin');
  await signIn(page, phone);
  await page.goto(`/#course/${id}`);
  await expect(page.getByRole('heading', {name: 'Study Materials', exact: true})).toBeVisible();
  await signIn(page, '99999 99999');
  await page.goto('/#admin');
  await page.getByRole('button', {name: /Course Payments/}).click();
  const approvedGroup = page.locator('.admin-payment-group').filter({hasText: title});
  if (!await approvedGroup.evaluate(node => node.open)) await approvedGroup.locator(':scope > summary').click();
  payment = approvedGroup.locator('.payment-request').filter({hasText: phone});
  await payment.locator('summary').first().click();
  await expect(payment.getByRole('button', {name: 'Reject and Revoke Access'})).toHaveCount(0);
  expect((await request.post(`/api/admin/payments/${id}/reject`, {headers: admin, data: {note: 'Payment reversed'}})).status()).toBe(410);
  expect((await request.get(`/api/courses/${id}`, {headers: buyer})).status()).toBe(200);
});

for (const [layout, width, sources] of [['mobile', 390, ['course', 'series']], ['desktop', 1280, ['series', 'course']]]) {
  test(`admin-enabled question papers save from course and Test Series into Downloads on ${layout}`, async ({page, context, request}) => {
    test.setTimeout(120_000);
    await page.setViewportSize({width, height: 844});
    const headers = {Authorization: 'Bearer dummy:+919999999999'};
    const title = `Paper Download ${layout} ${Date.now()}`;
    const courseTitle = `${title} Course`;
    const courseResponse = await request.post('/api/admin/courses', {headers,
      data: {title: courseTitle, description: 'Question paper download verification', price: 10000}});
    expect(courseResponse.status()).toBe(201);
    const {id: courseId} = await courseResponse.json();
    const testResponse = await request.post(`/api/admin/courses/${courseId}/tests`, {headers,
      data: {title, questions: [{prompt: 'What is 2 + 2?', options: ['3', '4'], answer: 1}],
        questionPaperDownload: false}});
    expect(testResponse.status()).toBe(201);
    const {id: testId} = await testResponse.json();
    const studentHeaders = {Authorization: 'Bearer dummy:+919876543210'};
    await request.get('/api/me', {headers: studentHeaders});
    await payCourse(request, courseId, studentHeaders);
    await signIn(page, '99999 99999');
    const studentContext = await context.browser().newContext({baseURL: 'http://127.0.0.1:3011',
      viewport: {width, height: 844}});
    const student = await studentContext.newPage();
    const errors = [];
    student.on('pageerror', error => errors.push(error.message));
    const openListing = async source => {
      await student.bringToFront();
      if (source === 'course') {
        await student.goto(`/#course/${courseId}`);
        await student.reload();
        await student.getByRole('tab', {name: 'Test', exact: true}).click();
      } else {
        await student.goto('/#test-series');
        await student.reload();
        await student.getByRole('button', {name: `Open tests for ${courseTitle}`, exact: true}).click();
      }
      await student.getByRole('button', {name: `Open test ${title}, 1 question`}).click();
      return student.locator('.test-folder-card').filter({hasText: title});
    };
    const setPermission = async enabled => {
      await page.goto('/#admin');
      await page.reload();
      await page.getByRole('button', {name: /^Mock Tests/}).click();
      const group = page.locator('.manage-test-course').filter({has: page.getByText(courseTitle, {exact: true})});
      if (!await group.evaluate(node => node.open)) await group.locator(':scope > summary').click();
      const test = page.locator('.manage-item').filter({hasText: title});
      if (!await test.evaluate(node => node.open)) await test.locator('summary').first().click();
      await test.getByRole('button', {name: 'Edit', exact: true}).click();
      const editor = page.locator('.admin-edit-screen:not([hidden])');
      await editor.getByRole('checkbox', {name: 'Enable Question Paper Download after first completed attempt'}).setChecked(enabled);
      await editor.getByRole('button', {name: 'Save Changes', exact: true}).click();
      await expect(page.getByText(`“${title}” was updated.`, {exact: true})).toBeVisible();
    };
    try {
      await signIn(student);
      await student.goto(`/#test/${courseId}/${testId}`);
      await student.getByRole('radio', {name: 'B 4', exact: true}).check();
      await submitExam(student);
      await expect(student.getByRole('heading', {name: 'Your Result', exact: true})).toBeVisible();
      await expect(student.getByRole('button', {name: 'Download Question Paper', exact: true})).toHaveCount(0);
      await expect((await openListing('course')).getByRole('button', {name: 'Download Question Paper'})).toHaveCount(0);
      await setPermission(true);
      for (const source of sources) {
        const row = await openListing(source);
        await expect(row.getByRole('button', {name: 'Download Question Paper', exact: true})).toBeVisible();
        await row.getByRole('button', {name: 'Download Question Paper', exact: true}).click();
        await expect(row.locator('.status')).toHaveText(/(?:Saved|Already saved) in Downloads → Saved on this device/);
        await expect(row.getByRole('button', {name: 'Download Question Paper'})).toBeEnabled();
        await student.locator('#nav').getByRole('link', {name: 'Downloads', exact: true}).click();
        const saved = student.locator('.download-row').filter({hasText: `${title} - Question Paper`});
        await expect(saved).toHaveCount(1);
        await student.reload();
        await expect(saved).toHaveCount(1);
        await saved.getByRole('link', {name: `Open ${title} - Question Paper`, exact: true}).click();
        const image = student.getByRole('img', {name: `${title} - Question Paper, page 1`, exact: true});
        await expect(image).toBeVisible();
        await expect.poll(() => image.evaluate(node => node.complete && node.naturalWidth > 0)).toBe(true);
        await expect(student.locator('iframe, object, embed')).toHaveCount(0);
      }
      await setPermission(false);
      for (const source of sources) {
        await expect((await openListing(source)).getByRole('button', {name: 'Download Question Paper'})).toHaveCount(0);
      }
      await student.locator('#nav').getByRole('link', {name: 'Downloads', exact: true}).click();
      await student.getByRole('link', {name: `Open ${title} - Question Paper`, exact: true}).click();
      await expect(student.getByText('Question paper download is disabled by the admin.', {exact: true})).toBeVisible();
      await expect(student.getByRole('button', {name: 'Try Again', exact: true})).toBeVisible();
      expect(errors).toEqual([]);
    } finally {
      await studentContext.close();
    }
  });
}

for (const [layout, live, width] of [['mobile mock', false, 390], ['mobile live', true, 390], ['desktop mock', false, 1280]]) {
  test(`result download completes and Downloads eye previews stay inside the app on ${layout}`, async ({page, request}) => {
    test.setTimeout(90_000);
    await page.setViewportSize({width, height: 844});
    const errors = [];
    const failedRequests = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error') errors.push(message.text());
    });
    page.on('requestfailed', request => {
      if (request.failure()?.errorText !== 'net::ERR_ABORTED') failedRequests.push(request.url());
    });
    const title = `Result Preview ${layout} ${Date.now()}`;
    const headers = {Authorization: 'Bearer dummy:+919999999999'};
    const ist = time => new Date(time + 330 * 60_000).toISOString().slice(0, 16);
    const created = await request.post('/api/admin/free-tests', {headers, data: {
      title, questions: [{prompt: 'What is 2 + 2?', options: ['3', '4'], answer: 1}],
      durationMinutes: 60, marksPerQuestion: 1, negativeMark: 0, questionPaperDownload: true, live,
      ...(live ? {startsAt: ist(Date.now() - 60_000), expiresAt: ist(Date.now() + 600_000), attemptsLimit: 3} : {}),
    }});
    expect(created.status()).toBe(201);
    const {id} = await created.json();
    await signIn(page);
    await page.goto(`/#test/free-tests/${id}`);
    await page.getByRole('radio', {name: 'B 4', exact: true}).check();
    await submitExam(page);
    await expect(page.getByRole('heading', {name: 'Your Result', exact: true})).toBeVisible();
    const downloadResult = page.getByRole('button', {name: 'Download Result PDF', exact: true});
    const resultDeviceDownloads = [];
    const recordResultDeviceDownload = item => resultDeviceDownloads.push(item.suggestedFilename());
    page.on('download', recordResultDeviceDownload);
    for (let repeat = 0; repeat < 2; repeat++) {
      await downloadResult.click();
      await expect(page.getByText(/(?:Result saved in Downloads\. Open Downloads to view it\.|Result is already saved in Downloads\.)/)).toBeVisible();
      await expect(page.getByText('Saving result in Downloads…', {exact: true})).toHaveCount(0);
      await expect(downloadResult).toBeEnabled();
      expect(resultDeviceDownloads).toEqual([]);
    }
    page.off('download', recordResultDeviceDownload);
    await page.getByRole('button', {name: 'Download Question Paper', exact: true}).click();
    await expect(page.getByText(/Saved in Downloads → Saved on this device/)).toBeVisible();
    await page.locator('#nav').getByRole('link', {name: 'Downloads', exact: true}).click();
    const resultRow = page.locator('.download-row').filter({hasText: `${title} - Result`});
    const paperRow = page.locator('.download-row').filter({hasText: `${title} - Question Paper`});
    await expect(resultRow).toHaveCount(1);
    await expect(paperRow).toHaveCount(1);
    await page.reload();
    for (const [kind, row] of [['Result', resultRow], ['Question Paper', paperRow]]) {
      await row.getByRole('link', {name: `Open ${title} - ${kind}`, exact: true}).click();
      await expect(page).toHaveURL(/#saved\/test-(result-)?pdf\//);
      await expect(page.getByRole('region', {name: `${title} - ${kind} PDF pages`, exact: true})).toBeVisible();
      const image = page.getByRole('img', {name: `${title} - ${kind}, page 1`, exact: true});
      await expect(image).toBeVisible();
      await expect.poll(() => image.evaluate(node => node.complete && node.naturalWidth > 0)).toBe(true);
      await expect(page.locator('iframe, object, embed')).toHaveCount(0);
      expect(page.url()).toMatch(/^http:\/\/127\.0\.0\.1:3011\//);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.reload();
      await expect(page.getByRole('region', {name: `${title} - ${kind} PDF pages`, exact: true})).toBeVisible();
      await expect.poll(() => image.evaluate(node => node.complete && node.naturalWidth > 0)).toBe(true);
      await page.locator('#nav').getByRole('link', {name: 'Downloads', exact: true}).click();
    }
    expect(errors).toEqual([]);
    expect(failedRequests).toEqual([]);
  });
}

test('downloads page exposes separate PDF and Video tabs and persists items', async ({ page }) => {
  await signIn(page);
  await page.goto('/#downloads');
  await expect(page.getByRole('tab', { name: 'PDF' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Video' })).toBeVisible();
  await page.getByRole('tab', { name: 'Video' }).click();
  await expect(page.getByText('Nothing saved yet')).toBeVisible();
});

test('downloads search filters PDFs and videos independently and preserves actions', async ({page}) => {
  await page.setViewportSize({width: 360, height: 800});
  await signIn(page);
  await page.goto('/#downloads');
  await expect(page.getByText('Nothing saved yet')).toBeVisible();
  await page.evaluate(async () => {
    const request = indexedDB.open('mission-selection-saved-content', 1);
    const db = await new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const rows = [
      {uid: 'dummy-919876543210', type: 'course-pdf', id: 'pdf-1', title: 'Algebra Notes', parts: 1},
      {uid: 'dummy-919876543210', type: 'course-pdf', id: 'pdf-2', title: 'History Notes', parts: 2},
      {uid: 'dummy-919876543210', type: 'course-video', id: 'video-1', title: 'Algebra Lesson', parts: 1},
      {uid: 'dummy-919876543210', type: 'course-video', id: 'video-2', title: 'History Lesson', parts: 1},
      {uid: 'dummy-910000000000', type: 'course-pdf', id: 'other', title: 'Private Notes', parts: 1},
    ];
    await new Promise((resolve, reject) => {
      const tx = db.transaction('items', 'readwrite');
      rows.forEach(item => tx.objectStore('items').put({...item, key: JSON.stringify([item.uid, item.type, item.id])}));
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    db.close();
  });
  await page.reload();
  const pdfSearch = page.getByLabel('Search PDFs');
  await expect(page.getByText('Algebra Notes')).toBeVisible();
  await expect(page.getByText('Private Notes')).toHaveCount(0);
  await pdfSearch.fill('  ALGEBRA  ');
  await expect(page.getByText('Algebra Notes')).toBeVisible();
  await expect(page.getByText('History Notes')).toHaveCount(0);
  await expect(page.getByRole('link', {name: 'Open Algebra Notes'})).toBeVisible();
  await page.getByRole('tab', {name: 'Video'}).click();
  const videoSearch = page.getByLabel('Search videos');
  await expect(videoSearch).toHaveValue('');
  await videoSearch.fill('history');
  await expect(page.getByText('History Lesson')).toBeVisible();
  await expect(page.getByText('Algebra Lesson')).toHaveCount(0);
  await videoSearch.fill('not found');
  await expect(page.getByText('No saved videos match your search.')).toBeVisible();
  await videoSearch.fill('history');
  await page.getByRole('button', {name: 'Delete'}).click();
  await page.getByRole('button', {name: 'Yes, Delete'}).click();
  await expect(page.getByText('No saved videos match your search.')).toBeVisible();
  await page.getByRole('tab', {name: 'PDF'}).click();
  await expect(pdfSearch).toHaveValue('  ALGEBRA  ');
  await expect(page.getByText('Algebra Notes')).toBeVisible();
  await pdfSearch.clear();
  await expect(page.getByText('History Notes')).toBeVisible();
  await page.getByRole('tab', {name: 'Video'}).click();
  await expect(videoSearch).toHaveValue('history');
  await videoSearch.clear();
  await expect(page.getByText('Algebra Lesson')).toBeVisible();
  await expect(page.getByText('History Lesson')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test('admin reviews imported Gujarati questions, fixes missing answers, and publishes without JSON editing', async ({page, request}) => {
  await signIn(page, '99999 99999');
  await page.goto('/#admin');
  await page.getByRole('button', {name: /Mock Tests/}).first().click();
  await page.getByRole('button', {name: 'Add Mock Test'}).click();
  const panel = page.locator('.publish-test-panel');
  await panel.getByRole('button', {name: 'Continue to Import File', exact: true}).click();
  const file = `પ્રશ્ન ૧. ગુજરાતની રાજધાની કઈ છે?
(A) અમદાવાદ (B) ગાંધીનગર
જવાબ: (B) ગાંધીનગર
પ્રશ્ન ૨. ૨ + ૨ = ?
(A) ૩ (B) ૪`;
  await panel.getByLabel('Question File', {exact: false}).first().setInputFiles({
    name: 'gujarati-questions.txt', mimeType: 'text/plain', buffer: Buffer.from(file),
  });
  await panel.locator('.publish-test-import').getByRole('button', {name: 'Import', exact: true}).click();
  await expect(panel.locator('.publish-test-form').getByText('Imported 2 questions. 1 highlighted questions need review.')).toBeVisible();
  const review = panel.locator('.imported-question-review');
  await expect(review.locator('.imported-question')).toHaveCount(2);
  const missing = review.locator('.imported-question').nth(1);
  await expect(missing).toHaveClass(/needs-review/);
  await expect(missing.getByLabel('Question Text')).toHaveValue('૨ + ૨ = ?');
  const json = panel.getByLabel('Questions (JSON)', {exact: false});
  const pending = JSON.parse(await json.inputValue());
  expect(pending[1].answer).toBeNull();
  await panel.getByRole('button', {name: 'Continue to Final', exact: true}).click();
  await expect(panel.locator('.test-wizard-title')).toContainText('Step 3');
  await expect(panel.getByRole('button', {name: 'Publish Test', exact: true})).toBeHidden();
  const headers = {Authorization: 'Bearer dummy:+919999999999'};
  const blocked = await request.post('/api/admin/courses/sample-bank-exam/tests', {
    headers, data: {title: 'Must not publish', questions: pending},
  });
  expect(blocked.status()).toBe(422);
  await missing.getByLabel('Correct Answer').selectOption('1');
  await expect(missing).not.toHaveClass(/needs-review/);
  await expect(review.getByText('2 of 200 questions · 0 need review')).toBeVisible();
  const resolved = JSON.parse(await json.inputValue());
  expect(resolved.map(question => question.answer)).toEqual([1, 1]);
  expect(resolved[1].reviewIssues).toBeUndefined();
  await panel.getByRole('button', {name: 'Continue to Final', exact: true}).click();
  await panel.getByLabel('Course', {exact: false}).first().selectOption('sample-bank-exam');
  const title = `Reviewed Gujarati mock ${Date.now()}`;
  await panel.getByLabel('Test Title').fill(title);
  await panel.getByRole('button', {name: 'Publish Test', exact: true}).click();
  await expect(panel.getByText('Test published.', {exact: true})).toBeVisible();
  const published = await (await request.get('/api/admin/published', {headers})).json();
  expect(published.tests.some(test => test.title === title && test.questions.length === 2)).toBe(true);

  await panel.getByLabel('Test Creation Method').selectOption('manual');
  await panel.getByRole('button', {name: 'Continue to Import File', exact: true}).click();
  await panel.getByRole('button', {name: 'Continue to Review', exact: true}).click();
  const manual = panel.locator('.manual-questions:not(.imported-question-review)');
  await expect(manual).toBeVisible();
  await manual.getByLabel('Question Text').fill('Manual draft remains independent?');
  await manual.getByLabel('Option A', {exact: true}).fill('Yes');
  await manual.getByLabel('Option B', {exact: true}).fill('No');
  await manual.getByLabel('Correct Answer').selectOption('1');
  await manual.getByRole('button', {name: 'Remove option a', exact: true}).click();
  await expect(manual.getByLabel('Correct Answer')).toHaveValue('0');
  await panel.getByRole('button', {name: 'Step 1: Select Type', exact: true}).click();
  await panel.getByLabel('Test Creation Method').selectOption('sectionwise');
  await panel.getByRole('button', {name: 'Continue to Import File', exact: true}).click();
  const section = panel.locator('.subject-question-card').first();
  await section.getByLabel('Question File').setInputFiles({
    name: 'review.txt', mimeType: 'text/plain',
    buffer: Buffer.from('1. Repair \u0000 text?\n(A) One\n(C) Two\nAnswer: C'),
  });
  await section.getByRole('button', {name: /Import questions for/}).click();
  await expect(section).toContainText('questions imported into');
  await panel.getByRole('button', {name: 'Continue to Review', exact: true}).click();
  const damaged = review.locator('.imported-question').first();
  await expect(damaged).toHaveClass(/needs-review/);
  await expect(damaged.getByText(/Unreadable characters/)).toBeVisible();
  await damaged.getByLabel('Question Text').fill('Repaired text?');
  await expect(damaged).toHaveClass(/needs-review/);
  await damaged.getByLabel('I checked this source question and its choice order.').check();
  await expect(damaged).not.toHaveClass(/needs-review/);
  await expect(damaged.getByLabel('Correct Answer')).toHaveValue('1');
  expect(JSON.parse(await json.inputValue())[0].reviewIssues).toBeUndefined();
});

test('admin can create and edit course details locally', async ({ page }) => {
  const suffix = Date.now();
  const title = `Local Course ${suffix}`;
  await signIn(page, '99999 99999');
  await page.goto('/#admin');
  await page.getByRole('button', { name: /Courses Course list/ }).click();
  await page.getByRole('button', { name: 'Add Course' }).click();
  await page.getByRole('textbox', { name: 'Course Title *' }).fill(title);
  await page.getByRole('textbox', { name: 'Description *' }).fill('Before edit');
  await page.getByRole('spinbutton', { name: 'Price (₹) *' }).fill('245');
  await page.getByLabel('Allow students to download course PDFs and chapter videos').check();
  await page.getByRole('button', { name: 'Create Live Course' }).click();
  await expect(page.getByText('Course created and available in the catalog.')).toBeVisible();

  const course = page.locator('.manage-item').filter({hasText: title});
  await expect(course).toBeVisible();
  await course.locator('summary').first().click();
  await course.getByRole('button', { name: 'Edit' }).click();
  const editor = page.locator('.admin-edit-screen:not([hidden])');
  await expect(course).toBeHidden();
  await editor.getByRole('textbox', { name: 'Course Title *' }).fill(title + ' Updated');
  await editor.getByRole('textbox', { name: 'Description *' }).fill('After edit');
  await editor.getByRole('spinbutton', { name: 'Price (₹) *' }).fill('275');
  await editor.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByText(`“${title}” was updated.`)).toBeVisible();
  await expect(page.getByRole('heading', { name: `${title} Updated` })).toBeVisible();
  await expect(course.getByText('Downloads enabled')).toBeVisible();
});

test('admin can create, edit and delete course content folders locally', async ({ page, request }) => {
  const suffix = Date.now();
  const parentName = `Parent ${suffix}`;
  const initialName = `Folder ${suffix}`;
  const editedName = `Edited ${suffix}`;
  const childName = `Child ${suffix}`;
  const bookName = `Folder book ${suffix}`;
  const videoName = `Folder video ${suffix}`;
  const chapterBook = `Chapter book ${suffix}`;
  await page.setViewportSize({width: 1100, height: 800});
  await signIn(page, '99999 99999');
  await page.goto('/#admin-course/sample-bank-exam');
  const create = page.locator('.folder-create-form');
  await expect(create).toBeVisible();
  for (const width of [1100, 390]) {
    await page.setViewportSize({width, height: 800});
    const panel = await create.locator('..').boundingBox();
    const control = await create.getByRole('button', {name: 'Create Folder'}).boundingBox();
    expect(control.width).toBeGreaterThan(90);
    expect(control.height).toBeLessThan(80);
    expect(control.x + control.width).toBeLessThanOrEqual(panel.x + panel.width);
  }
  await page.setViewportSize({width: 1100, height: 800});
  await create.getByLabel('New Folder Name').fill(parentName);
  await create.getByRole('button', {name: 'Create Folder'}).click();
  await expect(page.getByText('Folder created.')).toBeVisible();
  const refreshed = page.waitForResponse(response => response.url().includes('/workspace?kind=content') && response.ok());
  await page.getByRole('button', {name: 'Refresh folders and content'}).click();
  await refreshed;
  await expect(page.getByText('Refreshing folders…', {exact: true})).toHaveCount(0);
  await expect(page.locator('.workspace-folder summary strong').filter({hasText: parentName})).toBeVisible();
  await create.getByLabel('New Folder Name').fill(initialName);
  await create.getByRole('button', {name: 'Create Folder'}).click();
  await expect(page.getByText('Folder created.')).toBeVisible();

  const folder = name => page.locator('.workspace-folder').filter({
    has: page.locator(':scope > details > summary > strong', {hasText: name}),
  });
  let target = folder(initialName);
  const folderEdit = target.getByRole('button', {name: 'Edit Folder'}).first();
  await expect(folderEdit).toHaveText('');
  await expect(folderEdit.locator('svg use')).toHaveAttribute('href', /#edit$/);
  await folderEdit.click();
  const edit = page.locator('.admin-edit-screen > .folder-edit-form');
  await expect(page.locator('.course-workspace')).toBeHidden();
  const fields = form => form.locator('input, select').evaluateAll(nodes =>
    nodes.map(node => ({tag: node.tagName, type: node.type, required: node.required,
      maxLength: node.maxLength, label: node.labels[0].textContent})));
  expect(await fields(edit)).toEqual(await fields(create));
  await expect(edit.getByLabel('New Folder Name')).toHaveValue(initialName);
  await expect(edit.getByLabel('Create Inside').locator('option:checked')).toHaveText('Course root');
  await edit.getByLabel('New Folder Name').fill('Discarded change');
  await page.locator('main > .page-heading-row > .page-back').click();
  await expect(page.locator('.course-workspace')).toBeVisible();
  await target.getByRole('button', {name: 'Edit Folder'}).first().click();
  await expect(edit.getByLabel('New Folder Name')).toHaveValue(initialName);
  await edit.getByLabel('New Folder Name').fill(editedName);
  await edit.getByLabel('Create Inside').selectOption({label: parentName});
  await edit.getByRole('button', {name: 'Save'}).click();
  await expect(page.getByText('Folder updated.')).toBeVisible();
  await page.reload();
  target = folder(editedName);
  await target.getByRole('button', {name: 'Edit Folder'}).first().click();
  await expect(edit.getByLabel('New Folder Name')).toHaveValue(editedName);
  await expect(edit.getByLabel('Create Inside').locator('option:checked')).toHaveText(parentName);
  await edit.getByRole('button', {name: 'Cancel', exact: true}).click();

  await create.getByLabel('New Folder Name').fill(childName);
  await create.getByLabel('Create Inside').selectOption({label: `${parentName} / ${editedName}`});
  await create.getByRole('button', {name: 'Create Folder'}).click();
  const child = folder(childName);
  const upload = child.locator(':scope > details > form.section');
  await upload.getByLabel('Title').fill(bookName);
  await upload.getByLabel('PDF File').setInputFiles({name: 'book.pdf', mimeType: 'application/pdf', buffer: samplePdf()});
  await upload.getByRole('button', {name: 'Upload PDF to Folder'}).click();
  await expect(page.getByText('PDF uploaded to the folder.')).toBeVisible();
  const videoUpload = child.locator(':scope > details > form.section');
  await videoUpload.getByLabel('Content Type').selectOption('video');
  await videoUpload.getByLabel('Title').fill(videoName);
  await videoUpload.getByLabel('Video File').setInputFiles({name: 'lesson.mp4', mimeType: 'video/mp4',
    buffer: Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(64, 1)])});
  await videoUpload.getByRole('button', {name: 'Upload Video to Folder'}).click();
  await expect(page.getByText('Video uploaded to the folder.')).toBeVisible();
  const chapterUpload = child.locator(':scope > details > form.section');
  await chapterUpload.getByLabel('Title').fill(chapterBook);
  await chapterUpload.getByLabel('Chapter (optional)').fill('Chapter Two');
  await chapterUpload.getByLabel('PDF File').setInputFiles({name: 'chapter.pdf', mimeType: 'application/pdf', buffer: samplePdf()});
  await chapterUpload.getByRole('button', {name: 'Upload PDF to Folder'}).click();
  await expect(page.getByText('PDF uploaded to the folder.')).toBeVisible();
  const headers = {Authorization: 'Bearer dummy:+919999999999'};
  const workspace = async () => (await (await request.get('/api/admin/courses/sample-bank-exam/workspace?kind=content', {headers})).json());
  expect((await workspace()).items.some(item => item.title === bookName)).toBe(true);
  const content = await (await request.get('/api/courses/sample-bank-exam', {headers})).json();
  expect(content.books.find(item => item.title === bookName).chapter).toBe('');
  expect(content.videos.find(item => item.title === videoName).chapter).toBe('');
  const learnerPhone = `98768${String(suffix).slice(-5)}`;
  await payCourse(request, 'sample-bank-exam', {Authorization: `Bearer dummy:+91${learnerPhone}`});
  await signIn(page, learnerPhone);
  await page.goto('/#course/sample-bank-exam');
  await page.getByRole('tab', {name: 'Content'}).click();
  for (const name of [parentName, editedName, childName]) {
    await page.getByRole('button', {name: `Open folder ${name}`, exact: false}).click();
  }
  await page.getByRole('button', {name: 'Open subject General', exact: false}).click();
  await expect(page.getByRole('link', {name: `Open PDF ${bookName}`})).toBeVisible();
  await expect(page.getByRole('link', {name: `Open Video ${videoName}`})).toBeVisible();
  await expect(page.getByRole('button', {name: /Open chapter Chapter 1/})).toHaveCount(0);
  await page.getByRole('button', {name: 'Open chapter Chapter Two', exact: false}).click();
  await expect(page.getByRole('link', {name: `Open PDF ${chapterBook}`})).toBeVisible();
  await signIn(page, '99999 99999');
  await page.goto('/#admin-course/sample-bank-exam');

  page.once('dialog', dialog => dialog.dismiss());
  await folder(editedName).getByRole('button', {name: 'Delete Folder'}).first().click();
  await expect(folder(childName)).toBeVisible();
  page.once('dialog', dialog => {
    expect(dialog.message()).toContain('all its subfolders, books, and videos');
    return dialog.accept();
  });
  await folder(editedName).getByRole('button', {name: 'Delete Folder'}).first().click();
  await expect(page.getByText('Folder deleted.')).toBeVisible();
  await page.reload();
  await expect(folder(editedName)).toHaveCount(0);
  await expect(folder(childName)).toHaveCount(0);
  await expect(folder(parentName)).toBeVisible();
  expect((await workspace()).items.some(item => item.title === bookName)).toBe(false);
  page.once('dialog', dialog => dialog.accept());
  await folder(parentName).getByRole('button', {name: 'Delete Folder'}).first().click();
  await expect(page.getByText('Folder deleted.')).toBeVisible();
  await page.getByRole('tab', {name: 'Mock Tests'}).click();
  await expect(page.getByRole('tab', {name: 'Mock Tests'})).toHaveAttribute('aria-selected', 'true');
  await create.getByLabel('New Folder Name').fill(`Test folder ${suffix}`);
  await create.getByRole('button', {name: 'Create Folder'}).click();
  const testFolder = folder(`Test folder ${suffix}`);
  await testFolder.getByRole('button', {name: 'Edit Folder', exact: true}).click();
  await edit.getByLabel(`Folder name: Test folder ${suffix}`).fill(`Renamed test folder ${suffix}`);
  await edit.getByRole('button', {name: 'Save'}).click();
  await expect(folder(`Renamed test folder ${suffix}`)).toBeVisible();
});

test('Free Tests are removed while other public learning resources remain available', async ({ page, request }) => {
  const suffix = Date.now();
  const title = `Local Syllabus ${suffix}`;
  await signIn(page, '99999 99999');
  await page.goto('/#admin');
  await page.getByRole('button', { name: /Learning Resources/ }).click();
  await page.getByRole('button', { name: 'Add Resource' }).click();
  const section = page.getByRole('combobox', { name: /Section/ });
  await expect(section.locator('option')).toHaveText([
    'Current affairs', 'Previous year questions', 'Syllabus',
  ]);
  await section.selectOption('syllabus');
  await expect(page.getByRole('textbox', {name: 'Short Summary *'})).toHaveCount(0);
  await expect(page.getByRole('textbox', {name: 'Content *'})).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Resource Title *' }).fill(title);
  await page.getByRole('button', { name: 'Publish Resource' }).click();
  await expect(page.getByText('Learning resource published.')).toBeVisible();

  const adminHeaders = {Authorization: 'Bearer dummy:+919999999999'};
  const managed = await request.get('/api/admin/published', {headers: adminHeaders});
  expect(managed.ok()).toBeTruthy();
  expect((await managed.json()).resources.some(item => item.kind === 'free-tests')).toBe(false);
  expect((await request.get('/api/content/free-tests', {headers: adminHeaders})).status()).toBe(404);
  expect((await request.post('/api/admin/content/free-tests', {
    headers: adminHeaders,
    data: {title, summary: 'removed', body: 'removed', publishedAt: '2026-01-01'},
  })).status()).toBe(422);

  await signIn(page);
  await page.goto('/#home');
  // The old "Free Tests" learning-resource section stays removed; the separate Free Test Series feature remains.
  await expect(page.getByRole('link', {name: /^Free Tests/})).toHaveCount(0);
  await expect(page.locator('a[href="#test-series"]')).toBeVisible();
  await expect(page.locator('a[href="#free-tests"]')).toBeVisible();
  await expect(page.getByRole('link', {name: /Previous Year Questions/})).toBeVisible();
  await page.goto('/#free-tests');
  await expect(page.getByRole('heading', {name: 'Free test series'})).toBeVisible();
  await page.goto('/#syllabus');
  await expect(page.getByRole('heading', {name: 'Syllabus', exact: true})).toBeVisible();
  await expect(page.getByRole('heading', {name: title})).toBeVisible();
});

test('PYQs and Syllabus PDFs respect save permissions and appear in Downloads', async ({ page }) => {
  const suffix = Date.now();
  const pyqTitle = `Local PYQ PDF ${suffix}`;
  const syllabusTitle = `Local Syllabus PDF ${suffix}`;
  const file = {name: 'resource.pdf', mimeType: 'application/pdf', buffer: samplePdf()};

  await signIn(page, '99999 99999');
  await page.goto('/#admin');
  await page.getByRole('button', {name: /Learning Resources/}).click();
  await page.getByRole('button', {name: 'Add Resource'}).click();

  const section = page.getByRole('combobox', {name: /Section/});
  await section.selectOption('pyqs');
  await expect(page.getByRole('textbox', {name: 'Short Summary *'})).toHaveCount(0);
  await expect(page.getByRole('textbox', {name: 'Content *'})).toHaveCount(0);
  await page.getByRole('textbox', {name: 'Resource Title *'}).fill(pyqTitle);
  await page.getByLabel('PDF File (optional)').setInputFiles(file);
  await page.getByLabel('Allow PDF downloads').check();
  await page.getByRole('button', {name: 'Publish Resource'}).click();
  await expect(page.getByText('Learning resource published.')).toBeVisible();

  await section.selectOption('syllabus');
  await expect(page.getByRole('textbox', {name: 'Short Summary *'})).toHaveCount(0);
  await expect(page.getByRole('textbox', {name: 'Content *'})).toHaveCount(0);
  await page.getByRole('textbox', {name: 'Resource Title *'}).fill(syllabusTitle);
  await page.getByLabel('PDF File (optional)').setInputFiles(file);
  await page.getByRole('button', {name: 'Publish Resource'}).click();
  await expect(page.getByText('Learning resource published.')).toBeVisible();

  const pyqManageItem = page.locator('.manage-item').filter({hasText: pyqTitle});
  const pyqGroup = page.locator('.manage-test-course').filter({has: pyqManageItem});
  if (!await pyqGroup.evaluate(node => node.open)) await pyqGroup.locator(':scope > summary').click();
  await expect(pyqManageItem).toBeVisible();
  await pyqManageItem.getByRole('button', {name: 'Edit'}).click();
  const pyqEditor = page.locator('.admin-edit-screen > .manage-editor');
  await expect(pyqEditor.getByText('Short Summary', {exact: true})).toHaveCount(0);
  await expect(pyqEditor.getByText('Content', {exact: true})).toHaveCount(0);
  await pyqEditor.getByRole('button', {name: 'Save Changes'}).click();
  await expect(page.getByText(`“${pyqTitle}” was updated.`)).toBeVisible();

  await signIn(page);
  await page.goto('/#pyqs');
  const pyqCard = page.locator('.resource-card').filter({hasText: pyqTitle});
  await expect(pyqCard.locator('.lead')).toHaveCount(0);
  await expect(pyqCard.getByText('Open Resource')).toHaveCount(0);
  await pyqCard.getByRole('link', {name: 'View PDF'}).click();
  await expect(page.getByRole('heading', {name: pyqTitle})).toBeVisible();
  await expect(page.getByRole('region', {name: `${pyqTitle} PDF pages`})).toBeVisible();
  await expect(page.getByRole('button', {name: 'Previous page'})).toHaveCount(0);
  await expect(page.getByRole('button', {name: 'Next page'})).toHaveCount(0);
  await expect(page.getByRole('spinbutton', {name: 'Go to page'})).toHaveCount(0);
  await expect(page.getByRole('button', {name: 'Zoom in'})).toHaveCount(0);
  const firstPdfPage = page.locator('.pdf-reader-pages img').first();
  await expect(firstPdfPage).toBeVisible();
  const fittedPageWidth = await firstPdfPage.evaluate(img => img.getBoundingClientRect().width);
  await page.locator('.pdf-reader-pages').evaluate(area => {
    const makeTouch = (identifier, clientX) => new Touch({
      identifier, target: area, clientX, clientY: 40,
    });
    area.dispatchEvent(new TouchEvent('touchstart', {
      bubbles: true,
      touches: [makeTouch(1, 50), makeTouch(2, 100)],
    }));
    area.dispatchEvent(new TouchEvent('touchmove', {
      bubbles: true,
      cancelable: true,
      touches: [makeTouch(1, 25), makeTouch(2, 125)],
    }));
    area.dispatchEvent(new TouchEvent('touchend', {bubbles: true, touches: []}));
  });
  expect(await firstPdfPage.evaluate(img => img.getBoundingClientRect().width))
    .toBeGreaterThan(fittedPageWidth * 1.9);
  await expect.poll(() => page.locator('.pdf-reader-scroll')
    .evaluate(reader => reader.scrollWidth > reader.clientWidth)).toBe(true);
  await page.locator('.pdf-reader-pages').evaluate(area => {
    const makeTouch = (identifier, clientX) => new Touch({
      identifier, target: area, clientX, clientY: 40,
    });
    area.dispatchEvent(new TouchEvent('touchstart', {
      bubbles: true,
      touches: [makeTouch(1, 50), makeTouch(2, 150)],
    }));
    area.dispatchEvent(new TouchEvent('touchmove', {
      bubbles: true,
      cancelable: true,
      touches: [makeTouch(1, 75), makeTouch(2, 125)],
    }));
    area.dispatchEvent(new TouchEvent('touchend', {bubbles: true, touches: []}));
  });
  await expect.poll(() => page.locator('.pdf-reader-scroll')
    .evaluate(reader => reader.scrollWidth <= reader.clientWidth)).toBe(true);
  await expect(page.getByRole('button', {name: 'Save to Downloads'})).toBeVisible();
  const topbarBox = await page.locator('.pdf-reader-topbar').boundingBox();
  const downloadBox = await page.getByRole('button', {name: 'Save to Downloads'}).boundingBox();
  expect(Math.abs(topbarBox.x + topbarBox.width - downloadBox.x - downloadBox.width)).toBeLessThan(8);
  await page.getByRole('button', {name: 'Save to Downloads'}).click();
  await expect(page.getByText(/Saved in Downloads → Saved on this device/)).toBeVisible();
  await page.goto('/#downloads');
  await expect(page.locator('.download-row').filter({hasText: pyqTitle})).toBeVisible();
  await page.locator('.download-row').filter({hasText: pyqTitle}).getByRole('link', {name: 'Open'}).click();
  await expect(page.getByRole('heading', {name: pyqTitle})).toBeVisible();

  await page.goto('/#syllabus');
  const syllabusCard = page.locator('.resource-card').filter({hasText: syllabusTitle});
  await expect(syllabusCard.locator('.lead')).toHaveCount(0);
  await expect(syllabusCard.getByText('Open Resource')).toHaveCount(0);
  await syllabusCard.getByRole('link', {name: 'View PDF'}).click();
  await expect(page.getByText('View in the app. Downloads are disabled.')).toBeVisible();
  await expect(page.getByRole('button', {name: 'Save to Downloads'})).toHaveCount(0);
});

test('Current Affairs supports imported mock and limited live tests in the date archive', async ({ page, request }) => {
  test.setTimeout(60_000);
  const suffix = Date.now();
  const mockTitle = `Current Affairs Mock ${suffix}`;
  const liveTitle = `Current Affairs Live ${suffix}`;
  const questions = [{prompt: 'What is 2 + 2?', options: ['3', '4'], answer: 1, section: 'General'}];
  const adminHeaders = {Authorization: 'Bearer dummy:+919999999999'};

  await signIn(page, '99999 99999');
  await page.goto('/#admin');
  await page.getByRole('button', {name: /Learning Resources/}).click();
  await page.getByRole('button', {name: 'Add Resource'}).click();
  const section = page.getByRole('combobox', {name: /Section/});
  const contentType = page.getByRole('combobox', {name: /Content Type/});
  await section.selectOption('current-affairs');
  await contentType.selectOption('test');
  await page.getByRole('textbox', {name: 'Resource Title *'}).fill(mockTitle);
  await page.locator('form').last().locator('input[type="date"]').fill('2025-06-15');
  await page.getByRole('combobox', {name: /Test Type/}).selectOption('mock');
  await page.locator('.question-import-panel input[type="file"]').setInputFiles({
    name: 'questions.pdf', mimeType: 'application/pdf', buffer: questionPdf(),
  });
  await page.getByRole('button', {name: 'Import Questions', exact: true}).click();
  await expect(page.locator('.question-import-panel .status')).toContainText('1 questions imported');
  const editor = page.getByRole('textbox', {name: 'Questions (JSON) *'});
  await expect(editor).toHaveValue(/What is 2 \+ 2/);
  await expect(editor).toBeEnabled();
  await page.getByRole('switch', {name: /Enable Question Paper Download/}).check();
  await page.getByRole('button', {name: 'Publish Current Affairs Test'}).click();
  await expect(page.getByText('Learning resource published.')).toBeVisible();

  await page.getByRole('button', {name: 'Add Resource'}).click();
  await section.selectOption('current-affairs');
  await contentType.selectOption('test');
  await page.getByRole('textbox', {name: 'Resource Title *'}).fill(liveTitle);
  await page.locator('form').last().locator('input[type="date"]').fill('2025-06-15');
  await page.getByRole('combobox', {name: /Test Type/}).selectOption('live');
  await page.getByRole('textbox', {name: 'Questions (JSON) *'}).fill(JSON.stringify(questions));
  const toIstInput = timestamp => new Date(timestamp + 330 * 60_000).toISOString().slice(0, 16);
  await page.locator('.current-affairs-test-fields input[type="datetime-local"]').nth(0).fill(toIstInput(Date.now() - 10 * 60_000));
  await page.locator('.current-affairs-test-fields input[type="datetime-local"]').nth(1).fill(toIstInput(Date.now() + 60 * 60_000));
  await page.locator('.current-affairs-test-fields input[type="number"]').nth(3).fill('1');
  await page.getByRole('button', {name: 'Publish Current Affairs Test'}).click();
  await expect(page.getByText('Learning resource published.')).toBeVisible();

  const archiveResponse = await request.get('/api/content/current-affairs', {headers: adminHeaders});
  expect(archiveResponse.ok()).toBeTruthy();
  const archive = await archiveResponse.json();
  const mockResource = archive.find(item => item.title === mockTitle);
  const liveResource = archive.find(item => item.title === liveTitle);
  expect(mockResource.test.live).toBe(false);
  expect(liveResource.test.live).toBe(true);
  const published = await (await request.get('/api/admin/published', {headers: adminHeaders})).json();
  const mock = published.tests.find(item => item.id === mockResource.test.id);
  const live = published.tests.find(item => item.id === liveResource.test.id);
  expect(mock.resourceId).toBe(mockResource.id);
  expect(live.courseTitle).toBe('Current Affairs');
  expect(published.courses.some(item => item.id === mock.course)).toBe(false);

  await signIn(page);
  await page.goto('/#current-affairs');
  await page.getByRole('button', {name: /2025/}).click();
  await page.getByRole('button', {name: /June/}).click();
  const day = page.locator('.affairs-day').filter({hasText: '15 June 2025'});
  await expect(day).toBeVisible();
  await page.goto('/#home');

  for (const [resource, buttonName] of [[mockResource, 'Take Mock Test'], [liveResource, 'Take Live Test']]) {
    await page.goto('/#current-affairs');
    await page.getByRole('button', {name: /2025/}).click();
    await page.getByRole('button', {name: /June/}).click();
    const resourceCard = page.locator('.affairs-resource-card').filter({hasText: resource.title});
    await resourceCard.getByRole('link', {name: buttonName}).click();
    await expect(page.getByRole('heading', {name: resource.title})).toBeVisible();
    await page.locator('.exam-option').nth(1).click();
    const submissionResponse = page.waitForResponse(response =>
      response.url().endsWith(`/api/tests/${resource.test.id}/submit`) && response.request().method() === 'POST');
    await submitExam(page);
    const submission = await (await submissionResponse).json();
    await expect(page.getByRole('heading', {name: 'Your Result'})).toBeVisible();
    const headers = {Authorization: 'Bearer dummy:+919876543210'};
    const details = await request.get(`/api/tests/${resource.test.id}`, {headers});
    if (resource.test.id === mockResource.test.id) {
      expect(details.status()).toBe(200);
      expect((await details.json()).attempts).toBe(1);
      expect((await request.get(`/api/tests/${resource.test.id}/question-paper.pdf`, {headers})).status()).toBe(200);
      expect((await request.get(`/api/attempts/${submission.attemptId}/result.pdf`, {headers})).status()).toBe(200);
    } else {
      expect(details.status()).toBe(409);
      expect((await request.get(`/api/tests/${resource.test.id}/question-paper.pdf`, {headers})).status()).toBe(403);
    }
    await page.locator('#main .page-back').click();
    await expect(page.locator('.affairs-resource-card').filter({hasText: resource.title})).toBeVisible();
  }
});
