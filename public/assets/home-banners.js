import {api} from './services.js';
import {bindForm, button, el, field, loadInto, panel, rule, run, say, status} from './ui.js?v=download-icon-controls-v1';

export function homeBannersAdmin(ctx) {
  const file = rule(el('input', {type: 'file', required: '', accept: '.jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp'}),
    (_, control) => {
      const selected = control.files[0];
      return selected && (!/\.(jpe?g|png|webp)$/i.test(selected.name) || selected.size > 6 * 1024 * 1024) ?
        'Choose a JPEG, PNG, or WebP image up to 6 MB.' : '';
    });
  const upload = button('Upload Banner', null, 'submit');
  const feedback = status();
  const list = el('div', {class: 'home-banner-admin-list'});
  const count = el('p', {class: 'muted'});
  const form = el('form', {class: 'home-banner-upload'},
    field('Banner Image', file, 'Exactly 1600 × 900 pixels (16:9). JPEG, PNG, or WebP, up to 6 MB. Uploads appear on Home immediately.'),
    upload, feedback);
  let busy = false;
  const render = images => {
    count.textContent = `${images.length} banner${images.length === 1 ? '' : 's'} on Home`;
    list.replaceChildren(...images.map((image, index) => {
      const remove = button('Remove', 'secondary');
      remove.setAttribute('aria-label', `Remove banner ${image.title}`);
      const rowFeedback = status();
      const row = el('article', {class: 'home-banner-admin-card'},
        el('img', {src: image.url, alt: image.title, width: 1600, height: 900, loading: 'lazy'}),
        el('div', {class: 'home-banner-admin-details'}, el('strong', {}, `${index + 1}. ${image.title}`),
          el('small', {class: 'muted'}, '1600 × 900 px'), remove), rowFeedback);
      remove.addEventListener('click', () => run(remove, rowFeedback, async () => {
        if (busy) throw new Error('Wait for the current banner update to finish.');
        busy = true;
        try {
          await api(`/admin/home-banners/${encodeURIComponent(image.id)}`, {ctx, auth: true, method: 'DELETE'});
          render((await api('/home-banners', {ctx})).images);
          say(feedback, 'Banner removed from Home.');
        } finally { busy = false; }
      }, 'Removing banner...'));
      return row;
    }));
    if (!images.length) list.append(el('p', {class: 'empty'}, 'No banners yet. Upload an image to show it on Home.'));
  };
  bindForm(form, upload, feedback, async () => {
    if (busy) throw new Error('Wait for the current banner update to finish.');
    busy = true;
    file.disabled = true;
    try {
      const image = file.files[0];
      const title = image.name.replace(/\.[^.]+$/, '').slice(0, 120);
      await api(`/admin/home-banners?title=${encodeURIComponent(title)}`, {ctx, auth: true, method: 'POST', binary: image});
      file.value = '';
      render((await api('/home-banners', {ctx})).images);
      say(feedback, 'Banner uploaded. It is now visible on Home.');
    } finally { busy = false; file.disabled = false; }
  }, 'Uploading banner...');
  const node = panel('Home Banners',
    el('p', {class: 'muted'}, 'Manage the images in the Home carousel. Removing a banner does not change any course.'),
    form, count, list);
  const reload = () => loadInto(list, ctx, async () => render((await api('/home-banners', {ctx})).images));
  return {node, reload};
}
