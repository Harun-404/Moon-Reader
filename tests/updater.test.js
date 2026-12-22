'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { createUpdater } = require('../src/updater');

function setup(response) {
  const calls = [];
  const au = Object.assign(new EventEmitter(), {
    checkForUpdates: async () => { calls.push('check'); },
    quitAndInstall: (silent, run) => calls.push(`install ${silent} ${run}`),
  });
  const win = { isVisible: () => true, close: () => calls.push('close') };
  const up = createUpdater({
    autoUpdater: au, log: () => {},
    dialog: { showMessageBox: async () => ({ response }) },
    BrowserWindow: { getFocusedWindow: () => win, getAllWindows: () => [win] },
  });
  const download = async () => { au.emit('update-downloaded', { version: '9.9.9' }); await new Promise(setImmediate); };
  return { up, calls, download };
}

test('checks only once per launch', () => {
  const { up, calls } = setup(0);
  up.check(); up.check();
  assert.deepStrictEqual(calls, ['check']);
});

test('Restart now closes windows first, then installs silently', async () => {
  const { up, calls, download } = setup(0);
  await download();
  assert.deepStrictEqual(calls, ['close']);
  assert.strictEqual(up.install(), true);
  assert.deepStrictEqual(calls, ['close', 'install true true']);
});

test('Later does not close or restart', async () => {
  const { up, calls, download } = setup(1);
  await download();
  assert.strictEqual(up.install(), false);
  assert.deepStrictEqual(calls, []);
});
