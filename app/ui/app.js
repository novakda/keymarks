const { invoke } = window.__TAURI__.core;
const $ = (id) => document.getElementById(id);
const q = $('q');
const list = $('list');
const panel = $('panel');
const status = $('status');
const importBtn = $('import');
// Virtual scrolling: fixed row heights; only rows near the viewport exist in the DOM.
const ROW_H = { cards: 50, table: 26 };
const BUFFER = 15; // rows rendered beyond each edge of the viewport

let ids = [];              // every matching bookmark id, in display order
const cache = new Map();   // id -> bookmark, for rows fetched so far
let total = 0;
let cursor = 0;            // index in ids of the focused item
let anchor = 0;            // start of a Shift range
let selected = new Set();  // bookmark ids
let editing = null;        // bookmark shown in the form
let chips = [];            // its keywords while editing
let dirty = false;
let seq = 0;
let version = null;
let narrowed = [];         // keyword dictionary for the current search
let dictionary = [];       // every keyword (autocomplete, tag state)
// Explorer style: the tree shows folders only; with the search empty, the list shows the
// selected folder's bookmarks and notes in folder order.
const ROOT = 1;
let folders = [];          // every folder, root first, then by parent and position
let folder = ROOT;         // the selected folder
let treeSel = new Set();   // folders Ctrl/Shift-selected in the tree, with `folder` (FLD-06)
// The Duplicate URLs view (SAVD-10, Ctrl+D): the list shows the store's duplicate groups instead.
let dupView = false;
let dupGroup = new Map();  // id -> its group's index, while dupView
// The Dead Links view (SAVD-09, Ctrl+L): bookmarks whose last link check found them gone.
let deadView = false;
// The properties panel shows the selected folder (title and note, NOTE-02) while the tree has
// focus, and the selected bookmark once the list does.
let folderPanel = false;
try { folder = Number(localStorage.getItem('folder')) || ROOT; } catch {}

// View and search preferences: read from localStorage, copied to settings.json on every
// change (the app seeds localStorage from it at startup), so they travel with that file.
// Storage may be unavailable, so never depend on it.
const savePrefs = () => { try { invoke('save_ui_prefs', { prefs: { ...localStorage } }).catch(() => {}); } catch {} };
savePrefs(); // also carries over preferences kept by versions before 0.8
const DEFAULT_OPTS = { mode: 'all', partial: true, fields: ['title', 'url', 'keywords', 'description', 'notes', 'folder'], match_case: false, sort: [], in_folder: false };
let opts = { ...DEFAULT_OPTS };
try { opts = { ...DEFAULT_OPTS, ...JSON.parse(localStorage.getItem('searchOptions') || '{}') }; } catch {}

// View: card list or Powermarks-style table with chosen columns.
// Display menu: dates as the date, date and time, or relative ("3 days ago").
let dateFormat = 'date';
let ratingColours = false;
try {
  dateFormat = localStorage.getItem('date-format') || dateFormat;
  ratingColours = localStorage.getItem('rating-colours') === '1';
} catch {}
const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
const UNITS = [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]];
function date(t) {
  if (!t) return '';
  const d = new Date(t * 1000);
  if (dateFormat === 'datetime') return d.toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
  if (dateFormat !== 'relative') return d.toLocaleDateString();
  const s = t - Date.now() / 1000;
  const [unit, len] = UNITS.find(([, n]) => Math.abs(s) >= n) ?? ['second', 1];
  return relative.format(Math.round(s / len), unit);
}
function rate(row, b) {
  row.classList.toggle('rated', ratingColours && b?.rating > 0);
  if (b?.rating) row.style.setProperty('--rating', b.rating);
}
const shortUrl = (u) => u.replace(/^(https?|ftp):\/\/(www\.)?/i, '');
const stars = (r) => (r > 0 ? '★'.repeat(Math.ceil(r / 2)) + ' ' : '');
// Notes are items without a URL: marked, and never opened.
const isNote = (b) => b?.kind === 'note';
const noteMark = (b) => (isNote(b) ? '✎ ' : '');
// Link-check results as shown to people (symbol + words; the symbol alone marks cards).
const CHECK_LABELS = {
  ok: '✓ OK', changed: '◆ Changed', not_found: '✗ Not found', server_not_found: '✗ Site not found',
  bad_url: '✗ Bad URL', forbidden: '⛔ Blocked', unauthorized: '🔒 Needs login', rate_limited: '⏳ Rate limited',
  server_error: '⚠ Server error', client_error: '⚠ Error', no_response: '⚠ No response',
  network_error: '⚠ Network error', redirect_error: '⚠ Redirect loop', skipped: '– Not a web page',
};
let waiting = new Set(); // queued in the running link check
let checkEnded = true;
function checkLabel(b) {
  if (waiting.has(b.id)) return '◌ Waiting';
  if (!b.check_enabled) return '– Off';
  if (!b.check_status) return '';
  const label = CHECK_LABELS[b.check_status] ?? b.check_status;
  return b.http_status && !['ok', 'changed'].includes(b.check_status) ? `${label} (${b.http_status})` : label;
}
const checkMark = (b) => (waiting.has(b.id) || (b.check_enabled && b.check_status && b.check_status !== 'ok') ? checkLabel(b).split(' ')[0] + ' ' : '');
const COLUMNS = [
  { id: 'title', label: 'Title', width: '34%', cell: (b) => noteMark(b) + checkMark(b) + stars(b.rating) + (b.title || b.url) },
  { id: 'url', label: 'URL', width: '24%', cell: (b) => shortUrl(b.url) },
  { id: 'keywords', label: 'Keywords', width: '18%', cell: (b) => b.keywords },
  { id: 'description', label: 'Description', width: '20%', cell: (b) => b.description },
  { id: 'notes', label: 'Notes', width: '16%', cell: (b) => b.notes },
  { id: 'added', label: 'Added', width: '7em', cell: (b) => date(b.added), desc: true },
  { id: 'last_visited', label: 'Last visited', width: '7em', cell: (b) => date(b.last_visited), desc: true },
  { id: 'last_modified', label: 'Last modified', width: '7em', cell: (b) => date(b.last_modified), desc: true },
  { id: 'last_checked', label: 'Last checked', width: '7em', cell: (b) => date(b.last_checked), desc: true },
  { id: 'visits', label: 'Visits', width: '4.5em', cell: (b) => String(b.visits), num: true, desc: true },
  { id: 'rating', label: 'Rating', width: '4.5em', cell: (b) => (b.rating ? String(b.rating) : 'NR'), num: true, desc: true },
  { id: 'check_status', label: 'Status', width: '9em', cell: checkLabel },
  { id: 'schedule', label: 'Schedule', width: '7em', cell: (b) => b.schedule ?? 'Manual' },
  { id: 'folder', label: 'Folder', width: '14%', cell: (b) => folderPath(b.folder_id) },
];
let view = 'cards';
let shownCols = ['title', 'url', 'keywords', 'added', 'visits', 'rating'];
try {
  view = localStorage.getItem('view') || view;
  shownCols = JSON.parse(localStorage.getItem('columns') || 'null') || shownCols;
} catch {}
const tablewrap = $('tablewrap');

const say = (text) => { status.textContent = text; };
const fail = (what) => (e) => say(`${what} failed: ${e}`);
const words = (s) => s.split(/[\s,]+/).filter(Boolean);
// Keywords as Powermarks allows them (same rule as the store): these characters separate
// keywords, and a '.' stays only inside a word.
const keywordWords = (s) => s.split(/[\s<>/\\!&*%+=?,|^(){}[\]:;~]+/).map((w) => w.replace(/^\.+|\.+$/g, '')).filter(Boolean);
// Search terms without operators, for "is this keyword already in the query?".
const terms = (s) => s.split(/[\s&|!()]+/).map((w) => w.replace(/\.+$/, '')).filter((w) => w && !/^\.(and|or|not)$/i.test(w));
const lower = (s) => s.toLocaleLowerCase();

// ---- data -------------------------------------------------------------------

// aria-busy is "true" while any search or user action is in flight (assistive tech, and the
// e2e tests wait on it). A counter, because actions overlap: a save includes a refresh.
let busy = 0;
async function busyWhile(work) {
  busy++;
  document.body.ariaBusy = 'true';
  try {
    return await work();
  } finally {
    if (--busy === 0) document.body.ariaBusy = 'false';
  }
}
const busyAware = (fn) => (...args) => busyWhile(() => fn(...args));

function refresh(options) {
  const mine = ++seq;
  return busyWhile(() => runRefresh(mine, options));
}

async function runRefresh(mine, { keepSelection = true } = {}) {
  let n, found, v, kw, hist;
  try {
    [n, found, v, kw, hist] = await Promise.all([
      invoke('count'), dupView ? invoke('duplicate_groups') : deadView ? invoke('dead_links') : invoke('search_ids', { query: q.value, opts: scoped() }), invoke('data_version'),
      invoke('keywords', { query: q.value, opts: scoped() }), invoke('history'),
    ]);
  } catch (e) {
    if (mine !== seq) return;
    // Bad syntax: say why and keep showing the last good results.
    q.setAttribute('aria-invalid', 'true');
    say(`Search: ${e}`);
    return;
  }
  if (mine !== seq) return; // a newer search already rendered
  q.removeAttribute('aria-invalid');
  showHistory(hist);
  const cursorId = ids[cursor];
  total = n;
  if (dupView) {
    dupGroup = new Map(found.flatMap((g, n) => g.map((id) => [id, n])));
    found = found.flat();
  }
  ids = found;
  version = v;
  narrowed = kw;
  cache.clear(); // rows may have changed; visible ones are refetched below
  const present = new Set(ids);
  selected = keepSelection ? new Set([...selected].filter((id) => present.has(id))) : new Set();
  cursor = Math.max(0, keepSelection ? ids.indexOf(cursorId) : 0);
  if (!keepSelection) scroller().scrollTop = 0;
  if (pendingReveal !== null && ids.includes(pendingReveal)) {
    selected = new Set([pendingReveal]);
    cursor = anchor = ids.indexOf(pendingReveal);
    pendingReveal = null;
    folderPanel = false; // a new or revealed item: show it, not the folder
    revealCursor();
  }
  if (selected.size === 0 && ids.length) selected.add(ids[cursor]);
  await fetchRows([...ids.slice(...windowRange()), ...ids.slice(0, TRAY_RESULTS), ...selected, ids[cursor]]);
  if (mine !== seq) return;
  render();
  renderKeywords();
  updateTray();
}

// The tray menu lists the top results of the current search, like the original's.
const TRAY_RESULTS = 15;
let trayItems = '';
function updateTray() {
  const items = ids.slice(0, TRAY_RESULTS).filter((id) => cache.has(id)).map((id) => [id, cache.get(id).title || cache.get(id).url]);
  const key = JSON.stringify(items);
  if (key === trayItems) return;
  trayItems = key;
  invoke('set_tray_results', { items }).catch(() => {});
}

// The search options plus the selected folder. The store lists the folder while the search
// is empty; a search covers the whole collection, or the folder and below when scoped (FIND-08).
const scoped = () => ({ ...opts, folder });
const searching = () => !!q.value.trim();

function renderScope() {
  const b = $('scope');
  b.ariaPressed = String(!!opts.in_folder);
  b.textContent = opts.in_folder ? `In “${folderName(folder)}”` : 'Everywhere';
}

function toggleScope() {
  opts = { ...opts, in_folder: !opts.in_folder };
  saveOpts();
  renderScope();
  if (searching()) refresh({ keepSelection: false }); else render();
}
$('scope').onclick = toggleScope;
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey || e.key.toLowerCase() !== 'f') return;
  e.preventDefault();
  toggleScope();
});

async function fetchRows(wanted) {
  const missing = [...new Set(wanted)].filter((id) => id !== undefined && !cache.has(id));
  if (!missing.length) return;
  for (const b of await invoke('get_bookmarks', { ids: missing })) cache.set(b.id, b);
}

async function refreshDictionary() {
  dictionary = await invoke('keywords', { query: '', opts: {} });
  // Tagged keywords first, then most used: the order autocomplete shows them in.
  const sorted = [...dictionary].sort((a, b) => (b.tagged - a.tagged) || (b.count - a.count));
  $('kw-options').replaceChildren(...sorted.map((k) => new Option(k.keyword)));
}

// Live refresh: the browser extension writes through another process.
setInterval(async () => {
  if (dirty || document.hidden) return;
  const v = await invoke('data_version').catch(() => version);
  if (v === version) return;
  // An extension add may have made the New Item Folder; don't redraw under an inline rename.
  if (!$('tree').querySelector('.naming')) await refreshFolders();
  await refreshDictionary();
  refresh();
}, 1500);

// ---- bookmark list ----------------------------------------------------------

const scroller = () => (view === 'table' ? tablewrap : list);

/** [first, end) indexes of ids worth rendering for the current scroll position. */
function windowRange() {
  const el = scroller();
  const h = ROW_H[view];
  const first = Math.max(0, Math.floor(el.scrollTop / h) - BUFFER);
  return [first, Math.min(ids.length, first + Math.ceil(el.clientHeight / h) + 2 * BUFFER)];
}

// Titles come from imported files and web pages: textContent only, never innerHTML.
function render() {
  renderRows();
  renderPanel();
  $('dup-bar').hidden = !dupView;
  renderSaved();
  if (deadView) {
    return say(ids.length
      ? `Dead Links: ${ids.length} bookmark${ids.length === 1 ? '' : 's'} whose last check found them gone (4xx, no such site, bad URL) · Del deletes · Check selected rechecks · Esc returns`
      : 'Dead Links: none. Bookmarks show here once a link check finds them gone. Esc returns.');
  }
  if (dupView) {
    return say(dupGroup.size
      ? `Duplicate URLs: ${new Set(dupGroup.values()).size} groups, ${ids.length} bookmarks · Merge or Keep resolves the focused one's group · Ctrl+D leaves`
      : 'Duplicate URLs: none. (Settings › Duplicates says which differences don\'t count.) Ctrl+D leaves.');
  }
  say(total === 0
    ? 'No bookmarks yet. Use Import… to bring them in from your browsers or a Powermarks database.'
    : `${ids.length} matching${!searching() ? ` in “${folderName(folder)}”` : opts.in_folder ? ` in “${folderName(folder)}” and below` : ''} · ${total} bookmarks · ${selected.size} selected · Enter opens · Del deletes`);
}

function renderRows() {
  if (view === 'table') renderTable(); else renderCards();
}

let scrollQueued = false;
function onScroll() {
  if (scrollQueued) return;
  scrollQueued = true;
  requestAnimationFrame(async () => {
    scrollQueued = false;
    renderRows(); // placeholders first, so scrolling never waits on the database
    const before = cache.size;
    await fetchRows(ids.slice(...windowRange()));
    if (cache.size !== before) renderRows();
  });
}

/** Scroll just enough to show the cursor row. */
function revealCursor() {
  const el = scroller();
  const h = ROW_H[view];
  const head = view === 'table' ? $('table-head').offsetHeight : 0;
  const top = cursor * h;
  if (top < el.scrollTop) el.scrollTop = top;
  else if (top + h + head > el.scrollTop + el.clientHeight) el.scrollTop = top + h + head - el.clientHeight;
}

function spacer(tag, height, colspan) {
  const el = document.createElement(tag);
  el.className = 'spacer';
  el.ariaHidden = 'true';
  if (tag === 'tr') {
    const td = document.createElement('td');
    td.colSpan = colspan;
    td.style.height = `${height}px`;
    el.append(td);
  } else {
    el.style.height = `${height}px`;
  }
  return el;
}

// Column widths the user dragged, in px (per machine). Until then the defaults share the width.
let colWidths = {};
try { colWidths = JSON.parse(localStorage.getItem('col-widths') || '{}'); } catch {}
function applyColWidths(cols) {
  [...$('table-cols').children].forEach((col, n) => { col.style.width = colWidths[cols[n].id] ? `${colWidths[cols[n].id]}px` : cols[n].width; });
  const all = cols.every((c) => colWidths[c.id]);
  $('table').style.width = all ? `${cols.reduce((sum, c) => sum + colWidths[c.id], 0)}px` : '';
  $('table').style.minWidth = all ? '0' : '';
}
function startColResize(e, cols, c) {
  e.preventDefault();
  e.stopPropagation();
  // Freeze every column at its current width, so only the dragged one changes.
  [...$('table-head').children].forEach((th, n) => { colWidths[cols[n].id] = th.offsetWidth; });
  const x0 = e.clientX, w0 = colWidths[c.id];
  const move = (m) => { colWidths[c.id] = Math.max(40, Math.round(w0 + m.clientX - x0)); applyColWidths(cols); };
  const up = () => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', up);
    try { localStorage.setItem('col-widths', JSON.stringify(colWidths)); savePrefs(); } catch {}
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
}

// Double-click a divider (VIEW-02): the column fits its widest cell.
// ponytail: measures the rendered rows only (the list is virtualised); fine for a glance-fit.
function fitColumn(cols, c) {
  const n = cols.indexOf(c);
  const ths = [...$('table-head').children];
  ths.forEach((th, i) => { colWidths[cols[i].id] = th.offsetWidth; });
  const cells = [...$('table-body').querySelectorAll('tr.vrow')].map((tr) => tr.children[n]).filter(Boolean);
  const btn = ths[n].querySelector('button');
  colWidths[c.id] = Math.max(40, btn.scrollWidth + 16, ...cells.map((td) => td.scrollWidth + 2));
  applyColWidths(cols);
  try { localStorage.setItem('col-widths', JSON.stringify(colWidths)); savePrefs(); } catch {}
}

// Drag a header onto another to move the column there (order kept with the shown columns).
// Pointer events rather than HTML drag and drop, which the webview keeps for dropped files.
function startColMove(e, c) {
  if (e.button !== 0) return;
  const x0 = e.clientX;
  let moving = false;
  const target = (ev) => document.elementFromPoint(ev.clientX, 10 + $('table-head').getBoundingClientRect().top)?.closest('#table-head th');
  const move = (m) => {
    if (!moving && Math.abs(m.clientX - x0) < 6) return;
    moving = true;
    document.querySelectorAll('#table-head th').forEach((th) => th.classList.toggle('drop', th === target(m)));
  };
  const up = (u) => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', up);
    if (!moving) return; // a plain click sorts
    addEventListener('click', (k) => k.stopPropagation(), { capture: true, once: true }); // not a sort
    const to = target(u)?.dataset.col;
    if (to && to !== c.id) {
      shownCols = shownCols.filter((id) => id !== c.id);
      shownCols.splice(shownCols.indexOf(to) + (u.clientX - x0 > 0 ? 1 : 0), 0, c.id);
      try { localStorage.setItem('columns', JSON.stringify(shownCols)); savePrefs(); } catch {}
    }
    render();
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
}

function renderTable() {
  const cols = [...shownCols, ...(deadView && !shownCols.includes('folder') ? ['folder'] : [])].map((id) => COLUMNS.find((c) => c.id === id)).filter(Boolean);
  $('table-cols').replaceChildren(...cols.map(() => document.createElement('col')));
  applyColWidths(cols);
  $('table-head').replaceChildren(...cols.map((c) => {
    const th = document.createElement('th');
    th.scope = 'col';
    th.dataset.col = c.id;
    th.onpointerdown = (e) => startColMove(e, c);
    const level = opts.sort.findIndex((k) => k.column === c.id);
    th.ariaSort = level === 0 ? (opts.sort[0].desc ? 'descending' : 'ascending') : 'none';
    const btn = document.createElement('button');
    btn.textContent = c.label;
    if (level >= 0) {
      const mark = document.createElement('span');
      mark.className = level ? 'sort2' : '';
      mark.textContent = (opts.sort[level].desc ? ' ▼' : ' ▲') + (level ? '2' : '');
      btn.append(mark);
    }
    btn.title = c.nosort ? 'Drag to move the column' : 'Click to sort (again to reverse, a third time to clear) · Drag to move the column';
    if (!c.nosort) btn.onclick = () => sortBy(c);
    const grip = document.createElement('span');
    grip.className = 'grip';
    grip.title = 'Drag to resize; double-click to fit the widest cell; Ctrl+double-click to reset all columns';
    grip.onpointerdown = (e) => startColResize(e, cols, c);
    grip.ondblclick = (e) => {
      if (!e.ctrlKey) { fitColumn(cols, c); return; }
      colWidths = {};
      try { localStorage.removeItem('col-widths'); savePrefs(); } catch {}
      applyColWidths(cols);
    };
    th.append(btn, grip);
    return th;
  }));
  const [a, z] = windowRange();
  const h = ROW_H.table;
  const body = [];
  if (a > 0) body.push(spacer('tr', a * h, cols.length));
  for (let i = a; i < z; i++) {
    const b = cache.get(ids[i]);
    const tr = document.createElement('tr');
    tr.className = 'vrow';
    tr.ariaSelected = String(selected.has(ids[i]));
    tr.classList.toggle('sel', selected.has(ids[i]));
    tr.classList.toggle('cut', isCut('bookmarks', ids[i]));
    tr.classList.toggle('dupodd', dupView && dupGroup.get(ids[i]) % 2 === 1);
    tr.classList.toggle('cursor', i === cursor);
    tr.classList.toggle('note', isNote(b));
    rate(tr, b);
    tr.append(...cols.map((c) => {
      const td = document.createElement('td');
      td.textContent = b ? c.cell(b) : (c.id === 'title' ? '…' : '');
      td.title = td.textContent;
      if (c.num) td.className = 'num';
      return td;
    }));
    tr.dataset.i = i;
    tr.onpointerdown = (e) => startRowDrag(e, i);
    tr.onclick = (e) => select(i, e);
    tr.ondblclick = () => open(ids[i]);
    tr.oncontextmenu = (e) => { e.preventDefault(); showBookmarkMenu(e, i); };
    body.push(tr);
  }
  if (z < ids.length) body.push(spacer('tr', (ids.length - z) * h, cols.length));
  $('table-body').replaceChildren(...body);
}

// Like Powermarks: the new column sorts first and the previous one breaks ties.
function sortBy(c) {
  const [first] = opts.sort;
  if (first?.column === c.id) {
    if (first.desc === !!c.desc) first.desc = !first.desc; // second click: reverse
    else opts.sort.shift(); // third click: back to relevance
  } else {
    opts.sort = [{ column: c.id, desc: !!c.desc }, ...(first ? [first] : [])];
  }
  saveOpts();
  refresh();
}

function renderCards() {
  const [a, z] = windowRange();
  const h = ROW_H.cards;
  const items = [];
  if (a > 0) items.push(spacer('li', a * h));
  for (let i = a; i < z; i++) {
    const b = cache.get(ids[i]);
    const li = document.createElement('li');
    li.className = 'vrow';
    li.role = 'option';
    li.ariaSelected = String(selected.has(ids[i]));
    li.classList.toggle('sel', selected.has(ids[i]));
    li.classList.toggle('cut', isCut('bookmarks', ids[i]));
    li.classList.toggle('dupodd', dupView && dupGroup.get(ids[i]) % 2 === 1);
    li.classList.toggle('cursor', i === cursor);
    li.classList.toggle('note', isNote(b));
    rate(li, b);
    const title = document.createElement('div');
    title.className = 'title';
    title.textContent = b ? noteMark(b) + checkMark(b) + stars(b.rating) + (b.title || b.url) : '…';
    const meta = document.createElement('div');
    meta.className = 'meta';
    // A search result also says where it is.
    meta.textContent = b ? [searching() && folderPath(b.folder_id), b.keywords, isNote(b) ? (b.notes.split('\n')[0] || 'Note') : b.url].filter(Boolean).join(' · ') : '';
    li.append(title, meta);
    li.dataset.i = i;
    li.onpointerdown = (e) => startRowDrag(e, i);
    li.onclick = (e) => select(i, e);
    li.ondblclick = () => open(ids[i]);
    li.oncontextmenu = (e) => { e.preventDefault(); showBookmarkMenu(e, i); };
    items.push(li);
  }
  if (z < ids.length) items.push(spacer('li', (ids.length - z) * h));
  list.replaceChildren(...items);
}

function setView(v) {
  view = v;
  try { localStorage.setItem('view', v); savePrefs(); } catch {}
  list.hidden = v === 'table';
  tablewrap.hidden = v !== 'table';
  $('cols').hidden = v !== 'table';
  $('view-cards').ariaPressed = String(v === 'cards');
  $('view-table').ariaPressed = String(v === 'table');
  revealCursor();
  render();
  onScroll(); // fetch whatever the new view shows
}

$('d-rating').checked = ratingColours;
$('d-dates').value = dateFormat;
$('d-rating').onchange = (e) => {
  ratingColours = e.target.checked;
  try { localStorage.setItem('rating-colours', ratingColours ? '1' : '0'); savePrefs(); } catch {}
  renderRows();
};
$('d-dates').onchange = (e) => {
  dateFormat = e.target.value;
  try { localStorage.setItem('date-format', dateFormat); savePrefs(); } catch {}
  renderRows();
};

$('cols-menu').replaceChildren(...COLUMNS.map((c) => {
  const label = document.createElement('label');
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.value = c.id;
  box.checked = shownCols.includes(c.id);
  box.disabled = c.id === 'title';
  box.onchange = () => {
    shownCols = box.checked ? [...shownCols, c.id] : shownCols.filter((id) => id !== c.id); // keeps the user's order
    try { localStorage.setItem('columns', JSON.stringify(shownCols)); savePrefs(); } catch {}
    render();
  };
  label.append(box, c.label);
  return label;
}));
$('view-cards').onclick = () => setView('cards');
$('view-table').onclick = () => setView('table');
list.addEventListener('scroll', onScroll);
tablewrap.addEventListener('scroll', onScroll);
addEventListener('resize', onScroll);

async function select(i, { ctrlKey = false, metaKey = false, shiftKey = false } = {}) {
  if (ids[i] === undefined || !(await confirmDiscard())) return;
  const id = ids[i];
  if (shiftKey) {
    const [a, b] = [Math.min(anchor, i), Math.max(anchor, i)];
    if (!(ctrlKey || metaKey)) selected.clear();
    ids.slice(a, b + 1).forEach((x) => selected.add(x));
  } else if (ctrlKey || metaKey) {
    selected.has(id) ? selected.delete(id) : selected.add(id);
    anchor = i;
  } else {
    selected = new Set([id]);
    anchor = i;
  }
  cursor = i;
  folderPanel = false;
  revealCursor();
  if (!(ctrlKey || metaKey || shiftKey)) try { localStorage.setItem('item', String(id)); savePrefs(); } catch {} // FLD-09
  await fetchRows([id]); // the properties panel needs it
  if (!(ctrlKey || metaKey || shiftKey)) track(id);
  render();
}

// Tracking (FLD-14, Compass F10 "Track Both Panes"): off by default. On, the tree follows
// the selected bookmark's folder without changing the list. Skipped during a folder-scoped
// search, where the tree's folder is the scope and moving it would change the results.
let tracking = false;
try { tracking = localStorage.getItem('trackTree') === '1'; } catch {}
function setTracking(on) {
  tracking = on;
  $('track-tree').setAttribute('aria-checked', String(on));
  try { localStorage.setItem('trackTree', on ? '1' : '0'); savePrefs(); } catch {}
  say(`Tree tracking ${on ? 'on: the tree follows the selected bookmark' : 'off'}`);
}
function track(id) {
  const b = cache.get(id);
  if (!tracking || !b || b.folder_id === folder || (opts.in_folder && searching())) return;
  openAbove(b.folder_id);
  setFolder(b.folder_id, { load: false });
}
/** Expand the folders above a folder so it shows in the tree. */
function openAbove(id) {
  for (let f = folders.find((x) => x.id === id); f?.parent_id; f = folders.find((x) => x.id === f.parent_id)) {
    const p = folders.find((x) => x.id === f.parent_id);
    if (p.id !== ROOT && p.folded) setFolded(p, false);
  }
}
$('track-tree').onclick = () => setTracking(!tracking);
document.addEventListener('keydown', (e) => {
  if (e.key !== 'F10') return;
  e.preventDefault(); // F10 would otherwise focus the webview's menu
  setTracking(!tracking);
});
$('track-tree').setAttribute('aria-checked', String(tracking));

function onListKeys(e) {
  const page = Math.max(1, Math.floor(scroller().clientHeight / ROW_H[view]) - 1);
  const moves = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page, End: Infinity, Home: -Infinity };
  const inList = e.target === list || e.target === tablewrap;
  if (e.key in moves && (inList || e.key.startsWith('Arrow') || e.key.startsWith('Page'))) {
    const i = Math.max(0, Math.min(ids.length - 1, cursor + moves[e.key]));
    select(i, { shiftKey: e.shiftKey });
  } else if (e.key === 'Enter') {
    if (ids[cursor] !== undefined) open(ids[cursor], { newWindow: e.shiftKey });
  } else if (e.key === 'a' && (e.ctrlKey || e.metaKey) && inList) {
    ids.forEach((x) => selected.add(x));
    render();
  } else if ((e.ctrlKey || e.metaKey) && ['+', '=', '-'].includes(e.key)) {
    changeRating([...selected], e.key === '-' ? -1 : 1);
  } else if (e.key.toLowerCase() === 'm' && (e.ctrlKey || e.metaKey) && !e.shiftKey && inList) {
    openMovePicker({ bookmarks: ids.filter((id) => selected.has(id)) });
  } else if (e.key === 'c' && (e.ctrlKey || e.metaKey) && inList) {
    copyUrls(ids.filter((id) => selected.has(id)));
  } else if (e.key === 'x' && (e.ctrlKey || e.metaKey) && inList) {
    cut(ids.filter((id) => selected.has(id)));
  } else if (e.key === 'v' && (e.ctrlKey || e.metaKey) && inList) {
    if (cutMark) pasteCut(folder, afterSel());
    else addFromClipboard();
  } else if (e.key.toLowerCase() === 'l' && (e.ctrlKey || e.metaKey) && e.shiftKey) {
    if (ids[cursor] !== undefined) reveal(ids[cursor], { inFolder: true });
  } else if (e.key === 'Delete' && inList) {
    remove([...selected]);
  } else return;
  e.preventDefault();
}

async function open(id, { newWindow = false } = {}) {
  if (isNote(cache.get(id))) { say('A note has no link to open.'); return; }
  try {
    await invoke(newWindow ? 'open_bookmark_new_window' : 'open_bookmark', { id });
    refresh(); // visit count changed
  } catch (e) { say(String(e)); }
}

// ---- check schedules (names come from Settings; "" = checked only when asked) -------

let scheduleNames = [];
async function refreshScheduleNames() {
  scheduleNames = await invoke('schedule_names').catch(() => []);
}
refreshScheduleNames();
function fillScheduleSelect(select, current) {
  const names = [...scheduleNames];
  // A schedule no longer in Settings still shows, so it isn't silently dropped.
  if (current && !names.some((n) => n.toLowerCase() === current.toLowerCase())) names.push(current);
  select.replaceChildren(new Option('Only when I ask', ''), ...names.map((n) => new Option(n, n)));
  select.value = names.find((n) => n.toLowerCase() === (current ?? '').toLowerCase()) ?? '';
}
const setSchedule = busyAware(async (toSet, schedule) => {
  try {
    const n = await invoke('set_schedule', { ids: toSet, schedule });
    await refresh();
    say(`${n} bookmark${n === 1 ? '' : 's'} ${schedule ? `on the ${schedule} schedule` : 'checked only when you ask'}. (Ctrl+Z undoes)`);
  } catch (e) { fail('Schedule')(e); }
});
let schedIds = [];
async function openScheduleDialog(chosen) {
  if (!chosen.length || !(await confirmDiscard())) return;
  schedIds = chosen;
  $('sd-label').textContent = `Schedule for ${chosen.length === 1 ? 'this bookmark' : `${chosen.length} bookmarks`}`;
  fillScheduleSelect($('sd-schedule'), cache.get(chosen[0])?.schedule);
  $('sched-dlg').showModal();
}
$('sched-form').addEventListener('submit', (e) => {
  e.preventDefault();
  $('sched-dlg').close();
  setSchedule(schedIds, $('sd-schedule').value);
});

// Powermarks' Add Common Keywords: the same words onto every selected bookmark, one undo
// step. The same dialog removes keywords from them.
let addKwIds = [];
let kwRemove = false;
async function openAddKeywords(chosen, remove = false) {
  if (!chosen.length || !(await confirmDiscard())) return;
  addKwIds = chosen;
  kwRemove = remove;
  const which = chosen.length === 1 ? 'this bookmark' : `${chosen.length} bookmarks`;
  $('addkw-title').textContent = remove ? 'Remove keywords' : 'Add keywords';
  $('ak-label').textContent = remove ? `Keywords to remove from ${which}` : `Keywords to add to ${which}`;
  $('ak-submit').textContent = remove ? 'Remove' : 'Add';
  $('ak-words').value = '';
  $('addkw-dlg').showModal();
  $('ak-words').focus();
}
$('addkw-form').addEventListener('submit', busyAware(async (e) => {
  e.preventDefault();
  try {
    const n = await invoke(kwRemove ? 'remove_keywords' : 'add_keywords', { ids: addKwIds, words: $('ak-words').value });
    $('addkw-dlg').close();
    dirty = false;
    await refreshDictionary();
    await refresh();
    say(`Keywords ${kwRemove ? 'removed from' : 'added to'} ${n} bookmark${n === 1 ? '' : 's'}. (Ctrl+Z undoes)`);
  } catch (err) { fail(kwRemove ? 'Remove keywords' : 'Add keywords')(err); }
}));

// Powermarks' Mark Visited: counts a visit without opening the pages.
const markVisited = busyAware(async (chosen) => {
  try {
    const n = await invoke('mark_visited', { ids: chosen });
    await refresh();
    say(`Marked ${n} bookmark${n === 1 ? '' : 's'} visited.`);
  } catch (err) { fail('Mark visited')(err); }
});

// Powermarks' Fetch (F7): the pages' titles and descriptions replace the bookmarks', their
// keywords are added. One undo step.
const fetchNow = busyAware(async (toFetch) => {
  if (!toFetch.length) return say('Select the bookmarks to fetch first.');
  if (!(await confirmDiscard())) return;
  say(`Fetching ${toFetch.length} page${toFetch.length === 1 ? '' : 's'}…`);
  try {
    const [changed, added] = await invoke('fetch_now', { ids: toFetch });
    dirty = false;
    await refreshDictionary();
    await refresh();
    say(changed ? `Name and description updated for ${changed} bookmark${changed === 1 ? '' : 's'}, ${added} keyword${added === 1 ? '' : 's'} added. (Ctrl+Z undoes)` : 'Nothing new on the page.');
  } catch (e) { fail('Fetch')(e); }
});

// Ctrl+Plus / Ctrl+Minus: one step up or down the 0-10 scale, one undo step for all.
const changeRating = busyAware(async (toRate, by) => {
  if (!toRate.length || !(await confirmDiscard())) return;
  try {
    await invoke('change_rating', { ids: toRate, by });
    dirty = false;
    await refresh();
    say(`Rating ${by > 0 ? 'raised' : 'lowered'} for ${toRate.length} bookmark${toRate.length === 1 ? '' : 's'}. (Ctrl+Z undoes)`);
  } catch (e) { fail('Rating')(e); }
});

async function remove(toDelete, { ask: asking = true } = {}) {
  if (!toDelete.length) return;
  const one = cache.get(toDelete[0]);
  const what = toDelete.length === 1 ? `"${one?.title || one?.url || 'this bookmark'}"` : `${toDelete.length} bookmarks`;
  if (asking && !(await ask(`Delete ${what}? (Ctrl+Z undoes it.)`))) return;
  try {
    const n = await invoke('delete_bookmarks', { ids: toDelete });
    dirty = false;
    selected.clear();
    await refreshDictionary();
    await refresh();
    say(`Deleted ${n} bookmark${n === 1 ? '' : 's'}.`);
  } catch (e) { fail('Delete')(e); }
}

// URLs as text and as HTML links (titles kept when pasted into a document or mail).
async function copyUrls(chosen) {
  if (!chosen.length) return false;
  try {
    await invoke('copy_bookmarks', { ids: chosen });
  } catch (e) { fail('Copy')(e); return false; }
  say(chosen.length === 1 ? 'URL copied.' : `${chosen.length} URLs copied.`);
  return true;
}

// Explorer-style Cut (ITEM-15): Ctrl+X marks (dims) the items, Paste (Ctrl+V) on a folder
// moves them there as one undo step; nothing is removed without a Paste. Esc clears the mark.
// Bookmarks cut also go on the clipboard as URLs, for pasting into other apps.
let cutMark = null; // { folders: [...], bookmarks: [...] }
const isCut = (kind, id) => !!cutMark?.[kind].includes(id);
async function cut(chosen) {
  if (!chosen.length) return;
  await copyUrls(chosen);
  markCut({ folders: [], bookmarks: chosen });
}
function markCut(what) {
  cutMark = what;
  render();
  renderTree();
  say(`Cut ${describe(what)}: Paste (Ctrl+V) on a folder moves ${what.folders.length + what.bookmarks.length === 1 ? 'it' : 'them'} there; Esc cancels.`);
}
function clearCut() {
  if (!cutMark) return false;
  cutMark = null;
  render();
  renderTree();
  say('Cut cancelled.');
  return true;
}
// FLD-03: new bookmarks, notes and pastes land right after the selected bookmark (the store
// ignores an anchor outside the target folder: the item goes last).
const afterSel = () => (selected.has(ids[cursor]) ? ids[cursor] : null);
async function pasteCut(to, after = null) {
  const what = cutMark;
  cutMark = null;
  await moveItems(what, to, after === null ? null : { folder: false, id: after, after: true });
  renderTree();
}
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !cutMark || document.querySelector('dialog[open]') || e.target.closest('input, textarea, select, [contenteditable]')) return;
  if (!$('bctx').hidden || !$('fctx').hidden) return; // Esc closes the menu first
  clearCut();
}, true);

// Right-click a bookmark: it joins the selection (or replaces it, like Explorer).
async function showBookmarkMenu(e, i) {
  if (!selected.has(ids[i])) await select(i);
  if (!selected.has(ids[i])) return; // unsaved edits kept the old selection
  const m = $('bctx');
  const many = selected.size > 1;
  $('bctx-title').textContent = many ? `${selected.size} bookmarks` : (cache.get(ids[i])?.title || cache.get(ids[i])?.url || '');
  const on = [...selected].every((id) => cache.get(id)?.check_enabled);
  m.querySelector('[data-act=checking]').textContent = on ? 'Turn link checking off' : 'Turn link checking on';
  m.querySelector('[data-act=pin]').hidden = many;
  m.querySelector('[data-act=reveal]').hidden = many;
  m.querySelector('[data-act=copy]').textContent = many ? 'Copy URLs (Ctrl+C)' : 'Copy URL (Ctrl+C)';
  m.hidden = false;
  m.style.left = `${Math.min(e.clientX, innerWidth - m.offsetWidth - 4)}px`;
  m.style.top = `${Math.min(e.clientY, innerHeight - m.offsetHeight - 4)}px`;
  m.querySelector('button').focus();
}

$('bctx').addEventListener('click', async (e) => {
  const act = e.target.dataset?.act;
  if (!act) return;
  $('bctx').hidden = true;
  const chosen = ids.filter((id) => selected.has(id)); // in list order
  if (act === 'open') chosen.forEach((id) => open(id));
  else if (act === 'open-new') chosen.forEach((id) => open(id, { newWindow: true }));
  else if (act === 'copy') copyUrls(chosen);
  else if (act === 'cut') cut(chosen);
  else if (act === 'move') openMovePicker({ bookmarks: chosen });
  else if (act === 'reveal') reveal(chosen[0], { inFolder: true });
  else if (act === 'check') startCheck(chosen);
  else if (act === 'fetch') fetchNow(chosen);
  else if (act === 'addkw') openAddKeywords(chosen);
  else if (act === 'rmkw') openAddKeywords(chosen, true);
  else if (act === 'similar') findSimilar(cache.get(ids[cursor]));
  else if (act === 'visited') markVisited(chosen);
  else if (act === 'schedule') openScheduleDialog(chosen);
  else if (act === 'checking') setCheckEnabled(chosen, e.target.textContent.endsWith('on'));
  else if (act === 'pin') $('pin-link').click();
  else if (act === 'export') {
    $('export-open').click();
    document.querySelector('input[name=ex-scope][value=selected]').checked = true;
  } else if (act === 'delete') remove(chosen);
});
document.addEventListener('click', (e) => { if (!$('bctx').contains(e.target)) $('bctx').hidden = true; });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('bctx').hidden = true; });

// ---- pane splitters (widths kept per machine) -------------------------------------

function placeSplitters() {
  const top = document.querySelector('header').offsetHeight, bottom = document.querySelector('footer').offsetHeight;
  const left = document.querySelector('nav').getBoundingClientRect().right, right = panel.getBoundingClientRect().left;
  for (const [id, x] of [['split-left', left], ['split-right', right]]) Object.assign($(id).style, { top: `${top}px`, bottom: `${bottom}px`, left: `${x}px` });
}
try {
  for (const side of ['left', 'right']) {
    const w = localStorage.getItem(`pane-${side}`);
    if (w) document.body.style.setProperty(`--${side}`, `${w}px`);
  }
} catch {}
for (const side of ['left', 'right']) {
  const bar = $(`split-${side}`);
  bar.onpointerdown = (e) => {
    bar.setPointerCapture(e.pointerId);
    bar.classList.add('drag');
    bar.onpointermove = (m) => {
      const w = Math.round(Math.max(140, Math.min(innerWidth * 0.45, side === 'left' ? m.clientX : innerWidth - m.clientX)));
      document.body.style.setProperty(`--${side}`, `${w}px`);
      placeSplitters();
    };
  };
  bar.onpointerup = bar.onlostpointercapture = () => {
    if (!bar.onpointermove) return;
    bar.onpointermove = null;
    bar.classList.remove('drag');
    try { localStorage.setItem(`pane-${side}`, parseInt(getComputedStyle(document.body).getPropertyValue(`--${side}`))); savePrefs(); } catch {}
    onScroll(); // more or fewer rows may fit
  };
  bar.ondblclick = () => {
    document.body.style.removeProperty(`--${side}`);
    try { localStorage.removeItem(`pane-${side}`); savePrefs(); } catch {}
    placeSplitters();
  };
}
addEventListener('resize', placeSplitters);
placeSplitters();

// ---- undo / redo ----------------------------------------------------------------

function showHistory({ undo, redo }) {
  for (const [id, label, verb] of [['undo', undo, 'Undo'], ['redo', redo, 'Redo']]) {
    $(id).disabled = !label;
    const key = id === 'undo' ? 'Ctrl+Z' : 'Ctrl+Y';
    $(id).title = label ? `${verb}: ${label} (${key})` : `Nothing to ${verb.toLowerCase()} (${key})`;
  }
}

async function runHistory(which) {
  if (!(await confirmDiscard())) return;
  try {
    const name = await invoke(which);
    await refreshFolders(); // filing steps change the tree
    await refreshDictionary();
    await refresh();
    say(name ? `${which === 'undo' ? 'Undid' : 'Redid'}: ${name}` : `Nothing to ${which}.`);
  } catch (e) { fail(which === 'undo' ? 'Undo' : 'Redo')(e); }
}

$('undo').onclick = () => runHistory('undo');
$('redo').onclick = () => runHistory('redo');
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  // Inside text fields Ctrl+Z is the field's own text undo.
  if (e.target.closest('input, textarea, select, [contenteditable]')) return;
  const key = e.key.toLowerCase();
  if (key === 'z' && !e.shiftKey) runHistory('undo');
  else if (key === 'y' || (key === 'z' && e.shiftKey)) runHistory('redo');
  else return;
  e.preventDefault();
});

// ---- link checking ----------------------------------------------------------------

async function setCheckEnabled(toChange, enabled) {
  try {
    await invoke('set_check_enabled', { ids: toChange, enabled });
    await refresh();
  } catch (e) { fail('Change link checking')(e); }
}

// body[data-checking] is "true" while a batch runs (the e2e test waits on it too).
document.body.dataset.checking = 'false';
// `toCheck` null means every bookmark with link checking on (Powermarks' Force Status Check, F8).
async function startCheck(toCheck) {
  if (toCheck && !toCheck.length) return say('Select the bookmarks to check first (or use Check shown).');
  const question = !toCheck ? 'Check the links of every bookmark that has link checking on?' : toCheck.length > 200 ? `Check ${toCheck.length.toLocaleString()} links?` : '';
  if (question && !(await ask(`${question}\n\nThis contacts every one of those websites, a few at a time; it can take a while. You can cancel at any point.`))) return;
  document.body.dataset.checking = 'true'; // before any await, so watchers never see a gap
  checkEnded = false;
  try {
    const queued = await invoke('start_check', { ids: toCheck });
    if (checkEnded) return; // a small batch can finish before this reply arrives
    waiting = new Set(queued);
    render();
    showCheckBar({ done: 0, total: queued.length, counts: {} });
  } catch (e) {
    document.body.dataset.checking = 'false';
    fail('Link check')(e);
  }
}

function showCheckBar(p) {
  const running = !p.finished;
  $('check-selected').hidden = running;
  $('check-shown').hidden = running;
  $('check-cancel').hidden = !running;
  $('check-pause').hidden = !running;
  if (!running) setPaused(false);
  const problems = Object.entries(p.counts)
    .filter(([k]) => !['ok', 'changed', 'skipped'].includes(k))
    .reduce((n, [, v]) => n + v, 0);
  $('check-progress').textContent = running
    ? `${document.body.dataset.paused === 'true' ? 'Paused at' : 'Checking'} ${p.done}/${p.total}${problems ? ` · ${problems} problem${problems === 1 ? '' : 's'}` : ''}${p.counts.changed ? ` · ${p.counts.changed} changed` : ''}`
    : '';
}

let checkRefresh = null;
window.__TAURI__.event.listen('check-progress', async ({ payload: p }) => {
  p.recent?.forEach((id) => waiting.delete(id));
  if (p.finished) { waiting.clear(); checkEnded = true; }
  renderRows(); // waiting marks; the results themselves come with the next refresh
  showCheckBar(p);
  if (!p.finished) {
    // Show results as they come in, at most every 1.5 s and never over unsaved edits.
    if (!checkRefresh) checkRefresh = setTimeout(() => { checkRefresh = null; if (!dirty) refresh(); }, 1500);
    return;
  }
  clearTimeout(checkRefresh);
  checkRefresh = null;
  if (!dirty) await refresh();
  const parts = Object.entries(p.counts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${v} ${(CHECK_LABELS[k] ?? k).replace(/^\S+ /, '').toLowerCase()}`);
  let msg = p.offline ? 'Stopped: you seem to be offline.'
    : `${p.scheduled ? 'Scheduled check: ' : ''}${p.cancelled ? 'Cancelled after' : 'Checked'} ${p.done} link${p.done === 1 ? '' : 's'}${parts.length ? `: ${parts.join(', ')}` : ''}.`;
  if (p.repaired) msg += ` Updated ${p.repaired} moved URL${p.repaired === 1 ? '' : 's'} (Ctrl+Z undoes).`;
  if (p.error) msg += ` Error: ${p.error}`;
  say(msg);
  document.body.dataset.checking = 'false';
});

$('check-selected').onclick = () => startCheck([...selected]);
$('check-shown').onclick = () => startCheck(ids);
$('check-cancel').onclick = () => invoke('cancel_check');
// Pause stops new links from being started; the few under way finish.
function setPaused(paused) {
  document.body.dataset.paused = String(paused);
  $('check-pause').textContent = paused ? 'Resume' : 'Pause';
  $('check-progress').textContent = $('check-progress').textContent.replace(paused ? /^Checking/ : /^Paused at/, paused ? 'Paused at' : 'Checking');
}
$('check-pause').onclick = () => {
  const paused = document.body.dataset.paused !== 'true';
  invoke('pause_check', { paused }).then(() => setPaused(paused), fail('Pause'));
};
// Ctrl+T works everywhere, including the search box (it means nothing while typing).
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 't') {
    e.preventDefault();
    startCheck([...selected]);
  } else if (e.key === 'F7') {
    e.preventDefault();
    fetchNow([...selected]);
  } else if (e.key === 'F8') {
    e.preventDefault();
    startCheck(null);
  }
});
$('check-all').onclick = () => startCheck(null);
function showKeys() {
  if ($('keys-dlg').open) return;
  invoke('get_settings').then((st) => {
    $('keys-hotkey').textContent = st.hotkey || '(none)';
    $('keys-cliphotkey').textContent = st.clipboard_hotkey || '(none)';
  }, () => {});
  $('keys-dlg').showModal();
}
$('keys-open').onclick = showKeys;
document.addEventListener('keydown', (e) => {
  if (e.key === 'F1') { e.preventDefault(); showKeys(); }
  else if (e.key === 'F5' && !e.ctrlKey && !e.altKey && !e.shiftKey) { e.preventDefault(); refreshAll(); }
});

/** Refresh (VIEW-04, F5): the page must not reload; re-read the folders and keywords and run the
 *  current query again, keeping the selection. */
const refreshAll = busyAware(async () => {
  try {
    await Promise.all([refreshFolders(), refreshDictionary()]);
    await refresh();
    say('Refreshed.');
  } catch (e) { fail('Refresh')(e); }
});
showCheckBar({ finished: true, counts: {} });

// ---- settings -------------------------------------------------------------------

$('settings-open').onclick = async () => {
  try {
    const s = await invoke('get_settings');
    $('s-autostart').checked = s.autostart;
    $('s-minimized').checked = s.start_minimized;
    $('s-close').checked = s.close_to_tray;
    $('s-hotkey').value = s.hotkey;
    $('s-cliphotkey').value = s.clipboard_hotkey;
    $('s-repair').checked = s.repair_moved_urls;
    $('s-fast').value = s.fast_add_keywords;
    $('s-scheduled').checked = s.scheduled_checks;
    $('s-newwin').checked = s.open_new_window;
    $('s-hideopen').checked = s.hide_after_open;
    $('s-hidemin').checked = s.hide_when_minimized;
    $('s-folderkw').checked = s.folder_keywords;
    $('s-track').checked = tracking;
    // The store's New Item Folder is the oldest marked one; none yet means a root-level "New" on the first add.
    const inbox = Math.min(...folders.filter((f) => f.new_items).map((f) => f.id));
    $('s-newitems').replaceChildren(
      ...(inbox === Infinity ? [new Option('(none yet: a “New” folder is made at the top on the first add)', '', true, true)] : []),
      ...visibleFolders(true).map(([f]) => new Option(folderPath(f.id), f.id, f.id === inbox, f.id === inbox)));
    for (const [k, id] of URL_RULES) $(id).checked = !!s.url_rules?.[k];
    $('s-schedules').value = s.schedules;
    $('s-error').textContent = '';
    $('settings').showModal();
  } catch (e) { fail('Settings')(e); }
};

// Settings > Duplicates (SYS-12): the store's `UrlRules` switches and their checkboxes.
const URL_RULES = [['protocol', 's-url-protocol'], ['www', 's-url-www'], ['trailing_slash', 's-url-slash'], ['host_case', 's-url-case'], ['port', 's-url-port']];

// Record the pressed combination instead of free text, e.g. "Ctrl+Alt+P".
const recordHotkey = (e) => {
  if (e.key === 'Tab') return;
  e.preventDefault();
  if ((e.key === 'Backspace' || e.key === 'Delete') && !e.ctrlKey && !e.altKey) { e.target.value = ''; return; }
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return;
  const key = e.code.startsWith('Key') ? e.code.slice(3) : e.code.startsWith('Digit') ? e.code.slice(5) : e.key.length === 1 ? e.key.toUpperCase() : e.code;
  const mods = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super'].filter(Boolean);
  e.target.value = [...mods, key].join('+');
};
$('s-hotkey').addEventListener('keydown', recordHotkey);
$('s-cliphotkey').addEventListener('keydown', recordHotkey);

$('s-save').onclick = busyAware(async () => {
  const settings = {
    close_to_tray: $('s-close').checked,
    start_minimized: $('s-minimized').checked,
    hotkey: $('s-hotkey').value.trim(),
    clipboard_hotkey: $('s-cliphotkey').value.trim(),
    repair_moved_urls: $('s-repair').checked,
    fast_add_keywords: $('s-fast').value.trim(),
    scheduled_checks: $('s-scheduled').checked,
    open_new_window: $('s-newwin').checked,
    hide_after_open: $('s-hideopen').checked,
    hide_when_minimized: $('s-hidemin').checked,
    folder_keywords: $('s-folderkw').checked,
    url_rules: Object.fromEntries(URL_RULES.map(([k, id]) => [k, $(id).checked])),
    schedules: $('s-schedules').value,
  };
  try {
    await invoke('save_settings', { settings, autostart: $('s-autostart').checked });
    $('settings').close();
    if ($('s-track').checked !== tracking) setTracking($('s-track').checked);
    const inbox = Number($('s-newitems').value);
    const f = folders.find((x) => x.id === inbox);
    if (f && $('s-newitems').selectedOptions[0]?.defaultSelected === false) await setInbox(f);
    await refreshScheduleNames();
    if (dupView) await refresh(); // the duplicate rules may have changed
    say('Settings saved.');
  } catch (e) { $('s-error').textContent = String(e); }
});

// The global hotkey and the tray bring the window up ready to type.
window.__TAURI__.event.listen('focus-search', () => { q.focus(); q.select(); });

// ---- backups --------------------------------------------------------------------

async function showBackups() {
  const items = await invoke('list_backups');
  const kb = (n) => `${Math.max(1, Math.round(n / 1024)).toLocaleString()} KB`;
  if (!items.length) {
    $('backup-list').replaceChildren(Object.assign(document.createElement('p'), { textContent: 'No backups yet.' }));
    return;
  }
  const table = document.createElement('table');
  const head = table.createTHead().insertRow();
  for (const h of ['Taken', 'Kind', 'Size', '']) head.append(Object.assign(document.createElement('th'), { textContent: h }));
  const body = table.createTBody();
  for (const b of items) {
    const tr = body.insertRow();
    const when = new Date(b.created * 1000).toLocaleString();
    tr.insertCell().textContent = when;
    tr.insertCell().textContent = b.kind;
    Object.assign(tr.insertCell(), { textContent: kb(b.bytes), className: 'num' });
    const btn = Object.assign(document.createElement('button'), { type: 'button', className: 'secondary', textContent: 'Restore' });
    btn.onclick = () => restoreBackup(b.name, when);
    tr.insertCell().append(btn);
  }
  $('backup-list').replaceChildren(table);
}

async function restoreBackup(name, when) {
  if (!(await confirmDiscard())) return;
  if (!(await ask(`Replace all bookmarks with the backup taken ${when}?\n\nYour current bookmarks are backed up first, so this can be reversed from this list.`))) return;
  try {
    const safety = await invoke('restore_backup', { name });
    $('backups').close();
    selected.clear();
    await refreshDictionary();
    await refreshSaved();
    await refresh({ keepSelection: false });
    say(`Restored the backup from ${when}. Previous state saved as ${safety}.`);
  } catch (e) { fail('Restore')(e); }
}

$('backups-open').onclick = async () => {
  try { await showBackups(); $('backups').showModal(); } catch (e) { fail('Backups')(e); }
};
$('backup-now').onclick = async () => {
  try { const name = await invoke('backup_now'); await showBackups(); say(`Backed up as ${name}.`); } catch (e) { fail('Backup')(e); }
};

// ---- saved searches and links (Powermarks' macros) ---------------------------------

let savedItems = [];
const MODE_NAMES = { all: 'All fields', keywords: 'Keywords only', exact: 'Exact text' };

async function refreshSaved() {
  savedItems = await invoke('saved_items');
  renderSaved();
}

function renderSaved() {
  // Built in, always first (Compass's "Duplicate URLs [n]", SAVD-10).
  const dups = Object.assign(document.createElement('li'), { id: 'dup-view', title: 'Bookmarks whose URLs are the same link · Ctrl+D' });
  dups.classList.toggle('active', dupView);
  dups.append(Object.assign(document.createElement('span'), { textContent: '⧉', ariaHidden: 'true' }),
    Object.assign(document.createElement('span'), { textContent: dupView ? `Duplicate URLs [${new Set(dupGroup.values()).size}]` : 'Duplicate URLs' }),
    Object.assign(document.createElement('span'), { className: 'n', textContent: 'Ctrl+D' }));
  dups.onclick = () => toggleDupView();
  const dead = Object.assign(document.createElement('li'), { id: 'dead-view', title: 'Bookmarks whose link check found them gone · Ctrl+L' });
  dead.classList.toggle('active', deadView);
  dead.append(Object.assign(document.createElement('span'), { textContent: '✗', ariaHidden: 'true' }),
    Object.assign(document.createElement('span'), { textContent: deadView ? `Dead Links [${ids.length}]` : 'Dead Links' }),
    Object.assign(document.createElement('span'), { className: 'n', textContent: 'Ctrl+L' }));
  dead.onclick = () => toggleDeadView();
  if (!savedItems.length) {
    $('savedlist').replaceChildren(dups, dead, Object.assign(document.createElement('li'), {
      className: 'hint', textContent: 'Save searches with ☆ and pin links from a bookmark.',
    }));
    return;
  }
  $('savedlist').replaceChildren(dups, dead, ...savedItems.map((item, i) => {
    const li = document.createElement('li');
    li.title = (item.kind === 'link' ? item.url : item.query) + ' · click to run, right-click for more';
    const icon = document.createElement('span');
    icon.textContent = item.kind === 'link' ? '🔗' : '🔍';
    icon.ariaHidden = 'true';
    const name = document.createElement('span');
    name.textContent = item.name;
    li.append(icon, name);
    if (i < 9) li.append(Object.assign(document.createElement('span'), { className: 'n', textContent: `Alt+${i + 1}` }));
    li.onclick = () => runSaved(item);
    li.oncontextmenu = (e) => { e.preventDefault(); showSavedMenu(e, item, li); };
    return li;
  }));
}

async function runSaved(item) {
  if (item.kind === 'link') {
    try { await invoke('open_link', { url: item.url }); say(`Opened ${item.name}.`); } catch (e) { fail('Open')(e); }
    return;
  }
  if (!(await confirmDiscard())) return;
  let o = {};
  try { o = JSON.parse(item.options || '{}'); } catch {}
  opts = { ...opts, mode: o.mode ?? 'all', fields: o.fields ?? DEFAULT_OPTS.fields, match_case: !!o.match_case, partial: o.partial ?? true };
  saveOpts();
  applyOptsToUi();
  q.value = item.query;
  await refresh({ keepSelection: false });
  say(`Saved search "${item.name}": ${ids.length} matching.`);
}

async function toggleDupView(on = !dupView) {
  if (!(await confirmDiscard())) return;
  dupView = on;
  deadView = false;
  await refresh({ keepSelection: false });
}

async function toggleDeadView(on = !deadView) {
  if (!(await confirmDiscard())) return;
  deadView = on;
  dupView = false;
  await refresh({ keepSelection: false });
}
document.addEventListener('keydown', (e) => {
  const ctrlL = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'l';
  const esc = e.key === 'Escape' && deadView && !document.querySelector('dialog[open]') && !e.target.closest('input, textarea, select, [contenteditable]');
  if (!ctrlL && !esc) return;
  if (ctrlL && e.target.closest('input, textarea, select, [contenteditable]')) return;
  e.preventDefault();
  toggleDeadView(ctrlL ? undefined : false);
});

// Merge: the focused bookmark takes the others' keywords and fills its empty fields from
// them; Keep: the others are just deleted. Either way one undo step (Ctrl+Z).
async function resolveDuplicates(merge) {
  const keep = ids[cursor];
  if (!dupView || keep === undefined) return;
  try {
    const n = await invoke('merge_duplicates', { keep, merge });
    await refreshDictionary();
    await refresh();
    say(`${merge ? 'Merged' : 'Deleted'} ${n} duplicate${n === 1 ? '' : 's'} of “${cache.get(keep)?.title || 'the focused bookmark'}”. Ctrl+Z undoes it.`);
  } catch (e) { fail('Duplicates')(e); }
}
$('dup-merge').onclick = busyAware(() => resolveDuplicates(true));
$('dup-keep').onclick = busyAware(() => resolveDuplicates(false));
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'd') return;
  if (e.target.closest('input, textarea, select, [contenteditable]')) return;
  e.preventDefault();
  toggleDupView();
});

// One dialog for saving/editing both kinds. `item.id` 0 means new.
let savedDraft = null;
function openSavedDialog(item) {
  savedDraft = item;
  const link = item.kind === 'link';
  $('saved-title').textContent = `${item.id ? 'Edit' : 'Save'} ${link ? 'link' : 'search'}`;
  $('sv-value-label').textContent = link ? 'URL' : 'Search';
  $('sv-name').value = item.name;
  $('sv-value').value = link ? item.url : item.query;
  let o = {};
  try { o = JSON.parse(item.options || '{}'); } catch {}
  $('sv-mode').textContent = link ? '' : `Mode: ${MODE_NAMES[o.mode ?? 'all']}${o.mode === 'exact' ? ` in ${(o.fields ?? []).join(', ')}${o.match_case ? ', match case' : ''}` : ''}`;
  $('sv-error').textContent = '';
  $('saved-dlg').showModal();
  $('sv-name').select();
}

async function submitSaved() {
  const item = { ...savedDraft, name: $('sv-name').value };
  if (item.kind === 'link') item.url = $('sv-value').value; else item.query = $('sv-value').value;
  try {
    await invoke('save_item', { item });
    $('saved-dlg').close();
    await refreshSaved();
    say(`Saved "${item.name.trim()}".`);
  } catch (e) { $('sv-error').textContent = String(e); }
}

$('saved-form').addEventListener('submit', (e) => { e.preventDefault(); submitSaved(); });

$('save-search').onclick = () => {
  if (!q.value.trim()) return say('Type a search first, then save it with ☆.');
  const { mode, fields, match_case, partial } = opts;
  openSavedDialog({ id: 0, kind: 'search', name: q.value.trim(), query: q.value, options: JSON.stringify({ mode, fields, match_case, partial }), url: '' });
};

let menuSaved = null;
function showSavedMenu(e, item, li) {
  menuSaved = item;
  hideMenu();
  li.classList.add('active');
  const m = $('sctx');
  $('sctx-title').textContent = item.name;
  m.hidden = false;
  m.style.left = `${Math.min(e.clientX, innerWidth - m.offsetWidth - 4)}px`;
  m.style.top = `${Math.min(e.clientY, innerHeight - m.offsetHeight - 4)}px`;
  m.querySelector('button').focus();
}

function hideSavedMenu() {
  $('sctx').hidden = true;
  document.querySelectorAll('#savedlist li.active').forEach((x) => x.classList.remove('active'));
}

$('sctx').addEventListener('click', busyAware(async (e) => {
  const act = e.target.dataset?.act;
  const item = menuSaved;
  if (!act || !item) return;
  hideSavedMenu();
  try {
    if (act === 'run') await runSaved(item);
    else if (act === 'edit') openSavedDialog(item);
    else if (act === 'up' || act === 'down') { await invoke('move_saved_item', { id: item.id, by: act === 'up' ? -1 : 1 }); await refreshSaved(); }
    else if (act === 'delete' && (await ask(`Delete the saved ${item.kind} "${item.name}"?`))) { await invoke('delete_saved_item', { id: item.id }); await refreshSaved(); say(`Deleted "${item.name}".`); }
  } catch (err) { fail('Saved item')(err); }
}));
document.addEventListener('click', (e) => { if (!$('sctx').contains(e.target)) hideSavedMenu(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') hideSavedMenu();
  // Alt+1…9 run the first nine saved items (Powermarks gave each macro a hotkey).
  if (e.altKey && !e.ctrlKey && /^[1-9]$/.test(e.key) && savedItems[Number(e.key) - 1]) {
    e.preventDefault();
    runSaved(savedItems[Number(e.key) - 1]);
  }
});

// ---- folder tree (Explorer style: folders only; the list shows the selected one) -----

const folderName = (id) => folders.find((f) => f.id === id)?.name ?? '';
const childFolders = (id) => folders.filter((f) => f.parent_id === id); // already in position order

async function refreshFolders() {
  folders = await invoke('folders');
  if (!folders.some((f) => f.id === folder)) setFolder(ROOT, { load: false }); // deleted elsewhere
  renderTree();
}

/** The folders the tree shows, in order, with their depth: the root is always open. */
// ponytail: renders every visible folder (no virtual scrolling): 500 open folders draw in one
// frame (~17 ms, e2e/perf.mjs, SYS-22); virtualise if trees reach thousands.
function visibleFolders(all = false) {
  const out = [];
  const walk = (f, depth) => {
    out.push([f, depth]);
    if (all || f.id === ROOT || !f.folded) childFolders(f.id).forEach((c) => walk(c, depth + 1));
  };
  const root = folders.find((f) => f.id === ROOT);
  if (root) walk(root, 0);
  return out;
}

function renderTree() {
  const tree = $('tree');
  tree.replaceChildren(...visibleFolders().map(([f, depth]) => {
    const li = document.createElement('li');
    li.role = 'treeitem';
    li.ariaLevel = String(depth + 1);
    li.ariaSelected = String(f.id === folder || treeSel.has(f.id));
    li.dataset.id = f.id;
    li.style.setProperty('--depth', depth);
    const hasKids = childFolders(f.id).length > 0;
    const open = f.id === ROOT || !f.folded;
    if (hasKids && f.id !== ROOT) li.ariaExpanded = String(open);
    const twisty = document.createElement('span');
    twisty.className = 'twisty';
    twisty.textContent = hasKids && f.id !== ROOT ? (open ? '▾' : '▸') : '';
    twisty.onclick = (e) => { e.stopPropagation(); setFolded(f, !f.folded); };
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = f.name;
    li.title = f.new_items ? `${f.name}: the New Item Folder (browser and clipboard adds land here)` : f.name;
    li.classList.toggle('inbox', !!f.new_items);
    li.classList.toggle('cut', isCut('folders', f.id));
    li.append(twisty, name);
    if (f.id !== ROOT) li.onpointerdown = (e) => { if (!e.ctrlKey && !e.metaKey && !e.shiftKey) startDrag(e, () => ({ folders: treeSel.has(f.id) ? treeChosen() : [f.id] }), f.parent_id); };
    li.onclick = (e) => { treeClick(f, e); tree.focus(); };
    li.ondblclick = () => { if (hasKids && f.id !== ROOT) setFolded(f, !f.folded); };
    li.oncontextmenu = async (e) => { e.preventDefault(); if (!treeSel.has(f.id)) await setFolder(f.id); showFolderMenu(e, f); };
    return li;
  }));
  $('tree-head').textContent = `Folders [${folders.length - 1}]`;
  renderScope();
}

/** The folders the tree selection stands for: the Ctrl/Shift-chosen ones, else the selected one. */
const treeChosen = () => (treeSel.size > 1 ? visibleFolders(true).map(([f]) => f.id).filter((id) => treeSel.has(id)) : [folder]);

/** Click in the tree: plain selects the folder; Ctrl adds or drops one; Shift takes the
 *  range of shown folders from the selected one (FLD-06). The list keeps showing `folder`. */
function treeClick(f, e) {
  if (e.ctrlKey || e.metaKey) {
    if (!treeSel.size) treeSel.add(folder);
    if (treeSel.has(f.id) && treeSel.size > 1) treeSel.delete(f.id); else treeSel.add(f.id);
  } else if (e.shiftKey) {
    const shown = visibleFolders().map(([x]) => x.id);
    const [a, b] = [shown.indexOf(folder), shown.indexOf(f.id)].sort((x, y) => x - y);
    treeSel = new Set(shown.slice(a, b + 1));
  } else { setFolder(f.id); return; }
  renderTree();
  say(`${treeSel.size} folders selected · right-click for what to do with them`);
}

/** Select a folder; the list then shows it (a search in progress is cleared, unless it is
 *  scoped to the folder: then it searches the new one). */
async function setFolder(id, { load = true } = {}) {
  if (load && !(await confirmDiscard())) return;
  const changed = id !== folder || dupView || deadView;
  if (id !== folder) try { localStorage.removeItem('item'); } catch {} // FLD-09: the item belonged to the old folder
  if (load) dupView = deadView = false;
  folder = id;
  treeSel.clear();
  try { localStorage.setItem('folder', String(id)); savePrefs(); } catch {}
  renderTree();
  if (folderPanel) renderPanel();
  $('tree').querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  if (!load) return;
  if (opts.in_folder && searching()) { if (!changed) return; }
  else if (q.value) q.value = '';
  else if (!changed) return;
  refresh({ keepSelection: false });
}

// Expand state is kept per folder in the database (FLD-08); any number change in one write (FLD-10).
function foldMany(ids, folded) {
  const want = new Set(ids);
  const change = folders.filter((f) => want.has(f.id) && f.id !== ROOT && !!f.folded !== folded);
  if (!change.length) return;
  for (const f of change) f.folded = folded;
  renderTree();
  invoke('set_folder_folded', { ids: change.map((f) => f.id), folded }).catch(fail('Saving the tree'));
  // A collapse may hide the selected folder: select the folder that now shows in its place.
  let shown = folder;
  for (let f = folders.find((x) => x.id === folder); f?.parent_id; f = folders.find((x) => x.id === f.parent_id)) {
    const p = folders.find((x) => x.id === f.parent_id);
    if (p.id !== ROOT && p.folded) shown = p.id;
  }
  if (shown !== folder) setFolder(shown);
}
const setFolded = (f, folded) => foldMany([f.id], folded);
const allFolderIds = () => folders.map((f) => f.id);
/** Tree commands (FLD-10): Expand All, Collapse All, Collapse Others (all but the path to
 *  the selected folder), and keypad * (everything below the selected folder). */
const treeCommands = {
  expandall: () => foldMany(allFolderIds(), false),
  collapseall: () => foldMany(allFolderIds(), true),
  collapseothers: () => foldMany(allFolderIds().filter((id) => !inSubtree(folder, id)), true),
  expandbelow: () => foldMany(allFolderIds().filter((id) => inSubtree(id, folder)), false),
};

// Type-ahead (FLD-15): letters jump to the next shown folder whose name starts with them;
// the same letter again cycles; a pause of a second starts over.
let typed = '';
let typedAt = 0;
const typing = () => Date.now() - typedAt < 1000;
function typeAhead(ch) {
  typed = (typing() ? typed : '') + ch.toLowerCase();
  typedAt = Date.now();
  const shown = visibleFolders().map(([f]) => f);
  const i = shown.findIndex((f) => f.id === folder);
  const cycle = [...typed].every((c) => c === typed[0]);
  const prefix = cycle ? typed[0] : typed;
  for (let k = cycle ? 1 : 0; k <= shown.length; k++) {
    const f = shown[(i + k) % shown.length];
    if (f.name.toLowerCase().startsWith(prefix)) { if (f.id !== folder) setFolder(f.id); return; }
  }
}

$('tree').addEventListener('keydown', (e) => {
  const shown = visibleFolders().map(([f]) => f);
  const i = shown.findIndex((f) => f.id === folder);
  const f = shown[i];
  if (!f) return;
  const hasKids = childFolders(f.id).length > 0;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const next = shown[Math.max(0, Math.min(shown.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
    setFolder(next.id);
  } else if (e.key === 'ArrowRight') {
    if (hasKids && f.folded && f.id !== ROOT) setFolded(f, false);
    else if (hasKids) setFolder(childFolders(f.id)[0].id);
  } else if (e.key === 'ArrowLeft') {
    if (hasKids && !f.folded && f.id !== ROOT) setFolded(f, true);
    else if (f.parent_id) setFolder(f.parent_id);
  } else if (e.key === 'Home' || e.key === 'End') {
    setFolder(shown[e.key === 'Home' ? 0 : shown.length - 1].id);
  } else if (e.key === 'Backspace') { // up one level (FLD-12); the top folder has none. A rename's input stops its keys first.
    if (f.parent_id) setFolder(f.parent_id);
  } else if (e.key === 'F2' || (e.key === ' ' && !typing())) {
    renameFolder(f);
  } else if (e.code === 'NumpadMultiply') {
    treeCommands.expandbelow();
  } else if (e.code === 'NumpadAdd' || e.code === 'NumpadSubtract') {
    if (hasKids) setFolded(f, e.code === 'NumpadSubtract');
  } else if (e.key.toLowerCase() === 'm' && (e.ctrlKey || e.metaKey) && !e.shiftKey) {
    const chosen = treeChosen();
    if (chosen.includes(ROOT)) say('The top folder can’t move.');
    else openMovePicker({ folders: chosen });
  } else if (e.key === 'Delete') {
    deleteFolders(treeChosen());
  } else if (e.key.toLowerCase() === 'x' && (e.ctrlKey || e.metaKey) && !e.shiftKey) {
    const chosen = treeChosen();
    if (chosen.includes(ROOT)) say('The top folder can’t move.');
    else markCut({ folders: chosen, bookmarks: [] });
  } else if (e.key.toLowerCase() === 'v' && (e.ctrlKey || e.metaKey) && !e.shiftKey) {
    if (cutMark) pasteCut(folder);
    else addFromClipboard();
  } else if (e.key === 'Enter') {
    scroller().focus();
  } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
    typeAhead(e.key);
  } else return;
  e.preventDefault();
});

// ---- filing: New folder, Move to folder, drag and drop (FLD-16, ITEM-16, FLD-07) --------
// Each is one undo step in the store (DATA-04); Ctrl+Z goes through runHistory.

/** A name typed in place in the tree, in a row after `row` (New folder) or over it
 *  (Rename, FLD-15): Enter or leaving keeps, Esc cancels. `keep` gets the trimmed name. */
function nameInPlace(row, { value, label, over = false }, keep) {
  const li = document.createElement('li');
  li.className = 'naming';
  li.style.setProperty('--depth', Number(row.style.getPropertyValue('--depth')) + (over ? 0 : 1));
  const input = document.createElement('input');
  input.value = value;
  input.ariaLabel = label;
  li.append(input);
  row.after(li);
  row.hidden = over;
  input.focus();
  input.select();
  let done = false;
  const finish = busyAware(async (ok) => {
    if (done) return;
    done = true;
    const name = input.value.trim();
    li.remove();
    row.hidden = false;
    $('tree').focus();
    if (ok && name) await keep(name);
  });
  input.onkeydown = (e) => {
    e.stopPropagation(); // not the tree's keys
    if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  };
  input.onblur = () => finish(true);
}

/** New folder inside `parent`, named in place in the tree (Enter keeps, Esc cancels). */
function newFolder(parent) {
  const p = folders.find((x) => x.id === parent);
  if (!p || $('tree').querySelector('li.naming')) return;
  if (parent !== ROOT && p.folded) setFolded(p, false); // show where it goes
  const row = $('tree').querySelector(`li[data-id="${parent}"]`);
  nameInPlace(row, { value: 'New folder', label: `Name of the new folder in “${p.name}”` }, async (name) => {
    try {
      const id = await invoke('create_folder', { parent, name });
      await refreshFolders();
      setFolder(id);
      say(`Folder “${name}” created. (Ctrl+Z undoes)`);
    } catch (e) { fail('New folder')(e); }
  });
}

/** Rename in place (F2 or Space in the tree, FLD-15): one undo step. */
function renameFolder(f) {
  if (f.id === ROOT) { say('The top folder can’t be renamed.'); return; }
  const row = $('tree').querySelector(`li[data-id="${f.id}"]`);
  if (!row || $('tree').querySelector('li.naming')) return;
  nameInPlace(row, { value: f.name, label: `New name for “${f.name}”`, over: true }, async (name) => {
    if (name === f.name) return;
    try {
      await invoke('rename_folder', { id: f.id, name });
      await refreshFolders();
      render();
      say(`Renamed to “${name}”. (Ctrl+Z undoes)`);
    } catch (e) { fail('Rename')(e); }
  });
}

const folderPath = (id) => {
  const parts = [];
  for (let f = folders.find((x) => x.id === id); f; f = folders.find((x) => x.id === f.parent_id)) parts.unshift(f.name);
  return parts.join(' › ');
};
/** Is folder `id` the folder `of` or inside it? */
const inSubtree = (id, of) => {
  for (let f = folders.find((x) => x.id === id); f; f = folders.find((x) => x.id === f.parent_id)) if (f.id === of) return true;
  return false;
};
const describe = ({ folders: fs = [], bookmarks = [] }) => (fs.length
  ? (fs.length > 1 ? `${fs.length} folders` : `folder “${folderName(fs[0])}”`)
  : bookmarks.length === 1 ? `“${cache.get(bookmarks[0])?.title || cache.get(bookmarks[0])?.url || 'the bookmark'}”` : `${bookmarks.length} bookmarks`);

/** Move folders or bookmarks into `to` (at the end, or beside a child of it). */
const moveItems = busyAware(async (what, to, beside = null) => {
  try {
    await invoke('move_items', { folders: what.folders ?? [], bookmarks: what.bookmarks ?? [], to, beside });
    const dest = folders.find((x) => x.id === to);
    if (what.folders?.length && dest && to !== ROOT && dest.folded) await invoke('set_folder_folded', { ids: [to], folded: false }); // show it arrive
    await refreshFolders();
    await refresh();
    say(`Moved ${describe(what)} to “${folderName(to)}”. (Ctrl+Z undoes)`);
  } catch (e) { fail('Move')(e); }
});

// Move to folder (Ctrl+M): a folder picker with type-ahead.
let moving = null;
let pick = 0;
function pickerChoices() {
  const t = $('mv-filter').value.trim().toLowerCase();
  return visibleFolders(true).map(([f]) => f)
    .filter((f) => !(moving.folders ?? []).some((m) => inSubtree(f.id, m)))
    .map((f) => [f.id, folderPath(f.id)])
    .filter(([, path]) => !t || path.toLowerCase().includes(t));
}
function renderPicker() {
  const choices = pickerChoices();
  pick = Math.max(0, Math.min(pick, choices.length - 1));
  $('mv-list').replaceChildren(...choices.map(([id, path], i) => {
    const li = document.createElement('li');
    li.role = 'option';
    li.textContent = path;
    li.dataset.id = id;
    li.ariaSelected = String(i === pick);
    li.onclick = () => { pick = i; renderPicker(); };
    li.ondblclick = () => $('move-form').requestSubmit();
    return li;
  }));
  $('mv-list').querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  $('mv-submit').disabled = !choices.length;
}
async function openMovePicker(what) {
  if (!(what.folders?.length || what.bookmarks?.length) || !(await confirmDiscard())) return;
  moving = what;
  $('move-title').textContent = `Move ${describe(what)} to`;
  $('mv-filter').value = '';
  pick = 0;
  renderPicker();
  $('move-dlg').showModal();
  $('mv-filter').focus();
}
$('mv-filter').addEventListener('input', () => { pick = 0; renderPicker(); });
$('mv-filter').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  pick += e.key === 'ArrowDown' ? 1 : -1;
  renderPicker();
});
$('move-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const choice = pickerChoices()[pick];
  if (!choice) return;
  $('move-dlg').close();
  moveItems(moving, choice[0]);
});

// Drag and drop: pointer events, as for the columns (the webview keeps HTML drag and drop
// for files dropped from Explorer). Onto a tree folder = into it; a folder near a tree
// row's top or bottom edge = before or after it; a bookmark between list rows = reorder,
// only while the list shows the folder's own order (no search, no header sort).
function startRowDrag(e, i) {
  const id = ids[i];
  // The selection if the row is in it, else just this row; in list order.
  const what = () => ({ bookmarks: selected.has(id) ? ids.filter((x) => selected.has(x)) : [id] });
  startDrag(e, what, q.value.trim() ? null : folder, null);
}

function dropTarget(m, what, from) {
  const el = document.elementFromPoint(m.clientX, m.clientY);
  const li = el?.closest('#tree li[data-id]');
  if (li) {
    const id = Number(li.dataset.id);
    const f = folders.find((x) => x.id === id);
    if (what.folders?.some((x) => inSubtree(id, x))) return null; // not into itself
    const r = li.getBoundingClientRect();
    const y = (m.clientY - r.top) / r.height;
    if (what.folders && id !== ROOT && y < 0.25) return { el: li, cls: 'drop-before', to: f.parent_id, beside: { folder: true, id, after: false } };
    // After an open folder with children would look like "into its first child": not offered.
    if (what.folders && id !== ROOT && y > 0.75 && (f.folded || !childFolders(id).length)) return { el: li, cls: 'drop-after', to: f.parent_id, beside: { folder: true, id, after: true } };
    if (id === from) return null; // already there
    return { el: li, cls: 'drop-in', to: id, beside: null };
  }
  const row = el?.closest('.vrow');
  if (row && what.bookmarks && from === folder && !q.value.trim() && !opts.sort.length) {
    const id = ids[Number(row.dataset.i)];
    if (id === undefined || what.bookmarks.includes(id)) return null;
    const r = row.getBoundingClientRect();
    const after = m.clientY > r.top + r.height / 2;
    return { el: row, cls: after ? 'drop-after' : 'drop-before', to: folder, beside: { folder: false, id, after } };
  }
  return null;
}

function startDrag(e, whatFn, from, label) {
  if (e.button !== 0 || e.target.closest('input, button')) return;
  const x0 = e.clientX;
  const y0 = e.clientY;
  let what = null;
  let drop = null;
  let ghost = null;
  const clear = () => document.querySelectorAll('.drop-in, .drop-before, .drop-after').forEach((x) => x.classList.remove('drop-in', 'drop-before', 'drop-after'));
  const end = () => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', up);
    removeEventListener('keydown', esc, true);
    clear();
    ghost?.remove();
  };
  const move = (m) => {
    if (!what) {
      if (Math.hypot(m.clientX - x0, m.clientY - y0) < 6) return;
      what = typeof whatFn === 'function' ? whatFn() : whatFn;
      ghost = document.createElement('div');
      ghost.id = 'drag-ghost';
      ghost.textContent = label ?? describe(what);
      document.body.append(ghost);
    }
    ghost.style.left = `${m.clientX + 12}px`;
    ghost.style.top = `${m.clientY + 12}px`;
    clear();
    drop = dropTarget(m, what, from);
    drop?.el.classList.add(drop.cls);
  };
  const up = () => {
    end();
    if (!what) return; // a plain click
    // The click that ends a drag is not a select. None fires if it ends on another element,
    // so the guard lasts only for this event, never eating a later real click.
    const stop = (k) => k.stopPropagation();
    addEventListener('click', stop, { capture: true, once: true });
    setTimeout(() => removeEventListener('click', stop, { capture: true }));
    if (drop) moveItems(what, drop.to, drop.beside);
  };
  const esc = (k) => { if (k.key === 'Escape') { k.stopPropagation(); what = null; end(); } };
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
  addEventListener('keydown', esc, true);
}

// Ctrl+Shift+N anywhere but a text field: a new folder in the selected one.
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey || e.key.toLowerCase() !== 'n') return;
  if (e.target.closest('input, textarea, select, [contenteditable]')) return;
  e.preventDefault();
  newFolder(folder);
});

const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** Delete the chosen folders and everything below them (ITEM-14, FLD-06): one confirm
 *  with the count, one undo step. */
const deleteFolders = busyAware(async (ids) => {
  if (ids.includes(ROOT)) { say('The top folder can’t be deleted.'); return; }
  const gone = folders.filter((f) => ids.includes(f.id));
  if (!gone.length) return;
  try {
    const [nf, nb] = await invoke('delete_counts', { ids });
    const inbox = folders.some((f) => f.new_items && ids.includes(f.id))
      ? '\n\nThe New Item Folder is among them: the next add from the browser or clipboard makes a new “New” folder.' : '';
    const what = gone.length === 1 ? `“${gone[0].name}”` : plural(gone.length, 'folder');
    if (!(await ask(`Delete ${plural(nf, 'folder')} and ${plural(nb, 'bookmark')}?\n\nThat is ${what} and everything in it. Ctrl+Z brings it all back.${inbox}`))) return;
    await invoke('delete_folders', { ids });
    const to = gone[0].parent_id;
    treeSel.clear();
    folder = to;
    await refreshFolders();
    setFolder(to, { load: false });
    await refresh({ keepSelection: false });
    say(`Deleted ${plural(nf, 'folder')} and ${plural(nb, 'bookmark')}. (Ctrl+Z undoes)`);
  } catch (e) { fail('Delete folder')(e); }
});

/** Delete Empty Folders (FLD-17): the store says which folders are empty (nothing in or below
 *  them, no folder note, never the top folder or the New Item Folder), the dialog previews the
 *  list, and Delete removes them as one undo step. */
const deleteEmptyFolders = busyAware(async () => {
  let empty;
  try { empty = await invoke('empty_folders'); } catch (e) { fail('Empty folders')(e); return; }
  if (!empty.length) { say('No empty folders.'); return; }
  const path = (id) => { const f = folders.find((x) => x.id === id); return f?.parent_id && f.parent_id !== ROOT ? `${path(f.parent_id)} › ${f.name}` : (f?.name ?? ''); };
  $('empty-sum').textContent = `${plural(empty.length, 'empty folder')} will be deleted. Ctrl+Z brings them all back.`;
  $('empty-list').replaceChildren(...empty.map((id) => Object.assign(document.createElement('li'), { textContent: path(id) })));
  const dlg = $('empty-dlg');
  dlg.returnValue = '';
  dlg.showModal();
  if (await new Promise((done) => dlg.addEventListener('close', () => done(dlg.returnValue), { once: true })) !== 'delete') return;
  try {
    const n = await invoke('delete_empty_folders');
    await refreshFolders();
    await refresh({ keepSelection: false });
    say(`Deleted ${plural(n, 'empty folder')}. (Ctrl+Z undoes)`);
  } catch (e) { fail('Delete empty folders')(e); }
});
$('tree-deleteempty').onclick = deleteEmptyFolders;

const newNote = busyAware(async (inFolder) => {
  const title = prompt(`New note in “${folderName(inFolder)}” (title):`);
  if (!title?.trim()) return;
  try {
    const id = await invoke('add_note', { folder: inFolder, title, after: afterSel() });
    await reveal(id);
    say('Note added. Write it in the Notes field.');
  } catch (e) { fail('New note')(e); }
});

let menuFolder = null;
function showFolderMenu(e, f) {
  menuFolder = f;
  const ctx = $('fctx');
  const many = treeSel.size > 1;
  $('fctx-title').textContent = many ? `${treeSel.size} folders` : f.name;
  for (const act of ['rename', 'move']) ctx.querySelector(`[data-act=${act}]`).disabled = f.id === ROOT;
  ctx.querySelector('[data-act=delete]').disabled = treeChosen().includes(ROOT);
  ctx.querySelector('[data-act=cut]').disabled = treeChosen().includes(ROOT);
  ctx.querySelector('[data-act=paste]').disabled = !cutMark;
  ctx.querySelector('[data-act=paste]').hidden = many;
  ctx.querySelector('[data-act=inbox]').disabled = !!f.new_items;
  // A multi-selection offers only what applies to all of it (FLD-06).
  for (const act of ['new', 'note', 'rename', 'sort', 'inbox']) ctx.querySelector(`[data-act=${act}]`).hidden = many;
  ctx.querySelector('[data-act=move]').disabled = treeChosen().includes(ROOT);
  ctx.hidden = false;
  ctx.style.left = `${Math.min(e.clientX, innerWidth - ctx.offsetWidth - 4)}px`;
  ctx.style.top = `${Math.min(e.clientY, innerHeight - ctx.offsetHeight - 4)}px`;
  ctx.querySelector('button').focus();
}
$('fctx').addEventListener('click', (e) => {
  const act = e.target.dataset?.act;
  const f = menuFolder;
  if (!act || !f) return;
  $('fctx').hidden = true;
  if (act === 'new') newFolder(f.id);
  else if (act === 'note') newNote(f.id);
  else if (act === 'rename') renameFolder(f);
  else if (act === 'move') openMovePicker({ folders: treeChosen() });
  else if (act === 'delete') deleteFolders(treeChosen());
  else if (act === 'cut') markCut({ folders: treeChosen(), bookmarks: [] });
  else if (act === 'paste') pasteCut(f.id);
  else if (['openall', 'check', 'addkw', 'rmkw'].includes(act)) folderBookmarks(act);
  else if (act === 'inbox') setInbox(f);
  else if (act === 'sort') openSort(f);
  else if (treeCommands[act]) treeCommands[act]();
});

/** Open all, Check links, Add or Remove keywords on every bookmark in the chosen folders
 *  and below, each once (FLD-06, VIEW-16). */
const folderBookmarks = busyAware(async (act) => {
  const chosen = treeChosen();
  let all;
  try { all = await invoke('selection_bookmarks', { folders: chosen, bookmarks: [] }); } catch (e) { fail('Folder')(e); return; }
  await fetchRows(all);
  const where = chosen.length > 1 ? `${chosen.length} folders` : `“${folderName(chosen[0])}”`;
  if (!all.length) { say(`Nothing in ${where}.`); return; }
  if (act === 'openall') {
    const links = all.filter((id) => !isNote(cache.get(id)));
    if (!links.length) { say(`No links in ${where}.`); return; }
    if (links.length > 10 && !(await ask(`Open ${links.length} bookmarks from ${where} and its subfolders in the browser?`))) return;
    for (const id of links) await invoke('open_bookmark', { id }).catch(fail('Open'));
    say(`Opened ${links.length} bookmark${links.length === 1 ? '' : 's'}.`);
    refresh();
  } else if (act === 'check') startCheck(all.filter((id) => !isNote(cache.get(id))));
  else openAddKeywords(all, act === 'rmkw');
});

// Sort folder (ORD-01..03): a one-shot rewrite of the stored order, one undo step. The
// choices are remembered for next time.
let sortFolder = null;
function openSort(f) {
  sortFolder = f;
  let o = {};
  try { o = JSON.parse(localStorage.getItem('sort-folder') || '{}'); } catch {}
  $('sort-title').textContent = `Sort “${f.name}”`;
  $('so-by').value = o.by ?? 'title';
  $('so-dir').value = o.dir ?? 'up';
  $('so-folders').value = o.folders ?? 'first';
  $('so-sub').checked = o.sub ?? true;
  $('sort-dlg').showModal();
}
$('sort-form').addEventListener('submit', busyAware(async (e) => {
  e.preventDefault();
  const o = { by: $('so-by').value, dir: $('so-dir').value, folders: $('so-folders').value, sub: $('so-sub').checked };
  try { localStorage.setItem('sort-folder', JSON.stringify(o)); savePrefs(); } catch {}
  $('sort-dlg').close();
  const f = sortFolder;
  try {
    const n = await invoke('sort_folder', { id: f.id, by: o.by, descending: o.dir === 'down', foldersAt: o.folders, recursive: o.sub });
    await refreshFolders();
    await refresh();
    say(`Sorted “${f.name}”${n > 1 ? ` and ${n - 1} folder${n === 2 ? '' : 's'} below it` : ''}. Ctrl+Z undoes it.`);
  } catch (err) { fail('Sort folder')(err); }
}));

const setInbox = busyAware(async (f) => {
  try {
    await invoke('set_new_item_folder', { id: f.id });
    await refreshFolders();
    await refresh();
    say(`New Item Folder: “${f.name}”. Browser and clipboard adds land here. (Ctrl+Z undoes)`);
  } catch (e) { fail('Set New Item Folder')(e); }
});
document.addEventListener('click', (e) => { if (!$('fctx').contains(e.target)) $('fctx').hidden = true; });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('fctx').hidden = true; });
$('new-folder').onclick = () => newFolder(folder);
for (const act of ['expandall', 'collapseall', 'collapseothers']) $(`tree-${act}`).onclick = treeCommands[act];

// Saved and Keywords collapse to their headings; the choice is kept per machine.
for (const pane of ['saved-pane', 'kw-pane']) {
  const head = $(pane).querySelector('h2.toggle');
  const set = (collapsed) => {
    $(pane).classList.toggle('collapsed', collapsed);
    head.ariaExpanded = String(!collapsed);
  };
  try { set(localStorage.getItem(`${pane}-collapsed`) === '1'); } catch {}
  const toggle = () => {
    const collapsed = !$(pane).classList.contains('collapsed');
    set(collapsed);
    try { localStorage.setItem(`${pane}-collapsed`, collapsed ? '1' : '0'); savePrefs(); } catch {}
  };
  head.onclick = toggle;
  head.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } };
}

// ---- keyword panel (Powermarks' Dictionary) ---------------------------------

function renderKeywords() {
  const find = lower($('kw-filter').value.trim());
  const taggedOnly = $('kw-tagged').checked;
  const inQuery = new Set(opts.mode === 'exact' ? [] : terms(lower(q.value)));
  const shown = narrowed.filter((k) =>
    (!taggedOnly || k.tagged) && (!find || lower(k.keyword).startsWith(find)) && !inQuery.has(lower(k.keyword)));
  $('kw-head').textContent = `Keywords [${shown.length}]`;
  $('kwlist').replaceChildren(...shown.map((k) => {
    const li = document.createElement('li');
    li.title = 'Click: add to search · Double-click: search only this · Right-click: more';
    const mark = document.createElement('span');
    mark.className = 'tagmark';
    mark.textContent = k.tagged ? '🏷' : '';
    const name = document.createElement('span');
    name.textContent = k.keyword;
    const n = document.createElement('span');
    n.className = 'n';
    n.textContent = k.count;
    li.append(mark, name, n);
    li.onclick = () => addToSearch(k.keyword);
    li.ondblclick = () => setSearch(k.keyword);
    li.oncontextmenu = (e) => { e.preventDefault(); showMenu(e, k, li); };
    li.tabIndex = -1;
    li.dataset.keyword = k.keyword;
    return li;
  }));
}

async function setSearch(text) {
  if (!(await confirmDiscard())) return;
  q.value = text;
  refresh({ keepSelection: false });
}

/** Find similar (FIND-13, Compass "Find Similar"): search the bookmark's site, without a
 *  leading www., in the URL field only. That needs Exact text mode on the URL field, so the
 *  search options change (and stay, like any option change). */
async function findSimilar(b) {
  if (!b || isNote(b)) { say('Find similar needs a bookmark with a link.'); return; }
  let host = '';
  try { host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(b.url) ? b.url : `http://${b.url}`).hostname.replace(/^www\./i, ''); } catch {}
  if (!host) { say('That link has no site to search for.'); return; }
  if (!(await confirmDiscard())) return;
  opts = { ...opts, mode: 'exact', fields: ['url'], in_folder: false };
  saveOpts();
  applyOptsToUi();
  renderScope();
  dupView = deadView = false;
  q.value = host;
  await refresh({ keepSelection: false });
  say(`Bookmarks with “${host}” in the URL (Exact text, URL field). Esc clears.`);
}

async function addToSearch(keyword) {
  if (opts.mode === 'exact') return setSearch(keyword);
  if (!terms(q.value).some((w) => lower(w) === lower(keyword))) setSearch(`${q.value.trim()} ${keyword}`.trim());
}

let menuKeyword = null;
function showMenu(e, k, li) {
  menuKeyword = k;
  document.querySelectorAll('#kwlist li.active').forEach((x) => x.classList.remove('active'));
  li.classList.add('active');
  const ctx = $('ctx');
  $('ctx-title').textContent = k.keyword;
  ctx.querySelector('[data-act=tag]').textContent = k.tagged ? 'Untag keyword' : 'Tag keyword';
  ctx.hidden = false;
  ctx.style.left = `${Math.min(e.clientX, innerWidth - ctx.offsetWidth - 4)}px`;
  ctx.style.top = `${Math.min(e.clientY, innerHeight - ctx.offsetHeight - 4)}px`;
  ctx.querySelector('button').focus();
}

function hideMenu() {
  $('ctx').hidden = true;
  document.querySelectorAll('#kwlist li.active').forEach((x) => x.classList.remove('active'));
}

$('ctx').addEventListener('click', async (e) => {
  const act = e.target.dataset?.act;
  const k = menuKeyword;
  if (!act || !k) return;
  hideMenu();
  try {
    if (act === 'search') setSearch(k.keyword);
    else if (act === 'add') addToSearch(k.keyword);
    else if (act === 'tag') await keywordChanged(invoke('set_tagged', { keyword: k.keyword, tagged: !k.tagged }), '');
    else if (act === 'rename') {
      const to = prompt(`Rename "${k.keyword}" on ${k.count} bookmark(s) to:\n(an existing keyword merges them)`, k.keyword);
      if (to && to.trim() && to.trim() !== k.keyword && (await confirmDiscard())) {
        await keywordChanged(invoke('rename_keyword', { old: k.keyword, new: to.trim() }), `Renamed on # bookmark(s).`);
      }
    } else if (act === 'delete') {
      if ((await ask(`Remove "${k.keyword}" from all bookmarks that use it?`)) && (await confirmDiscard())) {
        await keywordChanged(invoke('rename_keyword', { old: k.keyword, new: '' }), `Removed from # bookmark(s).`);
      }
    }
  } catch (err) { fail('Keyword change')(err); }
});

async function keywordChanged(call, message) {
  const n = await call;
  dirty = false;
  await refreshDictionary();
  await refresh();
  if (message) say(message.replace('#', n));
}

document.addEventListener('click', (e) => { if (!$('ctx').contains(e.target)) hideMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideMenu(); });
$('kw-filter').addEventListener('input', renderKeywords);
// Keys as in Powermarks: Enter searches for the keyword, Ctrl+Enter adds it to the search.
// In the filter box they act on the first match; arrows move into and through the list.
$('kwlist').parentElement.addEventListener('keydown', (e) => {
  const li = e.target.closest('#kwlist li') ?? (e.target.id === 'kw-filter' ? $('kwlist').firstElementChild : null);
  if (!li) return;
  if (e.key === 'Enter') (e.ctrlKey || e.metaKey ? addToSearch : setSearch)(li.dataset.keyword);
  else if (e.key === 'ArrowDown') (e.target.id === 'kw-filter' ? li : li.nextElementSibling)?.focus();
  else if (e.key === 'ArrowUp' && e.target !== $('kw-filter')) (li.previousElementSibling ?? $('kw-filter')).focus();
  else return;
  e.preventDefault();
});
$('kw-tagged').addEventListener('change', renderKeywords);

// ---- keyword cleanup (Powermarks' Dictionary Cleanup) ------------------------

const CLEANUP_GROUPS = [
  ['common word', 'Common words', true],
  ['number only', 'Numbers only', true],
  ['no letters or digits', 'No letters or digits', true],
  ['stray punctuation', 'Stray punctuation (renamed to the clean word)', true],
  ['plural of another keyword', 'Plurals (merged into the more-used form)', true],
  ['used once', 'Used by only one bookmark (often auto-generated from titles)', false],
];
let cleanupItems = [];
let openGroups = new Set(); // which preview groups are expanded

$('cleanup-open').addEventListener('click', async () => {
  if (!(await confirmDiscard())) return;
  try {
    const plan = await invoke('cleanup_plan');
    cleanupItems = plan.map((i) => ({ ...i, on: CLEANUP_GROUPS.find((g) => g[0] === i.reason)?.[2] ?? false }));
    openGroups = new Set(CLEANUP_GROUPS.filter((g) => g[2]).map((g) => g[0]));
    renderCleanup();
    $('cleanup').showModal();
  } catch (e) { fail('Cleanup')(e); }
});

function renderCleanup() {
  const groups = CLEANUP_GROUPS.map(([reason, label]) => {
    const items = cleanupItems.filter((i) => i.reason === reason);
    if (!items.length) return null;
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    const all = document.createElement('input');
    all.type = 'checkbox';
    all.checked = items.every((i) => i.on);
    all.indeterminate = !all.checked && items.some((i) => i.on);
    all.ariaLabel = `Apply all: ${label}`;
    all.onclick = (e) => e.stopPropagation(); // don't toggle the <details>
    all.onchange = () => { items.forEach((i) => { i.on = all.checked; }); renderCleanup(); };
    const n = document.createElement('span');
    n.className = 'n';
    n.textContent = ` ${items.length} keyword${items.length === 1 ? '' : 's'}, ${items.reduce((s, i) => s + i.count, 0)} uses`;
    summary.append(all, label, n);
    const ul = document.createElement('ul');
    // Big groups render their rows only when opened.
    const fill = () => ul.replaceChildren(...items.map((i) => {
      const li = document.createElement('li');
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = i.on;
      box.onchange = () => { i.on = box.checked; updateApply(); syncGroup(); };
      const count = document.createElement('span');
      count.className = 'n';
      count.textContent = ` (${i.count})`;
      label.append(box, i.into ? `${i.keyword} → ${i.into}` : i.keyword, count);
      li.append(label);
      return li;
    }));
    const syncGroup = () => {
      all.checked = items.every((i) => i.on);
      all.indeterminate = !all.checked && items.some((i) => i.on);
    };
    details.ontoggle = () => {
      details.open ? openGroups.add(reason) : openGroups.delete(reason);
      if (details.open && !ul.childElementCount) fill();
    };
    details.append(summary, ul);
    if (openGroups.has(reason)) { details.open = true; fill(); }
    return details;
  }).filter(Boolean);
  $('cleanup-groups').replaceChildren(...(groups.length ? groups : [Object.assign(document.createElement('p'), { textContent: 'Nothing to clean up.' })]));
  updateApply();
}

function updateApply() {
  const n = cleanupItems.filter((i) => i.on).length;
  $('cleanup-apply').textContent = `Apply ${n} change${n === 1 ? '' : 's'}`;
  $('cleanup-apply').disabled = n === 0;
}

$('cleanup-apply').addEventListener('click', busyAware(async () => {
  const changes = cleanupItems.filter((i) => i.on).map((i) => [i.keyword, i.into ?? '']);
  $('cleanup-apply').disabled = true;
  try {
    const [n, backup] = await invoke('apply_cleanup', { changes });
    $('cleanup').close();
    await refreshDictionary();
    await refresh();
    say(`Cleaned up ${n} keywords. Backup: ${backup}`);
  } catch (e) {
    $('cleanup-apply').disabled = false;
    fail('Cleanup')(e);
  }
}));

// ---- properties panel -------------------------------------------------------

function renderPanel() {
  const one = selected.size === 1 ? cache.get([...selected][0]) : null;
  if (dirty && editing && one?.id === editing.id) return; // keep unsaved edits on screen
  if (folderPanel) return renderFolderPanel();
  dirty = false;
  editing = one ? { ...one } : null;
  if (selected.size > 1) {
    const p = document.createElement('p');
    p.textContent = `${selected.size} bookmarks selected.`;
    const del = document.createElement('button');
    del.className = 'danger';
    del.textContent = `Delete ${selected.size}`;
    del.onclick = () => remove([...selected]);
    panel.replaceChildren(p, del);
    return;
  }
  if (!editing) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = ids.length ? 'Select a bookmark to edit it.' : '';
    panel.replaceChildren(p);
    return;
  }
  panel.replaceChildren($('edit-form').content.cloneNode(true));
  const form = $('form');
  const rating = $('f-rating');
  rating.append(...Array.from({ length: 11 }, (_, n) => new Option(n ? `${n} / 10` : 'Not rated', n)));
  for (const name of ['title', 'url', 'description', 'notes', 'user_field', 'rating']) {
    form.elements[name].value = editing[name] ?? '';
  }
  if (isNote(editing)) {
    $('f-url').required = false;
    for (const el of [$('f-url'), document.querySelector('label[for=f-url]'), $('pin-link'), ...form.querySelectorAll('.check-line')]) el.style.display = 'none';
  }
  $('f-folder').textContent = folderPath(editing.folder_id);
  $('f-folder-pick').onclick = () => openMovePicker({ bookmarks: [editing.id] });
  chips = words(editing.keywords);
  renderChips();
  const date = (t) => (t ? new Date(t * 1000).toLocaleString() : 'never');
  $('info').textContent =
    `Added ${date(editing.added)} · Visited ${editing.visits} time${editing.visits === 1 ? '' : 's'} · Last visited ${date(editing.last_visited)}`;
  form.oninput = (e) => { if (!['f-kw', 'f-check', 'f-schedule'].includes(e.target.id)) setDirty(true); }; // those save at once
  form.onsubmit = (e) => { e.preventDefault(); save(); };
  $('revert').onclick = () => { dirty = false; renderPanel(); };
  $('del-one').onclick = () => remove([editing.id]);
  $('f-check').checked = editing.check_enabled;
  $('f-check-status').textContent = editing.check_status
    ? `· last result: ${checkLabel(editing)}${editing.last_checked ? `, ${new Date(editing.last_checked * 1000).toLocaleDateString()}` : ''}`
    : '· never checked';
  $('f-check').onchange = (e) => setCheckEnabled([editing.id], e.target.checked);
  fillScheduleSelect($('f-schedule'), editing.schedule);
  $('f-schedule').onchange = (e) => setSchedule([editing.id], e.target.value);
  $('pin-link').onclick = () => openSavedDialog({ id: 0, kind: 'link', name: editing.title || editing.url, query: '', options: '{}', url: editing.url });
  $('kw-sort').onclick = () => { chips.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })); renderChips(); setDirty(true); };
  $('f-tags').onclick = (e) => { if (e.target.id === 'f-tags') $('f-kw').focus(); };
  const input = $('f-kw');
  input.onkeydown = (e) => {
    if ((e.key === 'Enter' || e.key === ' ' || e.key === ',' || e.key === 'Tab') && input.value.trim()) {
      if (e.key !== 'Tab') e.preventDefault();
      commitChip();
    } else if (e.key === 'Enter') {
      e.preventDefault(); // empty input: don't submit the form by accident
    } else if (e.key === 'Backspace' && !input.value && chips.length) {
      chips.pop();
      renderChips();
      setDirty(true);
    }
  };
  // Picking from the autocomplete list fires 'input' with the full keyword.
  input.oninput = (e) => {
    if (e.inputType === 'insertReplacementText' || e.inputType === undefined) commitChip();
  };
  input.onblur = () => { if (input.value.trim()) commitChip(); };
}

// A folder's title and note (NOTE-02, ITEM-11). The note saves when the box loses focus, as
// one undo step; it is searched with the folder path (a word in it finds what's filed below).
function renderFolderPanel() {
  const f = folders.find((x) => x.id === folder);
  const box = $('fn-note');
  if (box && document.activeElement === box && Number(box.dataset.folder) === f?.id) return; // typing
  editing = null;
  if (!f) return panel.replaceChildren();
  const head = Object.assign(document.createElement('h2'), { id: 'fn-title', textContent: f.name });
  const where = Object.assign(document.createElement('div'), { className: 'info', textContent: `Folder · ${childFolders(f.id).length} subfolders` + (!searching() && !dupView && !deadView ? ` · ${ids.length} items` : '') });
  const label = Object.assign(document.createElement('label'), { htmlFor: 'fn-note', textContent: 'Folder notes' });
  const note = Object.assign(document.createElement('textarea'), { id: 'fn-note', value: f.note ?? '', rows: 10, placeholder: 'What this folder is for…' });
  note.dataset.folder = f.id;
  note.onblur = async () => {
    if (note.value.trim() === (f.note ?? '')) return;
    try {
      await invoke('set_folder_note', { id: f.id, note: note.value });
      await refreshFolders();
      await refresh(); // undo label, and a search may now match through the note
      say(`Saved the note on “${f.name}”. Ctrl+Z undoes it.`);
    } catch (e) { fail('Folder note')(e); }
  };
  const hint = Object.assign(document.createElement('p'), { className: 'hint', textContent: 'Saves when you leave the box. Words in it find this folder\'s bookmarks.' });
  panel.replaceChildren(head, where, label, note, hint);
}
$('tree').addEventListener('focusin', () => { if (!folderPanel) { folderPanel = true; renderPanel(); } });
for (const el of [list, tablewrap]) el.addEventListener('focusin', () => { if (folderPanel) { folderPanel = false; renderPanel(); } });

function commitChip() {
  const input = $('f-kw');
  for (const w of keywordWords(input.value)) {
    if (!chips.some((c) => lower(c) === lower(w))) chips.push(w);
  }
  input.value = '';
  renderChips();
  setDirty(true);
}

function renderChips() {
  const box = $('f-tags');
  const tagged = new Set(dictionary.filter((k) => k.tagged).map((k) => lower(k.keyword)));
  box.replaceChildren(...chips.map((c, i) => {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.textContent = (tagged.has(lower(c)) ? '🏷 ' : '') + c;
    const x = document.createElement('button');
    x.type = 'button';
    x.textContent = '×';
    x.ariaLabel = `Remove keyword ${c}`;
    x.onclick = () => { chips.splice(i, 1); renderChips(); setDirty(true); $('f-kw').focus(); };
    chip.append(x);
    return chip;
  }), $('f-kw'));
}

function setDirty(d) {
  dirty = d;
  $('save').disabled = !d;
  $('revert').disabled = !d;
}

async function save() {
  const form = $('form');
  if (!form) return;
  if ($('f-kw').value.trim()) commitChip();
  if (!dirty || !form.reportValidity()) return;
  const bookmark = { ...editing, keywords: chips.join(' ') };
  for (const name of ['title', 'url', 'description', 'notes', 'user_field']) {
    bookmark[name] = form.elements[name].value.trim();
  }
  bookmark.rating = Number(form.elements.rating.value);
  try {
    if (!(await invoke('update_bookmark', { bookmark }))) throw 'bookmark no longer exists';
    dirty = false;
    await refreshDictionary();
    await refresh();
    say('Saved.');
  } catch (e) { fail('Save')(e); }
}

// Powermarks' Properties Alt+Left/Right: the previous or next bookmark, keeping edits.
document.addEventListener('keydown', async (e) => {
  if (!e.altKey || !['ArrowLeft', 'ArrowRight'].includes(e.key) || !ids.length || document.querySelector('dialog[open]')) return;
  e.preventDefault();
  if (dirty) {
    await save();
    if (dirty) return; // not saved (invalid): stay
  }
  const field = panel.contains(document.activeElement) ? document.activeElement.id : null;
  await select(Math.max(0, Math.min(ids.length - 1, cursor + (e.key === 'ArrowLeft' ? -1 : 1))), {});
  if (field) $(field)?.focus();
});

/** Yes/no question. Always await it: tauri-plugin-dialog makes window.confirm async (a
 *  native message box), so an un-awaited answer is a Promise and reads as yes. */
async function ask(message) {
  return (await confirm(message)) === true;
}

async function confirmDiscard() {
  if (!dirty) return true;
  if (!(await ask('Discard unsaved changes?'))) return false;
  dirty = false;
  return true;
}

// ---- wiring -----------------------------------------------------------------

// ---- search options -----------------------------------------------------------

function applyOptsToUi() {
  $('mode').value = opts.mode;
  $('opt-partial').checked = opts.partial;
  $('opt-partial').disabled = opts.mode === 'exact';
  $('exact-opts').disabled = opts.mode !== 'exact';
  $('opt-case').checked = opts.match_case;
  document.querySelectorAll('input[name=field]').forEach((b) => { b.checked = opts.fields.includes(b.value); });
  q.placeholder = opts.mode === 'exact' ? 'Type exact text (e.g. .edu/)…' : opts.mode === 'keywords' ? 'Type keywords (keywords field only)…' : 'Type keywords…';
}

function saveOpts() {
  try { localStorage.setItem('searchOptions', JSON.stringify(opts)); savePrefs(); } catch {}
}

function optsChanged() {
  opts = {
    ...opts,
    mode: $('mode').value,
    partial: $('opt-partial').checked,
    fields: [...document.querySelectorAll('input[name=field]:checked')].map((b) => b.value),
    match_case: $('opt-case').checked,
  };
  saveOpts();
  applyOptsToUi();
  refresh({ keepSelection: false });
}

$('mode').addEventListener('change', optsChanged);
$('opts').addEventListener('change', optsChanged);
const DROPDOWNS = ['opts', 'cols', 'display', 'more'];
// One open at a time; an outside click or Esc closes them (Esc returns focus to the button).
for (const id of DROPDOWNS) $(id).addEventListener('toggle', () => { if ($(id).open) for (const o of DROPDOWNS) if (o !== id) $(o).open = false; });
document.addEventListener('click', (e) => {
  for (const id of DROPDOWNS) if (!$(id).contains(e.target)) $(id).open = false;
  if (e.target.closest('#more .menu button')) $('more').open = false;
});
document.addEventListener('keydown', (e) => {
  const d = e.key === 'Escape' && DROPDOWNS.map($).find((x) => x.open);
  if (d) { d.open = false; d.querySelector('summary').focus(); }
});
applyOptsToUi();

q.addEventListener('input', async () => { if (await confirmDiscard()) { dupView = deadView = false; refresh({ keepSelection: false }); } });
q.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && q.value) { e.preventDefault(); setSearch(''); return; }
  onListKeys(e);
});
list.addEventListener('keydown', onListKeys);
tablewrap.addEventListener('keydown', onListKeys);
document.addEventListener('keydown', (e) => {
  if (e.key === 's' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); }
});

// ---- adding ----------------------------------------------------------------------

/** Show one bookmark: clear the search if needed, then select and scroll to it. Whichever
 *  refresh first lists it does the selecting (a background fetch may refresh concurrently). */
let pendingReveal = null;
/** `inFolder`: show it in its folder even when the list already shows it (Show in folder,
 *  FLD-14): the folders above it open, the tree selects its folder. */
async function reveal(id, { inFolder = false } = {}) {
  if (inFolder && !(await confirmDiscard())) return;
  pendingReveal = id;
  if (inFolder || !ids.includes(id)) {
    q.value = '';
    const [b] = await invoke('get_bookmarks', { ids: [id] }).catch(() => []);
    if (b && inFolder) openAbove(b.folder_id);
    if (b && (inFolder || b.folder_id !== folder)) setFolder(b.folder_id, { load: false });
  }
  await refresh({ keepSelection: false });
  if (inFolder) scroller().focus();
}

async function newBookmark() {
  if (!(await confirmDiscard())) return;
  $('n-url').value = '';
  $('n-title').value = '';
  $('n-error').textContent = '';
  $('new-dlg').showModal();
  $('n-url').focus();
}

async function addNewBookmark() {
  $('n-error').textContent = '';
  try {
    const report = await invoke('add_bookmark', { url: $('n-url').value, title: $('n-title').value, folder, after: afterSel() });
    $('new-dlg').close();
    await refreshDictionary();
    if (report.added) {
      await reveal(report.ids[0]);
      say($('n-title').value.trim() ? 'Added.' : 'Added. Fetching its title…');
    } else {
      const same = report.items[0];
      if (same) await reveal(same.id);
      say(`That URL is already bookmarked${same?.outcome === 'updated' ? ' (its empty title was filled in)' : ''}: shown.`);
    }
  } catch (e) { $('n-error').textContent = String(e); }
}

$('new-form').addEventListener('submit', (e) => {
  e.preventDefault();
  addNewBookmark();
});
$('n-cancel').onclick = () => $('new-dlg').close();
// Cancel buttons are type=button (so Enter never means Cancel) and close their dialog.
document.addEventListener('click', (e) => { if (e.target.matches('dialog [data-close]')) e.target.closest('dialog').close(); });

const alreadyHere = (r) => (r.updated + r.skipped ? `, ${r.updated + r.skipped} already here${r.updated ? ` (${r.updated} filled in)` : ''}` : '');

async function addFromClipboard() {
  if (!(await confirmDiscard())) return;
  try {
    const r = await invoke('add_from_clipboard');
    await refreshFolders(); // the New Item Folder may have just been made
    await refreshDictionary();
    await refresh();
    say(`Added ${r.added} link${r.added === 1 ? '' : 's'} from the clipboard${alreadyHere(r)}. Fetching titles… (Ctrl+Z undoes)`);
  } catch (e) { fail('Add from clipboard')(e); }
}

$('new-bookmark').onclick = () => newBookmark();
$('add-clipboard').onclick = () => addFromClipboard();
// Powermarks' keys: Insert adds a bookmark (to the selected folder), Alt+Insert adds links
// from the clipboard (to the New Item Folder). Ctrl+N adds a bookmark too: WebView2 passes it
// to the page (e2e/os-keys.mjs presses it for real).
document.addEventListener('keydown', (e) => {
  const typing = e.target.closest('input, textarea, select');
  if (e.key === 'Insert' && !e.ctrlKey && !e.altKey && !e.shiftKey && !typing) { e.preventDefault(); newBookmark(); }
  else if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'n') { e.preventDefault(); newBookmark(); }
  else if (e.altKey && e.key === 'Insert') { e.preventDefault(); addFromClipboard(); }
});
// Added without the page asking: files dropped on the window, or the clipboard hotkey.
const addedBy = (what) => async ({ payload: r }) => {
  if (!dirty) { await refreshFolders(); await refreshDictionary(); await refresh(); }
  say(`Added ${r.added} ${what}${r.added === 1 ? '' : 's'}${alreadyHere(r)}. (Ctrl+Z undoes)`);
};
window.__TAURI__.event.listen('files-added', addedBy('file'));
window.__TAURI__.event.listen('clipboard-added', addedBy('link'));
window.__TAURI__.event.listen('files-added-error', ({ payload }) => fail('Add files')(payload));
window.__TAURI__.event.listen('clipboard-added-error', ({ payload }) => fail('Add from clipboard')(payload));
// Background fetches (titles for new bookmarks) finished.
window.__TAURI__.event.listen('bookmarks-changed', async () => {
  if (dirty) return;
  await refreshDictionary();
  await refresh();
});

// ---- export --------------------------------------------------------------------

$('export-open').onclick = () => {
  const n = (k) => k.toLocaleString();
  $('ex-all').textContent = `All ${n(total)} bookmarks`;
  $('ex-folder').textContent = `Folder “${folderName(folder)}” and its subfolders`;
  document.querySelector('input[name=ex-scope][value=folder]').disabled = folder === ROOT;
  $('ex-matching').textContent = `The ${n(ids.length)} matching the current search`;
  $('ex-selected').textContent = `The ${n(selected.size)} selected`;
  document.querySelector('input[name=ex-scope][value=selected]').disabled = selected.size === 0;
  document.querySelector('input[name=ex-scope][value=all]').checked = true;
  exportFormatChanged();
  $('export-dlg').showModal();
};

// CSV and printable exports carry the fields ticked here (remembered); same order as the
// store's EXPORT_FIELDS.
const EXPORT_FIELDS = [['title', 'Title'], ['url', 'URL'], ['keywords', 'Keywords'], ['description', 'Description'],
  ['notes', 'Notes'], ['user_field', 'User field'], ['rating', 'Rating'], ['visits', 'Visits'], ['added', 'Added'],
  ['last_visited', 'Last visited'], ['last_modified', 'Last modified'], ['last_checked', 'Last checked'], ['schedule', 'Schedule']];
let exportFields = ['title', 'url', 'keywords', 'description'];
try { exportFields = JSON.parse(localStorage.getItem('export-fields') || 'null') || exportFields; } catch {}
$('ex-fields').replaceChildren(...EXPORT_FIELDS.map(([id, label]) => {
  const box = Object.assign(document.createElement('input'), { type: 'checkbox', value: id, checked: exportFields.includes(id) });
  box.onchange = () => {
    exportFields = [...$('ex-fields').querySelectorAll('input:checked')].map((b) => b.value);
    try { localStorage.setItem('export-fields', JSON.stringify(exportFields)); savePrefs(); } catch {}
  };
  const l = document.createElement('label');
  l.append(box, label);
  return l;
}));
function exportFormatChanged() {
  const format = document.querySelector('input[name=ex-format]:checked').value;
  $('ex-options').hidden = !['csv', 'print'].includes(format);
  $('ex-title').hidden = $('ex-title-label').hidden = format !== 'print';
}
document.querySelectorAll('input[name=ex-format]').forEach((r) => { r.onchange = exportFormatChanged; });

$('ex-go').onclick = busyAware(async () => {
  const format = document.querySelector('input[name=ex-format]:checked').value;
  const scope = document.querySelector('input[name=ex-scope]:checked').value;
  const chosen = scope === 'all' || scope === 'folder' ? null : scope === 'matching' ? ids : [...selected];
  try {
    const done = await invoke('export_file', { format, ids: chosen, folder: scope === 'folder' ? folder : null, fields: exportFields, title: $('ex-title').value });
    if (!done) return; // save dialog cancelled
    $('export-dlg').close();
    say(`Exported ${done[0].toLocaleString()} bookmark${done[0] === 1 ? '' : 's'} to ${done[1]}.`);
  } catch (e) { fail('Export')(e); }
});

// ---- import --------------------------------------------------------------------

// The merge report (XFER-02): counts, and each link under what became of it.
const REPORT_SHOWN = 500; // per list; the rest are counted
function importDone(report, from) {
  if (!report) return; // file dialog cancelled
  const fs = report.folders ? ` in ${report.folders} folder${report.folders === 1 ? '' : 's'}` : '';
  const sum = `Merge from ${from}: ${report.added} added${fs} / ${report.updated} updated / ${report.skipped} skipped.`;
  say(`${sum} Ctrl+Z undoes it.`);
  $('report-sum').textContent = sum;
  $('report-lists').replaceChildren(...[
    ['added', 'Added'], ['updated', 'Updated: already here, empty fields filled from the import'], ['skipped', 'Skipped: already here, nothing to fill'],
  ].map(([outcome, label]) => {
    const rows = report.items.filter((i) => i.outcome === outcome);
    const d = Object.assign(document.createElement('details'), { className: `report-${outcome}` });
    d.append(Object.assign(document.createElement('summary'), { textContent: `${label} (${rows.length})` }));
    const ul = document.createElement('ul');
    ul.append(...rows.slice(0, REPORT_SHOWN).map((i) => {
      const li = document.createElement('li');
      li.append(Object.assign(document.createElement('span'), { textContent: i.title || i.url }), ' ',
        Object.assign(document.createElement('span'), { className: 'hint', textContent: i.url }));
      li.ondblclick = () => { $('report-dlg').close(); reveal(i.id); };
      return li;
    }));
    if (rows.length > REPORT_SHOWN) ul.append(Object.assign(document.createElement('li'), { className: 'hint', textContent: `…and ${rows.length - REPORT_SHOWN} more` }));
    d.append(ul);
    return d;
  }));
  $('report-dlg').showModal();
}

async function afterImport(report, from) {
  $('import-dlg').close();
  await refreshDictionary();
  await refreshFolders();
  // Show what came in: the new folder if there is one.
  if (report.folder) setFolder(report.folder, { load: false });
  await refresh({ keepSelection: false });
  importDone(report, from);
}

// The tree options every tree-keeping import passes, as chosen in the dialog.
const importChoices = () => ({
  titleWords: $('import-title-words').checked,
  folderWords: $('import-folder-words').checked,
  newFolder: document.querySelector('input[name=import-into]:checked').value === 'new',
});
// "Replace an empty collection" (XFER-05, Compass's Replace, limited to an empty one so nothing
// is lost): the import goes straight into the root. Offered only while nothing is stored.
function offerReplace() {
  const box = document.querySelector('input[name=import-into][value=replace]');
  box.disabled = total > 0;
  if (box.disabled && box.checked) document.querySelector('input[name=import-into][value=new]').checked = true;
}

importBtn.onclick = busyAware(async () => {
  if (!(await confirmDiscard())) return;
  $('import-sources').replaceChildren(Object.assign(document.createElement('p'), { textContent: 'Looking for browsers…' }));
  offerReplace();
  $('import-dlg').showModal();
  // Folder names as keywords: the Options setting, changeable here for this import (Q4).
  try { $('import-folder-words').checked = !!(await invoke('get_settings')).folder_keywords; } catch { $('import-folder-words').checked = false; }
  try {
    const sources = await invoke('browser_sources');
    if (!sources.length) {
      $('import-sources').replaceChildren(Object.assign(document.createElement('p'), { textContent: 'No Chrome, Edge or Firefox profiles found. You can still import an exported bookmarks file.' }));
      return;
    }
    const table = document.createElement('table');
    for (const src of sources) {
      const tr = table.insertRow();
      tr.insertCell().textContent = `${src.browser} · ${src.profile}`;
      Object.assign(tr.insertCell(), { className: 'num', textContent: src.count === null ? "can't read" : `${src.count.toLocaleString()} bookmarks` });
      const btn = Object.assign(document.createElement('button'), { type: 'button', className: 'secondary', textContent: 'Import', disabled: !src.count });
      btn.onclick = busyAware(async () => {
        try { await afterImport(await invoke('import_browser', { browser: src.browser, profile: src.profile, ...importChoices() }), `${src.browser}`); }
        catch (e) { fail('Import')(e); }
      });
      tr.insertCell().append(btn);
    }
    $('import-sources').replaceChildren(table);
  } catch (e) { fail('Import')(e); }
});

try { $('import-title-words').checked = localStorage.getItem('import-title-words') === '1'; } catch {}
$('import-title-words').onchange = (e) => { try { localStorage.setItem('import-title-words', e.target.checked ? '1' : '0'); savePrefs(); } catch {} };

$('import-html').onclick = busyAware(async () => {
  try {
    const report = await invoke('import_html_file', importChoices());
    if (report) await afterImport(report, 'the file');
  } catch (e) { fail('Import')(e); }
});

$('import-pm35').onclick = busyAware(async () => {
  try {
    const report = await invoke('import_pm35', { newFolder: importChoices().newFolder });
    if (report !== null) await afterImport(report, 'Powermarks');
  } catch (e) { fail('Import')(e); }
});

// Every user action counts as busy until its follow-up refresh and message are done.
/* eslint-disable no-func-assign */
select = busyAware(select);
open = busyAware(open);
remove = busyAware(remove);
reveal = busyAware(reveal);
save = busyAware(save);
runHistory = busyAware(runHistory);
restoreBackup = busyAware(restoreBackup);
keywordChanged = busyAware(keywordChanged);
/* eslint-enable no-func-assign */

setCheckEnabled = busyAware(setCheckEnabled);
addNewBookmark = busyAware(addNewBookmark);
runSaved = busyAware(runSaved);
submitSaved = busyAware(submitSaved);
addFromClipboard = busyAware(addFromClipboard);

setView(view);
refreshSaved().catch(fail('Saved items'));
// FLD-09: the last folder is restored above (the root if it is gone); the last item is
// selected if it is still in that folder's list, and quietly dropped if not.
try { const last = Number(localStorage.getItem('item')); if (last) pendingReveal = last; } catch {}
Promise.all([refreshDictionary(), refreshFolders().catch(fail('Folders'))]).then(() => refresh({ keepSelection: false })).finally(() => { pendingReveal = null; });
