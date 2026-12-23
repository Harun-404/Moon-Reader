# Changelog

All notable Noor Read changes, newest first. This file replaces the ~20
separate `FIXES-v*.md` files (root and `docs/`) and `docs/CODE-REVIEW-v1.31.md`,
which described the same history one release at a time.

Versions 1.25–2.5 predate the Electron rewrite: the app was then a PowerShell
(`server.ps1`) local server driving a regular browser window (Firefox/Chromium).
Version 3.0 replaced that with the current Electron app (`main.js`, `preload.js`,
`src/*.js`). Their fixes are kept here for history even though the underlying
file (`server.ps1`) no longer exists.

## 5.13.2

- **Security:** updated `semver` (ships with the updater) and the build-only `tar`, `minimatch` and `plist` to patched versions through `overrides` in `package.json`.

## 5.13.1

- Finished the rename to Noor Read in the changelog and developer notes. No app behaviour changes.

## 5.13.0

- **Renamed:** The app is now called Noor Read (window titles, installer, file type, update source). Library, settings and saved marks stay where they were.
- **Upgrading:** the installer replaces the old app. Windows may ask you to pick Noor Read as the default PDF app again.

## 5.12.0

- **Auto update:** checks GitHub Releases once per launch, downloads quietly, then asks to restart.

## 5.11.2

- **Tab strip:** the + button is now level with the tab’s close (✕) button.

## 5.11.1

- **Moving the window:** drag it by the empty space in the Library's top bar or in the tab strip (one pane).

## 5.11.0

- **+ and Ctrl+T (one pane):** the Library slides over the PDF; a tab is added when a PDF is chosen.
- **Closing the last tab:** the Library slides over the PDF first, then the tab is emptied underneath.

## 5.10.2

- **Moon button:** the whole button is clickable again. The covered toolbar's window-drag area was taking clicks meant for it.
- **Sidebar:** opens and closes with a smooth slide.

## 5.10.1

- **Sidebar:** opens and closes in one step instead of animating its width. The moon button no longer shrinks while pressed and is excluded from window dragging.

## 5.10.0

- **No more redraw when leaving the bookshelf.** Over an open PDF, a single pane now uses the same separate Library view as split view, so the PDF and toolbar are never resized.

## 5.9.9

- **Widgets:** larger text in all three, and the "Today" bar is gone from Daily streak.

## 5.9.8

- **The bookshelf fills the whole window again.** With one PDF pane, the hidden toolbar left an empty strip above the Library. The Library now covers that strip and shows the window buttons itself.

## 5.9.7

- **Liquid, redone.** The weekly goal's day glasses are now rounded tiles with a flat fill and one smooth, slow wave; the weekly bar has the same wave on its leading edge. Reading past the daily goal no longer overflows: the tile stays full, and the spill and drips are removed.
- **Streak.** The week is a row of squares with the day names inside (page counts are in the tooltip); days that met the goal are solid. The flame sits on a tinted tile, the Today bar has the liquid edge, and "Best streak" has its own footer line. The widget starts a little taller (250), so that line is no longer cut off.

## 5.9.6

- **Day tanks.** The weekly goal widget shows each day as a container filling with liquid; past the daily goal it overflows more the further you go (full at twice the goal). The progress bar is thicker. The streak widget uses flat day tiles with page counts.

## 5.9.5

- **Pinning is gone.** The toolbar Pin button, the pin dots, the star on covers, the Pinned list, Select > Pin and `/api/star` are removed. Old pin data in the library file is ignored.
- **Drag a tab into another window.** Drop it on the other window's tab strip (at that position), middle, or an edge (new pane there). A window with a single tab can be dragged back too; an extra window closes once it is empty.

## 5.9.4

- **Side by side, Settings opens under its button.** The panel was part of the focused pane's page, so it could not leave that pane and appeared at its right edge. It now opens in the window-sized view above all panes (`src/tabs.js` `openSettings`); changes are passed to every pane. With one pane it is placed under the button too.
- **A PDF page never has a toolbar of its own: the shared toolbar is the only toolbar, with one PDF as with several.** Until now a single PDF drew its toolbar inside its own page, a second toolbar page (`chrome.html`) plus a divider were loaded hidden in the background 2.5 s after the window opened, and the window then switched between the two designs when panes were added or removed. Now `chrome.html` is the one toolbar from the window's first layout, shown all the time, and every tab page is loaded as a pane (`&split=1`, `src/tabs.js` `pageUrl`) and keeps `split` on its body for good (`app.mjs` `paint()`), so the page's own `#bar` is never shown (`body:not(.chromeHost) #bar{display:none!important}` in `www/tabstrip.css`; the page still builds it, because the shared toolbar is a copy of it). One pane alone fills the window under the toolbar, with no gaps, rounded corners or frame (`tabs:pane` now also carries `multi`, true only with several panes); the Library button still opens the in-page Library with one pane and the window-sized Library view with several (`body.multi`). Nothing is warmed in the background any more except the Library view, and only once panes sit side by side; a divider is made when the first split happens. Tests updated (`tabs-split`, `tabs-library`, `tabs-drop`, `tabs-close-active`, `tabs-restore`). The shared toolbar now reports its real height: it used to be squeezed to the height of its own view (30 px, set when it was still empty), so a toolbar that wraps in a narrower window lost its second row (Autosave status, Pin, Aa, theme, settings, Print, Save were out of reach); `chrome.js` also waits for the first copy of a pane's toolbar before reporting a height. A lone PDF's Library hides the toolbar (the window buttons stay); with several panes it still only dims it (`body.multi` is now copied to the toolbar page).

## 5.9.3

- **Side by side, a tab's page never draws a toolbar of its own, not even for a moment.** A tab that loaded (or was shown) while panes sat side by side drew its own toolbar and single-window strip until the window's first 'tabs:pane' message reached it, and only then switched to the pane look, which showed as a toolbar flashing in and out and a page that shifted down, more so now that the new tab is prepared underneath the old one. The window now loads a page with `&split=1` whenever it is one of several panes (or about to get a pane of its own), and the page puts `split` on its body from the first frame (a tiny inline script in `index.html`); `paint()` keeps it accurate afterwards.

## 5.9.2

- **Switching tabs is a clean cut to a finished page.** Clicking another tab (one restored at launch that had never loaded, or one that was just hidden) used to show its view at once: a blank or half-drawn page for a moment, a load that happened in plain sight, and a fade-in that began on frames nobody saw, which looked like a jumpy reload. Now the tab on screen stays there, on top, while the new one is shown underneath, loads if it has to, and paints (`swapTo()` in `src/tabs.js`); only then does the old one go and the new page's soft fade-in start. A quick series of clicks ends on the last tab with nothing left on top. New test `tests/tabs-swap.test.js`.

## 5.9.1

- **Back to reading: the pane's tab strip slides back in again.** With the Library in its own view the pane page was never touched, so its strip just sat there. Now, when the shelf starts to leave and the same PDF stays open in that pane, the strip steps out of sight (parked at the pane's right edge) and slides back to its place once the shelf has gone, as in 5.8.3. Nothing extra happens when another tab takes over (it does its own slide) or a new tab opens.

## 5.9.0

- **Side by side, the Library is a view of its own, above everything (full window, nothing underneath is touched).** Until now the Library lived inside the focused pane's page, so showing it full-window meant making that pane's native view window-sized, raising it over its neighbour and the toolbar, and hiding the seams behind pictures (5.8.4 to 5.8.7). That whole design is gone. Now a window-sized, transparent view holds a Library page of its own (`?shelf=1`, `openShelf()` in `src/tabs.js`): the panes, the shared toolbar and the dividers are never resized, raised, re-ordered or covered, so there is nothing left to flicker or jump. The view is made once per window (loaded in the background when panes first sit side by side) and parked outside the window while closed, which needs no new picture from its page.
- **Opening a PDF from it:** the same PDF only closes the Library (nothing slides); an open PDF in another tab takes over as the shelf leaves; a new PDF opens as a new tab in that pane, and the Library leaves once the tab is on screen. The Library marks the pane's PDF as "open now" and offers "Back to reading".
- **Removed:** the pane zoom (`tabs:zoom`), the pinning of the reader (`holdReader`), the curtain, and the CSS that went with them. Right-click still opens the Library inside the pane; a single window is unchanged (there the Library already covers the whole window).

## 5.8.7

- **Opening the Library, side by side: no more flicker in the other pane.** Two causes, both outside what the 5.8.4 curtain covered. (1) Raising the focused pane above its neighbour makes the system re-stack and re-composite the neighbour, which flickered. Now a picture of *everything* on screen (both panes and the shared toolbar, `coverWindow()` in `src/tabs.js`) covers the whole window while that happens; it is painted out of sight first and only then moved in, so no half-painted frame shows. Closing is unchanged (it already worked). (2) The page promoted the PDF view to its own compositor layer right before the resize (`will-change`), which re-rasterized the PDF; side by side the reader never moves while a shelf slides, so that is gone.

## 5.8.6

- **Back to the full-window Library, with the tab-strip slides as in 5.8.3.** 5.8.5 opened the Library inside the focused pane and 5.8.4 dropped the strip slide when returning to the same PDF; both are undone. Left-click and Ctrl+H open the Library over the whole window again, the strip slides in every time it closes, and right-click stays the in-pane Library. The curtain from 5.8.4 stays: it hides the pane's change of size while the Library opens and closes.

## 5.8.5

- **Side by side, the Library now opens inside its own pane, so the pane is never resized.** 5.8.4 hid the resize behind a picture of the pane; this removes the cause. A left-click on the Library button (and Ctrl+H) uses the in-pane Library that right-click already had: the pane's native view keeps its size, nothing is raised, no other pane or the toolbar is touched, and the only motion is the shelf's own slide. The reader under the shelf no longer dims in side by side either. **Shift+click** still opens the old full-window Library (with the curtain from 5.8.4). A single window is unchanged: there the Library already covers the whole window and nothing resizes.

## 5.8.4

- **The pane never visibly resizes when the Library opens or closes (split view).** The pane is still made window-sized for a full-window Library, but that now happens under a *curtain*: a still picture of the pane laid over exactly its old box by the window (`coverPane()` in `src/tabs.js`, page `www/curtain.html`). While the native view changes size the compositor may show the old picture of the page in the new box (offset or stretched); the page's own CSS cannot hide that, which is why every earlier fix only moved the problem. The curtain is lifted only when the page says it has painted at the new size (new `tabs:settled` / `tabs:revealed` messages, `www/app.mjs`), and the shelf starts to slide only after that. If anything fails (no picture, no answer) the old behaviour is used, and a curtain never stays up longer than 1.5 s.
- **Back to the same PDF: only the shelf moves.** "Back to reading", the open PDF's own cover, Esc and the Library button no longer slide the tab strip in. Only a genuinely new PDF slides in its pane's strip. The page remembers which PDF was open when the shelf opened (`homeDocId`) and compares on close.
- **No pop-up window buttons when the Library closes.** The pane's own minimize / maximize / close buttons used to stay for two frames after the pane had shrunk, showing in the pane's corner. They are removed before the pane is put back.
- **Less work in the middle of the resize.** Raising a pane no longer calls `publish()` (it rebuilt every pane's tab strip and wrote the session file to disk, on the main thread, at the worst moment). New test `tests/tabs-curtain.test.js`.

## 5.8.3

- **Smoother Library open in split view.** The pane is now enlarged to the full window and has settled BEFORE the shelf starts to slide in (`zoomFirst()` in `www/app.mjs`). Before, that native resize landed in the middle of the slide, so it stuttered or was skipped.
- **The pane slides back from its own edge, after it has settled.** Side by side, closing the Library now (1) slides the shelf away while the pane waits out of sight, (2) lets the window put the pane back at its size, and only then (3) slides the pane in from its own right edge, clipped to its box. Before, the pane was resized while it was still moving, which flashed the page and made it come from nowhere.
- **Only the tab strip slides.** Closing the Library no longer moves the PDF page at all (no travel, no fade): it is simply there as the shelf leaves, and only the pane's tab strip slides in from the pane's right edge. A safety net puts the shared toolbar (with the window buttons) back on top, and un-raises a pane that was left covering it.
- **Library top-right corner.** The shelf toolbar had lost its right-hand margin (a later rule cut it to 28px), so *Select* sat right under the window buttons. The margin is back, and in side by side the full-window shelf shows the window buttons itself while it is open. The shelf also starts to slide a little sooner when its cards are slow to build (100 ms cap, was 140).
- **Fixed: minimize / maximize / close did nothing (toolbar and Library).** The buttons came BEFORE the toolbar in the page, and the toolbar is a window-drag area; where regions overlap the later one wins, so the drag area swallowed the clicks. The buttons now come last in `www/index.html` and `www/chrome.html`.
- **Fixed: the focused pane jumped when the Library opened.** The reader was pinned to its window position BEFORE the window enlarged the page, so it shifted by the pane's offset for a moment. The pinning is now a media query that only applies once the page really is bigger, so it switches on (and off again when the pane shrinks back) in the same frame as the resize. The pane's accent outline no longer frames the whole window while its shelf covers it.
- **No nudge of the PDFs after the Library closes.** While the pane changes size the browser may shift the scroll position (scroll anchoring / clamping). Anchoring is switched off for that moment and the scroll position is put back exactly when the pane is released.
- **Fixed: the other panes moved a little when the Library closed (and opened).** While one pane was raised to the full window, the others were re-laid out without their margins and rounded corners, then put back on close. Only the raised pane changes now; the others are not touched.
- **Less flicker when the Library opens in split view.** The second set of window buttons no longer pops up at the corner before the shelf arrives (it fades in after the slide), the reader under the shelf no longer dims, and the pane's focus outline is hidden in the same frame as the window enlarges.

## 5.7.0

- **Split view now works like Obsidian's.** Every pane has its own tab strip along its top edge (flat, left-aligned tabs; the open one joins the page below it) and holds as many tabs as you like. The panes still share ONE toolbar at the top, which acts on the pane you last clicked: that pane's open tab is the bright one with the accent line. A pane draws no toolbar or window buttons of its own.
  - Drag a tab onto **another pane's tab strip** (a marker shows where it lands), onto the **middle** of a pane (it joins that pane's tabs), or onto a pane's **left / right / top / bottom** edge (it gets a pane of its own there). Tabs can be reordered by dragging inside their strip. A pane whose last tab leaves or closes disappears and the others take its space.
  - Right-click a tab: Split right, Split down, Open in new window, Close tab, Close other tabs. **Ctrl+\\** opens a new pane to the right, **Ctrl+Shift+\\** below. **Ctrl+Tab** and the **+** work inside the pane you are in. Drag a divider to resize, double-click it for equal sizes.
  - **Library button:** a normal click opens the Library full screen (in split view too: it covers the whole window and the panes return when it closes). **Right-click** it to open the Library in a pane of its own below; hovering the button says so.
  - A PDF opened from a Library pane now opens in that pane (one that is already open above moves down into it). Pane changes are instant instead of an animation that re-rendered every page on every frame, a new pane appears once its page is ready, and the shared toolbar is loaded in the background so the first split does not wait for it.
  - **Removed:** the round handle on the divider and its menu (Focus, Swap, Equalize, Pop out). Files removed: `www/divhandle.html`, `www/panemenu.css`, `tests/tabs-handle.test.js`.
  - Panes now hold groups of tabs: `src/tabs.js` keeps a tree of panes (`src/splittree.js`, unchanged) whose leaves are tab groups. The split tests, which were already out of date, were rewritten (`tabs-split.test.js`, `tabs-drop.test.js`).

## 5.6.0

- **Pane controls now sit on the divider, like Android's split screen.** Side by side, a round handle appears on the middle of a divider while the pointer is on that divider (it is not there otherwise, and nothing is ever drawn in the middle of a PDF). It overlaps both panes, as its own small view, because a pane can only draw inside itself. Click it for the pane menu, drag it to resize like the divider itself. The menu starts with a Left / Right (or Top / Bottom) switch for which of the two panes it is about (the one you were working in is chosen), then Split in a direction, Swap the two panes, Pop out, Focus, Equalize and Close. The hover button that used to sit in the centre of a pane is gone: **Ctrl+\\** splits the current PDF to the right, **Ctrl+Shift+\\** below (dragging a tab or a file to a pane's edge still works), and **Esc** leaves "Focus this pane". **Fixed:** the popup showed a stray fifth circle in the corner of the arrow pad (the centre dot was not positioned). New files: `www/divhandle.html`, `www/panemenu.css`; removed `www/panecontrol.js`; test `tabs-handle.test.js`.
- **Open a PDF in its own window.** Drag a tab out of the window and let go outside it (the label says "Release to open in a new window"); or right-click a tab, use Ctrl+Shift+N, choose it in the side-by-side menu, or use the new *Window* button in a shelf cover's right-click menu. Each window has its own tabs, side-by-side layout and toolbar, and closing an extra window's last tab closes the window. The PDF is saved, closed in the old window and opened in the new one (so it starts at its last-read page, and a PDF already open in another window is brought forward instead of opened twice). Only the first window is remembered for the next launch. `src/tabs.js` is now a window manager over per-window workspaces; test `tabs-drop.test.js`.
- **Drag a tab or a PDF to the side of a page, like Obsidian.** Drag a tab out of the tab strip over the page you are in: the window highlights the half the PDF would take (left, right, top or bottom, with the middle doing nothing) and dropping it there puts the PDF in that spot. Panes now split in both directions, so you can have two side by side with a third underneath them; dragging a tab that is already in the layout rearranges the panes. The same highlight appears when you drag a PDF from Explorer over a pane (the middle still just opens it as before) and when you drag a cover off the bookshelf towards the outer edge of the page (the rest of the shelf, including the sidebar, keeps working as it did). Esc cancels a tab drag. Dividers between stacked panes drag up and down (double-click for equal sizes), up to 4 PDFs still fit at once, and each pane is at least 240 px wide and 160 px tall. New files: `src/splittree.js` (the layout tree), `www/tabdrag.js`, `www/dropzones.html`, `www/panezones.js`; tests `splittree.test.js`, `tabs-drop.test.js`.

- **Bookshelf: drag a box to select.** Press on empty space on the shelf and drag: every cover the box touches is selected (select mode switches on by itself). Ctrl / Shift adds to the current selection, dragging near the top or bottom edge scrolls, Esc cancels, and Ctrl+A selects everything shown. A plain click on the background still leaves select mode.
- **Side by side: one toolbar, resizable panes.** PDFs shown next to each other no longer each have a toolbar and tab strip. One shared toolbar (with the tab strip and window buttons) sits across the top and always controls the pane you last clicked, which gets a thin accent line. Drag the divider between two panes to resize them (double-click it for equal widths); up to 4 PDFs fit side by side, at least 240 px each. The side-by-side button in the shared strip opens a menu to add / remove PDFs, add a new one beside the current one, reset widths or go back to a single view. A single PDF looks and behaves exactly as before. New files: `src/splitlayout.js` (width maths), `www/chrome.html|js|css`, `www/divider.html`, `www/splitbar.js`; tests `splitlayout.test.js`, `tabs-split.test.js`.

- **One bookshelf canvas:** widgets, "Back to reading" and the PDF grid no longer overlap; whatever is in the way slides down while you move or resize.
- **Fixed:** an unreadable or damaged `reading.json` could be overwritten with an almost empty log.

- **Fixed: black window / frozen app after closing the tab you are in.** In Electron 42 a tab's `view.webContents` becomes `undefined` once its page is destroyed. Closing the active tab (while others remained) made `activate()` read it on the closed tab and throw a TypeError inside the 'destroyed' handler, half-way through the hand-over: the next tab was made visible but was never loaded (tabs restored at launch load lazily), focused, or announced to the tab strip. A tab that was never loaded is an empty dark window with no controls, because the strip is drawn by the page itself. `src/tabs.js` now reads every page through `wcOf()` (null once the page is gone), and a failure while removing a tab can no longer skip the hand-over. New test `tests/tabs-close-active.test.js` uses fakes that behave like Electron 42 here (the old fakes kept `webContents` alive, so the bug was invisible to the tests).
- **Widgets: a proper manager.** The Widgets bar now has a *Your widgets* section and an *Arrange* section.
  - **Layout is locked by default.** Widgets can no longer be dragged or resized by accident. Switch on *Move & resize* in the bar to drag a title or an edge; the grip, the hide (✕) button and the resize handles only exist (with a dashed outline) while it is on, and it switches itself off when you close the bar. It is never saved, so every start is locked.
  - **Hide / show.** Each widget has a switch. Hiding only takes it off the shelf: its place, size and your reading history are kept, so showing it again puts it back exactly as it was. (The ✕ on a widget does the same, in Move & resize mode only.)
  - **Colour scheme per widget.** Each widget has its own colour row (Forest, Moonlight, Ocean, Ember, Blossom, Mono); an earlier single choice is used until you pick one.
  - **"Back to reading" card and the PDF grid are movable too.** In Move & resize mode each gets a title strip to drag it anywhere on the Library page (the PDF grid can also be made narrower or wider from its side edges), and covers cannot be clicked by accident while arranging. Until you move them they sit where they always did; the page closes up around a block you move. The card can be hidden (switch in the Widgets bar, or its ✕), and each has a *Put back* button. *Reset widget layout* puts everything back.
  - **Size slider per widget** (with a reset button), from the smallest usable size up to the width of the shelf. It also follows a widget you resize by dragging.
- **Small widgets no longer look broken.** A widget's content is now scaled to its size instead of keeping fixed-size text: the big numbers, the flame, the headings and the buttons all shrink together, so a small widget is a small copy of the normal one. The minimum size is lower too (Weekly goal / Daily streak 140 x 90, Reading activity 300 x 130). The activity grid still gets more or fewer squares as you change its size.

## 5.3.0

- **Bookshelf widgets:** a new Widgets button in the shelf toolbar opens a right-hand bar where you add widgets that then sit above your books on the Library page.
  - **Reading activity:** a GitHub-style grid of pages read per day, in a colour scheme of your choice (Forest, Moonlight, Ocean, Ember, Blossom, Mono). Click a day to edit it, or add pages to today from the widget.
  - **Weekly goal:** set how many pages you want to read per week and see progress (`42 / 100`), what is left and a bar per day. Week starts Monday or Sunday.
  - **Daily streak:** days in a row that reached your daily goal; the flame changes colour as today's goal fills up (grey, yellow, orange, then your scheme's colour) and grows at 7 and 30 days.
  - **Automatic logging** counts a page after 8 seconds on it, once per book per day, only while a PDF is on screen and the window is in front. It is on by default once you add a widget and can be switched off in the bar. Pages can also be set by hand.
  - The log is `reading.json` next to the library and changes are applied as small operations, so several windows never overwrite each other. "Clear reading log" starts again from zero.
- **Night-mode animation:** the sky animation was skipped whenever Windows had "reduce motion" on, even if Animations was set to full in Settings. Now only the Animations slider decides (its default still follows Windows). The log records the setting and each theme switch, to make this easy to diagnose.

## 5.2.1

- **First-click stutter (cold GPU):** a tiny, nearly invisible stage now draws every visual effect once (blur, backdrop blur, drop shadow, dark-mode invert, blend modes, the big shelf shadow) about 0.7 s after launch, and the sidebar / wallpaper pictures are decoded then too, so the first moon-icon / bookshelf / PDF click no longer pays for compiling them.
- **Sound engine primed at launch:** the audio output is opened and runs one silent buffer shortly after start instead of on the first click.
- **Log writes no longer block the window:** the activity log is written asynchronously (it was a synchronous disk write in the same process that handles the window every 150 ms).

## 5.2.0

- **Faster start and first-time actions** (first launch, first PDF, first bookshelf): the server keeps its port between launches and lets the browser cache the app's files (revalidated with ETags), so pdf.js and the page script are no longer downloaded and compiled from scratch every launch; the 170 KB page script moved out of `index.html` into `app.mjs` so it can be code-cached, pdf-lib no longer blocks the first paint, and the big modules are preloaded. pdf.js's parsing worker now starts at launch, in parallel with reading the file, and one render worker is warmed up while the bookshelf is showing. A PDF now starts with one render worker and the rest join once page 1 is on screen, instead of all (up to 8) starting at once. Tabs restored at launch load only when you click them, not all together. Listing the library no longer makes two blocking disk checks per book on the main thread (a big library, or a book on a slow or disconnected drive, froze the whole app). Covers are no longer re-rendered and re-uploaded on every open, and the dictionary connection is opened after start-up instead of during it.
- **Closing the last tab no longer quits:** closing every tab (tab X, middle-click or Ctrl+W) now leaves Noor Read open on the bookshelf, in an empty Library tab. The window's own close button still quits. Closing that empty bookshelf tab does nothing.
- **Pin is reliable:** pin/unpin from the toolbar, a cover's star, Select > Pin, right-click and drop-on-Pinned now share one queue, so the last click always wins. A library refresh that was already on its way (window focus, tab switch) can no longer undo a click, a failed save is retried before the pin is reverted, and the toolbar Pin waits briefly for a just-opened PDF to reach the shelf instead of failing. The library file write also retries when Windows/antivirus holds it for a moment.
- **Smooth PDF -> bookshelf animation:** the shelf is now fully built *before* it slides in (it used to fetch the library and rebuild every card while sliding, which dropped frames). Unchanged shelves are not rebuilt at all, so covers no longer flicker. The staggered per-card entrance was removed, the reader gets a temporary GPU layer only while the slide runs, and the UI sounds are decoded at idle so the first whoosh no longer hitches.

## 4.11.0

- **Tabs:** several PDFs in one window, in a strip above the toolbar. Ctrl+T, Ctrl+W, Ctrl+Tab, middle-click to close.
- Settings > System > Tabs: "Always open PDFs in a new tab" (off) and "Reopen tabs on launch" (on).

## 4.10.1

- **Square collapsed sidebar:** closed, every sidebar control is now a 34x34 rounded square on one centred column in a 56px rail, with smaller icons and a symmetric active marker (it was a row of rectangles).
- **Bookshelf slides in from the left and leaves to the left.** The whole shelf (sidebar included) is now a full-window sheet: opening a PDF lifts the cover, loads the PDF behind the shelf, and once page 1 is painted the shelf slides away and uncovers the toolbar; going back slides it in again over the reader, which drifts right and dims a little. Only transform/opacity animate (no blur), so it stays smooth. A big PDF makes the clicked cover pulse instead of showing a blank page. Settings > Bookshelf animation: Slide from the left (default) or Fade; the old seven open styles map to Slide.
- **Resizable sidebar:** drag the sidebar's right edge (190-360 px, remembered). Drag it left past ~130 px and it folds into the icon rail; drag the rail's edge out to open it again. Double-click the edge (or Enter / Home on it) resets to 248 px; Left / Right arrows resize from the keyboard.
- **No reading toolbar on the bookshelf:** the shelf covers it, so page, zoom, pens, Print and Save are out of the way. Settings is in the sidebar footer; dark reading mode stays on Ctrl+D and the toolbar button (no sidebar button).
- **Sidebar polish:** the moon is now the sidebar button. Open, it is a glowing full moon; closed, it turns into the small crescent. (The « button is gone.) Softer background glow, gradient Open PDF button, rounded count badges, a clear active item, a dashed "New collection" card when there are none, a shortcut hint on Shortcuts, and tidier spacing and dividers in the collapsed strip.
- Narrow windows still start collapsed, but the moon opens the sidebar there too; once you choose, your choice is remembered (setting `sbCollapsed`).
- **Fast-scroll stutter:** pages that scroll into view before their sharp render is ready now get an instant low-resolution preview, so a fast flick no longer shows blank sheets for a moment.
- Version 4.10.0 -> 4.10.1.

## 4.10

- **Bookshelf redesign:** a left sidebar and one slim toolbar.
  - Sidebar: Library, Recently opened (your last 20), Pinned, Missing files (only when there are any), then your Collections with counts and colours. It collapses to an icon strip (the « button; narrow windows collapse it automatically). Open PDF, Back to reading, Shortcuts and Wallpaper live in the sidebar.
  - Toolbar: title with count, search, sort, group by date, view (large / compact / list), cover size, Select. Controls that do not apply to the current view hide themselves.
  - The "Continue reading" card, reading progress bars and cover look are unchanged; pinned PDFs show their star and are listed under Pinned instead of a separate strip.
- **Collections:** drag a PDF (or a selection) onto a collection to add it; drag a PDF onto Pinned to pin it. "+" makes a new (empty) collection; right-click a collection to rename it, pick a colour or delete it; drag collections to reorder them. Collection order and colours are saved in the settings file; the library file is unchanged, so nothing needs migrating (the old collection filter selection carries over).
- **Select mode:** click the empty background to leave it (Esc and Done still work).
- **Clearer empty states:** new library (with an Open button), empty collection, nothing pinned, no missing files, no search matches.
- **Smoother shelf scrolling:** the shelf scrolls inside its own pane and nothing in it uses a live blur any more. With a wallpaper, only the (static) sidebar is frosted; the shelf sections use a plain translucent panel.
- Version 4.9.1 -> 4.10.0.

## 4.9.1

- **Scrolling smoothness:** dark reading mode is now baked into each page bitmap by the render worker, once, instead of a CSS `invert/hue-rotate` filter that the GPU re-ran on every full-size page on every scrolled frame. Same look. Toggling dark mode re-renders the visible pages (briefly shown with the old look until redrawn).
- **Native scrolling only:** the Scroll speed setting is removed; wheel and touchpad scrolling always use Chromium's native compositor-thread scrolling.
- **Cheaper page edge:** the 28px-blur page shadow is replaced by a thin light shadow.
- Version 4.9.0 -> 4.9.1.

## 4.9

- **Glass dissolve (smoother):** one frosted veil fades in over the shelf (opacity only) while a sharp copy of the chosen cover rises above it. When the PDF lands, the veil melts away, the cover copy fades and the page eases in. No per-card blur, no blur on the page canvases. At Speed and smoothness 1-2 the veil is a plain dark tint with no blur.
- **Frosted panels (wallpaper on):** the home header, shelf bar and shelf panels share one cleaner glass style (20px blur, more saturation, slightly more opaque, thin top highlight). The nested blur on the "Continue reading" card is removed, and the text shadow is softer.
- **Shortcuts overlay:** the 3px blur is gone (it only looked muddy and made the fade stutter); it is a plain dim now.
- Version 4.6.0 -> 4.9.0 in `package.json` (shown in Settings and the log export).

## 4.6

- **Whoosh:** the page-flip sound is replaced everywhere by `www/sounds/whoosh.mp3`; `page-flip.mp3` is removed.
- **Sliders:** every slider plays `scroll.wav` while its value changes (one voice at a time, at most every 90 ms).
- **Eraser size:** the toolbar slider now works with the eraser (4-80, default 12 = the old fixed reach), with a size preview circle at the current zoom.
- **Delete sound:** removing a PDF from the bookshelf (the x button), Clear bookshelf and Clear everything play `delete.mp3`.
- **Settings > System > Sound > Sounds:** one switch for all sounds; turning it off plays `disable.mp3`. `.wav` added to the local server's content types.
- **Open animation:** Settings > System > Animation > Open animation, with choices Glass dissolve (default), Smooth, Lift and fade, Morph, Spring pop, Zoom through, Slide over. All styles wait until page 1 is painted before animating in, so a blank sheet is never revealed.
- **Settings tabs:** a sliding underline and a slide/fade of the new section when you switch tabs.
- **Colours:** changing tool only moves the selection ring; swatches are no longer rebuilt or re-popped.
- **Bookshelf:** one "Recently opened" section (no limit; starred PDFs pinned to the front). "Frequently opened" removed. Frosted-glass header/shelf panels when a wallpaper is set.
- **Bookshelf, new:** search (Ctrl+F), sort (recent / name / most opened / date added / my order), grouping by Today / Yesterday / This week / Earlier; three views (large covers, compact grid, list) with a cover-size slider; reading progress per PDF with a "Continue reading" card; pinned strip (stars); collections (tag, filter chips, drag-to-tag); select mode (pin, add to collection, remove many); right-click menu; drag-to-reorder; "Locate..." for missing files and "Remove N missing"; lazy cover loading; placeholder tiles for PDFs without a cover; hover info (title, folder, size, pages). No shelf size limit.

## 3.2 (changes since 3.0)

Speed and smoothness take priority over memory use; image quality is unchanged.

- Render worker pool (2-6 workers by CPU cores) instead of one, so several pages rasterize in parallel.
- Pages within ~3 screens render ahead, within ~8 screens stay cached; pages ahead of the scroll direction render first.
- Text layers are built one page at a time in idle moments, never during a scroll frame.
- Wheel/touchpad scrolling is native Chromium (compositor-thread) scrolling; the earlier JS-driven glide (UI thread) was removed.
- GPU rasterization / zero-copy / no background throttling flags; larger JS heap; per-page layout containment.
- New **Performance setting** (Settings > System > Performance), five levels, default 3 (Balanced), applied instantly:

  | Level | Renderers | Render ahead | Kept ready | Sharpness cap | For |
  |---|---|---|---|---|---|
  | 1 Lowest | 1 | 1 screen | 2.5 screens | 1.25x | ~2 GB RAM |
  | 2 Low | 2 | 2 | 4 | 1.5x | ~4 GB RAM |
  | 3 Balanced | up to 4 | 3 | 8 | 2x | ~8 GB RAM |
  | 4 High | up to 6 | 4 | 12 | 2x | ~16 GB RAM |
  | 5 Maximum | up to 8 | 6 | 20 | 2x | most RAM, smoothest |

  Renderer counts are also capped by CPU core count.

- Stutter fixes: zero-copy page handoff one page per animation frame; small (144px) previews shown under unrendered pages so nothing flashes white; renders pause during a fast fling and resume once scrolling slows; text layers build only after a 140 ms scroll pause; at least one core left free for the UI; page-number tracking uses binary search instead of a per-frame scan.
- **Shortcuts cheat sheet:** Ctrl+/ or `?` (or the bookshelf header button) opens a searchable list of every shortcut.
- **Sounds:** soft click on buttons/tools/swatches/tabs/toggles/dropdowns/shelf cards; page-flip sound for shelf <-> reading transitions and opening a PDF; volume slider in Settings > System > Sound (0 = off, default 50%); sounds decoded once and played via Web Audio.
- **Animations** (Settings > System > Animation: Off / Subtle / Full): shelf/settings/shortcuts/dictionary fade+slide; cards rise in on shelf open; opening a card grows its cover into the page; active-tool highlight slides between buttons; dark-mode cross-fade (View Transitions API); page-number entry fades to the new page. Only opacity/transform are animated. Default Full, or Off if Windows "reduce motion" is set.

## 3.0 — standalone Electron app

- `server.ps1` (PowerShell + `HttpListener`), `launcher.cs`, the `.vbs` launchers and the PowerShell setup wizard are replaced by an Electron app. The page still talks to a local HTTP API with the same endpoints, headers and status codes, so `www/index.html` needed only targeted edits.
- Locks that were named Windows mutexes (one per PDF, library, Firefox profile) are now in-process: a registry of which window holds which PDF, and a queue around `library.json`.
- Windows: one process, one window per PDF; a second launch of the same file is handed to the running process.
- The page runs sandboxed (`contextIsolation`, no Node), permissions denied, navigation blocked; the API server checks a per-window token **and** the Host header (DNS-rebinding guard). CSP unchanged from before.
- Removed Settings > System > Browser (browser choice, custom .exe, "Hide Edge's selection bar") and its JS. `/api/browsers` and `/api/checkbrowser` kept as stubs so old settings files don't break.
- Drop handling asks the shell for the dropped file's real path (`window.noorRead.pathForFile`) and calls `/api/locate?path=`; falls back to `/api/drop` without a path.
- A full save re-checks the file's revision right before the atomic swap (Node cannot hold a share-mode handle across the check and the write the way the old PowerShell code did, so this narrows, rather than closes, that race). An incremental (append) save checks size and revision, appends, then re-hashes, as before.
- Request bodies over 1 GB (PDF) or 32 MB (settings, thumbnails) are refused. The version shown in the app comes from `package.json`.

---

Below this point is the PowerShell/browser-era history (`server.ps1`), kept for reference.

## 2.5 — bookshelf lag with no wallpaper set (hardening; root cause not confirmed)

A headless Chromium run with no wallpaper and 80 real shelf entries gave identical, smooth results (60 fps idle/hover/scroll, worst frame 17 ms) for 2.2 and 2.4, so the reported lag did not reproduce from the unchanged shelf code (`drawShelf`/`makeCard`/cards CSS) on that setup — it likely depends on the machine or browser. Safe hardening applied anyway: the wallpaper element is `display:none` while no picture is set and only gets its own GPU layer when a picture exists (2.4 kept a full-window layer and contrast filter alive even with none); the activity log now logs the wallpaper's size instead of JSON-encoding the whole ~300 KB string on every settings save. If it still lags, Export log after reproducing for ~10s: it records `long-task` entries and per-request server timing.

## 2.4 — bookshelf lag after the 2.3 wallpaper move

**Root cause:** wallpaper is a ~300 KB `data:` URL; every Transparency/Contrast slider tick re-applied that whole string as a CSS background on three elements, so the browser re-decoded the picture every tick (40 ticks ≈ 490 ms in 2.3, ≈163 ms in 2.2). **Fix:** the picture is converted once to a `blob:` URL and only re-applied when it actually changes; sliders now only change opacity/contrast and only their own read-out updates; the wallpaper layer gets its own compositor layer so the contrast filter isn't repainted while scrolling. Measured: 40 ticks 490 ms -> 0.6 ms; worst scroll frame 50 ms -> 17 ms. Settings/saved data unchanged.

## 2.3 — settings reorganised, scrollable; wallpaper moved to the bookshelf

Settings regrouped into four tabs (Reading, Definitions, Bookshelf, System) with labelled option groups; the panel is capped to window height and scrolls (title/tabs/footer stay pinned). Checkboxes became switches, sliders show their value, short descriptions added, destructive buttons grouped in red at the bottom of System; Esc/X closes, Left/Right moves between tabs. A new "Wallpaper" button on the bookshelf header opens a panel with a live preview, Choose/Remove, and Transparency/Contrast sliders (disabled until a picture is set). Every setting keeps its id/name/behaviour; existing `settings.json` files load unchanged; `server.ps1` untouched.

## 2.2 — slow open, and double-clicking one PDF opened several windows

**Root cause:** every launch started its own PowerShell server + browser window with nothing checking whether the same PDF was already open; a second launch waited up to 3 s on the first window's per-document mutex and then failed to save ("already open in another window"). **Fix:** a named mutex per file (`Local\NoorReadLaunch-<id>`) held for the process's life, checked before any slow startup work; a window already showing that PDF (`Local\NoorReadDoc-<id>`) also short-circuits a new launch; the native launcher (`launcher.cs`) does the same check before even starting PowerShell. Hashing/locking/shelf-update work now runs right after `Start-Process`, while the browser window is still starting, for a faster first paint. Opening a different PDF, or the app with no file, still starts a normal new window; a crashed window that left a hidden process blocks reopening that PDF until the process ends.

## 2.1 — PDF text showed as boxes / wrong characters

**Root cause:** since 1.37, pages are drawn by `render-worker.js` (a Web Worker with `OffscreenCanvas`); a worker has no `document`, so pdf.js could not register embedded fonts there (`FontFace`/`@font-face` needs a document) — every PDF with embedded fonts rendered missing/wrong glyphs with no logged error. **Fix:** `render-worker.js` passes `disableFontFace: true` to `getDocument()`, so pdf.js draws glyph outlines directly instead of loading font files; verified against a Chromium-generated PDF with embedded subset fonts. (Unrelated: the `save refused (409): already open in another Noor Read window` message is the per-file lock working as designed.)

## 1.39 — autosave stopped firing after the first zoom

**Root cause:** `saveIfIdle()` postpones autosave while "busy" (drawing, mid freehand-highlight, mid zoom gesture, or mid zoom-settle via the `zt` timer id). `setScale()` set `zt` to a new timer id on every zoom change but the timer callback never cleared it back to falsy, so after the first zoom of a session `zt` stayed truthy forever and `saveIfIdle` just kept rescheduling itself every 350 ms without ever calling `save()`; only manual Save/Ctrl+S still worked. **Fix:** the zoom-settle timer now clears `zt` to 0 when it actually fires, so the idle check can go false again once zoom has settled. (`cur`, `hp`, `zr` were already reset correctly elsewhere.)

## 1.37 / 1.38 — lag, freezes and flicker

**Root cause:** the background render worker never actually worked. 1.37 fixed `render-worker.js` itself (missing `workerSrc`; `document is not defined` because pdf.js probes `document.baseURI` and a worker has no `document`) and added a `worker-fail` activity-log entry instead of a silent fallback — but 1.38 found that `index.html` still never started the worker, because the on/off check required `transferFromImageBitmap` on `CanvasRenderingContext2D`, which only exists on `ImageBitmapRenderingContext` and was therefore always false; 1.38 removed that check and hands the finished bitmap over with `drawImage`. Confirmed via activity log: 1.37 `worker:false` on every render, 1.38 `worker:true` on all 48.

Also in 1.37: zoom no longer blanks every page (old bitmap stretches until the sharp one is ready, so no white flash per zoom step); background page-size correction (`fillRemainingSizes`) now reads/writes layout once per batch with a 40 ms pause between batches instead of thrashing; `--scale-factor` is set once on `#pages` instead of per page per zoom step; mark redraw while drawing is capped to once per frame; the highlight blend layer is hidden on pages with no marks. Also carried over from 1.36: browser order and the RAM reductions below.

Measured (headless Chromium, 30-page vector-heavy PDF, scripted scroll + 12 zoom steps), worker still off (1.37 table) vs the 1.38 fix:

| | v1.35 | v1.37 (worker still off) | v1.38 (worker on) |
|---|---|---|---|
| UI freezes >50ms while scrolling | 53 (up to 173 ms) | 21 (up to 133 ms) | 5 (up to 88 ms) |
| UI freezes >50ms while zooming | 63 (up to 371 ms) | — | 10 (up to 78 ms) |
| frames with a blank page while zooming | 39 of 196 | 0 of 283 | 0 of 393 |

Not tested in either pass: Windows, `server.ps1`, Edge/Firefox, real hand-drawn annotation, very large PDFs.

## 1.36 — prefer Chromium over Firefox by default; cut RAM use

"Automatic" browser choice now picks Chromium → Chrome → Edge → Brave → Vivaldi → Firefox (last resort); a browser picked explicitly in Settings is still respected. Chromium-family windows start with low-RAM flags (no extensions/sync/background networking/component updates/disk cache; translate/media-router/optimization-hints off); a Firefox-only session gets a lighter profile (one content process, no spare prelaunch, no bfcache, smaller memory cache, no telemetry/safe-browsing background work). The server process releases large PDF buffers (>8 MB) back to the OS right after serving/saving.

RAM reductions: ink/highlight canvases stay 1x1 until a page actually has marks (was 3 full-size bitmaps per page); `page.cleanup()` after each page render (worker + main thread) plus `doc.cleanup()` every 60 renders, since pdf.js was caching every drawn page's operator list/images for the whole session; off-screen pages are freed at 2500 px (was 6000 px); page bitmap cap lowered to 10 Mpx (was 16 Mpx) with device pixel ratio capped at 2, so 4K/high-DPI screens no longer render 40-64 MB canvases. Not changed: the render worker still keeps its own PDF copy (needed for smooth scrolling); the activity log stays on by default (can be switched off in Settings to save disk I/O).

## 1.35

Activity log limit raised to ~50 MB per run (44 MB full log + 5 MB crash file). When the full log hits its limit, every error is copied out first (with 20 surrounding lines each way, overlapping cases merged) into `debug-<pid>.crashes.log`, which has its own separate 5 MB cap (oldest dropped first); the full log is then cleared and logging continues. Startup cleanup deletes full logs after 14 days and crash files after 60 days, keeping all older runs together under 50 MB. Export log now joins the server log, kept crash cases, and the activity log. Removes the 1.34 two-part rotation scheme.

## 1.34 — activity log on by default

Noor Read now records clicks, keys, pointer moves (sampled), scrolls, zooms, drawing, renders, saves, server requests, errors and a 30 s heartbeat from startup (typed text is never recorded). The Activity log setting applies on next launch (new setting key, so the previous off-by-default choice no longer applies). Events queue in memory and are sent to the server in small batches every 1.5 s off the drawing path; pointer moves are throttled (150 ms hover, 40 ms drawing). The log no longer silently stops at 25 MB (see 1.35 for the final size rule). Settings > Export log flushes pending events and joins this run's server + activity logs into one `NoorRead-log-<date>.txt` on the Desktop.

## 1.33

Tool shortcuts (Ctrl+1..5) renumbered to match toolbar order (Highlight, Freehand highlighter, Pen, Text, Eraser; was Highlight, Pen, Text, Eraser, Freehand); tooltips updated. Letter-key shortcuts (H, M, P, T, E) were already correct. Uninstall no longer asks "Remove Noor Read Data?" — it always keeps user data; use *Clear everything* in Settings to delete it.

## 1.32 — slow PDF open

Scope: large PDFs took too long to open; four stacked causes were found, two fixed here. `/api/file` had been hashing the whole PDF a second time on top of the hash `Set-Current` already took moments earlier; `Set-Current` now also records the file's size and last-write-time, and `/api/file` reuses the already-computed revision unless the size/timestamp show the file genuinely changed. `load()` used to call `doc.getPage()` for every page (25 at a time) just to read each page's width/height before page 1 could show; now only page 1 is measured up front, every later page uses page 1's size as a placeholder, and a background `fillRemainingSizes()` corrects placeholders afterward without any visible jump, plus a one-time "fit to width" zoom recalculation if a later page is wider.

Unrelated fix in this pass: tool shortcuts had started at Ctrl+2 (no Ctrl+1 binding existed); renumbered so the first tool is Ctrl+1, including fixing a pre-existing tooltip typo (Text showed "P" instead of "T"); the freehand-highlighter shortcut in the README updated from Ctrl+6 to Ctrl+5.

Not fixed, and why: a byte-scan pre-check to skip `unpack()`'s full pdf-lib parse of every opened PDF was considered but not implemented — pdf-lib's `useObjectStreams: true` default means `/PVOrig`/`/PVItems` end up compressed inside an `ObjStm` and never appear as literal bytes, so the shortcut would silently skip restoring a user's own saved highlights on some files (confirmed by a disposable test build and `strings` inspection). The extra pdf-lib parse of the *inner* PDF in `isEnc()` (only on documents Noor Read previously saved) was also left alone for the same reason. Cold browser/profile startup on every "Open with" launch is unrelated to the PDF itself and not addressable by a startup-script change alone.

## 1.31 — Firefox shutdown, external-edit protection, annotation validation, hardening

Addresses the items named in the v1.30 review summary (H1, H2, M1, M3, M11, the first-run guide defect, the five-minute Firefox delay, and uninstall data retention). A fuller account is in the former `CODE-REVIEW-v1.31.md`, condensed here:

- **Firefox shutdown (H1):** kept the `parent.lock`-based shutdown path; the no-lock fallback changed from a flat 300 s heartbeat to a 60 s startup grace followed by a 45 s heartbeat timeout.
- **External PDF edits (H2):** a SHA-256 revision sidecar is recorded after every successful save; `/api/file` returns the revision of the bytes it sent and flags when a previously recorded revision no longer matches; saves are checked against that revision while a write-excluding handle is held during the compare-and-replace, narrowing (not fully closing, under Windows file-sharing semantics) the prior race. A mismatch, or a lock that prevents safe replacement, writes the current work to a recovery PDF under `%APPDATA%\PDFViewer\recovery` and leaves the original untouched. *Limitation:* a PDF last saved only by v1.30 has no sidecar yet, so edits made before its first v1.31 save can't be detected retroactively.
- **Annotation metadata (M1):** strict allowlisting of annotation type, color format, coordinates, point/rectangle counts, page keys and text length, with invalid entries skipped rather than crashing the document; a bounded Flate decoder with compressed/decompressed size limits (unsupported filters or malformed metadata fall back to the visible outer PDF); per-text-note raster dimension/pixel limits plus a document-wide raster budget; PDF.js eval-based optimizations and XFA disabled; a restrictive CSP and standard response security headers added. (The specific outbound-network-request exploit named in the originating report was not independently reproduced from the source; the mitigations above are defense-in-depth regardless.)
- **Diagnostics (M3):** per-process server logs under `%APPDATA%\PDFViewer\logs` (startup, browser launch/shutdown, request errors, save failures, unhandled errors), pruned at startup (age/size limits).
- **Automatic updates (M11):** the unsigned download-and-replace updater is disabled outright (`Update-App` always returns false and only logs that updates are off); `app/update.json` sets `enabled: false` and clears the placeholder repository. A signed-update verifier is still needed before this can safely come back.
- **First-run guide:** no longer force-opens the Settings panel as a side effect of showing itself.
- **Uninstaller:** keeps user data by default with a separate opt-in confirmation to delete it; cleanup waits for Noor Read server processes to exit and skips (and logs why) if that can't be confirmed.

All of the above were confirmed against source and are test-covered by the Node suite where it applies (annotation validation, bounded decompression incl. expansion-limit rejection, pdf-lib round-trip of the real `PVOrig`/`PVItems` streams, syntax checks); none of it was runtime-verified on Windows/Firefox/Acrobat at the time, and the original report's full 25-item list was never supplied, so only the named items above were checked.

## 1.30

The server now quits ~6 s after the window closes (once it has seen the profile's `parent.lock` held) instead of lingering 5 minutes; a relaunch gets the persistent profile (no Welcome/Terms screen) and the document lock without a false "already open" error. Falls back to the old 300 s heartbeat if the lock is never seen. Profile and document mutexes now wait up to 8 s / 3 s for an old window still shutting down instead of failing immediately.

## 1.29 — adversarial review of 1.28

- `/api/clear-all` no longer deletes the Firefox profile folder(s) the running window is actually using (data-corruption risk).
- The persistent Firefox profile is claimed via a named mutex, so two simultaneous launches can no longer both pick it (crash risk); the `parent.lock` probe remains as a second check.
- The keep-warm dictionary HEAD response is disposed once finished, one request at a time, so it can't keep connections checked out of the pool (hang risk).
- One persistent profile per Firefox build (folder keyed by a hash of the exe path), so switching between Firefox/LibreWolf/Zen etc. no longer shares a profile (crash risk).
- Disk cache disabled in the persistent profile, since every launch is a new origin/port and cached copies of the app's own files were only piling up (disk leak).
- Prefetch gating now also clears on pointercancel, dragend and window blur (previously a release outside the window left prefetch off until restart).
- Keep-warm now targets the dictionary last actually used, not the one chosen at launch.
- The v1.28 `firefox-profile` folder is removed once nothing is using it (disk leak).

## 1.25 — integrity fixes

- Encrypted PDFs are detected on open; they stay readable but marks are not saved and `buildPdf()` refuses to write them, with a status-bar notice.
- `Swap-File` never deletes the original first (`Replace`, else rename-aside + move + restore on failure); `/api/save` keeps the temp file if the original is gone.
- `/api/save?id=` and `/api/file?id=` carry the document id; the server answers 409 on mismatch. `load()` became transactional (works on locals, then one synchronous commit); a failed/cancelled open re-points the server at the still-displayed document.
- `library.json`: a named mutex around every read-modify-write, a per-process temp file, retried reads, and no write-back when the list couldn't be read; unparsable content is kept as `library.json.corrupt` instead of being overwritten.
- `lockOpen()` guard so only one open can run at a time (shelf click, Open dialog, drop, startup); `pickFile` now awaits `openCurrent`.
- Auto-update copies `version.txt` last, so an interrupted update retries on the next launch.
- Setup appends "Noor Read" to a non-empty folder that isn't an existing install (including drive roots); Uninstall removes only Noor Read's own files, then `rmdir` (which fails harmlessly if other files remain).
- Removes the Edge `QuickSearchShowMiniMenu` policy value (and the key if it ends up empty) on uninstall.
- The previous pdf.js document is `destroy()`ed after the new one is committed (and a failed new one is destroyed too).
- Not changed: `'transferFromImageBitmap' in CanvasRenderingContext2D.prototype` is always false, so off-thread rendering never ran at this point; fixing that check alone would have turned on a code path that had never executed (this was later addressed properly in 1.37/1.38).
- Also: `version.txt` 1.24 -> 1.25; the brightness slider reverted to the slim 5px gradient track; dictionary lookups raised the per-host connection limit from 2 to 12 and the racing second request now starts after 1.2 s instead of 2.5 s.
