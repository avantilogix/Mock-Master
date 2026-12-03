import express from 'express';
import sharp from 'sharp';
import {fail} from './documents.js';

export const defaultHomeBanners = [
  {id: 'mission', title: 'Your next mission starts here'},
  {id: 'mock-tests', title: 'Practise smart. Build confidence.'},
  {id: 'study-resources', title: 'Learn today. Lead tomorrow.'},
  {id: 'learning-journey', title: 'Small steps. Stronger results.'},
];

const view = image => ({
  ...image, width: 1600, height: 900,
  url: defaultHomeBanners.some(item => item.id === image.id) ?
    `/assets/home-banners/${image.id}.webp` : `/api/publishing-images/${image.id}`,
});

export async function encodeBanner(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) fail(422, 'Choose a JPEG, PNG, or WebP banner.');
  let info;
  try {
    info = await sharp(buffer, {limitInputPixels: 24_000_000, failOn: 'error'}).metadata();
  } catch {
    fail(422, 'This banner image could not be read.');
  }
  if (!['jpeg', 'png', 'webp'].includes(info.format)) fail(422, 'Choose a JPEG, PNG, or WebP banner.');
  const rotated = [5, 6, 7, 8].includes(info.orientation);
  if ((rotated ? info.height : info.width) !== 1600 || (rotated ? info.width : info.height) !== 900) {
    fail(422, 'Banner images must be exactly 1600 × 900 pixels.');
  }
  try {
    return await sharp(buffer, {limitInputPixels: 24_000_000, failOn: 'error'}).rotate().webp({quality: 88}).toBuffer();
  } catch {
    fail(422, 'This banner image could not be read.');
  }
}

export function homeBanners(api, {media, read, update, processDocument}) {
  api.get('/home-banners', async (_req, res) => {
    res.set('Cache-Control', 'no-store').json({images: (await read()).map(view)});
  });
  return {
    adminRoutes() {
      api.post('/admin/home-banners', express.raw({type: 'application/octet-stream', limit: '6mb', inflate: false}),
        async (req, res) => {
          const title = req.query.title;
          if (typeof title !== 'string' || !title.trim() || title.length > 120) {
            fail(422, 'Enter a banner filename of 1–120 characters.');
          }
          const bytes = await processDocument(() => encodeBanner(req.body));
          const id = await media.save(bytes);
          const image = {id, title: title.trim()};
          await update(images => {
            if (images.some(item => item.id === id)) fail(409, 'This banner is already in the gallery.');
            return [image, ...images];
          });
          res.status(201).json(view(image));
        });
      api.delete('/admin/home-banners/:id', async (req, res) => {
        await update(images => {
          if (!images.some(image => image.id === req.params.id)) fail(404, 'Banner not found.');
          return images.filter(image => image.id !== req.params.id);
        });
        res.sendStatus(204);
      });
    },
  };
}
