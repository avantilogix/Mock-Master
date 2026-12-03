export const DEVICE_LEASE_MS = 30 * 24 * 60 * 60 * 1000;
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export const DEVICE_IN_USE_MESSAGE =
  'Your account is already logged in on another device. Kindly sign out there and then try to log in here.';
export const deviceInUse = () => ({error: DEVICE_IN_USE_MESSAGE, code: 'device-in-use'});
export const deviceRequired = () => ({
  error: 'Please reload the app and sign in again to continue.', code: 'device-required',
});

export const deviceIdFrom = header => /^[A-Za-z0-9-]{16,64}$/.test(header || '') ? header : '';
export const deviceNameFrom = userAgent => String(userAgent || '').replace(/\s+/g, ' ').trim().slice(0, 120);

// A device owns the account until it signs out, an admin resets it, or it has been silent for the lease period
// (so a lost or wiped phone cannot lock the student out forever).
export function evaluateDevice({owner, seenAt, deviceId, now = Date.now()}) {
  const seen = Date.parse(seenAt);
  const active = Boolean(owner) && Number.isFinite(seen) && now - seen < DEVICE_LEASE_MS;
  if (!active) return deviceId ? 'claim' : 'allow';
  if (!deviceId) return 'missing';
  if (owner !== deviceId) return 'block';
  return now - seen > TOUCH_INTERVAL_MS ? 'claim' : 'allow';
}

// Returns an error body when this request must be refused, otherwise claims or refreshes the device.
export async function checkDevice(store, {uid, header, userAgent, row, now = Date.now()}) {
  const deviceId = deviceIdFrom(header);
  const current = row ?? await store.read(uid);
  const verdict = evaluateDevice({owner: current?.deviceId, seenAt: current?.seenAt, deviceId, now});
  if (verdict === 'block') return deviceInUse();
  if (verdict === 'missing') return deviceRequired();
  if (verdict === 'claim' && !await store.claim(uid, deviceId, deviceNameFrom(userAgent), now)) return deviceInUse();
  return null;
}

export function registerDeviceSession(api, store) {
  api.post('/session/release', async (req, res) => {
    await store.release(req.user.uid, deviceIdFrom(req.get('X-Device-Id')));
    res.sendStatus(204);
  });
}

export function registerDeviceAdmin(api, store) {
  api.delete('/admin/students/:uid/device', async (req, res) => {
    await store.reset(req.params.uid);
    res.sendStatus(204);
  });
}

export const activeDevice = ({deviceId, seenAt, name}, now = Date.now()) => {
  const seen = Date.parse(seenAt);
  return deviceId && Number.isFinite(seen) && now - seen < DEVICE_LEASE_MS ?
    {name: name || 'Unknown device', seenAt: new Date(seen).toISOString()} : null;
};

export function sqliteDeviceStore(db) {
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  return {
    read: uid => one('SELECT device_id AS deviceId, device_seen_at AS seenAt FROM students WHERE uid=?', uid),
    claim(uid, deviceId, name, now) {
      const result = db.prepare(`UPDATE students SET device_id=?, device_seen_at=?, device_name=? WHERE uid=?
        AND (device_id='' OR device_id=? OR device_seen_at<?)`)
        .run(deviceId, new Date(now).toISOString(), name, uid, deviceId, new Date(now - DEVICE_LEASE_MS).toISOString());
      return result.changes > 0;
    },
    release(uid, deviceId) {
      if (deviceId) db.prepare("UPDATE students SET device_id='', device_seen_at='', device_name='' WHERE uid=? AND device_id=?").run(uid, deviceId);
    },
    reset(uid) {
      db.prepare("UPDATE students SET device_id='', device_seen_at='', device_name='' WHERE uid=?").run(uid);
    },
  };
}

export function firebaseDeviceStore({db, value}) {
  const ref = uid => db.collection('students').doc(uid);
  const cleared = {deviceId: '', deviceSeenAt: '', deviceName: ''};
  return {
    async claim(uid, deviceId, name, now) {
      return db.runTransaction(async tx => {
        const fresh = value(await tx.get(ref(uid)));
        const verdict = evaluateDevice({owner: fresh?.deviceId, seenAt: fresh?.deviceSeenAt, deviceId, now});
        if (verdict === 'block') return false;
        tx.set(ref(uid), {deviceId, deviceSeenAt: new Date(now).toISOString(), deviceName: name}, {merge: true});
        return true;
      });
    },
    async release(uid, deviceId) {
      if (!deviceId) return;
      await db.runTransaction(async tx => {
        const fresh = value(await tx.get(ref(uid)));
        if (fresh?.deviceId === deviceId) tx.set(ref(uid), cleared, {merge: true});
      });
    },
    async reset(uid) { await ref(uid).set(cleared, {merge: true}); },
  };
}
