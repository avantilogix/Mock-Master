import {el} from './ui.js?v=refresh-icons-v3';

export function adminEditorView(...content) {
  const browse = el('div', {class: 'admin-browse-view'}, content);
  const editor = el('div', {class: 'admin-edit-screen', hidden: ''});
  const node = el('div', {class: 'admin-editor-view'}, browse, editor);
  let previousFocus;
  const notify = editing => node.dispatchEvent(new CustomEvent('admin-edit-state', {
    bubbles: true, detail: {editing},
  }));
  const close = () => {
    if (!node.hasAttribute('data-editing')) return;
    node.removeAttribute('data-editing');
    editor.hidden = true;
    editor.replaceChildren();
    browse.hidden = false;
    notify(false);
    const target = previousFocus?.isConnected && !previousFocus.closest('[hidden]') ? previousFocus :
      browse.querySelector('summary, button:not(:disabled), input:not(:disabled), [tabindex]');
    target?.focus();
  };
  node.addEventListener('admin-edit-cancel', () => {
    editor.querySelector('button[data-edit-cancel]')?.click();
  });
  return {
    node,
    close,
    open(form) {
      previousFocus = document.activeElement;
      browse.hidden = true;
      editor.hidden = false;
      editor.replaceChildren(form);
      node.setAttribute('data-editing', '');
      notify(true);
      editor.querySelector('input:not(:disabled), textarea:not(:disabled), select:not(:disabled), button:not(:disabled)')?.focus();
    },
  };
}
