import {bindForm, button, el, field, heading, say, status} from './ui.js?v=email-auth-v1';
import {examPreferenceField} from './exam-preferences.js';
import {requireLoginConnection} from './connection.js';
import {api} from './services.js';

const usernameEmail = username => `${username.toLowerCase()}@accounts.mission-selection.invalid`;
const USERNAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,29}$/;
export const PENDING_PROFILE_KEY = 'missionSignupProfile';

export function authError(error) {
  const messages = {
    'auth/email-already-in-use': 'That email or username is already registered.',
    'auth/weak-password': 'Choose a password with at least 8 characters.',
    'auth/invalid-credential': 'The username or password is incorrect.',
    'auth/invalid-login-credentials': 'The username or password is incorrect.',
    'auth/invalid-password': 'The username or password is incorrect.',
    'auth/wrong-password': 'The username or password is incorrect.',
    'auth/user-not-found': 'The username or password is incorrect.',
    'auth/user-disabled': 'This account is disabled. Contact support.',
    'auth/network-request-failed': 'Check your connection and try again.',
    'auth/too-many-requests': 'Too many attempts. Wait a while and try again.',
    'device-in-use': 'Already logged in another device.',
    'device-required': 'Please sign in again on this device.',
    'account-disabled': 'This account is disabled. Contact support.',
  };
  if (error?.code && messages[error.code]) return new Error(messages[error.code]);
  const detail = typeof error?.message === 'string' && error.message.trim() &&
    !/^(null|undefined)$/i.test(error.message.trim()) &&
    !/\b(Firebase|auth\/|accounts:|identitytoolkit|signInWithPassword)\b/i.test(error.message) ?
    error.message.trim() : '';
  return new Error(detail || 'Could not complete the request. Please try again.');
}

export function showSignIn(main, ctx, firebase, startAuth, initState, authFlow = {}) {
  main.append(el('section', {class: 'auth-layout'},
    el('div', {class: 'auth-story'}, el('span', {class: 'eyebrow'}, 'Mission Selection Account'),
      ...heading('Start Your Mission.'),
      el('p', {class: 'lead'}, 'Sign in securely to access courses, practice tests, protected books, and course discussions.'),
      el('div', {class: 'auth-benefits'},
        el('span', {}, '✓ One-time email verification'),
        el('span', {}, '✓ Sign in with username and password'),
        el('span', {}, '✓ Secure password recovery'))),
    el('div', {class: 'auth-card'},
      el('div', {class: 'auth-card-title'},
        el('img', {class: 'auth-icon', src: '/assets/logo.png?v=logo-20261120', alt: '', width: '80', height: '80'}),
        el('div', {}, el('h2', {}, 'Welcome Back'), el('p', {class: 'muted'}, 'Sign in or create your account.'))),
      el('div', {id: 'auth-form'}))));

  const section = main.querySelector('#auth-form');
  if (!firebase || initState !== 'ready') {
    const feedback = status();
    section.append(feedback);
    if (initState === 'error') {
      say(feedback, 'Sign-in could not load.', true);
      const retry = button('Retry Sign-In');
      retry.addEventListener('click', startAuth);
      section.append(retry);
    } else say(feedback, 'Preparing sign-in…');
    return;
  }

  const {sdk, auth} = firebase;

  function showLogin(focus = false, message = '') {
    let remembered = '';
    try { remembered = localStorage.getItem('mission-selection-last-username') || ''; } catch {}
    const username = el('input', {type: 'text', autocomplete: 'username', required: '', maxlength: '30',
      pattern: '[A-Za-z0-9][A-Za-z0-9._-]{2,29}', value: remembered});
    const password = el('input', {type: 'password', autocomplete: 'current-password', required: '', minlength: '8', maxlength: '128'});
    const feedback = status();
    const submit = button('Sign In', null, 'submit');
    const forgot = button('Forgot Password', 'secondary');
    const signUp = button('Register Yourself', 'secondary');
    const form = el('form', {},
      field('Username', username),
      field('Password', password),
      el('div', {class: 'actions'}, submit),
      el('div', {class: 'actions auth-alternatives'}, forgot, signUp),
      feedback);
    section.replaceChildren(form);
    if (message) say(feedback, message, false);
    if (focus) (remembered ? password : username).focus();
    forgot.addEventListener('click', () => showForgotPassword());
    signUp.addEventListener('click', () => showSignUp());
    bindForm(form, submit, feedback, async () => {
      await requireLoginConnection();
      const selected = username.value.trim().toLowerCase();
      authFlow.begin?.();
      try {
        const result = await sdk.signInWithEmailAndPassword(auth, usernameEmail(selected), password.value);
        await api('/me', {ctx: {...ctx, user: result.user}, auth: true});
        try { localStorage.setItem('mission-selection-last-username', selected); } catch {}
        authFlow.complete?.(result.user);
      } catch (error) {
        authFlow.cancel?.();
        throw authError(error);
      }
    }, '');
  }

  function showSignUp() {
    const firstName = el('input', {type: 'text', autocomplete: 'given-name', required: '', maxlength: '50'});
    const lastName = el('input', {type: 'text', autocomplete: 'family-name', required: '', maxlength: '50'});
    const mobile = el('input', {type: 'tel', autocomplete: 'tel-national', inputmode: 'numeric', required: '', maxlength: '11'});
    mobile.addEventListener('input', () => {
      const digits = mobile.value.replace(/\D/g, '').slice(0, 10);
      mobile.value = digits.length > 5 ? `${digits.slice(0, 5)} ${digits.slice(5)}` : digits;
    });
    const email = el('input', {type: 'email', autocomplete: 'email', required: '', maxlength: '254'});
    const username = el('input', {type: 'text', autocomplete: 'username', required: '', minlength: '3', maxlength: '30',
      pattern: '[A-Za-z0-9][A-Za-z0-9._-]{2,29}'});
    const password = el('input', {type: 'password', autocomplete: 'new-password', required: '', minlength: '8', maxlength: '128'});
    const confirm = el('input', {type: 'password', autocomplete: 'new-password', required: '', minlength: '8', maxlength: '128'});
    const exams = examPreferenceField([]);
    const feedback = status();
    const submit = button('Send OTP', null, 'submit');
    const back = button('Back to Sign In', 'secondary');
    const form = el('form', {},
      field('First Name', firstName), field('Last Name', lastName), field('Mobile Number', mobile),
      field('Email ID', email), field('Username', username), field('Password', password),
      field('Confirm Password', confirm),
      el('fieldset', {class: 'signup-target-exams'},
        el('legend', {}, 'Target Exams'),
        exams.node,
        el('small', {class: 'muted'}, 'Choose one or multiple exams to personalize your preparation.')),
      el('div', {class: 'actions'}, submit, back), feedback);
    section.replaceChildren(form);
    back.addEventListener('click', () => showLogin(true));
    firstName.focus();
    bindForm(form, submit, feedback, async () => {
      if (!firstName.value.trim()) throw new Error('Enter your first name.');
      if (!lastName.value.trim()) throw new Error('Enter your last name.');
      if (!/^[6-9]\d{9}$/.test(mobile.value.replace(/\D/g, ''))) throw new Error('Enter a 10-digit Indian mobile number.');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim())) throw new Error('Enter a valid email address.');
      if (!USERNAME_PATTERN.test(username.value.trim())) throw new Error('Use 3–30 letters, numbers, dots, underscores, or hyphens for your username.');
      if (password.value !== confirm.value) throw new Error('The passwords do not match.');
      const selectedExams = exams.value();
      if (!selectedExams.length) throw new Error('Choose at least one target exam.');
      await requireLoginConnection();
      const result = await api('/auth/email-otp/send', {ctx, method: 'POST',
        json: {email: email.value.trim().toLowerCase(), purpose: 'signup', username: username.value.trim().toLowerCase(),
          firstName: firstName.value.trim()}});
      showOtp('signup', result.challengeId, {
        firstName: firstName.value.trim(), lastName: lastName.value.trim(),
        mobile: mobile.value.replace(/\D/g, ''), email: email.value.trim().toLowerCase(),
        username: username.value.trim().toLowerCase(), password: password.value, examPreferences: selectedExams,
      });
    }, 'Sending OTP…');
  }

  function showForgotPassword() {
    const username = el('input', {type: 'text', autocomplete: 'username', required: '', maxlength: '30'});
    const email = el('input', {type: 'email', autocomplete: 'email', required: '', maxlength: '254'});
    const feedback = status();
    const submit = button('Send OTP', null, 'submit');
    const back = button('Back to Sign In', 'secondary');
    const form = el('form', {},
      el('p', {class: 'muted'}, 'Enter the username and email linked to your account.'),
      field('Username', username), field('Email ID', email),
      el('div', {class: 'actions'}, submit, back), feedback);
    section.replaceChildren(form);
    username.focus();
    back.addEventListener('click', () => showLogin(true));
    bindForm(form, submit, feedback, async () => {
      await requireLoginConnection();
      const result = await api('/auth/email-otp/send', {ctx, method: 'POST',
        json: {email: email.value.trim().toLowerCase(), purpose: 'reset', username: username.value.trim().toLowerCase()}});
      showOtp('reset', result.challengeId, {username: username.value.trim().toLowerCase(), email: email.value.trim().toLowerCase()});
    }, 'Sending OTP…');
  }

  function showOtp(mode, challengeId, account) {
    const code = el('input', {type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', required: '',
      pattern: '[0-9]{6}', maxlength: '6'});
    code.addEventListener('input', () => { code.value = code.value.replace(/\D/g, '').slice(0, 6); });
    const feedback = status();
    const submit = button(mode === 'signup' ? 'Verify and Create Account' : 'Verify OTP', null, 'submit');
    const change = button(mode === 'signup' ? 'Edit Details' : 'Change Details', 'secondary');
    const form = el('form', {},
      el('p', {class: 'muted'}, `Enter the 6-digit OTP sent to ${account.email}.`),
      field('6-Digit OTP', code), el('div', {class: 'actions'}, submit, change), feedback);
    section.replaceChildren(form);
    code.focus();
    change.addEventListener('click', () => mode === 'signup' ? showSignUp() : showForgotPassword());
    bindForm(form, submit, feedback, async () => {
      await requireLoginConnection();
      await api('/auth/email-otp/verify', {ctx, method: 'POST', json: {challengeId, code: code.value}});
      if (mode === 'signup') {
        authFlow.begin?.();
        const profile = {firstName: account.firstName, lastName: account.lastName, mobile: account.mobile,
          email: account.email, username: account.username, examPreferences: account.examPreferences};
        let created;
        try {
          created = await sdk.createUserWithEmailAndPassword(auth, usernameEmail(account.username), account.password);
        } catch (error) {
          authFlow.cancel?.();
          if (error.code === 'auth/email-already-in-use') {
            throw new Error('This username or email could not be registered again. Please edit the details or use Forgot Password.');
          }
          throw authError(error);
        }
        // Kept until the profile is saved, so the app can finish saving it if this request is interrupted.
        sessionStorage.setItem(PENDING_PROFILE_KEY, JSON.stringify(profile));
        try {
          const fullName = `${account.firstName} ${account.lastName}`.trim();
          await sdk.updateProfile(created.user, {displayName: fullName});
          await api('/me', {ctx: {...ctx, user: created.user}, auth: true, method: 'PUT',
            json: {name: fullName, ...profile}});
          sessionStorage.removeItem(PENDING_PROFILE_KEY);
        } catch (error) {
          console.error('Sign-up profile save will be retried:', error);
        }
        authFlow.complete?.(created.user);
      } else {
        showResetPassword(challengeId, account);
      }
    }, 'Verifying OTP…');
  }

  function showResetPassword(challengeId, account) {
    const password = el('input', {type: 'password', autocomplete: 'new-password', required: '', minlength: '8', maxlength: '128'});
    const confirm = el('input', {type: 'password', autocomplete: 'new-password', required: '', minlength: '8', maxlength: '128'});
    const feedback = status();
    const submit = button('Save Password', null, 'submit');
    const form = el('form', {},
      el('p', {class: 'muted'}, 'Create a new password for your account.'),
      field('New Password', password), field('Confirm New Password', confirm),
      el('div', {class: 'actions'}, submit), feedback);
    section.replaceChildren(form);
    password.focus();
    bindForm(form, submit, feedback, async () => {
      if (password.value !== confirm.value) throw new Error('The passwords do not match.');
      await requireLoginConnection();
      await api('/auth/password/reset', {ctx, method: 'POST',
        json: {challengeId, username: account.username, email: account.email, password: password.value}});
      if (auth.dummy) await sdk.updatePasswordByUsername(account.username, password.value);
      showLogin(true, 'Password changed successfully. Sign in with your username and new password.');
    }, 'Saving password…');
  }

  showLogin();
}
