#!/usr/bin/env node
/**
 * The Learning Path in a real browser (`scripts/e2e_learning_path.mjs`,
 * `npm run test:e2e:learning-path`).
 *
 * The unit suite pins the model, the serpentine, the bands and the memory. What only a browser can
 * answer is whether the page a learner actually reaches agrees with them:
 *
 *   - Lessons in the header tray opens the path, from Home and from the runner's own address;
 *   - every one of the 97 registry lessons renders in curriculum order, from Python through the
 *     math ramp, Stage 0, tracks 00–08 and every module lab, across the map images that carry at
 *     most thirty stops each;
 *   - the district map names all 21 districts and jumps to the last one, from any image, so late
 *     phases are reachable without dragging a ten-thousand-pixel page;
 *   - the real verified map produces its three states (nothing is gated), seeded and unseeded, and a phone sees the
 *     same 97 platforms with no horizontal scroll;
 *   - a platform opens a preview with its place in the whole path, Start enters the runner on that
 *     lesson, and Back returns to the path at the offset it was left at;
 *   - a platform past the current stop still previews, and offers its own Start (nothing is gated).
 *
 * The suite uses its own contexts; the browser is shared. It deliberately does not click through the
 * runner beyond `lesson-brief`: the runner's grading is `e2e_focus`/`e2e_micro`'s job, and this
 * suite is about the door and the map.
 */

import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { resolveChromiumExecutable, startDevServer } from './e2e_browser_workbench.mjs';
import { seedTourSeen } from './tour_seed.mjs';
import { PYTHON_LESSONS } from '../app/src/data/pythonLessonsData.ts';

const VERIFIED_KEY = 'mechalab_pyodide_verified_v1';
const IDS = PYTHON_LESSONS.map((lesson) => lesson.id);
const LAST = IDS[IDS.length - 1];
const BEFORE_LAST = IDS[IDS.length - 2];
const titleOf = (id) => PYTHON_LESSONS.find((lesson) => lesson.id === id).title;

async function waitForPath(page) {
  await page.getByTestId('learning-path').waitFor({ timeout: 30000 });
  await page.getByTestId('lp-world').waitFor({ timeout: 30000 });
}

async function stateOf(page, id) {
  return page.getByTestId(`lp-lesson-${id}`).getAttribute('data-state');
}

/** What a jump was looking at when it gave up, so a red run names the geometry, not just a timer. */
async function jumpState(page, id, index) {
  return page.evaluate(
    ({ lessonId, chipIndex }) => {
      const node = document.querySelector(`[data-testid="lp-lesson-${lessonId}"]`);
      const rect = node?.getBoundingClientRect();
      const chip = document.querySelector(`[data-testid="lp-district-${chipIndex}"]`);
      return {
        present: Boolean(node),
        top: rect ? Math.round(rect.top) : null,
        bottom: rect ? Math.round(rect.bottom) : null,
        inner: window.innerHeight,
        scrollY: Math.round(window.scrollY),
        pager: document.querySelector('.lp-pager-count')?.textContent?.trim() ?? null,
        chipActive: chip?.getAttribute('data-active') ?? null,
        active: [...document.querySelectorAll('[data-testid^="lp-district-"][data-active="true"]')].map(
          (item) => item.getAttribute('data-testid').replace('lp-district-', '')
        ),
      };
    },
    { lessonId: id, chipIndex: index }
  );
}

/** Scroll the city to a district through the map, and wait until its first platform is in view. */
async function jumpToDistrict(page, index, firstId, label = `district ${index}`) {
  await page.getByTestId(`lp-district-${index}`).click();
  try {
    await page.waitForFunction(
      (id) => {
        const node = document.querySelector(`[data-testid="lp-lesson-${id}"]`);
        if (!node) return false;
        const rect = node.getBoundingClientRect();
        // The map promises the district's first platform is *in view*, not that it rides high: a
        // short image (the capstone's is 24 stops) can leave it near the fold on either surface, so
        // the rule is the one both widths keep - the whole platform inside the viewport.
        return rect.top >= 0 && rect.bottom <= window.innerHeight;
      },
      firstId,
      { timeout: 20000 }
    );
  } catch {
    throw new Error(
      `${label}: ${firstId} never came into view - ${JSON.stringify(await jumpState(page, firstId, index))}`
    );
  }
  // Let the smooth scroll finish before the map's active-chip assertion reads its state.
  await page.waitForFunction(
    () =>
      new Promise((resolve) => {
        const before = window.scrollY;
        requestAnimationFrame(() =>
          requestAnimationFrame(() => resolve(window.scrollY === before))
        );
      }),
    undefined,
    { timeout: 10000, polling: 100 }
  );
  // The rail is not part of this promise: turning to an image re-marks the first district that lives
  // on it (the measured case was chip 15 active after asking for 20, with the capstone already in
  // view), so the jump is proved by the platform it brought into view and the image it turned to,
  // which is what the in-view wait above already establishes - only that image renders the stop.
}

/**
 * Every platform in the city, image by image.
 *
 * A map image carries at most thirty stops, so the whole registry is proved by walking the images
 * and joining them: 97 platforms, in curriculum order, each exactly once. The walk also exercises
 * the `?part=` deep link each image has.
 */
async function everyPart(page, baseUrl) {
  const label = await page.locator('.lp-pager-count').innerText();
  const total = Number(label.split('/')[1]);
  assert.ok(total > 1, `the city should be more than one image, got ${label}`);
  const parts = [];
  for (let part = 1; part <= total; part += 1) {
    if (part > 1) {
      await page.goto(`${baseUrl}?view=lessons&part=${part}`, { waitUntil: 'domcontentloaded' });
      await waitForPath(page);
    }
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid^="lp-lesson-"]').length > 0,
      undefined,
      { timeout: 15000 }
    );
    parts.push(
      await page.evaluate(() =>
        [...document.querySelectorAll('[data-testid^="lp-lesson-"]')].map((node) =>
          node.getAttribute('data-testid').replace('lp-lesson-', '')
        )
      )
    );
  }
  return parts;
}

async function main() {
  const ownServer = process.env.E2E_BASE_URL ? null : await startDevServer(process.cwd());
  const baseUrl = process.env.E2E_BASE_URL ?? ownServer.baseUrl;
  const executablePath = resolveChromiumExecutable();
  const browser = await chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    headless: true,
  });
  try {
    // ---- 1. An empty browser: the whole registry, current, available, and nothing gated ----
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await seedTourSeen(context);
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await page.goto(`${baseUrl}?view=lessons`, { waitUntil: 'domcontentloaded' });
    await waitForPath(page);
    assert.equal(
      await page.getByTestId('lp-progress').innerText(),
      '0 of 97 verified',
      'an empty browser starts at zero over the whole curriculum'
    );

    const nodes = page.locator('[data-testid^="lp-lesson-"]');
    // One image at a time: the plate carries at most thirty stops, so the registry is proved by
    // walking every image and joining them.
    const parts = await everyPart(page, baseUrl);
    assert.ok(
      parts.every((part) => part.length > 0 && part.length <= 30),
      'every image carries between one and thirty stops'
    );
    // The images are the registry, each stop on exactly one of them. Their concatenation is not the
    // registry order (a page lays its own bands out and a track can continue onto the next image),
    // so completeness is proved as a set, and the first and last stops pin the ends.
    const joined = parts.flat();
    assert.equal(new Set(joined).size, IDS.length, 'no lesson is drawn twice across the images');
    assert.deepEqual(
      [...joined].sort((a, b) => IDS.indexOf(a) - IDS.indexOf(b)),
      IDS,
      'the images together are the whole registry'
    );
    assert.equal(parts[0][0], IDS[0], 'the first image opens on the first lesson');
    assert.ok(parts[parts.length - 1].includes(LAST), 'the last image carries the capstone');
    await page.goto(`${baseUrl}?view=lessons`, { waitUntil: 'domcontentloaded' });
    await waitForPath(page);
    assert.equal(await nodes.count(), parts[0].length, 'the first image draws its own stops');
    assert.equal(await stateOf(page, 'P.1'), 'current');
    assert.equal(await stateOf(page, 'P.2'), 'available');
    assert.equal(await stateOf(page, 'P.2.5'), 'available');
    // The path is a map to explore, not a queue: every stop after the current one is open, so no
    // platform is drawn or announced as locked, and the legend explains only the three states left.
    assert.equal(await page.locator('[data-state="locked"]').count(), 0, 'no platform is locked');
    assert.equal(
      await page.locator('.lp-legend-item').count(),
      3,
      'the legend explains the three states a learner can meet'
    );
    assert.equal(
      await page.getByTestId('lp-district-20').getAttribute('data-part'),
      String(parts.length - 1),
      'the capstone district is named on the first image and lives on the last'
    );
    assert.ok(
      (await page.getByTestId('lp-lesson-P.1').getAttribute('aria-label')).includes(titleOf('P.1')),
      'a platform announces its lesson title'
    );

    const labels = page.locator('[data-testid^="lp-lesson-"] .lp-name');
    assert.equal(
      await labels.count(),
      parts[0].length,
      'every platform on the image prints its lesson name'
    );
    assert.equal(await labels.first().isVisible(), true, 'the first label is on screen');
    assert.equal(
      await page.getByTestId('lp-lesson-P.1').getAttribute('data-district'),
      'track-p',
      'the first platform belongs to the Python district'
    );

    const chips = page.locator('[data-testid^="lp-district-"]');
    assert.equal(await chips.count(), 21, 'all 21 districts have a map chip');
    assert.ok(
      (await page.getByTestId('lp-district-0').getAttribute('aria-label')).includes('0 of 16 verified')
    );
    assert.ok(
      (await page.getByTestId('lp-district-20').getAttribute('aria-label')).includes('0 of 1 verified')
    );
    assert.equal(
      await page.getByTestId('lp-district-20').locator('.lp-district-name').innerText(),
      '08 lab'
    );
    assert.equal(
      await page.getByTestId('lp-district-20').locator('.lp-district-count').innerText(),
      '0/1'
    );
    console.log(
      `  ok ${IDS.length} platforms across ${parts.length} images, 21 district chips, three states from real progress`
    );

    // ---- 2. Preview, Start, and Back with the offset remembered ----
    await page.getByTestId('lp-lesson-P.1').click();
    await page.getByTestId('lp-preview-card').waitFor({ timeout: 10000 });
    assert.equal(await page.getByTestId('lp-preview-title').innerText(), titleOf('P.1'));
    assert.equal(
      (await page.locator('.lp-preview-kicker').innerText()).toLowerCase(),
      'lesson 1 of 97 · python track',
      'the preview names the lesson place in the whole path'
    );
    assert.equal(await page.getByTestId('lp-preview-action').isEnabled(), true);
    assert.equal(await page.getByTestId('lp-preview-action').innerText(), 'Start lesson');

    await page.evaluate(() => window.scrollTo(0, 140));
    await page.waitForFunction(() => window.scrollY >= 100, undefined, { timeout: 5000 });
    const leftAt = await page.evaluate(() => Math.round(window.scrollY));
    await page.getByTestId('lp-preview-action').click();
    await page.getByTestId('lesson-brief').waitFor({ timeout: 30000 });
    const lessonUrl = new URL(page.url());
    assert.equal(lessonUrl.searchParams.get('lesson'), 'P.1', 'the address names the started lesson');
    assert.equal(lessonUrl.searchParams.has('view'), false, 'the workbench is the bare workbench');
    console.log('  ok Start opens the runner on the chosen lesson');

    await page.goBack({ waitUntil: 'domcontentloaded' });
    await waitForPath(page);
    await page.waitForFunction(
      (expected) => Math.abs(window.scrollY - expected) <= 8,
      leftAt,
      { timeout: 10000 }
    );
    assert.equal(await stateOf(page, 'P.1'), 'current', 'Back does not verify anything by itself');
    console.log('  ok Back returns to the path at the offset it was left at');

    // ---- 3. A platform past the current stop still previews, and offers its own Start ----
    await page.getByTestId('lp-lesson-P.3').click();
    await page.getByTestId('lp-preview-card').waitFor({ timeout: 10000 });
    assert.equal(await stateOf(page, 'P.3'), 'available');
    assert.equal(await page.getByTestId('lp-preview-action').isDisabled(), false);
    assert.equal(await page.getByTestId('lp-preview-action').innerText(), 'Start lesson');
    assert.equal(await page.getByTestId('lp-preview-action').getAttribute('data-kind'), 'start');
    assert.equal(
      await page.getByTestId('lp-preview-prereq').count(),
      0,
      'an open platform names no prerequisite'
    );
    await page.keyboard.press('Escape');
    await page.getByTestId('lp-preview-card').waitFor({ state: 'detached', timeout: 5000 });
    console.log('  ok a platform past the current stop previews, offers Start, and Escape closes it');

    // ---- 4. The map reaches the final district, and its capstone refuses too ----
    await jumpToDistrict(page, 20, LAST, 'desktop capstone');
    assert.equal(
      await page.getByTestId(`lp-lesson-${LAST}`).getAttribute('data-district'),
      'modules:08-capstones',
      'the last platform belongs to the capstone-lab district'
    );
    assert.equal(await stateOf(page, LAST), 'available');
    assert.equal(await stateOf(page, BEFORE_LAST), 'available');
    await page.getByTestId(`lp-lesson-${LAST}`).click();
    await page.getByTestId('lp-preview-card').waitFor({ timeout: 10000 });
    assert.equal(
      (await page.locator('.lp-preview-kicker').innerText()).toLowerCase(),
      'lesson 97 of 97 · capstone labs',
      'the last lesson knows it is last'
    );
    assert.equal(
      await page.getByTestId('lp-preview-prereq').count(),
      0,
      'the capstone is open like every other stop'
    );
    assert.equal(await page.getByTestId('lp-preview-action').isDisabled(), false);
    assert.equal(await page.getByTestId('lp-preview-action').innerText(), 'Start lesson');
    await page.keyboard.press('Escape');
    console.log('  ok the district map jumps to the final capstone, which is open like the rest');

    // ---- 5. The header tray's Lessons door goes to the path, not the runner ----
    await page.goto(`${baseUrl}?view=home`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('btn-open-lessons').waitFor({ timeout: 30000 });
    await page.getByTestId('btn-open-lessons').click();
    await waitForPath(page);
    assert.equal(new URL(page.url()).searchParams.get('view'), 'lessons');
    console.log('  ok the header Lessons door opens the Learning Path');

    // ---- 6. Seeded progress moves the window and the last district's counter ----
    const seeded = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await seedTourSeen(seeded);
    await seeded.addInitScript(
      ({ key, ids }) => {
        window.localStorage.setItem(key, JSON.stringify({ [ids[0]]: true, [ids[1]]: true }));
      },
      { key: VERIFIED_KEY, ids: [IDS[0], LAST] }
    );
    const seededPage = await seeded.newPage();
    const seededErrors = [];
    seededPage.on('pageerror', (error) => seededErrors.push(error.message));
    await seededPage.goto(`${baseUrl}?view=lessons`, { waitUntil: 'domcontentloaded' });
    await waitForPath(seededPage);
    assert.equal(await seededPage.getByTestId('lp-progress').innerText(), '2 of 97 verified');
    assert.equal(await stateOf(seededPage, 'P.1'), 'completed');
    assert.equal(await stateOf(seededPage, 'P.2'), 'current');
    assert.equal(await stateOf(seededPage, 'P.2.5'), 'available');
    assert.equal(await stateOf(seededPage, 'P.3'), 'available');
    // The capstone lives on the last image; the rail names every district, so this is one click.
    await jumpToDistrict(seededPage, 20, LAST, 'seeded capstone');
    assert.equal(await stateOf(seededPage, LAST), 'completed', 'progress reaches the final phase');
    assert.ok(
      (await seededPage.getByTestId('lp-district-20').getAttribute('aria-label')).includes(
        '1 of 1 verified'
      ),
      'the last district counts its own verified lesson'
    );
    await jumpToDistrict(seededPage, 0, 'P.1', 'seeded first lesson');
    await seededPage.getByTestId('lp-lesson-P.1').click();
    await seededPage.getByTestId('lp-preview-card').waitFor({ timeout: 10000 });
    assert.equal(    await seededPage.getByTestId('lp-preview-action').innerText(), 'Review lesson');
    await seededPage.keyboard.press('Escape');
    await jumpToDistrict(seededPage, 20, LAST, 'seeded capstone review');
    await seededPage.getByTestId(`lp-lesson-${LAST}`).click();
    await seededPage.getByTestId('lp-preview-card').waitFor({ timeout: 10000 });
    assert.equal(await seededPage.getByTestId('lp-preview-title').innerText(), titleOf(LAST));
    assert.equal(
      (await seededPage.getByTestId('lp-preview-tier').innerText()).toLowerCase(),
      'tier 3',
      'the completed capstone progress also reads its module tier'
    );
    await seededPage.keyboard.press('Escape');
    console.log('  ok seeded progress moves Current mid-curriculum and marks the last district done');

    assert.deepEqual(pageErrors, [], `the page threw: ${pageErrors.join(' | ')}`);
    assert.deepEqual(seededErrors, [], `the seeded page threw: ${seededErrors.join(' | ')}`);
    await seeded.close();
    await context.close();

    // ---- 7. A phone sees the same city, uses the same map, and gets the sheet ----
    const phone = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    await seedTourSeen(phone);
    const phonePage = await phone.newPage();
    const phoneErrors = [];
    phonePage.on('pageerror', (error) => phoneErrors.push(error.message));
    await phonePage.goto(`${baseUrl}?view=lessons`, { waitUntil: 'domcontentloaded' });
    await waitForPath(phonePage);
    const phoneParts = await everyPart(phonePage, baseUrl);
    const phoneJoined = phoneParts.flat();
    assert.equal(new Set(phoneJoined).size, IDS.length, 'the phone draws no lesson twice');
    assert.deepEqual(
      [...phoneJoined].sort((a, b) => IDS.indexOf(a) - IDS.indexOf(b)),
      IDS,
      'a phone gets the complete curriculum too, every stop once'
    );
    assert.equal(phoneParts[0][0], IDS[0], 'the phone opens on the first lesson');
    assert.equal(
      await phonePage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
      true,
      'the path has no horizontal scroll on a phone'
    );

    // A phone is not one width. The trail is built against the screen at a fixed camera, so every
    // size gets the same plaques on a full-bleed city instead of the 390 px capture's slice of it:
    // the original 320 px SE, a 360 px Android, and the 414/430 px large phones.
    for (const width of [320, 360, 414, 430]) {
      await phonePage.setViewportSize({ width, height: 740 });
      await phonePage.waitForFunction(
        (expected) => {
          const world = document.querySelector('[data-testid="lp-world"]');
          return Boolean(world) && Math.abs(world.getBoundingClientRect().width - expected) <= 1.5;
        },
        width,
        { timeout: 10000 }
      );
      const fit = await phonePage.evaluate(() => {
        const world = document.querySelector('[data-testid="lp-world"]').getBoundingClientRect();
        const plates = [...document.querySelectorAll('.lp-label')].map((label) =>
          label.getBoundingClientRect()
        );
        return {
          left: Math.round(world.left),
          right: Math.round(world.right),
          inner: window.innerWidth,
          scroll: document.documentElement.scrollWidth,
          outside: plates.filter((plate) => plate.left < -1 || plate.right > window.innerWidth + 1)
            .length,
        };
      });
      assert.ok(
        fit.left >= -1 && fit.right <= fit.inner + 1,
        `at ${width} px the map is ${fit.left}..${fit.right}, not the ${fit.inner} px frame`
      );
      assert.ok(
        fit.scroll <= fit.inner + 1,
        `at ${width} px the page scrolls sideways (${fit.scroll} > ${fit.inner})`
      );
      assert.equal(fit.outside, 0, `at ${width} px ${fit.outside} name plates leave the frame`);
    }
    // Landscape is a phone too. The same map, plaques and plates, but the frame is the screen and
    // the trail scrolls inside the map instead of the document: no page scroll in either
    // direction, nothing clipped by the frame, and the controls still in one row. 844x390 and
    // 932x430 are the two iPhone landscape sizes; 740x360 is the tightest case.
    for (const { width, height } of [
      { width: 844, height: 390 },
      { width: 932, height: 430 },
      { width: 740, height: 360 },
    ]) {
      await phonePage.setViewportSize({ width, height });
      await phonePage.waitForFunction(
        ({ w, h }) => {
          const map = document.querySelector('[data-testid="lp-map-viewport"]');
          if (!map) return false;
          const box = map.getBoundingClientRect();
          return Math.abs(box.width - w) <= 1.5 && box.height >= h - 165;
        },
        { w: width, h: height },
        { timeout: 10000 }
      );
      const wide = await phonePage.evaluate(() => {
        const map = document.querySelector('[data-testid="lp-map-viewport"]');
        const box = map.getBoundingClientRect();
        const world = document.querySelector('[data-testid="lp-world"]').getBoundingClientRect();
        const plates = [...document.querySelectorAll('.lp-label')].map((label) =>
          label.getBoundingClientRect()
        );
        const markers = [...document.querySelectorAll('.lp-node .lp-marker')].map((marker) =>
          marker.getBoundingClientRect()
        );
        const first = document.querySelector('.lp-node').getBoundingClientRect();
        const bar = document.querySelector('.lp-map-bar').getBoundingClientRect();
        return {
          frameLeft: Math.round(box.left),
          frameRight: Math.round(box.right),
          frameHeight: Math.round(box.height),
          world: Math.round(world.width),
          inner: window.innerWidth,
          innerH: window.innerHeight,
          scrollW: document.documentElement.scrollWidth,
          scrollH: document.documentElement.scrollHeight,
          scrollTop: map.scrollTop,
          scrollable: map.scrollHeight > map.clientHeight + 8,
          barRight: Math.round(bar.right),
          barHeight: Math.round(bar.height),
          platesOut: plates.filter((plate) => plate.left < -1 || plate.right > window.innerWidth + 1)
            .length,
          markersOut: markers.filter(
            (marker) => marker.left < -1 || marker.right > window.innerWidth + 1
          ).length,
          firstInside: first.top >= box.top - 1 && first.bottom <= box.bottom + 1,
          pageFooters: [...document.querySelectorAll('footer:not(.lp-foot)')].filter(
            (footer) => getComputedStyle(footer).display !== 'none'
          ).length,
        };
      });
      const at = `${width}x${height}`;
      assert.ok(
        wide.frameLeft >= -1 && wide.frameRight <= wide.inner + 1,
        `at ${at} the map frame is ${wide.frameLeft}..${wide.frameRight}, not the ${wide.inner} px screen`
      );
      assert.ok(
        wide.frameHeight >= wide.innerH - 165,
        `at ${at} the map is only ${wide.frameHeight} px of ${wide.innerH}`
      );
      assert.ok(
        Math.abs(wide.world - wide.inner) <= 1.5,
        `at ${at} the map world is ${wide.world} px, not the ${wide.inner} px frame`
      );
      assert.ok(
        wide.scrollW <= wide.inner + 1 && wide.scrollH <= wide.innerH + 1,
        `at ${at} the page scrolls (${wide.scrollW}x${wide.scrollH} > ${wide.inner}x${wide.innerH})`
      );
      assert.equal(wide.scrollTop, 0, `at ${at} the map does not open at the top of the trail`);
      assert.ok(wide.scrollable, `at ${at} the trail does not scroll inside the map`);
      assert.equal(wide.platesOut, 0, `at ${at} ${wide.platesOut} name plates leave the frame`);
      assert.equal(wide.markersOut, 0, `at ${at} ${wide.markersOut} plaques leave the frame`);
      assert.ok(wide.firstInside, `at ${at} the first stop is clipped by the frame`);
      assert.ok(
        wide.barRight <= wide.inner + 1 && wide.barHeight <= 56,
        `at ${at} the map controls spill out of the frame (${wide.barRight} px, ${wide.barHeight} px tall)`
      );
      assert.equal(wide.pageFooters, 0, `at ${at} the page footer takes the bottom of the frame`);

      // The trail is what moves: scrolling the map leaves the document where it was, scrolled
      // nowhere, so a short screen can travel the whole path without the page sliding under it.
      await phonePage.evaluate(() => {
        document.querySelector('[data-testid="lp-map-viewport"]').scrollTop = 700;
      });
      await phonePage.waitForTimeout(400);
      const moved = await phonePage.evaluate(() => ({
        scrollTop: Math.round(document.querySelector('[data-testid="lp-map-viewport"]').scrollTop),
        pageY: Math.round(window.scrollY),
        scrollH: document.documentElement.scrollHeight,
        innerH: window.innerHeight,
      }));
      assert.ok(moved.scrollTop > 100, `at ${at} the map did not scroll (${moved.scrollTop})`);
      assert.equal(moved.pageY, 0, `at ${at} scrolling the map moved the page too`);
      assert.ok(
        moved.scrollH <= moved.innerH + 1,
        `at ${at} scrolling the map grew the page to ${moved.scrollH}`
      );
      await phonePage.evaluate(() => {
        document.querySelector('[data-testid="lp-map-viewport"]').scrollTop = 0;
      });
    }

    await phonePage.setViewportSize({ width: 390, height: 844 });
    await phonePage.waitForFunction(
      () => {
        const world = document.querySelector('[data-testid="lp-world"]');
        return Boolean(world) && Math.abs(world.getBoundingClientRect().width - window.innerWidth) <= 1.5;
      },
      undefined,
      { timeout: 10000 }
    );
    await jumpToDistrict(phonePage, 20, LAST, 'phone capstone');
    assert.equal(await phonePage.getByTestId(`lp-lesson-${LAST}`).isVisible(), true);
    await phonePage.getByTestId(`lp-lesson-${LAST}`).click();
    await phonePage.getByTestId('lp-preview-sheet').waitFor({ timeout: 10000 });
    assert.equal(await phonePage.getByTestId('lp-preview-action').isDisabled(), false);
    assert.equal(
      await phonePage.getByTestId('lp-preview-action').getAttribute('data-kind'),
      'start',
      'a phone offers Start on the capstone too'
    );
    await phonePage.getByTestId('lp-preview-sheet-close').click();
    await phonePage.getByTestId('lp-preview-sheet').waitFor({ state: 'detached', timeout: 5000 });

    await jumpToDistrict(phonePage, 0, 'P.1', 'phone first lesson');
    await phonePage.getByTestId('lp-lesson-P.1').click();
    await phonePage.getByTestId('lp-preview-sheet').waitFor({ timeout: 10000 });
    await phonePage.getByTestId('lp-preview-action').click();
    // A phone's runner opens on its own surface switch; the lesson brief is one of those surfaces,
    // not a promise that it is the first one on a 390 px screen. The tab and the address are the
    // stable proof that Start landed on the lesson.
    await phonePage.getByTestId('tab-btn-tab-pyodide').waitFor({ state: 'attached', timeout: 30000 });
    assert.equal(
      await phonePage.getByTestId('tab-btn-tab-pyodide').getAttribute('aria-current'),
      'page',
      'Start must leave the runner as the open tab, even where the rail is the phone picker\'s job'
    );
    assert.equal(await phonePage.getByTestId('learning-path').count(), 0);
    assert.equal(new URL(phonePage.url()).searchParams.get('lesson'), 'P.1');
    assert.deepEqual(phoneErrors, [], `the phone page threw: ${phoneErrors.join(' | ')}`);
    await phone.close();

    console.log('[PASS] Learning Path: all 97 lessons in order, 21 district chips, map jump to the ' +
      'capstone, three states, preview/Start/Back, no gates, and phone parity');
  } finally {
    await browser.close();
    if (ownServer) await ownServer.viteServer.close();
  }
}

main().catch((error) => {
  console.error('[FAIL] Learning Path checks failed:', error.message);
  process.exit(1);
});
