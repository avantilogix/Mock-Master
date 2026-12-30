import {api} from './services.js';
import {button, el, iconAction, run, say, status} from './ui.js?v=merge-resolved-v1';

const database = () => new Promise((resolve, reject) => {
  const request = indexedDB.open('mission-selection-saved-content', 1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore('items', {keyPath: 'key'});
    request.result.createObjectStore('files', {keyPath: 'key'});
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
  request.onblocked = () => reject(new Error('Downloads are unavailable. Close other app tabs and retry.'));
});

async function operation(store, mode, action) {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const request = action(tx.objectStore(store));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error || new Error('Downloads are unavailable. Please try again.'));
      tx.onerror = () => {};
    });
  } finally { db.close(); }
}

const keyFor = (uid, type, id) => JSON.stringify([uid, type, id]);
const partKey = (key, page) => JSON.stringify([key, page]);

export async function savedItems(uid) {
  return (await operation('items', 'readonly', store => store.getAll())).filter(item => item.uid === uid);
}

export async function removeSaved(uid, type, id) {
  const key = keyFor(uid, type, id);
  const item = await operation('items', 'readonly', store => store.get(key));
  if (!item) return;
  for (let page = 1; page <= item.parts; page++) {
    await operation('files', 'readwrite', store => store.delete(partKey(key, page)));
  }
  await operation('items', 'readwrite', store => store.delete(key));
}

export async function saveContent(ctx, item, onProgress = () => {}) {
  if (!ctx.user?.uid) throw new Error('Sign in before saving content.');
  if (item.pagePath && (!Number.isSafeInteger(item.pages) || item.pages < 1 || item.pages > 500)) {
    throw new Error('The PDF page count is invalid.');
  }
  const uid = ctx.user.uid;
  const key = keyFor(uid, item.type, item.id);
  const existing = (await savedItems(uid)).find(entry => entry.key === key);
  if (existing) throw new Error('This item is already saved in Downloads.');
  const parts = item.pages || 1;
  const metadata = {...item, uid, key, parts};
  await operation('items', 'readwrite', store => store.add({...metadata, incomplete: true}));
  try {
    // Page images are fetched a few at a time: faster than one by one, but gentle enough for the server.
    const workers = item.pagePath ? Math.min(3, parts) : 1;
    let completed = 0;
    let nextPage = 1;
    let failure = null;
    const worker = async () => {
      while (!failure) {
        const page = nextPage++;
        if (page > parts) return;
        try {
          let blob;
          if (item.pagePath) {
            blob = await api(`${item.pagePath}/${page}`, {ctx, auth: true, image: true});
          } else if (item.downloadPath) {
            blob = await api(item.downloadPath, {ctx, auth: true, blob: true});
          } else {
            const {url} = await api(item.videoLink, {ctx, auth: true});
            const response = await fetch(url, {signal: ctx.signal, credentials: 'omit', redirect: 'error'});
            if (!response.ok) throw new Error(`Video download failed (${response.status}).`);
            blob = await response.blob();
          }
          if (!ctx.current()) throw new DOMException('Request cancelled', 'AbortError');
          await operation('files', 'readwrite', store => store.put({key: partKey(key, page), blob}));
          onProgress(++completed, parts);
        } catch (error) {
          failure ||= error;
        }
      }
    };
    await Promise.all(Array.from({length: workers}, worker));
    if (failure) throw failure;
    await validateAccess(ctx, metadata);
    await operation('items', 'readwrite', store => store.put(metadata));
  } catch (error) {
    try { await removeSaved(uid, item.type, item.id); }
    catch (cleanupError) {
      throw new Error(`Saving failed: ${error.message}. Cleanup also failed: ${cleanupError.message}`);
    }
    throw error;
  }
}

export async function openSaved(ctx, type, id) {
  const key = keyFor(ctx.user.uid, type, id);
  const item = await operation('items', 'readonly', store => store.get(key));
  if (!item || item.incomplete) throw new Error('Saved item is incomplete or unavailable. Remove it and save it again.');
  await validateAccess(ctx, item);
  return item;
}

async function currentEbook(ctx, id) {
  const books = await api('/ebooks', {ctx});
  const book = books.find(entry => String(entry.id) === id);
  if (!book) throw new Error('This e-book is no longer available.');
  return book;
}

async function validateAccess(ctx, item) {
  const {type, id} = item;
  if (type === 'course-pdf' || type === 'course-video') {
    const course = await api(`/courses/${encodeURIComponent(item.courseId)}`, {ctx, auth: true});
    if (!course.downloadsEnabled) throw new Error('Downloads are no longer enabled for this course.');
    const entries = type === 'course-pdf' ? course.books : course.videos;
    const entry = entries?.find(entry => String(entry.id) === id);
    if (!entry || (type === 'course-pdf' && entry.pages !== item.parts)) {
      throw new Error('This item is no longer available or has changed.');
    }
  } else if (type === 'ebook') {
    const book = await currentEbook(ctx, id);
    if (book.pages !== item.parts) {
      throw new Error('This e-book has been updated. Download it again to refresh your saved copy.');
    }
    await api(`/ebooks/${encodeURIComponent(id)}/pages/1`, {ctx, auth: true, image: true});
  } else if (type === 'affairs-pdf' || type === 'affairs-video') {
    const resource = await api(`/resources/${encodeURIComponent(id)}`, {ctx, auth: true});
    const media = resource.media?.[type === 'affairs-pdf' ? 'pdf' : 'video'];
    if (!resource.downloadsEnabled || !media || (type === 'affairs-pdf' && media.pages !== item.parts)) {
      throw new Error('This resource is no longer available for download.');
    }
  } else if (type === 'free-material') {
    const material = await api(`/free-materials/${encodeURIComponent(id)}`, {ctx, auth: true});
    if (!material.downloadsEnabled) throw new Error('Downloads are no longer enabled for this PDF.');
    if (material.pages !== item.parts || material.updatedAt !== item.updatedAt) {
      throw new Error('This PDF has changed. Remove the saved copy and save it again.');
    }
  } else if (type === 'test-pdf' || type === 'test-result-pdf' || type === 'document-pdf') {
    await api(item.validatePath, {ctx, auth: true, blob: true});
  } else throw new Error('This download is unavailable.');
}

export async function savedPart(item, page) {
  const entry = await operation('files', 'readonly', store => store.get(partKey(item.key, page)));
  if (!entry?.blob) throw new Error('This download is incomplete. Remove it and save it again.');
  return entry.blob;
}

export async function downloadQuestionPaper(ctx, test) {
  const path = `/tests/${encodeURIComponent(test.id)}/question-paper.pdf`;
  const item = {type: 'test-pdf', id: `paper-${test.id}`, title: `${test.title} - Question Paper`,
    parts: 1, downloadPath: path, validatePath: path, updatedAt: 'formatted-paper-v1'};
  return saveDownload(ctx, item);
}

export const downloadMessage = saved => saved ?
  'Saved in Downloads → Saved on this device and sent to the device download dialog.' :
  'Already saved in Downloads → Saved on this device and sent to the device download dialog again.';

async function exportToDevice(blob, filename) {
  const extensions = {'application/pdf': 'pdf', 'video/mp4': 'mp4', 'video/webm': 'webm',
    'video/quicktime': 'mov', 'image/png': 'png'};
  const extension = extensions[blob.type] || 'bin';
  const baseName = (filename.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '_').trim() || 'Mission Selection')
    .replace(new RegExp(`\\.${extension}$`, 'i'), '');
  const safeName = `${baseName}.${extension}`;
  const nativeDownloads = window.MissionSelectionDownloads;
  if (nativeDownloads?.begin) {
    nativeDownloads.begin(JSON.stringify({name: safeName, type: blob.type || 'application/octet-stream'}));
    try {
      const chunkSize = 256 * 1024;
      for (let offset = 0; offset < blob.size; offset += chunkSize) {
        const dataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(reader.error || new Error('Could not prepare this file for download.'));
          reader.readAsDataURL(blob.slice(offset, Math.min(offset + chunkSize, blob.size)));
        });
        if (!nativeDownloads.append(dataUrl.split(',', 2)[1] || '')) {
          throw new Error('Could not save this file to your device.');
        }
      }
      nativeDownloads.finish();
    } catch (error) {
      nativeDownloads.abort();
      throw error;
    }
    return;
  }
  const url = URL.createObjectURL(blob);
  const link = el('a', {href: url, download: safeName, hidden: ''});
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

async function exportSavedToDevice(ctx, item, saved, onProgress) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const parts = saved?.parts || 1;
  onProgress?.(parts, parts, 'export');
  const blob = item.deviceDownloadPath ?
    await api(item.type === 'ebook' ? `${item.deviceDownloadPath}?downloadUrl=1` : item.deviceDownloadPath,
      {ctx, auth: true, blob: true, directDownload: item.type === 'ebook'}) :
    saved && await savedPart(saved, 1);
  if (blob instanceof Blob) await exportToDevice(blob, item.title);
}

export async function saveDownload(ctx, item, onProgress, {deviceExport = true} = {}) {
  if (!ctx.user?.uid) throw new Error('Sign in before saving content.');
  if (item.type === 'ebook') {
    const book = await currentEbook(ctx, item.id);
    item = {...item, pages: book.pages, title: book.title || item.title};
  }
  const existing = (await savedItems(ctx.user.uid)).find(saved => saved.type === item.type && saved.id === item.id);
  if (existing) {
    if (existing.incomplete) throw new Error('This download is incomplete. Remove it from Downloads and try again.');
    if ((item.updatedAt && item.updatedAt !== existing.updatedAt) ||
        (item.type === 'ebook' && item.pages !== existing.parts)) {
      await validateAccess(ctx, {...item, parts: item.pages || 1});
      await removeSaved(ctx.user.uid, existing.type, existing.id);
      await saveContent(ctx, item, onProgress);
      const saved = (await savedItems(ctx.user.uid)).find(entry => entry.type === item.type && entry.id === item.id);
      if (deviceExport) await exportSavedToDevice(ctx, item, saved, onProgress);
      return true;
    }
    await validateAccess(ctx, existing);
    for (let page = 1; page <= existing.parts; page++) await savedPart(existing, page);
    if (deviceExport) await exportSavedToDevice(ctx, item, existing, onProgress);
    return false;
  }
  await saveContent(ctx, item, onProgress);
  const saved = (await savedItems(ctx.user.uid)).find(entry => entry.type === item.type && entry.id === item.id);
  if (deviceExport) await exportSavedToDevice(ctx, item, saved, onProgress);
  return true;
}

export function saveResultDownload(ctx, attemptId, title) {
  const path = `/attempts/${encodeURIComponent(attemptId)}/result.pdf`;
  return saveDownload(ctx, {type: 'test-result-pdf', id: `result-${attemptId}`, title: `${title} - Result`,
    downloadPath: path, validatePath: path, updatedAt: 'formatted-result-v1'}, undefined, {deviceExport: false});
}

export const resultDownloadMessage = saved => saved ?
  'Result saved in Downloads. Open Downloads to view it.' :
  'Result is already saved in Downloads.';

export function savePdfDownload(ctx, path, title, updatedAt) {
  return saveDownload(ctx, {type: 'document-pdf', id: path, title, downloadPath: path, validatePath: path, updatedAt});
}

export function saveControl(ctx, item) {
  const control = iconAction(button('', 'secondary icon-button'), 'download', 'Save to Downloads');
  const feedback = status();
  control.addEventListener('click', () => run(control, feedback, async () => {
    const saved = await saveDownload(ctx, item, (page, total, stage) => say(feedback,
      stage === 'export' ? 'Preparing the file for your device…' :
        item.pages ? `Saved ${page} of ${total} pages…` : 'Saving video…'));
    say(feedback, downloadMessage(saved));
  }, 'Saving to this device…'));
  return el('div', {class: 'saved-content-action download-icon-action'}, control, feedback);
}
