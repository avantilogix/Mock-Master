// Seeds a demo learner (purchases, e-book, free material and test attempts) on a local dummy-login server
// so Play Store screenshots look realistic. Safe to run repeatedly.
import { quantBook, shortcutsSheet, studyPdf } from './sample-pdfs.mjs';

const base = process.env.BASE_URL || 'http://127.0.0.1:3012';
export const demoPhone = '9876543210';

const student = { Authorization: `Bearer dummy:+91${demoPhone}` };
const admin = { Authorization: 'Bearer dummy:+919999999999' };

async function call(headers, method, path, body) {
  const binary = Buffer.isBuffer(body);
  const response = await fetch(`${base}/api${path}`, {
    method,
    headers: { ...headers, ...(body ? { 'Content-Type': binary ? 'application/octet-stream' : 'application/json' } : {}) },
    body: body ? (binary ? body : JSON.stringify(body)) : undefined,
  });
  if (!response.ok) throw new Error(`${method} ${path} -> ${response.status} ${await response.text()}`);
  return response.status === 204 ? null : response.json().catch(() => null);
}

export async function prepareDemoData() {
  await call(student, 'GET', '/me');
  const existing = await call(student, 'GET', '/ebooks');
  if (existing.some(book => book.title === quantBook.title)) return;

  await call(admin, 'GET', '/me');
  await call(student, 'PUT', '/me', { name: 'Aarav Patel' });

  const ebook = await call(admin, 'POST', `/admin/ebooks?${new URLSearchParams({
    title: quantBook.title,
    description: 'Shortcuts, formulas and practice for banking and SSC quantitative aptitude.',
    price: '19900',
  })}`, await studyPdf(quantBook));
  await call(admin, 'POST', `/admin/free-materials?${new URLSearchParams({
    title: shortcutsSheet.title, downloadsEnabled: 'true' })}`, await studyPdf(shortcutsSheet));

  for (const course of ['sample-bank-exam', 'sample-ssc-exam']) {
    await call(student, 'POST', `/courses/${course}/payment`, { reference: `UPI${course.length}48291` });
  }
  await call(student, 'POST', `/ebooks/${ebook.id}/payment`, { reference: 'UPI9024817356' });
  const payments = await call(admin, 'GET', '/admin/payments');
  for (const payment of payments.filter(item => item.status === 'pending')) {
    await call(admin, 'POST', `/admin/payments/${payment.id}/approve`);
  }

  const attempts = [
    ['sample-bank-exam-test-01', [1, 0, 2, 1, 0]],
    ['sample-ssc-exam-test-01', [2, 1, 0, 1, 1]],
    ['sample-bank-exam-test-01', [1, 1, 2, 2, 0]],
    ['sample-ssc-exam-test-01', [2, 1, 2, 1, 1]],
    ['sample-bank-exam-test-01', [1, 1, 2, 2, 2]],
  ];
  for (const [test, answers] of attempts) {
    await call(student, 'POST', `/tests/${test}/start`);
    await call(student, 'POST', `/tests/${test}/submit`, { answers });
  }
}

if (import.meta.url === `file:///${process.argv[1].replaceAll('\\', '/')}`) {
  await prepareDemoData();
  console.log('Demo data ready.');
}
