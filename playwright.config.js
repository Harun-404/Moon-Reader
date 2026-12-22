// Config for the Electron end-to-end smoke test (tests/e2e). Kept separate
// from `npm test` (node:test, tests/*.test.mjs) because this launches a real
// Electron + Chromium process and is much slower; see tests/e2e/README.md.
'use strict';

/** @type {import('@playwright/test').PlaywrightTestConfig} */
module.exports = {
  testDir: 'tests/e2e',
  testMatch: '**/*.e2e.mjs',
  timeout: 60000,
  retries: 0,
  workers: 1,
  reporter: 'list',
};
