import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { closeSync, createWriteStream, mkdirSync, openSync, readFileSync, readSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { createProtectedPageRenderer, fail, importQuestions, mobile, pageCount, renderDemoPage, renderPage, renderUnmarkedPage, validateQuestions } from './documents.js';
import { currentAffairs } from './current-affairs.js';
import { chapterInput, folderBody, folderSubtree, folderView, idInput, itemFolderBody, itemTypeInput, kindInput, validateFolder, validateItemFolder } from '../firebase-functions/workspace.js';
import { isPublicResourceTest } from '../firebase-functions/course-entitlements.js';
import { rankFirstAttempts } from '../firebase-functions/attempt-ranking.js';
import { comingSoonCourses, publishingMedia } from '../firebase-functions/publishing-media.js';
import {defaultHomeBanners, homeBanners} from '../firebase-functions/home-banners.js';
import { makeProtectedPdf, sendPdfDownload } from '../firebase-functions/protected-pdf.js';
import {createDocumentQueue, createFileCache} from '../firebase-functions/document-limits.js';
import { freeMaterialFolders } from '../firebase-functions/workspace-routes.js';
import { registerVisibilityRoutes, visibilityInput } from '../firebase-functions/visibility.js';
import {courseAnalytics, emailInput} from '../firebase-functions/course-analytics.js';
import {buildQuestionPaperPdf, buildResultPdf, buildStudentResultsPdf} from '../firebase-functions/result-pdf.js';
import {checkQuotedAmount, checkoutAmounts, couponCode, couponDiscount, registerCouponAdmin, sqliteCoupons} from '../firebase-functions/coupons.js';
import {razorpayCheckoutFields, recoverablePayments, requireOrderAmount, requireRazorpay, requireValidSignature} from '../firebase-functions/razorpay.js';
import {registerDeletionAdmin, registerPublicDeletionRoutes, registerSelfDeletion, sqliteAccountDeletion} from '../firebase-functions/account-deletion.js';
import {currentReward, registerReferralRewardAdmin, sqliteReferralReward} from '../firebase-functions/referral-reward.js';
import {activeDevice, checkDevice, registerDeviceAdmin, registerDeviceSession, sqliteDeviceStore} from '../firebase-functions/device-session.js';
import {allowedWhileIncomplete, canonicalPhone, incompleteProfileBody, missingProfileFields} from '../firebase-functions/profile.js';
import {createEmailOtpStore, createMailer, registerEmailOtpRoutes} from '../firebase-functions/email-otp.js';
import {welcomeEmail} from '../firebase-functions/email-templates.js';

function text(value, label, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) fail(422, `${label} is required (maximum ${max} characters).`);
  return value.trim();
}

function istIso(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(value)) {
    fail(422, `${label} must be a valid date and time in IST.`);
  }

  const date = new Date(`${value}${value.length === 16 ? ':00' : ''}+05:30`);
  if (Number.isNaN(date.getTime())) fail(422, `${label} must be a valid date and time in IST.`);
  return date.toISOString();
}

const examChoices = new Set(['CCE', 'TET 1', 'TET 2', 'TAT S - HS', 'PSI - Constable',
  'Panchayat Talati - Clerk', 'Technical Exams', 'GPSC STI - Dyso', 'Other Exams']);
function examPreferences(value) {
  if (!Array.isArray(value)) fail(422, 'Choose one or more target exams.');
  const selected = [...new Set(value.filter(item => typeof item === 'string' && examChoices.has(item)))];
  if (!selected.length || selected.length !== value.length) fail(422, 'Choose valid target exams.');
  return selected;
}

const CURRENT_AFFAIRS_COURSE_ID = 'public-current-affairs';
const FREE_TEST_COURSE_ID = 'public-free-tests';
const MAX_VIDEO_BYTES = 300 * 1024 * 1024;
const VIDEO_LINK_SECONDS = 2 * 60 * 60;
const videoTypes = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' };

function looksLikeVideo(path, type) {
  const header = Buffer.alloc(12);
  const fd = openSync(path, 'r');
  try { readSync(fd, header, 0, 12, 0); } finally { closeSync(fd); }
  if (type === 'video/webm') return header.readUInt32BE(0) === 0x1a45dfa3;
  return ['ftyp', 'moov', 'mdat', 'wide', 'free'].includes(header.toString('latin1', 4, 8));
}

async function buildReceiptPdf({student, order, course}) {
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const page = pdf.addPage([595,842]);
  const blue = rgb(.05,.34,.72), muted = rgb(.38,.45,.54);
  page.drawText('MISSION SELECTION',{x:38,y:794,size:17,font:bold,color:blue});
  page.drawText('PAYMENT RECEIPT',{x:382,y:785,size:20,font:regular});
  page.drawText(`Receipt No.  MS-${String(order.id || 'receipt').slice(0,8).toUpperCase()}`,{x:38,y:735,size:10,font:bold});
  page.drawText(`Date  ${new Date(order.reviewed_at || order.reviewedAt || order.submitted_at || order.submittedAt).toLocaleDateString('en-IN',{timeZone:'Asia/Kolkata'})}`,
    {x:405,y:735,size:9,font:regular,color:muted});
  page.drawText('BILLED TO',{x:38,y:690,size:8,font:bold,color:muted});
  const billedName = typeof student?.name === 'string' && student.name.trim() ? student.name.trim() : 'Student';
  const billedPhone = canonicalPhone(student) || (typeof student?.phone === 'string' && student.phone.trim() ?
    student.phone.trim() : 'Mission Selection account');
  page.drawText(billedName,{x:38,y:668,size:12,font:bold});
  page.drawText(billedPhone,{x:38,y:648,size:10,font:regular,color:muted});
  page.drawRectangle({x:38,y:500,width:519,height:104,color:rgb(.96,.98,1),borderColor:rgb(.78,.86,.95),borderWidth:1});
  page.drawText(typeof course?.title==='string'&&course.title.trim()?course.title.trim(): 'Mission Selection Course',{x:55,y:545,size:12,font:bold});
  page.drawText(`INR ${(order.amount/100).toFixed(2)}`,{x:470,y:545,size:12,font:bold,color:blue});
  page.drawText('Total Paid',{x:410,y:507,size:10,font:bold});
  page.drawText(`INR ${(order.amount/100).toFixed(2)}`,{x:470,y:507,size:12,font:bold,color:blue});
  page.drawText(`Method  ${String(order.payment || '').startsWith('razorpay:') ? 'Razorpay (Online)' : 'UPI / Manual Approval'}`,{x:38,y:425,size:10,font:regular});
  page.drawText(`Transaction  ${order.transaction_ref || order.transactionRef || '—'}`,{x:38,y:402,size:10,font:regular});
  page.drawText('Status  APPROVED',{x:38,y:379,size:10,font:bold,color:rgb(.05,.45,.28)});
  if (order.coupon_code) {
    page.drawText(`Coupon ${order.coupon_code} | Discount INR ${(order.discount_amount / 100).toFixed(2)}`,
      {x:38,y:350,size:10,font:regular,color:muted});
  }
  page.drawRectangle({x:0,y:0,width:595,height:48,color:blue});
  page.drawText('Mission Selection • Secure course access',{x:38,y:19,size:8,font:regular,color:rgb(1,1,1)});
  return Buffer.from(await pdf.save());
}

export function createApp({ db, verifyToken, razorpay = null, firebase = {}, adminUids = [], adminPhones = [],
  trustLocalProxy = false,
  videoDir = join(tmpdir(), 'mock-master-videos'), dummyLogin = false, authRequestLimit = 120, singleDevice = !dummyLogin, requireProfile = false }) {
  const app = express();
  if (trustLocalProxy) app.set('trust proxy', 'loopback');
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Content-Security-Policy': "frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
    });
    next();
  });
  const api = express.Router();
  app.use('/api', api);
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  const raw = express.raw({ type: 'application/octet-stream', limit: '12mb', inflate: false });
  const ebookRaw = [
    express.raw({type: 'application/octet-stream', limit: '25mb', inflate: false}),
    (req, _res, next) => {
      if (Buffer.isBuffer(req.body) && req.body.length > 25 * 1024 * 1024) {
        fail(413, 'Choose an e-book PDF no larger than 25 MB.');
      }
      next();
    },
  ];
  // Course study books share the e-book size budget; smaller admin uploads keep the 12 MB parser.
  const bookRaw = [
    express.raw({type: 'application/octet-stream', limit: '25mb', inflate: false}),
    (req, _res, next) => {
      if (Buffer.isBuffer(req.body) && req.body.length > 25 * 1024 * 1024) {
        fail(413, 'Choose a PDF no larger than 25 MB.');
      }
      next();
    },
  ];
  const limit = max => rateLimit({
    windowMs: 60_000, limit: max, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { error: 'Too many requests. Wait a minute and try again.' },
  });
  const authLimit = limit(authRequestLimit);
  const paymentLimit = limit(20);
  // Recovery runs at every sign-in, so it gets its own bucket and never consumes checkout budget.
  const recoveryLimit = limit(60);
  const demoLimit = limit(60);
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const coupons = sqliteCoupons(db);
  const accountDeletion = sqliteAccountDeletion(db);
  const referralReward = sqliteReferralReward(db);
  const devices = sqliteDeviceStore(db);
  function transaction(work) {
    db.exec('BEGIN');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  const superAdminUsernames = new Set(['admin', 'khilraj']);
  const admins = new Set(adminUids);
  // Admin-authored community content is labelled "Admin", never with a student-style name.
  const isAdminAccount = (uid, username) => admins.has(uid) ||
    superAdminUsernames.has(String(username || '').toLowerCase());
  const normalizePhone = value => String(value || '').replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
  const linkSecret = randomBytes(32);
  const videoSignature = (id, uid, expires) => createHmac('sha256', linkSecret).update(`${id}|${uid}|${expires}`).digest('base64url');
  const videoPath = id => resolve(videoDir, id.replace(/[^A-Za-z0-9-]/g, ''));
  const processDocument = createDocumentQueue();
  const ebookDownloads = createFileCache();

  const login = async (req, res, next) => {
    const [scheme, token, extra] = (req.get('Authorization') || '').split(' ');
    if (scheme.toLowerCase() !== 'bearer' || !token || extra !== undefined)     fail(401, 'Sign in with your username and password.');
    let user;
    try {
      user = await verifyToken(token);
    } catch (error) {
      if (error.status === 503) throw error;
      fail(401, 'Your sign-in expired or could not be verified.');
    }
    if (typeof user?.uid !== 'string' || !user.uid || user.uid.length > 128) fail(403, 'Use a valid account.');
    const accountPhone = typeof user.phone === 'string' && mobile.test(user.phone) ? user.phone : '';
    run(`INSERT INTO users (uid, phone) VALUES (?, ?) ON CONFLICT (uid) DO UPDATE SET phone=excluded.phone
      WHERE excluded.phone != '' AND users.phone != excluded.phone`, user.uid, accountPhone);
    if (user.username) run('UPDATE users SET username=? WHERE uid=?', user.username, user.uid);
    const student = one('SELECT disabled, username, mobile, phone, email, name, first_name, last_name FROM users WHERE uid=?', user.uid);
    const savedMobile = String(student?.mobile || '').replace(/\D/g, '');
    const effectivePhone = savedMobile ? `+91${savedMobile}` :
      (student?.phone && mobile.test(student.phone) ? student.phone : accountPhone);
    // Disabled accounts may still delete themselves.
    if (student?.disabled && !(req.method === 'DELETE' && req.path === '/me')) return res.status(403).json({
      error: 'This account is disabled. Contact support to request reactivation.', code: 'account-disabled',
    });
    const isAdminUser = isAdminAccount(user.uid, student?.username || user.username);
    // Students may be signed in on one device at a time. Admins and account deletion are exempt.
    if (singleDevice && !isAdminUser && !(req.method === 'DELETE' && req.path === '/me')) {
      const refused = await checkDevice(devices, { uid: user.uid, header: req.get('X-Device-Id'), userAgent: req.get('User-Agent') });
      if (refused) return res.status(403).json(refused);
    }
    req.user = { ...user, phone: effectivePhone, admin: isAdminUser };
    if (requireProfile && !isAdminUser && !allowedWhileIncomplete(req.method, req.path)) {
      const missing = missingProfileFields({ name: student.name, firstName: student.first_name,
        lastName: student.last_name, mobile: student.mobile, email: student.email });
      if (missing.length) return res.status(403).json(incompleteProfileBody(missing));
    }
    next();
  };
  const admin = (req, res, next) => {
    if (!req.user.admin) fail(403, 'Admin access required.');
    next();
  };
  function course(id) {
    const row = one('SELECT * FROM courses WHERE id=?', id);
    if (!row) fail(404, 'Course not found.');
    return row;
  }
  function courseForSale(id) {
    const row = course(id);
    if ([CURRENT_AFFAIRS_COURSE_ID, FREE_TEST_COURSE_ID].includes(id) || row.archived || !row.is_visible) fail(404, 'Course not found.');
    return row;
  }
  const owns = (uid, id) => one("SELECT 1 FROM orders WHERE uid=? AND course=? AND payment_status='approved' AND payment IS NOT NULL AND TRIM(payment)!=''", uid, id);
  function requirePurchase(req, id, allowAdmin = true) {
    if ([CURRENT_AFFAIRS_COURSE_ID, FREE_TEST_COURSE_ID].includes(id)) fail(404, 'Course not found.');
    if (course(id).archived && !req.user.admin) fail(404, 'Course not found.');
    if (!course(id).is_visible && !req.user.admin && !owns(req.user.uid, id)) fail(404, 'Course not found.');
    if (!(allowAdmin && req.user.admin) && !owns(req.user.uid, id)) fail(403, 'Purchase this course to unlock it.');
  }
  api.use(express.json({ limit: '1mb', inflate: false }));
  const emailOtpStore = createEmailOtpStore();
  const mailer = dummyLogin ? null : createMailer({
    host: process.env.SMTP_HOST, port: process.env.SMTP_PORT, username: process.env.SMTP_USERNAME,
    password: process.env.SMTP_PASSWORD, fromAddress: process.env.EMAIL_FROM_ADDRESS, fromName: process.env.EMAIL_FROM_NAME,
  });
  registerEmailOtpRoutes(api, {
    store: emailOtpStore,
    dummyLogin,
    smtpHost: process.env.SMTP_HOST,
    smtpPort: process.env.SMTP_PORT,
    smtpUsername: process.env.SMTP_USERNAME,
    smtpPassword: process.env.SMTP_PASSWORD,
    fromAddress: process.env.EMAIL_FROM_ADDRESS,
    fromName: process.env.EMAIL_FROM_NAME,
    validateSignup: async ({username, email}) => {
      if (dummyLogin) return null;
      const studentByUsername = one('SELECT uid FROM users WHERE lower(username)=?', username);
      if (studentByUsername) return {taken: true, field: 'username'};
      const studentByEmail = one('SELECT uid FROM users WHERE lower(email)=?', email);
      if (studentByEmail) return {taken: true, field: 'email'};
      return null;
    },
  });
  api.post('/auth/password/reset', (req, res) => {
    try {
      emailOtpStore.consume(req.body?.challengeId);
    } catch (error) {
      return res.status(error.status || 403).json({error: error.message});
    }
    if (!dummyLogin) {
      return res.status(501).json({error: 'Password reset is not configured on this server.'});
    }
    res.json({changed: true});
  });
  api.get('/config', (_req, res) => res.json({ firebase, personalTimetable: true,
    ...(dummyLogin ? { dummyLogin: true } : {}) }));
  api.get('/social', (_req, res) => {
    const rows = all('SELECT key, value FROM settings WHERE key IN (?, ?, ?)', 'youtube', 'instagram', 'telegram');
    res.json(Object.fromEntries(rows.map(row => [row.key, row.value])));
  });
  const media = publishingMedia(api, { processDocument, storage: {
    download: async id => {
      const row = one('SELECT image FROM publishing_images WHERE id=?', id);
      if (!row) fail(404, 'Image not found.');
      return Buffer.from(row.image);
    },
    save: async (id, bytes) => {
      run('INSERT INTO publishing_images VALUES (?, ?) ON CONFLICT (id) DO NOTHING', id, bytes);
    },
    exists: async id => Boolean(one('SELECT 1 FROM publishing_images WHERE id=?', id)),
  } });
  const comingSoon = comingSoonCourses(api, { media,
    read: async () => one('SELECT value FROM settings WHERE key=?', 'coming-soon-course')?.value,
    save: async image => {
      run('INSERT INTO settings VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value=excluded.value',
        'coming-soon-course', image);
    },
    remove: async () => { run('DELETE FROM settings WHERE key=?', 'coming-soon-course'); },
  });
  const readBanners = () => {
    const setting = one('SELECT value FROM settings WHERE key=?', 'home-banners');
    return setting ? JSON.parse(setting.value) : defaultHomeBanners;
  };
  const banners = homeBanners(api, {media, read: readBanners, processDocument,
    update: change => transaction(() => {
      const images = change(readBanners());
      run('INSERT INTO settings VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value=excluded.value',
        'home-banners', JSON.stringify(images));
      return images;
    }),
  });
  api.get('/courses', (_req, res) => res.json(all(`SELECT id, title, description, price,
    downloads_enabled AS downloadsEnabled FROM courses WHERE id NOT IN (?, ?) AND archived=0 AND is_visible=1 ORDER BY rowid DESC`, CURRENT_AFFAIRS_COURSE_ID, FREE_TEST_COURSE_ID)));
  api.get('/ebooks', (_req, res) => res.json(all(
    'SELECT id, title, description, price, pages, demo_pages AS demoPages, created_at AS createdAt FROM ebooks WHERE archived=0 ORDER BY rowid DESC')));
  api.get('/ebooks/:id/demo', demoLimit, (req, res) => {
    const book = one('SELECT id, title, demo_pages AS pages FROM ebooks WHERE id=? AND archived=0 AND demo_pdf IS NOT NULL', req.params.id);
    if (!book) fail(404, 'A demo is not available for this e-book.');
    res.json(book);
  });
  api.get('/ebooks/:id/demo/pages/:page', demoLimit, async (req, res) => {
    const book = one('SELECT demo_pdf, demo_pages FROM ebooks WHERE id=? AND archived=0 AND demo_pdf IS NOT NULL', req.params.id);
    if (!book) fail(404, 'A demo is not available for this e-book.');
    const page = Number(req.params.page);
    if (!Number.isInteger(page) || page < 1 || page > book.demo_pages) fail(404, 'Page not found.');
    res.type('png').send(await processDocument(() => renderDemoPage(Buffer.from(book.demo_pdf), page)));
  });
  api.get('/courses/:id/reviews', (req, res) => {
    const selected = course(req.params.id);
    if (selected.archived || [CURRENT_AFFAIRS_COURSE_ID, FREE_TEST_COURSE_ID].includes(selected.id)) fail(404, 'Course not found.');
    res.json(all(`SELECT uid, s.username, COALESCE(NULLIF(s.name, ''), 'Student') AS name, r.rating, r.text
      FROM reviews r JOIN users s USING (uid) WHERE r.course=? ORDER BY r.rowid DESC LIMIT 100`, req.params.id)
      .map(row => ({name: isAdminAccount(row.uid, row.username) ? 'Admin' : row.name, rating: row.rating, text: row.text})));
  });
  api.get('/timetable', (_req, res) => res.json(all('SELECT * FROM schedules ORDER BY day, starts_at')));
  api.get('/videos', (_req, res) => res.json(all(`SELECT v.id, v.title, v.description, v.video_id AS videoId,
    v.created_at AS createdAt, c.title AS courseTitle FROM videos v LEFT JOIN courses c ON c.id=v.course
    WHERE v.course=''
    ORDER BY v.created_at DESC`)));
  // <video> and download links cannot send an Authorization header, so they use a short-lived signed link.
  api.get('/videos/:id/file', (req, res) => {
    const { uid, expires, signature } = req.query;
    if (![uid, expires, signature].every(value => typeof value === 'string' && value)) fail(403, 'This video link is invalid.');
    const expected = Buffer.from(videoSignature(req.params.id, uid, expires));
    const given = Buffer.from(signature);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) fail(403, 'This video link is invalid.');
    if (!(Number(expires) > Date.now() / 1000)) fail(403, 'This video link has expired. Open the video again.');
    const video = one('SELECT * FROM chapter_videos WHERE id=?', req.params.id);
    if (!video) fail(404, 'Video not found.');
    const student = one('SELECT phone, disabled FROM users WHERE uid=?', uid);
    if (!student || student.disabled) fail(403, 'This account is disabled. Contact support to request reactivation.');
    if (course(video.course).archived && !admins.has(uid)) {
      fail(404, 'Course not found.');
    }
    if (!admins.has(uid) && !owns(uid, video.course)) {
      fail(403, 'Purchase this course to unlock it.');
    }
    if (req.query.download === '1') fail(403, 'Save this video inside the app instead.');
    res.sendFile(videoPath(video.file_id || video.id), { dotfiles: 'allow', headers: { 'Content-Type': video.type } });
  });
  const affairs = currentAffairs(api, { db, directory: join(videoDir, 'current-affairs'), text, processDocument,
    looksLikeVideo });
  registerPublicDeletionRoutes(api, accountDeletion, rateLimit({
    windowMs: 60 * 60_000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { error: 'Too many requests. Try again later.' },
  }));
  api.use(authLimit, login);
  registerSelfDeletion(api, accountDeletion, { enforceRecentLogin: !dummyLogin });
  registerDeviceSession(api, devices);
  affairs.routes();
  api.get('/videos/accessible', (req, res) => {
    res.json(all(`SELECT v.id, v.title, v.description, v.video_id AS videoId,
      v.created_at AS createdAt, c.title AS courseTitle FROM videos v LEFT JOIN courses c ON c.id=v.course
      WHERE v.course='' OR (?=1 AND c.id IS NOT NULL) OR (c.archived=0 AND EXISTS
        (SELECT 1 FROM orders o WHERE o.uid=? AND o.course=v.course AND o.payment_status='approved'
          AND o.payment IS NOT NULL AND TRIM(o.payment)!=''))
      ORDER BY v.created_at DESC`, Number(req.user.admin), req.user.uid));
  });
  api.get('/me', (req, res) => {
    const { uid, phone, admin } = req.user;
    const { name, first_name: firstName, last_name: lastName, email, username, mobile, exam_preference: examPreference } =
      one('SELECT name, first_name, last_name, email, username, mobile, exam_preference FROM users WHERE uid=?', uid);
    const cleanText = value => {
      const text = typeof value === 'string' ? value.trim() : '';
      return ['null', 'undefined'].includes(text.toLowerCase()) ? '' : text;
    };
    const cleanFirst = cleanText(firstName);
    const cleanLast = cleanText(lastName);
    const cleanName = cleanText(name) || [cleanFirst, cleanLast].filter(Boolean).join(' ');
    const rawEmail = cleanText(email);
    const cleanEmail = rawEmail.endsWith('@accounts.mission-selection.invalid') ? '' : rawEmail;
    const cleanUsername = cleanText(username);
    const cleanMobile = cleanText(mobile);
    const profile = { name: cleanName, firstName: cleanFirst || cleanName.split(/\s+/)[0] || '',
      lastName: cleanLast || cleanName.split(/\s+/).slice(1).join(' '), email: cleanEmail, mobile: cleanMobile };
    const missingFields = admin || !requireProfile ? [] : missingProfileFields(profile);
    res.json({ uid, name: cleanName, firstName: profile.firstName,
      lastName: profile.lastName,
      email: cleanEmail, username: cleanUsername, mobile: cleanMobile, phone: cleanMobile || cleanText(phone), admin, examPreference,
      profileComplete: missingFields.length === 0, missingFields,
      examPreferences: examPreference ? examPreference.split(',').map(item => item.trim()).filter(Boolean) : [],
      purchases: all(`SELECT o.course FROM orders o JOIN courses c ON c.id=o.course
        WHERE o.uid=? AND o.payment_status='approved' AND o.payment IS NOT NULL AND TRIM(o.payment)!='' AND c.archived=0`, uid).map(p => p.course) });
  });
  api.put('/me', async (req, res) => {
    const current = one('SELECT name, first_name, last_name, email, username, mobile, exam_preference FROM users WHERE uid=?', req.user.uid);
    const cleanText = value => {
      const text = typeof value === 'string' ? value.trim() : '';
      return ['null', 'undefined'].includes(text.toLowerCase()) ? '' : text;
    };
    const firstName = req.body?.firstName === undefined ? current.first_name :
      text(req.body.firstName, 'First name', 50);
    const lastName = req.body?.lastName === undefined ? current.last_name :
      text(req.body.lastName, 'Last name', 50);
    const name = `${firstName} ${lastName}`.trim() ||
      (req.body?.name === undefined ? current.name : text(req.body.name, 'Name', 100));
    const selectedExams = req.body?.examPreferences === undefined ?
      (current.exam_preference ? current.exam_preference.split(',').map(item => item.trim()).filter(Boolean) : []) :
      examPreferences(req.body.examPreferences);
    const examPreference = selectedExams.join(',');
    const email = cleanText(current.email);
    const username = cleanText(current.username);
    const mobile = req.body?.mobile === undefined ? cleanText(current.mobile) :
      (/^[6-9]\d{9}$/.test(String(req.body.mobile).replace(/\D/g, '')) ?
        String(req.body.mobile).replace(/\D/g, '') : fail(422, 'Enter a valid 10-digit mobile number.'));
    const initialEmail = req.body?.email !== undefined ? emailInput(req.body.email) : email;
    if (req.body?.email !== undefined) {
      const duplicate = one('SELECT uid FROM users WHERE lower(email)=? AND uid<>?', initialEmail, req.user.uid);
      if (duplicate) fail(409, 'This email address is already registered.');
    }
    const initialUsername = username || (req.body?.username === undefined ? '' :
      (/^[A-Za-z0-9][A-Za-z0-9._-]{2,29}$/.test(String(req.body.username).trim()) ?
        String(req.body.username).trim().toLowerCase() : fail(422, 'Enter a valid username.')));
    const initialMobile = mobile;
    if (requireProfile && !req.user.admin) {
      const missing = missingProfileFields({ name, firstName, lastName, mobile: initialMobile, email: initialEmail });
      if (missing.length) return res.status(422).json({ ...incompleteProfileBody(missing),
        error: 'First name, last name, mobile number and email are required.' });
    }
    run(`UPDATE users SET name=?, first_name=?, last_name=?, email=?, username=?, mobile=?, exam_preference=?,
      phone=CASE WHEN ?<>'' THEN '+91' || ? ELSE phone END WHERE uid=?`,
    name, firstName, lastName, initialEmail, initialUsername, initialMobile, examPreference,
    initialMobile, initialMobile, req.user.uid);
    // The welcome email goes out once, when the sign-up profile first becomes complete.
    const wasIncomplete = missingProfileFields({ name: current.name, firstName: current.first_name,
      lastName: current.last_name, mobile: current.mobile, email: current.email }).length > 0;
    if (mailer && !req.user.admin && wasIncomplete && initialEmail && !one('SELECT welcome_sent_at FROM users WHERE uid=?', req.user.uid)?.welcome_sent_at) {
      try {
        await mailer.send(initialEmail, welcomeEmail({ name: firstName || name, email: initialEmail, username: initialUsername }));
        run('UPDATE users SET welcome_sent_at=? WHERE uid=?', new Date().toISOString(), req.user.uid);
      } catch (error) {
        console.error('Welcome email failed:', error.code || error.message);
      }
    }
    res.json({name, firstName, lastName, email: cleanText(initialEmail), username: cleanText(initialUsername),
      mobile: initialMobile, examPreference, examPreferences: selectedExams});
  });
  api.get('/my-courses', (req, res) => res.json(all(`SELECT c.id, c.title, c.description, c.price,
    c.downloads_enabled AS downloadsEnabled, c.is_visible AS isVisible FROM courses c
    WHERE c.archived=0 AND EXISTS (SELECT 1 FROM orders o WHERE o.course=c.id AND o.uid=?
      AND o.payment_status='approved' AND o.payment IS NOT NULL AND TRIM(o.payment)!='') ORDER BY c.rowid DESC`,
  req.user.uid).map(item => ({...item, isVisible: Boolean(item.isVisible)}))));
  api.post('/me/disable', (req, res) => {
    run("UPDATE users SET disabled=1, device_id='', device_seen_at='', device_name='' WHERE uid=?", req.user.uid);
    res.sendStatus(204);
  });
  api.get('/referral', async (req, res) => {
    let referral = one('SELECT code, referred_by, credits FROM referrals WHERE uid=?', req.user.uid);
    if (!referral) {
      const code = `MS${createHash('sha256').update(req.user.uid).digest('hex').slice(0, 6).toUpperCase()}`;
      run('INSERT INTO referrals (uid, code) VALUES (?, ?)', req.user.uid, code);
      referral = one('SELECT code, referred_by, credits FROM referrals WHERE uid=?', req.user.uid);
    }
    res.json({ ...referral, rewardAmount: await currentReward(referralReward) });
  });
  api.post('/referral/apply', async (req, res) => {
    const mine = one('SELECT referred_by FROM referrals WHERE uid=?', req.user.uid);
    if (mine?.referred_by) fail(409, 'A referral code is already linked to your account.');
    const code = text(req.body?.code, 'Referral code', 20).toUpperCase();
    const referrer = one('SELECT uid FROM referrals WHERE code=? AND uid!=?', code, req.user.uid);
    if (!referrer) fail(422, 'Enter a valid referral code from another student.');
    const reward = await currentReward(referralReward);
    run('INSERT INTO referrals (uid, code, referred_by) VALUES (?, ?, ?) ON CONFLICT (uid) DO UPDATE SET referred_by=excluded.referred_by',
      req.user.uid, `MS${randomUUID().replaceAll('-', '').slice(0, 6).toUpperCase()}`, referrer.uid);
    run('UPDATE referrals SET credits=credits+? WHERE uid=?', reward, referrer.uid);
    res.sendStatus(204);
  });
  api.get('/courses/:id', (req, res) => {
    const { id, downloads_enabled: downloadsEnabled } = course(req.params.id);
    requirePurchase(req, id);
    res.json({
      downloadsEnabled: Boolean(downloadsEnabled),
      folders: all('SELECT id, name, parent_id AS parentId, kind FROM course_folders WHERE course=? ORDER BY rowid', id),
      tests: all(`SELECT t.id, t.title, t.folder_id AS folderId, t.live, t.starts_at AS startsAt, t.expires_at AS expiresAt,
        t.duration_minutes AS durationMinutes, t.question_paper_download AS questionPaperDownload, t.questions,
        (SELECT a.score FROM attempts a WHERE a.test=t.id AND a.uid=? ORDER BY a.created_at, a.rowid LIMIT 1) AS firstScore,
        (SELECT CASE WHEN a.max_marks>0 THEN a.max_marks ELSE a.total END FROM attempts a
          WHERE a.test=t.id AND a.uid=? ORDER BY a.created_at, a.rowid LIMIT 1) AS firstMaxMarks,
        EXISTS(SELECT 1 FROM attempts a WHERE a.test=t.id AND a.uid=?) AS completedAttempt
        FROM tests t WHERE t.course=? AND (t.is_visible=1 OR ?=1) ORDER BY t.rowid`,
        req.user.uid, req.user.uid, req.user.uid, id, Number(req.user.admin))
        .map(({firstScore, firstMaxMarks, questions, ...item}) => ({...item,
          questionCount: JSON.parse(questions).length,
          firstAttempt: firstScore === null ? null : {score: firstScore, maxMarks: firstMaxMarks}})),
      books: all('SELECT id, title, pages, subject, chapter, folder_id AS folderId FROM books WHERE course=? ORDER BY subject, chapter, rowid', id),
      videos: all('SELECT id, title, subject, chapter, type, size, folder_id AS folderId FROM chapter_videos WHERE course=? ORDER BY subject, chapter, rowid', id),
      messages: all(`SELECT uid, s.username, COALESCE(NULLIF(s.name, ''), 'Student') AS name, m.text
        FROM messages m JOIN users s USING (uid) WHERE m.course=? ORDER BY m.id DESC LIMIT 100`, id).reverse()
        .map(row => ({name: isAdminAccount(row.uid, row.username) ? 'Admin' : row.name, text: row.text})),
    });
  });
  api.post('/courses/:id/messages', (req, res) => {
    const { id } = course(req.params.id);
    requirePurchase(req, id);
    run('INSERT INTO messages (course, uid, text) VALUES (?, ?, ?)', id, req.user.uid, text(req.body?.text, 'Message', 1000));
    res.sendStatus(204);
  });
  api.put('/courses/:id/reviews', (req, res) => {
    const { id } = course(req.params.id);
    requirePurchase(req, id, false);
    const rating = req.body?.rating;
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) fail(422, 'Choose a rating from 1 to 5.');
    run(`INSERT INTO reviews (course, uid, rating, text) VALUES (?, ?, ?, ?)
      ON CONFLICT (course, uid) DO UPDATE SET rating=excluded.rating, text=excluded.text`,
    id, req.user.uid, rating, text(req.body?.text, 'Review', 1000));
    res.sendStatus(204);
  });
  api.post('/support', (req, res) => {
    run('INSERT INTO tickets (uid, text) VALUES (?, ?)', req.user.uid, text(req.body?.text, 'Support request', 2000));
    res.sendStatus(204);
  });
  api.get('/courses/:id/payment', (req, res) => {
    const { id, price } = courseForSale(req.params.id);
    const order = one(`SELECT id, amount, payment_status AS status,
      CASE WHEN transaction_ref='' AND payment_status='pending' THEN COALESCE(payment, '') ELSE transaction_ref END AS reference,
      payment_note AS note, review_note AS reviewNote, submitted_at AS submittedAt FROM orders
      WHERE uid=? AND course=?`, req.user.uid, id);
    const credits = one('SELECT credits FROM referrals WHERE uid=?', req.user.uid)?.credits || 0;
    const now = Date.now();
    const couponAvailable = coupons.list().some(coupon =>
      coupon.enabled && now >= Date.parse(coupon.startsAt) && now < Date.parse(coupon.endsAt) &&
      coupon.usedCount < coupon.maxUsers && !coupons.used(coupon.code, req.user.uid));
    res.json({ amount: price, credits, onlinePayment: Boolean(razorpay), couponAvailable, order });
  });
  api.post('/courses/:id/checkout', paymentLimit, (req, res) => {
    const course = courseForSale(req.params.id);
    if (owns(req.user.uid, course.id)) fail(409, 'You already own this course.');
    const code = req.body?.couponCode ? couponCode(req.body.couponCode) : '';
    const discount = code ? couponDiscount(coupons.get(code), coupons.used(code, req.user.uid), course.price) : 0;
    const credits = one('SELECT credits FROM referrals WHERE uid=?', req.user.uid)?.credits || 0;
    res.json({ ...checkoutAmounts(course.price, discount, credits, req.body?.useCredits), couponCode: code });
  });
  // Only purchases fully covered by a coupon or referral credits come here; every payment is made through Razorpay.
  api.post('/courses/:id/payment', paymentLimit, (req, res) => {
    const { id, price } = courseForSale(req.params.id);
    const { uid } = req.user;
    if (owns(uid, id)) fail(409, 'You already own this course.');
    const code = req.body?.couponCode ? couponCode(req.body.couponCode) : '';
    const submittedAt = new Date().toISOString();
    const existing = one('SELECT id, payment_status FROM orders WHERE uid=? AND course=?', uid, id);
    if (existing?.payment_status === 'pending') {
      return res.status(409).json({ error: 'A payment request is already waiting for admin review.' });
    }
    const orderId = existing?.id || randomUUID();
    let totals;
    transaction(() => {
      const referral = one('SELECT credits FROM referrals WHERE uid=?', uid);
      const discount = code ? couponDiscount(coupons.get(code), coupons.used(code, uid), price) : 0;
      totals = checkoutAmounts(price, discount, Number(referral?.credits || 0), req.body?.useCredits);
      const {amount: amountDue, creditsUsed} = totals;
      checkQuotedAmount(req.body?.expectedAmount, amountDue);
      if (amountDue > 0) fail(409, 'Pay online with Razorpay to purchase this course.');
      if (creditsUsed) run('UPDATE referrals SET credits=credits-? WHERE uid=? AND credits>=?', creditsUsed, uid, creditsUsed);
      if (code) coupons.reserve(code, uid, orderId);
      run(`INSERT INTO orders (id, uid, course, amount, original_amount, credits_used, coupon_code, discount_amount, payment_status,
        transaction_ref, payment_note, submitted_at, payment, reviewed_at, reviewed_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, '', ?, ?, ?, 'system')
        ON CONFLICT (uid, course) DO UPDATE SET amount=excluded.amount, original_amount=excluded.original_amount,
          credits_used=excluded.credits_used, coupon_code=excluded.coupon_code, discount_amount=excluded.discount_amount,
          payment=excluded.payment, payment_status='approved',
          transaction_ref=excluded.transaction_ref, payment_note='', submitted_at=excluded.submitted_at,
          review_note='', reviewed_at=excluded.reviewed_at, reviewed_by='system'`,
      orderId, uid, id, 0, price, creditsUsed, code, discount, code ? 'COUPON' : 'CREDITS', submittedAt,
      `free:${orderId}`, submittedAt);
    });
    res.status(201).json({id: orderId, ...totals, couponCode: code, status: 'approved',
      reference: code ? 'COUPON' : 'CREDITS', submittedAt});
  });
  api.post('/create-order', paymentLimit, async (req, res) => {
    const gateway = requireRazorpay(razorpay);
    if (typeof req.body?.courseId !== 'string') fail(422, 'Choose a course to purchase.');
    const course = courseForSale(req.body.courseId);
    const { uid } = req.user;
    if (owns(uid, course.id)) fail(409, 'You already own this course.');
    if (one("SELECT 1 FROM orders WHERE uid=? AND course=? AND payment_status='pending'", uid, course.id)) {
      fail(409, 'A payment request is already waiting for admin review.');
    }
    // An earlier checkout may have been paid without the app hearing back; unlock it instead of charging twice.
    if ((await recoverRazorpayPayments(gateway, uid, {courseId: course.id})).courses) {
      fail(409, 'You already own this course.');
    }
    const code = req.body?.couponCode ? couponCode(req.body.couponCode) : '';
    const discount = code ? couponDiscount(coupons.get(code), coupons.used(code, uid), course.price) : 0;
    const credits = one('SELECT credits FROM referrals WHERE uid=?', uid)?.credits || 0;
    const totals = checkoutAmounts(course.price, discount, credits, req.body?.useCredits);
    checkQuotedAmount(req.body?.expectedAmount, totals.amount);
    requireOrderAmount(totals.amount);
    const order = await gateway.createOrder({ amount: totals.amount, notes: { uid, course: course.id } });
    run(`INSERT INTO razorpay_orders (id, uid, course, amount, original_amount, credits_used, coupon_code, discount_amount, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, order.id, uid, course.id, totals.amount, course.price, totals.creditsUsed,
    code, totals.discountAmount, new Date().toISOString());
    res.status(201).json({ order_id: order.id, amount: order.amount, currency: order.currency,
      key_id: gateway.keyId, description: course.title });
  });
  api.post('/cancel-payment', paymentLimit, (req, res) => {
    const orderId = req.body?.orderId;
    if (typeof orderId !== 'string' || !orderId) fail(400, 'Payment order is missing.');
    for (const [table, status] of [
      ['razorpay_orders', 'cancelled'],
      ['razorpay_ebook_orders', 'cancelled'],
    ]) {
      const pending = one(`SELECT id FROM ${table} WHERE id=? AND uid=?`, orderId, req.user.uid);
      if (pending) {
        run(`UPDATE ${table} SET status=? WHERE id=? AND uid=? AND status='created'`,
          status, orderId, req.user.uid);
        break;
      }
    }
    res.json({success: true, status: 'cancelled'});
  });
  function approveCourseRazorpayPayment(uid, pending, paymentId) {
    if (pending.coupon_code) {
      couponDiscount(coupons.get(pending.coupon_code), coupons.used(pending.coupon_code, uid), pending.original_amount);
    }
    transaction(() => {
      const now = new Date().toISOString();
      if (!owns(uid, pending.course)) {
        const existing = one('SELECT id FROM orders WHERE uid=? AND course=?', uid, pending.course);
        const orderId = existing?.id || randomUUID();
        if (pending.credits_used) run('UPDATE referrals SET credits=MAX(credits-?, 0) WHERE uid=?', pending.credits_used, uid);
        if (pending.coupon_code && !coupons.used(pending.coupon_code, uid)) coupons.reserve(pending.coupon_code, uid, orderId);
        run(`INSERT INTO orders (id, uid, course, amount, original_amount, credits_used, coupon_code, discount_amount,
          payment_status, transaction_ref, payment_note, submitted_at, payment, reviewed_at, reviewed_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, 'Razorpay', ?, ?, ?, 'razorpay')
          ON CONFLICT (uid, course) DO UPDATE SET amount=excluded.amount, original_amount=excluded.original_amount,
            credits_used=excluded.credits_used, coupon_code=excluded.coupon_code, discount_amount=excluded.discount_amount,
            payment=excluded.payment, payment_status='approved', transaction_ref=excluded.transaction_ref,
            payment_note=excluded.payment_note, submitted_at=excluded.submitted_at, review_note='',
            reviewed_at=excluded.reviewed_at, reviewed_by='razorpay'`,
        orderId, uid, pending.course, pending.amount, pending.original_amount, pending.credits_used, pending.coupon_code,
        pending.discount_amount, paymentId, now, `razorpay:${paymentId}`, now);
      }
      run("UPDATE razorpay_orders SET status='paid', payment_id=? WHERE id=?", paymentId, pending.id);
    });
  }
  function approveEbookRazorpayPayment(uid, pending, paymentId) {
    transaction(() => {
      const existing = one('SELECT id, payment_status FROM ebook_orders WHERE uid=? AND ebook=?', uid, pending.ebook);
      if (pending.coupon_code) {
        couponDiscount(coupons.get(pending.coupon_code), coupons.used(pending.coupon_code, uid),
          pending.original_amount);
        coupons.reserve(pending.coupon_code, uid, existing?.id || randomUUID());
      }
      const now = new Date().toISOString();
      if (existing?.payment_status !== 'approved') {
        run(`INSERT INTO ebook_orders (id, uid, ebook, amount, transaction_ref, payment_note, payment, payment_status,
          submitted_at, reviewed_at, reviewed_by) VALUES (?, ?, ?, ?, ?, 'Razorpay', ?, 'approved', ?, ?, 'razorpay')
          ON CONFLICT(uid, ebook) DO UPDATE SET amount=excluded.amount, transaction_ref=excluded.transaction_ref,
          payment_note='Razorpay', payment=excluded.payment, payment_status='approved', review_note='',
          submitted_at=excluded.submitted_at, reviewed_at=excluded.reviewed_at, reviewed_by='razorpay'`,
        existing?.id || randomUUID(), uid, pending.ebook, pending.amount, paymentId,
        `razorpay:${paymentId}`, now, now);
      }
      run("UPDATE razorpay_ebook_orders SET status='paid', payment_id=? WHERE id=?", paymentId, pending.id);
    });
  }
  // Reconciles orders whose money was captured by Razorpay but whose in-app confirmation never arrived.
  async function recoverRazorpayPayments(gateway, uid, {courseId = '', ebookId = ''} = {}) {
    const courseRows = ebookId ? [] :
      all(`SELECT * FROM razorpay_orders WHERE uid=?${courseId ? ' AND course=?' : ''}`,
        ...courseId ? [uid, courseId] : [uid]);
    const ebookRows = courseId ? [] :
      all(`SELECT * FROM razorpay_ebook_orders WHERE uid=?${ebookId ? ' AND ebook=?' : ''}`,
        ...ebookId ? [uid, ebookId] : [uid]);
    const candidates = recoverablePayments([
      ...courseRows.map(row => ({...row, kind: 'course'})),
      ...ebookRows.map(row => ({...row, kind: 'ebook'})),
    ]);
    const recovered = {courses: 0, ebooks: 0};
    for (const pending of candidates) {
      const payment = await gateway.capturedPayment(pending.id);
      if (!payment) continue;
      try {
        if (pending.kind === 'course') {
          approveCourseRazorpayPayment(uid, pending, payment.id);
          recovered.courses++;
        } else {
          approveEbookRazorpayPayment(uid, pending, payment.id);
          recovered.ebooks++;
        }
      } catch (error) {
        console.error('Payment recovery failed:', pending.id, error.message);
      }
    }
    return recovered;
  }
  api.post('/recover-payments', recoveryLimit, async (req, res) => {
    const gateway = requireRazorpay(razorpay);
    const recovered = await recoverRazorpayPayments(gateway, req.user.uid);
    res.json({recovered: recovered.courses + recovered.ebooks, ...recovered});
  });
  api.post('/verify-payment', paymentLimit, (req, res) => {
    const gateway = requireRazorpay(razorpay);
    const fields = razorpayCheckoutFields(req.body);
    requireValidSignature(gateway, fields);
    const { uid } = req.user;
    const pending = one('SELECT * FROM razorpay_orders WHERE id=? AND uid=?', fields.orderId, uid);
    if (!pending) fail(404, 'Payment order not found.');
    if (pending.status === 'paid') {
      if (pending.payment_id !== fields.paymentId) fail(409, 'This order was already paid with a different payment.');
      return res.json({ success: true, status: 'approved' });
    }
    approveCourseRazorpayPayment(uid, pending, fields.paymentId);
    res.json({ success: true, status: 'approved' });
  });
  api.get('/ebooks/:id/payment', (req, res) => {
    const book = one('SELECT id, title, price FROM ebooks WHERE id=? AND archived=0', req.params.id);
    if (!book) fail(404, 'E-book not found.');
    const amount = Number.isSafeInteger(book.price) && book.price >= 0 ? book.price : 0;
    const order = one(`SELECT id, amount, payment_status AS status, transaction_ref AS reference,
      payment_note AS note, review_note AS reviewNote, submitted_at AS submittedAt
      FROM ebook_orders WHERE uid=? AND ebook=?`, req.user.uid, book.id);
    const now = Date.now();
    const couponAvailable = coupons.list().some(coupon =>
      coupon.enabled && now >= Date.parse(coupon.startsAt) && now < Date.parse(coupon.endsAt) &&
      coupon.usedCount < coupon.maxUsers && !coupons.used(coupon.code, req.user.uid));
    res.json({ amount, onlinePayment: Boolean(razorpay), couponAvailable,
      order: order ? {
        id: String(order.id || ''),
        amount: Number.isSafeInteger(order.amount) ? order.amount : amount,
        status: ['approved', 'pending', 'rejected', 'cancelled'].includes(order.status) ? order.status : null,
        reference: typeof order.reference === 'string' ? order.reference : '',
        reviewNote: typeof order.reviewNote === 'string' ? order.reviewNote : '',
      } : { id: '', amount, status: 'none', reference: '', reviewNote: '' } });
  });
  api.post('/ebooks/:id/checkout', paymentLimit, (req, res) => {
    const book = one('SELECT id, title, price FROM ebooks WHERE id=? AND archived=0', req.params.id);
    if (!book) fail(404, 'E-book not found.');
    const code = req.body?.couponCode ? couponCode(req.body.couponCode) : '';
    const discount = code ? couponDiscount(coupons.get(code), coupons.used(code, req.user.uid), book.price) : 0;
    const totals = checkoutAmounts(book.price, discount, 0, false);
    res.json({...totals, couponCode: code});
  });
  api.post('/ebooks/:id/razorpay-order', paymentLimit, async (req, res) => {
    const gateway = requireRazorpay(razorpay);
    const book = one('SELECT id, title, price FROM ebooks WHERE id=? AND archived=0', req.params.id);
    if (!book) fail(404, 'E-book not found.');
    const existing = one('SELECT payment_status FROM ebook_orders WHERE uid=? AND ebook=?', req.user.uid, book.id);
    if (existing?.payment_status === 'approved') fail(409, 'You already own this e-book.');
    if (existing?.payment_status === 'pending') fail(409, 'A payment request is already waiting for admin review.');
    // An earlier checkout may have been paid without the app hearing back; unlock it instead of charging twice.
    if ((await recoverRazorpayPayments(gateway, req.user.uid, {ebookId: book.id})).ebooks) {
      fail(409, 'You already own this e-book.');
    }
    const code = req.body?.couponCode ? couponCode(req.body.couponCode) : '';
    const discount = code ? couponDiscount(coupons.get(code), coupons.used(code, req.user.uid), book.price) : 0;
    const totals = checkoutAmounts(book.price, discount, 0, false);
    checkQuotedAmount(req.body?.expectedAmount, totals.amount);
    requireOrderAmount(totals.amount);
    const order = await gateway.createOrder({amount: totals.amount, notes: {uid: req.user.uid, ebook: book.id}});
    transaction(() => {
      const current = one('SELECT price FROM ebooks WHERE id=? AND archived=0', book.id);
      if (!current) fail(404, 'E-book not found.');
      checkQuotedAmount(totals.amount, totals.amount);
      const latest = one('SELECT payment_status FROM ebook_orders WHERE uid=? AND ebook=?', req.user.uid, book.id);
      if (latest?.payment_status === 'approved') fail(409, 'You already own this e-book.');
      if (latest?.payment_status === 'pending') fail(409, 'A payment request is already waiting for admin review.');
      run('INSERT INTO razorpay_ebook_orders (id, uid, ebook, amount, original_amount, coupon_code, discount_amount, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        order.id, req.user.uid, book.id, totals.amount, book.price, code, totals.discountAmount, new Date().toISOString());
    });
    res.status(201).json({order_id: order.id, amount: order.amount, currency: order.currency,
      key_id: gateway.keyId, description: book.title});
  });
  api.post('/ebooks/razorpay-verify', paymentLimit, (req, res) => {
    const gateway = requireRazorpay(razorpay);
    const fields = razorpayCheckoutFields(req.body);
    requireValidSignature(gateway, fields);
    const pending = one('SELECT * FROM razorpay_ebook_orders WHERE id=? AND uid=?', fields.orderId, req.user.uid);
    if (!pending) fail(404, 'Payment order not found.');
    if (pending.status === 'paid') {
      if (pending.payment_id !== fields.paymentId) fail(409, 'This order was already paid with a different payment.');
    } else {
      approveEbookRazorpayPayment(req.user.uid, pending, fields.paymentId);
    }
    res.json({success: true, status: 'approved'});
  });
  // E-books are paid only through Razorpay; manual UPI proof is no longer accepted.
  api.post('/ebooks/:id/payment', (_req, res) => {
    res.status(410).json({ error: 'E-books are purchased online with Razorpay.' });
  });
  api.get('/ebook-orders', (req, res) => res.json(all(
    `SELECT id, ebook, amount, payment_status AS status, review_note AS reviewNote,
      submitted_at AS submittedAt FROM ebook_orders WHERE uid=? ORDER BY submitted_at DESC`, req.user.uid)));
  function ownedEbook(req, id) {
    const book = one('SELECT * FROM ebooks WHERE id=?', id);
    if (!book || (book.archived && !req.user.admin)) fail(404, 'E-book not found.');
    if (!req.user.admin && !one("SELECT 1 FROM ebook_orders WHERE uid=? AND ebook=? AND payment_status='approved' AND payment<>''",
      req.user.uid, id)) fail(403, 'Purchase and wait for approval to unlock this e-book.');
    return book;
  }
  api.get('/ebooks/:id/pages/:page', async (req, res) => {
    const book = ownedEbook(req, req.params.id);
    const page = Number(req.params.page);
    if (!Number.isInteger(page) || page < 1 || page > book.pages) fail(404, 'Page not found.');
    res.type('png').send(await processDocument(() => renderPage(Buffer.from(book.pdf), page, req.user.phone)));
  });
  api.get('/ebooks/:id/download', async (req, res) => {
    const book = ownedEbook(req, req.params.id);
    const source = Buffer.from(book.pdf);
    const version = createHash('sha256').update(source).digest('hex');
    const key = JSON.stringify([book.id, version, req.user.uid, req.user.phone]);
    const pdf = await ebookDownloads(key, () =>
      makeProtectedPdf(source, book.pages, req.user.phone, renderPage, true, processDocument,
        createProtectedPageRenderer));
    const filename = `${book.title.replace(/[^a-z0-9 ._-]+/gi, '_') || 'E-book'}.pdf`;
    res.type('pdf').attachment(filename).send(pdf);
  });

  function freeMaterial(id) {
    const item = one('SELECT * FROM free_materials WHERE id=?', id);
    if (!item) fail(404, 'Free study material not found.');
    return item;
  }
  const freeMaterialView = item => ({
    id: item.id, title: item.title, pages: item.pages, downloadsEnabled: Boolean(item.downloads_enabled),
    folderId: item.folder_id ?? null, createdAt: item.created_at, updatedAt: item.updated_at,
  });
  const freeFolders = () => all(`SELECT id, name, parent_id AS parentId, kind,
    created_at AS createdAt, updated_at AS updatedAt FROM course_folders WHERE scope='free-materials' ORDER BY rowid`);
  const freeItems = () => all(`SELECT id, title, pages, downloads_enabled, folder_id, created_at, updated_at
    FROM free_materials ORDER BY created_at DESC`).map(freeMaterialView);
  const freeFoldersApi = freeMaterialFolders(api, {
    read: () => ({folders: freeFolders(), items: freeItems()}),
    mutate: operation => transaction(() => operation({
      folders: freeFolders(), items: freeItems(),
      createFolder: folder => run(`INSERT INTO course_folders
        (id, course, scope, kind, name, parent_id, created_at, updated_at) VALUES (?, NULL, 'free-materials', ?, ?, ?, ?, ?)`,
      folder.id, folder.kind, folder.name, folder.parentId, folder.createdAt, folder.updatedAt),
      updateFolder: folder => run('UPDATE course_folders SET name=?, parent_id=?, updated_at=? WHERE id=?',
        folder.name, folder.parentId, folder.updatedAt, folder.id),
      deleteFolder: id => run("DELETE FROM course_folders WHERE id=? AND scope='free-materials'", id),
      deleteMaterial: id => run('DELETE FROM free_materials WHERE id=?', id),
    })),
    cleanup: async () => '',
  });
  freeFoldersApi.publicRoutes();
  api.get('/free-materials', (_req, res) => {
    res.json(freeItems());
  });
  api.get('/free-materials/:id', (req, res) => res.json(freeMaterialView(freeMaterial(req.params.id))));
  api.get('/free-materials/:id/pages/:page', async (req, res) => {
    const item = freeMaterial(req.params.id);
    const page = Number(req.params.page);
    if (!Number.isSafeInteger(page) || page < 1 || page > item.pages) fail(404, 'Page not found.');
    const png = await processDocument(() => item.downloads_enabled ?
      renderUnmarkedPage(Buffer.from(item.pdf), page) : renderPage(Buffer.from(item.pdf), page, req.user.phone));
    res.type('png').send(png);
  });
  api.get('/free-materials/:id/download', (req, res) => {
    const item = freeMaterial(req.params.id);
    if (!item.downloads_enabled) fail(403, 'Downloading this material is disabled.');
    res.type('pdf').attachment(`${item.title.replace(/[^a-z0-9 ._-]+/gi, '_')}.pdf`).send(Buffer.from(item.pdf));
  });

  function test(id) {
    const row = one('SELECT * FROM tests WHERE id=?', id);
    if (!row) fail(404, 'Test not found.');
    return row;
  }
  function testInput(body) {
    const {title, questions, live, startsAt, expiresAt, durationMinutes, questionPaperDownload = false,
      attemptsLimit = 2, marksPerQuestion = 1, negativeMark = 0} = body;
    const duration = durationMinutes === undefined ? 90 : durationMinutes;
    if (!Number.isInteger(duration) || duration < 10 || duration > 300) {
      fail(422, 'A test needs a duration from 10–300 minutes.');
    }
    const scheduled = live ? istIso(startsAt, 'Live start time') : '';
    const expires = live ? istIso(expiresAt, 'Live expiry time') : '';
    if (live && (Date.parse(expires) <= Date.parse(scheduled) ||
        !Number.isInteger(attemptsLimit) || attemptsLimit < 1 || attemptsLimit > 10)) {
      fail(422, 'Live expiry must be after the start time, with 1–10 attempts allowed.');
    }
    if (!Number.isFinite(marksPerQuestion) || marksPerQuestion <= 0 || marksPerQuestion > 10 ||
        !Number.isFinite(negativeMark) || negativeMark < 0 || negativeMark > marksPerQuestion) {
      fail(422, 'Enter valid marks per question and negative marking.');
    }
    const parsedQuestions = validateQuestions(questions);
    if (typeof questionPaperDownload !== 'boolean') fail(422, 'Choose a valid question paper download option.');
    return {
      title: text(title, 'Title', 120),
      questions: parsedQuestions,
      live: Boolean(live),
      startsAt: scheduled,
      expiresAt: expires,
      durationMinutes: duration,
      attemptsLimit: live ? attemptsLimit : 0,
      marksPerQuestion,
      negativeMark,
      sections: [...new Set(parsedQuestions.map(question => question.section || 'General'))],
      questionPaperDownload,
      isVisible: visibilityInput(body.isVisible),
    };
  }
  function insertTest(id, courseId, values, folderId = null, resourceId = null) {
    run(`INSERT INTO tests (id, course, title, questions, created_at, live, starts_at, duration_minutes,
      expires_at, attempts_limit, marks_per_question, negative_mark, sections, question_paper_download,
      folder_id, resource_id, is_visible) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, courseId, values.title, JSON.stringify(values.questions), new Date().toISOString(),
    values.live ? 1 : 0, values.startsAt, values.durationMinutes, values.expiresAt, values.attemptsLimit,
    values.marksPerQuestion, values.negativeMark, JSON.stringify(values.sections),
    values.questionPaperDownload ? 1 : 0, folderId, resourceId, Number(values.isVisible));
  }
  function requireTestAccess(req, row, existing = '') {
    if (!row.is_visible && !req.user.admin) {
      const active = existing && one('SELECT 1 FROM exam_sessions WHERE uid=? AND test=? AND active=1', req.user.uid, row.id);
      const completed = existing === 'history' && one('SELECT 1 FROM attempts WHERE uid=? AND test=?', req.user.uid, row.id);
      if (!active && !completed) fail(404, 'Test not found.');
    }
    if (row.course === FREE_TEST_COURSE_ID) {
      if (!row.published && !req.user.admin) fail(404, 'Test not found.');
      return;
    }
    if (isPublicResourceTest(row.course, row.resource_id)) {
      if (!one("SELECT 1 FROM resources WHERE id=? AND kind='current-affairs'", row.resource_id)) {
        fail(404, 'Current Affairs resource not found.');
      }
      return;
    }
    requirePurchase(req, row.course);
  }
  api.get('/free-tests', (req, res) => {
    res.json(all(`SELECT t.id, t.title, t.questions, t.duration_minutes AS durationMinutes,
      t.marks_per_question AS marksPerQuestion, t.live, t.attempts_limit AS attemptsLimit,
      t.starts_at AS startsAt, t.expires_at AS expiresAt,
      (SELECT COUNT(*) FROM attempts a WHERE a.test=t.id AND a.uid=?) AS attempts,
      (SELECT a.score FROM attempts a WHERE a.test=t.id AND a.uid=? ORDER BY a.created_at, a.rowid LIMIT 1) AS firstScore,
      (SELECT CASE WHEN a.max_marks>0 THEN a.max_marks ELSE a.total END FROM attempts a
        WHERE a.test=t.id AND a.uid=? ORDER BY a.created_at, a.rowid LIMIT 1) AS firstMaxMarks
      FROM tests t WHERE t.course=? AND t.published=1 AND t.is_visible=1 ORDER BY t.created_at DESC`,
      req.user.uid, req.user.uid, req.user.uid, FREE_TEST_COURSE_ID)
      .map(({questions, firstScore, firstMaxMarks, ...item}) => ({...item, live: Boolean(item.live),
        questionCount: JSON.parse(questions).length,
        firstAttempt: firstScore === null ? null : {score: firstScore, maxMarks: firstMaxMarks}})));
  });
  api.get('/tests/:id', (req, res) => {
    const row = test(req.params.id);
    requireTestAccess(req, row, 'active');
    const attempts = one('SELECT COUNT(*) AS count FROM attempts WHERE uid=? AND test=?', req.user.uid, row.id)?.count || 0;
    const now = Date.now();
    const starts = Date.parse(row.starts_at);
    const expires = Date.parse(row.expires_at);
    if (row.live && Number.isFinite(starts) && now < starts) {
      const timeZone = row.course !== CURRENT_AFFAIRS_COURSE_ID ? {timeZone: 'Asia/Kolkata'} : undefined;
      fail(423, `This live test opens on ${new Date(starts).toLocaleString('en-IN', timeZone)}.`);
    }
    const limited = row.live && (!Number.isFinite(expires) || now <= expires);
    const attemptsLimit = row.live ? (row.attempts_limit || 2) : Infinity;
    if (limited && attempts >= attemptsLimit) fail(409,
      `You have used ${attemptsLimit} attempts. Unlimited attempts open after the live window ends.`);
    const sections = [...new Set(JSON.parse(row.questions).map(question => question.section || 'General'))];
    res.json({
      title: row.title, live: Boolean(row.live), startsAt: row.starts_at, expiresAt: row.expires_at,
      resourceId: row.resource_id || null,
      durationMinutes: row.duration_minutes || 90, attempts, attemptsLimit: row.live ? (row.attempts_limit || 2) : 0,
      limited: Boolean(limited), marksPerQuestion: row.marks_per_question || 1, negativeMark: row.negative_mark || 0, sections,
      questionPaperDownload: Boolean(row.question_paper_download), completedAttempt: attempts > 0,
      questions: JSON.parse(row.questions).map(({ prompt, options, section, questionNumber }) => ({
        prompt, options, section: section || 'General',
        ...(questionNumber === undefined ? {} : {questionNumber}),
      })),
    });
  });
  api.post('/tests/:id/start', (req, res) => {
    const row = test(req.params.id);
    requireTestAccess(req, row, 'active');
    const attempts = one('SELECT COUNT(*) AS count FROM attempts WHERE uid=? AND test=?', req.user.uid, row.id)?.count || 0;
    const nowMs = Date.now();
    const starts = Date.parse(row.starts_at);
    const expires = Date.parse(row.expires_at);
    if (row.live && Number.isFinite(starts) && nowMs < starts) fail(423, 'This live test has not opened yet.');
    const limited = row.live && (!Number.isFinite(expires) || nowMs <= expires);
    const attemptsLimit = row.live ? (row.attempts_limit || 2) : Infinity;
    if (limited && attempts >= attemptsLimit) fail(409,
      `You have used ${attemptsLimit} attempts. Unlimited attempts open after the live window ends.`);
    const now = new Date().toISOString();
    const active = one('SELECT id, started_at FROM exam_sessions WHERE uid=? AND test=? AND active=1',
      req.user.uid, row.id);
    if (active) {
      const saved = one('SELECT answers, marked FROM exam_sessions WHERE id=?', active.id);
      return res.json({id: active.id, startedAt: active.started_at,
        answers: JSON.parse(saved.answers || '[]'), marked: JSON.parse(saved.marked || '[]')});
    }
    const id = randomUUID();
    run('INSERT INTO exam_sessions (id, uid, test, started_at) VALUES (?, ?, ?, ?)', id, req.user.uid, row.id, now);
    res.status(201).json({ id, startedAt: now });
  });
  api.put('/tests/:id/progress', (req, res) => {
    const row = test(req.params.id);
    requireTestAccess(req, row, 'active');
    const session = one('SELECT id, started_at FROM exam_sessions WHERE uid=? AND test=? AND active=1', req.user.uid, row.id);
    if (!session) fail(409, 'Start the test before saving progress.');
    if (Date.now() >= Date.parse(session.started_at) + (row.duration_minutes || 90) * 60_000) {
      fail(409, 'The test time has expired.');
    }
    run('UPDATE exam_sessions SET answers=?, marked=? WHERE id=?', JSON.stringify(req.body?.answers || []),
      JSON.stringify(req.body?.marked || []), session.id);
    res.sendStatus(204);
  });
  api.post('/tests/:id/submit', (req, res) => {
    const row = test(req.params.id);
    requireTestAccess(req, row, 'active');
    const questions = JSON.parse(row.questions);
    const { answers } = req.body ?? {};
    if (!Array.isArray(answers) || answers.length !== questions.length ||
        answers.some((v, i) => v !== null && (!Number.isInteger(v) || v < 0 || v >= questions[i].options.length))) {
      fail(422, 'Provide one valid answer or null per question.');
    }
    const session = one('SELECT * FROM exam_sessions WHERE uid=? AND test=? AND active=1', req.user.uid, row.id);
    if (!session) fail(409, 'Start the test before submitting.');
    const maxSeconds = (row.duration_minutes || 90) * 60;
    const elapsed = Math.max(0, Math.floor((Date.now() - Date.parse(session.started_at)) / 1000));
    const timedOut = elapsed >= maxSeconds;
    const submittedAnswers = timedOut ? JSON.parse(session.answers || '[]') : answers;
    const finalAnswers = Array.isArray(submittedAnswers) && submittedAnswers.length === questions.length ?
      submittedAnswers : questions.map(() => null);
    const marks = row.marks_per_question || 1;
    const penalty = row.negative_mark || 0;
    const correct = questions.filter((q, i) => finalAnswers[i] === q.answer).length;
    const wrong = questions.filter((q, i) => finalAnswers[i] !== null && finalAnswers[i] !== q.answer).length;
    const score = Math.max(0, correct * marks - wrong * penalty);
    const total = questions.length * marks;
    const sectionScores = Object.values(questions.reduce((groups, question, index) => {
      const name = question.section || 'General';
      const current = groups[name] ||= {section: name, correct: 0, wrong: 0, unanswered: 0, score: 0, total: 0};
      current.total += marks;
      if (finalAnswers[index] === null) current.unanswered++;
      else if (finalAnswers[index] === question.answer) { current.correct++; current.score += marks; }
      else { current.wrong++; current.score -= penalty; }
      current.score = Math.max(0, current.score);
      return groups;
    }, {}));
    const result = { score, total, correct, wrong, unanswered: questions.length - correct - wrong,
      maxMarks: total, negative: penalty, elapsedSeconds: Math.min(elapsed, maxSeconds),
      sectionScores, timedOut, questionPaperDownload: Boolean(row.question_paper_download),
      correctAnswers: questions.map(question => question.answer) };
    const attemptId = randomUUID();
    run('INSERT INTO attempts (id, uid, course, test, title, score, total, created_at, answers, max_marks, negative, elapsed_seconds, section_scores, review_questions) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      attemptId, req.user.uid, row.course, row.id, row.title, score, questions.length, new Date().toISOString(),
      JSON.stringify(finalAnswers), total, wrong * penalty, Math.min(elapsed, maxSeconds), JSON.stringify(sectionScores), JSON.stringify(questions));
    run('UPDATE exam_sessions SET active=0 WHERE id=?', session.id);
    res.json({...result, attemptId});
  });
  api.get('/attempts/:id/result.pdf', async (req, res) => {
    const attempt = one(`SELECT a.*, t.title AS testTitle, t.questions AS currentQuestions, t.duration_minutes,
      COALESCE(r.title, c.title) AS courseTitle
      FROM attempts a JOIN tests t ON t.id=a.test JOIN courses c ON c.id=a.course
      LEFT JOIN resources r ON r.id=t.resource_id
      WHERE a.id=? AND a.uid=?`, req.params.id, req.user.uid);
    if (!attempt) fail(404, 'Test result not found.');
    requireTestAccess(req, test(attempt.test), 'history');
    const answers = JSON.parse(attempt.answers || '[]');
    const questions = JSON.parse(attempt.review_questions || attempt.currentQuestions);
    attempt.sectionScores = JSON.parse(attempt.section_scores || '[]');
    if (attempt.sectionScores.length) {
      for (const key of ['correct', 'wrong', 'unanswered']) {
        attempt[key] = attempt.sectionScores.reduce((sum, section) => sum + section[key], 0);
      }
    } else {
      attempt.correct = questions.filter((question, index) => answers[index] === question.answer).length;
      attempt.wrong = questions.filter((question, index) => Number.isInteger(answers[index]) && answers[index] !== question.answer).length;
      attempt.unanswered = questions.length - attempt.correct - attempt.wrong;
    }
    const student = one('SELECT name, phone, mobile FROM users WHERE uid=?', req.user.uid);
    const selectedTest = test(attempt.test);
    const rank = rankFirstAttempts(all(`SELECT id, uid, score, elapsed_seconds AS elapsedSeconds,
      created_at AS createdAt, rowid AS sequence FROM attempts WHERE test=?`, attempt.test)
      .filter(item => !selectedTest.live || Date.parse(item.createdAt) <= Date.parse(selectedTest.expires_at)))
      .find(row => row.uid === req.user.uid)?.rank;
    const pdf = await processDocument(() => buildResultPdf({student, attempt: {...attempt, createdAt: attempt.created_at},
      test: {title: attempt.testTitle}, course: {title: attempt.courseTitle}, rank,
      questions, answers, legacyQuestions: !attempt.review_questions}));
    await sendPdfDownload(req, res, pdf, `${attempt.testTitle}-result.pdf`,
      {pageCount, renderPage: renderUnmarkedPage, processDocument});
  });
  api.get('/courses/:id/receipt.pdf', async (req, res) => {
    const order = one(`SELECT * FROM orders WHERE uid=? AND course=? AND payment_status='approved' AND payment IS NOT NULL AND TRIM(payment)!=''`, req.user.uid, req.params.id);
    if (!order) fail(404, 'Approved purchase receipt not found.');
    const selectedCourse = course(req.params.id);
    const student = one('SELECT name, phone FROM users WHERE uid=?', req.user.uid);
    const pdf = await buildReceiptPdf({student, order, course: selectedCourse});
    await sendPdfDownload(req, res, pdf, `${selectedCourse.title}-receipt.pdf`,
      {pageCount, renderPage: renderUnmarkedPage, processDocument});
  });
  api.get('/receipts', (req, res) => {
    res.json(all(`SELECT o.id, o.course, c.title AS title, o.amount, o.transaction_ref AS reference,
      o.reviewed_at AS reviewedAt, o.submitted_at AS submittedAt
      FROM orders o JOIN courses c ON c.id=o.course
      WHERE o.uid=? AND o.payment_status='approved' AND o.payment IS NOT NULL AND TRIM(o.payment)!=''
      ORDER BY COALESCE(NULLIF(o.reviewed_at,''), o.submitted_at) DESC`, req.user.uid));
  });
  api.get('/tests/:id/question-paper.pdf', async (req, res) => {
    const row = test(req.params.id);
    requireTestAccess(req, row, 'history');
    if (!row.question_paper_download) fail(403, 'Question paper download is disabled by the admin.');
    if (!one('SELECT 1 FROM attempts WHERE uid=? AND test=?', req.user.uid, row.id)) {
      fail(403, 'Complete your first test attempt before downloading the question paper.');
    }
    const pdf = await processDocument(() => buildQuestionPaperPdf({...row, questions: JSON.parse(row.questions)}, req.user.phone));
    await sendPdfDownload(req, res, pdf, `${row.title.replace(/[^a-z0-9 ._-]+/gi, '_')}-question-paper.pdf`,
      {pageCount, renderPage: renderUnmarkedPage, processDocument});
  });
  api.get('/tests/:id/leaderboard', (req, res) => {
    const row = test(req.params.id);
    requireTestAccess(req, row, 'history');
    if (!row.live) fail(404, 'Leaderboard is available for live tests only.');
    const expires = Date.parse(row.expires_at);
    if (!Number.isFinite(expires) || Date.now() < expires) {
      fail(423, 'The leaderboard will unlock when the live test window ends.');
    }
    const attempts = all(`SELECT a.id, a.uid, a.score, a.max_marks AS maxMarks, a.elapsed_seconds AS elapsedSeconds,
      a.created_at AS createdAt, a.rowid AS sequence, COALESCE(NULLIF(s.name, ''), 'Student') AS name
      FROM attempts a JOIN users s ON s.uid=a.uid WHERE a.test=? AND a.created_at<=?`, row.id, row.expires_at);
    const rows = rankFirstAttempts(attempts).map(entry => {
      return {
        rank: entry.rank, name: entry.name,
        score: entry.score, maxMarks: entry.maxMarks, elapsedSeconds: entry.elapsedSeconds,
        attempts: attempts.filter(item => item.uid === entry.uid).length,
        isCurrentUser: entry.uid === req.user.uid,
      };
    });
    const mine = rows.find(entry => entry.isCurrentUser) || null;
    res.json({title: row.title, expiresAt: row.expires_at, resourceId: row.resource_id || null,
      participants: rows.length, rows, mine});
  });
  api.get('/progress', (req, res) => {
    const attempts = all(`SELECT a.id, a.course, COALESCE(r.title, c.title) AS courseTitle, a.test, a.title, a.score, a.total,
      a.created_at AS createdAt FROM attempts a JOIN courses c ON c.id=a.course
      JOIN tests t ON t.id=a.test LEFT JOIN resources r ON r.id=t.resource_id
      WHERE a.uid=? ORDER BY a.created_at DESC LIMIT 100`, req.user.uid);
    const total = attempts.reduce((sum, item) => sum + item.total, 0);
    const correct = attempts.reduce((sum, item) => sum + item.score, 0);
    const courses = Object.values(attempts.reduce((groups, item) => {
      const entry = groups[item.course] ||= { course: item.course, title: item.courseTitle, attempts: 0, correct: 0, total: 0, best: 0 };
      entry.attempts++;
      entry.correct += item.score;
      entry.total += item.total;
      entry.best = Math.max(entry.best, Math.round(item.score / item.total * 100));
      entry.accuracy = Math.round(entry.correct / entry.total * 100);
      return groups;
    }, {}));
    const trend = attempts.slice(0, 10).reverse().map(item => ({
      label: new Date(item.created_at || item.createdAt).toLocaleDateString('en-IN', {day: 'numeric', month: 'short'}),
      value: Math.round(item.score / item.total * 100), title: item.title,
    }));
    res.json({
      attempts,
      summary: { attempts: attempts.length, questions: total, correct,
        accuracy: total ? Math.round(correct / total * 100) : 0,
        best: attempts.length ? Math.max(...attempts.map(item => Math.round(item.score / item.total * 100))) : 0,
        courses: courses.length },
      courses,
      trend,
    });
  });
  api.get('/notifications', (req, res) => {
    const orders = all(`SELECT o.id, o.course, c.title, o.payment_status AS status, o.review_note AS reviewNote,
      o.submitted_at AS date FROM orders o JOIN courses c ON c.id=o.course WHERE o.uid=? AND c.archived=0
      ORDER BY o.submitted_at DESC LIMIT 50`, req.user.uid);
    const paymentNotices = orders.map(order => ({
      id: `payment-${order.id}`,
      title: order.status === 'approved' ? `${order.title || 'Course'} is unlocked` :
        order.status === 'rejected' ? `${order.title} payment needs attention` :
        `${order.title} payment is under review`,
      body: order.status === 'rejected' ? order.reviewNote : order.status === 'approved' ?
        'Your mission, tests and books are ready.' : 'The admin is verifying your UPI transaction.',
      href: `#course/${order.course}`,
      date: order.date,
      unread: order.status === 'pending',
    }));
    const testNotices = all(`SELECT t.id, t.title, t.starts_at AS startsAt, t.expires_at AS expiresAt, t.course
      FROM tests t JOIN orders o ON o.course=t.course JOIN courses c ON c.id=t.course
      WHERE t.live=1 AND o.uid=? AND o.payment_status='approved' AND o.payment IS NOT NULL AND TRIM(o.payment)!=''
        AND c.archived=0 AND t.is_visible=1
        AND (t.expires_at='' OR datetime(t.expires_at)>datetime('now','localtime'))
      ORDER BY t.starts_at LIMIT 20`, req.user.uid).map(test => ({
      id: `live-test-${test.id}`,
      title: `Live mock test: ${test.title}`,
      body: `Scheduled ${new Date(test.startsAt).toLocaleString('en-IN')}.`,
      href: `#course/${test.course}`,
      date: test.startsAt,
      unread: Date.parse(test.startsAt) > Date.now(),
    }));
    res.json([...testNotices, ...paymentNotices].sort((a, b) => String(b.date).localeCompare(String(a.date))));
  });
  api.get('/content/:kind', (req, res) => {
    if (!['current-affairs', 'pyqs', 'syllabus'].includes(req.params.kind)) fail(404, 'Content not found.');
    res.json(all(`SELECT * FROM resources WHERE kind=?
      ORDER BY CASE WHEN published_at='' THEN created_at ELSE published_at END DESC`,
      req.params.kind).map(row => {
      const resource = affairs.publicResource(row);
      if (row.kind !== 'current-affairs') return resource;
      const linkedTest = one(`SELECT id, title, live, starts_at AS startsAt, expires_at AS expiresAt
        FROM tests WHERE resource_id=? AND (is_visible=1 OR ?=1)`, row.id, Number(req.user.admin));
      if (!linkedTest) return resource;
      const firstAttempt = one(`SELECT score, CASE WHEN max_marks>0 THEN max_marks ELSE total END AS maxMarks
        FROM attempts WHERE test=? AND uid=? ORDER BY created_at, rowid LIMIT 1`, linkedTest.id, req.user.uid);
      return {...resource, test: {...linkedTest, live: Boolean(linkedTest.live), firstAttempt: firstAttempt || null}};
    }));
  });
  api.get('/books/:id/pages/:page', async (req, res) => {
    const book = one(`SELECT b.course, b.pages, c.downloads_enabled FROM books b
      JOIN courses c ON c.id=b.course WHERE b.id=?`, req.params.id);
    if (!book) fail(404, 'Book not found.');
    requirePurchase(req, book.course);
    const page = Number(req.params.page);
    if (!Number.isSafeInteger(page) || page < 1 || page > book.pages) fail(404, 'Page not found.');
    const source = Buffer.from(one('SELECT pdf FROM books WHERE id=?', req.params.id).pdf);
    const png = await processDocument(() => book.downloads_enabled ?
      renderUnmarkedPage(source, page) : renderPage(source, page, req.user.phone));
    res.type('png').send(png);
  });
  api.get('/books/:id/pages/:page/download', () => fail(403, 'Save this book inside the app instead.'));
  api.get('/books/:id/download', (req, res) => {
    const book = one(`SELECT b.title, b.course, b.pdf, c.downloads_enabled FROM books b
      JOIN courses c ON c.id=b.course WHERE b.id=?`, req.params.id);
    if (!book) fail(404, 'Book not found.');
    requirePurchase(req, book.course);
    if (!book.downloads_enabled) fail(403, 'Downloading this book is disabled.');
    res.type('pdf').attachment(`${book.title.replace(/[^a-z0-9 ._-]+/gi, '_')}.pdf`).send(Buffer.from(book.pdf));
  });
  api.get('/videos/:id/link', (req, res) => {
    const video = one('SELECT id, course, title, type FROM chapter_videos WHERE id=?', req.params.id);
    if (!video) fail(404, 'Video not found.');
    requirePurchase(req, video.course);
    if (req.query.download === '1') fail(403, 'Save this video inside the app instead.');
    const expires = String(Math.floor(Date.now() / 1000) + VIDEO_LINK_SECONDS);
    const query = new URLSearchParams({ uid: req.user.uid, expires, signature: videoSignature(video.id, req.user.uid, expires) });
    res.json({ url: `/api/videos/${encodeURIComponent(video.id)}/file?${query}`, title: video.title, type: video.type });
  });

  const weekDays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  function scheduleInput(body) {
    const day = body?.day;
    if (!weekDays.includes(day)) fail(422, 'Choose a day of the week.');
    const startsAt = body?.startsAt;
    if (typeof startsAt !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(startsAt)) fail(422, 'Enter a valid start time.');
    const duration = body?.duration;
    if (!Number.isInteger(duration) || duration < 5 || duration > 720) fail(422, 'Duration must be 5 to 720 minutes.');
    const description = body?.description ?? '';
    if (typeof description !== 'string' || description.length > 1000) fail(422, 'Notes can be at most 1000 characters.');
    return { title: text(body?.title, 'Session title', 120), day, startsAt, duration, description: description.trim() };
  }
  const mySchedule = (req, id) => {
    const row = one('SELECT id FROM user_schedules WHERE id=? AND uid=?', id, req.user.uid);
    if (!row) fail(404, 'Timetable session not found.');
    return row;
  };
  api.get('/timetable/mine', (req, res) => {
    const rows = all(`SELECT id, title, day, starts_at AS startsAt, duration, description, created_at AS createdAt,
      updated_at AS updatedAt FROM user_schedules WHERE uid=?`, req.user.uid);
    rows.sort((a, b) => weekDays.indexOf(a.day) - weekDays.indexOf(b.day) || a.startsAt.localeCompare(b.startsAt));
    res.json(rows);
  });
  api.post('/timetable/mine', (req, res) => {
    const entry = scheduleInput(req.body);
    if (one('SELECT COUNT(*) AS total FROM user_schedules WHERE uid=?', req.user.uid).total >= 100) {
      fail(422, 'Your timetable can hold at most 100 sessions. Delete an old session first.');
    }
    const id = randomUUID();
    const now = new Date().toISOString();
    run('INSERT INTO user_schedules VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', id, req.user.uid, entry.title, entry.day,
      entry.startsAt, entry.duration, entry.description, now, now);
    res.status(201).json({ id });
  });
  api.put('/timetable/mine/:id', (req, res) => {
    const { id } = mySchedule(req, req.params.id);
    const entry = scheduleInput(req.body);
    run(`UPDATE user_schedules SET title=?, day=?, starts_at=?, duration=?, description=?, updated_at=?
      WHERE id=? AND uid=?`, entry.title, entry.day, entry.startsAt, entry.duration, entry.description,
    new Date().toISOString(), id, req.user.uid);
    res.sendStatus(204);
  });
  api.delete('/timetable/mine/:id', (req, res) => {
    const { id } = mySchedule(req, req.params.id);
    run('DELETE FROM user_schedules WHERE id=? AND uid=?', id, req.user.uid);
    res.sendStatus(204);
  });

  api.use('/admin', admin);
  registerCouponAdmin(api, coupons);
  registerReferralRewardAdmin(api, referralReward);
  registerDeviceAdmin(api, devices);
  registerDeletionAdmin(api, accountDeletion, { isAdminPhone: () => false,
    isAdminAccount: (uid, username) => admins.has(uid) || superAdminUsernames.has(String(username || '').toLowerCase()) });
  media.adminRoutes();
  comingSoon.adminRoutes();
  banners.adminRoutes();
  api.get('/admin/courses', (req, res) => res.json(all(`SELECT id, title, description, price,
    archived, is_visible AS isVisible, downloads_enabled AS downloadsEnabled FROM courses
    WHERE id NOT IN (?, ?) AND (archived=0 OR ?=1) ORDER BY rowid DESC`,
  CURRENT_AFFAIRS_COURSE_ID, FREE_TEST_COURSE_ID, Number(req.query.includeArchived === '1'))
    .map(item => ({...item, isVisible: Boolean(item.isVisible)}))));
  registerVisibilityRoutes(api, {update: (type, id, isVisible) => {
    const row = one(`SELECT id FROM ${type} WHERE id=?`, id);
    if (!row || (type === 'courses' && [CURRENT_AFFAIRS_COURSE_ID, FREE_TEST_COURSE_ID].includes(id))) {
      fail(404, 'Published item not found.');
    }
    run(`UPDATE ${type} SET is_visible=? WHERE id=?`, Number(isVisible), id);
  }});
  const workspaceFolders = id => all('SELECT id, name, parent_id AS parentId, kind FROM course_folders WHERE course=? ORDER BY rowid', id);
  api.get('/admin/courses/:id/workspace', (req, res) => {
    const id = course(idInput(req.params.id)).id;
    const kind = kindInput(req.query.kind);
    const types = kind === 'tests' ? ['test'] : ['book', 'chapterVideo'];
    const items = types.flatMap(type => all(`SELECT id, title, folder_id AS folderId FROM ${itemTypeInput(type).table} WHERE course=? ORDER BY rowid`, id)
      .map(item => ({ ...item, type })));
    res.json({ folders: workspaceFolders(id).filter(folder => folder.kind === kind), items });
  });
  api.post('/admin/courses/:id/folders', (req, res) => {
    const id = course(idInput(req.params.id)).id;
    const folder = { id: randomUUID(), ...folderBody(req.body, true) };
    transaction(() => {
      validateFolder(workspaceFolders(id), folder);
      run('INSERT INTO course_folders (id, course, kind, name, parent_id) VALUES (?, ?, ?, ?, ?)',
        folder.id, id, folder.kind, folder.name, folder.parentId);
    });
    res.status(201).json(folderView(folder));
  });
  api.patch('/admin/courses/:id/folders/:folderId', (req, res) => {
    const id = course(idInput(req.params.id)).id;
    idInput(req.params.folderId);
    const patch = folderBody(req.body);
    const folder = transaction(() => {
      const folders = workspaceFolders(id);
      const current = folders.find(item => item.id === req.params.folderId);
      if (!current) fail(404, 'Folder not found.');
      const updated = { ...current, ...patch };
      validateFolder(folders, updated);
      run('UPDATE course_folders SET name=?, parent_id=? WHERE id=?', updated.name, updated.parentId, updated.id);
      return updated;
    });
    res.json(folderView(folder));
  });
  api.delete('/admin/courses/:id/folders/:folderId', (req, res) => {
    const id = course(idInput(req.params.id)).id;
    idInput(req.params.folderId);
    const files = transaction(() => {
      const { root, ids } = folderSubtree(workspaceFolders(id), req.params.folderId);
      if (root.kind !== 'content') fail(422, 'Only course content folders can be deleted here.');
      const videos = [];
      for (const folderId of ids) {
        videos.push(...all('SELECT id, file_id AS fileId FROM chapter_videos WHERE course=? AND folder_id=?', id, folderId));
        run('DELETE FROM books WHERE course=? AND folder_id=?', id, folderId);
        run('DELETE FROM chapter_videos WHERE course=? AND folder_id=?', id, folderId);
        run('DELETE FROM course_folders WHERE course=? AND id=?', id, folderId);
      }
      return videos;
    });
    let warning = '';
    for (const file of files) {
      try {
        rmSync(videoPath(file.fileId || file.id), { force: true });
      } catch (error) {
        console.error('Folder media cleanup failed:', file.id, error.code);
        warning = 'The folder was deleted, but some stored video files could not be removed.';
      }
    }
    res.json({ deleted: true, ...(warning ? { warning } : {}) });
  });
  api.patch('/admin/courses/:id/workspace-items/:type/:itemId', (req, res) => {
    const id = course(idInput(req.params.id)).id;
    idInput(req.params.itemId);
    const type = itemTypeInput(req.params.type);
    const folderId = itemFolderBody(req.body);
    transaction(() => {
      if (!one(`SELECT id FROM ${type.table} WHERE id=? AND course=?`, req.params.itemId, id)) fail(404, 'Item not found.');
      validateItemFolder(workspaceFolders(id), folderId, type.kind);
      run(`UPDATE ${type.table} SET folder_id=? WHERE id=?`, folderId, req.params.itemId);
    });
    res.json({ id: req.params.itemId, type: req.params.type, folderId });
  });
  api.get('/admin/analytics', (_req, res) => {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    res.json({
      users: one("SELECT COUNT(*) AS count FROM users WHERE uid NOT LIKE 'deleted-%'").count,
      courses: one('SELECT COUNT(*) AS count FROM courses WHERE id NOT IN (?, ?) AND archived=0', CURRENT_AFFAIRS_COURSE_ID, FREE_TEST_COURSE_ID).count,
      purchases: one("SELECT COUNT(*) AS count FROM orders WHERE payment_status='approved' AND payment IS NOT NULL AND TRIM(payment)!=''").count +
        one("SELECT COUNT(*) AS count FROM ebook_orders WHERE payment<>''").count,
      revenue: one("SELECT COALESCE(SUM(amount),0) AS amount FROM orders WHERE payment_status='approved' AND payment IS NOT NULL AND TRIM(payment)!=''").amount +
        one("SELECT COALESCE(SUM(amount),0) AS amount FROM ebook_orders WHERE payment<>''").amount,
      attempts24h: one('SELECT COUNT(*) AS count FROM attempts WHERE created_at>=?', since).count,
      attempts: one('SELECT COUNT(*) AS count FROM attempts').count,
      liveTests: all(`SELECT t.id, t.title, t.starts_at AS startsAt, t.expires_at AS expiresAt,
        COUNT(DISTINCT a.uid) AS users, COUNT(a.id) AS attempts, COALESCE(ROUND(AVG(a.score * 100.0 / NULLIF(a.max_marks,0)),1),0) AS average
        FROM tests t LEFT JOIN attempts a ON a.test=t.id WHERE t.live=1
        GROUP BY t.id ORDER BY t.starts_at DESC LIMIT 100`),
    });
  });
  api.get('/admin/courses/:id/analytics', (req, res) => {
    const selected = course(req.params.id);
    if ([CURRENT_AFFAIRS_COURSE_ID, FREE_TEST_COURSE_ID].includes(selected.id)) fail(404, 'Course not found.');
    const orders = all(`SELECT o.id, o.uid, o.course, o.amount, o.payment, o.payment_status AS paymentStatus,
      o.transaction_ref AS transactionRef, o.submitted_at AS submittedAt, o.reviewed_at AS reviewedAt,
      s.name, s.email, s.phone
      FROM orders o LEFT JOIN users s ON s.uid=o.uid WHERE o.course=?`, selected.id);
    res.json(courseAnalytics(selected, orders, req.query));
  });
  api.get('/admin/tests/:id/results', (req, res) => {
    const row = test(req.params.id);
    res.json({
      test: {id: row.id, title: row.title, live: Boolean(row.live), startsAt: row.starts_at, expiresAt: row.expires_at,
        durationMinutes: row.duration_minutes, attemptsLimit: row.attempts_limit},
      results: all(`SELECT a.id, a.uid, s.name, s.phone, a.score, a.total, a.max_marks AS maxMarks,
        a.elapsed_seconds AS elapsedSeconds, a.section_scores AS sectionScores, a.created_at AS createdAt
        FROM attempts a JOIN users s ON s.uid=a.uid WHERE a.test=? ORDER BY a.created_at DESC`, row.id)
        .map(result => ({...result, sectionScores: JSON.parse(result.sectionScores || '[]')})),
    });
  });
  api.get('/admin/tests/:id/results.pdf', async (req, res) => {
    const row = test(req.params.id);
    const results = all(`SELECT a.id, a.uid, a.score, a.max_marks AS maxMarks, a.created_at AS createdAt,
      a.elapsed_seconds AS elapsedSeconds, a.rowid AS sequence,
      s.name, s.phone FROM attempts a JOIN users s ON s.uid=a.uid WHERE a.test=? ORDER BY a.created_at DESC`, row.id);
    const finalRows = rankFirstAttempts(results.filter(result =>
      !row.live || Date.parse(result.createdAt) <= Date.parse(row.expires_at)));
    const pdf = await processDocument(() => buildStudentResultsPdf(row, finalRows));
    await sendPdfDownload(req, res, pdf, `${row.title}-results.pdf`,
      {pageCount, renderPage: renderUnmarkedPage, processDocument});
  });
  api.get('/admin/payments/:id/receipt.pdf', async (req, res) => {
    const order = one(`SELECT o.*, c.title AS courseTitle FROM orders o JOIN courses c ON c.id=o.course WHERE o.id=?`, req.params.id);
    if (!order) fail(404, 'Payment request not found.');
    if (!order.payment || order.payment_status !== 'approved') fail(403, 'Receipt is available only for approved payments.');
    const student = one('SELECT name, phone, mobile FROM users WHERE uid=?', order.uid);
    const pdf = await buildReceiptPdf({student, order, course: {title: order.courseTitle}});
    await sendPdfDownload(req, res, pdf, `${order.courseTitle}-receipt.pdf`,
      {pageCount, renderPage: renderUnmarkedPage, processDocument});
  });
  api.post('/admin/videos', (req, res) => {
    const raw = req.body?.url || '';
    const input = String(raw);
    let videoId = '';
    try {
      const url = new URL(input);
      if (url.hostname === 'youtu.be') videoId = url.pathname.slice(1).split('/')[0];
      else if (url.hostname.endsWith('youtube.com')) videoId = url.searchParams.get('v') || url.pathname.split('/').filter(Boolean).at(-1);
    } catch { /* Invalid URL rejected below. */ }
    if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) fail(422, 'Enter a valid YouTube video URL.');
    const selectedCourse = typeof req.body?.course === 'string' ? req.body.course : '';
    if (selectedCourse) course(selectedCourse);
    const id = randomUUID();
    run('INSERT INTO videos VALUES (?, ?, ?, ?, ?, ?)', id, text(req.body?.title, 'Video title', 120),
      text(req.body?.description, 'Description', 1000), videoId, selectedCourse, new Date().toISOString());
    res.status(201).json({ id, videoId });
  });
  api.get('/admin/users', (_req, res) => res.json(all(`SELECT uid, phone, name, disabled, device_id AS deviceId,
    device_seen_at AS seenAt, device_name AS name2, first_name AS firstName, last_name AS lastName,
    username, email, mobile FROM users WHERE uid NOT LIKE 'deleted-%' ORDER BY name, phone LIMIT 500`)
    .map(({ deviceId, seenAt, name2, firstName, lastName, username, email, mobile, ...student }) => ({
      ...student,
      name: student.name || [firstName, lastName].filter(Boolean).join(' ') || '',
      firstName: firstName || '',
      lastName: lastName || '',
      username: username || '',
      email: email && !email.endsWith('@accounts.mission-selection.invalid') ? email : '',
      mobile: mobile || '',
      admin: admins.has(student.uid) || superAdminUsernames.has(String(username || '').toLowerCase()),
      device: activeDevice({ deviceId, seenAt, name: name2 }),
    }))));
  api.post('/admin/users/:uid/status', (req, res) => {
    const disabled = req.body?.disabled;
    if (typeof disabled !== 'boolean') fail(422, 'Choose a valid account status.');
    const target = one('SELECT username FROM users WHERE uid=?', req.params.uid);
    if (!target) fail(404, 'User not found.');
    if (disabled && (admins.has(req.params.uid) || superAdminUsernames.has(String(target.username || '').toLowerCase()))) {
     fail(403, 'Administrator accounts cannot be disabled.');
    }
    run('UPDATE users SET disabled=? WHERE uid=?', disabled ? 1 : 0, req.params.uid);
    res.sendStatus(204);
  });
  api.put('/admin/social', (req, res) => {
    const values = req.body ?? {};
    for (const key of ['youtube', 'instagram', 'telegram']) {
      const value = typeof values[key] === 'string' ? values[key].trim() : '';
      if (value && !/^https:\/\/[^/\s]+/i.test(value)) fail(422, `Enter a valid HTTPS ${key} URL.`);
      run('INSERT INTO settings VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value=excluded.value', key, value);
    }
    res.sendStatus(204);
  });
  api.get('/admin/timetable', (_req, res) => res.json(all('SELECT * FROM schedules ORDER BY day, starts_at')));
  api.post('/admin/timetable', (req, res) => {
    const id = randomUUID();
    run('INSERT INTO schedules VALUES (?, ?, ?, ?, ?, ?, ?)', id, text(req.body?.title, 'Title', 120),
      text(req.body?.day, 'Day', 20), text(req.body?.startsAt, 'Start time', 20),
      text(req.body?.duration, 'Duration', 30), text(req.body?.description, 'Description', 1000), new Date().toISOString());
    res.status(201).json({ id });
  });
  affairs.adminRoutes();
  api.post('/admin/content/:kind', async (req, res) => {
    const kind = req.params.kind;
    if (!['current-affairs', 'pyqs', 'syllabus'].includes(kind)) fail(422, 'Choose a valid content section.');
    if (req.body?.contentType === 'test') {
      if (kind !== 'current-affairs') fail(422, 'Tests can only be published in Current Affairs.');
      const values = testInput(req.body);
      const publishedAt = req.body?.publishedAt;
      if (typeof publishedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(publishedAt) ||
          Number.isNaN(Date.parse(publishedAt))) fail(422, 'Enter a valid publish date.');
      const resourceId = randomUUID();
      const testId = randomUUID();
      transaction(() => {
        run(`INSERT OR IGNORE INTO courses (id, title, description, price, created_at, downloads_enabled)
          VALUES (?, 'Current Affairs', '', 0, ?, 0)`, CURRENT_AFFAIRS_COURSE_ID, new Date().toISOString());
        run(`INSERT INTO resources (id, kind, title, summary, body, created_at, published_at, media, downloads_enabled)
          VALUES (?, 'current-affairs', ?, '', '', ?, ?, '{}', 0)`,
        resourceId, values.title, new Date().toISOString(), publishedAt);
        insertTest(testId, CURRENT_AFFAIRS_COURSE_ID, values, null, resourceId);
      });
      return res.status(201).json({id: resourceId, testId});
    }
    if (req.body?.uploadId !== undefined) {
      return res.status(201).json({ id: await affairs.publish(req, kind) });
    }
    const id = randomUUID();
    const publishedAt = typeof req.body?.publishedAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.publishedAt)
      ? req.body.publishedAt : new Date().toISOString().slice(0, 10);
    run('INSERT INTO resources (id,kind,title,summary,body,created_at,published_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, kind,
      text(req.body?.title, 'Title', 120),
      req.body?.summary === undefined ? '' : text(req.body.summary, 'Summary', 300),
      req.body?.body === undefined ? '' : text(req.body.body, 'Content', 10_000),
      new Date().toISOString(), publishedAt);
    res.status(201).json({ id });
  });
  api.post('/admin/courses', (req, res) => {
    const { title, description, price } = req.body ?? {};
    if (!Number.isInteger(price) || price < 100 || price > 10_000_000) fail(422, 'Price must be ₹1–₹100,000, in whole paise.');
    const downloadsEnabled = req.body?.downloadsEnabled ?? false;
    if (typeof downloadsEnabled !== 'boolean') fail(422, 'Choose whether course downloads are allowed.');
    const id = randomUUID();
    const isVisible = visibilityInput(req.body?.isVisible);
    run('INSERT INTO courses (id, title, description, price, created_at, downloads_enabled, is_visible) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id, text(title, 'Title', 120), text(description, 'Description', 2000), price, new Date().toISOString(),
      Number(downloadsEnabled), Number(isVisible));
    res.status(201).json({ id });
  });
  api.post('/admin/courses/:id/tests', (req, res) => {
    const { id: courseId } = course(req.params.id);
    if ([CURRENT_AFFAIRS_COURSE_ID, FREE_TEST_COURSE_ID].includes(courseId)) fail(404, 'Course not found.');
    const id = randomUUID();
    const folderId = idInput(req.body?.folderId === undefined ? null : req.body.folderId);
    const values = testInput(req.body ?? {});
    transaction(() => {
      validateItemFolder(workspaceFolders(courseId), folderId, 'tests');
      insertTest(id, courseId, values, folderId);
    });
    res.status(201).json({ id });
  });
  api.post('/admin/free-tests', (req, res) => {
    const values = testInput(req.body ?? {});
    const id = randomUUID();
    transaction(() => {
      const reserved = one('SELECT price, title FROM courses WHERE id=?', FREE_TEST_COURSE_ID);
      if (reserved && (reserved.price !== 0 || reserved.title !== 'Free Test Series')) {
        fail(409, 'The reserved free-test category is unavailable.');
      }
      run(`INSERT OR IGNORE INTO courses (id, title, description, price, created_at)
        VALUES (?, 'Free Test Series', '', 0, ?)`, FREE_TEST_COURSE_ID, new Date().toISOString());
      insertTest(id, FREE_TEST_COURSE_ID, values);
    });
    res.status(201).json({id});
  });
  api.put('/admin/free-tests/:id/publication', (req, res) => {
    const row = test(req.params.id);
    if (row.course !== FREE_TEST_COURSE_ID) fail(404, 'Free test not found.');
    if (typeof req.body?.published !== 'boolean') fail(422, 'Choose a valid publication status.');
    run('UPDATE tests SET published=? WHERE id=?', Number(req.body.published), row.id);
    res.sendStatus(204);
  });
  api.post('/admin/import', raw, async (req, res) => {
    res.json({ questions: await processDocument(() => importQuestions(req.body, req.query.format)) });
  });
  freeFoldersApi.adminRoutes();
  api.post('/admin/free-materials', raw, async (req, res) => {
    const title = text(req.query.title, 'Title', 120);
    if (!['true', 'false'].includes(req.query.downloadsEnabled)) fail(422, 'Choose whether downloads are allowed.');
    const folderId = idInput(req.query.folderId === undefined || req.query.folderId === '' ? null : req.query.folderId);
    const pages = await processDocument(() => pageCount(req.body));
    const id = randomUUID();
    const now = new Date().toISOString();
    transaction(() => {
      validateItemFolder(freeFolders(), folderId, 'content');
      run(`INSERT INTO free_materials (id, title, pages, pdf, downloads_enabled, folder_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      id, title, pages, req.body, Number(req.query.downloadsEnabled === 'true'), folderId, now, now);
    });
    res.status(201).json({id});
  });
  api.put('/admin/free-materials/:id', raw, async (req, res) => {
    const existing = freeMaterial(req.params.id);
    const binary = Buffer.isBuffer(req.body);
    const values = binary ? req.query : req.body;
    const title = text(values?.title, 'Title', 120);
    const allowed = binary ? values.downloadsEnabled === 'true' : values?.downloadsEnabled;
    if (binary ? !['true', 'false'].includes(values.downloadsEnabled) : typeof allowed !== 'boolean') {
      fail(422, 'Choose whether downloads are allowed.');
    }
    const pages = binary ? await processDocument(() => pageCount(req.body)) : existing.pages;
    transaction(() => {
      const current = freeMaterial(req.params.id);
      const folderId = idInput(values.folderId === undefined ? current.folder_id ?? null :
        binary && values.folderId === '' ? null : values.folderId);
      validateItemFolder(freeFolders(), folderId, 'content');
      const now = new Date().toISOString();
      if (binary) {
        run('UPDATE free_materials SET title=?, pages=?, pdf=?, downloads_enabled=?, folder_id=?, updated_at=? WHERE id=?',
          title, pages, req.body, Number(allowed), folderId, now, req.params.id);
      } else {
        run('UPDATE free_materials SET title=?, downloads_enabled=?, folder_id=?, updated_at=? WHERE id=?',
          title, Number(allowed), folderId, now, req.params.id);
      }
    });
    res.sendStatus(204);
  });
  api.delete('/admin/free-materials/:id', (req, res) => {
    freeMaterial(req.params.id);
    run('DELETE FROM free_materials WHERE id=?', req.params.id);
    res.sendStatus(204);
  });
  api.post('/admin/courses/:id/books', bookRaw, async (req, res) => {
    const { id: courseId } = course(req.params.id);
    const id = randomUUID();
    const title = text(req.query.title, 'Title', 120);
    const folderId = idInput(req.query.folderId === undefined ? null : req.query.folderId);
    validateItemFolder(workspaceFolders(courseId), folderId, 'content');
    if (!Buffer.isBuffer(req.body)) fail(400, 'Upload a PDF.');
    const pages = await processDocument(() => pageCount(req.body));
    const subject = text(req.query.subject || 'General', 'Subject', 100);
    const chapter = chapterInput(req.query.chapter ?? (folderId ? '' : 'Chapter 1'));
    transaction(() => {
      course(courseId);
      validateItemFolder(workspaceFolders(courseId), folderId, 'content');
      run('INSERT INTO books (id, course, title, pages, pdf, subject, chapter, created_at, folder_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        id, courseId, title, pages, req.body, subject, chapter, new Date().toISOString(), folderId);
    });
    res.status(201).json({ id, pages });
  });
  api.put('/admin/courses/:id/books/:bookId', bookRaw, async (req, res) => {
    const { id: courseId } = course(req.params.id);
    const book = one('SELECT id, course, folder_id AS folderId FROM books WHERE id=? AND course=?',
      req.params.bookId, courseId);
    if (!book) fail(404, 'Study book not found.');
    if (!Buffer.isBuffer(req.body)) fail(400, 'Upload a replacement PDF.');
    const pages = await processDocument(() => pageCount(req.body));
    const title = text(req.query.title, 'Title', 120);
    const subject = text(req.query.subject, 'Subject', 100);
    const chapter = chapterInput(req.query.chapter);
    run('UPDATE books SET title=?, subject=?, chapter=?, pages=?, pdf=? WHERE id=? AND course=?',
      title, subject, chapter, pages, req.body, book.id, courseId);
    res.json({ pages });
  });
  api.get('/admin/ebooks', (_req, res) => res.json(all(
    `SELECT id, title, description, price, pages, demo_pages AS demoPages, created_at AS createdAt,
      (SELECT COUNT(*) FROM ebook_orders o WHERE o.ebook=ebooks.id) AS orders
      FROM ebooks WHERE archived=0 ORDER BY rowid DESC`)));
  api.post('/admin/ebooks', ebookRaw, async (req, res) => {
    if (!Buffer.isBuffer(req.body)) fail(400, 'Upload a PDF.');
    const pages = await processDocument(() => pageCount(req.body));
    const id = randomUUID();
    run('INSERT INTO ebooks (id, title, description, price, pages, pdf, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id, text(req.query.title, 'E-book title', 120), text(req.query.description, 'Description', 2000),
      priceInput(Number(req.query.price)), pages, req.body, new Date().toISOString());
    res.status(201).json({ id, pages });
  });
  api.put('/admin/ebooks/:id', ebookRaw, async (req, res) => {
    const book = one('SELECT id, pages FROM ebooks WHERE id=?', req.params.id);
    if (!book) fail(404, 'E-book not found.');
    const input = Buffer.isBuffer(req.body) ? req.query : req.body ?? {};
    const title = text(input.title, 'E-book title', 120);
    const description = text(input.description, 'Description', 2000);
    const price = priceInput(Number(input.price));
    const pages = Buffer.isBuffer(req.body) ? await processDocument(() => pageCount(req.body)) : book.pages;
    run(`UPDATE ebooks SET title=?, description=?, price=?, pages=?,
      pdf=CASE WHEN ? IS NULL THEN pdf ELSE ? END WHERE id=?`,
    title, description, price, pages, Buffer.isBuffer(req.body) ? req.body : null,
    Buffer.isBuffer(req.body) ? req.body : null, book.id);
    res.json({ pages });
  });
  api.put('/admin/ebooks/:id/demo', raw, async (req, res) => {
    if (!one('SELECT 1 FROM ebooks WHERE id=?', req.params.id)) fail(404, 'E-book not found.');
    if (!Buffer.isBuffer(req.body)) fail(400, 'Upload a demo PDF.');
    const pages = await processDocument(() => pageCount(req.body));
    run('UPDATE ebooks SET demo_pdf=?, demo_pages=? WHERE id=?', req.body, pages, req.params.id);
    res.json({ pages });
  });
  api.delete('/admin/ebooks/:id/demo', (req, res) => {
    if (!one('SELECT 1 FROM ebooks WHERE id=?', req.params.id)) fail(404, 'E-book not found.');
    run('UPDATE ebooks SET demo_pdf=NULL, demo_pages=0 WHERE id=?', req.params.id);
    res.sendStatus(204);
  });
  api.delete('/admin/ebooks/:id', (req, res) => {
    const book = one('SELECT 1 FROM ebooks WHERE id=?', req.params.id);
    if (!book) fail(404, 'E-book not found.');
    if (one('SELECT 1 FROM ebook_orders WHERE ebook=?', req.params.id) ||
        one('SELECT 1 FROM razorpay_ebook_orders WHERE ebook=?', req.params.id)) {
      run('UPDATE ebooks SET archived=1 WHERE id=?', req.params.id);
      return res.json({ deleted: false, archived: true });
    }
    run('DELETE FROM ebooks WHERE id=?', req.params.id);
    res.json({ deleted: true, archived: false });
  });
  api.post('/admin/courses/:id/videos/upload', (req, res) => {
    course(req.params.id);
    res.json({ direct: true });
  });
  api.post('/admin/courses/:id/videos', async (req, res) => {
    const { id: courseId } = course(req.params.id);
    const replacement = req.query.replaceId ?
      one('SELECT id, folder_id AS folderId, file_id AS fileId FROM chapter_videos WHERE id=? AND course=?',
        req.query.replaceId, courseId) : null;
    if (req.query.replaceId && !replacement) fail(404, 'Chapter video not found.');
    const folderId = replacement ? replacement.folderId :
      idInput(req.query.folderId === undefined ? null : req.query.folderId);
    validateItemFolder(workspaceFolders(courseId), folderId, 'content');
    const title = text(req.query.title, 'Title', 120);
    const subject = text(req.query.subject || 'General', 'Subject', 100);
    const chapter = chapterInput(req.query.chapter ?? (folderId ? '' : 'Chapter 1'));
    const type = (req.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
    if (!videoTypes[type]) fail(415, 'Upload an MP4, WebM, or MOV video.');
    if (Number(req.get('Content-Length')) > MAX_VIDEO_BYTES) fail(413, 'Videos can be at most 300 MB.');
    const id = replacement?.id || randomUUID();
    const fileId = randomUUID();
    const path = videoPath(fileId);
    mkdirSync(videoDir, { recursive: true, mode: 0o700 });
    let size = 0;
    try {
      await pipeline(req, new Transform({
        transform(chunk, _encoding, done) {
          size += chunk.length;
          done(size > MAX_VIDEO_BYTES ? Object.assign(new Error('Videos can be at most 300 MB.'), { status: 413 }) : null, chunk);
        },
      }), createWriteStream(path, { mode: 0o600 }));
      if (!size || !looksLikeVideo(path, type)) fail(422, 'The file is not a valid MP4, WebM, or MOV video.');
      transaction(() => {
        course(courseId);
        validateItemFolder(workspaceFolders(courseId), folderId, 'content');
        if (replacement) {
          run(`UPDATE chapter_videos SET title=?, subject=?, chapter=?, type=?, size=?, file_id=?
            WHERE id=? AND course=?`, title, subject, chapter, type, size, fileId, id, courseId);
        } else {
          run(`INSERT INTO chapter_videos (id, course, title, subject, chapter, type, size, created_at, folder_id, file_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, courseId, title, subject, chapter, type, size,
          new Date().toISOString(), folderId, fileId);
        }
      });
    } catch (error) {
      rmSync(path, { force: true });
      throw error;
    }
    if (replacement) rmSync(videoPath(replacement.fileId || replacement.id), { force: true });
    res.status(201).json({ id, size });
  });
  api.get('/admin/payments', (req, res) => {
    const courses = all(`SELECT o.id, o.amount, o.original_amount AS originalAmount,
      o.coupon_code AS couponCode, o.discount_amount AS discountAmount, o.credits_used AS creditsUsed,
      CASE WHEN o.transaction_ref='' AND o.payment_status='pending' THEN COALESCE(o.payment, '') ELSE o.transaction_ref END AS reference, o.payment_note AS note,
      o.payment_status AS status, o.submitted_at AS submittedAt, o.review_note AS reviewNote,
      COALESCE(NULLIF(s.name, ''), 'Student') AS name, s.phone, c.id AS courseId, c.title AS course,
      c.archived AS archived, 'course' AS type
      FROM orders o JOIN users s ON s.uid=o.uid JOIN courses c ON c.id=o.course
      ORDER BY CASE WHEN o.payment_status='pending' THEN 0 ELSE 1 END, o.submitted_at DESC`);
    const ebooks = all(`SELECT o.id, o.amount, o.transaction_ref AS reference, o.payment_note AS note,
      o.payment_status AS status, o.submitted_at AS submittedAt, o.review_note AS reviewNote,
      COALESCE(NULLIF(s.name, ''), 'Student') AS name, s.phone, b.id AS ebookId, b.title AS course,
      b.archived AS archived, 'ebook' AS type
      FROM ebook_orders o JOIN users s ON s.uid=o.uid JOIN ebooks b ON b.id=o.ebook
      ORDER BY CASE WHEN o.payment_status='pending' THEN 0 ELSE 1 END, o.submitted_at DESC`);
    res.json([...courses, ...ebooks].sort((a, b) =>
      Number(a.status !== 'pending') - Number(b.status !== 'pending') ||
      String(b.submittedAt).localeCompare(String(a.submittedAt))));
  });
  api.post('/admin/payments/:id/approve', (req, res) => {
    fail(410, 'Payment approval is no longer required. Payments are processed through Razorpay.');
  });
  api.post('/admin/payments/:id/reject', (req, res) => {
    fail(410, 'Payment rejection is no longer required. Payments are processed through Razorpay.');
  });
  const priceInput = value => {
    if (!Number.isInteger(value) || value < 100 || value > 10_000_000) fail(422, 'Price must be ₹1–₹1,00,000.');
    return value;
  };
  api.get('/admin/published', (_req, res) => {
    const tests = all(`SELECT t.id, t.course, t.resource_id AS resourceId,
      CASE WHEN t.resource_id IS NOT NULL THEN 'Current Affairs' ELSE c.title END AS courseTitle,
      t.title, t.questions, t.created_at AS createdAt,
      t.duration_minutes AS durationMinutes, t.marks_per_question AS marksPerQuestion, t.negative_mark AS negativeMark,
      (SELECT COUNT(*) FROM attempts a WHERE a.test=t.id) AS attempts, t.live,
      t.starts_at AS startsAt, t.expires_at AS expiresAt, t.attempts_limit AS attemptsLimit,
      t.question_paper_download AS questionPaperDownload, t.published, t.is_visible AS isVisible
      FROM tests t JOIN courses c ON c.id=t.course LEFT JOIN resources r ON r.id=t.resource_id
      ORDER BY t.created_at DESC, t.rowid DESC`)
      .map(test => ({ ...test, isVisible: Boolean(test.isVisible), questions: JSON.parse(test.questions) }));
    res.json({
      courses: all(`SELECT c.id, c.title, c.description, c.price, c.downloads_enabled AS downloadsEnabled,
        c.created_at AS createdAt, c.is_visible AS isVisible,
        (SELECT COUNT(*) FROM orders o WHERE o.course=c.id) AS enrollments,
        (SELECT COUNT(*) FROM tests t WHERE t.course=c.id) AS tests,
        (SELECT COUNT(*) FROM books b WHERE b.course=c.id) + (SELECT COUNT(*) FROM chapter_videos v WHERE v.course=c.id) AS materials,
        (SELECT COUNT(*) FROM videos v WHERE v.course=c.id) AS linkedVideos
        FROM courses c WHERE c.id NOT IN (?, ?) AND c.archived=0 ORDER BY c.created_at DESC, c.rowid DESC`, CURRENT_AFFAIRS_COURSE_ID, FREE_TEST_COURSE_ID).map(item => ({
          ...item, isVisible: Boolean(item.isVisible), downloadsEnabled: Boolean(item.downloadsEnabled),
        })),
      tests: tests.filter(item => item.course !== FREE_TEST_COURSE_ID),
      freeTests: tests.filter(item => item.course === FREE_TEST_COURSE_ID),
      books: all(`SELECT b.id, b.course, c.title AS courseTitle, b.title, b.pages, b.subject, b.chapter, b.created_at AS createdAt
        FROM books b JOIN courses c ON c.id=b.course ORDER BY b.created_at DESC, b.rowid DESC`),
      chapterVideos: all(`SELECT v.id, v.course, c.title AS courseTitle, v.title, v.subject, v.chapter, v.size,
        v.created_at AS createdAt FROM chapter_videos v JOIN courses c ON c.id=v.course ORDER BY v.created_at DESC`),
      videos: all(`SELECT v.id, v.title, v.description, v.video_id AS videoId, v.course, c.title AS courseTitle,
        v.created_at AS createdAt FROM videos v LEFT JOIN courses c ON c.id=v.course ORDER BY v.created_at DESC`),
      resources: all("SELECT * FROM resources WHERE kind!='free-tests' ORDER BY created_at DESC").map(affairs.publicResource),
      schedules: all(`SELECT id, title, day, starts_at AS startsAt, duration, description, created_at AS createdAt
        FROM schedules ORDER BY created_at DESC`),
    });
  });
  const found = (table, id, label) => {
    const row = one(`SELECT * FROM ${table} WHERE id=?`, id);
    if (!row) fail(404, `${label} not found.`);
    return row;
  };
  const editors = {
    courses(id, body) {
      found('courses', id, 'Course');
      if (body.downloadsEnabled !== undefined && typeof body.downloadsEnabled !== 'boolean') {
        fail(422, 'Choose whether course downloads are allowed.');
      }
      const isVisible = visibilityInput(body.isVisible, Boolean(course(id).is_visible));
      run('UPDATE courses SET title=?, description=?, price=?, downloads_enabled=?, is_visible=? WHERE id=?', text(body.title, 'Title', 120),
        text(body.description, 'Description', 2000), priceInput(body.price), body.downloadsEnabled === true ? 1 : 0, Number(isVisible), id);
    },
    tests(id, body) {
      found('tests', id, 'Test');
      const row = found('tests', id, 'Test');
      const isVisible = visibilityInput(body.isVisible, Boolean(row.is_visible));
      if (body.live !== undefined && typeof body.live !== 'boolean') fail(422, 'Choose a valid test type.');
      if (typeof body.questionPaperDownload !== 'boolean') fail(422, 'Choose a valid question paper download option.');
      const selectedCourse = course(body.course || row.course);
      if ((row.course === FREE_TEST_COURSE_ID) !== (selectedCourse.id === FREE_TEST_COURSE_ID)) {
        fail(422, 'Free tests cannot be moved to or from a course.');
      }
      if ((body.durationMinutes !== undefined && (!Number.isInteger(body.durationMinutes) || body.durationMinutes < 10 || body.durationMinutes > 300)) ||
          (body.marksPerQuestion !== undefined && (!Number.isFinite(body.marksPerQuestion) || body.marksPerQuestion <= 0 || body.marksPerQuestion > 100)) ||
          (body.negativeMark !== undefined && (!Number.isFinite(body.negativeMark) || body.negativeMark < 0 ||
            body.negativeMark > (body.marksPerQuestion ?? row.marks_per_question)))) {
        fail(422, 'Enter valid duration and marking values.');
      }
      const live = body.live === undefined ? Boolean(row.live) : body.live;
      let startsAt = row.starts_at;
      let expiresAt = row.expires_at;
      let attemptsLimit = row.attempts_limit || 2;
      if (!live) {
        startsAt = '';
        expiresAt = '';
        attemptsLimit = 0;
      } else {
        if (body.live === true && (body.startsAt === undefined || body.expiresAt === undefined ||
            body.attemptsLimit === undefined)) {
          fail(422, 'Live tests need a start time, expiry time, and attempt limit.');
        }
        if (body.startsAt !== undefined) startsAt = istIso(body.startsAt, 'Live start time');
        if (body.expiresAt !== undefined) expiresAt = istIso(body.expiresAt, 'Live expiry time');
        if (body.attemptsLimit !== undefined) attemptsLimit = body.attemptsLimit;
        if (!Number.isFinite(Date.parse(startsAt)) || !Number.isFinite(Date.parse(expiresAt)) ||
            Date.parse(expiresAt) <= Date.parse(startsAt) ||
            !Number.isInteger(attemptsLimit) || attemptsLimit < 1 || attemptsLimit > 100) {
          fail(422, 'Live expiry must be after the start time, with 1–100 attempts allowed.');
        }
      }
      run(`UPDATE tests SET folder_id=CASE WHEN course != ? THEN NULL ELSE folder_id END, course=?, title=?, questions=?, live=?, duration_minutes=?, marks_per_question=?,
        negative_mark=?, question_paper_download=?, starts_at=?, expires_at=?, attempts_limit=?, is_visible=? WHERE id=?`,
      selectedCourse.id, selectedCourse.id, text(body.title, 'Title', 120), JSON.stringify(validateQuestions(body.questions)),
      live ? 1 : 0,
      body.durationMinutes ?? row.duration_minutes, body.marksPerQuestion ?? row.marks_per_question,
      body.negativeMark ?? row.negative_mark, body.questionPaperDownload ? 1 : 0,
      startsAt, expiresAt, attemptsLimit, Number(isVisible), id);
    },
    books(id, body) {
      found('books', id, 'Study book');
      run('UPDATE books SET title=?, subject=?, chapter=? WHERE id=?', text(body.title, 'Title', 120),
        text(body.subject, 'Subject', 100), chapterInput(body.chapter), id);
    },
    chapterVideos(id, body) {
      found('chapter_videos', id, 'Chapter video');
      run('UPDATE chapter_videos SET title=?, subject=?, chapter=? WHERE id=?', text(body.title, 'Title', 120),
        text(body.subject, 'Subject', 100), chapterInput(body.chapter), id);
    },
    videos(id, body) {
      found('videos', id, 'Video');
      const selected = typeof body.course === 'string' ? body.course : '';
      if (selected) course(selected);
      let videoId = '';
      try {
        const parsed = new URL(body.url);
        videoId = parsed.hostname === 'youtu.be' ? parsed.pathname.slice(1).split('/')[0] :
          parsed.hostname.endsWith('youtube.com') ? parsed.searchParams.get('v') ||
            parsed.pathname.split('/').filter(Boolean).at(-1) : '';
      } catch { /* validated below */ }
      if (!/^[A-Za-z0-9_-]{11}$/.test(videoId || '')) fail(422, 'Enter a valid YouTube video URL.');
      run('UPDATE videos SET title=?, description=?, course=?, video_id=? WHERE id=?', text(body.title, 'Video title', 120),
        text(body.description, 'Description', 1000), selected, videoId, id);
    },
    resources(id, body) {
      const resource = one('SELECT kind, summary, body FROM resources WHERE id=?', id);
      if (!resource || resource.kind === 'free-tests') fail(404, 'Resource not found.');
      if (typeof body.publishedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.publishedAt) ||
          Number.isNaN(Date.parse(body.publishedAt))) fail(422, 'Enter a valid publish date.');
      if (resource.kind === 'current-affairs') {
        if (typeof body.downloadsEnabled !== 'boolean') fail(422, 'Choose whether downloads are allowed.');
        run('UPDATE resources SET title=?, published_at=?, downloads_enabled=? WHERE id=?',
          text(body.title, 'Title', 120), body.publishedAt, Number(body.downloadsEnabled), id);
      } else {
        run('UPDATE resources SET title=?, summary=?, body=?, published_at=? WHERE id=?', text(body.title, 'Title', 120),
          body.summary === undefined ? resource.summary : text(body.summary, 'Summary', 300),
          body.body === undefined ? resource.body : text(body.body, 'Content', 10_000), body.publishedAt, id);
      }
    },
    schedules(id, body) {
      found('schedules', id, 'Timetable session');
      run('UPDATE schedules SET title=?, day=?, starts_at=?, duration=?, description=? WHERE id=?', text(body.title, 'Title', 120),
        text(body.day, 'Day', 20), text(body.startsAt, 'Start time', 20), text(body.duration, 'Duration', 30),
        text(body.description, 'Description', 1000), id);
    },
  };
  const removers = {
    courses(id) {
      found('courses', id, 'Course');
      if ([CURRENT_AFFAIRS_COURSE_ID, FREE_TEST_COURSE_ID].includes(id)) fail(404, 'Course not found.');
      run('UPDATE courses SET archived=1 WHERE id=?', id);
      return { archived: true };
    },
    tests(id) {
      found('tests', id, 'Test');
      transaction(() => {
        run('DELETE FROM exam_sessions WHERE test=?', id);
        run('DELETE FROM attempts WHERE test=?', id);
        run('DELETE FROM tests WHERE id=?', id);
      });
    },
    books: id => { found('books', id, 'Study book'); run('DELETE FROM books WHERE id=?', id); },
    chapterVideos(id) {
      const video = one('SELECT id, file_id AS fileId FROM chapter_videos WHERE id=?', id);
      if (!video) fail(404, 'Chapter video not found.');
      run('DELETE FROM chapter_videos WHERE id=?', id);
      rmSync(videoPath(video.fileId || video.id), { force: true });
    },
    videos: id => { found('videos', id, 'Video'); run('DELETE FROM videos WHERE id=?', id); },
    resources(id) {
      const resource = one('SELECT kind FROM resources WHERE id=?', id);
      if (!resource || resource.kind === 'free-tests') fail(404, 'Resource not found.');
      if (one('SELECT 1 FROM tests WHERE resource_id=?', id)) {
        fail(409, 'Remove the linked test before deleting this Current Affairs resource.');
      }
      affairs.remove(id);
      run('DELETE FROM resources WHERE id=?', id);
    },
    schedules: id => { found('schedules', id, 'Timetable session'); run('DELETE FROM schedules WHERE id=?', id); },
  };
  const managedType = type => Object.hasOwn(editors, type) ? type : fail(404, 'Content type not found.');
  api.put('/admin/published/:type/:id', async (req, res) => {
    const type = managedType(req.params.type);
    if (type === 'resources') {
      const resource = one('SELECT kind FROM resources WHERE id=?', req.params.id);
      if (!resource) fail(404, 'Resource not found.');
      if (resource.kind === 'current-affairs' || req.body?.uploadId !== undefined ||
          req.body?.downloadsEnabled !== undefined) {
        const result = await affairs.edit(req.params.id, req);
        run('UPDATE tests SET title=? WHERE resource_id=?', text(req.body?.title, 'Title', 120), req.params.id);
        return res.json(result);
      }
    }
    editors[type](req.params.id, req.body ?? {});
    res.sendStatus(204);
  });
  api.delete('/admin/published/:type/:id', (req, res) => {
    const result = removers[managedType(req.params.type)](req.params.id);
    res.json({ deleted: !result?.archived, archived: Boolean(result?.archived) });
  });
  api.get('/admin/support', (_req, res) => res.json(all(`SELECT t.id, s.phone, t.text FROM tickets t
    JOIN users s USING (uid) ORDER BY t.id DESC LIMIT 100`)));
  api.delete('/admin/support/:id', (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || run('DELETE FROM tickets WHERE id=?', id).changes === 0) {
      fail(404, 'Support request not found.');
    }
    res.sendStatus(204);
  });
  api.use((_req, res) => res.status(404).json({ error: 'API route not found.' }));
  try {
    const assetLinks = JSON.parse(readFileSync(new URL('../public/.well-known/assetlinks.json', import.meta.url), 'utf8'));
    app.get('/.well-known/assetlinks.json', (_req, res) => res.json(assetLinks));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  app.use(express.static(fileURLToPath(new URL('../public/', import.meta.url)), { dotfiles: 'ignore' }));
  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    const code = error.status;
    const status = Number.isInteger(code) && code >= 400 && code <= 599 ? code : 500;
    if (status === 500) console.error('Unhandled request error:', error.name, error.code);
    const message = error.type === 'entity.parse.failed' ? 'Invalid JSON body.' :
      status === 413 ? 'Request is too large.' : status < 500 || status === 503 ? error.message : 'Something went wrong.';
    res.status(status).json({ error: message });
  });
  return app;
}
