import {el} from './ui.js?v=merge-resolved-v1';

export function visibilitySelect(isVisible = true) {
  const control = el('select', {}, el('option', {value: 'show'}, 'SHOW'), el('option', {value: 'hide'}, 'HIDE'));
  control.value = isVisible === false ? 'hide' : 'show';
  return control;
}
