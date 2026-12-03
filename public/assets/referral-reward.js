import {api} from './services.js';
import {bindForm, button, el, field, loadInto, run, say, status} from './ui.js?v=merge-resolved-v1';

const rupees = amount => new Intl.NumberFormat('en-IN', {style: 'currency', currency: 'INR', maximumFractionDigits: 0}).format(amount);

// Admin control for the credit a student earns when a friend applies their referral code.
export function referralRewardAdmin(ctx) {
  const node = el('div', {class: 'referral-reward-admin'});
  const summary = el('div', {class: 'panel referral-reward-summary'});
  const feedback = status();
  const amount = el('input', {type: 'number', required: '', min: '0', max: '10000', step: '1', inputmode: 'numeric',
    'data-label': 'Reward'});
  const save = button('Save Reward', null, 'submit');
  const reset = button('Reset to Default', 'secondary');
  const form = el('form', {class: 'panel'},
    field('Reward per successful referral (₹)', amount,
      'Whole rupees from 0 to 10,000. Each credit is worth ₹1 at checkout. Use 0 to pause rewards.'),
    el('div', {class: 'actions'}, save, reset), feedback);
  node.append(summary, form);

  const show = config => {
    amount.value = String(config.amount);
    summary.replaceChildren(el('span', {class: 'badge'}, config.isDefault ? 'DEFAULT' : 'CUSTOM'),
      el('h3', {}, `${rupees(config.amount)} credit per referral`),
      el('p', {class: 'muted'}, 'Students see this amount on their Referrals page. It applies to new referrals only; credits already earned do not change.'));
    reset.disabled = config.isDefault;
  };
  bindForm(form, save, feedback, async () => {
    const value = Number(amount.value);
    if (!Number.isInteger(value) || value < 0 || value > 10000) throw new Error('Enter a whole-rupee reward from 0 to 10,000.');
    show(await api('/admin/referral-reward', {ctx, auth: true, method: 'PUT', json: {amount: value}}));
    say(feedback, 'Referral reward saved.');
  }, 'Saving reward…');
  reset.addEventListener('click', () => run(reset, feedback, async () => {
    show(await api('/admin/referral-reward', {ctx, auth: true, method: 'DELETE'}));
    say(feedback, 'Referral reward reset to the default.');
  }, 'Resetting…'));
  const reload = () => loadInto(summary, ctx, async () => show(await api('/admin/referral-reward', {ctx, auth: true})));
  return {node, reload};
}
