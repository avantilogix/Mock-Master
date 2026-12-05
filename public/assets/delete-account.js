import {bindForm, button, el, field, heading, link, panel, status, say} from './ui.js?v=merge-resolved-v1';
import {requireLoginConnection} from './connection.js';
import {api} from './services.js';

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

// Public page for people who cannot (or no longer want to) use the app: sign in with username and password, then delete.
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
      `Signed in as ${ctx.user.displayName || ctx.user.email?.split('@')[0] || 'your account'}.`), section.node), section.dialog);
    return;
  }
  area.replaceChildren(
    panel('Sign in to delete your account',
      el('p', {class: 'muted'}, 'For security, account deletion requires your username and password.'),
      signInLink('Sign In')),
    panel('Cannot sign in?',
      el('p', {class: 'muted'}, 'Request deletion instead and our support team will verify and process it within 7 days.'),
      link('Request deletion', '/delete-account.html', 'button secondary')));
}
