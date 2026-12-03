import {expect, test} from '@playwright/test';

// A minimal in-browser stand-in for the Firebase Auth SDK so the real sign-in screens run without Google services.
const fakeApp = 'export const initializeApp = (config, name = "[default]") => ({config, name});';
const fakeAuth = `
const accounts = (window.__accounts ||= new Map());
const apps = new Map();
export const browserLocalPersistence = 'local';
export const inMemoryPersistence = 'memory';
export const getAuth = app => {
  if (!apps.has(app)) apps.set(app, {currentUser: null, listeners: new Set(), persistence: 'local'});
  return apps.get(app);
};
export const setPersistence = async (auth, persistence) => { auth.persistence = persistence; };
const publish = (auth, user) => { auth.currentUser = user; auth.listeners.forEach(listener => listener(user)); };
const userFor = (account, provider) => ({
  uid: account.uid, phoneNumber: account.phone, email: account.email, displayName: account.displayName,
  providerData: account.email ? [{providerId: 'password'}] : [],
  getIdToken: async () => 'dummy:' + account.phone,
  getIdTokenResult: async () => ({signInProvider: provider}),
  account, provider,
});
export const onAuthStateChanged = (auth, listener) => {
  auth.listeners.add(listener);
  queueMicrotask(() => listener(auth.currentUser));
  return () => auth.listeners.delete(listener);
};
export const signOut = async auth => publish(auth, null);
export const signInWithEmailAndPassword = async (auth, email, password) => {
  const account = [...accounts.values()].find(item => item.email === email);
  if (!account || account.password !== password) throw Object.assign(new Error('bad'), {code: 'auth/invalid-credential'});
  const user = userFor(account, 'password');
  publish(auth, user);
  return {user};
};
export const createUserWithEmailAndPassword = async (auth, email, password) => {
  if ([...accounts.values()].some(item => item.email === email)) throw Object.assign(new Error('taken'), {code: 'auth/email-already-in-use'});
  const phone = '+919' + String(Date.now()).slice(-9);
  const account = {uid: 'fake-' + phone.slice(3), phone, email, password, displayName: email.split('@')[0]};
  accounts.set(phone, account);
  const user = userFor(account, 'password');
  publish(auth, user);
  return {user};
};
export const EmailAuthProvider = {credential: (email, password) => ({email, password})};
export const linkWithCredential = async (user, credential) => {
  if ([...accounts.values()].some(item => item.email === credential.email)) {
    throw Object.assign(new Error('taken'), {code: 'auth/email-already-in-use'});
  }
  Object.assign(user.account, credential);
  // Like Firebase, linking updates and returns the same signed-in user object.
  Object.assign(user, {email: credential.email, providerData: [{providerId: 'password'}]});
  return {user};
};
export const updateProfile = async (user, {displayName}) => { user.account.displayName = displayName; };
export const updatePassword = async (user, password) => { user.account.password = password; };
export const reauthenticateWithCredential = async () => {};
`;

async function installFakeFirebase(page, accounts = []) {
  await page.addInitScript(list => {
    window.__accounts = new Map(list.map(item => [item.phone, item]));
  }, accounts);
  await page.route('**/api/config', async route => {
    const config = await (await route.fetch()).json();
    await route.fulfill({json: {...config, dummyLogin: false, firebase: {apiKey: 'fake', authDomain: 'fake', projectId: 'fake'}}});
  });
  await page.route('https://www.gstatic.com/firebasejs/**/firebase-app.js', route =>
    route.fulfill({contentType: 'text/javascript', body: fakeApp}));
  await page.route('https://www.gstatic.com/firebasejs/**/firebase-auth.js', route =>
    route.fulfill({contentType: 'text/javascript', body: fakeAuth}));
}

const unique = () => `9${String(Date.now()).slice(-9)}`;
const signedUp = phone => ({uid: `fake-${phone}`, phone: `+91${phone}`, email: 'asha@accounts.mission-selection.invalid',
  password: 'secret-pass-1', displayName: 'asha'});

test('first sign-in uses an OTP once; every later sign-in needs only the username and password', async ({page}) => {
  const phone = unique();
  await installFakeFirebase(page);
  await page.goto('/#signin');
  await expect(page.getByLabel('Username')).toBeVisible();
  await expect(page.getByLabel('6-Digit OTP')).toHaveCount(0);

  await page.getByRole('button', {name: 'New Here? Sign Up with OTP'}).click();
  await page.getByLabel('Mobile Number').fill(phone);
  await page.getByRole('checkbox', {name: 'CCE'}).check();
  await page.getByRole('button', {name: 'Send OTP'}).click();
  await page.getByLabel('6-Digit OTP').fill('123456');
  await page.getByRole('button', {name: 'Verify and Sign In'}).click();
  await page.getByLabel('Username').fill('Asha');
  await page.getByLabel('Set Password', {exact: true}).fill('secret-pass-1');
  await page.getByLabel('Confirm Password').fill('secret-pass-1');
  await page.getByRole('button', {name: 'Create Account'}).click();
  await expect(page).toHaveURL(/#home/);

  await page.goto('/#profile');
  await page.getByRole('button', {name: 'Sign Out'}).click();
  await expect(page).toHaveURL(/#signin/);
  await expect(page.getByLabel('6-Digit OTP')).toHaveCount(0);
  await page.getByLabel('Username').fill('asha');
  await page.getByLabel('Password', {exact: true}).fill('wrong-password');
  await page.getByRole('button', {name: 'Sign In', exact: true}).click();
  await expect(page.getByText('The username or password is incorrect.')).toBeVisible();
  await page.getByLabel('Password', {exact: true}).fill('secret-pass-1');
  await page.getByRole('button', {name: 'Sign In', exact: true}).click();
  // Sign-out remembers the page you left, so signing back in returns there.
  await expect(page).toHaveURL(/#profile/);
  await page.goto('/#home');
  await expect(page.getByText('Hello, asha')).toBeVisible();
});

test('new signup never opens the reset-password screen', async ({page}) => {
  const phone = unique();
  await installFakeFirebase(page);
  await page.goto('/#signin');
  await page.getByRole('button', {name: 'New Here? Sign Up with OTP'}).click();
  await page.getByLabel('Mobile Number').fill(phone);
  await page.getByRole('checkbox', {name: 'CCE'}).check();
  await page.getByRole('button', {name: 'Send OTP'}).click();
  await page.getByLabel('6-Digit OTP').fill('123456');
  await page.getByRole('button', {name: 'Verify and Sign In'}).click();
  await expect(page.getByLabel('Username')).toBeVisible();
  await expect(page.getByLabel('Set Password', {exact: true})).toBeVisible();
  await expect(page.getByLabel('New Password', {exact: true})).toHaveCount(0);
  await expect(page.getByRole('button', {name: 'Set New Password'})).toHaveCount(0);
});

test('signup with an existing password account returns to normal password login', async ({page}) => {
  const phone = unique();
  await installFakeFirebase(page, [signedUp(phone)]);
  await page.goto('/#signin');
  await page.getByRole('button', {name: 'New Here? Sign Up with OTP'}).click();
  await page.getByLabel('Mobile Number').fill(phone);
  await page.getByRole('checkbox', {name: 'CCE'}).check();
  await page.getByRole('button', {name: 'Send OTP'}).click();
  await page.getByLabel('6-Digit OTP').fill('123456');
  await page.getByRole('button', {name: 'Verify and Sign In'}).click();
  await expect(page.getByText('This mobile number already has an account. Sign in with your username and password.')).toBeVisible();
  await expect(page.getByRole('button', {name: 'Sign In', exact: true})).toBeVisible();
  await expect(page.getByLabel('New Password', {exact: true})).toHaveCount(0);
});

test('forgotten passwords are reset with an OTP and the new password works immediately', async ({page}) => {
  const phone = unique();
  await installFakeFirebase(page, [signedUp(phone)]);
  await page.goto('/#signin');
  await page.getByRole('button', {name: 'Forgot Password?'}).click();
  await expect(page.getByText('Verify your mobile number with an OTP to set a new password.')).toBeVisible();
  await expect(page.getByLabel('Exams you are preparing for')).toHaveCount(0);
  await page.getByLabel('Mobile Number').fill(phone);
  await page.getByRole('button', {name: 'Send OTP'}).click();
  await page.getByLabel('6-Digit OTP').fill('123456');
  await page.getByRole('button', {name: 'Verify and Sign In'}).click();
  await page.getByLabel('New Password', {exact: true}).fill('brand-new-pass-2');
  await page.getByLabel('Confirm New Password').fill('brand-new-pass-2');
  await page.getByRole('button', {name: 'Set New Password'}).click();
  await expect(page).toHaveURL(/#home/);
  expect(await page.evaluate(() => [...window.__accounts.values()][0].password)).toBe('brand-new-pass-2');
});

test('a second device is told to sign out elsewhere and stays signed out', async ({page}) => {
  const phone = unique();
  await installFakeFirebase(page, [signedUp(phone)]);
  const message = 'Your account is already logged in on another device. Kindly sign out there and then try to log in here.';
  await page.route('**/api/me', route => route.fulfill({status: 403, json: {error: message, code: 'device-in-use'}}));
  await page.goto('/#signin');
  await page.getByLabel('Username').fill('asha');
  await page.getByLabel('Password', {exact: true}).fill('secret-pass-1');
  await page.getByRole('button', {name: 'Sign In', exact: true}).click();
  await expect(page.getByText(message).first()).toBeVisible();
  await expect(page).toHaveURL(/#signin/);
  await expect(page.getByLabel('Username')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('mission-selection-device-id'))).toMatch(/^[0-9a-f-]{36}$/);
});

test('every authenticated request identifies the device, and a takeover signs the session out', async ({page}) => {
  const phone = unique();
  await installFakeFirebase(page, [signedUp(phone)]);
  const seen = [];
  let taken = false;
  await page.route('**/api/my-courses', route => {
    seen.push(route.request().headers()['x-device-id']);
    if (!taken) return route.continue();
    return route.fulfill({status: 403, json: {error: 'Your account is already logged in on another device. Kindly sign out there and then try to log in here.', code: 'device-in-use'}});
  });
  await page.goto('/#signin');
  await page.getByLabel('Username').fill('asha');
  await page.getByLabel('Password', {exact: true}).fill('secret-pass-1');
  await page.getByRole('button', {name: 'Sign In', exact: true}).click();
  await expect(page).toHaveURL(/#home/);
  await page.goto('/#my-courses');
  await expect.poll(() => seen.length).toBeGreaterThan(0);
  expect(seen[0]).toMatch(/^[0-9a-f-]{36}$/);

  taken = true;
  await page.goto('/#home');
  await page.goto('/#my-courses');
  await expect(page.getByLabel('Username')).toBeVisible();
  await expect(page.locator('#notice')).toContainText('already logged in on another device');
});
