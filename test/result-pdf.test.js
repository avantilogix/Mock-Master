import assert from 'node:assert/strict';
import test from 'node:test';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {buildQuestionPaperPdf, buildResultPdf, buildStudentResultsPdf} from '../firebase-functions/result-pdf.js';

async function pdfText(bytes, {bodyOnly = false} = {}) {
  const pdf = await getDocument({data: new Uint8Array(bytes)}).promise;
  try {
    const pages = [];
    for (let page = 1; page <= pdf.numPages; page++) {
      const current = await pdf.getPage(page);
      const items = (await current.getTextContent()).items;
      pages.push(items.filter(item => !bodyOnly ||
        (item.transform[5] > 60 && item.transform[5] < current.view[3] - 90)).map(item => item.str).join(' '));
    }
    return pages;
  } finally {
    await pdf.destroy();
  }
}

test('student results register wraps names and repeats table headers without losing rows across pages', async () => {
  const results = Array.from({length: 90}, (_, index) => ({
    rank: index === 1 ? 1 : index + 1,
    name: index === 0 ? 'વિદ્યાર્થી પટેલ' : index === 1 ? 'विद्यार्थी शर्मा' :
      index === 2 ? `LONGNAME${'Student'.repeat(35)}ENDNAME` : `Candidate ${index + 1}`,
    score: 90 - index, maxMarks: 100,
    elapsedSeconds: index === 3 ? undefined : index === 4 ? 3725 : 65 + index * 7,
  }));
  const bytes = await buildStudentResultsPdf(
    {title: 'ગુજરાતી Test - Student Results', live: true, durationMinutes: 45}, results);
  const pages = await pdfText(bytes);
  const text = pages.join(' ');
  assert.ok(pages.length > 2);
  for (const [index, page] of pages.entries()) {
    assert.match(page, /MISSION SELECTION/);
    assert.match(page, /STUDENT RESULTS REGISTER/);
    assert.match(page, /Confidential \| First Attempts Only/);
    assert.doesNotMatch(page, /Admin confidential/);
    assert.ok(page.includes(`Page ${index + 1} of ${pages.length}`));
    if (/ \/ 100/.test(page)) {
      assert.match(page, /Student name/);
      assert.match(page, /Marks/);
      assert.match(page, /Time Taken/);
      assert.match(page, /Score %/);
    }
  }
  assert.ok(pages.filter(page => /Student name/.test(page)).length >= 2);
  assert.match(text, /1m 5s/);
  assert.match(text, /1h 2m 5s/);
  assert.match(text, /First Completed Attempt per Student/);
  assert.match(text, /TIME DURATION/);
  assert.match(text, /45 min/);
  assert.match(text, /Generated \d{2}\/\d{2}\/\d{4}, \d{1,2}:\d{2} (AM|PM) IST/);
  assert.match(pages[pages.length - 1], /For any queries or concerns, kindly drop an email to missionselection27@gmail\.com/);
  assert.match(text, /ગુજરાતી/);
  assert.match(text.replace(/\s/g, ''), /પટેલ/);
  assert.match(text, /[\u0900-\u097f]/);
  assert.ok(text.replace(/\s/g, '').includes(results[2].name));
  for (let index = 3; index < results.length; index++) {
    assert.ok(text.includes(results[index].name), `Missing student ${index + 1}`);
  }
  const pdf = await getDocument({data: new Uint8Array(bytes)}).promise;
  try {
    let noteItem = null;
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      for (const item of (await page.getTextContent()).items.filter(item => item.str.trim())) {
        assert.ok(item.transform[4] >= 41 && item.transform[4] + item.width <= page.view[2] - 40,
          `Text exceeds horizontal page margins: ${item.str}`);
        assert.ok(item.transform[5] > 20 && item.transform[5] < page.view[3] - 10,
          `Text exceeds vertical page margins: ${item.str}`);
        if (item.str.includes('For any queries')) noteItem = item;
      }
    }
    assert.ok(noteItem, 'Contact note is missing');
    assert.ok(noteItem.transform[5] < 110, 'Contact note is not anchored to the bottom of the page');
  } finally { await pdf.destroy(); }
});

test('student results register shows an honest empty state', async () => {
  const pages = await pdfText(await buildStudentResultsPdf({title: 'No submissions'}, []));
  assert.equal(pages.length, 1);
  assert.match(pages[0], /No completed attempts yet/);
  assert.match(pages[0], /missionselection27@gmail\.com/);
  assert.doesNotMatch(pages[0], /NaN|Infinity/);
});

test('result PDF includes every question, choice and answer across pages in Gujarati and English', async () => {
  const questions = Array.from({length: 200}, (_, index) => ({
    prompt: index === 1 ? 'ગુજરાતનું પાટનગર કયું છે?' :
      index === 2 ? 'गणित: x² + y² ≥ 5, √4 = 2' : `Question prompt ${index + 1}`,
    section: index === 1 ? 'ગુજરાતી' : 'General',
    options: index === 1 ? ['અમદાવાદ', 'ગાંધીનગર'] : [`Option alpha ${index + 1}`, `Option beta ${index + 1}`],
    answer: 1,
  }));
  const answers = questions.map((_, index) => index % 3 === 0 ? 1 : index % 3 === 1 ? 0 : null);
  const pdf = await buildResultPdf({
    student: {name: 'Student', phone: '123'}, test: {title: 'Test'}, course: {title: 'Course'},
    attempt: {score: 67, maxMarks: 200, total: 200, correct: 67, wrong: 67, unanswered: 66,
      sectionScores: [], createdAt: '2026-01-01T00:00:00Z'},
    questions, answers, rank: 1,
  });
  const pages = await pdfText(pdf);
  const text = pages.join(' ');
  assert.ok(pages.length > 1);
  for (const [index, page] of pages.entries()) {
    assert.match(page, /MISSION SELECTION/);
    assert.match(page, /TEST PERFORMANCE REPORT/);
    assert.match(page, /Licensed to 123/);
    assert.ok(page.includes(`Page ${index + 1}`));
  }
  assert.match(text, /Question 1 \[General\] - Correct/);
  assert.match(text, /Question 200 \[General\] - Incorrect/);
  for (let index = 1; index <= 200; index++) {
    if (index !== 2) {
      assert.ok(text.includes(`Option alpha ${index}`));
      assert.ok(text.includes(`Option beta ${index}`));
    }
  }
  assert.match(text, /Your answer: Unattempted/);
  assert.match(text, /Correct answer; Your answer/);
  assert.match(text, /ગુજરાત/);
  assert.match(text, /ગાંધીનગર/);
  assert.match(text, /गि?णत/);
  assert.match(text, /≥/);
  assert.match(text, /√/);
});

test('short questions and their options stay together on the same page', async () => {
  const questions = Array.from({length: 18}, (_, index) => ({
    prompt: `Prompt ${index + 1}`, section: 'General',
    options: [`First choice ${index + 1}`, `Second choice ${index + 1}`,
      `Third choice ${index + 1}`, `Fourth choice ${index + 1}`], answer: 1,
  }));
  const pdf = await buildResultPdf({
    student: {phone: '123'}, test: {title: 'Test'}, course: {title: 'Course'},
    attempt: {score: 0, maxMarks: 18, total: 18, correct: 0, wrong: 0, unanswered: 18,
      sectionScores: [], createdAt: '2026-01-01T00:00:00Z'},
    questions, answers: questions.map(() => null),
  });
  const pages = await pdfText(pdf);
  for (let index = 1; index <= questions.length; index++) {
    const page = pages.find(text => text.includes(`Question ${index} [General]`));
    assert.ok(page, `Question ${index} was missing`);
    assert.ok(page.includes(`Fourth choice ${index}`), `Question ${index} was split`);
    assert.ok(page.includes(`Prompt ${index}`), `Question ${index} prompt was split`);
  }
});

test('long unbroken questions and options are not truncated', async () => {
  const prompt = `${'LongQuestion'.repeat(100)}ENDPROMPT`;
  const option = `${'LongChoice'.repeat(100)}ENDCHOICE`;
  const pdf = await buildResultPdf({
    student: {phone: '123'}, test: {title: 'Test'}, course: {title: 'Course'},
    attempt: {score: 0, maxMarks: 1, total: 1, correct: 0, wrong: 0, unanswered: 1,
      sectionScores: [], createdAt: '2026-01-01T00:00:00Z'},
    questions: [{prompt, options: [option, 'Other'], answer: 0}], answers: [null],
  });
  const pages = await pdfText(pdf);
  assert.ok(pages.length > 1);
  for (const [index, page] of pages.entries()) {
    assert.match(page, /MISSION SELECTION/);
    assert.match(page, /Licensed to 123/);
    assert.ok(page.includes(`Page ${index + 1}`));
  }
  const text = (await pdfText(pdf, {bodyOnly: true})).join('').replace(/\s/g, '');
  assert.ok(text.includes(prompt));
  assert.ok(text.includes(option));
});

test('question paper includes all questions in a branded multipage layout without answer keys', async () => {
  const questions = Array.from({length: 50}, (_, index) => ({
    prompt: index === 1 ? 'ગુજરાતનું પાટનગર કયું છે?' : `Question prompt ${index + 1}`,
    section: 'General', options: [`Option alpha ${index + 1}`, `Option beta ${index + 1}`], answer: 1,
  }));
  const pdf = await buildQuestionPaperPdf({title: 'Sample Paper', questions, duration_minutes: 30,
    marks_per_question: 2, negative_mark: .5}, '+919000000001');
  const pages = await pdfText(pdf);
  const text = pages.join(' ');
  assert.ok(pages.length > 1);
  for (const [index, page] of pages.entries()) {
    assert.match(page, /MISSION SELECTION/);
    assert.match(page, /QUESTION PAPER/);
    assert.ok(page.includes(`Page ${index + 1}`));
    assert.match(page, /Licensed to \+919000000001/);
  }
  assert.match(text, /Sample Paper/);
  assert.match(text, /30 min/);
  assert.match(text, /100/);
  assert.match(text, /Negative marking: 0\.5/);
  assert.match(text, /ગુજરાત/);
  for (let index = 1; index <= questions.length; index++) {
    assert.ok(text.includes(`Question ${index} [General]`));
    assert.ok(text.includes(`Option alpha ${index}`));
    assert.ok(text.includes(`Option beta ${index}`));
  }
  assert.doesNotMatch(text, /Correct answer|Your answer/);
});

test('older results disclose missing snapshots and missing user answers', async () => {
  const pdf = await buildResultPdf({
    student: {phone: '123'}, test: {title: 'Test'}, course: {title: 'Course'},
    attempt: {score: 0, maxMarks: 1, total: 1, correct: 0, wrong: 0, unanswered: 1,
      sectionScores: [], createdAt: '2026-01-01T00:00:00Z'},
    questions: [{prompt: 'Original?', options: ['No', 'Yes'], answer: 1}], answers: [], legacyQuestions: true,
  });
  const text = (await pdfText(pdf)).join(' ');
  assert.match(text, /did not save its original questions/);
  assert.match(text, /Your answer: Not recorded/);
  assert.match(text, /Yes.*Correct answer/);
});
