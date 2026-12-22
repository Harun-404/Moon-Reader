// End-to-end smoke test (item B11): launches the real Electron app, opens a PDF,
// draws an annotation with real pointer events, saves it with the real Ctrl+S
// path, closes the app, and verifies the mark actually persisted to disk by
// decoding the saved file with the same www/pdf-incremental.mjs parser the unit
// tests use.
//
// Run with: npm run test:e2e
// (separate from `npm test`, which only runs the fast node:test unit suite —
// this one launches a real Electron + Chromium process and is much slower.)
//
// In a headless/CI Linux box with no X server, run it under Xvfb, e.g.:
//   xvfb-run -a npm run test:e2e

import { test, expect, _electron as electron } from '@playwright/test';
import { createRequire } from 'node:module';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import url from 'node:url';

const require = createRequire(import.meta.url);
const PDFLib = require('../../www/lib/pdf-lib.min.js');

const here = path.dirname(url.fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');

test.describe('Moon Reader smoke test', () => {
  test('open a PDF, draw a mark, save, and see it persist on disk', async () => {
    test.setTimeout(60000);

    // Isolated HOME/config dir, so this never touches a real ~/.config/PDFViewer
    // or collides with another run.
    const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'moonreader-e2e-home-'));
    const tmpDocs = await fs.mkdtemp(path.join(os.tmpdir(), 'moonreader-e2e-doc-'));
    const pdfPath = path.join(tmpDocs, 'smoke-test.pdf');

    // A minimal, real one-page PDF to open (pdf-lib, same tool the existing
    // unit tests already use to build fixtures).
    const doc = await PDFLib.PDFDocument.create();
    const page = doc.addPage([400, 600]);
    page.drawText('Moon Reader smoke test fixture', { x: 40, y: 500, size: 16 });
    await fs.writeFile(pdfPath, await doc.save());

    // --no-sandbox is only needed on Linux, where the test runs as root (no
    // setuid chrome-sandbox helper available) or under Xvfb with no real
    // desktop session; it isn't needed, so isn't passed, on Windows/macOS CI.
    const sandboxArgs = process.platform === 'linux' ? ['--no-sandbox'] : [];

    const electronApp = await electron.launch({
      args: [...sandboxArgs, path.join(repoRoot, 'main.js'), pdfPath],
      cwd: repoRoot,
      env: {
        ...process.env,
        HOME: tmpHome,
        XDG_CONFIG_HOME: path.join(tmpHome, '.config'),
      },
    });

    try {
      const win = await electronApp.firstWindow();
      await win.waitForLoadState('domcontentloaded');

      // The page is up and has finished load()ing this PDF once the status
      // text leaves its initial "No file" state and settles on the autosave
      // line load() sets at the very end of opening a document.
      const status = win.locator('#stext');
      await expect(status).toHaveText(/Autosave (on|off)/, { timeout: 20000 });

      // On a fresh profile (as this isolated HOME always is) the app shows a
      // first-run "set Moon Reader as your default PDF app" guide card. Its
      // card accepts pointer events and sits on top of the page, so dismiss
      // it first, the way a real first-time user would.
      const dismissGuide = win.locator('#dismissDefaultGuide');
      if (await dismissGuide.isVisible().catch(() => false)) await dismissGuide.click();

      // The ink overlay canvas for page 1 exists as soon as load() builds the
      // page list (see www/index.html's `pages = sizes.map(...)`), so it is
      // already there by the time the status line above has updated.
      const ink = win.locator('.page[data-i="0"] .ink');
      await expect(ink).toBeAttached();

      // Freehand-highlighter tool (Ctrl+2 / "mk"): draws anywhere, over text or
      // not, so the stroke doesn't depend on hitting real text-layer spans.
      await win.keyboard.press('Control+2');

      const box = await ink.boundingBox();
      if (!box) throw new Error('ink canvas for page 1 has no layout box');
      await win.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.2);
      await win.mouse.down();
      await win.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.2, { steps: 8 });
      await win.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.3, { steps: 4 });
      await win.mouse.up();

      // The mark should have made the document dirty.
      await expect(status).toHaveText(/Unsaved/, { timeout: 5000 });

      await win.keyboard.press('Control+s');
      await expect(status).toHaveText(/^Saved/, { timeout: 20000 });
    } finally {
      await electronApp.close();
    }

    // Verify at the file level, independent of the page's in-memory state:
    // decode the PDF Moon Reader actually wrote and confirm a mark was stored
    // for page 0.
    const saved = await fs.readFile(pdfPath);
    const { unpackPdfForReader } = await import('../../www/pdf-incremental.mjs');
    const unpacked = await unpackPdfForReader(saved, false, PDFLib);
    expect(unpacked.packed).toBe(true);
    const page0Items = unpacked.items && unpacked.items['0'];
    expect(Array.isArray(page0Items) && page0Items.length > 0).toBe(true);
    expect(page0Items.some((it) => it.t === 'hl')).toBe(true);

    await fs.rm(tmpHome, { recursive: true, force: true });
    await fs.rm(tmpDocs, { recursive: true, force: true });
  });
});
