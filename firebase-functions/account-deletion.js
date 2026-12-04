import {randomUUID} from 'node:crypto';
import {fail} from './documents.js';

export const DELETION_CONFIRMATION = 'DELETE';
export const RECENT_LOGIN_SECONDS = 5 * 60;

// Deleted accounts keep their payment records under an anonymous owner so refunds and tax audits still work.
export const deletedAccountId = () => `deleted-${randomUUID()}`;
export const isDeletedAccountId = uid => typeof uid === 'string' && uid.startsWith('deleted-');

export function recentLoginError() {
  return {error: 'Verify your identity again to delete your account.', code: 'recent-login-required'};
}

export function hasRecentLogin(authTime, now = Date.now()) {
  return Number.isFinite(authTime) && now / 1000 - authTime <= RECENT_LOGIN_SECONDS;
}

export function deletionRequestInput(body) {
  const digits = String(body?.phone ?? '').replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
  if (!/^[6-9]\d{9}$/.test(digits)) fail(422, 'Enter the 10-digit mobile number linked to your account.');
  const note = body?.note ?? '';
  if (typeof note !== 'string' || note.length > 500) fail(422, 'The reason must be 500 characters or fewer.');
  return {phone: `+91${digits}`, note: note.trim()};
}

export const REQUEST_RECEIVED = 'Your request was received. We will verify it and delete the account within 7 days.';

// Public: used by the Play Console "delete account" web page, so it never reveals whether an account exists.
export function registerPublicDeletionRoutes(api, store, limiter) {
  api.post('/account-deletion-requests', limiter, async (req, res) => {
    await store.createRequest(deletionRequestInput(req.body));
    res.status(202).json({message: REQUEST_RECEIVED});
  });
}

// Authenticated self-service deletion. `enforceRecentLogin` is false only for the local dummy sign-in.
export function registerSelfDeletion(api, store, {enforceRecentLogin = true} = {}) {
  api.delete('/me', async (req, res) => {
    if (req.body?.confirm !== DELETION_CONFIRMATION) fail(422, `Type ${DELETION_CONFIRMATION} to confirm account deletion.`);
    if (req.user.admin) fail(403, 'Administrator accounts cannot be deleted here.');
    if (enforceRecentLogin && !hasRecentLogin(req.user.authTime)) return res.status(403).json(recentLoginError());
    await store.deleteAccount(req.user.uid);
    res.sendStatus(204);
  });
}

export function registerDeletionAdmin(api, store, {isAdminPhone = () => false, isAdminAccount = () => false} = {}) {
  // Permanent removal of an account the admin has already disabled; payment records stay under an anonymous owner.
  api.delete('/admin/users/:uid', async (req, res) => {
    const account = await store.accountStatus(req.params.uid);
    if (!account) fail(404, 'User not found.');
    if (isAdminAccount(req.params.uid, account.username)) fail(403, 'Administrator accounts cannot be deleted.');
    if (!account.disabled) fail(409, 'Disable this account before deleting it.');
    await store.deleteAccount(req.params.uid);
    res.sendStatus(204);
  });
  api.get('/admin/deletion-requests', async (_req, res) => res.json(await store.listRequests()));
  api.post('/admin/deletion-requests/:id/complete', async (req, res) => {
    const request = await store.getRequest(req.params.id);
    if (!request) fail(404, 'Deletion request not found.');
    if (request.status !== 'pending') fail(409, 'This request has already been handled.');
    const uid = await store.findUidByPhone(request.phone);
    if (uid && isAdminPhone(request.phone)) fail(409, 'Administrator accounts cannot be deleted here.');
    if (uid) await store.deleteAccount(uid);
    const resolution = uid ? 'deleted' : 'no-account';
    await store.resolveRequest(req.params.id, {status: 'completed', resolution, by: req.user.uid, note: ''});
    res.json({resolution});
  });
  api.post('/admin/deletion-requests/:id/reject', async (req, res) => {
    const request = await store.getRequest(req.params.id);
    if (!request) fail(404, 'Deletion request not found.');
    if (request.status !== 'pending') fail(409, 'This request has already been handled.');
    const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 500) : '';
    await store.resolveRequest(req.params.id, {status: 'rejected', resolution: 'rejected', by: req.user.uid, note});
    res.sendStatus(204);
  });
}

// Records kept after deletion (re-owned by an anonymous id) versus personal data that is erased.
const SQLITE_KEEP = ['orders', 'ebook_orders', 'razorpay_orders', 'razorpay_ebook_orders', 'coupon_redemptions'];
const SQLITE_ERASE = ['attempts', 'exam_sessions', 'messages', 'reviews', 'tickets', 'user_schedules',
  'resource_uploads', 'referrals'];

export function sqliteAccountDeletion(db) {
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  return {
    async createRequest({phone, note}) {
      if (one("SELECT 1 FROM account_deletion_requests WHERE phone=? AND status='pending'", phone)) return;
      db.prepare(`INSERT INTO account_deletion_requests (id, phone, note, status, created_at)
        VALUES (?, ?, ?, 'pending', ?)`).run(randomUUID(), phone, note, new Date().toISOString());
    },
    async listRequests() {
      return db.prepare(`SELECT id, phone, note, status, resolution, resolution_note AS resolutionNote,
        created_at AS createdAt, resolved_at AS resolvedAt FROM account_deletion_requests
        ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created_at DESC LIMIT 200`).all();
    },
    async getRequest(id) {
      return one('SELECT id, phone, status FROM account_deletion_requests WHERE id=?', id);
    },
    async findUidByPhone(phone) {
      return one('SELECT uid FROM users WHERE phone=? AND uid NOT LIKE ?', phone, 'deleted-%')?.uid || null;
    },
    async accountStatus(uid) {
      const row = isDeletedAccountId(uid) ? null : one('SELECT disabled, username FROM users WHERE uid=?', uid);
      return row ? {disabled: Boolean(row.disabled), username: row.username || ''} : null;
    },
    async resolveRequest(id, {status, resolution, by, note}) {
      db.prepare(`UPDATE account_deletion_requests SET status=?, resolution=?, resolution_note=?, resolved_by=?,
        resolved_at=? WHERE id=?`).run(status, resolution, note, by, new Date().toISOString(), id);
    },
    async deleteAccount(uid) {
      if (!one('SELECT 1 FROM users WHERE uid=?', uid)) return;
      const anonymous = deletedAccountId();
      db.exec('BEGIN');
      try {
        db.prepare("INSERT INTO users (uid, phone, name, disabled) VALUES (?, 'deleted', 'Deleted account', 1)").run(anonymous);
        for (const table of SQLITE_KEEP) db.prepare(`UPDATE ${table} SET uid=? WHERE uid=?`).run(anonymous, uid);
        for (const table of SQLITE_ERASE) db.prepare(`DELETE FROM ${table} WHERE uid=?`).run(uid);
        db.prepare('DELETE FROM users WHERE uid=?').run(uid);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

const FIRESTORE_KEEP = ['orders', 'ebookOrders', 'razorpayOrders', 'razorpayEbookOrders'];
const FIRESTORE_ERASE = ['attempts', 'examSessions', 'messages', 'reviews', 'tickets', 'resourceUploads'];

export function firebaseAccountDeletion({db, auth, value}) {
  const requests = db.collection('accountDeletionRequests');
  async function commitInChunks(operations) {
    for (let start = 0; start < operations.length; start += 400) {
      const batch = db.batch();
      for (const apply of operations.slice(start, start + 400)) apply(batch);
      await batch.commit();
    }
  }
  return {
    async createRequest({phone, note}) {
      const pending = await requests.where('phone', '==', phone).where('status', '==', 'pending').limit(1).get();
      if (!pending.empty) return;
      await requests.doc(randomUUID()).create({phone, note, status: 'pending', createdAt: new Date().toISOString()});
    },
    async listRequests() {
      const rows = (await requests.get()).docs.map(value);
      return rows.sort((a, b) => Number(a.status !== 'pending') - Number(b.status !== 'pending') ||
        String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 200);
    },
    async getRequest(id) {
      return value(await requests.doc(id).get());
    },
    async findUidByPhone(phone) {
      const match = await db.collection('users').where('phone', '==', phone).limit(2).get();
      return match.docs.map(doc => doc.id).find(id => !isDeletedAccountId(id)) || null;
    },
    async accountStatus(uid) {
      const user = isDeletedAccountId(uid) ? null : value(await db.collection('users').doc(uid).get());
      return user && !user.deleted ? {disabled: Boolean(user.disabled), username: user.username || ''} : null;
    },
    async resolveRequest(id, {status, resolution, by, note}) {
      await requests.doc(id).set({status, resolution, resolutionNote: note, resolvedBy: by,
        resolvedAt: new Date().toISOString()}, {merge: true});
    },
    async deleteAccount(uid) {
      const anonymous = deletedAccountId();
      const operations = [];
      for (const name of FIRESTORE_KEEP) {
        for (const doc of (await db.collection(name).where('uid', '==', uid).get()).docs) {
          const data = doc.data();
          const redemption = data.couponCode ?
            db.collection('coupons').doc(data.couponCode).collection('redemptions') : null;
          if (redemption) {
            const old = await redemption.doc(uid).get();
            if (old.exists) {
              operations.push(batch => batch.set(redemption.doc(anonymous), old.data()), batch => batch.delete(old.ref));
            }
          }
          operations.push(batch => batch.update(doc.ref, {uid: anonymous}));
        }
      }
      for (const name of FIRESTORE_ERASE) {
        for (const doc of (await db.collection(name).where('uid', '==', uid).get()).docs) {
          if (name === 'attempts') operations.push(batch => batch.delete(db.collection('attemptReviews').doc(doc.id)));
          operations.push(batch => batch.delete(doc.ref));
        }
      }
      operations.push(batch => batch.set(db.collection('users').doc(anonymous),
        {phone: 'deleted', name: 'Deleted account', disabled: true, deleted: true}),
      batch => batch.delete(db.collection('referrals').doc(uid)),
      batch => batch.delete(db.collection('users').doc(uid)));
      await commitInChunks(operations);
      try {
        await auth.deleteUser(uid);
      } catch (error) {
        if (error.code !== 'auth/user-not-found') throw error;
      }
    },
  };
}
