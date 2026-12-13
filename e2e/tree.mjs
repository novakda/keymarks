// Headless check of the folder tree and folder-scoped list in app/ui, with the Tauri
// commands replaced by a small in-memory fake (no app, no database, any OS with a Chromium
// playwright-core can drive: Edge on Windows, Chrome elsewhere). It tests the page's logic: what the tree shows, what it
// asks the store for, and how notes look. The store's own behaviour is covered by
// `cargo test -p store`; the real app by smoke.mjs (Windows).
//
//   pnpm tree            (from e2e/)

import { chromium } from 'playwright-core';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0;
const check = (what, ok, detail = '') => {
  if (!ok) failed++;
  process.stdout.write(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || !detail ? '' : ` (${detail})`}\n`);
};

// Runs in the page before app.js: a fake of the commands the page calls.
function fakeTauri() {
  const folders = [
    { id: 1, parent_id: null, name: 'Bookmarks', position: 0, folded: true },
    { id: 2, parent_id: 1, name: 'Work', position: 1, folded: true },
    { id: 3, parent_id: 2, name: 'Clients', position: 1, folded: true },
    { id: 4, parent_id: 1, name: 'Home', position: 2, folded: true },
  ];
  const bm = (id, folder_id, position, title, url, kind = 'bookmark', notes = '') => ({
    id, folder_id, position, title, url, kind, notes, keywords: '', description: '', rating: 0, added: id, last_visited: null,
    visits: 0, check_enabled: kind === 'bookmark', check_status: null, changed: false, schedule: null, user_field: '',
  });
  const items = [
    bm(10, 1, 3, 'Root page', 'https://root.example/'),
    bm(11, 2, 2, 'Wiki', 'https://wiki.example/'),
    bm(12, 2, 3, 'Standup notes', '', 'note', 'Ask about the release\nsecond line'),
    bm(13, 2, 4, 'Tracker', 'https://tracker.example/'),
    bm(14, 3, 1, 'Client wiki', 'https://client.example/'),
  ];
  const calls = (window.__calls = []);
  window.__setStatus = (title, st) => { const b = items.find((x) => x.title === title); b.check_status = st; };
  window.__addItem = (folderId, title, url) => items.push(bm(nextId++, folderId, 99, title, url));
  // A folder made elsewhere (the live refresh picks it up), for the tree-command checks.
  window.__addFolder = (parent_id, name) => { folders.push({ id: nextId++, parent_id, name, position: 99, folded: true }); window.__version = (window.__version ?? 1) + 1; };
  let nextId = 100;
  // What the browser host does through its own connection: the store's data_version moves.
  // `fresh`: the New Item Folder was deleted, so the add makes a new one.
  window.__extensionAdd = (title, url, fresh = false) => {
    if (fresh) for (const f of folders) f.new_items = false;
    let inbox = folders.find((f) => f.new_items);
    if (!inbox) folders.push((inbox = { id: nextId++, parent_id: 1, name: 'New', position: 99, folded: true, new_items: true }));
    items.push(bm(nextId++, inbox.id, 99, title, url));
    window.__version = (window.__version ?? 1) + 1;
  };
  const byPos = (a, b) => a.position - b.position;
  // A one-stack undo like the store's: each filing command saves the whole fake state.
  const steps = [];
  const snap = (name) => steps.push([name, JSON.stringify({ folders, items })]);
  const handlers = {
    folders: () => [...folders].sort((a, b) => (a.parent_id ?? 0) - (b.parent_id ?? 0) || byPos(a, b)).map((f) => ({ ...f })),
    search_ids: ({ query, opts }) => {
      if (!query.trim()) return items.filter((b) => b.folder_id === opts.folder).sort(byPos).map((b) => b.id);
      // Scoped (FIND-08): the folder and everything below it.
      const below = (id) => id === opts.folder || (id !== 1 && below(folders.find((f) => f.id === id).parent_id));
      return items.filter((b) => b.title.toLowerCase().includes(query.trim().toLowerCase()) && (!opts.in_folder || below(b.folder_id))).map((b) => b.id);
    },
    get_bookmarks: ({ ids }) => ids.map((id) => items.find((b) => b.id === id)).filter(Boolean),
    count: () => items.length,
    keywords: () => [],
    data_version: () => window.__version ?? 1,
    history: () => ({ undo: steps.at(-1)?.[0] ?? null, redo: null }),
    undo: () => {
      const step = steps.pop();
      if (!step) return null;
      const old = JSON.parse(step[1]);
      folders.splice(0, folders.length, ...old.folders);
      items.splice(0, items.length, ...old.items);
      return step[0];
    },
    move_items: ({ folders: fs, bookmarks: bs, to, beside }) => {
      snap('Move');
      const moved = [...fs.map((id) => folders.find((x) => x.id === id)), ...bs.map((id) => items.find((x) => x.id === id))];
      const kids = [...folders.filter((f) => f.parent_id === to), ...items.filter((b) => b.folder_id === to)].sort(byPos).filter((k) => !moved.includes(k));
      const anchor = beside ? kids.findIndex((k) => k.id === beside.id && ('folded' in k) === beside.folder) : -1;
      const at = anchor >= 0 ? anchor + (beside.after ? 1 : 0) : kids.length;
      kids.splice(at, 0, ...moved);
      kids.forEach((k, i) => { k.position = i + 1; if ('folded' in k) k.parent_id = to; else k.folder_id = to; });
      return moved.length;
    },
    saved_items: () => [],
    schedule_names: () => [],
    set_folder_folded: ({ ids, folded }) => { for (const f of folders) if (ids.includes(f.id)) f.folded = folded; },
    create_folder: ({ parent, name }) => {
      snap(`New folder “${name.trim()}”`);
      const id = nextId++;
      folders.push({ id, parent_id: parent, name: name.trim(), position: 99, folded: true });
      return id;
    },
    rename_folder: ({ id, name }) => { snap('Rename'); folders.find((f) => f.id === id).name = name.trim(); },
    delete_counts: ({ ids }) => {
      const sub = new Set(ids);
      for (let grew = true; grew;) { grew = false; for (const f of folders) if (sub.has(f.parent_id) && !sub.has(f.id)) { sub.add(f.id); grew = true; } }
      return [sub.size, items.filter((b) => sub.has(b.folder_id)).length];
    },
    // FLD-17: no item in or below, never the root or the New Item Folder (or what holds it).
    empty_folders: () => {
      const kept = new Set([1]);
      for (const f of folders) if (f.new_items || items.some((b) => b.folder_id === f.id)) for (let x = f; x; x = folders.find((y) => y.id === x.parent_id)) kept.add(x.id);
      const depth = (f) => (f.parent_id ? 1 + depth(folders.find((y) => y.id === f.parent_id)) : 0);
      return folders.filter((f) => !kept.has(f.id)).sort((a, b) => depth(a) - depth(b)).map((f) => f.id);
    },
    delete_empty_folders: () => {
      const gone = new Set(handlers.empty_folders());
      snap('Delete empty folders');
      folders.splice(0, folders.length, ...folders.filter((f) => !gone.has(f.id)));
      return gone.size;
    },
    delete_folders: ({ ids }) => {
      snap('Delete');
      const sub = new Set(ids);
      for (let grew = true; grew;) { grew = false; for (const f of folders) if (sub.has(f.parent_id) && !sub.has(f.id)) { sub.add(f.id); grew = true; } }
      const n = [sub.size, items.filter((b) => sub.has(b.folder_id)).length];
      for (let i = items.length - 1; i >= 0; i--) if (sub.has(items[i].folder_id)) items.splice(i, 1);
      for (let i = folders.length - 1; i >= 0; i--) if (sub.has(folders[i].id)) folders.splice(i, 1);
      return n;
    },
    get_settings: () => ({ folder_keywords: true, autostart: false, schedules: '', url_rules: { protocol: true, trailing_slash: true, www: true, host_case: true, port: false } }),
    save_settings: () => null,
    refresh_schedule_names: () => [],
    browser_sources: () => [{ browser: 'Chrome', profile: 'Default', count: 2 }],
    import_browser: ({ newFolder }) => {
      snap('Import from Chrome (Default)');
      const id = nextId++;
      if (newFolder) folders.push({ id, parent_id: 1, name: 'Chrome (Default)', position: 99, folded: true });
      items.push(bm(nextId++, newFolder ? id : 1, 1, 'Imported', 'https://imported.example/'));
      const added = nextId - 1;
      return { added: 1, updated: 1, skipped: 1, ids: [added], folders: newFolder ? 1 : 0, folder: newFolder ? id : null, items: [
        { outcome: 'added', id: added, url: 'https://imported.example/', title: 'Imported' },
        { outcome: 'updated', id: 11, url: 'http://wiki.example', title: 'Wiki' },
        { outcome: 'skipped', id: 13, url: 'https://www.tracker.example/', title: 'Tracker' }] };
    },
    export_file: ({ format }) => [3, `keymarks-bookmarks.${format}`],
    // The New Item Folder (ITEM-04): one at most; inbox adds make a root "New" if it's gone.
    set_new_item_folder: ({ id }) => { snap('Set New Item Folder'); for (const f of folders) f.new_items = f.id === id; return true; },
    add_bookmark: ({ url, title, folder }) => {
      const id = nextId++;
      items.push(bm(id, folder, 99, title || url, url));
      return { added: 1, updated: 0, skipped: 0, ids: [id], folders: 0, folder: null, items: [{ outcome: 'added', id, url, title }] };
    },
    add_from_clipboard: () => {
      let inbox = folders.find((f) => f.new_items);
      if (!inbox) folders.push(inbox = { id: nextId++, parent_id: 1, name: 'New', position: 99, folded: true, new_items: true });
      const id = nextId++;
      items.push(bm(id, inbox.id, 99, 'Clipped', 'https://clipped.example/'));
      return { added: 1, updated: 0, skipped: 0, ids: [id], folders: 0, folder: null, items: [{ outcome: 'added', id, url: 'https://clipped.example/', title: 'Clipped' }] };
    },
    // The Duplicates view (SAVD-10): a rough url_key; the store's own is unit-tested.
    duplicate_groups: () => {
      const key = (u) => u.trim().replace(/^[a-z]+:\/\//i, '').replace(/^www\./i, '').replace(/\/$/, '').toLowerCase();
      const groups = new Map();
      for (const b of items) if (b.kind === 'bookmark' && b.url) groups.set(key(b.url), [...(groups.get(key(b.url)) ?? []), b.id]);
      return [...groups.values()].filter((g) => g.length > 1);
    },
    merge_duplicates: ({ keep }) => {
      snap('Merge duplicates');
      const group = handlers.duplicate_groups().find((g) => g.includes(keep)) ?? [];
      const gone = group.filter((id) => id !== keep);
      for (const id of gone) items.splice(items.findIndex((b) => b.id === id), 1);
      return gone.length;
    },
    dead_links: () => items.filter((b) => ['not_found', 'forbidden'].includes(b.check_status) && b.check_enabled).map((b) => b.id),
    sort_folder: ({ id, by, descending, foldersAt, recursive }) => {
      snap('Sort folder');
      const kids = [...folders.filter((f) => f.parent_id === id), ...items.filter((b) => b.folder_id === id)].sort(byPos);
      const name = (k) => (k.name ?? k.title).toLowerCase();
      kids.sort((a, b) => (foldersAt === 'first' ? ('folded' in b) - ('folded' in a) : 0) || (descending ? -1 : 1) * name(a).localeCompare(name(b)));
      kids.forEach((k, i) => { k.position = i + 1; });
      window.__sorted = { id, by, descending, foldersAt, recursive };
      return 1;
    },
    set_folder_note: ({ id, note }) => { snap('Note on folder'); folders.find((f) => f.id === id).note = note.trim(); },
    // Smart selection (FLD-06): items in the folders and below, once each (the store's own is unit-tested).
    selection_bookmarks: ({ folders: fs }) => {
      const under = (id, of) => id === of || (id != null && id !== 1 && under(folders.find((f) => f.id === id)?.parent_id, of));
      return items.filter((b) => fs.some((f) => under(b.folder_id, f))).map((b) => b.id);
    },
    add_note: ({ folder, title }) => {
      const id = nextId++;
      items.push(bm(id, folder, 99, title.trim(), '', 'note'));
      return id;
    },
  };
  window.__TAURI__ = {
    core: {
      invoke: async (cmd, args = {}) => {
        calls.push([cmd, JSON.parse(JSON.stringify(args))]);
        return handlers[cmd] ? handlers[cmd](args) : null;
      },
    },
    event: { listen: async () => () => {} },
  };
}

// An installed browser, so nothing is downloaded: Edge on Windows, Chrome elsewhere.
const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : 'chrome' });
const page = await browser.newPage({ viewport: { width: 1320, height: 820 } });
page.on('pageerror', (e) => { failed++; process.stdout.write(`FAIL page error: ${e.message}\n`); });
await page.addInitScript(fakeTauri);
await page.goto(pathToFileURL(path.join(root, 'app', 'ui', 'index.html')).href);

const idle = () => page.waitForFunction(() => document.body.ariaBusy === 'false');
const tree = () => page.$$eval('#tree li', (lis) => lis.map((li) => li.querySelector('.name').textContent));
const titles = () => page.$$eval('#list li.vrow .title', (els) => els.map((e) => e.textContent));
const status = () => page.textContent('#status');
const calls = (cmd) => page.evaluate((c) => window.__calls.filter(([n]) => n === c).map(([, a]) => a), cmd);
const item = (name) => page.locator('#tree li', { has: page.locator('.name', { hasText: new RegExp(`^${name}$`) }) });
let asked = '';
const answer = (text) => page.once('dialog', (d) => { asked = d.message(); d.accept(text); });
const lastAsk = () => asked;

await idle();
check('the tree shows the root and its folders; collapsed ones hide their children', JSON.stringify(await tree()) === '["Bookmarks","Work","Home"]', JSON.stringify(await tree()));
check('the root is selected and the list shows only its items', JSON.stringify(await titles()) === '["Root page"]', JSON.stringify(await titles()));
check('the status bar names the folder', (await status()).startsWith('1 matching in “Bookmarks”'), await status());
check('the empty search asks for the folder', (await calls('search_ids')).at(-1).opts.folder === 1);

await item('Work').click();
await idle();
const work = await titles();
check('selecting a folder lists its bookmarks and notes in folder order', JSON.stringify(work) === '["Wiki","✎ Standup notes","Tracker"]', JSON.stringify(work));
const note = page.locator('#list li.vrow').nth(1);
check('a note is marked and shows its text, not a URL', (await note.getAttribute('class')).includes('note') && (await note.locator('.meta').textContent()) === 'Ask about the release');
check('subfolders stay out of the list (Explorer style)', !work.some((t) => t.includes('Clients')));
check('keywords follow the folder too', (await calls('keywords')).at(-1).opts.folder === 2);

await item('Work').locator('.twisty').click();
check('expanding shows the child folder', JSON.stringify(await tree()) === '["Bookmarks","Work","Clients","Home"]', JSON.stringify(await tree()));
check('the expand state is saved', JSON.stringify((await calls('set_folder_folded')).at(-1)) === '{"ids":[2],"folded":false}');
await page.focus('#tree');
await page.keyboard.press('ArrowLeft');
check('Left collapses', JSON.stringify(await tree()) === '["Bookmarks","Work","Home"]');
await page.keyboard.press('ArrowRight');
await page.keyboard.press('ArrowRight');
await idle();
check('Right expands, then moves into the child', (await page.textContent('#tree li[aria-selected=true] .name')) === 'Clients' && JSON.stringify(await titles()) === '["Client wiki"]');

await page.fill('#q', 'wiki');
await idle();
const found = await titles();
check('a search covers the whole collection', found.length === 2 && found.includes('Wiki') && found.includes('Client wiki'), JSON.stringify(found));
check('the status bar drops the folder while searching', /^2 matching ·/.test(await status()), await status());
// FLD-14 F10 (Compass "Track Both Panes"): off by default; on, the tree follows the selected item.
const treeSel = () => page.textContent('#tree li[aria-selected=true] .name');
await page.click('#list li.vrow >> nth=' + found.indexOf('Wiki'));
await idle();
check('tracking is off by default: selecting a result leaves the tree alone', (await treeSel()) === 'Clients', await treeSel());
await page.keyboard.press('F10');
check('F10 turns tracking on and says so', /tracking on/i.test(await status()) && (await page.getAttribute('#track-tree', 'aria-checked')) === 'true', await status());
await page.click('#list li.vrow >> nth=' + found.indexOf('Wiki'));
await idle();
check('with tracking on, the tree selects the item\'s folder; the search and list stay', (await treeSel()) === 'Work'
  && (await page.inputValue('#q')) === 'wiki' && (await titles()).length === 2, `${await treeSel()} ${JSON.stringify(await titles())}`);
await page.keyboard.press('ArrowDown');
await idle();
check('moving with the keys tracks too', (await treeSel()) === ((await titles())[1] === 'Client wiki' ? 'Clients' : 'Work'), await treeSel());
await page.keyboard.press('F10');
check('F10 again turns it off', /tracking off/i.test(await status()) && (await page.getAttribute('#track-tree', 'aria-checked')) === 'false', await status());
await item('Home').click();
await idle();
check('choosing a folder clears the search and shows the folder', (await page.inputValue('#q')) === '' && (await titles()).length === 0);

await item('Work').click();
await idle();
await page.locator('#list li.vrow').nth(1).click();
await idle();
check('a note in the properties panel has no URL or link-check fields', !(await page.isVisible('#f-url')) && !(await page.isVisible('#f-check')) && (await page.isVisible('#f-notes')));

await item('Work').click({ button: 'right' });
await page.click('#fctx [data-act=new]');
check('New folder asks for the name in place, in the tree', await page.isVisible('#tree li.naming input:focus'));
await page.keyboard.type('Projects');
await page.keyboard.press('Enter');
await idle();
check('New folder creates it inside the folder and selects it', JSON.stringify((await calls('create_folder')).at(-1)) === '{"parent":2,"name":"Projects"}' && (await page.textContent('#tree li[aria-selected=true] .name')) === 'Projects');
check('its parent opens to show it', (await tree()).includes('Projects'));

await page.focus('#tree');
await page.keyboard.press('F2');
check('F2 renames in place: the name in an input over the row', (await page.inputValue('#tree li.naming input:focus')) === 'Projects'
  && await page.isHidden('#tree li[aria-selected=true]'));
await page.keyboard.type('Side projects');
await page.keyboard.press('Enter');
await idle();
check('F2 renames', (await tree()).includes('Side projects'), JSON.stringify(await tree()));

await item('Work').click();
await idle();
answer();
await page.keyboard.press('Delete');
await idle();
check('Del deletes the folder and its subtree after a confirm with the count', JSON.stringify((await calls('delete_folders')).at(-1)) === '{"ids":[2]}'
  && /^Delete \d+ folders? and \d+ bookmarks?\?/.test(lastAsk())
  && (await page.textContent('#tree li[aria-selected=true] .name')) === 'Bookmarks'
  && !(await titles()).includes('Wiki') && (await titles()).includes('Root page'), `${lastAsk()} | ${JSON.stringify(await titles())}`);
check('its subfolders are gone too', !(await tree()).includes('Clients'));

await item('Home').click();
await idle();
answer('Shopping');
await item('Home').click({ button: 'right' });
await page.click('#fctx [data-act=note]');
await idle();
check('New note adds a note to the folder and selects it', JSON.stringify(await titles()) === '["✎ Shopping"]' && (await page.inputValue('#f-title')) === 'Shopping');

await page.reload();
await idle();
check('the selected folder is remembered', (await page.textContent('#tree li[aria-selected=true] .name')) === 'Home');

await page.click('#kw-head');
check('the Keywords pane collapses', !(await page.isVisible('#kwlist')) && (await page.getAttribute('#kw-head', 'aria-expanded')) === 'false');

// ---- filing: Move to folder, drag and drop, undo (the reload reset the fake) ----
const box = async (loc) => loc.boundingBox();
const drag = async (from, to, dy = 0.5) => {
  const a = await box(from);
  const b = await box(to);
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height * dy, { steps: 6 });
  await page.mouse.up();
  await idle();
};
const row = (n) => page.locator('#list li.vrow').nth(n);
const lastMove = async () => JSON.stringify((await calls('move_items')).at(-1));
const moves = async () => (await calls('move_items')).length;

await item('Work').click();
await idle();
await drag(row(2), row(0), 0.25);
check('dragging a row above another reorders the folder', await lastMove() === '{"folders":[],"bookmarks":[13],"to":2,"beside":{"folder":false,"id":11,"after":false}}'
  && JSON.stringify(await titles()) === '["Tracker","Wiki","✎ Standup notes"]', `${await lastMove()} ${JSON.stringify(await titles())}`);
await page.focus('#list');
await page.keyboard.press('Control+z');
await idle();
check('Ctrl+Z undoes the move and the list shows the old order', JSON.stringify(await titles()) === '["Wiki","✎ Standup notes","Tracker"]' && (await status()).startsWith('Undid: Move'), `${JSON.stringify(await titles())} ${await status()}`);

await drag(row(0), item('Home'));
check('dragging a row onto a tree folder moves it there', await lastMove() === '{"folders":[],"bookmarks":[11],"to":4,"beside":null}'
  && JSON.stringify(await titles()) === '["✎ Standup notes","Tracker"]', `${await lastMove()} ${JSON.stringify(await titles())}`);

await row(0).click();
await row(1).click({ modifiers: ['Control'] });
await idle();
await page.focus('#list');
await page.keyboard.press('Control+m');
check('Ctrl+M opens the folder picker for the selection', await page.isVisible('#move-dlg') && (await page.textContent('#move-title')) === 'Move 2 bookmarks to', await page.textContent('#move-title'));
await page.keyboard.type('cli');
const offered = await page.$$eval('#mv-list li', (lis) => lis.map((li) => li.textContent));
check('the picker filters folders as you type', JSON.stringify(offered) === '["Bookmarks › Work › Clients"]', JSON.stringify(offered));
await page.keyboard.press('Enter');
await idle();
check('Enter moves both in one call', await lastMove() === '{"folders":[],"bookmarks":[12,13],"to":3,"beside":null}' && (await titles()).length === 0, await lastMove());

// ---- Explorer-style Cut (ITEM-15): Ctrl+X marks, Paste moves, Esc clears ----
if (!(await tree()).includes('Clients')) await item('Work').locator('.twisty').click();
await item('Clients').click();
await idle();
await row(0).click();
await page.focus('#list');
const movesBefore = await moves();
const clientTitles = JSON.stringify(await titles());
await page.keyboard.press('Control+x');
await idle();
check('Ctrl+X dims the bookmark and removes nothing', (await row(0).getAttribute('class')).includes('cut') && JSON.stringify(await titles()) === clientTitles
  && (await calls('delete_bookmarks')).length === 0 && (await moves()) === movesBefore, await row(0).getAttribute('class'));
await page.keyboard.press('Escape');
await idle();
check('Esc clears the cut mark', !(await row(0).getAttribute('class')).includes('cut'), await row(0).getAttribute('class'));
await page.keyboard.press('Control+x');
await item('Home').click();
await idle();
await page.focus('#tree');
await page.keyboard.press('Control+v');
await idle();
check('Ctrl+V on a tree folder moves the cut bookmark there in one call', await lastMove() === '{"folders":[],"bookmarks":[14],"to":4,"beside":null}'
  && (await titles()).includes('Client wiki'), `${await lastMove()} ${JSON.stringify(await titles())}`);
await page.locator('#list li.vrow', { hasText: 'Client wiki' }).click();
await idle();
check('the properties panel shows the bookmark\'s folder path (ITEM-11)', (await page.textContent('#f-folder')) === 'Bookmarks › Home', await page.textContent('#f-folder'));
await page.click('#f-folder-pick');
check('its Change… button opens the folder picker for that bookmark', await page.isVisible('#move-dlg') && (await page.textContent('#move-title')) === 'Move “Client wiki” to', await page.textContent('#move-title'));
await page.keyboard.press('Escape');
await item('Clients').click();
await page.focus('#tree');
await page.keyboard.press('Control+x');
await idle();
check('Ctrl+X in the tree dims the folder', (await item('Clients').getAttribute('class')).includes('cut'), await item('Clients').getAttribute('class'));
await item('Home').click();
await item('Home').click({ button: 'right' });
await page.click('#fctx [data-act=paste]');
await idle();
check('folder menu Paste here moves the cut folder', await lastMove() === '{"folders":[3],"bookmarks":[],"to":4,"beside":null}', await lastMove());
await item('Home').click();
await idle();
const homeIds = await page.evaluate(() => window.__TAURI__.core.invoke('search_ids', { query: '', opts: { folder: 4 } }));
await row(0).click();
await page.focus('#list');
await page.keyboard.press('Control+x');
await row(1).click();
await page.keyboard.press('Control+v');
await idle();
check('Ctrl+V in the list pastes right after the selected bookmark (FLD-03)',
  await lastMove() === JSON.stringify({ folders: [], bookmarks: [homeIds[0]], to: 4, beside: { folder: false, id: homeIds[1], after: true } }), `${await lastMove()} ${homeIds}`);

await page.reload();
await idle();
const before = await moves();
await drag(item('Home'), item('Work'));
check('dragging a folder onto another moves it inside, and shows it there', await lastMove() === '{"folders":[4],"bookmarks":[],"to":2,"beside":null}'
  && JSON.stringify(await tree()) === '["Bookmarks","Work","Clients","Home"]', `${await lastMove()} ${JSON.stringify(await tree())}`);
await drag(item('Work'), item('Clients'));
check('a folder can’t be dropped into its own subtree', (await moves()) === before + 1);
await drag(item('Home'), item('Work'), 0.1);
check('dropping near a folder’s top edge puts the folder before it', await lastMove() === '{"folders":[4],"bookmarks":[],"to":1,"beside":{"folder":true,"id":2,"after":false}}'
  && JSON.stringify(await tree()) === '["Bookmarks","Home","Work","Clients"]', `${await lastMove()} ${JSON.stringify(await tree())}`);

await item('Home').click();
await page.keyboard.press('Control+m');
const forFolder = await page.$$eval('#mv-list li', (lis) => lis.map((li) => li.textContent));
check('the picker leaves out the folder itself for a folder move', !forFolder.some((p) => p.includes('Home')), JSON.stringify(forFolder));
await page.keyboard.press('Escape');

await page.focus('#tree');
const creates = (await calls('create_folder')).length;
await page.keyboard.press('Control+Shift+N');
await page.keyboard.press('Escape');
await idle();
check('Esc while naming cancels the new folder', (await calls('create_folder')).length === creates && !(await page.isVisible('#tree li.naming')));
await page.keyboard.press('Control+Shift+N');
await page.keyboard.type('Recipes');
await page.keyboard.press('Enter');
await idle();
check('Ctrl+Shift+N creates a folder inside the selected one', JSON.stringify((await calls('create_folder')).at(-1)) === '{"parent":4,"name":"Recipes"}' && (await tree()).includes('Recipes'), JSON.stringify(await tree()));
await page.keyboard.press('Control+z');
await idle();
check('undoing the new folder takes it out of the tree', !(await tree()).includes('Recipes') && (await page.textContent('#tree li[aria-selected=true] .name')) === 'Bookmarks', JSON.stringify(await tree()));

// ---- import: the tree options are asked before the import runs (XFER-05, KEY-09, Q4) ----
await page.evaluate(() => document.getElementById('import').click());
await page.waitForSelector('#import-sources button');
check('the import dialog pre-fills "folder names as keywords" from Options', await page.isChecked('#import-folder-words'));
check('a new folder named after the source is the default destination', await page.isChecked('input[name=import-into][value=new]'));
check('"replace an empty collection" is offered but off while the collection has items (XFER-05)',
  (await page.isDisabled('input[name=import-into][value=replace]')) && /empty/i.test(await page.textContent('#import-replace-label')));
await page.click('#import-pm35');
await idle();
check('a Powermarks import follows the dialog: into a new folder by default', (await calls('import_pm35')).at(-1)?.newFolder === true, JSON.stringify((await calls('import_pm35')).at(-1)));
await page.uncheck('#import-folder-words');
await page.click('#import-sources button');
await idle();
const imp = (await calls('import_browser')).at(-1);
check('the import gets the choices made in the dialog', imp && imp.folderWords === false && imp.newFolder === true && imp.browser === 'Chrome', JSON.stringify(imp));
check('after the import the new folder is in the tree and selected, its items listed',
  (await page.textContent('#tree li[aria-selected=true] .name')) === 'Chrome (Default)' && JSON.stringify(await titles()) === '["Imported"]', `${JSON.stringify(await tree())} ${JSON.stringify(await titles())}`);
check('the status bar reports added / updated / skipped (XFER-02)', /Merge from Chrome: 1 added in 1 folder \/ 1 updated \/ 1 skipped/.test(await status()), await status());
const report = await page.evaluate(() => ({
  open: document.getElementById('report-dlg').open,
  lists: [...document.querySelectorAll('#report-lists details')].map((d) => [d.querySelector('summary').textContent, d.querySelectorAll('li').length]),
}));
check('the merge report opens with an expandable list per outcome', report.open && JSON.stringify(report.lists.map(([t, n]) => [t.split(':')[0].split(' (')[0], n])) === '[["Added",1],["Updated",1],["Skipped",1]]', JSON.stringify(report));
await page.click('#report-dlg button[value=close]');
await page.focus('#list');
await page.keyboard.press('Control+z');
await idle();
check('Ctrl+Z undoes the whole import', !(await tree()).includes('Chrome (Default)') && (await status()).startsWith('Undid: Import from Chrome'), `${JSON.stringify(await tree())} ${await status()}`);

// ---- export: range "this folder" sends the folder, not ids (XFER-16, XFER-21) ----
await item('Work').click();
await idle();
await page.evaluate(() => document.getElementById('export-open').click());
await page.waitForSelector('#export-dlg[open]');
check('the export dialog offers the selected folder', (await page.textContent('#ex-folder')).includes('“Work”') && !(await page.isDisabled('input[name=ex-scope][value=folder]')));
await page.check('input[name=ex-scope][value=folder]');
await page.click('#ex-go');
await idle();
const ex = (await calls('export_file')).at(-1);
check('a folder export asks for that folder\'s tree', ex && ex.folder === 2 && ex.ids === null && ex.format === 'html', JSON.stringify(ex));
check('the status bar reports the export', /Exported 3 bookmarks to keymarks-bookmarks.html/.test(await status()), await status());
await item('Bookmarks').click();
await idle();
await page.evaluate(() => document.getElementById('export-open').click());
check('at the root "this folder" is off (it would be All)', await page.isDisabled('input[name=ex-scope][value=folder]'));
await page.click('#export-dlg button[data-close]');

// ---- search meets the tree: scope, Folder column, reveal (FIND-07, FIND-08, VIEW-02, FLD-14) ----
check('exact mode offers the Folder field, on by default', await page.isChecked('input[name=field][value=folder]'));
await item('Clients').click();
await idle();
const scope = () => page.evaluate(() => ({ pressed: document.getElementById('scope').ariaPressed, text: document.getElementById('scope').textContent }));
check('the scope starts as the whole collection', (await scope()).pressed === 'false' && /everywhere/i.test((await scope()).text), JSON.stringify(await scope()));
await page.fill('#q', 'wiki');
await idle();
check('an unscoped search finds both wikis', (await titles()).length === 2);
await page.focus('#q');
await page.keyboard.press('Control+Shift+F');
await idle();
check('Ctrl+Shift+F scopes the search to the folder, and says so', (await scope()).pressed === 'true' && (await scope()).text.includes('Clients'), JSON.stringify(await scope()));
check('the scoped search asks for the folder and below', (await calls('search_ids')).at(-1).opts.in_folder === true && (await calls('search_ids')).at(-1).opts.folder === 3);
check('the scoped search lists only what is in the folder', JSON.stringify(await titles()) === '["Client wiki"]', JSON.stringify(await titles()));
check('the status bar names the scope', /^1 matching in “Clients” and below/.test(await status()), await status());
check('the scope is kept with the search options', await page.evaluate(() => JSON.parse(localStorage.getItem('searchOptions')).in_folder === true));
await item('Work').click();
await idle();
check('while scoped, choosing a folder keeps the search and searches there', (await page.inputValue('#q')) === 'wiki' && (await titles()).length === 2 && (await scope()).text.includes('Work'), `${await page.inputValue('#q')} ${JSON.stringify(await titles())}`);
await page.click('#scope');
await idle();
check('clicking the scope goes back to everywhere', (await scope()).pressed === 'false' && (await calls('search_ids')).at(-1).opts.in_folder === false);

await page.click('#view-table');
await page.click('#cols summary');
await page.check('#cols-menu input[value=folder]');
await idle();
const folderCells = await page.$$eval('#table-body tr.vrow', (trs) => trs.map((tr) => tr.lastElementChild.textContent));
check('the Folder column shows each result\'s folder path', folderCells.includes('Bookmarks › Work › Clients') && folderCells.includes('Bookmarks › Work'), JSON.stringify(folderCells));
// VIEW-02: the Folder column sorts by path; double-clicking its divider fits it to the widest cell.
await page.evaluate(() => { document.getElementById('cols').open = false; });
await page.click('#table-head th[data-col=folder] button');
await idle();
check('clicking the Folder header sorts by folder path', JSON.stringify((await calls('search_ids')).at(-1).opts.sort[0]) === '{"column":"folder","desc":false}'
  && (await page.getAttribute('#table-head th[data-col=folder]', 'aria-sort')) === 'ascending', JSON.stringify((await calls('search_ids')).at(-1).opts.sort));
await page.dblclick('#table-head th[data-col=folder] .grip');
const fit = await page.evaluate(() => {
  const n = [...document.querySelectorAll('#table-head th')].findIndex((th) => th.dataset.col === 'folder');
  const widest = Math.max(...[...document.querySelectorAll('#table-body tr.vrow')].map((tr) => tr.children[n].scrollWidth));
  const th = document.querySelectorAll('#table-head th')[n];
  return { widest, col: th.offsetWidth, cellsFit: [...document.querySelectorAll('#table-body tr.vrow')].every((tr) => tr.children[n].scrollWidth <= tr.children[n].clientWidth) };
});
check('double-clicking the Folder divider fits the column to its widest cell', fit.cellsFit && fit.col >= fit.widest && fit.col < fit.widest + 40, JSON.stringify(fit));
await page.click('#table-head th[data-col=folder] button');
await page.click('#table-head th[data-col=folder] button');
await idle();
check('(sort cleared again)', (await calls('search_ids')).at(-1).opts.sort.length === 0);
await page.click('#view-cards');

await item('Work').locator('.twisty').click();
check('(Work collapsed again)', !(await tree()).includes('Clients'));
await page.fill('#q', 'client');
await idle();
await page.locator('#list li.vrow').first().click({ button: 'right' });
await page.click('#bctx [data-act=reveal]');
await idle();
check('Show in folder opens the folders above it and selects its folder', (await tree()).includes('Clients') && (await page.textContent('#tree li[aria-selected=true] .name')) === 'Clients', JSON.stringify(await tree()));
check('Show in folder clears the search and highlights the item in its folder',
  (await page.inputValue('#q')) === '' && (await page.textContent('#list li.vrow[aria-selected=true] .title')) === 'Client wiki', await page.inputValue('#q'));
await page.fill('#q', 'root');
await idle();
await page.focus('#list');
await page.keyboard.press('Control+Shift+L');
await idle();
check('Ctrl+Shift+L shows the selected result in its folder', (await page.textContent('#tree li[aria-selected=true] .name')) === 'Bookmarks' && (await page.inputValue('#q')) === '');

// ---- New Item Folder (ITEM-04, ITEM-01, ITEM-06) ----
const inboxMarked = () => page.$$eval('#tree li.inbox .name', (els) => els.map((e) => e.textContent));
check('no folder is marked as the New Item Folder before one is set', (await inboxMarked()).length === 0);
await item('Home').click({ button: 'right' });
check('the folder menu offers Set as New Item Folder', !(await page.isDisabled('#fctx [data-act=inbox]')));
await page.click('#fctx [data-act=inbox]');
await idle();
check('Set as New Item Folder asks the store for it', JSON.stringify((await calls('set_new_item_folder')).at(-1)) === '{"id":4}');
check('the tree marks the New Item Folder', JSON.stringify(await inboxMarked()) === '["Home"]', JSON.stringify(await inboxMarked()));
check('it is one undo step', (await page.getAttribute('#undo', 'title')).includes('Set New Item Folder'), await page.getAttribute('#undo', 'title'));
await item('Home').click({ button: 'right' });
check('the menu item is off for the folder that already is it', await page.isDisabled('#fctx [data-act=inbox]'));
await page.keyboard.press('Escape');
await item('Work').click();
await idle();
await row(0).click();
const selId = (await page.evaluate(() => window.__TAURI__.core.invoke('search_ids', { query: '', opts: { folder: 2 } })))[0];
await page.focus('#list');
await page.keyboard.press('Insert');
await page.fill('#n-url', 'https://here.example/');
await page.click('#new-form button[type=submit]');
await idle();
check('a bookmark added in the app goes to the selected folder, not the inbox', (await calls('add_bookmark')).at(-1)?.folder === 2, JSON.stringify((await calls('add_bookmark')).at(-1)));
check('it goes right after the selected bookmark (FLD-03)', (await calls('add_bookmark')).at(-1)?.after === selId, `${JSON.stringify((await calls('add_bookmark')).at(-1))} vs ${selId}`);
// The inbox deleted: the next clipboard add recreates it as "New" and the tree shows it.
await item('Home').click();
await idle();
answer();
await page.focus('#tree');
await page.keyboard.press('Delete');
await idle();
check('the inbox folder can be deleted', !(await tree()).includes('Home'), JSON.stringify(await tree()));
await page.focus('#list');
await page.keyboard.press('Alt+Insert');
await idle();
check('a clipboard add after the inbox was deleted shows the recreated "New" folder, marked', JSON.stringify(await inboxMarked()) === '["New"]', JSON.stringify(await tree()));

// ---- Duplicate URLs view (SAVD-10): Ctrl+D lists the groups; Merge resolves the focused one's ----
await page.evaluate(() => window.__addItem(1, 'Wiki copy', 'http://www.Wiki.example'));
await page.focus('#list');
await page.keyboard.press('Control+d');
await idle();
check('Ctrl+D shows the duplicate group, the bar and "Duplicate URLs [1]"', JSON.stringify(await titles()) === '["Wiki","Wiki copy"]' && !(await page.isHidden('#dup-bar'))
  && (await page.textContent('#dup-view')).includes('Duplicate URLs [1]'), `${JSON.stringify(await titles())} ${await page.textContent('#dup-view')}`);
await page.click('#dup-merge');
await idle();
const merged = (await calls('merge_duplicates')).at(-1);
check('Merge merges into the focused bookmark, one undo step', merged?.keep === 11 && merged.merge === true && (await titles()).length === 0
  && (await page.getAttribute('#undo', 'title')).includes('Merge duplicates'), `${JSON.stringify(merged)} ${JSON.stringify(await titles())}`);
await page.keyboard.press('Control+z');
await idle();
check('Ctrl+Z brings the copy back into the view', JSON.stringify(await titles()) === '["Wiki","Wiki copy"]', JSON.stringify(await titles()));
await page.focus('#list');
await page.keyboard.press('Control+d');
await idle();
check('Ctrl+D again leaves the view', await page.isHidden('#dup-bar') && !(await page.textContent('#status')).startsWith('Duplicate URLs'), await page.textContent('#status'));

// ---- Folder notes (NOTE-02): the tree's folder in the panel, saved on blur, undoable ----
await page.click('#tree li:has-text("Work") .name');
await idle();
check('a folder chosen in the tree shows its title and notes box in the panel', (await page.textContent('#fn-title')) === 'Work' && (await page.inputValue('#fn-note')) === '',
  await page.textContent('#panel'));
await page.fill('#fn-note', 'Client work and the wiki ');
await page.focus('#list');
await idle();
const noted = (await calls('set_folder_note')).at(-1);
check('leaving the notes box saves the folder note, one undo step', noted?.id === 2 && noted.note === 'Client work and the wiki '
  && (await page.getAttribute('#undo', 'title')).includes('Note on folder'), JSON.stringify(noted));
check('focusing the list shows the bookmark again', (await page.$('#form')) !== null && (await page.$('#fn-note')) === null);
await page.click('#tree li:has-text("Work") .name');
await idle();
check('the saved note shows when the folder is chosen again', (await page.inputValue('#fn-note')) === 'Client work and the wiki', await page.inputValue('#fn-note'));
await page.keyboard.press('Control+z');
await idle();
check('Ctrl+Z takes the note back', (await page.inputValue('#fn-note')) === '', await page.inputValue('#fn-note'));

// ---- Sort folder (ORD-01): folder menu → dialog → one store call, one undo step ----
await page.click('#tree li:has-text("Work") .name', { button: 'right' });
await page.click('#fctx [data-act=sort]');
await page.selectOption('#so-dir', 'down');
await page.click('#sort-form button[type=submit]');
await idle();
const sorted = await page.evaluate(() => window.__sorted);
check('Sort folder sends the folder, key, direction, folders first and sub-folders', JSON.stringify(sorted) === '{"id":2,"by":"title","descending":true,"foldersAt":"first","recursive":true}'
  && JSON.stringify((await titles()).slice(0, 3)) === '["Wiki","Tracker","✎ Standup notes"]', `${JSON.stringify(sorted)} ${JSON.stringify(await titles())}`);
check('the sort is an undo step', (await page.getAttribute('#undo', 'title')).includes('Sort folder'), await page.getAttribute('#undo', 'title'));

// ---- Dead Links view (SAVD-09): Ctrl+L lists dead links across folders; Esc returns ----
await page.evaluate(() => { window.__addItem(4, 'Gone page', 'https://gone.example/'); });
await page.evaluate(() => window.__setStatus('Gone page', 'not_found'));
await page.focus('#list');
await page.keyboard.press('Control+l');
await idle();
check('Ctrl+L shows the dead links from every folder, "Dead Links [1]"', JSON.stringify(await titles()) === '["✗ Gone page"]' && (await page.textContent('#dead-view')).includes('Dead Links [1]')
  && (await page.textContent('#status')).startsWith('Dead Links'), `${JSON.stringify(await titles())} ${await page.textContent('#dead-view')}`);
await page.focus('#list');
await page.keyboard.press('Escape');
await idle();
check('Esc leaves the Dead Links view', !(await page.textContent('#status')).startsWith('Dead Links'), await page.textContent('#status'));

// ---- Smart selection in the tree (FLD-06) and folder menu Open all (VIEW-16) ----
await item('Bookmarks').click();
await idle();
await item('Work').click();
await idle();
if (!(await tree()).includes('Clients')) await item('Work').locator('.twisty').click();
await item('New').click({ modifiers: ['Control'] });
const newId = Number(await item('New').getAttribute('data-id'));
const chosen = () => page.$$eval('#tree li[aria-selected=true] .name', (els) => els.map((e) => e.textContent));
check('Ctrl+click adds a folder to the tree selection; the list keeps the folder', JSON.stringify(await chosen()) === '["Work","New"]'
  && (await titles()).includes('Wiki'), `${JSON.stringify(await chosen())} ${JSON.stringify(await titles())}`);
await item('New').click({ button: 'right' });
check('the folder menu names the selection and hides single-folder commands', (await page.textContent('#fctx-title')) === '2 folders'
  && await page.isHidden('#fctx [data-act=rename]') && await page.isVisible('#fctx [data-act=openall]'), await page.textContent('#fctx-title'));
await page.click('#fctx [data-act=openall]');
await idle();
const opened = (await calls('open_bookmark')).map((a) => a.id).sort();
const expect = await page.evaluate((id) => window.__TAURI__.core.invoke('selection_bookmarks', { folders: [2, id], bookmarks: [] }), newId);
const links = (await page.evaluate((ids) => window.__TAURI__.core.invoke('get_bookmarks', { ids }), expect)).filter((b) => b.kind !== 'note').map((b) => b.id).sort();
check('Open all asks for the bookmarks under both folders and opens each link once, notes skipped', JSON.stringify((await calls('selection_bookmarks'))[0]) === JSON.stringify({ folders: [2, newId], bookmarks: [] })
  && opened.length > 0 && JSON.stringify(opened) === JSON.stringify(links) && opened.includes(14), `${JSON.stringify(opened)} vs ${JSON.stringify(links)}`);
await page.focus('#tree');
await page.keyboard.press('Control+m');
check('Ctrl+M in the tree moves the whole selection', (await page.textContent('#move-title')) === 'Move 2 folders to', await page.textContent('#move-title'));
await page.keyboard.press('Escape');
await item('Bookmarks').click({ modifiers: ['Shift'] });
check('Shift+click selects the shown range from the selected folder', JSON.stringify(await chosen()) === '["Bookmarks","Work"]', JSON.stringify(await chosen()));
await item('New').click();
await idle();
check('a plain click goes back to one folder', JSON.stringify(await chosen()) === '["New"]', JSON.stringify(await chosen()));
await item('Work').click({ modifiers: ['Control'] });
answer();
await page.focus('#tree');
await page.keyboard.press('Delete');
await idle();
check('Del on two selected folders deletes both after one confirm with the total (FLD-06)',
  JSON.stringify((await calls('delete_folders')).at(-1)?.ids?.sort()) === JSON.stringify([2, newId].sort())
  && /^Delete \d+ folders and \d+ bookmarks?\?/.test(lastAsk()) && !(await tree()).includes('Work'), lastAsk());

// Settings > Duplicates (SYS-12): the switches show the stored rules and save back as url_rules.
await page.evaluate(() => document.getElementById('settings-open').click());
await page.waitForSelector('#settings[open]');
const boxes = await page.$$eval('#s-dups input[type=checkbox]', (els) => els.map((e) => e.checked));
check('Settings shows the duplicate rules: four ignored, port kept', JSON.stringify(boxes) === '[true,true,true,true,false]', JSON.stringify(boxes));
await page.setChecked('#s-url-protocol', false);
await page.setChecked('#s-url-port', true);
await page.click('#s-save');
await idle();
const saved = (await calls('save_settings')).at(-1)?.settings?.url_rules;
check('Save sends every switch as url_rules', JSON.stringify(saved) === '{"protocol":false,"www":true,"trailing_slash":true,"host_case":true,"port":true}', JSON.stringify(saved));

// Settings > Folders (SYS-12, Q19): tree tracking, the New Item Folder and folder-name
// keywords in one place; Save applies only what changed.
{
  await page.evaluate(() => document.getElementById('settings-open').click());
  await page.waitForSelector('#settings[open]');
  const shown = await page.evaluate(() => ({
    track: document.querySelector('#s-folders #s-track').checked,
    inbox: document.querySelector('#s-folders #s-newitems').value,
    label: document.querySelector('#s-newitems').selectedOptions[0]?.textContent,
    kw: document.querySelector('#s-folders #s-folderkw').checked,
  }));
  check('Settings > Folders shows tracking off, the New Item Folder and the folder-keywords switch', JSON.stringify(shown) === '{"track":false,"inbox":"","label":"(none yet: a “New” folder is made at the top on the first add)","kw":true}', JSON.stringify(shown));
  const before = (await calls('set_new_item_folder')).length;
  await page.click('#s-save');
  await idle();
  check('Save with the New Item Folder unchanged does not set it again', (await calls('set_new_item_folder')).length === before);
  await page.evaluate(() => document.getElementById('settings-open').click());
  await page.waitForSelector('#settings[open]');
  await page.setChecked('#s-track', true);
  await page.selectOption('#s-newitems', '1');
  await page.click('#s-save');
  await idle();
  check('Save sets the chosen New Item Folder', JSON.stringify((await calls('set_new_item_folder')).at(-1)) === '{"id":1}');
  check('Save turns tree tracking on (as F10)', (await page.getAttribute('#track-tree', 'aria-checked')) === 'true');
  await page.evaluate(() => document.getElementById('settings-open').click());
  await page.waitForSelector('#settings[open]');
  check('Settings then shows that folder and tracking on', (await page.inputValue('#s-newitems')) === '1' && (await page.isChecked('#s-track')), await page.inputValue('#s-newitems'));
  const n = (await calls('set_new_item_folder')).length;
  await page.click('#s-save');
  await idle();
  check('Save again leaves the New Item Folder alone', (await calls('set_new_item_folder')).length === n);
  await page.keyboard.press('F10');
}

// Live refresh (WEB-10): an extension add shows in the open list and tree, no manual refresh.
{
  await page.click('#tree li:has-text("Bookmarks") .name');
  await idle();
  const before = JSON.stringify(await tree());
  await page.evaluate(() => window.__extensionAdd('From the browser', 'https://ext.example/'));
  await page.evaluate(() => window.__extensionAdd('Second add', 'https://ext2.example/', true));
  const inList = await page.waitForFunction(() => [...document.querySelectorAll('#list li.vrow .title')].some((e) => e.textContent === 'From the browser'), null, { timeout: 4000 }).then(() => true, () => false);
  await idle();
  check('an extension add shows in the open list without a refresh', inList, JSON.stringify(await titles()));
  const made = await page.waitForFunction(() => [...document.querySelectorAll('#tree li .name')].some((e) => e.textContent === 'New'), null, { timeout: 4000 }).then(() => true, () => false);
  check('a New Item Folder the add made shows in the tree', made, `${before} -> ${JSON.stringify(await tree())}`);
}

// ---- Tree commands (FLD-10) and the tree keyboard (FLD-15) ----
{
  await page.reload();
  await idle();
  // Bookmarks > Work > Clients > Contracts; Home > Garden; Hobbies. All collapsed.
  await page.evaluate(() => { window.__addFolder(3, 'Contracts'); window.__addFolder(4, 'Garden'); window.__addFolder(1, 'Hobbies'); });
  await page.waitForFunction(() => [...document.querySelectorAll('#tree li .name')].some((e) => e.textContent === 'Hobbies'), null, { timeout: 4000 });
  await item('Bookmarks').click();
  await idle();
  const shown = async () => JSON.stringify(await tree());
  const writes = async () => (await calls('set_folder_folded')).length;
  const sel = () => page.textContent('#tree li[aria-selected=true] .name');
  const more = async (id) => { await page.click('#more summary'); await page.click(`#${id}`); await idle(); };

  let n = await writes();
  await item('Bookmarks').click({ button: 'right' });
  await page.click('#fctx [data-act=expandall]');
  await idle();
  check('folder menu Expand all opens every folder', await shown() === '["Bookmarks","Work","Clients","Contracts","Home","Garden","Hobbies"]', await shown());
  check('Expand all is one store write', (await writes()) === n + 1 && (await calls('set_folder_folded')).at(-1).ids.length >= 3, JSON.stringify((await calls('set_folder_folded')).slice(n)));

  n = await writes();
  await more('tree-collapseall');
  check('⋯ menu Collapse all folds everything to the top level', await shown() === '["Bookmarks","Work","Home","Hobbies"]', await shown());
  check('Collapse all is one store write', (await writes()) === n + 1);

  await more('tree-expandall');
  await item('Contracts').click();
  await idle();
  n = await writes();
  await item('Contracts').click({ button: 'right' });
  await page.click('#fctx [data-act=collapseothers]');
  await idle();
  check('Collapse others keeps the path to the selected folder open and folds the rest', await shown() === '["Bookmarks","Work","Clients","Contracts","Home","Hobbies"]'
    && (await sel()) === 'Contracts', await shown());
  const others = (await calls('set_folder_folded')).at(-1);
  check('Collapse others is one store write, of only the folders off the path', (await writes()) === n + 1
    && others.folded && others.ids.includes(4) && !others.ids.some((id) => [1, 2, 3].includes(id)), JSON.stringify(others));

  await more('tree-collapseall');
  check('Collapse all with a hidden selection selects the folder now shown in its place', (await sel()) === 'Work' && (await titles()).includes('Wiki'), await sel());
  check('menu items keep the tree focusable and one folder selected', (await page.$$('#tree li[aria-selected=true]')).length === 1);

  // Keypad: * opens everything below the selected folder, + and - open and close it.
  await page.focus('#tree');
  await page.keyboard.press('NumpadMultiply');
  check('Num * expands everything below the selected folder only', await shown() === '["Bookmarks","Work","Clients","Contracts","Home","Hobbies"]', await shown());
  await page.keyboard.press('NumpadSubtract');
  check('Num - collapses the selected folder (aria-expanded false)', await shown() === '["Bookmarks","Work","Home","Hobbies"]'
    && (await item('Work').getAttribute('aria-expanded')) === 'false', await shown());
  await page.keyboard.press('NumpadAdd');
  check('Num + expands it again (aria-expanded true)', (await shown()).includes('Clients') && (await item('Work').getAttribute('aria-expanded')) === 'true', await shown());
  await page.keyboard.press('Home');
  await idle();
  check('Home selects the top folder', (await sel()) === 'Bookmarks');
  await page.keyboard.press('NumpadMultiply');
  check('Num * on the top folder expands the whole tree', await shown() === '["Bookmarks","Work","Clients","Contracts","Home","Garden","Hobbies"]', await shown());
  await page.keyboard.press('End');
  await idle();
  check('End selects the last shown folder', (await sel()) === 'Hobbies');
  await page.keyboard.press('ArrowUp');
  await idle();
  check('Up moves the selection and the list follows', (await sel()) === 'Garden');
  await page.keyboard.press('ArrowLeft');
  await idle();
  check('Left on a folder with nothing open goes to its parent', (await sel()) === 'Home');
  await page.keyboard.press('ArrowDown');
  await idle();
  check('Down moves down', (await sel()) === 'Garden');

  // Type-ahead.
  await page.keyboard.press('Home');
  await page.waitForTimeout(1100);
  await page.keyboard.press('h');
  await idle();
  check('a letter jumps to the next folder starting with it', (await sel()) === 'Home', await sel());
  await page.keyboard.press('h');
  await idle();
  check('the same letter again cycles to the next one', (await sel()) === 'Hobbies', await sel());
  await page.keyboard.press('h');
  await idle();
  check('and wraps around', (await sel()) === 'Home', await sel());
  await page.waitForTimeout(1100);
  await page.keyboard.type('co');
  await idle();
  check('typed letters match the start of a name (co → Contracts, past Clients)', (await sel()) === 'Contracts', await sel());
  check('type-ahead keeps the tree focused', await page.evaluate(() => document.activeElement.id === 'tree'));

  // Space renames in place (once typing has paused); Esc cancels; Enter keeps, one undo step.
  await page.keyboard.press('Space');
  check('Space mid-type is part of the name, not a rename', !(await page.isVisible('#tree li.naming')));
  await page.waitForTimeout(1100);
  await item('Home').click();
  await idle();
  await page.focus('#tree');
  const renames = (await calls('rename_folder')).length;
  await page.keyboard.press('F2');
  await page.keyboard.type('Nope');
  await page.keyboard.press('Escape');
  check('Esc cancels the rename: no store call, the name and focus come back', (await calls('rename_folder')).length === renames
    && (await shown()).includes('"Home"') && await page.evaluate(() => document.activeElement.id === 'tree') && await page.isVisible('#tree li[aria-selected=true]'));
  await page.keyboard.press('Space');
  check('Space renames in place', (await page.inputValue('#tree li.naming input:focus')) === 'Home');
  await page.keyboard.type('House');
  await page.keyboard.press('Enter');
  await idle();
  check('Enter keeps the new name, one store call', (await calls('rename_folder')).length === renames + 1 && (await shown()).includes('"House"')
    && /^Renamed to “House”/.test(await status()), await status());
  await page.keyboard.press('Control+z');
  await idle();
  check('Ctrl+Z undoes the rename in one step', (await shown()).includes('"Home"') && !(await shown()).includes('House'), await shown());
  await page.focus('#tree');
  await item('Bookmarks').click();
  await idle();
  await page.focus('#tree');
  await page.keyboard.press('F2');
  check('the top folder is not renamed', !(await page.isVisible('#tree li.naming')) && /can’t be renamed/.test(await status()), await status());

  // Keys that were there before still work from the tree.
  await page.keyboard.press('Control+Shift+N');
  check('Ctrl+Shift+N still names a new folder in place (not a type-ahead n)', await page.isVisible('#tree li.naming input:focus') && (await page.inputValue('#tree li.naming input')) === 'New folder');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Enter');
  check('Enter in the tree goes to the folder\'s list', await page.evaluate(() => document.activeElement.id === 'list'));
  // Table view shows #tablewrap, not #list (real-app check 41 caught Enter doing nothing there).
  await page.click('#view-table');
  await page.focus('#tree');
  await page.keyboard.press('Enter');
  check('Enter in the tree goes to the table in table view', await page.evaluate(() => document.activeElement.id === 'tablewrap'));
  await page.click('#view-cards');
}

// ---- FLD-12 Backspace, VIEW-04 F5, FLD-09 restore, FLD-17 Delete Empty Folders, FIND-13 Find similar ----
{
  await page.reload();
  await idle();
  const sel = () => page.textContent('#tree li[aria-selected=true] .name');
  await item('Work').click();
  await idle();
  await page.focus('#tree');
  await page.keyboard.press('Backspace');
  await idle();
  check('FLD-12: Backspace in the tree selects the parent folder', (await sel()) === 'Bookmarks' && (await titles()).join() === 'Root page', await sel());
  await page.keyboard.press('Backspace');
  check('FLD-12: Backspace on the top folder does nothing', (await sel()) === 'Bookmarks' && !/rror/.test(await status()));
  await item('Work').click();
  await idle();
  await page.focus('#tree');
  await page.keyboard.press('F2');
  await page.keyboard.press('Backspace');
  check('FLD-12: Backspace while renaming edits the text and keeps the folder', (await sel()) === 'Work' && (await page.isVisible('#tree li.naming input')) && (await page.inputValue('#tree li.naming input')) === '');
  await page.keyboard.press('Escape');
  await page.focus('#q');
  await page.keyboard.press('Backspace');
  check('FLD-12: Backspace in the search box does not move the tree', (await sel()) === 'Work');

  // VIEW-04
  await page.fill('#q', 'wiki');
  await idle();
  const searches = (await calls('search_ids')).length;
  await page.keyboard.press('F5');
  await idle();
  const after = await calls('search_ids');
  check('VIEW-04: F5 runs the current query again (and keeps it)', after.length === searches + 1 && after.at(-1).query === 'wiki' && (await page.inputValue('#q')) === 'wiki' && /Refreshed/.test(await status()), `${after.length - searches} ${await status()}`);
  await page.fill('#q', '');
  await idle();

  // FIND-13
  await page.evaluate(() => window.__addItem(2, 'Shop', 'https://www.shop.example/a/b?c=1'));
  await item('Home').click();
  await idle();
  await item('Work').click();
  await idle();
  const row = page.locator('#list li.vrow', { hasText: 'Shop' });
  await row.click({ button: 'right' });
  await page.click('#bctx [data-act=similar]');
  await idle();
  const sim = (await calls('search_ids')).at(-1);
  check('FIND-13: Find similar searches the site (no www) in the URL field, everywhere', (await page.inputValue('#q')) === 'shop.example'
    && sim.query === 'shop.example' && sim.opts.mode === 'exact' && JSON.stringify(sim.opts.fields) === '["url"]' && sim.opts.in_folder === false, JSON.stringify(sim));
  check('FIND-13: the options box shows Exact text', (await page.inputValue('#mode')) === 'exact');
  await page.fill('#q', '');
  await page.selectOption('#mode', 'all');
  await idle();

  // FLD-09: the folder and the item come back after a restart (reload keeps localStorage).
  await item('Work').click();
  await idle();
  await page.locator('#list li.vrow', { hasText: 'Tracker' }).click();
  await idle();
  check('FLD-09: choosing an item keeps it with the folder', (await page.evaluate(() => [localStorage.getItem('folder'), localStorage.getItem('item')])).join() === '2,13');
  await page.reload();
  await idle();
  check('FLD-09: on start the last folder is selected', (await sel()) === 'Work');
  check('FLD-09: on start the last item is selected', (await page.textContent('#list li.sel .title')) === 'Tracker', await page.textContent('#list li.sel .title').catch(() => '(none)'));
  await page.evaluate(() => { localStorage.setItem('folder', '99'); localStorage.setItem('item', '13'); });
  await page.reload();
  await idle();
  check('FLD-09: a deleted folder falls back to the top folder, the item is dropped', (await sel()) === 'Bookmarks' && (await page.textContent('#list li.sel .title')) === 'Root page', await sel());
  await page.evaluate(() => { localStorage.setItem('folder', '2'); localStorage.setItem('item', '9999'); });
  await page.reload();
  await idle();
  check('FLD-09: a deleted item leaves the folder\'s first item selected', (await sel()) === 'Work' && !!(await page.$('#list li.sel')));

  // FLD-17: Home > Garden, Hobbies and Work > Clients > Contracts hold nothing.
  await page.evaluate(() => { window.__addFolder(3, 'Contracts'); window.__addFolder(4, 'Garden'); window.__addFolder(1, 'Hobbies'); });
  await page.waitForFunction(() => [...document.querySelectorAll('#tree li .name')].some((e) => e.textContent === 'Hobbies'), null, { timeout: 4000 });
  await page.click('#more summary');
  await page.click('#tree-deleteempty');
  await page.waitForSelector('#empty-dlg[open]');
  const listed = await page.$$eval('#empty-list li', (els) => els.map((e) => e.textContent));
  check('FLD-17: the preview lists every empty folder with its path, empty chains included', JSON.stringify(listed) === '["Home","Hobbies","Home › Garden","Work › Clients › Contracts"]', JSON.stringify(listed));
  await page.click('#empty-dlg button[value=cancel]');
  check('FLD-17: Cancel deletes nothing', !(await calls('delete_empty_folders')).length && (await tree()).includes('Home'));
  await page.click('#more summary');
  await page.click('#tree-deleteempty');
  await page.waitForSelector('#empty-dlg[open]');
  await page.click('#empty-dlg button[value=delete]');
  await idle();
  check('FLD-17: Delete removes them in one store call, and the tree shows the rest', (await calls('delete_empty_folders')).length === 1 && JSON.stringify(await tree()) === '["Bookmarks","Work"]' && /Deleted 4 empty folders/.test(await status()), `${JSON.stringify(await tree())} ${await status()}`);
  await page.keyboard.press('Control+z');
  await idle();
  check('FLD-17: Ctrl+Z brings them all back in one step', (await tree()).includes('Home') && (await tree()).includes('Hobbies'), JSON.stringify(await tree()));
  await page.click('#more summary');
  await page.click('#tree-deleteempty');
  await page.waitForSelector('#empty-dlg[open]');
  await page.click('#empty-dlg button[value=delete]');
  await idle();
  await page.click('#more summary');
  await page.click('#tree-deleteempty');
  await idle();
  check('FLD-17: with none left it says so and opens no dialog', /No empty folders/.test(await status()) && !(await page.isVisible('#empty-dlg')), await status());
}

// Top bar dropdowns (#3773): Display opens over the page like the others (no reflow, search box
// keeps its width), one is open at a time, Esc and an outside click close it. TOPBAR_SHOTS=<dir>
// saves the screenshots and prints the numbers.
{
  const bar = () => page.evaluate(() => ({ h: document.querySelector('header').getBoundingClientRect().height, q: document.getElementById('q').getBoundingClientRect().width }));
  const open = () => page.$$eval('header details[open]', (els) => els.map((e) => e.id));
  for (const [w, h] of [[1320, 820], [1024, 700]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.mouse.click(w / 2, h - 5);
    const before = await bar();
    await page.click('#display summary');
    const after = await bar();
    if (process.env.TOPBAR_SHOTS) {
      process.stdout.write(`${w}: bar ${before.h}->${after.h} px, search ${before.q}->${after.q} px\n`);
      await page.screenshot({ path: path.join(process.env.TOPBAR_SHOTS, `${w === 1320 ? 'wide' : 'narrow'}-display.png`) });
    }
    check(`${w} wide: opening Display leaves the top bar height and the search box width alone`, before.h === after.h && before.q === after.q, `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
    await page.click('#display summary');
  }
  await page.setViewportSize({ width: 1320, height: 820 });
  await page.click('#display summary');
  await page.click('#opts summary');
  check('opening one drop-down closes the others', JSON.stringify(await open()) === '["opts"]', JSON.stringify(await open()));
  await page.click('#more summary');
  check('only one drop-down is open at a time (Options, then more)', JSON.stringify(await open()) === '["more"]', JSON.stringify(await open()));
  await page.click('#display summary');
  await page.keyboard.press('Escape');
  check('Esc closes the open drop-down and puts focus back on its button', !(await open()).length && (await page.evaluate(() => document.activeElement === document.querySelector('#display summary'))));
  await page.click('#display summary');
  await page.mouse.click(660, 700);
  check('a click outside closes it', !(await open()).length);
}

// Top bar (#3773 item 2): checkbox rows are one line, every control has a tooltip and a name, and
// the shortcuts in the tooltips are the ones the F1 list shows.
{
  if (process.env.TOPBAR_SHOTS) {
    for (const [w, h] of [[1320, 820], [1024, 700]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.mouse.click(w / 2, h - 5);
      await page.screenshot({ path: path.join(process.env.TOPBAR_SHOTS, `${w}-toolbar-after2.png`), clip: { x: 0, y: 0, width: w, height: 60 } });
      await page.click('#display summary');
      await page.screenshot({ path: path.join(process.env.TOPBAR_SHOTS, `${w}-display-after2.png`), clip: { x: 0, y: 0, width: w, height: 240 } });
      await page.click('#display summary');
    }
    await page.setViewportSize({ width: 1320, height: 820 });
  }
  for (const m of ['opts', 'cols', 'display']) {
    if (m === 'cols') { await page.click('#view-table'); }
    await page.click(`#${m} summary`);
    const rows = await page.$$eval(`#${m} .menu label:has(input[type=checkbox])`, (ls) => ls.map((l) => {
      const b = l.querySelector('input').getBoundingClientRect(), r = l.getBoundingClientRect();
      const range = document.createRange(); range.selectNodeContents(l);
      const t = [...range.getClientRects()].filter((x) => x.width > 0).pop();
      return { sameRow: Math.abs((b.top + b.bottom) / 2 - (r.top + r.bottom) / 2) < 6 && b.left < r.left + 20 && t && Math.abs((t.top + t.bottom) / 2 - (b.top + b.bottom) / 2) < 8, b: [b.left, b.top, b.height], r: [r.left, r.top, r.height] };
    }));
    check(`#${m} menu: every checkbox sits on one line with its label (${rows.length})`, rows.length > 0 && rows.every((x) => x.sameRow), JSON.stringify(rows.filter((x) => !x.sameRow)));
    await page.click(`#${m} summary`);
    if (m === 'cols') await page.click('#view-cards');
  }
  await page.evaluate(() => document.getElementById('cols').hidden = false);
  const ctl = await page.$$eval('header > input, header > button, header > select, header summary, header .seg button, header .menu > button', (els) => els.map((e) => ({
    id: e.id || e.textContent.trim(), title: e.title, name: e.getAttribute('aria-label') || e.textContent.trim() })));
  const bad = ctl.filter((c) => !c.title.trim() || !c.name);
  check(`every top-bar control and ⋯ item has a tooltip and an accessible name (${ctl.length})`, ctl.length >= 20 && !bad.length, JSON.stringify(bad));
  const iconBtns = await page.$$eval('#save-search, #undo, #redo, #more summary', (els) => els.map((e) => ({ id: e.id || 'more', svg: !!e.querySelector('svg[aria-hidden=true]'), text: e.textContent.trim() })));
  check('star, undo, redo and more are SVG icons with no glyph text', iconBtns.every((i) => i.svg && !i.text), JSON.stringify(iconBtns));
  const keysList = await page.$$eval('#keys-dlg td:first-child', (els) => els.map((e) => e.textContent));
  const quoted = ctl.map((c) => [c.id, (c.title.match(/\(([^()]*(?:Ctrl|Alt|F\d+|Insert)[^()]*)\)\s*$/) || [])[1]]).filter(([, k]) => k);
  const notInF1 = quoted.filter(([, k]) => !keysList.some((cell) => cell.split(/ or | \/ /).includes(k) || cell === k));
  check(`tooltip shortcuts match the F1 list (${quoted.map(([i, k]) => `${i}=${k}`).join(', ')})`, quoted.length >= 8 && !notInF1.length, JSON.stringify(notInF1));
  await page.evaluate(() => document.getElementById('cols').hidden = true);
}

// F1 list (SYS-09, Q18): every folder key that works now is listed.
{
  const keys = await page.$$eval('#keys-dlg td:first-child', (els) => els.map((e) => e.textContent));
  const want = ['Ctrl+Shift+N', 'F2 or Space / Del', 'Letters', 'Num + / Num − / Num *', '↑ ↓ ← → Home End', 'Ctrl+M', 'Ctrl+X', 'Ctrl+V', 'F10', 'Ctrl+Shift+F', 'Ctrl+Shift+L', 'Ctrl+D', 'Ctrl+L', 'Backspace', 'F5', 'Menu'];
  const missing = want.filter((k) => !keys.includes(k));
  check('the F1 list names every built folder key', !missing.length, `missing ${missing.join(', ')}`);
}

await browser.close();
process.stdout.write(failed ? `${failed} failed\n` : 'all passed\n');
process.exit(failed ? 1 : 0);
