# Addendum: phase 2, features from Compass

[requirements.md](requirements.md) is phase 1: parity with Powermarks 3.5, which has no
folders. Phase 2 adds a folder tree and the features around it, modeled on Compass 2.83. This
page lists what Keymarks has built from phase 2.

## What Compass was

Compass 2.83 is a Windows bookmark manager and outline editor from Softgauge, released in
September 2001 for Windows 95 to 2000. It kept bookmarks in a folder tree with a stored order,
showed a tree, a list and a description pane side by side, checked links and wrote Netscape-style
bookmark HTML. I used it alongside Powermarks. Powermarks went the other way: no folders, only
keywords. The two fill each other's gaps.

Keymarks is not affiliated with Softgauge and contains none of Compass's code, binaries or
documentation. It reads Compass's bookmarks file the way it reads any browser's.

## How the folders fit the keywords

Keyword search still comes first. A search covers every folder unless you narrow it to the
selected folder and below (Ctrl+Shift+F). With the search box empty, the list shows the
selected folder in its stored order. Folder names count as search words, so a folder works
like a keyword you didn't have to type on each bookmark.

The tree works the way Windows Explorer's does.

## The phase 2 catalog

Phase 2 was studied the same way as phase 1: Compass's shipped text, settings, binary
resources and help file, each claim with a source. That study, and the merged list of
Powermarks and Compass features, are private. The IDs below are the ones the commits and code
in this repository already use. Each feature is described here in Keymarks' own terms.

## Built

### Folders and the tree

- **FLD-04** Explorer-style tree: the tree shows folders only, and the list shows the chosen
  folder.
- **FLD-03** Stored order. New bookmarks, notes and pastes land after the selected item.
- **FLD-06** Select several folders with Ctrl or Shift click. A folder and something inside it
  count once.
- **FLD-07** Drag and drop: onto a folder, between folders, or within a list to reorder it.
- **FLD-08** Open and closed folders stay that way between runs.
- **FLD-09** Keymarks reopens on the folder and bookmark you left.
- **FLD-10** Expand all, Collapse all and Collapse others, in the folder and ⋯ menus; keypad
  `*`, `+` and `−` in the tree.
- **FLD-12** Backspace in the tree goes to the parent folder.
- **FLD-14** Show in folder (Ctrl+Shift+L), and tree tracking (F10), which keeps the tree on the
  selected bookmark's folder.
- **FLD-15** Tree keyboard: arrows, Home and End, type a name's first letters to jump, F2 or
  Space to rename in place.
- **FLD-16** New folder (Ctrl+Shift+N), named in place.
- **FLD-17** Delete empty folders: a preview, then one undo step. The top folder, the New Item
  Folder and folders with a note stay.
- **FLD-18** An existing collection starts with every bookmark in the top folder.

### List and view

- **VIEW-01** With the search box empty, the list shows the selected folder in stored order.
- **VIEW-02** A Folder column, sortable by path; double-click a column divider to fit it.
- **VIEW-03** Sorting by a column is a view. It does not change the stored order.
- **VIEW-04** F5 runs the search again and re-reads the folders and keywords.
- **VIEW-16** Folder menu: Open all, Check links, Add keywords and Remove keywords, over the
  folder and everything below it.

### Search

- **FIND-07** Folder names are searchable: `sea eng` finds what sits in "Search engines".
- **FIND-08** Search everywhere, or only in the selected folder and below.
- **FIND-11** The scope is saved with the other search options.
- **FIND-13** Find similar (bookmark menu) searches the link's site in the URL field.
- **KEY-09** Adding folder names as keywords on import is an option, off by default.

### Adding, editing and moving

- **ITEM-04** The New Item Folder: any folder can be marked as the place new bookmarks land.
- **ITEM-01, ITEM-03** The extension's popup has a folder picker. Fast add goes to the New Item
  Folder.
- **ITEM-06** Links added from the clipboard land in the New Item Folder too.
- **ITEM-02** Adding a link you already have shows the existing bookmark and names its folder.
- **ITEM-11** The properties panel has a Folder field with a picker.
- **ITEM-14** Deleting a folder deletes everything in it, after a confirmation with the count.
- **ITEM-15** Explorer-style Cut and Paste (Ctrl+X, Ctrl+V). Nothing moves until you paste.
- **ITEM-16** Move to folder (Ctrl+M), with a picker that filters as you type.
- **ORD-01, ORD-02, ORD-03** Sort folder: by title, URL, last visit or date added, folders
  first, last or mixed, sub-folders too if you want. One undo step.
- **DATA-04** Moves, reorders and folder changes are named undo steps.

### Notes

- **NOTE-02** A folder can carry a note. Words in it find what is filed below it.
- **NOTE-03** A note can be an item of its own, with no URL.

### Duplicates and dead links

- **LINK-18** One rule decides when two URLs are the same link, for adds, the extension and
  imports. Settings > Duplicates has a switch for each part of it.
- **XFER-02** Every import ends with a report: added, updated, skipped.
- **SAVD-10** A Duplicate URLs view (Ctrl+D) merges or keeps copies, across folders.
- **SAVD-09** A Dead Links view (Ctrl+L) lists broken links from every folder.

### Import and export

- **XFER-03** Bookmarks HTML imports keep the folder tree, its order and empty folders.
- **XFER-04** Compass's own file imports with its notes and fetched page details kept apart.
- **XFER-05** An import goes into a new folder, straight into the tree, or replaces an empty
  collection.
- **XFER-10** Imports from Chrome, Edge and Firefox keep their folders.
- **XFER-16** Bookmarks HTML export writes the tree in order, with empty folders and notes.
- **XFER-21** Export one folder and its subfolders.
- **XFER-22** Keymarks JSON carries the tree.

### Settings and plumbing

- **SYS-09** The F1 list covers the folder keys.
- **SYS-12** Settings > Folders and Settings > Duplicates.
- **SYS-22** Measured on generated collections of 13k and 42k bookmarks.
- **SYS-23** The native-messaging host checks every field of every message, and a folder picked
  in the popup must exist.
- **WEB-10** Adds from the extension show up in the open list and tree.

## Not built

Some Compass features are not in Keymarks yet, and some will not be, such as Compass's
password lock and its old browser plumbing. The open items stay in the private catalog until
they are built.
