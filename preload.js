'use strict';
// The page runs sandboxed with no Node access. This is the only thing it is given: the real path of a file
// dropped on the window (the DOM hides it), so edits can be saved back to the original instead of a copy.
const { contextBridge, webUtils, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('moonReader', {
  pathForFile: (file) => { try { return webUtils.getPathForFile(file) || ''; } catch { return ''; } },
});
// The window has no native title bar (see main.js), so these are the only way to minimize/maximize/close it.
contextBridge.exposeInMainWorld('winctl', {
  minimize: () => ipcRenderer.invoke('win:minimize'),
  toggleMax: () => ipcRenderer.invoke('win:toggle-max'),
  close: () => ipcRenderer.invoke('win:close'),
  isFocused: () => ipcRenderer.invoke('win:is-focused'),
  isMaximized: () => ipcRenderer.invoke('win:is-maximized'),
  onMaxChange: (cb) => ipcRenderer.on('win:max-changed', (_e, maximized) => cb(maximized)),
});
contextBridge.exposeInMainWorld('tabbar', {
  ready: () => ipcRenderer.send('tabs:ready'),
  add: () => ipcRenderer.send('tabs:new'),
  openSettings: (at) => ipcRenderer.send('settings:open', at),   // side by side: Settings opens in that same view
  onSettings: (cb) => ipcRenderer.on('settings:changed', () => cb()),
  openShelf: () => ipcRenderer.send('shelf:open'),   // side by side: the window shows the Library in a view of its own, above everything
  rects: (list) => ipcRenderer.send('tabs:rects', list),   // where the tabs of this pane's strip are, so a dragged tab can be given a place in it
  select: (id) => ipcRenderer.send('tabs:select', id),
  close: (id) => ipcRenderer.send('tabs:close', id),
  onTint: (cb) => ipcRenderer.on('tabs:tint', (_e, css) => cb(css)),
  onFlash: (cb) => ipcRenderer.on('tabs:flash', (_e, id) => cb(id)),
  onPane: (cb) => { const f = (_e, pane) => cb(pane); ipcRenderer.on('tabs:pane', f); return () => ipcRenderer.removeListener('tabs:pane', f); },
  onState: (cb) => ipcRenderer.on('tabs:state', (_e, state) => cb(state)),
});
// The Library view (side by side): the window tells it when to slide in and out, and is told when it has gone.
contextBridge.exposeInMainWorld('shelfHost', {
  onShow: (cb) => ipcRenderer.on('shelf:show', (_e, info) => cb(info)),
  onHide: (cb) => ipcRenderer.on('shelf:hide', () => cb()),
  onSettings: (cb) => ipcRenderer.on('settings:show', (_e, at) => cb(at)),
  settingsSaved: () => ipcRenderer.send('settings:saved'),
  leaving: () => ipcRenderer.send('shelf:leaving'),   // the shelf has started to slide away
  closed: () => ipcRenderer.send('shelf:closed'),
});
// Side by side: the focused pane mirrors its toolbar to the one shared toolbar, which sends clicks back; the dividers report drags.
contextBridge.exposeInMainWorld('splitbar', {
  snap: (s) => ipcRenderer.send('split:snap', s),
  onSnap: (cb) => ipcRenderer.on('chrome:snap', (_e, s) => cb(s)),
  relay: (m) => ipcRenderer.send('chrome:relay', m),
  onRelay: (cb) => ipcRenderer.on('split:relay', (_e, m) => cb(m)),
  height: (h) => ipcRenderer.send('chrome:height', h),
  focusPane: () => ipcRenderer.send('chrome:focus'),
  drag: (phase, i, screenX, screenY) => ipcRenderer.send('split:drag', { phase, i, screenX, screenY }),
  onDir: (cb) => ipcRenderer.on('divider:dir', (_e, dir) => cb(dir)),   // 'row': the divider sits between panes side by side, 'col': between panes stacked
});
// Drag a tab from a strip to another strip, the middle of a pane, or the left / right / top / bottom of a pane. The mouse positions are screen coordinates; the main window works out the zone.
contextBridge.exposeInMainWorld('tabdrag', {
  start: (id, x, y) => ipcRenderer.send('tabdrag:start', { id, x, y }),
  move: (x, y) => ipcRenderer.send('tabdrag:move', { x, y }),
  end: (x, y) => ipcRenderer.send('tabdrag:end', { x, y }),
  cancel: () => ipcRenderer.send('tabdrag:cancel'),
  menu: (id) => ipcRenderer.send('tabs:menu', id),   // right-click on a tab
  onState: (cb) => ipcRenderer.on('tabdrag:state', (_e, s) => cb(s)),
  // a PDF dropped on a pane's edge (from Explorer or the shelf): which side, sent just before the file is opened the normal way (null = no side)
  place: (zone) => ipcRenderer.send('tabs:place', zone),
});
