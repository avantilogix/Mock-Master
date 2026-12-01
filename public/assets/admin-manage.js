import {api} from './services.js';
import {adminEditorView} from './admin-editor.js';
import {downloadMessage, savePdfDownload} from './saved-content.js?v=student-results-register-v1';
import {visibilitySelect} from './visibility.js';
import {contentKinds, uploadCurrentAffairsMedia} from './reports.js?v=refresh-icons-v3';
import {coverGallery, coverPicker} from './publishing-media.js';
import {maxVideoBytes, uploadChapterVideo, videoAccept, videoType} from './chapter-upload.js';
import {subjectQuestionManager} from './question-sections.js?v=subject-section-card-v3';
import {bindForm, button, confirmDelete, el, field, formatDate, icon, iconAction, idPart, link, loadInto, rule, run, say, status, textValue} from './ui.js?v=refresh-icons-v3';

const rupees = paise => new Intl.NumberFormat('en-IN', {style: 'currency', currency: 'INR'}).format(paise / 100);
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const megabytes = bytes => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
export const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

const input = (value, maxlength, attrs = {}) => {
  const control = el('input', {required: '', maxlength: String(maxlength), ...attrs});
  control.value = value ?? '';
  return control;
};
const area = (value, maxlength, rows = 3, required = true) => {
  const control = el('textarea', {rows: String(rows), maxlength: String(maxlength), ...(required ? {required: ''} : {})});
  control.value = value ?? '';
  return control;
};

// Each type describes how its rows are summarised, which fields can be edited, and how deletion is explained.
function types({ctx, rupeeInput, toPaise, questionData, priceHint, courses}) {
  const price = value => {
    const control = rupeeInput();
    control.value = String(value / 100);
    return control;
  };
  const chapterFields = item => {
    const title = input(item.title, 120);
    const subject = input(item.subject, 100);
    const chapter = input(item.chapter, 120);
    chapter.removeAttribute('required');
    return {
      fields: [field('Title', title), field('Subject', subject), field('Chapter (optional)', chapter)],
      values: () => ({title: textValue(title, 'Title'), subject: textValue(subject, 'Subject'), chapter: chapter.value.trim()}),
    };
  };
  return {
    courses: {
      label: 'Courses', noun: 'course', empty: 'No courses created yet. Use Create a Course above.',
      details: item => [rupees(item.price), plural(item.tests, 'test'), plural(item.materials, 'study item'),
        item.isVisible === false ? 'HIDE' : 'SHOW',
        plural(item.enrollments, 'enrolment'), item.downloadsEnabled ? 'Downloads enabled' : 'View only',
        ...(item.expiresOn ? [`Expiry: ${formatDate(item.expiresOn, false)} (IST)`] : [])],
      text: item => item.description,
      edit(item) {
        const title = input(item.title, 120);
        const description = area(item.description, 2000);
        const amount = price(item.price);
        const downloads = el('input', {type: 'checkbox'});
        const visibility = visibilitySelect(item.isVisible);
        downloads.checked = Boolean(item.downloadsEnabled);
        return {
          fields: [field('Course Title', title), field('Description', description), field('Price (₹)', amount, priceHint),
            field('Course Visibility', visibility),
            el('label', {class: 'choice'}, downloads, 'Allow students to download course PDFs and chapter videos')],
          values: () => ({title: textValue(title, 'Title'), description: textValue(description, 'Description'),
            price: toPaise(amount), isVisible: visibility.value === 'show', downloadsEnabled: downloads.checked}),
        };
      },
      remove: () => ({question: 'Remove this course from students? Access will end, but its content, enrolments and payment records will be retained.'}),
    },
    tests: {
      label: 'Tests', noun: 'test', course: true, empty: 'No tests published yet.',
      details: item => [
        item.live ? 'Live test' : 'Mock test',
        item.isVisible === false ? 'HIDE' : 'SHOW',
        ...[...item.questions.reduce((counts, question) => {
          const section = question.section || 'General';
          counts.set(section, (counts.get(section) || 0) + 1);
          return counts;
        }, new Map())].map(([section, count]) => `${section}: ${plural(count, 'question')}`),
        plural(item.attempts, 'student attempt'),
      ],
      edit(item) {
        const title = input(item.title, 120);
        const visibility = visibilitySelect(item.isVisible);
        const course = el('select', {required: ''},
          ...(item.course === 'public-free-tests' ? [el('option', {value: 'public-free-tests'}, 'Free Test Series')] : []),
          ...(item.resourceId ? [el('option', {value: 'public-current-affairs'}, 'Current Affairs')] : []),
          courses().map(entry => el('option', {value: entry.id}, entry.title)));
        course.value = item.course || '';
        course.disabled = Boolean(item.resourceId) || item.course === 'public-free-tests';
        const testType = el('select', {required: ''},
          el('option', {value: 'mock'}, 'Mock Test — Unlimited Attempts'),
          el('option', {value: 'live'}, 'Live Test — Scheduled Window'));
        testType.value = item.live ? 'live' : 'mock';
        const duration = el('input', {type: 'number', min: '10', max: '300', step: '1',
          required: '', value: String(item.durationMinutes || 90)});
        const marks = el('input', {type: 'number', min: '0.25', max: '100', step: '0.25',
          required: '', value: String(item.marksPerQuestion || 1)});
        const negative = el('input', {type: 'number', min: '0', max: '100', step: '0.25',
          required: '', value: String(item.negativeMark || 0)});
        const startsAt = el('input', {type: 'datetime-local', value: item.startsAt ?
          new Date(Date.parse(item.startsAt) + 330 * 60_000).toISOString().slice(0,16) : ''});
        const expiresAt = el('input', {type: 'datetime-local', value: item.expiresAt ?
          new Date(Date.parse(item.expiresAt) + 330 * 60_000).toISOString().slice(0,16) : ''});
        const attempts = el('input', {type: 'number', min: '1', max: '100', step: '1',
          value: String(item.attemptsLimit || 2)});
        const liveFields = el('div', {class: 'live-test-fields', ...(!item.live ? {hidden: ''} : {})},
          field('Live Start Date and Time (IST)', startsAt),
          field('Attempts Allowed Until Expiry', attempts),
          field('Live Window Expiry Date and Time (IST)', expiresAt));
        const updateTestType = () => {
          const isLive = testType.value === 'live';
          liveFields.hidden = !isLive;
          startsAt.required = expiresAt.required = attempts.required = isLive;
        };
        testType.addEventListener('change', updateTestType);
        updateTestType();
        const download = el('input', {type: 'checkbox'});
        download.checked = Boolean(item.questionPaperDownload);
        const questions = rule(area(JSON.stringify(item.questions, null, 2), 200000, 10), value => {
          try { questionData(value); return ''; } catch (error) { return error.message; }
        });
        questions.classList.add('json');
        questions.spellcheck = false;
        const subjectManager = subjectQuestionManager(questions, (file, format) =>
          api(`/admin/import?format=${format}`, {ctx, auth: true, method: 'POST', binary: file}));
        return {
          fields: [item.course === 'public-free-tests' ? null : field('Course', course), field('Test Title', title),
            field('Test Type', testType,
              'Mock tests allow unlimited attempts. Live tests use a scheduled window and attempt limit.'),
            field('Test Visibility', visibility), liveFields,
            field('Duration (minutes)', duration), field('Marks Per Correct Answer', marks),
            field('Negative Mark Per Wrong Answer', negative),
            subjectManager.node,
            field('Questions (JSON)', questions,
            'Each question needs a prompt, at least two options, and a zero-based answer.'),
          el('label', {class: 'choice'}, download,
            'Enable Question Paper Download after first completed attempt')],
          values: () => ({course: course.value, title: textValue(title, 'Test title'), isVisible: visibility.value === 'show',
            questions: questionData(questions.value), durationMinutes: duration.valueAsNumber,
            marksPerQuestion: marks.valueAsNumber, negativeMark: negative.valueAsNumber,
            live: testType.value === 'live',
            startsAt: testType.value === 'live' ? startsAt.value : undefined,
            expiresAt: testType.value === 'live' ? expiresAt.value : undefined,
            attemptsLimit: testType.value === 'live' ? attempts.valueAsNumber : 0,
            questionPaperDownload: download.checked}),
        };
      },
      remove: () => ({question: 'Permanently delete this test and all student attempts, results and active sessions? This cannot be undone.'}),
    },
    books: {
      label: 'Study Books', noun: 'study book', course: true, empty: 'No PDF study books uploaded yet.',
      details: item => [item.chapter ? `${item.subject} › ${item.chapter}` : item.subject, plural(item.pages, 'page')],
      edit(item) {
        const fields = chapterFields(item);
        const pdf = rule(el('input', {type: 'file', accept: '.pdf,application/pdf'}), (_, control) => {
          const file = control.files[0];
          return file && (!/\.pdf$/i.test(file.name) || file.size > 12 * 1024 * 1024) ?
            'Choose a PDF no larger than 12 MB.' : '';
        });
        fields.fields.push(field('Replace PDF File (optional)', pdf,
          `Current PDF: ${plural(item.pages, 'page')}. Leave blank to keep the existing file.`));
        return {...fields, replacement: {kind: 'book', file: pdf}};
      },
      remove: () => ({question: 'Delete this PDF study book?'}),
    },
    chapterVideos: {
      label: 'Chapter Videos', noun: 'chapter video', course: true, empty: 'No chapter videos uploaded yet.',
      details: item => [item.chapter ? `${item.subject} › ${item.chapter}` : item.subject, megabytes(item.size)],
      edit(item) {
        const fields = chapterFields(item);
        const video = rule(el('input', {type: 'file', accept: videoAccept}), (_, control) => {
          const file = control.files[0];
          return file && (!videoType(file) || file.size < 12 || file.size > maxVideoBytes) ?
            'Choose a non-empty MP4, WebM, or MOV video up to 300 MB.' : '';
        });
        fields.fields.push(field('Replace Video File (optional)', video,
          `${megabytes(item.size)} currently stored. Leave blank to keep the existing file.`));
        return {...fields, replacement: {kind: 'video', file: video}};
      },
      remove: () => ({question: 'Delete this chapter video file?'}),
    },
    videos: {
      label: 'YouTube Videos', noun: 'video', course: true, empty: 'No YouTube videos published yet.',
      details: item => [item.courseTitle ? item.courseTitle : 'All students'],
      text: item => item.description,
      edit(item) {
        const title = input(item.title, 120);
        const description = area(item.description, 1000);
        const url = rule(input(`https://youtu.be/${item.videoId}`, 500, {type: 'url'}), value => {
          try {
            const parsed = new URL(value);
            const id = parsed.hostname === 'youtu.be' ? parsed.pathname.slice(1).split('/')[0] :
              parsed.hostname.endsWith('youtube.com') ? parsed.searchParams.get('v') ||
                parsed.pathname.split('/').filter(Boolean).at(-1) : '';
            return /^[A-Za-z0-9_-]{11}$/.test(id || '') ? '' : 'Enter a valid YouTube video URL.';
          } catch { return 'Enter a valid YouTube video URL.'; }
        });
        const course = el('select', {}, el('option', {value: ''}, 'All Students (No Specific Course)'),
          courses().map(entry => el('option', {value: entry.id}, entry.title)));
        course.value = item.course || '';
        return {
          fields: [field('Course', course), field('Video Link', url), field('Video Title', title), field('Description', description)],
          values: () => ({course: course.value, url: textValue(url, 'YouTube video link'),
            title: textValue(title, 'Video title'), description: textValue(description, 'Description')}),
        };
      },
      remove: () => ({question: 'Delete this YouTube video from the library?'}),
    },
    resources: {
      label: 'Learning Resources', noun: 'resource', empty: 'No learning resources published yet.',
      details: item => [contentKinds[item.kind]?.title || item.kind,
        ...(item.media?.pdf || item.media?.video ?
          [item.media.pdf ? 'PDF' : '', item.media.video ? 'Video' : '',
            item.downloadsEnabled ? 'Downloads on' : 'Downloads off'].filter(Boolean) : [])],
      date: item => item.publishedAt || item.createdAt,
      text: item => item.summary,
      edit(item) {
        const title = input(item.title, 120);
        if (item.kind === 'current-affairs') {
          const published = el('input', {type: 'date', required: '', value: (item.publishedAt || item.createdAt || '').slice(0, 10)});
          const downloads = el('input', {type: 'checkbox', role: 'switch'});
          downloads.checked = Boolean(item.downloadsEnabled);
          const pdf = rule(el('input', {type: 'file', accept: '.pdf,application/pdf'}), (_, control) => {
            const file = control.files[0];
            return file && (!/\.pdf$/i.test(file.name) || file.size < 1 || file.size > 12 * 1024 * 1024) ?
              'Choose a PDF up to 12 MB.' : '';
          });
          const video = rule(el('input', {type: 'file', accept: videoAccept}), (_, control) => {
            const file = control.files[0];
            return file && (!videoType(file) || file.size < 12 || file.size > maxVideoBytes) ?
              'Choose an MP4, WebM, or MOV video up to 300 MB.' : '';
          });
          return {
            fields: [field('Resource Title', title), field('Publish Date', published),
              field('Replace PDF File (optional)', pdf,
                item.media?.pdf ? `Current PDF: ${plural(item.media.pdf.pages, 'page')}. Leave blank to keep it.` : 'No PDF currently attached.'),
              field('Replace Video File (optional)', video,
                item.media?.video ? 'A video is currently attached. Leave blank to keep it.' : 'No video currently attached.'),
              el('label', {class: 'choice'}, downloads, 'Allow PDF and video downloads'),
              el('p', {class: 'muted'}, 'Only selected files will be replaced; all other current attachments are retained.')],
            values: async () => {
              const uploadId = await uploadCurrentAffairsMedia(ctx,
                {pdf: pdf.files[0], video: video.files[0]}, {required: false});
              return {title: textValue(title, 'Title'), publishedAt: published.value,
                downloadsEnabled: downloads.checked, ...(uploadId ? {uploadId} : {})};
            },
          };
        }
        const published = el('input', {type: 'date', required: ''});
        published.value = (item.publishedAt || item.createdAt || '').slice(0, 10);
        const downloads = el('input', {type: 'checkbox', role: 'switch'});
        downloads.checked = Boolean(item.downloadsEnabled);
        const pdf = rule(el('input', {type: 'file', accept: '.pdf,application/pdf'}), (_, control) => {
          const file = control.files[0];
          return file && (!/\.pdf$/i.test(file.name) || file.size < 1 || file.size > 12 * 1024 * 1024) ?
            'Choose a PDF up to 12 MB.' : '';
        });
        return {
          fields: [field('Publish Date', published), field('Resource Title', title),
            field('Replace PDF File (optional)', pdf,
              item.media?.pdf ? `Current PDF: ${plural(item.media.pdf.pages, 'page')}. Leave blank to keep it.` :
                'No PDF currently attached.'),
            el('label', {class: 'choice'}, downloads, 'Allow PDF downloads')],
          values: async () => {
            const uploadId = await uploadCurrentAffairsMedia(ctx, {pdf: pdf.files[0]}, {required: false});
            return {title: textValue(title, 'Title'),
              publishedAt: published.value, downloadsEnabled: downloads.checked, ...(uploadId ? {uploadId} : {})};
          },
        };
      },
      remove: () => ({question: 'Delete this learning resource?'}),
    },
    physicalBooks: {
      label: 'Physical Books', noun: 'physical book', empty: 'No physical books published yet.',
      details: item => [rupees(item.price), `${item.stock} in stock`, item.active ? 'Visible in store' : 'Hidden from store',
        plural(item.orders, 'order')],
      text: item => item.description,
      edit(item) {
        const title = input(item.title, 120);
        const description = area(item.description, 2000);
        const amount = price(item.price);
        const stock = el('input', {type: 'number', min: '0', max: '10000', step: '1', required: '', value: String(item.stock)});
        const visible = el('input', {type: 'checkbox'});
        visible.checked = Boolean(item.active);
        return {
          fields: [field('Book Title', title), field('Description', description), field('Price (₹)', amount, priceHint),
            field('Stock', stock), el('label', {class: 'choice'}, visible, 'Show this book in the store')],
          values: () => ({title: textValue(title, 'Book title'), description: textValue(description, 'Description'),
            price: toPaise(amount), stock: stock.valueAsNumber, active: visible.checked}),
        };
      },
      remove: item => item.orders ?
        {label: 'Hide from Store', question: 'This book has orders, so it will be hidden instead of deleted. Continue?'} :
        {question: 'Delete this physical book?'},
    },
    schedules: {
      label: 'Timetable', noun: 'session', empty: 'No timetable sessions published yet.',
      details: item => [item.day, item.startsAt, item.duration], text: item => item.description,
      edit(item) {
        const title = input(item.title, 120);
        const day = el('select', {required: ''}, weekdays.map(value => el('option', {value}, value)));
        day.value = item.day;
        const startsAt = el('input', {type: 'time', required: '', value: item.startsAt});
        const duration = input(item.duration, 30);
        const description = area(item.description, 1000);
        return {
          fields: [field('Session Title', title), field('Day', day), field('Start Time', startsAt),
            field('Duration', duration), field('Description', description)],
          values: () => ({title: textValue(title, 'Session title'), day: day.value, startsAt: startsAt.value,
            duration: textValue(duration, 'Duration'), description: textValue(description, 'Description')}),
        };
      },
      remove: () => ({question: 'Delete this timetable session?'}),
    },
  };
}

export function publishedManager({ctx, onChange, ...helpers}) {
  const config = types({ctx, ...helpers});
  config.freeTests = {...config.tests, label: 'Free Test Series', course: false, empty: 'No free tests created yet.'};
  const materialKeys = ['books', 'chapterVideos'];
  config.materials = {
    label: 'Study Materials', noun: 'study material', course: true, empty: 'No PDFs or videos uploaded yet.',
    details: item => [`${item.subject} › ${item.chapter}`,
      item._key === 'books' ? plural(item.pages, 'page') : megabytes(item.size)],
  };
  const keys = Object.keys(config);
  const tabKeys = keys.flatMap(key => key === 'books' ? ['materials'] :
    materialKeys.includes(key) || key === 'materials' ? [] : [key]);
  let data = Object.fromEntries(keys.map(key => [key, []]));
  let active = 'courses';
  let openEditor = null;
  let expandedCard = null;
  const expandedTestCourses = new Set();
  const tabButtons = tabKeys.map(key => {
    const tab = button(config[key].label, 'tab');
    tab.setAttribute('role', 'tab');
    tab.id = `published-tab-${key}`;
    tab.setAttribute('aria-controls', 'published-items');
    tab.dataset.type = key;
    tab.addEventListener('click', () => select(key));
    tab.addEventListener('keydown', event => {
      const step = {ArrowRight: 1, ArrowLeft: -1}[event.key];
      if (!step) return;
      event.preventDefault();
      const next = tabKeys[(tabKeys.indexOf(key) + step + tabKeys.length) % tabKeys.length];
      select(next);
      tabButtons[tabKeys.indexOf(next)].focus();
    });
    return tab;
  });
  const tabs = el('div', {class: 'tabs manage-tabs', role: 'tablist', 'aria-label': 'Published content type'}, tabButtons);
  const search = el('input', {type: 'search', placeholder: 'Search by title, course, subject, or chapter', 'aria-label': 'Search published content'});
  const courseFilter = el('select', {'aria-label': 'Filter by course'});
  const refreshButton = iconAction(button('', 'secondary icon-button refresh-action'), 'refresh', 'Refresh published content');
  const count = el('p', {class: 'manage-count muted', role: 'status'});
  const feedback = status();
  const list = el('div', {class: 'manage-list', role: 'tabpanel', id: 'published-items', tabindex: '0'});
  const body = el('div');
  const editView = adminEditorView(count, body);

  function select(key) {
    active = key;
    openEditor = null;
    editView.close();
    expandedCard = null;
    tabs.hidden = true;
    node.querySelector('.manage-toolbar').hidden = true;
    render();
  }
  const fillCourses = () => {
    const chosen = courseFilter.value;
    courseFilter.replaceChildren(el('option', {value: ''}, 'All Courses'),
      ...data.courses.map(item => el('option', {value: item.id}, item.title)));
    courseFilter.value = data.courses.some(item => item.id === chosen) ? chosen : '';
  };
  function render() {
    const type = config[active];
    list.setAttribute('aria-labelledby', `published-tab-${active}`);
    for (const tab of tabButtons) {
      const selected = tab.dataset.type === active;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      tab.replaceChildren(config[tab.dataset.type].label, el('span', {class: 'tab-count'}, data[tab.dataset.type].length));
    }
    courseFilter.hidden = !type.course;
    const term = search.value.trim().toLowerCase();
    const rows = data[active].filter(item => (!type.course || !courseFilter.value || item.course === courseFilter.value) &&
      (!term || [item.title, item.courseTitle, item.subject, item.chapter, item.description, item.summary]
        .some(value => String(value || '').toLowerCase().includes(term))));
    count.textContent = data[active].length ? `Showing ${rows.length} of ${plural(data[active].length, type.noun)}` : '';
    if (active === 'resources') {
      list.replaceChildren(...Object.entries(contentKinds).map(([kind, section]) => courseGroup(`resources:${kind}`, {
        title: section.title, items: rows.filter(item => item.kind === kind),
      }, type)));
      return;
    }
    if (!rows.length) {
      list.replaceChildren(el('p', {class: 'empty'}, data[active].length ? 'No items match your search or course filter.' : type.empty));
      return;
    }
    if (type.course) {
      const groups = new Map();
      for (const item of rows) {
        const key = item.course || item.resourceId || item.courseTitle || 'unassigned';
        if (!groups.has(key)) groups.set(key, {title: item.courseTitle || (active === 'videos' ? 'All students' : 'Unassigned course'), items: []});
        groups.get(key).items.push(item);
      }
      list.replaceChildren(...[...groups].map(([key, group]) => courseGroup(`${active}:${key}`, group, type)));
      return;
    }
    list.replaceChildren(...rows.map(item => card(type, item)));
  }
  function courseGroup(key, group, type) {
    const course = el('details', {class: 'manage-test-course'});
    const courseTitle = el('strong', {}, group.title);
    const itemCount = el('span', {class: 'badge'}, plural(group.items.length, type.noun));
    const items = el('div', {class: 'manage-test-course-list'},
      ...group.items.map(item => card(type, item, true)));
    course.append(el('summary', {class: 'manage-course-summary'},
      el('span', {class: 'manage-test-course-title'}, courseTitle, itemCount)), items);
    course.open = expandedTestCourses.has(key) || group.items.some(item =>
      openEditor === item.id || expandedCard === `${active}:${item.id}`);
    course.addEventListener('toggle', () => {
      if (course.open) expandedTestCourses.add(key);
      else expandedTestCourses.delete(key);
    });
    return course;
  }
  function card(type, item, inGroup = false) {
    if (item._key) type = config[item._key];
    const key = item._key || active;
    const rowFeedback = status();
    const edit = iconAction(button('', 'secondary'), 'edit', 'Edit');
    const removal = type.remove(item);
    const remove = removal.blocked ? el('p', {class: 'manage-note muted'}, removal.blocked) :
      confirmDelete(rowFeedback, async () => {
        const result = await api(`/admin/published/${key === 'freeTests' ? 'tests' : key}/${idPart(item.id)}`, {ctx, auth: true, method: 'DELETE'});
        say(feedback, result?.warning || (result?.archived ? `“${item.title}” is now hidden from students.` : `“${item.title}” was deleted.`), Boolean(result?.warning));
        if (openEditor === item.id) openEditor = null;
        await reload();
        onChange?.(key);
      }, {label: removal.label || 'Delete', question: removal.question});
    const isTest = active === 'tests' || active === 'freeTests';
    const openCourse = active === 'courses' ?
      link('Open Course Content', `#admin-course/${idPart(item.id)}`, 'button secondary') : null;
    const manageActions = el('div', {class: 'actions manage-actions'}, openCourse, edit,
      isTest && removal.blocked ? null : remove);
    if (key === 'freeTests') {
      const publish = button(item.published ? 'Unpublish' : 'Publish', 'secondary');
      publish.addEventListener('click', () => run(publish, rowFeedback, async () => {
        await api(`/admin/free-tests/${idPart(item.id)}/publication`, {ctx, auth: true, method: 'PUT',
          json: {published: !item.published}});
        await reload();
      }, 'Updating publication…'));
      manageActions.append(publish);
    }
    const manageBody = el('div', {class: 'manage-item-body'},
      el('div', {class: 'manage-main'},
        el('div', {class: 'manage-title'}, el('h3', {}, item.title),
          item.courseTitle && !inGroup ? el('span', {class: 'badge'}, item.courseTitle) : null,
          isTest ? el('span', {class: `badge test-mode-badge${item.live ? ' live' : ''}`},
            icon('test', 'line-icon'), item.live ? 'Live Test' : 'Mock Test') : null),
        el('p', {class: 'manage-date'}, isTest ? icon('calendar', 'line-icon') : null,
          el('span', {class: 'manage-date-label'}, key === 'freeTests' && !item.published ? 'Unpublished' : 'Published'), ' ',
          el('time', {datetime: (type.date || (row => row.createdAt))(item) || ''}, formatDate((type.date || (row => row.createdAt))(item)))),
        el('ul', {class: 'manage-details'}, type.details(item).filter(detail => !(inGroup && detail === item.courseTitle))
          .map((detail, index) => el('li', {},
          isTest ? icon(index === 0 ? 'test' : 'profile', 'line-icon') : null, detail))),
        type.text?.(item) ? el('p', {class: 'manage-text muted'}, type.text(item)) : null),
      manageActions, isTest && removal.blocked ? remove : null, rowFeedback);
    const groupedByCourse = active === 'courses' || active === 'materials' ||
      active === 'schedules';
    const summaryTitle = active === 'courses' || active === 'schedules' || active === 'materials' ?
      item.title : item.courseTitle || 'Unassigned course';
    const article = groupedByCourse ?
      el('details', {class: `manage-item${isTest ? ' manage-test-item' : ''}`},
        el('summary', {class: 'manage-course-summary'}, summaryTitle),
        manageBody) :
      isTest ? el('details', {class: 'manage-item manage-test-item'},
        el('summary', {class: 'manage-course-summary manage-test-summary'},
          el('span', {class: 'manage-test-summary-title'}, item.title),
          el('span', {class: `badge test-mode-badge${item.live ? ' live' : ''}`},
            item.live ? 'Live Test' : 'Mock Test')),
        manageBody) :
        el('article', {class: 'manage-item'}, manageBody);
    if (groupedByCourse || isTest) {
      const cardKey = `${active}:${item.id}`;
      article.open = expandedCard === cardKey || openEditor === item.id;
      article.addEventListener('toggle', () => {
        expandedCard = article.open ? cardKey : expandedCard === cardKey ? null : expandedCard;
      });
    }
    if (isTest) {
      const results = iconAction(button('', 'secondary'), 'progress', 'View Results');
      const pdf = iconAction(button('', 'secondary'), 'download', 'Export PDF');
      results.addEventListener('click', () => run(results, rowFeedback, async () => {
        const result = await api(`/admin/tests/${idPart(item.id)}/results`, {ctx, auth: true});
        const summary = el('div', {class: 'result-table'}, el('h4', {}, `${result.results.length} submissions`),
          ...result.results.map(row => el('article', {class: 'result-table-row'},
            el('div', {class: 'result-student'},
              el('strong', {}, row.name || 'Student'),
              el('span', {}, row.phone || 'Phone unavailable')),
            el('div', {class: 'result-value'},
              el('strong', {}, `${row.score}/${row.maxMarks || 0}`),
              el('span', {}, 'marks')),
            el('time', {class: 'result-date', datetime: row.createdAt || ''},
              formatDate(row.createdAt)))));
        manageBody.querySelector('.result-table')?.remove();
        manageBody.append(summary);
        say(rowFeedback, '');
      }, 'Loading results…'));
      pdf.addEventListener('click', () => run(pdf, rowFeedback, async () => {
        say(rowFeedback, downloadMessage(await savePdfDownload(ctx, `/admin/tests/${idPart(item.id)}/results.pdf`,
          `${item.title} - Student Results`, 'student-results-register-v1')));
      }, 'Preparing PDF…'));
      article.querySelector('.manage-actions').append(results, pdf);
    }
    if (key === 'courses' || isTest) {
      const visible = item.isVisible !== false;
      const toggle = button(visible ? 'HIDE' : 'SHOW', 'secondary');
      toggle.setAttribute('aria-label', `${visible ? 'Hide' : 'Show'} ${item.title}`);
      toggle.addEventListener('click', () => run(toggle, rowFeedback, async () => {
        await api(`/admin/published/${key === 'courses' ? 'courses' : 'tests'}/${idPart(item.id)}/visibility`,
          {ctx, auth: true, method: 'PATCH', json: {isVisible: !visible}});
        await reload();
      }, 'Updating visibility…'));
      article.querySelector('.manage-actions').append(toggle);
    }
    edit.addEventListener('click', () => {
      say(feedback, '');
      openEditor = item.id;
      expandedCard = `${active}:${item.id}`;
      editView.open(editor(type, item));
    });
    return article;
  }
  function editor(type, item) {
    const key = item._key || active;
    const {fields, values, replacement} = type.edit(item);
    const covers = ctx.publishingMedia && ['courses', 'books', 'physicalBooks'].includes(key) ?
      coverPicker(ctx, {existing: item.images, required: false}) : null;
    const expiry = ctx.publishingMedia && key === 'courses' ?
      el('input', {type: 'date', required: item.expiresOn ? '' : null, value: item.expiresOn || ''}) : null;
    const save = button('Save Changes', null, 'submit');
    const cancel = button('Cancel', 'secondary');
    cancel.setAttribute('data-edit-cancel', '');
    const editFeedback = status();
    const form = el('form', {class: 'manage-editor'}, el('h4', {}, `Edit ${type.noun.replace(/\b\w/g, letter => letter.toUpperCase())}`), fields,
      expiry ? field('Course Expiry Date', expiry, 'Access ends after this date, India time.') : null,
      covers ? coverGallery(item, 'manage-cover-gallery') : null, covers?.node,
      el('div', {class: 'actions'}, save, cancel), editFeedback);
    cancel.addEventListener('click', () => { openEditor = null; editView.close(); });
    bindForm(form, save, editFeedback, async () => {
      const patch = await values();
      const images = await covers?.upload();
      let result;
      if (replacement?.file.files[0] && replacement.kind === 'book') {
        const query = new URLSearchParams({title: patch.title, subject: patch.subject, chapter: patch.chapter});
        if (images) query.set('images', images.join(','));
        result = await api(`/admin/courses/${idPart(item.course)}/books/${idPart(item.id)}?${query}`,
          {ctx, auth: true, method: 'PUT', binary: replacement.file.files[0]});
      } else if (replacement?.file.files[0] && replacement.kind === 'video') {
        result = await uploadChapterVideo({ctx, coursePath: `/admin/courses/${idPart(item.course)}`,
          placement: {title: patch.title, subject: patch.subject, chapter: patch.chapter,
            ...(item.folderId ? {folderId: item.folderId} : {}), replaceId: item.id},
          file: replacement.file.files[0],
          post: (path, body) => api(path, {ctx, auth: true, method: 'POST', ...body})});
      } else {
        result = await api(`/admin/published/${key === 'freeTests' ? 'tests' : key}/${idPart(item.id)}`, {ctx, auth: true, method: 'PUT',
          json: {...patch, images, expiresOn: expiry?.value || undefined}});
      }
      say(feedback, result?.warning || `“${item.title}” was updated.`, Boolean(result?.warning));
      await reload();
      openEditor = null;
      editView.close();
      onChange?.(key);
    }, 'Saving changes…');
    return form;
  }
  async function reload() {
    const result = await api('/admin/published', {ctx, auth: true});
    data = Object.fromEntries(keys.map(key => [key, Array.isArray(result?.[key]) ? result[key] : []]));
    data.materials = [
      ...data.books.map(item => ({...item, _key: 'books'})),
      ...data.chapterVideos.map(item => ({...item, _key: 'chapterVideos'})),
    ].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    fillCourses();
    render();
  }
  search.addEventListener('input', render);
  courseFilter.addEventListener('change', render);
  refreshButton.addEventListener('click', () => { say(feedback, ''); load(); });
  const load = () => loadInto(body, ctx, async () => {
    await reload();
    body.replaceChildren(list);
  });
  const node = el('div', {class: 'manager'}, tabs,
    el('div', {class: 'manage-toolbar'}, search, courseFilter, refreshButton), feedback, editView.node);
  load();
  return {node, select, reload: () => reload().catch(error => {
    if (error.name !== 'AbortError') say(feedback, `Could not refresh published content: ${error.message}`, true);
  })};
}
