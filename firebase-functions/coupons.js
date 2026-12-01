import {fail} from './documents.js';

export const INACTIVE_COUPON = 'Coupon Code is Expired or Inactive';

export function couponCode(value) {
  if (typeof value !== 'string' || !/^[A-Z0-9_-]{3,30}$/.test(value.trim().toUpperCase())) {
    fail(422, 'Enter a coupon code with 3-30 letters, numbers, hyphens or underscores.');
  }
  return value.trim().toUpperCase();
}

export function couponInput(body) {
  const code = couponCode(body?.code);
  const {discountType, discountValue, maxUsers, enabled} = body;
  if (!['percent', 'fixed'].includes(discountType) || !Number.isInteger(discountValue) ||
      discountValue < 1 || discountValue > (discountType === 'percent' ? 100 : 10_000_000)) {
    fail(422, 'Enter a percentage from 1 to 100 or a fixed discount from ₹0.01 to ₹1,00,000.');
  }
  if (!Number.isInteger(maxUsers) || maxUsers < 1 || maxUsers > 1_000_000) {
    fail(422, 'Maximum users must be between 1 and 10,00,000.');
  }
  if (typeof enabled !== 'boolean') fail(422, 'Choose whether this coupon is active.');
  const dates = ['startsAt', 'endsAt'].map(key => {
    const value = body[key];
    if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(value) ||
        !Number.isFinite(Date.parse(value))) fail(422, 'Enter valid coupon start and end times with a timezone.');
    const zone = value.match(/([+-])(\d\d):(\d\d)$/);
    const offset = zone ? (zone[1] === '+' ? 1 : -1) * (Number(zone[2]) * 60 + Number(zone[3])) : 0;
    const local = new Date(Date.parse(value) + offset * 60_000).toISOString();
    if (local.slice(0, 16) !== value.slice(0, 16)) fail(422, 'Enter a valid calendar date and time.');
    return new Date(value).toISOString();
  });
  if (dates[0] >= dates[1]) fail(422, 'End time must be after start time.');
  return {code, discountType, discountValue, maxUsers, enabled, startsAt: dates[0], endsAt: dates[1]};
}

export function couponDiscount(coupon, usedByStudent, price, now = Date.now()) {
  if (!coupon || !coupon.enabled || now < Date.parse(coupon.startsAt) || now >= Date.parse(coupon.endsAt) ||
      coupon.usedCount >= coupon.maxUsers) fail(409, INACTIVE_COUPON);
  if (usedByStudent) fail(409, 'You have already redeemed this coupon.');
  return Math.min(price, coupon.discountType === 'percent' ?
    Math.floor(price * coupon.discountValue / 100) : coupon.discountValue);
}

export function checkoutAmounts(price, discount, credits, useCredits) {
  const discountedAmount = price - discount;
  const creditsUsed = useCredits === true ? Math.min(credits, Math.ceil(discountedAmount / 100)) : 0;
  return {originalAmount: price, discountAmount: discount, creditsUsed,
    amount: Math.max(0, discountedAmount - creditsUsed * 100)};
}

export function checkQuotedAmount(expected, actual) {
  if (expected !== undefined && expected !== actual) {
    fail(409, 'The checkout amount has changed. Reapply your coupon or reopen checkout before paying.');
  }
}

export function registerCouponAdmin(api, store) {
  api.get('/admin/coupons', async (_req, res) => res.json(await store.list()));
  api.post('/admin/coupons', async (req, res) => {
    const input = couponInput(req.body);
    await store.save(input, true);
    res.status(201).json({code: input.code});
  });
  api.put('/admin/coupons/:code', async (req, res) => {
    const input = couponInput({...req.body, code: req.params.code});
    await store.save(input, false);
    res.json({code: input.code});
  });
}

export function sqliteCoupons(db) {
  const get = code => {
    const row = db.prepare('SELECT data, used_count FROM coupons WHERE code=?').get(code);
    return row ? {...JSON.parse(row.data), usedCount: row.used_count} : null;
  };
  const used = (code, uid) => Boolean(db.prepare('SELECT 1 FROM coupon_redemptions WHERE code=? AND uid=?').get(code, uid));
  return {
    get, used,
    list: () => db.prepare('SELECT code FROM coupons ORDER BY rowid DESC').all().map(row => get(row.code)),
    save(input, creating) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const existing = get(input.code);
        if (creating && existing) fail(409, 'This coupon code already exists.');
        if (!creating && !existing) fail(404, 'Coupon not found.');
        if (input.maxUsers < (existing?.usedCount || 0)) fail(409, 'Maximum users cannot be less than existing redemptions.');
        db.prepare(`INSERT INTO coupons(code,data,used_count) VALUES (?,?,0)
          ON CONFLICT(code) DO UPDATE SET data=excluded.data`).run(input.code, JSON.stringify(input));
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    reserve(code, uid, orderId) {
      db.prepare('INSERT INTO coupon_redemptions(code,uid,order_id) VALUES (?,?,?)').run(code, uid, orderId);
      db.prepare('UPDATE coupons SET used_count=used_count+1 WHERE code=?').run(code);
    },
    release(orderId) {
      const redemption = db.prepare('SELECT code FROM coupon_redemptions WHERE order_id=?').get(orderId);
      if (!redemption) return;
      db.prepare('DELETE FROM coupon_redemptions WHERE order_id=?').run(orderId);
      db.prepare('UPDATE coupons SET used_count=used_count-1 WHERE code=?').run(redemption.code);
    },
  };
}

export function firebaseCoupons(db, value) {
  const ref = code => db.collection('coupons').doc(code);
  const userRef = (code, uid) => ref(code).collection('redemptions').doc(uid);
  return {
    list: async () => (await db.collection('coupons').get()).docs.map(value),
    async save(input, creating) {
      await db.runTransaction(async tx => {
        const existing = value(await tx.get(ref(input.code)));
        if (creating && existing) fail(409, 'This coupon code already exists.');
        if (!creating && !existing) fail(404, 'Coupon not found.');
        if (input.maxUsers < (existing?.usedCount || 0)) fail(409, 'Maximum users cannot be less than existing redemptions.');
        tx.set(ref(input.code), {...input, usedCount: existing?.usedCount || 0});
      });
    },
    async read(code, uid, tx) {
      const read = doc => tx ? tx.get(doc) : doc.get();
      const [coupon, redemption] = await Promise.all([read(ref(code)), read(userRef(code, uid))]);
      return {coupon: value(coupon), used: redemption.exists};
    },
    reserve(tx, code, uid, orderId, coupon) {
      tx.set(userRef(code, uid), {orderId});
      tx.update(ref(code), {usedCount: coupon.usedCount + 1});
    },
    async readRelease(tx, order) {
      if (!order.couponCode) return null;
      const redemption = value(await tx.get(userRef(order.couponCode, order.uid)));
      const coupon = value(await tx.get(ref(order.couponCode)));
      if (!coupon || coupon.usedCount < 1 || !redemption || redemption.orderId !== order.id) {
        fail(409, 'Coupon reservation could not be verified.');
      }
      return {coupon, code: order.couponCode, uid: order.uid};
    },
    release(tx, reservation) {
      if (!reservation) return;
      tx.delete(userRef(reservation.code, reservation.uid));
      tx.update(ref(reservation.code), {usedCount: reservation.coupon.usedCount - 1});
    },
  };
}
