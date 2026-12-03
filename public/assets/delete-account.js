import {bindForm, button, el, field, heading, link, panel, status, say} from './ui.js?v=merge-resolved-v1';
import {beginTemporaryPhoneSession} from './auth-persistence.js';
import {requireLoginConnection} from './connection.js';
import {api} from './services.js';
import {authError} from './signin.js?v=otp-resend-v1';

const CONFIRMATION = 'DELETE';

export const deletionSummary = () => el('div', {class: 'deletion-summary'},
  el('p', {}, 'Deleting your account is permanent and cannot be undone.'),
  el('p', {}, el('strong', {}, 'Deleted immediately: '),
    'your profile, mobile number link, progress and test attempts, discussion messages, reviews, support requests, referral credits and sign-in.'),
  el('p', {}, el('strong', {}, 'Kept without your identity: '),
    'payment and order records (amount, date and transaction reference) that we must keep for accounting and refunds.'));

function confirmField() {
  return el('input', {required: '', autocomplete: 'off', autocapitalize: 'characters', placeholder: CONFIRMATION,
    'data-label': 'Confirmation', 'aria-label': `Type ${CONFIRMATION} to confirm`});
}

function checkConfirmation(input) {
  if (input.value.trim() !== CONFIRMATION) throw new Error(`Type ${CONFIRMATION} to confirm.`);
}

function deleteError(error) {
  if (error.code === 'auth/wrong-password' || error.code === 'auth/invalid-credential') {
    return new Error('The password is incorrect.');
  }
  if (error.code === 'auth/too-many-requests') return new Error('Too many attempts. Wait a while before trying again.');
  if (error.code === 'recent-login-required') return new Error('Please sign in again, then retry deleting your account.');
  return error;
}

// Signed-in deletion: the account password is re-checked so a borrowed phone cannot delete the account.
export function deleteAccountSection({ctx, firebase, onDeleted}) {
  const open = button('Delete My Account', 'danger secondary');
  const password = el('input', {type: 'password', autocomplete: 'current-password', required: '', minlength: '8', maxlength: '128'});
  const confirm = confirmField();
  const cancel = button('Cancel', 'secondary');
  const submit = button('Permanently Delete', 'danger', 'submit');
  const feedback = status();
  const form = el('form', {}, deletionSummary(),
    firebase.auth.dummy ? null : field('Password', password, 'Enter your account password to confirm it is you.'),
    field(`Type ${CONFIRMATION} to confirm`, confirm), el('div', {class: 'actions'}, cancel, submit), feedback);
  const dialog = el('dialog', {class: 'confirm-dialog delete-account-dialog', 'aria-labelledby': 'delete-account-title'},
    el('h2', {id: 'delete-account-title'}, 'Delete your account?'), form);
  open.addEventListener('click', () => {
    form.reset();
    feedback.textContent = '';
    dialog.showModal();
    (firebase.auth.dummy ? confirm : password).focus();
  });
  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => { if (submit.disabled) event.preventDefault(); });
  bindForm(form, submit, feedback, async () => {
    checkConfirmation(confirm);
    await requireLoginConnection();
    const {sdk, auth} = firebase;
    try {
      if (!auth.dummy) {
        const user = auth.currentUser;
        if (!user?.email) throw Object.assign(new Error('Sign in again before deleting your account.'), {code: 'recent-login-required'});
        await sdk.reauthenticateWithCredential(user, sdk.EmailAuthProvider.credential(user.email, password.value));
        await user.getIdToken(true);
      }
      cancel.disabled = true;
      await api('/me', {ctx, auth: true, method: 'DELETE', json: {confirm: CONFIRMATION}});
    } catch (error) {
      cancel.disabled = false;
      throw deleteError(error);
    }
    cancel.disabled = false;
    try { await sdk.signOut(auth); } catch { /* The account is already gone; the next sign-in attempt will fail cleanly. */ }
    dialog.close();
    onDeleted();
  }, 'Deleting your account…');
  return {
    node: el('div', {class: 'danger-zone'}, el('div', {},
      el('strong', {}, 'Delete Account'),
      el('p', {class: 'muted'}, 'Permanently erase your account and personal data.')), open),
    dialog,
  };
}

// Public page for people who cannot (or no longer want to) use the app: verify the mobile by OTP, then delete.
export function showDeleteAccountPage(main, ctx, {firebase, authState, flow, signInLink}) {
  main.append(...heading('Delete your account', 'Mission Selection · account and data deletion'),
    panel('What happens', deletionSummary()));
  const area = el('div');
  main.append(area);
  const showDone = () => area.replaceChildren(panel('Account deleted',
    el('p', {}, 'Your Mission Selection account and personal data have been deleted.'), link('Back to Sign In', '#signin', 'button')));

  if (ctx.user) {
    const section = deleteAccountSection({ctx, firebase, onDeleted: showDone});
    area.replaceChildren(panel('You are signed in', el('p', {class: 'muted'},
      `Signed in as ${ctx.user.phoneNumber || 'your account'}.`), section.node), section.dialog);
    return;
  }
  if (!firebase || authState !== 'ready') {
    const preparing = status();
    say(preparing, 'Preparing secure verification…');
    area.replaceChildren(panel('Delete with a mobile OTP', preparing));
    return;
  }
  const {sdk, auth} = firebase;
  const captcha = el('div', {id: 'delete-captcha'});
  let verifier;
  const clearVerifier = () => { verifier?.clear(); verifier = null; captcha.replaceChildren(); };
  ctx.signal.addEventListener('abort', clearVerifier, {once: true});

  function showPhone(message = '') {
    const phone = el('input', {type: 'tel', autocomplete: 'tel-national', inputmode: 'numeric', required: '',
      maxlength: '11', placeholder: '98765 43210', 'data-label': 'Mobile Number'});
    phone.addEventListener('input', () => {
      const digits = phone.value.replace(/\D/g, '').slice(0, 10);
      phone.value = digits.length > 5 ? `${digits.slice(0, 5)} ${digits.slice(5)}` : digits;
    });
    const send = button('Send OTP', null, 'submit');
    const feedback = status();
    const form = el('form', {}, el('p', {class: 'muted'}, 'Verify the mobile number linked to your account.'),
      field('Mobile Number', el('div', {class: 'phone-control'}, el('span', {class: 'country-prefix', 'aria-hidden': 'true'}, '+91'), phone)),
      captcha, send, feedback);
    area.replaceChildren(panel('Delete with a mobile OTP', form),
      panel('Cannot sign in?', el('p', {class: 'muted'}, 'Request deletion instead and we will verify and process it within 7 days.'),
        link('Request deletion', '/delete-account.html', 'button secondary')));
    if (message) say(feedback, message, true);
    bindForm(form, send, feedback, async () => {
      await requireLoginConnection();
      const digits = phone.value.replace(/\D/g, '');
      if (!/^[6-9]\d{9}$/.test(digits)) throw new Error('Enter a 10-digit Indian mobile number starting with 6, 7, 8, or 9.');
      try {
        if (!auth.dummy) await beginTemporaryPhoneSession(sdk, auth);
        verifier ||= new sdk.RecaptchaVerifier(auth, captcha, {size: 'invisible'});
        const confirmation = await sdk.signInWithPhoneNumber(auth, `+91${digits}`, verifier);
        clearVerifier();
        if (ctx.current()) showCode(`+91${digits}`, confirmation);
      } catch (error) {
        clearVerifier();
        throw authError(error);
      }
    }, '');
  }

  function showCode(number, confirmation) {
    const code = el('input', {type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', required: '',
      pattern: '[0-9]{6}', maxlength: '6', 'data-label': '6-Digit OTP', 'data-pattern-message': 'Enter the 6-digit code sent to your mobile.'});
    code.addEventListener('input', () => { code.value = code.value.replace(/\D/g, '').slice(0, 6); });
    const verify = button('Verify', null, 'submit');
    const change = button('Change Number', 'secondary');
    const feedback = status();
    const form = el('form', {}, el('p', {}, `Code sent to ${number}.`), field('6-Digit OTP', code),
      el('div', {class: 'actions'}, verify, change), feedback);
    area.replaceChildren(panel('Delete with a mobile OTP', form));
    code.focus();
    change.addEventListener('click', () => showPhone());
    bindForm(form, verify, feedback, async () => {
      await requireLoginConnection();
      flow.begin();
      try {
        const result = await confirmation.confirm(code.value);
        const user = result?.user || auth.currentUser;
        if (!user) throw new Error('Phone verification completed without an account. Retry.');
        showConfirm(user, number);
      } catch (error) {
        flow.cancel();
        throw authError(error);
      }
    }, 'Verifying code…');
  }

  function showConfirm(user, number) {
    const confirm = confirmField();
    const submit = button('Permanently Delete', 'danger', 'submit');
    const cancel = button('Cancel', 'secondary');
    const feedback = status();
    const form = el('form', {}, el('p', {}, `Verified ${number}. This will permanently delete the account.`),
      field(`Type ${CONFIRMATION} to confirm`, confirm), el('div', {class: 'actions'}, cancel, submit), feedback);
    area.replaceChildren(panel('Confirm deletion', form));
    const finish = async () => {
      try { await sdk.signOut(auth); } catch { /* Nothing further to clean up. */ }
      flow.cancel();
    };
    cancel.addEventListener('click', async () => { await finish(); showPhone(); });
    bindForm(form, submit, feedback, async () => {
      checkConfirmation(confirm);
      await requireLoginConnection();
      cancel.disabled = true;
      try {
        await api('/me', {ctx: {...ctx, user}, auth: true, method: 'DELETE', json: {confirm: CONFIRMATION}});
      } catch (error) {
        cancel.disabled = false;
        throw deleteError(error);
      }
      await finish();
      showDone();
    }, 'Deleting your account…');
  }

  showPhone();
}
