// Generates polished sample study PDFs (A4, Helvetica) used only for Play Store screenshots.
import PDFDocument from 'pdfkit';

const blue = '#0b4aa8';
const ink = '#1b2540';

export function studyPdf({ title, subtitle, chapters }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 56, info: { Title: title, Author: 'Mission Selection' } });
    const parts = [];
    doc.on('data', part => parts.push(part));
    doc.on('end', () => resolve(Buffer.concat(parts)));
    doc.on('error', reject);

    doc.rect(0, 0, doc.page.width, 260).fill(blue);
    doc.fillColor('#9fd0ff').font('Helvetica-Bold').fontSize(13).text('MISSION SELECTION', 56, 70, { characterSpacing: 3 });
    doc.fillColor('#ffffff').fontSize(34).text(title, 56, 110, { width: 480 });
    doc.font('Helvetica').fontSize(15).fillColor('#dcecff').text(subtitle, 56, 200, { width: 480 });
    doc.fillColor(ink).font('Helvetica').fontSize(12)
      .text('Prepared for focused revision. Read each chapter, attempt the practice questions, and revisit weak topics after 48 hours.', 56, 310, { width: 480, lineGap: 4 });

    chapters.forEach((chapter, index) => {
      doc.addPage();
      doc.fillColor(blue).font('Helvetica-Bold').fontSize(11).text(`CHAPTER ${index + 1}`, { characterSpacing: 2 });
      doc.moveDown(.3).fillColor(ink).fontSize(24).text(chapter.heading);
      doc.moveDown(.5).moveTo(56, doc.y).lineTo(180, doc.y).lineWidth(3).strokeColor('#f0ad39').stroke().moveDown(1);
      doc.font('Helvetica').fontSize(12.5).fillColor(ink).text(chapter.intro, { lineGap: 5 });
      doc.moveDown(1);
      for (const [name, body] of chapter.points) {
        doc.font('Helvetica-Bold').fontSize(13).fillColor(blue).text(name);
        doc.font('Helvetica').fontSize(12).fillColor(ink).text(body, { lineGap: 4 }).moveDown(.8);
      }
      if (chapter.example) {
        const top = doc.y + 6;
        doc.roundedRect(56, top, 483, 96, 8).fill('#eef5ff');
        doc.fillColor(blue).font('Helvetica-Bold').fontSize(12).text('Worked example', 72, top + 14);
        doc.fillColor(ink).font('Helvetica').fontSize(11.5).text(chapter.example, 72, top + 34, { width: 451, lineGap: 3 });
      }
    });
    doc.end();
  });
}

export const quantBook = {
  title: 'Quantitative Aptitude Made Easy',
  subtitle: 'Shortcuts, formulas and practice for banking and SSC exams',
  chapters: [
    {
      heading: 'Percentages Without the Panic',
      intro: 'Percentages sit behind profit and loss, interest, data interpretation and mixtures. Master a handful of fractions and most questions become one-line calculations.',
      points: [
        ['Fraction anchors', '1/2 = 50%, 1/3 = 33.33%, 1/4 = 25%, 1/5 = 20%, 1/6 = 16.67%, 1/8 = 12.5%, 1/10 = 10%.'],
        ['Successive change', 'A rise of a% followed by a rise of b% equals a + b + (ab / 100) percent in total.'],
        ['Reverse percentage', 'If a value after a 20% increase is 480, the original is 480 / 1.2 = 400.'],
      ],
      example: 'A price rises 20% and then falls 10%. Net change = 20 - 10 + (20 x -10) / 100 = +8%. A Rs. 500 item now costs Rs. 540.',
    },
    {
      heading: 'Ratio, Proportion and Averages',
      intro: 'Ratios compare quantities; averages summarise them. Both appear in nearly every section of a mock test.',
      points: [
        ['Equal-ratio trick', 'Scale each ratio part by a common multiplier x, then use the given total to find x.'],
        ['Average of equal groups', 'Average = total of values / number of values. Add or remove one value to see how the mean moves.'],
        ['Weighted average', 'Multiply each group average by its size, add, and divide by the combined size.'],
      ],
      example: 'Two classes of 20 and 30 students score averages of 60 and 70. Combined average = (20 x 60 + 30 x 70) / 50 = 66.',
    },
    {
      heading: 'Time, Speed and Distance',
      intro: 'Keep units consistent and convert km/h to m/s by multiplying by 5/18.',
      points: [
        ['Basic relation', 'Distance = Speed x Time. For a fixed distance, speed and time are inversely proportional.'],
        ['Average speed', 'For equal distances at speeds a and b, the average speed is 2ab / (a + b), not the simple mean.'],
        ['Relative speed', 'Same direction: subtract speeds. Opposite directions: add speeds.'],
      ],
      example: 'A train 150 m long passes a pole in 10 seconds. Its speed is 150 / 10 = 15 m/s = 54 km/h.',
    },
    {
      heading: 'Simple and Compound Interest',
      intro: 'Compound interest adds interest on interest, so it grows faster than simple interest over longer periods.',
      points: [
        ['Simple interest', 'SI = P x R x T / 100, where P is principal, R is the yearly rate and T is time in years.'],
        ['Compound amount', 'A = P x (1 + R / 100) ^ T. Compound interest is A minus P.'],
        ['Two-year shortcut', 'CI minus SI for two years equals P x (R / 100) ^ 2.'],
      ],
      example: 'Rs. 10,000 at 10% for 2 years: SI = Rs. 2,000, CI = Rs. 2,100, and the difference is Rs. 100.',
    },
  ],
};

export const shortcutsSheet = {
  title: 'Percentage and Ratio Shortcuts',
  subtitle: 'A one-page revision sheet you can keep on your phone',
  chapters: quantBook.chapters.slice(0, 2),
};
