import {api} from './services.js';
import {adminEditorView} from './admin-editor.js';
import {bindForm, button, el, field, iconAction, loadInto, run, say, status} from './ui.js?v=merge-resolved-v1';

const money = amount => new Intl.NumberFormat('en-IN', {style: 'currency', currency: 'INR'}).format(amount / 100);
const istInput = iso => new Date(Date.parse(iso) + 330 * 60_000).toISOString().slice(0, 16);
const dateLabel = iso => new Date(iso).toLocaleString('en-IN', {timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short'});

export function couponAdmin(ctx) {
  const node = el('div', {class: 'coupon-admin'});
  const list = el('div', {class: 'coupon-list'});
  const feedback = status();
  const add = button('Create Coupon');
  const edit = item => {
    say(feedback, '');
    const code = el('input', {required: '', maxlength: '30', minlength: '3', pattern: '[A-Za-z0-9_-]{3,30}',
      autocomplete: 'off', placeholder: 'e.g. LEARN20', value: item?.code || ''});
    code.disabled = Boolean(item);
    const type = el('select', {}, el('option', {value: 'percent'}, 'Percentage (%)'),
      el('option', {value: 'fixed'}, 'Fixed amount (₹)'));
    type.value = item?.discountType || 'percent';
    const value = el('input', {type: 'number', required: '', min: '1', step: '1'});
    value.value = item ? String(item.discountType === 'fixed' ? item.discountValue / 100 : item.discountValue) : '';
    const updateType = () => {
      value.min = type.value === 'percent' ? '1' : '0.01';
      value.max = type.value === 'percent' ? '100' : '100000';
      value.step = type.value === 'percent' ? '1' : '0.01';
    };
    type.addEventListener('change', updateType);
    updateType();
    const starts = el('input', {type: 'datetime-local', required: '', value: item ? istInput(item.startsAt) : ''});
    const ends = el('input', {type: 'datetime-local', required: '', value: item ? istInput(item.endsAt) : ''});
    const max = el('input', {type: 'number', required: '', min: String(Math.max(1, item?.usedCount || 0)),
      max: '1000000', step: '1', value: String(item?.maxUsers || '')});
    const active = el('input', {type: 'checkbox', role: 'switch'});
    active.checked = item?.enabled ?? true;
    const save = button(item ? 'Save Coupon' : 'Publish Coupon', null, 'submit');
    const cancel = button('Cancel', 'secondary');
    const message = status();
    cancel.setAttribute('data-edit-cancel', '');
    cancel.addEventListener('click', () => editView.close());
    const form = el('form', {class: 'panel coupon-editor'},
      el('h3', {}, item ? `Edit ${item.code}` : 'Create a coupon'),
      el('div', {class: 'coupon-form-grid'}, field('Coupon code', code), field('Discount type', type),
        field('Discount value', value), field('Maximum users', max),
        field('Start time (IST)', starts), field('End time (IST)', ends)),
      el('label', {class: 'choice'}, active, 'Coupon enabled'),
      el('p', {class: 'muted'}, 'Once per student across all courses. Pending payments reserve a slot; rejection releases it.'),
      el('div', {class: 'actions'}, save, cancel), message);
    bindForm(form, save, message, async () => {
      const body = {code: code.value.trim().toUpperCase(), discountType: type.value,
        discountValue: type.value === 'fixed' ? Math.round(Number(value.value) * 100) : Number(value.value),
        maxUsers: Number(max.value), startsAt: `${starts.value}:00+05:30`, endsAt: `${ends.value}:00+05:30`,
        enabled: active.checked};
      await api(`/admin/coupons${item ? `/${encodeURIComponent(item.code)}` : ''}`,
        {ctx, auth: true, method: item ? 'PUT' : 'POST', json: body});
      await reload();
      editView.close();
      say(feedback, item ? 'Coupon updated.' : 'Coupon published.');
    }, 'Saving coupon…');
    editView.open(form);
  };
  const reload = () => loadInto(list, ctx, async () => {
    const items = await api('/admin/coupons', {ctx, auth: true});
    list.replaceChildren(...(items.length ? items.map(item => {
      const now = Date.now();
      const state = !item.enabled ? 'Inactive' : now >= Date.parse(item.endsAt) ? 'Expired' :
        item.usedCount >= item.maxUsers ? 'Limit reached' : now < Date.parse(item.startsAt) ? 'Scheduled' : 'Active';
      const change = iconAction(button('', 'secondary'), 'edit', 'Edit Coupon');
      change.addEventListener('click', () => edit(item));
      const toggle = button(item.enabled ? 'Deactivate' : 'Enable', 'secondary');
      toggle.addEventListener('click', () => run(toggle, feedback, async () => {
        await api(`/admin/coupons/${encodeURIComponent(item.code)}`, {ctx, auth: true, method: 'PUT',
          json: {...item, enabled: !item.enabled}});
        await reload();
      }, 'Updating…'));
      return el('article', {class: 'panel coupon-card'},
        el('div', {class: 'coupon-card-top'}, el('strong', {class: 'coupon-code'}, item.code),
          el('span', {class: `badge coupon-state ${state === 'Active' ? 'is-active' : ''}`}, state)),
        el('h3', {}, `${item.discountType === 'percent' ? `${item.discountValue}%` : money(item.discountValue)} off courses`),
        el('p', {class: 'muted'}, `${dateLabel(item.startsAt)} – ${dateLabel(item.endsAt)} IST`),
        el('progress', {max: item.maxUsers, value: item.usedCount, 'aria-label': `${item.code} redemptions`}),
        el('p', {}, `${item.usedCount} / ${item.maxUsers} students · Includes pending payments`),
        el('div', {class: 'actions'}, change, toggle));
    }) : [el('p', {class: 'empty'}, 'No coupons yet. Create your first offer to help students start learning.')]));
  });
  add.addEventListener('click', () => edit());
  const editView = adminEditorView(el('div', {class: 'coupon-admin-hero'}, el('span', {class: 'badge'}, 'COURSE OFFERS'),
    el('h2', {}, 'Turn ambition into opportunity'),
    el('p', {}, 'Create limited-time savings with clear dates and controlled redemptions.'), add), list);
  node.append(feedback, editView.node);
  return {node, reload};
}
