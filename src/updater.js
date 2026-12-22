'use strict';
// Auto update from GitHub Releases. Checks once per launch, downloads in the background, then asks to restart.
// Nothing is shown while it checks, downloads or installs. "Later" installs the update when the app is closed.
function createUpdater({ autoUpdater, dialog, BrowserWindow, log, giveUpMs = 60000 }) {
  let checked = false, asked = false, restarting = false, timer = null;

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.logger = null;
  autoUpdater.on('error', (e) => log(`Update failed: ${(e && e.message) || e}`, 'WARN'));   // offline etc.: try again next launch

  autoUpdater.on('update-downloaded', async (info) => {
    if (asked) return;
    asked = true;
    const options = {
      type: 'info', title: 'Moon Reader', buttons: ['Restart now', 'Later'], defaultId: 0, cancelId: 1, noLink: true,
      message: `Moon Reader ${info.version} is ready.`,
      detail: 'Restart to finish updating. If you choose Later, it installs when you close Moon Reader.',
    };
    const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows().find((w) => w.isVisible());
    const { response } = await (win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options));
    if (response !== 0) return;
    // Close the windows the normal way first, so every PDF is saved. install() runs once they are all gone.
    restarting = true;
    timer = setTimeout(() => { restarting = false; }, giveUpMs);   // a window stayed open (save failed): don't restart later by surprise
    if (timer.unref) timer.unref();
    for (const w of BrowserWindow.getAllWindows()) w.close();
  });

  return {
    check() {
      if (checked) return;
      checked = true;
      Promise.resolve(autoUpdater.checkForUpdates()).catch((e) => log(`Update check failed: ${(e && e.message) || e}`, 'WARN'));
    },
    // Call when the last window has closed. True = the updater is quitting and reopening the app.
    install() {
      if (!restarting) return false;
      clearTimeout(timer);
      autoUpdater.quitAndInstall(true, true);   // silent installer, then start Moon Reader again
      return true;
    },
  };
}
module.exports = { createUpdater };
