import {test, expect} from '@playwright/test';
import sharp from 'sharp';
import {signIn} from './helpers.js';

for (const width of [390, 1280]) {
  test(`Home Banners gallery lists, uploads and removes individual images at ${width}px`, async ({page, request}) => {
    await page.setViewportSize({width, height: 900});
    const headers = {Authorization: 'Bearer dummy:+919999999999'};
    const original = (await (await request.get('/api/home-banners')).json()).images;
    const title = `New banner ${width} ${Date.now()}`;
    let uploaded;
    try {
      await signIn(page, '99999 99999');
      await page.goto('/#admin');
      await page.getByRole('button', {name: /^Home Banners /}).click();
      const list = page.locator('.home-banner-admin-list');
      await expect(list.locator('article')).toHaveCount(original.length);
      for (const image of original) await expect(list.getByRole('img', {name: image.title, exact: true})).toBeVisible();
      const file = page.getByLabel('Banner Image', {exact: true});
      const upload = page.getByRole('button', {name: 'Upload Banner', exact: true});
      const wrong = await sharp({create: {width: 800, height: 450, channels: 3, background: '#225588'}}).png().toBuffer();
      await file.setInputFiles({name: 'wrong-size.png', mimeType: 'image/png', buffer: wrong});
      await upload.click();
      await expect(page.getByText('Banner images must be exactly 1600 × 900 pixels.', {exact: true})).toBeVisible();
      await expect(list.locator('article')).toHaveCount(original.length);
      const buffer = await sharp({create: {width: 1600, height: 900, channels: 3,
        background: width === 390 ? '#307654' : '#654378'}}).png().toBuffer();
      await file.setInputFiles({name: `${title}.png`, mimeType: 'image/png', buffer});
      await upload.click();
      await expect(page.getByText('Banner uploaded. It is now visible on Home.')).toBeVisible();
      const rows = (await (await request.get('/api/home-banners')).json()).images;
      uploaded = rows.find(image => image.title === title);
      expect(uploaded).toBeTruthy();
      expect(rows.map(image => image.id)).toEqual([uploaded.id, ...original.map(image => image.id)]);
      await expect(list.locator('article')).toHaveCount(original.length + 1);
      await expect(list.locator('article').first().getByRole('img', {name: title, exact: true})).toBeVisible();
      await page.reload();
      await page.getByRole('button', {name: /^Home Banners /}).click();
      await expect(list.getByRole('img', {name: title, exact: true})).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.locator('#nav').getByRole('link', {name: 'Home', exact: true}).click();
      const carousel = page.getByRole('region', {name: 'Home banners'});
      await expect(carousel.locator('.home-banner-slide')).toHaveCount(original.length + 1);
      await expect(carousel.locator('.home-banner-slide').first().getByRole('img', {name: title, exact: true})).toBeVisible();
      await expect(page.getByRole('button', {name: `Show banner 1 of ${rows.length}: ${title}`})).toHaveAttribute('aria-current', 'true');
      const preview = carousel.getByRole('img', {name: title, exact: true});
      await expect.poll(() => preview.evaluate(image => image.complete && image.naturalWidth === 1600 &&
        image.naturalHeight === 900)).toBe(true);
      const bounds = await preview.boundingBox();
      expect(Math.abs(bounds.width / bounds.height - 16 / 9)).toBeLessThan(.01);
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      await page.goto('/#admin');
      await page.getByRole('button', {name: /^Home Banners /}).click();
      await page.getByRole('button', {name: `Remove banner ${title}`, exact: true}).click();
      await expect(list.locator('article')).toHaveCount(original.length);
      await expect(list.getByRole('img', {name: title, exact: true})).toHaveCount(0);
      await page.locator('#nav').getByRole('link', {name: 'Home', exact: true}).click();
      await expect(carousel.locator('.home-banner-slide')).toHaveCount(original.length);
      await expect(carousel.getByRole('img', {name: title, exact: true})).toHaveCount(0);
    } finally {
      if (uploaded) await request.delete(`/api/admin/home-banners/${uploaded.id}`, {headers});
    }

  });
}

test('Home Banners keeps its gallery and selected file when updates fail and supports retry', async ({page}) => {
  const fixtures = [
    {id: 'mission', title: 'Mission banner', url: '/assets/home-banners/mission.webp'},
    {id: 'mock-tests', title: 'Mock tests banner', url: '/assets/home-banners/mock-tests.webp'},
  ];
  await page.route('**/api/home-banners', route => route.fulfill({json: {images: fixtures}}));
  await page.route('**/api/admin/home-banners?*', route =>
    route.fulfill({status: 503, json: {error: 'Unavailable'}}));
  await page.route('**/api/admin/home-banners/mission', route =>
    route.fulfill({status: 503, json: {error: 'Unavailable'}}));
  await signIn(page, '99999 99999');
  await page.goto('/#admin');
  await page.getByRole('button', {name: /^Home Banners /}).click();
  const list = page.locator('.home-banner-admin-list');
  const file = page.getByLabel('Banner Image', {exact: true});
  const upload = page.getByRole('button', {name: 'Upload Banner', exact: true});
  await file.setInputFiles({name: 'unreadable.png', mimeType: 'image/png', buffer: Buffer.from('broken')});
  await upload.click();
  await expect(page.locator('.home-banner-upload')).toContainText('Something went wrong. Please try again later.');
  await expect(list.locator('article')).toHaveCount(2);
  await expect(upload).toBeEnabled();
  await expect(file).toBeEnabled();
  expect(await file.evaluate(control => control.files[0].name)).toBe('unreadable.png');
  await page.getByRole('button', {name: 'Remove banner Mission banner', exact: true}).click();
  await expect(list.locator('article').first()).toContainText('Something went wrong. Please try again later.');
  await expect(list.locator('article')).toHaveCount(2);
  await page.route('**/api/admin/home-banners/mission', route => route.fulfill({status: 204}));
  fixtures.shift();
  await page.getByRole('button', {name: 'Remove banner Mission banner', exact: true}).click();
  await expect(list.locator('article')).toHaveCount(1);
  await expect(list.getByRole('img', {name: 'Mock tests banner', exact: true})).toBeVisible();
});
