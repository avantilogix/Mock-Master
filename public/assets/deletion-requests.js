import {api} from './services.js';
import {button, el, loadInto, run, say, status} from './ui.js?v=merge-resolved-v1';

const dateLabel = iso => new Date(iso).toLocaleString('en-IN', {timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short'});
const outcomes = {deleted: 'Account deleted', 'no-account': 'No account found for this number', rejected: 'Rejected'};

// Admin queue for the public "delete my account" web form. Requests are unverified, so an admin confirms identity first.
export function deletionRequestsAdmin(ctx) {
  const node = el('div', {class: 'deletion-admin'});
  const list = el('div', {class: 'deletion-list'});
  const feedback = status();
  node.append(el('p', {class: 'muted'},
    'People who cannot sign in can ask for deletion on the public page. Confirm it is really them (for example by calling the number) before deleting.'),
  feedback, list);

  const reload = () => loadInto(list, ctx, async () => {
    const items = await api('/admin/deletion-requests', {ctx, auth: true});
    list.replaceChildren(...(items.length ? items.map(item => {
      const message = status();
      const pending = item.status === 'pending';
      const card = el('article', {class: 'panel deletion-request'},
        el('div', {class: 'coupon-card-top'}, el('strong', {}, item.phone),
          el('span', {class: `badge ${pending ? '' : 'is-active'}`}, pending ? 'Pending' : outcomes[item.resolution] || item.status)),
        el('p', {class: 'muted'}, `Requested ${dateLabel(item.createdAt)} IST`),
        item.note ? el('p', {}, `Reason: ${item.note}`) : null);
      if (pending) {
        const remove = button('Delete Account', 'danger');
        const reject = button('Reject', 'secondary');
        const confirm = button('Confirm permanent deletion', 'danger');
        const cancel = button('Cancel', 'secondary');
        confirm.hidden = true;
        cancel.hidden = true;
        remove.addEventListener('click', () => {
          remove.hidden = true;
          reject.hidden = true;
          confirm.hidden = false;
          cancel.hidden = false;
          say(message, `This permanently deletes the account for ${item.phone}. Payment records are kept without identity.`);
        });
        cancel.addEventListener('click', () => {
          remove.hidden = false;
          reject.hidden = false;
          confirm.hidden = true;
          cancel.hidden = true;
          say(message, '');
        });
        confirm.addEventListener('click', () => run(confirm, message, async () => {
          const result = await api(`/admin/deletion-requests/${encodeURIComponent(item.id)}/complete`,
            {ctx, auth: true, method: 'POST'});
          say(feedback, result.resolution === 'deleted' ? `Account ${item.phone} deleted.` :
            `No account exists for ${item.phone}; the request was closed.`);
          await reload();
        }, 'Deleting account…'));
        reject.addEventListener('click', () => run(reject, message, async () => {
          await api(`/admin/deletion-requests/${encodeURIComponent(item.id)}/reject`,
            {ctx, auth: true, method: 'POST', json: {note: 'Could not verify the request.'}});
          await reload();
        }, 'Rejecting…'));
        card.append(el('div', {class: 'actions'}, remove, reject, confirm, cancel), message);
      }
      return card;
    }) : [el('p', {class: 'empty'}, 'No deletion requests.')]));
  });
  return {node, reload};
}
