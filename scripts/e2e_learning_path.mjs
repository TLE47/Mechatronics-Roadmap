#!/usr/bin/env node
/**
 * The Lessons page in a real browser (`scripts/e2e_learning_path.mjs`,
 * `npm run test:e2e:learning-path`).
 *
 * The unit suite pins the model and the search. What only a browser can answer is whether the
 * page a learner actually reaches agrees with them:
 *
 *   - the header's Lessons door opens the course list (`?view=lessons`) from Home;
 *   - all 97 registry lessons render in order with their full titles, in 21 parts under three
 *     group headings, with a 21-link course map;
 *   - the three states come from the real verified map and nothing is gated;
 *   - search filters rows live (id, title, goal, ideas, part), hides the course map, clears back
 *     to the full list and gives an empty state for no match;
 *   - the course map jumps to a part below the sticky header, including the last one;
 *   - clicking a row opens the runner at that lesson, and Back returns to the list at the offset
 *     it was left at;
 *   - a phone gets the same 97 rows, a collapsible course map, no horizontal scroll at five
 *     widths, tap targets at least 44 px, and the same direct row-to-lesson path;
 *   - seeded progress moves the current row, fills part counters and shows the all-verified state.
 *
 * The suite uses its own contexts; the browser is shared. It deliberately does not click through
 * the runner beyond `lesson-brief`: the runner's grading is other suites' job.
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { resolveChromiumExecutable, startDevServer } from './e2e_browser_workbench.mjs';
import { seedTourSeen } from './tour_seed.mjs';
import {
  buildLearningPath,
  filterPathLessons,
  pathDistricts,
  shortLessonId,
} from '../app/src/learningPath.ts';

const VERIFIED_KEY = 'mechalab_pyodide_verified_v1';
const LAST_LESSON_KEY = 'mechalab_last_lesson_v1';
const EMPTY = buildLearningPath({ verified: {} });
const IDS = EMPTY.map((node) => node.lesson.id);
const TITLES = new Map(EMPTY.map((node) => [node.lesson.id, node.lesson.title]));
const NODES = new Map(EMPTY.map((node) => [node.lesson.id, node]));
const DISTRICTS = pathDistricts(EMPTY);
const LAST = IDS[IDS.length - 1];
const idsFor = (query) => filterPathLessons(EMPTY, query).map((node) => node.lesson.id);
const ROW_SELECTOR = '[data-testid^="lp-lesson-"]';
const RESULT_SELECTOR = '[data-testid="lp-results"] [data-testid^="lp-lesson-"]';

async function waitForPath(page) {
  await page.getByTestId('learning-path').waitFor({ timeout: 30000 });
  await page.getByTestId('lp-list').waitFor({ timeout: 30000 });
}

async function stateOf(page, id) {
  return page.getByTestId(`lp-lesson-${id}`).getAttribute('data-state');
}

async function rowIds(page, selector = ROW_SELECTOR) {
  return page.evaluate(
    (sel) =>
      [...document.querySelectorAll(sel)].map((node) =>
        node.getAttribute('data-testid').replace('lp-lesson-', '')
      ),
    selector
  );
}

async function waitForResultIds(page, expected) {
  await page.waitForFunction(
    (ids) => {
      const rows = [...document.querySelectorAll('[data-testid="lp-results"] [data-testid^="lp-lesson-"]')];
      if (rows.length !== ids.length) return false;
      return rows.every(
        (row, index) => row.getAttribute('data-testid') === `lp-lesson-${ids[index]}`
      );
    },
    expected,
    { timeout: 10000 }
  );
}

/** Wait until smooth scrolling has come to rest over a quiet 260 ms window. */
async function waitForScrollSettled(page) {
  let last = null;
  let stableSince = 0;
  const started = Date.now();
  while (Date.now() - started < 8000) {
    const y = await page.evaluate(() => window.scrollY);
    if (last !== null && Math.abs(y - last) < 0.5) {
      if (Date.now() - stableSince >= 260) return;
    } else {
      last = y;
      stableSince = Date.now();
    }
    await page.waitForTimeout(60);
  }
  throw new Error('the page never stopped scrolling');
}

/** Click a course-map link, let the smooth scroll finish, and prove the part came into view. */
async function jumpToPart(page, index, label) {
  await page.getByTestId(`lp-district-${index}`).click();
  await page.waitForTimeout(100);
  await waitForScrollSettled(page);
  const state = await page.evaluate((partIndex) => {
    const part = document.querySelector(`[data-testid="lp-part-${partIndex}"]`);
    const rect = part?.getBoundingClientRect();
    return {
      top: rect ? Math.round(rect.top) : null,
      bottom: rect ? Math.round(rect.bottom) : null,
      scrollY: Math.round(window.scrollY),
      innerHeight: window.innerHeight,
    };
  }, index);
  if (!(state.top !== null && state.top >= 0 && state.top < state.innerHeight * 0.85 && state.bottom > 0)) {
    throw new Error(`${label}: part ${index} never came into view - ${JSON.stringify(state)}`);
  }
  const focused = await page.evaluate(() => document.activeElement?.id ?? '');
  assert.equal(
    focused,
    `lp-part-title-${index}`,
    `${label}: focus moves to the target part heading`
  );
}

async function assertAccessible(page, label) {
  await page.addScriptTag({
    path: path.join(process.cwd(), 'node_modules', 'axe-core', 'axe.min.js'),
  });
  const violations = await page.evaluate(async () => {
    const results = await window.axe.run(document.querySelector('[data-testid="learning-path"]'), {
      runOnly: {
        type: 'tag',
        values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'],
      },
      resultTypes: ['violations'],
    });
    return results.violations
      .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
      .map(
        (violation) =>
          `${violation.id}: ${violation.help} (${violation.nodes.length} node${violation.nodes.length === 1 ? '' : 's'}: ${violation.nodes
            .slice(0, 3)
            .map((node) => node.target.join(' '))
            .join(' | ')})`
      );
  });
  assert.deepEqual(violations, [], `${label}: serious/critical axe findings: ${violations.join('; ')}`);
}

async function seedVerified(context, ids) {
  await seedTourSeen(context);
  await context.addInitScript(
    ({ key, lessonIds }) => {
      window.localStorage.setItem(key, JSON.stringify(Object.fromEntries(lessonIds.map((id) => [id, true]))));
    },
    { key: VERIFIED_KEY, lessonIds: ids }
  );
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
    // ---- 1. An empty browser: the whole list, in order, nothing gated ----
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await seedTourSeen(context);
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await page.goto(`${baseUrl}?view=lessons`, { waitUntil: 'domcontentloaded' });
    await waitForPath(page);

    assert.equal(new URL(page.url()).searchParams.get('view'), 'lessons');
    assert.equal(await page.locator('.lp-title').innerText(), 'The whole course, in order');
    assert.equal(
      await page.getByTestId('lp-progress').innerText(),
      '0 of 97 verified',
      'an empty browser starts at zero over the whole curriculum'
    );
    assert.equal(await page.getByTestId('lp-continue').innerText(), 'Start lesson');
    assert.equal(await page.getByTestId('lp-continue').isEnabled(), true);
    assert.equal(
      (await page.locator('.lp-group-head h2').allInnerTexts()).join('|'),
      'Start here|Core lessons|Practice labs',
      'the list is read under three group headings'
    );

    assert.deepEqual(await rowIds(page), IDS, 'all 97 rows render in registry order');
    const shown = await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid^="lp-lesson-"]')].map((row) => {
        const name = row.querySelector('.lp-name');
        const rect = name?.getBoundingClientRect();
        return {
          id: row.getAttribute('data-testid').replace('lp-lesson-', ''),
          name: name?.textContent ?? '',
          label: row.querySelector('.sr-only')?.textContent ?? '',
          visible: Boolean(rect && rect.width > 0 && rect.height > 0),
          meta: row.querySelector('.lp-meta')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
          action: row.querySelector('.lp-go')?.textContent?.trim() ?? '',
        };
      })
    );
    for (const row of shown) {
      const title = TITLES.get(row.id);
      assert.equal(row.name.trim(), title, `${row.id} prints its full title, never cut`);
      assert.equal(row.visible, true, `${row.id} name is on screen`);
      assert.ok(row.label.includes(title), `${row.id} announces its lesson title`);
    }
    assert.equal(shown[0].id, 'P.1');
    assert.ok(shown[0].label.includes('Current lesson'), 'the first row announces its state');
    assert.ok(shown[0].meta.includes('Current lesson'));
    assert.ok(shown[0].action === 'Start');
    assert.ok(shown[1].meta.includes('Open'), 'the second row is open');
    assert.equal(shown[1].action, 'Start');
    assert.equal(
      await page.getByTestId(`lp-lesson-${LAST}`).locator('.lp-id').innerText(),
      shortLessonId(NODES.get(LAST).lesson),
      'a module row prints its short code'
    );
    assert.ok(
      (await page.getByTestId(`lp-lesson-${LAST}`).locator('.lp-meta').innerText()).includes('Tier'),
      'a module row names its tier'
    );

    const parts = await page.evaluate(() =>
      [...document.querySelectorAll('.lp-part')].map((part) => ({
        testid: part.getAttribute('data-testid'),
        name: part.querySelector('.lp-part-name')?.textContent ?? '',
        count: part.querySelector('.lp-part-count')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
        rows: [...part.querySelectorAll('[data-testid^="lp-lesson-"]')].map((row) =>
          row.getAttribute('data-testid').replace('lp-lesson-', '')
        ),
      }))
    );
    assert.equal(parts.length, 21, '21 parts');
    for (let index = 0; index < DISTRICTS.length; index += 1) {
      const district = DISTRICTS[index];
      assert.equal(parts[index].testid, `lp-part-${index}`);
      assert.equal(parts[index].name, district.label, `part ${index} heading`);
      assert.deepEqual(
        parts[index].rows,
        IDS.slice(district.first, district.last + 1),
        `part ${index} holds its own lessons, in order`
      );
      assert.equal(parts[index].count, `0 of ${district.count} verified`);
    }
    assert.equal(
      await page.getByTestId(`lp-lesson-${LAST}`).getAttribute('data-district'),
      'modules:08-capstones',
      'the last row belongs to the capstone-lab part'
    );
    assert.equal(await stateOf(page, 'P.1'), 'current');
    assert.equal(await stateOf(page, 'P.2'), 'available');
    assert.equal(await stateOf(page, 'P.2.5'), 'available');
    assert.equal(await stateOf(page, 'P.3'), 'available');
    assert.equal(await stateOf(page, LAST), 'available');
    assert.equal(await page.locator('[data-state="locked"]').count(), 0, 'no row is locked');

    const chips = page.locator('[data-testid^="lp-district-"]');
    assert.equal(await chips.count(), 21, 'the course map names all 21 parts');
    assert.ok(
      (await page.getByTestId('lp-district-0').textContent()).includes('0 of 16 verified')
    );
    assert.ok(
      (await page.getByTestId('lp-district-20').textContent()).includes('0 of 1 verified')
    );
    assert.ok(
      (await page.getByTestId('lp-district-20').textContent()).includes('Jump to part 21'),
      'the course-map link announces its jump target in its own text'
    );
    assert.equal(
      await page.getByTestId('lp-district-20').locator('.lp-toc-name').innerText(),
      'Capstone labs'
    );
    assert.equal(
      await page.getByTestId('lp-district-20').locator('.lp-toc-count').innerText(),
      '0/1'
    );
    const mapBox = await page.locator('.lp-toc').boundingBox();
    assert.ok(mapBox && mapBox.x >= 0, 'the course map is visible on desktop');
    await assertAccessible(page, 'desktop list');
    console.log('  ok 97 full-title rows, 21 parts, three groups, 21 map links, three states, axe clean');

    // ---- 2. The course map jumps under the sticky header, through the last part ----
    await jumpToPart(page, 3, 'desktop jump to part 4');
    const part3Top = await page.evaluate(() =>
      Math.round(document.querySelector('[data-testid="lp-part-3"]').getBoundingClientRect().top)
    );
    assert.ok(
      part3Top >= 40 && part3Top <= 180,
      `a part heading lands below the sticky header, at ${part3Top} px`
    );
    await jumpToPart(page, 20, 'desktop jump to the last part');
    const lastInView = await page.evaluate((id) => {
      const row = document.querySelector(`[data-testid="lp-lesson-${id}"]`);
      if (!row) return false;
      const rect = row.getBoundingClientRect();
      return rect.top >= 0 && rect.bottom <= window.innerHeight + 1;
    }, LAST);
    assert.equal(lastInView, true, 'the last lesson is fully in view after the jump');
    console.log('  ok the course map jumps to any part, including the last');

    // ---- 3. Search filters live, hides the map, clears, and names an empty result ----
    const encoderHits = idsFor('encoder');
    assert.ok(encoderHits.length > 0 && encoderHits.length < 97, 'fixture: encoder matches some rows');
    assert.ok(idsFor('P.3').includes('P.3'), 'fixture: P.3 is found by its code');
    const words = TITLES.get(IDS[1])
      .split(/\s+/)
      .map((word) => word.replace(/[^A-Za-z0-9]/g, ''))
      .filter((word) => word.length >= 4)
      .slice(0, 2)
      .map((word) => word.toLowerCase());
    assert.equal(words.length, 2, 'fixture: the second lesson title has two searchable words');
    const multiQuery = words.join(' ');
    const multiHits = idsFor(multiQuery);
    assert.ok(multiHits.includes(IDS[1]), 'fixture: the two words find the second lesson');

    const search = page.getByTestId('lp-search');
    await search.fill('encoder');
    await waitForResultIds(page, encoderHits);
    await page.getByTestId('lp-results-count').waitFor({ timeout: 10000 });
    assert.equal(await page.getByTestId('lp-list').count(), 0, 'the grouped list is replaced');
    assert.equal(await page.locator('.lp-toc').count(), 0, 'the course map hides while searching');
    const countText = await page.getByTestId('lp-results-count').innerText();
    assert.ok(
      countText.includes(String(encoderHits.length)) && countText.includes('encoder'),
      `the result heading names the count and the query, got "${countText}"`
    );
    assert.ok(
      (await page.locator(RESULT_SELECTOR).first().locator('.lp-meta').innerText()).includes(
        NODES.get(encoderHits[0]).districtLabel
      ),
      'each result row names its part'
    );

    await search.fill('P.3');
    await waitForResultIds(page, idsFor('P.3'));
    await search.fill(multiQuery);
    await waitForResultIds(page, multiHits);

    await search.fill('zzzz');
    await page.getByTestId('lp-empty').waitFor({ timeout: 10000 });
    assert.equal(await page.locator(RESULT_SELECTOR).count(), 0);
    assert.ok(
      (await page.getByTestId('lp-results-count').innerText()).startsWith('No lessons match'),
      'the empty heading says nothing matched'
    );
    await page.getByTestId('lp-clear-search').click();
    await waitForPath(page);
    assert.equal(await search.inputValue(), '', 'Clear search empties the field');
    assert.deepEqual(await rowIds(page), IDS, 'the whole list comes back');
    assert.equal(await page.locator('.lp-toc').count(), 1, 'the course map comes back');

    await search.fill('encoder');
    await waitForResultIds(page, encoderHits);
    await page.getByTestId('lp-search-clear').click();
    await waitForPath(page);
    assert.equal(await search.inputValue(), '');
    assert.equal(
      await page.evaluate(() => document.activeElement?.getAttribute('data-testid')),
      'lp-search',
      'clearing from the field returns focus to the search input'
    );
    console.log('  ok search matches by word and code, hides the map, clears both ways, shows empty');

    // ---- 4. A row opens the runner on that lesson; Back restores the list at its offset ----
    await page.evaluate(() => window.scrollTo(0, 700));
    await waitForScrollSettled(page);
    const visibleId = await page.evaluate(() => {
      const row = [...document.querySelectorAll('[data-testid^="lp-lesson-"]')].find((element) => {
        const rect = element.getBoundingClientRect();
        return rect.top >= 90 && rect.bottom <= window.innerHeight - 20;
      });
      return row ? row.getAttribute('data-testid').replace('lp-lesson-', '') : null;
    });
    assert.ok(visibleId, 'a lesson row is fully visible at the middle of the list');
    const beforeClick = await page.evaluate(() => Math.round(window.scrollY));
    await page.getByTestId(`lp-lesson-${visibleId}`).click();
    await page.getByTestId('lesson-brief').waitFor({ timeout: 30000 });
    assert.equal(await page.locator('[data-testid="learning-path"]').count(), 0);
    let url = new URL(page.url());
    assert.equal(url.searchParams.get('lesson'), visibleId, 'the address names the clicked lesson');
    assert.equal(url.searchParams.has('view'), false, 'the runner is the bare workbench');
    assert.equal(
      await page.getByTestId('tab-btn-tab-pyodide').getAttribute('aria-current'),
      'page',
      'the runner opens as the current tab'
    );
    await page.goBack({ waitUntil: 'domcontentloaded' });
    await waitForPath(page);
    await page.waitForFunction(
      (expected) => Math.abs(window.scrollY - expected) <= 8,
      beforeClick,
      { timeout: 10000 }
    );
    assert.equal(
      await stateOf(page, visibleId),
      NODES.get(visibleId).lesson.id === 'P.1' ? 'current' : 'available',
      'Back does not verify anything by itself'
    );
    console.log(`  ok row ${visibleId} opens the runner and Back restores the list at ${beforeClick} px`);

    // Search survives Back as well: the query, the filtered rows and the offset come back together.
    await page.evaluate(() => window.scrollTo(0, 0));
    await waitForScrollSettled(page);
    await page.getByTestId('lp-search').fill('encoder');
    await waitForResultIds(page, encoderHits);
    await page.evaluate(() => window.scrollTo(0, 240));
    await waitForScrollSettled(page);
    const searchY = await page.evaluate(() => Math.round(window.scrollY));
    assert.ok(searchY > 0, 'the filtered results are long enough to scroll');
    await page.locator(RESULT_SELECTOR).first().click();
    await page.getByTestId('lesson-brief').waitFor({ timeout: 30000 });
    assert.equal(new URL(page.url()).searchParams.get('lesson'), encoderHits[0]);
    await page.goBack({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      () => document.querySelector('[data-testid="lp-search"]')?.value === 'encoder',
      undefined,
      { timeout: 30000 }
    );
    await waitForResultIds(page, encoderHits);
    await page.waitForFunction(
      (expected) => Math.abs(window.scrollY - expected) <= 8,
      searchY,
      { timeout: 10000 }
    );
    await page.getByTestId('lp-search-clear').click();
    await waitForPath(page);
    assert.equal(await page.getByTestId('lp-search').inputValue(), '');
    console.log(`  ok Back from a search result restores the query, the ${encoderHits.length} results and ${searchY} px`);

    // A deep row (the last lesson) opens directly too: nothing is gated.
    await jumpToPart(page, 20, 'jump before opening the last lesson');
    await page.getByTestId(`lp-lesson-${LAST}`).click();
    await page.getByTestId('lesson-brief').waitFor({ timeout: 30000 });
    url = new URL(page.url());
    assert.equal(url.searchParams.get('lesson'), LAST, 'the last lesson opens from its row');
    await page.goBack({ waitUntil: 'domcontentloaded' });
    await waitForPath(page);
    assert.equal(await stateOf(page, LAST), 'available');
    assert.equal(await page.getByTestId('lp-progress').innerText(), '0 of 97 verified');

    // The secondary header button opens the workbench, not a lesson.
    await page.getByRole('button', { name: 'Open the workbench' }).click();
    await page.getByTestId('tab-btn-tab-pyodide').waitFor({ state: 'attached', timeout: 30000 });
    assert.equal(
      await page.getByTestId('tab-btn-tab-pyodide').getAttribute('aria-current'),
      'page'
    );
    assert.equal(await page.locator('[data-testid="learning-path"]').count(), 0);

    // The header's Lessons door goes from Home to the list.
    await page.goto(`${baseUrl}?view=home`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('btn-open-lessons').waitFor({ timeout: 30000 });
    await page.getByTestId('btn-open-lessons').click();
    await waitForPath(page);
    assert.equal(new URL(page.url()).searchParams.get('view'), 'lessons');
    console.log('  ok the last row opens directly, Open the workbench opens the runner, Home door returns');
    assert.deepEqual(pageErrors, [], `the page threw: ${pageErrors.join(' | ')}`);
    await context.close();

    // ---- 5. Seeded progress moves the current row and the part counters ----
    const seeded = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await seedVerified(seeded, [IDS[0], IDS[1], LAST]);
    const seededPage = await seeded.newPage();
    const seededErrors = [];
    seededPage.on('pageerror', (error) => seededErrors.push(error.message));
    await seededPage.goto(`${baseUrl}?view=lessons`, { waitUntil: 'domcontentloaded' });
    await waitForPath(seededPage);
    assert.equal(await seededPage.getByTestId('lp-progress').innerText(), '3 of 97 verified');
    assert.equal(await seededPage.locator('.lp-facts').innerText().then((text) => /\b3\b/.test(text)), true);
    assert.equal(await stateOf(seededPage, IDS[0]), 'completed');
    assert.equal(await stateOf(seededPage, IDS[1]), 'completed');
    assert.equal(await stateOf(seededPage, IDS[2]), 'current', 'the first unverified lesson is current');
    assert.equal(await stateOf(seededPage, IDS[3]), 'available');
    assert.equal(await stateOf(seededPage, LAST), 'completed', 'progress reaches the capstone');
    assert.equal(
      await seededPage.getByTestId(`lp-lesson-${IDS[0]}`).locator('.lp-go').innerText(),
      'Review'
    );
    assert.equal(
      await seededPage.getByTestId(`lp-lesson-${IDS[2]}`).locator('.lp-go').innerText(),
      'Start'
    );
    assert.equal(
      await seededPage.getByTestId('lp-part-count-0').innerText(),
      '2 of 16 verified'
    );
    assert.ok(
      (await seededPage.getByTestId('lp-district-0').textContent()).includes('2 of 16 verified')
    );
    assert.ok(
      (await seededPage.getByTestId('lp-district-20').textContent()).includes(
        '1 of 1 verified'
      ),
      'the capstone part counts its verified lesson'
    );
    assert.equal(
      await seededPage.getByTestId('lp-district-20').locator('.lp-toc-count').innerText(),
      '1/1'
    );
    assert.equal(
      await seededPage.getByTestId('lp-district-20').getAttribute('data-done'),
      'true'
    );
    assert.equal(
      await seededPage.getByTestId('lp-district-0').getAttribute('data-done'),
      'false'
    );
    assert.equal(await seededPage.getByTestId('lp-continue').innerText(), 'Start lesson');
    await seededPage.getByTestId('lp-continue').click();
    await seededPage.getByTestId('lesson-brief').waitFor({ timeout: 30000 });
    assert.equal(
      new URL(seededPage.url()).searchParams.get('lesson'),
      IDS[2],
      'the header button opens the current lesson'
    );
    console.log('  ok seeded progress: completed rows, current row, part counters, header button');
    await seeded.close();

    // ---- 6. Continue: the last opened lesson is the current one ----
    const resumed = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await seedTourSeen(resumed);
    await resumed.addInitScript(
      ({ lessonKey, last }) => {
        window.localStorage.setItem(lessonKey, last);
      },
      { lessonKey: LAST_LESSON_KEY, last: IDS[0] }
    );
    const resumedPage = await resumed.newPage();
    await resumedPage.goto(`${baseUrl}?view=lessons`, { waitUntil: 'domcontentloaded' });
    await waitForPath(resumedPage);
    assert.equal(await stateOf(resumedPage, IDS[0]), 'current');
    assert.equal(await resumedPage.getByTestId('lp-continue').innerText(), 'Continue lesson');
    assert.equal(
      await resumedPage.getByTestId(`lp-lesson-${IDS[0]}`).locator('.lp-go').innerText(),
      'Continue'
    );
    assert.equal(
      await resumedPage.getByTestId(`lp-lesson-${IDS[1]}`).locator('.lp-go').innerText(),
      'Start',
      'Continue belongs to the current row only'
    );
    await resumed.close();

    // ---- 7. All verified: no current row, the header says the course is complete ----
    const complete = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await seedVerified(complete, IDS);
    const completePage = await complete.newPage();
    await completePage.goto(`${baseUrl}?view=lessons`, { waitUntil: 'domcontentloaded' });
    await waitForPath(completePage);
    assert.equal(await completePage.getByTestId('lp-progress').innerText(), '97 of 97 verified');
    assert.equal(await completePage.getByTestId('lp-continue').count(), 0, 'no lesson is "up next"');
    const completeText = await completePage.getByTestId('lp-all-verified').innerText();
    assert.ok(
      completeText.includes('All 97 lessons verified'),
      `the header says the course is complete, got "${completeText}"`
    );
    assert.equal(await completePage.locator('.lp-row[data-state="current"]').count(), 0);
    assert.equal(await completePage.locator('.lp-row[data-state="available"]').count(), 0);
    assert.equal(await completePage.locator('.lp-row[data-state="completed"]').count(), 97);
    assert.equal(await completePage.locator('.lp-toc-link[data-done="false"]').count(), 0);
    assert.equal(await completePage.locator('.lp-rows').first().getByRole('button').first().locator('.lp-go').innerText(), 'Review');
    console.log('  ok Continue on the last opened lesson and the all-verified state');
    await complete.close();

    // ---- 8. A phone: same rows, collapsible map, no sideways scroll, 44 px targets ----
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
    assert.deepEqual(await rowIds(phonePage), IDS, 'a phone gets all 97 rows in order');
    assert.equal(
      await phonePage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
      true,
      'the list has no horizontal scroll on a phone'
    );
    const toggle = phonePage.getByTestId('lp-toc-toggle');
    assert.equal(await toggle.isVisible(), true, 'the course map toggle is visible on a phone');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await phonePage.locator('.lp-toc-body').isVisible(), false, 'the map starts folded');
    const narrowMap = await phonePage.evaluate(() => {
      const toc = document.querySelector('.lp-toc');
      const style = toc ? getComputedStyle(toc) : null;
      return style ? style.position : null;
    });
    assert.equal(narrowMap, 'static', 'the folded course map is not sticky on a phone');
    await assertAccessible(phonePage, 'phone list');

    // The phone search keeps a 44 px clear target.
    await phonePage.getByTestId('lp-search').fill('encoder');
    await waitForResultIds(phonePage, encoderHits);
    const clearBox = await phonePage.getByTestId('lp-search-clear').boundingBox();
    assert.ok(
      clearBox && clearBox.width >= 44 && clearBox.height >= 44,
      `the in-field clear button is ${clearBox?.width}x${clearBox?.height} px on a phone, not 44 px`
    );
    await phonePage.getByTestId('lp-search-clear').click();
    await waitForPath(phonePage);

    await toggle.click();
    await phonePage.locator('.lp-toc-body').waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(await phonePage.locator('[data-testid^="lp-district-"]').count(), 21);
    const mapLinkHeights = await phonePage.evaluate(() =>
      [...document.querySelectorAll('.lp-toc-link')].map((link) =>
        Math.round(link.getBoundingClientRect().height)
      )
    );
    assert.equal(mapLinkHeights.length, 21);
    assert.ok(
      mapLinkHeights.every((height) => height >= 44),
      `phone course-map links are ${Math.min(...mapLinkHeights)} px tall, not 44 px`
    );
    await jumpToPart(phonePage, 20, 'phone jump to the last part');
    assert.equal(await phonePage.locator('.lp-toc-body').isVisible(), false, 'jumping folds the map');
    assert.equal(
      await phonePage.evaluate((id) => {
        const row = document.querySelector(`[data-testid="lp-lesson-${id}"]`);
        if (!row) return false;
        const rect = row.getBoundingClientRect();
        return rect.top >= 0 && rect.bottom <= window.innerHeight + 1;
      }, LAST),
      true,
      'the last lesson is in view after a phone jump'
    );

    const targets = await phonePage.evaluate(() => {
      const boxes = (selector) =>
        [...document.querySelectorAll(selector)].map((element) => {
          const rect = element.getBoundingClientRect();
          return { h: rect.height, l: rect.left, r: rect.right };
        });
      return {
        rows: boxes('[data-testid^="lp-lesson-"]'),
        primary: boxes('.lp-primary'),
        secondary: boxes('.lp-secondary'),
      };
    });
    assert.ok(targets.rows.every((box) => box.h >= 44), 'every lesson row is at least 44 px tall');
    assert.ok(
      targets.rows.every((box) => box.l >= -1 && box.r <= 391),
      'every row stays inside the 390 px screen'
    );
    assert.ok(targets.primary.every((box) => box.h >= 44), 'the primary button is at least 44 px');
    assert.ok(targets.secondary.every((box) => box.h >= 44), 'the secondary button is at least 44 px');

    for (const width of [320, 360, 414, 430]) {
      await phonePage.setViewportSize({ width, height: 740 });
      await phonePage.waitForFunction(
        (expected) => Math.abs(window.innerWidth - expected) <= 1,
        width,
        { timeout: 10000 }
      );
      const fit = await phonePage.evaluate(() => {
        const selectors = [
          '.lp-title',
          '.lp-sub',
          '.lp-facts',
          '.lp-next',
          '.lp-search-box',
          '.lp-toc-toggle',
          '.lp-group-head h2',
          '.lp-part-head',
          '.lp-row',
          '.lp-name',
          '.lp-go',
          '.lp-primary',
          '.lp-secondary',
        ];
        const outside = [];
        for (const selector of selectors) {
          for (const element of document.querySelectorAll(selector)) {
            const rect = element.getBoundingClientRect();
            if (rect.width > 0 && (rect.left < -1 || rect.right > window.innerWidth + 1)) {
              outside.push(`${selector}(${Math.round(rect.left)}..${Math.round(rect.right)})`);
              if (outside.length >= 5) break;
            }
          }
        }
        const clippedNames = [...document.querySelectorAll('.lp-name')].filter(
          (element) => element.scrollWidth > element.clientWidth + 1
        ).length;
        return {
          inner: window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          outside,
          clippedNames,
        };
      });
      assert.ok(
        fit.scrollWidth <= fit.inner + 1,
        `at ${width} px the page scrolls sideways (${fit.scrollWidth} > ${fit.inner})`
      );
      assert.deepEqual(fit.outside, [], `at ${width} px page content leaves the frame`);
      assert.equal(fit.clippedNames, 0, `at ${width} px a lesson name is clipped horizontally`);
    }

    await phonePage.setViewportSize({ width: 390, height: 844 });
    await phonePage.waitForFunction(() => Math.abs(window.innerWidth - 390) <= 1, undefined, {
      timeout: 10000,
    });
    await phonePage.evaluate(() => window.scrollTo(0, 0));
    await waitForScrollSettled(phonePage);
    await phonePage.getByTestId('lp-lesson-P.1').click();
    // A phone's runner opens on its own surface switch; the lesson brief is one of those surfaces.
    // The tab and the address are the stable proof that the row landed on its lesson.
    await phonePage.getByTestId('tab-btn-tab-pyodide').waitFor({ state: 'attached', timeout: 30000 });
    assert.equal(
      await phonePage.getByTestId('tab-btn-tab-pyodide').getAttribute('aria-current'),
      'page',
      'the runner must be the open tab'
    );
    assert.equal(await phonePage.locator('[data-testid="learning-path"]').count(), 0);
    assert.equal(new URL(phonePage.url()).searchParams.get('lesson'), 'P.1');
    assert.deepEqual(phoneErrors, [], `the phone page threw: ${phoneErrors.join(' | ')}`);
    await phone.close();

    assert.deepEqual(seededErrors, [], `the seeded page threw: ${seededErrors.join(' | ')}`);
    console.log(
      '[PASS] Lessons: 97 rows in 21 parts, course map jumps, search and clear, row-to-runner with ' +
        'Back scroll restore, progress states, all-verified, phone layout at 320-430 px, axe clean'
    );
  } finally {
    await browser.close();
    if (ownServer) await ownServer.viteServer.close();
  }
}

main().catch((error) => {
  console.error('[FAIL] Lessons page checks failed:', error.message);
  process.exit(1);
});
