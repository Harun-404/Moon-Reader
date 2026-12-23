# Noor Read (Electron)

PDF reader for Windows: highlight, pen, text notes, dark reading mode, autosave. It is a standalone desktop app:
it draws its own window and no longer needs Firefox, Edge or Chrome, PowerShell, or a separate launcher.

**Highlighting:** drag over text to highlight it (like a text marker). Start the drag on blank space, or hold **Alt**, to draw a freehand highlight anywhere. The *Freehand highlighter* tool (**M**, Ctrl+2) always draws freehand, even over text. **Ctrl+B** hides the toolbar. **F12** opens developer tools.

## Build it (on Windows)
**Easiest:** double-click `Build Installer.bat`. It checks for Node.js 24+, installs dependencies, builds, and opens the `dist` folder with the installer (named `Noor-Read-Setup-<version>.exe`, where `<version>` comes from `package.json`).

Or by hand (needs Node.js 24 or newer):

```
npm ci
npm start          # run it
npm test           # backend + PDF unit tests (fast)
npm run test:e2e   # Electron smoke test: opens a PDF, draws a mark, saves, verifies it persisted
                   # (launches a real Electron window; on headless Linux run it under Xvfb,
                   #  e.g. `xvfb-run -a npm run test:e2e`)
npm run dist       # -> dist\Noor-Read-Setup-<version>.exe (per-user installer, no admin rights)
```
`npm run pack` builds an unpacked folder (`dist\win-unpacked`) without the installer, handy for a quick try.

## Where things are
| | |
|---|---|
| `main.js` | windows, dialogs, single-instance, PDF-file arguments, first-run default-apps page |
| `preload.js` | the only thing the page can call: the real path of a dropped file |
| `src/server.js` | the local `/api/...` server (replaces `server.ps1`; same contract) |
| `src/files.js` | revision hashing, atomic save, append-if-unchanged |
| `src/store.js` | library, thumbnails, settings, saved revisions |
| `src/session.js` | per-window current document + the "already open in another window" lock |
| `src/dict.js` | dictionary lookup (Cambridge / Vocabulary.com) |
| `src/logger.js` | server log, activity log, crash-case extraction |
| `www/` | the UI (pdf.js, pdf-lib): unchanged apart from the points below |
| `build/installer.nsh` | registers Noor Read as a PDF handler (same keys as the old setup wizard) |

## Data and upgrading
Data stays in `%APPDATA%\PDFViewer` (library, settings, recovery copies, revision records, logs), so an install of the old
version carries over: bookshelf, settings, the "this PDF changed outside Noor Read" records, everything. Chromium's own
profile goes in `%APPDATA%\PDFViewer\electron`. Uninstall never touches that folder; use **Settings > Clear everything** first
if you want it gone.

The installer replaces an installed older version in place: `build.nsis.guid` in `package.json` is the old installer ID, so do not change or remove it.
The file type is now `NoorRead.pdf`, so people may have to choose Noor Read as the default PDF app once more.

## Data safety (unchanged behaviour)
Noor Read tracks the SHA-256 revision of each PDF after a successful save. If a PDF changes outside Noor Read, it keeps
the externally modified original and writes your work to `%APPDATA%\PDFViewer\recovery`. A PDF open for editing in one window
refuses saves from a second window. Installed copies update themselves from GitHub Releases (see "Releasing").

## Changes from 2.5 (see CHANGELOG.md)
- The window is Electron's own; the Settings > Browser section is gone.
- One process, any number of windows (one per PDF). Opening a PDF that is already open brings its window forward.
- Dropping a PDF on the window opens the real file (saves go back to the original); the old "search Downloads/Desktop for a
  file with the same name, size and time" guess is no longer needed. A copy is kept only if the OS gives no path.
- No PowerShell, no `launcher.cs`, no `Setup.vbs`; the installer is built by electron-builder (NSIS).

## Releasing
1. Raise the version: `npm version 5.13.2 --no-git-tag-version`
2. Build with `Build Installer.bat`.
3. On GitHub, create a release with the tag `v<version>` (for example `v5.13.2`).
4. Attach these three files from `dist`: `Noor-Read-Setup-<version>.exe`, its `.exe.blockmap`, and `latest.yml`.
5. Publish it as a normal release (not a draft or pre-release).
