import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

export async function sendPdfDownload(req, res, pdf, filename, {pageCount, renderPage, processDocument}) {
  const preview = req.query.preview;
  if (preview === undefined) {
    res.type('pdf').attachment(filename).send(pdf);
    return;
  }
  if (preview === 'info') {
    res.json({pages: await processDocument(() => pageCount(pdf))});
    return;
  }
  const page = Number(req.query.page);
  if (preview !== 'page' || !Number.isSafeInteger(page) || page < 1) {
    throw Object.assign(new Error('Choose a valid PDF preview page.'), {status: 422});
  }
  const image = await processDocument(async () => {
    if (page > await pageCount(pdf)) throw Object.assign(new Error('Page not found.'), {status: 404});
    return renderPage(pdf, page);
  });
  res.type('png').send(image);
}

export async function makeProtectedPdf(source, pages, phone, renderPage, copyright = false,
  processDocument = operation => operation(), createRenderer) {
  const output = await PDFDocument.create();
  const font = copyright ? await output.embedFont(StandardFonts.Helvetica) : null;
  if (copyright) {
    output.setAuthor('Mission Selection');
    output.setSubject('Personal use only. Redistribution is not permitted.');
  }
  const renderer = createRenderer ? await createRenderer(source, phone) : null;
  try {
    for (let page = 1; page <= pages; page++) {
      await processDocument(async () => {
        const pageImage = renderer ? await renderer.render(page) : await renderPage(source, page, phone);
        const image = await output.embedPng(pageImage);
        // Flush this page now so pdf-lib can release its decoded pixels before the next render.
        await image.embed();
        const target = output.addPage([595, 842]);
        const bottom = copyright ? 24 : 0;
        const scale = Math.min(595 / image.width, (842 - bottom) / image.height);
        const width = image.width * scale;
        const height = image.height * scale;
        target.drawImage(image, { x: (595 - width) / 2, y: bottom + (842 - bottom - height) / 2, width, height });
        if (font) target.drawText('Copyright Mission Selection and licensors. Personal use only.', {
          x: 20, y: 8, size: 9, font, color: rgb(.2, .2, .2),
        });
      });
    }
  } finally {
    await renderer?.close();
  }
  return Buffer.from(await output.save());
}
