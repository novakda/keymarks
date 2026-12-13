# Top bar and menu UX: evaluation (#3773)

Question (Dan): the top bar and menus feel unusual; expanding Display reflows and resizes the
whole bar. What would it take to look like a standard desktop app?

Method: the real `app/ui` page rendered headless in Chrome with the tree suite's fake backend, at
1320x820 (typical desktop) and 1024x700, bar collapsed, Display open, Options open, "more" open.
Screenshots: `docs/topbar-ux/` (`wide-collapsed.png`, `wide-display.png`, `narrow-display.png`,
`wide-more.png`). Measured with `getBoundingClientRect`, so the numbers below are real.

## What is there now

One `<header>` flex row, left to right: search box, "Everywhere" scope toggle, star (save
search), search-mode select, **Options** drop-down, Cards/Table segmented toggle, (Columns,
Table view only), **Display** drop-down, undo/redo, and a `⋯` menu that holds every command
(New bookmark, New folder, Add from clipboard, Import, Export, Check all, Backups, Settings,
tree expand/collapse, tracking, shortcuts). There is a status line at the bottom. There is no
menu bar, no icon toolbar, and no access keys; F10 is taken by tree tracking (Windows apps use
F10/Alt for the menu bar).

## Findings

1. **Display breaks the bar (a real bug, not a style choice).** `#opts`, `#cols` and `#more`
   have `position: relative` and an absolutely positioned `.menu`; `#display` has neither. Its
   menu is in normal flow, so opening it makes the `<details>` 374 px wide and 83 px tall:
   the bar grows from 58 px to 104 px, and every control below it jumps down 46 px
   (the whole list and tree move). The search box shrinks from 564 px to 257 px at 1320 wide,
   and to **22 px** (unusable) at 1024 wide. "Display" is also the one drop-down drawn without
   a button border or the `secondary` look of its neighbours.
2. **Everything lives in one overflow menu.** Frequent and rare commands are mixed in `⋯`;
   Settings, Import, Export and Backups sit next to Expand all. Nothing is grouped by the verbs
   users know (File, Edit, View, Tools, Help), so nothing is discoverable by scanning.
3. **Controls that are settings, not actions, take prime space.** Mode select, Options, Cards/
   Table and Display are view/search configuration; they hold the width the search box needs.
4. **Icon buttons have no tooltips or visible labels.** Undo/redo are `↶ ↷` with an aria-label
   but no `title`, so mouse users get nothing on hover; the star has a title but no label; text
   glyphs (`☆`, `⋯`) stand in for icons, which look different per font.
5. **Menus do not behave like menus.** The drop-downs are `<details>`: no Up/Down arrows between
   items, no Left/Right to move to the neighbouring menu, they close only on a second click or
   outside click, and they do not close each other (two can be open). Standard menus close on
   Esc and on choosing an item and share one open state.
6. **No Alt/F10 access, no underlined access keys, no shortcut text in the menu items** (a few
   have `title` tooltips, e.g. "F8", but the Windows convention is the shortcut right-aligned in
   the item). The context menus (bookmark, folder) do show shortcuts in the label, so the
   pattern exists; the main menu just does not use it.
7. **Status bar exists** (selection and search messages, bottom of the window) and is fine; it
   could also show count, current folder, and sort.

### Change 1: done

`#display` now has the same `position: relative` wrapper, absolute `.menu` and summary button
border as `#opts` and `#cols` (shared CSS selectors, so a fifth drop-down is one more id in the
list). All four open one at a time, and Esc or an outside click closes any open one (Esc returns
focus to its button). Measured headless, bar height / search box width with Display opened:

| Viewport | Before | After |
|---|---|---|
| 1320 wide | 58 -> 104 px bar, search 564 -> 257 px | 58 -> 58 px, search 553 -> 553 px |
| 1024 wide | 58 -> 104 px bar, search 268 -> 22 px | 58 -> 58 px, search 257 -> 257 px |

(Closed search width drops about 11 px because Display now has the bordered button its neighbours
have.) Screenshots with Display open: `docs/topbar-ux/wide-display.png` and `narrow-display.png`
(before), `wide-display-after.png` and `narrow-display-after.png` (after). Checks: `e2e/tree.mjs`
(headless); `e2e/folders-smoke.mjs` check 47 is written for the real app and not yet run.

### Change 2: done

Every toolbar control (search box, scope, star, mode, Options, Cards, Table, Columns, Display,
undo, redo, more, and every item in the `⋯` menu) has a `title`; where a shortcut exists it is
quoted in parentheses exactly as the F1 list writes it (Ctrl+Shift+F, Ctrl+Z, Ctrl+Y, Insert,
Ctrl+Shift+N, Alt+Insert, F8, F10, F1). Undo/redo keep the shortcut in the tooltip even when
disabled. Star, undo, redo and `⋯` are now inline SVG icons (`currentColor`, 16 px, `aria-hidden`)
with `aria-label` kept. Also fixed: the "Colour by rating" checkbox in Display was stretched to
full width (global `input { width: 100% }`) and sat alone above its label; it now shares a line
with it like the Options and Columns checkboxes (checked by bounding box in `e2e/tree.mjs`).
Screenshots: `docs/topbar-ux/1320-toolbar-after2.png`, `1320-display-after2.png`,
`1024-toolbar-after2.png`, `1024-display-after2.png`.

## Compared with Windows desktop conventions

| Convention | Today | Gap |
|---|---|---|
| Menu bar (File Edit View Tools Help), Alt/F10 opens it, underlined access keys | none; one `⋯` menu | large |
| Toolbar of icon buttons with tooltips, grouped, stable size | text buttons, drop-downs, no tooltips on icons | medium |
| Menus: arrow keys, Esc, mutually exclusive, shortcuts shown right-aligned | `<details>` toggles | medium |
| Toolbar never reflows when a menu opens | Display reflows the bar and the page below | bug |
| Search field has a stable, generous width | shrinks to 22 px at 1024 wide | bug |
| Status bar | present | small |
| Context menus with shortcuts | present | none |

## Recommended changes, in order

| # | Change | Effort | Why this order |
|---|---|---|---|
| 1 | **DONE (#3773)** **Fix Display**: give `#display` the same `position: relative` and absolute `.menu` (and `secondary` summary style) as the other drop-downs; make all drop-downs close each other and on Esc. About 10 lines of CSS and 10 of JS. | S | Removes the reflow Dan noticed and the 22 px search box; nothing else depends on it |
| 2 | **DONE (#3773)** **Tooltips and labels on every toolbar control** (`title` incl. shortcut on undo/redo, star, view toggle, scope); real SVG icons for undo/redo/star/more instead of font glyphs. | S | Cheap, and makes the bar read as a toolbar |
| 3 | **Menu bar**: File (New bookmark, New folder, Add from clipboard, Import, Export, Backups, Settings, Exit), Edit (Undo, Redo, Cut, Copy, Paste, Delete, Find similar, Delete empty folders), View (Cards/Table, Columns, Display, Refresh F5, Track tree, Expand/Collapse), Tools (Check all, Check links, Duplicates, Dead links), Help (Shortcuts F1). Items show shortcuts right-aligned. One new component, items are the existing button ids, so existing handlers and tests keep working. | M | Biggest "standard app" win; replaces `⋯` and Options/Display as separate drop-downs |
| 4 | **Menu keyboard model**: Alt or F10 focuses the menu bar, arrows move between and within menus, Esc closes, underlined access keys (`_F`ile). F10 currently toggles tracking (FLD-14): move tracking to a menu item or another key and tell the user. | M | Depends on 3; needs a decision on F10 |
| 5 | **Slim the toolbar to what is used constantly**: search box (stretches), scope, Cards/Table, undo/redo, Save search; Options and mode move into a search-options popover on the search box or into View. Add a toolbar row of icons only if wanted (New bookmark, New folder, Delete, Check). | M | After 3, so no command is homeless; this is where the bar stops shrinking at narrow widths |
| 6 | Responsive behavior: below ~900 px collapse secondary toolbar buttons into an overflow menu; keep the search box at least 240 px. | S-M | After 5 |
| 7 | Status bar: show matching count, folder path, and selected count as separate cells. | S | Optional polish |

Also: `#display` shares most of its CSS with `#opts` and `#cols`; fold the three into one
`.dropdown` rule so the next drop-down cannot be missed (part of change 1).

## Effort summary

Changes 1, 2, 6 and 7 are small. 3 to 5 are the real "standard app" work: roughly one to two
focused days including headless tests (the tree suite already drives these ids), and they
should be one branch with the F10 decision made first. Real-app Alt/F10 behavior must be checked
in WebView2 on Windows (Alt toggles the system menu in some webviews), as os-keys.mjs does for
other keys.

## Decisions needed from Dan

- OK to take F10 away from tree tracking (or move menu access to Alt only)?
- A full menu bar, or keep a single compact menu button but make it behave like a real menu?
- Keep Options and mode on the toolbar, or move them under View?
