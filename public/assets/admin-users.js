import {api} from './services.js';
import {button, el, idPart, loadInto, run, say, status} from './ui.js?v=download-icon-controls-v1';

const STYLESHEET = '/assets/admin-users.css?v=users-ui-v1';
const FILTERS = [['all', 'All'], ['active', 'Active'], ['disabled', 'Disabled']];

const displayName = user => user.name || [user.firstName, user.lastName].filter(Boolean).join(' ');
const initials = user => (displayName(user) || user.username || '?').trim().slice(0, 1).toUpperCase();
const istTime = value => new Date(value).toLocaleString('en-IN',
  {timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short'});

export function adminUsers({ctx}) {
  if (!document.querySelector(`link[href="${STYLESHEET}"]`)) {
    document.head.append(el('link', {rel: 'stylesheet', href: STYLESHEET}));
  }
  const request = (path, options = {}) => api(path, {ctx, auth: true, ...options});
  let rows = [];
  let filter = 'all';

  const list = el('div', {class: 'uc-list'});
  const count = el('p', {class: 'uc-count', role: 'status'});
  const search = el('input', {type: 'search', class: 'uc-search', placeholder: 'Search name, username, email or mobile',
    'aria-label': 'Search users', autocomplete: 'off', enterkeyhint: 'search'});
  const filterButtons = new Map(FILTERS.map(([key]) => {
    const choice = el('button', {type: 'button', class: 'uc-filter-option'});
    choice.addEventListener('click', () => { filter = key; render(); });
    return [key, choice];
  }));
  search.addEventListener('input', () => render());
  const node = el('div', {class: 'uc'},
    el('div', {class: 'uc-toolbar'},
      el('div', {class: 'uc-filter', role: 'group', 'aria-label': 'Filter users by status'}, ...filterButtons.values()),
      search, count),
    list);

  const matches = (user, term) => !term || [displayName(user), user.username, user.email, user.mobile, user.phone]
    .some(value => String(value || '').toLowerCase().includes(term));
  const inFilter = user => filter === 'all' || Boolean(user.disabled) === (filter === 'disabled');

  function render() {
    const term = search.value.trim().toLowerCase();
    for (const [key, label] of FILTERS) {
      const total = key === 'all' ? rows.length : rows.filter(user => Boolean(user.disabled) === (key === 'disabled')).length;
      const choice = filterButtons.get(key);
      choice.replaceChildren(el('span', {}, label), el('b', {}, String(total)));
      choice.setAttribute('aria-pressed', String(key === filter));
    }
    const shown = rows.filter(user => inFilter(user) && matches(user, term));
    count.textContent = `Showing ${shown.length} of ${rows.length} users`;
    list.replaceChildren(...(shown.length ? shown.map(card) :
      [el('p', {class: 'uc-empty'}, rows.length ? 'No users match your filter.' : 'No registered users yet.')]));
  }

  function card(user) {
    const disabled = Boolean(user.disabled);
    const feedback = status();
    const label = displayName(user) || user.username || 'User';

    let control;
    if (user.admin) {
      control = el('span', {class: 'uc-badge'}, 'Super Admin');
    } else {
      const toggle = el('input', {type: 'checkbox', role: 'switch', class: 'uc-toggle', 'aria-label': `${label} is active`});
      toggle.checked = !disabled;
      toggle.addEventListener('change', () => {
        const makeActive = toggle.checked;
        run(toggle, feedback, async () => {
          try {
            await request(`/admin/users/${idPart(user.uid)}/status`, {method: 'POST', json: {disabled: !makeActive}});
          } catch (error) {
            toggle.checked = !makeActive;
            throw error;
          }
          user.disabled = !makeActive;
          render();
        }, 'Updating account…');
      });
      control = el('label', {class: 'uc-switch'}, el('span', {class: 'uc-switch-text'}, disabled ? 'Disabled' : 'Active'), toggle);
    }

    const detail = (name, value) => [el('dt', {}, name), el('dd', {class: value ? '' : 'uc-missing'}, value || 'Not provided')];
    const actions = [];
    if (user.device) {
      const release = button('Sign Out Device', 'secondary uc-action');
      release.addEventListener('click', () => run(release, feedback, async () => {
        await request(`/admin/users/${idPart(user.uid)}/device`, {method: 'DELETE'});
        say(feedback, 'Device signed out. The user can now sign in on any device.');
        user.device = null;
        setTimeout(render, 600);
      }, 'Signing out device…'));
      actions.push(release);
    }
    if (disabled && !user.admin) actions.push(deleteControl(user, feedback));

    return el('article', {class: `uc-card${disabled ? ' is-disabled' : ''}${user.admin ? ' is-admin' : ''}`},
      el('header', {class: 'uc-head'},
        el('span', {class: 'uc-avatar', 'aria-hidden': 'true'}, initials(user)),
        el('div', {class: 'uc-id'}, el('strong', {class: 'uc-name'}, label),
          el('span', {class: 'uc-handle'}, user.username ? `@${user.username}` : 'No username')),
        control),
      el('dl', {class: 'uc-details'}, ...detail('Email', user.email), ...detail('Mobile', user.mobile || user.phone)),
      user.device ? el('p', {class: 'uc-device'}, `Signed in on ${user.device.name} · ${istTime(user.device.seenAt)} IST`) : null,
      actions.length ? el('div', {class: 'uc-actions'}, ...actions) : null,
      feedback);
  }

  function deleteControl(user, feedback) {
    const wrapper = el('div', {class: 'uc-delete'});
    const ask = button('Delete Account', 'danger secondary uc-action');
    const confirm = button('Yes, delete permanently', 'danger uc-action');
    const cancel = button('Cancel', 'secondary uc-action');
    const warning = el('p', {class: 'uc-warning'},
      'This permanently removes the account, its login and personal data. Payment records are kept without any identity. This cannot be undone.');
    const confirmRow = el('div', {class: 'uc-confirm', hidden: ''}, warning, el('div', {class: 'uc-actions'}, confirm, cancel));
    ask.addEventListener('click', () => { ask.hidden = true; confirmRow.hidden = false; });
    cancel.addEventListener('click', () => { ask.hidden = false; confirmRow.hidden = true; });
    confirm.addEventListener('click', () => run(confirm, feedback, async () => {
      await request(`/admin/users/${idPart(user.uid)}`, {method: 'DELETE'});
      rows = rows.filter(item => item.uid !== user.uid);
      render();
    }, 'Deleting account…'));
    wrapper.append(ask, confirmRow);
    return wrapper;
  }

  return {
    node,
    load: () => loadInto(list, ctx, async () => {
      rows = await request('/admin/users');
      render();
    }),
  };
}
