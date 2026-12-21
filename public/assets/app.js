import {showCatalog, showContentLibrary, showCourse, showCourseDiscussion, showDashboard, showMyCourses} from './course.js?v=users-source-v1';
import {api, DEVICE_CONFLICT_EVENT, firebaseAuth, releaseDevice} from './services.js';
import {PENDING_PROFILE_KEY, showSignIn} from './signin.js?v=signup-prefill-v1';
import {examPreferenceField, normalizeExamPreferences} from './exam-preferences.js';
import {downloadMessage, savePdfDownload} from './saved-content.js?v=merge-resolved-v1';
import {deleteAccountSection, showDeleteAccountPage} from './delete-account.js';
import {checkConnection, isConnected} from './connection.js';
import {backLink, bindForm, button, el, field, heading, icon, iconAction, idPart, link, loadInto, panel, run, say, setBackHandler, status, textValue} from './ui.js?v=merge-resolved-v1';

const main = document.querySelector('#main');
const nav = document.querySelector('#nav');
const notice = document.querySelector('#notice');
const offlineArea = document.querySelector('#offline-area');
const notificationLink = document.querySelector('.header-notifications');
const headerSignOut = document.querySelector('.header-signout');
const headerPage = document.querySelector('.header-page');
const headerBack = headerPage.querySelector('.header-page-back');
const headerTitle = headerPage.querySelector('.header-page-title');
let currentPageBack;
headerBack.addEventListener('click', () => currentPageBack?.click());
main.addEventListener('click', event => {
  const pageBack = event.target.closest('.page-heading-row > .page-back, #main > .page-back');
  if (pageBack && currentPageBack && currentPageBack !== pageBack) {
    event.preventDefault();
    event.stopPropagation();
    currentPageBack.click();
  }
}, true);
function alignPageBackWithHeading() {
  const pageBack = main.querySelector('.page-heading-row > .page-back, .page-heading-row > .back') ||
    main.querySelector(':scope > .page-back, :scope > .back');
  const title = main.querySelector('h1');
  const adminBack = main.querySelector('.admin-section-toolbar .admin-back-button');
  const adminTitle = main.querySelector('.admin-section-toolbar h2');
  const nestedBack = ['materials', 'test-series', 'current-affairs', 'course'].includes(main.dataset.page) ?
    [...main.querySelectorAll('.course-folder-back, .affairs-back')]
      .filter(control => control.parentElement.getClientRects().length).at(-1) : null;
  currentPageBack = adminBack || nestedBack || pageBack;
  if (pageBack && currentPageBack !== pageBack) {
    if (!pageBack.dataset.backLabel) pageBack.dataset.backLabel = pageBack.getAttribute('aria-label') || 'Back';
    const label = currentPageBack.getAttribute('aria-label') || 'Back';
    pageBack.setAttribute('aria-label', label);
    pageBack.title = label;
  } else if (pageBack?.dataset.backLabel) {
    pageBack.setAttribute('aria-label', pageBack.dataset.backLabel);
    pageBack.title = pageBack.dataset.backLabel;
    delete pageBack.dataset.backLabel;
  }
  headerPage.hidden = !currentPageBack || !title;
  document.body.classList.toggle('has-page-header', !headerPage.hidden);
  if (!headerPage.hidden) {
    const text = (adminTitle || title).textContent;
    if (headerTitle.textContent !== text) headerTitle.textContent = text;
    const label = currentPageBack.getAttribute('aria-label') || 'Back';
    headerBack.setAttribute('aria-label', label);
    headerBack.title = label;
  }
  if (!pageBack || !title) return;
  let headingRow = title.parentElement;
  if (!headingRow) return;
  if (!headingRow.classList.contains('page-heading-row')) {
    headingRow = el('div', {class: 'page-heading-row'});
    title.parentElement.insertBefore(headingRow, title);
    headingRow.append(title);
  }
  if (!headingRow.contains(pageBack)) headingRow.prepend(pageBack);
}
new MutationObserver(alignPageBackWithHeading).observe(main, {childList: true, subtree: true});
const routes = new Map([
  ['home', 0], ['catalog', 0], ['my-courses', 0], ['test-series', 0], ['book-store', 0], ['materials', 0],
  ['free-materials', 0], ['free-material', 1], ['free-tests', 0],
  ['current-affairs', 0], ['pyqs', 0], ['syllabus', 0], ['progress', 0], ['notifications', 0],
  ['timetable', 0], ['referrals', 0], ['downloads', 0],
  ['videos', 0], ['groups', 0], ['share-app', 0], ['about', 0], ['privacy', 0], ['terms', 0], ['copyright', 0], ['saved', 2],
  ['course', 1], ['course-group', 1], ['test', 2], ['book', 2], ['ebook', 1], ['ebook-demo', 1], ['resource', 1], ['video', 2], ['leaderboard', 2], ['signin', 0],
  ['profile', 0], ['orders', 0], ['support', 0], ['delete-account', 0], ['admin', 0], ['admin-course', 1], ['admin-publish-test', 2]
]);
let firebase;
let session;
let view;
let authState = 'idle';
let signingOut = false;
let phoneLoginPending = false;
let disabledAccountNotice = false;
let activeHash;
let examNavigationGuard;
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

function guardExamNavigation(guard) {
  examNavigationGuard = guard;
  history.pushState({examGuard: true}, '', location.href);
  return () => {
    if (examNavigationGuard === guard) examNavigationGuard = null;
  };
}
function navigateBack(fallback) {
  if (window.__missionPaymentInProgress) {
    notice.textContent = 'Payment is in progress. Cancel or complete Checkout before leaving this page.';
    return;
  }
  if (examNavigationGuard) {
    examNavigationGuard();
    return;
  }
  const editing = main.querySelector('.admin-editor-view[data-editing]');
  if (editing) {
    editing.dispatchEvent(new Event('admin-edit-cancel'));
    return;
  }
  if (location.hash !== fallback) location.hash = fallback;
}
setBackHandler(navigateBack);

window.__missionSelectionBack = () => {
  if (window.__missionPaymentInProgress) {
    navigateBack(activeHash || '#home');
    return true;
  }
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(error => {
      console.error('Could not exit fullscreen:', error);
      notice.textContent = 'Use the fullscreen control to return to the page.';
    });
    return true;
  }
  const dialog = [...document.querySelectorAll('dialog[open]')].at(-1);
  if (dialog) {
    if (dialog.dispatchEvent(new Event('cancel', {cancelable: true}))) dialog.close();
    return true;
  }
  if (examNavigationGuard || main.querySelector('.admin-editor-view[data-editing]')) {
    navigateBack(activeHash || '#home');
    return true;
  }
  alignPageBackWithHeading();
  if (currentPageBack?.isConnected) {
    currentPageBack.click();
    return true;
  }
  if (!['home', 'signin'].includes(route().page)) {
    navigateBack('#home');
    return true;
  }
  return false;
};

function route(hash = location.hash) {
  const [path, query] = hash.slice(1).split('?', 2);
  const [page, ...encoded] = (path || 'home').split('/');
  try {
    const args = encoded.map(decodeURIComponent);
    if (routes.get(page) === args.length &&
        args.every(value => value && !['.', '..', 'null', 'undefined'].includes(value.toLowerCase()))) {
      return {page, args, query: new URLSearchParams(query)};
    }
  } catch { /* Invalid percent encoding. */ }
  return {page: 'missing', args: []};
}

function nextAfterSignIn(parsed) {
  const next = parsed.query?.get('next');
  if (!next?.startsWith('#') || ['signin', 'missing'].includes(route(next).page)) return '#home';
  return next;
}

function signInLink(label = 'Sign In') {
  const next = location.hash || '#catalog';
  return link(label, `#signin?${new URLSearchParams({next})}`, 'button');
}

async function startAuth() {
  if (authState === 'loading') return;
  if (!isConnected()) {
    authState = 'error';
    render();
    return;
  }
  authState = 'loading';
  render();
  try {
    firebase = await firebaseAuth();
    firebase.sdk.onAuthStateChanged(firebase.auth, user => {
      if (phoneLoginPending) return;
      const first = authState !== 'ready';
      authState = 'ready';
      if (signingOut && user) return;
      if (user !== (session?.user ?? null)) setSession(user);
      else if (first) render();
    });
  } catch (error) {
    console.error('Sign-in initialization failed:', error);
    authState = 'error';
    await checkConnection();
    render();
  }
}

function setSession(user) {
  session?.controller.abort();
  notice.textContent = '';
  session = null;
  if (user) {
    const controller = new AbortController();
    const current = {
      user, controller, signal: controller.signal, pending: true,
      current: () => session === current && !controller.signal.aborted && firebase.auth.currentUser === user
    };
    session = current;
    initializeProfile(current);
  }
  if (headerSignOut) headerSignOut.hidden = !user;
  render(true);
}

async function signOutAccount() {
  if (signingOut) return;
  signingOut = true;
  const leaving = session;
  setSession(null);
  try {
    if (leaving) await releaseDevice(leaving);
    await firebase.sdk.signOut(firebase.auth);
    notice.textContent = 'Signed out.';
  } catch {
    setSession(firebase.auth.currentUser);
    notice.textContent = 'Could not sign out. Please try again.';
  } finally {
    signingOut = false;
  }
}
headerSignOut?.addEventListener('click', signOutAccount);

function completePhoneLogin(user) {
  phoneLoginPending = false;
  authState = 'ready';
  disabledAccountNotice = false;
  setSession(user);
}

async function rejectDisabledAccount() {
  phoneLoginPending = true;
  try {
    await firebase.sdk.signOut(firebase.auth);
  } catch (error) {
    phoneLoginPending = false;
    throw Object.assign(new Error('Your account is disabled, but sign-out failed. Please try again.'), {
      code: 'auth/sign-out-failed', cause: error,
    });
  }
  phoneLoginPending = false;
  disabledAccountNotice = true;
  history.replaceState(null, '', '#signin');
  setSession(null);
}

async function refreshProfile(current) {
  const me = await api('/me', {ctx: current, auth: true});
  if (current.current()) current.me = me;
}

// If saving the sign-up form was interrupted, finish it with the details the user already entered.
async function saveSignupProfile(current) {
  if (current.me?.profileComplete !== false || current.me.admin) return;
  let pending;
  try { pending = JSON.parse(sessionStorage.getItem(PENDING_PROFILE_KEY) || 'null'); } catch { pending = null; }
  if (!pending || pending.username !== current.me.username) return;
  const {username, ...fields} = pending;
  try {
    await api('/me', {ctx: current, auth: true, method: 'PUT',
      json: {name: `${fields.firstName} ${fields.lastName}`.trim(), ...fields}});
    sessionStorage.removeItem(PENDING_PROFILE_KEY);
    await refreshProfile(current);
  } catch (error) {
    console.error('Could not finish saving the sign-up profile:', error);
  }
}

async function initializeProfile(current) {
  try {
    await refreshProfile(current);
    await saveSignupProfile(current);
    recoverPendingPayments(current);
  } catch (error) {
    if (error.code === 'account-disabled' && current.current()) {
      try {
        await rejectDisabledAccount();
      } catch (signOutError) {
        if (current.current()) current.error = signOutError.message;
      }
    } else if (current.current()) current.error = error.message;
  } finally {
    if (current.current()) {
      current.pending = false;
      render(main.contains(document.activeElement));
    }
  }
}

// A payment Razorpay captured can miss its in-app confirmation (for example when Android kills the
// app during a UPI switch). Ask the server to reconcile such orders whenever a session starts.
async function recoverPendingPayments(current) {
  try {
    const result = await api('/recover-payments', {ctx: current, auth: true, method: 'POST'});
    if (result?.recovered && current.current()) render();
  } catch { /* Recovery runs again on the next sign-in, and checkout itself also reconciles. */ }
}

function renderNav(parsed) {
  nav.hidden = !session;
  document.body.classList.toggle('has-navigation', Boolean(session));
  if (!session) {
    nav.replaceChildren();
    return;
  }
  const catalogActive = ['catalog', 'course', 'test', 'book', 'ebook', 'ebook-demo', 'test-series', 'book-store', 'materials'].includes(parsed.page);
  const navLink = (label, short, glyph, href, active) => el('a', {href, 'data-short': short, 'aria-label': label, 'aria-current': active ? 'page' : null},
    el('span', {class: 'nav-indicator'}, icon(glyph, 'line-icon')), el('span', {class: 'nav-label', 'data-short': short}, label));
  nav.replaceChildren(navLink('Home', 'Home', 'home', '#home', parsed.page === 'home'),
    navLink('All Courses', 'Courses', 'missions', '#catalog', catalogActive),
    navLink('My Courses', 'My', 'courses', '#my-courses', parsed.page === 'my-courses'),
    navLink('Downloads', 'Downloads', 'download', '#downloads', parsed.page === 'downloads'),
    navLink('Profile', 'Me', 'profile', '#profile', parsed.page === 'profile'));
  if (session?.me?.admin) nav.append(navLink('Admin', 'Admin', 'admin', '#admin',
    parsed.page === 'admin' || parsed.page === 'admin-course'));
  nav.style.setProperty('--nav-count', nav.children.length);
}

function profileUnavailable() {
  const feedback = status();
  const current = session;
  if (current?.pending) {
    say(feedback, 'Loading your account…');
    return feedback;
  }
  say(feedback, current?.error || 'Your account could not load.', true);
  const retry = button('Retry Account Lookup', 'secondary');
  retry.addEventListener('click', () => run(retry, feedback, async () => {
    await refreshProfile(current);
    if (current.current()) render(true);
  }, 'Loading your account…'));
  return el('div', {}, feedback, retry);
}

function showProfile(ctx, socialFooter) {
  const feedback = status();
  const accountFeedback = status();
  const passwordFeedback = status();
  const disable = button('Disable My Account', 'danger secondary');
  const disableFeedback = status();
  const cancelDisable = button('Cancel', 'secondary');
  const confirmDisable = button('Disable Account', 'danger');
  const disableDialog = el('dialog', {class: 'confirm-dialog', 'aria-labelledby': 'disable-account-title',
    'aria-describedby': 'disable-account-description'},
    el('h2', {id: 'disable-account-title'}, 'Disable your account?'),
    el('p', {id: 'disable-account-description'}, 'You will be signed out and will need to contact support to reactivate your account.'),
    el('div', {class: 'actions'}, cancelDisable, confirmDisable), disableFeedback);
  let accountDisabled = false;
  disable.addEventListener('click', () => {
    disableFeedback.textContent = '';
    disableDialog.showModal();
    cancelDisable.focus();
  });
  cancelDisable.addEventListener('click', () => disableDialog.close());
  disableDialog.addEventListener('cancel', event => {
    if (confirmDisable.disabled) event.preventDefault();
  });
  confirmDisable.addEventListener('click', () => run(confirmDisable, disableFeedback, async () => {
    cancelDisable.disabled = true;
    try {
      if (!accountDisabled) {
        await api('/me/disable', {ctx, auth: true, method: 'POST'});
        accountDisabled = true;
      }
      try {
        await firebase.sdk.signOut(firebase.auth);
      } catch {
        throw new Error('Your account was disabled, but sign-out failed. Please try again.');
      }
      history.replaceState(null, '', '#signin');
      if (session) setSession(null);
      else render(true);
    } finally {
      cancelDisable.disabled = false;
    }
  }, 'Disabling account…'));
  const account = panel('Account');
  const accountSummary = el('div', {class: 'profile-summary'});
  const accountEditor = el('div', {class: 'profile-editor', hidden: ''});
  account.classList.add('profile-account');
  account.append(accountSummary, accountEditor);
  main.append(...heading('Profile', 'Manage your learning, account, and preferences.'), account);
  if (!session.me) {
    main.append(panel('Display Name', profileUnavailable()));
    return;
  }
  const splitName = () => {
    if (session.me.firstName || session.me.lastName) {
      return {first: session.me.firstName || '', last: session.me.lastName || ''};
    }
    const name = String(session.me.name || '').trim();
    const parts = name.split(/\s+/);
    return {first: parts.shift() || '', last: parts.join(' ')};
  };
  const initialName = splitName();
  const profileRequired = session.me.profileComplete === false && !session.me.admin;
  const firstName = el('input', {required: '', autocomplete: 'given-name', maxlength: '50', value: initialName.first});
  const lastName = el('input', {required: '', autocomplete: 'family-name', maxlength: '50', value: initialName.last});
  const username = el('input', {type: 'text', autocomplete: 'username', readonly: '',
    value: typeof session.me.username === 'string' &&
      !['', 'null', 'undefined'].includes(session.me.username.trim().toLowerCase()) ?
      session.me.username.trim() : ''});
  const mobile = el('input', {type: 'tel', autocomplete: 'tel', inputmode: 'numeric', maxlength: '11',
    required: '', value: session.me.mobile || ''});
  mobile.addEventListener('input', () => {
    const digits = mobile.value.replace(/\D/g, '').slice(0, 10);
    mobile.value = digits.length > 5 ? `${digits.slice(0, 5)} ${digits.slice(5)}` : digits;
  });
  const email = el('input', {type: 'email', autocomplete: 'email', required: '', maxlength: '254',
    value: session.me.email || ''});
  const exams = examPreferenceField(session.me.examPreferences || session.me.examPreference);
  const save = button('Save Profile', null, 'submit');
  const cancel = button('Cancel', 'secondary');
  const form = el('form', {},
    el('div', {class: 'profile-edit-grid'},
      field('First Name', firstName), field('Last Name', lastName),
      field('Username', username), field('Mobile Number', mobile),
      field('Email ID', email)),
    field('Target Exams', exams.node,
    'Choose one or multiple exams to personalize your preparation.'),
    el('div', {class: 'actions'}, save, cancel), feedback);
  const showSavedName = () => {
    const displayName = typeof session.me.username === 'string' &&
      !['', 'null', 'undefined'].includes(session.me.username.trim().toLowerCase()) ?
      session.me.username.trim() : 'User';
    const edit = button('', 'icon-button secondary');
    edit.setAttribute('aria-label', 'Edit profile');
    edit.title = 'Edit profile';
    edit.append(icon('edit', 'line-icon'));
    edit.addEventListener('click', () => {
      accountEditor.hidden = false;
      edit.hidden = true;
      firstName.focus();
    });
    accountSummary.replaceChildren(
      el('div', {class: 'profile-avatar'}, 
        el('div', {class: 'avatar', 'aria-hidden': 'true'}, displayName.slice(0, 1).toUpperCase()), edit),
      el('div', {class: 'profile-identity'}, el('div', {class: 'profile-name-row'},
        el('h3', {}, displayName)),
        session.me.mobile ?
          el('p', {class: 'muted'}, `Mobile: ${session.me.mobile}`) : null,
        session.me.email ?
          el('p', {class: 'muted'}, `Email: ${session.me.email}`) : null,
        el('p', {class: 'profile-exam'}, normalizeExamPreferences(session.me.examPreferences || session.me.examPreference)
          .join(' · ') || 'Choose your target exams'),
        el('span', {class: 'profile-course-count'},
          `${session.me.purchases?.length || 0} courses unlocked`)));
  };
  cancel.addEventListener('click', () => {
    const cancelName = splitName();
    firstName.value = cancelName.first;
    lastName.value = cancelName.last;
    mobile.value = session.me.mobile || '';
    email.value = session.me.email || '';
    exams.set(session.me.examPreferences || session.me.examPreference);
    accountEditor.hidden = true;
    accountSummary.querySelector('.icon-button')?.removeAttribute('hidden');
  });
  bindForm(form, save, feedback, async () => {
    const name = `${textValue(firstName, 'First name')} ${textValue(lastName, 'Last name')}`.trim();
    const selectedExams = exams.value();
    if (!selectedExams.length) throw new Error('Choose at least one target exam.');
    const digits = mobile.value.replace(/\D/g, '');
    if (!/^[6-9]\d{9}$/.test(digits)) throw new Error('Enter a valid 10-digit mobile number.');
    if (!email.value.trim()) throw new Error('Enter an email address.');
    const result = await api('/me', {ctx, auth: true, method: 'PUT',
      json: {name, firstName: textValue(firstName, 'First name'), lastName: textValue(lastName, 'Last name'),
        mobile: digits, email: email.value.trim().toLowerCase(), examPreferences: selectedExams}});
    session.me.name = typeof result?.name === 'string' ? result.name : name;
    session.me.firstName = typeof result?.firstName === 'string' ? result.firstName : textValue(firstName, 'First name');
    session.me.lastName = typeof result?.lastName === 'string' ? result.lastName : textValue(lastName, 'Last name');
    session.me.email = typeof result?.email === 'string' && result.email &&
      !result.email.endsWith('@accounts.mission-selection.invalid') ? result.email : '';
    session.me.mobile = typeof result?.mobile === 'string' ? result.mobile : digits;
    session.me.examPreferences = Array.isArray(result?.examPreferences) ? result.examPreferences : selectedExams;
    say(feedback, 'Profile saved.');
    showSavedName();
    accountEditor.hidden = true;
    if (profileRequired) {
      session.me.profileComplete = true;
      session.me.missingFields = [];
      location.hash = '#home';
    }
  }, 'Saving name…');
  const profileAction = (iconName, title, description, href) => {
    const row = link('', href, 'profile-menu-row');
    row.append(icon(iconName, 'line-icon profile-menu-icon'),
      el('span', {}, el('strong', {}, title), el('small', {}, description)),
      el('span', {class: 'profile-menu-arrow', 'aria-hidden': 'true'}, '→'));
    return row;
  };
  const passwordDialog = el('dialog', {class: 'password-dialog'});
  const passwordTitle = el('h2', {}, 'Change Password');
  const currentPassword = el('input', {type: 'password', autocomplete: 'current-password', required: '', minlength: '8', maxlength: '128'});
  const newPassword = el('input', {type: 'password', autocomplete: 'new-password', required: '', minlength: '8', maxlength: '128'});
  const confirmPassword = el('input', {type: 'password', autocomplete: 'new-password', required: '', minlength: '8', maxlength: '128'});
  const passwordForm = el('form', {},
    field('Current Password', currentPassword),
    field('New Password', newPassword, 'Use at least 8 characters.'),
    field('Confirm New Password', confirmPassword));
  const showHide = el('label', {class: 'choice'}, el('input', {type: 'checkbox'}), 'Show passwords');
  showHide.querySelector('input').addEventListener('change', event => {
    const type = event.target.checked ? 'text' : 'password';
    currentPassword.type = type;
    newPassword.type = type;
    confirmPassword.type = type;
  });
  const cancelPassword = button('Cancel', 'secondary');
  const updatePassword = button('Update Password', null, 'submit');
  passwordForm.append(showHide,
    el('div', {class: 'actions'}, cancelPassword, updatePassword), passwordFeedback);
  passwordDialog.append(passwordTitle, passwordForm);
  cancelPassword.addEventListener('click', () => passwordDialog.close());
  passwordDialog.addEventListener('close', () => passwordForm.reset());
  const changePassword = button('Change Password', 'secondary');
  changePassword.addEventListener('click', () => {
    passwordFeedback.textContent = '';
    passwordDialog.showModal();
    currentPassword.focus();
  });
  bindForm(passwordForm, updatePassword, passwordFeedback, async () => {
    if (newPassword.value !== confirmPassword.value) throw new Error('The new passwords do not match.');
    if (currentPassword.value === newPassword.value) throw new Error('The new password must be different from the current password.');
    const user = firebase.auth.currentUser;
    if (!user?.email) throw new Error('This account does not have a password credential.');
    try {
      const credential = firebase.sdk.EmailAuthProvider.credential(user.email, currentPassword.value);
      await firebase.sdk.reauthenticateWithCredential(user, credential);
      await firebase.sdk.updatePassword(user, newPassword.value);
      passwordDialog.close();
      say(accountFeedback, 'Password updated. Use your new password at the next sign-in.');
    } catch (error) {
      if (error.code === 'auth/wrong-password' || error.code === 'auth/invalid-credential') {
        throw new Error('The current password is incorrect.');
      }
      if (error.code === 'auth/weak-password') throw new Error('Choose a password with at least 8 characters.');
      if (error.code === 'auth/requires-recent-login') throw new Error('Sign in again before changing your password.');
      throw error;
    }
  }, 'Updating password…');
  const deletion = deleteAccountSection({ctx, firebase, onDeleted: () => {
    history.replaceState(null, '', '#signin');
    if (session) setSession(null);
    else render(true);
    notice.textContent = 'Your account has been deleted.';
  }});
  main.append(
    el('div', {class: 'profile-menu-grid'},
      panel('My Learning', el('div', {class: 'profile-menu'},
        profileAction('progress', 'Progress Reports', 'Review scores, accuracy, and test attempts', '#progress'),
        profileAction('package', 'Your Orders', 'View approved course orders and receipts', '#orders'))),
      panel('Community', el('div', {class: 'profile-menu'},
        profileAction('gift', 'Referrals', 'Share your code and view earned credits', '#referrals'),
        profileAction('share', 'Share & Rate App', 'Invite friends or review Mission Selection', '#share-app')),
        el('div', {class: 'profile-social'}, el('span', {class: 'muted'}, 'Follow Mission Selection'),
          socialFooter(ctx)))),
    panel('Account & Security',
      el('div', {class: 'account-actions'}, changePassword),
      el('div', {class: 'danger-zone'}, el('div', {}, el('strong', {}, 'Disable Account'),
        el('p', {class: 'muted'}, 'Contact support later to reactivate this account.')), disable),
      deletion.node, accountFeedback),
    panel('About & Legal', el('div', {class: 'profile-menu'},
      profileAction('info', 'About Us', 'Learn about Mission Selection', '#about'),
      profileAction('admin', 'Privacy Policy', 'How your account and learning data are used', '#privacy'),
      profileAction('files', 'Terms & Conditions', 'Purchase, content, community, and account rules', '#terms'),
      profileAction('files', 'Copyright Policy', 'Rights and permitted use of learning content', '#copyright'),
      profileAction('info', 'Contact Support', 'Get help from the Mission Selection support team', '#support'))));
  main.append(passwordDialog, disableDialog, deletion.dialog);
  accountEditor.replaceChildren(form);
  showSavedName();
  accountEditor.hidden = true;
  if (profileRequired) {
    refreshProfile(session).then(() => {
      if (session?.me?.profileComplete !== false) render();
    }).catch(() => {});
    accountEditor.hidden = false;
    accountSummary.querySelector('.icon-button')?.setAttribute('hidden', '');
    cancel.hidden = true;
    account.prepend(el('p', {class: 'status error', role: 'alert'},
      'Complete your profile to continue. First name, last name, mobile number, email and at least one target exam are required.'));
  }
}

function receiptList(ctx) {
  const target = el('div', {class: 'receipt-list'});
  loadInto(target, ctx, async () => {
    const receipts = await api('/receipts', {ctx, auth: true});
    if (!receipts.length) {
      target.replaceChildren(el('p', {class: 'muted'}, 'Approved course receipts will appear here.'));
      return;
    }
    target.replaceChildren(...receipts.map(receipt => {
      const feedback = status();
      const download = button('Download Receipt', 'secondary');
      download.addEventListener('click', () => run(download, feedback, async () => {
        say(feedback, downloadMessage(await savePdfDownload(ctx, `/courses/${idPart(receipt.course)}/receipt.pdf`,
          `${receipt.title} - Purchase Receipt`)));
      }, 'Preparing receipt…'));
      return el('article', {class: 'receipt-row'},
        el('div', {}, el('strong', {}, receipt.title),
          el('small', {class: 'muted'}, `${new Intl.NumberFormat('en-IN', {style:'currency', currency:'INR'})
            .format(receipt.amount / 100)} · ${receipt.reference || 'UPI approved'}`)),
        download, feedback);
    }));
  });
  return target;
}

function showLegalPage(type) {
  if (type === 'copyright') {
    main.append(...heading('Copyright policy'),
      panel('Ownership and Personal Use', el('p', {}, 'Mission Selection and its licensors retain rights in their respective materials. Purchased access is personal and does not transfer copyright or ownership.')),
      panel('Permitted Use', el('p', {}, 'Use learning materials for your own study, subject to your access terms and applicable law. Do not redistribute, sell, publish, or commercially use the materials without permission from the rights holder. Do not bypass access controls or remove attribution or watermarks.')),
      panel('Report a Concern', el('p', {}, 'If you believe content infringes your rights, contact Support with the content location, a description of the work, and information needed to review the claim.'), link('Contact Support', '#support', 'button secondary')));
    return;
  }
  if (type === 'privacy') {
    main.append(
      ...heading('Privacy policy', 'Last updated: 5 December 2026'),
      panel('Our Commitment', el('p', {}, 'Mission Selection respects your privacy and uses personal information only to operate, secure, and improve the learning service. This policy explains what we collect, why we collect it, and the choices available to you.')),
      panel('Information We Collect', el('ul', {class: 'legal-list'},
        el('li', {}, el('strong', {}, 'Account information: '), 'first and last name, verified email address, mobile number, username, target exams, and a Firebase account identifier. Password credentials are managed by Firebase Authentication; Mission Selection never receives or stores your plaintext password.'),
        el('li', {}, el('strong', {}, 'Learning information: '), 'course purchases, test attempts, scores, saved progress, timetable entries, and support requests.'),
        el('li', {}, el('strong', {}, 'Payment information: '), 'order amount, date, status and the Razorpay order and payment identifiers (or a UPI transaction reference for older manual orders). Card, UPI PIN and bank credentials are handled by Razorpay and are never received or stored by Mission Selection.'),
        el('li', {}, el('strong', {}, 'Technical information: '), 'basic device, security, error, and service-log information required to keep the application reliable, including a random device identifier used to allow one signed-in device per account.'))),
      panel('How Information Is Used', el('ul', {class: 'legal-list'},
        el('li', {}, 'Verify your email with an OTP when you register or reset your password, then sign you in with your username and password.'),
        el('li', {}, 'Provide courses, mock tests, protected books, videos, groups, downloads, notifications, and progress reports.'),
        el('li', {}, 'Review payment proof, approve access, prevent misuse, and support refunds or disputes where applicable.'),
        el('li', {}, 'Detect fraud, protect paid content, respond to support requests, and meet legal or security obligations.'))),
      panel('Content Protection', el('p', {}, 'Protected PDF pages may display your mobile number or another account-linked mark. Original source files are not intentionally provided through the reader. Saved learning content is stored on your device within the app and requires an online access check to open. Native Android versions may prevent screenshots and screen recording; browser and operating-system limitations can still affect protection.')),
      panel('Sharing and Service Providers', el('p', {}, 'We use service providers acting on our behalf: Google Firebase for authentication, hosting, databases, and storage; Razorpay to process online payments (on Android its SDK may detect installed UPI apps to offer UPI payment and may collect device and diagnostic information); and an email delivery service (Mailtrap) to send OTP and service emails to your email address. Free library videos play in YouTube’s privacy-enhanced embedded player, which may receive device identifiers and viewing activity from Google when you play them. We do not sell personal information. Information may also be shared with authorized administrators, payment verification staff, or authorities when legally required.')),
      panel('Retention and Security', el('p', {}, 'Information is retained while needed to provide the service, keep purchase records, resolve disputes, maintain security, and comply with applicable law. We use access controls, authenticated requests, protected storage, and restricted administration, but no internet service can guarantee absolute security.')),
      panel('Your Choices', el('ul', {class: 'legal-list'},
        el('li', {}, 'Update your name, mobile number, email address and target exams from Profile.'),
        el('li', {}, 'Request account deactivation from Profile or contact support.'),
        el('li', {}, 'Delete your account and personal data at any time from Profile → Delete My Account, online at ', link('the account deletion page', '/delete-account.html'), ', or by sending a deletion request. Payment and order records are kept without your identity for accounting and refund purposes.'),
        el('li', {}, 'Request access or correction of your personal information through Support.'),
        el('li', {}, 'You may sign out or stop using the application at any time.'))),
      panel('Children and Policy Changes', el('p', {}, 'Mission Selection is intended for users aged 18 and above and is not directed at children. This policy may be updated when features or legal requirements change; the latest version and date will be shown here.')),
      panel('Contact', el('p', {}, 'For privacy questions or requests, open the Support section and send a message from your signed-in account.'), link('Contact Support', '#support', 'button')));
  } else {
    main.append(
      ...heading('Terms & conditions', 'Last updated: 5 December 2026'),
      panel('Acceptance and Eligibility', el('p', {}, 'By creating an account or using Mission Selection, you agree to these terms. You must be 18 years of age or older, provide a genuine mobile number and a valid email address, and use the application lawfully.')),
      panel('Account Responsibilities', el('ul', {class: 'legal-list'},
        el('li', {}, 'Keep control of your username, password, email address, and account security. Email OTP is used only for registration and password recovery.'),
        el('li', {}, 'An account can be signed in on one device at a time. Sign out on the other device before signing in on a new one.'),
        el('li', {}, 'Do not share, sell, rent, transfer, or provide access to another person’s paid account.'),
        el('li', {}, 'Provide accurate profile, payment, and support information.'),
        el('li', {}, 'Mission Selection may restrict or disable accounts involved in abuse, fraud, security risks, or repeated violations.'))),
      panel('Courses, E-Books, and Payments', el('ul', {class: 'legal-list'},
        el('li', {}, 'Prices, content, availability, expiry dates, and access limits are shown in the application and may change before a new purchase.'),
        el('li', {}, 'Online payments through Razorpay unlock access as soon as the payment is confirmed. E-books are purchased only online; older manual payment requests are approved by an administrator after verification.'),
        el('li', {}, 'A payment that is pending, rejected, reversed, disputed, or found to be inaccurate does not create an entitlement.'),
        el('li', {}, 'Refund, cancellation, or correction requests must be sent through Support with the relevant transaction details. Eligibility depends on the purchase, access already provided, and applicable law.'))),
      panel('Mock Tests and Results', el('p', {}, 'Tests may have start times, expiry dates, duration limits, attempt limits, marking schemes, negative marks, and sections. The server’s authoritative time and submission record determine access and results. Practice content is for preparation and does not guarantee exam results, selection, ranking, or outcomes.')),
      panel('Protected Digital Content', el('ul', {class: 'legal-list'},
        el('li', {}, 'You receive a personal, limited, non-transferable right to access purchased learning content for the stated access period.'),
        el('li', {}, 'Do not copy, redistribute, publish, resell, reverse-engineer, remove watermarks, bypass access controls, or use automated extraction tools.'),
        el('li', {}, 'An approved protected E-Book download is licensed only to your account and may still contain a mobile-number watermark.'),
        el('li', {}, 'Content providers and authors retain their rights. Purchase grants access, not ownership of the underlying intellectual property.'))),
      panel('Copyright and Reporting', el('p', {}, 'Mission Selection and its licensors retain copyright and other rights in their respective materials. You may use authorized content for your personal learning only, subject to applicable law. Do not remove attribution or watermarks, share copies, repost, sell, or use the content commercially without the rights holder’s permission.'),
        el('p', {}, 'If you believe content infringes your rights, contact Support with the content location, a description of the work, and information needed to review the claim. Mission Selection may review and act on reports as appropriate.'),
        link('Contact Support', '#support', 'button secondary')),
      panel('Community and Support Conduct', el('p', {}, 'Course discussions, support requests, reviews, and other user submissions must be respectful and lawful. Do not post harassment, abusive material, spam, misleading information, personal data of others, confidential exam content, malware, or links intended to harm users. We may moderate or remove violating content.')),
      panel('Availability and Changes', el('p', {}, 'Features, courses, schedules, tests, and content may be updated, corrected, paused, or removed. We aim for reliable service but do not warrant uninterrupted availability. Temporary maintenance, network issues, third-party outages, or security measures may affect access.')),
      panel('Limitation and Governing Process', el('p', {}, 'To the extent permitted by applicable law, Mission Selection is not liable for indirect loss, device/network failures, user payment mistakes, or outcomes of competitive examinations. Nothing in these terms excludes rights or responsibilities that cannot lawfully be excluded. Disputes should first be raised through Support so they can be reviewed.')),
      panel('Questions or Updates', el('p', {}, 'We may update these terms when the service changes. Continued use after an updated version becomes effective indicates acceptance of the revised terms.'), link('Contact Support', '#support', 'button')));
  }
}

function showSupport(ctx) {
  main.append(...heading('How can we help?', 'Find a quick answer below or send our support team a message.'),
    el('section', {class: 'support-faq section'},
      el('details', {}, el('summary', {}, 'When will my course unlock?'), el('p', {}, 'After the admin matches your UPI transaction and approves the request. Return to the course and check approval status.')),
      el('details', {}, el('summary', {}, 'Why is my mobile number on some book pages?'), el('p', {}, 'It identifies the licensed reader and helps protect paid content. Course pages do not display this mark when downloads are enabled.')),
      el('details', {}, el('summary', {}, 'Can I use the same course on another phone?'), el('p', {}, 'Yes, with the same account: sign in with your username and password. Only one device can be signed in at a time, so sign out on the old phone first. If you cannot reach the old phone, contact support and we will sign it out for you.'))));
  if (!ctx.user) {
    main.append(panel('Contact Support', el('p', {}, 'Sign in so the support team can identify your account.'), signInLink()));
    return;
  }
  const text = el('textarea', {rows: '5', required: '', maxlength: '2000', 'data-label': 'Message'});
  const send = button('Send Message', null, 'submit');
  const feedback = status();
  const form = el('form', {class: 'narrow'}, field('Your Message', text, 'Do not include passwords, SMS codes, or card information.'), send, feedback);
  bindForm(form, send, feedback, async () => {
    await api('/support', {ctx, auth: true, method: 'POST', json: {text: textValue(text, 'Message')}});
    form.reset();
    say(feedback, 'Your message was sent to support.');
  }, 'Sending message…');
  main.append(panel('Contact Support', form));
}

function loadPage(ctx, load, show) {
  const loading = el('div');
  main.append(loading);
  loadInto(loading, ctx, async () => {
    const module = await load();
    if (!ctx.current()) return;
    show(module);
    loading.remove();
  });
}

function render(focus = false) {
  const restoring = isConnected() && (['idle', 'loading'].includes(authState) || session?.pending);
  document.body.classList.toggle('app-starting', Boolean(restoring));
  if (restoring) {
    main.setAttribute('aria-busy', 'true');
    return;
  }
  main.removeAttribute('aria-busy');
  let parsed = route();
  if (session && (!location.hash || parsed.page === 'signin')) {
    history.replaceState(null, '', parsed.page === 'signin' ? nextAfterSignIn(parsed) : '#home');
    parsed = route();
  }
  if (!session && !['signin', 'delete-account'].includes(parsed.page)) {
    const next = location.hash || '#home';
    history.replaceState(null, '', `#signin?${new URLSearchParams({next})}`);
    parsed = route();
  }
  if (session && !session.pending && session.me?.profileComplete === false && !session.me.admin &&
      !['profile', 'delete-account'].includes(parsed.page)) {
    history.replaceState(null, '', '#profile');
    parsed = route();
  }
  activeHash = location.hash;
  view?.abort();
  view = new AbortController();
  const current = session;
  const ctx = {
    user: current?.user, signal: view.signal, publishingMedia: firebase?.publishingMedia,
    guardExamNavigation,
    current: () => !ctx.signal.aborted && session === current && (!current || current.current()),
    replaceHash: hash => {
      if (!ctx.current()) return;
      history.replaceState(history.state, '', hash);
      activeHash = location.hash;
    },
  };
  main.replaceChildren();
  main.dataset.page = parsed.page;
  renderNav(parsed);
  if (parsed.page === 'notifications') notificationLink.setAttribute('aria-current', 'page');
  else notificationLink.removeAttribute('aria-current');
  const backTargets = {
    'catalog': '#home', 'my-courses': '#home', 'test-series': '#home', 'book-store': '#home', 'materials': '#home',
    'free-materials': '#home', 'free-tests': '#home',
    'progress': '#profile', 'orders': '#profile', 'notifications': '#home', 'timetable': '#home', 'referrals': '#profile',
    'downloads': '#home', 'videos': '#home', 'groups': '#profile', 'share-app': '#profile',
    'about': '#profile', 'privacy': '#profile', 'terms': '#profile', 'copyright': '#profile',
    'current-affairs': '#home', 'pyqs': '#home', 'syllabus': '#home', 'support': '#profile',
    'profile': '#home', 'course': '#catalog', 'course-group': '#groups', 'ebook': '#book-store', 'admin': '#home',
    'admin-course': '#admin', 'admin-publish-test': parsed.page === 'admin-publish-test' ?
      `#admin-course/${idPart(parsed.args[0])}` : '#admin',
  };
  if (backTargets[parsed.page]) {
    const label = parsed.page === 'admin' ? 'Back to Home' : parsed.page === 'admin-course' ? 'Back to Admin' :
      parsed.page === 'admin-publish-test' ? 'Back to Course Workspace' : 'Back';
    main.append(backLink(label, backTargets[parsed.page]));
  }
  const needSignIn = () => main.append(...heading('Sign in to continue', 'This area is available after you sign in with your username and password.'), signInLink());
  const [courseId, itemId] = parsed.args;

  switch (parsed.page) {
    case 'home': showDashboard(main, ctx, current?.me); break;
    case 'catalog': showCatalog(main, ctx, current?.me); break;
    case 'my-courses': showMyCourses(main, ctx, current?.me, {signInLink}); break;
    case 'test-series':
    case 'materials': showContentLibrary(main, ctx, current?.me, parsed.page, {signInLink, query: parsed.query}); break;
    case 'free-materials':
    case 'free-material':
      loadPage(ctx, () => import('./free-materials.js?v=compact-free-material-v1'), module =>
        parsed.page === 'free-materials' ? module.showFreeMaterials(main, ctx, {signInLink, query: parsed.query}) :
          current ? module.showFreeMaterial(main, ctx, courseId) : needSignIn());
      break;
    case 'free-tests':
      loadPage(ctx, () => import('./free-tests.js?v=page-navigation-v1'), module => module.showFreeTests(main, ctx, {signInLink}));
      break;
    case 'book-store':
    case 'ebook':
    case 'ebook-demo':
      loadPage(ctx, () => import('./ebooks.js?v=pdf-pinch-pan-v1'), module => {
        if (parsed.page === 'book-store') module.showEbookStore(main, ctx, {signInLink});
        else if (parsed.page === 'ebook') module.showEbook(main, ctx, courseId, {signInLink, purchased: title => {
          if (!ctx.current()) return;
          notice.textContent = `Payment approved. You now have access to ${title}.`;
          render(true);
        }});
        else module.showEbookDemo(main, ctx, courseId);
      });
      break;
    case 'progress':
    case 'notifications':
    case 'current-affairs':
    case 'pyqs':
    case 'syllabus':
    case 'resource':
      loadPage(ctx, () => import('./reports.js?v=reader-null-fix-v1'), module => {
        if (parsed.page === 'progress') module.showProgress(main, ctx, {signInLink});
        else if (parsed.page === 'notifications') module.showNotifications(main, ctx, {signInLink});
        else if (parsed.page === 'resource') module.showResource(main, ctx, courseId, {signInLink});
        else module.showLearningContent(main, ctx, parsed.page, {signInLink, query: parsed.query});
      });
      break;
    case 'timetable':
    case 'referrals':
    case 'downloads':
    case 'saved':
    case 'profile':
      loadPage(ctx, () => import('./features.js?v=page-navigation-v1'), module => {
        if (parsed.page === 'timetable') module.showTimetable(main, ctx);
        else if (parsed.page === 'referrals') module.showReferrals(main, ctx, {signInLink});
        else if (parsed.page === 'downloads') module.showDownloads(main, ctx, {signInLink});
        else if (parsed.page === 'profile') current ? showProfile(ctx, module.socialFooter) : needSignIn();
        else if (current) module.showSaved(main, ctx, courseId, itemId);
        else needSignIn();
      });
      break;
    case 'videos':
    case 'groups':
    case 'share-app':
      loadPage(ctx, () => import('./engagement.js?v=page-navigation-v1'), module => {
        if (parsed.page === 'videos') module.showVideos(main, ctx);
        else if (parsed.page === 'groups') module.showCourseGroups(main, ctx, current?.me, {signInLink});
        else module.showShareRate(main);
      });
      break;
    case 'privacy':
    case 'copyright':
    case 'terms': showLegalPage(parsed.page); break;
    case 'about':
      main.append(...heading('About Mission Selection', 'Choose. Prepare. Achieve.'),
        el('section', {class: 'about-hero'},
          el('img', {class: 'about-mark', src: '/assets/logo.png?v=brand-20261126', alt: 'Mission Selection logo', width: '72', height: '72'}),
          el('h2', {}, 'Focused preparation. One trusted learning space.'),
          el('p', {class: 'lead'},
            'Mission Selection brings mock tests, chapter-wise study materials, current affairs, videos, progress reports, and purchaser-only course groups into one mobile-first preparation app.')),
        panel('How Mission Selection Helps', el('ul', {class: 'about-list'},
          el('li', {}, el('strong', {}, 'Prepare with purpose'), ' — choose a mission and practise with structured tests and study material.'),
          el('li', {}, el('strong', {}, 'Track real progress'), ' — review scores, accuracy, attempts, and mission performance.'),
          el('li', {}, el('strong', {}, 'Stay current'), ' — browse year/month-wise current affairs, PYQs, syllabus, and a study timetable.'),
          el('li', {}, el('strong', {}, 'Learn together'), ' — use private discussion groups available only to purchased-course members.'))),
        panel('Secure Access', el('p', {},
          'Course access is unlocked only after admin review of the UPI or QR payment proof. Digital books are rendered page by page; original PDF files are not provided by the reader. Course pages are watermarked when downloads are disabled.')),
        panel('User Support', el('p', {},
          'Learners can manage their profile, submit support requests, view notifications, and access protected downloads from their account.')));
      break;
    case 'course':
      showCourse(main, ctx, current, {
        id: courseId, query: parsed.query, signInLink, profileUnavailable, refreshProfile,
        purchased: title => {
          if (!current.current()) return;
          notice.textContent = `Payment approved. You now have access to ${title}.`;
          const visible = route();
          if ((visible.page === 'course' && visible.args[0] === courseId) || visible.page === 'catalog') render(true);
        }
      });
      break;
    case 'course-group': showCourseDiscussion(main, ctx, courseId); break;
    case 'signin':
      showSignIn(main, ctx, firebase, startAuth, authState, {
        begin: () => { phoneLoginPending = true; },
        cancel: () => { phoneLoginPending = false; },
        complete: completePhoneLogin,
        disabled: rejectDisabledAccount,
        disabledNotice: disabledAccountNotice,
      });
      break;
    case 'support': showSupport(ctx); break;
    case 'delete-account':
      showDeleteAccountPage(main, ctx, {
        firebase, authState, signInLink,
        flow: {begin: () => { phoneLoginPending = true; }, cancel: () => { phoneLoginPending = false; }},
      });
      break;
    case 'orders':
      main.append(...heading('Your Orders', 'View your approved course orders and download receipts.'),
        panel('Approved Course Orders', receiptList(ctx)));
      break;
    case 'test':
    case 'leaderboard':
    case 'book':
    case 'video':
      if (!current) needSignIn();
      else loadPage(ctx, () => import('./study.js?v=polished-learning-ui-v1'), module => {
        if (parsed.page === 'test') module.showTest(main, ctx, courseId, itemId, current.me?.phone || '', parsed.query);
        else if (parsed.page === 'leaderboard') module.showLeaderboard(main, ctx, courseId, itemId);
        else if (parsed.page === 'book') module.showBook(main, ctx, courseId, itemId, parsed.query);
        else module.showVideo(main, ctx, courseId, itemId, parsed.query);
      });
      break;
    case 'admin':
    case 'admin-publish-test':
      if (!current) needSignIn();
      else if (!current.me) main.append(...heading('Admin workspace'), profileUnavailable());
      else if (!current.me.admin) {
        const refresh = iconAction(button('', 'secondary icon-button refresh-action'), 'refresh', 'Refresh admin access');
        const feedback = status();
        refresh.addEventListener('click', () => run(refresh, feedback, async () => {
          await refreshProfile(current);
          if (current.me?.admin) location.hash = '#admin';
          else say(feedback, 'Admin access is not assigned to this account. Contact support.', true);
        }, 'Checking account…'));
        main.append(...heading('Admin access required', 'The server must verify your Firebase account before the Admin tab appears.'),
          el('div', {class: 'actions'}, refresh,
            iconAction(link('', '#catalog', 'button secondary icon-button'), 'back', 'Back to Missions')), feedback);
      }
      else loadPage(ctx, () => import('./admin.js?v=admin-payment-pagination-v1'), module =>
        module.showAdmin(main, ctx,
          parsed.page === 'admin-publish-test' ? {courseId, folderId: itemId} : null,
          parsed.query));
      break;
    case 'admin-course':
      if (!current) needSignIn();
      else if (!current.me) main.append(...heading('Course workspace'), profileUnavailable());
      else if (!current.me.admin) {
        main.append(...heading('Admin access required',
          'The server must verify your account before you can organize course content.'));
      } else loadPage(ctx, () => import('./admin-course-workspace.js?v=edit-icon-alignment-v1'), module =>
        module.showAdminCourseWorkspace(main, ctx, courseId));
      break;
    default: main.append(...heading('Page not found'),
      iconAction(link('', '#catalog', 'button secondary icon-button'), 'back', 'Back to Courses'));
  }
  requestAnimationFrame(() => {
    window.scrollTo({top: 0, left: 0, behavior: 'auto'});
  });
  if (focus) main.focus();
}

document.addEventListener('click', event => {
  if (!examNavigationGuard || event.defaultPrevented || event.button !== 0 ||
      event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const anchor = event.target.closest('a[href]');
  if (!anchor || anchor.target || anchor.hasAttribute('download')) return;
  const destination = new URL(anchor.href, location.href);
  if (destination.origin !== location.origin || destination.pathname !== location.pathname ||
      destination.search !== location.search || destination.hash === activeHash || !destination.hash) return;
  event.preventDefault();
  examNavigationGuard();
}, true);
window.addEventListener('popstate', () => {
  if (window.__missionPaymentInProgress) {
    history.replaceState(history.state, '', activeHash || '#home');
    notice.textContent = 'Payment is in progress. Cancel or complete Checkout before leaving this page.';
    return;
  }
  if (!examNavigationGuard) return;
  history.pushState({examGuard: true}, '', activeHash || '#home');
  examNavigationGuard();
});
window.addEventListener('hashchange', () => {
  if (location.hash !== activeHash) {
    if (window.__missionPaymentInProgress) {
      history.replaceState(history.state, '', activeHash || '#home');
      notice.textContent = 'Payment is in progress. Cancel or complete Checkout before leaving this page.';
      return;
    }
    if (examNavigationGuard) {
      history.replaceState({examGuard: true}, '', activeHash || '#home');
      examNavigationGuard();
      return;
    }
    notice.textContent = '';
    render(true);
  }
});
function updateConnection(connected) {
  offlineArea.hidden = connected;
  main.hidden = !connected;
  document.querySelector('#offline-message').textContent = session ?
    'Please check your connection and try again.' : 'An internet connection is required to log in.';
  if (connected) {
    if (authState === 'error') startAuth();
    else if (session?.error && !session.pending) {
      session.error = null;
      session.pending = true;
      initializeProfile(session);
    }
  }
}
// Another device is signed in to this account (or an admin reset it): leave quietly and explain why.
window.addEventListener(DEVICE_CONFLICT_EVENT, async event => {
  if (phoneLoginPending || !session || signingOut) return;
  signingOut = true;
  setSession(null);
  try {
    await firebase.sdk.signOut(firebase.auth);
  } catch (error) {
    console.error('Could not sign out after a device conflict:', error);
  } finally {
    signingOut = false;
  }
  notice.textContent = event.detail;
});
window.addEventListener('mission-connection-change', event => updateConnection(event.detail.connected));
document.querySelector('.offline-retry').addEventListener('click', checkConnection);
updateConnection(isConnected());
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/offline-worker.js').catch(error => {
    console.error('Offline screen registration failed:', error);
  });
}
document.querySelector('.skip').addEventListener('click', event => {
  event.preventDefault();
  main.focus();
});
render();
startAuth();
