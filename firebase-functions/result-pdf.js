import {readFileSync} from 'node:fs';
import * as fontkit from 'fontkit';
import PDFDocument from 'pdfkit';

const gujaratiBytes = readFileSync(new URL('./fonts/NotoSansGujarati.ttf', import.meta.url));
const devanagariBytes = readFileSync(new URL('./fonts/NotoSansDevanagari.ttf', import.meta.url));
const sansBytes = readFileSync(new URL('./fonts/NotoSans.ttf', import.meta.url));
const mathBytes = readFileSync(new URL('./fonts/NotoSansMath.ttf', import.meta.url));
const logoBytes = readFileSync(new URL('./assets/logo.png', import.meta.url));
const fonts = [
  {name: 'Gujarati', bytes: gujaratiBytes, font: fontkit.create(gujaratiBytes)},
  {name: 'Devanagari', bytes: devanagariBytes, font: fontkit.create(devanagariBytes)},
  {name: 'Sans', bytes: sansBytes, font: fontkit.create(sansBytes)},
  {name: 'Math', bytes: mathBytes, font: fontkit.create(mathBytes)},
];
const graphemes = new Intl.Segmenter('und', {granularity: 'grapheme'});

// 05/12/2026, 12:02 PM IST - the uppercase AM/PM marker is expected on printed registers.
function formatIst(date) {
  const day = date.toLocaleDateString('en-IN', {timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric'});
  const time = date.toLocaleTimeString('en-IN', {timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true});
  return `${day}, ${time.toUpperCase()} IST`;
}

function textRuns(value) {
  const runs = [];
  for (const {segment} of graphemes.segment(String(value))) {
    const characters = [...segment].filter(char => !/[\u200c\u200d\n\r\t]/u.test(char));
    const font = fonts.find(candidate =>
      characters.every(char => candidate.font.hasGlyphForCodePoint(char.codePointAt(0))));
    if (!font) throw new Error('PDF contains characters not supported by the document fonts.');
    const previous = runs[runs.length - 1];
    if (previous?.font === font.name) previous.text += segment;
    else runs.push({font: font.name, text: segment});
  }
  return runs;
}

async function documentPdf(title, phone, render, {footer = `Licensed to ${phone || 'Student'} | Personal use only`} = {}) {
  const doc = new PDFDocument({size: 'A4', autoFirstPage: false, bufferPages: true,
    margins: {top: 104, bottom: 60, left: 42, right: 42}, info: {Title: title}});
  const chunks = [];
  const output = new Promise((resolve, reject) => {
    doc.on('data', chunk => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  try {
    for (const font of fonts) doc.registerFont(font.name, font.bytes);
    const decoratePage = pageNumber => {
      const {width, height, margins} = doc.page;
      const bottom = margins.bottom;
      margins.bottom = 0;
      doc.rect(0, 0, width, 76).fill('#0d4c9e');
      doc.roundedRect(42, 14, 48, 48, 10).fill('#ffffff');
      doc.image(logoBytes, 46, 18, {fit: [40, 40]});
      doc.font('Gujarati').fontSize(17).fillColor('#ffffff')
        .text('MISSION SELECTION', 104, 22, {lineBreak: false});
      doc.fontSize(9).fillColor('#dcecff').text(title.toUpperCase(), 104, 46, {lineBreak: false});
      doc.moveTo(42, height - 46).lineTo(width - 42, height - 46).strokeColor('#d6e2ef').stroke();
      doc.fontSize(8).fillColor('#526981')
        .text(footer, 42, height - 35, {lineBreak: false});
      doc.text(`Page ${pageNumber} of ${doc.bufferedPageRange().count}`, width - 132, height - 35,
        {width: 90, align: 'right', lineBreak: false});
      margins.bottom = bottom;
    };
    doc.addPage();
    const write = (value, {size = 10, color = '#18243b', indent = 0, gap = 4, width} = {}) => {
      const runs = textRuns(value);
      if (!runs.length) return;
      doc.fontSize(size).fillColor(color);
      doc.x = doc.page.margins.left + indent;
      runs.forEach((run, index) => {
        doc.font(run.font).text(run.text, {
          width: width ?? doc.page.width - doc.page.margins.left - doc.page.margins.right - indent,
          continued: index < runs.length - 1,
        });
      });
      doc.moveDown(gap / size);
    };
    const ensure = height => {
      if (doc.y + height > doc.page.height - doc.page.margins.bottom) doc.addPage();
    };
    const heading = value => {
      ensure(36);
      write(value, {size: 12, color: '#0d4c9e', gap: 5});
      doc.moveTo(doc.page.margins.left, doc.y).lineTo(doc.page.width - doc.page.margins.right, doc.y)
        .strokeColor('#d6e2ef').stroke();
      doc.y += 10;
    };
    const cards = values => {
      ensure(76);
      const x = doc.page.margins.left;
      const y = doc.y;
      const width = (doc.page.width - doc.page.margins.left - doc.page.margins.right -
        10 * (values.length - 1)) / values.length;
      values.forEach(([label, value], index) => {
        const left = x + index * (width + 10);
        doc.roundedRect(left, y, width, 58, 5).fillAndStroke('#f1f7fd', '#d2e2f2');
        doc.font('Gujarati').fontSize(8).fillColor('#526981')
          .text(label, left + 12, y + 10, {width: width - 24, lineBreak: false});
        doc.fontSize(17).fillColor('#0d4c9e')
          .text(String(value), left + 12, y + 27, {width: width - 24, lineBreak: false});
      });
      doc.x = x;
      doc.y = y + 72;
    };
    const question = (item, index, review) => {
      const selected = review?.answers[index];
      const recorded = selected === null ||
        (Number.isInteger(selected) && selected >= 0 && selected < item.options.length);
      const status = !recorded ? 'Answer not recorded' : selected === null ? 'Unattempted' :
        selected === item.answer ? 'Correct' : 'Incorrect';
      const label = `Question ${item.questionNumber ?? index + 1} [${item.section || 'General'}]${review ? ` - ${status}` : ''}`;
      const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;
      const measure = (value, size, indent = 0) => doc.font('Gujarati').fontSize(size)
        .heightOfString(value, {width: width - indent});
      const estimatedHeight = measure(label, 10) + 4 + measure(item.prompt, 11) + 6 +
        item.options.reduce((total, option, optionIndex) => {
          const marks = review && (optionIndex === item.answer || (recorded && optionIndex === selected)) ?
            ' [Correct answer; Your answer]' : '';
          return total + measure(`${String.fromCharCode(65 + optionIndex)}. ${option}${marks}`, 10, 12) + 4;
        }, 0) + (review && (!recorded || selected === null) ? 20 : 0) + 18;
      const pageSpace = doc.page.height - doc.page.margins.top - doc.page.margins.bottom;
      ensure(Math.min(estimatedHeight, pageSpace));
      write(label,
        {size: 10, color: '#0d4c9e', gap: 4});
      write(item.prompt, {size: 11, gap: 6});
      item.options.forEach((option, optionIndex) => {
        const marks = review ? [
          optionIndex === item.answer ? 'Correct answer' : '',
          recorded && optionIndex === selected ? 'Your answer' : '',
        ].filter(Boolean) : [];
        write(`${String.fromCharCode(65 + optionIndex)}. ${option}${marks.length ? `  [${marks.join('; ')}]` : ''}`,
          {indent: 12, gap: 4,
            color: review && optionIndex === item.answer ? '#177047' :
              review && recorded && optionIndex === selected ? '#a92c39' : '#18243b'});
      });
      if (review && (!recorded || selected === null)) {
        write(recorded ? 'Your answer: Unattempted' : 'Your answer: Not recorded', {indent: 12, color: '#526981'});
      }
      doc.moveDown(.6);
      if (doc.y < doc.page.height - doc.page.margins.bottom - 4) {
        doc.moveTo(doc.page.margins.left, doc.y).lineTo(doc.page.width - doc.page.margins.right, doc.y)
          .strokeColor('#e5edf5').stroke();
        doc.y += 10;
      }
    };
    render({doc, write, heading, cards, question, ensure});
    const range = doc.bufferedPageRange();
    for (let index = range.start; index < range.start + range.count; index++) {
      doc.switchToPage(index);
      decoratePage(index + 1);
    }
    doc.end();
    return await output;
  } catch (error) {
    doc.destroy();
    throw error;
  }
}

export async function buildStudentResultsPdf(test, results) {
  return documentPdf('Student Results Register', null, ({doc, write, heading, cards, ensure}) => {
    const maximum = result => result.maxMarks || result.total || 0;
    const percentage = result => maximum(result) > 0 ? result.score / maximum(result) * 100 : null;
    const percentages = results.map(percentage).filter(value => value !== null);
    write(test.title, {size: 20, gap: 8});
    write(`${test.live ? 'Live Examination' : 'Practice Examination'} | First Completed Attempt per Student`,
      {color: '#526981', gap: 6});
    write(`Generated ${formatIst(new Date())}`,
      {size: 9, color: '#526981', gap: 14});
    const duration = test.durationMinutes || test.duration_minutes;
    cards([
      ['STUDENTS', results.length],
      ['HIGHEST SCORE', percentages.length ? `${Math.max(...percentages).toFixed(1)}%` : '-'],
      ['AVERAGE SCORE', percentages.length ?
        `${(percentages.reduce((sum, value) => sum + value, 0) / percentages.length).toFixed(1)}%` : '-'],
      ['TIME DURATION', duration ? `${duration} min` : '-'],
    ]);
    // The note is anchored just above the page footer so the register ends with a clean, printed look.
    const contactNote = () => {
      if (doc.y > doc.page.height - doc.page.margins.bottom - 42) doc.addPage();
      const y = doc.page.height - doc.page.margins.bottom - 32;
      doc.moveTo(doc.page.margins.left, y).lineTo(doc.page.width - doc.page.margins.right, y)
        .strokeColor('#d6e2ef').stroke();
      doc.y = y + 10;
      write('For any queries or concerns, kindly drop an email to missionselection27@gmail.com',
        {size: 9, color: '#526981'});
    };
    heading('STUDENT RESULTS');
    if (!results.length) {
      write('No completed attempts yet.', {size: 12, color: '#526981', gap: 8});
      write('Results will appear here after users submit their tests.', {color: '#526981'});
      contactNote();
      return;
    }
    const formatElapsed = seconds => {
      if (!Number.isFinite(seconds) || seconds < 0) return '-';
      const whole = Math.round(seconds);
      const hours = Math.floor(whole / 3600);
      const minutes = Math.floor((whole % 3600) / 60);
      const rest = whole % 60;
      return hours ? `${hours}h ${minutes}m ${rest}s` : minutes ? `${minutes}m ${rest}s` : `${rest}s`;
    };
    const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const columns = [
      {label: 'Rank', width: width * .10},
      {label: 'Student name', width: width * .40},
      {label: 'Marks', width: width * .19},
      {label: 'Time Taken', width: width * .16},
      {label: 'Score %', width: width * .15},
    ];
    const size = 10;
    const lineHeight = Math.max(...fonts.map(font => doc.font(font.name).fontSize(size).currentLineHeight(true)));
    const textWidth = value => textRuns(value).reduce((sum, run) =>
      sum + doc.font(run.font).fontSize(size).widthOfString(run.text), 0);
    const linesFor = (value, available) => {
      const lines = [];
      let line = '';
      for (const word of String(value).trim().split(/\s+/)) {
        const candidate = line ? `${line} ${word}` : word;
        if (textWidth(candidate) <= available) {
          line = candidate;
          continue;
        }
        if (line) lines.push(line);
        line = '';
        for (const {segment} of graphemes.segment(word)) {
          if (line && textWidth(line + segment) > available) {
            lines.push(line);
            line = '';
          }
          line += segment;
        }
      }
      if (line) lines.push(line);
      return lines;
    };
    const drawRow = (values, {header = false, index = 0} = {}) => {
      const lines = values.map((value, index) => linesFor(value, columns[index].width - 20));
      const height = Math.max(36, ...lines.map(value => value.length * lineHeight + 20));
      if (!header && doc.y + height > doc.page.height - doc.page.margins.bottom) {
        doc.addPage();
        write(test.title, {size: 12, color: '#0d4c9e', gap: 12});
        drawRow(columns.map(column => column.label), {header: true});
      }
      const y = doc.y;
      let indent = 0;
      doc.rect(doc.page.margins.left, y, width, height)
        .fill(header ? '#0d4c9e' : index % 2 ? '#f1f6fc' : '#ffffff');
      lines.forEach((cell, index) => {
        cell.forEach((line, lineIndex) => {
          doc.y = y + 10 + lineIndex * lineHeight;
          write(line, {size, indent: indent + 10, width: columns[index].width - 20,
            color: header ? '#ffffff' : index === 0 ? '#0d4c9e' : '#18243b', gap: 0});
        });
        indent += columns[index].width;
      });
      doc.moveTo(doc.page.margins.left, y + height).lineTo(doc.page.width - doc.page.margins.right, y + height)
        .strokeColor('#dce6f1').lineWidth(.5).stroke();
      doc.x = doc.page.margins.left;
      doc.y = y + height;
    };
    ensure(90);
    drawRow(columns.map(column => column.label), {header: true});
    results.forEach((result, index) => drawRow([
      result.rank, result.name || 'Student', `${result.score} / ${maximum(result)}`,
      formatElapsed(result.elapsedSeconds ?? result.elapsed_seconds),
      percentage(result) === null ? '-' : `${percentage(result).toFixed(1)}%`,
    ], {index}));
    contactNote();
  }, {footer: 'Confidential | First Attempts Only'});
}

export async function buildResultPdf({student, attempt, course, test, rank, questions, answers, legacyQuestions = false}) {
  return documentPdf('Test Performance Report', student.phone, ({write, heading, cards, question}) => {
    write(test.title, {size: 18, gap: 8});
    write(`${student.name || 'Student'} | ${student.phone || ''}`);
    write(`Course: ${course.title}`);
    write(`Submitted: ${formatIst(new Date(attempt.createdAt || attempt.created_at))}`, {gap: 10});
    heading('PERFORMANCE SUMMARY');
    cards([
      ['SCORE', `${attempt.score}/${attempt.maxMarks || attempt.max_marks || attempt.total}`],
      ['RANK', rank ? `#${rank}` : '-'],
      ['ACCURACY', `${Math.round(attempt.correct / Math.max(attempt.total, 1) * 100)}%`],
    ]);
    write(`Correct: ${attempt.correct}    Incorrect: ${attempt.wrong}    Unattempted: ${attempt.unanswered}`, {gap: 10});
    heading('SECTION BREAKDOWN');
    for (const section of attempt.sectionScores || []) {
      write(`${section.section}: ${section.correct} correct, ${section.wrong} incorrect, ${section.unanswered} unattempted`);
    }
    heading('QUESTION-BY-QUESTION REVIEW');
    if (legacyQuestions) {
      write('This older attempt did not save its original questions. The review uses the current test questions and may differ from the original.', {color: '#8a4b08', gap: 10});
    }
    questions.forEach((item, index) => question(item, index, {answers}));
  });
}

export async function buildQuestionPaperPdf(test, phone) {
  return documentPdf('Question Paper', phone, ({write, heading, cards, question}) => {
    const marks = test.marksPerQuestion || test.marks_per_question || 1;
    write(test.title, {size: 18, gap: 10});
    cards([
      ['QUESTIONS', test.questions.length],
      ['DURATION', `${test.durationMinutes || test.duration_minutes || 90} min`],
      ['TOTAL MARKS', test.questions.length * marks],
    ]);
    write(`Marks per question: ${marks}    Negative marking: ${test.negativeMark || test.negative_mark || 0}`, {gap: 10});
    heading('QUESTIONS');
    test.questions.forEach((item, index) => question(item, index));
  });
}
