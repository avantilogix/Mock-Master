import {api} from './services.js';
import {payWithRazorpay} from './razorpay.js';
import {coverGallery} from './publishing-media.js';
import {downloadMessage, downloadQuestionPaper, savePdfDownload} from './saved-content.js?v=merge-resolved-v1';
import {bindForm, button, createPaymentDialog, el, entries, expandableSummary, field, firstAttemptScore, formatDate, heading, icon, iconAction, idPart, link, loadInto, panel, rule, run, say, status, textValue} from './ui.js?v=merge-resolved-v1';

export const upiReference = control => rule(control, value =>
  /^[A-Za-z0-9][A-Za-z0-9 _/.-]{2,79}$/.test(value) ? '' :
    'Enter a valid UPI transaction reference (3–80 letters, numbers, spaces, or . _ / -).');

const inr = new Intl.NumberFormat('en-IN', {style: 'currency', currency: 'INR'});
export const priceText = paise => inr.format(paise / 100);
export const owns = (me, id) => me?.purchases?.some(purchase => String(purchase) === String(id));

const adminOpenedCourses = new Set();

function expiryLabel(course) {
  if (!course.expiresOn) return null;
  return el('p', {class: 'course-expiry'},
    'Expires on ',
    el('time', {datetime: course.expiresOn}, formatDate(course.expiresOn, false)), ' (IST)');
}

const shortcut = (glyph, title, description, href, tone = '') => el('a',
  {class: `shortcut ${tone}`, href},
  el('span', {class: 'shortcut-icon'}, icon(glyph, 'line-icon')),
  el('strong', {}, title), el('small', {}, description));

const recentCourseKey = uid => `mission-selection-recent-course:${uid}`;
const recentCoursesKey = uid => `mission-selection-recent-courses:${uid}`;
const recentDismissedKey = uid => `mission-selection-recent-courses-dismissed:${uid}`;

function recentCourses(uid, viewedId) {
  try {
    const saved = localStorage.getItem(recentCoursesKey(uid));
    const legacy = saved === null ? localStorage.getItem(recentCourseKey(uid)) : null;
    let ids = saved === null ? (legacy ? [legacy] : []) : JSON.parse(saved);
    if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string')) {
      throw new TypeError('Invalid recently viewed courses');
    }
    if (viewedId !== undefined) {
      ids = [viewedId, ...ids.filter(id => id !== viewedId)];
      localStorage.setItem(recentCoursesKey(uid), JSON.stringify(ids));
      localStorage.removeItem(recentDismissedKey(uid));
    } else if (localStorage.getItem(recentDismissedKey(uid)) === '1') {
      return [];
    }
    return ids;
  } catch (error) {
    if (!(error instanceof DOMException || error instanceof SyntaxError || error instanceof TypeError)) throw error;
    console.warn('Recently viewed courses are unavailable on this device:', error);
    return [];
  }
}

function courseCover(course, className = '') {
  return coverGallery({...course, images: (course.images || []).slice(0, 1)}, className) ||
    el('div', {class: `catalog-course-placeholder ${className}`}, icon('courses', 'line-icon'));
}

function courseSlider(courses, slides, {label, dotName, className}) {
  const track = el('div', {class: 'home-course-track', tabindex: '0', role: 'region', 'aria-label': label}, slides);
  const dots = courses.map((course, index) => {
    const dot = button('', 'home-slider-dot');
    dot.setAttribute('aria-label', `Show ${dotName} ${index + 1} of ${courses.length}: ${course.title}`);
    dot.addEventListener('click', () => go(index));
    return dot;
  });
  const dotList = el('div', {class: 'home-slider-dots', 'aria-label': `Choose a ${dotName}`}, dots);
  let position = 0;
  const update = index => {
    position = Math.max(0, Math.min(courses.length - 1, index));
    dots.forEach((dot, i) => dot.setAttribute('aria-current', String(i === position)));
    const dotBounds = dots[position].getBoundingClientRect();
    const listBounds = dotList.getBoundingClientRect();
    if (dotBounds.left < listBounds.left) dotList.scrollLeft -= listBounds.left - dotBounds.left;
    else if (dotBounds.right > listBounds.right) dotList.scrollLeft += dotBounds.right - listBounds.right;
  };
  const go = index => {
    update(index);
    track.scrollTo({left: track.clientWidth * position, behavior: 'auto'});
  };
  track.addEventListener('scroll', () => {
    if (track.clientWidth) update(Math.round(track.scrollLeft / track.clientWidth));
  }, {passive: true});
  track.addEventListener('keydown', event => {
    if (event.target !== track || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    go(position + (event.key === 'ArrowRight' ? 1 : -1));
  });
  update(0);
  return el('div', {class: `home-slider-frame ${className}${courses.length > 1 ? ' has-dots' : ''}`},
    track, courses.length > 1 ? dotList : null);
}

function courseDiscovery(rows, me, uid, banners) {
  rows = rows.filter(course => !course.expired);
  const sections = [];
  const available = new Map(rows.filter(course => !owns(me, course.id)).map(course => [String(course.id), course]));
  const recent = (uid && me ? recentCourses(uid) : []).map(id => available.get(id)).filter(Boolean);
  if (recent.length) {
    const dismiss = iconAction(button('', 'secondary home-recent-dismiss'), 'close', 'Dismiss recently viewed courses');
    const feedback = status();
    const slides = recent.map(course => el('div', {class: 'home-recent-card'},
      courseCover(course, 'home-recent-cover'),
      el('div', {class: 'home-recent-copy'}, el('h3', {}, course.title),
        el('strong', {class: 'home-recent-price'}, priceText(course.price)),
        link('Buy Now', `#course/${idPart(course.id)}`, 'button secondary'))));
    const section = el('section', {class: 'home-recent-course', 'aria-labelledby': 'home-recent-title'},
      el('div', {class: 'home-recent-header'},
        el('div', {class: 'home-recent-heading'}, el('h2', {id: 'home-recent-title'}, 'You are almost there'),
          el('p', {}, 'Continue exploring courses you recently viewed.')), dismiss),
      courseSlider(recent, slides, {label: 'Recently viewed courses', dotName: 'recently viewed course',
        className: 'home-recent-slider'}), feedback);
    dismiss.addEventListener('click', () => {
      try {
        localStorage.setItem(recentDismissedKey(uid), '1');
      } catch (error) {
        if (!(error instanceof DOMException)) throw error;
        console.warn('Could not dismiss recently viewed courses:', error);
        say(feedback, 'Could not hide this section. Please try again.', true);
        return;
      }
      const next = section.nextElementSibling?.querySelector('.home-course-track');
      section.remove();
      next?.focus({preventScroll: true});
    });
    sections.push(section);
  }
  if (!banners.length) return sections;
  const slides = banners.map(image => el('div', {class: 'home-course-slide home-banner-slide',
    role: 'group', 'aria-label': image.title},
  el('img', {src: image.url, alt: image.title, width: 1600, height: 900, loading: 'lazy', decoding: 'async', draggable: 'false'})));
  sections.push(el('section', {class: 'home-course-discovery', 'aria-labelledby': 'home-course-discovery-title'},
    el('div', {class: 'section-heading'}, el('h2', {id: 'home-course-discovery-title'}, 'Explore courses')),
    courseSlider(banners, slides, {label: 'Home banners', dotName: 'banner', className: 'home-cover-slider'})));
  return sections;
}

function courseCard(course, index, me, ctx, myCourse = false) {
  const owned = owns(me, course.id);
  const cover = coverGallery(course, myCourse ? 'my-course-cover' : '') || el('div', {class: `card-cover alt-${index % 3}`},
    myCourse ? null : el('span', {}, owned ? 'Your Learning Space' : 'Mock Tests + E-Books'));
  const description = myCourse ? null : expandableSummary(ctx, course.title,
    el('p', {class: 'description'}, course.description));
  const actionLabel = myCourse ? 'View Course' : owned ? 'Open Course' : 'View Details';
  const actionAriaLabel = myCourse ? `View course: ${course.title}` :
    owned ? `Open course: ${course.title}` : `View course: ${course.title}`;
  const footer = el('div', {class: `card-footer${myCourse ? ' my-course-footer' : ''}`},
    owned ? myCourse ? null : el('span', {class: 'muted'}, 'Continue Learning') :
      el('p', {class: 'price'}, priceText(course.price)),
    el('a', {class: `button${myCourse ? ' my-course-view' : ''}`, href: `#course/${idPart(course.id)}`,
      'aria-label': actionAriaLabel}, actionLabel));
  const body = el('div', {class: `card-body${myCourse ? ' my-course-card-body' : ''}`},
    el('div', {class: 'course-card-meta'},
      owned && !myCourse ? el('span', {class: 'badge'}, 'Purchased') : null,
      owned ? expiryLabel(course) : null),
    el('h3', {}, course.title),
    description, footer);
  const card = el('article', {class: `panel card${myCourse ? ' my-course-card' : ''}`}, cover, body);
  return card;
}

export function showDashboard(main, ctx, me, userDisplayName) {
  const courses = el('div', {class: 'grid'});
  const discovery = el('div', {class: 'home-discovery'});
  const bannerFeedback = status();
  const bannerRetry = button('Try Again', 'secondary');
  const bannerNotice = el('div', {hidden: ''}, bannerFeedback, bannerRetry);
  let discoveryRows = [];
  let bannerImages = [];
  const renderDiscovery = () => {
    if (discoveryRows && ctx.current()) {
      discovery.replaceChildren(...courseDiscovery(discoveryRows, me, ctx.user?.uid, bannerImages));
    }
  };
  const refreshBanners = () => {
    if (!ctx.current() || document.visibilityState !== 'visible') return;
    run(bannerRetry, bannerFeedback, async () => {
      try {
        const {images} = await api('/home-banners', {ctx});
        if (JSON.stringify(images) !== JSON.stringify(bannerImages)) {
          bannerImages = images;
          renderDiscovery();
        }
        bannerNotice.hidden = true;
        say(bannerFeedback, '');
      } catch (error) {
        if (ctx.current() && error.name !== 'AbortError') bannerNotice.hidden = false;
        throw error;
      }
    }, '');
  };
  bannerRetry.addEventListener('click', refreshBanners);
  window.addEventListener('focus', refreshBanners, {signal: ctx.signal});
  document.addEventListener('visibilitychange', refreshBanners, {signal: ctx.signal});
  const displayName = me?.name?.trim() || me?.displayName?.trim() || userDisplayName?.trim();
  main.append(
    el('section', {class: 'home-greeting'}, el('h1', {}, `Hello, ${displayName || 'learner'}`)),
    discovery, bannerNotice,
    el('section', {class: 'section'},
      el('div', {class: 'section-heading'}, el('h2', {}, 'Quick Access')),
      el('div', {class: 'shortcut-grid'},
        shortcut('courses', 'My Courses', 'Continue purchased learning', '#my-courses', 'mint'),
        shortcut('test', 'Test Series', 'Practice exam questions', '#test-series', 'blue'),
        shortcut('courses', 'Book Store', 'Find secure study books', '#book-store', 'orange'),
        shortcut('files', 'Study Materials', 'Explore your course PDFs and videos', '#materials', 'purple'),
        shortcut('files', 'Free Study Material', 'Read free PDFs', '#free-materials', 'purple'),
        shortcut('test', 'Free Test Series', 'Practise free tests', '#free-tests', 'blue'),
        shortcut('news', 'Current Affairs', 'Daily exam updates', '#current-affairs', 'rose'),
        shortcut('history', 'Previous Year Questions', 'Practice earlier questions', '#pyqs', 'mint'),
        shortcut('news', 'Syllabus', 'View topics and learning plan', '#syllabus', 'purple'),
        shortcut('calendar', 'Timetable', 'Plan your study week', '#timetable', 'blue'),
        shortcut('play', 'YouTube Videos', 'Watch focused lessons', '#videos', 'rose'),
        shortcut('chat', 'Course Groups', 'Discuss with fellow learners', '#groups', 'blue'))),
    el('section', {class: 'section home-course-section'},
      el('div', {class: 'section-heading'}, el('h2', {}, me?.admin ? 'Available Courses' :
        me?.purchases?.length ? 'Continue Learning' : 'Popular Courses')),
      courses));
  loadInto(courses, ctx, async () => {
    const rows = (await api('/courses', {ctx})).filter(course => !course.expired);
    if (!ctx.current()) return;
    discoveryRows = rows;
    renderDiscovery();
    const selected = me?.admin ? rows : me?.purchases?.length ? rows.filter(course => owns(me, course.id)) : rows.slice(0, 3);
    courses.replaceChildren(...(selected.length ? selected.map(courseCardWithProfile(me, ctx)) :
      [el('p', {class: 'empty'}, me ? 'No purchased missions yet. Explore the catalog to begin.' : 'Explore available missions and sign in when you are ready.')]));
  });
  refreshBanners();
}

const courseCardWithProfile = (me, ctx, myCourse = false) => (course, index) => courseCard(course, index, me, ctx, myCourse);

export function showMyCourses(main, ctx, me, action) {
  const coursesTab = link('Courses', '#my-courses', 'my-course-tab');
  coursesTab.setAttribute('aria-current', 'page');
  const testsTab = link('Test Series', '#test-series', 'my-course-tab');
  main.append(el('h1', {class: 'sr-only'}, 'My courses'),
    el('nav', {class: 'my-course-tabs', 'aria-label': 'Course categories'}, coursesTab, testsTab));
  if (!ctx.user) {
    main.append(panel('Your Learning Library', el('p', {}, 'Sign in to restore courses purchased with your mobile number.'),
      action.signInLink()));
    return;
  }
  const list = el('div', {class: 'grid my-course-list'});
  main.append(list);
  loadInto(list, ctx, async () => {
    const rows = await api('/my-courses', {ctx, auth: true});
    const purchased = rows.filter(course => !course.expired && owns(me, course.id));
    list.replaceChildren(...(purchased.length ? purchased.map(courseCardWithProfile(me, ctx, true)) :
      [el('div', {class: 'empty-library'}, el('h2', {}, 'Your First Mission Is Waiting'),
        el('p', {class: 'muted'}, 'Purchase a course and it will appear here automatically.'),
        link('Explore Missions', '#catalog', 'button'))]));
  });
}

function chapterGroups(books, videos) {
  const subjects = new Map();
  const add = (item, key) => {
    if (!subjects.has(item.subject)) subjects.set(item.subject, new Map());
    const chapters = subjects.get(item.subject);
    const chapter = item.chapter ?? 'Chapter 1';
    if (!chapters.has(chapter)) chapters.set(chapter, {books: [], videos: []});
    chapters.get(chapter)[key].push(item);
  };
  books.forEach(book => add(book, 'books'));
  videos.forEach(video => add(video, 'videos'));
  return subjects;
}

function materialFolderEntry(name, fileCount, onClick, kind = 'folder', itemName = 'file') {
  const entry = button('', 'course-folder-entry material-folder-entry');
  const count = `${fileCount} ${itemName}${fileCount === 1 ? '' : 's'}`;
  entry.setAttribute('aria-label', `Open ${kind} ${name}, ${count}`);
  entry.append(
    el('div', {class: 'course-folder-thumbnail course-folder-art'},
      icon(kind === 'test' ? 'test' : 'files', 'line-icon')),
    el('span', {class: 'course-folder-entry-copy'},
      el('strong', {}, name), el('small', {}, count)),
    el('span', {class: 'course-folder-arrow', 'aria-hidden': 'true'}, '›'));
  entry.addEventListener('click', onClick);
  return entry;
}

function materialFileEntry(name, kind, href) {
  const entry = link('', href, 'course-folder-entry material-folder-entry course-material-file');
  entry.setAttribute('aria-label', `Open ${kind} ${name}`);
  entry.append(
    el('div', {class: 'course-folder-thumbnail course-folder-art'}, icon(kind === 'PDF' ? 'file' : 'play', 'line-icon')),
    el('span', {class: 'course-folder-entry-copy'},
      el('strong', {}, name), el('small', {}, kind)),
    el('span', {class: 'course-folder-arrow', 'aria-hidden': 'true'}, '›'));
  return entry;
}

function folderBackButton(onClick) {
  const back = button('', 'button secondary icon-action course-folder-back');
  back.setAttribute('aria-label', 'Back');
  back.title = 'Back';
  back.append(icon('back', 'line-icon'));
  back.addEventListener('click', onClick);
  return back;
}

function chapterFolders(subjects, courseId, navigation = {}) {
  if (!subjects.size) return el('p', {class: 'empty'}, 'No study books or videos have been added to this course yet.');
  const sortNames = ([a], [b]) => a.localeCompare(b, undefined, {numeric: true});
  const browser = el('div', {class: 'course-folder-browser course-chapter-browser'});
  const fileEntries = (material, subject, chapter) => {
    const parentPath = navigation.parentPage === 'course' ? `#course/${idPart(courseId)}` : '#materials';
    const parent = `${parentPath}?${new URLSearchParams({...(navigation.parentPage === 'course' ? {} : {course: String(courseId)}),
      ...(navigation.folderId ? {folder: navigation.folderId} : {}), subject, ...(chapter ? {chapter} : {})})}`;
    const fileHref = (type, id) => `#${type}/${idPart(courseId)}/${idPart(id)}?${new URLSearchParams({parent})}`;
    return [
    ...material.books.map(book => navigation.removeBreadcrumbs ?
      materialFileEntry(book.title, 'PDF', fileHref('book', book.id)) :
      el('div', {class: 'chapter-book'}, coverGallery(book, 'book-gallery'),
        link(`PDF · ${book.title}`, `#book/${idPart(courseId)}/${idPart(book.id)}`, 'chapter-link'))),
    ...material.videos.map(video => navigation.removeBreadcrumbs ?
      materialFileEntry(video.title, 'Video', fileHref('video', video.id)) :
      link(`Video · ${video.title}`, `#video/${idPart(courseId)}/${idPart(video.id)}`, 'chapter-link video-link')),
    ];
  };

  function show(subject = '', chapter = '', focusHeading = false) {
    let breadcrumbs = null;
    if (!navigation.removeBreadcrumbs) {
      breadcrumbs = el('nav', {class: 'course-folder-breadcrumbs', 'aria-label': 'Study material path'});
      const rootCrumb = button('All subjects', 'course-folder-crumb');
      rootCrumb.setAttribute('aria-current', subject ? 'false' : 'page');
      rootCrumb.disabled = !subject;
      rootCrumb.addEventListener('click', () => show('', '', true));
      breadcrumbs.append(rootCrumb);

      if (subject) {
        const subjectCrumb = button(subject, 'course-folder-crumb');
        subjectCrumb.setAttribute('aria-current', chapter ? 'false' : 'page');
        subjectCrumb.disabled = !chapter;
        subjectCrumb.addEventListener('click', () => show(subject, '', true));
        breadcrumbs.append(el('span', {class: 'course-folder-chevron', 'aria-hidden': 'true'}, '›'),
          subjectCrumb);
      }
      if (chapter) {
        const chapterCrumb = button(chapter, 'course-folder-crumb');
        chapterCrumb.setAttribute('aria-current', 'page');
        chapterCrumb.disabled = true;
        breadcrumbs.append(el('span', {class: 'course-folder-chevron', 'aria-hidden': 'true'}, '›'),
          chapterCrumb);
      }
    }

    const title = navigation.removeBreadcrumbs ? null :
      el('h3', {class: 'course-folder-heading', tabindex: '-1'}, chapter || subject || 'Subjects');
    const backButton = navigation.removeBreadcrumbs && (subject || chapter || navigation.onBack) ?
      folderBackButton(() => {
        if (chapter) show(subject, '', true);
        else if (subject) show('', '', true);
        else navigation.onBack();
      }) : null;
    let section;
    if (!subject) {
      const entries = el('div', {class: 'course-folder-entries'});
      for (const [name, chapters] of [...subjects].sort(sortNames)) {
        const direct = chapters.get('');
        const fileCount = chapters.size - Number(Boolean(direct)) +
          (direct ? direct.books.length + direct.videos.length : 0);
        entries.append(materialFolderEntry(name, fileCount,
          () => show(name, '', true), 'subject'));
      }
      section = navigation.removeBreadcrumbs ? entries :
        el('section', {class: 'course-folder-section'}, entries);
    } else {
      const chapters = subjects.get(subject);
      if (!chapter) {
        const entries = el('div', {class: 'course-folder-entries'});
        for (const [name, material] of [...chapters].sort(sortNames)) {
          if (!name) continue;
          const itemCount = material.books.length + material.videos.length;
          entries.append(materialFolderEntry(name, itemCount,
            () => show(subject, name, true), 'chapter'));
        }
        const direct = chapters.get('');
        if (direct) entries.append(...fileEntries(direct, subject, ''));
        section = navigation.removeBreadcrumbs ? entries :
          el('section', {class: 'course-folder-section'},
            el('h4', {}, direct ? (chapters.size > 1 ? 'Chapters and study materials' : 'Study materials') : 'Chapters'), entries);
      } else {
        const material = chapters.get(chapter);
        if (navigation.removeBreadcrumbs) {
          const files = fileEntries(material, subject, chapter);
          section = files.length ? el('div', {class: 'course-folder-entries'}, files) :
            el('p', {class: 'course-folder-empty'}, 'No study materials in this folder.');
        } else {
          const links = fileEntries(material, subject, chapter);
          section = el('section', {class: 'course-folder-section'},
            el('h4', {}, 'Study materials'),
            links.length ? el('div', {class: 'chapter-list'}, links) :
              el('p', {class: 'course-folder-empty'}, 'No study materials in this chapter yet.'));
        }
      }
    }

    const header = navigation.removeBreadcrumbs ? null :
      el('div', {class: 'course-folder-header'}, breadcrumbs, title);
    browser.replaceChildren(...(header ? [header] : []), ...(backButton ? [backButton] : []), section);
    navigation.onNavigate?.(Boolean(subject || chapter));
    if (focusHeading) {
      (browser.querySelector('.course-folder-heading') || browser.querySelector('.course-folder-entry'))?.focus();
    }
  }

  const subject = subjects.has(navigation.restore?.subject) ? navigation.restore.subject : '';
  const chapter = subject && subjects.get(subject).has(navigation.restore?.chapter) ? navigation.restore.chapter : '';
  show(subject, chapter);
  return browser;
}

function folderTree(folders, items, renderItems) {
  if (!folders?.length) return renderItems(items);
  const folderIds = new Set(folders.map(folder => folder.id));
  const children = new Map();
  for (const folder of folders) {
    const parentId = folderIds.has(folder.parentId) ? folder.parentId : '';
    if (!children.has(parentId)) children.set(parentId, []);
    children.get(parentId).push(folder);
  }
  const itemGroups = new Map();
  for (const item of items) {
    const folderId = folderIds.has(item.folderId) ? item.folderId : '';
    if (!itemGroups.has(folderId)) itemGroups.set(folderId, []);
    itemGroups.get(folderId).push(item);
  }
  const renderGroup = group => group?.length ? renderItems(group) : null;
  const renderChildren = parentId => (children.get(parentId) || [])
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(folder => el('details', {class: 'course-content-folder'},
      el('summary', {}, el('strong', {}, folder.name)),
      renderGroup(itemGroups.get(folder.id)),
      ...renderChildren(folder.id)));
  return el('div', {class: 'course-folder-tree'},
    renderGroup(itemGroups.get('')),
    ...renderChildren(''));
}

export function folderAncestors(folders, folderId) {
  const byId = new Map(folders.map(folder => [folder.id, folder]));
  const path = [];
  const seen = new Set();
  let folder = byId.get(folderId);
  while (folder && !seen.has(folder.id)) {
    seen.add(folder.id);
    path.unshift(folder);
    folder = byId.get(folder.parentId);
  }
  return path;
}

export function materialFolderBrowser(folders, items, renderItems, {
  removeBreadcrumbs = false, restore, parentPage, rootLabel = 'All folders',
  breadcrumbPrefix = [], groupBySubject = true, onNavigate,
} = {}) {
  if (!folders?.length && !breadcrumbPrefix.length) return renderItems(items, {removeBreadcrumbs, restore, parentPage});
  let initialRestore = restore;

  const foldersById = new Map(folders.map(folder => [folder.id, folder]));
  const children = new Map();
  const itemGroups = new Map();
  for (const folder of folders) {
    const parentId = foldersById.has(folder.parentId) ? folder.parentId : '';
    if (!children.has(parentId)) children.set(parentId, []);
    children.get(parentId).push(folder);
  }
  for (const item of items) {
    const folderId = foldersById.has(item.folderId) ? item.folderId : '';
    if (!itemGroups.has(folderId)) itemGroups.set(folderId, []);
    itemGroups.get(folderId).push(item);
  }
  for (const folderList of children.values()) folderList.sort((a, b) => a.name.localeCompare(b.name));

  const itemsInFolderTree = (folderId, seen = new Set()) => {
    if (seen.has(folderId)) return [];
    seen.add(folderId);
    return [...(itemGroups.get(folderId) || []),
      ...(children.get(folderId) || []).flatMap(folder => itemsInFolderTree(folder.id, seen))];
  };
  const promotedItems = new Map();
  const promotedRootItems = new Set();
  for (const item of groupBySubject ? itemGroups.get('') || [] : []) {
    const folder = (children.get('') || []).find(candidate =>
      itemsInFolderTree(candidate.id).some(nested => nested.subject === item.subject));
    if (!folder) continue;
    if (!promotedItems.has(folder.id)) promotedItems.set(folder.id, []);
    promotedItems.get(folder.id).push(item);
    promotedRootItems.add(item.id);
  }

  const browser = el('div', {class: 'course-folder-browser'});

  function showFolder(folderId, focusHeading = false) {
    const path = folderAncestors(folders, folderId);
    let breadcrumbs = null;
    if (!removeBreadcrumbs) {
      breadcrumbs = el('nav', {class: 'course-folder-breadcrumbs', 'aria-label': 'Folder path'});
      for (const crumb of breadcrumbPrefix) breadcrumbs.append(crumb,
        el('span', {class: 'course-folder-chevron', 'aria-hidden': 'true'}, '›'));
      const rootCrumb = button(rootLabel, 'course-folder-crumb');
      rootCrumb.setAttribute('aria-current', folderId ? 'false' : 'page');
      rootCrumb.disabled = !folderId;
      rootCrumb.addEventListener('click', () => showFolder('', true));
      breadcrumbs.append(rootCrumb);

      for (const folder of path) {
        const crumb = button(folder.name, 'course-folder-crumb');
        const isCurrent = folder.id === folderId;
        crumb.setAttribute('aria-current', isCurrent ? 'page' : 'false');
        crumb.disabled = isCurrent;
        crumb.addEventListener('click', () => showFolder(folder.id, true));
        breadcrumbs.append(el('span', {class: 'course-folder-chevron', 'aria-hidden': 'true'}, '›'),
          crumb);
      }
    }

    const title = removeBreadcrumbs ? null :
      el('h3', {class: 'course-folder-heading', tabindex: '-1'},
        path[path.length - 1]?.name || 'Folders');
    const subfolders = children.get(folderId) || [];
    const contents = folderId ?
      [...(itemGroups.get(folderId) || []), ...(promotedItems.get(folderId) || [])] :
      (itemGroups.get(folderId) || []).filter(item => !promotedRootItems.has(item.id));
    const backButton = removeBreadcrumbs && folderId && !contents.length ?
      folderBackButton(() => showFolder(path.length > 1 ? path[path.length - 2].id : '', true)) : null;
    const sections = [];
    let folderSection = null;

    if (subfolders.length) {
      const entries = el('div', {class: 'course-folder-entries'});
      for (const folder of subfolders) {
        const directItems = itemGroups.get(folder.id) || [];
        const itemCount = groupBySubject ? new Set(directItems.map(item => item.subject)).size : directItems.length;
        entries.append(materialFolderEntry(folder.name, (children.get(folder.id) || []).length + itemCount,
          () => showFolder(folder.id, true)));
      }
      folderSection = removeBreadcrumbs ? entries :
        el('section', {class: 'course-folder-section'},
          folderId ? el('h4', {}, 'Folders inside') : null, entries);
      sections.push(folderSection);
    }

    if (contents.length) {
      const folderNavigation = {
        removeBreadcrumbs,
        parentPage,
        folderId,
        restore: folderId === (initialRestore?.folder || '') ? initialRestore : null,
        onBack: folderId ? () => showFolder(path.length > 1 ? path[path.length - 2].id : '', true) : null,
        onNavigate: inside => { if (folderSection) folderSection.style.display = inside ? 'none' : ''; },
      };
      const renderedItems = renderItems(contents, folderNavigation);
      sections.push(removeBreadcrumbs ? renderedItems :
        el('section', {class: 'course-folder-section'},
          el('h4', {}, folderId ? 'Materials in this folder' : groupBySubject ? 'Materials in course root' : 'PDF files'),
          renderedItems));
    } else if (!subfolders.length) {
      sections.push(el('p', {class: 'course-folder-empty'}, 'No study materials in this folder yet.'));
    }

    const header = removeBreadcrumbs ? null :
      el('div', {class: 'course-folder-header'}, breadcrumbs, title);
    browser.replaceChildren(...(header ? [header] : []), ...(backButton ? [backButton] : []), ...sections);
    onNavigate?.(folderId, path);
    if (focusHeading) {
      (browser.querySelector('.course-folder-heading') || browser.querySelector('.course-folder-entry'))?.focus();
    }
  }

  showFolder(foldersById.has(restore?.folder) ? restore.folder : '');
  initialRestore = null;
  return browser;
}

function testFolderBrowser(ctx, folders, tests, courseId) {
  const folderIds = new Set(folders.map(folder => folder.id));
  const children = new Map();
  const itemGroups = new Map();
  for (const folder of folders) {
    const parentId = folderIds.has(folder.parentId) ? folder.parentId : '';
    if (!children.has(parentId)) children.set(parentId, []);
    children.get(parentId).push(folder);
  }
  for (const test of tests) {
    const folderId = folderIds.has(test.folderId) ? test.folderId : '';
    if (!itemGroups.has(folderId)) itemGroups.set(folderId, []);
    itemGroups.get(folderId).push(test);
  }
  const browser = el('div', {class: 'course-folder-browser test-folder-browser'});

  function testCard(test) {
    const available = test.live && Date.parse(test.expiresAt) <= Date.now();
    const leaderboard = available ?
      link('Leaderboard', `#leaderboard/${idPart(courseId)}/${idPart(test.id)}`,
        'button secondary test-series-action test-series-leaderboard') :
      button('Leaderboard', 'secondary test-series-action test-series-leaderboard');
    if (!available) {
      leaderboard.disabled = true;
      leaderboard.title = test.live ? 'Available after the live test ends' : 'Available for live tests only';
      leaderboard.setAttribute('aria-label', `Leaderboard: ${leaderboard.title}`);
    }
    leaderboard.prepend(icon('leaderboard', 'line-icon'));
    return el('article', {class: 'test-folder-card'},
      el('div', {class: 'test-folder-card-heading'},
        el('span', {class: 'test-folder-card-icon', 'aria-hidden': 'true'}, icon('test', 'line-icon')),
        el('div', {class: 'test-folder-card-copy'},
          el('h3', {tabindex: '-1'}, test.title),
          test.live ? el('span', {class: 'badge live-badge'},
            `Live · ${formatDate(test.startsAt)} IST · ${test.durationMinutes} min`) :
            el('span', {class: 'muted'}, 'Mock test'))),
      el('div', {class: 'test-folder-detail-meta'},
        el('span', {class: 'test-folder-question-count'},
          `${test.questionCount} ${test.questionCount === 1 ? 'question' : 'questions'}`),
        firstAttemptScore(test.firstAttempt)),
      el('div', {class: 'actions test-folder-actions'},
        leaderboard,
        test.questionPaperDownload && test.completedAttempt ? questionPaperButton(ctx, test) : null,
        iconStartTest(courseId, test.id)),
      !available ? el('p', {class: 'test-leaderboard-note'}, leaderboard.title) : null);
  }

  function openTest(test, folderId, path) {
    const back = button('', 'secondary test-folder-detail-back');
    back.prepend(icon('back', 'line-icon'));
    back.setAttribute('aria-label', 'Back to tests');
    back.title = 'Back to tests';
    back.addEventListener('click', () => show(folderId, path, true));
    browser.replaceChildren(back, testCard(test));
    browser.querySelector('.test-folder-card h3')?.focus();
  }

  function show(folderId = '', path = [], focusHeading = false) {
    const subfolders = [...(children.get(folderId) || [])].sort((a, b) => a.name.localeCompare(b.name));
    const items = itemGroups.get(folderId) || [];
    const entries = el('div', {class: 'course-folder-entries'},
      subfolders.map(folder => materialFolderEntry(folder.name,
        (children.get(folder.id) || []).length + (itemGroups.get(folder.id) || []).length,
        () => show(folder.id, [...path, {id: folderId, name: folder.name}], true), 'folder', 'item')),
      items.map(test => materialFolderEntry(test.title, test.questionCount,
        () => openTest(test, folderId, path), 'test', 'question')));
    const back = path.length ? folderBackButton(() => show(path[path.length - 1].id, path.slice(0, -1), true)) : null;
    browser.replaceChildren(
      ...(back ? [back, el('h3', {class: 'course-folder-heading', tabindex: '-1'}, path[path.length - 1].name)] : []),
      ...(subfolders.length || items.length ? [entries] :
        [el('p', {class: 'course-folder-empty'}, 'No tests in this folder yet.')]));
    if (focusHeading) (browser.querySelector('.course-folder-heading') || browser.querySelector('.course-folder-entry'))?.focus();
  }
  show();
  return browser;
}

export function showContentLibrary(main, ctx, me, kind, action) {
  const config = {
    'test-series': { title: 'Test series', icon: 'test', description: 'Choose a purchased mission and start a published mock test.', empty: 'Tests become available after you purchase a mission.', item: 'tests' },
    'book-store': { title: 'Book store', icon: '▤', description: 'Browse missions that include protected digital study books.', empty: 'No digital books are currently listed.', item: 'books' },
    'materials': { title: 'Study materials', icon: '⌑', description: 'Open secure PDF books and chapter videos from your purchased missions.', empty: 'No purchased study materials yet.', item: 'books' },
  }[kind];
  const libraryIcon = () => config.icon === 'test' ? icon('test', 'line-icon') : config.icon;
  main.append(...heading(config.title, config.description));
  const content = el('div', {class: kind === 'test-series' ? 'test-series-course-list' : ''});
  main.append(el('section', {class: 'library-panel'}, content));
  if (kind === 'materials' && !ctx.user) {
    content.replaceChildren(el('div', {class: 'empty-library'}, el('span', {class: 'shortcut-icon'}, config.icon),
      el('h2', {}, 'Sign In to Open Your Library'), action.signInLink('Sign In')));
    return;
  }
  loadInto(content, ctx, async () => {
    const [publicRows, purchasedRows] = await Promise.all([api('/courses', {ctx}),
      ctx.user ? api('/my-courses', {ctx, auth: true}) : []]);
    const rows = [...new Map([...publicRows, ...purchasedRows].map(course => [course.id, course])).values()]
      .filter(course => !course.expired);
    const selected = kind === 'materials' ? rows.filter(course => owns(me, course.id) && !course.expired) : rows;
    if (!selected.length) {
      content.replaceChildren(el('div', {class: 'empty-library'}, el('h2', {}, config.empty),
        link('Explore Missions', '#catalog', 'button secondary')));
      return;
    }
    const folders = await Promise.all(selected.map(async (course, index) => {
      if (kind === 'book-store' || !owns(me, course.id) || course.expired) {
        return el('article', {class: 'library-folder library-preview'},
          el('span', {class: 'folder-icon', 'aria-hidden': 'true'}, libraryIcon()),
          expandableSummary(ctx, course.title, el('h2', {}, course.title),
            el('p', {class: 'muted description'}, course.description)),
          link(owns(me, course.id) ? 'Open Mission' : `View at ${priceText(course.price)}`,
            `#course/${idPart(course.id)}`, 'button secondary'));
      }
      const material = await api(`/courses/${idPart(course.id)}`, {ctx, auth: true});
      if (config.item === 'books') {
        const subjects = chapterGroups(material.books, material.videos || []);
        const chapterCount = [...subjects.values()].reduce((sum, chapters) => sum + chapters.size - Number(chapters.has('')), 0);
        const fileCount = new Set([
          ...material.books.map(item => JSON.stringify(['book', item.title, item.subject, item.chapter, item.folderId])),
          ...(material.videos || []).map(item => JSON.stringify(['video', item.title, item.subject, item.chapter, item.folderId])),
        ]).size;
        const restore = action.query?.get('course') === String(course.id) ? {
          folder: action.query.get('folder'), subject: action.query.get('subject'), chapter: action.query.get('chapter'),
        } : null;
        const courseBrowser = materialFolderBrowser(material.folders?.filter(folder => folder.kind === 'content'),
          [...material.books, ...(material.videos || [])], (folderItems, navigation = {}) =>
            chapterFolders(chapterGroups(
              folderItems.filter(item => material.books.some(book => book.id === item.id)),
              folderItems.filter(item => (material.videos || []).some(video => video.id === item.id))),
            course.id, navigation), {removeBreadcrumbs: true, restore});
        const cover = coverGallery(course, 'catalog-course-cover') ||
          el('div', {class: `catalog-course-cover catalog-course-placeholder alt-${index % 3}`},
            icon('courses', 'line-icon'));
        const card = el('article', {class: 'catalog-course-card materials-course-card', role: 'button',
          tabindex: '0', 'aria-expanded': 'false', 'aria-label': `Open study materials for ${course.title}`},
          cover,
          el('div', {class: 'catalog-course-info'},
            el('h3', {}, course.title),
            el('div', {class: 'catalog-course-bottom muted'},
              `${fileCount} ${fileCount === 1 ? 'file' : 'files'} · ${subjects.size} subjects · ${chapterCount} chapters`)),
          el('span', {class: 'course-material-chevron', 'aria-hidden': 'true'}, '›'));
        const openMaterials = () => {
          card.setAttribute('aria-expanded', 'true');
          const back = folderBackButton(() => {
            card.setAttribute('aria-expanded', 'false');
            content.replaceChildren(...folders);
          });
          content.replaceChildren(
            el('div', {class: 'materials-course-detail-head'},
              back, el('h2', {}, course.title)),
            courseBrowser);
        };
        card.addEventListener('click', openMaterials);
        card.addEventListener('keydown', event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            openMaterials();
          }
        });
        if (restore) card.dataset.restoreMaterials = 'true';
        return card;
      }
      if (config.item === 'tests') {
        const tests = material.tests || [];
        const testContent = testFolderBrowser(ctx, material.folders?.filter(folder => folder.kind === 'tests') || [],
          tests, course.id);
        const cover = coverGallery(course, 'catalog-course-cover') ||
          el('div', {class: `catalog-course-cover catalog-course-placeholder alt-${index % 3}`},
            icon('test', 'line-icon'));
        const card = el('article', {class: 'catalog-course-card materials-course-card', role: 'button',
          tabindex: '0', 'aria-expanded': 'false', 'aria-label': `Open tests for ${course.title}`},
          cover,
          el('div', {class: 'catalog-course-info'},
            el('h3', {}, course.title),
            el('div', {class: 'catalog-course-bottom muted'},
              `${tests.length} ${tests.length === 1 ? 'test' : 'tests'}`)),
          el('span', {class: 'course-material-chevron', 'aria-hidden': 'true'}, '›'));
        const openTests = () => {
          card.setAttribute('aria-expanded', 'true');
          const back = folderBackButton(() => {
            card.setAttribute('aria-expanded', 'false');
            content.replaceChildren(...folders);
          });
          content.replaceChildren(
            el('div', {class: 'materials-course-detail-head'},
              back, el('h2', {}, course.title)),
            testContent);
        };
        card.addEventListener('click', openTests);
        card.addEventListener('keydown', event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            openTests();
          }
        });
        return card;
      }
      return el('article', {class: 'library-folder'},
        el('span', {class: 'folder-icon', 'aria-hidden': 'true'}, libraryIcon()),
        el('div', {class: 'library-folder-content'},
          el('h2', {}, course.title),
          entries(material[config.item], config.empty, item => {
            const leaderboard = item.live && Date.parse(item.expiresAt) <= Date.now() ?
              link('Leaderboard', `#leaderboard/${idPart(course.id)}/${idPart(item.id)}`,
                'button secondary test-series-action test-series-leaderboard') : null;
            leaderboard?.prepend(icon('leaderboard', 'line-icon'));
            return el('div', {class: 'test-series-row'},
              el('div', {}, el('strong', {}, item.title), item.live ? el('span', {class: 'badge live-badge'},
                `Live · ${formatDate(item.startsAt)} IST · ${item.durationMinutes} min`) : null),
              el('div', {class: 'actions test-row-actions'},
                leaderboard,
                item.questionPaperDownload && item.completedAttempt ?
                  questionPaperButton(ctx, item) : null,
                firstAttemptScore(item.firstAttempt),
                iconStartTest(course.id, item.id)));
          })));
    }));
    content.replaceChildren(...folders);
    if (kind === 'materials') content.querySelector('[data-restore-materials]')?.click();
  });
}

function iconStartTest(courseId, testId) {
  const start = link('Start test', `#test/${idPart(courseId)}/${idPart(testId)}`, 'button test-start-button');
  start.append(icon('arrow-right', 'line-icon'));
  start.setAttribute('aria-label', 'Start test');
  return start;
}

function questionPaperButton(ctx, test) {
  const control = button('Download Question Paper', 'secondary test-series-action test-series-paper');
  control.prepend(icon('download', 'line-icon'));
  const feedback = status();
  control.addEventListener('click', () => run(control, feedback, async () => {
    say(feedback, downloadMessage(await downloadQuestionPaper(ctx, test)));
  }, 'Preparing question paper…'));
  return el('span', {class: 'test-download-action'}, control, feedback);
}

export function showCatalog(main, ctx, me) {
  const list = el('div', {class: 'catalog-course-list'});
  main.append(el('section', {class: 'section', id: 'available-courses'},
    el('h1', {class: 'sr-only'}, 'All courses'),
    list));
  loadInto(list, ctx, async () => {
    const courses = (await api('/courses', {ctx})).filter(course => !course.expired);
    list.replaceChildren(...(courses.length ? courses.map((course, index) => catalogCourseCard(course, index, me)) :
      [el('p', {class: 'empty'}, 'No courses are available yet. Check back soon for new study material.')]));
  });
}

function catalogCourseCard(course, index, me) {
  const owned = owns(me, course.id);
  const cover = coverGallery(course, 'catalog-course-cover') ||
    el('div', {class: `catalog-course-cover catalog-course-placeholder alt-${index % 3}`},
      icon('courses', 'line-icon'));
  const card = el('article', {class: 'catalog-course-card', role: 'link', tabindex: '0',
    'aria-label': `Open course: ${course.title}`}, cover,
    el('div', {class: 'catalog-course-info'},
      el('div', {class: 'catalog-course-meta'},
        el('span', {class: 'catalog-course-kind'}, 'Content Course'),
        owned ? el('span', {class: 'catalog-course-owned'}, 'Purchased') : null,
        owned ? expiryLabel(course) : null),
      el('h3', {}, course.title),
      el('div', {class: 'catalog-course-bottom'},
        owned ? el('span', {class: 'muted'}, 'Continue Learning') :
          el('span', {class: 'catalog-course-price'}, priceText(course.price)))));
  const openCourse = () => { location.hash = `#course/${idPart(course.id)}`; };
  card.addEventListener('click', event => {
    if (!event.target.closest('button, a, input, select, textarea')) openCourse();
  });
  card.addEventListener('keydown', event => {
    if (event.target === card && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      openCourse();
    }
  });
  return card;
}

export function showCourse(main, ctx, session, action) {
  const id = action.id;
  const path = `/courses/${idPart(id)}`;
  const purchased = owns(session?.me, id);
  const adminKey = JSON.stringify([ctx.user?.uid, id]);
  const owned = purchased || (session?.me?.admin && adminOpenedCourses.has(adminKey));
  const locked = !owned;
  const overviewTab = button('Overview', 'course-tab');
  const contentTab = button('Content', 'course-tab');
  const testTab = button('Test', 'course-tab');
  if (locked) {
    for (const [tab, name] of [[contentTab, 'Content'], [testTab, 'Test']]) {
      tab.append(icon('lock', 'line-icon course-tab-lock'));
      tab.setAttribute('aria-label', `${name} - locked`);
      tab.title = 'Purchase this course to unlock';
    }
  }
  overviewTab.setAttribute('role', 'tab');
  contentTab.setAttribute('role', 'tab');
  testTab.setAttribute('role', 'tab');
  const tabs = el('nav', {class: 'course-tabs', role: 'tablist', 'aria-label': 'Course sections'},
    ...(owned ? [] : [overviewTab]), contentTab, testTab);
  const overview = el('section', {class: 'course-tab-panel course-overview', role: 'tabpanel'});
  const content = el('section', {class: 'course-tab-panel course-content', role: 'tabpanel', hidden: ''});
  const testPanel = el('section', {class: 'course-tab-panel course-test-panel', role: 'tabpanel', hidden: ''});
  overviewTab.id = 'course-overview-tab';
  contentTab.id = 'course-content-tab';
  testTab.id = 'course-test-tab';
  overviewTab.setAttribute('aria-controls', 'course-overview-panel');
  contentTab.setAttribute('aria-controls', 'course-content-panel');
  testTab.setAttribute('aria-controls', 'course-test-panel');
  overview.id = 'course-overview-panel';
  content.id = 'course-content-panel';
  testPanel.id = 'course-test-panel';
  overview.setAttribute('aria-labelledby', overviewTab.id);
  content.setAttribute('aria-labelledby', contentTab.id);
  testPanel.setAttribute('aria-labelledby', testTab.id);
  const access = el('section', {class: 'section course-access'});
  const testAccess = el('section', {class: 'section course-test-access'});
  const reviews = el('div');
  const reviewPanel = panel('Course Reviews', reviews);
  const purchaseNotice = el('p', {class: 'course-purchase-notice', role: 'status', hidden: ''});
  const {dialog: paymentDialog, target: paymentTarget} = createPaymentDialog();
  const courseTabs = [
    ...(owned ? [] : [{name: 'overview', tab: overviewTab, panel: overview}]),
    {name: 'content', tab: contentTab, panel: content},
    {name: 'test', tab: testTab, panel: testPanel},
  ];
  const selectTab = selected => {
    for (const item of courseTabs) {
      const active = item.name === selected;
      item.tab.setAttribute('aria-selected', String(active));
      item.tab.tabIndex = active ? 0 : -1;
      item.panel.hidden = !active;
    }
  };
  for (const item of courseTabs) {
    item.tab.addEventListener('click', () => selectTab(item.name));
  }
  tabs.addEventListener('keydown', event => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      const index = courseTabs.findIndex(item => item.tab === event.target);
      if (index < 0) return;
      const direction = event.key === 'ArrowRight' ? 1 : -1;
      const next = courseTabs[(index + direction + courseTabs.length) % courseTabs.length];
      next.tab.focus();
      selectTab(next.name);
    }
  });
  const ownedTitle = owned ? el('h1', {class: 'sr-only'}, 'Course') : null;
  main.append(...(ownedTitle ? [ownedTitle] : []), tabs, ...(owned ? [] : [overview]), content, testPanel, paymentDialog);
  if (owned) content.append(el('span', {class: 'badge'}, purchased ? 'Purchased · Approved' : 'Admin Access'));
  content.append(access, reviewPanel);
  testPanel.append(testAccess);
  selectTab(owned ? 'content' : 'overview');

  loadInto(access, ctx, async () => {
    const courses = await api(purchased ? '/my-courses' : '/courses', {ctx, auth: purchased});
    const course = courses.find(item => String(item.id) === id && !item.expired);
    if (!course) {
      access.replaceChildren(el('p', {class: 'empty'}, 'This course is no longer listed in the catalog.'));
      overview.replaceChildren(el('p', {class: 'empty'}, 'This course is no longer listed in the catalog.'));
      return;
    }
    if (ownedTitle) ownedTitle.textContent = course.title;
    if (ctx.current() && ctx.user?.uid && session?.me && !owned && !course.expired) {
      recentCourses(ctx.user.uid, String(course.id));
    }
    const gallery = coverGallery(course);
    const cover = gallery || el('div', {class: 'course-overview-cover catalog-course-placeholder'},
      icon('courses', 'line-icon'));
    cover.classList.add('course-overview-cover');
    const price = !owned && !course.expired ?
      el('strong', {class: 'course-overview-price'}, priceText(course.price)) : null;
    const expiry = el('span', {class: `course-overview-expiry${course.expired ? ' expired' : ''}`},
      course.expired ? 'Expired on ' : 'Expiry Date: ',
      course.expiresOn ? el('time', {datetime: course.expiresOn}, formatDate(course.expiresOn, false)) :
        'Not set');
    const openPayment = () => {
      paymentTarget.replaceChildren();
      if (!session) {
        paymentTarget.append(el('p', {}, 'Sign in to purchase this course or access material you already own.'),
          action.signInLink('Sign In to Continue'));
      } else if (!session.me) {
        paymentTarget.append(action.profileUnavailable());
      } else {
        showManualPayment(paymentTarget, ctx, session, course, path, action);
      }
      if (!paymentDialog.open) paymentDialog.showModal();
    };
    const purchase = !owned && !course.expired ? button('Buy Now', 'course-buy-button') : null;
    purchase?.addEventListener('click', () => {
      if (!session?.me?.admin) {
        openPayment();
        return;
      }
      purchaseNotice.hidden = false;
      run(purchase, purchaseNotice, async () => {
        await api(path, {ctx, auth: true});
        if (!ctx.current()) return;
        adminOpenedCourses.add(adminKey);
        for (const tab of [contentTab, testTab]) {
          tab.querySelector('.course-tab-lock')?.remove();
          tab.removeAttribute('aria-label');
          tab.removeAttribute('title');
        }
        purchaseNotice.hidden = true;
        purchase.remove();
        access.className = 'section';
        showMaterials(access, testAccess, ctx, path, id, action.query, course.title, false);
        selectTab('content');
        contentTab.focus();
      }, 'Opening course…');
    });
    overview.replaceChildren(cover,
      el('div', {class: 'course-overview-details'},
        el('h1', {}, course.title),
        owned ? el('span', {class: 'catalog-course-owned'}, 'Purchased') : null,
        el('div', {class: 'course-overview-price-row'}, price, expiry),
        el('section', {class: 'course-description'},
          el('h2', {}, 'Description'),
          el('p', {}, course.description || 'Course details will be available soon.')),
        purchase ? el('div', {class: 'course-buy-bar'}, purchase) : null),
      purchaseNotice);
    if (!owned) overview.append(reviewPanel);
    if (course.expired) {
      access.replaceChildren(el('h2', {}, 'Course Expired'),
        el('p', {}, 'This course is closed to new purchases and study access.'),
        link('Explore Active Courses', '#catalog', 'button secondary'));
      testAccess.replaceChildren(el('h2', {}, 'Course Expired'),
        el('p', {}, 'This course is closed to new purchases and study access.'),
        link('Explore Active Courses', '#catalog', 'button secondary'));
    } else if (owned) {
      access.className = 'section';
      showMaterials(access, testAccess, ctx, path, id, action.query, course.title, Boolean(purchased));
      if (purchased) {
        content.append(reviewPanel);
        showReviewForm();
      }
    } else {
      const unlock = message => {
        purchaseNotice.textContent = `${message} Select Buy Now on the overview to continue.`;
        purchaseNotice.hidden = false;
        selectTab('overview');
        overviewTab.focus();
        overview.scrollIntoView({behavior: 'smooth', block: 'start'});
      };
      const lockedPreview = (title, message) => {
        const unlockButton = button('Unlock to View', 'secondary course-content-buy');
        unlockButton.addEventListener('click', () => unlock(message));
        return el('div', {class: 'course-locked-state'},
          el('div', {class: 'course-locked-folder', role: 'group',
            'aria-label': `${title}, locked`, 'aria-disabled': 'true'},
            el('span', {class: 'course-lock-thumbnail', 'aria-hidden': 'true'},
              icon('lock', 'line-icon course-lock-icon')),
            el('div', {class: 'course-locked-folder-copy'},
              el('strong', {}, title), el('small', {}, 'Locked until course purchase'))),
          el('p', {}, message),
          unlockButton);
      };
      access.replaceChildren(lockedPreview('Course Content',
        `You need to purchase ${course.title} to unlock its study materials and discussions.`));
      testAccess.replaceChildren(lockedPreview('Practice & Live Tests Locked',
        `You need to purchase ${course.title} to access practice and live tests.`));
    }
  });

  const list = el('div');
  reviews.append(list);
  const ratingStars = value => {
    const score = Number(value);
    return el('span', {class: 'course-review-stars', role: 'img', 'aria-label': `${score} out of 5 stars`},
      [1, 2, 3, 4, 5].map(star => el('span', {
        class: star <= score ? 'is-filled' : '',
        'aria-hidden': 'true',
      }, '★')));
  };
  const refreshReviews = () => loadInto(list, ctx, async () => {
    const rows = await api(`${path}/reviews`, {ctx});
    list.replaceChildren(entries(rows, 'No reviews yet.', entry => [
      el('strong', {}, entry.name),
      el('div', {class: 'course-review-rating'}, ratingStars(entry.rating)),
      el('p', {class: 'entry-text'}, entry.text)
    ]));
  });
  refreshReviews();
  function showReviewForm() {
    const picker = el('div', {class: 'course-rating-picker'});
    const rating = el('fieldset', {class: 'course-rating-fieldset'},
      el('legend', {}, 'Your rating'), picker);
    const updateRating = () => {
      const selected = Number(picker.querySelector('input:checked')?.value || 0);
      for (const option of picker.querySelectorAll('.course-rating-choice')) {
        const value = Number(option.querySelector('input').value);
        option.querySelector('.course-rating-star').classList.toggle('is-filled', value <= selected);
      }
    };
    for (const value of [1, 2, 3, 4, 5]) {
      const input = el('input', {type: 'radio', name: 'course-review-rating', value, required: ''});
      input.setAttribute('aria-label', `${value} ${value === 1 ? 'star' : 'stars'}`);
      input.addEventListener('change', updateRating);
      picker.append(el('label', {class: 'course-rating-choice'}, input,
        el('span', {class: 'course-rating-star', 'aria-hidden': 'true'}, '★')));
    }
    const text = el('textarea', {rows: '3', required: '', maxlength: '1000'});
    const submit = button('Save Review', null, 'submit');
    const feedback = status();
    const form = el('form', {class: 'course-review-form'}, rating,
      el('small', {class: 'course-rating-hint'}, 'Tap a star to choose your rating.'),
      field('Your Review', text), submit, feedback);
    reviews.append(el('div', {class: 'section'}, form));
    bindForm(form, submit, feedback, async () => {
      const selectedRating = form.querySelector('input[name="course-review-rating"]:checked');
      if (!selectedRating) throw new Error('Choose a rating before saving your review.');
      await api(`${path}/reviews`, {ctx, auth: true, method: 'PUT',
        json: {rating: Number(selectedRating.value), text: textValue(text, 'Review')}});
      say(feedback, 'Review saved.');
      refreshReviews();
    }, 'Saving review…');
  }
}

function showMaterials(access, testAccess, ctx, path, id, query, title, showReceipt = true) {
  loadInto(access, ctx, async () => {
    const {tests, books, videos = [], folders = [], messages} = await api(path, {ctx, auth: true});
    const receipt = button('Download Purchase Receipt', 'secondary');
    const receiptFeedback = status();
    receipt.addEventListener('click', () => run(receipt, receiptFeedback, async () => {
      say(receiptFeedback, downloadMessage(await savePdfDownload(ctx, `${path}/receipt.pdf`, `${title} - Purchase Receipt`)));
    }, 'Preparing receipt…'));
    const discussion = courseDiscussion(ctx, path, messages);
    const testFolders = folders.filter(folder => folder.kind === 'tests');
    const contentFolders = folders.filter(folder => folder.kind === 'content');
    const testsContent = testFolderBrowser(ctx, testFolders, tests, id);
    const studyItems = [...books, ...videos];
    const courseContent = materialFolderBrowser(contentFolders, studyItems, (items, navigation = {}) => {
      const bookIds = new Set(books.map(book => book.id));
      return chapterFolders(chapterGroups(items.filter(item => bookIds.has(item.id)),
        items.filter(item => !bookIds.has(item.id))), id, navigation);
    }, {removeBreadcrumbs: true, parentPage: 'course', restore: {
      folder: query?.get('folder'), subject: query?.get('subject'), chapter: query?.get('chapter'),
    }});
    const studyPanel = panel('Study Materials', courseContent);
    studyPanel.classList.add('course-study-panel');
    access.replaceChildren(studyPanel,
      ...(showReceipt ? [panel('Course Documents', el('div', {class: 'actions'}, receipt), receiptFeedback)] : []),
      discussion);
    testAccess.replaceChildren(panel('Practice & Live Tests', testsContent));
  });
}

function courseDiscussion(ctx, path, messages) {
  const messageList = el('div', {class: 'course-chat-thread', role: 'log', 'aria-live': 'polite'});
  const count = el('span', {class: 'course-chat-count'});
  const refresh = items => messageList.replaceChildren(...(items.length ? items.map(entry => {
    const name = String(entry.name || 'Learner').trim();
    return el('article', {class: 'course-chat-message'},
      el('span', {class: 'course-chat-avatar', 'aria-hidden': 'true'}, name.charAt(0).toUpperCase()),
      el('div', {class: 'course-chat-bubble'},
        el('strong', {}, name),
        el('p', {class: 'entry-text'}, entry.text)));
  }) : [el('p', {class: 'course-chat-empty'},
    'No messages yet. Start the discussion with a question or a study tip.')]));
  const updateCount = items => {
    count.textContent = items.length ? `${items.length} ${items.length === 1 ? 'message' : 'messages'}` :
      'Start the conversation';
  };
  const renderMessages = items => {
    refresh(items);
    updateCount(items);
  };
  renderMessages(messages);
  const text = el('textarea', {rows: '3', required: '', maxlength: '1000',
    'aria-label': 'Write a message', placeholder: 'Write a message…'});
  const submit = button('', 'course-chat-send-button', 'submit');
  submit.setAttribute('aria-label', 'Post Message');
  submit.title = 'Post Message';
  submit.prepend(icon('send', 'line-icon'));
  const feedback = status();
  const chatInput = el('div', {class: 'course-chat-input'},
    text,
    el('div', {class: 'course-chat-input-footer'},
      submit));
  const form = el('form', {class: 'course-chat-composer'},
    chatInput, feedback);
  bindForm(form, submit, feedback, async () => {
    await api(`${path}/messages`, {ctx, auth: true, method: 'POST', json: {text: textValue(text, 'Message')}});
    form.reset();
    try {
      const updated = await api(path, {ctx, auth: true});
      renderMessages(updated.messages);
      say(feedback, 'Message posted.');
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      say(feedback, 'Message posted. Reopen this course to refresh the discussion.', true);
    }
  }, 'Posting message…');
  return el('section', {class: 'panel section course-discussion-panel'},
    el('div', {class: 'course-chat-toolbar'},
      el('div', {}, el('h2', {}, 'Messages'),
        el('p', {}, 'Questions, ideas, and support from your course community.')),
      count),
    messageList, form);
}

export function showCourseDiscussion(main, ctx, id) {
  const path = `/courses/${idPart(id)}`;
  const content = el('div', {class: 'course-discussion-page'});
  main.append(content);
  loadInto(content, ctx, async () => {
    const materials = await api(path, {ctx, auth: true});
    content.replaceChildren(
      el('header', {class: 'course-discussion-header'},
        el('h1', {}, 'Course discussion'),
        el('p', {class: 'course-discussion-summary'}, 'Connect with fellow learners, exchange ideas, and keep your preparation moving.')),
      courseDiscussion(ctx, path, materials.messages || []));
  });
}

function showManualPayment(target, ctx, session, course, path, action) {
  loadInto(target, ctx, async () => {
    const {amount, credits = 0, payment, order, onlinePayment = false} = await api(`${path}/payment`, {ctx, auth: true});
    if (order?.status === 'pending') {
      const refresh = button('Check Approval Status', 'secondary');
      const feedback = status();
      refresh.addEventListener('click', () => run(refresh, feedback, async () => {
        await action.refreshProfile(session);
        if (owns(session.me, course.id)) action.purchased(course.title);
        else showManualPayment(target, ctx, session, course, path, action);
      }, 'Checking status…'));
      target.replaceChildren(el('div', {class: 'payment-status pending'},
        el('span', {class: 'status-icon', 'aria-hidden': 'true'}, '◷'), el('h2', {}, 'Payment Submitted'),
        el('p', {}, 'Awaiting Admin Approval'),
        el('p', {}, 'Your request is with the admin. Course access is unlocked after confirmation.'),
        el('dl', {class: 'payment-summary'}, el('dt', {}, 'Amount'), el('dd', {}, priceText(order.amount)),
          el('dt', {}, 'UPI reference'), el('dd', {}, order.reference)), refresh, feedback));
      return;
    }
    let quote = {amount, originalAmount: amount, discountAmount: 0, creditsUsed: 0, couponCode: '', qr: ''};
    let selectedMethod = '';
    const methodButtons = el('div', {class: 'payment-methods', role: 'group', 'aria-label': 'Choose a payment method'});
    const methodPanel = el('div');
    const renderMethod = method => {
      selectedMethod = method;
      methodButtons.querySelectorAll('button').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.method === method)));
      if (method === 'upi') {
        methodPanel.replaceChildren(el('div', {class: 'upi-details'},
          el('span', {}, 'UPI ID'), el('strong', {}, payment.upiId), el('small', {}, `Payee: ${payment.payeeName}`)));
      } else {
        methodPanel.replaceChildren(el('div', {class: 'qr-card'}, el('img', {src: quote.qr || payment.qr,
          alt: `Payment QR for ${payment.payeeName || 'Mission Selection'}`, width: '220', height: '220'}),
          el('strong', {}, payment.payeeName || 'Mission Selection'),
          el('small', {}, `Scan and pay ${priceText(quote.amount)} using your UPI application`)));
      }
    };
    const methods = [];
    if (payment.configured) {
      if (payment.method !== 'qr' && payment.upiId) methods.push('upi');
      if (payment.method === 'qr' || payment.upiId || payment.customQr) methods.push('qr');
    }
    for (const method of methods) {
      const control = button(method === 'upi' ? 'Pay by UPI ID' : 'Scan QR Code', 'secondary');
      control.dataset.method = method;
      control.addEventListener('click', () => renderMethod(method));
      methodButtons.append(control);
    }
    const reference = upiReference(el('input', {required: '', maxlength: '80', autocomplete: 'off', placeholder: 'Example: 418276930125'}));
    const useCredits = el('input', {type: 'checkbox'});
    if (!payment.configured && credits > 0) useCredits.checked = true;
    const creditPanel = credits > 0 ? el('label', {class: 'credit-option'},
      useCredits, el('span', {}, `Use available credits: ₹${credits}`)) : null;
    const note = el('textarea', {rows: '2', maxlength: '500', placeholder: 'Optional note from your payment app'});
    const submit = button('Submit for Admin Approval', null, 'submit');
    const feedback = status();
    const amountMessage = el('p', {class: 'due-amount'});
    const payTitle = el('h2', {}, `Pay ${priceText(amount)}`);
    const breakdown = el('dl', {class: 'coupon-totals', 'aria-live': 'polite'});
    const coupon = el('input', {maxlength: '30', autocomplete: 'off', placeholder: 'Enter coupon code', 'aria-label': 'Coupon code'});
    const apply = button('Apply', 'secondary');
    const remove = button('Remove coupon', 'secondary');
    remove.hidden = true;
    const couponFeedback = status();
    const couponPanel = el('section', {class: 'checkout-coupon', 'aria-label': 'Course coupon'},
      el('strong', {}, 'Have a coupon?'),
      el('p', {class: 'muted'}, 'Unlock a little extra savings on your next step.'),
      el('div', {class: 'coupon-entry'}, coupon, apply), remove, couponFeedback,
      el('small', {class: 'muted'}, 'One use per student. Availability is confirmed again when you submit payment.'));
    const onlineButton = button('Pay online', null, 'button');
    const onlineFeedback = status();
    const onlinePanel = el('section', {class: 'checkout-coupon online-payment', 'aria-label': 'Pay online'},
      el('strong', {}, 'Pay online with Razorpay'),
      el('p', {class: 'muted'}, 'Cards, UPI, net banking and wallets. Your course unlocks as soon as the payment is confirmed.'),
      onlineButton, onlineFeedback);
    const syncOnlinePayment = () => {
      onlinePanel.hidden = !onlinePayment || quote.amount < 100;
      onlineButton.textContent = `Pay ${priceText(quote.amount)} online`;
    };
    syncOnlinePayment();
    onlineButton.addEventListener('click', () => run(onlineButton, onlineFeedback, async () => {
      if (quoting || !quoteValid) throw new Error('Apply or remove the coupon to confirm the amount before paying.');
      // A native modal dialog renders above Razorpay's overlay, so hide it while Checkout is open.
      const dialog = target.closest('dialog');
      try {
        await payWithRazorpay({ctx, courseId: course.id, couponCode: quote.couponCode, useCredits: useCredits.checked,
          expectedAmount: quote.amount, onOpen: () => dialog?.close(),
          onFailed: message => say(onlineFeedback, message, true)});
      } catch (error) {
        if (dialog && !dialog.open && dialog.isConnected) dialog.showModal();
        throw error;
      }
      await action.refreshProfile(session);
      action.purchased(course.title);
    }, 'Starting secure payment…'));
    const updateAmount = () => {
      const due = quote.amount;
      amountMessage.textContent = `Amount to pay: ${priceText(due)}`;
      payTitle.textContent = `Pay ${priceText(due)}`;
      syncOnlinePayment();
      breakdown.replaceChildren(el('dt', {}, 'Course price'), el('dd', {}, priceText(quote.originalAmount)),
        el('dt', {}, quote.couponCode ? `Coupon · ${quote.couponCode}` : 'Coupon savings'),
        el('dd', {class: 'coupon-saving'}, `− ${priceText(quote.discountAmount)}`),
        el('dt', {}, 'Referral credits'), el('dd', {}, `− ${priceText(quote.creditsUsed * 100)}`));
      reference.required = due > 0;
      reference.closest('.field').hidden = due === 0;
      remove.hidden = !quote.couponCode;
      coupon.value = quote.couponCode;
      submit.disabled = due > 0 && !payment.configured;
      paymentGrid.hidden = due === 0;
      if (selectedMethod) renderMethod(selectedMethod);
    };
    let quoting = false;
    let quoteValid = false;
    const refreshQuote = async code => {
      if (quoting) return;
      quoting = true;
      paymentGrid.hidden = true;
      submit.disabled = apply.disabled = remove.disabled = useCredits.disabled = onlineButton.disabled = true;
      quoteValid = false;
      try {
        quote = await api(`${path}/checkout`, {ctx, auth: true, method: 'POST',
          json: {couponCode: code, useCredits: useCredits.checked}});
        quoteValid = true;
        updateAmount();
        say(couponFeedback, quote.couponCode ? `${quote.couponCode} applied. You save ${priceText(quote.discountAmount)}!` : '');
      } finally {
        quoting = false;
        remove.hidden = quoteValid && !quote.couponCode;
        apply.disabled = remove.disabled = useCredits.disabled = onlineButton.disabled = false;
        submit.disabled = !quoteValid || (quote.amount > 0 && !payment.configured);
      }
    };
    apply.addEventListener('click', () => run(apply, couponFeedback,
      async () => {
        const code = textValue(coupon, 'Coupon code');
        await refreshQuote(code);
      }, 'Checking…'));
    remove.addEventListener('click', () => run(remove, couponFeedback, () => refreshQuote(''), 'Removing…'));
    useCredits.addEventListener('change', () => run(useCredits, couponFeedback,
      () => refreshQuote(quote.couponCode), 'Updating…'));
    const form = el('form', {class: 'payment-proof'}, creditPanel, breakdown, amountMessage,
      field('UPI Transaction Reference', reference, 'Copy the reference shown after your payment succeeds.'),
      field('Payment Note (optional)', note), submit, feedback);
    bindForm(form, submit, feedback, async () => {
      if (quoting || !quoteValid) throw new Error('Apply or remove the coupon to confirm the amount before submitting.');
      const result = await api(`${path}/payment`, {ctx, auth: true, method: 'POST',
        json: {reference: reference.required ? textValue(reference, 'UPI transaction reference') : reference.value.trim(),
          note: note.value.trim(), useCredits: useCredits.checked, couponCode: quote.couponCode,
          expectedAmount: quote.amount}});
      if (result.status === 'approved') {
        await action.refreshProfile(session);
        action.purchased(course.title);
        return;
      }
      showManualPayment(target, ctx, session, course, path, action);
    }, 'Submitting payment…');
    const paymentGrid = el('div', {class: 'payment-grid'},
      el('div', {class: 'payment-choice'}, methodButtons, methodPanel),
      el('div', {class: 'payment-instructions'}, el('h3', {}, 'After Paying'),
        el('ol', {}, el('li', {}, 'Keep the successful payment screen or SMS.'),
          el('li', {}, 'Copy its transaction reference.'), el('li', {}, 'Submit the reference below for admin approval.')),
        order?.status === 'rejected' ? el('div', {class: 'rejection', role: 'alert'},
          el('strong', {}, 'Payment Not Approved'), el('p', {}, order.reviewNote || 'Check the payment and submit again.')) : null));
    target.replaceChildren(el('div', {class: 'manual-payment'},
      el('div', {class: 'payment-steps'}, el('span', {}, '1'),
        el('div', {}, payTitle,
          !order ? el('p', {class: 'muted'}, 'Not Purchased') : null,
          el('p', {class: 'muted'}, order?.status === 'rejected' ? 'Rejected' : 'Payment Pending'),
          el('p', {class: 'muted'}, payment.configured ? `Use your preferred UPI app to pay ${payment.payeeName}.` :
            'Payments are being configured. A coupon or credits must cover the full amount to submit.'))),
      couponPanel,
      onlinePanel,
      paymentGrid,
      el('div', {class: 'payment-form-panel'}, el('span', {}, '2'),
        el('div', {}, el('h3', {}, 'Submit Payment Proof'), form))));
    if (methods.length) renderMethod(methods[0]);
    await refreshQuote('');
  });
}
