# Blockwise

Notion-style formatting, **variables and lists that stay in sync across every note**, undo/redo, and **Google Drive backups** for Obsidian. Works on desktop and mobile (iPhone, iPad, Android, Mac, Windows, Linux). No nested pages, workspaces or databases: just notes, with a few more tools.

## Features

### Slash menu and blocks
Type `/` at the start of a line (or after a space) to insert: headings, bulleted/numbered/to-do lists, quotes, toggles (foldable callouts), callouts (info, tip, warning, danger, success, question), dividers, code, tables, math, table of contents, highlights, today's date, colored text and backgrounds, and your variables and lists. Everything is plain Markdown, so your notes stay portable.

On mobile (or any time) use the command palette: **Insert block…**, **Turn into…**, **Text color / highlight…**. These are also in the editor right-click/long-press menu. Add them to the mobile toolbar in *Settings → Mobile → Configure*.

Colors use small HTML spans (`<span class="bw-c-red">`), styled by Blockwise with your theme's colors.

### Variables and lists
- Variable: `{{var:name}}`. List: `{{list:name}}` (or `{{list:name|numbered}}`, `|bullet`, `|todo`, `|inline`).
- Type `{{` to autocomplete from your variables and lists.
- Change a variable once and every note updates (the notes themselves are not rewritten; values are rendered live in Reading view and Live Preview).
- Lists: add many items at once (one per line), remove several, reorder, sort.
- Rename a variable or list and every note that uses it is updated.
- Click a rendered variable or list to edit it in place.
- Manage everything from the ribbon icon or **Open variables & lists**.
- Inside Markdown tables write the pipe as `\|`.

### Undo / redo
Variable and list changes (including renames across notes) have their own undo/redo history for the session: buttons in the manager, plus commands. There are also **Undo typing / Redo typing** commands for the editor.

### Google Drive backup
Back up the whole vault (zipped) to your own Google Drive.
- Triggers: on a schedule, at startup, when a note is created, when a note is edited, when a variable or list changes.
- Waits for things to go quiet before backing up, enforces a minimum gap between backups, and skips scheduled backups when nothing changed.
- Choose how many backups to keep; older ones are deleted from Drive.
- Optionally include the `.obsidian` settings folder. Exclude folders you don't want.
- List backups, delete them, or save one into your vault (`Blockwise restores/`) to unzip and restore.
- Uses only the `drive.file` permission, so Blockwise can see only files it created. Sign-in tokens are kept in device-local storage, never in the vault, never synced and never in backups.

#### One-time setup (about 5 minutes)
Blockwise uses your own Google Cloud project, so no shared credentials exist.
1. Go to <https://console.cloud.google.com/>, create a project, and enable the **Google Drive API**.
2. *APIs & Services → OAuth consent screen*: choose External, fill in the basics, add the scope `.../auth/drive.file`, and **publish** the app to *In production*. (In "Testing" Google expires sign-in every 7 days.) For personal use you do not need verification.
3. *Credentials → Create credentials → OAuth client ID → type "TVs and Limited Input devices"*.
4. In Blockwise settings paste the **Client ID** and **Client secret**, tap **Connect**, open google.com/device, and enter the code. Do this on each device (iPhone, Mac, ...).

Notes: backups are built in memory, so very large vaults (multi-GB) may be too big for a phone. Mobile apps can only run backups while Obsidian is open. If several devices share one vault, each can back up; the keep count applies across all of them.

## Install
Once listed: *Settings → Community plugins → Browse → Blockwise*. Manual: copy `main.js`, `manifest.json` and `styles.css` from a release into `<vault>/.obsidian/plugins/blockwise/`.

## Development
```
npm install
npm run dev     # watch build
npm run build   # type-check + production bundle
```
Release: bump `version` in `manifest.json`, `package.json` and `versions.json`, then push a tag equal to the version (no `v`). GitHub Actions publishes the release.

## License
MIT
