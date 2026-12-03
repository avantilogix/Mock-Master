export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value !== null && value !== undefined) node.setAttribute(key, value);
  }
  for (const child of children.flat(Infinity)) {
    if (child !== null && child !== undefined) node.append(child instanceof Node ? child : String(child));
  }
  return node;
}

export const heading = (title, description) => [
  el('h1', {}, title),
  description && el('p', {class: 'lead'}, description)
].filter(Boolean);

export const link = (text, href, className) => el('a', {href, class: className}, text);
let backHandler;
export const setBackHandler = handler => { backHandler = handler; };
let paymentDialogCount = 0;
export function createPaymentDialog() {
  const titleId = `payment-options-title-${++paymentDialogCount}`;
  const target = el('div', {class: 'course-payment-target'});
  const close = button('', 'secondary course-payment-close');
  close.append(icon('close', 'line-icon'));
  close.setAttribute('aria-label', 'Close payment options');
  close.title = 'Close payment options';
  const dialog = el('dialog', {class: 'course-payment-dialog', 'aria-labelledby': titleId},
    el('div', {class: 'course-payment-dialog-header'},
      el('h2', {id: titleId}, 'Payment Options'), close), target);
  close.addEventListener('click', () => {
    if (window.confirm) {
      // The host payment module may set the active state before opening Checkout.
      if (window.__missionPaymentInProgress && !window.confirm('Cancel this payment? The transaction will be cancelled and you will not be charged.')) return;
    }
    dialog.close();
  });
  dialog.addEventListener('cancel', event => {
    if (window.__missionPaymentInProgress) {
      event.preventDefault();
      if (window.confirm('Cancel this payment? The transaction will be cancelled and you will not be charged.')) dialog.close();
    }
  });
  return {dialog, target};
}
export const backLink = (text, href, className = 'page-back') => {
  const control = link('', href, className);
  control.append(icon('back', 'line-icon'));
  control.setAttribute('aria-label', text);
  control.title = text;
  control.addEventListener('click', event => {
    if (!backHandler) return;
    event.preventDefault();
    backHandler(control.getAttribute('href') || href);
  });
  return control;
};
function buttonIconName(text) {
  const label = String(text || '').trim().toLowerCase();
  if (/^(add|create|new)\b/.test(label)) return 'plus';
  if (/^(edit|rename|update|change)\b/.test(label)) return 'edit';
  if (/^(delete|remove)\b/.test(label)) return 'trash';
  if (/^(download|export)\b/.test(label)) return 'download';
  if (/^(upload|import)\b/.test(label)) return 'upload';
  if (/^save\b/.test(label)) return 'save';
  if (/^(buy|purchase|pay|complete purchase)\b/.test(label)) return 'wallet';
  if (/^unlock\b/.test(label)) return 'lock';
  if (/^view\b/.test(label)) return 'eye';
  if (/^(enroll|register)\b/.test(label)) return 'courses';
  if (/^(disable|suspend)\b/.test(label)) return 'account-disable';
  if (/^(enable|reactivate)\b/.test(label)) return 'account-reactivate';
  if (/^(sign out|log out)\b/.test(label)) return 'logout';
  if (/^(retry|refresh|resend|try again|reset)\b/.test(label)) return 'refresh';
  if (/^(back|previous|return)\b/.test(label)) return 'back';
  if (/^(cancel|close)\b/.test(label)) return 'close';
  if (/^share\b/.test(label)) return 'share';
  if (/^(play|watch)\b/.test(label)) return 'play';
  if (/^search\b/.test(label)) return 'search';
  if (/^(verify|approve|confirm)\b/.test(label)) return 'check';
  if (/^send\b/.test(label)) return 'send';
  if (/^(submit|continue|start|next)\b/.test(label)) return 'arrow-right';
  return '';
}
export function setButtonLabel(control, text) {
  const label = String(text || '');
  const iconName = buttonIconName(label);
  control.replaceChildren(...(iconName ? [icon(iconName, 'button-icon'), label] : [label]));
}
export const button = (text, className, type = 'button') => {
  const control = el('button', {class: className, type});
  setButtonLabel(control, text);
  return control;
};
export function expandableSummary(ctx, label, ...children) {
  const content = el('div', {class: 'tile-summary', id: `tile-summary-${crypto.randomUUID()}`}, children);
  const toggle = button('Read more', 'text-button tile-expand-toggle');
  toggle.hidden = true;
  toggle.setAttribute('aria-controls', content.id);
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-label', `Read more about ${label}`);
  const wrapper = el('div', {class: 'tile-expandable'}, content, toggle);
  const update = () => {
    if (!wrapper.isConnected || wrapper.classList.contains('is-expanded')) return;
    toggle.hidden = content.scrollHeight <= content.clientHeight + 1;
  };
  toggle.addEventListener('click', () => {
    const expanded = wrapper.classList.toggle('is-expanded');
    toggle.textContent = expanded ? 'Show less' : 'Read more';
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.setAttribute('aria-label', `${expanded ? 'Show less' : 'Read more'} about ${label}`);
    if (!expanded) update();
  });
  const observer = new ResizeObserver(update);
  observer.observe(content);
  ctx.signal.addEventListener('abort', () => observer.disconnect(), {once: true});
  requestAnimationFrame(update);
  return wrapper;
}
export function iconAction(control, name, label) {
  control.replaceChildren(icon(name, 'line-icon'));
  control.classList.add('icon-action');
  control.setAttribute('aria-label', label);
  control.title = label;
  return control;
}
export function icon(name, className) {
  const namespace = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(namespace, 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = document.createElementNS(namespace, 'use');
  use.setAttribute('href', `/assets/icons.svg?v=global-ui-icons-v2#${name}`);
  svg.append(use);
  return svg;
}
export const empty = text => el('p', {class: 'empty'}, text);
export const status = () => el('p', {class: 'status', role: 'status', 'aria-atomic': 'true'});
export const firstAttemptScore = attempt => attempt ?
  el('span', {class: 'first-attempt-score'}, `First attempt: ${attempt.score}/${attempt.maxMarks}`) : null;
export const panel = (title, ...children) => el('section', {class: 'panel section'}, el('h2', {}, title), children);
export const idPart = id => encodeURIComponent(String(id));

export function friendlyMessage(text) {
  const raw = String(text ?? '').trim();
  const message = !raw || /^(null|undefined)$/i.test(raw) ? '' : raw;
  if (!message) return 'Something went wrong. Please try again.';
  if (/failed to fetch|network(?:error|[ -]request[ -]failed)|load failed|net::err_|err_(?:name|internet|connection)|\b(?:type|syntax)error\b|stack trace|api route not found|(?:request|upload|download|response|server|http).{0,30}\(\d{3}\)/i.test(message)) {
    return 'Could not connect. Please check your internet connection and try again.';
  }
  return message;
}

export function say(node, text, error = false) {
  node.classList.toggle('error', error);
  node.textContent = error ? friendlyMessage(text) : text;
}

const controlSelector = 'input:not([type="radio"]):not([type="checkbox"]), select, textarea';
const textTypes = ['text', 'tel', 'url', 'email', 'search', 'textarea'];

export function field(text, control, hint) {
  const id = `field-${crypto.randomUUID()}`;
  const input = control.matches(controlSelector) ? control : control.querySelector(controlSelector) || control;
  input.id = id;
  input.dataset.label ||= text.replace(/\s*\((?:optional[^)]*|only if needed)\)\s*$/i, '').replace(/\?$/, '');
  input.setAttribute('aria-describedby', [`${id}-error`, hint && `${id}-hint`].filter(Boolean).join(' '));
  const wrapper = el('div', {class: input.required ? 'field required' : 'field'}, el('label', {for: id}, text), control,
    el('small', {id: `${id}-error`, class: 'field-error', hidden: ''}),
    hint ? el('small', {id: `${id}-hint`}, hint) : null);
  const recheck = () => { if (input.getAttribute('aria-invalid') === 'true') fieldError(input, errorFor(input)); };
  input.addEventListener('input', recheck);
  input.addEventListener('change', recheck);
  input.addEventListener('blur', () => { if (input.value.trim()) fieldError(input, errorFor(input)); });
  return wrapper;
}
// Attach an extra check to a control; `check(value, control)` returns an error message or ''.
export function rule(control, check) {
  control.validate = check;
  return control;
}

function errorFor(control) {
  if (control.disabled || control.closest('[hidden]')) return '';
  const label = control.dataset.label || 'This field';
  const value = control.value.trim();
  const state = control.validity;
  const type = control.tagName === 'TEXTAREA' ? 'textarea' : control.type;
  if (state.valueMissing || (control.required && textTypes.includes(type) && !value)) {
    return type === 'file' ? 'Choose a file to upload.' : `${label} is required.`;
  }
  if (state.badInput) return `Enter a valid number for ${label}.`;
  if (state.typeMismatch) return type === 'url' ? 'Enter a valid link starting with https://' : `Enter a valid ${label}.`;
  if (state.patternMismatch) return control.dataset.patternMessage || `Enter a valid ${label}.`;
  if (state.tooShort) return `${label} must be at least ${control.minLength} characters.`;
  if (state.tooLong || (control.maxLength > 0 && control.value.length > control.maxLength)) {
    return `${label} must be ${control.maxLength} characters or fewer.`;
  }
  if (state.rangeUnderflow) return `${label} must be at least ${control.min}.`;
  if (state.rangeOverflow) return `${label} must be ${control.max} or less.`;
  if (state.stepMismatch) return `${label} must be a whole number.`;
  return control.validate?.(value, control) || '';
}

export function fieldError(control, message = '') {
  const wrapper = control.closest('.field');
  const error = wrapper?.querySelector('.field-error');
  if (!error) return !message;
  error.textContent = message;
  error.hidden = !message;
  wrapper.classList.toggle('invalid', Boolean(message));
  if (message) control.setAttribute('aria-invalid', 'true');
  else control.removeAttribute('aria-invalid');
  return !message;
}

export function checkField(control) {
  const valid = fieldError(control, errorFor(control));
  if (!valid) control.focus();
  return valid;
}

export function validate(form) {
  let first;
  for (const control of form.querySelectorAll(controlSelector)) {
    if (!control.closest('.field')) continue;
    if (!fieldError(control, errorFor(control))) first ||= control;
  }
  first?.focus();
  return !first;
}

export function bindForm(form, submit, feedback, action, busy = 'Working…') {
  form.noValidate = true;
  form.addEventListener('reset', () => {
    for (const control of form.querySelectorAll('[aria-invalid="true"]')) fieldError(control);
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (submit.disabled) return;
    if (!validate(form)) {
      say(feedback, 'Please correct the fields highlighted in red.', true);
      return;
    }
    say(feedback, '');
    run(submit, feedback, action, busy);
  });
}

export async function run(control, feedback, action, busy = 'Working…') {
  if (control.disabled) return;
  control.disabled = true;
  if (busy) say(feedback, busy);
  try {
    await action();
  } catch (error) {
    if (error.name !== 'AbortError' && feedback.isConnected) {
      say(feedback, ['TypeError', 'SyntaxError'].includes(error.name) ?
        'Something went wrong. Please try again.' : error.message, true);
    }
  } finally {
    control.disabled = false;
  }
}

export function loadInto(target, ctx, action) {
  const feedback = status();
  const retry = button('Try Again', 'secondary');
  const load = () => {
    target.replaceChildren(feedback);
    run(retry, feedback, async () => {
      try {
        await action();
      } catch (error) {
        if (ctx.current() && error.name !== 'AbortError') target.append(retry);
        throw error;
      }
    }, 'Loading…');
  };
  retry.addEventListener('click', load);
  load();
}

export function entries(items, fallback, render) {
  return items.length ? el('ul', {class: 'entries'}, items.map(item => el('li', {}, render(item)))) : empty(fallback);
}

export function formatDate(value, withTime = true) {
  if (!value) return 'Date not recorded';
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00` : value);
  if (Number.isNaN(date.getTime())) return 'Date not recorded';
  return date.toLocaleString('en-IN', {...(withTime && value.length > 10 ?
    {day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit'} :
    { day: 'numeric', month: 'short', year: 'numeric' }), timeZone: 'Asia/Kolkata'});
}

// A delete button that asks for confirmation inline before running `action`.
export function confirmDelete(feedback, action, {label = 'Delete', question = 'Delete this item?', busy = 'Deleting…'} = {}) {
  const wrapper = el('div', {class: 'confirm-delete'});
  const start = iconAction(button('', 'danger secondary'), 'trash', label);
  const yes = button('Yes, Delete', 'danger');
  const no = button('Cancel', 'secondary');
  const prompt = el('div', {class: 'confirm-prompt', role: 'alert'}, el('span', {}, question), yes, no);
  const show = asking => {
    wrapper.replaceChildren(asking ? prompt : start);
    (asking ? no : start).focus();
  };
  start.addEventListener('click', () => show(true));
  no.addEventListener('click', () => show(false));
  yes.addEventListener('click', () => run(yes, feedback, action, busy));
  wrapper.append(start);
  return wrapper;
}

export function textValue(input, label) {
  const value = input.value.trim();
  if (!value) {
    const message = `${label} is required.`;
    fieldError(input, message);
    throw new Error(message);
  }
  return value;
}
