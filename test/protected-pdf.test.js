import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import sharp from 'sharp';
import { makeProtectedPdf } from '../firebase-functions/protected-pdf.js';
import { renderPage } from '../server/documents.js';
import {createDocumentQueue} from '../firebase-functions/document-limits.js';

test('protected external PDFs watermark every page and do not expose source text', async () => {
  const source = await PDFDocument.create();
  for (let page = 1; page <= 2; page++) {
    source.addPage().drawText(`Original secret page ${page}`, {x: 40, y: 700});
  }
  const input = Buffer.from(await source.save());
  const first = await makeProtectedPdf(input, 2, '+919000000001', renderPage, true);
  const second = await makeProtectedPdf(input, 2, '+919000000002', renderPage, true);
  assert.notDeepEqual(first, second);
  const document = await getDocument({data: new Uint8Array(first), useSystemFonts: true, isEvalSupported: false}).promise;
  try {
    assert.equal(document.numPages, 2);
    for (let page = 1; page <= 2; page++) {
      const text = (await (await document.getPage(page)).getTextContent()).items.map(item => item.str).join(' ');
      assert.match(text, /Copyright Mission Selection and licensors/);
      assert.doesNotMatch(text, /Original secret/);
    }
  } finally { await document.destroy(); }
});

test('a 63-page protected download does not retain every decoded page image', async () => {
  const png = await sharp({create: {
    width: 1400, height: 2000, channels: 4, background: '#ffffff',
  }}).png().toBuffer();
  const initial = process.memoryUsage().arrayBuffers;
  let peak = initial;
  const pdf = await makeProtectedPdf(Buffer.alloc(0), 63, '+919000000001', async () => {
    peak = Math.max(peak, process.memoryUsage().arrayBuffers);
    return png;
  }, true);
  assert.equal((await PDFDocument.load(pdf)).getPageCount(), 63);
  assert.ok(peak - initial < 384 * 1024 * 1024,
    `Decoded page buffers grew by ${Math.round((peak - initial) / 1024 / 1024)} MB`);
});

test('a full-book export releases the processing slot between pages for reader requests', async () => {
  const run = createDocumentQueue({max: 1, waitMs: 1000});
  const png = await sharp({create: {
    width: 32, height: 32, channels: 3, background: '#ffffff',
  }}).png().toBuffer();
  let started;
  let release;
  const firstPage = new Promise(resolve => { started = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const order = [];
  const exporting = makeProtectedPdf(Buffer.alloc(0), 3, '', async (_source, page) => {
    order.push(`export-${page}`);
    if (page === 1) { started(); await gate; }
    return png;
  }, true, run);
  await firstPage;
  const reading = run(() => order.push('reader'));
  release();
  await Promise.all([exporting, reading]);
  assert.deepEqual(order, ['export-1', 'reader', 'export-2', 'export-3']);
});
