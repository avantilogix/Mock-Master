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

function newUser() {
  const id = `${String(Date.now()).slice(-8)}${Math.floor(Math.random() * 90 + 10)}`;
  return {first: 'Asha', last: 'Patel', mobile: `9${id.slice(0, 9)}`, email: `asha.${id}@example.com`,
    username: `asha${id}`, password: 'secret-pass-1'};
}

async function openSignUp(page) {
  await page.goto('/#signin');
  await page.getByRole('button', {name: 'Register Yourself'}).click();
}

async function fillSignUp(page, user, overrides = {}) {
  const values = {...user, ...overrides};
  await page.getByLabel('First Name').fill(values.first);
  await page.getByLabel('Last Name').fill(values.last);
  await page.getByLabel('Mobile Number').fill(values.mobile);
  await page.getByLabel('Email ID').fill(values.email);
  await page.getByLabel('Username').fill(values.username);
  await page.getByLabel('Password', {exact: true}).fill(values.password);
  await page.getByLabel('Confirm Password').fill(values.confirm ?? values.password);
  await page.getByRole('checkbox', {name: 'CCE'}).check();
}

async function signUp(page, user) {
  await installFakeFirebase(page);
  await openSignUp(page);
  await fillSignUp(page, user);
  await page.getByRole('button', {name: 'Send OTP'}).click();
  await page.getByLabel('6-Digit OTP').fill('123456');
  await page.getByRole('button', {name: 'Verify and Create Account'}).click();
  await expect(page).not.toHaveURL(/#signin/);
}

test('sign-up needs an email OTP and the saved details show on the profile', async ({page}) => {
  const user = newUser();
  await signUp(page, user);
  await page.goto('/#profile');
  await expect(page.getByText(`Mobile: ${user.mobile}`)).toBeVisible();
  await expect(page.getByText(`Email: ${user.email}`)).toBeVisible();
  // A completed sign-up is never sent to the "complete your profile" form.
  await expect(page.getByText('Complete your profile to continue')).toHaveCount(0);
});

test('every sign-up field is validated before an OTP is sent', async ({page}) => {
  const user = newUser();
  await installFakeFirebase(page);
  await openSignUp(page);
  await fillSignUp(page, user, {confirm: 'different-pass-2'});
  await page.getByRole('button', {name: 'Send OTP'}).click();
  await expect(page.getByText('The passwords do not match.')).toBeVisible();

  await page.getByLabel('Confirm Password').fill(user.password);
  await page.getByLabel('Mobile Number').fill('12345');
  await page.getByRole('button', {name: 'Send OTP'}).click();
  await expect(page.getByText('Enter a 10-digit Indian mobile number.')).toBeVisible();
  await expect(page.getByLabel('6-Digit OTP')).toHaveCount(0);
});

test('a wrong OTP does not create the account', async ({page}) => {
  const user = newUser();
  await installFakeFirebase(page);
  await openSignUp(page);
  await fillSignUp(page, user);
  await page.getByRole('button', {name: 'Send OTP'}).click();
  await page.getByLabel('6-Digit OTP').fill('000000');
  await page.getByRole('button', {name: 'Verify and Create Account'}).click();
  await expect(page.getByText('The OTP is incorrect.')).toBeVisible();
  await expect(page).toHaveURL(/#signin/);
});

test('after sign-up only the username and password are needed to sign in', async ({page}) => {
  const user = newUser();
  await signUp(page, user);
  await page.getByRole('button', {name: 'Sign out'}).click();
  await expect(page).toHaveURL(/#signin/);
  await expect(page.getByLabel('6-Digit OTP')).toHaveCount(0);

  await page.getByLabel('Username').fill(user.username);
  await page.getByLabel('Password', {exact: true}).fill('wrong-password-9');
  await page.getByRole('button', {name: 'Sign In', exact: true}).click();
  await expect(page.getByText('The username or password is incorrect.')).toBeVisible();

  await page.getByLabel('Password', {exact: true}).fill(user.password);
  await page.getByRole('button', {name: 'Sign In', exact: true}).click();
  await expect(page).not.toHaveURL(/#signin/);
});

test('forgot password verifies an email OTP, saves a new password and returns to sign-in', async ({page}) => {
  const phone = unique();
  await installFakeFirebase(page, [signedUp(phone)]);
  await page.goto('/#signin');
  await page.getByRole('button', {name: 'Forgot Password'}).click();
  await page.getByLabel('Username').fill('asha');
  await page.getByLabel('Email ID').fill('asha@example.com');
  await page.getByRole('button', {name: 'Send OTP'}).click();
  await page.getByLabel('6-Digit OTP').fill('123456');
  await page.getByRole('button', {name: 'Verify OTP'}).click();

  await page.getByLabel('New Password', {exact: true}).fill('brand-new-pass-2');
  await page.getByLabel('Confirm New Password').fill('does-not-match-4');
  await page.getByRole('button', {name: 'Save Password'}).click();
  await expect(page.getByText('The passwords do not match.')).toBeVisible();

  await page.getByLabel('Confirm New Password').fill('brand-new-pass-2');
  await page.getByRole('button', {name: 'Save Password'}).click();
  await expect(page.getByText(/Password changed successfully/)).toBeVisible();
  await expect(page.getByRole('button', {name: 'Sign In', exact: true})).toBeVisible();
});

test('a second device is told to sign out elsewhere and stays signed out', async ({page}) => {
  const phone = unique();
  await installFakeFirebase(page, [signedUp(phone)]);
  const message = 'Already logged in another device.';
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
    return route.fulfill({status: 403, json: {error: 'Already logged in another device.', code: 'device-in-use'}});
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
  await expect(page.locator('#notice')).toContainText('Already logged in another device.');
});
