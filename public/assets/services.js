import {connectionFailed} from './connection.js';

const firebaseBase = 'https://www.gstatic.com/firebasejs/11.10.0/';
const DEVICE_KEY = 'mission-selection-device-id';
let ebookDownloadBase = '';

// A random id for this browser/app install; the server lets only one device at a time use an account.
export function deviceId() {
  let id = '';
  try { id = localStorage.getItem(DEVICE_KEY) || ''; } catch { /* Storage unavailable; fall back to a per-load id. */ }
  if (!/^[A-Za-z0-9-]{16,64}$/.test(id)) {
    id = crypto.randomUUID();
    try { localStorage.setItem(DEVICE_KEY, id); } catch { /* Keep the in-memory id. */ }
  }
  return id;
}

export const DEVICE_CONFLICT_EVENT = 'mission-selection:device-in-use';

export async function api(path, {ctx, auth = false, method = 'GET', json, binary, image = false, blob = false,
  imageUpload, directDownload = false} = {}) {
  const signal = ctx?.signal;
  const check = () => {
    if (ctx && !ctx.current()) throw new DOMException('Request cancelled', 'AbortError');
  };
  check();
  const headers = new Headers();
  if (auth) {
    if (!ctx?.user) throw new Error('Sign in to continue.');
    let token;
    try {
      token = await ctx.user.getIdToken();
    } catch (error) {
      check();
      console.error('Could not verify the current session:', error);
      if (error.code === 'auth/network-request-failed' || !navigator.onLine) connectionFailed();
      throw new Error('Could not verify your account. Please check your connection and try again.');
    }
    headers.set('Authorization', 'Bearer ' + token);
    headers.set('X-Device-Id', deviceId());
    check();
  }
  if (json !== undefined) headers.set('Content-Type', 'application/json');
  if (binary !== undefined) headers.set('Content-Type', imageUpload || 'application/octet-stream');
  let response;
  try {
    response = await fetch(`${directDownload && ebookDownloadBase ? ebookDownloadBase : '/api'}${path}`, {
      method, headers, signal, cache: 'no-store', redirect: 'error',
      body: json === undefined ? binary : JSON.stringify(json)
    });
  } catch (error) {
    check();
    if (error.name === 'AbortError') throw error;
    if (directDownload) {
      if (!navigator.onLine) connectionFailed();
      throw new Error('The E-Book export connection was interrupted while the file was being prepared. Please retry.');
    }
    connectionFailed();
    throw new Error('Could not reach Mission Selection. Check your connection and try again.');
  }
  check();
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    check();
    const serverMessage = typeof body?.error === 'string' && body.error &&
      !/^(null|undefined)$/i.test(body.error.trim()) ? body.error.trim() : '';
    const paymentRequest = /(?:razorpay|create-order|verify-payment|payment)/i.test(path);
    const error = new Error(response.status === 401 ? 'Your session has expired. Sign in again to continue.' :
      response.status === 503 && paymentRequest ? (serverMessage || 'The payment service is temporarily unavailable. Please try again later.') :
      response.status >= 500 ? 'Something went wrong. Please try again later.' :
      serverMessage ? serverMessage : 'Could not complete the request. Please try again.');
    if (typeof body?.code === 'string') error.code = body.code;
    if (body?.code === 'device-in-use') window.dispatchEvent(new CustomEvent(DEVICE_CONFLICT_EVENT, {detail: error.message}));
    throw error;
  }
  if (image && !/^image\//i.test(response.headers.get('Content-Type') || '')) {
    throw new Error('The server did not return a book image.');
  }
  let body;
  try {
    if (directDownload && /^application\/json(?:;|$)/i.test(response.headers.get('Content-Type') || '')) {
      const exportInfo = await response.json();
      if (typeof exportInfo?.url !== 'string' || !exportInfo.url) {
        throw new Error('The server did not return a downloadable E-Book.');
      }
      const downloadResponse = await fetch(exportInfo.url, {
        cache: 'no-store', credentials: 'omit', redirect: 'error',
      });
      if (!downloadResponse.ok) throw new Error(`E-Book download failed (${downloadResponse.status}).`);
      body = await downloadResponse.blob();
    } else {
      body = image || blob ? await response.blob() : (response.status === 204 ? null :
        await response.text().then(text => text ? JSON.parse(text) : null));
    }
  } catch (error) {
    check();
    if (error.name === 'AbortError') throw error;
    console.error('Could not read the response:', error);
    if (directDownload) {
      throw new Error('The E-Book export connection was interrupted while the file was being prepared. Please retry.');
    }
    if (error.name === 'TypeError') connectionFailed();
    throw new Error('Could not complete the request. Please try again.');
  }
  check();
  return body;
}

// Frees this account for other devices. Best effort and silent: signing out must also work offline.
export async function releaseDevice({user}) {
  try {
    const token = await user.getIdToken();
    await fetch('/api/session/release', {
      method: 'POST', cache: 'no-store', keepalive: true,
      headers: {Authorization: `Bearer ${token}`, 'X-Device-Id': deviceId()},
    });
  } catch (error) {
    console.warn('Could not release this device:', error.message);
  }
}

export async function firebaseAuth() {
  const config = await api('/config');
  ebookDownloadBase = config.ebookDownloadBase || '';
  if (config.dummyLogin) return {...dummyAuth(), personalTimetable: config.personalTimetable};
  const [{initializeApp}, sdk] = await Promise.all([
    import(`${firebaseBase}firebase-app.js`),
    import(`${firebaseBase}firebase-auth.js`)
  ]);
  const auth = sdk.getAuth(initializeApp(config.firebase));
  await sdk.setPersistence(auth, sdk.browserLocalPersistence);
  return {sdk, auth, personalTimetable: config.personalTimetable,
    publishingMedia: config.publishingMedia === true};
}

// Local development only: the server enables this with `npm run start:dummy`.
function dummyAuth() {
  const key = 'mission-selection-dummy-phone';
  const accountsKey = 'mission-selection-dummy-accounts';
  const listeners = new Set();
  const defaultAccounts = JSON.parse(localStorage.getItem(accountsKey) || '{}');
  defaultAccounts.admin ||= {password: 'Ispl123#', phone: '+919999999998'};
  defaultAccounts.khilraj ||= {password: 'Ispl123#', phone: '+919999999997'};
  localStorage.setItem(accountsKey, JSON.stringify(defaultAccounts));
  const userFor = phone => ({uid: `dummy-${phone.slice(1)}`, phoneNumber: phone, getIdToken: async () => `dummy:${phone}`});
  const saved = localStorage.getItem(key);
  const auth = {dummy: true, currentUser: saved ? userFor(saved) : null};
  const update = user => {
    auth.currentUser = user;
    listeners.forEach(listener => listener(user));
  };
  const sdk = {
    onAuthStateChanged(_auth, listener) {
      listeners.add(listener);
      queueMicrotask(() => listener(auth.currentUser));
      return () => listeners.delete(listener);
    },
    async signOut() {
      localStorage.removeItem(key);
      update(null);
    },
    async createUserWithEmailAndPassword(_auth, email, password) {
      const username = email.split('@')[0];
      const phone = '+91' + String(Date.now()).slice(-10).replace(/^/, '9');
      const accounts = JSON.parse(localStorage.getItem(accountsKey) || '{}');
      accounts[username] = {password, phone};
      localStorage.setItem(accountsKey, JSON.stringify(accounts));
      const user = {...userFor(phone), email, displayName: username};
      localStorage.setItem(key, phone);
      update(user);
      return {user};
    },
    async signInWithEmailAndPassword(_auth, email, password) {
      const username = email.split('@')[0];
      const accounts = JSON.parse(localStorage.getItem(accountsKey) || '{}');
      if (!accounts[username] || accounts[username].password !== password) {
        throw Object.assign(new Error('bad'), {code: 'auth/invalid-credential'});
      }
      const phone = accounts[username].phone;
      const user = {...userFor(phone), email, displayName: username};
      localStorage.setItem(key, phone);
      update(user);
      return {user};
    },
    async updateProfile(user, {displayName}) { user.displayName = displayName; },
    async updatePasswordByUsername(username, password) {
      const accounts = JSON.parse(localStorage.getItem(accountsKey) || '{}');
      if (!accounts[username]) throw Object.assign(new Error('Account not found'), {code: 'auth/user-not-found'});
      accounts[username].password = password;
      localStorage.setItem(accountsKey, JSON.stringify(accounts));
    },
  };
  return {sdk, auth};
}
