#!/usr/bin/env node
/**
 * The shipped Learning Path design in a real browser (`scripts/e2e_shipped_layout.mjs`,
 * `npm run test:e2e:shipped-layout`).
 *
 * The pure suite pins the model: a shipped document is honoured, a local document wins, and a local
 * copy of shipped art is stored as `shipped:<region>` instead of a second copy of its bytes. What
 * only the page can answer is whether that actually happens to the document an older build wrote:
 *
 *  1. A visitor with no local document sees the shipped design, and nothing is stored.
 *  2. A local override written before references existed carries every shipped byte and the admin's
 *     move. The page must apply it, then shrink it in storage to the same move plus references.
 *  3. That compact document must survive a reload and keep the local move.
 *  4. Reset, as another editor tab clears the document, must return the shipped design.
 *  5. The real editor's edit, Export and Reset all keep working.
 *  6. A failed or art-less shipped file keeps a reference-only document dormant; the recovery card
 *     discards it without exporting, while a returning picture resolves it and reopens the editor.
 *
 * The shipped design carries four 1600x1000 backgrounds, which is the case that used to fill the
 * browser's store. The route is fulfilled here rather than written into the repository: the file this
 * build actually ships is the empty template, and a test must not depend on a particular design.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright-core';
import { resolveChromiumExecutable, startDevServer } from './e2e_browser_workbench.mjs';
import { seedTourSeen } from './tour_seed.mjs';
import { DEV_LAYOUT_KEY, DEV_MODE_KEY, shippedArtRef } from '../app/src/learningPathDev.ts';

/** A large picture, the way a shipped design with several backgrounds carries them. */
function picture(fill) {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000">' +
    `<rect width="1600" height="1000" fill="${fill}"/>` +
    `<!--${'x'.repeat(900_000)}--></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

/** A version-1 document with one moved stop and, optionally, four large backgrounds. */
function layout({ x, y, curve = 0.5, art = true }) {
  return {
    version: 1,
    updatedAt: '2026-12-06T00:00:00.000Z',
    curve,
    nodes: { 'P.1': { x, y } },
    links: [],
    art: art
      ? {
          programming: { src: picture('#111111'), streetCentre: 0.49 },
          electronics: { src: picture('#222222'), streetCentre: 0.49 },
          cad: { src: picture('#333333'), streetCentre: 0.49 },
          robotics: { src: picture('#444444'), streetCentre: 0.49 },
        }
      : {},
  };
}

/** Where P.1 sits on the map, as a fraction of the map's width. */
async function place(page) {
  return page.evaluate(() => {
    const world = document.querySelector('[data-testid="lp-world"]')?.getBoundingClientRect();
    const node = document.querySelector('[data-testid="lp-lesson-P.1"]')?.getBoundingClientRect();
    if (!world || !node) {
      return {
        error: `world=${Boolean(world)} node=${Boolean(node)}`,
        text: document.body.innerText.slice(0, 160),
      };
    }
    return {
      x: (node.left + node.width / 2 - world.left) / world.width,
      y: (node.top + node.height / 2 - world.top) / world.width,
    };
  });
}

async function waitForPlace(page, want, label) {
  await page
    .waitForFunction(
      (target) => {
        const world = document.querySelector('[data-testid="lp-world"]')?.getBoundingClientRect();
        const node = document.querySelector('[data-testid="lp-lesson-P.1"]')?.getBoundingClientRect();
        if (!world || !node) return false;
        return Math.abs((node.left + node.width / 2 - world.left) / world.width - target) < 0.02;
      },
      want,
      { timeout: 20000 }
    )
    .catch(async () => {
      throw new Error(`${label} did not apply: ${JSON.stringify(await place(page))}`);
    });
}

async function serveShipped(page, shipped) {
  await page.route('**/learning-path/layout.json', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(shipped),
    });
  });
}

async function readStored(page) {
  return page.evaluate((key) => {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    try {
      return { raw, doc: JSON.parse(raw) };
    } catch {
      return { raw, doc: null };
    }
  }, DEV_LAYOUT_KEY);
}

async function waitForStored(page, predicate, label) {
  await page
    .waitForFunction(
      ({ key, source }) => {
        const raw = localStorage.getItem(key);
        if (!raw) return false;
        try {
          return Function('doc', `return (${source});`)(JSON.parse(raw));
        } catch {
          return false;
        }
      },
      { key: DEV_LAYOUT_KEY, source: predicate.toString() },
      { timeout: 20000 }
    )
    .catch(async () => {
      const stored = await readStored(page);
      throw new Error(`${label}: ${stored ? stored.raw.slice(0, 300) : 'nothing stored'}`);
    });
}

/**
 * Seed a context once, before its first document.
 *
 * `sessionStorage` survives a reload, so the returning-picture test really proves the page kept the
 * reference: if the page had cleared it on the empty-template load, this script cannot put it back.
 * The initial `about:blank` may have no storage; the harness page seeds on its own navigation.
 */
async function seedOnce(context, { doc, mode = false }) {
  await context.addInitScript(
    ({ key, modeKey, doc, mode }) => {
      // `about:blank` is an opaque origin: it can receive a session marker but cannot hold the
      // target page's storage. Only seed once a real page has loaded.
      if (location.protocol !== 'http:' && location.protocol !== 'https:') return;
      try {
        if (sessionStorage.getItem('lp-seeded') === '1') return;
        localStorage.setItem(key, JSON.stringify(doc));
        if (mode) localStorage.setItem(modeKey, '1');
        sessionStorage.setItem('lp-seeded', '1');
      } catch {
        // A browser that refuses storage will fail the assertion that needs it.
      }
    },
    { key: DEV_LAYOUT_KEY, modeKey: DEV_MODE_KEY, doc, mode }
  );
}

async function main() {
  // The workbench runner already owns one dev server and passes its URL in; standalone runs start
  // their own, as the package script documents.
  const externalBase = process.env.E2E_BASE_URL;
  const server = externalBase ? null : await startDevServer(process.cwd());
  const baseUrl = externalBase
    ? externalBase.endsWith('/')
      ? externalBase
      : `${externalBase}/`
    : server.baseUrl;
  const executablePath = resolveChromiumExecutable();
  const browser = await chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    headless: true,
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await seedTourSeen(context);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));

  try {
    // Warm the dev server's module graph before the timed read. In CI this suite shares one Vite
    // process with eleven other browser suites; the first page can spend longer than the app's
    // deliberate 8 s shipped-read bound compiling the workbench, so the read would abort and this
    // suite would see the generated city. The warm load is not asserted and carries no local
    // document; the real scenario starts on the reload below, when the graph is already compiled.
    await page.goto(`${baseUrl}?view=lessons`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('lp-world').waitFor({ timeout: 60000 });

    // The design this build ships: four large backgrounds and one moved stop. A deploy would put
    // this file beside the app; the test serves it through the page's own request.
    const shipped = layout({ x: 0.4, y: 0.3 });
    await serveShipped(page, shipped);

    // ---- 1. Shipped: a visitor with no local document sees the shipped design ----
    await page.goto(`${baseUrl}?view=lessons`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('lp-world').waitFor({ timeout: 30000 });
    await waitForPlace(page, 0.4, 'the shipped layout');
    const plateFiles = [
      'learning-path/track-python.jpg',
      'learning-path/track-circuits.jpg',
      'learning-path/track-robotics.jpg',
      'learning-path/track-math.jpg',
    ];
    const plateResponses = await page.evaluate(async (files) =>
      Promise.all(
        files.map(async (src) => ({ src, status: (await fetch(src, { cache: 'no-store' })).status }))
      ),
      plateFiles
    );
    for (const response of plateResponses) {
      assert.equal(response.status, 200, `${response.src} was not served`);
    }
    assert.equal(
      await page.evaluate((key) => localStorage.getItem(key), DEV_LAYOUT_KEY),
      null,
      'a visitor with no override must not store a copy of the shipped design'
    );

    // ---- 2. Local: an override written before references carries every byte ----
    // This is the document an older build saved: the whole shipped design plus the admin's move.
    const local = {
      ...layout({ x: 0.1, y: 0.1 }),
      art: {
        ...shipped.art,
        programming: { ...shipped.art.programming, streetCentre: 0.42 },
      },
    };
    assert.ok(JSON.stringify(local).length > 4_500_000, 'the fixture does not carry big pictures');
    await page.evaluate(
      ({ key, doc }) => localStorage.setItem(key, JSON.stringify(doc)),
      { key: DEV_LAYOUT_KEY, doc: local }
    );
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByTestId('lp-world').waitFor({ timeout: 30000 });
    await waitForPlace(page, 0.1, 'the local layout');

    // The page itself shrinks the old document: the shipped pictures become references, so the
    // next edit no longer has to find room for a second copy of every background.
    await waitForStored(
      page,
      (doc) => doc.art?.programming?.src?.startsWith('shipped:'),
      'the local document kept a full copy of the shipped pictures'
    );
    const stored = await readStored(page);
    assert.ok(
      stored.raw.length < 20_000,
      `the local document still carries ${stored.raw.length} chars`
    );
    assert.equal(stored.doc.art.programming.src, shippedArtRef('programming'));
    assert.equal(stored.doc.art.programming.streetCentre, 0.42);
    assert.deepEqual(stored.doc.nodes['P.1'], { x: 0.1, y: 0.1 });
    console.log(
      `  ok shipped → local: the shipped design applied, the local move won, and ${stored.raw.length} chars were stored`
    );

    // ---- 3. The compact document survives a reload without being rewritten ----
    await page.addInitScript((key) => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (name, value) {
        if (name === key) window.__layoutWrites = (window.__layoutWrites ?? 0) + 1;
        return original.call(this, name, value);
      };
    }, DEV_LAYOUT_KEY);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByTestId('lp-world').waitFor({ timeout: 30000 });
    await waitForPlace(page, 0.1, 'the compact local layout after reload');
    const again = await readStored(page);
    assert.deepEqual(again.doc, stored.doc);
    assert.equal(
      await page.evaluate(() => window.__layoutWrites ?? 0),
      0,
      'a document already using references was rewritten on load'
    );
    console.log('  ok shipped → local: the reference document resolves a reload without a write');

    // ---- 4. Reset: another editor tab clears the document and the shipped design returns ----
    await page.evaluate((key) => {
      localStorage.removeItem(key);
      window.dispatchEvent(new StorageEvent('storage', { key, newValue: null, url: location.href }));
    }, DEV_LAYOUT_KEY);
    await waitForPlace(page, 0.4, 'reset to the shipped layout');
    assert.equal(
      await page.evaluate((key) => localStorage.getItem(key), DEV_LAYOUT_KEY),
      null,
      'reset must leave no local document behind'
    );
    assert.deepEqual(errors, [], `the shipped layout page threw: ${errors.join(' | ')}`);
    console.log(
      '  ok shipped → local → reset: reset returns the shipped design and leaves no document'
    );

    // ---- 5. The real editor: a real edit, Export, and the Reset all control ----
    // The editor is admin-only. This harness mounts the real page with its real `admin` prop and
    // developer mode seeded, so the test drives the actual controls without a staging account.
    const editor = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const editorErrors = [];
    try {
      await seedOnce(editor, { doc: local, mode: true });
      const editorPage = await editor.newPage();
      editorPage.on('pageerror', (error) => editorErrors.push(error.message));
      await serveShipped(editorPage, shipped);
      await editorPage.goto(`${baseUrl}test/learning-path-page.html`, {
        waitUntil: 'domcontentloaded',
      });
      // Four near-quota pictures are decoded and compacted on this load; give the first paint room
      // on a busy CI machine rather than measuring the deadline from a cold render.
      await editorPage.waitForTimeout(1500);
      await editorPage.getByTestId('lp-dev-panel').waitFor({ timeout: 60000 });
      await waitForPlace(editorPage, 0.1, 'the editor harness local layout');
      await waitForStored(
        editorPage,
        (doc) => doc.art?.programming?.src?.startsWith('shipped:'),
        'the editor did not migrate the full copy'
      );

      // A real edit: the curvature slider commits an onChange, the page writes and compacts it.
      await editorPage.getByTestId('lp-dev-curve').evaluate((element, value) => {
        const input = element;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        setter?.call(input, String(value));
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        input.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
      }, 0.3);
      await editorPage.waitForFunction(
        (key) => {
          try {
            return JSON.parse(localStorage.getItem(key)).curve === 0.3;
          } catch {
            return false;
          }
        },
        DEV_LAYOUT_KEY,
        { timeout: 20000 }
      );
      const edited = await readStored(editorPage);
      assert.ok(edited.raw.length < 20_000, `the edit stored ${edited.raw.length} chars`);
      assert.equal(edited.doc.art.programming.src, shippedArtRef('programming'));
      assert.deepEqual(edited.doc.nodes['P.1'], { x: 0.1, y: 0.1 });
      console.log(
        `  ok editor: a real curvature edit stored ${edited.raw.length} chars with references`
      );

      // Export must carry the bytes, not the internal references.
      const [download] = await Promise.all([
        editorPage.waitForEvent('download'),
        editorPage.getByTestId('lp-dev-export').click(),
      ]);
      const downloadPath = await download.path();
      assert.ok(downloadPath, 'the export produced no file');
      const exported = JSON.parse(fs.readFileSync(downloadPath, 'utf8'));
      assert.equal(exported.curve, 0.3);
      assert.deepEqual(exported.nodes['P.1'], { x: 0.1, y: 0.1 });
      assert.ok(
        exported.art.programming.src.startsWith('data:image/'),
        'Export wrote a reference instead of the bytes'
      );
      assert.ok(
        !JSON.stringify(exported).includes('shipped:'),
        'the exported file is not self-contained'
      );
      console.log('  ok editor: Export produced a self-contained layout.json with the edit');

      // Reset all, twice: the first press arms the confirmation, the second clears the document.
      const reset = editorPage.getByTestId('lp-dev-reset-all');
      await reset.click();
      await reset.click();
      await editorPage.waitForFunction(
        (key) => localStorage.getItem(key) === null,
        DEV_LAYOUT_KEY,
        { timeout: 20000 }
      );
      await waitForPlace(editorPage, 0.4, 'the editor Reset all');
      await editorPage.locator('.lp-dev-notice').waitFor({ timeout: 5000 });
      assert.match(await editorPage.locator('.lp-dev-notice').innerText(), /shipped design/i);
      assert.deepEqual(editorErrors, [], `the editor page threw: ${editorErrors.join(' | ')}`);
      console.log('  ok editor: Reset all returned the shipped design and cleared the document');
    } finally {
      await editor.close();
    }

    // A local document whose only art is a reference to the shipped picture.
    const refsOnly = {
      version: 1,
      updatedAt: '2026-12-06T00:00:00.000Z',
      curve: 0.5,
      nodes: { 'P.1': { x: 0.1, y: 0.1 } },
      links: [],
      art: { programming: { src: shippedArtRef('programming'), streetCentre: 0.49 } },
    };

    // ---- 6. A failed shipped fetch must not erase a reference-only override ----
    const failed = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const failedErrors = [];
    try {
      await seedOnce(failed, { doc: refsOnly, mode: true });
      const failedPage = await failed.newPage();
      failedPage.on('pageerror', (error) => failedErrors.push(error.message));
      await failedPage.route('**/learning-path/layout.json', (route) =>
        route.fulfill({ status: 404, contentType: 'text/plain', body: 'no shipped design' })
      );
      await failedPage.goto(`${baseUrl}test/learning-path-page.html`, {
        waitUntil: 'domcontentloaded',
      });
      await failedPage.getByTestId('lp-world').waitFor({ timeout: 30000 });
      await waitForPlace(failedPage, 0.1, 'the local geometry with no shipped file');
      await failedPage.waitForTimeout(1000);
      const kept = await readStored(failedPage);
      assert.ok(kept, 'a failed shipped fetch cleared the local document');
      assert.equal(kept.doc.art.programming.src, shippedArtRef('programming'));
      assert.equal(
        await failedPage.getByTestId('lp-dev-panel').count(),
        0,
        'the editor offered an export whose pictures the failed fetch could not fill'
      );
      assert.equal(
        await failedPage.getByTestId('lp-dev-recovery').isVisible(),
        true,
        'the failed fetch left no visible way to discard the dormant document'
      );
      const failedDiscard = failedPage.getByTestId('lp-dev-recovery-discard');
      const failedDownloads = [];
      failedPage.on('download', (download) => failedDownloads.push(download.suggestedFilename()));
      await failedDiscard.click();
      await failedDiscard.click();
      await failedPage.waitForFunction(
        (key) => localStorage.getItem(key) === null,
        DEV_LAYOUT_KEY,
        { timeout: 20000 }
      );
      await failedPage.getByTestId('lp-dev-panel').waitFor({ timeout: 60000 });
      assert.deepEqual(failedDownloads, [], 'discarding the failed-fetch document downloaded a file');
      assert.equal(
        await failedPage.getByTestId('lp-dev-open').count(),
        0,
        'Developer mode was offered although the document could not be edited safely'
      );
      assert.deepEqual(failedErrors, [], `the failed-fetch page threw: ${failedErrors.join(' | ')}`);
      console.log(
        '  ok failed fetch: the reference document survived and the lossy editor stayed closed'
      );
    } finally {
      await failed.close();
    }

    // ---- 7. The repository's real empty template must also keep the dormant reference ----
    const emptyTemplate = JSON.parse(
      fs.readFileSync(new URL('../app/public/learning-path/layout.json', import.meta.url), 'utf8')
    );
    const emptyShipped = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const emptyErrors = [];
    let downloads = 0;
    try {
      await seedOnce(emptyShipped, { doc: refsOnly });
      const emptyPage = await emptyShipped.newPage();
      emptyPage.on('pageerror', (error) => emptyErrors.push(error.message));
      emptyPage.on('download', () => {
        downloads += 1;
      });
      await emptyPage.route('**/learning-path/layout.json', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(emptyTemplate),
        })
      );
      await emptyPage.goto(`${baseUrl}test/learning-path-page.html`, {
        waitUntil: 'domcontentloaded',
      });
      await emptyPage.getByTestId('lp-world').waitFor({ timeout: 30000 });
      await waitForPlace(emptyPage, 0.1, 'the local geometry with the empty template');
      await emptyPage.waitForTimeout(1000);
      const kept = await readStored(emptyPage);
      assert.ok(kept, 'the empty shipped template cleared the local document');
      assert.equal(kept.doc.art.programming.src, shippedArtRef('programming'));
      assert.equal(
        await emptyPage.getByTestId('lp-dev-panel').count(),
        0,
        'the editor offered an export the empty template could not fill'
      );
      assert.equal(
        await emptyPage.getByTestId('lp-dev-open').count(),
        0,
        'Developer mode was offered although the document could not be edited safely'
      );
      assert.equal(
        await emptyPage.getByTestId('lp-dev-recovery').isVisible(),
        true,
        'the empty template left no visible way to discard the dormant document'
      );

      // First click only arms the discard: the document, and its picture reference, stay put.
      const discard = emptyPage.getByTestId('lp-dev-recovery-discard');
      await discard.click();
      await emptyPage.waitForTimeout(250);
      assert.equal(await discard.getAttribute('data-confirm'), 'true');
      const armed = await readStored(emptyPage);
      assert.ok(armed, 'the first discard click erased the local document');
      assert.equal(armed.doc.art.programming.src, shippedArtRef('programming'));
      assert.equal(downloads, 0, 'arming the discard downloaded a file');

      // Second click discards without an export and gives Developer mode back.
      await discard.click();
      await emptyPage.waitForFunction(
        (key) => localStorage.getItem(key) === null,
        DEV_LAYOUT_KEY,
        { timeout: 20000 }
      );
      assert.equal(await emptyPage.getByTestId('lp-dev-recovery').count(), 0);
      const open = emptyPage.getByTestId('lp-dev-open');
      assert.equal(await open.count(), 1, 'Developer mode did not return after the discard');
      assert.equal(await open.isDisabled(), false);
      assert.equal(downloads, 0, 'discarding the local design downloaded a file');

      // The discard is persisted: the seed script is session-guarded, so this reload cannot put the
      // document back. A stale recovery card or a returning reference would fail here.
      await emptyPage.reload({ waitUntil: 'domcontentloaded' });
      await emptyPage.getByTestId('lp-world').waitFor({ timeout: 30000 });
      await emptyPage.waitForTimeout(800);
      assert.equal(await readStored(emptyPage), null, 'the discarded document came back on reload');
      assert.equal(await emptyPage.getByTestId('lp-dev-recovery').count(), 0);
      assert.equal(await emptyPage.getByTestId('lp-dev-open').count(), 1);
      assert.deepEqual(emptyErrors, [], `the empty-template page threw: ${emptyErrors.join(' | ')}`);
      console.log(
        '  ok empty template: two-step discard cleared the dormant document without an export'
      );
    } finally {
      await emptyShipped.close();
    }

    // ---- 8. Remembered developer mode must not hide the recovery control ----
    const remembered = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const rememberedErrors = [];
    let rememberedDownloads = 0;
    try {
      await seedOnce(remembered, { doc: refsOnly, mode: true });
      const rememberedPage = await remembered.newPage();
      rememberedPage.on('pageerror', (error) => rememberedErrors.push(error.message));
      rememberedPage.on('download', () => {
        rememberedDownloads += 1;
      });
      // Developer mode off the map is the mobile layout; the fixed header is hidden, but the
      // recovery notice is portalled to the body and must stay visible and clickable.
      await rememberedPage.route('**/learning-path/layout.json', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(emptyTemplate),
        })
      );
      await rememberedPage.goto(`${baseUrl}test/learning-path-page.html`, {
        waitUntil: 'domcontentloaded',
      });
      await rememberedPage.getByTestId('lp-world').waitFor({ timeout: 30000 });
      await rememberedPage.waitForTimeout(1000);
      const recovery = rememberedPage.getByTestId('lp-dev-recovery');
      assert.equal(await recovery.isVisible(), true, 'remembered developer mode hid the recovery');
      await rememberedPage.getByTestId('lp-dev-recovery-discard').click();
      await rememberedPage.getByTestId('lp-dev-recovery-discard').click();
      await rememberedPage.waitForFunction(
        (key) => localStorage.getItem(key) === null,
        DEV_LAYOUT_KEY,
        { timeout: 20000 }
      );
      await rememberedPage.getByTestId('lp-dev-panel').waitFor({ timeout: 60000 });
      assert.equal(rememberedDownloads, 0);
      assert.deepEqual(rememberedErrors, [], `the remembered-mode page threw: ${rememberedErrors.join(' | ')}`);
      console.log('  ok remembered developer mode: the recovery card stayed visible and discarded');
    } finally {
      await remembered.close();
    }

    // ---- 9. A narrow desktop must keep the recovery card outside the progress plate ----
    const narrow = await browser.newContext({ viewport: { width: 800, height: 900 } });
    let narrowDownloads = 0;
    try {
      await seedOnce(narrow, { doc: refsOnly });
      const narrowPage = await narrow.newPage();
      narrowPage.on('download', () => {
        narrowDownloads += 1;
      });
      await narrowPage.route('**/learning-path/layout.json', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(emptyTemplate),
        })
      );
      await narrowPage.goto(`${baseUrl}test/learning-path-page.html`, {
        waitUntil: 'domcontentloaded',
      });
      await narrowPage.getByTestId('lp-world').waitFor({ timeout: 30000 });
      await narrowPage.waitForTimeout(1000);
      const recovery = narrowPage.getByTestId('lp-dev-recovery');
      assert.equal(await recovery.isVisible(), true, 'the narrow desktop hid the recovery');
      assert.equal(
        await narrowPage.getByTestId('lp-dev-recovery-discard').isVisible(),
        true,
        'the progress plate covered the recovery control at 800 px'
      );
      await narrowPage.getByTestId('lp-dev-recovery-discard').click();
      await narrowPage.waitForTimeout(250);
      assert.equal(narrowDownloads, 0);
      console.log('  ok narrow desktop: the recovery card stayed visible above the progress plate');
    } finally {
      await narrow.close();
    }

    // ---- 10. Non-admin and phone visitors can still discard a dormant local document ----
    const guest = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    let guestDownloads = 0;
    try {
      await seedOnce(guest, { doc: refsOnly });
      const guestPage = await guest.newPage();
      guestPage.on('download', () => {
        guestDownloads += 1;
      });
      await guestPage.route('**/learning-path/layout.json', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(emptyTemplate),
        })
      );
      await guestPage.goto(`${baseUrl}test/learning-path-page.html?admin=0`, {
        waitUntil: 'domcontentloaded',
      });
      await guestPage.getByTestId('lp-world').waitFor({ timeout: 30000 });
      await guestPage.waitForTimeout(1000);
      assert.equal(
        await guestPage.getByTestId('lp-dev-recovery').isVisible(),
        true,
        'a non-admin with a dormant document had no recovery control'
      );
      await guestPage.getByTestId('lp-dev-recovery-discard').click();
      await guestPage.getByTestId('lp-dev-recovery-discard').click();
      await guestPage.waitForFunction(
        (key) => localStorage.getItem(key) === null,
        DEV_LAYOUT_KEY,
        { timeout: 20000 }
      );
      assert.equal(await guestPage.getByTestId('lp-dev-recovery').count(), 0);
      assert.equal(await guestPage.getByTestId('lp-dev-open').count(), 0);
      assert.equal(guestDownloads, 0);
      console.log('  ok non-admin: the dormant document could be discarded without the editor');
    } finally {
      await guest.close();
    }

    const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
    try {
      await seedOnce(phone, { doc: refsOnly });
      const phonePage = await phone.newPage();
      await phonePage.route('**/learning-path/layout.json', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(emptyTemplate),
        })
      );
      await phonePage.goto(`${baseUrl}test/learning-path-page.html?admin=0`, {
        waitUntil: 'domcontentloaded',
      });
      await phonePage.getByTestId('lp-world').waitFor({ timeout: 30000 });
      await phonePage.waitForTimeout(1000);
      assert.equal(
        await phonePage.getByTestId('lp-dev-recovery').isVisible(),
        true,
        'a phone with a dormant document had no recovery control'
      );
      await phonePage.getByTestId('lp-dev-recovery-discard').click();
      await phonePage.getByTestId('lp-dev-recovery-discard').click();
      await phonePage.waitForFunction(
        (key) => localStorage.getItem(key) === null,
        DEV_LAYOUT_KEY,
        { timeout: 20000 }
      );
      assert.equal(await phonePage.getByTestId('lp-dev-recovery').count(), 0);
      console.log('  ok phone: the dormant document could be discarded');
    } finally {
      await phone.close();
    }

    // ---- 11. A storage event must not expose the editor before the shipped fetch settles ----
    const delayed = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      await seedOnce(delayed, { doc: refsOnly });
      const delayedPage = await delayed.newPage();
      let releaseLayout;
      const layoutGate = new Promise((resolve) => {
        releaseLayout = resolve;
      });
      await delayedPage.route('**/learning-path/layout.json', async (route) => {
        await layoutGate;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(emptyTemplate),
        });
      });
      await delayedPage.goto(`${baseUrl}test/learning-path-page.html`, {
        waitUntil: 'domcontentloaded',
      });
      // Wait for the page component, not the finished city: this test must deliver the storage
      // event while the eight-second read is still pending, even on a slow runner.
      await delayedPage.locator('.lp-root').waitFor({ timeout: 30000 });
      await delayedPage.waitForTimeout(250);
      await delayedPage.evaluate((key) => {
        localStorage.removeItem(key);
        window.dispatchEvent(new StorageEvent('storage', { key, newValue: null, url: location.href }));
      }, DEV_LAYOUT_KEY);
      await delayedPage.waitForTimeout(300);
      assert.equal(
        await delayedPage.getByTestId('lp-dev-open').count(),
        0,
        'a storage event exposed the editor before the shipped fetch settled'
      );
      releaseLayout();
      await delayedPage.getByTestId('lp-world').waitFor({ timeout: 30000 });
      await delayedPage.getByTestId('lp-dev-open').waitFor({ timeout: 10000 });
      assert.equal(await delayedPage.evaluate((key) => localStorage.getItem(key), DEV_LAYOUT_KEY), null);
      console.log('  ok delayed fetch: a storage event waited for the shipped read');
    } finally {
      await delayed.close();
    }

    // ---- 12. A refused storage clear keeps the dormant document and says so ----
    const blocked = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      await seedOnce(blocked, { doc: refsOnly });
      await blocked.addInitScript((key) => {
        const original = Storage.prototype.removeItem;
        Storage.prototype.removeItem = function (name) {
          if (name === key) throw new Error('storage blocked');
          return original.call(this, name);
        };
      }, DEV_LAYOUT_KEY);
      const blockedPage = await blocked.newPage();
      await blockedPage.route('**/learning-path/layout.json', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(emptyTemplate),
        })
      );
      await blockedPage.goto(`${baseUrl}test/learning-path-page.html`, {
        waitUntil: 'domcontentloaded',
      });
      await blockedPage.getByTestId('lp-world').waitFor({ timeout: 30000 });
      await blockedPage.waitForTimeout(1000);
      await blockedPage.getByTestId('lp-dev-recovery-discard').click();
      await blockedPage.getByTestId('lp-dev-recovery-discard').click();
      await blockedPage.getByTestId('lp-dev-recovery-error').waitFor({ timeout: 5000 });
      const kept = await readStored(blockedPage);
      assert.ok(kept, 'a refused discard still erased the local document');
      assert.equal(kept.doc.art.programming.src, shippedArtRef('programming'));
      assert.equal(await blockedPage.getByTestId('lp-dev-recovery').isVisible(), true);
      assert.equal(await blockedPage.getByTestId('lp-dev-panel').count(), 0);
      console.log('  ok blocked storage: the refused discard kept the document and showed the error');
    } finally {
      await blocked.close();
    }

    // ---- 13. A shipped request that never settles still gets a recovery control ----
    const never = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    let neverDownloads = 0;
    try {
      await seedOnce(never, { doc: refsOnly });
      const neverPage = await never.newPage();
      neverPage.on('download', () => {
        neverDownloads += 1;
      });
      // The page reads the file with an eight-second abort. This route never answers, so only that
      // timeout can settle the read and reveal the recovery control.
      await neverPage.route('**/learning-path/layout.json', async () => {
        await new Promise(() => {});
      });
      await neverPage.goto(`${baseUrl}test/learning-path-page.html`, {
        waitUntil: 'domcontentloaded',
      });
      await neverPage.getByTestId('lp-world').waitFor({ timeout: 30000 });
      await neverPage.getByTestId('lp-dev-recovery').waitFor({ timeout: 15000 });
      assert.equal(await neverPage.getByTestId('lp-dev-recovery').isVisible(), true);
      const kept = await readStored(neverPage);
      assert.equal(kept.doc.art.programming.src, shippedArtRef('programming'));
      await neverPage.getByTestId('lp-dev-recovery-discard').click();
      await neverPage.getByTestId('lp-dev-recovery-discard').click();
      await neverPage.waitForFunction(
        (key) => localStorage.getItem(key) === null,
        DEV_LAYOUT_KEY,
        { timeout: 20000 }
      );
      assert.equal(await neverPage.getByTestId('lp-dev-recovery').count(), 0);
      assert.equal(neverDownloads, 0);
      console.log('  ok pending shipped read: timeout still offered a safe discard');
    } finally {
      await never.close();
    }

    // ---- 14. A failed shipped read can be retried without discarding the local document ----
    const retry = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      await seedOnce(retry, { doc: refsOnly, mode: true });
      const retryPage = await retry.newPage();
      let calls = 0;
      await retryPage.route('**/learning-path/layout.json', (route) => {
        calls += 1;
        if (calls === 1) {
          return route.fulfill({ status: 404, contentType: 'text/plain', body: 'no design yet' });
        }
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(shipped),
        });
      });
      await retryPage.goto(`${baseUrl}test/learning-path-page.html`, {
        waitUntil: 'domcontentloaded',
      });
      await retryPage.getByTestId('lp-world').waitFor({ timeout: 30000 });
      await retryPage.getByTestId('lp-dev-recovery').waitFor({ timeout: 5000 });
      const before = await readStored(retryPage);
      assert.equal(before.doc.art.programming.src, shippedArtRef('programming'));
      await retryPage.getByTestId('lp-dev-recovery-retry').click();
      await retryPage.getByTestId('lp-dev-panel').waitFor({ timeout: 30000 });
      assert.equal(await retryPage.getByTestId('lp-dev-recovery').count(), 0);
      await waitForPlace(retryPage, 0.1, 'the retried shipped layout');
      const after = await readStored(retryPage);
      assert.equal(after.doc.art.programming.src, shippedArtRef('programming'));
      console.log('  ok retry: one failed read could be tried again without losing the document');
    } finally {
      await retry.close();
    }

    // ---- 15. Reset all must not pretend storage was cleared when it was refused ----
    const resetBlocked = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      await seedOnce(resetBlocked, { doc: refsOnly, mode: true });
      await resetBlocked.addInitScript((key) => {
        const original = Storage.prototype.removeItem;
        Storage.prototype.removeItem = function (name) {
          if (name === key) throw new Error('storage blocked');
          return original.call(this, name);
        };
      }, DEV_LAYOUT_KEY);
      const resetPage = await resetBlocked.newPage();
      await serveShipped(resetPage, shipped);
      await resetPage.goto(`${baseUrl}test/learning-path-page.html`, {
        waitUntil: 'domcontentloaded',
      });
      await resetPage.getByTestId('lp-dev-panel').waitFor({ timeout: 60000 });
      await waitForPlace(resetPage, 0.1, 'the blocked-reset local layout');
      const reset = resetPage.getByTestId('lp-dev-reset-all');
      await reset.click();
      await reset.click();
      await resetPage.locator('.lp-dev-error').waitFor({ timeout: 5000 });
      const kept = await readStored(resetPage);
      assert.ok(kept, 'a refused Reset all erased the local document');
      assert.equal(kept.doc.art.programming.src, shippedArtRef('programming'));
      await waitForPlace(resetPage, 0.1, 'the refused Reset all left the local layout');
      assert.equal(await resetPage.getByTestId('lp-dev-panel').isVisible(), true);
      console.log('  ok blocked reset: storage refusal kept the map and showed the error');
    } finally {
      await resetBlocked.close();
    }

    // ---- 16. An imported layout cannot strip a reference this build does not ship ----
    const imported = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      await seedOnce(imported, { doc: refsOnly, mode: true });
      const importedPage = await imported.newPage();
      const partialShipped = layout({ x: 0.4, y: 0.3 });
      delete partialShipped.art.robotics;
      await serveShipped(importedPage, partialShipped);
      await importedPage.goto(`${baseUrl}test/learning-path-page.html`, {
        waitUntil: 'domcontentloaded',
      });
      await importedPage.getByTestId('lp-dev-panel').waitFor({ timeout: 60000 });
      await waitForPlace(importedPage, 0.1, 'the import local layout');
      const importedDoc = {
        ...refsOnly,
        updatedAt: '2026-12-07T00:00:00.000Z',
        nodes: { 'P.1': { x: 0.2, y: 0.2 } },
        art: {
          ...refsOnly.art,
          robotics: { src: shippedArtRef('robotics'), streetCentre: 0.49 },
        },
      };
      await importedPage.getByTestId('lp-dev-import-file').setInputFiles({
        name: 'layout.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(importedDoc)),
      });
      await importedPage.getByTestId('lp-dev-recovery').waitFor({ timeout: 10000 });
      assert.equal(await importedPage.getByTestId('lp-dev-panel').count(), 0);
      const kept = await readStored(importedPage);
      assert.equal(kept.doc.art.robotics.src, shippedArtRef('robotics'));
      assert.deepEqual(kept.doc.nodes['P.1'], { x: 0.2, y: 0.2 });
      console.log('  ok import: a missing shipped picture stayed dormant instead of being stripped');
    } finally {
      await imported.close();
    }

    // ---- 17. A refused import write is visible on the recovery card ----
    const blockedImport = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      await seedOnce(blockedImport, { doc: refsOnly, mode: true });
      const blockedImportPage = await blockedImport.newPage();
      const partialShipped = layout({ x: 0.4, y: 0.3 });
      delete partialShipped.art.robotics;
      await serveShipped(blockedImportPage, partialShipped);
      await blockedImportPage.goto(`${baseUrl}test/learning-path-page.html`, {
        waitUntil: 'domcontentloaded',
      });
      await blockedImportPage.getByTestId('lp-dev-panel').waitFor({ timeout: 60000 });
      await waitForPlace(blockedImportPage, 0.1, 'the blocked-import local layout');
      await blockedImportPage.evaluate((key) => {
        const original = Storage.prototype.setItem;
        Storage.prototype.setItem = function (name, value) {
          if (name === key) throw new Error('storage blocked');
          return original.call(this, name, value);
        };
      }, DEV_LAYOUT_KEY);
      const importedDoc = {
        ...refsOnly,
        updatedAt: '2026-12-07T00:00:00.000Z',
        nodes: { 'P.1': { x: 0.2, y: 0.2 } },
        art: {
          ...refsOnly.art,
          robotics: { src: shippedArtRef('robotics'), streetCentre: 0.49 },
        },
      };
      await blockedImportPage.getByTestId('lp-dev-import-file').setInputFiles({
        name: 'layout.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(importedDoc)),
      });
      await blockedImportPage.getByTestId('lp-dev-recovery').waitFor({ timeout: 10000 });
      await blockedImportPage.getByTestId('lp-dev-recovery-error').waitFor({ timeout: 5000 });
      const kept = await readStored(blockedImportPage);
      assert.equal(kept.doc.art.robotics, undefined, 'a refused import reached storage');
      assert.equal(kept.doc.art.programming.src, shippedArtRef('programming'));
      console.log('  ok blocked import: the refused write was shown on the recovery card');
    } finally {
      await blockedImport.close();
    }

    // ---- 18. Leaving the dormant document alone must resolve when the picture returns ----
    const returning = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const returningErrors = [];
    try {
      await seedOnce(returning, { doc: refsOnly });
      const returnPage = await returning.newPage();
      returnPage.on('pageerror', (error) => returningErrors.push(error.message));
      await returnPage.route('**/learning-path/layout.json', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(emptyTemplate),
        })
      );
      await returnPage.goto(`${baseUrl}test/learning-path-page.html`, {
        waitUntil: 'domcontentloaded',
      });
      await returnPage.getByTestId('lp-world').waitFor({ timeout: 30000 });
      await returnPage.waitForTimeout(1000);
      assert.equal(await returnPage.getByTestId('lp-dev-recovery').isVisible(), true);

      // The next load ships the picture again. Nothing touched storage, so the reference resolves.
      await returnPage.unroute('**/learning-path/layout.json');
      await serveShipped(returnPage, shipped);
      await returnPage.reload({ waitUntil: 'domcontentloaded' });
      await returnPage.getByTestId('lp-world').waitFor({ timeout: 30000 });
      await returnPage.waitForTimeout(1000);
      const resolved = await readStored(returnPage);
      assert.ok(resolved, 'the dormant document disappeared while waiting for its picture');
      assert.equal(resolved.doc.art.programming.src, shippedArtRef('programming'));
      assert.equal(
        await returnPage.getByTestId('lp-dev-recovery').count(),
        0,
        'the recovery banner stayed after the picture resolved'
      );
      const open = returnPage.getByTestId('lp-dev-open');
      assert.equal(await open.count(), 1, 'the editor did not return with the picture');
      assert.equal(await open.isDisabled(), false);
      await open.click();
      await returnPage.getByTestId('lp-dev-panel').waitFor({ timeout: 30000 });
      assert.deepEqual(returningErrors, [], `the returning-picture page threw: ${returningErrors.join(' | ')}`);
      console.log(
        '  ok returning picture: the untouched reference resolved and the editor came back'
      );
    } finally {
      await returning.close();
    }

    console.log(
      '[PASS] Shipped layout: shipped → local → reset, with four large backgrounds stored by reference; the real editor edits, exports and resets; failed or empty shipped files keep the raw document'
    );
  } finally {
    await context.close();
    await browser.close();
    await server?.viteServer.close();
  }
}

main().catch((error) => {
  console.error('[FAIL] the shipped layout check failed:', error.message);
  process.exit(1);
});
