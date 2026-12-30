import { createHash, randomUUID } from 'node:crypto';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { defineSecret, defineString } from 'firebase-functions/params';
import { onRequest } from 'firebase-functions/v2/https';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { createProtectedPageRenderer, fail, importQuestions, pageCount, renderDemoPage, renderPage, renderUnmarkedPage, validateQuestions } from './documents.js';
import { sampleBookPdf, sampleCourses, sampleResources } from './sample-data.js';
import { registerVideoFileRoute, registerVideoRoutes } from './chapter-videos.js';
import { registerPublishedRoutes } from './published.js';
import { comingSoonCourses, courseCutoff, expiryInput, publishingMedia, requireActive, visibleCourses } from './publishing-media.js';
import {defaultHomeBanners, homeBanners} from './home-banners.js';
import { makeProtectedPdf, sendPdfDownload } from './protected-pdf.js';
import {createDocumentQueue, createFileCache} from './document-limits.js';
import { currentAffairs } from './current-affairs.js';
import { firebaseFreeMaterialWorkspace, freeMaterialFolders, registerWorkspaceRoutes } from './workspace-routes.js';
import { chapterInput, folderView, idInput, validateFolderSnapshot, validateItemFolder } from './workspace.js';
import { approvedCourseOrder, isPublicResourceTest, legacyCourseOrder } from './course-entitlements.js';
import { rankFirstAttempts } from './attempt-ranking.js';
import {registerVisibilityRoutes, visibilityInput} from './visibility.js';
import {courseAnalytics, emailInput} from './course-analytics.js';
import {buildQuestionPaperPdf, buildResultPdf, buildStudentResultsPdf} from './result-pdf.js';
import {courseTestView} from './course-test-view.js';
import {checkQuotedAmount, checkoutAmounts, couponCode, couponDiscount, firebaseCoupons, registerCouponAdmin} from './coupons.js';
import {firebaseAccountDeletion, registerDeletionAdmin, registerPublicDeletionRoutes, registerSelfDeletion} from './account-deletion.js';
import {currentReward, firebaseReferralReward, registerReferralRewardAdmin} from './referral-reward.js';
import {activeDevice, checkDevice, firebaseDeviceStore, registerDeviceAdmin, registerDeviceSession} from './device-session.js';
import {razorpayCheckoutFields, razorpayGateway, recoverablePayments, requireOrderAmount, requireRazorpay, requireValidSignature} from './razorpay.js';
import {createEmailOtpStore, createMailer, registerEmailOtpRoutes} from './email-otp.js';
import {welcomeEmail} from './email-templates.js';
import {allowedWhileIncomplete, canonicalEmail, canonicalMobile, canonicalPhone, incompleteProfileBody, missingProfileFields} from './profile.js';

initializeApp();

const db = getFirestore();
const bucket = getStorage().bucket();
const auth = getAuth();
const superAdminUsernames = new Set(['admin', 'khilraj']);
const isAdmin = (_uid, _phone, username = '') => superAdminUsernames.has(String(username).trim().toLowerCase());

async function ensureDefaultSuperAdmins(db, auth) {
  for (const username of superAdminUsernames) {
    const email = `${username}@accounts.mission-selection.invalid`;
    let user;
    try {
      user = await auth.getUserByEmail(email);
      await auth.updateUser(user.uid, {password: 'Ispl123#', displayName: username});
    } catch (error) {
      if (error.code !== 'auth/user-not-found') throw error;
      user = await auth.createUser({email, password: 'Ispl123#', displayName: username});
    }
    await db.collection('users').doc(user.uid).set({
      name: '',
      firstName: '',
      lastName: '',
      email,
      username,
      mobile: '',
      phone: '',
      disabled: false,
    }, {merge: true});
  }
}
const razorpayKeyIdParameter = defineString('RAZORPAY_KEY_ID', { default: '' });
const razorpayKeySecret = defineSecret('RAZORPAY_KEY_SECRET');
const firebaseProjectIdParameter = defineString('PUBLIC_PROJECT_ID', { default: '' });
const firebaseApiKeyParameter = defineString('PUBLIC_API_KEY', { default: '' });
const firebaseAuthDomainParameter = defineString('PUBLIC_AUTH_DOMAIN', { default: '' });

function parameterValue(parameter) {
  return parameter.value() || process.env[parameter.name] || '';
}

function text(value, label, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    fail(422, `${label} is required (maximum ${max} characters).`);
  }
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

async function buildReceiptPdf({student,order,course}) {
  const pdf=await PDFDocument.create(),regular=await pdf.embedFont(StandardFonts.Helvetica),bold=await pdf.embedFont(StandardFonts.HelveticaBold);
  const page=pdf.addPage([595,842]),blue=rgb(.05,.34,.72),muted=rgb(.38,.45,.54);
  page.drawText('MISSION SELECTION',{x:38,y:794,size:17,font:bold,color:blue});
  page.drawText('PAYMENT RECEIPT',{x:382,y:785,size:20,font:regular});
  page.drawText(`Receipt No.  MS-${String(order.id||'receipt').slice(0,8).toUpperCase()}`,{x:38,y:735,size:10,font:bold});
  page.drawText(`Date  ${new Date(order.reviewedAt||order.submittedAt).toLocaleDateString('en-IN',{timeZone:'Asia/Kolkata'})}`,{x:405,y:735,size:9,font:regular,color:muted});
  page.drawText('BILLED TO',{x:38,y:690,size:8,font:bold,color:muted});
  const billedName=typeof student?.name==='string'&&student.name.trim()?student.name.trim(): 'Student';
  const billedPhone=canonicalPhone(student)||'Mission Selection account';
  page.drawText(billedName,{x:38,y:668,size:12,font:bold});
  page.drawText(billedPhone,{x:38,y:648,size:10,font:regular,color:muted});
  page.drawRectangle({x:38,y:500,width:519,height:104,color:rgb(.96,.98,1),borderColor:rgb(.78,.86,.95),borderWidth:1});
  page.drawText(typeof course?.title==='string'&&course.title.trim()?course.title.trim(): 'Mission Selection Course',{x:55,y:545,size:12,font:bold});
  page.drawText(`INR ${(order.amount/100).toFixed(2)}`,{x:470,y:545,size:12,font:bold,color:blue});
  page.drawText(`Method  ${String(order.payment || '').startsWith('razorpay:') ? 'Razorpay (Online)' : 'UPI / Manual Approval'}`,{x:38,y:425,size:10,font:regular});
  page.drawText(`Transaction  ${order.transactionRef||'—'}`,{x:38,y:402,size:10,font:regular});
  page.drawText('Status  APPROVED',{x:38,y:379,size:10,font:bold,color:rgb(.05,.45,.28)});
  if (order.couponCode) {
    page.drawText(`Coupon ${order.couponCode} | Discount INR ${(order.discountAmount / 100).toFixed(2)}`,
      {x:38,y:350,size:10,font:regular,color:muted});
  }
  page.drawRectangle({x:0,y:0,width:595,height:48,color:blue});
  return Buffer.from(await pdf.save());
}

function idFor(...parts) {
  return createHash('sha256').update(parts.join('\0')).digest('base64url');
}

function referralCodeFor(uid) {
  return `MS${createHash('sha256').update(uid).digest('hex').slice(0, 6).toUpperCase()}`;
}

function value(snapshot) {
  return snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : null;
}

function byNewest(a, b) {
  return String(b.createdAt || b.submittedAt || '').localeCompare(String(a.createdAt || a.submittedAt || ''));
}

const CURRENT_AFFAIRS_COURSE_ID = 'public-current-affairs';
const FREE_TEST_COURSE_ID = 'public-free-tests';

function publicCourse(item) {
  return {
    id: item.id,
    title: item.title,
    description: item.description,
    price: item.price,
    downloadsEnabled: Boolean(item.downloadsEnabled),
    isVisible: item.isVisible !== false,
    images: item.images || [],
    expiresOn: item.expiresOn || '',
    expired: (courseCutoff(item.expiresOn) ?? Infinity) <= Date.now(),
  };
}

async function course(id) {
  const item = value(await db.collection('courses').doc(id).get());
  if (!item) fail(404, 'Course not found.');
  return item;
}

async function courseForSale(id) {
  const item = await course(id);
  if (item.publicLearning || item.archived || item.isVisible === false) fail(404, 'Course not found.');
  return item;
}

async function owned(uid, courseId) {
  const snapshot = await db.collection('orders').where('uid', '==', uid).where('course', '==', courseId).get();
  return snapshot.docs.map(value).some(approvedCourseOrder);
}

async function requirePurchase(user, courseId, allowAdmin = true) {
  const item = await course(courseId);
  if (item.publicLearning) fail(404, 'Course not found.');
  if (allowAdmin && user.admin) return null;
  if (item.archived) fail(404, 'Course not found.');
  const cutoff = requireActive(item);
  if (!await owned(user.uid, courseId)) {
    if (item.isVisible === false) fail(404, 'Course not found.');
    fail(403, 'Purchase this course to unlock it.');
  }
  return cutoff;
}

async function queryCollection(name) {
  return (await db.collection(name).get()).docs.map(value);
}

async function createWithId(collection, data) {
  const id = randomUUID();
  await db.collection(collection).doc(id).create({ ...data, createdAt: new Date().toISOString() });
  return id;
}

function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Content-Security-Policy': "frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
    });
    next();
  });

  const api = express.Router();
  app.use('/api', api);
  api.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  api.use(express.json({ limit: '1mb', inflate: false }));
  const emailOtpStore = createEmailOtpStore();
  const mailer = createMailer({
    host: process.env.SMTP_HOST, port: process.env.SMTP_PORT, username: process.env.SMTP_USERNAME,
    password: process.env.SMTP_PASSWORD, fromAddress: process.env.EMAIL_FROM_ADDRESS, fromName: process.env.EMAIL_FROM_NAME,
  });
  registerEmailOtpRoutes(api, {
    store: emailOtpStore,
    dummyLogin: false,
    smtpHost: process.env.SMTP_HOST,
    smtpPort: process.env.SMTP_PORT,
    smtpUsername: process.env.SMTP_USERNAME,
    smtpPassword: process.env.SMTP_PASSWORD,
    fromAddress: process.env.EMAIL_FROM_ADDRESS,
    fromName: process.env.EMAIL_FROM_NAME,
    validateSignup: async ({username, email}) => {
      const users = await db.collection('users').where('username', '==', username).limit(1).get();
      if (!users.empty) return {taken: true, field: 'username'};
      const emails = await db.collection('users').where('email', '==', email).limit(1).get();
      if (!emails.empty) return {taken: true, field: 'email'};
      try {
        const orphan = await auth.getUserByEmail(`${username}@accounts.mission-selection.invalid`);
        const orphanStudent = value(await db.collection('users').doc(orphan.uid).get());
        if (!orphanStudent) {
          await auth.deleteUser(orphan.uid);
        } else {
          return {taken: true, field: 'username'};
        }
      } catch (error) {
        if (error.code !== 'auth/user-not-found') throw error;
      }
      return null;
    },
    validateReset: async ({username, email}) => {
      const syntheticEmail = `${username}@accounts.mission-selection.invalid`;
      let authUser;
      try { authUser = await auth.getUserByEmail(syntheticEmail); }
      catch { return false; }
      const student = value(await db.collection('users').doc(authUser.uid).get());
      return student && String(student.email || '').toLowerCase() === email ?
        {firstName: student.firstName || String(student.name || '').split(/\s+/)[0] || ''} : false;
    },
  });
  api.post('/auth/password/reset', async (req, res) => {
    let challenge;
    try {
      challenge = emailOtpStore.consume(req.body?.challengeId);
    } catch (error) {
      return res.status(error.status || 403).json({error: error.message});
    }
    const username = String(req.body?.username || '').trim().toLowerCase();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,29}$/.test(username) || password.length < 8) {
      return res.status(422).json({error: 'Enter a valid username and password.'});
    }
    const snapshot = await db.collection('users').where('username', '==', username).limit(1).get();
    let doc = snapshot.empty ? null : snapshot.docs[0];
    let student = doc ? value(doc) : null;
    let uid = doc?.id || '';
    if (challenge.purpose !== 'reset') {
      return res.status(403).json({error: 'The OTP was not issued for password reset.'});
    }
    if (!student || String(student.email || '').toLowerCase() !== email) {
      return res.status(403).json({error: 'The OTP does not match this account.'});
    }
    if (!uid) {
      try {
        const authUser = await auth.getUserByEmail(`${username}@accounts.mission-selection.invalid`);
        uid = authUser.uid;
      } catch {
        return res.status(404).json({error: 'Account not found.'});
      }
    }
    await auth.updateUser(uid, {password});
    res.json({changed: true});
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
    windowMs: 60_000,
    limit: max,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many requests. Wait a minute and try again.' },
  });
  const authLimit = limit(120);
  const paymentLimit = limit(20);
  // Recovery runs at every sign-in, so it gets its own bucket and never consumes checkout budget.
  const recoveryLimit = limit(60);
  const coupons = firebaseCoupons(db, value);
  const accountDeletion = firebaseAccountDeletion({db, auth, value});
  const referralReward = firebaseReferralReward(db);
  const devices = firebaseDeviceStore({db, value});
  const gateway = () => razorpayGateway({
    keyId: parameterValue(razorpayKeyIdParameter),
    keySecret: razorpayKeySecret.value() || process.env.RAZORPAY_KEY_SECRET,
  });
  const demoLimit = limit(60);
  const processDocument = createDocumentQueue();
  const ebookFiles = createFileCache();
  const ebookDownloads = createFileCache();

  const login = async (req, res, next) => {
    const [scheme, token, extra] = (req.get('Authorization') || '').split(' ');
    if (scheme.toLowerCase() !== 'bearer' || !token || extra !== undefined) {
      fail(401, 'Sign in with your username and password.');
    }
    let decoded;
    try {
      decoded = await auth.verifyIdToken(token);
    } catch (error) {
      fail(401, 'Your sign-in expired or could not be verified.');
    }
    const email = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '';
    const username = email.endsWith('@accounts.mission-selection.invalid') ?
      email.slice(0, -'@accounts.mission-selection.invalid'.length) : '';
    const user = { uid: decoded.uid, email, username,
      provider: decoded.firebase?.sign_in_provider, authTime: decoded.auth_time };
    if (typeof user.uid !== 'string' || !user.uid || user.uid.length > 128 || user.provider !== 'password') {
      fail(403, 'Use a valid signed-in account.');
    }
    const userRef = db.collection('users').doc(user.uid);
    let student = value(await userRef.get());
    // Contact details come only from the users record; sign-in tokens never supply them.
    const contact = {};
    if (user.username && student?.username !== user.username) contact.username = user.username;
    if (student && canonicalMobile(student) && (student.mobile !== canonicalMobile(student) ||
        student.phone !== canonicalPhone(student))) {
      contact.mobile = canonicalMobile(student);
      contact.phone = canonicalPhone(student);
    }
    if (Object.keys(contact).length) {
      await userRef.set(contact, {merge: true});
      student = {...(student || {id: user.uid}), ...contact};
    }
    // Disabled accounts may still delete themselves.
    if (student?.disabled && !(req.method === 'DELETE' && req.path === '/me')) {
      return res.status(403).json({
        error: 'This account is disabled. Contact support to request reactivation.', code: 'account-disabled',
      });
    }
    const effectivePhone = canonicalPhone(student);
    const admin = isAdmin(user.uid, effectivePhone, student?.username || user.username);
    // Students may be signed in on one device at a time. Admins and account deletion are exempt.
    if (!admin && !(req.method === 'DELETE' && req.path === '/me')) {
      const refused = await checkDevice(devices, {
        uid: user.uid, header: req.get('X-Device-Id'), userAgent: req.get('User-Agent'),
        row: { deviceId: student?.deviceId, seenAt: student?.deviceSeenAt },
      });
      if (refused) return res.status(403).json(refused);
    }
    req.user = { uid: user.uid, phone: effectivePhone, admin, authTime: user.authTime };
    if (!admin && !allowedWhileIncomplete(req.method, req.path)) {
      const missing = missingProfileFields(student);
      if (missing.length) return res.status(403).json(incompleteProfileBody(missing));
    }
    next();
  };
  const admin = (req, _res, next) => {
    if (!req.user.admin) fail(403, 'Admin access required.');
    next();
  };
  api.get('/config', async (_req, res) => {
    const social = value(await db.collection('settings').doc('social').get());
    const { id: _id, ...socialConfig } = social || {};
    res.json({
      firebase: {
        projectId: parameterValue(firebaseProjectIdParameter),
        apiKey: parameterValue(firebaseApiKeyParameter),
        authDomain: parameterValue(firebaseAuthDomainParameter),
      },
      ebookDownloadBase: `https://asia-south1-${parameterValue(firebaseProjectIdParameter)}.cloudfunctions.net/api/api`,
      social: socialConfig,
      publishingMedia: true,
    });
  });
  api.get('/social', async (_req, res) => {
    const social = value(await db.collection('settings').doc('social').get());
    res.json(Object.fromEntries(['youtube', 'instagram', 'telegram'].map(key => [key, social?.[key] || ''])));
  });
  api.get('/courses', async (_req, res) => {
    res.json(visibleCourses(await queryCollection('courses')).sort(byNewest).map(publicCourse));
  });
  api.get('/ebooks', async (_req, res) => {
    res.json((await queryCollection('ebooks')).filter(book => !book.archived).sort(byNewest).map(book =>
      ({ id: book.id, title: book.title, description: book.description, price: book.price,
        pages: book.pages, demoPages: book.demoFile ? book.demoPages : 0, createdAt: book.createdAt })));
  });
  api.get('/ebooks/:id/demo', demoLimit, async (req, res) => {
    const book = value(await db.collection('ebooks').doc(req.params.id).get());
    if (!book?.demoFile || !book.demoPages || book.archived) fail(404, 'A demo is not available for this e-book.');
    res.json({ id: book.id, title: book.title, pages: book.demoPages });
  });
  api.get('/ebooks/:id/demo/pages/:page', demoLimit, async (req, res) => {
    const book = value(await db.collection('ebooks').doc(req.params.id).get());
    if (!book?.demoFile || !book.demoPages || book.archived) fail(404, 'A demo is not available for this e-book.');
    const page = Number(req.params.page);
    if (!Number.isInteger(page) || page < 1 || page > book.demoPages) fail(404, 'Page not found.');
    const [pdf] = await bucket.file(book.demoFile).download();
    res.type('png').send(await processDocument(() => renderDemoPage(pdf, page)));
  });
  api.get('/courses/:id/reviews', async (req, res) => {
    const selected = await course(req.params.id);
    if (selected.archived || selected.publicLearning) fail(404, 'Course not found.');
    const reviews = (await db.collection('reviews').where('course', '==', req.params.id).get()).docs.map(value);
    const output = await Promise.all(reviews.sort(byNewest).slice(0, 100).map(async review => {
      const student = value(await db.collection('users').doc(review.uid).get());
      const name = isAdmin(review.uid, canonicalPhone(student), student?.username) ? 'Admin' : (student?.name || 'Student');
      return { name, rating: review.rating, text: review.text };
    }));
    res.json(output);
  });
  api.get('/timetable', async (_req, res) => {
    const schedules = (await queryCollection('schedules')).sort((a, b) =>
      String(a.day || '').localeCompare(String(b.day || '')) ||
      String(a.startsAt || a.starts_at || '').localeCompare(String(b.startsAt || b.starts_at || '')));
    res.json(schedules);
  });
  api.get('/videos', async (_req, res) => {
    res.json((await queryCollection('videos')).filter(video => !video.course).sort(byNewest).map(video => ({
      id: video.id,
      title: video.title,
      description: video.description,
      videoId: video.videoId,
      courseTitle: '',
      createdAt: video.createdAt,
    })));
  });

  const media = publishingMedia(api, { bucket, processDocument });
  const comingSoonRef = db.collection('settings').doc('coming-soon-course');
  const comingSoon = comingSoonCourses(api, { media,
    read: async () => value(await comingSoonRef.get())?.image,
    save: image => comingSoonRef.set({ image }),
    remove: () => comingSoonRef.delete(),
  });
  const bannersRef = db.collection('settings').doc('home-banners');
  const banners = homeBanners(api, {media, processDocument,
    read: async () => (await bannersRef.get()).data()?.images ?? defaultHomeBanners,
    update: change => db.runTransaction(async tx => {
      const snapshot = await tx.get(bannersRef);
      const images = change(snapshot.data()?.images ?? defaultHomeBanners);
      tx.set(bannersRef, {images});
      return images;
    }),
  });
  const affairs = currentAffairs(api, { db, bucket, value, text, processDocument });
  registerVideoFileRoute(api, { db, bucket, value, requirePurchase, videoUser: async uid => {
    const student = value(await db.collection('users').doc(uid).get());
    const superAdmin = superAdminUsernames.has(String(student?.username || '').toLowerCase());
    const effectivePhone = canonicalPhone(student);
    if (!student || student.disabled) {
      fail(403, 'This account is unavailable or disabled.');
    }
    return { uid, phone: effectivePhone, admin: isAdmin(uid, effectivePhone, student.username) };
  } });
  registerPublicDeletionRoutes(api, accountDeletion, rateLimit({
    windowMs: 60 * 60_000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { error: 'Too many requests. Try again later.' },
  }));
  api.use(authLimit, login);
  registerSelfDeletion(api, accountDeletion);
  registerDeviceSession(api, devices);
  affairs.routes();
  api.get('/videos/accessible', async (req, res) => {
    const [videos, courses, orders] = await Promise.all([
      queryCollection('videos'), queryCollection('courses'),
      db.collection('orders').where('uid', '==', req.user.uid).get(),
    ]);
    const ownedCourses = new Set(orders.docs.map(value).filter(approvedCourseOrder).map(order => order.course));
    const courseMap = new Map(courses.map(item => [item.id, item]));
    res.json(videos.filter(video => {
      if (!video.course) return true;
      const selected = courseMap.get(video.course);
      return selected && !selected.publicLearning && (req.user.admin || !selected.archived) &&
        (req.user.admin || (ownedCourses.has(video.course) && (courseCutoff(selected.expiresOn) ?? Infinity) > Date.now()));
    }).sort(byNewest).map(video => ({id: video.id, title: video.title, description: video.description,
      videoId: video.videoId, courseTitle: courseMap.get(video.course)?.title || '', createdAt: video.createdAt})));
  });
  api.get('/me', async (req, res) => {
    const { uid, phone, admin: isAdmin } = req.user;
    const student = value(await db.collection('users').doc(uid).get());
    const cleanText = value => {
      const text = typeof value === 'string' ? value.trim() : '';
      return ['null', 'undefined'].includes(text.toLowerCase()) ? '' : text;
    };
    const firstName = cleanText(student?.firstName);
    const lastName = cleanText(student?.lastName);
    const cleanName = cleanText(student?.name) || [firstName, lastName].filter(Boolean).join(' ');
    const rawEmail = cleanText(student?.email);
    const cleanEmail = rawEmail.endsWith('@accounts.mission-selection.invalid') ? '' : rawEmail;
    const cleanUsername = cleanText(student?.username);
    const cleanMobile = canonicalMobile(student);
    if (student) {
      const stale = {};
      if (student.name !== cleanName) stale.name = cleanName;
      if (student.firstName !== firstName) stale.firstName = firstName;
      if (student.lastName !== lastName) stale.lastName = lastName;
      if (student.email !== cleanEmail) stale.email = cleanEmail;
      if (student.username !== cleanUsername) stale.username = cleanUsername;
      if (student.mobile !== cleanMobile) stale.mobile = cleanMobile;
      if (cleanMobile && student.phone !== `+91${cleanMobile}`) stale.phone = `+91${cleanMobile}`;
      if (Object.keys(stale).length) await db.collection('users').doc(uid).set(stale, {merge: true});
    }
    const orders = (await db.collection('orders').where('uid', '==', uid).get()).docs.map(value);
    const purchased = orders.filter(approvedCourseOrder);
    const selectedCourses = await Promise.all(purchased.map(order => db.collection('courses').doc(order.course).get()));
    const missingFields = isAdmin ? [] : missingProfileFields({ name: cleanName, firstName, lastName,
      mobile: cleanMobile, email: cleanEmail });
    res.json({
      uid,
      name: cleanName,
      firstName,
      lastName,
      email: cleanEmail,
      username: cleanUsername,
      mobile: cleanMobile,
      phone,
      admin: isAdmin,
      profileComplete: missingFields.length === 0,
      missingFields,
      examPreference: student?.examPreference || '',
      examPreferences: student?.examPreferences || (student?.examPreference ?
        student.examPreference.split(',').map(item => item.trim()).filter(Boolean) : []),
      purchases: purchased.filter((_, index) => {
        const selected = value(selectedCourses[index]);
        return selected && !selected.archived;
      }).map(order => order.course),
    });
  });
  api.put('/me', async (req, res) => {
    const ref = db.collection('users').doc(req.user.uid);
    const student = value(await ref.get()) || {};
    const cleanText = value => {
      const text = typeof value === 'string' ? value.trim() : '';
      return ['null', 'undefined'].includes(text.toLowerCase()) ? '' : text;
    };
    const username = cleanText(student.username) ||
      (req.body?.username === undefined ? '' : String(req.body.username).trim().toLowerCase());
    const mobile = req.body?.mobile === undefined ? canonicalMobile(student) :
      String(req.body.mobile).replace(/\D/g, '');
    const existingEmail = cleanText(student.email);
    const email = req.body?.email === undefined ? existingEmail :
      emailInput(req.body.email);
    const finalEmail = email.endsWith('@accounts.mission-selection.invalid') ? '' : email;
    if (req.body?.username !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._-]{2,29}$/.test(username)) {
      fail(422, 'Enter a valid username.');
    }
    if (req.body?.mobile !== undefined && !/^[6-9]\d{9}$/.test(mobile)) {
      fail(422, 'Enter a valid mobile number.');
    }
    if (req.body?.email !== undefined) {
      const duplicates = await db.collection('users')
        .where('email', '==', email).limit(2).get();
      if (duplicates.docs.some(doc => doc.id !== req.user.uid)) {
        fail(409, 'This email address is already registered.');
      }
    }
    const firstName = req.body?.firstName === undefined ? student.firstName || '' :
      text(req.body.firstName, 'First name', 50);
    const lastName = req.body?.lastName === undefined ? student.lastName || '' :
      text(req.body.lastName, 'Last name', 50);
    const fallbackName = `${firstName} ${lastName}`.trim();
    const updates = {
      name: fallbackName || (req.body?.name === undefined ? student.name || '' : text(req.body.name, 'Name', 100)),
      firstName,
      lastName,
      email,
      username,
      mobile,
      phone: /^[6-9]\d{9}$/.test(mobile) ? `+91${mobile}` : student.phone || '',
      examPreferences: req.body?.examPreferences === undefined ? examPreferences(
        student.examPreferences || (student.examPreference ? student.examPreference.split(',') : [])) :
        examPreferences(req.body.examPreferences),
    };
    updates.examPreference = updates.examPreferences.join(',');
    if (!req.user.admin) {
      const missing = missingProfileFields({ ...updates, email: finalEmail });
      if (missing.length) return res.status(422).json({ ...incompleteProfileBody(missing),
        error: 'First name, last name, mobile number and email are required.' });
    }
    await ref.set(updates, { merge: true });
    // The welcome email goes out once, when the sign-up profile first becomes complete.
    if (mailer && !req.user.admin && !student.welcomeEmailSentAt && finalEmail && missingProfileFields(student).length) {
      try {
        await mailer.send(finalEmail, welcomeEmail({ name: firstName || updates.name, email: finalEmail, username }));
        await ref.set({ welcomeEmailSentAt: new Date().toISOString() }, { merge: true });
      } catch (error) {
        console.error('Welcome email failed:', error.code || error.message);
      }
    }
    res.json({...updates, email: finalEmail, username: cleanText(username), mobile: cleanText(mobile)});
  });
  api.post('/me/disable', async (req, res) => {
    await db.collection('users').doc(req.user.uid).set(
      { disabled: true, deviceId: '', deviceSeenAt: '', deviceName: '' }, { merge: true });
    res.sendStatus(204);
  });
  api.get('/referral', async (req, res) => {
    const referralRef = db.collection('referrals').doc(req.user.uid);
    const referral = await db.runTransaction(async transaction => {
      const existing = value(await transaction.get(referralRef));
      if (existing) return existing;
      const code = referralCodeFor(req.user.uid);
      const duplicate = (await transaction.get(
        db.collection('referrals').where('code', '==', code).limit(1),
      )).docs.map(value)[0];
      if (duplicate) fail(409, 'Unable to generate a unique referral code. Contact support.');
      const created = { uid: req.user.uid, code, referredBy: '', credits: 0 };
      transaction.create(referralRef, created);
      return { id: req.user.uid, ...created };
    });
    res.json({
      code: referral.code,
      referred_by: referral.referredBy || referral.referred_by || '',
      credits: referral.credits || 0,
      rewardAmount: await currentReward(referralReward),
    });
  });
  api.post('/referral/apply', async (req, res) => {
    const referralRef = db.collection('referrals').doc(req.user.uid);
    const ownCode = referralCodeFor(req.user.uid);
    const reward = await currentReward(referralReward);
    await db.runTransaction(async transaction => {
      const mine = value(await transaction.get(referralRef));
      if (mine?.referredBy || mine?.referred_by) {
        fail(409, 'A referral code is already linked to your account.');
      }
      const code = text(req.body?.code, 'Referral code', 20).toUpperCase();
      const matching = (await transaction.get(
        db.collection('referrals').where('code', '==', code),
      )).docs.map(value);
      const referrer = matching.find(item => item.uid !== req.user.uid);
      if (!referrer) fail(422, 'Enter a valid referral code from another student.');
      if (!mine) {
        const duplicateOwnCode = (await transaction.get(
          db.collection('referrals').where('code', '==', ownCode).limit(1),
        )).docs.map(value)[0];
        if (duplicateOwnCode) fail(409, 'Unable to generate a unique referral code. Contact support.');
      }
      transaction.set(referralRef, {
        uid: req.user.uid,
        code: mine?.code || ownCode,
        referredBy: referrer.uid,
        credits: mine?.credits || 0,
      }, { merge: true });
      transaction.set(db.collection('referrals').doc(referrer.uid), {
        credits: (referrer.credits || 0) + reward,
      }, { merge: true });
    });
    res.sendStatus(204);
  });
  api.get('/courses/:id', async (req, res) => {
    const selected = await course(req.params.id);
    const { id } = selected;
    await requirePurchase(req.user, id);
    const rawTests = (await db.collection('tests').where('course', '==', id).get()).docs.map(value).sort(byNewest).reverse();
    const completed = (await db.collection('attempts').where('uid', '==', req.user.uid)
      .where('course', '==', id).get()).docs.map(value);
    const firstByTest = new Map();
    for (const attempt of [...completed].sort((a, b) =>
      String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.id).localeCompare(String(b.id)))) {
      if (!firstByTest.has(attempt.test)) firstByTest.set(attempt.test, attempt);
    }
    const tests = rawTests.filter(item => req.user.admin || item.isVisible !== false)
      .map(item => courseTestView(item, firstByTest.get(item.id)));
    const books = (await db.collection('books').where('course', '==', id).get()).docs.map(value)
      .sort((a, b) => `${a.subject || ''}${a.chapter || ''}`.localeCompare(`${b.subject || ''}${b.chapter || ''}`))
      .map(item => ({ id: item.id, title: item.title, folderId: item.folderId ?? null, pages: item.pages,
        subject: item.subject || 'General', chapter: item.chapter ?? 'Chapter 1', images: item.images || [] }));
    const videos = (await db.collection('chapterVideos').where('course', '==', id).get()).docs.map(value).sort(byNewest)
      .map(({ id, title, subject, chapter, type, size, folderId }) => ({ id, title, subject, chapter, type, size, folderId: folderId ?? null }));
    const folders = (await db.collection('courseFolders').where('course', '==', id).get()).docs.map(value).map(folderView);
    const messages = (await db.collection('messages').where('course', '==', id).get()).docs.map(value).sort(byNewest).slice(0, 100);
    const namedMessages = await Promise.all(messages.map(async message => {
      const student = value(await db.collection('users').doc(message.uid).get());
      const name = isAdmin(message.uid, canonicalPhone(student), student?.username) ? 'Admin' : (student?.name || 'Student');
      return { name, text: message.text };
    }));
    res.json({ downloadsEnabled: Boolean(selected.downloadsEnabled), tests, books, videos, folders, messages: namedMessages.reverse() });
  });
  api.get('/my-courses', async (req, res) => {
    const orders = (await db.collection('orders').where('uid', '==', req.user.uid).get()).docs.map(value)
      .filter(approvedCourseOrder);
    const items = await Promise.all([...new Set(orders.map(order => order.course))].map(id =>
      db.collection('courses').doc(id).get()));
    res.json(items.map(value).filter(item => item && !item.publicLearning && !item.archived)
      .sort(byNewest).map(publicCourse));
  });
  api.post('/courses/:id/messages', async (req, res) => {
    const { id } = await course(req.params.id);
    await requirePurchase(req.user, id);
    const messageId = randomUUID();
    await db.collection('messages').doc(messageId).create({
      course: id,
      uid: req.user.uid,
      text: text(req.body?.text, 'Message', 1000),
      createdAt: new Date().toISOString(),
    });
    res.sendStatus(204);
  });
  api.put('/courses/:id/reviews', async (req, res) => {
    const { id } = await course(req.params.id);
    await requirePurchase(req.user, id, false);
    const rating = req.body?.rating;
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) fail(422, 'Choose a rating from 1 to 5.');
    const reviewRef = db.collection('reviews').doc(idFor(id, req.user.uid));
    const data = {
      course: id,
      uid: req.user.uid,
      rating,
      text: text(req.body?.text, 'Review', 1000),
      createdAt: new Date().toISOString(),
    };
    await db.runTransaction(async transaction => {
      const snapshot = await transaction.get(reviewRef);
      transaction[snapshot.exists ? 'set' : 'create'](reviewRef, data);
    });
    res.sendStatus(204);
  });
  api.post('/support', async (req, res) => {
    const id = randomUUID();
    await db.collection('tickets').doc(id).create({
      uid: req.user.uid,
      text: text(req.body?.text, 'Support request', 2000),
      createdAt: new Date().toISOString(),
    });
    res.sendStatus(204);
  });
  api.get('/courses/:id/payment', async (req, res) => {
    const selected = await courseForSale(req.params.id);
    requireActive(selected);
    const { id, price } = selected;
    const snapshot = await db.collection('orders').where('uid', '==', req.user.uid).where('course', '==', id).get();
    const orders = snapshot.docs.map(value);
    const item = orders.find(approvedCourseOrder) ||
      orders.find(order => order.paymentStatus === 'pending' || legacyCourseOrder(order)) || orders[0];
    const referral = value(await db.collection('referrals').doc(req.user.uid).get());
    const couponList = await coupons.list();
    const now = Date.now();
    const couponAvailable = (await Promise.all(couponList
      .filter(coupon => coupon.enabled && now >= Date.parse(coupon.startsAt) &&
        now < Date.parse(coupon.endsAt) && coupon.usedCount < coupon.maxUsers)
      .map(coupon => coupons.read(coupon.code, req.user.uid))))
      .some(redemption => !redemption.used);
    res.json({
      downloadsEnabled: Boolean(selected.downloadsEnabled),
      amount: price,
      credits: referral?.credits || 0,
      onlinePayment: Boolean(gateway()),
      couponAvailable,
      order: item ? {
        id: item.id,
        amount: item.amount,
        status: legacyCourseOrder(item) ? 'pending' : item.paymentStatus,
        reference: item.transactionRef || (legacyCourseOrder(item) ? item.payment : ''),
        note: item.paymentNote,
        reviewNote: item.reviewNote,
        submittedAt: item.submittedAt,
      } : null,
    });
  });
  api.post('/courses/:id/checkout', paymentLimit, async (req, res) => {
    const course = await courseForSale(req.params.id);
    requireActive(course);
    const code = req.body?.couponCode ? couponCode(req.body.couponCode) : '';
    const redemption = code ? await coupons.read(code, req.user.uid) : null;
    const discount = code ? couponDiscount(redemption.coupon, redemption.used, course.price) : 0;
    const referral = value(await db.collection('referrals').doc(req.user.uid).get());
    const totals = checkoutAmounts(course.price, discount, Number(referral?.credits || 0), req.body?.useCredits);
    res.json({...totals, couponCode: code});
  });
  // Only purchases fully covered by a coupon or referral credits come here; every payment is made through Razorpay.
  api.post('/courses/:id/payment', paymentLimit, async (req, res) => {
    const selected = await courseForSale(req.params.id);
    requireActive(selected);
    const { id } = selected;
    const { uid } = req.user;
    const code = req.body?.couponCode ? couponCode(req.body.couponCode) : '';
    const submittedAt = new Date().toISOString();
    const orderId = idFor(uid, id);
    const orders = db.collection('orders');
    const orderRef = orders.doc(orderId);
    const referralRef = db.collection('referrals').doc(uid);
    let result;
    await db.runTransaction(async transaction => {
      const [orderSnapshots, referralSnapshot, courseSnapshot] = await Promise.all([
        transaction.get(orders.where('uid', '==', uid).where('course', '==', id)),
        transaction.get(referralRef), transaction.get(db.collection('courses').doc(id)),
      ]);
      const currentCourse = value(courseSnapshot);
      if (!currentCourse || currentCourse.archived || currentCourse.isVisible === false) fail(404, 'Course not found.');
      requireActive(currentCourse);
      const { price } = currentCourse;
      const existingOrders = orderSnapshots.docs.map(value);
      const existing = existingOrders.find(approvedCourseOrder) ||
        existingOrders.find(order => order.paymentStatus === 'pending' || legacyCourseOrder(order)) || existingOrders[0];
      const currentOrderRef = existing ? orders.doc(existing.id) : orderRef;
      const referral = value(referralSnapshot);
      if (approvedCourseOrder(existing)) {
        fail(409, 'You already own this course.');
      }
      if (existing?.paymentStatus === 'pending' || legacyCourseOrder(existing)) {
        throw Object.assign(new Error('A payment request is already waiting for admin review.'), { status: 409 });
      }
      const redemption = code ? await coupons.read(code, uid, transaction) : null;
      const discount = code ? couponDiscount(redemption.coupon, redemption.used, price) : 0;
      const totals = checkoutAmounts(price, discount, Number(referral?.credits || 0), req.body?.useCredits);
      const {amount: amountDue, creditsUsed} = totals;
      checkQuotedAmount(req.body?.expectedAmount, amountDue);
      if (amountDue > 0) fail(409, 'Pay online with Razorpay to purchase this course.');
      if (creditsUsed) transaction.update(referralRef, { credits: Number(referral.credits) - creditsUsed });
      if (code) coupons.reserve(transaction, code, uid, currentOrderRef.id, redemption.coupon);
      result = {
        id: currentOrderRef.id, ...totals, couponCode: code,
        status: 'approved',
        reference: code ? 'COUPON' : 'CREDITS', submittedAt,
      };
      transaction.set(currentOrderRef, {
        uid,
        course: id,
        amount: amountDue,
        originalAmount: price,
        couponCode: code,
        discountAmount: discount,
        creditsUsed,
        payment: `free:${currentOrderRef.id}`,
        paymentStatus: result.status,
        transactionRef: result.reference,
        paymentNote: '',
        reviewNote: '',
        submittedAt,
        reviewedAt: submittedAt,
        reviewedBy: 'system',
        createdAt: existing?.createdAt || submittedAt,
      });
    });
    res.status(201).json(result);
  });
  api.post('/create-order', paymentLimit, async (req, res) => {
    const razorpay = requireRazorpay(gateway());
    if (typeof req.body?.courseId !== 'string' || !req.body.courseId) fail(422, 'Choose a course to purchase.');
    const selected = await courseForSale(req.body.courseId);
    requireActive(selected);
    const { uid } = req.user;
    const existingOrders = (await db.collection('orders').where('uid', '==', uid).where('course', '==', selected.id).get())
      .docs.map(value);
    if (existingOrders.some(approvedCourseOrder)) fail(409, 'You already own this course.');
    if (existingOrders.some(order => order.paymentStatus === 'pending' || legacyCourseOrder(order))) {
      fail(409, 'A payment request is already waiting for admin review.');
    }
    // An earlier checkout may have been paid without the app hearing back; unlock it instead of charging twice.
    if ((await recoverRazorpayPayments(razorpay, uid, {courseId: selected.id})).courses) {
      fail(409, 'You already own this course.');
    }
    const code = req.body?.couponCode ? couponCode(req.body.couponCode) : '';
    const redemption = code ? await coupons.read(code, uid) : null;
    const discount = code ? couponDiscount(redemption.coupon, redemption.used, selected.price) : 0;
    const referral = value(await db.collection('referrals').doc(uid).get());
    const totals = checkoutAmounts(selected.price, discount, Number(referral?.credits || 0), req.body?.useCredits);
    checkQuotedAmount(req.body?.expectedAmount, totals.amount);
    requireOrderAmount(totals.amount);
    const order = await razorpay.createOrder({ amount: totals.amount, notes: { uid, course: selected.id } });
    await db.collection('razorpayOrders').doc(order.id).create({
      uid, course: selected.id, amount: totals.amount, originalAmount: selected.price, creditsUsed: totals.creditsUsed,
      couponCode: code, discountAmount: totals.discountAmount, status: 'created', paymentId: '',
      createdAt: new Date().toISOString(),
    });
    res.status(201).json({ order_id: order.id, amount: order.amount, currency: order.currency,
      key_id: razorpay.keyId, description: selected.title });
  });
  api.post('/cancel-payment', paymentLimit, async (req, res) => {
    const orderId = req.body?.orderId;
    if (typeof orderId !== 'string' || !orderId) fail(400, 'Payment order is missing.');
    const refs = [
      db.collection('razorpayOrders').doc(orderId),
      db.collection('razorpayEbookOrders').doc(orderId),
    ];
    for (const ref of refs) {
      await db.runTransaction(async transaction => {
        const snapshot = await transaction.get(ref);
        const pending = value(snapshot);
        if (pending?.uid === req.user.uid && pending.status === 'created') {
          transaction.update(ref, {status: 'cancelled', cancelledAt: new Date().toISOString()});
        }
      });
    }
    res.json({success: true, status: 'cancelled'});
  });
  api.post('/verify-payment', paymentLimit, async (req, res) => {
    const razorpay = requireRazorpay(gateway());
    const fields = razorpayCheckoutFields(req.body);
    requireValidSignature(razorpay, fields);
    await approveCourseRazorpayPayment(req.user.uid, fields.orderId, fields.paymentId);
    res.json({ success: true, status: 'approved' });
  });
  async function approveCourseRazorpayPayment(uid, orderId, paymentId) {
    const pendingRef = db.collection('razorpayOrders').doc(orderId);
    const orders = db.collection('orders');
    const referralRef = db.collection('referrals').doc(uid);
    await db.runTransaction(async transaction => {
      const pending = value(await transaction.get(pendingRef));
      if (!pending || pending.uid !== uid) fail(404, 'Payment order not found.');
      if (pending.status === 'paid') {
        if (pending.paymentId !== paymentId) fail(409, 'This order was already paid with a different payment.');
        return;
      }
      if (pending.couponCode) {
        const redemption = await coupons.read(pending.couponCode, uid, transaction);
        couponDiscount(redemption.coupon, redemption.used, pending.originalAmount);
      }
      const [orderSnapshots, referralSnapshot, redemption] = await Promise.all([
        transaction.get(orders.where('uid', '==', uid).where('course', '==', pending.course)),
        transaction.get(referralRef),
        pending.couponCode ? coupons.read(pending.couponCode, uid, transaction) : null,
      ]);
      if (pending.couponCode) {
        const coupon = redemption?.coupon;
        couponDiscount(coupon, redemption?.used, pending.originalAmount);
      }
      const existingOrders = orderSnapshots.docs.map(value);
      const now = new Date().toISOString();
      if (!existingOrders.some(approvedCourseOrder)) {
        const existing = existingOrders.find(order => order.paymentStatus === 'pending' || legacyCourseOrder(order)) ||
          existingOrders[0];
        const orderRef = existing ? orders.doc(existing.id) : orders.doc(idFor(uid, pending.course));
        if (pending.creditsUsed) {
          const credits = Number(value(referralSnapshot)?.credits || 0);
          transaction.set(referralRef, { credits: Math.max(credits - pending.creditsUsed, 0) }, { merge: true });
        }
        if (redemption?.coupon && !redemption.used) coupons.reserve(transaction, pending.couponCode, uid, orderRef.id, redemption.coupon);
        transaction.set(orderRef, {
          uid, course: pending.course, amount: pending.amount, originalAmount: pending.originalAmount,
          couponCode: pending.couponCode, discountAmount: pending.discountAmount, creditsUsed: pending.creditsUsed,
          payment: `razorpay:${paymentId}`, paymentStatus: 'approved', transactionRef: paymentId,
          paymentNote: 'Razorpay', reviewNote: '', submittedAt: now, reviewedAt: now, reviewedBy: 'razorpay',
          createdAt: existing?.createdAt || now,
        });
      }
      transaction.update(pendingRef, { status: 'paid', paymentId, paidAt: now });
    });
  }
  // Reconciles orders whose money was captured by Razorpay but whose in-app confirmation never arrived.
  async function recoverRazorpayPayments(razorpay, uid, {courseId = '', ebookId = ''} = {}) {
    const [courseSnapshots, ebookSnapshots] = await Promise.all([
      ebookId ? {docs: []} : db.collection('razorpayOrders').where('uid', '==', uid).get(),
      courseId ? {docs: []} : db.collection('razorpayEbookOrders').where('uid', '==', uid).get(),
    ]);
    const candidates = recoverablePayments([
      ...courseSnapshots.docs.map(value).filter(order => !courseId || order.course === courseId)
        .map(order => ({...order, kind: 'course'})),
      ...ebookSnapshots.docs.map(value).filter(order => !ebookId || order.ebook === ebookId)
        .map(order => ({...order, kind: 'ebook'})),
    ]);
    const recovered = {courses: 0, ebooks: 0};
    for (const pending of candidates) {
      const payment = await razorpay.capturedPayment(pending.id);
      if (!payment) continue;
      try {
        if (pending.kind === 'course') {
          await approveCourseRazorpayPayment(uid, pending.id, payment.id);
          recovered.courses++;
        } else {
          await approveEbookRazorpayPayment(uid, pending.id, payment.id);
          recovered.ebooks++;
        }
      } catch (error) {
        console.error('Payment recovery failed:', pending.id, error.message);
      }
    }
    return recovered;
  }
  api.post('/recover-payments', recoveryLimit, async (req, res) => {
    const razorpay = requireRazorpay(gateway());
    const recovered = await recoverRazorpayPayments(razorpay, req.user.uid);
    res.json({recovered: recovered.courses + recovered.ebooks, ...recovered});
  });
  api.get('/ebooks/:id/payment', async (req, res) => {
    const book = value(await db.collection('ebooks').doc(req.params.id).get());
    if (!book || book.archived) fail(404, 'E-book not found.');
    const orders = (await db.collection('ebookOrders').where('uid', '==', req.user.uid)
      .where('ebook', '==', book.id).limit(1).get()).docs.map(value);
    const item = orders[0];
    const couponList = await coupons.list();
    const now = Date.now();
    const couponAvailable = (await Promise.all(couponList
      .filter(coupon => coupon.enabled && now >= Date.parse(coupon.startsAt) &&
        now < Date.parse(coupon.endsAt) && coupon.usedCount < coupon.maxUsers)
      .map(coupon => coupons.read(coupon.code, req.user.uid))))
      .some(redemption => !redemption.used);
    res.json({
      amount: Number.isSafeInteger(book.price) && book.price >= 0 ? book.price : 0,
      onlinePayment: Boolean(gateway()),
      couponAvailable,
      order: item ? { id: item.id, amount: item.amount, status: item.paymentStatus,
        reference: item.transactionRef, note: item.paymentNote, reviewNote: item.reviewNote,
        submittedAt: item.submittedAt } :
        { id: '', amount: Number.isSafeInteger(book.price) ? book.price : 0,
          status: 'none', reference: '', note: '', reviewNote: '', submittedAt: '' },
    });
  });
  api.post('/ebooks/:id/checkout', paymentLimit, async (req, res) => {
    const book = value(await db.collection('ebooks').doc(req.params.id).get());
    if (!book || book.archived) fail(404, 'E-book not found.');
    const code = req.body?.couponCode ? couponCode(req.body.couponCode) : '';
    const redemption = code ? await coupons.read(code, req.user.uid) : null;
    const discount = code ? couponDiscount(redemption.coupon, redemption.used, book.price) : 0;
    const totals = checkoutAmounts(book.price, discount, 0, false);
    res.json({...totals, couponCode: code});
  });
  api.post('/ebooks/:id/razorpay-order', paymentLimit, async (req, res) => {
    const razorpay = requireRazorpay(gateway());
    const bookRef = db.collection('ebooks').doc(req.params.id);
    const book = value(await bookRef.get());
    if (!book || book.archived) fail(404, 'E-book not found.');
    const {uid} = req.user;
    const orders = db.collection('ebookOrders');
    const orderQuery = orders.where('uid', '==', uid).where('ebook', '==', book.id);
    const existing = (await orderQuery.get()).docs.map(value);
    if (existing.some(order => order.paymentStatus === 'approved')) fail(409, 'You already own this e-book.');
    if (existing.some(order => order.paymentStatus === 'pending')) fail(409, 'A payment request is already waiting for admin review.');
    // An earlier checkout may have been paid without the app hearing back; unlock it instead of charging twice.
    if ((await recoverRazorpayPayments(razorpay, uid, {ebookId: book.id})).ebooks) {
      fail(409, 'You already own this e-book.');
    }
    const code = req.body?.couponCode ? couponCode(req.body.couponCode) : '';
    const redemption = code ? await coupons.read(code, uid) : null;
    const discount = code ? couponDiscount(redemption.coupon, redemption.used, book.price) : 0;
    const totals = checkoutAmounts(book.price, discount, 0, false);
    checkQuotedAmount(req.body?.expectedAmount, totals.amount);
    requireOrderAmount(totals.amount);
    const order = await razorpay.createOrder({amount: totals.amount, notes: {uid, ebook: book.id}});
    await db.runTransaction(async transaction => {
      const [bookSnapshot, orderSnapshots] = await Promise.all([transaction.get(bookRef), transaction.get(orderQuery)]);
      const current = value(bookSnapshot);
      if (!current || current.archived) fail(404, 'E-book not found.');
      checkQuotedAmount(totals.amount, totals.amount);
      const latest = orderSnapshots.docs.map(value);
      if (latest.some(item => item.paymentStatus === 'approved')) fail(409, 'You already own this e-book.');
      if (latest.some(item => item.paymentStatus === 'pending')) fail(409, 'A payment request is already waiting for admin review.');
      transaction.create(db.collection('razorpayEbookOrders').doc(order.id), {
        uid, ebook: book.id, amount: totals.amount, originalAmount: book.price,
        couponCode: code, discountAmount: totals.discountAmount, status: 'created', paymentId: '',
        createdAt: new Date().toISOString(),
      });
    });
    res.status(201).json({order_id: order.id, amount: order.amount, currency: order.currency,
      key_id: razorpay.keyId, description: book.title});
  });
  api.post('/ebooks/razorpay-verify', paymentLimit, async (req, res) => {
    const razorpay = requireRazorpay(gateway());
    const fields = razorpayCheckoutFields(req.body);
    requireValidSignature(razorpay, fields);
    await approveEbookRazorpayPayment(req.user.uid, fields.orderId, fields.paymentId);
    res.json({success: true, status: 'approved'});
  });
  async function approveEbookRazorpayPayment(uid, orderId, paymentId) {
    const pendingRef = db.collection('razorpayEbookOrders').doc(orderId);
    const orders = db.collection('ebookOrders');
    await db.runTransaction(async transaction => {
      const pending = value(await transaction.get(pendingRef));
      if (!pending || pending.uid !== uid) fail(404, 'Payment order not found.');
      if (pending.status === 'paid') {
        if (pending.paymentId !== paymentId) fail(409, 'This order was already paid with a different payment.');
        return;
      }
      const snapshots = await transaction.get(orders.where('uid', '==', uid).where('ebook', '==', pending.ebook));
      const existing = snapshots.docs.map(value);
      const now = new Date().toISOString();
      if (!existing.some(order => order.paymentStatus === 'approved')) {
        const previous = existing.find(order => order.paymentStatus === 'pending') || existing[0];
        const ref = orders.doc(previous?.id || idFor(uid, `ebook-${pending.ebook}`));
        if (pending.couponCode) {
          const redemption = await coupons.read(pending.couponCode, uid, transaction);
          couponDiscount(redemption.coupon, redemption.used, pending.originalAmount);
          if (!redemption.used) coupons.reserve(transaction, pending.couponCode, uid, ref.id, redemption.coupon);
        }
        transaction.set(ref, {
          uid, ebook: pending.ebook, amount: pending.amount, transactionRef: paymentId,
          paymentNote: 'Razorpay', payment: `razorpay:${paymentId}`, paymentStatus: 'approved',
          reviewNote: '', submittedAt: now, reviewedAt: now, reviewedBy: 'razorpay',
          createdAt: previous?.createdAt || now,
        });
      }
      transaction.update(pendingRef, {status: 'paid', paymentId, paidAt: now});
    });
  }
  // E-books are paid only through Razorpay; manual UPI proof is no longer accepted.
  api.post('/ebooks/:id/payment', (_req, res) => {
    res.status(410).json({ error: 'E-books are purchased online with Razorpay.' });
  });
  api.get('/ebook-orders', async (req, res) => {
    const rows = (await db.collection('ebookOrders').where('uid', '==', req.user.uid).get()).docs
      .map(value).sort(byNewest);
    res.json(rows.map(order => ({ id: order.id, ebook: order.ebook, amount: order.amount,
      status: order.paymentStatus, reviewNote: order.reviewNote, submittedAt: order.submittedAt })));
  });
  async function ownedEbook(req, id) {
    const book = value(await db.collection('ebooks').doc(id).get());
    if (!book || (book.archived && !req.user.admin)) fail(404, 'E-book not found.');
    if (!req.user.admin) {
      const order = await db.collection('ebookOrders').where('uid', '==', req.user.uid)
        .where('ebook', '==', id).where('paymentStatus', '==', 'approved').limit(1).get();
      if (order.empty || !order.docs.map(value)[0].payment) {
        fail(403, 'Purchase and wait for approval to unlock this e-book.');
      }
    }
    return book;
  }
  api.get('/ebooks/:id/pages/:page', async (req, res) => {
    const book = await ownedEbook(req, req.params.id);
    const page = Number(req.params.page);
    if (!Number.isInteger(page) || page < 1 || page > book.pages) fail(404, 'Page not found.');
    const path = book.pdfFile || `ebooks/${book.id}.pdf`;
    const pdf = await ebookFiles(path, async () => (await bucket.file(path).download())[0]);
    res.type('png').send(await processDocument(() => renderPage(pdf, page, req.user.phone)));
  });
  api.get('/ebooks/:id/download', async (req, res) => {
    const book = await ownedEbook(req, req.params.id);
    const path = book.pdfFile || `ebooks/${book.id}.pdf`;
    const key = JSON.stringify([path, book.pages, req.user.uid, req.user.phone]);
    const pdf = await ebookDownloads(key, async () => {
      const started = Date.now();
      console.info('E-book export started', {ebookId: book.id, pages: book.pages});
      const source = await ebookFiles(path, async () => (await bucket.file(path).download())[0]);
      const result = await makeProtectedPdf(source, book.pages, req.user.phone, renderPage, true, processDocument,
        createProtectedPageRenderer);
      console.info('E-book export completed', {
        ebookId: book.id, pages: book.pages, bytes: result.length, durationMs: Date.now() - started,
      });
      return result;
    });
    const filename = `${book.title.replace(/[^a-z0-9 ._-]+/gi, '_') || 'E-book'}.pdf`;
    if (req.query.downloadUrl === '1') {
      const exportKey = createHash('sha256').update(key).digest('hex');
      const file = bucket.file(`ebook-exports/${exportKey}.pdf`);
      if (!(await file.exists())[0]) {
        await file.save(pdf, {
          resumable: true,
          contentType: 'application/pdf',
          metadata: {cacheControl: 'private, no-store'},
        });
      }
      const [url] = await file.getSignedUrl({
        action: 'read',
        expires: Date.now() + 15 * 60 * 1000,
        version: 'v4',
        responseDisposition: `attachment; filename="${filename.replace(/"/g, '')}"`,
      });
      res.json({url});
      return;
    }
    res.type('pdf').attachment(filename).send(pdf);
  });

  async function freeMaterial(id) {
    const item = value(await db.collection('freeMaterials').doc(id).get());
    if (!item) fail(404, 'Free study material not found.');
    return item;
  }
  const freeMaterialView = item => ({
    id: item.id, title: item.title, pages: item.pages, downloadsEnabled: Boolean(item.downloadsEnabled),
    folderId: item.folderId ?? null, createdAt: item.createdAt, updatedAt: item.updatedAt || item.createdAt,
  });
  const freeWorkspace = firebaseFreeMaterialWorkspace({db, bucket, value, view: freeMaterialView});
  const freeFoldersApi = freeMaterialFolders(api, freeWorkspace);
  freeFoldersApi.publicRoutes();
  api.get('/free-materials', async (_req, res) => {
    const items = await queryCollection('freeMaterials');
    res.json(items.sort(byNewest).map(freeMaterialView));
  });
  api.get('/free-materials/:id', async (req, res) => res.json(freeMaterialView(await freeMaterial(req.params.id))));
  api.get('/free-materials/:id/pages/:page', async (req, res) => {
    const item = await freeMaterial(req.params.id);
    const page = Number(req.params.page);
    if (!Number.isSafeInteger(page) || page < 1 || page > item.pages) fail(404, 'Page not found.');
    const [pdf] = await bucket.file(item.pdfFile).download();
    const png = await processDocument(() => item.downloadsEnabled ?
      renderUnmarkedPage(pdf, page) : renderPage(pdf, page, req.user.phone));
    res.type('png').send(png);
  });
  api.get('/free-materials/:id/download', async (req, res) => {
    const item = await freeMaterial(req.params.id);
    if (!item.downloadsEnabled) fail(403, 'Downloading this material is disabled.');
    const [pdf] = await bucket.file(item.pdfFile).download();
    res.type('pdf').attachment(`${item.title.replace(/[^a-z0-9 ._-]+/gi, '_')}.pdf`).send(pdf);
  });

  async function test(id) {
    const item = value(await db.collection('tests').doc(id).get());
    if (!item || item.deleting) fail(404, 'Test not found.');
    return item;
  }
  async function requireTestAccess(user, item, existing = '') {
    if (item.isVisible === false && !user.admin) {
      const active = existing ? await db.collection('examSessions').where('uid', '==', user.uid)
        .where('test', '==', item.id).where('active', '==', true).limit(1).get() : null;
      const completed = existing === 'history' && (!active || active.empty) ?
        await db.collection('attempts').where('uid', '==', user.uid).where('test', '==', item.id).limit(1).get() : null;
      if ((!active || active.empty) && (!completed || completed.empty)) fail(404, 'Test not found.');
    }
    if (item.course === FREE_TEST_COURSE_ID) {
      if (!item.published && !user.admin) fail(404, 'Test not found.');
      return;
    }
    if (isPublicResourceTest(item.course, item.resourceId)) {
      const resource = value(await db.collection('resources').doc(item.resourceId).get());
      if (!resource || resource.kind !== 'current-affairs') fail(404, 'Current Affairs resource not found.');
      return;
    }
    await requirePurchase(user, item.course);
  }
  api.get('/free-tests', async (req, res) => {
    const [snapshot, attempts] = await Promise.all([
      db.collection('tests').where('course', '==', FREE_TEST_COURSE_ID).get(),
      db.collection('attempts').where('uid', '==', req.user.uid).get(),
    ]);
    const mine = attempts.docs.map(value);
    res.json(snapshot.docs.map(value).filter(item => item.published && !item.deleting && item.isVisible !== false).sort(byNewest).map(item => {
      const testAttempts = mine.filter(attempt => attempt.test === item.id);
      const first = testAttempts
        .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || a.id.localeCompare(b.id))[0];
      return {id: item.id, title: item.title, questionCount: item.questions.length,
        durationMinutes: item.durationMinutes, marksPerQuestion: item.marksPerQuestion,
        live: Boolean(item.live), attemptsLimit: item.attemptsLimit, attempts: testAttempts.length,
        startsAt: item.startsAt, expiresAt: item.expiresAt,
        firstAttempt: first ? {score: first.score, maxMarks: first.maxMarks || first.total} : null};
    }));
  });
  api.get('/tests/:id', async (req, res) => {
    const item = await test(req.params.id);
    await requireTestAccess(req.user, item, 'active');
    const attempts = (await db.collection('attempts').where('uid', '==', req.user.uid)
      .where('test', '==', item.id).get()).size;
    const now = Date.now();
    const starts = Date.parse(item.startsAt);
    const expires = Date.parse(item.expiresAt);
    if (item.live && Number.isFinite(starts) && now < starts) {
      const timeZone = item.course !== CURRENT_AFFAIRS_COURSE_ID ? {timeZone: 'Asia/Kolkata'} : undefined;
      fail(423, `This live test opens on ${new Date(starts).toLocaleString('en-IN', timeZone)}.`);
    }
    const limited = Boolean(item.live) && (!Number.isFinite(expires) || now <= expires);
    const attemptsLimit = item.live ? (item.attemptsLimit || 2) : Infinity;
    if (limited && attempts >= attemptsLimit) {
      fail(409, `You have used ${attemptsLimit} attempts. Unlimited attempts open after the live window ends.`);
    }
    const sections = [...new Set(item.questions.map(question => question.section || 'General'))];
    res.json({
      title: item.title,
      live: Boolean(item.live),
      startsAt: item.startsAt || '',
      expiresAt: item.expiresAt || '',
      resourceId: item.resourceId || null,
      durationMinutes: item.durationMinutes || 90,
      attempts,
      attemptsLimit: item.live ? attemptsLimit : 0,
      limited,
      marksPerQuestion: item.marksPerQuestion || 1,
      negativeMark: item.negativeMark || 0,
      questionPaperDownload: Boolean(item.questionPaperDownload), completedAttempt: attempts > 0,
      sections,
      questions: item.questions.map(({ prompt, options, section, questionNumber }) => ({
        prompt, options, section: section || 'General',
        ...(questionNumber === undefined ? {} : {questionNumber}),
      })),
    });
  });
  api.post('/tests/:id/start', async (req, res) => {
    const item = await test(req.params.id);
    await requireTestAccess(req.user, item, 'active');
    const attempts = (await db.collection('attempts').where('uid', '==', req.user.uid)
      .where('test', '==', item.id).get()).size;
    const nowMs = Date.now();
    const starts = Date.parse(item.startsAt);
    const expires = Date.parse(item.expiresAt);
    if (item.live && Number.isFinite(starts) && nowMs < starts) {
      fail(423, 'This live test has not opened yet.');
    }
    const limited = Boolean(item.live) && (!Number.isFinite(expires) || nowMs <= expires);
    const attemptsLimit = item.live ? (item.attemptsLimit || 2) : Infinity;
    if (limited && attempts >= attemptsLimit) {
      fail(409, `You have used ${attemptsLimit} attempts. Unlimited attempts open after the live window ends.`);
    }
    const outcome = await db.runTransaction(async tx => {
      const [current, active] = await Promise.all([
        tx.get(db.collection('tests').doc(item.id)),
        tx.get(db.collection('examSessions').where('uid', '==', req.user.uid)
          .where('test', '==', item.id).where('active', '==', true).limit(1)),
      ]);
      if (!current.exists || current.data().deleting ||
          (current.data().course === FREE_TEST_COURSE_ID && !current.data().published && !req.user.admin)) {
        fail(404, 'Test not found.');
      }
      if (!active.empty) {
        const session = value(active.docs[0]);
        return {existing: true, id: session.id, startedAt: session.startedAt,
          answers: Array.isArray(session.answers) ? session.answers : [],
          marked: Array.isArray(session.marked) ? session.marked : []};
      }
      if (current.data().isVisible === false && !req.user.admin) fail(404, 'Test not found.');
      const id = randomUUID();
      const startedAt = new Date().toISOString();
      tx.create(db.collection('examSessions').doc(id), {
        uid: req.user.uid, test: item.id, startedAt, answers: [], marked: [], active: true,
      });
      return {existing: false, id, startedAt};
    });
    const {existing, ...session} = outcome;
    res.status(existing ? 200 : 201).json(session);
  });
  api.put('/tests/:id/progress', async (req, res) => {
    const item = await test(req.params.id);
    await requireTestAccess(req.user, item, 'active');
    const active = await db.collection('examSessions').where('uid', '==', req.user.uid)
      .where('test', '==', req.params.id).where('active', '==', true).limit(1).get();
    if (active.empty) fail(409, 'Start the test before saving progress.');
    if (Date.now() >= Date.parse(active.docs[0].data().startedAt) + (item.durationMinutes || 90) * 60_000) {
      fail(409, 'The test time has expired.');
    }
    await active.docs[0].ref.update({
      answers: req.body?.answers || [],
      marked: req.body?.marked || [],
    });
    res.sendStatus(204);
  });
  api.post('/tests/:id/submit', async (req, res) => {
    const item = await test(req.params.id);
    await requireTestAccess(req.user, item, 'active');
    const { answers } = req.body ?? {};
    const questions = item.questions;
    if (!Array.isArray(answers) || answers.length !== questions.length ||
        answers.some((answer, index) => answer !== null &&
          (!Number.isInteger(answer) || answer < 0 || answer >= questions[index].options.length))) {
      fail(422, 'Provide one valid answer or null per question.');
    }
    const active = await db.collection('examSessions').where('uid', '==', req.user.uid)
      .where('test', '==', item.id).where('active', '==', true).limit(1).get();
    if (active.empty) fail(409, 'Start the test before submitting.');
    const session = value(active.docs[0]);
    const maxSeconds = (item.durationMinutes || 90) * 60;
    const elapsed = Math.max(0, Math.floor((Date.now() - Date.parse(session.startedAt)) / 1000));
    const timedOut = elapsed >= maxSeconds;
    const savedAnswers = timedOut ? session.answers : answers;
    const finalAnswers = Array.isArray(savedAnswers) && savedAnswers.length === questions.length ?
      savedAnswers : timedOut ? questions.map(() => null) : answers;
    const marks = item.marksPerQuestion || 1;
    const penalty = item.negativeMark || 0;
    const correct = questions.filter((question, index) => finalAnswers[index] === question.answer).length;
    const wrong = questions.filter((question, index) =>
      finalAnswers[index] !== null && finalAnswers[index] !== question.answer).length;
    const score = Math.max(0, correct * marks - wrong * penalty);
    const total = questions.length * marks;
    const sectionScores = Object.values(questions.reduce((groups, question, index) => {
      const name = question.section || 'General';
      const current = groups[name] ||= {
        section: name, correct: 0, wrong: 0, unanswered: 0, score: 0, total: 0,
      };
      current.total += marks;
      if (finalAnswers[index] === null) current.unanswered++;
      else if (finalAnswers[index] === question.answer) {
        current.correct++;
        current.score += marks;
      } else {
        current.wrong++;
        current.score -= penalty;
      }
      current.score = Math.max(0, current.score);
      return groups;
    }, {}));
    const result = {
      score,
      total,
      correct,
      wrong,
      unanswered: questions.length - correct - wrong,
      maxMarks: total,
      negative: penalty,
      elapsedSeconds: Math.min(elapsed, maxSeconds),
      sectionScores,
      timedOut,
      questionPaperDownload: Boolean(item.questionPaperDownload),
      correctAnswers: questions.map(question => question.answer),
    };
    const attemptId = randomUUID();
    await db.runTransaction(async tx => {
      const [current, currentSession, prior] = await Promise.all([
        tx.get(db.collection('tests').doc(item.id)), tx.get(active.docs[0].ref),
        tx.get(db.collection('attempts').where('uid', '==', req.user.uid).where('test', '==', item.id)),
      ]);
      if (!current.exists || current.data().deleting ||
          (current.data().course === FREE_TEST_COURSE_ID && !current.data().published && !req.user.admin)) {
        fail(404, 'Test not found.');
      }
      if (!currentSession.exists || !currentSession.data().active) fail(409, 'Start the test before submitting.');
      const latest = prior.docs.map(value).reduce((max, entry) =>
        Math.max(max, Date.parse(entry.createdAt) || 0), 0);
      tx.create(db.collection('attempts').doc(attemptId), {
        uid: req.user.uid, course: item.course, test: item.id, title: item.title,
        score, total: questions.length, answers: finalAnswers, hasReviewQuestions: true, maxMarks: total, negative: wrong * penalty,
        elapsedSeconds: Math.min(elapsed, maxSeconds), sectionScores, createdAt: new Date(Math.max(Date.now(), latest + 1)).toISOString(),
      });
      tx.create(db.collection('attemptReviews').doc(attemptId), {questions});
      tx.update(active.docs[0].ref, { active: false });
    });
    res.json({...result, attemptId});
  });
  api.get('/attempts/:id/result.pdf', async (req, res) => {
    const attempt = value(await db.collection('attempts').doc(req.params.id).get());
    if (!attempt || attempt.uid !== req.user.uid) fail(404, 'Test result not found.');
    const [selectedTest, selectedCourse, student] = await Promise.all([
      test(attempt.test), course(attempt.course), db.collection('users').doc(req.user.uid).get(),
    ]);
    await requireTestAccess(req.user, selectedTest, 'history');
    const linkedResource = selectedTest.resourceId ?
      value(await db.collection('resources').doc(selectedTest.resourceId).get()) : null;
    const savedReview = attempt.hasReviewQuestions ?
      value(await db.collection('attemptReviews').doc(req.params.id).get()) : null;
    if (attempt.hasReviewQuestions && !Array.isArray(savedReview?.questions)) {
      throw new Error('The saved question review is unavailable.');
    }
    const questions = savedReview ? savedReview.questions : selectedTest.questions;
    const answers = attempt.answers || [];
    if (attempt.sectionScores?.length) {
      for (const key of ['correct', 'wrong', 'unanswered']) {
        attempt[key] = attempt.sectionScores.reduce((sum, section) => sum + section[key], 0);
      }
    } else {
      attempt.correct = questions.filter((question,index) => answers[index] === question.answer).length;
      attempt.wrong = questions.filter((question,index) => Number.isInteger(answers[index]) && answers[index] !== question.answer).length;
      attempt.unanswered = questions.length - attempt.correct - attempt.wrong;
    }
    const ranked = (await db.collection('attempts').where('test','==',attempt.test).get()).docs.map(value)
      .filter(item => !selectedTest.live || Date.parse(item.createdAt) <= Date.parse(selectedTest.expiresAt));
    const rank = rankFirstAttempts(ranked).find(item => item.uid === req.user.uid)?.rank;
    const pdf = await processDocument(() => buildResultPdf({student:{...value(student), phone:req.user.phone}, attempt,
        course: linkedResource ? {...selectedCourse, title: linkedResource.title} : selectedCourse,
        test:selectedTest, rank, questions, answers, legacyQuestions: !attempt.hasReviewQuestions}));
    await sendPdfDownload(req, res, pdf, `${selectedTest.title}-result.pdf`,
      {pageCount, renderPage: renderUnmarkedPage, processDocument});
  });
  api.get('/courses/:id/receipt.pdf', async (req, res) => {
    const snapshots = (await db.collection('orders').where('uid','==',req.user.uid).where('course','==',req.params.id).get()).docs.map(value);
    const order = snapshots.find(approvedCourseOrder);
    if (!order) fail(404, 'Approved purchase receipt not found.');
    const [selectedCourse, student] = await Promise.all([course(req.params.id), db.collection('users').doc(req.user.uid).get()]);
    await sendPdfDownload(req, res,
      await buildReceiptPdf({student:{...value(student), phone:req.user.phone}, order, course:selectedCourse}),
      `${selectedCourse.title}-receipt.pdf`, {pageCount, renderPage: renderUnmarkedPage, processDocument});
  });
  api.get('/receipts', async (req, res) => {
    const orders = (await db.collection('orders').where('uid','==',req.user.uid).get()).docs.map(value)
      .filter(approvedCourseOrder);
    res.json(await Promise.all(orders.map(async order => {
      const selected = value(await db.collection('courses').doc(order.course).get());
      return {id: order.id, course: order.course, title: selected?.title || 'Course',
        amount: order.amount, reference: order.transactionRef,
        reviewedAt: order.reviewedAt, submittedAt: order.submittedAt};
    })).then(rows => rows.sort((a,b) =>
      String(b.reviewedAt || b.submittedAt).localeCompare(String(a.reviewedAt || a.submittedAt)))));
  });
  api.get('/tests/:id/question-paper.pdf', async (req, res) => {
    const item = await test(req.params.id);
    await requireTestAccess(req.user, item, 'history');
    if (!item.questionPaperDownload) fail(403, 'Question paper download is disabled by the admin.');
    const attempt = await db.collection('attempts').where('uid', '==', req.user.uid)
      .where('test', '==', item.id).limit(1).get();
    if (attempt.empty) fail(403, 'Complete your first test attempt before downloading the question paper.');
    const pdf = await processDocument(() => buildQuestionPaperPdf(item, req.user.phone));
    await sendPdfDownload(req, res, pdf, `${item.title.replace(/[^a-z0-9 ._-]+/gi, '_')}-question-paper.pdf`,
      {pageCount, renderPage: renderUnmarkedPage, processDocument});
  });
  api.get('/tests/:id/leaderboard', async (req, res) => {
    const item = await test(req.params.id);
    await requireTestAccess(req.user, item, 'history');
    if (!item.live) fail(404, 'Leaderboard is available for live tests only.');
    const expires = Date.parse(item.expiresAt);
    if (!Number.isFinite(expires) || Date.now() < expires) {
      fail(423, 'The leaderboard will unlock when the live test window ends.');
    }
    const snapshots = (await db.collection('attempts').where('test', '==', item.id).get()).docs.map(value)
      .filter(attempt => Date.parse(attempt.createdAt) <= expires);
    const rows = [];
    for (const entry of rankFirstAttempts(snapshots)) {
      const student = value(await db.collection('users').doc(entry.uid).get());
      const name = student?.name || 'Student';
      rows.push({rank: entry.rank, name,
        score: entry.score, maxMarks: entry.maxMarks, elapsedSeconds: entry.elapsedSeconds,
        attempts: snapshots.filter(attempt => attempt.uid === entry.uid).length,
        isCurrentUser: entry.uid === req.user.uid});
    }
    res.json({title: item.title, expiresAt: item.expiresAt, resourceId: item.resourceId || null, participants: rows.length,
      rows, mine: rows.find(row => row.isCurrentUser) || null});
  });
  api.get('/progress', async (req, res) => {
    const attempts = (await db.collection('attempts').where('uid', '==', req.user.uid).get()).docs
      .map(value).sort(byNewest).slice(0, 100);
    const linkedTests = new Map((await queryCollection('tests')).filter(item => item.resourceId)
      .map(item => [item.id, item.resourceId]));
    const total = attempts.reduce((sum, item) => sum + item.total, 0);
    const correct = attempts.reduce((sum, item) => sum + item.score, 0);
    const output = await Promise.all(attempts.map(async attempt => ({
      ...attempt,
      courseTitle: linkedTests.has(attempt.test) ? 'Current Affairs' :
        value(await db.collection('courses').doc(attempt.course).get())?.title || 'Mission',
    })));
    const courses = Object.values(output.reduce((groups, item) => {
      const entry = groups[item.course] ||= { course: item.course, title: item.courseTitle, attempts: 0, correct: 0, total: 0, best: 0 };
      entry.attempts++;
      entry.correct += item.score;
      entry.total += item.total;
      entry.best = Math.max(entry.best, Math.round(item.score / item.total * 100));
      entry.accuracy = Math.round(entry.correct / entry.total * 100);
      return groups;
    }, {}));
    const trend = output.slice(0, 10).reverse().map(item => ({
      label: new Date(item.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }),
      value: Math.round(item.score / item.total * 100),
      title: item.title,
    }));
    res.json({ attempts: output, summary: {
      attempts: attempts.length, questions: total, correct, accuracy: total ? Math.round(correct / total * 100) : 0,
      best: attempts.length ? Math.max(...attempts.map(item => Math.round(item.score / item.total * 100))) : 0,
      courses: courses.length,
    }, courses, trend });
  });
  api.get('/notifications', async (req, res) => {
    const orders = (await db.collection('orders').where('uid', '==', req.user.uid).get()).docs.map(value)
      .sort(byNewest).slice(0, 50);
    const paymentNotices = (await Promise.all(orders.map(async order => {
      const selected = value(await db.collection('courses').doc(order.course).get());
      if (selected?.archived) return null;
      const title = typeof selected?.title === 'string' && selected.title.trim() ? selected.title : 'Course';
      return {
        id: `payment-${order.id}`,
        title: order.paymentStatus === 'approved' ? `${title === 'null' ? 'Course' : title} is unlocked` :
          order.paymentStatus === 'rejected' ? `${title === 'null' ? 'Course' : title} payment needs attention` :
          `${title === 'null' ? 'Course' : title} payment is under review`,
        body: order.paymentStatus === 'rejected' ? order.reviewNote : order.paymentStatus === 'approved' ?
          'Your mission, tests and books are ready.' : 'The admin is verifying your UPI transaction.',
        href: `#course/${order.course}`,
        date: order.submittedAt,
        unread: order.paymentStatus === 'pending',
      };
    }))).filter(Boolean);
    const courses = await queryCollection('courses');
    const visibleCourses = new Set(courses.filter(item => !item.archived).map(item => item.id));
    const owned = new Set(orders.filter(order => approvedCourseOrder(order) && visibleCourses.has(order.course)).map(order => order.course));
    const liveTests = (await db.collection('tests').where('live', '==', true).get()).docs.map(value)
      .filter(test => !test.deleting && test.isVisible !== false && owned.has(test.course) && (!test.expiresAt || Date.parse(test.expiresAt) > Date.now()))
      .sort((a, b) => String(a.startsAt).localeCompare(String(b.startsAt))).slice(0, 20)
      .map(test => ({
        id: `live-test-${test.id}`,
        title: `Live mock test: ${test.title}`,
        body: `Scheduled ${new Date(test.startsAt).toLocaleString('en-IN')}.`,
        href: `#course/${test.course}`,
        date: test.startsAt,
        unread: Date.parse(test.startsAt) > Date.now(),
      }));
    res.json([...liveTests, ...paymentNotices].sort((a, b) => String(b.date).localeCompare(String(a.date))));
  });
  api.get('/content/:kind', async (req, res) => {
    if (!['current-affairs', 'pyqs', 'syllabus'].includes(req.params.kind)) fail(404, 'Content not found.');
    const resources = (await db.collection('resources').where('kind', '==', req.params.kind).get()).docs.map(value);
    const linkedTests = req.params.kind === 'current-affairs' ?
      (await queryCollection('tests')).filter(item => item.resourceId && !item.deleting &&
        (req.user.admin || item.isVisible !== false)) : [];
    const attempts = req.params.kind === 'current-affairs' ?
      (await db.collection('attempts').where('uid', '==', req.user.uid)
        .where('course', '==', CURRENT_AFFAIRS_COURSE_ID).get()).docs.map(value) : [];
    const firstByTest = new Map();
    for (const attempt of attempts.sort((a, b) =>
      String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.id).localeCompare(String(b.id)))) {
      if (!firstByTest.has(attempt.test)) firstByTest.set(attempt.test, attempt);
    }
    const testsByResource = new Map(linkedTests.map(item => [item.resourceId, {
      id: item.id, title: item.title, live: Boolean(item.live),
      startsAt: item.startsAt || '', expiresAt: item.expiresAt || '',
      firstAttempt: firstByTest.has(item.id) ? {score: firstByTest.get(item.id).score,
        maxMarks: firstByTest.get(item.id).maxMarks || firstByTest.get(item.id).total} : null,
    }]));
    res.json(resources.map(item => ({
      ...item,
      ...(testsByResource.has(item.id) ? {test: testsByResource.get(item.id)} : {}),
    })).sort((a, b) => String(b.publishedAt || b.createdAt).localeCompare(String(a.publishedAt || a.createdAt))));
  });
  api.get('/books/:id/pages/:page', async (req, res) => {
    const book = value(await db.collection('books').doc(req.params.id).get());
    if (!book) fail(404, 'Book not found.');
    await requirePurchase(req.user, book.course);
    const selectedCourse = await course(book.course);
    const page = Number(req.params.page);
    if (!Number.isSafeInteger(page) || page < 1 || page > book.pages) fail(404, 'Page not found.');
    let pdf;
    try {
      [pdf] = await bucket.file(book.pdfFile || `books/${book.id}.pdf`).download();
    } catch (error) {
      console.error('Book storage download failed', { book: book.id, message: error.message, code: error.code });
      throw error;
    }
    let png;
    try {
      png = await processDocument(() => selectedCourse.downloadsEnabled ?
        renderUnmarkedPage(pdf, page) : renderPage(pdf, page, req.user.phone));
    } catch (error) {
      console.error('Book render failed', { book: book.id, page, message: error.message, stack: error.stack });
      throw error;
    }
    res.type('png').send(png);
  });
  api.get('/books/:id/pages/:page/download', () => fail(403, 'Save this book inside the app instead.'));
  api.get('/books/:id/download', async (req, res) => {
    const book = value(await db.collection('books').doc(req.params.id).get());
    if (!book) fail(404, 'Book not found.');
    await requirePurchase(req.user, book.course);
    const selectedCourse = await course(book.course);
    if (!selectedCourse.downloadsEnabled) fail(403, 'Downloading this book is disabled.');
    const [pdf] = await bucket.file(book.pdfFile || `books/${book.id}.pdf`).download();
    res.type('pdf').attachment(`${book.title.replace(/[^a-z0-9 ._-]+/gi, '_')}.pdf`).send(pdf);
  });

  api.use('/admin', admin);
  registerCouponAdmin(api, coupons);
  registerReferralRewardAdmin(api, referralReward);
  registerDeviceAdmin(api, devices);
  registerDeletionAdmin(api, accountDeletion, { isAdminPhone: () => false,
    isAdminAccount: (_uid, username) => superAdminUsernames.has(String(username || '').toLowerCase()) });
  api.get('/admin/courses', async (req, res) => {
    res.json((await queryCollection('courses')).filter(item => !item.publicLearning &&
      (!item.archived || req.query.includeArchived === '1'))
      .sort(byNewest).map(item => ({...publicCourse(item), archived: Boolean(item.archived)})));
  });
  registerWorkspaceRoutes(api, { db, bucket, value, course });
  api.get('/admin/analytics', async (_req, res) => {
    const [users, courses, orders, ebookOrders, attempts, liveTests] = await Promise.all([
      queryCollection('users'), queryCollection('courses'), queryCollection('orders'),
      queryCollection('ebookOrders'),
      queryCollection('attempts'), db.collection('tests').where('live', '==', true).get(),
    ]);
    const approved = orders.filter(approvedCourseOrder);
    const since = Date.now() - 86_400_000;
    const liveRows = await Promise.all(liveTests.docs.map(value).map(async row => {
      const results = attempts.filter(attempt => attempt.test === row.id);
      const average = results.length ? Math.round(results.reduce((sum, result) =>
        sum + (Number(result.score || 0) / Number(result.maxMarks || 1) * 100), 0) / results.length * 10) / 10 : 0;
      return {id: row.id, title: row.title, startsAt: row.startsAt, expiresAt: row.expiresAt,
        users: new Set(results.map(result => result.uid)).size, attempts: results.length, average};
    }));
    res.json({
      users: users.filter(student => !student.deleted).length, courses: courses.filter(item => !item.publicLearning && !item.archived).length,
      purchases: approved.length + ebookOrders.filter(order => Boolean(order.payment)).length,
      revenue: approved.reduce((sum, order) => sum + Number(order.amount || 0), 0) +
        ebookOrders.filter(order => Boolean(order.payment)).reduce((sum, order) => sum + Number(order.amount || 0), 0),
      attempts24h: attempts.filter(item => Date.parse(item.createdAt) >= since).length,
      attempts: attempts.length, liveTests: liveRows,
    });
  });
  api.get('/admin/tests/:id/results', async (req, res) => {
    const selected = await test(req.params.id);
    const snapshots = await db.collection('attempts').where('test', '==', selected.id).get();
    const results = await Promise.all(snapshots.docs.map(value).map(async result => {
      const student = value(await db.collection('users').doc(result.uid).get());
      return {...result, name: student?.name || 'Student', phone: canonicalPhone(student)};
    }));
    res.json({test: {id: selected.id, title: selected.title, live: Boolean(selected.live),
      startsAt: selected.startsAt, expiresAt: selected.expiresAt, durationMinutes: selected.durationMinutes,
      attemptsLimit: selected.attemptsLimit}, results: results.sort(byNewest)});
  });
  api.get('/admin/tests/:id/results.pdf', async (req, res) => {
    const selected = await test(req.params.id);
    const snapshots = await db.collection('attempts').where('test', '==', selected.id).get();
    const entries = await Promise.all(snapshots.docs.map(value).map(async result => {
      const student = value(await db.collection('users').doc(result.uid).get());
      return {...result, name: student?.name || 'Student'};
    }));
    const finalRows = rankFirstAttempts(entries.filter(result =>
      !selected.live || Date.parse(result.createdAt) <= Date.parse(selected.expiresAt)));
    const pdf = await processDocument(() => buildStudentResultsPdf(selected, finalRows));
    await sendPdfDownload(req, res, pdf, `${selected.title}-results.pdf`,
      {pageCount, renderPage: renderUnmarkedPage, processDocument});
  });
  api.get('/admin/payments/:id/receipt.pdf', async (req, res) => {
    const order = value(await db.collection('orders').doc(req.params.id).get());
    if (!order) fail(404, 'Payment request not found.');
    if (!order.payment || order.paymentStatus !== 'approved') fail(403, 'Receipt is available only for approved payments.');
    const [selectedCourse, student] = await Promise.all([
      course(order.course), db.collection('users').doc(order.uid).get(),
    ]);
    await sendPdfDownload(req, res, await buildReceiptPdf({student:value(student)||{}, order, course:selectedCourse}),
      `${selectedCourse.title}-receipt.pdf`, {pageCount, renderPage: renderUnmarkedPage, processDocument});
  });
  api.get('/admin/courses/:id/analytics', async (req, res) => {
    const selected = await course(req.params.id);
    if (selected.publicLearning) fail(404, 'Course not found.');
    const orders = (await db.collection('orders').where('course', '==', selected.id).get()).docs.map(value);
    const users = new Map(await Promise.all([...new Set(orders.map(order => order.uid))].map(async uid =>
      [uid, value(await db.collection('users').doc(uid).get()) || {}])));
    res.json(courseAnalytics(selected, orders.map(order => {
      const student = users.get(order.uid);
      return {...order, name: student.name, email: canonicalEmail(student), phone: canonicalPhone(student)};
    }), req.query));
  });
  media.adminRoutes();
  comingSoon.adminRoutes();
  banners.adminRoutes();
  registerVideoRoutes(api, { db, bucket, value, text, course, requirePurchase });
  registerPublishedRoutes(api, { db, bucket, value, text, byNewest, queryCollection, media, affairs });
  registerVisibilityRoutes(api, {update: async (type, id, isVisible) => {
    const ref = db.collection(type).doc(id);
    await db.runTransaction(async tx => {
      const item = value(await tx.get(ref));
      if (!item || (type === 'courses' && item.publicLearning)) fail(404, 'Published item not found.');
      tx.update(ref, {isVisible});
    });
  }});
  affairs.adminRoutes();
  api.post('/admin/videos', async (req, res) => {
    const input = String(req.body?.url || '');
    let videoId = '';
    try {
      const url = new URL(input);
      if (url.hostname === 'youtu.be') videoId = url.pathname.slice(1).split('/')[0];
      else if (url.hostname.endsWith('youtube.com')) videoId =
        url.searchParams.get('v') || url.pathname.split('/').filter(Boolean).at(-1);
    } catch { /* Invalid URL rejected below. */ }
    if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) fail(422, 'Enter a valid YouTube video URL.');
    const selectedCourse = typeof req.body?.course === 'string' ? req.body.course : '';
    if (selectedCourse) await course(selectedCourse);
    const id = await createWithId('videos', {
      title: text(req.body?.title, 'Video title', 120),
      description: text(req.body?.description, 'Description', 1000),
      videoId, course: selectedCourse,
    });
    res.status(201).json({ id, videoId });
  });
  api.get('/admin/users', async (_req, res) => {
    res.json((await queryCollection('users')).filter(student => !student.deleted).sort((a, b) =>
      String(a.name || a.phone).localeCompare(String(b.name || b.phone))).slice(0, 500)
      .map(student => ({
        uid: student.id,
        name: student.name || [student.firstName, student.lastName].filter(Boolean).join(' ') || '',
        firstName: student.firstName || '',
        lastName: student.lastName || '',
        username: student.username || '',
        email: canonicalEmail(student),
        phone: canonicalPhone(student),
        mobile: student.mobile || '',
        admin: superAdminUsernames.has(String(student.username || '').toLowerCase()),
        disabled: Boolean(student.disabled),
        device: activeDevice({ deviceId: student.deviceId, seenAt: student.deviceSeenAt, name: student.deviceName }) })));
  });
  api.post('/admin/users/:uid/status', async (req, res) => {
    const disabled = req.body?.disabled;
    if (typeof disabled !== 'boolean') fail(422, 'Choose a valid account status.');
    const student = db.collection('users').doc(req.params.uid);
    const snapshot = value(await student.get());
    if (!snapshot) fail(404, 'User not found.');
    if (disabled && superAdminUsernames.has(String(snapshot.username || '').toLowerCase())) {
      fail(403, 'Administrator accounts cannot be disabled.');
    }
    await student.set({ disabled }, { merge: true });
    res.sendStatus(204);
  });
  api.put('/admin/social', async (req, res) => {
    const values = req.body ?? {};
    const social = {};
    for (const key of ['youtube', 'instagram', 'telegram']) {
      const target = typeof values[key] === 'string' ? values[key].trim() : '';
      if (target && !/^https:\/\/[^/\s]+/i.test(target)) fail(422, `Enter a valid HTTPS ${key} URL.`);
      social[key] = target;
    }
    await db.collection('settings').doc('social').set(social);
    res.sendStatus(204);
  });
  api.get('/admin/timetable', async (_req, res) => {
    const schedules = (await queryCollection('schedules')).sort((a, b) =>
      String(a.day || '').localeCompare(String(b.day || '')) ||
      String(a.startsAt || a.starts_at || '').localeCompare(String(b.startsAt || b.starts_at || '')));
    res.json(schedules.map(item => ({
      id: item.id,
      title: item.title,
      day: item.day,
      starts_at: item.startsAt || item.starts_at,
      duration: item.duration,
      description: item.description,
      created_at: item.createdAt || item.created_at,
    })));
  });
  api.post('/admin/timetable', async (req, res) => {
    const id = randomUUID();
    await db.collection('schedules').doc(id).create({
      title: text(req.body?.title, 'Title', 120),
      day: text(req.body?.day, 'Day', 20),
      startsAt: text(req.body?.startsAt, 'Start time', 20),
      duration: text(req.body?.duration, 'Duration', 30),
      description: text(req.body?.description, 'Description', 1000),
      createdAt: new Date().toISOString(),
    });
    res.status(201).json({ id });
  });
  function testValues(body, courseId, folderId) {
    const {
      title, questions, live, startsAt, expiresAt, durationMinutes, attemptsLimit,
      marksPerQuestion, negativeMark, questionPaperDownload = false,
    } = body ?? {};
    const duration = durationMinutes === undefined ? 90 : durationMinutes;
    if (!Number.isInteger(duration) || duration < 10 || duration > 300) {
      fail(422, 'A test needs a duration from 10–300 minutes.');
    }
    const scheduled = live ? istIso(startsAt, 'Live start time') : '';
    let expiration = '';
    if (expiresAt !== undefined && expiresAt !== '') expiration = istIso(expiresAt, 'Live expiry time');
    if (live && (!expiration || Date.parse(expiration) <= Date.parse(scheduled))) {
      fail(422, 'A live test expiry must be after its start time.');
    }
    const allowedAttempts = live ? (attemptsLimit === undefined ? 2 : attemptsLimit) : 0;
    const marks = marksPerQuestion === undefined ? 1 : marksPerQuestion;
    const negative = negativeMark === undefined ? 0 : negativeMark;
    if (live && (!Number.isInteger(allowedAttempts) || allowedAttempts < 1 || allowedAttempts > 100)) {
      fail(422, 'Attempt limit must be a whole number from 1–100.');
    }
    if (typeof marks !== 'number' || !Number.isFinite(marks) || marks <= 0 || marks > 100) {
      fail(422, 'Marks per question must be greater than zero and at most 100.');
    }
    if (typeof negative !== 'number' || !Number.isFinite(negative) || negative < 0 || negative > 100) {
      fail(422, 'Negative mark must be from 0–100.');
    }
    const validQuestions = validateQuestions(questions);
    if (typeof questionPaperDownload !== 'boolean') fail(422, 'Choose a valid question paper download option.');
    return {
      course: courseId,
      title: text(title, 'Title', 120),
      questions: validQuestions,
      live: Boolean(live),
      startsAt: scheduled,
      expiresAt: expiration,
      durationMinutes: duration,
      attemptsLimit: allowedAttempts,
      marksPerQuestion: marks,
      negativeMark: negative,
      questionPaperDownload,
      isVisible: visibilityInput(body.isVisible),
      sections: [...new Set(validQuestions.map(question => question.section))],
      folderId,
    };
  }
  api.post('/admin/content/:kind', async (req, res) => {
    const kind = req.params.kind;
    if (!['current-affairs', 'pyqs', 'syllabus'].includes(kind)) fail(422, 'Choose a valid content section.');
    if (req.body?.contentType === 'test') {
      if (kind !== 'current-affairs') fail(422, 'Tests can only be published in Current Affairs.');
      const testRecord = testValues(req.body, CURRENT_AFFAIRS_COURSE_ID, null);
      const publishedAt = req.body?.publishedAt;
      if (typeof publishedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(publishedAt) ||
          Number.isNaN(Date.parse(publishedAt))) fail(422, 'Enter a valid publish date.');
      const resourceId = randomUUID();
      const testId = randomUUID();
      const createdAt = new Date().toISOString();
      await db.runTransaction(async tx => {
        const courseRef = db.collection('courses').doc(CURRENT_AFFAIRS_COURSE_ID);
        const currentCourse = await tx.get(courseRef);
        if (currentCourse.exists && !currentCourse.data().publicLearning) {
          fail(409, 'The reserved Current Affairs test course is unavailable.');
        }
        if (!currentCourse.exists) {
          tx.create(courseRef, {
            title: 'Current Affairs', description: '', price: 0, publicLearning: true, createdAt,
          });
        }
        tx.create(db.collection('resources').doc(resourceId), {
          kind: 'current-affairs', title: testRecord.title, summary: '', body: '',
          publishedAt, downloadsEnabled: false, media: {}, createdAt,
        });
        tx.create(db.collection('tests').doc(testId), {
          ...testRecord, resourceId, createdAt,
        });
      });
      return res.status(201).json({id: resourceId, testId});
    }
    if (req.body?.uploadId !== undefined) {
      return res.status(201).json({ id: await affairs.publish(req, kind) });
    }
    const publishedAt = typeof req.body?.publishedAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.publishedAt)
      ? req.body.publishedAt : new Date().toISOString().slice(0, 10);
    const id = await createWithId('resources', {
      kind,
      title: text(req.body?.title, 'Title', 120),
      summary: req.body?.summary === undefined ? '' : text(req.body.summary, 'Summary', 300),
      body: req.body?.body === undefined ? '' : text(req.body.body, 'Content', 10_000),
      publishedAt,
      downloadsEnabled: false,
      media: {},
    });
    res.status(201).json({ id });
  });
  api.post('/admin/seed-samples', async (_req, res) => {
    await Promise.all(sampleCourses.map(async sample => {
      const createdAt = new Date().toISOString();
      const bookId = `${sample.id}-book-01`;
      const testId = `${sample.id}-test-01`;
      await Promise.all([
        db.collection('courses').doc(sample.id).set({
          title: sample.title, description: sample.description, price: sample.price, createdAt,
        }, { merge: true }),
        db.collection('tests').doc(testId).set({
          course: sample.id, title: sample.test, questions: sample.questions, createdAt,
        }, { merge: true }),
        db.collection('books').doc(bookId).set({
          course: sample.id, title: sample.book, pages: 1, subject: 'Foundation',
          chapter: 'Chapter 1: Getting Started', createdAt,
        }, { merge: true }),
        bucket.file(`books/${bookId}.pdf`).save(await sampleBookPdf(sample.book), {
          resumable: false, contentType: 'application/pdf', metadata: { cacheControl: 'private, no-store' },
        }),
      ]);
    }));
    await Promise.all(sampleResources.map(resource => db.collection('resources').doc(resource.id).set({
      kind: resource.kind, title: resource.title, summary: resource.summary, body: resource.body,
      publishedAt: resource.publishedAt || new Date().toISOString().slice(0, 10),
      createdAt: new Date().toISOString(),
    }, { merge: true })));
    res.json({ courses: sampleCourses.length, resources: sampleResources.length });
  });
  api.post('/admin/courses', async (req, res) => {
    const { title, description, price } = req.body ?? {};
    if (!Number.isInteger(price) || price < 100 || price > 10_000_000) {
      fail(422, 'Price must be ₹1–₹100,000, in whole paise.');
    }
    const downloadsEnabled = req.body?.downloadsEnabled ?? false;
    if (typeof downloadsEnabled !== 'boolean') fail(422, 'Choose whether course downloads are allowed.');
    const id = await createWithId('courses', {
      title: text(title, 'Title', 120),
      description: text(description, 'Description', 2000),
      price,
      expiresOn: expiryInput(req.body?.expiresOn, { future: true }),
      images: await media.validate(req.body?.images),
      downloadsEnabled,
      isVisible: visibilityInput(req.body?.isVisible),
    });
    res.status(201).json({ id });
  });
  api.post('/admin/courses/:id/tests', async (req, res) => {
    const selectedCourse = await course(req.params.id);
    if (selectedCourse.publicLearning) fail(404, 'Course not found.');
    const courseId = selectedCourse.id;
    const folderId = idInput(req.body?.folderId === undefined ? null : req.body.folderId);
    const testRecord = testValues(req.body ?? {}, courseId, folderId);
    const id = randomUUID();
    await db.runTransaction(async tx => {
      const courseRef = db.collection('courses').doc(courseId);
      const folderRef = folderId === null ? null : db.collection('courseFolders').doc(folderId);
      const [currentCourse, folder] = await Promise.all([
        tx.get(courseRef), folderRef ? tx.get(folderRef) : Promise.resolve(null),
      ]);
      if (!currentCourse.exists) fail(404, 'Course not found.');
      validateFolderSnapshot(folder, courseId, folderId, 'tests', value);
      tx.create(db.collection('tests').doc(id), { ...testRecord, createdAt: new Date().toISOString() });
      tx.update(courseRef, { workspaceVersion: (currentCourse.data().workspaceVersion || 0) + 1 });
    });
    res.status(201).json({ id });
  });
  api.post('/admin/free-tests', async (req, res) => {
    const testRecord = testValues(req.body ?? {}, FREE_TEST_COURSE_ID, null);
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    await db.runTransaction(async tx => {
      const courseRef = db.collection('courses').doc(FREE_TEST_COURSE_ID);
      const category = await tx.get(courseRef);
      if (category.exists && (!category.data().publicLearning || category.data().title !== 'Free Test Series')) {
        fail(409, 'The reserved free-test category is unavailable.');
      }
      if (!category.exists) tx.create(courseRef, {
        title: 'Free Test Series', description: '', price: 0, publicLearning: true, createdAt,
      });
      tx.create(db.collection('tests').doc(id), {...testRecord, createdAt, published: true});
    });
    res.status(201).json({id});
  });
  api.put('/admin/free-tests/:id/publication', async (req, res) => {
    if (typeof req.body?.published !== 'boolean') fail(422, 'Choose a valid publication status.');
    const ref = db.collection('tests').doc(req.params.id);
    await db.runTransaction(async tx => {
      const item = value(await tx.get(ref));
      if (!item || item.deleting || item.course !== FREE_TEST_COURSE_ID) fail(404, 'Free test not found.');
      tx.update(ref, {published: req.body.published});
    });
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
    const pdfFile = `free-materials/${id}/${randomUUID()}.pdf`;
    await bucket.file(pdfFile).save(req.body, {resumable: false, contentType: 'application/pdf',
      metadata: {cacheControl: 'private, no-store'}});
    try {
      await freeWorkspace.mutate(workspace => {
        validateItemFolder(workspace.folders, folderId, 'content');
        const now = new Date().toISOString();
        workspace.createMaterial(id, {
          title, pages, pdfFile, folderId, downloadsEnabled: req.query.downloadsEnabled === 'true',
          createdAt: now, updatedAt: now,
        });
      });
    } catch (error) {
      await bucket.file(pdfFile).delete({ignoreNotFound: true});
      throw error;
    }
    res.status(201).json({id});
  });
  api.put('/admin/free-materials/:id', raw, async (req, res) => {
    const binary = Buffer.isBuffer(req.body);
    const values = binary ? req.query : req.body;
    const title = text(values?.title, 'Title', 120);
    const allowed = binary ? values.downloadsEnabled === 'true' : values?.downloadsEnabled;
    if (binary ? !['true', 'false'].includes(values.downloadsEnabled) : typeof allowed !== 'boolean') {
      fail(422, 'Choose whether downloads are allowed.');
    }
    const pages = binary ? await processDocument(() => pageCount(req.body)) : null;
    idInput(req.params.id);
    const pdfFile = binary ? `free-materials/${req.params.id}/${randomUUID()}.pdf` : null;
    if (pdfFile) await bucket.file(pdfFile).save(req.body, {resumable: false, contentType: 'application/pdf',
      metadata: {cacheControl: 'private, no-store'}});
    let oldFile;
    try {
      oldFile = await freeWorkspace.mutate(workspace => {
        const current = workspace.items.find(item => item.id === req.params.id);
        if (!current) fail(404, 'Free study material not found.');
        const folderId = idInput(values.folderId === undefined ? current.folderId ?? null :
          binary && values.folderId === '' ? null : values.folderId);
        validateItemFolder(workspace.folders, folderId, 'content');
        workspace.updateMaterial(current.id, {title, downloadsEnabled: allowed, folderId,
          updatedAt: new Date().toISOString(), ...(binary ? {pages, pdfFile} : {})});
        return current.pdfFile;
      });
    } catch (error) {
      if (pdfFile) await bucket.file(pdfFile).delete({ignoreNotFound: true});
      throw error;
    }
    if (pdfFile) await bucket.file(oldFile).delete({ignoreNotFound: true});
    res.sendStatus(204);
  });
  api.delete('/admin/free-materials/:id', async (req, res) => {
    idInput(req.params.id);
    const pdfFile = await freeWorkspace.mutate(workspace => {
      const current = workspace.items.find(item => item.id === req.params.id);
      if (!current) fail(404, 'Free study material not found.');
      workspace.deleteMaterial(current.id);
      return current.pdfFile;
    });
    await bucket.file(pdfFile).delete({ignoreNotFound: true});
    res.sendStatus(204);
  });
  api.post('/admin/courses/:id/books', bookRaw, async (req, res) => {
    const { id: courseId } = await course(req.params.id);
    const id = randomUUID();
    const title = text(req.query.title, 'Title', 120);
    const folderId = idInput(req.query.folderId === undefined ? null : req.query.folderId);
    const folderRef = folderId === null ? null : db.collection('courseFolders').doc(folderId);
    const validateDestination = snapshot => validateFolderSnapshot(snapshot, courseId, folderId, 'content', value);
    if (folderRef) validateDestination(await folderRef.get());
    const images = await media.validate(typeof req.query.images === 'string' ? req.query.images.split(',') : []);
    if (!Buffer.isBuffer(req.body)) fail(400, 'Upload a PDF.');
    const pages = await processDocument(() => pageCount(req.body));
    const file = bucket.file(`books/${id}.pdf`);
    await file.save(req.body, { resumable: false, contentType: 'application/pdf', metadata: { cacheControl: 'private, no-store' } });
    try {
      const book = {
        course: courseId, title, pages, images, folderId, subject: text(req.query.subject || 'General', 'Subject', 100),
        chapter: chapterInput(req.query.chapter ?? (folderId ? '' : 'Chapter 1')), createdAt: new Date().toISOString(),
      };
      await db.runTransaction(async tx => {
        const courseRef = db.collection('courses').doc(courseId);
        const [currentCourse, folder] = await Promise.all([
          tx.get(courseRef), folderRef ? tx.get(folderRef) : Promise.resolve(null),
        ]);
        if (!currentCourse.exists) fail(404, 'Course not found.');
        validateDestination(folder);
        tx.create(db.collection('books').doc(id), book);
        tx.update(courseRef, { workspaceVersion: (currentCourse.data().workspaceVersion || 0) + 1 });
      });
    } catch (error) {
      await file.delete({ ignoreNotFound: true });
      throw error;
    }
    res.status(201).json({ id, pages });
  });
  api.put('/admin/courses/:id/books/:bookId', bookRaw, async (req, res) => {
    const { id: courseId } = await course(req.params.id);
    const ref = db.collection('books').doc(req.params.bookId);
    const existing = value(await ref.get());
    if (!existing || existing.course !== courseId) fail(404, 'Study book not found.');
    if (!Buffer.isBuffer(req.body)) fail(400, 'Upload a replacement PDF.');
    const title = text(req.query.title, 'Title', 120);
    const subject = text(req.query.subject, 'Subject', 100);
    const chapter = chapterInput(req.query.chapter);
    const images = req.query.images === undefined ? existing.images || [] :
      await media.validate(String(req.query.images).split(','));
    const pages = await processDocument(() => pageCount(req.body));
    const pdfFile = `books/${existing.id}/${randomUUID()}.pdf`;
    await bucket.file(pdfFile).save(req.body, { resumable: false, contentType: 'application/pdf',
      metadata: { cacheControl: 'private, no-store' } });
    const courseRef = db.collection('courses').doc(courseId);
    let previousFile;
    try {
      await db.runTransaction(async tx => {
        const [currentBook, currentCourse] = await Promise.all([tx.get(ref), tx.get(courseRef)]);
        const book = value(currentBook);
        if (!book || book.course !== courseId) fail(404, 'Study book not found.');
        if (!currentCourse.exists) fail(404, 'Course not found.');
        previousFile = book.pdfFile || `books/${book.id}.pdf`;
        tx.update(ref, { title, subject, chapter, images, pages, pdfFile });
        tx.update(courseRef, { workspaceVersion: (currentCourse.data().workspaceVersion || 0) + 1 });
      });
    } catch (error) {
      await bucket.file(pdfFile).delete({ ignoreNotFound: true });
      throw error;
    }
    let warning;
    try {
      if (previousFile && previousFile !== pdfFile) await bucket.file(previousFile).delete({ ignoreNotFound: true });
    } catch (error) {
      console.error('Replaced study book cleanup failed:', previousFile, error.code);
      warning = 'The study book was updated, but its previous file could not be removed.';
    }
    res.json({ pages, ...(warning ? { warning } : {}) });
  });
  api.get('/admin/ebooks', async (_req, res) => {
    const [books, orders] = await Promise.all([queryCollection('ebooks'), queryCollection('ebookOrders')]);
    res.json(books.filter(book => !book.archived).sort(byNewest).map(book => ({
      id: book.id, title: book.title, description: book.description, price: book.price,
      pages: book.pages, demoPages: book.demoFile ? book.demoPages : 0, createdAt: book.createdAt,
      orders: orders.filter(order => order.ebook === book.id).length,
    })));
  });
  api.post('/admin/ebooks', ebookRaw, async (req, res) => {
    if (!Buffer.isBuffer(req.body)) fail(400, 'Upload a PDF.');
    const price = Number(req.query.price);
    if (!Number.isInteger(price) || price < 100 || price > 10_000_000) fail(422, 'Price must be ₹1–₹1,00,000.');
    const id = randomUUID();
    const pages = await processDocument(() => pageCount(req.body));
    const file = bucket.file(`ebooks/${id}.pdf`);
    await file.save(req.body, { resumable: false, contentType: 'application/pdf',
      metadata: { cacheControl: 'private, no-store' } });
    try {
      await db.collection('ebooks').doc(id).create({
        title: text(req.query.title, 'E-book title', 120),
        description: text(req.query.description, 'Description', 2000),
        price, pages, createdAt: new Date().toISOString(),
      });
    } catch (error) {
      await file.delete({ ignoreNotFound: true });
      throw error;
    }
    res.status(201).json({ id, pages });
  });
  api.put('/admin/ebooks/:id', ebookRaw, async (req, res) => {
    const ref = db.collection('ebooks').doc(req.params.id);
    const existing = value(await ref.get());
    if (!existing) fail(404, 'E-book not found.');
    const input = Buffer.isBuffer(req.body) ? req.query : req.body ?? {};
    const title = text(input.title, 'E-book title', 120);
    const description = text(input.description, 'Description', 2000);
    const price = Number(input.price);
    if (!Number.isInteger(price) || price < 100 || price > 10_000_000) fail(422, 'Price must be ₹1–₹1,00,000.');
    if (!Buffer.isBuffer(req.body)) {
      await ref.update({ title, description, price });
      return res.json({ pages: existing.pages });
    }
    const pages = await processDocument(() => pageCount(req.body));
    const pdfFile = `ebooks/${existing.id}/${randomUUID()}.pdf`;
    await bucket.file(pdfFile).save(req.body, { resumable: false, contentType: 'application/pdf',
      metadata: { cacheControl: 'private, no-store' } });
    try {
      await ref.update({ title, description, price, pages, pdfFile });
    } catch (error) {
      await bucket.file(pdfFile).delete({ ignoreNotFound: true });
      throw error;
    }
    let warning;
    const previousFile = existing.pdfFile || `ebooks/${existing.id}.pdf`;
    try {
      if (previousFile !== pdfFile) await bucket.file(previousFile).delete({ ignoreNotFound: true });
    } catch (error) {
      console.error('Replaced e-book cleanup failed:', previousFile, error.code);
      warning = 'The e-book was updated, but its previous file could not be removed.';
    }
    res.json({ pages, ...(warning ? { warning } : {}) });
  });
  api.put('/admin/ebooks/:id/demo', raw, async (req, res) => {
    const ref = db.collection('ebooks').doc(req.params.id);
    if (!(await ref.get()).exists) fail(404, 'E-book not found.');
    if (!Buffer.isBuffer(req.body)) fail(400, 'Upload a demo PDF.');
    const pages = await processDocument(() => pageCount(req.body));
    const file = bucket.file(`ebook-demos/${req.params.id}/${randomUUID()}.pdf`);
    await file.save(req.body, { resumable: false, contentType: 'application/pdf',
      metadata: { cacheControl: 'private, no-store' } });
    let previous;
    try {
      previous = await db.runTransaction(async transaction => {
        const book = value(await transaction.get(ref));
        if (!book) fail(404, 'E-book not found.');
        transaction.update(ref, { demoFile: file.name, demoPages: pages });
        return book.demoFile;
      });
    } catch (error) {
      await file.delete({ ignoreNotFound: true });
      throw error;
    }
    if (previous) await bucket.file(previous).delete({ ignoreNotFound: true });
    res.json({ pages });
  });
  api.delete('/admin/ebooks/:id/demo', async (req, res) => {
    const ref = db.collection('ebooks').doc(req.params.id);
    const previous = await db.runTransaction(async transaction => {
      const book = value(await transaction.get(ref));
      if (!book) fail(404, 'E-book not found.');
      transaction.update(ref, { demoFile: null, demoPages: 0 });
      return book.demoFile;
    });
    if (previous) await bucket.file(previous).delete({ ignoreNotFound: true });
    res.sendStatus(204);
  });
  api.delete('/admin/ebooks/:id', async (req, res) => {
    const ref = db.collection('ebooks').doc(req.params.id);
    const result = await db.runTransaction(async tx => {
      const book = value(await tx.get(ref));
      if (!book) fail(404, 'E-book not found.');
      const orders = await tx.get(db.collection('ebookOrders').where('ebook', '==', req.params.id).limit(1));
      const onlineOrders = await tx.get(db.collection('razorpayEbookOrders').where('ebook', '==', req.params.id).limit(1));
      if (!orders.empty || !onlineOrders.empty) {
        tx.update(ref, {archived: true});
        return {archived: true};
      }
      tx.delete(ref);
      return {archived: false, book};
    });
    if (!result.archived) {
      try {
        await Promise.all([bucket.file(result.book.pdfFile || `ebooks/${req.params.id}.pdf`).delete({ ignoreNotFound: true }),
          ...(result.book.demoFile ? [bucket.file(result.book.demoFile).delete({ ignoreNotFound: true })] : [])]);
      } catch (error) {
        console.error('E-book media cleanup failed:', req.params.id, error.code);
        return res.json({deleted: true, archived: false, warning: 'The e-book was deleted, but its stored files could not be removed.'});
      }
    }
    res.json({ deleted: !result.archived, archived: result.archived });
  });
  api.get('/admin/payments', async (_req, res) => {
    const [courseOrders, ebookOrders] = await Promise.all([queryCollection('orders'), queryCollection('ebookOrders')]);
    const orders = courseOrders.sort((a, b) => {
      const pending = Number(a.paymentStatus !== 'pending' && !legacyCourseOrder(a)) -
        Number(b.paymentStatus !== 'pending' && !legacyCourseOrder(b));
      return pending || String(b.submittedAt || '').localeCompare(String(a.submittedAt || ''));
    });
    const courseRows = await Promise.all(orders.map(async order => {
      const [student, selectedCourse] = await Promise.all([
        db.collection('users').doc(order.uid).get(),
        db.collection('courses').doc(order.course).get(),
      ]);
      const selected = value(selectedCourse);
      return {
        id: order.id,
        amount: order.amount,
        originalAmount: order.originalAmount,
        couponCode: order.couponCode,
        discountAmount: order.discountAmount,
        creditsUsed: order.creditsUsed,
        reference: order.transactionRef || (legacyCourseOrder(order) ? order.payment : ''),
        note: order.paymentNote,
        status: legacyCourseOrder(order) ? 'pending' : order.paymentStatus,
        submittedAt: order.submittedAt,
        reviewNote: order.reviewNote,
        name: value(student)?.name || 'Student',
        phone: canonicalPhone(value(student)),
        courseId: order.course,
        course: selected?.title || 'Course unavailable',
        archived: Boolean(selected?.archived),
        type: 'course',
      };
    }));
    const ebookRows = await Promise.all(ebookOrders.map(async order => {
      const [student, book] = await Promise.all([
        db.collection('users').doc(order.uid).get(),
        db.collection('ebooks').doc(order.ebook).get(),
      ]);
      const selected = value(book);
      return {id: order.id, amount: order.amount, reference: order.transactionRef, note: order.paymentNote,
        status: order.paymentStatus, submittedAt: order.submittedAt, reviewNote: order.reviewNote,
        name: value(student)?.name || 'Student', phone: canonicalPhone(value(student)),
        ebookId: order.ebook, course: selected?.title || 'E-book',
        archived: Boolean(selected?.archived), type: 'ebook'};
    }));
    res.json([...courseRows, ...ebookRows].sort((a, b) =>
      Number(a.status !== 'pending') - Number(b.status !== 'pending') ||
      String(b.submittedAt).localeCompare(String(a.submittedAt))));
  });
  api.post('/admin/payments/:id/approve', async (req, res) => {
    fail(410, 'Payment approval is no longer required. Payments are processed through Razorpay.');
  });
  api.post('/admin/payments/:id/reject', async (req, res) => {
    fail(410, 'Payment rejection is no longer required. Payments are processed through Razorpay.');
  });
  api.get('/admin/support', async (_req, res) => {
    const tickets = (await queryCollection('tickets')).sort(byNewest).slice(0, 100);
    res.json(await Promise.all(tickets.map(async ticket => ({
      id: ticket.id,
      phone: canonicalPhone(value(await db.collection('users').doc(ticket.uid).get())),
      text: ticket.text,
    }))));
  });
  api.delete('/admin/support/:id', async (req, res) => {
    const ref = db.collection('tickets').doc(req.params.id);
    await db.runTransaction(async transaction => {
      if (!(await transaction.get(ref)).exists) fail(404, 'Support request not found.');
      transaction.delete(ref);
    });
    res.sendStatus(204);
  });
  api.use((_req, res) => res.status(404).json({ error: 'API route not found.' }));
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

const appInstance = createApp();
let superAdminBootstrap;
export const api = onRequest({
  region: 'asia-south1',
  cors: /^https:\/\/mission-selection-ba819\.(web\.app|firebaseapp\.com)$/,
  memory: '2GiB',
  cpu: 2,
  timeoutSeconds: 540,
  secrets: [razorpayKeySecret],
}, async (req, res) => {
  superAdminBootstrap ||= ensureDefaultSuperAdmins(db, auth);
  await superAdminBootstrap;
  return appInstance(req, res);
});
