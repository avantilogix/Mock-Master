import {fail} from './documents.js';

// A credit is worth ₹1 at checkout (see checkoutAmounts), so the reward is a whole number of rupees.
export const DEFAULT_REFERRAL_REWARD = 100;
export const MAX_REFERRAL_REWARD = 10_000;
const KEY = 'referral-reward';

export function rewardInput(body) {
  const amount = body?.amount;
  if (!Number.isInteger(amount) || amount < 0 || amount > MAX_REFERRAL_REWARD) {
    fail(422, `Enter a whole-rupee reward from 0 to ${MAX_REFERRAL_REWARD.toLocaleString('en-IN')}.`);
  }
  return amount;
}

export const rewardView = configured => ({
  amount: configured ?? DEFAULT_REFERRAL_REWARD, isDefault: configured === null, defaultAmount: DEFAULT_REFERRAL_REWARD,
  max: MAX_REFERRAL_REWARD,
});

// Admin CRUD for the credit a student earns when a friend applies their referral code.
export function registerReferralRewardAdmin(api, store) {
  api.get('/admin/referral-reward', async (_req, res) => res.json(rewardView(await store.read())));
  api.put('/admin/referral-reward', async (req, res) => {
    await store.write(rewardInput(req.body));
    res.json(rewardView(await store.read()));
  });
  api.delete('/admin/referral-reward', async (_req, res) => {
    await store.clear();
    res.json(rewardView(null));
  });
}

export function sqliteReferralReward(db) {
  return {
    read() {
      const row = db.prepare('SELECT value FROM settings WHERE key=?').get(KEY);
      return row ? Number(row.value) : null;
    },
    write(amount) {
      db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value=excluded.value')
        .run(KEY, String(amount));
    },
    clear() { db.prepare('DELETE FROM settings WHERE key=?').run(KEY); },
  };
}

export function firebaseReferralReward(db) {
  const ref = db.collection('settings').doc(KEY);
  return {
    async read() {
      const amount = (await ref.get()).data()?.amount;
      return Number.isInteger(amount) ? amount : null;
    },
    async write(amount) { await ref.set({amount}); },
    async clear() { await ref.delete(); },
  };
}

export const currentReward = async store => (await store.read()) ?? DEFAULT_REFERRAL_REWARD;
