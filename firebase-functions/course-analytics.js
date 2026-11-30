import {fail} from './documents.js';

export function emailInput(value) {
  if (typeof value !== 'string') fail(422, 'Enter a valid email or leave it blank.');
  const email = value.trim();
  if (email.length > 254 || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) fail(422, 'Enter a valid email or leave it blank.');
  return email;
}

export function courseAnalytics(course, orders, query) {
  const integer = (key, fallback, max) => {
    const value = query[key] === undefined ? fallback : Number(query[key]);
    if (!Number.isSafeInteger(value) || value < 1 || value > max) fail(422, `Choose a valid ${key}.`);
    return value;
  };
  const page = integer('page', 1, 1_000_000);
  const pageSize = integer('pageSize', 20, 100);
  const date = (key, end) => {
    if (!query[key]) return null;
    const parsed = Date.parse(`${query[key]}T00:00:00Z`);
    if (typeof query[key] !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(query[key]) ||
        !Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== query[key]) fail(422, 'Enter a valid date range.');
    return Date.parse(`${query[key]}T${end ? '23:59:59.999' : '00:00:00.000'}+05:30`);
  };
  const from = date('from', false), to = date('to', true);
  if (from !== null && to !== null && from > to) fail(422, 'The end date must not be before the start date.');
  if (query.search !== undefined && (typeof query.search !== 'string' || query.search.length > 200)) {
    fail(422, 'Search must be at most 200 characters.');
  }
  const search = (query.search || '').trim().toLocaleLowerCase();
  const references = new Set();
  const rows = orders.filter(order => order.course === course.id).sort((a, b) =>
    (a.reviewedAt || a.submittedAt || '').localeCompare(b.reviewedAt || b.submittedAt || '') || a.id.localeCompare(b.id))
    .map(order => {
      const paymentStatus = order.paymentStatus || 'pending';
      if (!['pending', 'approved', 'rejected'].includes(paymentStatus)) fail(500, 'A payment has an unrecognized status. Review its payment record.');
      const successful = paymentStatus === 'approved' && Boolean(order.payment?.trim());
      if (!Number.isSafeInteger(order.amount) || order.amount < 0) fail(500, 'A payment has an invalid amount. Review its payment record.');
      const reference = order.transactionRef?.trim().toUpperCase();
      const key = order.amount > 0 && reference && reference !== 'CREDITS' ? reference : order.id;
      const duplicate = successful && references.has(key);
      if (successful) references.add(key);
      return {id: order.id, uid: order.uid, name: order.name || '', email: order.email || '', phone: order.phone || '',
        courseName: course.title, date: successful ? order.reviewedAt || order.submittedAt || '' : order.submittedAt || '',
        amount: order.amount, transactionId: order.transactionRef || '',
        status: successful ? 'Successful' : paymentStatus === 'pending' ? 'Pending' : 'Failed',
        successful, duplicate};
    }).filter(row => (!search || [row.name, row.email, row.phone].some(value => value.toLocaleLowerCase().includes(search))) &&
      (from === null || Date.parse(row.date) >= from) && (to === null || Date.parse(row.date) <= to));
  const successful = rows.filter(row => row.successful && !row.duplicate);
  const sum = key => successful.reduce((total, row) => total + row[key], 0);
  const grossRevenue = sum('amount');
  return {course: {id: course.id, title: course.title}, summary: {
    students: new Set(successful.map(row => row.uid)).size, successfulPurchases: successful.length,
    grossRevenue,
    averageRevenue: successful.length ? Math.round(grossRevenue / successful.length) : 0,
    duplicates: rows.filter(row => row.duplicate).length,
  }, purchases: rows.reverse().slice((page - 1) * pageSize, page * pageSize), total: rows.length,
  page, pageSize, pages: Math.max(1, Math.ceil(rows.length / pageSize))};
}
