// Builds the 1024x500 Google Play feature graphic from the app icon and captured screenshots.
import sharp from 'sharp';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const shot = name => join(here, 'screenshots', name);
const icon = join(here, '..', 'public', 'icons', 'icon-512.png');

const width = 1024;
const height = 500;
const phoneWidth = 200;
const phoneHeight = Math.round(phoneWidth * 16 / 9);
const bezel = 8;

const rounded = (w, h, radius) => Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" rx="${radius}" fill="#fff"/></svg>`);

async function phone(file) {
  const screen = await sharp(file).resize(phoneWidth, phoneHeight).composite([
    { input: rounded(phoneWidth, phoneHeight, 22), blend: 'dest-in' }]).png().toBuffer();
  const frame = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${phoneWidth + bezel * 2}" height="${phoneHeight + bezel * 2}">
    <rect width="100%" height="100%" rx="26" fill="#0a1633"/></svg>`);
  return sharp(frame).composite([{ input: screen, left: bezel, top: bezel }]).png().toBuffer();
}

const background = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#0a3d9c"/><stop offset="1" stop-color="#1e8fe8"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.78" cy="0.3" r="0.6">
      <stop offset="0" stop-color="#6cc2ff" stop-opacity=".45"/><stop offset="1" stop-color="#6cc2ff" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="100%" height="100%" fill="url(#bg)"/><rect width="100%" height="100%" fill="url(#glow)"/>
  <g font-family="Segoe UI, Arial, Helvetica, sans-serif" fill="#fff">
    <text x="64" y="268" font-size="58" font-weight="700">Mission Selection</text>
    <text x="66" y="316" font-size="26" fill="#d6ebff">Mock tests, e-books and study material</text>
    <text x="66" y="364" font-size="21" font-weight="600" fill="#ffd17a" letter-spacing="1.5">WITH YOU UNTIL THE SELECTION</text>
  </g>
</svg>`);

const logo = await sharp(icon).resize(112, 112).composite([
  { input: rounded(112, 112, 26), blend: 'dest-in' }]).png().toBuffer();
const [test, progress] = await Promise.all([phone(shot('03-mock-test.png')), phone(shot('04-progress-reports.png'))]);

await sharp(background).composite([
  { input: logo, left: 64, top: 96 },
  { input: test, left: 556, top: 40 },
  { input: progress, left: 786, top: 84 },
]).removeAlpha().png().toFile(join(here, 'feature-graphic-1024x500.png'));
console.log('feature-graphic-1024x500.png');
