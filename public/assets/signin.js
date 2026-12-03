import {bindForm, button, el, field, heading, iconAction, rule, say, status} from './ui.js?v=merge-resolved-v1';
import {examPreferenceField} from './exam-preferences.js';
import {hasCompletedSignIn, resetPasswordForPhoneUser} from './password-verification.js';
import {beginTemporaryPhoneSession, persistCompletedPhoneSession} from './auth-persistence.js';
import {requireLoginConnection} from './connection.js';
import {api, releaseDevice} from './services.js';

const usernameEmail = username => `${username.toLowerCase()}@accounts.mission-selection.invalid`;
const LAST_USERNAME_KEY = 'mission-selection-last-username';
const USERNAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,29}$/;

export function authError(error) {
  const messages = {
    'auth/invalid-phone-number': 'Enter a valid phone number including the country code.',
    'auth/invalid-verification-code': 'That code is incorrect. Check your SMS and try again.',
    'auth/code-expired': 'That code expired. Choose “Resend OTP” for a new code, or “Change Number” to edit your number.',
    'auth/session-expired': 'That code expired. Choose “Resend OTP” for a new code, or “Change Number” to edit your number.',
    'auth/too-many-requests': 'Too many attempts. Wait a while before trying again.',
    'auth/quota-exceeded': 'SMS verification is temporarily unavailable. Try again later.',
    'auth/operation-not-allowed': 'Phone verification is not available right now. Please contact support.',
    'auth/network-request-failed': 'Check your connection and try again.',
    'auth/captcha-check-failed': 'We could not securely verify this request. Please try again.',
    'auth/missing-recaptcha-token': 'The resend security check expired. Choose Resend OTP again.',
    'auth/internal-error': 'Firebase could not resend the OTP. Reload the page and try again.',
    'auth/user-disabled': 'This account is disabled. Contact support.',
    'auth/unauthorized-domain': 'Phone sign-in is unavailable right now. Please contact support.',
    'auth/invalid-app-credential': 'We could not securely verify this app. Please contact support.',
    'auth/app-not-authorized': 'Phone sign-in is unavailable for this app. Please contact support.',
    'auth/billing-not-enabled': 'Phone sign-in is unavailable right now. Please contact support.',
    'auth/missing-client-identifier': 'Phone verification could not identify this browser. Reload the page and retry.',
    'auth/sign-out-failed': 'Your account is disabled, but sign-out failed. Please try again.'
  };
  const raw = String(error.message || '').toLowerCase();
  const reference = error.code ? ` (${error.code})` : '';
  const detail = /region|country|unsupported sms/i.test(raw)
    ? 'SMS delivery to this mobile number is not available right now. Please contact support.'
    : messages[error.code] || `We could not send your code. Please try again or contact support.${reference}`;
  console.error('Phone sign-in failed:', error.code, error.message);
  return new Error(detail);
}

export function showSignIn(main, ctx, firebase, startAuth, initState, authFlow = {}) {
  main.append(el('section', {class: 'auth-layout'},
    el('div', {class: 'auth-story'}, el('span', {class: 'eyebrow'}, 'Mission Selection Account'),
      ...heading('Start Your Mission.'),
      el('p', {class: 'lead'}, 'Sign in securely to access purchased missions, practice tests, protected books, and course discussions.'),
      el('div', {class: 'auth-benefits'},
        el('span', {}, '✓ Mobile OTP only for your first sign-in'),
        el('span', {}, '✓ Purchases stay with your number'),
        el('span', {}, '✓ One device signed in at a time'))),
    el('div', {class: 'auth-card'}, el('div', {class: 'auth-card-title'},
      el('img', {class: 'auth-icon', src: '/assets/logo.png?v=logo-20261120', alt: '', width: '80', height: '80'}),
      el('div', {}, el('h2', {}, 'Welcome Back'), el('p', {class: 'muted'}, 'Sign in or create your student account.'))),
      authFlow.disabledNotice ? el('div', {class: 'disabled-account-notice', role: 'alert'},
        el('strong', {}, 'Your account is disabled. Kindly contact the Support Team.'),
        el('p', {}, 'To request reactivation, email ',
          el('a', {href: 'mailto:missionselection@gmail.com'}, 'missionselection@gmail.com'),
          ' or call ', el('a', {href: 'tel:+918347575241'}, '+91 8347575241'), '.')) : null,
      el('div', {id: 'auth-form'}))));
  const section = main.querySelector('#auth-form');
  if (!firebase || initState !== 'ready') {
    const feedback = status();
    section.append(feedback);
    if (initState === 'error') {
      say(feedback, 'Phone sign-in could not load.', true);
      const retry = button('Retry Sign-In');
      retry.addEventListener('click', startAuth);
      section.append(retry);
    } else say(feedback, 'Preparing phone sign-in…');
    return;
  }
  const {sdk, auth} = firebase;
  const phone = el('input', {type: 'tel', autocomplete: 'tel-national', inputmode: 'numeric', required: '',
    maxlength: '11', placeholder: '98765 43210'});
  rule(phone, value => /^[6-9]\d{9}$/.test(value.replace(/\D/g, '')) ? '' :
    'Enter a 10-digit mobile number starting with 6, 7, 8, or 9.');
  phone.addEventListener('input', () => {
    const digits = phone.value.replace(/\D/g, '').slice(0, 10);
    phone.value = digits.length > 5 ? `${digits.slice(0, 5)} ${digits.slice(5)}` : digits;
  });
  let savedExams = [];
  try { savedExams = JSON.parse(localStorage.getItem('missionExams') || '[]'); }
  catch { savedExams = localStorage.getItem('missionExam') || ''; }
  const exams = examPreferenceField(savedExams);
  exams.node.addEventListener('change', () => localStorage.setItem('missionExams', JSON.stringify(exams.value())));
  const captcha = el('div', {id: 'captcha'});
  let verifier;
  const clearVerifier = () => {
    verifier?.clear();
    verifier = null;
    captcha.replaceChildren();
  };
  ctx.signal.addEventListener('abort', clearVerifier, {once: true});

  function showPhone(focus = false, message = '', mode = 'signup') {
    const feedback = status();
    const submit = button('Send OTP', null, 'submit');
    const phoneControl = el('div', {class: 'phone-control'},
      el('span', {class: 'country-prefix', 'aria-hidden': 'true'}, '+91'), phone);
    const reset = mode === 'reset';
    const back = button('Back to Sign In', 'secondary');
    back.addEventListener('click', () => { clearVerifier(); showPasswordLogin(true); });
    const form = el('form', {},
      reset ? el('p', {class: 'muted'}, 'Verify your mobile number with an OTP to set a new password.') :
        el('p', {class: 'muted'}, 'New to Mission Selection? Verify your mobile number once with an OTP and create your username and password.'),
      reset ? null : field('Exams you are preparing for', exams.node,
        'Select one or multiple exams. You can change these later from Profile.'),
      field('Mobile Number', phoneControl),
      captcha, el('div', {class: 'actions'}, submit, auth.dummy ? null : back), feedback);
    if (auth.dummy) form.prepend(el('p', {class: 'dummy-login-note'},
      'Local dummy sign-in: enter any mobile number and use OTP 123456. Use 99999 99999 to sign in as admin.'));
    section.replaceChildren(form);
    if (message) say(feedback, message, true);
    if (focus) phone.focus();
    bindForm(form, submit, feedback, async () => {
      await requireLoginConnection();
      if (!reset && !exams.value().length) throw new Error('Choose at least one exam to continue.');
      const localNumber = phone.value.replace(/\D/g, '');
      if (!/^[6-9]\d{9}$/.test(localNumber)) throw new Error('Enter a 10-digit Indian mobile number starting with 6, 7, 8, or 9.');
      const number = `+91${localNumber}`;
      try {
        verifier ||= new sdk.RecaptchaVerifier(auth, captcha, {size: 'invisible'});
        const confirmation = await sdk.signInWithPhoneNumber(auth, number, verifier);
        if (ctx.current()) {
          clearVerifier();
          showCode(number, confirmation, mode);
        }
      } catch (error) {
        clearVerifier();
        throw authError(error);
      }
    }, '');
  }

  function showCode(number, confirmation, mode = 'signup') {
    const code = el('input', {type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', required: '',
      pattern: '[0-9]{6}', maxlength: '6', 'data-pattern-message': 'Enter the 6-digit code sent to your mobile.'});
    code.addEventListener('input', () => { code.value = code.value.replace(/\D/g, '').slice(0, 6); });
    const submit = button('Verify and Sign In', null, 'submit');
    const changeNumber = button('Change Number', 'secondary');
    const resendCode = button('Resend OTP', 'secondary');
    let currentConfirmation = confirmation;
    const feedback = status();
    const form = el('form', {}, el('p', {}, `Code sent to ${number}.`),
      field('6-Digit OTP', code), captcha,
      el('div', {class: 'actions otp-actions'}, submit, changeNumber, resendCode), feedback);
    section.replaceChildren(form);
    code.focus();
    changeNumber.addEventListener('click', () => {
      clearVerifier();
      showPhone(true, '', mode);
    });
    resendCode.addEventListener('click', async () => {
      changeNumber.disabled = true;
      resendCode.disabled = true;
      submit.disabled = true;
      say(feedback, 'Sending a new code…');
      try {
        await requireLoginConnection();
        clearVerifier();
        await new Promise(resolve => requestAnimationFrame(resolve));
        verifier = new sdk.RecaptchaVerifier(auth, captcha, {size: 'invisible'});
        const nextConfirmation = await sdk.signInWithPhoneNumber(auth, number, verifier);
        if (!ctx.current()) {
          clearVerifier();
          return;
        }
        currentConfirmation = nextConfirmation;
        code.value = '';
        clearVerifier();
        say(feedback, 'A new code has been sent.');
        code.focus();
      } catch (error) {
        clearVerifier();
        if (ctx.current()) say(feedback, authError(error).message, true);
      } finally {
        if (ctx.current()) {
          changeNumber.disabled = false;
          resendCode.disabled = false;
          submit.disabled = false;
        }
      }
    });
    bindForm(form, submit, feedback, async () => {
      await requireLoginConnection();
      changeNumber.disabled = true;
      resendCode.disabled = true;
      authFlow.begin?.();
      try {
        if (!auth.dummy) await beginTemporaryPhoneSession(sdk, auth);
        const result = await currentConfirmation.confirm(code.value);
        const user = result?.user || auth.currentUser;
        if (!user) throw new Error('Phone verification completed without an account. Retry sign-in.');
        try {
          await requireLoginConnection();
        } catch (error) {
          await sdk.signOut(auth);
          throw error;
        }
        if (!ctx.current()) {
          await sdk.signOut(auth);
          authFlow.cancel?.();
          return;
        }
        try {
          await api('/me', {ctx: {...ctx, user}, auth: true});
        } catch (error) {
          if (error.code === 'account-disabled') {
            await authFlow.disabled();
          } else {
            await sdk.signOut(auth);
            authFlow.cancel?.();
            showPhone(true, error.message, mode);
          }
          return;
        }
        if (auth.dummy) {
          authFlow.complete?.(user);
          return;
        }
        const hasPassword = user.providerData?.some(provider => provider.providerId === 'password');
        if (mode === 'signup') {
          if (hasPassword) {
            await abandon(user);
            showPasswordLogin(true, 'This mobile number already has an account. Sign in with your username and password.');
          } else {
            showAccountSetup(user);
          }
        } else if (mode === 'reset') {
          if (hasPassword) {
            showPasswordReset(user);
          } else {
            showAccountSetup(user,
              'This mobile number is verified but has not created a username and password yet. Create them below.');
          }
        } else {
          showAccountSetup(user);
        }
      } catch (error) {
        authFlow.cancel?.();
        throw authError(error);
      } finally {
        changeNumber.disabled = false;
        resendCode.disabled = false;
      }
    }, 'Verifying code…');
  }

  function showAccountSetup(user, intro = '') {
    const username = el('input', {type: 'text', autocomplete: 'username', required: '', minlength: '3', maxlength: '30',
      pattern: '[A-Za-z0-9][A-Za-z0-9._-]{2,29}'});
    rule(username, value => /^[A-Za-z0-9][A-Za-z0-9._-]{2,29}$/.test(value) ? '' :
      'Use 3–30 letters, numbers, dots, underscores, or hyphens; start with a letter or number.');
    const password = el('input', {type: 'password', autocomplete: 'new-password', required: '', minlength: '8', maxlength: '128'});
    const confirmPassword = el('input', {type: 'password', autocomplete: 'new-password', required: '', minlength: '8', maxlength: '128'});
    const feedback = status();
    const submit = button('Create Account', null, 'submit');
    const back = iconAction(button('', 'secondary'), 'back', 'Back to Sign In');
    const form = el('form', {},
      el('p', {class: 'muted'}, intro || 'Phone verified. Set your username and password to finish creating your account. From now on you only need your username and password to sign in; the OTP is used again only to reset your password.'),
      field('Username', username), field('Set Password', password, 'Use at least 8 characters.'),
      field('Confirm Password', confirmPassword), el('div', {class: 'actions'}, submit, back), feedback);
    section.replaceChildren(form);
    username.focus();
    back.addEventListener('click', async () => {
      await abandon(user);
      showPasswordLogin(true);
    });
    bindForm(form, submit, feedback, async () => {
      await requireLoginConnection();
      if (password.value !== confirmPassword.value) throw new Error('The passwords do not match.');
      const selectedUsername = username.value.trim().toLowerCase();
      try {
        const linked = await sdk.linkWithCredential(user,
          sdk.EmailAuthProvider.credential(usernameEmail(selectedUsername), password.value));
        await sdk.updateProfile(linked.user, {displayName: selectedUsername});
        await completeVerifiedLogin(linked.user);
      } catch (error) {
        throw accountError(error);
      }
    }, 'Creating your account…');
  }

  // Frees the device claimed during verification, then drops the temporary session.
  async function abandon(user) {
    try {
      if (user) await releaseDevice({...ctx, user});
    } finally {
      try { await sdk.signOut(auth); } catch { /* Already signed out. */ }
      authFlow.cancel?.();
    }
  }

  // Returning users: username and password only. The mobile OTP is for sign-up and password resets.
  function showPasswordLogin(focus = false, message = '') {
    let remembered = '';
    try { remembered = localStorage.getItem(LAST_USERNAME_KEY) || ''; } catch { /* Storage unavailable. */ }
    const username = el('input', {type: 'text', autocomplete: 'username', required: '', minlength: '3', maxlength: '30',
      pattern: '[A-Za-z0-9][A-Za-z0-9._-]{2,29}', value: remembered});
    rule(username, value => USERNAME_PATTERN.test(value.trim()) ? '' :
      'Enter the username you created (3–30 letters, numbers, dots, underscores, or hyphens).');
    const password = el('input', {type: 'password', autocomplete: 'current-password', required: '', minlength: '8', maxlength: '128'});
    const feedback = status();
    const submit = button('Sign In', null, 'submit');
    const forgot = button('Forgot Password?', 'secondary');
    const signUp = button('New Here? Sign Up with OTP', 'secondary');
    const form = el('form', {},
      el('p', {class: 'muted'}, 'Sign in with your username and password. A mobile OTP is only needed to sign up or reset your password.'),
      field('Username', username), field('Password', password),
      el('div', {class: 'actions'}, submit), feedback,
      el('div', {class: 'actions auth-alternatives'}, forgot, signUp));
    section.replaceChildren(form);
    if (message) say(feedback, message, true);
    if (focus) (remembered ? password : username).focus();
    forgot.addEventListener('click', () => showPhone(true, '', 'reset'));
    signUp.addEventListener('click', () => showPhone(true, '', 'signup'));
    bindForm(form, submit, feedback, async () => {
      await requireLoginConnection();
      const selected = username.value.trim().toLowerCase();
      authFlow.begin?.();
      let user = null;
      try {
        await beginTemporaryPhoneSession(sdk, auth);
        user = (await sdk.signInWithEmailAndPassword(auth, usernameEmail(selected), password.value)).user;
        if (!user.phoneNumber) throw Object.assign(new Error('No verified mobile number'), {code: 'auth/no-verified-phone'});
        await requireLoginConnection();
        if (!ctx.current()) {
          await abandon(user);
          return;
        }
        await api('/me', {ctx: {...ctx, user}, auth: true});
      } catch (error) {
        if (error.code === 'account-disabled') {
          await authFlow.disabled();
          return;
        }
        await abandon(user);
        throw passwordLoginError(error);
      }
      try { localStorage.setItem(LAST_USERNAME_KEY, selected); } catch { /* Not essential. */ }
      try {
        await completeVerifiedLogin(user);
      } catch (error) {
        await abandon(user);
        throw accountError(error);
      }
    }, 'Signing in…');
  }

  function showPasswordReset(user, intro = '') {
    const password = el('input', {type: 'password', autocomplete: 'new-password', required: '', minlength: '8', maxlength: '128'});
    const confirmPassword = el('input', {type: 'password', autocomplete: 'new-password', required: '', minlength: '8', maxlength: '128'});
    const feedback = status();
    const submit = button('Set New Password', null, 'submit');
    const back = iconAction(button('', 'secondary'), 'back', 'Back to Sign In');
    const form = el('form', {},
      el('p', {class: 'muted'}, intro || 'Your phone has been verified for this sign-in. Set a new password to continue.'),
      field('New Password', password), field('Confirm New Password', confirmPassword),
      el('div', {class: 'actions'}, submit, back), feedback);
    section.replaceChildren(form);
    password.focus();
    back.addEventListener('click', async () => {
      await abandon(user);
      showPasswordLogin(true);
    });
    bindForm(form, submit, feedback, async () => {
      await requireLoginConnection();
      if (password.value !== confirmPassword.value) throw new Error('The passwords do not match.');
      try {
        await resetPasswordForPhoneUser(sdk, auth, user, password.value);
        await completeVerifiedLogin(user);
      } catch (error) {
        throw accountError(error);
      }
    }, 'Updating your password…');
  }

  async function completeVerifiedLogin(user) {
    await requireLoginConnection();
    if (await hasCompletedSignIn(user)) {
      try {
        await persistCompletedPhoneSession(sdk, auth, user);
      } catch (error) {
        throw Object.assign(new Error('Could not save your sign-in on this device. Please try again.'), {
          code: 'auth/session-persistence-failed', cause: error,
        });
      }
      try {
        await requireLoginConnection();
      } catch (error) {
        await sdk.signOut(auth);
        authFlow.cancel?.();
        throw error;
      }
      authFlow.complete?.(user);
      return;
    }
    const retry = button('Verify Phone Again');
    const feedback = status();
    retry.addEventListener('click', async () => {
      retry.disabled = true;
      try {
        await sdk.signOut(auth);
        authFlow.cancel?.();
        showPhone(true);
      } catch (error) {
        retry.disabled = false;
        say(feedback, 'Could not restart phone verification. Please try again.', true);
      }
    });
    section.replaceChildren(el('p', {class: 'muted'},
      'Your account changes were saved. Verify your phone again to finish signing in.'), retry, feedback);
  }
  if (auth.dummy) showPhone();
  else showPasswordLogin();
}

function passwordLoginError(error) {
  const incorrect = 'The username or password is incorrect. Use “Forgot Password?” if you cannot remember it.';
  const messages = {
    'auth/invalid-credential': incorrect, 'auth/wrong-password': incorrect, 'auth/user-not-found': incorrect,
    'auth/invalid-email': incorrect,
    'auth/user-disabled': 'This account is disabled. Contact support to request reactivation.',
    'auth/too-many-requests': 'Too many attempts. Wait a while, or use “Forgot Password?”.',
    'auth/network-request-failed': 'Check your connection and try again.',
    'auth/no-verified-phone': 'This account is not linked to a verified mobile number. Sign up with a mobile OTP instead.',
  };
  if (messages[error.code]) return new Error(messages[error.code]);
  // Server and connection errors (for example "already logged in on another device") already read well.
  return String(error.code || '').startsWith('auth/') ? new Error('Could not sign in. Please try again.') : error;
}

function accountError(error) {
  const messages = {
    'auth/email-already-in-use': 'That username is already taken. Choose another.',
    'auth/weak-password': 'Choose a password with at least 8 characters.',
    'auth/invalid-email': 'Choose a valid username.',
    'auth/credential-already-in-use': 'That username is already linked to another account. Choose another.',
    'auth/wrong-password': 'The password is incorrect. Try again or reset it after phone verification.',
    'auth/invalid-credential': 'The username or password is incorrect. Try again or reset it after phone verification.',
    'auth/provider-already-linked': 'This account already has a password. Sign in again and enter it to continue.',
    'auth/requires-recent-login': 'Phone verification is required again before changing your password.',
    'auth/user-mismatch': 'That username does not match this verified mobile account.',
    'auth/session-persistence-failed': 'Could not save your sign-in on this device. Please try again.',
    'auth/network-request-failed': 'Check your connection and try again.',
  };
  return new Error(messages[error.code] || 'Account setup failed. Please try again.');
}
