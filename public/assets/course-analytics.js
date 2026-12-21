import {api} from './services.js';
import {bindForm, button, el, field, formatDate, iconAction, idPart, loadInto, panel, say, status} from './ui.js?v=merge-resolved-v1';

const money = value => new Intl.NumberFormat('en-IN', {style: 'currency', currency: 'INR'}).format(value / 100);

export function courseAnalyticsPanel(ctx) {
  const searchCourses = el('input', {type: 'search', 'aria-label': 'Search courses', placeholder: 'Search courses…'});
  const course = el('select', {'aria-label': 'Select course'});
  const selectedCourse = el('p', {class: 'course-analytics-selected', role: 'status', hidden: ''});
  const search = el('input', {type: 'search', maxlength: '200', placeholder: 'User name, email or phone'});
  const from = el('input', {type: 'date'}), to = el('input', {type: 'date'});
  const pageSize = el('select', {}, ...[10, 20, 50].map(size => el('option', {value: String(size)}, String(size))));
  pageSize.value = '20';
  const apply = button('Apply Filters', null, 'submit');
  const clear = button('Clear Filters', 'secondary');
  const feedback = status();
  const report = el('div', {class: 'course-analytics-report'});
  // Records always follow the filters that were applied, not values still being typed in the panel.
  const defaults = {search: '', from: '', to: '', pageSize: '20'};
  let applied = {...defaults};
  const appliedCount = () => ['search', 'from', 'to'].filter(key => applied[key]).length;
  const filterToggle = iconAction(button('', 'secondary'), 'filter', 'Filters');
  filterToggle.classList.add('filter-toggle');
  const filterCount = el('span', {class: 'filter-count', hidden: ''});
  filterToggle.append(filterCount);
  const syncFilterBadge = () => {
    const count = appliedCount();
    filterCount.textContent = String(count);
    filterCount.hidden = count === 0;
    const label = count ? `Filters (${count} applied)` : 'Filters';
    filterToggle.setAttribute('aria-label', label);
    filterToggle.title = label;
  };
  syncFilterBadge();
  const form = el('form', {class: 'course-analytics-filters'},
    field('Search users', search), field('From date (IST)', from), field('To date (IST)', to),
    field('Rows per page', pageSize),
    el('div', {class: 'actions'}, apply, clear), feedback);
  const filterBox = el('div', {class: 'course-analytics-filterbox', hidden: ''}, form);
  const setFiltersOpen = open => {
    filterBox.hidden = !open;
    filterToggle.setAttribute('aria-expanded', String(open));
  };
  setFiltersOpen(false);
  filterToggle.addEventListener('click', () => {
    setFiltersOpen(filterBox.hidden);
    if (!filterBox.hidden) search.focus();
  });
  const toolbar = el('div', {class: 'course-analytics-toolbar', hidden: ''},
    el('h3', {}, 'Payment Records'), filterToggle);
  const node = panel('Course-Wise Analytics',
    el('div', {class: 'course-analytics-course-picker'},
      field('Search courses', searchCourses), field('Select course', course), selectedCourse),
    el('p', {class: 'muted'}, 'Revenue includes approved course payments only.'),
    toolbar, filterBox, report);
  let courses = [], page = 1, version = 0;
  const selectOptions = () => {
    const selected = course.value;
    const term = searchCourses.value.trim().toLocaleLowerCase();
    const matching = courses.filter(item => item.title.toLocaleLowerCase().includes(term));
    const selectedItem = courses.find(item => item.id === selected);
    const options = selectedItem && !matching.includes(selectedItem) ? [selectedItem, ...matching] : matching;
    course.replaceChildren(el('option', {value: ''},
      courses.length ? (term && !matching.length ? 'No matching courses' : 'Select a course') : 'No courses available'),
    ...options.map(item => el('option', {value: item.id}, item.title)));
    course.value = selectedItem ? selected : '';
    selectedCourse.textContent = selectedItem ? `Selected course: ${selectedItem.title}` : '';
    selectedCourse.hidden = !selectedItem;
  };
  searchCourses.addEventListener('input', selectOptions);
  const load = () => {
    const current = ++version;
    if (!course.value) {
      toolbar.hidden = true;
      setFiltersOpen(false);
      report.replaceChildren(el('p', {class: 'empty'},
        courses.length ? 'Select a course to view its analytics.' : 'No courses are available for analytics.'));
      return;
    }
    toolbar.hidden = false;
    const query = new URLSearchParams({search: applied.search, from: applied.from, to: applied.to,
      page: String(page), pageSize: applied.pageSize});
    loadInto(report, ctx, async () => {
      const result = await api(`/admin/courses/${idPart(course.value)}/analytics?${query}`, {ctx, auth: true});
      if (!ctx.current() || current !== version) return;
      const summary = result.summary;
      const cards = el('div', {class: 'grid'}, ...[
        ['Course Name', result.course.title], ['Total Users Purchased', String(summary.users)],
        ['Total Successful Purchases', String(summary.successfulPurchases)], ['Total Revenue', money(summary.grossRevenue)],
        ['Average Revenue Per Purchase', money(summary.averageRevenue)],
      ].map(([label, value]) => el('article', {class: 'panel'}, el('h3', {}, label), el('strong', {}, value))));
      const table = el('table', {class: 'course-analytics-table'},
        el('thead', {}, el('tr', {}, ...['User Name', 'Email', 'Phone', 'Course Name', 'Purchase Date', 'Amount Paid',
          'Payment Status', 'Transaction ID'].map(label => el('th', {scope: 'col'}, label)))),
        el('tbody', {}, ...result.purchases.map(row => el('tr', {},
            ...[row.name || 'Not provided', row.email || 'Not provided', row.phone || 'Not provided', row.courseName,
              row.date ? formatDate(row.date) : 'Not recorded', money(row.amount), `${row.status}${row.duplicate ? ' — Duplicate transaction (excluded)' : ''}`,
              row.transactionId || 'Not recorded'].map(value => el('td', {}, value))))));
      const previous = button('Previous page', 'secondary'), next = button('Next page', 'secondary');
      previous.disabled = page <= 1;
      next.disabled = page >= result.pages;
      previous.addEventListener('click', () => { page--; load(); });
      next.addEventListener('click', () => { page++; load(); });
      const filtered = appliedCount();
      report.replaceChildren(cards, el('p', {class: 'muted'},
        `${filtered ? `${filtered} filter${filtered === 1 ? '' : 's'} applied. ` : ''}Summary follows the current filters. Average is revenue per successful purchase. Duplicate transaction references are excluded from totals.`),
        result.purchases.length ? el('div', {class: 'course-analytics-scroll', tabindex: '0',
          role: 'region', 'aria-label': 'Course purchase records'}, table) :
          el('p', {class: 'empty'}, 'No payment records match these filters.'),
        el('div', {class: 'actions'}, previous, el('span', {}, `Page ${page} of ${result.pages} · ${result.total} records`), next));
    });
  };
  course.addEventListener('change', () => { page = 1; selectOptions(); load(); });
  bindForm(form, apply, feedback, async () => {
    applied = {search: search.value.trim(), from: from.value, to: to.value, pageSize: pageSize.value};
    page = 1;
    syncFilterBadge();
    setFiltersOpen(false);
    load();
  });
  clear.addEventListener('click', () => {
    search.value = from.value = to.value = '';
    pageSize.value = defaults.pageSize;
    applied = {...defaults};
    page = 1;
    syncFilterBadge();
    say(feedback, 'Filters cleared.');
    load();
  });
  return {node, reload: () => loadInto(report, ctx, async () => {
    courses = await api('/admin/courses', {ctx, auth: true});
    searchCourses.disabled = !courses.length;
    course.disabled = !courses.length;
    selectOptions();
    load();
  })};
}
