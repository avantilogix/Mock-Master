import {api} from './services.js';
import {adminEditorView} from './admin-editor.js';
import {pdfReader} from './ebooks.js?v=pdf-pinch-pan-v1';
import {folderAncestors, materialFolderBrowser} from './course.js?v=compact-free-material-v1';
import {downloadMessage, saveDownload} from './saved-content.js?v=merge-resolved-v1';
import {backLink, bindForm, button, confirmDelete, el, expandableSummary, field, heading, icon, iconAction, idPart, link, loadInto, panel, rule, run, say, status, textValue} from './ui.js?v=merge-resolved-v1';

async function download(ctx, item) {
  return saveDownload(ctx, {type: 'free-material', id: item.id, title: item.title, pages: item.pages,
    updatedAt: item.updatedAt, pagePath: `/free-materials/${idPart(item.id)}/pages`,
    deviceDownloadPath: `/free-materials/${idPart(item.id)}/download`});
}

function downloadButton(ctx, item, feedback) {
  const control = button('Download', 'secondary');
  control.addEventListener('click', () => run(control, feedback, async () => {
    say(feedback, downloadMessage(await download(ctx, item)));
  }, 'Saving to this device…'));
  return control;
}

const folderHash = id => id ? `#free-materials?${new URLSearchParams({folder: id})}` : '#free-materials';

export function showFreeMaterials(main, ctx, action) {
  main.append(...heading('Free study material', 'Explore free PDFs and read them without purchasing a course.'));
  if (!ctx.user) {
    main.append(action.signInLink());
    return;
  }
  const content = el('div', {class: 'free-material-browser'});
  let activeFolder = action.query?.get('folder') || '';
  let loading = false;
  main.append(content);
  const refresh = () => {
    if (loading || !ctx.current()) return;
    loadInto(content, ctx, async () => {
      loading = true;
      try {
        const {folders, items} = await api('/free-materials/workspace', {ctx, auth: true});
        content.replaceChildren(materialFolderBrowser(folders, items, group =>
          el('div', {class: 'grid free-material-grid'}, group.map(item => {
            const feedback = status();
            const viewPdf = iconAction(link('', `#free-material/${idPart(item.id)}`,
              'button secondary icon-button free-material-view-action'), 'eye', 'View PDF');
            return el('article', {class: 'panel card free-material-card'}, el('div', {class: 'card-body'},
              icon('file', 'line-icon'), viewPdf,
              expandableSummary(ctx, item.title, el('h2', {}, item.title)),
              el('p', {class: 'muted free-material-pages'}, `${item.pages} pages`),
              el('div', {class: 'actions'},
                item.downloadsEnabled ? downloadButton(ctx, item, feedback) : null),
              feedback));
          })), {
            rootLabel: 'Free Study Material', breadcrumbPrefix: [link('Home', '#home', 'course-folder-crumb')],
            hideBreadcrumbs: true, groupBySubject: false, restore: {folder: activeFolder},
            onNavigate: (folderId, path) => {
              activeFolder = folderId;
              ctx.replaceHash(folderHash(folderId));
              const back = main.querySelector('.page-back');
              back?.setAttribute('href', folderId ? folderHash(path.at(-2)?.id) : '#home');
            },
          }));
      } finally {
        loading = false;
      }
    });
  };
  refresh();
  window.addEventListener('focus', refresh, {signal: ctx.signal});
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh();
  }, {signal: ctx.signal});
}

export function showFreeMaterial(main, ctx, id) {
  const content = el('div');
  const back = backLink('Back to Free study material', '#free-materials');
  main.append(back, content);
  loadInto(content, ctx, async () => {
    const item = await api(`/free-materials/${idPart(id)}`, {ctx, auth: true});
    back.setAttribute('href', folderHash(item.folderId));
    const feedback = status();
    content.replaceChildren(...heading(item.title),
      ...(item.downloadsEnabled ? [downloadButton(ctx, item, feedback)] : []), feedback);
    pdfReader(content, ctx, {title: item.title, pages: item.pages,
      pagePath: `/free-materials/${idPart(id)}/pages`});
  });
}

export function freeMaterialsAdmin(ctx) {
  const list = el('div', {class: 'manage-list'});
  const feedback = status();
  const editView = adminEditorView(list);
  const content = el('div', {}, editView.node, feedback);
  let folders = [];
  let activeFolder = '';
  let uploadFolder;
  const destinations = (selected, excluded = null) => {
    const options = [el('option', {value: ''}, 'Free Study Material (root)')];
    for (const folder of [...folders].sort((a, b) =>
      folderAncestors(folders, a.id).map(item => item.name).join(' / ')
        .localeCompare(folderAncestors(folders, b.id).map(item => item.name).join(' / ')))) {
      const path = folderAncestors(folders, folder.id);
      if (path.some(item => item.id === excluded)) continue;
      options.push(el('option', {value: folder.id}, path.map(item => item.name).join(' / ')));
    }
    const control = el('select', {}, options);
    control.value = selected || '';
    return control;
  };
  const pdfInput = required => rule(el('input', {type: 'file', accept: '.pdf,application/pdf', ...(required ? {required: ''} : {})}),
    (_, control) => {
      const file = control.files[0];
      return file && (!/\.pdf$/i.test(file.name) || file.size < 1 || file.size > 12 * 1024 * 1024) ?
        'Choose a PDF up to 12 MB.' : '';
    });
  const editor = (item = null) => {
    const title = el('input', {required: '', maxlength: '120', value: item?.title || ''});
    const pdf = pdfInput(!item);
    const downloads = el('input', {type: 'checkbox', role: 'switch'});
    downloads.checked = Boolean(item?.downloadsEnabled);
    const permission = el('span', {class: 'badge'}, downloads.checked ? 'Yes' : 'No');
    downloads.addEventListener('change', () => { permission.textContent = downloads.checked ? 'Yes' : 'No'; });
    const folder = destinations(item ? item.folderId : activeFolder);
    if (!item) uploadFolder = folder;
    const save = button(item ? 'Save Changes' : 'Publish Material', null, 'submit');
    const result = status();
    const actions = el('div', {class: 'actions'}, save);
    const form = el('form', {class: 'manage-editor'}, field('Title', title), field('Folder', folder),
      field(item ? 'Replace PDF (optional)' : 'Choose File', pdf),
      el('label', {class: 'choice'}, downloads, 'Allow PDF download', permission), actions, result);
    bindForm(form, save, result, async () => {
      const name = textValue(title, 'Title');
      const path = `/admin/free-materials${item ? `/${idPart(item.id)}` : ''}`;
      const file = pdf.files[0];
      const method = item ? 'PUT' : 'POST';
      if (file) {
        const query = new URLSearchParams({title: name, downloadsEnabled: String(downloads.checked), folderId: folder.value});
        await api(`${path}?${query}`, {ctx, auth: true, method, binary: file});
      } else {
        await api(path, {ctx, auth: true, method,
          json: {title: name, downloadsEnabled: downloads.checked, folderId: folder.value || null}});
      }
      form.reset();
      permission.textContent = downloads.checked ? 'Yes' : 'No';
      say(feedback, item ? 'Material updated.' : 'Material published.');
      await reload();
      if (item) editView.close();
    }, 'Saving material…');
    if (item) {
      const cancel = button('Cancel', 'secondary');
      cancel.setAttribute('data-edit-cancel', '');
      cancel.addEventListener('click', () => editView.close());
      form.prepend(el('h3', {}, 'Edit Free Study Material'));
      actions.append(cancel);
    }
    return form;
  };
  const reload = async () => {
    const workspace = await api('/free-materials/workspace', {ctx, auth: true});
    folders = workspace.folders;
    const name = el('input', {required: '', maxlength: '120'});
    const parent = destinations(activeFolder);
    const create = button('Create Folder', null, 'submit');
    const createStatus = status();
    const selectedActions = el('div', {class: 'free-material-folder-actions'});
    const createForm = el('form', {class: 'folder-create-form free-material-folder-form'},
      field('New Folder Name', name), field('Create Inside', parent),
      el('div', {class: 'free-material-folder-toolbar'}, create, selectedActions), createStatus);
    bindForm(createForm, create, createStatus, async () => {
      await api('/admin/free-materials/folders', {ctx, auth: true, method: 'POST',
        json: {kind: 'content', name: textValue(name, 'Folder name'), parentId: parent.value || null}});
      await reload();
      say(feedback, 'Folder created.');
    }, 'Creating folder…');
    const browser = materialFolderBrowser(folders, workspace.items, items =>
      el('div', {class: 'manage-list'}, items.map(item => {
        const rowFeedback = status();
        const edit = iconAction(button('', 'secondary'), 'edit', 'Edit');
        const row = el('article', {class: 'manage-item free-material-manage-item'},
          el('h3', {}, item.title), el('p', {class: 'muted'},
            `${item.pages} pages · ${item.downloadsEnabled ? 'Downloads on' : 'View only'}`),
          el('div', {class: 'actions'}, edit, confirmDelete(rowFeedback, async () => {
            await api(`/admin/free-materials/${idPart(item.id)}`, {ctx, auth: true, method: 'DELETE'});
            await reload();
            say(feedback, 'Material deleted.');
          }, {question: 'Delete this free study material?'})), rowFeedback);
        edit.addEventListener('click', () => { say(feedback, ''); editView.open(editor(item)); });
        return row;
      })), {
        rootLabel: 'Free Study Material', breadcrumbPrefix: [link('Admin', '#admin', 'course-folder-crumb')],
        hideBreadcrumbs: true, groupBySubject: false, restore: {folder: activeFolder},
        onNavigate: folderId => {
          activeFolder = folderId;
          parent.value = folderId;
          if (uploadFolder) {
            const options = destinations(folderId);
            uploadFolder.replaceChildren(...options.children);
            uploadFolder.value = folderId;
          }
          selectedActions.replaceChildren();
          const selected = folders.find(folder => folder.id === folderId);
          if (!selected) return;
          const edit = iconAction(button('', 'secondary'), 'edit', 'Edit Folder');
          const result = status();
          selectedActions.append(el('div', {class: 'actions'}, edit,
            confirmDelete(result, async () => {
              const response = await api(`/admin/free-materials/folders/${idPart(selected.id)}`,
                {ctx, auth: true, method: 'DELETE'});
              activeFolder = selected.parentId || '';
              await reload();
              say(feedback, response.warning || 'Folder and its contents deleted.', Boolean(response.warning));
            }, {label: 'Delete Folder', question: `Delete "${selected.name}" and all its subfolders and PDFs?`})), result);
          edit.addEventListener('click', () => {
            say(feedback, '');
            const folderName = el('input', {required: '', maxlength: '120', value: selected.name});
            const destination = destinations(selected.parentId, selected.id);
            const save = button('Save Folder', null, 'submit');
            const cancel = button('Cancel', 'secondary');
            cancel.setAttribute('data-edit-cancel', '');
            cancel.addEventListener('click', () => editView.close());
            const editFeedback = status();
            const form = el('form', {class: 'manage-editor'}, el('h3', {}, 'Edit Folder'), field('Folder Name', folderName),
              field('Parent Folder', destination), el('div', {class: 'actions'}, save, cancel), editFeedback);
            bindForm(form, save, editFeedback, async () => {
              await api(`/admin/free-materials/folders/${idPart(selected.id)}`, {ctx, auth: true, method: 'PATCH',
                json: {name: textValue(folderName, 'Folder name'), parentId: destination.value || null}});
              await reload();
              editView.close();
              say(feedback, 'Folder updated.');
            }, 'Saving folder…');
            editView.open(form);
          });
        },
      });
    list.replaceChildren(panel('Manage Folders', createForm), browser);
  };
  return {list: content, add: panel('Publish Free Study Material', editor()), reload: () =>
    loadInto(list, ctx, reload)};
}
