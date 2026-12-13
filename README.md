# Keymarks


> Keymarks is a personal project, shared as is. No support is promised. It is not affiliated with Kaylon or the original Powermarks.

**A keyword-first bookmark manager for Windows and today's browsers, rebuilt from the ideas of Powermarks 3.5.**

Type a few words, see the bookmarks that match, press Enter. Keywords first, a folder tree
when you want one, no cloud account, no browser lock-in: one local database you can search
the way you think.

![Searching "rust": the list and the keyword panel narrow as you type](docs/screenshots/search.png)

> Keymarks is an independent project. It is not affiliated with Kaylon Technologies or
> Softgauge, and it contains none of Powermarks' or Compass's code, binaries or documentation.
> It can import Powermarks 3.5 files, which it reads using a format description recovered for
> interoperability, and Compass's own bookmarks file.

---

## Why this exists

I've tried a lot of bookmark managers, and none of the standalone ones fit how I work.
The closest was **Powermarks**: a small Windows program from 2002 that treated bookmarks as
a personal search engine. Each bookmark carries keywords, there are no folders, and the list
narrows as you type. I bought a licence years ago and built up more than 13,000 bookmarks
in it.

Kaylon Technologies is gone. The program still runs, but it only talks to Internet Explorer,
Netscape and Opera, and my bookmarks were locked in its own file format.

Keymarks keeps keyword search first and adds a folder tree, modeled on **Compass 2.83**
(Softgauge, 2001), a folder-tree bookmark manager I also used. A search covers every folder
unless you narrow it to one. What came from Compass, and how it fits with the keywords, is in
**[docs/compass-addendum.md](docs/compass-addendum.md)**.

So this project is two things:

- **A demo of solving a real need end to end.** That meant recovering an old program's data
  format and feature set, then rebuilding it with modern technology and UX.
- **My first Tauri app, built with AI assistance** ([Claude Code](https://claude.com/claude-code)).
  It's an honest record of what that workflow looks like, including the bugs it caught and the
  ones it introduced.

## What it does

- **Instant keyword search.** Results update on every keystroke. The original's syntax
  works: `a b` means both, `a | b` either, `a ! b` without, `( )` groups, and `word.`
  matches whole words only. Keyword matches rank first. There are also *Keywords only*
  and *Exact text* modes; the latter is for searches like `github.com/` in URLs.
- **Keyword dictionary.** A panel lists every keyword with counts and narrows to the
  current results. Click a keyword to refine the search. You can tag favourite keywords,
  rename or merge one across all bookmarks, and run a **cleanup** that previews changes
  first (common words, numbers, plurals).
- **Saved searches and links**, like Powermarks' macros. Save a search with ☆ (its mode
  and fields too), pin a bookmark as a link, run any of them with a click or Alt+1…9, and
  reorder them.
- **A folder tree, Explorer style.** Folders sit beside the list, the way Windows Explorer
  shows them, and the list shows the chosen folder. Create, rename and delete folders in
  place, **Move to folder** or drag and drop, and **Sort folder** by title, URL, last visit
  or date added. Every change is one undo step. Expand all, Collapse all and Collapse
  others are in the folder and ⋯ menus. The tree works from the keyboard as Explorer's does:
  arrows, Home/End, Backspace for the parent folder, type a name's first letters to jump,
  F2 or Space to rename in place, keypad * + − to expand everything below, expand and
  collapse. **Delete empty folders…** (⋯ menu) previews the folders with nothing in or below
  them, then deletes them in one undo step; the top folder, the New Item Folder and folders
  with a note stay. F5 runs the current search again, and Keymarks reopens on the folder
  and bookmark you left.
- **Multi-folder selection and Explorer-style Cut/Paste.** Select several folders at once
  (Ctrl/Shift click), cut them with Ctrl+X and paste with Ctrl+V; cut items are dimmed
  and nothing moves until you paste, and Esc cancels. Deleting a folder deletes its subtree, and the confirmation shows the
  count. Tree tracking (F10) keeps the tree on the folder of the selected bookmark.
- **Notes.** A note can be an item of its own with no URL, and a folder can carry a note;
  words in a folder note find what is filed below it.
- **Editing.** A properties panel with a tag-style keyword editor and autocomplete,
  multi-select, delete, and **undo/redo** with named steps (Ctrl+Z / Ctrl+Y).
- **Cards or table view.** Choose from 11 columns, including a sortable **Folder** column;
  double-click a column divider to fit it. Sort by up to two keys (as the
  original did), and scroll through all your bookmarks without a cap.
- **Browser extension** (Chrome, Edge, Firefox). One click adds the current page,
  prefilled with its title, description and keywords. On a page you already have, it
  edits that bookmark instead. Adds land in the **New Item Folder** (any folder can be
  marked as it), and the popup can pick another. **Fast add** (Alt+Shift+K, or right-click a page or link)
  adds without a popup and tags the bookmark `new` for later review. The app's list
  updates live.
- **Folder field with a picker.** Every bookmark has a Folder field with a folder picker, and
  a new bookmark can be inserted right after the selected one.
- **Quick adding in the app.** Insert opens New bookmark, and Alt+Insert adds every link on
  the clipboard. Titles and descriptions are fetched from the pages in the background.
- **Always at hand.** A global hotkey brings the window up, the tray menu lists the top
  results of your current search, and the app can start with Windows. Only one copy ever
  runs.
- **Link checking.** Finds dead, blocked and changed pages, a few requests at a time.
  "Changed" ignores ads, scripts and timestamps. It fixes the URLs of pages that moved
  permanently, as an undoable step. Checks run when you ask, or on each bookmark's schedule
  once background checking is on in Settings (it starts off). A running check can be paused.
  The **Dead Links** view
  (Ctrl+L) lists every bookmark found gone, across folders.
- **One duplicate-URL rule everywhere.** Adds, the extension and imports all match URLs the
  same way (**Settings > Duplicates** has a switch for each URL rule: protocol, www., trailing slash, case, port). Each import ends with a merge report (added, updated, skipped), and the
  **Duplicate URLs** view (Ctrl+D) merges or keeps copies, undoably.
- **Settings > Folders.** Tree tracking, the New Item Folder, and whether imports also add
  folder names as keywords.
- **Strict browser messages.** The native-messaging host validates every field of every
  message from the extension and rejects anything malformed.
- **Fast on big collections.** Measured on generated collections of 13k and 42k bookmarks
  (`cargo run --release -p store --example bench`); the UI draws 42k in well under 100 ms.
- **Safe with your data.** It backs up on every start and keeps a copy of your largest
  collection so far, which survives an accidental mass delete. It also backs up before any
  cleanup or restore, and you can restore from inside the app. A database from an older
  version is upgraded automatically, after a backup; older versions can't open it afterwards.
- **Import from Chrome, Edge and Firefox** (every profile), or any exported bookmarks
  file, including Compass's own file (its notes and fetched page details stay apart).
  Folders come in as folders (folder names as keywords only if you ask), duplicates
  are merged, and each import can be undone.
- **Export keeps the folders.** Bookmarks HTML (for any browser, or back into Keymarks)
  writes the tree in your order, empty folders, folder notes, notes and descriptions
  included; export everything, one folder and its subfolders, a search or the selection.
  Keymarks JSON carries every field and the tree.
- **Search knows the folders.** Folder names count as words (`sea eng` finds what sits in
  "Search engines"); the Folder field and column show the path. Search everywhere or only
  in the selected folder and below (Ctrl+Shift+F); Show in folder (Ctrl+Shift+L) finds a
  result in the tree; Find similar (bookmark menu) searches a link's site in the URL field.
- **Lossless Powermarks import, and export back.** It reads `pm35.htm` byte for byte and
  repairs text the original had stored double- or triple-encoded, even when one field mixes
  encodings. It can write a `pm35.htm` the original program can open again, or a bookmarks
  HTML file for any browser. Both round-trip a real 13,000-bookmark collection exactly.

| Table view, `docs \| web` sorted by rating | Keyword dictionary actions |
|---|---|
| ![Table view](docs/screenshots/table.png) | ![Keyword menu](docs/screenshots/keywords.png) |

*Screenshots use the demo collection in [docs/demo](docs/demo/bookmarks.html) (public sites
only). Rebuild it with `cargo run -p store --example demo -- <folder>` and re-shoot with
`node e2e/screenshots.mjs <folder>`.*

## How it was built

### 1. Recovering the data format

Powermarks stores its database as bookmark HTML with an undocumented record of 15 fields
per bookmark (`<!--mdata=[…]-->`). I decompiled `pm.exe` with **Ghidra** through
[REA](https://github.com/morluto/rea), an MCP server that lets the AI assistant drive
reverse-engineering tools. That way I could read the routines that write the file and the
routines that export it under human-readable labels such as "Added:", "Last Visited:" and
"Rating:". Matching the two named each field from the program itself rather than by
guessing. The result is a short, sourced spec: **[docs/pm35-format.md](docs/pm35-format.md)**.

The importer is tested by **round-tripping** a real 13,057-entry database byte for byte.
Reading the real data also turned up problems the format spec couldn't predict: text in
mixed encodings, and 803 titles that had been double- or triple-encoded over the years.

### 2. Recovering the requirements

I wanted near feature parity, so the next step was an inventory. It drew on the HTML
manual, the changelog, every setting in `pm35.ini`, and text strings in the executable,
which turned up features the manual never mentions. The result is
**[docs/requirements.md](docs/requirements.md)**: 190 features, each with its source, a
modern approach, a priority and a status. Obsolete parts (Netscape DDE, IE toolbars,
trial nags) are explicitly dropped, with the reason.

**Progress:** all 104 core features done. See the doc for the full
scoreboard.

That inventory is phase 1, and it keeps Powermarks' no-folders design. Phase 2 did the same
study for Compass 2.83 and merged the two lists. The merged catalog is private; the
**[Compass addendum](docs/compass-addendum.md)** lists the phase 2 features Keymarks has
built, by the IDs the commits use (FLD-12, VIEW-04, FIND-13 and so on).

### 3. Architecture

```mermaid
flowchart LR
    subgraph browser["Browser"]
        ext["Extension (Manifest V3)<br/>Chrome, Edge, Firefox"]
    end
    subgraph app["Keymarks app (Tauri 2)"]
        ui["HTML/JS UI<br/>(no framework)"]
        cmds["Rust commands<br/>search, tray, hotkey, backups, link checks"]
        ui -->|"invoke()"| cmds
    end
    host["keymarks-host.exe<br/>(validates every message)"]
    db[("SQLite (WAL)<br/>bookmarks, FTS5 index, keyword index")]
    files[/"pm35.htm, browser profiles,<br/>bookmark HTML files"/]
    ext -->|native messaging| host
    host --> db
    cmds --> db
    files -.->|import / export| cmds
```

| Crate / folder | Role |
|---|---|
| `pm35/` | Lossless reader/writer for Powermarks 3.5 files (no dependencies) |
| `store/` | SQLite store: FTS5 search, query parser, keyword index, cleanup, undo/redo |
| `app/` | Tauri desktop app: commands, tray, hotkey, backups, UI in `app/ui/` |
| `host/` | Native-messaging host used by the extension |
| `extension/` | Manifest V3 extension (Chrome, Edge, Firefox) |
| `e2e/` | End-to-end tests that drive the real app, and headless checks of the UI |
| `docs/` | Format spec, requirements, Compass addendum, top-bar UX evaluation |

A few decisions worth noting:

- **The search syntax compiles to SQL.** A small recursive-descent parser turns each term
  into an FTS5 subquery and combines them in SQL, so even a query that starts with NOT
  (`!google`) works. SQLite's full-text search can't express that on its own.
- **One performance bug worth remembering.** The first version took **25 seconds** per
  search, because SQLite re-ranked the matches for every row. A `MATERIALIZED` CTE brought
  it to about 15 ms. The real-data test now fails if a search takes over a second.
- **Undo restores only the rows a change touched.** Each step stores before-and-after
  snapshots of those rows. Undoing a cleanup that touched 1,885 keywords restores the
  dictionary exactly, and bookmarks the extension added in the meantime are never affected.
- **Security at the boundaries.**
  - Only http(s), ftp, file and mailto links are handed to Windows.
  - Imported titles are only ever inserted as text, never as HTML.
  - The native host validates every message.
  - Sort columns go through an allow-list.
  - Backup names are checked before a restore.

### 4. Testing

- **Unit tests** (`cargo test --workspace`): format round-trips, every search operator and
  mode, keyword rename/merge, cleanup rules, undo/redo of each kind of change, backup
  rotation, host message framing, and link-check statuses, change detection and redirects
  against a local HTTP server.
- **Real-data tests** (optional, `PM35_REAL=…\pm35.htm cargo test -- --ignored`): import,
  round-trip and timing on a real collection, an exact-undo check after a full cleanup, and
  both export formats read back field by field.
- **Headless UI checks** (`e2e/`: `pnpm tree`, 184 checks, any OS with Chrome or Edge): the
  page's folder tree, list, menus and tooltips against a fake store. One check holds every
  toolbar tooltip's shortcut to the F1 list. `pnpm perf` times drawing a 42k-bookmark,
  500-folder collection.
- **End-to-end** (`e2e/`: `pnpm smoke`, 86 checks, and `pnpm folders`, 55): starts the real app with WebView2's
  debugging port open and drives it with Playwright. It types queries, switches modes,
  sorts, scrolls to the last row, edits, deletes, undoes, checks single-instance, and runs
  a link check against a local test server (it never contacts real sites).
  - It runs on a **temporary copy** of the database.
  - Its checks compare results to each other rather than to fixed numbers (for example,
    `a b` returns no more than `a`), so they pass on anyone's collection.
  - Its output contains counts only, never bookmark text.
  - `pnpm keys` presses the shortcut keys through Windows SendInput, the path a real
    keyboard takes after its driver (CDP key events don't). It needs the isolated
    build in `KEYMARKS_EXE`, an empty data folder, and takes focus for about 15 s.

### 5. Working with an AI assistant

Most of the code was written by Claude Code, with me deciding what to build and checking
the result. Some things that shaped the workflow:

- **Tests and screenshots kept it honest.** Visual checks caught a CSS class collision that
  broke the table layout, and a cleanup dialog whose preview was hidden. The e2e test caught
  a "busy" signal that fired before saves had finished. An early "no garbled titles" claim
  turned out to be wrong because the check missed one pattern.
- **Privacy rules from day one.** My bookmark collection is private. Test output, logs and
  this repository contain counts and synthetic fixtures only.
- **Small, readable commits.** The history is the build log.

## Running it

Requirements: Windows 10/11, the [Rust](https://rustup.rs) MSVC toolchain, and Visual Studio
Build Tools with C++. WebView2 ships with Windows.

```powershell
cargo build --release -p keymarks-host       # first: the app bundles the release host
cargo build --workspace                      # then the app (and a debug host)
target\debug\keymarks-host.exe --install     # register the host for Chrome, Edge, Firefox
target\debug\keymarks.exe                    # run; ⋯ > Import… > Powermarks database…, or the extension
```

To load the extension: open `chrome://extensions` (or `edge://extensions`), turn on
**Developer mode**, click **Load unpacked**, and choose `extension/`. In Firefox, use
`about:debugging` and load it as a temporary add-on.

Tests: `cargo test --workspace`, then `cd e2e && pnpm install && pnpm smoke && pnpm folders`.
The end-to-end tests close and reopen the app, unless `KEYMARKS_EXE` points at a build with
its own identifier, which runs beside yours.

Data lives in `%APPDATA%\com.pattern158.keymarks\` (`bookmarks.db`, `settings.json`,
`backups\`).

## Roadmap

Next:

- **Two-way sync** between PCs, folders included.
- **The top bar.** A standard menu bar in place of the ⋯ menu is being weighed. See
  [docs/topbar-ux-evaluation.md](docs/topbar-ux-evaluation.md).
- **New screenshots.** The ones above predate the folder tree.

## Licence

[MIT](LICENSE).

*Powermarks is a trademark of Kaylon Technologies. Keymarks is not affiliated with or
endorsed by Kaylon Technologies or Softgauge.*
