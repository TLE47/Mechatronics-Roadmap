#!/usr/bin/env node
/**
 * Real-Browser End-to-End Test Suite for the MechaLab Workbench
 * (`scripts/e2e_browser_workbench.mjs`)
 *
 * Launches a real Vite HTTP server and drives a real Headless Chromium browser
 * via Playwright (`playwright-core`) with Web Worker Pyodide WASM execution to verify:
 * 1. Starter code fails verification (`0 / N Verified`, N read from the page's own tally).
 * 2. Print-only spoofing (`print(expectedOutput)`) passes presentation check but FAILS
 *    Instructor Behavioral Tests and never awards verification — on a beginner lesson and, in 2b,
 *    on a graded exercise whose self-check is appended to the editable program.
 * 3. Invalid Python syntax produces an understandable SyntaxError with line number.
 * 4. Accidental infinite loops (`while True:`) are stopped/recoverable via Worker step/time
 *    limits, Stop button, and Reset Runtime without losing editor code.
 * 5. Correct full solution passes both Instructor Behavioral Tests and Output Presentation
 *    check, awarding `1 / N Verified`.
 * 6. CDN failure (even when running the full solution) never awards verification.
 * 7. Progress survives a full browser reload (`page.reload()`), a plain visit with no query string
 *    reopens the lesson the learner was last on, and the roadmap offers it back as a resume card -
 *    then hands that offer forward to the next unverified lesson once the first is passed, and
 *    names the unfinished edit the editor is holding (which reopening from a plain visit restores)
 *    along with how many of the starter's marked steps it has written, so "continue" always means
 *    forward progress and never a fresh starter.
 * 8. Portfolio export (`buildPortfolioMarkdown` modal preview) contains the exact, strictly
 *    separated completion categories (`Executed & Passed in Pyodide WASM` vs `Self-Marked Complete`).
 * 9. Lesson 08.1 passes only when its four-fault bench grades every repair at target: a repair left
 *    10% short keeps its real 1.20 mm on the card and leaves the lesson unverified.
 * 10. The Tier 3 capstone (`EX.08-capstones.T3.07a`) passes only when its budget bench does: a
 *    zero-order hold charged double a tick keeps its real 42.7 deg margin and leaves it unverified.
 *
 * Every scenario runs on one page and one browser context, so the runtime each scenario needs is
 * shared rather than rebuilt: the scenarios that must start from zero progress clear the workbench's
 * `mechalab*` keys and reload instead of opening a second context, and the runtime is re-booted only
 * where a scenario is *about* the runtime dying (the trace-step limit, the Stop button, a load
 * failure, or the reload that proves persistence). Measured here: a boot is ~1.3-1.9 s and a warm run
 * is ~0.05 s, which is why the number of boots, not the number of runs, is what the suite pays for.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { ISOLATION_HEADERS } from './isolation-headers.mjs';
import { clearBulk, waitForBulk } from './bulk_store_page.mjs';
import { getEditorCode, setEditorCode, waitForEditor } from './editor-code.mjs';
import { createServer } from 'vite';
import { clickToolbar } from './e2e_toolbar.mjs';
import { seedTourSeen } from './tour_seed.mjs';

/**
 * The three stores this suite reads by hand. They are in IndexedDB now (`app/src/bulkStorage.ts`), so a
 * read is one round trip through `bulk_store_page.mjs` rather than a `localStorage.getItem` - and a
 * run's event lands a tick after the UI says it is done, which is what the waits below are for.
 */
const LOG_KEY = 'mechalab.learningLog.v1';
const DRAFTS_KEY = 'mechalab_drafts_v1';
const STUDY_KEY = 'mechalab_study_notes_v1';

/** The one copy of the Start here words, the same file the README block is generated from. */
const START_HERE = JSON.parse(
  fs.readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'app', 'src', 'data', 'startHere.json'),
    'utf8'
  )
);

/**
 * The dev server every workbench suite shares. `scripts/test_workbench.mjs` starts it once and hands
 * the URL to this suite through `E2E_BASE_URL`, so the smoke test, this suite and the built-bundle
 * suite do not each boot their own Vite.
 */
export async function startDevServer(repoRoot = process.cwd()) {
  // The release identity is a `define`, and a server rooted at `app/` finds no project config to read
  // it from. The smoke suite renders the footer through this server and asserts the version the build
  // prints, so the define has to be here rather than passed to a server this suite did not create.
  const { version } = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  const viteServer = await createServer({
    // `configFile` is not optional here. Vite resolves a config from *its root*, and the root below is
    // `app/` — so without this line the project's `vite.config.ts` (at the repository root) was never
    // read, and every suite that drives this server was loading the app **without Tailwind**: no
    // utilities, so no `fixed`, no `min-h-[44px]`, and a page 8002 px tall instead of 2781. The data
    // attributes and the text still worked, which is why nobody noticed until the tour measured a ring
    // against an element and got a `position: static` card 1048 px from the bottom of the screen.
    configFile: path.join(repoRoot, 'vite.config.ts'),
    root: path.join(repoRoot, 'app'),
    define: { __APP_VERSION__: JSON.stringify(version) },
    // Cross-origin isolation is what gives the page a SharedArrayBuffer, and without it the
    // interrupt-based Stop cannot exist. The production host is GitHub Pages, which cannot send
    // headers; `app/public/sw.js` covers that, and every local server sends them here.
    server: { port: 0, host: '127.0.0.1', headers: ISOLATION_HEADERS },
    logLevel: 'error',
  });
  // Fail here, not at whichever assertion first asks where something is: a server that lost the config
  // still serves every data attribute and every word of text, and the suite then measures an unstyled
  // page that looks, from the outside, exactly like a bug in the app.
  if (!viteServer.config.plugins.some((plugin) => plugin.name.includes('tailwind'))) {
    throw new Error(
      'startDevServer loaded no Tailwind plugin: the app would be served unstyled and every geometry check would lie'
    );
  }
  await viteServer.listen();
  const address = viteServer.httpServer?.address();
  const port = typeof address === 'object' && address ? address.port : 4173;
  // The base comes from the config: `/` for `serve`, `/Mechatronics-Roadmap/` only for `build`. Hard-coding
  // the Pages path here meant the suites asked for a path the dev server only answered through its SPA
  // fallback, which is another way the missing config went unnoticed.
  const base = viteServer.config.base || '/';
  return { viteServer, baseUrl: `http://127.0.0.1:${port}${base}` };
}

export function resolveChromiumExecutable() {
  if (
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH &&
    fs.existsSync(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH)
  ) {
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }
  try {
    const defaultPath = chromium.executablePath();
    if (defaultPath && fs.existsSync(defaultPath)) {
      return defaultPath;
    }
  } catch {
    // fallback to search paths below
  }

  const candidatePaths = [
    '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell',
    '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    // A developer machine without the downloaded Playwright browsers still has a Chrome.
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ];
  for (const p of candidatePaths) {
    if (fs.existsSync(p)) return p;
  }

  // Search the installed cache; a local setup may place it somewhere other than Playwright's
  // versioned executable path, while CI's install leaves it in the default cache.
  const cacheRoots = [process.env.PLAYWRIGHT_BROWSERS_PATH, '/ms-playwright'].filter(
    (root) => root && fs.existsSync(root)
  );
  for (const root of cacheRoots) {
    for (const entry of fs.readdirSync(root)) {
      const sub1 = path.join(root, entry, 'chrome-headless-shell-linux64', 'chrome-headless-shell');
      if (fs.existsSync(sub1)) return sub1;
      const sub2 = path.join(root, entry, 'chrome-linux64', 'chrome');
      if (fs.existsSync(sub2)) return sub2;
    }
  }
  return undefined;
}

/** The N in the page's own `k / N Verified` tally; the registry grows with every graded exercise. */
async function readTally(page) {
  const text = (await page.getByTestId('runner-verified-count').textContent())?.trim() ?? '';
  const match = text.match(/^(\d+)\s*\/\s*(\d+)\s+Verified$/);
  assert.ok(match, `The verified tally must read "N / M Verified", got: ${text}`);
  return Number(match[2]);
}

/**
 * The workflow paper follows the pane area's bottom grip.
 *
 * The grip writes `--pane-body-h` on the body, and that is the paper's ceiling once a learner has
 * used it; the old fixed 70 vh cap pinned the paper there instead, so the grip moved the panes and
 * left the diagram behind. This drags the grip up and back down and insists the paper goes with it,
 * then that the paper stays a bounded box at every size rather than a page that grows, and that a
 * resize scales the drawing with it: the 24 cards are 1:1 and scroll at life size, and a re-fit puts
 * them inside the paper at a scale that follows its height.
 *
 * A resize re-fits the view now, the default 100% one included, so "the cards always scroll" is no
 * longer the invariant - that was the old lens, where only a view that had been fitted moved. What has
 * to hold is that the paper fills the pane area and its content lives inside it: at 100% that means a
 * scroll box, and at a fit that means a drawing exactly the size of the paper.
 */
export async function assertWorkflowCanvasFollowsGrip(page) {
  const read = () =>
    page.evaluate(() => {
      const body = document.querySelector('[data-testid="editor-panes"]');
      const canvas = document.querySelector('[data-testid="workflow-canvas"]');
      const grid = document.querySelector('[data-testid="workflow-canvas-grid"]');
      const title = document.querySelector('[data-testid="workflow-node-title-0"]');
      const transform = grid ? getComputedStyle(grid).transform : 'none';
      const scale = transform && transform !== 'none' ? Number(transform.split('(')[1].split(',')[0]) : 1;
      const box = canvas?.getBoundingClientRect();
      return {
        body: body ? body.getBoundingClientRect().height : null,
        canvas: canvas ? canvas.clientHeight : null,
        scroll: canvas ? canvas.scrollHeight : null,
        top: box ? box.top : null,
        viewport: window.innerHeight,
        resized: Boolean(body?.hasAttribute('data-pane-resized')),
        cards: document.querySelectorAll('[data-node-id]').length,
        // The lens the paper is drawn at, and the pixel height of one card's title: a resize has to
        // move both, because the text is part of the drawing.
        scale,
        title: title ? title.getBoundingClientRect().height : null,
      };
    });

  /**
   * Press the grip where the page has held it for a frame, then drag it. The body can be taller
   * than the window, so the grip starts below the fold: center it with an instant scroll (the page
   * scrolls smoothly, and coordinates read during that motion point at where the bar used to be),
   * then wait for the box to stop moving and for the grip to be the topmost element under the
   * pointer, because a transient overlay would take the press instead.
   */
  const dragGrip = async (travel) => {
    await page.evaluate(() => {
      document
        .querySelector('[data-testid="pane-divider-bottom"]')
        ?.scrollIntoView({ block: 'center', behavior: 'instant' });
    });
    await page.waitForFunction(
      () => {
        const element = document.querySelector('[data-testid="pane-divider-bottom"]');
        if (!element) return false;
        const box = element.getBoundingClientRect();
        const previous = window.__gripBox;
        window.__gripBox = { x: box.x, y: box.y };
        return (
          previous !== undefined &&
          Math.abs(previous.x - box.x) < 1 &&
          Math.abs(previous.y - box.y) < 1 &&
          box.top >= 0 &&
          box.bottom <= window.innerHeight
        );
      },
      undefined,
      { timeout: 10000 }
    );
    const box = await page.getByTestId('pane-divider-bottom').boundingBox();
    assert.ok(box, 'the pane area has no bottom grip to drag');
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const onGrip = await page
      .waitForFunction(
        ({ px, py }) => {
          const element = document.elementFromPoint(px, py);
          return element?.closest('[data-testid="pane-divider-bottom"]') ? true : null;
        },
        { px: x, py: y },
        { timeout: 5000, polling: 100 }
      )
      .then((handle) => handle.jsonValue())
      .catch(() => false);
    assert.ok(onGrip, `the pointer at (${Math.round(x)}, ${Math.round(y)}) must hit the grip`);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + travel, { steps: 12 });
    await page.mouse.up();
    await page.waitForTimeout(300);
  };

  const before = await read();
  assert.equal(before.cards, 24, 'the grip check measures the 24 cards the cap check left standing');
  assert.equal(before.resized, false, 'a pane area nobody has dragged must not start resized');
  assert.ok(
    Math.abs(before.canvas - before.viewport * 0.7) <= 4,
    `at rest the paper is 70% of the window, but it was ${before.canvas} of ${before.viewport}`
  );
  assert.ok(before.scroll > before.canvas + 100, 'the 24 cards are already a scroll box at rest');
  assert.equal(before.scale, 1, 'the paper opens at life size, before any resize has re-fitted it');

  /**
   * The paper is a box: a fit fits inside it, and (while it owns its pane) it fills that pane's area.
   *
   * Reset returns the panes to their default split, where the workflow paper shares the column with
   * the other panes, so the fill relation is checked where the pane has just been dragged instead.
   */
  const assertBoundedPaper = (state, label, { fills = true } = {}) => {
    if (fills)
      assert.ok(
        state.canvas >= state.body - 12 && state.canvas <= state.body,
        `${label}: the paper must fill the ${Math.round(state.body)}px pane area, but it was ${state.canvas}px`
      );
    // A fit may now draw larger than life (`FIT_MAX_SCALE`) as well as smaller, so "fitted" is any
    // lens that is not 1:1 rather than only one below life size.
    if (Math.abs(state.scale - 1) > 0.002) {
      // The spacer reserves the paper's extents, which keep 48 px of air right of the last card and
      // 40 px under it for a frame's name chip; a fit frames the cards, so that air is what is left
      // over once the drawing is scaled to fit. Anything more than it means the fit did not happen.
      assert.ok(
        state.scroll <= state.canvas + 60,
        `${label}: a view fitted at ${state.scale.toFixed(2)} must fit inside the paper (${state.scroll} vs ${state.canvas})`
      );
    } else {
      assert.ok(
        state.scroll > state.canvas,
        `${label}: at 100% the 24 cards must scroll inside the paper (${state.scroll} vs ${state.canvas})`
      );
    }
  };

  // Pulling the bottom edge up trims the pane area. The paper has to take the new height: on the
  // first touch that lifts the 70% cap, which is the whole point of the fix.
  await dragGrip(-200);
  const trimmed = await read();
  assert.equal(trimmed.resized, true, 'dragging the grip must mark the pane area as resized');
  assert.ok(trimmed.body < before.body - 150, `the grip must trim the pane area (${trimmed.body} vs ${before.body})`);
  assert.ok(
    trimmed.canvas > before.canvas + 100,
    `the first grip touch must lift the 70% cap and let the paper fill the pane (${trimmed.canvas} vs ${before.canvas})`
  );
  assert.ok(
    trimmed.canvas >= trimmed.body - 12 && trimmed.canvas <= trimmed.body,
    `the paper must fill the ${Math.round(trimmed.body)}px pane area, but it was ${trimmed.canvas}px`
  );
  assertBoundedPaper(trimmed, 'after the first grip touch');
  // The point of a lens that follows the pane: the drawing and its text move with it, with no press
  // of Fit in between. At 100% the 24 cards are taller than the taller paper, so this trim re-fits
  // them, and both the scale and the rendered title shrink with it.
  assert.ok(
    trimmed.scale < before.scale - 0.05,
    `a resize must scale the drawing before Fit is pressed (${trimmed.scale} vs ${before.scale})`
  );
  assert.ok(
    trimmed.title < before.title - 0.5,
    `a resize must scale the diagram's text (${trimmed.title}px vs ${before.title}px)`
  );

  // Further up is a smaller pane area, and a smaller diagram with it.
  await dragGrip(-400);
  const shrunk = await read();
  assert.ok(
    shrunk.canvas < trimmed.canvas - 250,
    `trimming 400px more must shrink the paper (${shrunk.canvas} vs ${trimmed.canvas})`
  );
  assert.ok(shrunk.canvas >= shrunk.body - 12, `the paper must still fill the pane (${shrunk.canvas} of ${shrunk.body})`);
  assertBoundedPaper(shrunk, 'after shrinking the pane');
  assert.ok(
    shrunk.title < trimmed.title,
    `a smaller paper must draw smaller text (${shrunk.title}px vs ${trimmed.title}px)`
  );

  // And back down grows both again, without passing the grip's own ceiling.
  await dragGrip(300);
  const grown = await read();
  assert.ok(
    grown.canvas > shrunk.canvas + 200,
    `putting the pane back must grow the paper (${grown.canvas} vs ${shrunk.canvas})`
  );
  assertBoundedPaper(grown, 'after growing the pane again');
  assert.ok(
    grown.title > shrunk.title,
    `a bigger paper must draw bigger text (${grown.title}px vs ${shrunk.title}px)`
  );

  // Reset hands the body back to its default floor, and the paper with it.
  await page.getByTestId('btn-pane-reset').click();
  await page.waitForTimeout(300);
  const reset = await read();
  assert.equal(reset.resized, false, 'Reset size must clear the dragged pane area');
  assert.ok(
    Math.abs(reset.canvas - before.canvas) <= 3,
    `Reset must put the paper back to ${before.canvas}px, not ${reset.canvas}px`
  );
  assertBoundedPaper(reset, 'after Reset size', { fills: false });
  assert.equal(reset.canvas, before.canvas, 'Reset size must give the paper back its born height');
}

/**
 * `baseUrl` is the already-running dev server (from `startDevServer`, via `E2E_BASE_URL`, or passed
 * by the combined runner). Without one this suite starts and closes its own, so `npm run test:e2e`
 * keeps working on its own.
 */
export async function runRealBrowserE2ETests({ baseUrl: externalBaseUrl } = {}) {
  const repoRoot = process.cwd();
  const own = externalBaseUrl ? null : await startDevServer(repoRoot);
  const baseUrl = externalBaseUrl
    ? externalBaseUrl.replace(/\/*$/, '/')
    : own.baseUrl;

  const executablePath = resolveChromiumExecutable();
  const browser = await chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    headless: true,
  });

  try {
    const context = await browser.newContext();
    // The predict-first gate has its own suite (`test:e2e:predict`); the runs in this one are about
    // the verdicts that follow a run, so the prompt is switched off here rather than answered 20 times.
    await context.addInitScript(() => {
      window.__mechalabPredictFirst = false;
    });
    // This suite is a returning visitor: it drives the workbench, and a first-run coach mark fixed over
    // the toolbar would swallow the header and toolbar presses it makes throughout.
    await seedTourSeen(context);
    const page = await context.newPage();

    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });

    // 0. The landing screen opens with the README's Start here block, and its Lesson 1 link is the
    //    same page the README links, so the two doors agree on the first thing to do.
    const startHere = page.getByTestId('start-here');
    await startHere.waitFor({ timeout: 15000 });
    const startHereText = await startHere.innerText();
    assert(
      startHereText.includes(START_HERE.heading),
      "the landing screen must open with the README's Start here heading"
    );
    // A newcomer meets the word "MechaLab" in the wordmark and nowhere explained; the block has to
    // say what it is and when a lesson expects them to be in it, in the words the README uses.
    assert(
      startHereText.includes(START_HERE.definition) && startHereText.includes(START_HERE.note),
      `the landing block must define MechaLab and say when to use it; got: ${startHereText}`
    );
    assert.equal(
      await page.getByTestId('start-here-lesson-link').getAttribute('href'),
      'https://github.com/TLE47/Mechatronics-Roadmap/blob/main/track-p/P.1-variables-and-data-types.md',
      'the Start here link must open the same Lesson 1 page the README links'
    );
    // Two doors, two verbs: the reading link leaves for GitHub, and the button stays to run the
    // same lesson here. Clicking it must not navigate away from the workbench.
    const runHere = page.getByTestId('btn-start-here-run');
    assert(
      (await runHere.innerText()).includes('Run Lesson 1 here'),
      'the Start here button must say that it runs the lesson here, not that it reads it'
    );
    await runHere.click();
    assert.equal(
      new URL(page.url()).pathname,
      new URL(baseUrl).pathname,
      'the run-here button must not navigate to GitHub'
    );
    await page.getByTestId('lesson-item-P.1').waitFor({ timeout: 5000 });
    assert.equal(
      await page.getByTestId('link-lesson-page').getAttribute('href'),
      'https://github.com/TLE47/Mechatronics-Roadmap/blob/main/track-p/P.1-variables-and-data-types.md',
      "the runner's reading link must point at the selected lesson's own page"
    );

    // 0b. The header's trays are icons below 1536 px, so a control's name arrives on hover — and on
    //     focus, for a keyboard. One bubble, drawn only where the label is not written on the button,
    //     kept on its control by a scroll, and not drawn at all above 1536 px.
    const themeButton = page.getByTestId('btn-theme-toggle');
    const themeTip = await themeButton.getAttribute('data-tip');
    assert.match(themeTip ?? '', /^Theme\b/, 'the theme control must name itself in its tooltip');
    await themeButton.hover();
    await page.getByTestId('header-tip').waitFor({ state: 'visible', timeout: 3000 });
    assert.equal(
      (await page.getByTestId('header-tip').innerText()).trim(),
      themeTip,
      'hovering an icon-only control must show its name'
    );
    const [tipBox, buttonBox] = await Promise.all([
      page.getByTestId('header-tip').boundingBox(),
      themeButton.boundingBox(),
    ]);
    assert.ok(
      tipBox && buttonBox && tipBox.y >= buttonBox.y + buttonBox.height - 1,
      'the bubble must hang below the control it names, not over it'
    );
    assert.ok(
      tipBox && buttonBox && Math.abs(tipBox.x + tipBox.width / 2 - (buttonBox.x + buttonBox.width / 2)) < 40,
      'the bubble must be centred on its control'
    );
    await page.mouse.move(4, 420);
    await page.getByTestId('header-tip').waitFor({ state: 'detached', timeout: 3000 });
    // A scroll moves the bubble with its control rather than stranding it: the header is sticky, so
    // the name stays under the button it belongs to.
    await themeButton.hover();
    await page.getByTestId('header-tip').waitFor({ state: 'visible', timeout: 3000 });
    await page.mouse.wheel(0, 120);
    await page.waitForTimeout(200);
    const afterScroll = await page.getByTestId('header-tip').boundingBox();
    assert.ok(
      afterScroll && buttonBox && afterScroll.y >= buttonBox.y + buttonBox.height - 1,
      'a scroll must leave the bubble on the control it names'
    );
    // A keyboard bubble belongs to the focus until the Escape ends it.
    await themeButton.focus();
    assert.equal(
      (await page.getByTestId('header-tip').innerText()).trim(),
      themeTip,
      'focus must name the control too, not only the pointer'
    );
    await page.keyboard.press('Escape');
    await page.getByTestId('header-tip').waitFor({ state: 'detached', timeout: 3000 });
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.waitForTimeout(250);
    await themeButton.hover();
    await page.waitForTimeout(250);
    assert.equal(
      await page.getByTestId('header-tip').count(),
      0,
      'a control whose label is written on it must not grow a bubble'
    );
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.waitForTimeout(250);
    // Leave the page where the rest of the suite expects it.
    await page.evaluate(() => window.scrollTo(0, 0));
    console.log('  ok an icon-only header control names itself on hover and on focus');

    // 0c. A page's callout links `?lesson=<id>`, so that address has to open the workbench on that
    //     entry. Without this the callout's link is only the workbench's front door again, and the
    //     reader is back to searching for the id the page just handed them.
    const deepPage = await context.newPage();
    await deepPage.goto(`${baseUrl}?lesson=EX.05-control.T2.05a`, { waitUntil: 'domcontentloaded' });
    await waitForEditor(deepPage, undefined, 15000);
    assert(
      (await deepPage.getByTestId('link-lesson-page').getAttribute('href'))?.endsWith(
        '/exercises/05-control.T2.05a/solution.py'
      ),
      `?lesson=EX.05-control.T2.05a must open that exercise's own editor entry, not the default one`
    );
    assert.equal(
      new URL(deepPage.url()).search,
      '?lesson=EX.05-control.T2.05a',
      'the deep link must survive the load, so the address still names the lesson on screen'
    );
    // Picking another entry writes the address too: a URL copied after browsing reopens what is open.
    await deepPage.getByTestId('lesson-item-P.7').click();
    assert.equal(
      new URL(deepPage.url()).search,
      '?lesson=P.7',
      'selecting a lesson must put it in the address bar, or a copied URL reopens the old one'
    );
    // An id the registry does not list never opens an empty editor. It falls back to the lesson the
    // learner was last on - here P.7, chosen just above - and only to Lesson 1 when nothing is
    // remembered: a broken link is not evidence that they wanted to start over (`src/lastLesson.ts`).
    await deepPage.goto(`${baseUrl}?lesson=NOT.A.LESSON`, { waitUntil: 'domcontentloaded' });
    await waitForEditor(deepPage, undefined, 15000);
    const unknownIdMeta = (await deepPage.getByTestId('lesson-meta').textContent()) ?? '';
    assert(
      unknownIdMeta.includes('Lesson P.7'),
      `an unknown ?lesson= id must resume the last lesson (P.7), not blank the editor; got: ${unknownIdMeta}`
    );
    await deepPage.close();
    console.log('  ok ?lesson= opens the named entry, follows the editor, and ignores unknown ids');

    // 0a. A first-time visitor lands on Step 1 with a guide that explains the editor, runs the
    //    starter for them, and turns the failure into a "what to fix" line. This is the whole
    //    first lesson without the README: the assertions are what a newcomer can actually see.
    await page.getByTestId('first-lesson-guide').waitFor({ timeout: 15000 });
    assert(
      (await page.getByTestId('first-lesson-guide').innerText()).includes('Lesson P.1'),
      'the first-lesson guide must name Lesson P.1'
    );
    await page.getByTestId('btn-guide-run').click();
    await page.getByTestId('status-behavior-failed').waitFor({ timeout: 45000 });
    const fixLine = await page.getByTestId('guide-what-to-fix').innerText();
    assert(
      fixLine.includes('Expected') && fixLine.includes('got'),
      `the guide must say what to fix using the check's own expected/got line; got: ${fixLine}`
    );
    // 0a-i. The failing check names its own hint. The card under the badges says which check is red
    //       and which rung answers it, and opening that rung from the card opens *one* rung: the
    //       formula block below it is the near-solution, so it waits for a run after the nudge.
    const behaviourCard = page.getByTestId('check-failure-behaviour');
    await behaviourCard.waitFor({ timeout: 5000 });
    const behaviourCardText = await behaviourCard.innerText();
    assert(
      behaviourCardText.includes('Behavioural check failed'),
      `the card must name the check that failed; got: ${behaviourCardText}`
    );
    assert(
      behaviourCardText.includes('Hint 1'),
      `the failing check must name the rung that answers it; got: ${behaviourCardText}`
    );
    await page.getByTestId('btn-check-hint-behaviour').click();
    assert(
      await page.getByTestId('hint-for-check').isVisible(),
      'the rung a check points at must be marked where the hint is read'
    );
    const nudgeHintButton = page.getByTestId('btn-reveal-hint');
    assert(
      await nudgeHintButton.isDisabled(),
      'opening the nudge from a check must not open the formula block with it'
    );
    assert.equal(
      (await nudgeHintButton.innerText()).trim(),
      'Run again to unlock Hint 2',
      'Hint 2 must be earned by an attempt after the nudge, not by the run already on screen'
    );
    assert.equal(
      await page.getByText('Hint 2:', { exact: false }).count(),
      0,
      'exactly one rung may be on screen after a check opens its hint'
    );
    // The guide's own hint control still works, and now reports the open rung instead of offering it.
    await page.getByTestId('btn-guide-hint').click();
    assert.equal(
      (await page.getByTestId('btn-guide-hint').innerText()).trim(),
      'Hint 1 is open below',
      'the guide must not present a rung as unopened when the check card already opened it'
    );
    // A traceback's useful line is the last one, not its first: the guide must still say what to fix.
    await setEditorCode(page, 'def broken(\n    return 1\n');
    await page.getByTestId('btn-guide-run').click();
    await page.getByTestId('guide-what-to-fix').waitFor({ timeout: 45000 });
    assert(
      (await page.getByTestId('guide-what-to-fix').innerText()).includes('SyntaxError'),
      'the guide must surface the SyntaxError line for a broken starter edit'
    );
    await clickToolbar(page, 'btn-reset-starter');

    // 0b. Every lesson gets its own brief, not just P.1: P.2 must name its own first hole, and
    //     hiding P.2 must not hide P.3's brief.
    await page.getByTestId('lesson-item-P.2').click();
    await page.getByTestId('first-lesson-guide').waitFor({ timeout: 5000 });
    const p2Guide = await page.getByTestId('first-lesson-guide').innerText();
    assert(
      p2Guide.includes('Lesson P.2') && p2Guide.includes('new_pos_m'),
      `the P.2 guide must name P.2 and its first starter hole; got: ${p2Guide}`
    );
    // 0b. Hint 1 is open without a run. Hint 2 is nearly the full fix, so it stays locked until
    //     the learner has actually run the lesson once - reading it first is not an attempt.
    await page.getByTestId('btn-reveal-hint').click();
    const nextHintButton = page.getByTestId('btn-reveal-hint');
    assert(
      await nextHintButton.isDisabled(),
      'Hint 2 must stay locked until the learner has run the lesson'
    );
    assert(
      (await nextHintButton.innerText()).includes('Run to unlock Hint 2'),
      'the locked hint control must say that a run unlocks it'
    );
    await page.getByTestId('btn-guide-run').click();
    await page.getByTestId('status-behavior-failed').waitFor({ timeout: 45000 });
    await page.waitForFunction(
      () => {
        const button = document.querySelector('[data-testid="btn-reveal-hint"]');
        return button && !button.disabled;
      },
      null,
      { timeout: 5000 }
    );
    assert.equal(
      (await nextHintButton.innerText()).trim(),
      'Reveal Hint 2',
      'a completed run must unlock Hint 2'
    );
    await nextHintButton.click();
    assert(
      await page.getByText('new_pos_m = start_pos_m', { exact: false }).first().isVisible(),
      'Hint 2 must open as the code-block hint it is documented as'
    );
    // Hint 2 is the ladder's last rung on every page: opening it must not offer, or open, a third.
    assert.equal(
      await page.getByTestId('btn-reveal-hint').count(),
      0,
      'opening the last rung must not leave a control that opens another - a hint never cascades'
    );
    await page.getByTestId('btn-guide-dismiss').click();
    await page.getByTestId('first-lesson-guide').waitFor({ state: 'detached', timeout: 5000 });
    await page.getByTestId('lesson-item-P.3').click();
    await page.getByTestId('first-lesson-guide').waitFor({ timeout: 5000 });
    assert(
      (await page.getByTestId('first-lesson-guide').innerText()).includes('Lesson P.3'),
      'hiding P.2\'s guide must not hide P.3\'s guide'
    );

    // Open the Run Python Lessons tab
    await page.getByTestId('tab-btn-tab-pyodide').click();

    // The five track-filter chips must stay inside the lesson list's own card. They once shared a
    // line with the count and ran ~200px past the card, where the editor's opaque background hid
    // them: nothing scrolled them into view, because the page itself never scrolls sideways.
    const filters = await page.evaluate(() => {
      const card = document.querySelector('[data-testid="lesson-list-card"]');
      const group = document.querySelector('[data-testid="track-filters"]');
      if (!card || !group) return null;
      const cardBox = card.getBoundingClientRect();
      return {
        cardRight: Math.round(cardBox.right),
        overflow: group.scrollWidth - group.clientWidth,
        escaped: [...group.querySelectorAll('button')]
          .map((chip) => ({ label: chip.textContent?.trim() ?? '', box: chip.getBoundingClientRect() }))
          .filter(({ box }) => box.right > cardBox.right + 1 || box.bottom > cardBox.bottom + 1)
          .map(({ label, box }) => `${label} to ${Math.round(box.right)}px`),
      };
    });
    assert(filters, 'the lesson list must expose its card and its track filters');
    assert.equal(
      filters.escaped.length,
      0,
      `every track-filter chip must stay inside the lesson list card (card ends at ${filters.cardRight}px); ` +
        `escaped: ${filters.escaped.join(', ')}`
    );
    assert(
      filters.overflow <= 0,
      `the track-filter row must not overflow its column, but it does by ${filters.overflow}px`
    );

    await page.getByTestId('lesson-item-P.6').click();

    // The registry grows with every graded exercise, so the total is read from the page rather than
    // written here: a hard-coded 49 is how this suite would go red whenever a package was added.
    const TOTAL = await readTally(page);
    const verified = (n) => `${n} / ${TOTAL} Verified`;
    const marked = (n) => `${n} / ${TOTAL} Marked`;

    assert.equal(
      (await page.getByTestId('runner-verified-count').textContent())?.trim(),
      verified(0),
      `Initial verified count must be ${verified(0)}`
    );

    // 1. Starter code fails verification (caught by Instructor Behavioral Tests / assertions)
    await page.getByTestId('btn-run-verify').click();
    await page.getByTestId('status-behavior-failed').waitFor({ timeout: 30000 });
    assert(
      (await page.getByTestId('badge-behavior-check').textContent())?.includes('FAILED'),
      'Starter code must fail Instructor Behavioral Tests'
    );
    assert.equal(
      (await page.getByTestId('runner-verified-count').textContent())?.trim(),
      verified(0),
      `Starter code must fail and keep verified count at ${verified(0)}`
    );

    // 1b. The learning log is written by the UI itself, and a failed run keeps the first failing line
    //     — the record a friction report is built from. Nothing leaves the browser to prove this.
    const logged = await waitForBulk(page, LOG_KEY, (events) =>
      Array.isArray(events) && events.some((e) => e.kind === 'run' && e.lesson === 'P.6')
    );
    assert.ok(
      logged.some((e) => e.kind === 'lesson_open' && e.lesson === 'P.6'),
      'the learning log must record the lesson open'
    );
    const failedRun = logged.find((e) => e.kind === 'run' && e.lesson === 'P.6');
    assert.ok(failedRun, 'the learning log must record the run');
    assert.equal(failedRun.outcome, 'behavior_failed', 'a failed run must record its outcome');
    assert.ok(failedRun.fail && failedRun.fail.length > 0, 'a failed run must record its first failing line');
    assert.ok(typeof failedRun.ms === 'number', 'a run must record how long it took');

    // 2. Print-only spoofing passes presentation check but FAILS Instructor Behavioral Tests
    const expectedText = await page.getByTestId('pre-expected-stdout').textContent();
    const spoofedPython = `print(${JSON.stringify((expectedText || '').trim())})\n`;
    await setEditorCode(page, spoofedPython);
    await page.getByTestId('btn-run-verify').click();
    await page.waitForFunction(
      () => {
        const outBadge = document.querySelector('[data-testid="badge-output-check"]');
        const behBadge = document.querySelector('[data-testid="badge-behavior-check"]');
        return (
          outBadge?.textContent?.includes('MATCHED') &&
          behBadge?.textContent?.includes('FAILED')
        );
      },
      { timeout: 15000 }
    );
    await page.getByTestId('status-behavior-failed').waitFor({ timeout: 5000 });

    const behaviorBadgeSpoof = await page.getByTestId('badge-behavior-check').textContent();
    const outputBadgeSpoof = await page.getByTestId('badge-output-check').textContent();
    assert(
      behaviorBadgeSpoof?.includes('FAILED'),
      `Print-only spoof must fail behavior check, got: ${behaviorBadgeSpoof}`
    );
    assert(
      outputBadgeSpoof?.includes('MATCHED'),
      `Print-only spoof should match presentation check while failing behavior check, got: ${outputBadgeSpoof}`
    );
    assert.equal(
      (await page.getByTestId('runner-verified-count').textContent())?.trim(),
      verified(0),
      'Print-only spoof must NEVER award lesson verification'
    );

    // 2b. The same spoof on graded exercise entries, where the grader is the package's own
    // `selfcheck.py` executed from the registry. The appended copy is visible and learner-editable,
    // so printing its PASS line must satisfy the presentation check and fail the behavioural one.
    // One Tier 2 entry and one Tier 3 entry: a beginner meets the Tier 2 grader first, and the two
    // tiers' packages are generated the same way, so a Tier 3-only case would not notice a Tier 2
    // regression in how the self-check is attached.
    for (const exerciseLesson of ['EX.02-mechanics.T2.02a', 'EX.05-control.T3.05a']) {
      await page.getByTestId(`lesson-item-${exerciseLesson}`).scrollIntoViewIfNeeded();
      await page.getByTestId(`lesson-item-${exerciseLesson}`).click();
      await page.waitForFunction(
        (key) =>
          (window.__mechalabEditors?.[key]?.get() ?? '').includes('NotImplementedError'),
        'editor-main',
        { timeout: 15000 }
      );
      const exerciseExpectedText = await page.getByTestId('pre-expected-stdout').textContent();
      assert.match(
        exerciseExpectedText ?? '',
        /SELF-CHECK PASS/,
        `${exerciseLesson} must publish its self-check PASS line as the expected output`
      );
      await setEditorCode(page, `print(${JSON.stringify((exerciseExpectedText || '').trim())})\n`);
      await page.getByTestId('btn-run-verify').click();
      await page.waitForFunction(
        () => {
          const outBadge = document.querySelector('[data-testid="badge-output-check"]');
          const behBadge = document.querySelector('[data-testid="badge-behavior-check"]');
          return (
            outBadge?.textContent?.includes('MATCHED') &&
            behBadge?.textContent?.includes('FAILED')
          );
        },
        { timeout: 30000 }
      );
      await page.getByTestId('status-behavior-failed').waitFor({ timeout: 5000 });
      assert.equal(
        (await page.getByTestId('runner-verified-count').textContent())?.trim(),
        verified(0),
        `Printing ${exerciseLesson}'s PASS line must never verify a graded exercise`
      );
    }

    // Back to P.6: the steps below load its solution and expect it in the portfolio export.
    await page.getByTestId('lesson-item-P.6').click();

    // 3. Invalid Python syntax produces an understandable error
    await setEditorCode(page, 'def broken_syntax(\n    x = \n');
    await page.getByTestId('btn-run-verify').click();
    await page.getByTestId('status-execution-error').waitFor({ timeout: 15000 });
    const syntaxErrOut = await page.getByTestId('pre-actual-stdout').textContent();
    assert(
      syntaxErrOut?.includes('SyntaxError'),
      `Invalid Python must produce an understandable SyntaxError, got: ${syntaxErrOut}`
    );
    assert.equal(
      (await page.getByTestId('runner-verified-count').textContent())?.trim(),
      verified(0),
      'Invalid Python must never award verification'
    );
    // 3a. The failure is read, not only printed: the card names the line and offers to put the cursor
    //     on it. `def broken_syntax(` is line 1 and `    x = ` line 2, so the frame must be one of the
    //     two, and pinning it exactly is what makes the button worth having.
    const syntaxCard = page.getByTestId('traceback-card');
    await syntaxCard.waitFor({ timeout: 15000 });
    const syntaxFrame = (await page.getByTestId('traceback-frame').textContent())?.trim() ?? '';
    const syntaxLine = Number(syntaxFrame.match(/line (\d+)/)?.[1]);
    assert.ok(
      syntaxLine === 1 || syntaxLine === 2,
      `the card must name the line the syntax error is on; it said: ${syntaxFrame}`
    );
    await page.getByTestId('btn-reveal-error-line').click();
    const cursor = await page.evaluate((line) => {
      const bridge = window.__mechalabEditors['editor-main'];
      const text = bridge.get();
      const start = text.split('\n').slice(0, line - 1).join('\n').length + (line > 1 ? 1 : 0);
      return { at: bridge.getCursor(), start };
    }, syntaxLine);
    assert.equal(cursor.at, cursor.start, 'Show line N must put the cursor at the start of that line');
    assert.match(
      (await page.getByTestId('error-index-missing').textContent()) ?? '',
      /docs\/ERROR_EXPLAINER\.md/,
      'a SyntaxError is not one of the index entries, and the card must say so instead of guessing'
    );
    console.log(`  ok a syntax error names line ${syntaxLine}, moves the cursor there, and is honest about the index`);

    // 3b. A runtime error is parsed for frames, and a failure the page does document is matched: the
    //     ZeroDivisionError entry names only the class, so it must be claimed; a NameError is not in the
    //     index at all, and claiming an entry for it would be the wrong diagnosis offered confidently.
    await setEditorCode(page, 'print(1 / 0)\n');
    await page.getByTestId('btn-run-verify').click();
    await page.getByTestId('status-execution-error').waitFor({ timeout: 15000 });
    await page.getByTestId('error-index-entry').waitFor({ timeout: 15000 });
    assert.match(
      (await page.getByTestId('traceback-exception').textContent()) ?? '',
      /ZeroDivisionError: division by zero/,
      'the card must carry the exception line, not the traceback header'
    );
    assert.match(
      (await page.getByTestId('traceback-frame').textContent()) ?? '',
      /line 1/,
      'a top-level division by zero is on line 1 of the learner’s file'
    );
    assert.match(
      (await page.getByTestId('error-index-entry').textContent()) ?? '',
      /#3 ·/,
      'ZeroDivisionError must match the explainer entry that names the class'
    );
    assert.ok(
      (await page.getByTestId('error-index-check').count()) >= 2,
      'the matched entry must bring the page’s own check-first list, not only its title'
    );
    console.log('  ok a ZeroDivisionError names its line and brings the index entry that answers it');

    await setEditorCode(page, 'print(undefined_name)\n');
    await page.getByTestId('btn-run-verify').click();
    await page.getByTestId('error-index-missing').waitFor({ timeout: 15000 });
    assert.match(
      (await page.getByTestId('traceback-exception').textContent()) ?? '',
      /NameError: name 'undefined_name' is not defined/,
      'the card must print Python’s own words for a failure the index does not cover'
    );
    console.log('  ok a NameError is named by the card and left outside the index');

    // 3c. Ask for help: the failed run as one message. The report is offered only after a run that
    //     did not pass, it says what the card says, and the two doors are a clipboard write and
    //     GitHub's own new-issue form — nothing leaves the page until the learner sends it.
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
      origin: new URL(baseUrl).origin,
    });
    const askHelp = page.getByTestId('btn-ask-help');
    await askHelp.waitFor({ timeout: 5000 });
    await askHelp.click();
    await page.getByTestId('help-sheet').waitFor({ timeout: 5000 });
    const reportText = (await page.getByTestId('help-preview').innerText()).replace(/\s+/g, ' ');
    assert.match(reportText, /# Stuck on P\.\d+ · /, `the report must name the lesson; read: ${reportText.slice(0, 160)}`);
    assert.ok(
      reportText.includes("NameError: name 'undefined_name' is not defined"),
      'the report must carry Python\u2019s own last line'
    );
    assert.ok(reportText.includes('print(undefined_name)'), 'the report must carry the code that failed');
    assert.match(reportText, /\*\*Verdict:\*\* ERROR · Syntax \/ Runtime Error/, reportText.slice(0, 200));
    assert.match(
      reportText,
      /Hints opened:\*\* \d+ of \d+/,
      'it must say how much of the ladder is open, and only that'
    );

    // The question is the one thing the run cannot say, and it goes into the message as it is typed.
    await page.getByTestId('help-question').fill('I expected it to print 1.');
    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid="help-preview"]')?.textContent ?? '').includes(
          'I expected it to print 1.'
        ),
      undefined,
      { timeout: 5000 }
    );

    await page.getByTestId('btn-copy-help').click();
    await page.waitForFunction(
      () => /Copied/.test(document.querySelector('[data-testid="help-status"]')?.textContent ?? ''),
      undefined,
      { timeout: 5000 }
    );
    const copiedReport = await page.evaluate(() => navigator.clipboard.readText());
    assert.ok(
      copiedReport.includes('I expected it to print 1.') && copiedReport.includes('print(undefined_name)'),
      'the clipboard must hold the whole report, question and code included'
    );
    assert.ok(
      copiedReport.length <= 4000,
      `a report past 4,000 characters is one a chat client cuts; got ${copiedReport.length}`
    );

    const issueHref = await page.getByTestId('btn-open-help-issue').getAttribute('href');
    const issueUrl = new URL(issueHref ?? '');
    assert.equal(
      `${issueUrl.origin}${issueUrl.pathname}`,
      'https://github.com/TLE47/Mechatronics-Roadmap/issues/new',
      'the issue door must be GitHub\u2019s own new-issue form for this repository'
    );
    assert.match(issueUrl.searchParams.get('title') ?? '', /^Stuck on P\.\d+ · /);
    assert.ok(
      (issueUrl.searchParams.get('body') ?? '').includes('I expected it to print 1.'),
      'the pre-filled body must be the report the learner just read'
    );
    await page.keyboard.press('Escape');
    await page.getByTestId('help-sheet').waitFor({ state: 'detached', timeout: 5000 });
    console.log('  ok a failed run becomes a report: the lesson, the code, the error, and a question');

    await page.getByTestId('lesson-item-P.6').click();

    // The goal is the editor's, and the pass conditions are a tab of their own, tokenised the way
    // the micro lessons colour their variables rather than printed as a bracketed list.
    await page.getByTestId('editor-tab-requirements').click();
    await page.getByTestId('pane-requirements').waitFor({ timeout: 5000 });
    assert.equal(
      await page.getByTestId('pane-requirements').isVisible(),
      true,
      'Requirements must be its own editor tab'
    );
    await page
      .getByTestId('editor-requirements')
      .locator('[data-token]')
      .first()
      .waitFor({ timeout: 5000 });
    assert.match(
      await page.getByTestId('editor-requirements').innerText(),
      /Runs:[\s\S]*Required end state:/,
      'the Requirements tab must carry the pass conditions'
    );
    assert.ok(
      (await page.getByTestId('editor-requirements').locator('[data-token]').count()) > 0,
      'requirements must use the micro lessons’ colourful variable tokens'
    );
    await page.getByTestId('editor-tab-main').click();

    // 4. Accidental infinite loop (while True:) is recoverable without losing editor work
    await page.evaluate(() => {
      window.__mechalabMaxTraceSteps = 5000;
    });
    const loopCode = '# important learner work to preserve\ni = 0\nwhile True:\n    i += 1\n';
    await setEditorCode(page, loopCode);
    await page.getByTestId('btn-run-verify').click();
    await page.getByTestId('status-execution-stopped').waitFor({ timeout: 15000 });

    const loopErrOut = await page.getByTestId('pre-actual-stdout').textContent();
    assert(
      loopErrOut?.includes('ExecutionTimeoutError') && loopErrOut?.includes('infinite loop'),
      `Infinite loop must report ExecutionTimeoutError recovery hint, got: ${loopErrOut}`
    );
    const preservedEditorValue = await getEditorCode(page);
    assert.equal(
      preservedEditorValue,
      loopCode,
      'Infinite loop recovery must preserve the learner code in the editor'
    );

    // Also verify clicking Stop during a long loop terminates the Worker cleanly
    await page.evaluate(() => {
      window.__mechalabMaxTraceSteps = 50000000;
      window.__mechalabExecutionTimeoutMs = 15000;
    });
    await page.getByTestId('btn-run-verify').click();
    await page.getByTestId('btn-stop-execution').waitFor({ timeout: 5000 });
    await page.getByTestId('btn-stop-execution').click();
    await page.getByTestId('status-execution-stopped').waitFor({ timeout: 5000 });
    const stoppedOut = await page.getByTestId('pre-actual-stdout').textContent();
    assert(
      stoppedOut?.includes('Execution stopped by user'),
      `Stop button must terminate worker and report cancellation, got: ${stoppedOut}`
    );
    assert.equal(
      await getEditorCode(page),
      loopCode,
      'Stopping execution must preserve learner code'
    );
    await page.evaluate(() => {
      window.__mechalabMaxTraceSteps = undefined;
      window.__mechalabExecutionTimeoutMs = undefined;
    });

    // 5. Correct solution passes both Behavioral Tests and Output Presentation check. Both clicks
    // happen in one task, so this also pins `Run` reading the editor's live text: a handler that runs
    // the program it was rendered with would run the starter here and fail the assertions below.
    await page.evaluate(() => {
      document.querySelector('[data-testid="btn-load-solution"]').click();
      document.querySelector('[data-testid="btn-run-verify"]').click();
    });
    await page.getByTestId('status-assert-passed').waitFor({ timeout: 30000 });

    assert(
      (await page.getByTestId('badge-behavior-check').textContent())?.includes('PASSED'),
      'Correct solution must pass Instructor Behavioral Tests'
    );
    assert(
      (await page.getByTestId('badge-output-check').textContent())?.includes('MATCHED'),
      'Correct solution must pass Output Presentation check'
    );
    assert.equal(
      (await page.getByTestId('runner-verified-count').textContent())?.trim(),
      verified(1),
      `Passing solution must increment verified count to ${verified(1)}`
    );
    // The verdict is announced for a screen reader as well as drawn: the sentence starts with the
    // outcome, so it is useful the moment a live region interrupts.
    assert.match(
      (await page.getByTestId('run-announcement').textContent()) ?? '',
      /^Lesson .+ passed:/,
      'a passing run must announce its verdict first'
    );

    // 5b. Inline values: the names the run bound, drawn beside the line that bound them. The values
    //     come from the run's own namespace, so they cannot be from an earlier attempt, and they
    //     belong to the *last* top-level assignment (the one still holding a value when it ended).
    await page.waitForFunction(
      () => window.__mechalabEditors['editor-main'].inlineValues().length > 0,
      undefined,
      { timeout: 5000 }
    );
    const inlineValues = await page.evaluate(() =>
      window.__mechalabEditors['editor-main'].inlineValues()
    );
    const byName = Object.fromEntries(inlineValues.map((entry) => [entry.name, entry.value]));
    // P.6's solution computes two distances with a function and imports `math`.
    assert.equal(
      byName.d1,
      '5.0',
      `the value drawn must be the one this run computed (got ${JSON.stringify(byName)})`
    );
    assert.equal(byName.d2, '1.0', 'both computed names must be drawn');
    assert.equal(
      byName.distance_2d,
      undefined,
      'a function is not data: it has no value to draw beside its definition'
    );
    assert.equal(byName.math, undefined, 'an imported module is not a value either');
    assert.equal(
      inlineValues.length,
      Object.keys(byName).length,
      'one chip per name: the last binding, not one per assignment line'
    );
    assert.equal(
      await page.evaluate(() =>
        document.querySelectorAll('.cm-inline-value[data-inline-name="d1"]').length
      ),
      1,
      'the chip must be drawn in the document, with its name on the element'
    );
    // An edit makes the values describe code that is gone, so the editor clears them itself.
    await setEditorCode(page, `${await getEditorCode(page)}\n# edit\n`);
    await page.waitForFunction(
      () => window.__mechalabEditors['editor-main'].inlineValues().length === 0,
      undefined,
      { timeout: 5000 }
    );
    console.log('  ok a run draws its values beside their lines, and an edit clears them');

    // 5b-i. The next-lesson handoff is a Study handoff. A learner who just passed in Debug must
    //       land on the next lesson's page in Study, not keep Debug and hide the prose behind the
    //       code they finished. The page must start at Learn, not the Goal it already passed.
    {
      const currentReaderPath = await page.getByTestId('lesson-reader').getAttribute('data-reader-path');
      assert.ok(currentReaderPath, 'the passed lesson must have a reader page to leave');
      await page.getByTestId('layout-debug').click();
      await page.waitForFunction(
        () => document.querySelector('[data-layout]')?.getAttribute('data-layout') === 'debug',
        undefined,
        { timeout: 5000 }
      );
      await page.getByTestId('btn-next-chapter').click();
      await page.waitForFunction(
        (previous) => {
          const layout = document.querySelector('[data-layout]')?.getAttribute('data-layout');
          const reader = document.querySelector('[data-testid="lesson-reader"]');
          return layout === 'study' && reader?.getAttribute('data-reader-path') !== previous;
        },
        currentReaderPath,
        { timeout: 20000 }
      );
      await page.getByTestId('reader-loading').waitFor({ state: 'detached', timeout: 20000 });
      const nextProse = await page.getByTestId('reader-prose').innerText();
      assert.match(nextProse, /^Learn$/m, 'the next lesson must open at its Learn heading');
      assert.doesNotMatch(nextProse, /^Goal$/m, 'the next lesson must not repeat its Goal in Study');
      assert.equal(
        await page.getByTestId('layout-study').getAttribute('aria-pressed'),
        'true',
        'the next lesson must leave the layout in Study'
      );
      // Back to P.6 for the symbol checks below: they read the solution loaded above, and this block
      // is about where the next press lands, not about changing the lesson the suite is testing.
      await page.getByTestId('lesson-item-P.6').click();
      await page.waitForFunction(
        (previous) =>
          document.querySelector('[data-testid="lesson-reader"]')?.getAttribute('data-reader-path') ===
          previous,
        currentReaderPath,
        { timeout: 15000 }
      );
      await page.getByTestId('reader-loading').waitFor({ state: 'detached', timeout: 15000 });
      // Study opens with its editor body folded. The symbol checks below press F12, so expand it;
      // the chooser rail that the next step uses is only drawn in Study.
      if (!(await page.getByTestId('editor-panes').isVisible())) {
        await page.getByTestId('btn-toggle-editor').click();
        await page.waitForTimeout(150);
      }
      // Selecting a lesson leaves focus on the chooser button. The symbol checks below press F12,
      // which only reaches the editor when the editor has focus.
      await page.locator('[data-editor="editor-main"] .cm-content').click();
      console.log('  ok next-lesson opens the next page in Study, at Learn, even after Debug');
    }

    // 5c. Symbol linking: F12 on a name puts the cursor on the line that defines it, and the name is
    //     read from the solution rather than hard-coded, so this does not depend on which function
    //     P.6 happens to ship.
    const symbolText = await getEditorCode(page);
    const defMatch = /^def ([A-Za-z_]\w*)\(/m.exec(symbolText);
    assert(defMatch, 'the loaded solution must define a function to jump to');
    const symbolName = defMatch[1];
    const defLineStart = symbolText.lastIndexOf('\n', defMatch.index) + 1;
    const callIndex = symbolText.indexOf(symbolName, defMatch.index + defMatch[0].length);
    assert(callIndex > 0, `the solution must also call ${symbolName}`);
    await page.evaluate((pos) => window.__mechalabEditors['editor-main'].setCursor(pos), callIndex + 1);
    await page.keyboard.press('F12');
    assert.equal(
      await page.evaluate(() => window.__mechalabEditors['editor-main'].getCursor()),
      defLineStart,
      `F12 on a call must put the cursor on the def of ${symbolName}`
    );
    // The mouse gesture is the same jump: Ctrl-click (Meta-click on a Mac) on the call, from
    // somewhere else in the file, lands on the definition too. The call line is scrolled into view
    // first, because a click has to land on a pixel and `coordsOf` answers null off screen.
    const callLine = symbolText.slice(0, callIndex).split('\n').length;
    await page.evaluate((line) => window.__mechalabEditors['editor-main'].revealLine(line), callLine);
    // The editor scrolled its own scroller; the page still has to put the panel under the pointer.
    await page.locator('[data-editor="editor-main"]').scrollIntoViewIfNeeded();
    // Centred, not merely on screen: a line at the bottom edge of a 720 px viewport sits under the
    // pass toast from the run before this one, and `elementFromPoint` then answers the toast — a
    // click that never reaches the editor, which is a property of where the line is, not of the jump.
    await page.evaluate(() => {
      document
        .querySelector('[data-editor="editor-main"] .cm-line.cm-activeLine')
        ?.scrollIntoView({ block: 'center', inline: 'nearest' });
    });
    await page.waitForTimeout(150);
    // The mouse gesture: a Ctrl-mousedown on the name, aimed at the middle of the word's own glyphs
    // (a Range over the line's text node, which is the line `revealLine` just made active). Dispatched
    // in the page rather than replayed through the driver because only the page knows where a
    // character sits after the editor scrolled itself, and `defaultPrevented` is then the app's own
    // answer to "the handler took this gesture".
    const clickResult = await page.evaluate((word) => {
      const line = document.querySelector('[data-editor="editor-main"] .cm-line.cm-activeLine');
      if (!line) return null;
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.textContent.indexOf(word);
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + word.length);
        const box = range.getBoundingClientRect();
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        const target = document.elementFromPoint(x, y);
        if (!target) return null;
        const event = new MouseEvent('mousedown', {
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
          button: 0,
          clientX: x,
          clientY: y,
        });
        target.dispatchEvent(event);
        return { took: event.defaultPrevented, target: String(target.className ?? '').slice(0, 24) };
      }
      return null;
    }, symbolName);
    assert(clickResult, 'the call must be rendered for a click to land on it');
    assert.equal(clickResult.took, true, `a Ctrl-mousedown on ${symbolName} must be handled by the editor`);
    assert.equal(
      await page.evaluate(() => window.__mechalabEditors['editor-main'].getCursor()),
      defLineStart,
      '⌘-click / Ctrl-click on a call must be the same jump'
    );
    console.log(`  ok F12 and Ctrl-click on ${symbolName} land on its definition`);

    // 5c-i. Across the lesson's files: a name this file imports is defined in the read-only plant,
    //       so the jump opens that tab and puts the cursor on the `def` line there. The exercise is
    //       the one the formatting suite already opens, so a plant-using lesson is known to exist.
    await page.getByTestId('lesson-item-EX.05-control.T2.05a').scrollIntoViewIfNeeded();
    await page.getByTestId('lesson-item-EX.05-control.T2.05a').click();
    await page.getByTestId('editor-tab-mechalab_plant.py').waitFor({ timeout: 10000 });
    const crossCode = 'from mechalab_plant import fk\n\nprint(fk(0.1, 0.2))\n';
    await setEditorCode(page, crossCode);
    await page.evaluate(() =>
      window.__mechalabEditors['editor-main'].setCursor('from mechalab_plant import fk\n\nprint('.length + 1)
    );
    await page.keyboard.press('F12');
    await page.waitForFunction(() => Boolean(window.__mechalabEditors['editor-helper']), undefined, {
      timeout: 15000,
    });
    assert.equal(
      await page.getByTestId('editor-tab-mechalab_plant.py').getAttribute('aria-selected'),
      'true',
      'a definition in the helper file must open the helper tab'
    );
    const plantText = await page.evaluate(() => window.__mechalabEditors['editor-helper'].get());
    const plantDef = /^def fk\(/m.exec(plantText);
    assert(plantDef, 'the plant must define fk');
    assert.equal(
      await page.evaluate(() => window.__mechalabEditors['editor-helper'].getCursor()),
      plantText.lastIndexOf('\n', plantDef.index) + 1,
      'the helper tab must open on the line that defines the name'
    );
    console.log('  ok a name defined in the read-only plant opens its tab on the def');

    // 5c-ii. Nothing to jump to is said, not silent: the import's module name is not a definition
    //        in either file, so the file strip names the miss and the tab does not change.
    await page.getByTestId('editor-tab-main').click();
    await page.evaluate(() => window.__mechalabEditors['editor-main'].setCursor(6));
    await page.keyboard.press('F12');
    await page.getByTestId('symbol-miss').waitFor({ timeout: 5000 });
    assert.match(
      (await page.getByTestId('symbol-miss').textContent()) ?? '',
      /no definition for\s*mechalab_plant/,
      'a name nothing defines must be named, not silently ignored'
    );
    assert.equal(
      await page.getByTestId('editor-tab-main').getAttribute('aria-selected'),
      'true',
      'a miss must not switch files'
    );
    console.log('  ok a name nothing defines is named in the file strip');

    // 5d. Layout presets: ⌥1–⌥4 decide which regions the screen gives its width to, the buttons say
    //     which one is on, and the choice outlives a reload. The shortcut is read from `event.code`,
    //     because ⌥2 types ™ in `event.key` on a Mac.
    const visible = (testid) => page.getByTestId(testid).isVisible();
    assert.equal(await visible('lesson-list-card'), true, 'Study shows the chooser rail');
    assert.equal(await visible('lesson-reader'), true, 'Study shows the lesson text');
    assert.equal(await visible('editor-panel'), true, 'Study shows the editor');
    assert.equal(
      await visible('editor-tab-actual'),
      true,
      'Study offers the run output as a tab in the editor card'
    );
    assert.equal(
      await visible('results-panel'),
      false,
      'the output is a tab until it is asked for, so it does not push the code down'
    );
    // The pane's own start: the lesson text is fetched, and a heading from the page is in the DOM.
    await page.getByTestId('reader-loading').waitFor({ state: 'detached', timeout: 10000 });
    assert.ok(
      await page.locator('[data-testid="lesson-reader"] h2').first().isVisible(),
      'the reading pane must render the page, not just its card'
    );
    const studyProse = await page.getByTestId('reader-prose').innerText();
    assert.ok(studyProse.trim().length > 0, 'Study keeps the reading half');
    assert.doesNotMatch(
      studyProse,
      /Do it yourself/i,
      'Study stops before the exercise: the workbench below is the doing half'
    );
    assert.equal(
      await page.getByTestId('link-lesson-source').textContent(),
      'View source on GitHub ↗',
      'the GitHub link is the source link now, not the reading copy'
    );
    assert.equal(
      await page.getByTestId('layout-study').getAttribute('aria-pressed'),
      'true',
      'the preset in force must say so'
    );
    await page.keyboard.press('Alt+3');
    await page.waitForTimeout(150);
    assert.equal(await visible('lesson-list-card'), false, '⌥3 hides the chooser');
    assert.equal(await visible('lesson-reader'), false, '⌥3 hides the lesson text');
    assert.equal(
      await visible('editor-tab-actual'),
      false,
      '⌥3 hides the last run’s output, tab and all'
    );
    assert.equal(await visible('editor-panel'), true, '⌥3 keeps the editor');
    assert.equal(
      await page.getByTestId('layout-write').getAttribute('aria-pressed'),
      'true',
      'the button must follow the shortcut'
    );
    // The Write comment is the exercise's task, in plain text, under a visible "Question:" — not
    // the lesson's Markdown goal and not a label only a screen reader hears.
    const writeQuestion = ((await page.getByTestId('write-question').innerText()) ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    assert.match(writeQuestion, /^# Question: Complete /, 'Write must ask the starter\u2019s task');
    assert.match(
      writeQuestion,
      /7 marked functions in the starter/,
      'and count the holes when the lesson (EX.05-control.T2.05a) marks more functions than a sentence can name'
    );
    assert.doesNotMatch(writeQuestion, /[`*]/, 'the question is plain text, not raw Markdown');
    await page.keyboard.press('Alt+2');
    // Read keeps the editor's bar, folded: Run and the way back into the code stay one press away,
    // and the page is still what the preset is for.
    assert.equal(await visible('editor-panel'), true, '⌥2 keeps the editor bar');
    assert.equal(await visible('editor-tab-main'), true, '⌥2 keeps the way back into the code');
    assert.equal(await visible('editor-panes'), false, '⌥2 folds the editor body');
    assert.equal(await visible('editor-tab-actual'), false, '⌥2 hides the results with the editor');
    assert.equal(await visible('lesson-reader'), true, '⌥2 is the reading preset: the text stays');
    assert.equal(await visible('lesson-list-card'), false, '⌥2 keeps the chooser hidden');
    // Read is a click here, so the button path is pinned as well as the shortcut.
    await page.getByTestId('layout-read').click();
    assert.equal(await visible('editor-panel'), true, 'the Read button keeps the editor bar');
    assert.equal(await visible('editor-panes'), false, 'the Read button keeps the body folded');
    assert.equal(await visible('lesson-reader'), true, 'the Read button keeps the lesson text');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForEditor(page, 'editor-main');
    assert.equal(await visible('editor-panel'), true, 'a remembered preset survives the reload');
    assert.equal(
      await visible('editor-panes'),
      false,
      'a remembered Read preset reopens folded, not with the code body'
    );
    assert.equal(
      await page.getByTestId('layout-read').getAttribute('aria-pressed'),
      'true',
      'the remembered preset is the one the buttons report'
    );
    // ⌥4 is the arrangement a traceback is read in: the editor and the results beside each other,
    // not stacked. Pinned as a real two-column grid, because a preset that only stopped hiding the
    // results would look identical while scrolling between them.
    await page.keyboard.press('Alt+1');
    assert.equal(await visible('editor-panel'), true, '⌥1 brings the editor back');
    assert.equal(await visible('lesson-list-card'), true, '⌥1 brings the chooser back');
    assert.equal(await visible('lesson-reader'), true, '⌥1 brings the lesson text back');
    assert.equal(await visible('editor-tab-actual'), true, '⌥1 brings the output tab back');
    await page.waitForTimeout(150);
    assert.equal(
      await visible('editor-panes'),
      false,
      'Study folds the editor body by default'
    );
    await page.getByTestId('btn-toggle-editor').click();
    assert.equal(await visible('editor-panes'), true, 'the header control expands the body');
    await page.getByTestId('btn-toggle-editor').click();
    assert.equal(await visible('editor-panes'), false, 'and folds it again');
    assert.equal(await visible('results-panel'), false, 'a tab is offered, not pushed open');
    // Utility classes have no rules in this dev server (it resolves the config without the Tailwind
    // plugin), so anything asserted here is either markup or a rule from `index.css`. The split
    // columns are the latter now, which is why they can be measured below; the utilities themselves
    // are still only checked in the built bundle — `scripts/e2e_pages_bundle.mjs`.
    assert.equal(
      await page.getByTestId('layout-study').getAttribute('aria-pressed'),
      'true',
      'Study is the preset in force before Debug'
    );
    await page.keyboard.press('Alt+4');
    assert.equal(
      await page.getByTestId('layout-debug').getAttribute('aria-pressed'),
      'true',
      'the Debug button must follow the shortcut'
    );
    assert.equal(await visible('lesson-list-card'), false, '⌥4 hides the chooser');
    assert.equal(await visible('lesson-reader'), false, '⌥4 hides the lesson text');
    assert.equal(await visible('editor-panel'), true, '⌥4 keeps the editor');
    assert.equal(await visible('editor-tab-actual'), true, '⌥4 keeps the output tab');
    // Debug's two columns are a grid on this container, and the editor comes first in the DOM so the
    // second column is the results. The columns are a media query in `index.css`, not a utility
    // class (the split needs 1760 px, which is not a Tailwind step), so they are measured rather than
    // matched as a string: that also pins the stacked case below the split, which is what a phone
    // gets. The viewport is widened for the wide reading and put back immediately.
    const arrangement = () =>
      page.evaluate(() => {
        const box = document.querySelector('[data-layout]');
        const editor = document.querySelector('[data-testid="editor-panel"]');
        // The column, not the results card: the CSS places the column, and the card inside it can sit
        // below a predict gate or a share banner of its own.
        const column = document.querySelector('[data-testid="results-column"]');
        const e = editor.getBoundingClientRect();
        const r = column.getBoundingClientRect();
        return {
          layout: box.getAttribute('data-layout'),
          columns: getComputedStyle(box).gridTemplateColumns,
          sideBySide: Math.abs(e.top - r.top) < 60 && r.left > e.left + 120,
          stacked: r.top > e.bottom - 60 && Math.abs(r.left - e.left) < 40,
          editorFirst: !!(editor.compareDocumentPosition(column) & Node.DOCUMENT_POSITION_FOLLOWING),
        };
      });

    const narrow = await arrangement();
    assert.equal(narrow.layout, 'debug', 'the work area must report the Debug preset');
    assert.equal(narrow.stacked, true, 'below the split width the editor and the results stack, full width');
    assert.equal(narrow.editorFirst, true, 'the editor comes first, so the results are read after it');

    await page.setViewportSize({ width: 1800, height: 1100 });
    await page.waitForTimeout(250);
    const wide = await arrangement();
    assert.equal(wide.sideBySide, true, 'from the split width up the editor and the results share a row');
    assert.match(wide.columns, /^[\d.]+px [\d.]+px$/, 'the split must be two measured tracks');
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.waitForTimeout(250);
    await page.getByTestId('layout-study').click();
    assert.equal(await visible('lesson-list-card'), true, 'the Study button comes back');
    console.log('  ok ⌥1–⌥4 choose the regions and their arrangement, and the choice is remembered');

    // 5d-ii. Compact, from the header's action tray: the lesson text and the editor keep the screen,
    //        and everything that reports on them is one dense block under both. The wrapper is
    //        `display: contents` in the other presets, so the same element is measured both ways.
    {
      const shape = () =>
        page.evaluate(() => {
          const dock = document.querySelector('[data-testid="compact-dock"]');
          const root = document.querySelector('[data-compact]');
          const editor = document.querySelector('[data-testid="editor-panel"]');
          const reader = document.querySelector('[data-testid="lesson-reader"]');
          const column = document.querySelector('[data-testid="results-column"]');
          const box = dock.getBoundingClientRect();
          return {
            layout: document.querySelector('[data-layout]')?.getAttribute('data-layout') ?? null,
            compact: root?.getAttribute('data-compact') ?? null,
            wrapper: getComputedStyle(dock).display,
            dockHeight: Math.round(box.height),
            dockWidth: Math.round(box.width),
            viewportHeight: window.innerHeight,
            viewportWidth: window.innerWidth,
            dockHoldsColumn: !!dock.querySelector('[data-testid="results-column"]'),
            dockHoldsRuntime: !!dock.querySelector('[data-testid="runner-runtime-status"]'),
            dockHoldsBrief: !!dock.querySelector('[data-testid="lesson-brief"]'),
            dockHoldsHints: !!dock.querySelector('[data-tour="hint-ladder"]'),
            dockCards: dock.querySelectorAll(':scope > [data-testid], :scope > *').length,
            columnInDock: !!column && !!dock.contains(column),
            editorWidth: Math.round(editor.getBoundingClientRect().width),
            readerVisible: !!reader && reader.getBoundingClientRect().height > 0,
            editorVisible: !!editor && editor.getBoundingClientRect().height > 0,
            minimised: root
              ? [...root.children].filter(
                  (child) => !child.matches('[data-testid="compact-dock"]') &&
                    (child.contains(editor) || child.contains(reader))
                ).length
              : -1,
          };
        });

      const before = await shape();
      assert.equal(before.wrapper, 'contents', 'outside Compact the dock is not a box at all');

      await page.getByTestId('btn-compact-layout').click();
      await page.waitForTimeout(300);
      const compact = await shape();
      assert.equal(compact.layout, 'compact', 'the header button must put the workbench in Compact');
      assert.equal(compact.compact, 'on', 'the page must say which mode it is drawn in');
      assert.equal(
        await page.getByTestId('btn-compact-layout').getAttribute('aria-pressed'),
        'true',
        'the button must report that it is the preset in force'
      );
      assert.equal(compact.wrapper, 'flex', 'Compact turns the dock into one block');
      assert.equal(compact.columnInDock, true, 'the results must be inside the dock, not beside it');
      assert.equal(compact.dockHoldsRuntime, true, 'the runtime strip folds in with the results');
      assert.equal(
        compact.dockHoldsBrief,
        true,
        'the lesson brief — the clock, the pass badge, the roadmap link — folds into the dock'
      );
      assert.equal(
        compact.dockHoldsHints,
        true,
        'the hint ladder folds into the dock too, so the page is dock, editor and lesson text'
      );
      assert.equal(compact.editorVisible, true, 'the editor stays, full size');
      assert.equal(compact.readerVisible, true, 'the lesson text stays');
      assert.ok(
        compact.dockHeight <= Math.round(compact.viewportHeight * 0.5),
        `the dock must be a strip, not a second page (${compact.dockHeight} of ${compact.viewportHeight})`
      );
      assert.ok(
        compact.editorWidth >= Math.round(compact.viewportWidth * 0.6),
        `the editor must keep the width it had in one column (${compact.editorWidth} of ${compact.viewportWidth})`
      );
      assert.ok(
        compact.editorWidth >= before.editorWidth - 40,
        'folding the page must not squeeze the editor'
      );

      // The dock is a shelf, not a scroller: one row of module names with their one number, the
      // panel a press opens under it — and the page's own mode bar and rail are two of the modules,
      // so the page above the dock carries neither.
      const shelf = await page.evaluate(() => {
        const dock = document.querySelector('[data-testid="compact-dock"]');
        const editor = document.querySelector('[data-testid="editor-panel"]');
        const modeBar = document.querySelector('[data-chrome="mode-bar"]');
        const rail = document.querySelector('[data-testid="tab-rail-nav"]');
        const box = dock.getBoundingClientRect();
        return {
          tabs: [...dock.querySelectorAll('[role="tab"]')].map((b) => b.getAttribute('data-testid')),
          closed: Math.round(box.height),
          scrolls: dock.scrollHeight > dock.clientHeight + 2,
          above: box.top < editor.getBoundingClientRect().top,
          modeBarHidden: !modeBar || getComputedStyle(modeBar).display === 'none',
          railHidden: !rail || getComputedStyle(rail).display === 'none',
          briefHidden: document.querySelector('[data-testid="compact-panel-brief"]').hidden,
        };
      });
      assert.deepEqual(
        shelf.tabs,
        ['compact-tab-run', 'compact-tab-brief', 'compact-tab-hints', 'compact-tab-report', 'compact-tab-mode', 'compact-tab-tabs'],
        'the dock must be one row of the six modules, each with its summary'
      );
      assert.ok(shelf.closed <= 44, `a closed dock is a strip (${shelf.closed} px)`);
      assert.equal(shelf.scrolls, false, 'nothing scrolls inside the dock; the page does');
      assert.equal(shelf.above, true, 'the dock sits on top of the editor, not under it');
      assert.equal(shelf.briefHidden, true, 'every module starts closed');
      assert.equal(shelf.modeBarHidden, true, 'the mode bar is not drawn above the dock twice');
      assert.equal(shelf.railHidden, true, 'nor is the simulator rail');

      await page.getByTestId('compact-tab-hints').click();
      await page.getByTestId('compact-panel-hints').waitFor({ state: 'visible', timeout: 3000 });
      assert.equal(
        await page.getByTestId('compact-panel-brief').isVisible(),
        false,
        'one module opens at a time'
      );
      assert.equal(
        await page.evaluate(() => {
          const dock = document.querySelector('[data-testid="compact-dock"]');
          return dock.scrollHeight > dock.clientHeight + 2;
        }),
        false,
        'an open module grows the dock with the page, it does not scroll inside it'
      );
      await page.getByTestId('compact-tab-hints').click();
      assert.equal(
        await page.getByTestId('compact-panel-hints').isVisible(),
        false,
        'the same press closes the module again'
      );

      // The page's own controls survive the fold as dock modules: the mode switch flips the same
      // state the mode bar used, and the simulator tabs are all there as chips.
      await page.getByTestId('compact-tab-mode').click();
      await page.getByTestId('compact-mode-row').waitFor({ state: 'visible', timeout: 3000 });
      await page.getByTestId('compact-mode-advanced').click();
      assert.equal(
        await page.getByTestId('btn-mode-advanced').getAttribute('aria-pressed'),
        'true',
        'the dock’s mode switch is the page’s mode switch, not a copy'
      );
      await page.getByTestId('compact-mode-beginner').click();
      await page.getByTestId('compact-tab-tabs').click();
      await page.getByTestId('compact-tab-chips').waitFor({ state: 'visible', timeout: 3000 });
      const chips = await page.evaluate(() => {
        const list = document.querySelector('[data-testid="compact-tab-chips"]');
        return {
          count: list ? list.querySelectorAll('[data-testid^="compact-rail-"]').length : 0,
          current: !!list?.querySelector('[aria-current="page"]'),
        };
      });
      assert.ok(chips.count >= 5, `the simulator tabs are chips in the dock (${chips.count})`);
      assert.equal(chips.current, true, 'the open tab is marked among them');
      await page.getByTestId('compact-tab-tabs').click();

      // Every width it is actually seen at: at 1280 the six chips share one line, at a phone they
      // wrap to a second — and in both states no chip is clipped or outside the dock, nothing inside
      // the dock scrolls, and the dock still sits above the editor and the lesson text.
      const dockFit = () =>
        page.evaluate(() => {
          const dock = document.querySelector('[data-testid="compact-dock"]');
          const box = dock.getBoundingClientRect();
          const reader = document.querySelector('[data-testid="lesson-reader"]');
          const editor = document.querySelector('[data-testid="editor-panel"]');
          const chips = [...dock.querySelectorAll('[role="tab"]')];
          const clipped = chips
            .filter((chip) => {
              const r = chip.getBoundingClientRect();
              return (
                r.width < 8 ||
                r.height < 8 ||
                r.left < box.left - 1 ||
                r.right > box.right + 1 ||
                r.top < box.top - 1 ||
                r.bottom > box.bottom + 1 ||
                chip.scrollWidth > chip.clientWidth + 1
              );
            })
            .map((chip) => chip.getAttribute('data-testid'));
          const scrolling = [...dock.querySelectorAll('*')]
            .filter((el) => {
              const cs = getComputedStyle(el);
              if (cs.overflowX === 'visible' && cs.overflowY === 'visible') return false;
              return el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
            })
            .map((el) => el.getAttribute('data-testid') || String(el.className).slice(0, 24));
          return {
            chips: chips.length,
            clipped,
            scrolling: scrolling.slice(0, 4),
            dockScrolls: dock.scrollWidth > dock.clientWidth + 1 || dock.scrollHeight > dock.clientHeight + 1,
            pageScrollsSideways: document.documentElement.scrollWidth > window.innerWidth + 1,
            above: box.top < (reader?.getBoundingClientRect().top ?? Infinity) && box.top < (editor?.getBoundingClientRect().top ?? Infinity),
            briefHeight: Math.round(document.querySelector('[data-testid="compact-panel-brief"]')?.getBoundingClientRect().height ?? 0),
            reportHeight: Math.round(document.querySelector('[data-testid="compact-panel-report"]')?.getBoundingClientRect().height ?? 0),
          };
        });
      const assertFit = (fit, width) => {
        assert.equal(fit.chips, 6, `all six modules are on the row at ${width} px`);
        assert.deepEqual(fit.clipped, [], `no chip is clipped or outside the dock at ${width} px`);
        assert.deepEqual(fit.scrolling, [], `nothing inside the dock scrolls at ${width} px`);
        assert.equal(fit.dockScrolls, false, `the dock does not scroll at ${width} px`);
        assert.equal(fit.pageScrollsSideways, false, `the dock does not push the page sideways at ${width} px`);
        assert.equal(fit.above, true, `the dock stays above the editor and the text at ${width} px`);
      };

      await page.getByTestId('compact-tab-tabs').click();
      assertFit(await dockFit(), 1280);
      await page.getByTestId('compact-tab-brief').click();
      await page.getByTestId('compact-panel-brief').waitFor({ state: 'visible', timeout: 3000 });
      const wideBrief = await dockFit();
      assertFit(wideBrief, 1280);
      assert.ok(wideBrief.briefHeight > 80, `the brief has its content open at 1280 px (${wideBrief.briefHeight} px)`);
      await page.getByTestId('compact-tab-brief').click();

      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(600);
      assertFit(await dockFit(), 390);
      await page.getByTestId('compact-tab-brief').click();
      await page.getByTestId('compact-panel-brief').waitFor({ state: 'visible', timeout: 3000 });
      const phoneBrief = await dockFit();
      assertFit(phoneBrief, 390);
      assert.ok(
        phoneBrief.briefHeight > 80,
        `the brief is not an empty box on a phone (${phoneBrief.briefHeight} px)`
      );
      await page.getByTestId('compact-tab-report').click();
      await page.getByTestId('compact-panel-report').waitFor({ state: 'visible', timeout: 3000 });
      const phoneReport = await dockFit();
      assertFit(phoneReport, 390);
      assert.ok(phoneReport.reportHeight > 200, 'the report still opens at 390 px');
      await page.getByTestId('compact-tab-report').click();
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.waitForTimeout(400);

      // It is a preset like the others: the shortcut reaches it and a reload remembers it.
      await page.reload();
      await page.getByTestId('btn-compact-layout').waitFor({ timeout: 10000 });
      assert.equal(
        await page.getByTestId('btn-compact-layout').getAttribute('aria-pressed'),
        'true',
        'Compact must survive a reload'
      );
      await page.getByTestId('btn-compact-layout').click();
      await page.waitForTimeout(300);
      const restored = await shape();
      assert.equal(restored.layout, 'study', 'the same button unfolds the page');
      assert.equal(restored.wrapper, 'contents', 'and the dock stops being a box again');
      assert.equal(restored.dockHeight, 0, 'a `contents` wrapper takes no space of its own');
      console.log('  ok Compact folds the page into one dock, keeps the editor full width, and unfolds again');
    }

    // 5d-i. The editor's tabs: the code and the two outputs are views of one card, the output is a tab
    //       rather than a block that pushes the code up, and a split shows two views at once.
    {
      const inEditor = (testId) =>
        page.evaluate((id) => {
          const panel = document.querySelector('[data-testid="editor-panel"]');
          return !!panel?.querySelector(`[data-testid="${id}"]`);
        }, testId);
      assert.equal(await inEditor('btn-run-verify'), true, 'Run must sit in the editor header');
      assert.equal(await inEditor('btn-predict'), true, 'Predict must sit beside Run for convenience');
      assert.equal(await inEditor('editor-tab-actual'), true, 'the run output must be a tab of the card');
      assert.equal(await inEditor('editor-tab-expected'), true, 'the expected output must be a tab too');
      assert.equal(await inEditor('btn-pane-split'), true, 'the split control must live with the tabs');
      assert.equal(
        await inEditor('pre-actual-stdout'),
        true,
        'the output stays mounted while its tab is closed, so a reader never loses the last run'
      );
      assert.equal(
        await page.getByTestId('pre-actual-stdout').isVisible(),
        false,
        'the code is what the card shows until a tab asks otherwise'
      );

      await page.getByTestId('editor-tab-actual').click();
      await page.getByTestId('pre-actual-stdout').waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(
        await page.getByTestId('pre-actual-stdout').isVisible(),
        true,
        'the Run output tab must show the run output'
      );
      assert.equal(
        await page.getByTestId('editor-main').isVisible(),
        false,
        'one pane: the tab replaces the code rather than stacking under it'
      );
      assert.equal(
        await page.getByTestId('editor-tab-actual').getAttribute('aria-selected'),
        'true',
        'the tab must say it is the view on screen'
      );

      // 5d-i. A result tab dragged onto the body opens a pane there. The synthetic DataTransfer
      //       drives the same dragstart/dragover/drop contract a pointer does, without making the
      //       test depend on the scroll position both ends happen to share.
      await page.evaluate(() => {
        const tab = document.querySelector('[data-testid="editor-tab-expected"]');
        const body = document.querySelector('[data-testid="editor-panes"]');
        const transfer = new DataTransfer();
        tab.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer }));
        body.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }));
        window.__tabDrag = transfer;
      });
      await page.waitForFunction(
        () => document.querySelector('[data-testid="editor-panes"]')?.getAttribute('data-tab-drop') === 'true',
        undefined,
        { timeout: 5000 }
      );
      assert.equal(
        await page.getByTestId('pane-drop-target').isVisible(),
        true,
        'a tab held over the body must offer the split before it is released'
      );
      await page.evaluate(() => {
        document
          .querySelector('[data-testid="editor-panes"]')
          .dispatchEvent(
            new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: window.__tabDrag })
          );
      });
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="editor-panes"]')?.getAttribute('data-count') === '2' &&
          document.querySelector('[data-testid="editor-panes"]')?.getAttribute('data-views') ===
            'actual,expected',
        undefined,
        { timeout: 5000 }
      );
      assert.equal(
        await page.getByTestId('pane-expected').isVisible(),
        true,
        'dropping a tab must open that view in the new pane'
      );
      await page.getByTestId('pane-close-expected').click();
      await page.getByTestId('pane-actual').waitFor({ state: 'visible', timeout: 5000 });

      await page.getByTestId('btn-pane-split').click();
      await page.getByTestId('editor-main').waitFor({ state: 'visible', timeout: 10000 });
      assert.equal(
        await page.getByTestId('editor-main').isVisible(),
        true,
        'splitting from an output must bring the editor back beside it'
      );
      const panes = () =>
        page.evaluate(() => {
          const editor = document.querySelector('[data-testid="pane-main"]')?.getBoundingClientRect();
          const actual = document.querySelector('[data-testid="pane-actual"]')?.getBoundingClientRect();
          const box = document.querySelector('[data-testid="editor-panes"]');
          return {
            axis: box?.getAttribute('data-axis'),
            split: box?.getAttribute('data-split'),
            // From an output, Split puts the editor in the second slot, so "beside" is whichever way
            // round the two panes were opened - not "editor on the left" every time.
            beside:
              !!editor &&
              !!actual &&
              (actual.left >= editor.right - 8 || editor.left >= actual.right - 8) &&
              Math.abs(actual.top - editor.top) < 48,
            stacked:
              !!editor &&
              !!actual &&
              Math.abs(actual.left - editor.left) < 8 &&
              (actual.bottom <= editor.top + 8 || editor.bottom <= actual.top + 8),
          };
        });
      const side = await panes();
      assert.equal(side.split, 'split', 'two views must be on screen');
      assert.equal(side.axis, 'columns', 'a fresh split divides side by side');
      assert.equal(side.beside, true, 'a column split puts the second pane beside the first');

      // Splitting from an output puts the code in the second slot. Close it, return to the code and
      // open the split again from main, so the arrangement the reload and the rows split below read
      // is the code-then-output one the rest of this scenario is written against.
      await page.getByTestId('btn-pane-close').click();
      await page.getByTestId('editor-tab-main').waitFor({ state: 'visible', timeout: 5000 });
      await page.getByTestId('editor-tab-main').click();
      await page.getByTestId('editor-main').waitFor({ state: 'visible', timeout: 5000 });
      await page.getByTestId('btn-pane-split').click();
      // The reload below reads the arrangement back out of storage, so wait for that write: two views.
      await page.waitForFunction(() => {
        try {
          return (JSON.parse(localStorage.getItem('mechalab_editor_panes_v1') ?? 'null')?.views?.length ?? 0) === 2;
        } catch {
          return false;
        }
      }, undefined, { timeout: 5000 });

      await page.reload({ waitUntil: 'domcontentloaded' });
      await waitForEditor(page, undefined, 30000);
      await page.waitForFunction(
        () =>
          Boolean(
            document.querySelector('[data-testid="editor-panes"], [data-testid="btn-toggle-editor"]')
          ),
        undefined,
        { timeout: 15000 }
      );
      // Study opens folded; the split is still the stored arrangement underneath it.
      if (!(await page.getByTestId('editor-panes').isVisible())) {
        await page.getByTestId('btn-toggle-editor').click();
        await page.waitForTimeout(150);
      }
      assert.equal(
        await page.getByTestId('editor-main').isVisible(),
        true,
        'the split is a preference: it must survive a reload'
      );
      assert.equal(
        await page.getByTestId('btn-pane-rows').count(),
        1,
        'the split controls must report the arrangement they are in'
      );

      await page.getByTestId('btn-pane-rows').click();
      await page.waitForTimeout(350);
      const stacked = await panes();
      assert.equal(stacked.axis, 'rows');
      assert.equal(stacked.stacked, true, 'the rows split stacks the second pane under the first');
      assert.ok(
        await page.evaluate(() => {
          const body = document.querySelector('[data-testid="editor-panes"]');
          const floor = Math.min(window.innerHeight * 0.65, 36 * 16);
          return (body?.getBoundingClientRect().height ?? Infinity) <= Math.ceil(floor) + 2;
        }),
        'a stacked split must share one bounded body height instead of growing with both panes'
      );

      // The pane a tab press fills is the one last clicked, so the two outputs can share the split:
      // focus the code pane, then ask the Expected tab for it. Without this the first tab press
      // always replaced the focused pane and Actual beside Expected was not reachable.
      await page.getByTestId('editor-tab-main').click();
      await page.waitForTimeout(200);
      await page.getByTestId('pane-main').click();
      await page.getByTestId('editor-tab-expected').click();
      await page.waitForFunction(() =>
        document.querySelector('[data-testid="editor-panes"]')?.getAttribute('data-views') === 'expected,actual',
        undefined, { timeout: 5000 });
      const outputs = await page.evaluate(() => {
        const box = document.querySelector('[data-testid="editor-panes"]');
        return {
          focus: box?.getAttribute('data-focus'),
          views: box?.getAttribute('data-views'),
          visible: [...(box?.querySelectorAll('[data-pane]') ?? [])]
            .filter((pane) => pane.getBoundingClientRect().height > 0)
            .map((pane) => pane.getAttribute('data-pane'))
            .sort(),
        };
      });
      assert.deepEqual(
        outputs.visible,
        ['actual', 'expected'],
        'clicking a pane then its tab must put Expected and Run output on screen together'
      );
      assert.equal(
        outputs.views,
        'expected,actual',
        'the output the learner asked for goes into the pane they clicked, not the other one'
      );

      await page.getByTestId('btn-pane-close').click();
      await page.getByTestId('btn-pane-split').waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(
        await page.getByTestId('btn-pane-split').count(),
        1,
        'closing the split returns the one-pane control'
      );
      assert.equal(
        await page.getByTestId('pane-main').isVisible() && await page.getByTestId('pane-actual').isVisible(),
        false,
        'one view stays on screen after the split closes'
      );
      await page.getByTestId('editor-tab-main').click();
      await page.getByTestId('editor-main').waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await page.getByTestId('editor-main').isVisible(), true, 'the main tab returns the code');

      // 5d-i. Each pane in a split has its own close: it takes that view away and leaves the rest in
      //       order. The pane's chrome also stays clear of itself — the close keeps the corner, the
      //       drag grip sits beside it, and the placement chips start past both.
      await page.getByTestId('btn-pane-split').click();
      await page.getByTestId('pane-close-main').waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(
        await page.getByTestId('pane-close-main').count(),
        1,
        'each pane in a split must carry its own close'
      );
      const paneChrome = await page.evaluate(() => {
        const box = (id) => {
          const element = document.querySelector(`[data-testid="${id}"]`);
          if (!element) return null;
          const rect = element.getBoundingClientRect();
          return {
            left: Math.round(rect.left),
            right: Math.round(rect.right),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          };
        };
        return { close: box('pane-close-main'), grip: box('pane-drag-1') };
      });
      assert.ok(paneChrome.close && paneChrome.grip, 'a split pane must draw both a close and a grip');
      assert.ok(
        paneChrome.grip.width > paneChrome.grip.height,
        `the drag grip is a short, wide pill so it covers little of the pane's first line; got ${paneChrome.grip.width}×${paneChrome.grip.height}`
      );
      assert.ok(
        paneChrome.grip.right <= paneChrome.close.left,
        `the drag grip must stay clear of the close; the grip ends at ${paneChrome.grip?.right} and the close starts at ${paneChrome.close?.left}`
      );
      await page.getByTestId('pane-close-actual').click();
      await page.getByTestId('pane-actual').waitFor({ state: 'hidden', timeout: 5000 });
      assert.equal(
        await page.getByTestId('pane-actual').isVisible(),
        false,
        'a pane close must take only that view away'
      );
      assert.equal(
        await page.getByTestId('pane-main').isVisible(),
        true,
        'the pane beside the closed one must stay open'
      );
      assert.equal(
        await page.getByTestId('btn-pane-split').count(),
        1,
        'the last pane left returns the one-pane control'
      );

      // 5d-ii. A close is reversible: the offer in the body puts the view back where it was, slot
      //        included. A close pressed from the keyboard took its button's focus with it, so the
      //        offer takes the focus in turn and Enter on it undoes the close.
      await page.getByTestId('editor-tab-main').click();
      await page.waitForTimeout(150);
      await page.getByTestId('btn-pane-split').click();
      await page.getByTestId('pane-close-main').waitFor({ state: 'visible', timeout: 5000 });
      await page.getByTestId('pane-close-main').focus();
      await page.keyboard.press('Enter');
      await page.getByTestId('pane-undo').waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(
        await page.getByTestId('pane-undo').isVisible(),
        true,
        'closing a pane must leave an Undo in the body'
      );
      assert.equal(
        await page.evaluate(() => document.activeElement?.getAttribute('data-testid')),
        'btn-pane-undo',
        'a keyboard close must put the focus on its Undo'
      );
      assert.equal(
        await page.getByTestId('pane-main').isVisible(),
        false,
        'the closed pane must leave the screen before it comes back'
      );
      await page.keyboard.press('Enter');
      await page.getByTestId('pane-main').waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(
        await page.getByTestId('pane-main').isVisible(),
        true,
        'Undo must bring the closed view back'
      );
      assert.equal(
        await page.getByTestId('pane-main').getAttribute('data-slot'),
        '0',
        'Undo must put the view back in the slot it left'
      );
      assert.equal(
        await page.getByTestId('pane-undo').count(),
        0,
        'Undo must take its own offer away'
      );
      // A pointer close leaves the focus on the button that unmounts, so ⌥Z is the keyboard's way
      // back without reaching for the offer it has just drawn.
      await page.getByTestId('pane-close-main').click();
      await page.getByTestId('pane-undo').waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(
        await page.getByTestId('pane-undo').isVisible(),
        true,
        'the pointer close must offer its Undo before ⌥Z can take it'
      );
      assert.equal(
        await page.getByTestId('pane-main').isVisible(),
        false,
        'the pointer close must take the pane away'
      );
      await page.keyboard.press('Alt+z');
      await page.getByTestId('pane-main').waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(
        await page.getByTestId('pane-main').isVisible(),
        true,
        '⌥Z must put the closed pane back'
      );
      assert.equal(
        await page.getByTestId('pane-main').getAttribute('data-slot'),
        '0',
        '⌥Z must restore the slot too, not just the view'
      );
      assert.equal(
        await page.getByTestId('pane-undo').count(),
        0,
        '⌥Z must take its own offer away'
      );
      // The split these checks opened goes away again, so the scenarios after this one draw the
      // one-pane body they were written against.
      await page.getByTestId('btn-pane-close').click();
      await page.getByTestId('pane-actual').waitFor({ state: 'hidden', timeout: 5000 });
      assert.equal(
        await page.getByTestId('pane-actual').isVisible(),
        false,
        'the undo checks must leave the body as one pane'
      );
      assert.equal(
        await page.getByTestId('pane-main').isVisible(),
        true,
        'the undo checks must leave the editor on screen'
      );

      // 5d-iii. The workflow is a fifth view: the learner's own cards for how the problem gets
      //        solved. The checklist names what a card is missing and never disables Run, and the
      //        cards are authored work, so a reload finds them again under the lesson's own key.
      {
        await page.getByTestId('editor-tab-workflow').click();
        await page.getByTestId('panel-workflow').waitFor({ state: 'visible', timeout: 5000 });
        assert.equal(
          await page.getByTestId('panel-workflow').isVisible(),
          true,
          'the Workflow tab must show the workflow panel'
        );
        assert.equal(
          await page.getByTestId('workflow-empty').isVisible(),
          true,
          'a lesson nobody has drawn yet must offer a start, not a blank card'
        );
        // The how-to is a first-visit card, not a permanent header: one dismissal leaves the
        // one-press toggle, and an empty lesson must not reopen the card on the next load.
        if (await page.getByTestId('workflow-howto').count()) {
          await page.getByTestId('workflow-howto-dismiss').click();
        }
        await page.waitForTimeout(200);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitForEditor(page, undefined, 30000);
        await page.waitForFunction(
          () => Boolean(document.querySelector('[data-testid="editor-panes"], [data-testid="panel-workflow"]')),
          undefined,
          { timeout: 15000 }
        );
        if (!(await page.getByTestId('panel-workflow').isVisible().catch(() => false))) {
          await page.getByTestId('editor-tab-workflow').click();
          await page.getByTestId('panel-workflow').waitFor({ state: 'visible', timeout: 5000 });
        }
        assert.equal(
          await page.getByTestId('workflow-howto').count(),
          0,
          'a dismissed how-to must not reopen on a lesson with no workflow'
        );
        assert.equal(
          await page.getByTestId('workflow-howto-toggle').count(),
          1,
          'the one-press how-to must still be there after a dismissal'
        );
        await page.getByTestId('workflow-start-blank').click();
        // The canvas is a lazy chunk (`WorkflowPanel.tsx`): the card arrives when it arrives, and the
        // assertion waits for the card rather than for a stopwatch.
        await page.locator('[data-node-id]').first().waitFor({ state: 'visible', timeout: 15000 });
        assert.equal(
          await page.locator('[data-node-id]').count(),
          1,
          'a blank workflow must open on one editable card, not on nothing'
        );
        await page.getByTestId('workflow-add-compute').click();
        await page.locator('[data-node-id]').nth(1).waitFor({ state: 'visible', timeout: 15000 });
        assert.equal(
          await page.locator('[data-node-id]').count(),
          2,
          'a palette press must spawn a card on the canvas'
        );
        // Inline editing: the card is the form. No edit mode, no second panel to open.
        await page.getByTestId('workflow-node-title-1').fill('Divide');
        await page.getByTestId('workflow-node-detail-1').fill('12.0 / 2.4 = 5.00');
        await page.waitForFunction(() => (document.querySelector('[data-testid="workflow-issues"]')?.textContent ?? '').includes('has a number but no unit'), undefined, { timeout: 5000 });
        assert.match(
          await page.getByTestId('workflow-issues').innerText(),
          /has a number but no unit/,
          'a compute with a number and no unit must be named, with the card it belongs to'
        );
        assert.equal(
          await page.getByTestId('btn-run-verify').isEnabled(),
          true,
          'an open checklist item is advice: it must never disable Run'
        );
        await page.getByTestId('workflow-node-unit-1').fill('A');
        await page.waitForFunction(() => !(document.querySelector('[data-testid="workflow-issues"]')?.textContent ?? '').includes('has a number but no unit'), undefined, { timeout: 5000 });
        assert.doesNotMatch(
          await page.getByTestId('workflow-issues').innerText(),
          /has a number but no unit/,
          'naming the unit must close that item rather than leave a stale one'
        );

        // Dragging: a card follows the pointer by its header and lands where it was released.
        // Centre the paper first: the panel sits wherever the Python tab left the page, and at a
        // 720 px window its top — and this card's grip — can sit under the sticky header, where a
        // press lands on the header rather than on the card.
        // Instant, then settled: the page scrolls smoothly by default, and a press taken while it is
        // still gliding lands on whatever the card was over rather than the card.
        await page.getByTestId('workflow-canvas').evaluate((element) => {
          element.scrollIntoView({ block: 'center', behavior: 'instant' });
        });
        await page.waitForFunction(() => {
          const y = window.scrollY;
          return new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(window.scrollY === y)))
          );
        });
        const cardBefore = await page.getByTestId('workflow-node-1').boundingBox();
        const grip = await page.getByTestId('workflow-node-drag-1').boundingBox();
        await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
        await page.mouse.down();
        await page.mouse.move(grip.x + grip.width / 2 + 120, grip.y + grip.height / 2, { steps: 8 });
        await page.mouse.up();
        await page.waitForTimeout(350);
        const cardAfter = await page.getByTestId('workflow-node-1').boundingBox();
        assert.ok(
          Math.abs(cardAfter.x - cardBefore.x - 120) <= 14 && Math.abs(cardAfter.y - cardBefore.y) <= 14,
          `a dragged card must follow the pointer, but it moved ${Math.round(cardAfter.x - cardBefore.x)}x${Math.round(cardAfter.y - cardBefore.y)}`
        );

        // One handle on each of the four sides, and each is both an inlet and an outlet: a flow
        // drawn bottom-up or sideways needs no scrolling around. Only right and left carry order;
        // the vertical pair is for joins and loops that would cross the line otherwise.
        for (const side of ['left', 'right', 'top', 'bottom']) {
          assert.equal(
            await page.locator(`[data-testid^="workflow-node-port-${side}-"]`).count(),
            2,
            `both cards must offer a handle on their ${side} side`
          );
        }
        // An arrow is drawn from a dot on a card's right edge to an inlet on the card it feeds.
        assert.equal(
          await page.locator('svg g[data-testid^="workflow-edge-"]').count(),
          0,
          'a fresh workflow has no arrows'
        );
        // A dot is only a place the pointer can land once the panel has stopped moving, and after the
        // edits above the outlet can sit *under* the page's sticky header, where a press lands on the
        // header and arms nothing. `scrollIntoViewIfNeeded` is not enough — a covered dot is still in
        // the viewport — so centre it, wait for its box to hold still (the save status arrives a beat
        // after the edit and rewraps the header), and measure the target *after* the press, because
        // starting an arrow opens the inspector below the paper and shortens it.
        const outPort = page.getByTestId('workflow-node-port-right-0');
        const inPort = page.getByTestId('workflow-node-port-top-1');
        const still = async (locator) => {
          let box = await locator.boundingBox();
          for (let tries = 0; tries < 20; tries += 1) {
            await page.waitForTimeout(50);
            const next = await locator.boundingBox();
            if (next && box && Math.abs(next.x - box.x) < 0.5 && Math.abs(next.y - box.y) < 0.5) return next;
            box = next;
          }
          return box;
        };
        await outPort.evaluate((dot) => dot.scrollIntoView({ block: 'center', inline: 'nearest' }));
        const outDot = await still(outPort);
        await page.mouse.move(outDot.x + outDot.width / 2, outDot.y + outDot.height / 2);
        await page.mouse.down();
        const targetCard = await still(inPort);
        await page.mouse.move(
          targetCard.x + targetCard.width / 2,
          targetCard.y + targetCard.height / 2,
          { steps: 10 }
        );
        await page.mouse.up();
        await page.waitForTimeout(350);
        assert.equal(
          await page.locator('svg g[data-testid^="workflow-edge-"]').count(),
          1,
          'dragging from a right outlet to a top inlet must draw one directed arrow, not cancel'
        );

        // The workflow document is written through the storage layer (IndexedDB-backed), so there is
        // no localStorage read that proves this write landed: a 10 s wait on the key timed out in
        // run 1 while the reload found the card. The sleep is the flush it says it is.
        await page.waitForTimeout(700);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitForEditor(page, undefined, 30000);
        await page.waitForFunction(
          () => Boolean(document.querySelector('[data-testid="editor-panes"], [data-testid="panel-workflow"]')),
          undefined,
          { timeout: 15000 }
        );
        if (!(await page.getByTestId('panel-workflow').isVisible().catch(() => false))) {
          await page.getByTestId('editor-tab-workflow').click();
          await page.getByTestId('panel-workflow').waitFor({ state: 'visible', timeout: 5000 });
        }
        assert.equal(
          await page.getByTestId('workflow-node-title-1').inputValue(),
          'Divide',
          'the cards are authored work: they must survive a reload'
        );
        assert.equal(
          await page.locator('svg g[data-testid^="workflow-edge-"]').count(),
          1,
          'the arrow is authored work too: a reload must find it'
        );
        // A branch card owns its condition, and that condition is what its arrow says: typed on the
        // card, shown on the canvas, exported, and still there after a reload.
        await page.getByTestId('workflow-mode-code').click();
        await page.waitForTimeout(200);
        await page.getByTestId('workflow-add-branch').click();
        await page.getByTestId('workflow-node-condition-2').waitFor({ state: 'visible', timeout: 5000 });
        await page.getByTestId('workflow-node-condition-2').fill('draw > 3.2 A');
        await page.waitForFunction((want) => document.querySelector('[data-testid="workflow-node-condition-2"]')?.value === want, 'draw > 3.2 A', { timeout: 5000 });
        // Tap-then-tap: the phone's way to draw the same arrow, and independent of where the
        // canvas is scrolled — the first press arms the branch, the second lands on the target dot.
        await page.getByTestId('workflow-node-port-right-2').click();
        await page.waitForTimeout(150);
        await page.getByTestId('workflow-node-port-top-1').click();
        await page.waitForTimeout(350);
        assert.equal(
          await page.locator('svg g[data-testid^="workflow-edge-"]').count(),
          2,
          'a branch condition needs its own arrow, drawn from the branch card'
        );
        assert.equal(
          await page.getByTestId('workflow-edge-label-1').innerText(),
          'draw > 3.2 A',
          'typing a condition on a branch card must label its arrow without a second form'
        );
        // An arrow says what it carries. The first arrow (given → compute) is unclassified, so it
        // opens on Control; making it a Data run gives it its own line, its own arrowhead and a
        // label of its own — and the branch card's condition still outranks a label on *its* arrows.
        assert.equal(
          await page.getByTestId('workflow-edge-kind-0').innerText(),
          'Control',
          'an arrow nobody classified must say Control, not nothing'
        );
        await page.getByTestId('workflow-edge-kind-0').click();
        await page.waitForTimeout(200);
        assert.equal(
          await page.getByTestId('workflow-edge-inspector-0').isVisible(),
          true,
          'pressing an arrow’s kind must open the palette that edits it'
        );
        assert.equal(
          await page.locator('[data-testid^="workflow-edge-type-"]').count(),
          6,
          'the palette must offer every kind an arrow can carry'
        );
        const dashBefore = await page
          .locator('svg g[data-testid="workflow-edge-0"] path')
          .evaluate((el) => getComputedStyle(el).strokeDasharray);
        await page.getByTestId('workflow-edge-type-data-0').click();
        await page.waitForFunction((was) => {
          const path = document.querySelector('svg g[data-testid="workflow-edge-0"] path');
          return Boolean(path) && getComputedStyle(path).strokeDasharray !== was;
        }, dashBefore, { timeout: 5000 });
        const dataStroke = await page.locator('svg g[data-testid="workflow-edge-0"] path').evaluate((el) => ({
          dash: getComputedStyle(el).strokeDasharray,
          width: getComputedStyle(el).strokeWidth,
          marker: el.getAttribute('marker-end'),
        }));
        assert.notEqual(
          dataStroke.dash,
          'none',
          'a data arrow must be dashed: the kind has to be visible without reading the chip'
        );
        assert.equal(
          dataStroke.marker,
          'url(#workflow-arrow-data)',
          'each kind must carry its own arrowhead, not the control-flow one'
        );
        assert.equal(
          await page.getByTestId('workflow-edge-kind-0').innerText(),
          'Data',
          'the chip must name the kind the arrow now carries'
        );
        // Sockets: a data run plugs DATA into both ends, so the card's own dots say what they are —
        // and moving one end puts that socket on the dot, which is where a learner reads it.
        assert.equal(
          await page.getByTestId('workflow-edge-port-to-0').inputValue(),
          '',
          'an untouched end must sit on its kind’s own socket, not store a duplicate of it'
        );
        assert.equal(
          await page.getByTestId('workflow-node-port-right-0').getAttribute('data-port-kind'),
          'data',
          'a data arrow must plug a DATA socket into the card it leaves'
        );
        assert.match(
          await page.getByTestId('workflow-node-port-right-0').getAttribute('aria-label'),
          /DATA socket/,
          'the socket must be named for a screen reader, not only drawn'
        );
        await page.getByTestId('workflow-edge-port-to-0').selectOption('in');
        await page.waitForFunction(() => document.querySelector('[data-testid="workflow-node-port-top-1"]')?.getAttribute('data-port-kind') === 'in', undefined, { timeout: 5000 });
        assert.equal(
          await page.getByTestId('workflow-node-port-top-1').getAttribute('data-port-kind'),
          'in',
          'choosing IN for an end must show IN on the dot it lands on'
        );
        await page.getByTestId('workflow-edge-label-input-0').fill('12.0 / 2.4');
        await page.waitForFunction(() => (document.querySelector('[data-testid="workflow-edge-label-0"]')?.textContent ?? '').trim() === '12.0 / 2.4', undefined, { timeout: 5000 });
        assert.equal(
          await page.getByTestId('workflow-edge-label-0').innerText(),
          '12.0 / 2.4',
          'a typed arrow can be labelled on the edge itself'
        );
        await page.getByTestId('workflow-edge-close-0').click();
        await page.waitForTimeout(150);
        assert.equal(
          await page.getByTestId('workflow-edge-inspector-0').count(),
          0,
          'Done must put the palette away'
        );
        // Same flush as above: the edge edit is persisted on the panel's debounce through the
        // IndexedDB-backed store, which no assertion in the page can read. Kept, with the reason.
        await page.waitForTimeout(600);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitForEditor(page, undefined, 30000);
        await page.waitForFunction(
          () => Boolean(document.querySelector('[data-testid="editor-panes"], [data-testid="panel-workflow"]')),
          undefined,
          { timeout: 15000 }
        );
        if (!(await page.getByTestId('panel-workflow').isVisible().catch(() => false))) {
          await page.getByTestId('editor-tab-workflow').click();
          await page.getByTestId('panel-workflow').waitFor({ state: 'visible', timeout: 5000 });
        }
        assert.equal(
          await page.getByTestId('workflow-node-condition-2').inputValue(),
          'draw > 3.2 A',
          'the condition is authored work: a reload must find it in the card'
        );
        assert.equal(
          await page.getByTestId('workflow-edge-label-1').innerText(),
          'draw > 3.2 A',
          'the label is the card’s condition, so it must survive the reload too'
        );
        assert.equal(
          await page.getByTestId('workflow-edge-kind-0').innerText(),
          'Data',
          'an arrow’s kind is authored work: a reload must find it again'
        );
        assert.equal(
          await page.getByTestId('workflow-edge-label-0').innerText(),
          '12.0 / 2.4',
          'and so is the label typed on a typed arrow'
        );
        assert.equal(
          await page.getByTestId('workflow-node-port-top-1').getAttribute('data-port-kind'),
          'in',
          'a chosen socket is authored work too: a reload must find IN where it was placed'
        );
        // Back to the two cards the rest of this block measures, in the palette it adds with.
        await page.getByTestId('workflow-node-delete-2').click();
        await page.waitForFunction(() => document.querySelectorAll('[data-node-id]').length === 2, undefined, { timeout: 5000 });
        await page.getByTestId('workflow-mode-analysis').click();
        await page.waitForFunction(() => document.querySelectorAll('[data-node-id]').length === 2, undefined, {
          timeout: 10000,
        });
        assert.equal(
          await page.locator('[data-node-id]').count(),
          2,
          'the branch check must leave the two cards the cap and fit checks below measure'
        );
        // The cap refuses at the interaction: 24 cards stand, the 25th is rejected with a
        // sentence, and a reload finds exactly the 24 the screen showed — not a trimmed document.
        await page.evaluate(async () => {
          for (let index = 2; index < 24; index += 1) {
            document.querySelector('[data-testid="workflow-add-given"]').click();
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
        });
        await page.waitForFunction(() => document.querySelectorAll('[data-node-id]').length === 24, undefined, { timeout: 5000 });
        assert.equal(
          await page.locator('[data-node-id]').count(),
          24,
          '24 cards are the cap, and adding up to it must work'
        );
        await page.getByTestId('workflow-add-given').click();
        await page.waitForFunction(
          () => /at most 24 cards/.test(document.querySelector('[data-testid="workflow-status"]')?.textContent ?? ''),
          undefined,
          { timeout: 10000 }
        );
        assert.equal(
          await page.locator('[data-node-id]').count(),
          24,
          'the 25th card must be refused, not added and trimmed on the way to the store'
        );
        assert.match(
          await page.getByTestId('workflow-status').innerText(),
          /at most 24 cards/,
          'a refusal must say why, in the header the learner is looking at'
        );
        // A canvas is a bounded surface: 24 cards scroll inside the pane instead of turning the
        // lesson into a page four thousand pixels tall.
        const canvasBox = await page.getByTestId('workflow-canvas').evaluate((canvas) => ({
          client: canvas.clientHeight,
          scroll: canvas.scrollHeight,
          viewport: window.innerHeight,
        }));
        assert.ok(
          canvasBox.scroll > canvasBox.client,
          `24 cards must scroll inside the canvas, not grow it (${canvasBox.client} vs ${canvasBox.scroll})`
        );
        assert.ok(
          canvasBox.client <= canvasBox.viewport * 0.7 + 2,
          `the canvas must stay within 70% of the viewport, but it was ${canvasBox.client} of ${canvasBox.viewport}`
        );
        // The grip is the learner's only way to ask for a bigger or smaller diagram, and the paper
        // has to follow it both ways with the 24 cards still on the board.
        await assertWorkflowCanvasFollowsGrip(page);

        // Fit is a lens on the graph, not a document edit: it frames every card in the canvas and
        // 100% comes back to life size at the viewport's centre. The grip check above ends at the
        // lens the last resize left, and one control means both directions: while the view is shrunk
        // the same press is "back to 100%", so take that press first and start this check at life
        // size.
        const lensBeforeFit = await page.evaluate(() => {
          const grid = document.querySelector('[data-testid="workflow-canvas-grid"]');
          const transform = grid ? getComputedStyle(grid).transform : 'none';
          return transform && transform !== 'none' ? Number(transform.split('(')[1].split(',')[0]) : 1;
        });
        if (lensBeforeFit < 0.999) {
          await page.getByTestId('workflow-fit').click();
          await page.waitForTimeout(350);
        }
        await page.getByTestId('workflow-fit').click();
        await page.waitForTimeout(350);
        const fitted = await page.evaluate(() => {
          const canvas = document.querySelector('[data-testid="workflow-canvas"]');
          const grid = document.querySelector('[data-testid="workflow-canvas-grid"]');
          const box = canvas.getBoundingClientRect();
          const cards = [...document.querySelectorAll('[data-node-id]')];
          return {
            scale: grid.style.transform,
            button: document.querySelector('[data-testid="workflow-fit"]').textContent.trim(),
            inside: cards.every((card) => {
              const rect = card.getBoundingClientRect();
              return (
                rect.left >= box.left - 1 &&
                rect.right <= box.right + 1 &&
                rect.top >= box.top - 1 &&
                rect.bottom <= box.bottom + 1
              );
            }),
            cards: cards.length,
          };
        });
        assert.match(fitted.scale, /^scale\(0\./, `Fit must shrink the graph, but it left ${fitted.scale}`);
        assert.equal(fitted.inside, true, `Fit left a card outside the canvas (${fitted.cards} cards)`);
        assert.equal(fitted.button, '100%', 'a fitted canvas must offer the way back to life size');
        await page.getByTestId('workflow-fit').click();
        await page.waitForTimeout(350);
        assert.equal(
          await page.getByTestId('workflow-canvas-grid').evaluate((grid) => grid.style.transform),
          'scale(1)',
          '100% must restore the canvas to life size'
        );

        // A point on bare paper, found rather than guessed: the seeded diagram's cards move as the
        // suite edits it, so a fixed coordinate can land on one and start a card drag instead of a
        // pan (or open that card's menu rather than the paper's).
        // A menu or dialog left open from an earlier step makes the page behind it inert, and an
        // inert canvas has no hit-testable paper at any scroll offset: close it before searching.
        await page.keyboard.press('Escape');
        await page.waitForTimeout(120);
        // A dialog opening or closing leaves the page behind it inert; wait until the canvas is
        // hit-testable again instead of racing that frame.
        await page
          .waitForFunction(
            () => {
              const canvas = document.querySelector('[data-testid="workflow-canvas"]');
              if (!canvas) return false;
              const rect = canvas.getBoundingClientRect();
              const x = Math.min(Math.max(rect.left + rect.width / 2, 0), window.innerWidth - 1);
              const y = Math.min(Math.max(rect.top + rect.height / 2, 0), window.innerHeight - 1);
              const hit = document.elementFromPoint(x, y);
              return Boolean(hit && hit.closest('[data-testid="workflow-canvas"]'));
            },
            undefined,
            { timeout: 10000 }
          )
          .catch(() => {});
        // The seeded diagram is taller than the pane, so one windowful of paper is not guaranteed:
        // the search walks the visible part of the canvas at every scroll offset until it finds a
        // point the pointer can hit as bare paper. It stays clear of both scrollbars, because a
        // right-click on a scrollbar reads as a canvas hit but opens no menu.
        const scanPaper = (minX) =>
          page.getByTestId('workflow-canvas').evaluate((canvas, minX) => {
            const scan = () => {
              const rect = canvas.getBoundingClientRect();
              const top = Math.max(rect.top + 40, 40);
              const bottom = Math.min(rect.bottom - 20, window.innerHeight - 20);
              const left = Math.max(rect.left + 40, minX);
              const right = Math.min(rect.right - 30, window.innerWidth - 30);
              for (let y = top; y < bottom; y += 8) {
                for (let x = left; x < right; x += 8) {
                  const hit = document.elementFromPoint(x, y);
                  const taken =
                    hit?.closest(
                      '[data-node-id],[data-lane-band],[data-testid^="workflow-edge-"],[data-testid^="workflow-group-"],button,input,textarea,select,a'
                    ) ?? null;
                  if (!taken && hit?.closest('[data-testid="workflow-canvas"]')) return { x, y };
                }
              }
              return null;
            };
            // `instant`: a smooth scroll would still be moving when the point is clicked, and the
            // press would land wherever the paper had got to. The scan and the click see one layout.
            canvas.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
            const start = canvas.scrollTop;
            const span = Math.max(0, canvas.scrollHeight - canvas.clientHeight);
            for (let offset = 0; offset <= span; offset += 120) {
              canvas.scrollTop = offset;
              const found = scan();
              if (found) return found;
            }
            canvas.scrollTop = start;
            return null;
          }, minX);
        // A diagram can be drawn wide enough that no windowful has a bare point left. Fit is the
        // app's own way to make room, so a search that finds nothing asks for it once and looks
        // again rather than reporting the paper missing.
        // `scrollIntoView` is a hint, not a state: a pane whose layout has not settled yet swallows
        // it, the scan is then handed a band of paper 160 px tall, and the step reads that as "the
        // canvas has no bare paper" - which is what made this assertion fail on a busy runner and
        // pass on a quiet one. The pane is therefore scrolled by hand, through the element that
        // actually scrolls, and the geometry is waited on: the canvas must be at least one card
        // tall inside the window before any scan runs. No timing assumption, and a failure says
        // which element scrolls and where the canvas ended up.
        const bringCanvasIntoView = async () => {
          let last = null;
          for (let attempt = 0; attempt < 4; attempt += 1) {
            last = await page.getByTestId('workflow-canvas').evaluate(async (canvas) => {
              const describe = (el) =>
                `${el.tagName.toLowerCase()}${el.getAttribute('data-testid') ? `[${el.getAttribute('data-testid')}]` : ''}`;
              let scroller = null;
              for (let node = canvas.parentElement; node && node !== document.documentElement; node = node.parentElement) {
                const style = getComputedStyle(node);
                if (
                  (style.overflowY === 'auto' || style.overflowY === 'scroll' || style.overflowY === 'overlay') &&
                  node.scrollHeight > node.clientHeight + 1
                ) {
                  scroller = node;
                  break;
                }
              }
              const before = canvas.getBoundingClientRect();
              if (scroller) {
                const paneTop = scroller.getBoundingClientRect().top;
                scroller.scrollTo({ top: scroller.scrollTop + before.top - paneTop - 8, behavior: 'instant' });
              } else {
                canvas.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' });
              }
              // The scroll is settled on, not slept through: two frames that report the same top mean
              // the pane has stopped moving, whatever it was doing when the scroll was asked for.
              const settledAt = await new Promise((resolve) => {
                let frames = 0;
                let previous = null;
                let stable = 0;
                const tick = () => {
                  const top = canvas.getBoundingClientRect().top;
                  stable = previous !== null && Math.abs(top - previous) < 0.5 ? stable + 1 : 0;
                  previous = top;
                  frames += 1;
                  if (stable >= 2) {
                    resolve(top);
                    return;
                  }
                  if (frames > 40) {
                    resolve(null);
                    return;
                  }
                  requestAnimationFrame(tick);
                };
                requestAnimationFrame(tick);
              });
              const rect = canvas.getBoundingClientRect();
              return {
                scroller: scroller ? `${describe(scroller)} ov=${getComputedStyle(scroller).overflowY}` : 'none',
                settled: settledAt !== null,
                top: Math.round(rect.top),
                bottom: Math.round(rect.bottom),
                visible: Math.round(Math.min(rect.bottom, window.innerHeight - 20) - Math.max(rect.top, 0)),
              };
            });
            if (last.settled && last.visible >= 200) return last;
            await page.waitForTimeout(120);
          }
          assert.fail(
            `the workflow canvas could not be brought into view (${JSON.stringify(last)}): ` +
              'the pane that scrolls it never gave it one card of height in the window, so no scan ' +
              'could see bare paper'
          );
        };
        const emptySpot = async (minX) => {
          await bringCanvasIntoView();
          const found = await scanPaper(minX);
          if (found) return found;
          const fit = page.getByTestId('workflow-fit');
          if ((await fit.count()) === 0) return null;
          await fit.click();
          await page.waitForTimeout(350);
          return scanPaper(minX);
        };
        // The margins are a placement rule as much as a hit test: a press within a card's width of
        // the canvas's edge makes the app clamp the card it adds inward, so a point nearer the
        // border than that would fail the "lands under the pointer" check it is chosen for.
        // A drag from a dot must end on paper the pointer can reach in the same windowful: the
        // canvas may not scroll between the press and the release, or the dot slides out from
        // under the held button and no drag ever starts. This scan looks only at what is on
        // screen now, and never scrolls the paper.
        const bareSpotHere = (minX) =>
          page.getByTestId('workflow-canvas').evaluate((canvas, minX) => {
            const rect = canvas.getBoundingClientRect();
            const top = Math.max(rect.top + 40, 40);
            const bottom = Math.min(rect.bottom - 20, window.innerHeight - 20);
            const left = Math.max(rect.left + 40, minX);
            const right = Math.min(rect.right - 30, window.innerWidth - 30);
            for (let y = top; y < bottom; y += 8) {
              for (let x = left; x < right; x += 8) {
                const hit = document.elementFromPoint(x, y);
                const taken =
                  hit?.closest(
                    '[data-node-id],[data-lane-band],[data-testid^="workflow-edge-"],[data-testid^="workflow-group-"],button,input,textarea,select,a'
                  ) ?? null;
                if (!taken && hit?.closest('[data-testid="workflow-canvas"]')) return { x, y };
              }
            }
            return null;
          }, minX);

        // Drag empty paper to pan: a plain drag is the selection box now, so panning is the
        // explicit Alt-drag gesture (middle-drag and the arrow keys also pan). 24 cards stand taller
        // than the canvas, and the background is the handle that moves the view without a card.
        await page.getByTestId('workflow-canvas').evaluate((canvas) => {
          canvas.scrollTop = 0;
        });
        const panSpot = await emptySpot(0);
        assert.ok(panSpot, 'panning needs bare paper to start on');
        await page.keyboard.down('Alt');
        await page.mouse.move(panSpot.x, panSpot.y);
        await page.mouse.down();
        await page.mouse.move(panSpot.x, panSpot.y - 160, { steps: 8 });
        await page.mouse.up();
        await page.keyboard.up('Alt');
        await page.waitForFunction(() => (document.querySelector('[data-testid="workflow-canvas"]')?.scrollTop ?? 0) > 80, undefined, { timeout: 5000 });
        const panned = await page.getByTestId('workflow-canvas').evaluate((canvas) => canvas.scrollTop);
        assert.ok(panned > 80, `Alt-dragging empty paper must pan the canvas, but it scrolled ${panned}px`);

        // Keyboard pan: the focused paper takes the arrows, and the card under focus keeps its own
        // nudge — the same key must never do both.
        await page.getByTestId('workflow-canvas').evaluate((canvas) => {
          canvas.scrollTop = 0;
        });
        await page.getByTestId('workflow-canvas').focus();
        const cardTopBeforePan = await page.getByTestId('workflow-node-0').evaluate((card) => parseFloat(card.style.top));
        await page.keyboard.press('ArrowDown');
        await page.waitForTimeout(200);
        assert.equal(
          await page.getByTestId('workflow-canvas').evaluate((canvas) => canvas.scrollTop),
          40,
          'one ArrowDown on the focused paper must pan 40 px'
        );
        assert.equal(
          await page.getByTestId('workflow-node-0').evaluate((card) => parseFloat(card.style.top)),
          cardTopBeforePan,
          'panning the paper must not move a card'
        );
        await page.getByTestId('workflow-canvas').evaluate((canvas) => {
          canvas.scrollTop = 0;
        });
        await page.getByTestId('workflow-node-drag-0').focus();
        const scrollBeforeNudge = await page.getByTestId('workflow-canvas').evaluate((canvas) => canvas.scrollTop);
        const topBeforeNudge = await page.getByTestId('workflow-node-0').evaluate((card) => parseFloat(card.style.top));
        await page.keyboard.press('ArrowDown');
        await page.waitForFunction((want) => parseFloat(document.querySelector('[data-testid="workflow-node-0"]')?.style.top ?? 'NaN') === want, topBeforeNudge + 8, { timeout: 5000 });
        assert.equal(
          await page.getByTestId('workflow-node-0').evaluate((card) => parseFloat(card.style.top)),
          topBeforeNudge + 8,
          'ArrowDown on a card header must nudge the card 8 px, not pan the paper'
        );
        assert.equal(
          await page.getByTestId('workflow-canvas').evaluate((canvas) => canvas.scrollTop),
          scrollBeforeNudge,
          'a card nudge must not also pan the canvas'
        );
        await page.getByTestId('workflow-clear').click();
        await page.getByTestId('workflow-clear-yes').click();
        await page.getByTestId('workflow-empty').waitFor({ state: 'visible', timeout: 5000 });
        assert.equal(
          await page.getByTestId('workflow-empty').isVisible(),
          true,
          'clearing must return the lesson to its empty state, not to a blank card'
        );

        // The badge and the advice are one numbering. Point the first card at the newest one and
        // the newcomer moves to second in reading order: it must wear 2, and the checklist must
        // call it Step 2. Before this, the badge counted insertion order and said 3.
        await page.getByTestId('workflow-start-blank').click();
        await page.getByTestId('workflow-add-compute').click();
        await page.getByTestId('workflow-add-answer').click();
        await page.waitForFunction(() => document.querySelectorAll('[data-node-id]').length === 3, undefined, { timeout: 5000 });
        // The ports are canvas coordinates, and the page may have scrolled above them in earlier
        // steps: bring the paper into view so both dots are on screen before a pointer drag.
        await page
          .getByTestId('workflow-canvas')
          .evaluate((canvas) => canvas.scrollIntoView({ block: 'center' }));
        await page.waitForTimeout(200);
        const arrowsBefore = await page.locator('[data-testid^="workflow-edge-kind-"]').count();
        const drawReorderEdge = async () => {
          const out = await page.getByTestId('workflow-node-port-right-0').boundingBox();
          await page.mouse.move(out.x + out.width / 2, out.y + out.height / 2);
          await page.mouse.down();
          // Measured after the press: starting a link can pan the paper under the pointer, and a dot
          // located before that release is somewhere else by the time the pointer arrives.
          await page.waitForTimeout(120);
          const target = await page.getByTestId('workflow-node-port-left-2').boundingBox();
          await page.mouse.move(
            target.x + target.width / 2,
            target.y + target.height / 2,
            { steps: 12 }
          );
          await page.mouse.up();
          await page.waitForTimeout(150);
        };
        await drawReorderEdge();
        // Wait for the arrow the drag draws, not for a stopwatch: the badge renumbering is part of the
        // same commit, so an arrow on screen is the condition the assertion below needs. A pointer
        // gesture can miss under the partition's parallel load, so retry it once with fresh boxes
        // rather than treating a missed drag as a missing feature.
        const reorderEdge = page.locator('[data-testid^="workflow-edge-kind-"]').nth(arrowsBefore);
        try {
          await reorderEdge.waitFor({ timeout: 5000 });
        } catch {
          await drawReorderEdge();
          await reorderEdge.waitFor({ timeout: 15000 });
        }
        assert.equal(
          (await page.getByTestId('workflow-node-number-2').textContent())?.trim(),
          '2',
          'the card the arrow moved into second place must wear 2'
        );
        assert.match(
          await page.getByTestId('workflow-issues').innerText(),
          /Step 2 needs a title/,
          'and the checklist must call that same card Step 2'
        );

        // A frame is drawn, not assembled: arm Group, drag a box across the cards, name it on its
        // chip, then move the chip — all members travel together, one card deleted shrinks the
        // frame, and a reload finds the name and the membership.
        //
        // Fit first: the box is drawn over the visible paper, and a card below the fold must not
        // be silently left outside the frame. Fit brings all three cards into the canvas; the test
        // restores 100% after the frame exists.
        const allCardIds = await page.evaluate(() =>
          [...document.querySelectorAll('[data-node-id]')].map((card) => card.getAttribute('data-node-id'))
        );
        await page.getByTestId('workflow-fit').click();
        await page.waitForTimeout(350);
        await page.getByTestId('workflow-group-draw').click();
        assert.match(
          await page.getByTestId('workflow-status').innerText(),
          /Drag a box/,
          'arming Group must say what the next drag will do'
        );
        // The palette press above scrolled the page just far enough to show its button, which can leave
        // the paper's foot below the window. Centre it first: the box is drawn in viewport pixels, and
        // a corner outside the window would start the drag on nothing.
        await page.getByTestId('workflow-canvas').evaluate((canvas) => canvas.scrollIntoView({ block: 'center' }));
        // Kept: the frame is drawn from this box, and the cards' positions settle after Group is armed;
        // nothing in the DOM says all three are inside the box yet. Run 1 drew a 2-of-3 frame with a
        // box-on-screen condition, so this is a settle, not a condition that exists yet.
        await page.waitForTimeout(250);
        const groupCanvas = await page.getByTestId('workflow-canvas').boundingBox();
        await page.mouse.move(groupCanvas.x + groupCanvas.width - 24, groupCanvas.y + groupCanvas.height - 24);
        await page.mouse.down();
        await page.mouse.move(groupCanvas.x + 4, groupCanvas.y + 4, { steps: 10 });
        await page.mouse.up();
        await page.waitForFunction(() => Boolean(document.querySelector('[data-testid="workflow-group-0"]')), undefined, {
          timeout: 10000,
        });
        assert.equal(
          await page.getByTestId('workflow-group-0').count(),
          1,
          'a box across the cards must produce a frame'
        );
        assert.equal(
          await page.getByTestId('workflow-group-title-0').inputValue(),
          'Group 1',
          'a new frame starts named by its place, and the name is edited where it sits'
        );
        const framedTop = await page.getByTestId('workflow-group-0').evaluate((frame) => parseFloat(frame.style.top));
        assert.ok(
          framedTop >= 0,
          `a frame on the first column must not lose its name chip above the paper (top ${framedTop})`
        );
        assert.ok(
          await page.evaluate(() => {
            const chip = document.querySelector('[data-testid="workflow-group-chip-0"]').getBoundingClientRect();
            const grid = document.querySelector('[data-testid="workflow-canvas-grid"]').getBoundingClientRect();
            return chip.bottom <= grid.bottom;
          }),
          'the chip hangs below the last card, so the grid must reserve air for it'
        );
        await page.getByTestId('workflow-group-title-0').fill('Winding → driver');
        await page.waitForFunction((want) => document.querySelector('[data-testid="workflow-group-title-0"]')?.value === want, 'Winding → driver', { timeout: 5000 });
        // The frame was drawn at Fit scale. Put the paper back to life size, so the pointer delta
        // below is canvas pixels and the open column is not hidden by the lens.
        if ((await page.getByTestId('workflow-canvas-grid').evaluate((grid) => grid.style.transform)) !== 'scale(1)') {
          await page.getByTestId('workflow-fit').click();
          await page.waitForTimeout(350);
        }
        // Read the cards the frame actually holds, not every card on the paper. The box is drawn
        // across the visible canvas, so a card that scrolled below it is legitimately outside; only
        // the members are expected to travel. This helper is also the reload/deletion check below.
        const readFrameCards = () =>
          page.evaluate(() => {
            const frame = document.querySelector('[data-testid="workflow-group-0"]').getBoundingClientRect();
            return [...document.querySelectorAll('[data-node-id]')]
              .filter((card) => {
                const rect = card.getBoundingClientRect();
                const cx = rect.left + rect.width / 2;
                const cy = rect.top + rect.height / 2;
                return cx >= frame.left && cx <= frame.right && cy >= frame.top && cy <= frame.bottom;
              })
              .map((card) => ({
                id: card.getAttribute('data-node-id'),
                left: parseFloat(card.style.left),
                top: parseFloat(card.style.top),
              }));
          });
        const beforeGroupDrag = await readFrameCards();
        assert.equal(
          beforeGroupDrag.length,
          allCardIds.length,
          `the drawn frame must hold every card (${beforeGroupDrag.length} of ${allCardIds.length})`
        );
        // The grip on the chip is the frame's handle: it is drawn above the cards and is a whole
        // control row tall, so it can be grabbed where a mouse and a finger both can. Scroll it into
        // the canvas first: three cards tall, its box can start above the visible paper.
        //
        // This is a coordinate drag, so it needs a still target: the paper scrolls with `scroll-behavior:
        // smooth` in some themes, and a box read 200 ms after `scrollIntoViewIfNeeded` can still be
        // gliding. A press that lands where the grip was, rather than where it is, moves nothing (the
        // CI flake was `0 !== 40`). Sample the box until two readings agree, prove the grip is the
        // element under the pointer, and retry the whole drag once if the frame still did not move.
        const readGroupCards = readFrameCards;
        const dragFrameByChip = async () => {
          const grip = page.getByTestId('workflow-group-grip-0');
          await grip.scrollIntoViewIfNeeded();
          let box = await grip.boundingBox();
          for (let sample = 0; sample < 15; sample += 1) {
            await page.waitForTimeout(120);
            const next = await grip.boundingBox();
            if (
              next &&
              box &&
              Math.abs(next.x - box.x) < 0.5 &&
              Math.abs(next.y - box.y) < 0.5 &&
              Math.abs(next.width - box.width) < 0.5 &&
              Math.abs(next.height - box.height) < 0.5
            ) {
              box = next;
              break;
            }
            box = next;
          }
          assert.ok(box, 'the frame chip grip must have a box to drag');
          const cx = box.x + box.width / 2;
          const cy = box.y + box.height / 2;
          const onGrip = await page.evaluate(
            ({ x, y }) => {
              const hit = document.elementFromPoint(x, y);
              const handle = document.querySelector('[data-testid="workflow-group-grip-0"]');
              return Boolean(hit && handle && (handle === hit || handle.contains(hit)));
            },
            { x: cx, y: cy }
          );
          assert.ok(onGrip, 'the pointer must land on the chip grip, not on the paper behind it');
          await page.mouse.move(cx, cy, { steps: 4 });
          await page.mouse.down();
          await page.mouse.move(cx + 40, cy + 40, { steps: 12 });
          await page.mouse.up();
        };
        let afterGroupDrag = [];
        for (let attempt = 0; attempt < 2; attempt += 1) {
          await dragFrameByChip();
          await page.waitForTimeout(400);
          afterGroupDrag = await readGroupCards();
          const movedCount = beforeGroupDrag.filter((before) => {
            const after = afterGroupDrag.find((card) => card.id === before.id);
            return (
              after &&
              Math.round(after.left - before.left) === 40 &&
              Math.round(after.top - before.top) === 40
            );
          }).length;
          // Retry only a missed press (nothing moved). If some members moved, the frame is being
          // carried and a second drag would compound a real failure into 80; report the deltas.
          if (movedCount === beforeGroupDrag.length || movedCount > 0) break;
        }
        const deltas = beforeGroupDrag.map((before) => {
          const after = afterGroupDrag.find((card) => card.id === before.id);
          return {
            id: before.id,
            dx: after ? Math.round(after.left - before.left) : null,
            dy: after ? Math.round(after.top - before.top) : null,
          };
        });
        for (const delta of deltas) {
          assert.equal(
            delta.dx,
            40,
            `dragging a frame by its chip must move every member by the same dx (${deltas
              .map((card) => `${card.id}: ${card.dx}x${card.dy}`)
              .join(', ')})`
          );
          assert.equal(delta.dy, 40, 'and the same dy');
        }
        const cardsInFrame = async () => (await readFrameCards()).length;
        // A sticky header or the frame chip can sit over a card at the edge of the viewport. Centre
        // the target first: the delete is a real pointer click, not a forced one.
        await page.getByTestId('workflow-node-delete-2').evaluate((button) => button.scrollIntoView({ block: 'center' }));
        await page.waitForTimeout(200);
        await page.getByTestId('workflow-node-delete-2').click();
        // The frame's membership updates on the spot, but the delete is persisted on the panel's
        // debounce and the store offers no readable signal (run 1: a 10 s localStorage wait timed
        // out while the reload found the edit). Run 2 showed that waiting on the DOM alone lets the
        // reload overtake the write, so this sleep is the flush, not a repaint.
        await page.waitForTimeout(700);
        assert.equal(
          await cardsInFrame(),
          2,
          'a frame loses a deleted card but keeps its name and the rest'
        );
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitForEditor(page, undefined, 30000);
        await page.waitForFunction(
          () => Boolean(document.querySelector('[data-testid="editor-panes"], [data-testid="panel-workflow"]')),
          undefined,
          { timeout: 15000 }
        );
        if (!(await page.getByTestId('panel-workflow').isVisible().catch(() => false))) {
          await page.getByTestId('editor-tab-workflow').click();
          await page.getByTestId('panel-workflow').waitFor({ state: 'visible', timeout: 5000 });
        }
        assert.equal(
          await page.getByTestId('workflow-group-title-0').inputValue(),
          'Winding → driver',
          'a frame’s name is authored work: a reload must find it again'
        );
        assert.equal(
          await cardsInFrame(),
          2,
          'and membership must survive the reload with the deleted card already gone'
        );
        await page.getByTestId('workflow-group-remove-0').click();
        await page.getByTestId('workflow-group-0').waitFor({ state: 'hidden', timeout: 5000 });
        assert.equal(
          await page.getByTestId('workflow-group-0').count(),
          0,
          'removing a frame must take the frame only'
        );
        assert.equal(
          await page.locator('[data-node-id]').count(),
          2,
          'the cards a frame named must stay when the frame goes'
        );

        // A fork bar is not a card with a different border: its own header takes focus, an arrow
        // key nudges it by the same 8 px a card moves, and the document — not the pixels — is what
        // changed.
        await page.getByTestId('workflow-add-fork').click();
        await page.getByTestId('workflow-node-drag-2').waitFor({ state: 'visible', timeout: 15000 });
        await page.getByTestId('workflow-node-drag-2').focus();
        const barBefore = await page.getByTestId('workflow-node-2').evaluate((bar) => parseFloat(bar.style.top));
        await page.keyboard.press('ArrowDown');
        await page.waitForFunction((want) => parseFloat(document.querySelector('[data-testid="workflow-node-2"]')?.style.top ?? 'NaN') === want, barBefore + 8, { timeout: 5000 });
        assert.equal(
          await page.getByTestId('workflow-node-2').evaluate((bar) => parseFloat(bar.style.top)),
          barBefore + 8,
          'a fork bar must nudge by 8 px from its own header, like a card'
        );

        // A lane is created, named and removed from the keyboard alone: select a card, open its
        // inspector, choose “New lane”, and the caret lands in the lane's name field.
        await page.getByTestId('workflow-node-title-0').click();
        await page.getByTestId('workflow-selection').waitFor({ state: 'visible', timeout: 10000 });
        await page.getByTestId('workflow-card-lane').selectOption('new');
        await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'workflow-lane-title-0', undefined, { timeout: 5000 });
        assert.equal(await page.getByTestId('workflow-lane-0').count(), 1, 'choosing New lane adds a lane');
        assert.equal(
          await page.evaluate(() => document.activeElement?.getAttribute('data-testid')),
          'workflow-lane-title-0',
          'a new lane must hand its name field the caret'
        );
        await page.getByTestId('workflow-lane-title-0').fill('Mechanical');
        await page.waitForFunction(() => document.querySelector('[data-testid="workflow-lane-title-0"]')?.value === 'Mechanical', undefined, { timeout: 5000 });
        await page.getByTestId('workflow-node-title-1').click();
        await page.getByTestId('workflow-card-lane').selectOption('new');
        await page.getByTestId('workflow-lane-title-1').waitFor({ state: 'visible', timeout: 5000 });
        await page.getByTestId('workflow-lane-title-1').fill('Firmware');
        // A card's look is authored, not a preview: the swatches write a theme token, the size steps
        // the type, and a field holding `$…$` is drawn by KaTeX — with its source back while focused.
        await page.getByTestId('workflow-node-title-0').click();
        await page.getByTestId('workflow-fill-amber').click();
        await page.getByTestId('workflow-ink-rose').click();
        // The size is a free scale, not three steps: one arrow key moves it off the default.
        await page.getByTestId('workflow-size').focus();
        await page.keyboard.press('ArrowRight');
        await page.waitForTimeout(150);
        assert.equal(
          await page.getByTestId('workflow-size-value').innerText(),
          '13px',
          'the size readout must name the chosen pixel size'
        );
        await page.getByTestId('workflow-node-title-0').fill('Force $F = ma$');
        await page.getByTestId('workflow-node-title-0').evaluate((input) => input.blur());
        await page.waitForTimeout(200);
        assert.equal(
          await page.getByTestId('workflow-node-0').locator('.katex').count(),
          1,
          'a field with $…$ must be drawn, not left as source'
        );
        assert.equal(
          await page.getByTestId('workflow-node-title-0').evaluate((input) => getComputedStyle(input).opacity),
          '0',
          'and the source is what the drawing replaces while the field is not focused'
        );
        assert.equal(
          await page.getByTestId('workflow-node-title-0').evaluate((input) => getComputedStyle(input).fontSize),
          '13px',
          'a card must draw its title at the size the slider chose, not only store it'
        );
        // The panel writes half a second after the last keystroke; reloading inside that window is
        // what a learner who closes the tab immediately would lose, not what this test is asking.
        await page.waitForTimeout(700);
        assert.equal(await page.getByTestId('workflow-lane-0').count(), 1, 'a second lane is a second band');
        assert.equal(await page.getByTestId('workflow-lane-1').count(), 1, 'without replacing the first');

        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitForEditor(page, undefined, 30000);
        await page.waitForFunction(
          () => Boolean(document.querySelector('[data-testid="editor-panes"], [data-testid="panel-workflow"]')),
          undefined,
          { timeout: 15000 }
        );
        if (!(await page.getByTestId('panel-workflow').isVisible().catch(() => false))) {
          await page.getByTestId('editor-tab-workflow').click();
          await page.getByTestId('panel-workflow').waitFor({ state: 'visible', timeout: 5000 });
        }
        assert.equal(
          await page.getByTestId('workflow-lane-title-0').inputValue(),
          'Mechanical',
          'a lane’s name is authored work: a reload must find it again'
        );
        assert.equal(
          await page.getByTestId('workflow-lane-title-1').inputValue(),
          'Firmware',
          'and so is the second lane’s'
        );
        assert.equal(
          await page.getByTestId('workflow-node-0').locator('.katex').count(),
          1,
          'the formula is authored work: a reload must draw it again'
        );
        assert.equal(
          await page.getByTestId('workflow-node-0').evaluate((card) =>
            [...card.querySelectorAll('[style]')].some((el) =>
              (el.getAttribute('style') ?? '').includes('--amber')
            )
          ),
          true,
          'so is the fill: a reload must paint the card with the token it stored'
        );
        // The size travels as the unitless `--card-font` that the card's own stylesheet resolves
        // (16 px on a coarse pointer, the chosen size drawn back by `font-size-adjust`), so a stored
        // default would read 12 here: the 13 is the step the slider took.
        assert.equal(
          await page.getByTestId('workflow-node-title-0').getAttribute('style'),
          'color: var(--rose); --card-font: 13;',
          'and so are the ink and the size, written only because they were chosen'
        );
        await page.getByTestId('workflow-lane-title-1').fill('Firmware team');
        await page.waitForFunction((want) => document.querySelector('[data-testid="workflow-lane-title-1"]')?.value === want, 'Firmware team', { timeout: 5000 });
        assert.equal(
          await page.getByTestId('workflow-lane-title-1').inputValue(),
          'Firmware team',
          'an existing lane is renamed where its name sits'
        );
        await page.getByTestId('workflow-lane-remove-0').click();
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="workflow-lane-0"]').length === 1, undefined, { timeout: 5000 });
        assert.equal(await page.getByTestId('workflow-lane-0').count(), 1, 'removing a lane takes the band only');
        assert.equal(
          await page.locator('[data-node-id]').count(),
          3,
          'and every card a lane named stays, fork bar included'
        );
        // A right-click is the second way to add: the menu opens under the pointer, and the card it
        // makes lands where the press was instead of the palette's next free column slot.
        // Canvas coordinates, the same conversion the paper does: a page that scrolls the new card
        // into view after the press must not move the point the assertion is about.
        const paperPoint = (x, y) =>
          page.getByTestId('workflow-canvas').evaluate((canvas, point) => {
            const rect = canvas.getBoundingClientRect();
            const grid = canvas.querySelector('[data-testid="workflow-canvas-grid"]');
            const scale = grid.getBoundingClientRect().width / grid.offsetWidth || 1;
            return {
              x: (point.x - rect.left + canvas.scrollLeft) / scale,
              y: (point.y - rect.top + canvas.scrollTop) / scale,
            };
          }, { x, y });
        // A point measured a moment ago is not a promise: the pane can finish loading its content
        // and scroll after the scan chose the spot, and the press then lands on a card or outside
        // the canvas and opens nothing. So the press is preceded by the same hit test the scan uses,
        // and a stale point is replaced with a fresh one instead of being reported as a missing menu.
        const pointIsBarePaper = (x, y) =>
          page.evaluate((point) => {
            const hit = document.elementFromPoint(point.x, point.y);
            if (!hit || !hit.closest('[data-testid="workflow-canvas"]')) return false;
            return !hit.closest(
              '[data-node-id],[data-lane-band],[data-testid^="workflow-edge-"],[data-testid^="workflow-group-"],button,input,textarea,select,a'
            );
          }, { x, y });
        const menuAdd = async (x, y, label) => {
          let spot = { x, y };
          for (let attempt = 0; ; attempt += 1) {
            if (!(await pointIsBarePaper(spot.x, spot.y))) {
              assert.ok(attempt < 3, `the bare spot chosen for ${label} was taken before the press (${JSON.stringify(spot)})`);
              const fresh = await emptySpot(0);
              assert.ok(fresh, `no bare paper was left to press for ${label}`);
              spot = fresh;
              continue;
            }
            const at = await paperPoint(spot.x, spot.y);
            await page.mouse.click(spot.x, spot.y, { button: 'right' });
            const menu = page.getByTestId('workflow-menu');
            const opened = await menu.waitFor({ timeout: 3000 }).then(
              () => true,
              () => false
            );
            if (!opened) {
              assert.ok(attempt < 3, `right-clicking bare paper at ${JSON.stringify(spot)} opened no menu`);
              continue;
            }
            await menu.getByRole('button', { name: label }).click();
            await page.waitForTimeout(350);
            const box = await page.locator('[data-node-id]').last().evaluate((card) => ({
              x: card.offsetLeft,
              y: card.offsetTop,
              width: card.offsetWidth,
              height: card.offsetHeight,
            }));
            return { at, box };
          }
        };
        await page.getByTestId('workflow-canvas').evaluate((canvas) => canvas.scrollIntoView({ block: 'center' }));
        await page.waitForFunction(() => {
          const box = document.querySelector('[data-testid="workflow-canvas"]')?.getBoundingClientRect();
          return Boolean(box) && box.top >= 0 && box.top < window.innerHeight;
        }, undefined, { timeout: 5000 });

        // A null spot says nothing about why, and this failure has been the difference between a
        // covered paper and a paper that is not on screen at all. The message carries the state.
        const paperReport = () =>
          page.evaluate(() => {
            const canvas = document.querySelector('[data-testid="workflow-canvas"]');
            const dialogs = [...document.querySelectorAll('[role="dialog"],[aria-modal="true"]')]
              .filter((el) => el.getBoundingClientRect().width > 0)
              .map((el) => el.getAttribute('data-testid') || el.getAttribute('aria-label') || el.tagName);
            if (!canvas) return { canvas: null, dialogs };
            const rect = canvas.getBoundingClientRect();
            // The point the scan is about is the middle of the *visible* band: the canvas's own
            // centre is below the fold whenever the pane has not scrolled, and reporting that point
            // named the run bar instead of the state that produced it.
            const bandTop = Math.max(rect.top, 0);
            const bandBottom = Math.min(rect.bottom, window.innerHeight);
            const centre = document.elementFromPoint(
              Math.min(Math.max(rect.left + rect.width / 2, 0), window.innerWidth - 1),
              Math.min(Math.max((bandTop + bandBottom) / 2, 0), window.innerHeight - 1)
            );
            return {
              rect: [Math.round(rect.left), Math.round(rect.top), Math.round(rect.width), Math.round(rect.height)],
              cards: document.querySelectorAll('[data-node-id]').length,
              lanes: document.querySelectorAll('[data-lane-band]').length,
              centre: centre
                ? `${centre.tagName.toLowerCase()}${centre.getAttribute('data-testid') ? `[${centre.getAttribute('data-testid')}]` : ''}`
                : 'nothing',
              dialogs,
            };
          });
        const firstAt = await emptySpot(0);
        assert.ok(
          firstAt,
          `the canvas must have bare paper to right-click (${JSON.stringify(await paperReport())})`
        );
        const first = await menuAdd(firstAt.x, firstAt.y, 'Compute');
        assert.equal(await page.locator('[data-node-id]').count(), 4, 'the menu adds one card');
        // A press focuses the paper, and a focus can scroll it a pixel or two before the browser
        // hands the context-menu point to the app; the card is still under the pointer, so the
        // containment check carries a few pixels of slack instead of failing on that rounding.
        const dropSlack = 8;
        assert.ok(
          first.at.x >= first.box.x - dropSlack &&
            first.at.x <= first.box.x + first.box.width + dropSlack &&
            first.at.y >= first.box.y - dropSlack &&
            first.at.y <= first.box.y + first.box.height + dropSlack,
          `a card added from the menu must land under the pointer, not in the palette's column (press on paper ${Math.round(first.at.x)},${Math.round(first.at.y)}; card at ${first.box.x},${first.box.y})`
        );
        const secondAt = await emptySpot(
          (await page.getByTestId('workflow-canvas').boundingBox()).x + 280
        );
        assert.ok(secondAt, 'a second speck of bare paper must exist to the right');
        const second = await menuAdd(secondAt.x, secondAt.y, 'Given');
        assert.equal(await page.locator('[data-node-id]').count(), 5, 'and a second one adds a second card');
        assert.ok(
          Math.abs(second.box.x - first.box.x) >= 120 || Math.abs(second.box.y - first.box.y) >= 120,
          `two presses in different places must not stack both cards in one column (${first.box.x},${first.box.y} and ${second.box.x},${second.box.y})`
        );
        const placed = await page.locator('[data-node-id]').last().evaluate((card) => card.style.left);

        // Escape closes the menu without adding anything, and Shift+F10 opens it for a keyboard.
        const thirdAt = await emptySpot(0);
        await page.mouse.click(thirdAt.x, thirdAt.y, { button: 'right' });
        await page.getByTestId('workflow-menu').waitFor({ timeout: 5000 });
        await page.keyboard.press('Escape');
        await page.waitForTimeout(200);
        assert.equal(await page.getByTestId('workflow-menu').count(), 0, 'Escape must close the menu');
        assert.equal(await page.locator('[data-node-id]').count(), 5, 'and must not add a card on the way out');
        await page.getByTestId('workflow-canvas').focus();
        await page.keyboard.press('Shift+F10');
        await page.getByTestId('workflow-menu').waitFor({ timeout: 5000 });
        assert.equal(
          await page.evaluate(() => document.activeElement?.closest('[data-testid="workflow-menu"]') !== null),
          true,
          'a menu opened from the keyboard must put the caret on its first item'
        );
        // Tab past the last item: focus leaving the list closes it, and the paper takes the caret
        // back — Shift+F10 has to work again without reaching for the mouse.
        const itemCount = await page.getByTestId('workflow-menu').getByRole('button').count();
        for (let i = 0; i < itemCount; i += 1) await page.keyboard.press('Tab');
        await page.waitForTimeout(200);
        assert.equal(
          await page.getByTestId('workflow-menu').count(),
          0,
          'tabbing past the last item must close the menu'
        );
        assert.equal(
          await page.evaluate(() => document.activeElement?.getAttribute('data-testid')),
          'workflow-canvas',
          'and the paper must take the caret back'
        );
        await page.keyboard.press('Shift+F10');
        await page.getByTestId('workflow-menu').waitFor({ timeout: 5000 });
        assert.equal(
          await page.evaluate(() => document.activeElement?.closest('[data-testid="workflow-menu"]') !== null),
          true,
          'Shift+F10 must reopen it for the keyboard'
        );
        await page.keyboard.press('Escape');
        await page.waitForTimeout(150);

        // A press outside the menu closes it and does not reach the paper: no card, no pan.
        const outsideAt = await emptySpot(0);
        const panBefore = await page.getByTestId('workflow-canvas').evaluate((canvas) => canvas.scrollLeft);
        await page.mouse.click(outsideAt.x, outsideAt.y, { button: 'right' });
        await page.getByTestId('workflow-menu').waitFor({ timeout: 5000 });
        await page.mouse.click(outsideAt.x + 260, outsideAt.y);
        await page.getByTestId('workflow-menu').waitFor({ state: 'hidden', timeout: 5000 });
        assert.equal(await page.getByTestId('workflow-menu').count(), 0, 'a press outside must close the menu');
        assert.equal(await page.locator('[data-node-id]').count(), 5, 'and must not add a card');
        assert.equal(
          await page.getByTestId('workflow-canvas').evaluate((canvas) => canvas.scrollLeft),
          panBefore,
          'and must not pan the paper under it'
        );

        // A press on a card is that card's own menu: its fill colours, Copy, Cut and Remove, without
        // selecting it first. The swatches are the same component the inspector draws.
        // The card the menu added last sits on top of the seeded ones, so its header is the one a
        // learner can actually press; an earlier card's header is under it.
        const openCardMenu = async () => {
          await page.getByTestId('workflow-node-drag-3').click({ button: 'right' });
          await page.getByTestId('workflow-menu').waitFor({ timeout: 5000 });
        };
        await openCardMenu();
        for (const label of ['Copy', 'Cut', 'Remove']) {
          assert.equal(
            await page.getByTestId('workflow-menu').getByRole('button', { name: label, exact: true }).count(),
            1,
            `a card's menu must offer ${label}`
          );
        }
        await page.getByTestId('workflow-menu-fill-purple').click();
        await page.waitForFunction(() =>
          [...document.querySelectorAll('[data-node-id]')].some((card) =>
            [card, ...card.querySelectorAll('[style]')].some((el) =>
              (el.getAttribute('style') ?? '').includes('--purple')
            )
          ), undefined, { timeout: 5000 });
        const painted = (testid) =>
          page.getByTestId(testid).evaluate((card) =>
            [card, ...card.querySelectorAll('[style]')].some((el) =>
              (el.getAttribute('style') ?? '').includes('--purple')
            )
          );
        assert.equal(await painted('workflow-node-3'), true, 'a colour chosen from the card menu must paint it');
        await openCardMenu();
        await page.getByTestId('workflow-menu').getByRole('button', { name: 'Copy', exact: true }).click();
        await page.getByTestId('workflow-menu').waitFor({ state: 'hidden', timeout: 5000 });
        const pasteAt = await emptySpot(0);
        await page.mouse.click(pasteAt.x, pasteAt.y, { button: 'right' });
        await page.getByTestId('workflow-menu').waitFor({ timeout: 5000 });
        await page.getByTestId('workflow-menu').getByRole('button', { name: 'Paste', exact: true }).click();
        await page.waitForFunction(() => document.querySelectorAll('[data-node-id]').length === 6, undefined, {
          timeout: 10000,
        });
        assert.equal(await page.locator('[data-node-id]').count(), 6, 'Paste must add the clip as a card');
        const pasted = await page.locator('[data-node-id]').last().evaluate((card) => ({
          id: card.getAttribute('data-node-id'),
          kind: card.getAttribute('data-kind'),
          purple: [card, ...card.querySelectorAll('[style]')].some((el) =>
            (el.getAttribute('style') ?? '').includes('--purple')
          ),
        }));
        assert.equal(
          pasted.kind,
          await page.getByTestId('workflow-node-3').getAttribute('data-kind'),
          'a pasted card keeps its kind'
        );
        assert.equal(pasted.purple, true, 'and its look');
        assert.notEqual(pasted.id, 's1', 'with an id of its own');
        // Cut takes the pasted card away again, so the count the reload below records is unchanged.
        await page
          .locator('[data-node-id]')
          .last()
          .locator('[data-testid^="workflow-node-drag-"]')
          .click({ button: 'right' });
        await page.getByTestId('workflow-menu').waitFor({ timeout: 5000 });
        await page.getByTestId('workflow-menu').getByRole('button', { name: 'Cut', exact: true }).click();
        await page.waitForFunction(() => document.querySelectorAll('[data-node-id]').length === 5, undefined, { timeout: 5000 });
        assert.equal(await page.locator('[data-node-id]').count(), 5, 'Cut must take the card away');

        await page.waitForTimeout(700);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitForEditor(page, undefined, 30000);
        await page.waitForFunction(
          () => Boolean(document.querySelector('[data-testid="editor-panes"], [data-testid="panel-workflow"]')),
          undefined,
          { timeout: 15000 }
        );
        if (!(await page.getByTestId('panel-workflow').isVisible().catch(() => false))) {
          await page.getByTestId('editor-tab-workflow').click();
          await page.getByTestId('panel-workflow').waitFor({ state: 'visible', timeout: 5000 });
        }
        assert.equal(
          await page.locator('[data-node-id]').count(),
          5,
          'cards added from the menu are authored work: a reload must find them'
        );
        assert.ok(
          (
            await page
              .locator('[data-node-id]')
              .evaluateAll((cards) => cards.map((card) => card.style.left))
          ).includes(placed),
          'and the card the menu placed is still where the press put it'
        );

        // Full screen: the panel fills the viewport, the paper gets at least half of it, the palette
        // and the inspector keep working, and Escape puts the pane and the page scroll back.
        const viewport = page.viewportSize();
        // Bring the button into view first: a press that scrolls the page to its own control would
        // record a line the learner never chose and then blame the app for restoring it.
        await page.getByTestId('workflow-fullscreen').scrollIntoViewIfNeeded();
        await page.waitForTimeout(200);
        const paneBefore = await page.getByTestId('panel-workflow').boundingBox();
        const canvasBefore = await page.getByTestId('workflow-canvas').boundingBox();
        const scrollBefore = await page.evaluate(() => window.scrollY);
        await page.getByTestId('workflow-fullscreen').click();
        await page.waitForFunction(
          () => {
            const panel = document.querySelector('[data-testid="panel-workflow"]');
            if (!panel) return false;
            const box = panel.getBoundingClientRect();
            return box.width >= window.innerWidth - 2 && box.height >= window.innerHeight - 2;
          },
          undefined,
          { timeout: 10000 }
        );
        const paneFull = await page.getByTestId('panel-workflow').boundingBox();
        assert.ok(
          paneFull.width >= viewport.width - 2 && paneFull.height >= viewport.height - 2,
          `full screen must fill the viewport, not the pane (${Math.round(paneFull.width)}x${Math.round(paneFull.height)} in ${viewport.width}x${viewport.height})`
        );
        const canvasFull = await page.getByTestId('workflow-canvas').boundingBox();
        assert.ok(
          canvasFull.height >= canvasBefore.height && canvasFull.height >= viewport.height * 0.5,
          `full screen must give the paper more room, not less (${Math.round(canvasFull.height)} vs ${Math.round(canvasBefore.height)})`
        );
        await page.getByTestId('workflow-mode-analysis').click();
        await page.getByTestId('workflow-add-compute').click();
        await page.waitForTimeout(350);
        assert.equal(await page.locator('[data-node-id]').count(), 6, 'the palette must still add while full screen');
        assert.equal(await page.getByTestId('workflow-selection').count(), 1, 'and its inspector must still open');
        await page.keyboard.press('Escape');
        await page.waitForTimeout(450);
        assert.equal(
          await page.getByTestId('workflow-fullscreen').getAttribute('aria-pressed'),
          'false',
          'Escape must leave full screen'
        );
        const paneAfter = await page.getByTestId('panel-workflow').boundingBox();
        assert.ok(
          Math.abs(paneAfter.x - paneBefore.x) <= 2 && Math.abs(paneAfter.width - paneBefore.width) <= 2,
          'the pane must come back where it was'
        );
        assert.equal(await page.evaluate(() => window.scrollY), scrollBefore, 'and so must the page scroll');
        assert.equal(
          await page.evaluate(() => document.documentElement.style.overflow),
          '',
          'leaving full screen must release the page scroll'
        );

        // Dragging a dot onto bare paper asks what to put there, and the card lands at the release
        // point already linked. The picker is the palette, so a workflow can be sketched without
        // leaving the paper.
        // The paper point is found after the port is on screen: scrolling to the dot moves the
        // canvas, and a spot picked before that can end up under a card.
        const dragTo = async (portIndex, alt = false) => {
          const port = page.getByTestId(`workflow-node-port-right-${portIndex}`);
          await port.scrollIntoViewIfNeeded();
          await page.waitForTimeout(200);
          const target = await bareSpotHere(0);
          assert.ok(target, 'a drag needs bare paper on screen beside the dot to land on');
          const box = await port.boundingBox();
          const reachable = await port.evaluate((el) => {
            const rect = el.getBoundingClientRect();
            const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
            return Boolean(hit && (hit === el || el.contains(hit)));
          });
          assert.ok(reachable, `the dot at ${portIndex} must be on top where it is pressed`);
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          if (alt) await page.keyboard.down('Alt');
          await page.mouse.down();
          await page.mouse.move(target.x, target.y, { steps: 10 });
          await page.mouse.up();
          if (alt) await page.keyboard.up('Alt');
          return target;
        };
        const edgeChips = () => page.locator('[data-testid^="workflow-edge-kind-"]').count();
        await page.getByTestId('workflow-canvas').evaluate((canvas) => canvas.scrollIntoView({ block: 'center' }));
        await page.waitForFunction(() => {
          const box = document.querySelector('[data-testid="workflow-canvas"]')?.getBoundingClientRect();
          return Boolean(box) && box.top >= 0 && box.top < window.innerHeight;
        }, undefined, { timeout: 5000 });
        const chipsBefore = await edgeChips();
        // The card the full-screen step added is the newest, so its dot is the one nothing covers.
        const dropPaper = await dragTo(5);
        await page.getByTestId('workflow-menu').waitFor({ timeout: 5000 });
        await page.getByTestId('workflow-menu').getByRole('button', { name: 'Text', exact: true }).click();
        await page.waitForTimeout(500);
        assert.equal(await page.locator('[data-node-id]').count(), 7, 'the picker must make the card it was asked for');
        assert.equal(await edgeChips(), chipsBefore + 1, 'and link it to the dot the drag left');
        const dropped = await page.locator('[data-node-id]').last().evaluate((card) => ({
          x: card.offsetLeft,
          y: card.offsetTop,
          width: card.offsetWidth,
          height: card.offsetHeight,
          kind: card.getAttribute('data-kind'),
          background: getComputedStyle(card).backgroundColor,
          border: getComputedStyle(card).borderTopWidth,
        }));
        const dropAt = await paperPoint(dropPaper.x, dropPaper.y);
        assert.equal(dropped.kind, 'text', 'the chosen kind is the card that landed');
        assert.ok(
          dropAt.x >= dropped.x && dropAt.x <= dropped.x + dropped.width &&
            dropAt.y >= dropped.y && dropAt.y <= dropped.y + dropped.height,
          `a dropped card must land at the release point (${Math.round(dropAt.x)},${Math.round(dropAt.y)} in card at ${dropped.x},${dropped.y})`
        );
        assert.equal(dropped.background, 'rgba(0, 0, 0, 0)', 'a text card is words on paper, not a plate');
        assert.equal(dropped.border, '0px', 'and it has no outline');

        // A default card turns the same drag into one gesture: no menu, a card and an arrow. Alt
        // still asks, so the default never becomes the only choice.
        await page.getByTestId('workflow-drop-default').selectOption('compute');
        assert.equal(
          await page.evaluate(() => localStorage.getItem('mechalab_workflow_drop_default_v1')),
          'compute',
          'the default is remembered, not just held in the pane'
        );
        await dragTo(6);
        await page.waitForTimeout(450);
        assert.equal(await page.getByTestId('workflow-menu').count(), 0, 'a default drop must not ask');
        assert.equal(await page.locator('[data-node-id]').count(), 8, 'it must add the default card');
        assert.equal(await edgeChips(), chipsBefore + 2, 'and its arrow');
        await dragTo(7, true);
        await page.getByTestId('workflow-menu').waitFor({ timeout: 5000 });
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => document.querySelectorAll('[data-node-id]').length === 8, undefined, { timeout: 5000 });
        assert.equal(await page.locator('[data-node-id]').count(), 8, 'Alt must ask instead of adding');

        // An arrow's route is chosen in its own inspector and changes the line the SVG draws.
        const routeEdge = chipsBefore + 1;
        await page.getByTestId(`workflow-edge-kind-${routeEdge}`).click();
        await page.getByTestId(`workflow-edge-route-elbow-${routeEdge}`).click();
        await page.waitForFunction((id) => document.querySelector(`[data-testid="workflow-edge-${id}"] path`)?.getAttribute('data-route') === 'elbow', routeEdge, { timeout: 5000 });
        assert.equal(
          await page
            .locator(`[data-testid="workflow-edge-${routeEdge}"] path`)
            .getAttribute('data-route'),
          'elbow',
          'the picked route must reach the line, not just the button'
        );
        await page.getByTestId(`workflow-edge-route-straight-${routeEdge}`).click();
        await page.waitForFunction((id) => document.querySelector(`[data-testid="workflow-edge-${id}"] path`)?.getAttribute('data-route') === 'straight', routeEdge, { timeout: 5000 });
        const straightPath = await page
          .locator(`[data-testid="workflow-edge-${routeEdge}"] path`)
          .evaluate((path) => ({ route: path.getAttribute('data-route'), d: path.getAttribute('d') }));
        assert.equal(straightPath.route, 'straight', 'straight is available where the dots are level');
        assert.equal(
          (straightPath.d ?? '').includes('C'),
          false,
          `a straight route must not fall back to the cubic (${straightPath.d})`
        );

        // Undo and redo are the editor pair every learner already knows, over the same one write
        // path: the last edit comes back, and redo puts it forward again.
        const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
        const routeOf = (index) =>
          page.locator(`[data-testid="workflow-edge-${index}"] path`).getAttribute('data-route');
        await page.getByTestId('workflow-canvas').focus();
        await page.keyboard.press(`${mod}+z`);
        await page.waitForTimeout(350);
        // Each route press is its own step, so one undo is the choice before the last one.
        assert.equal(await routeOf(routeEdge), 'elbow', 'undo must take the last route choice back');
        assert.equal(await page.getByTestId('workflow-redo').isEnabled(), true, 'and offer redo');
        await page.keyboard.press(`${mod}+Shift+z`);
        await page.waitForTimeout(350);
        assert.equal(await routeOf(routeEdge), 'straight', 'redo must draw the route again');

        // A keyboard nudge is a move like any other, and undo restores the exact old position.
        const handle0 = page.getByTestId('workflow-node-drag-0');
        await handle0.scrollIntoViewIfNeeded();
        const homeX = await page.getByTestId('workflow-node-0').evaluate((card) => card.offsetLeft);
        await handle0.focus();
        await page.keyboard.press('ArrowRight');
        await page.waitForFunction((x) => document.querySelector('[data-testid="workflow-node-0"]').offsetLeft !== x, homeX, { timeout: 5000 });
        assert.notEqual(
          await page.getByTestId('workflow-node-0').evaluate((card) => card.offsetLeft),
          homeX,
          'the nudge must move the card'
        );
        await page.keyboard.press(`${mod}+z`);
        await page.waitForTimeout(350);
        assert.equal(
          await page.getByTestId('workflow-node-0').evaluate((card) => card.offsetLeft),
          homeX,
          'undo must put the card back where the nudge found it'
        );

        // Cutting a card is destructive, so it is exactly the edit undo has to cover: the card comes
        // back with its own id, which is what its arrows and its lesson link still name.
        const lastCard = page.locator('[data-node-id]').last();
        const lastId = await lastCard.getAttribute('data-node-id');
        await lastCard.locator('[data-testid^="workflow-node-drag-"]').click({ button: 'right' });
        await page.getByTestId('workflow-menu').waitFor({ timeout: 5000 });
        await page.getByTestId('workflow-menu').getByRole('button', { name: 'Cut', exact: true }).click();
        await page.waitForTimeout(350);
        assert.equal(await page.locator('[data-node-id]').count(), 7, 'Cut removes the card');
        await page.getByTestId('workflow-canvas').focus();
        await page.keyboard.press(`${mod}+z`);
        await page.waitForTimeout(350);
        assert.equal(await page.locator('[data-node-id]').count(), 8, 'undo must bring the cut card back');
        assert.equal(
          await page.locator(`[data-node-id="${lastId}"]`).count(),
          1,
          'with its own id, so its arrows still name it'
        );

        // A run of typing into one card field is one undo step: the caret typed eight keys, so a
        // single undo must take back the whole word, not the last letter.
        const title0 = page.getByTestId('workflow-node-title-0');
        await title0.scrollIntoViewIfNeeded();
        const titleBefore = await title0.inputValue();
        // A card whose title holds `$…$` draws KaTeX over its source, so the input is transparent
        // until focused; a real press reaches it, programmatic focus is the visible equivalent here.
        await title0.focus();
        await page.keyboard.press(`${mod}+a`);
        await page.keyboard.type('Gearbox', { delay: 35 });
        assert.equal(await title0.inputValue(), 'Gearbox', 'the typed word must land in the field');
        await page.getByTestId('workflow-canvas').focus();
        assert.equal(
          await page.evaluate(() => document.activeElement?.getAttribute('data-testid')),
          'workflow-canvas',
          'the undo chord is pressed with focus on the paper, not in a field'
        );
        await page.keyboard.press(`${mod}+z`);
        await page.waitForTimeout(350);
        assert.equal(
          await title0.inputValue(),
          titleBefore,
          'one undo must take back the whole typed run, not one character of it'
        );

        // A card can cite a project object, by id, from the inspector's picker: the badge resolves
        // it to the object's own words, and the citation is a document edit like any other — undo
        // takes it back and redo restores it. Focus selects a card, which is what opens the
        // inspector; a pointer click here would have to land through the cards drawn on top.
        await page.getByTestId('workflow-node-drag-0').focus();
        const partSelect = page.getByTestId('workflow-card-project');
        await partSelect.waitFor({ timeout: 5000 });
        await partSelect.selectOption('08-capstone1-foc-eda/u1');
        await page.waitForFunction(() => /^U1 · STM32G474RET6$/.test((document.querySelector('[data-testid="workflow-node-ref-0"]')?.textContent ?? '').trim()), undefined, { timeout: 5000 });
        const partChip = page.getByTestId('workflow-node-ref-0');
        assert.match(
          (await partChip.innerText()).trim(),
          /^U1 · STM32G474RET6$/,
          'the selected part must be named on the card by its designation and part number'
        );
        await page.getByTestId('workflow-canvas').focus();
        await page.keyboard.press(`${mod}+z`);
        await partChip.waitFor({ state: 'hidden', timeout: 5000 });
        assert.equal(await partChip.count(), 0, 'undo must take the citation away');
        await page.keyboard.press(`${mod}+Shift+z`);
        await page.waitForFunction(() => /^U1 · STM32G474RET6$/.test((document.querySelector('[data-testid="workflow-node-ref-0"]')?.textContent ?? '').trim()), undefined, { timeout: 5000 });
        assert.match(
          (await partChip.innerText()).trim(),
          /^U1 · STM32G474RET6$/,
          'and redo must restore it'
        );

        // A keyboard nudge is a structural move. The header buttons undo and redo it, and Ctrl+Y
        // (the non-Apple redo habit) redoes it too once the button pair has proved itself.
        const nudgeHandle = page.getByTestId('workflow-node-drag-0');
        await nudgeHandle.scrollIntoViewIfNeeded();
        const walkX = await page.getByTestId('workflow-node-0').evaluate((card) => card.offsetLeft);
        await nudgeHandle.focus();
        await page.keyboard.press('ArrowRight');
        await page.waitForFunction((x) => document.querySelector('[data-testid="workflow-node-0"]').offsetLeft !== x, walkX, { timeout: 5000 });
        const nudgedX = await page.getByTestId('workflow-node-0').evaluate((card) => card.offsetLeft);
        assert.notEqual(nudgedX, walkX, 'the nudge must move the card');
        await page.getByTestId('workflow-undo').click();
        await page.waitForTimeout(350);
        assert.equal(
          await page.getByTestId('workflow-node-0').evaluate((card) => card.offsetLeft),
          walkX,
          'the header Undo must put the card back'
        );
        await page.getByTestId('workflow-redo').click();
        await page.waitForTimeout(350);
        assert.equal(
          await page.getByTestId('workflow-node-0').evaluate((card) => card.offsetLeft),
          nudgedX,
          'the header Redo must move it forward again after a structural edit'
        );
        await page.getByTestId('workflow-canvas').focus();
        await page.keyboard.press(`${mod}+z`);
        await page.waitForTimeout(350);
        await page.keyboard.press('Control+y');
        await page.waitForTimeout(350);
        assert.equal(
          await page.getByTestId('workflow-node-0').evaluate((card) => card.offsetLeft),
          nudgedX,
          'Ctrl+Y must redo the structural move'
        );

        // Remove from a card's own menu is the other destructive path, and the same one-step rule.
        const victim = page.locator('[data-node-id]').last();
        const victimId = await victim.getAttribute('data-node-id');
        await victim.locator('[data-testid^="workflow-node-drag-"]').click({ button: 'right' });
        await page.getByTestId('workflow-menu').waitFor({ timeout: 5000 });
        await page.getByTestId('workflow-menu').getByRole('button', { name: 'Remove', exact: true }).click();
        await page.waitForTimeout(350);
        assert.equal(await page.locator('[data-node-id]').count(), 7, 'Remove must take the card away');
        await page.getByTestId('workflow-canvas').focus();
        await page.keyboard.press(`${mod}+z`);
        await page.waitForTimeout(350);
        assert.equal(await page.locator('[data-node-id]').count(), 8, 'undo must bring a removed card back');
        assert.equal(
          await page.locator(`[data-node-id="${victimId}"]`).count(),
          1,
          'with the id its arrows still use'
        );
        // Redo has to replay the removal itself, not only a move or a route: a structural edit that
        // cannot be redone would leave the pair half-true after every delete.
        await page.keyboard.press(`${mod}+Shift+z`);
        await page.waitForTimeout(350);
        assert.equal(await page.locator('[data-node-id]').count(), 7, 'redo must remove the card again');
        await page.keyboard.press(`${mod}+z`);
        await page.waitForTimeout(350);
        assert.equal(await page.locator('[data-node-id]').count(), 8, 'and undo must still bring it back');

        // Clearing the diagram is the largest destructive edit; the empty panel keeps an Undo, and
        // the canvas comes back whole — every card and every arrow.
        const edgesBeforeClear = await edgeChips();
        await page.getByTestId('workflow-clear').click();
        await page.getByTestId('workflow-clear-yes').click();
        await page.waitForFunction(
          () =>
            document.querySelectorAll('[data-node-id]').length === 0 &&
            Boolean(document.querySelector('[data-testid="workflow-empty"]')),
          undefined,
          { timeout: 10000 }
        );
        assert.equal(await page.locator('[data-node-id]').count(), 0, 'Clear must empty the diagram');
        assert.equal(await page.getByTestId('workflow-empty').count(), 1, 'and the panel must say it is empty');
        await page.getByTestId('workflow-undo').waitFor({ timeout: 5000 });
        await page.getByTestId('workflow-undo').click();
        await page.waitForTimeout(450);
        assert.equal(await page.locator('[data-node-id]').count(), 8, 'undo must bring the whole diagram back');
        assert.equal(await edgeChips(), edgesBeforeClear, 'and every arrow with it');
        await page.getByTestId('workflow-canvas').focus();
        await page.keyboard.press(`${mod}+Shift+z`);
        await page.waitForFunction(() => document.querySelectorAll('[data-node-id]').length === 0, undefined, {
          timeout: 10000,
        });
        assert.equal(await page.locator('[data-node-id]').count(), 0, 'redo must clear it again');
        await page.keyboard.press(`${mod}+z`);
        await page.waitForFunction(() => document.querySelectorAll('[data-node-id]').length === 8, undefined, {
          timeout: 10000,
        });
        assert.equal(await page.locator('[data-node-id]').count(), 8, 'and undo must still be there afterwards');

        await page.getByTestId('workflow-clear').click();
        await page.getByTestId('workflow-clear-yes').click();
        await page.getByTestId('workflow-start-blank').waitFor({ state: 'visible', timeout: 5000 });

        // Simulation is a walk over control arrows: Start puts one token on the opening card, Step
        // follows one arrow to the next card, and the answer ends the walk. The marks are view state,
        // so Stop takes them away without touching the diagram.
        await page.getByTestId('workflow-start-blank').click();
        await page.getByTestId('workflow-add-compute').waitFor({ state: 'visible', timeout: 5000 });
        await page.getByTestId('workflow-add-compute').click();
        await page.waitForTimeout(200);
        await page.getByTestId('workflow-node-port-right-0').click();
        await page.getByTestId('workflow-node-port-top-1').click();
        await page.waitForFunction(() => document.querySelectorAll('svg g[data-testid^="workflow-edge-"]').length >= 1, undefined, { timeout: 5000 });
        await page.getByTestId('workflow-run-start').click();
        await page.waitForTimeout(150);
        assert.equal(
          await page.locator('[data-run-active="true"]').count(),
          1,
          'Start must mark the opening card'
        );
        assert.match((await page.getByTestId('workflow-run-status').innerText()) ?? '', /^Step 1/);
        await page.getByTestId('workflow-run-step').click();
        await page.waitForTimeout(150);
        assert.equal(
          await page.getByTestId('workflow-node-1').getAttribute('data-run-active'),
          'true',
          'Step must move the token one control arrow forward'
        );
        await page.getByTestId('workflow-run-step').click();
        await page.waitForTimeout(150);
        assert.match((await page.getByTestId('workflow-run-status').innerText()) ?? '', /^Done/);
        assert.equal(
          await page.locator('[data-run-active="true"]').count(),
          0,
          'the end card finishes the walk instead of keeping a token'
        );
        await page.getByTestId('workflow-run-stop').click();
        await page.waitForTimeout(150);
        assert.equal(
          await page.getByTestId('workflow-run-start').count(),
          1,
          'Stop must put the bar back to its start'
        );

        // A card's part badge is a door to the object, and the id is the address. Pressing the badge
        // opens Project Mode on the id the card stores; typing that id into the view's own search
        // finds the same part without its designation. Kept last in this block because leaving the
        // runner unmounts the panel and its in-memory undo history.
        await page.getByTestId('workflow-node-drag-0').focus();
        const doorSelect = page.getByTestId('workflow-card-project');
        await doorSelect.waitFor({ timeout: 5000 });
        await doorSelect.selectOption('08-capstone1-foc-eda/u1');
        await page.waitForFunction(() => (document.querySelector('[data-testid="workflow-node-ref-0"]')?.textContent ?? '').includes('U1'), undefined, { timeout: 5000 });
        const doorBadge = page.getByTestId('workflow-node-ref-0');
        await doorBadge.waitFor({ timeout: 5000 });
        await doorBadge.click();
        await page.getByTestId('project-mode').waitFor({ timeout: 5000 });
        assert.equal(
          (await page.getByTestId('project-part-id').innerText()).trim(),
          '08-capstone1-foc-eda/u1',
          'the card badge must open Project Mode on the id the card cites'
        );
        assert.match(
          await page.getByTestId('project-detail').innerText(),
          /STM32G474RET6/,
          'and the view must resolve that id to its part number'
        );

        // The object model's other door: a requirement names the parts that meet it, and a part
        // names the requirements it helps meet, both by the same ids. REQ-CTRL-01 cites U1, so it
        // sits in this part's detail; pressing it opens the register on that requirement, and the
        // requirement's own U2 link closes the loop back in Project Mode.
        const requirementDoor = page.getByTestId('project-req-4');
        await requirementDoor.waitFor({ timeout: 5000 });
        assert.match(
          await requirementDoor.innerText(),
          /REQ-CTRL-01/,
          'the part detail must name the requirement that cites it'
        );
        await requirementDoor.click();
        await page.getByTestId('requirements-mode').waitFor({ timeout: 5000 });
        assert.equal(
          (await page.getByTestId('requirement-id').innerText()).trim(),
          '08-capstone1-foc-eda/req-ctrl-01',
          'the requirement door must open the register on the id the part cites'
        );
        assert.match(
          await page.getByTestId('requirement-detail').innerText(),
          /Drive all three phases/,
          'and the register must resolve that id to its own words'
        );
        await page.getByTestId('requirement-part-1').click();
        await page.getByTestId('project-mode').waitFor({ timeout: 5000 });
        assert.equal(
          (await page.getByTestId('project-part-id').innerText()).trim(),
          '08-capstone1-foc-eda/u2',
          'and a cited part must return to Project Mode on that part’s id'
        );
        await page.getByTestId('project-search').fill('08-capstone1-foc-eda/u6');
        await page.waitForFunction(() => (document.querySelector('[data-testid="project-count"]')?.textContent ?? '').trim() === '1 of 12 parts', undefined, { timeout: 5000 });
        assert.match(
          await page.getByTestId('project-count').innerText(),
          /^1 of 12 parts$/,
          'an id must narrow the parts list to the one object it names'
        );
        assert.equal(
          (await page.getByTestId('project-part-id').innerText()).trim(),
          '08-capstone1-foc-eda/u6',
          'typing an id in Project Mode must select that part'
        );
        assert.match(
          await page.getByTestId('project-detail').innerText(),
          /MA732GQ-Z/,
          'and its detail card must name the part the id resolves to'
        );
        await page.getByTestId('tab-btn-tab-pyodide').click();
        await page.getByTestId('editor-tab-workflow').waitFor({ state: 'visible', timeout: 5000 });

        // The same field cites the model's other object type. A requirement id is stored as the id,
        // not as a second kind of reference: the picker groups it, the badge names its reference and
        // title, and pressing the badge opens the Requirements view selected on that exact row.
        await page.getByTestId('editor-tab-workflow').click();
        await page.getByTestId('workflow-node-drag-0').waitFor({ state: 'visible', timeout: 10000 });
        await page.getByTestId('workflow-node-drag-0').focus();
        const objectSelect = page.getByTestId('workflow-card-project');
        await objectSelect.waitFor({ timeout: 5000 });
        await objectSelect.selectOption('08-capstone1-foc-eda/req-therm-01');
        await page.waitForFunction(() => (document.querySelector('[data-testid="workflow-node-ref-0"]')?.textContent ?? '').trim() === 'REQ-THERM-01 · Stay cool at full load', undefined, { timeout: 5000 });
        const objectBadge = page.getByTestId('workflow-node-ref-0');
        assert.equal(
          (await objectBadge.innerText()).trim(),
          'REQ-THERM-01 · Stay cool at full load',
          'a requirement citation must be named on the card, not printed as its id'
        );
        // A requirement citation is the same document edit as a part citation: undo restores the
        // citation it replaced, redo puts the requirement back.
        await page.getByTestId('workflow-canvas').focus();
        await page.keyboard.press(`${mod}+z`);
        await page.waitForFunction(() => (document.querySelector('[data-testid="workflow-node-ref-0"]')?.textContent ?? '').trim() === 'U1 · STM32G474RET6', undefined, { timeout: 5000 });
        assert.equal(
          (await objectBadge.innerText()).trim(),
          'U1 · STM32G474RET6',
          'undo must restore the part citation the requirement replaced'
        );
        await page.keyboard.press(`${mod}+Shift+z`);
        await page.waitForFunction(() => (document.querySelector('[data-testid="workflow-node-ref-0"]')?.textContent ?? '').trim() === 'REQ-THERM-01 · Stay cool at full load', undefined, { timeout: 5000 });
        assert.equal(
          (await objectBadge.innerText()).trim(),
          'REQ-THERM-01 · Stay cool at full load',
          'redo must restore the requirement citation'
        );

        // A copied card carries whichever object it cites; the pasted card keeps the same id.
        await page.getByTestId('workflow-node-drag-0').click({ button: 'right' });
        await page.getByTestId('workflow-menu').waitFor({ timeout: 5000 });
        await page.getByTestId('workflow-menu').getByRole('button', { name: 'Copy', exact: true }).click();
        await page.getByTestId('workflow-menu').waitFor({ state: 'hidden', timeout: 5000 });
        // The paper may be scrolled from the simulation step; a paste needs a visible bare point.
        await page.getByTestId('workflow-canvas').evaluate((canvas) => {
          canvas.scrollTop = 0;
          canvas.scrollLeft = 0;
          canvas.scrollIntoView({ block: 'center' });
        });
        // The scroll reset above is the condition: the paste point is measured on unscrolled paper.
        await page.waitForFunction(() => {
          const canvas = document.querySelector('[data-testid="workflow-canvas"]');
          return Boolean(canvas) && canvas.scrollTop === 0 && canvas.scrollLeft === 0;
        }, undefined, { timeout: 5000 });
        // A menu only needs paper under the pointer, not a point a card can be dropped at: a paper
        // whose diagram was fitted to it leaves its 16 px pad ring bare, and `emptySpot`'s 40 px
        // placement margin (there so an added card is not clamped) steps right over that ring.
        const citePasteAt = await page.getByTestId('workflow-canvas').evaluate((canvas) => {
          const rect = canvas.getBoundingClientRect();
          for (let y = rect.top + 4; y < rect.bottom - 4; y += 6) {
            for (let x = rect.left + 4; x < rect.right - 4; x += 6) {
              const hit = document.elementFromPoint(x, y);
              const taken =
                hit?.closest(
                  '[data-node-id],[data-lane-band],[data-testid^="workflow-edge-"],[data-testid^="workflow-group-"]'
                ) ?? null;
              if (!taken && hit?.closest('[data-testid="workflow-canvas"]')) return { x, y };
            }
          }
          return null;
        });
        assert.ok(citePasteAt, 'pasting a cited card needs bare paper to start on');
        await page.mouse.click(citePasteAt.x, citePasteAt.y, { button: 'right' });
        await page.getByTestId('workflow-menu').waitFor({ timeout: 5000 });
        await page.getByTestId('workflow-menu').getByRole('button', { name: 'Paste', exact: true }).click();
        await page.waitForFunction(
          () => {
            const cards = document.querySelectorAll('[data-node-id]');
            const last = cards[cards.length - 1];
            return Boolean(
              last?.querySelector('[data-testid^="workflow-node-ref-"]')?.textContent?.includes('REQ-THERM-01')
            );
          },
          undefined,
          { timeout: 10000 }
        );
        const copiedBadge = page
          .locator('[data-node-id]')
          .last()
          .locator('[data-testid^="workflow-node-ref-"]');
        assert.equal(
          (await copiedBadge.innerText()).trim(),
          'REQ-THERM-01 · Stay cool at full load',
          'a pasted card must carry the requirement citation'
        );
        const cardsBeforeRemove = await page.locator('[data-node-id]').count();
        await page
          .locator('[data-node-id]')
          .last()
          .locator('[data-testid^="workflow-node-drag-"]')
          .click({ button: 'right' });
        await page.getByTestId('workflow-menu').waitFor({ timeout: 5000 });
        await page.getByTestId('workflow-menu').getByRole('button', { name: 'Remove', exact: true }).click();
        // Remove takes a card away; the count is the only thing the press promises here.
        await page.waitForFunction((n) => document.querySelectorAll('[data-node-id]').length === n, cardsBeforeRemove - 1, { timeout: 5000 });

        await objectBadge.click();
        await page.getByTestId('requirements-mode').waitFor({ timeout: 5000 });
        assert.equal(
          (await page.getByTestId('requirement-id').innerText()).trim(),
          '08-capstone1-foc-eda/req-therm-01',
          'the card badge must open the Requirements view on the id the card cites'
        );
        assert.match(
          await page.getByTestId('requirement-detail').innerText(),
          /Stay cool at full load/,
          'and the view must resolve that id to its own words'
        );
        // …and back again: the requirement's first cited part (Q1) opens Project Mode on it.
        await page.getByTestId('requirement-part-2').click();
        await page.getByTestId('project-mode').waitFor({ timeout: 5000 });
        assert.equal(
          (await page.getByTestId('project-part-id').innerText()).trim(),
          '08-capstone1-foc-eda/q1',
          'a requirement’s part link must open Project Mode on that part’s id'
        );
        assert.match(
          await page.getByTestId('project-detail').innerText(),
          /ISC030N08NM6/,
          'and the view must resolve the part id to its part number'
        );

        // A test is the third object type and the same citation field: a card can cite
        // TEST-THERM-01, the badge names it, and pressing it opens the requirement the test
        // judges, with the measured value held against its own limit in that row.
        await page.getByTestId('tab-btn-tab-pyodide').click();
        await page.getByTestId('editor-tab-workflow').waitFor({ state: 'visible', timeout: 5000 });
        await page.getByTestId('editor-tab-workflow').click();
        await page.getByTestId('workflow-node-drag-0').waitFor({ state: 'visible', timeout: 10000 });
        await page.getByTestId('workflow-node-drag-0').focus();
        const testSelect = page.getByTestId('workflow-card-project');
        await testSelect.waitFor({ timeout: 5000 });
        await testSelect.selectOption('08-capstone1-foc-eda/test-therm-01');
        await page.waitForFunction(() => (document.querySelector('[data-testid="workflow-node-ref-0"]')?.textContent ?? '').trim() === 'TEST-THERM-01 · Junction temperature at full load', undefined, { timeout: 5000 });
        const testBadge = page.getByTestId('workflow-node-ref-0');
        assert.equal(
          (await testBadge.innerText()).trim(),
          'TEST-THERM-01 · Junction temperature at full load',
          'a test citation must be named on the card, not printed as its id'
        );
        // The same document edit as any citation: undo restores the requirement it replaced,
        // redo puts the test back.
        await page.getByTestId('workflow-canvas').focus();
        await page.keyboard.press(`${mod}+z`);
        await page.waitForFunction(() => (document.querySelector('[data-testid="workflow-node-ref-0"]')?.textContent ?? '').trim() === 'REQ-THERM-01 · Stay cool at full load', undefined, { timeout: 5000 });
        assert.equal(
          (await testBadge.innerText()).trim(),
          'REQ-THERM-01 · Stay cool at full load',
          'undo must restore the requirement citation the test replaced'
        );
        await page.keyboard.press(`${mod}+Shift+z`);
        await page.waitForFunction(() => (document.querySelector('[data-testid="workflow-node-ref-0"]')?.textContent ?? '').trim() === 'TEST-THERM-01 · Junction temperature at full load', undefined, { timeout: 5000 });
        assert.equal(
          (await testBadge.innerText()).trim(),
          'TEST-THERM-01 · Junction temperature at full load',
          'redo must restore the test citation'
        );
        await testBadge.click();
        await page.getByTestId('requirements-mode').waitFor({ timeout: 5000 });
        assert.equal(
          (await page.getByTestId('requirement-id').innerText()).trim(),
          '08-capstone1-foc-eda/req-therm-01',
          'a test badge must open the requirement the test judges'
        );
        assert.match(
          await page.getByTestId('requirement-test-0').innerText(),
          /TEST-THERM-01[\s\S]*90\.92 °C ≤ 125 °C[\s\S]*pass/,
          'and the row must show the measured actual, its limit and the derived pass state'
        );

        // Leaving and returning remounts the panel from the store; a full reload must find the
        // citation again, because it is part of the lesson's saved document, not view state.
        await page.getByTestId('tab-btn-tab-pyodide').click();
        await page.getByTestId('editor-tab-workflow').waitFor({ state: 'visible', timeout: 5000 });
        await page.getByTestId('editor-tab-workflow').click();
        await page.getByTestId('workflow-node-ref-0').waitFor({ state: 'visible', timeout: 10000 });
        assert.equal(
          (await page.getByTestId('workflow-node-ref-0').innerText()).trim(),
          'TEST-THERM-01 · Junction temperature at full load',
          'a test citation must survive the panel remounting'
        );
        // And here again: the citation is stored on the same debounce and has no DOM or storage
        // signal to wait on, so this is the write flush the reload needs, not a repaint.
        await page.waitForTimeout(700);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitForEditor(page, undefined, 30000);
        await page.waitForFunction(
          () => Boolean(document.querySelector('[data-testid="editor-panes"], [data-testid="panel-workflow"]')),
          undefined,
          { timeout: 15000 }
        );
        if (!(await page.getByTestId('panel-workflow').isVisible().catch(() => false))) {
          await page.getByTestId('editor-tab-workflow').click();
          await page.getByTestId('panel-workflow').waitFor({ state: 'visible', timeout: 5000 });
        }
        assert.equal(
          (await page.getByTestId('workflow-node-ref-0').innerText()).trim(),
          'TEST-THERM-01 · Junction temperature at full load',
          'a reload must find the test citation it saved'
        );

        // 5d-iii. The authoring controls: resize, fit, wrap, search, auto layout, Ctrl-multi-select
        //        and the right-click text toolbar. These are deliberately exercised on the saved
        //        document the reload above just proved, not on a fresh blank one.
        await page.getByTestId('workflow-node-title-0').click();
        const resizeHandle = page.getByTestId('workflow-node-resize-0');
        await resizeHandle.scrollIntoViewIfNeeded();
        const widthBefore = await page.getByTestId('workflow-node-0').evaluate((card) => card.offsetWidth);
        const heightBefore = await page.getByTestId('workflow-node-0').evaluate((card) => card.offsetHeight);
        const resizeBox = await resizeHandle.boundingBox();
        await page.mouse.move(resizeBox.x + resizeBox.width / 2, resizeBox.y + resizeBox.height / 2);
        await page.mouse.down();
        await page.mouse.move(
          resizeBox.x + resizeBox.width / 2 + 90,
          resizeBox.y + resizeBox.height / 2 + 60,
          { steps: 6 }
        );
        await page.mouse.up();
        await page.waitForTimeout(350);
        const widthAfter = await page.getByTestId('workflow-node-0').evaluate((card) => card.offsetWidth);
        const heightAfter = await page.getByTestId('workflow-node-0').evaluate((card) => card.offsetHeight);
        assert.ok(
          widthAfter >= widthBefore + 60,
          `dragging the corner must widen the card (${widthBefore} → ${widthAfter})`
        );
        assert.ok(
          heightAfter >= heightBefore + 40,
          `dragging the corner must also make the card taller (${heightBefore} → ${heightAfter})`
        );
        await page.getByTestId('workflow-node-title-0').fill('A deliberately long card title that should fit on one wide line');
        await page.waitForTimeout(200);
        await page.getByTestId('workflow-fit-text').click();
        await page.waitForFunction((want) => (document.querySelector('[data-testid="workflow-node-0"]')?.offsetWidth ?? 0) >= want, widthAfter, { timeout: 5000 });
        const fittedWidth = await page.getByTestId('workflow-node-0').evaluate((card) => card.offsetWidth);
        assert.ok(fittedWidth >= widthAfter, `Fit text must lengthen a long line (${widthAfter} → ${fittedWidth})`);
        // Right-click opens the card menu; Wrap text is the item that changes wrapping.
        await page.getByTestId('workflow-node-title-0').click({ button: 'right' });
        await page.getByTestId('workflow-menu-wrap').waitFor({ timeout: 5000 });
        assert.match(
          await page.getByTestId('workflow-menu').innerText(),
          /Wrap text/,
          'the card menu must offer Wrap text'
        );
        await page.getByTestId('workflow-menu-wrap').click();
        await page.waitForTimeout(200);
        assert.equal(
          await page.getByTestId('workflow-node-title-0').getAttribute('wrap'),
          'off',
          'Wrap text in the card menu must turn wrapping off'
        );
        await page.getByTestId('workflow-node-title-0').click({ button: 'right' });
        await page.getByTestId('workflow-menu-wrap').click();
        await page.waitForTimeout(200);
        assert.equal(
          await page.getByTestId('workflow-node-title-0').getAttribute('wrap'),
          'soft',
          'Wrap text again must turn wrapping back on'
        );

        // The find field is not furniture: it appears on ⌘F / Ctrl+F and closes on Escape.
        assert.equal(
          await page.getByTestId('workflow-search').count(),
          0,
          'the workflow find field must stay hidden until it is asked for'
        );
        await page.getByTestId('workflow-node-title-0').click();
        await page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f');
        const search = page.getByTestId('workflow-search');
        await search.waitFor({ timeout: 5000 });
        await search.fill('deliberately');
        await page.getByTestId('workflow-search-hit-0').waitFor({ timeout: 5000 });
        assert.match(
          await page.getByTestId('workflow-search-results').innerText(),
          /deliberately/i,
          'search must show the matching card and its snippet'
        );
        await page.getByTestId('workflow-search-hit-0').click();
        await page.waitForFunction(() => document.querySelector('[data-testid="workflow-node-0"]')?.getAttribute('data-step') === '1', undefined, { timeout: 5000 });
        assert.equal(
          await page.getByTestId('workflow-node-0').getAttribute('data-step'),
          '1',
          'a search hit must select the card it names'
        );
        await page.getByTestId('workflow-search-close').click();
        await page.waitForTimeout(150);
        assert.equal(
          await page.getByTestId('workflow-search').count(),
          0,
          'closing the find field must take it off the canvas again'
        );

        const cardCountBefore = await page.locator('[data-node-id]').count();
        const beforeLayout = await page.locator('[data-node-id]').evaluateAll((cards) =>
          cards.map((card) => `${card.style.left},${card.style.top}`)
        );
        await page.getByTestId('workflow-auto-layout').click();
        await page.waitForFunction(
          (before) => {
            const now = [...document.querySelectorAll('[data-node-id]')].map(
              (card) => `${card.style.left},${card.style.top}`
            );
            return JSON.stringify(now) !== JSON.stringify(before);
          },
          beforeLayout,
          { timeout: 10000 }
        );
        const afterLayout = await page.locator('[data-node-id]').evaluateAll((cards) =>
          cards.map((card) => `${card.style.left},${card.style.top}`)
        );
        assert.notDeepEqual(afterLayout, beforeLayout, 'Auto layout must move the cards into columns');
        assert.equal(
          await page.locator('[data-node-id]').count(),
          cardCountBefore,
          'Auto layout must keep every card'
        );

        await page.getByTestId('workflow-node-title-0').click();
        await page.keyboard.down(mod);
        await page.getByTestId('workflow-node-drag-1').click();
        await page.keyboard.up(mod);
        await page.getByTestId('workflow-multi-selection').waitFor({ state: 'visible', timeout: 5000 });
        assert.equal(
          await page.getByTestId('workflow-multi-selection').isVisible(),
          true,
          'Ctrl/⌘-click must produce a multi-card selection'
        );
        assert.match(
          await page.getByTestId('workflow-multi-selection').innerText(),
          /2 cards selected/,
          'the selection bar must count both cards'
        );

        // Select a range in the title, then right-click it: the browser menu is replaced with the
        // formatting toolbar, and Bold reaches the card's rendered words.
        const titleField = page.getByTestId('workflow-node-title-0');
        const titleBox = await titleField.boundingBox();
        await titleField.evaluate((field, point) => {
          field.focus();
          field.setSelectionRange(0, 12);
          field.dispatchEvent(
            new MouseEvent('contextmenu', {
              bubbles: true,
              cancelable: true,
              clientX: point.x,
              clientY: point.y,
            })
          );
        }, { x: titleBox.x + 16, y: titleBox.y + 8 });
        await page.getByTestId('workflow-text-toolbar').waitFor({ timeout: 5000 });
        const titleText = await titleField.inputValue();
        await page.getByTestId('workflow-format-bold').click();
        await page.waitForFunction(() => ((document.querySelector('[data-testid="workflow-node-title-format-0"]')?.querySelector('[data-format="bold"]')?.textContent) ?? '').length > 0, undefined, { timeout: 5000 });
        const selectedWords = titleText.slice(0, 12);
        assert.equal(
          await titleField.inputValue(),
          titleText,
          'Formatting must not change the plain text a search or export reads'
        );
        assert.equal(
          await page
            .getByTestId('workflow-node-title-format-0')
            .locator('[data-format="bold"]')
            .innerText(),
          selectedWords,
          'Bold must paint only the selected words'
        );
        assert.equal(
          await page
            .getByTestId('workflow-node-title-format-0')
            .locator('[data-format="bold"]')
            .count(),
          1,
          'Bold must be one selected range, not a whole-field switch'
        );
        assert.notEqual(
          await page
            .getByTestId('workflow-node-detail-0')
            .evaluate((field) => getComputedStyle(field).fontWeight),
          '700',
          'Bold must not reformat the field that was not selected'
        );

        // The goal folds with the editor body, so open the disclosure before reading it.
        const foldedGoalEditor = page.locator(
          '[data-testid="btn-toggle-editor"][aria-expanded="false"]'
        );
        if (await foldedGoalEditor.count()) await foldedGoalEditor.first().click();
        await page.getByTestId('editor-tab-main').click();
        await page.getByTestId('editor-goal').waitFor({ state: 'visible', timeout: 5000 });
        const goalText = await page.getByTestId('editor-goal').innerText();
        assert.match(
          goalText,
          /Goal[\s\S]*starter code[\s\S]*Fill in the TODOs/i,
          'the Python editor must show the lesson goal beside the starter'
        );
        assert.doesNotMatch(
          goalText,
          /The script runs without a Python error/i,
          'the goal card must not carry the requirements list any more'
        );
        assert.equal(
          await page.getByTestId('editor-tab-requirements').count(),
          0,
          'an exercise without pass conditions must not grow an empty Requirements tab'
        );
        console.log(
          '  ok the Workflow tab spawns, edits inline, drags, draws an arrow, frames cards, resizes, fits, wraps, searches, lays out, multi-selects, formats text, survives a reload, and shows a goal-only editor'
        );
      }


      // The run controls share one row at 1280, even after a prediction was skipped: the state
      // must live in the button's name, not in 78 px of label that pushed Predict onto a row of
      // its own while a fresh visit (label "Predict") measured one row.
      await page.getByTestId('btn-predict').click();
      await page.getByTestId('btn-predict-skip').click();
      await page.waitForTimeout(800);
      assert.match(
        (await page.getByTestId('btn-predict').getAttribute('aria-label')) ?? '',
        /skipped/,
        'the skip must be carried in the Predict button’s name'
      );
      const runRow = await page.evaluate(() => {
        const run = document.querySelector('[data-testid="btn-run-verify"]').getBoundingClientRect();
        const predict = document.querySelector('[data-testid="btn-predict"]').getBoundingClientRect();
        const card = document.querySelector('[data-testid="editor-panel"]').getBoundingClientRect();
        return {
          gap: Math.round(Math.abs(run.top - predict.top)),
          inside: run.right <= card.right + 1 && predict.right <= card.right + 1,
          label: document.querySelector('[data-testid="btn-predict"]').textContent.trim(),
          keysVisible: [...document.querySelectorAll('[data-testid="layout-presets"] button > span')].some(
            (span) => getComputedStyle(span).display !== 'none'
          ),
        };
      });
      assert.equal(runRow.label, 'Predict', 'the label must not grow with the state');
      assert.ok(
        runRow.gap <= 4,
        `Predict must sit on the Run row at 1280, but its top is ${runRow.gap}px away`
      );
      assert.equal(runRow.inside, true, 'the run controls must stay inside the editor card');
      // A real browser's classic scrollbar leaves the card 10 px narrower than this suite's
      // overlay-scrollbar Chromium, which was exactly the width that put Predict on its own row.
      // The keycaps are what step aside at this width; the preset chips themselves stay.
      assert.equal(
        runRow.keysVisible,
        false,
        'at 1280 the four preset keys must step aside so Predict keeps the Run row'
      );

      // The same row at the widths where the preset keys are too expensive: 768-1024 is the band
      // the toolbar used to spend on a second row for Predict.
      for (const width of [768, 900, 1024]) {
        await page.setViewportSize({ width, height: 900 });
        await page.waitForTimeout(350);
        const mid = await page.evaluate(() => {
          const run = document.querySelector('[data-testid="btn-run-verify"]').getBoundingClientRect();
          const predict = document.querySelector('[data-testid="btn-predict"]').getBoundingClientRect();
          const card = document.querySelector('[data-testid="editor-panel"]').getBoundingClientRect();
          return {
            gap: Math.round(Math.abs(run.top - predict.top)),
            overflow: document.documentElement.scrollWidth - window.innerWidth,
            inside: predict.right <= card.right + 1 && run.right <= card.right + 1,
          };
        });
        assert.ok(mid.gap <= 4, `Predict must share the Run row at ${width}px, not ${mid.gap}px below`);
        assert.equal(mid.inside, true, `the run controls must stay inside the card at ${width}px`);
        assert.equal(mid.overflow, 0, `${width}px must not scroll sideways`);
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.waitForFunction(
        () => {
          const run = document.querySelector('[data-testid="btn-run-verify"]');
          const predict = document.querySelector('[data-testid="btn-predict"]');
          if (!run || !predict) return false;
          return Math.abs(run.getBoundingClientRect().top - predict.getBoundingClientRect().top) <= 4;
        },
        undefined,
        { timeout: 10000 }
      );
      const wideRow = await page.evaluate(() => {
        const run = document.querySelector('[data-testid="btn-run-verify"]').getBoundingClientRect();
        const predict = document.querySelector('[data-testid="btn-predict"]').getBoundingClientRect();
        return {
          gap: Math.round(Math.abs(run.top - predict.top)),
          keys: [...document.querySelectorAll('[data-testid="layout-presets"] button > span, [data-testid="layout-presets"] button > kbd')]
            .filter((span) => getComputedStyle(span).display !== 'none')
            .map((span) => span.textContent.trim()),
        };
      });
      assert.ok(wideRow.gap <= 4, 'Predict must still share the Run row at 1440');
      assert.deepEqual(
        wideRow.keys,
        ['⌥1', '⌥2', '⌥3', '⌥4'],
        'the preset keys must print from 1360 px, where the card holds them'
      );
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.waitForTimeout(350);

      // A phone has no room for five tabs beside the split control. The split group sits outside
      // the tablist, so the strip wraps and the Expected tab is never scrolled under a sticky group.
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(500);
      const phone = await page.evaluate(() => {
        const strip = document.querySelector('[data-testid="editor-viewbar"]');
        const tab = document.querySelector('[data-testid="editor-tab-expected"]').getBoundingClientRect();
        const split = document.querySelector('[data-testid="btn-pane-split"]')?.parentElement;
        const splitBox = split?.getBoundingClientRect();
        return {
          overflow: document.documentElement.scrollWidth - window.innerWidth,
          stripOverflow: strip.scrollWidth - strip.clientWidth,
          tabRight: Math.round(tab.right),
          tabTop: Math.round(tab.top),
          splitLeft: splitBox ? Math.round(splitBox.left) : null,
          splitTop: splitBox ? Math.round(splitBox.top) : null,
        };
      });
      assert.equal(phone.overflow, 0, '390 px must not scroll sideways');
      assert.equal(phone.stripOverflow, 0, '390 px must wrap the tabs, not clip one');
      if (phone.splitLeft !== null && Math.abs(phone.tabTop - phone.splitTop) < 8) {
        assert.ok(
          phone.tabRight <= phone.splitLeft + 1,
          'the split control must not sit on top of the Expected tab'
        );
      }
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.waitForTimeout(350);
      console.log(
        '  ok the editor tabs show one view, Split shows the code and the output together, Predict shares Run’s row, and a phone wraps the tabs clear of the split control'
      );
    }

    // 5d-ii. Docking: one button, and it names the panel this preset can move. Debug moves the
    //        results to the other side of the editor; Study moves the lesson text to the other side
    //        of the work area; Write and Read have nothing beside anything, so they show no button.
    //        The side is a preference like the preset, so it has to outlive a reload.
    await page.keyboard.press('Alt+4');
    const dockButton = page.getByTestId('btn-dock-toggle');
    assert.match(
      (await dockButton.textContent()) ?? '',
      /Results\s*→\s*Left/,
      'Debug must offer to move the results left'
    );
    await dockButton.click();
    const dockedDebug = await page.evaluate(() => {
      const box = document.querySelector('[data-layout]');
      const divider = document.querySelector('[data-testid="split-divider"]');
      return {
        dock: box.getAttribute('data-dock'),
        side: divider.getAttribute('data-side'),
        handleOnTheRight: divider.classList.contains('-right-3'),
        label: document.querySelector('[data-testid="btn-dock-toggle"]')?.textContent ?? '',
      };
    });
    assert.equal(dockedDebug.dock, 'left', 'the docked side must be reported by the work area');
    assert.equal(dockedDebug.side, 'left', 'the divider must know which edge it sits on');
    assert.equal(dockedDebug.handleOnTheRight, true, 'a results column on the left puts the handle on its right edge');
    assert.match(dockedDebug.label, /Results\s*→\s*Right/, 'the button must offer the way back');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForEditor(page, 'editor-main');
    assert.equal(
      await page.evaluate(() => document.querySelector('[data-layout]').getAttribute('data-dock')),
      'left',
      'a docked results column must survive the reload'
    );
    await page.getByTestId('btn-dock-toggle').click();
    assert.equal(
      await page.evaluate(() => document.querySelector('[data-layout]').getAttribute('data-dock')),
      'right',
      'the way back must work too'
    );

    await page.getByTestId('layout-study').click();
    assert.match(
      (await page.getByTestId('btn-dock-toggle').textContent()) ?? '',
      /Lesson\s*→\s*Right/,
      'Study must offer to move the lesson text right'
    );
    await page.getByTestId('btn-dock-toggle').click();
    assert.equal(
      await page.evaluate(() => document.querySelector('[data-layout]').getAttribute('data-lesson-dock')),
      'right',
      'the lesson text must report the side it was moved to'
    );
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForEditor(page, 'editor-main');
    assert.equal(
      await page.evaluate(() => document.querySelector('[data-layout]').getAttribute('data-lesson-dock')),
      'right',
      'a docked lesson pane must survive the reload'
    );
    await page.getByTestId('btn-dock-toggle').click();
    assert.equal(
      await page.evaluate(() => document.querySelector('[data-layout]').getAttribute('data-lesson-dock')),
      'left',
      'the lesson text comes back to the left'
    );
    await page.keyboard.press('Alt+3');
    assert.equal(
      await page.getByTestId('btn-dock-toggle').count(),
      0,
      'Write has nothing beside anything, so it must not draw a dock button'
    );
    await page.keyboard.press('Alt+2');
    assert.equal(
      await page.getByTestId('btn-dock-toggle').count(),
      0,
      'Read has nothing beside anything either'
    );
    await page.getByTestId('layout-study').click();
    await page.waitForTimeout(150);
    if (!(await page.getByTestId('editor-panes').isVisible())) {
      await page.getByTestId('btn-toggle-editor').click();
      await page.waitForTimeout(150);
    }
    console.log('  ok docking moves the panel this preset can move, and the side is remembered');

    // 5e. `# %%` cells: a marker draws a "Run to here" button, and the button runs the document
    //     *through* that cell and no further — ungraded, so it neither verifies the lesson nor
    //     changes the hint ladder. The preamble above the first marker has no button of its own.
    await setEditorCode(
      page,
      'x = 2\n\n# %% Use it\nprint(x * 3)\n\n# %% After\nprint("never")\n'
    );
    await page.getByTestId('cell-run-1').waitFor({ timeout: 5000 });
    assert.equal(
      await page.getByTestId('cell-run-0').count(),
      0,
      'the preamble above the first marker is not a cell with a button'
    );
    assert.equal(
      await page.getByTestId('cell-run-2').count(),
      1,
      'every marker gets its own button'
    );
    await page.getByTestId('cell-run-1').click();
    await page.waitForFunction(
      () => (document.querySelector('[data-testid="pre-actual-stdout"]')?.textContent ?? '').trim() === '6',
      undefined,
      { timeout: 20000 }
    );
    assert.equal(
      (await page.getByTestId('badge-behavior-check').textContent())?.includes('UNTESTED'),
      true,
      'a cell run grades nothing: the behavior badge must stay untested'
    );
    assert.equal(
      (await page.getByTestId('runner-verified-count').textContent())?.trim(),
      verified(1),
      'a cell run must never verify the lesson'
    );
    // The cell after it did not run: "run to here" means through this cell, not through the file.
    await page.getByTestId('cell-run-2').click();
    await page.waitForFunction(
      () => (document.querySelector('[data-testid="pre-actual-stdout"]')?.textContent ?? '').includes('never'),
      undefined,
      { timeout: 20000 }
    );
    // No markers, no buttons: every other lesson in the registry is untouched.
    await setEditorCode(page, 'print(1)\n');
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid^="cell-run-"]').length === 0,
      undefined,
      { timeout: 5000 }
    );
    console.log('  ok # %% cells run to here, ungraded, and leave files without markers alone');

    // 5f. A try-it block — a lesson page's `<!-- try -->` fence — arrives as `?lesson=…#try=…`. It
    //     opens the snippet in a *scratch* editor: Run prints what the snippet prints, nothing is
    //     graded, and nothing about it becomes the lesson's draft, so a reload without the fragment
    //     opens the work the learner already had (`app/src/tryLink.ts`).
    const tryLesson = 'P.1';
    const tryCode = 'total = 0\nfor n in (2, 3, 5):\n    total += n\nprint(total)\n';
    const tryPayload = Buffer.from(JSON.stringify({ v: 1, lesson: tryLesson, code: tryCode })).toString(
      'base64url'
    );
    await page.goto(`${baseUrl}?lesson=${tryLesson}#try=${tryPayload}`, { waitUntil: 'domcontentloaded' });
    await waitForEditor(page);
    assert.equal(await page.getByTestId('scratch-banner').isVisible(), true, 'a try link must open scratch');
    assert.equal(
      (await getEditorCode(page)).trim(),
      tryCode.trim(),
      'the page’s own snippet must be the text in the editor'
    );
    await page.getByTestId('btn-run-verify').click();
    await page.waitForFunction(
      () => (document.querySelector('[data-testid="pre-actual-stdout"]')?.textContent ?? '').trim() === '10',
      undefined,
      { timeout: 20000 }
    );
    assert.equal(
      (await page.getByTestId('badge-behavior-check').textContent())?.includes('UNTESTED'),
      true,
      'a scratch run grades nothing: the behavior badge must stay untested'
    );
    assert.equal(
      (await page.getByTestId('runner-verified-count').textContent())?.trim(),
      verified(1),
      'a page’s snippet must never verify the lesson'
    );
    await page.getByTestId('btn-end-scratch').click();
    assert.equal(await page.getByTestId('scratch-banner').count(), 0, 'the banner’s button must leave scratch');
    const afterScratch = await getEditorCode(page);
    assert.equal(afterScratch.includes('total = 0'), false, 'leaving scratch must restore the learner’s text');
    await page.goto(`${baseUrl}?lesson=${tryLesson}`, { waitUntil: 'domcontentloaded' });
    await waitForEditor(page);
    assert.equal(
      (await getEditorCode(page)).trim(),
      afterScratch.trim(),
      'a reload must reopen the same draft: scratch wrote nothing to the store'
    );
    console.log('  ok a try-it link opens scratch, runs ungraded, and saves nothing');

    // Study starts at Learn and stops at the exercise; Read carries the rest of the page without
    // repeating the Learn section. The editor starts expanded afterwards so the keyboard steps
    // below land in a visible editor.
    await page.getByTestId('reader-loading').waitFor({ state: 'detached', timeout: 10000 });
    const p1StudyProse = await page.getByTestId('reader-prose').innerText();
    assert.match(p1StudyProse, /^Learn$/m, 'Study must start at P.1’s Learn heading');
    assert.doesNotMatch(p1StudyProse, /^Goal$/m, 'Study must not repeat the Goal above the toolchain');
    assert.doesNotMatch(
      p1StudyProse,
      /Do it yourself/i,
      'Study must stop before P.1’s exercise section'
    );

    // The lesson list is one press in all four presets. Study toggles its rail; Read, Write and
    // Debug have no rail column, so the same button opens the lesson sheet the phone uses.
    for (const preset of ['read', 'write', 'debug', 'study']) {
      await page.getByTestId(`layout-${preset}`).click();
      await page.waitForTimeout(250);
      const lessonToggle = page.getByTestId('btn-lessons-toggle');
      await lessonToggle.waitFor({ timeout: 5000 });
      const lessonToggleLabel = (await lessonToggle.textContent()) ?? '';
      assert.match(
        lessonToggleLabel,
        /Show lesson list|Hide lesson list/,
        `${preset} must offer the lesson list from the brief`
      );
      if (preset === 'study') continue;
      assert.match(
        lessonToggleLabel,
        /Show lesson list/,
        `${preset} has no rail to hide, so its button must promise only the list`
      );
      await lessonToggle.click();
      await page.getByTestId('lesson-sheet').waitFor({ state: 'visible', timeout: 10000 });
      assert.ok(
        await page.getByTestId('btn-lessons-close').isVisible(),
        `${preset} must give the lesson sheet the pane's own corner close`
      );
      await page.getByTestId('lesson-sheet-close').click();
      await page.getByTestId('lesson-sheet').waitFor({ state: 'hidden', timeout: 10000 });
    }
    // The chooser's own × closes the sheet, so the list is put away like a pane and not only from
    // the dialog header; the sheet hands focus back to the door that opened it.
    await page.getByTestId('layout-read').click();
    await page.waitForTimeout(250);
    await page.getByTestId('btn-lessons-toggle').click();
    await page.getByTestId('lesson-sheet').waitFor({ state: 'visible', timeout: 10000 });
    await page.getByTestId('btn-lessons-close').click();
    await page.getByTestId('lesson-sheet').waitFor({ state: 'hidden', timeout: 10000 });
    assert.equal(
      await page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? ''),
      'btn-lessons-toggle',
      'closing the lesson list must put focus back on the button that opened it'
    );
    const p1ReadProse = await page.getByTestId('reader-prose').innerText();
    assert.match(p1ReadProse, /^Goal$/m, 'Read must keep P.1’s Goal and requirements');
    assert.doesNotMatch(p1ReadProse, /^Learn$/m, 'Read must not repeat the Learn section');
    assert.match(p1ReadProse, /Do it yourself/i, 'Read must keep P.1’s exercise section');
    // Read has a way back as well as a way on: the left-hand pill returns to Study, the right-hand
    // one continues to Write. A learner reading the whole page had no route to Study before it.
    const backToStudy = page.getByTestId('btn-reader-back');
    await backToStudy.waitFor({ timeout: 5000 });
    assert.match(
      (await backToStudy.textContent()) ?? '',
      /Back to Study/,
      'Read must offer the way back to Study'
    );
    assert.equal(
      await page.getByTestId('reader-continue').evaluateAll(
        (rows) => getComputedStyle(rows[0]).justifyContent
      ),
      'space-between',
      'the two pills sit at opposite ends of the row, not stacked together'
    );
    await backToStudy.click();
    assert.equal(
      await page.getByTestId('layout-study').getAttribute('aria-pressed'),
      'true',
      'Back to Study must select Study'
    );
    await page.getByTestId('layout-read').click();
    await page.waitForTimeout(250);
    const continueToWrite = page.getByTestId('btn-reader-continue');
    await continueToWrite.waitFor({ timeout: 5000 });
    assert.match(
      (await continueToWrite.textContent()) ?? '',
      /Continue to Write/,
      'Read must continue into Write, not into the next lesson'
    );
    await continueToWrite.click();
    assert.equal(
      await page.getByTestId('layout-write').getAttribute('aria-pressed'),
      'true',
      'the Read page’s continue action must select Write'
    );
    await page.getByTestId('layout-study').click();
    await page.getByTestId('editor-panes').waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (await page.getByTestId('editor-panes').isVisible()) break;
      await page.getByTestId('btn-toggle-editor').click();
      await page.waitForTimeout(250);
    }
    assert.equal(
      await page.getByTestId('editor-panes').isVisible(),
      true,
      'the editor must be open before the keyboard steps'
    );

    // 5g. Vim keys: off until asked for, remembered when asked, and the badge says which mode is
    //     reading the keystrokes. Both halves matter — with normal mode on and nothing on screen, a
    //     learner who types `i` and sees no text would decide the editor is broken
    //     (`app/src/vimMode.ts`, `pythonEditorImpl.tsx`).
    assert.equal(await page.getByTestId('vim-mode').count(), 0, 'vim keys must be off until asked for');
    await clickToolbar(page, 'btn-vim');
    assert.equal(
      await page.getByTestId('btn-vim').getAttribute('aria-pressed'),
      'true',
      'the control must report that the keys are on'
    );
    // The plugin is a chunk of its own, fetched on this press: the badge appears when it has arrived.
    await page.getByTestId('vim-mode').waitFor({ timeout: 15000 });
    assert.equal((await page.getByTestId('vim-mode').textContent())?.trim(), 'NORMAL');
    const vimText = 'a = 1\nb = 2\nprint(a + b)'; // the newline is the editor's to add
    await setEditorCode(page, `${vimText}\n`);
    // Prove the text is in the editor that is live *now*, and put the caret on line 1: `dd` deletes
    // the line the caret is on, so a caret left at the end of a replaced document would delete the
    // last line and this step would report a timeout instead of the state it found.
    const vimArmed = await page.evaluate(() => {
      const bridge = window.__mechalabEditors['editor-main'];
      if (!bridge) return null;
      bridge.focus();
      bridge.setCursor(0);
      return bridge.get();
    });
    assert.equal(vimArmed?.trim(), vimText, 'the editor must hold the text the keystrokes are about');
    await page.keyboard.press('Escape');
    // `type`, not two `press` round trips: a pending Vim operator waits for its second key, and two
    // separate protocol calls is exactly the gap a loaded runner can widen.
    await page.keyboard.type('dd');
    // 30 s: the plugin chunk and the re-render it triggers are the slow part under the eighteen-suite
    // matrix, where the Pyodide robot suite shares the wave. A 15 s wait was measured timing out on
    // that load while the same check passed on an idle machine; it remains a wait for the edit, not a
    // loosened assertion about what `dd` does.
    await page.waitForFunction(
      () => (window.__mechalabEditors['editor-main'].get() ?? '').startsWith('b = 2'),
      undefined,
      { timeout: 30000 }
    );
    assert.equal(
      (await getEditorCode(page)).trim(),
      'b = 2\nprint(a + b)',
      '`dd` in normal mode must delete the line, not insert the letter'
    );
    await page.keyboard.press('i');
    await page.waitForFunction(
      () => (document.querySelector('[data-testid="vim-mode"]')?.textContent ?? '').trim() === 'INSERT',
      undefined,
      { timeout: 5000 }
    );
    await page.keyboard.type('x');
    assert.equal(
      (await getEditorCode(page)).startsWith('xb = 2'),
      true,
      '`i` then a character must insert where the caret is'
    );
    await page.keyboard.press('Escape');
    await page.waitForFunction(
      () => (document.querySelector('[data-testid="vim-mode"]')?.textContent ?? '').trim() === 'NORMAL',
      undefined,
      { timeout: 5000 }
    );
    // Remembered: the reload is the whole point of storing it.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForEditor(page);
    assert.equal(
      await page.getByTestId('btn-vim').getAttribute('aria-pressed'),
      'true',
      'the choice must survive a reload'
    );
    await page.getByTestId('vim-mode').waitFor({ timeout: 15000 });
    // Study folded the body on the reload; the typing check below needs the focused editor.
    if (!(await page.getByTestId('editor-panes').isVisible())) {
      await page.getByTestId('btn-toggle-editor').click();
      await page.getByTestId('editor-panes').waitFor({ state: 'visible', timeout: 5000 });
    }
    // Off again: the badge goes, and a keystroke is a keystroke. The editor is the same editor — the
    // document, the caret and the undo history were never rebuilt for the toggle.
    await clickToolbar(page, 'btn-vim');
    assert.equal(await page.getByTestId('vim-mode').count(), 0, 'turning the keys off must drop the badge');
    await setEditorCode(page, 'print(1)\n');
    await page.evaluate(() => {
      const editor = window.__mechalabEditors['editor-main'];
      editor.setCursor(0);
      editor.focus();
    });
    await page.keyboard.type('Z');
    assert.equal(
      (await getEditorCode(page)).startsWith('Zprint(1)'),
      true,
      'with the keys off, typing must type without a mode to enter'
    );
    // Leave the draft where 5f found it: the rest of the suite reads this lesson.
    await setEditorCode(page, afterScratch);
    console.log('  ok vim keys: dd deletes, the badge names the mode, and the choice survives a reload');

    // 5h. The run trace: every line the last run executed, replayed step by step with the values its
    //     frame held. This is not a live debugger — the panel says so in a sentence — but "why did
    //     this loop do that?" is answered by walking the recording (`app/src/runTrace.ts`). Run as a
    //     cell so nothing is graded, logged or filed: the replay is the subject here.
    const traceCode = '# %% loop\ntotal = 0\nfor n in (2, 3):\n    total = total + n\nprint(total)\n';
    await setEditorCode(page, traceCode);
    await page.getByTestId('cell-run-0').waitFor({ timeout: 5000 });
    await page.getByTestId('cell-run-0').click();
    await page.waitForFunction(
      () => (document.querySelector('[data-testid="pre-actual-stdout"]')?.textContent ?? '').trim() === '5',
      undefined,
      { timeout: 20000 }
    );
    await clickToolbar(page, 'btn-trace');
    await page.getByTestId('trace-panel').waitFor({ timeout: 10000 });
    // One step per executed line: the assignment, the `for` three times (two passes and the test
    // that ended it), the body twice, the print. The `# %%` marker is a comment and runs nothing.
    const traceSteps = Number(await page.getByTestId('trace-panel').getAttribute('data-trace-steps'));
    assert.equal(traceSteps, 7, `the trace must hold one step per line that ran, got ${traceSteps}`);
    assert.equal((await page.getByTestId('trace-summary').textContent())?.trim(), '7 steps');
    assert.equal(
      (await page.getByTestId('trace-step-label').textContent())?.includes('step 1 of 7 · line 2'),
      true,
      'a trace opens on the first line the program ran, not on line 1 of the file'
    );
    assert.equal(
      (await page.getByTestId('trace-code').textContent())?.trim(),
      'total = 0',
      'the panel quotes the line that ran'
    );
    assert.equal(
      (await page.getByTestId('trace-prev').isDisabled()),
      true,
      'the first step has nowhere to go back to'
    );
    // Two steps on is the loop's body: `n` is 2 and `total` is still 0 at the moment it runs.
    await page.getByTestId('trace-next').click();
    await page.getByTestId('trace-next').click();
    assert.equal(
      (await page.getByTestId('trace-step-label').textContent())?.includes('line 4'),
      true,
      'stepping forward moves one executed line at a time'
    );
    const stepValues = (await page.getByTestId('trace-values').textContent()) ?? '';
    assert.equal(stepValues.includes('n'), true, 'the step carries the frame\u2019s own names');
    assert.equal(stepValues.includes('total'), true, 'and the accumulator it is about to add to');
    assert.equal(
      (await page.getByTestId('trace-code').textContent())?.trim(),
      'total = total + n',
      'the quoted line follows the step'
    );
    // The end of the recording: the range takes End, so a keyboard reader can reach the last step.
    await page.getByTestId('trace-range').focus();
    await page.keyboard.press('End');
    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid="trace-step-label"]')?.textContent ?? '').includes(
          'step 7 of 7'
        ),
      undefined,
      { timeout: 5000 }
    );
    assert.equal(
      (await page.getByTestId('trace-code').textContent())?.trim(),
      'print(total)',
      'the last step is the last line the program ran'
    );
    assert.equal(
      (await page.getByTestId('trace-next').isDisabled()),
      true,
      'the last step has nowhere to go forward to'
    );
    // The replay never moves the learner's caret: the editor's own line box marks the step while
    // the Trace tab is open, and the old Show line button is gone from the panel.
    assert.equal(
      await page.getByTestId('trace-show-line').count(),
      0,
      'the trace panel must not offer a Show line button'
    );
    assert.equal(
      (await page.getByTestId('trace-panel').textContent())?.includes('this run has already finished'),
      true,
      'the panel says it is a recording of a finished run, so nobody waits for it to move'
    );
    // An edit does not take the recording away: the panel quotes the text the run executed, so it
    // still describes the program it saw. The next run replaces it (and a lesson switch clears it).
    await setEditorCode(page, traceCode + 'x = 1\n');
    assert.equal(
      (await page.getByTestId('trace-code').textContent())?.trim(),
      'print(total)',
      'the quoted line is the run\u2019s text, not whatever the editor holds now'
    );
    console.log('  ok the run trace replays the lines it ran, with their values, from the text it ran');

    // 5i. A breakpoint is a park that was placed, not one that was asked for. Clicking the gutter
    //     beside a line arms it (the dot is the click target), the run stops there without anyone
    //     reaching for Pause, and the choice is per lesson and survives a reload
    //     (`app/src/editor/breakpoints.ts`). F9 is the keyboard route: a gutter alone would be a
    //     mouse-only feature.
    const bpCode = '# %% bp\na = 1\nb = 2\nprint(a + b)\n';
    await setEditorCode(page, bpCode);
    await page.getByTestId('cell-run-0').waitFor({ timeout: 5000 });
    await page.getByTestId('breakpoint-slot-3').click();
    // The dot is drawn from React state one effect after the click, so the check waits for the
    // gutter to agree rather than for the click to return.
    const armed = (line) =>
      page.waitForFunction(
        (number) =>
          document.querySelector(`[data-testid="breakpoint-slot-${number}"]`)?.getAttribute('data-breakpoint') ===
          'on',
        line,
        { timeout: 5000 }
      );
    await armed(3);
    assert.equal(
      await page.getByTestId('breakpoint-slot-2').getAttribute('data-breakpoint'),
      'off',
      'a click must arm the line it landed on, not the whole gutter'
    );
    // Ungraded, so the park is the only side effect this run has.
    await page.getByTestId('cell-run-0').click();
    await page.getByTestId('paused-bar').waitFor({ timeout: 30000 });
    assert.equal(
      await page.getByTestId('paused-bar').getAttribute('data-paused-reason'),
      'breakpoint',
      'the bar must say the run stopped at a breakpoint, not that somebody pressed Pause'
    );
    assert.equal(
      (await page.getByTestId('paused-line').textContent())?.trim(),
      'b = 2',
      'the parked line must be the one the dot was put on'
    );
    await page.getByTestId('btn-continue').click();
    await page.waitForFunction(
      () => (document.querySelector('[data-testid="pre-actual-stdout"]')?.textContent ?? '').trim() === '3',
      undefined,
      { timeout: 20000 }
    );
    console.log('  ok a breakpoint parks the run on its line, and Continue finishes it');

    // F9 arms the caret's line. The caret is put on the `print` line, which the run has not reached
    // yet, so this dot is the keyboard's own doing rather than a leftover.
    await page.evaluate((source) => {
      const editor = window.__mechalabEditors['editor-main'];
      editor.setCursor(source.indexOf('print(a + b)'));
      editor.focus();
    }, bpCode);
    await page.keyboard.press('F9');
    await armed(4);
    assert.equal(
      (await page.getByTestId('breakpoint-slot-1').getAttribute('data-breakpoint')),
      'off',
      'F9 must arm the caret\u2019s line, not the first one'
    );

    // Per lesson, and remembered: the reload reads the list back and draws the dots on the restored
    // draft. Both lines were armed in this lesson's file, so both are still dots afterwards. Wait
    // out the 400 ms draft debounce: this is a reload of the file, not a claim about lost keystrokes.
    await page.waitForTimeout(700);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForEditor(page);
    await armed(3);
    assert.equal(
      await page.getByTestId('breakpoint-slot-4').getAttribute('data-breakpoint'),
      'on',
      'a breakpoint placed with the keyboard must survive a reload too'
    );
    console.log('  ok breakpoints are remembered, and F9 arms the caret\u2019s line');

    // An edit above a dot carries it down with the statement it was placed on. The editor holds a
    // breakpoint as a document position and lets CodeMirror map it through the change; the runner is
    // told the line numbers it landed on, because those are what the next reload restores. A real
    // keystroke, not a document swap: a replacement re-seeds the dots from the lines instead of
    // mapping them (that is the Load Solution case).
    await page.evaluate(() => {
      const editor = window.__mechalabEditors['editor-main'];
      editor.setCursor(0);
      editor.focus();
    });
    await page.keyboard.type('z = 0');
    await page.keyboard.press('Enter');
    await armed(4);
    await armed(5);
    assert.equal(
      await page.getByTestId('breakpoint-slot-3').getAttribute('data-breakpoint'),
      'off',
      'a dot must move with its statement, not stay on the line number'
    );
    assert.equal(
      await page.evaluate(() => window.__mechalabEditors['editor-main'].get().split('\n')[3]),
      'b = 2',
      'line 4 still holds the statement the dot was placed on'
    );
    assert.deepEqual(
      // A stored entry is `{ line, condition }` now: the condition belongs to the dot, so it moves
      // with it. These two were armed without one, and this is where the shape is pinned.
      await page.evaluate(() =>
        Object.values(JSON.parse(localStorage.getItem('mechalab_breakpoints_v1') ?? '{}'))
          .flat()
          .map((entry) => (typeof entry === 'number' ? entry : entry.line))
      ),
      [4, 5],
      'the stored list must follow the edit too, because that is what the next reload restores'
    );
    console.log('  ok an edit above a breakpoint carries the dot with its statement');

    // Leave both the gutter and the draft as the rest of the suite expects them. The dots are on
    // lines 4 and 5 after the edit.
    await page.getByTestId('breakpoint-slot-4').click();
    await page.getByTestId('breakpoint-slot-5').click();
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="breakpoint-slot-4"]')?.getAttribute('data-breakpoint') ===
        'off',
      undefined,
      { timeout: 5000 }
    );
    await setEditorCode(page, afterScratch);

    // 5j-ii. A park moves the replay with the interpreter, not back to the top of the recording. The
    //       breakpoint stops on the call, Step in stops in its body, and Step out stops in the caller;
    //       at each stop the Trace pane has to quote that same line, because "where am I" is the one
    //       question the pane exists to answer while a run is parked.
    {
      const stepCode =
        '# %% step and trace\ndef add(a, b):\n    total = a + b\n    return total\n\nx = add(2, 3)\nprint(x)\n';
      await setEditorCode(page, stepCode);
      await page.getByTestId('cell-run-0').waitFor({ timeout: 5000 });
      await page.getByTestId('breakpoint-slot-6').click();
      await armed(6);
      await page.getByTestId('cell-run-0').click();
      await page.getByTestId('paused-bar').waitFor({ timeout: 30000 });

      if ((await page.getByTestId('trace-panel').count()) === 0) await clickToolbar(page, 'btn-trace');
      await page.getByTestId('trace-panel').waitFor({ timeout: 10000 });
      const traceLine = async () =>
        (await page.getByTestId('trace-step-label').textContent())?.match(/line (\d+)/)?.[1];
      const traceText = async () => (await page.getByTestId('trace-code').textContent())?.trim();
      const waitPaused = (line) =>
        page.waitForFunction(
          (text) =>
            (document.querySelector('[data-testid="paused-line"]')?.textContent ?? '').trim() === text,
          line,
          { timeout: 20000 }
        );
      const waitTrace = (line) =>
        page.waitForFunction(
          (number) =>
            new RegExp(`line ${number}\\b`).test(
              document.querySelector('[data-testid="trace-step-label"]')?.textContent ?? ''
            ),
          line,
          { timeout: 10000 }
        );

      assert.equal(await traceLine(), '6', 'the breakpoint park must open Trace on the line it stopped on');
      assert.equal(await traceText(), 'x = add(2, 3)', 'and quote that line, not the recording\u2019s first');

      await page.getByTestId('btn-step-in').click();
      await waitPaused('total = a + b');
      await waitTrace(3);
      assert.equal(await traceText(), 'total = a + b', 'Step in must move Trace into the call it entered');

      await page.getByTestId('btn-step-out').click();
      await waitPaused('x = add(2, 3)');
      await waitTrace(6);
      assert.equal(await traceText(), 'x = add(2, 3)', 'Step out must move Trace back to the caller\u2019s line');

      await page.getByTestId('btn-continue').click();
      await page.waitForFunction(
        () => (document.querySelector('[data-testid="pre-actual-stdout"]')?.textContent ?? '').trim() === '5',
        undefined,
        { timeout: 20000 }
      );
      await page.getByTestId('breakpoint-slot-6').click();
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="breakpoint-slot-6"]')?.getAttribute('data-breakpoint') ===
          'off',
        undefined,
        { timeout: 5000 }
      );
      await setEditorCode(page, afterScratch);
      console.log('  ok a breakpoint, Step in and Step out each move Trace to the line the interpreter is on');
    }

    // 6. CDN failure never awards verification (even with full solution loaded)
    await page.getByTestId('lesson-item-P.7').click();
    await clickToolbar(page, 'btn-load-solution');
    await page.evaluate(() => {
      // A refused connection, not an unresolvable host: the loader used to sit on DNS for ~10 s
      // before reporting the same 'could not be loaded' failure this asserts.
      window.__mechalabPyodideCdnUrl = 'http://127.0.0.1:1/pyodide/';
    });
    await clickToolbar(page, 'btn-reset-runtime');
    await page.getByTestId('btn-run-verify').click();
    await page.getByTestId('status-execution-error').waitFor({ timeout: 15000 });

    const cdnErrText = await page.getByTestId('pre-actual-stdout').textContent();
    assert(
      cdnErrText?.includes('Pyodide WebAssembly runtime could not be loaded'),
      `CDN failure must report WASM load error, got: ${cdnErrText}`
    );
    assert.equal(
      (await page.getByTestId('runner-verified-count').textContent())?.trim(),
      verified(1),
      'CDN failure must NEVER award verification even when the full solution is in the editor'
    );

    // Restore CDN URL and self-mark Lesson P.7 complete (manual checklist)
    await page.evaluate(() => {
      window.__mechalabPyodideCdnUrl = undefined;
    });
    await clickToolbar(page, 'btn-reset-runtime');
    await clickToolbar(page, 'btn-toggle-lesson-complete');
    assert.equal(
      (await page.getByTestId('runner-self-marked-count').textContent())?.trim(),
      marked(1),
      `Self-marking P.7 must update self-marked count to ${marked(1)}`
    );

    // 7. Progress survives full browser reload
    await page.reload({ waitUntil: 'domcontentloaded' });
    // DOMContentLoaded says nothing about hydration, so wait for the counts themselves rather than
    // for the network to fall quiet; a count that never returns is still a failure, with a timeout.
    await page.waitForFunction(
      (needle) => (document.body.textContent ?? '').includes(needle),
      `Executed & Passed: 1/${TOTAL}`,
      { timeout: 15000 }
    );
    const bodyAfterReload = await page.locator('body').textContent();
    assert(
      bodyAfterReload?.includes(`Executed & Passed: 1/${TOTAL}`),
      `Executed & Passed count (1/${TOTAL}) must survive full browser reload`
    );
    assert(
      bodyAfterReload?.includes(`Self-Marked: 1/${TOTAL}`),
      `Self-Marked count (1/${TOTAL}) must survive full browser reload`
    );

    // 7b. A visit with no query string reopens the lesson the learner was last on. The address bar
    //     only carries a lesson for the tab it was typed in, so a bookmark of the plain workbench URL
    //     used to open P.1 on every return - on the tenth verification as much as the first.
    await page.getByTestId('lesson-item-P.4').scrollIntoViewIfNeeded();
    await page.getByTestId('lesson-item-P.4').click();
    assert.equal(
      new URL(page.url()).search,
      '?lesson=P.4',
      'choosing a lesson must still write the address, or a copied URL reopens the previous one'
    );
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await waitForEditor(page, undefined, 15000);
    const resumedMeta = (await page.getByTestId('lesson-meta').textContent()) ?? '';
    assert(
      resumedMeta.includes('Lesson P.4'),
      `a plain visit must reopen the lesson last chosen (P.4); the runner opened: ${resumedMeta}`
    );
    // The title the runner is showing, so the resume card can be read against the same string rather
    // than a hand-copied one that would go stale the first time a lesson is renamed.
    const resumedTitle = (await page.getByTestId('lesson-title').textContent())?.trim() ?? '';
    assert(resumedTitle.length > 3, `the runner must name the lesson it opened; got: "${resumedTitle}"`);
    // The address itself is not asserted, and the reason is React: in development StrictMode runs the
    // mount effect twice, so its second pass writes the lesson it just restored and a plain visit
    // ends up with `?lesson=P.4`. In the production build the effect runs once and the address stays
    // as it arrived. This suite drives the dev server, so pinning the URL here would pin StrictMode's
    // double-invoke instead of the workbench; what the feature promises is the lesson and the memory.
    assert.equal(
      await page.evaluate(() => localStorage.getItem('mechalab_last_lesson_v1')),
      'P.4',
      'the remembered lesson must be the one chosen, so the next plain visit opens it again'
    );
    console.log('  ok a plain visit reopens the lesson the learner was last on');

    // 7c. Home is where the offer lives now. The roadmap's resume card was folded into Home's
    //     Continue card (the page that answers "what is next"), so the return visit's promise is
    //     judged there: the lesson last chosen is named, the reason is a resume, and one press
    //     reopens it. P.4 has been opened but not verified, which is the case worth resuming.
    await page.goto(`${baseUrl}?view=home`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('home-dashboard').waitFor({ timeout: 15000 });
    const continueCard = page.getByTestId('home-continue');
    const continueText = (await continueCard.textContent()) ?? '';
    assert(
      continueText.includes(resumedTitle),
      `Home's Continue must name the lesson last chosen ("${resumedTitle}"); got: ${continueText}`
    );
    assert(
      continueText.includes('The lesson you stopped on.'),
      `an unfinished lesson is a resume, and Home must say so; got: ${continueText}`
    );
    await page.getByTestId('btn-home-continue').click();
    await waitForEditor(page, undefined, 15000);
    assert(
      ((await page.getByTestId('lesson-meta').textContent()) ?? '').includes('Lesson P.4'),
      'Home must reopen the lesson it just named'
    );
    assert.equal(
      (await page.getByTestId('lesson-title').textContent())?.trim(),
      resumedTitle,
      'Home must open the very lesson whose title it printed'
    );
    console.log('  ok Home names the lesson last chosen and reopens it in one press');

    // 7d. And passing it hands the offer forward. Home's Continue must stop naming a lesson that is
    //     already verified - that would ask for it twice, on the page whose job is what is next - and
    //     name the first one still open instead, saying which of the two it is.
    const verifiedBefore = await page.evaluate(() =>
      localStorage.getItem('mechalab_pyodide_verified_v1')
    );
    await page.evaluate(() => {
      const key = 'mechalab_pyodide_verified_v1';
      const flags = JSON.parse(localStorage.getItem(key) ?? '{}');
      flags['P.4'] = true;
      localStorage.setItem(key, JSON.stringify(flags));
    });
    await page.goto(`${baseUrl}?view=home`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('home-dashboard').waitFor({ timeout: 15000 });
    const nextText = (await page.getByTestId('home-continue').textContent()) ?? '';
    assert(
      nextText.includes('The first lesson still open on your route.'),
      `a passed lesson must hand the offer forward, and the card must say which kind it is; got: ${nextText}`
    );
    assert(
      !nextText.includes(resumedTitle),
      `the card must not keep offering the lesson just verified; got: ${nextText}`
    );
    await page.getByTestId('btn-home-continue').click();
    await waitForEditor(page, undefined, 15000);
    const nextMeta = (await page.getByTestId('lesson-meta').textContent()) ?? '';
    assert(
      nextMeta.includes('Lesson P.5'),
      `with P.4 passed, Home must open the next unverified lesson (P.5); the runner opened: ${nextMeta}`
    );
    // Put the progress back exactly as the scenarios before this one left it: the portfolio counts
    // in section 8 read one verified and one self-marked lesson.
    await page.evaluate((previous) => {
      const key = 'mechalab_pyodide_verified_v1';
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
    }, verifiedBefore);
    console.log('  ok a passed lesson hands Home’s offer forward to the next one');

    // 7e. And the card knows what is half-written, not just which lesson. The editor keeps the
    //     unfinished program, Home says a draft is there and how large it is, and reopening it from
    //     Home hands the work back - a card naming an exercise whose typing it then replaced with the
    //     starter would be the same loss in a new place.
    await page.goto(`${baseUrl}?lesson=P.4`, { waitUntil: 'domcontentloaded' });
    await waitForEditor(page, undefined, 15000);
    const p4Starter = await getEditorCode(page);
    // A real half-finished attempt: P.4's one measurable step (`# TODO 1` over `safe_cmd = cmd`) is
    // written, and nothing else is.
    const halfWritten = p4Starter.replace('safe_cmd = cmd', 'safe_cmd = min(max(cmd, 0), 255)');
    assert.notEqual(halfWritten, p4Starter, 'P.4 starter must still carry the TODO 1 placeholder');
    await setEditorCode(page, halfWritten);
    // The draft is written on a pause, not on every keystroke, so wait for the store to have it
    // rather than for a fixed number of milliseconds - a slower CI runner would otherwise reach Home
    // before the debounce fired and read an untouched starter.
    await waitForBulk(page, DRAFTS_KEY, (drafts) => (drafts['P.4'] ?? '').includes('min(max(cmd'));
    await page.goto(`${baseUrl}?view=home`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('home-dashboard').waitFor({ timeout: 15000 });
    const draftText = (await page.getByTestId('home-continue').textContent()) ?? '';
    assert(
      draftText.includes('Your draft is here'),
      `Home must say the draft exists rather than only naming the lesson; got: ${draftText}`
    );
    assert(
      /\d[\d,]* characters/.test(draftText),
      `the draft line must say how large the work is; got: ${draftText}`
    );
    await page.getByTestId('btn-home-continue').click();
    await waitForEditor(page, undefined, 15000);
    assert.equal(
      await getEditorCode(page),
      halfWritten,
      'a plain visit must reopen the unfinished edit, not the starter it was written over'
    );
    // 7f. Running it, even to a failure, is the next rung of that ladder: the roadmap chips start
    //     counting attempts, which is the difference the log exists for.
    await page.getByTestId('btn-run-verify').click();
    // Parsed, not substring-matched: `"kind":"run"` and `"lesson":"P.4"` can each come from a
    // different event, so a raw search for both resolves on the previous lesson's run and the chip is
    // then read before this run has finished - which is exactly how this assertion failed on CI once.
    await waitForBulk(
      page,
      LOG_KEY,
      (events) => Array.isArray(events) && events.some((e) => e.kind === 'run' && e.lesson === 'P.4'),
      60000
    );
    await page.getByTestId('tab-btn-tab-arch').click();
    // The roadmap's step cards carry the same distinction, so the whole map can be read as
    // "never opened / opened and left / tried and failed / passed" at a glance.
    await page
      .waitForFunction(
        () =>
          document
            .querySelector('[data-testid="practice-entry-P.4"]')
            ?.getAttribute('data-state') === 'tried',
        undefined,
        { timeout: 15000 }
      )
      .catch(() => {});
    assert.equal(
      await page.getByTestId('practice-entry-P.4').first().getAttribute('data-state'),
      'tried',
      'the step chip for a run-but-unpassed lesson must show the attempt'
    );
    assert.equal(
      await page.getByTestId('practice-entry-P.6').first().getAttribute('data-state'),
      'passed',
      'the step chip for a verified lesson must stay passed'
    );
    await page.getByTestId('tab-btn-tab-pyodide').click();
    // 7g. A run files the code it started from, so the version before the last edit is one click
    //     away. The draft keeps only the latest text; this is the attempt behind it.
    await clickToolbar(page, 'btn-draft-history');
    await page.getByTestId('draft-history').waitFor({ timeout: 5000 });
    // P.4 grades behaviour before stdout, so a half-written starter fails its checks, not its output.
    assert.equal(
      (await page.getByTestId('history-entry-0-verdict').textContent())?.trim(),
      'checks failed',
      'the filed attempt must carry the verdict its run got'
    );
    // Overwrite it in the editor, then take the filed version back.
    await setEditorCode(page, `${halfWritten}\nprint("a later, worse edit")\n`);
    await page.getByTestId('btn-restore-history-0').click();
    await page.waitForFunction(
      (expected) => window.__mechalabEditors?.['editor-main']?.get() === expected,
      halfWritten,
      { timeout: 5000 }
    );
    // Restoring is not a run: the badges described the code that was just replaced, so they clear.
    assert.ok(
      (await page.getByTestId('btn-run-verify').textContent())?.includes('Run & Verify'),
      'the restored version must be ungraded until it is run again'
    );
    // Reset Starter is the one edit that means "forget this one", so Home stops advertising it.
    await clickToolbar(page, 'btn-reset-starter');
    await page.waitForTimeout(200);
    await page.goto(`${baseUrl}?view=home`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('home-dashboard').waitFor({ timeout: 15000 });
    assert.equal(
      ((await page.getByTestId('home-continue').textContent()) ?? '').includes('Your draft is here'),
      false,
      'resetting to the starter must clear the draft, or Home would keep advertising it'
    );
    console.log('  ok Home shows the unfinished edit and reopening hands it back');
    // Home has no tab rail; the blocks below address the workbench's, so walk back through its door.
    await page.getByTestId('btn-home-workbench').click();
    await waitForEditor(page, undefined, 15000);

    // 7g-i. The Diff panel says which lines moved, not only how many. It reads the editor against the
    //       starter by default, and against the solution only once that is earned: the view must not
    //       become the answer key for a lesson nobody has opened the answer to yet.
    await page.getByTestId('tab-btn-tab-pyodide').click();
    await waitForEditor(page);
    await clickToolbar(page, 'btn-diff');
    await page.getByTestId('code-diff').waitFor({ timeout: 5000 });
    assert.equal(
      await page.getByTestId('code-diff').getAttribute('data-diff-target'),
      'starter',
      'the Diff panel must open against the starter'
    );
    // The editor is back on the starter at this point (Reset Starter, above), so there is nothing to
    // report, and the panel says that in words rather than drawing an empty body.
    assert.match(
      (await page.getByTestId('diff-same').textContent()) ?? '',
      /nothing written yet/,
      'an untouched starter must read as unchanged'
    );
    assert.equal(
      await page.getByTestId('diff-target-solution').isDisabled(),
      true,
      'comparing against the solution must stay locked until the solution is opened or the lesson passes'
    );
    const diffLine = '# the diff should find this line';
    const starterText = await getEditorCode(page);
    await setEditorCode(page, `${starterText.trimEnd()}\n${diffLine}\n`);
    await page.waitForFunction(
      () => document.querySelector('[data-testid="diff-summary"]')?.textContent?.trim() === '+1',
      undefined,
      { timeout: 5000 }
    );
    assert.equal(
      await page.getByTestId('code-diff').getAttribute('data-diff-added'),
      '1',
      'one appended line must read as one addition, not as the whole file'
    );
    const diffRows = page.getByTestId('diff-row');
    const addedRow = page.locator('[data-testid="diff-row"][data-kind="added"]');
    assert.equal(await addedRow.count(), 1, 'exactly one row must be the added line');
    assert.equal(
      (await addedRow.first().textContent())?.includes(diffLine),
      true,
      'the added row must carry the line the learner typed'
    );
    // Context is drawn around the change and the run before it is counted, not printed: a diff of a
    // forty-line starter with one line added is three rows of context and one gap.
    assert.ok((await diffRows.count()) > 1, 'the panel must draw context around the change');
    assert.ok(
      (await page.getByTestId('diff-gap').count()) > 0,
      'the unchanged head must be counted as a gap'
    );
    // The third reference: the attempt behind the draft. `run 1` is the version filed by the run
    // above, so this answers "what changed since a real run" — something neither the starter (a
    // fixed origin nobody edits) nor the solution (an answer) can.
    const runButton = page.getByTestId('diff-target-run-0');
    assert.equal(await runButton.isVisible(), true, 'a filed run must be offered as a reference');
    assert.match(
      (await runButton.textContent()) ?? '',
      /vs run 1 · checks failed/,
      "the version button must name the run it compares against, with that run's verdict"
    );
    await runButton.click();
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="code-diff"]')?.getAttribute('data-diff-target') ===
        'run:0',
      undefined,
      { timeout: 5000 }
    );
    // The filed text back in the editor: the honest answer against the run that produced it is
    // "no changes", and the sentence names that run, not the starter.
    await setEditorCode(page, halfWritten);
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="diff-same"]')
          ?.textContent?.includes('checks failed') === true,
      undefined,
      { timeout: 5000 }
    );
    assert.match(
      (await page.getByTestId('diff-same').textContent()) ?? '',
      /^The run .* checks failed, unchanged\.$/,
      'comparing against a filed run must name that run when there is nothing to report'
    );
    await page.getByTestId('diff-target-starter').click();
    // Opening the solution is what earns the second reference; then the editor *is* the solution, so
    // the honest answer is "no changes" rather than a wall of identical rows.
    await clickToolbar(page, 'btn-load-solution');
    assert.equal(
      await page.getByTestId('diff-target-solution').isDisabled(),
      false,
      'opening the solution must unlock comparing against it'
    );
    await page.getByTestId('diff-target-solution').click();
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="code-diff"]')?.getAttribute('data-diff-target') ===
          'solution' &&
        document.querySelector('[data-testid="diff-same"]') !== null,
      undefined,
      { timeout: 5000 }
    );
    assert.match(
      (await page.getByTestId('diff-same').textContent()) ?? '',
      /solution, unchanged/,
      'the solution text loaded into the editor must compare as no changes'
    );
    console.log('  ok the Diff panel names the lines changed, and unlocks the solution only once earned');
    // Leave the editor and the panel as the next step expects them.
    await clickToolbar(page, 'btn-reset-starter');
    await clickToolbar(page, 'btn-diff');

    // 7g-i-b. Share: the one thing a stuck learner can send a person — this lesson and this code.
    //        The link is read out of the real clipboard, opened in a browser with no storage of its
    //        own, and it must *offer* the code rather than replace the draft that is there. Applying
    //        it takes the card's own button, and then the code is the draft that a reload restores.
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
      origin: new URL(baseUrl).origin,
    });
    const shareCode = '# the attempt that got stuck\nprint("shared attempt 🙂")\n';
    await setEditorCode(page, shareCode);
    const sharedLessonTitle = await page.getByTestId('lesson-title').innerText();
    await clickToolbar(page, 'btn-share-attempt');
    await page.waitForFunction(
      () => /Link copied/.test(document.querySelector('[data-testid="share-status"]')?.textContent ?? ''),
      undefined,
      { timeout: 5000 }
    );
    const sharedUrl = await page.evaluate(() => navigator.clipboard.readText());
    assert.ok(
      sharedUrl.includes('#share=') && sharedUrl.includes('?lesson='),
      `the copied link must be this lesson plus the code fragment, got ${sharedUrl.slice(0, 120)}`
    );
    assert.ok(
      sharedUrl.length <= 2000,
      `a link past 2,000 characters is one chat clients truncate; got ${sharedUrl.length}`
    );
    assert.match(
      (await page.getByTestId('share-status').textContent()) ?? '',
      /not encrypted/,
      'the status must say the code is encoded rather than encrypted, since it is the learner’s own work going into a link'
    );

    const receiverContext = await browser.newContext();
    await receiverContext.addInitScript(() => {
      window.__mechalabPredictFirst = false;
    });
    await seedTourSeen(receiverContext);
    const receiver = await receiverContext.newPage();
    await receiver.goto(sharedUrl, { waitUntil: 'domcontentloaded' });
    await receiver.getByTestId('shared-attempt-card').waitFor({ timeout: 15000 });
    assert.equal(
      await receiver.getByTestId('lesson-title').innerText(),
      sharedLessonTitle,
      'opening a share link must land on the lesson the code was written for'
    );
    // Offered, not applied: the editor is still the starter, because the receiver's draft is theirs.
    await waitForEditor(receiver);
    assert.notEqual(
      await getEditorCode(receiver),
      shareCode,
      'a share link must not put someone else’s code into the editor without a press'
    );
    await receiver.getByTestId('btn-load-shared-attempt').click();
    await receiver.waitForFunction(
      (expected) => window.__mechalabEditors['editor-main'].get() === expected,
      shareCode,
      { timeout: 5000 }
    );
    assert.equal(
      await receiver.getByTestId('shared-attempt-card').count(),
      0,
      'loading the attempt must clear the offer, so it cannot be applied twice'
    );
    // Loading is a draft like any other: a reload on the receiver's own browser has to keep it.
    await receiver.reload({ waitUntil: 'domcontentloaded' });
    await waitForEditor(receiver);
    assert.equal(
      await getEditorCode(receiver),
      shareCode,
      'the loaded attempt must survive a reload as the lesson’s draft'
    );
    await receiverContext.close();
    console.log('  ok Share copies a link, the receiver is offered the code, and loading it becomes their draft');
    // Back to the starter: the watch-mode step below starts from a failed check of its own.
    await clickToolbar(page, 'btn-reset-starter');

    // 7g-i-c. Pair study: two workbenches and no server. The invitation and the reply are carried by
    //         hand — that is the whole signalling story — and from there the channel is real: an
    //         attempt crosses it, arrives as a card, and lands in the other editor only on a press.
    //         The two pages start on different lessons, which is the guard the card has to explain.
    const pairCode = '# the attempt I wanted a second pair of eyes on\nprint("pair 🙂")\n';
    await page.getByTestId('lesson-item-P.2').click();
    await setEditorCode(page, pairCode);
    await clickToolbar(page, 'btn-pair-open');
    await page.getByTestId('btn-pair-start').click();
    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid="pair-invitation-text"]')?.value ?? '').startsWith(
          'mechalab-pair-1:'
        ),
      undefined,
      { timeout: 15000 }
    );
    const invitation = await page.getByTestId('pair-invitation-text').inputValue();
    assert.ok(
      invitation.length < 16000,
      `an invitation must stay pasteable; got ${invitation.length} characters`
    );

    const guestContext = await browser.newContext();
    await guestContext.addInitScript(() => {
      window.__mechalabPredictFirst = false;
    });
    await seedTourSeen(guestContext);
    const guest = await guestContext.newPage();
    await guest.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await waitForEditor(guest);
    await clickToolbar(guest, 'btn-pair-open');
    await guest.getByTestId('btn-pair-join').click();
    await guest.getByTestId('input-pair-invitation').fill(invitation);
    await guest.getByTestId('btn-pair-make-reply').click();
    await guest.waitForFunction(
      () =>
        (document.querySelector('[data-testid="pair-reply-text"]')?.value ?? '').startsWith(
          'mechalab-pair-1:'
        ),
      undefined,
      { timeout: 15000 }
    );
    const reply = await guest.getByTestId('pair-reply-text').inputValue();

    await page.getByTestId('input-pair-reply').fill(reply);
    await page.getByTestId('btn-pair-accept').click();
    await page.getByTestId('pair-connected').waitFor({ timeout: 20000 });
    await guest.getByTestId('pair-connected').waitFor({ timeout: 20000 });

    await page.getByTestId('btn-pair-send-attempt').click();
    await guest.getByTestId('pair-attempt-card').waitFor({ timeout: 15000 });
    assert.equal(
      await guest.getByTestId('pair-sheet').count(),
      0,
      'an arriving attempt closes the sheet, so the card is what the learner decides about'
    );
    assert.notEqual(
      await getEditorCode(guest),
      pairCode,
      'an attempt from a session must never land in the editor without a press'
    );
    assert.match(
      (await guest.getByTestId('pair-attempt-card').innerText()) ?? '',
      /for P\.2/,
      'the card must name the lesson the attempt is for when this editor is on another one'
    );
    await guest.getByTestId('btn-open-pair-lesson').click();
    await guest.getByTestId('btn-load-pair-attempt').click();
    await guest.waitForFunction(
      (expected) => window.__mechalabEditors['editor-main'].get() === expected,
      pairCode,
      { timeout: 5000 }
    );
    assert.equal(
      await guest.getByTestId('pair-attempt-card').count(),
      0,
      'loading the attempt must clear the offer, so it cannot be applied twice'
    );

    // 7g-i-d. Co-editing: the same channel, with the editors joined up. The host's text is the document
    //         both start from, the guest accepts before their editor moves, and a keystroke on either
    //         screen arrives on the other — while undo stays each person's own, which is the one thing
    //         two people in one document cannot share.
    await page.getByTestId('btn-coedit-start').click();
    await guest.getByTestId('coedit-invite').waitFor({ timeout: 15000 });
    assert.match(
      (await guest.getByTestId('coedit-invite').innerText()) ?? '',
      /P\.2/,
      'the offer must name the lesson it would replace the editor with'
    );
    await guest.getByTestId('btn-coedit-accept').click();
    for (const paired of [page, guest]) {
      if (!(await paired.getByTestId('editor-panes').isVisible())) {
        await paired.getByTestId('btn-toggle-editor').click();
        await paired.getByTestId('editor-panes').waitFor({ state: 'visible', timeout: 5000 });
      }
    }
    await page.getByTestId('coedit-status').waitFor({ timeout: 15000 });
    await guest.getByTestId('coedit-status').waitFor({ timeout: 15000 });
    assert.equal(
      await getEditorCode(guest),
      await getEditorCode(page),
      'accepting must leave both editors holding the same text'
    );

    await guest.evaluate(() => {
      const editor = window.__mechalabEditors['editor-main'];
      editor.setCursor(editor.get().length);
      editor.focus();
    });
    await guest.keyboard.type('# guest line');
    await page.waitForFunction(
      () => window.__mechalabEditors['editor-main'].get().includes('# guest line'),
      undefined,
      { timeout: 15000 }
    );

    await page.evaluate(() => {
      const editor = window.__mechalabEditors['editor-main'];
      editor.setCursor(editor.get().length);
      editor.focus();
    });
    await page.keyboard.type('# host line');
    await guest.waitForFunction(
      () => window.__mechalabEditors['editor-main'].get().includes('# host line'),
      undefined,
      { timeout: 15000 }
    );

    // Undo is the host's own: it takes back what the host typed and leaves the guest's line alone,
    // because a peer's edit never entered this history. A grouped type may undo in one press; the
    // loop is what makes the assertion about the rule rather than about CodeMirror's grouping.
    const undoKey = process.platform === 'darwin' ? 'Meta+z' : 'Control+z';
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const stillThere = await page.evaluate(() =>
        window.__mechalabEditors['editor-main'].get().includes('# host line')
      );
      if (!stillThere) break;
      await page.keyboard.press(undoKey);
      await page.waitForTimeout(150);
    }
    assert.ok(
      !(await getEditorCode(page)).includes('# host line'),
      'undo must take back what this workbench typed'
    );
    await guest.waitForFunction(
      () => !window.__mechalabEditors['editor-main'].get().includes('# host line'),
      undefined,
      { timeout: 15000 }
    );
    assert.match(
      await getEditorCode(page),
      /# guest line/,
      'the host’s undo must not reach across to the guest’s line'
    );
    assert.match(await getEditorCode(guest), /# guest line/, 'and the guest keeps their own line');

    await page.getByTestId('btn-coedit-stop').click();
    await page.getByTestId('coedit-notice').waitFor({ timeout: 10000 });
    await guest.waitForFunction(
      () => /stopped co-editing/i.test(document.querySelector('[data-testid="coedit-notice"]')?.textContent ?? ''),
      undefined,
      { timeout: 10000 }
    );
    const hostBefore = await getEditorCode(page);
    await guest.keyboard.type('!');
    await guest.waitForTimeout(900);
    assert.equal(
      await getEditorCode(page),
      hostBefore,
      'once co-editing has stopped, a keystroke stays on the screen it was typed on'
    );
    console.log('  ok two workbenches co-edit one document, and undo stays each person’s own');

    // 7g-i-e. A lesson switch is the end of the shared document, not an edit of it. The side that
    //        moved stops and says so; the side that stayed is told what happened rather than left
    //        holding a document nothing will move again. This is the effect path, not the Stop
    //        button: `useCoEdit` watches the lesson, and only a browser proves the sentence reaches
    //        the other screen.
    await page.getByTestId('btn-coedit-start').click();
    await guest.getByTestId('btn-coedit-accept').click();
    await guest.getByTestId('coedit-status').waitFor({ timeout: 15000 });
    await guest.getByTestId('lesson-item-P.3').click();
    await page.waitForFunction(
      () =>
        /moved to another lesson/i.test(
          document.querySelector('[data-testid="coedit-notice"]')?.textContent ?? ''
        ),
      undefined,
      { timeout: 15000 }
    );
    assert.equal(
      await guest.getByTestId('coedit-status').count(),
      0,
      'the side that moved must not still be showing a live session'
    );
    console.log('  ok a lesson switch ends the shared document and tells the other screen');

    // 7g-i-f. The diff panel is a view of the same buffer the channel carries. Opening it while a
    //        session is live must not turn a peer's text into a local edit to broadcast back: the
    //        typed line arrives once, not twice.
    await page.getByTestId('btn-coedit-start').click();
    await guest.getByTestId('btn-coedit-accept').click();
    await guest.getByTestId('coedit-status').waitFor({ timeout: 15000 });
    // Accepting closes the guest's sheet; the host's own is still open, and its scrim would swallow
    // the toolbar press. Close it, then reach for More.
    await page.getByTestId('btn-close-pair').click();
    await clickToolbar(page, 'btn-diff');
    await page.getByTestId('code-diff').waitFor({ timeout: 5000 });
    await guest.evaluate(() => {
      const editor = window.__mechalabEditors['editor-main'];
      editor.setCursor(editor.get().length);
      editor.focus();
    });
    await guest.keyboard.type('# diff once');
    await page.waitForFunction(
      () => window.__mechalabEditors['editor-main'].get().includes('# diff once'),
      undefined,
      { timeout: 15000 }
    );
    const echoed = await page.evaluate(() => {
      const text = window.__mechalabEditors['editor-main'].get();
      return (text.match(/# diff once/g) ?? []).length;
    });
    assert.equal(echoed, 1, 'a peer’s line must land once while the diff is open');
    // Close the panel behind the sheet, then reopen the sheet this row closed: the cleanup that
    // follows (Stop, then Leave) lives in the sheet, and More is behind its scrim.
    await clickToolbar(page, 'btn-diff');
    await clickToolbar(page, 'btn-pair-open');
    await page.getByTestId('btn-coedit-stop').click();
    console.log('  ok typing with the diff open lands once, and the panel does not echo it back');

    await page.getByTestId('btn-pair-leave').click();
    await page.waitForFunction(
      () =>
        /ended/i.test(document.querySelector('[data-testid="pair-status"]')?.textContent ?? ''),
      undefined,
      { timeout: 10000 }
    );
    await guestContext.close();
    await page.getByTestId('btn-close-pair').click();
    console.log('  ok a pair session connects through hand-carried codes and an attempt is offered, not applied');
    // Back to the lesson the steps below expect, on its starter.
    await page.getByTestId('lesson-item-P.6').click();
    await clickToolbar(page, 'btn-reset-starter');

    // 7g-ii. Watch mode: after a failed check, the *typing* is what runs the code. One run per pause,
    //        not per keystroke, and the loop ends when the learner turns it off or passes.
    await clickToolbar(page, 'btn-watch');
    assert.equal(
      await page.getByTestId('btn-watch').getAttribute('aria-pressed'),
      'true',
      'Watch must be a pressed toggle, not a one-shot button'
    );
    assert.match(
      (await page.getByTestId('btn-watch').textContent()) ?? '',
      /Watching/,
      'an on toggle must say so'
    );
    await setEditorCode(page, 'print("first watch")\n');
    await page.getByTestId('btn-run-verify').click();
    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid="pre-actual-stdout"]')?.textContent ?? '').includes(
          'first watch'
        ),
      null,
      { timeout: 60000 }
    );
    // That run cannot match this lesson's expected output, so it is a graded failure: exactly the
    // state watch mode arms on. Now edit, click nothing, and wait for the verdict to catch up.
    const watchStarted = Date.now();
    await setEditorCode(page, 'print("second watch")\n');
    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid="pre-actual-stdout"]')?.textContent ?? '').includes(
          'second watch'
        ),
      null,
      { timeout: 30000 }
    );
    const watchElapsed = Date.now() - watchStarted;
    assert.ok(
      watchElapsed >= 1000,
      `the re-run must wait for a pause in typing, not fire per keystroke; it took ${watchElapsed} ms`
    );
    console.log(`  ok watch mode re-ran the checks after a ${watchElapsed} ms pause in typing`);
    // 7g-iii. A failed run announces a reason, not an instruction to go and find a coloured line.
    //         This program prints, so the red check here is a behaviour one and the announcement
    //         says so; the wording of every branch (including the quoted output line) is pinned in
    //         `npm run test:announce`.
    const announcement = (await page.getByTestId('run-announcement').textContent()) ?? '';
    assert.match(announcement, /has not passed:/, 'a failed run must announce its verdict');
    assert.match(
      announcement,
      /a behaviour check failed|expected ".+", got "|off target/,
      `the announcement must carry the reason; got: ${announcement}`
    );
    assert.equal(
      /read the failing line above/i.test(announcement),
      false,
      'the announcement must not send a screen reader hunting for a colour'
    );
    // Off again: the rest of this suite clicks Run itself, and a watching editor would race it.
    await clickToolbar(page, 'btn-watch');
    assert.equal(
      await page.getByTestId('btn-watch').getAttribute('aria-pressed'),
      'false',
      'Watch must turn off again'
    );

    // 7h. The Scope draws what the run's own loop produced. `mechalab.scope` is the module the lesson
    //     prose names, so this is the learner's path: import it, stream a trace, press Run, look.
    await page.getByTestId('tab-btn-tab-pyodide').click();
    await setEditorCode(
      page,
      [
        'import math',
        'from mechalab import scope',
        '',
        'ts = [i / 100 for i in range(400)]',
        'ys = [1 - math.exp(-t) for t in ts]',
        'scope.stream("step response", ts, ys)',
        'print("traced", len(ts), "points")',
        '',
      ].join('\n')
    );
    await page.getByTestId('btn-run-verify').click();
    await page.getByTestId('scope-legend').waitFor({ timeout: 90000 });
    const legendText = (await page.getByTestId('scope-legend').textContent()) ?? '';
    assert(
      legendText.includes('step response') && legendText.includes('0.9815'),
      `the legend must name the trace and its last value; got: ${legendText}`
    );
    // A canvas that exists but was never painted is the bug this asserts against: the plot has to have
    // ink on it, not just a mounted element.
    const ink = await page.evaluate(() => {
      const canvas = document.querySelector('[data-testid="scope-canvas"]');
      if (!canvas) return { painted: 0, total: 0 };
      const context = canvas.getContext('2d');
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      let painted = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i] > 0) painted += 1;
      return { painted, total: data.length / 4 };
    });
    assert(
      ink.painted > ink.total * 0.002,
      `the trace must be drawn, not only mounted; ${ink.painted} of ${ink.total} pixels painted`
    );
    // The numbers exist as text too: a canvas is invisible to a screen reader.
    await page.getByTestId('btn-scope-table').click();
    await page.getByTestId('scope-table').waitFor({ timeout: 5000 });
    const tableRows = await page.getByTestId('scope-table').locator('tbody tr').count();
    assert(tableRows >= 5, `the table must sample the window, got ${tableRows} rows`);
    const lastTableRow =
      (await page.getByTestId('scope-table').locator('tbody tr').last().textContent()) ?? '';
    assert(
      lastTableRow.includes('0.9815'),
      `the table's last row must carry the settling value; got: ${lastTableRow}`
    );
    // ...and switching back repaints the canvas it unmounted.
    await page.getByTestId('btn-scope-table').click();
    await page.getByTestId('scope-canvas').waitFor({ timeout: 5000 });
    const repainted = await page.evaluate(() => {
      const canvas = document.querySelector('[data-testid="scope-canvas"]');
      const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      let painted = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i] > 0) painted += 1;
      return painted;
    });
    assert(repainted > 0, 'returning from the table must draw the trace again');

    // 7h-i. The Scope is readable, not only painted: a pointer over it names every trace at one t,
    //       the arrow keys move that cursor, and the zoom buttons narrow the time axis - about the
    //       middle of the view, and never past the data.
    // A pointer event only lands on a canvas that is actually on screen: `mouse.move` does not scroll
    // the way a locator action does, so bring the plot into view first.
    await page.getByTestId('scope-canvas').scrollIntoViewIfNeeded();
    const scopeBox = await page.getByTestId('scope-canvas').boundingBox();
    assert(scopeBox, 'the Scope canvas must have a box to point at');
    await page.mouse.move(
      scopeBox.x + scopeBox.width * 0.55,
      scopeBox.y + scopeBox.height * 0.5
    );
    const firstCursor = (await page.getByTestId('scope-cursor-t').innerText()).trim();
    assert(
      /^t = -?[\d.]/.test(firstCursor),
      `pointing at the plot must read a time, got: ${firstCursor}`
    );
    const firstReading = (await page.getByTestId('scope-cursor-value-0').innerText()).trim();
    assert(
      firstReading.includes('step response') && !firstReading.includes('—'),
      `the cursor must read this trace's value at that t, got: ${firstReading}`
    );
    await page.getByTestId('scope-canvas').focus();
    await page.keyboard.press('ArrowRight');
    const movedCursor = (await page.getByTestId('scope-cursor-t').innerText()).trim();
    assert.notEqual(
      movedCursor,
      firstCursor,
      'the arrow key must move the cursor, so the readout is not mouse-only'
    );
    const fullWindow = (await page.getByTestId('scope-window').innerText()).trim();
    await page.getByTestId('btn-scope-zoom-in').click();
    const zoomedWindow = (await page.getByTestId('scope-window').innerText()).trim();
    assert.notEqual(zoomedWindow, fullWindow, 'Zoom + must narrow the time axis');
    await page.getByTestId('btn-scope-zoom-reset').click();
    assert.equal(
      (await page.getByTestId('scope-window').innerText()).trim(),
      fullWindow,
      'Fit must return to the whole trace'
    );

    // 7h-ii. Pin this run, change one parameter, run again: both traces share the axes, and one
    //        cursor reads both values at the same t. That is the comparison the panel is for.
    await page.getByTestId('btn-scope-pin').click();
    assert(
      (await page.getByTestId('scope-pin-label').innerText()).includes('A pinned'),
      'pinning must say which run is on the axes'
    );
    await setEditorCode(
      page,
      [
        'import math',
        'from mechalab import scope',
        '',
        'ts = [i / 100 for i in range(400)]',
        'ys = [2 * (1 - math.exp(-t)) for t in ts]',
        'scope.stream("step response", ts, ys)',
        'print("traced", len(ts), "points")',
        '',
      ].join('\n')
    );
    await page.getByTestId('btn-run-verify').click();
    await page.waitForFunction(
      () => document.querySelector('[data-testid="scope-legend"]')?.textContent?.includes('(B)'),
      null,
      { timeout: 90000 }
    );
    const overlayLegend = (await page.getByTestId('scope-legend').innerText()).trim();
    assert(
      overlayLegend.includes('(A)') && overlayLegend.includes('(B)'),
      `the legend must name both runs once one is pinned; got: ${overlayLegend}`
    );
    await page.getByTestId('scope-canvas').scrollIntoViewIfNeeded();
    const overlayBox = await page.getByTestId('scope-canvas').boundingBox();
    // A pointer that is already where it was does not emit another move, and the second run cleared
    // the cursor - so this one lands somewhere else and reads the pair there.
    await page.mouse.move(
      overlayBox.x + overlayBox.width * 0.35,
      overlayBox.y + overlayBox.height * 0.5
    );
    const pairA = (await page.getByTestId('scope-cursor-value-0').innerText()).trim();
    const pairB = (await page.getByTestId('scope-cursor-value-1').innerText()).trim();
    assert(
      pairA.includes('(A)') && pairB.includes('(B)'),
      `the cursor must read both runs at one t; got A: ${pairA} / B: ${pairB}`
    );
    const numberIn = (text) => Number((text.match(/(-?[\d.]+(?:e[-+]?\d+)?)\s*$/) || [])[1]);
    const [valueA, valueB] = [numberIn(pairA), numberIn(pairB)];
    assert(
      Number.isFinite(valueA) && Number.isFinite(valueB) && valueB > valueA * 1.5,
      `the doubled run must read about twice the pinned one at the same t; got ${valueA} and ${valueB}`
    );
    await page.getByTestId('btn-scope-unpin').click();
    assert.equal(
      await page.getByTestId('scope-pin-label').count(),
      0,
      'clearing A must take the overlay label with it'
    );
    console.log(
      '  ok the Scope reads a cursor, zooms, and overlays a pinned run with the next one at one t'
    );
    console.log('  ok a run traces its own signal into the Scope, as a plot and as a table');

    // 8. Portfolio export contains the correct completion categories. The export lives in General
    // settings now, so it is opened from there the way a learner opens it.
    await page.getByTestId('btn-general-settings').click();
    await page.getByTestId('general-settings').waitFor({ state: 'visible', timeout: 20000 });
    await page.getByTestId('btn-export-portfolio').click();
    const portfolioPreview = await page.getByTestId('portfolio-markdown-preview').textContent();
    assert(
      portfolioPreview?.includes(
        `**Execution-Verified In-Browser Python Lessons (Executed & Passed in Pyodide WASM):** 1 / ${TOTAL}`
      ),
      `Portfolio export must report 1 / ${TOTAL} Execution-Verified lessons`
    );
    assert(
      portfolioPreview?.includes(
        `**Self-Marked Completed Python Lessons (Manual Checklist):** 1 / ${TOTAL}`
      ),
      `Portfolio export must report 1 / ${TOTAL} Self-Marked lessons`
    );
    assert(
      portfolioPreview?.includes('Lesson P.6') &&
        portfolioPreview?.includes('*(Executed & Passed in Pyodide WASM)*'),
      'Portfolio export must list Lesson P.6 under Execution-Verified Python Exercises'
    );
    assert(
      portfolioPreview?.includes('Lesson P.7') &&
        portfolioPreview?.includes('*(Self-Marked Complete)*'),
      'Portfolio export must list Lesson P.7 under Self-Marked Completed Python Lessons'
    );

    await page.getByLabel('Close export modal').click();

    // 8b. The paint reading. The byte budgets can say what a visit downloads; only the browser can say
    // what it waited for, so the log export carries this visit's four moments — first contentful paint,
    // largest contentful paint, the editor mounting where the placeholder stood, and the runner
    // committing (the Run button on screen). They are read from the download's own bytes rather than
    // from a hook in the app, so what is checked is what a learner would hand to a pilot.
    await page.evaluate(() => {
      window.__exportedBlobs = [];
      const original = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (blob) => {
        blob
          .text()
          .then((text) => window.__exportedBlobs.push(text))
          .catch(() => {});
        return original(blob);
      };
    });
    // Closing the export modal returns to General settings; if it ever does not, reopen the dialog
    // rather than clicking at a button that is not on screen.
    if (!(await page.getByTestId('general-settings').isVisible())) {
      await page.getByTestId('btn-general-settings').click();
      await page.getByTestId('general-settings').waitFor({ state: 'visible', timeout: 20000 });
    }
    await page.getByTestId('btn-export-learning-log').click();
    const paint = await page
      .waitForFunction(
        () => {
          const raw = (window.__exportedBlobs ?? [])[0];
          if (!raw) return false;
          try {
            return JSON.parse(raw).paint ?? false;
          } catch {
            return false;
          }
        },
        undefined,
        { timeout: 10000 }
      )
      .then((handle) => handle.jsonValue());
    const latest = paint.samples[0];
    assert(latest, `the export must carry the visit's paint sample; got ${JSON.stringify(paint)}`);
    for (const metric of ['fcp', 'editor', 'run']) {
      assert(
        Number.isFinite(latest[metric]) && latest[metric] > 0,
        `the ${metric} moment must be measured in milliseconds; got ${latest[metric]}`
      );
    }
    assert(
      latest.fcp <= latest.editor,
      `the first paint cannot come after the editor mounted (${latest.fcp} vs ${latest.editor})`
    );
    assert(
      latest.run <= latest.editor,
      `the runner commits before its editor chunk lands (${latest.run} vs ${latest.editor})`
    );
    assert(
      paint.summary.count >= 1 && paint.summary.median.fcp > 0,
      `the export must summarise the samples it carries; got ${JSON.stringify(paint.summary)}`
    );
    console.log(
      `  ok the export carries the paint reading (first paint ${latest.fcp} ms, editor ${latest.editor} ms, Run ${latest.run} ms)`
    );

    // The exports live in General settings now, and its backdrop covers the tab rail: close it the
    // way a learner does before the next press, or the rail is under a modal for the rest of the run.
    await page.getByTestId('btn-general-settings-close').click();
    await page.getByTestId('general-settings').waitFor({ state: 'hidden', timeout: 10000 });

    // 9. Verify School-Math Diagnostic & Tier 1 -> Tier 2 Exit Readiness Review interactive sub-tabs
    await page.getByTestId('tab-btn-tab-placement').click();
    await page.getByTestId('tab-math-diagnostic').click();
    await page.getByTestId('panel-school-math-diagnostic').waitFor({ timeout: 5000 });
    await page.getByTestId('tab-tier1-exit-review').click();
    await page.getByTestId('panel-tier1-exit-review').waitFor({ timeout: 5000 });

    // 9b. Beginner View opens the roadmap matrix on the Beginner column only, and the deeper
    // Tier 2/Tier 3 columns are opt-in. This is the first place a beginner would meet the matrix.
    await page.getByTestId('tab-btn-tab-arch').click();
    await page.getByTestId('btn-arch-matrix').click();
    const matrixBeginner = await page.getByTestId('arch-matrix').textContent();
    assert(
      matrixBeginner?.includes('Beginner path'),
      'Beginner View matrix must label its only column in plain English'
    );
    assert(
      !matrixBeginner?.includes('Open in Tier 2') && !matrixBeginner?.includes('Open in Tier 3'),
      'Beginner View matrix must start without Tier 2 or Tier 3 columns'
    );

    // 9c. The matrix is plannable: every row prices its own step in the same words the step
    // card uses, and the footer is those rows added up rather than a second hand-typed total.
    // The total sits on its own line and the arm/depth split under it; Step 10 is all arm work
    // and prints no depth clause, every other row prints one.
    const rowShape = /^(\d+(?:\.\d+)?)(?:–(\d+(?:\.\d+)?))? h$/;
    const layerShape = /^arm (\d+(?:\.\d+)?)(?:–(\d+(?:\.\d+)?))? h(?: · depth (\d+(?:\.\d+)?)(?:–(\d+(?:\.\d+)?))? h)?$/;
    const rowCosts = [];
    for (let number = 3; number <= 10; number += 1) {
      const text = (await page.getByTestId(`matrix-cost-${number}`).textContent())?.trim() ?? '';
      const hit = rowShape.exec(text);
      assert(hit, `matrix row ${number} must print its step's focused hours, got: ${text}`);
      rowCosts.push([Number(hit[1]), Number(hit[2] ?? hit[1])]);
      const layer =
        (await page.getByTestId(`matrix-layer-${number}`).textContent())?.trim() ?? '';
      const layerHit = layerShape.exec(layer);
      assert(
        layerHit,
        `matrix row ${number} must split its hours into the arm pass and the depth pass, got: ${layer}`
      );
      assert.equal(
        !!layerHit[3],
        number !== 10,
        `matrix row ${number} ${number === 10 ? 'has no depth layer and must not claim one' : 'must name its depth pass'}`
      );
    }
    const totalText = (await page.getByTestId('matrix-cost-total').textContent())?.trim() ?? '';
    const totalHit = /^(\d+(?:\.\d+)?)–(\d+(?:\.\d+)?) h · arm /.exec(totalText);
    assert(totalHit, `matrix footer must total its eight rows, got: ${totalText}`);
    const round2 = (value) => Math.round(value * 100) / 100;
    assert.equal(
      Number(totalHit[1]),
      round2(rowCosts.reduce((sum, row) => sum + row[0], 0)),
      `matrix footer low total must be the rows' low hours added up, got: ${totalText}`
    );
    assert.equal(
      Number(totalHit[2]),
      round2(rowCosts.reduce((sum, row) => sum + row[1], 0)),
      `matrix footer high total must be the rows' high hours added up, got: ${totalText}`
    );
    await page.getByTestId('btn-toggle-advanced-columns').click();
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="arch-matrix"]')?.textContent?.includes('Open in Tier 2') &&
        document.querySelector('[data-testid="arch-matrix"]')?.textContent?.includes('Open in Tier 3')
    );

    // 9d. Each column prices its own layer: Depth 1 is the arm pass, Depth 2 the step's Tier 2
    // modules, Depth 3 its Tier 3 ones. An empty cell is an em dash, not a free 0 h, and each
    // footer column is the cells above it added up - never a second typed number.
    const parseCell = (text, where) => {
      if (text === '—') return [0, 0];
      const hit = /^(\d+(?:\.\d+)?)(?:–(\d+(?:\.\d+)?))? h$/.exec(text);
      assert(hit, `${where} must print hours or an em dash, got: ${text}`);
      return [Number(hit[1]), Number(hit[2] ?? hit[1])];
    };
    for (const [column, suffix] of [
      [1, 'd1'],
      [2, 'd2'],
      [3, 'd3'],
    ]) {
      const cells = [];
      for (let number = 3; number <= 10; number += 1) {
        const text =
          (await page.getByTestId(`matrix-cost-${number}-${suffix}`).textContent())?.trim() ?? '';
        cells.push(parseCell(text, `matrix step ${number} Depth ${column}`));
      }
      const footerText =
        (await page.getByTestId(`matrix-cost-col-${column}`).textContent())?.trim() ?? '';
      const footer = parseCell(footerText, `matrix Depth ${column} footer`);
      assert.equal(
        footer[0],
        round2(cells.reduce((sum, cell) => sum + cell[0], 0)),
        `Depth ${column} footer low total must be its cells added up, got: ${footerText}`
      );
      assert.equal(
        footer[1],
        round2(cells.reduce((sum, cell) => sum + cell[1], 0)),
        `Depth ${column} footer high total must be its cells added up, got: ${footerText}`
      );
    }
    await page.getByTestId('btn-toggle-advanced-columns').click();
    await page.waitForFunction(
      () => !document.querySelector('[data-testid="arch-matrix"]')?.textContent?.includes('Open in Tier 2')
    );

    // 10. Formatting is graded separately from behaviour: a behaviourally correct run must not be blocked
    // by harmless whitespace, while a lesson whose Expected Output is a padded table still grades its
    // columns. What these scenarios need is the progress counters at zero, which used to mean a second
    // browser context - a second page, a second Pyodide download and a second runtime. Same page now:
    // clear the workbench's progress keys and reload, so the app re-mounts with no progress and the
    // runtime re-boots from the bundle already on disk.
    // Every key the workbench writes starts with `mechalab` (`mechalab_pyodide_verified_v1`,
    // `mechalab_completed_v1`, `mechalab.learningLog.v1`, ...), so this clears progress without
    // naming each one.
    await page.evaluate(() => {
      for (const key of Object.keys(window.localStorage)) {
        if (key.startsWith('mechalab')) window.localStorage.removeItem(key);
      }
    });
    // ...and the six stores that live in IndexedDB, or the reload would come back with this suite's
    // own log, drafts and notes still in place.
    await clearBulk(page);
    await page.reload({ waitUntil: 'domcontentloaded' });
    const formattingPage = page;
    await waitForEditor(formattingPage, undefined, 30000);
    await formattingPage.getByTestId('tab-btn-tab-pyodide').click();
    const formatTotal = await readTally(formattingPage);
    const formatVerified = (n) => `${n} / ${formatTotal} Verified`;

    // 10a. Lesson 03.1 declares exact formatting and still fails when its table columns lose their padding.
    await formattingPage.getByTestId('lesson-item-03.1').click();
    const exactModeNote = await formattingPage.getByTestId('note-output-match-mode').textContent();
    assert(
      exactModeNote?.includes('grades exact formatting'),
      `Lesson 03.1 must say it grades exact formatting, got: ${exactModeNote}`
    );
    await clickToolbar(formattingPage, 'btn-load-solution');
    const tableSolution = await getEditorCode(formattingPage);
    const unpadded = tableSolution.replace(/:(?:[<>^=])?\d+(\.\d+)?([fdegsx%])/g, ':$1$2');
    assert.notEqual(unpadded, tableSolution, 'the 03.1 solution must pad its table with field widths');
    await setEditorCode(formattingPage, unpadded);
    await formattingPage.getByTestId('btn-run-verify').click();
    await formattingPage.getByTestId('status-output-mismatch').waitFor({ timeout: 30000 });
    // The presentation check has its own card, and it names the output line that differs: a
    // formatting slip is mechanical, so the Expected Output panel is the fix and the nudge is the
    // only rung offered - the code block would hand over the answer to a padded table.
    const presentationCard = formattingPage.getByTestId('check-failure-presentation');
    await presentationCard.waitFor({ timeout: 5000 });
    const presentationText = await presentationCard.innerText();
    assert(
      presentationText.includes('Presentation check failed') && /line \d+/.test(presentationText),
      `the presentation card must name the check and the output line that differs; got: ${presentationText}`
    );
    assert(
      presentationText.includes('Hint 1') && !presentationText.includes('Hint 2'),
      `the card must name the nudge and never the formula block; got: ${presentationText}`
    );
    assert.equal(
      await formattingPage.getByTestId('check-failure-behaviour').count(),
      0,
      'a behavioural check that passed must not open a card'
    );
    await formattingPage.getByTestId('btn-check-hint-presentation').click();
    assert(
      await formattingPage.getByTestId('hint-for-check').isVisible(),
      'the rung the presentation check names must be marked as answering it'
    );
    assert(
      (await formattingPage.getByTestId('btn-reveal-hint').innerText()).trim(),
      'Run again to unlock Hint 2',
      'the formatting card must not unlock the code-block hint on the run that was already on screen'
    );
    assert(
      (await formattingPage.getByTestId('badge-behavior-check').textContent())?.includes('PASSED'),
      'Dropping field widths must not change the behavioural verdict'
    );
    assert(
      (await formattingPage.getByTestId('badge-output-check').textContent())?.includes('DIFFERS'),
      'Lesson 03.1 must still fail presentation when its table columns are unpadded'
    );
    assert.equal(
      (await formattingPage.getByTestId('runner-verified-count').textContent())?.trim(),
      formatVerified(0),
      'A formatting-only difference must never award lesson verification'
    );
    await clickToolbar(formattingPage, 'btn-load-solution');
    await formattingPage.getByTestId('btn-run-verify').click();
    await formattingPage.getByTestId('status-assert-passed').waitFor({ timeout: 30000 });
    assert.equal(
      (await formattingPage.getByTestId('runner-verified-count').textContent())?.trim(),
      formatVerified(1),
      'The unmodified 03.1 solution must still verify'
    );

    // 10b. Lesson P.6 keeps the numbers but changes every harmless whitespace, and must still verify.
    await formattingPage.getByTestId('lesson-item-P.6').click();
    const plainModeNote = await formattingPage.getByTestId('note-output-match-mode').textContent();
    assert(
      plainModeNote?.includes('Formatting is ignored'),
      `Lesson P.6 must say that whitespace is ignored, got: ${plainModeNote}`
    );
    await clickToolbar(formattingPage, 'btn-load-solution');
    const plainSolution = await getEditorCode(formattingPage);
    const rewrapped = [
      'import contextlib, io',
      '_buffer = io.StringIO()',
      'with contextlib.redirect_stdout(_buffer):',
      ...plainSolution.split('\n').map((line) => (line ? `    ${line}` : line)),
      "print('')",
      'for _line in _buffer.getvalue().splitlines():',
      '    print("   " + _line.replace(" | ", "   |   "))',
      "print('')",
    ].join('\n');
    await setEditorCode(formattingPage, rewrapped);
    await formattingPage.getByTestId('btn-run-verify').click();
    await formattingPage.getByTestId('status-assert-passed').waitFor({ timeout: 30000 });
    assert(
      (await formattingPage.getByTestId('badge-behavior-check').textContent())?.includes('PASSED'),
      'A re-indented, re-spaced solution must still pass the behavioural tests'
    );
    assert(
      (await formattingPage.getByTestId('badge-output-check').textContent())?.includes('MATCHED'),
      'A whitespace-only difference must not fail a lesson that does not grade formatting'
    );
    // The note belongs to the Expected Output pane, which is a tab now: open it, read the note, and
    // return to the code so the next scenario's edit lands in a visible editor.
    await formattingPage.getByTestId('editor-tab-expected').click();
    await formattingPage.getByTestId('note-formatting-normalized').waitFor({ timeout: 5000 });
    await formattingPage.getByTestId('editor-tab-main').click();
    assert.equal(
      (await formattingPage.getByTestId('runner-verified-count').textContent())?.trim(),
      formatVerified(2),
      'A behaviourally correct run with different whitespace must award lesson verification'
    );
    console.log(
      '  ok formatting is graded separately from behaviour: 03.1 keeps its padded table, P.6 accepts re-spaced output'
    );

    // 11. The shared plant is importable inside Pyodide. An exercise may `import mechalab_plant`
    // and get the arm the Tier 1 capstone builds - the same numbers CI tests on the host, which is
    // the whole point of one plant every exercise shares.
    const plantProbe = `import mechalab_plant as plant

print(plant.plant_summary())
print("gravity holding torque at q1=q2=0: %.4f, %.4f N*m" % plant.gravity_torque(0.0, 0.0))
run = plant.simulate_arm(steps=1000)
print("tip err max=%.2f mm rms=%.2f mm" % (run["max_dyn_err_mm"], run["rms_dyn_err_mm"]))
print("uart dropped @115.2k=%d, @500k=%d" % (plant.simulate_uart_tx(1000, 20, 0.001, 115200), plant.simulate_uart_tx(1000, 20, 0.001, 500000)))
`;
    await setEditorCode(formattingPage, plantProbe);
    await formattingPage.getByTestId('btn-run-verify').click();
    await formattingPage.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="pre-actual-stdout"]')
          ?.textContent?.includes('encoder=4096 cpr'),
      { timeout: 30000 }
    );
    const plantStdout = (await formattingPage.getByTestId('pre-actual-stdout').textContent()) || '';
    assert(
      plantStdout.includes('2-DOF planar arm: L1=0.10 m, L2=0.10 m'),
      `the shared plant must be importable in the browser, got: ${plantStdout}`
    );
    assert(
      plantStdout.includes('I=(0.0080, 0.0030) kg*m^2') &&
        plantStdout.includes('tau_limit=2.5 N*m'),
      `the in-browser plant must carry the capstone's joint values, got: ${plantStdout}`
    );
    assert(
      plantStdout.includes('gravity holding torque at q1=q2=0: 0.3188, 0.0736 N*m'),
      `the in-browser plant must reproduce the capstone's gravity torques, got: ${plantStdout}`
    );
    assert(
      plantStdout.includes('tip err max=2.40 mm rms=0.91 mm'),
      `the in-browser plant must reproduce the capstone's tracking error, got: ${plantStdout}`
    );
    assert(
      plantStdout.includes('uart dropped @115.2k=412, @500k=0'),
      `the in-browser plant must reproduce the capstone's UART budget, got: ${plantStdout}`
    );
    assert.equal(
      (await formattingPage.getByTestId('runner-verified-count').textContent())?.trim(),
      formatVerified(2),
      'Using the shared plant must not award lesson verification on its own'
    );
    console.log(
      '  ok the shared plant imports inside Pyodide and reproduces the capstone numbers in the browser'
    );

    // 12. The landing Start here block closes to one line once Lesson 1 is verified. Everything
    //     above saw the full first-timer block; a returning learner should get the compact line
    //     without losing the lesson link.
    await formattingPage.getByTestId('lesson-item-P.1').click();
    await clickToolbar(formattingPage, 'btn-load-solution');
    await formattingPage.getByTestId('btn-run-verify').click();
    await formattingPage.getByTestId('status-assert-passed').waitFor({ timeout: 30000 });
    const collapsedStartHere = formattingPage.getByTestId('start-here');
    await collapsedStartHere.waitFor({ timeout: 5000 });
    assert.equal(
      await collapsedStartHere.getAttribute('data-collapsed'),
      'true',
      'verifying Lesson 1 must collapse the Start here block to one line'
    );
    const collapsedText = await collapsedStartHere.innerText();
    assert(
      collapsedText.includes('Lesson 1 verified') &&
        !collapsedText.includes(START_HERE.definition),
      `the collapsed block must say Lesson 1 is verified and drop the first-timer copy; got: ${collapsedText}`
    );
    assert(
      (await formattingPage.getByTestId('start-here-lesson-link').getAttribute('href'))?.endsWith(
        '/track-p/P.1-variables-and-data-types.md'
      ),
      'the collapsed block must keep the Lesson 1 link'
    );
    console.log('  ok the Start here block collapses to one line after Lesson 1 is verified');

    // 12b. The collapsed line can be dismissed for good, and the roadmap tab restores it. The
    //      roadmap's own first step card follows that pass's milestone, not Lesson 1: verifying
    //      P.1 leaves the card whole, checking Tier 1's first milestone closes it, and Tier 2 stays
    //      open until its own first step is done.
    await formattingPage.getByTestId('btn-dismiss-start-here').click();
    await formattingPage.getByTestId('start-here').waitFor({ state: 'detached', timeout: 5000 });
    await formattingPage.getByTestId('tab-btn-tab-arch').click();
    const restoreStartHere = formattingPage.getByTestId('btn-restore-start-here');
    await restoreStartHere.waitFor({ timeout: 5000 });
    assert(
      (await restoreStartHere.innerText()).includes('Show the Start here block'),
      'the roadmap must name the control that brings the block back'
    );
    await formattingPage.getByTestId('step-card-t1_tr00').waitFor({ timeout: 5000 });
    assert.equal(
      await formattingPage.getByTestId('step-card-t1_tr00').getAttribute('data-collapsed'),
      null,
      'verifying Lesson 1 alone must leave the roadmap first step card whole'
    );
    await formattingPage.getByTestId('btn-milestone-t1_tr00').click();
    await formattingPage.getByTestId('btn-step-expand').waitFor({ timeout: 5000 });
    assert.equal(
      await formattingPage.getByTestId('step-card-t1_tr00').getAttribute('data-collapsed'),
      'true',
      "checking a pass's own first milestone must collapse its first step card"
    );
    assert(
      (await formattingPage.getByTestId('pass-first-step-complete-tier1').count()) === 1 &&
        (await formattingPage.getByTestId('pass-first-step-complete-tier2').count()) === 0,
      "the pass selector must mark Tier 1's completed Step 1 and leave Tier 2 unmarked"
    );
    await formattingPage.getByTestId('btn-step-expand').click();
    await formattingPage.getByTestId('btn-step-collapse').waitFor({ timeout: 5000 });
    await formattingPage.getByTestId('btn-step-collapse').click();
    await formattingPage.getByTestId('btn-step-expand').waitFor({ timeout: 5000 });
    await formattingPage.getByTestId('btn-pass-card-tier2').click();
    await formattingPage.getByTestId('step-card-t2_tr00').waitFor({ timeout: 5000 });
    assert.equal(
      await formattingPage.getByTestId('step-card-t2_tr00').getAttribute('data-collapsed'),
      null,
      "Tier 1's completed first step must not collapse Tier 2's first step"
    );
    assert.equal(
      await formattingPage.getByTestId('pass-first-step-complete-tier2').count(),
      0,
      "selecting Tier 2 must not mark its first step complete"
    );
    await formattingPage.getByTestId('btn-pass-card-tier1').click();
    await formattingPage.getByTestId('btn-step-expand').waitFor({ timeout: 5000 });

    // The dismissal is remembered across a reload, and the restore control survives it too.
    await formattingPage.reload({ waitUntil: 'domcontentloaded' });
    // A count-is-zero assertion passes on an unmounted page, so mount the app before reading it.
    await waitForEditor(formattingPage, undefined, 30000);
    assert(
      (await formattingPage.getByTestId('start-here').count()) === 0,
      'a dismissed Start here line must stay dismissed after a reload'
    );
    await formattingPage.getByTestId('tab-btn-tab-arch').click();
    assert.equal(
      await formattingPage.getByTestId('step-card-t1_tr00').getAttribute('data-collapsed'),
      'true',
      'a checked first milestone must keep its card collapsed after a reload'
    );
    assert.equal(
      await formattingPage.getByTestId('pass-first-step-complete-tier1').count(),
      1,
      "a completed first step must keep its pass-card check after a reload"
    );
    await formattingPage.getByTestId('btn-restore-start-here').click();
    await formattingPage.getByTestId('start-here').waitFor({ timeout: 5000 });
    assert(
      (await formattingPage.getByTestId('start-here').getAttribute('data-collapsed')) === 'true',
      'restoring from the roadmap must bring the line back on the landing screen, still collapsed'
    );
    console.log('  ok the collapsed Start here line can be dismissed and restored from the roadmap');

    // 13. The capstone's pass condition is its four-fault bench. A repair that is 10% short keeps its
    //     real metric on the card (1.20 mm, still broken) and the lesson stays unverified, even though
    //     the program runs cleanly and prints a repair line; the intended repairs verify it. The bench
    //     calls the learner's own functions, so the edit is one line inside `repair_encoder_offset`
    //     rather than a removed assertion.
    await formattingPage.getByTestId('tab-btn-tab-pyodide').click();
    await formattingPage.getByTestId('lesson-item-08.1').scrollIntoViewIfNeeded();
    await formattingPage.getByTestId('lesson-item-08.1').click();
    await clickToolbar(formattingPage, 'btn-load-solution');
    const benchSolution = await getEditorCode(formattingPage);
    const shortRepair = benchSolution.replace(
      'def repair_encoder_offset(q_measured, offset_rad):\n    return q_measured - offset_rad',
      'def repair_encoder_offset(q_measured, offset_rad):\n    return q_measured - 0.9 * offset_rad'
    );
    assert.notEqual(
      shortRepair,
      benchSolution,
      'the 08.1 solution must contain the one-line offset repair this scenario shortens'
    );
    const countBeforeBench = (await formattingPage.getByTestId('runner-verified-count').textContent())?.trim();
    const benchVerifiedBefore = Number((countBeforeBench || '').match(/^(\d+)/)?.[1]);
    assert.ok(Number.isInteger(benchVerifiedBefore), `the tally must start with a count, got: ${countBeforeBench}`);

    await setEditorCode(formattingPage, shortRepair);
    await formattingPage.getByTestId('btn-run-verify').click();
    await formattingPage.getByTestId('status-harness-failed').waitFor({ timeout: 45000 });

    assert.equal(
      (await formattingPage.getByTestId('fault-metric-zero-offset').textContent())?.trim(),
      '1.20 mm',
      'a 10%-short offset repair must keep its real 1.20 mm tip error on the card'
    );
    assert(
      (await formattingPage.getByTestId('fault-card-zero-offset').innerText()).includes('STILL BROKEN'),
      'a repair above the 1 mm target must read STILL BROKEN, not REPAIRED'
    );
    assert.equal(
      (await formattingPage.getByTestId('fault-bench-count').textContent())?.trim(),
      '3 / 4 repaired',
      'the bench header must count three at-target repairs'
    );
    const benchError = await formattingPage.getByTestId('pre-harness-error').innerText();
    assert(
      benchError.includes('encoder zero offset') && benchError.includes('1.20 mm'),
      `the bench failure must name the unit and its metric; got: ${benchError}`
    );
    assert.equal(
      (await formattingPage.getByTestId('status-assert-passed').count()),
      0,
      'a run whose bench misses a target must not report a pass'
    );
    assert.equal(
      (await formattingPage.getByTestId('runner-verified-count').textContent())?.trim(),
      countBeforeBench,
      'a repair that fails its graded metric must not verify Lesson 08.1'
    );
    const benchLog = await waitForBulk(
      formattingPage,
      LOG_KEY,
      (events) =>
        Array.isArray(events) && events.some((e) => e.kind === 'run' && e.lesson === '08.1')
    );
    const benchRun = benchLog.filter((e) => e.kind === 'run' && e.lesson === '08.1').pop();
    assert.equal(benchRun?.outcome, 'harness_failed', 'the learning log must record the harness failure');
    assert(
      benchRun?.fail?.includes('1.20 mm'),
      `the logged failure must carry the real metric; got: ${benchRun?.fail}`
    );
    console.log('  ok a 10%-short 08.1 repair keeps 1.20 mm and leaves the lesson unverified');

    await clickToolbar(formattingPage, 'btn-load-solution');
    await formattingPage.getByTestId('btn-run-verify').click();
    await formattingPage.getByTestId('status-assert-passed').waitFor({ timeout: 45000 });
    assert.equal(
      (await formattingPage.getByTestId('fault-bench-count').textContent())?.trim(),
      '4 / 4 repaired',
      'the intended repairs must put all four cards at target'
    );
    assert.equal(
      (await formattingPage.getByTestId('runner-verified-count').textContent())?.trim(),
      `${benchVerifiedBefore + 1} / ${(countBeforeBench || '').match(/\/\s*(\d+)/)?.[1]} Verified`,
      'the same solution with all four repairs at target must verify the capstone'
    );
    console.log('  ok the intended 08.1 repairs put all four cards at target and verify the lesson');

    // 14. The Tier 3 capstone's pass condition is its budget bench. A zero-order hold charged a full
    //     tick instead of half keeps its real 42.7 deg margin on the row and leaves the lesson
    //     unverified; the intended functions put all four budgets at target and verify it. The bench
    //     calls the learner's own functions on inputs the module never prints.
    await formattingPage.getByTestId('lesson-item-EX.08-capstones.T3.07a').scrollIntoViewIfNeeded();
    await formattingPage.getByTestId('lesson-item-EX.08-capstones.T3.07a').click();
    await formattingPage.getByTestId('lesson-harness').waitFor({ timeout: 10000 });
    await clickToolbar(formattingPage, 'btn-load-solution');
    const budgetSolution = await getEditorCode(formattingPage);
    const doubleZoh = budgetSolution.replace(
      'return 0.5 * ts_us',
      'return ts_us  # deliberately double the hold'
    );
    assert.notEqual(
      doubleZoh,
      budgetSolution,
      'the Tier 3 solution must contain the half-tick zero-order hold this scenario doubles'
    );
    const countBeforeBudget = (await formattingPage.getByTestId('runner-verified-count').textContent())?.trim();
    const budgetVerifiedBefore = Number((countBeforeBudget || '').match(/^(\d+)/)?.[1]);
    assert.ok(Number.isInteger(budgetVerifiedBefore), `the tally must start with a count, got: ${countBeforeBudget}`);

    await setEditorCode(formattingPage, doubleZoh);
    await formattingPage.getByTestId('btn-run-verify').click();
    await formattingPage.getByTestId('status-harness-failed').waitFor({ timeout: 45000 });
    assert.equal(
      (await formattingPage.getByTestId('harness-metric-margin').textContent())?.trim(),
      '42.7 deg',
      'a full-tick hold must keep the 42.7 deg margin it really leaves, not the 47.8 deg one'
    );
    assert.equal(
      (await formattingPage.getByTestId('harness-count').textContent())?.trim(),
      '3 / 4 at target',
      'the bench must count the three budgets that still pass'
    );
    assert(
      (await formattingPage.getByTestId('harness-row-margin').innerText()).includes('OFF TARGET'),
      'the eroded margin row must read OFF TARGET'
    );
    assert.equal(
      (await formattingPage.getByTestId('status-assert-passed').count()),
      0,
      'a capstone run with an off-target metric must not report a pass'
    );
    assert.equal(
      (await formattingPage.getByTestId('runner-verified-count').textContent())?.trim(),
      countBeforeBudget,
      'a zero-order hold charged double a tick must not verify the Tier 3 capstone'
    );
    const budgetLog = await waitForBulk(
      formattingPage,
      LOG_KEY,
      (events) =>
        Array.isArray(events) &&
        events.some((e) => e.kind === 'run' && e.lesson === 'EX.08-capstones.T3.07a')
    );
    const budgetRun = budgetLog
      .filter((e) => e.kind === 'run' && e.lesson === 'EX.08-capstones.T3.07a')
      .pop();
    assert.equal(budgetRun?.outcome, 'harness_failed', 'the log must record the budget failure');
    assert(
      budgetRun?.fail?.includes('net phase margin: 42.7 deg'),
      `the logged failure must name the real margin; got: ${budgetRun?.fail}`
    );
    console.log('  ok a doubled zero-order hold keeps 42.7 deg and leaves the Tier 3 capstone unverified');

    await clickToolbar(formattingPage, 'btn-load-solution');
    await formattingPage.getByTestId('btn-run-verify').click();
    await formattingPage.getByTestId('status-assert-passed').waitFor({ timeout: 45000 });
    assert.equal(
      (await formattingPage.getByTestId('harness-count').textContent())?.trim(),
      '4 / 4 at target',
      'the intended budget functions must put all four rows at target'
    );
    assert.equal(
      (await formattingPage.getByTestId('runner-verified-count').textContent())?.trim(),
      `${budgetVerifiedBefore + 1} / ${(countBeforeBudget || '').match(/\/\s*(\d+)/)?.[1]} Verified`,
      'the same functions with every budget at target must verify the Tier 3 capstone'
    );
    console.log('  ok the intended budget functions put all four rows at target and verify the capstone');

    // 15. The Board card is the course's C bridge. Five Stage-0 lessons are Arduino sketches, and a
    //     tab that runs CPython cannot compile them, so the card does what is provable: it shows the
    //     lesson's own Full Solution (generated from the page, so it cannot be an older copy), hands
    //     the learner to a simulator in another tab, and grades the half the page owns - the serial,
    //     against the exact text CI proves by compiling that same sketch. A wrong prediction must be
    //     refused with the line named, the verified serial must pass, and Copy must put the sketch on
    //     the clipboard, because that copy *is* the bridge to the other tab.
    await page.getByTestId('tab-btn-tab-arch').click();
    const board = page.getByTestId('board-bridge');
    await board.waitFor({ timeout: 15000 });
    const boardLessons = await page.getByTestId('board-select').locator('option').count();
    assert.equal(
      boardLessons,
      5,
      `every Stage-0 Arduino lesson must be reachable from the card, got ${boardLessons} option(s)`
    );
    const shownSketch = await board.locator('pre').first().innerText();
    assert(
      shownSketch.includes('void setup()'),
      `the card must show a real sketch, not a summary; got: ${shownSketch.slice(0, 80)}`
    );
    // A frame would be the seamless-looking choice and the wrong one: this document is served with
    // COEP require-corp, so a cross-origin iframe of a site that sends no CORP header renders as an
    // empty box. The hand-off is a link that opens another tab.
    assert.equal(
      await page.getByTestId('board-wokwi').getAttribute('target'),
      '_blank',
      'the simulator link must open in its own tab, so the workbench keeps the learner’s place'
    );
    assert(
      ((await page.getByTestId('board-wokwi').getAttribute('href')) ?? '').startsWith('https://wokwi.com/'),
      'the primary hand-off must be the Wokwi simulator'
    );
    await page.getByTestId('board-predict').fill('Released | pin_reading=HIGH(1) -> led_out=HIGH(1)');
    await page.getByTestId('board-check').click();
    const wrongVerdict = (await page.getByTestId('board-verdict').innerText()).trim();
    assert(
      /line \d+ differs/.test(wrongVerdict),
      `a wrong prediction must name the line that differs, got: ${wrongVerdict}`
    );
    await page.getByTestId('board-expected').waitFor({ timeout: 5000 });
    const verifiedSerial = (await page.getByTestId('board-expected').innerText()).trim();
    await page.getByTestId('board-predict').fill(verifiedSerial);
    await page.getByTestId('board-check').click();
    const rightVerdict = (await page.getByTestId('board-verdict').innerText()).trim();
    assert(
      rightVerdict.startsWith('Matches the verified serial'),
      `typing the verified serial back must pass, got: ${rightVerdict}`
    );
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
      origin: new URL(baseUrl).origin,
    });
    await page.getByTestId('board-copy').click();
    const copiedSketch = await page.evaluate(() => navigator.clipboard.readText());
    assert(
      copiedSketch.includes('void setup()') && copiedSketch.length > 100,
      `Copy must put the whole sketch on the clipboard; got ${copiedSketch.length} char(s)`
    );
    console.log('  ok the Board card shows the lesson sketch, grades a prediction and copies it');

    // 15b. And the card folds. It is the tallest thing above the ten steps - a sketch and a
    //      prediction box side by side - and a learner who has already used it wants the map back.
    //      Folded it keeps its heading and names the lesson it holds, so the card is still findable;
    //      the sketch and the picker are behind one press. Same store as the trail and the offer.
    assert.equal(await board.getAttribute('data-collapsed'), 'false', 'the Board card must open expanded');
    await page.getByTestId('btn-board-toggle').click();
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="board-bridge"]')?.getAttribute('data-collapsed') ===
        'true',
      undefined,
      { timeout: 5000 }
    );
    assert.equal(
      await page.getByTestId('board-select').count(),
      0,
      'a folded Board card still showed the lesson picker'
    );
    assert.equal(
      await board.locator('pre').count(),
      0,
      'a folded Board card still showed a sketch'
    );
    const boardSummary = ((await page.getByTestId('board-summary').textContent()) ?? '').trim();
    assert.ok(
      boardSummary.length > 0,
      'a folded Board card must still say which lesson it holds; the summary was empty'
    );
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('tab-btn-tab-arch').click();
    await page.getByTestId('board-bridge').waitFor({ timeout: 15000 });
    assert.equal(
      await page.getByTestId('board-bridge').getAttribute('data-collapsed'),
      'true',
      'the Board card’s fold must be remembered across a reload'
    );
    await page.getByTestId('btn-board-toggle').click();
    await page.getByTestId('board-select').waitFor({ timeout: 5000 });
    console.log(`  ok the Board card folds to "${boardSummary}" and stays folded`);
    // Back to the lessons, where the next step left this page: a suite that ends on another tab
    // would make every later step fail on a locator that is simply not on screen.
    await page.getByTestId('tab-btn-tab-pyodide').click();
    await page.getByTestId('lesson-item-EX.05-control.T2.05a').waitFor({ timeout: 15000 });

    // 16. The Board tab runs the compiled sketch. This is the only surface in the app that executes
    //     machine code: the lesson's `.hex` is fetched, run in `avr8js`, and its USART becomes the
    //     monitor. The serial it prints must be the lesson's, the clock must count real cycles, and a
    //     guess typed into the box must be graded against what the emulator *printed* — the page's
    //     text is the stop condition, not the answer key.
    // Beginner View shows the six tabs a newcomer needs; Board is a lab, so open Advanced first.
    const boardAdvance = page.getByTestId('btn-mode-advanced');
    if (await boardAdvance.count()) await boardAdvance.click();
    await page.getByTestId('tab-btn-tab-board').click();
    await page.getByTestId('tab-board').waitFor({ timeout: 15000 });
    const serialMonitor = page.getByTestId('board-tab-serial');
    await page.getByTestId('board-tab-run').click();
    // Wait for the run's own verdict, not for a substring: the monitor fills line by line, so a
    // reader that stops at the first `pin_reading` reads half a serial and calls it the answer.
    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid="board-tab-status"]')?.textContent ?? '').trim() ===
        'printed the whole serial',
      undefined,
      { timeout: 60000 }
    );
    const printedSerial = (await serialMonitor.innerText()).trim();
    assert(
      /Released \| pin_reading=HIGH\(1\) -> led_out=LOW\(0\)/.test(printedSerial) &&
        /Pressed\s+\| pin_reading=LOW\(0\) -> led_out=HIGH\(1\)/.test(printedSerial),
      `the emulator must print the lesson's serial, got: ${printedSerial}`
    );
    const boardStatus = (await page.getByTestId('board-tab-status').innerText()).trim();
    assert.equal(
      boardStatus,
      'printed the whole serial',
      `a completed run must say so in words a learner can read, got: ${boardStatus}`
    );
    const boardClock = (await page.getByTestId('board-tab-clock').innerText()).trim();
    assert(
      /^[\d,]+ cycles/.test(boardClock) && !boardClock.startsWith('0 '),
      `the clock must count the cycles the emulator ran, got: ${boardClock}`
    );
    // The guess is graded against the printed serial: type what it printed, reset, run again.
    await page.getByTestId('board-tab-guess').fill(printedSerial);
    await page.getByTestId('board-tab-reset').click();
    assert.equal(
      (await serialMonitor.innerText()).trim(),
      '',
      'Reset must clear the monitor, so a second run cannot read the first run’s output as its own'
    );
    await page.getByTestId('board-tab-run').click();
    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid="board-tab-status"]')?.textContent ?? '').trim() ===
        'printed the whole serial',
      undefined,
      { timeout: 60000 }
    );
    await page.getByTestId('board-tab-verdict').waitFor({ timeout: 60000 });
    const boardVerdict = (await page.getByTestId('board-tab-verdict').innerText()).trim();
    assert(
      /Matches the verified serial/.test(boardVerdict),
      `a guess equal to the printed serial must pass, got: ${boardVerdict}`
    );
    console.log('  ok the Board tab runs the compiled sketch, prints its serial and grades a guess');
    await page.getByTestId('tab-btn-tab-pyodide').click();
    await page.getByTestId('lesson-item-EX.05-control.T2.05a').waitFor({ timeout: 15000 });

    // 12. The editor is CodeMirror, and a lesson is a small project: Python is highlighted, a
    //     lesson that imports the shared plant gets a locked tab holding that same source, and a
    //     `# @slider` comment becomes a control that rewrites the literal and re-runs.
    await formattingPage.getByTestId('lesson-item-EX.05-control.T2.05a').scrollIntoViewIfNeeded();
    await formattingPage.getByTestId('lesson-item-EX.05-control.T2.05a').click();
    await waitForEditor(formattingPage);
    await formattingPage.getByTestId('editor-tab-mechalab_plant.py').waitFor({ timeout: 10000 });
    await formattingPage.getByTestId('editor-tab-mechalab_plant.py').click();
    await formattingPage.waitForSelector('[data-editor="editor-helper"] .cm-content', { timeout: 10000 });
    assert.equal(
      await formattingPage.locator('[data-editor="editor-helper"] .cm-content').getAttribute('contenteditable'),
      'false',
      'the shared plant must be read-only in the editor: it is the module the checks import'
    );
    assert(
      (await getEditorCode(formattingPage, 'editor-helper')).includes('def simulate_arm'),
      'the locked tab must show the plant the worker imports, not a stub'
    );
    await formattingPage.getByTestId('editor-tab-main').click();
    await waitForEditor(formattingPage);

    // The control lesson opens with its three gains already tunable, not as a plain starter.
    await formattingPage.getByTestId('lesson-item-05.1').scrollIntoViewIfNeeded();
    await formattingPage.getByTestId('lesson-item-05.1').click();
    await formattingPage.getByTestId('slider-KP').waitFor({ timeout: 10000 });
    assert.equal(
      await formattingPage.locator('[data-editor="editor-main"] input[type="range"]').count(),
      3,
      '05.1 must open with Kp, Ki and Kd wired as sliders'
    );

    await formattingPage.getByTestId('lesson-item-P.1').scrollIntoViewIfNeeded();
    await formattingPage.getByTestId('lesson-item-P.1').click();
    await setEditorCode(
      formattingPage,
      'Kp = 4.0  # @slider 0 20 0.1\nprint(f"Kp={Kp:.1f}")\n'
    );
    await formattingPage.getByTestId('slider-Kp').waitFor({ timeout: 10000 });
    const tokenSpans = await formattingPage.locator('[data-editor="editor-main"] .cm-content span').count();
    assert(tokenSpans >= 3, `Python must be highlighted, not plain text; found ${tokenSpans} token spans`);
    await formattingPage.evaluate(() => {
      const slider = document.querySelector('[data-testid="slider-Kp"]');
      slider.value = '8';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await formattingPage.waitForFunction(
      () => (window.__mechalabEditors?.['editor-main']?.get() ?? '').includes('Kp = 8.0'),
      undefined,
      { timeout: 5000 }
    );
    await formattingPage.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="pre-actual-stdout"]')
          ?.textContent?.includes('Kp=8.0'),
      undefined,
      { timeout: 30000 }
    );
    console.log('  ok the editor highlights Python, locks a read-only helper, and a slider drag rewrites and re-runs');
    console.log('  ok 05.1 opens with Kp, Ki and Kd already tunable');

    // ⌘K: one dialog over the whole course, driven the way a keyboard user drives it.
    await formattingPage.keyboard.press('Control+k');
    await formattingPage.getByTestId('command-palette').waitFor({ timeout: 10000 });
    assert.equal(
      await formattingPage.getByTestId('command-palette').getAttribute('role'),
      'dialog',
      'the palette must be a real dialog so a screen reader announces it as one'
    );
    assert.equal(
      await formattingPage.getByTestId('input-palette-search').evaluate((el) => el === document.activeElement),
      true,
      'opening the palette must put the caret in its search field: a palette you have to click into is a menu'
    );
    const listed = (await formattingPage.getByTestId('palette-match-count').innerText()).match(/(\d+) of (\d+)/);
    assert(listed && Number(listed[2]) > 90, `the empty palette must list the whole catalogue, not a subset; read: ${listed?.[0]}`);
    // The lens: one press keeps one kind of row, the footer counts what is left, and the other kinds
    // are gone rather than merely hidden behind the scroll. All puts the catalogue back.
    const commandRows = await formattingPage.locator('[data-testid^="palette-item-action-"]').count();
    await formattingPage.getByTestId('input-palette-search').fill('');
    await formattingPage.getByTestId('palette-filter-action').click();
    assert.equal(
      await formattingPage.getByTestId('command-palette').getByRole('option').count(),
      commandRows,
      'the Commands chip must leave exactly the commands, not the whole catalogue'
    );
    assert.equal(
      await formattingPage.locator('[data-testid^="palette-item-lesson-"]').count(),
      0,
      'a chip must hide the other kinds rather than dim them'
    );
    assert.match(
      await formattingPage.getByTestId('palette-match-count').innerText(),
      new RegExp(`^${commandRows} of \\d+$`),
      'the footer must count the filtered list, not the catalogue it came from'
    );
    await formattingPage.getByTestId('palette-filter-all').click();
    await formattingPage.waitForFunction(
      (count) => document.querySelectorAll('[data-testid^="palette-item-"]').length > count,
      commandRows,
      { timeout: 5000 }
    );

    await formattingPage.getByTestId('input-palette-search').fill('P.1');
    await formattingPage.getByTestId('palette-item-lesson-P.1').waitFor({ timeout: 5000 });
    assert.equal(
      await formattingPage.getByTestId('palette-item-lesson-P.1').getAttribute('aria-selected'),
      'true',
      'the exact lesson id must be the highlighted row, so Enter opens the lesson that was typed'
    );
    await formattingPage.keyboard.press('Enter');
    await formattingPage.getByTestId('command-palette').waitFor({ state: 'detached', timeout: 5000 });
    await formattingPage.getByTestId('lesson-item-P.1').waitFor({ timeout: 5000 });
    assert(
      formattingPage.url().includes('lesson=P.1'),
      `choosing a lesson from the palette must put it in the address bar; url was ${formattingPage.url()}`
    );

    // ⌘K, not the header's Search door: this list is the command catalogue.
    await formattingPage.keyboard.press('Control+k');
    await formattingPage.getByTestId('command-palette').waitFor({ timeout: 5000 });
    await formattingPage.getByTestId('input-palette-search').fill('zzzzqqq');
    await formattingPage.getByTestId('palette-empty').waitFor({ timeout: 5000 });
    assert.equal(
      // Scoped to the dialog: the header's own selects have options too, and a page-wide count
      // would pass or fail on whatever else is mounted rather than on the palette's list.
      await formattingPage.getByTestId('command-palette').getByRole('option').count(),
      0,
      'an unmatched query must offer nothing to open, not the whole catalogue'
    );
    await formattingPage.getByTestId('input-palette-search').fill('theme');
    await formattingPage.getByTestId('palette-item-action-toggle-theme').waitFor({ timeout: 5000 });
    await formattingPage.keyboard.press('ArrowDown');
    const highlighted = await formattingPage.getByTestId('command-palette').getByRole('option').evaluateAll((rows) =>
      rows.filter((row) => row.getAttribute('aria-selected') === 'true').map((row) => row.dataset.paletteId)
    );
    assert.equal(highlighted.length, 1, 'exactly one row may be highlighted at a time');
    await formattingPage.keyboard.press('Escape');
    await formattingPage.getByTestId('command-palette').waitFor({ state: 'detached', timeout: 5000 });
    console.log('  ok ⌘K opens a searchable dialog, ranks the typed lesson first, and closes on Escape');

    // 12b. The other two doors into the same dialog, and the sheet that says so. `⌘P` lists the
    // lessons only; `⌘⇧F` searches inside their text. The search jump is measured on a fresh context,
    // where no draft has moved the lines: the caret promise is "the line that matched", not "line 7".
    await formattingPage.keyboard.press('Control+p');
    await formattingPage.getByTestId('command-palette').waitFor({ timeout: 10000 });
    // A different door is a fresh question: the query the last visit typed is cleared in an effect, so
    // wait for the field rather than reading the footer of the frame that still holds it.
    await formattingPage.waitForFunction(
      () => document.querySelector('[data-testid="input-palette-search"]')?.value === '',
      undefined,
      { timeout: 5000 }
    );
    assert.equal(
      await formattingPage.getByTestId('command-palette').getAttribute('data-palette-mode'),
      'lessons',
      '⌘P must open the palette on the lesson list'
    );
    const lessonsCount = (await formattingPage.getByTestId('palette-match-count').innerText()).match(/(\d+) of (\d+)/);
    assert.equal(
      lessonsCount?.[1],
      lessonsCount?.[2],
      `⌘P's empty list must be every lesson, not a subset; read: ${lessonsCount?.[0]}`
    );
    assert.equal(
      await formattingPage.locator('[data-testid^="palette-item-tab-"]').count(),
      0,
      '⌘P must not offer tabs'
    );
    assert.equal(
      await formattingPage.locator('[data-testid^="palette-item-action-"]').count(),
      0,
      '⌘P must not offer commands'
    );
    await formattingPage.getByTestId('input-palette-search').fill('P.9');
    await formattingPage.getByTestId('palette-item-lesson-P.9').waitFor({ timeout: 5000 });
    await formattingPage.keyboard.press('Enter');
    await formattingPage.getByTestId('command-palette').waitFor({ state: 'detached', timeout: 5000 });
    await formattingPage.getByTestId('lesson-item-P.9').waitFor({ timeout: 5000 });
    assert(
      formattingPage.url().includes('lesson=P.9'),
      `a quick-open must open its lesson; url was ${formattingPage.url()}`
    );
    console.log('  ok ⌘P lists lessons only and opens the one typed');

    // A fresh context: `⌘⇧F` opens the lesson's own text, and the hit's line is where the caret lands.
    // Measured here rather than on the suite's page because every draft edited above has moved lines.
    const searchContext = await browser.newContext();
    await searchContext.addInitScript(() => {
      window.__mechalabPredictFirst = false;
    });
    await seedTourSeen(searchContext);
    const searchPage = await searchContext.newPage();
    try {
      await searchPage.goto(baseUrl, { waitUntil: 'domcontentloaded' });
      await waitForEditor(searchPage, undefined, 60000);
      // Study opens folded, and this page is fresh. The search jump below clicks into CodeMirror, so
      // the body has to be open before either the visibility wait or the caret click.
      await searchPage.getByTestId('btn-toggle-editor').click();
      await searchPage.waitForSelector('[data-editor="editor-main"] .cm-content', { timeout: 60000 });
      await searchPage.keyboard.press('Control+Shift+F');
      await searchPage.getByTestId('command-palette').waitFor({ timeout: 10000 });
      assert.equal(
        await searchPage.getByTestId('command-palette').getAttribute('data-palette-mode'),
        'search',
        '⌘⇧F must open the palette on the lesson text'
      );
      // The empty list is the course itself, in teaching order: P.1 first, then P.2, and the
      // hint says so. A learner who does not know what to type can still read down the list.
      await searchPage.getByTestId('palette-order-hint').waitFor({ timeout: 5000 });
      assert.deepEqual(
        await searchPage
          .locator('[data-testid^="palette-item-"]')
          .evaluateAll((rows) => rows.slice(0, 2).map((row) => row.dataset.paletteId)),
        ['lesson-P.1', 'lesson-P.2'],
        '⌘⇧F must open on the course in order, from the first lesson'
      );
      const lessonRows = await searchPage.getByTestId('command-palette').getByRole('option').count();
      assert(lessonRows > 90, `and list every lesson, not a page of them; read ${lessonRows}`);
      assert.match(
        await searchPage.getByTestId('palette-match-count').innerText(),
        new RegExp(`^${lessonRows} hits?$`),
        'the footer must count the rows on screen'
      );
      // The dialog clears its field in an effect on open: filling before that lands would be wiped
      // by the reset, which reads as "the search found nothing" rather than as a race.
      await searchPage.waitForFunction(
        () => document.querySelector('[data-testid="input-palette-search"]')?.value === '',
        undefined,
        { timeout: 5000 }
      );
      // The plant is imported by the Tier 2 and 3 starters, so the query finds code as well as prose.
      await searchPage.getByTestId('input-palette-search').fill('mechalab_plant');
      // The course pages are a fetch of their own. Wait for the footer to stop saying they are on
      // their way (or missing) before counting rows, so the list and the footer are read from one
      // settled state rather than across the moment the file lands. A failed fetch is not fatal
      // here — the prose step below is where it is reported, with the reason.
      await searchPage
        .waitForFunction(
          () => !document.querySelector('[data-testid="palette-note"]'),
          undefined,
          { timeout: 15000 }
        )
        .catch(() => undefined);
      await searchPage.locator('[data-testid^="palette-item-search-"]').first().waitFor({ timeout: 10000 });
      // Every row, not only the runner's: `⌘⇧F` also answers from the course pages, and the footer
      // counts the list the learner is looking at.
      const hitRows = await searchPage
        .locator('[data-testid^="palette-item-"]')
        .evaluateAll((rows) =>
          rows.map((row) => ({
            id: row.dataset.paletteId ?? '',
            text: (row.innerText ?? '').replace(/\s+/g, ' '),
          }))
        );
      assert.equal(
        await searchPage.getByTestId('palette-match-count').innerText(),
        `${hitRows.length} hit${hitRows.length === 1 ? '' : 's'}`,
        'the footer must count hits, not the catalogue'
      );
      const starterRow = hitRows.findIndex((row) => /starter · line \d+/.test(row.text));
      assert.ok(
        starterRow >= 0,
        `expected a starter line among the hits for the plant; read: ${JSON.stringify(hitRows.slice(0, 3))}`
      );
      // Keyboard only: walk the highlight down to the row that is a line of the file, then open it.
      for (let step = 0; step < starterRow; step += 1) await searchPage.keyboard.press('ArrowDown');
      const expectedLine = Number(hitRows[starterRow].text.match(/starter · line (\d+)/)[1]);
      await searchPage.keyboard.press('Enter');
      await searchPage.getByTestId('command-palette').waitFor({ state: 'detached', timeout: 5000 });
      // The pick switches the lesson, and an editor is keyed by the lesson it holds: wait for the
      // *caret*, not for the bridge, because the old editor's bridge is still registered for a frame.
      const caret = () =>
        searchPage.evaluate(() => {
          const bridge = window.__mechalabEditors?.['editor-main'];
          if (!bridge) return null;
          const text = bridge.get();
          const line = text.slice(0, bridge.getCursor()).split('\n').length;
          return { line, lineText: (text.split('\n')[line - 1] ?? '').trim() };
        });
      await searchPage
        .waitForFunction(
          (wanted) => {
            const bridge = window.__mechalabEditors?.['editor-main'];
            if (!bridge) return false;
            return bridge.get().slice(0, bridge.getCursor()).split('\n').length === wanted;
          },
          expectedLine,
          { timeout: 15000 }
        )
        .catch(() => undefined);
      const landed = await caret();
      assert.equal(
        landed?.line,
        expectedLine,
        `the caret must land on the hit's line (${expectedLine}), not ${landed?.line}; hit ${hitRows[starterRow].id}`
      );
      assert.match(
        landed?.lineText ?? '',
        /mechalab_plant/,
        `the line under the caret must be the line that matched; it reads: ${landed?.lineText}`
      );
      console.log(
        `  ok ⌘⇧F finds the lesson by its text and puts the caret on line ${expectedLine} (${(landed?.lineText ?? '').slice(0, 40)}…)`
      );

      // The other half of the same door: the reading pages, which are fetched the first time
      // `⌘⇧F` opens and are not part of the bundle. A page the runner carries opens in the
      // workbench at the matched section, so its row keeps no GitHub address; a bench-only page
      // keeps one, with the anchor of the section the row names.
      await searchPage.keyboard.press('Control+Shift+F');
      await searchPage.getByTestId('command-palette').waitFor({ timeout: 10000 });
      await searchPage.waitForFunction(
        () => document.querySelector('[data-testid="input-palette-search"]')?.value === '',
        undefined,
        { timeout: 5000 }
      );
      await searchPage.getByTestId('input-palette-search').fill('decoupling');
      const carriedRow = searchPage.locator('[data-testid^="palette-item-prose-"]').first();
      await carriedRow.waitFor({ timeout: 15000 });
      assert.match(
        (await carriedRow.innerText()).replace(/\s+/g, ' '),
        /S0\.6/,
        'the decoupling page is a runner entry now, so its first hit must be that page'
      );
      assert.equal(
        await carriedRow.getAttribute('data-href'),
        null,
        'a page the runner carries must open here, not leave for GitHub'
      );
      await searchPage.getByTestId('input-palette-search').fill('shoot-through');
      const proseRow = searchPage.locator('[data-testid^="palette-item-prose-"]').first();
      await proseRow.waitFor({ timeout: 15000 });
      assert.equal(
        await searchPage.locator('[role="group"][aria-label="Course pages"]').count(),
        1,
        'the prose hits must sit under their own heading, not among the lessons'
      );
      const proseText = (await proseRow.innerText()).replace(/\s+/g, ' ');
      // Case-insensitive on purpose: `innerText` returns what is *rendered*, and this label is styled
      // `uppercase`. It used to read "Course page" only because the suite's dev server was loading the app
      // without its stylesheet (see the note on `startDevServer`), so matching the case would tie this
      // check to a bug that has since been fixed.
      assert.match(proseText, /Course page/i, 'the row must say what it is');
      assert.match(proseText, /01\.2/, 'the row must name the page');
      assert.match(proseText, /§ Idea 1: H-Bridge 4-switch topology/, 'the row must name the section it opens');
      const proseHref = await proseRow.getAttribute('data-href');
      assert.equal(
        proseHref,
        'https://github.com/TLE47/Mechatronics-Roadmap/blob/main/01-electronics-and-power/01.2-h-bridge-and-stall-current.md#idea-1-h-bridge-4-switch-topology-forward-reverse-coast-brake-and-shoot-through-prevention',
        `the row must open the page at its section; got ${proseHref}`
      );
      // Once the file is in, the footer says nothing about it: a permanent "65 pages" is furniture.
      assert.equal(
        await searchPage.getByTestId('palette-note').count(),
        0,
        'a loaded prose index must leave the footer quiet'
      );

      // Enter on the row leaves the workbench where it is and opens the page beside it. The tab is
      // stubbed: the promise is the destination, not that github.com answers from CI.
      await searchContext.route('https://github.com/**', (route) =>
        route.fulfill({ status: 200, contentType: 'text/html', body: '<title>stub</title>' })
      );
      const proseRowIndex = await searchPage
        .locator('[data-testid^="palette-item-"]')
        .evaluateAll((rows, id) => rows.findIndex((row) => (row.getAttribute('data-testid') ?? '') === id),
          (await proseRow.getAttribute('data-testid')) ?? '');
      assert.ok(proseRowIndex >= 0, 'the prose row must be somewhere in the list');
      const openedTab = searchContext.waitForEvent('page', { timeout: 10000 });
      for (let step = 0; step < proseRowIndex; step += 1) await searchPage.keyboard.press('ArrowDown');
      await searchPage.keyboard.press('Enter');
      await searchPage.getByTestId('command-palette').waitFor({ state: 'detached', timeout: 5000 });
      const opened = await openedTab;
      // The tab exists before its navigation commits: wait for the URL rather than read about:blank.
      await opened.waitForURL(proseHref, { timeout: 10000 });
      assert.equal(
        opened.url(),
        proseHref,
        `opening a course page must go to its GitHub anchor; got ${opened.url()}`
      );
      assert(
        searchPage.url().includes('?lesson='),
        'opening a course page must leave the workbench on the lesson it was showing'
      );
      await opened.close();
      console.log('  ok ⌘⇧F finds the course pages and opens the section on GitHub beside the workbench');

      // The in-app half of that door: a page the runner carries opens in the workbench on the
      // paragraph the row names, not on GitHub. `anti-windup` lives in 05.1's prose and not in the
      // runner's own text, so the row can only have come from the index. The reader outlines the
      // block it lands on for a moment; opening the lesson without the jump would leave every
      // block unmarked, which is the regression this reads.
      await searchPage.keyboard.press('Control+Shift+F');
      await searchPage.getByTestId('command-palette').waitFor({ timeout: 10000 });
      await searchPage.waitForFunction(
        () => document.querySelector('[data-testid="input-palette-search"]')?.value === '',
        undefined,
        { timeout: 5000 }
      );
      await searchPage.getByTestId('input-palette-search').fill('anti-windup');
      const inAppRow = searchPage
        .locator('[data-testid^="palette-item-prose-"]')
        .filter({ hasText: '05.1' })
        .first();
      await inAppRow.waitFor({ timeout: 15000 });
      assert.equal(
        await inAppRow.getAttribute('data-href'),
        null,
        'a page the runner carries must open in the workbench, not leave for GitHub'
      );
      assert.match(
        (await inAppRow.innerText()).replace(/\s+/g, ' '),
        /§ Idea 2: .*anti-windup/i,
        'the row must name the section its paragraph is in'
      );
      await inAppRow.click();
      await searchPage.getByTestId('command-palette').waitFor({ state: 'detached', timeout: 5000 });
      await searchPage.waitForFunction(
        () => {
          if (!window.location.href.includes('lesson=05.1')) return false;
          const layout = document.querySelector('[data-layout]')?.getAttribute('data-layout');
          // The hit is in Learn, which Study carries and Read omits; the app retries the other
          // preset, so either reader preset is a landing and Write/Debug is not.
          if (layout !== 'read' && layout !== 'study') return false;
          const article = document.querySelector('[data-testid="reader-prose"]');
          const pane = document.querySelector('[data-testid="reader-scroll"]');
          if (!article || !pane) return false;
          const marked = [...article.querySelectorAll('[data-reader-block]')].find((node) => {
            const style = getComputedStyle(node);
            return style.outlineStyle === 'solid' && style.outlineWidth === '2px';
          });
          if (!marked) return false;
          if (!(marked.textContent ?? '').replace(/\s+/g, ' ').toLowerCase().includes('anti-windup')) {
            return false;
          }
          const box = marked.getBoundingClientRect();
          const view = pane.getBoundingClientRect();
          return box.bottom > view.top && box.top < view.bottom;
        },
        undefined,
        { timeout: 20000 }
      );
      console.log('  ok a prose row opens its lesson in the workbench and outlines the paragraph it named');

      // `?` opens the sheet — and is a character inside the editor, where it has to stay text. Blur
      // first: the jump above left the caret in the editor, where `?` is Python.
      await searchPage.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });
      await searchPage.keyboard.press('?');
      await searchPage.getByTestId('shortcuts-modal').waitFor({ timeout: 5000 });
      const sheet = (await searchPage.getByTestId('shortcuts-list').innerText()).replace(/\s+/g, ' ');
      for (const key of ['⌘K', '⌘P', '⌘⇧F', 'F9', 'F12', '⌥1 – ⌥4', '⌘.']) {
        assert.ok(sheet.includes(key), `the key sheet must name ${key}; read: ${sheet.slice(0, 200)}`);
      }
      assert(
        (await searchPage.getByTestId('shortcut-row').count()) >= 8,
        'the sheet must list the keys, not one line'
      );

      // A row's key is a button. It waits for a chord, prints it, refuses a clash by naming the
      // action that has the key, and the new chord is the one the page answers after a reload.
      await searchPage.getByTestId('btn-rebind-focus').click();
      assert.equal(
        (await searchPage.getByTestId('btn-rebind-focus').textContent())?.trim(),
        'Press keys…',
        'the row must say it is waiting for a key'
      );
      await searchPage.keyboard.press('Control+Shift+J');
      assert.equal(
        (await searchPage.getByTestId('btn-rebind-focus').textContent())?.trim(),
        '⌘⇧J',
        'the row must print the key it just learned'
      );
      await searchPage.keyboard.press('Escape');
      await searchPage.getByTestId('shortcuts-modal').waitFor({ state: 'detached', timeout: 5000 });
      await searchPage.keyboard.press('Control+Shift+J');
      // A mount, not a network round trip: the wait is generous because this suite runs in the
      // matrix's four-wide wave, where a sibling Chromium can hold the renderer for seconds.
      await searchPage.getByTestId('btn-focus-pill').waitFor({ timeout: 15000 });
      await searchPage.keyboard.press('Escape');
      await searchPage.getByTestId('btn-focus-pill').waitFor({ state: 'detached', timeout: 15000 });
      await searchPage.reload({ waitUntil: 'domcontentloaded' });
      await searchPage.waitForFunction(() => (document.getElementById('root')?.children.length ?? 0) > 0, {
        timeout: 20000,
      });
      await waitForEditor(searchPage, undefined, 30000);
      // The reload folded Study again; the editor is clicked below to prove `?` is a character.
      if (!(await searchPage.getByTestId('editor-panes').isVisible())) {
        await searchPage.getByTestId('btn-toggle-editor').click();
        await searchPage.getByTestId('editor-panes').waitFor({ state: 'visible', timeout: 5000 });
      }
      await searchPage.keyboard.press('Control+Shift+J');
      await searchPage.getByTestId('btn-focus-pill').waitFor({ timeout: 15000 });
      await searchPage.keyboard.press('Escape');
      await searchPage.getByTestId('btn-focus-pill').waitFor({ state: 'detached', timeout: 15000 });

      // ⌘K is the palette's: the clash is refused with its name, the row keeps waiting, and Escape
      // during capture cancels the key rather than closing the sheet.
      await searchPage.keyboard.press('?');
      await searchPage.getByTestId('shortcuts-modal').waitFor({ timeout: 5000 });
      await searchPage.getByTestId('btn-rebind-focus').click();
      await searchPage.keyboard.press('Control+k');
      await searchPage.waitForFunction(
        () => (document.querySelector('[data-testid="keymap-status"]')?.textContent ?? '').includes('already the palette'),
        undefined,
        { timeout: 5000 }
      );
      assert.equal(
        (await searchPage.getByTestId('btn-rebind-focus').textContent())?.trim(),
        'Press keys…',
        'a refused key must leave the row waiting for a different one'
      );
      await searchPage.keyboard.press('Escape');
      assert.equal(
        await searchPage.getByTestId('shortcuts-modal').count(),
        1,
        'Escape during capture cancels the key, not the sheet'
      );
      await searchPage.getByTestId('btn-reset-keymap').click();
      await searchPage.waitForFunction(
        () => (document.querySelector('[data-testid="keymap-status"]')?.textContent ?? '').includes('back to its shipped'),
        undefined,
        { timeout: 5000 }
      );
      assert.equal(
        await searchPage.getByTestId('btn-reset-keymap').count(),
        0,
        'with every key shipped again there is nothing to reset'
      );
      await searchPage.keyboard.press('Escape');
      await searchPage.getByTestId('shortcuts-modal').waitFor({ state: 'detached', timeout: 5000 });
      await searchPage.keyboard.press('Control+Period');
      await searchPage.getByTestId('btn-focus-pill').waitFor({ timeout: 5000 });
      await searchPage.keyboard.press('Escape');
      await searchPage.getByTestId('btn-focus-pill').waitFor({ state: 'detached', timeout: 5000 });
      console.log('  ok a sheet row learns a new key, refuses a clash by name, survives a reload and resets');

      await searchPage.keyboard.press('Escape');
      await searchPage.getByTestId('shortcuts-modal').waitFor({ state: 'detached', timeout: 5000 });
      await searchPage.locator('[data-editor="editor-main"] .cm-content').click();
      await searchPage.keyboard.press('?');
      await searchPage.waitForFunction(
        () => (window.__mechalabEditors?.['editor-main']?.get() ?? '').includes('?'),
        undefined,
        { timeout: 5000 }
      );
      assert.equal(
        await searchPage.getByTestId('shortcuts-modal').count(),
        0,
        '? typed into the editor is a character, not a shortcut'
      );
      // And the sheet has a door in the palette, so a learner who never guessed `?` can find it.
      await searchPage.keyboard.press('Control+k');
      await searchPage.getByTestId('command-palette').waitFor({ timeout: 5000 });
      await searchPage.getByTestId('input-palette-search').fill('shortcuts');
      await searchPage.getByTestId('palette-item-action-open-shortcuts').waitFor({ timeout: 5000 });
      await searchPage.keyboard.press('Enter');
      await searchPage.getByTestId('shortcuts-modal').waitFor({ timeout: 5000 });
      await searchPage.keyboard.press('Escape');
      await searchPage.getByTestId('shortcuts-modal').waitFor({ state: 'detached', timeout: 5000 });
      console.log('  ok ? opens the key sheet, stays a character in the editor, and ⌘K can find it');
    } finally {
      await searchContext.close();
    }

    // Study notes: what the learner writes down is stored as they type, and a pinned passage keeps
    // its place with it. A reload is the assertion that matters - anything the panel held in React
    // state alone would be gone, and the note is the part of a lesson that cannot be regenerated.
    // The panel is a tab of the editor now: put it beside the code so a line can be selected while
    // the note box is on screen.
    await formattingPage.getByTestId('editor-tab-main').click();
    const studySplit = formattingPage.getByTestId('btn-pane-split');
    if (await studySplit.count()) await studySplit.click();
    await formattingPage.getByTestId('editor-tab-study').click();
    await formattingPage.getByTestId('panel-study').waitFor({ state: 'visible', timeout: 30000 });
    const studyNote = 'Tolerance is on the angle, not the position.';
    await formattingPage.getByTestId('study-note').fill(studyNote);
    const storedStudy = await waitForBulk(formattingPage, STUDY_KEY, (study) =>
      Object.values(study).some((entry) => (entry.note ?? '').includes('Tolerance is on the angle'))
    );
    assert.ok(
      JSON.stringify(storedStudy).includes('Tolerance is on the angle'),
      'the note must reach the store once the learner pauses'
    );

    await formattingPage.getByTestId('panel-study').waitFor({ timeout: 30000 });
    const selectedLine = await formattingPage.evaluate(() => {
      const line = document.querySelector('[data-editor="editor-main"] .cm-line');
      if (!line) return '';
      const range = document.createRange();
      range.selectNodeContents(line);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return selection.toString().replace(/\s+/g, ' ').trim();
    });
    assert.ok(selectedLine, 'expected a line of code to select in the editor');
    // The panel learns about a selection from `selectionchange`, which arrives a task later, so the
    // wait is for the button it enables. Then `click()` on the element rather than a mouse press: a
    // mousedown collapses the selection before the panel's handler can read it.
    await formattingPage.waitForFunction(
      () => {
        const button = document.querySelector('[data-testid="btn-pin-selection"]');
        return Boolean(button) && !button.disabled;
      },
      null,
      { timeout: 10000 }
    );
    await formattingPage.getByTestId('btn-pin-selection').evaluate((button) => button.click());
    await formattingPage.getByTestId('study-highlight-0').waitFor({ timeout: 5000 });
    assert.match(
      await formattingPage.getByTestId('study-highlight-0').innerText(),
      new RegExp(selectedLine.slice(0, 24).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      'the pinned highlight must be the passage that was selected'
    );

    await formattingPage.reload({ waitUntil: 'domcontentloaded' });
    // The panel is a tab and Study restores folded: bring the body back before reading the note.
    if (!(await formattingPage.getByTestId('study-note').isVisible().catch(() => false))) {
      await formattingPage.getByTestId('editor-tab-study').click();
    }
    await formattingPage.getByTestId('study-note').waitFor({ timeout: 60000 });
    assert.equal(
      await formattingPage.getByTestId('study-note').inputValue(),
      studyNote,
      'the note must still be in the box after a reload'
    );
    await formattingPage.getByTestId('study-highlight-0').waitFor({ timeout: 5000 });
    console.log('  ok a study note and a pinned highlight survive a reload');

    // The Study preset stacks below `2xl`, and the code comes first: a learner opens a lesson to type
    // before they open it to read. At `2xl` the two columns return, and it is the reader that keeps the
    // first column — the stacked order must not turn the desktop preset into a column of prose.
    await formattingPage.getByTestId('layout-study').click();
    await formattingPage.setViewportSize({ width: 1280, height: 720 });
    const stackedStudy = await formattingPage.evaluate(() => {
      const editor = document.querySelector('[data-testid="editor-panel"]');
      const reader = document.querySelector('[data-testid="lesson-reader"]');
      if (!editor || !reader) return null;
      const e = editor.getBoundingClientRect();
      const r = reader.getBoundingClientRect();
      return { editorTop: Math.round(e.top), readerTop: Math.round(r.top), editorLeft: Math.round(e.left), readerLeft: Math.round(r.left) };
    });
    assert.ok(stackedStudy, 'Study shows both the editor and the lesson text');
    assert.ok(
      stackedStudy.editorTop < stackedStudy.readerTop,
      `stacked Study puts the editor above the lesson text; editor ${stackedStudy.editorTop}, reader ${stackedStudy.readerTop}`
    );

    await formattingPage.setViewportSize({ width: 1800, height: 1100 });
    const columnStudy = await formattingPage.evaluate(() => {
      const editor = document.querySelector('[data-testid="editor-panel"]');
      const reader = document.querySelector('[data-testid="lesson-reader"]');
      if (!editor || !reader) return null;
      return {
        editorLeft: Math.round(editor.getBoundingClientRect().left),
        readerLeft: Math.round(reader.getBoundingClientRect().left),
        editorTop: Math.round(editor.getBoundingClientRect().top),
        readerTop: Math.round(reader.getBoundingClientRect().top),
      };
    });
    assert.ok(columnStudy, 'Study keeps both cards at 2xl');
    assert.ok(
      columnStudy.readerLeft < columnStudy.editorLeft && columnStudy.readerTop <= columnStudy.editorTop,
      `at 2xl the reader keeps its own column beside the code; reader ${columnStudy.readerLeft},${columnStudy.readerTop} editor ${columnStudy.editorLeft},${columnStudy.editorTop}`
    );
    await formattingPage.setViewportSize({ width: 1280, height: 720 });
    console.log('  ok the Study preset stacks code above the lesson text, and keeps two columns at 2xl');

    // The chooser rail folds away completely: the editor gets its width back, and the brief above
    // it carries the way in. A folded list is not a hidden one.
    await formattingPage.getByTestId('lesson-list-card').waitFor({ timeout: 10000 });
    const chooserWide = await formattingPage
      .getByTestId('lesson-list-card')
      .evaluate((card) => Math.round(card.getBoundingClientRect().width));
    assert.ok(chooserWide >= 200, `the open chooser is a rail; measured ${chooserWide}`);
    await formattingPage.getByTestId('btn-lessons-collapse').click();
    await formattingPage.waitForFunction(
      () => localStorage.getItem('mechalab_chooser_collapsed_v1') === '1',
      undefined,
      { timeout: 5000 }
    );
    assert.equal(
      await formattingPage.getByTestId('lesson-list-card').count(),
      0,
      'the folded rail draws the card away'
    );
    assert.equal(
      await formattingPage.getByTestId('btn-lessons-unfold').count(),
      0,
      'a folded rail must leave no strip behind'
    );
    await formattingPage.getByTestId('btn-lessons-toggle').waitFor({ timeout: 5000 });
    assert.equal(
      await formattingPage.getByTestId('btn-lessons-toggle').getAttribute('aria-expanded'),
      'false',
      'the brief button says the list is folded'
    );

    await formattingPage.reload({ waitUntil: 'domcontentloaded' });
    await formattingPage.getByTestId('btn-lessons-toggle').waitFor({ timeout: 60000 });
    assert.equal(
      await formattingPage.getByTestId('lesson-list-card').count(),
      0,
      'the chooser fold is remembered across a reload'
    );
    await formattingPage.getByTestId('btn-lessons-toggle').click();
    await formattingPage.getByTestId('lesson-list-card').waitFor({ timeout: 10000 });
    assert.ok(
      (await formattingPage
        .getByTestId('lesson-list-card')
        .evaluate((card) => card.getBoundingClientRect().width)) >= 200,
      'the card comes back at its rail width'
    );
    await formattingPage.getByTestId('btn-lessons-toggle').click();
    assert.equal(
      await formattingPage.getByTestId('lesson-list-card').count(),
      0,
      'the brief button folds the rail again'
    );
    await formattingPage.getByTestId('btn-lessons-toggle').click();
    await formattingPage.getByTestId('lesson-list-card').waitFor({ timeout: 10000 });
    console.log('  ok the lesson list folds away, remembers it, and comes back from the brief');

    // The rail is an activity bar at `xl`: folding it must cost no tab (the icons keep their names for
    // a screen reader), must survive a reload, and must put the way back in the same place. Below `xl`
    // the rail is a strip whose labels are the row, so there is nothing to fold and no control shows.
    const railNav = formattingPage.locator('[data-chrome="rail"]');
    await formattingPage.getByTestId('btn-rail-toggle').waitFor({ timeout: 10000 });
    assert.equal(
      await formattingPage.getByTestId('btn-rail-toggle').getAttribute('aria-expanded'),
      'true',
      'the rail starts expanded at xl'
    );
    const wideRail = await railNav.evaluate((nav) => Math.round(nav.getBoundingClientRect().width));
    assert.ok(wideRail >= 190, `the expanded rail is the 196 px activity bar; measured ${wideRail}`);
    const activeTabButton = formattingPage.getByTestId('tab-btn-tab-pyodide');
    assert.ok(
      (await activeTabButton.innerText()).trim().length > 0,
      'an expanded tab shows its name'
    );

    await formattingPage.getByTestId('btn-rail-toggle').click();
    await formattingPage.waitForFunction(
      () => localStorage.getItem('mechalab_rail_collapsed_v1') === '1',
      undefined,
      { timeout: 5000 }
    );
    assert.equal(await railNav.getAttribute('data-collapsed'), 'true', 'the press folds the rail');
    const foldedRail = await railNav.evaluate((nav) => Math.round(nav.getBoundingClientRect().width));
    assert.ok(foldedRail < 100, `a folded rail costs its icons, not 196 px; measured ${foldedRail}`);
    assert.equal(
      (await activeTabButton.innerText()).trim(),
      '',
      'the folded rail draws no labels'
    );
    assert.ok(
      ((await activeTabButton.getAttribute('aria-label')) ?? '').length > 0,
      'a folded tab still has a name for a keyboard and a screen reader'
    );

    await formattingPage.reload({ waitUntil: 'domcontentloaded' });
    await formattingPage.getByTestId('btn-rail-toggle').waitFor({ timeout: 60000 });
    assert.equal(
      await railNav.getAttribute('data-collapsed'),
      'true',
      'the fold is remembered across a reload'
    );

    await formattingPage.getByTestId('btn-rail-toggle').click();
    await formattingPage.waitForFunction(
      () => localStorage.getItem('mechalab_rail_collapsed_v1') === '0',
      undefined,
      { timeout: 5000 }
    );
    assert.ok(
      (await formattingPage.getByTestId('tab-btn-tab-pyodide').innerText()).trim().length > 0,
      'expanding brings the labels back'
    );

    await formattingPage.setViewportSize({ width: 1024, height: 720 });
    assert.equal(
      await formattingPage.getByTestId('btn-rail-toggle').isVisible(),
      false,
      'the strip below xl has nothing to fold, so it offers no control'
    );
    await formattingPage.setViewportSize({ width: 1280, height: 720 });
    console.log('  ok the simulator tab rail folds to icons, remembers it, and expands from the same button');

    // 8. The Calculator is a desk instrument: its keys write the expression, Enter/equals keeps
    //    the answer in the history tape, and the angle pill changes the unit the display names.
    //    Earlier sections leave a split body, and a key under its divider is a pointer target this
    //    test cannot honestly press: reset the remembered arrangement first.
    await page.evaluate(() => localStorage.removeItem('mechalab_editor_panes_v1'));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForEditor(page);
    await page.getByTestId('editor-tab-calculator').click();
    await page.getByTestId('calculator-pane').waitFor({ state: 'visible', timeout: 10000 });
    for (const key of ['1', '2', 'multiply', '7', 'equals']) {
      await page.getByTestId(`calculator-key-${key}`).click();
    }
    assert.equal(
      (await page.getByTestId('calculator-result').textContent())?.trim(),
      '84',
      'the keypad must evaluate 12 × 7'
    );
    assert.equal(
      await page.getByTestId('calculator-pane').getAttribute('data-value'),
      '84',
      'the pane exposes the displayed answer to the rest of the workbench'
    );
    assert.equal(
      await page.getByTestId('calculator-history-row').count(),
      1,
      'equals must file the calculation in the history tape'
    );
    assert.match(
      (await page.getByTestId('calculator-history').textContent()) ?? '',
      /12×7[\s\S]*84/,
      'the tape row must keep both the expression and its answer'
    );
    await page.getByTestId('calculator-angle-deg').click();
    assert.equal(
      await page.getByTestId('calculator-pane').getAttribute('data-angle'),
      'deg',
      'the angle pill must switch the unit the display names'
    );
    await page.getByTestId('calculator-history-clear').click();
    assert.equal(
      await page.getByTestId('calculator-history-row').count(),
      0,
      'Clear must empty the history tape without touching the expression'
    );

    // A slash has to read as a fraction, not as source. The live line and the kept tape both ask the
    // calculator's own AST for a typeset form, so 1/2 is a stacked fraction in both places.
    await page.getByTestId('calculator-display').fill('1/2 + 3/4');
    const typeset = page.getByTestId('calculator-typeset');
    await typeset.waitFor({ timeout: 5000 });
    assert.equal(
      await typeset.locator('.mfrac').count(),
      2,
      'both divisions in the active expression must be stacked fractions'
    );
    await page.getByTestId('calculator-display').press('Enter');
    assert.equal(
      await page.getByTestId('calculator-history-row').first().locator('.mfrac').count(),
      2,
      'a kept fraction must stay a stacked fraction on the tape'
    );
    await page.getByTestId('editor-tab-main').click();
    console.log('  ok the calculator keeps its answers in a readable tape and its angle in a pill');

    // 9. General settings can put three workbench blocks away without disabling what they report:
    //    the runtime strip, the hint ladder, and the Instructor Behavioral Assessment. The choice is
    //    remembered, and each block comes back from the same switch.
    const blockCounts = async () =>
      page.evaluate(() => ({
        runtime: document.querySelectorAll('[data-testid="runner-runtime-status"]').length,
        hints: document.querySelectorAll('[data-tour="hint-ladder"]').length,
        assessment: document.querySelectorAll('[data-testid="panel-instructor-tests"]').length,
      }));
    await page.getByTestId('layout-study').click();
    await page.waitForTimeout(200);
    const defaults = await blockCounts();
    assert.deepEqual(
      defaults,
      { runtime: 1, hints: 1, assessment: 1 },
      'all three blocks must be on by default'
    );
    await page.getByTestId('btn-general-settings').click();
    await page.getByTestId('general-blocks').waitFor({ timeout: 5000 });
    for (const id of ['btn-show-runtime-strip', 'btn-show-hint-ladder', 'btn-show-instructor-tests']) {
      assert.equal(
        await page.getByTestId(id).getAttribute('aria-pressed'),
        'true',
        `${id} must start on`
      );
      await page.getByTestId(id).click();
      assert.equal(
        await page.getByTestId(id).getAttribute('aria-pressed'),
        'false',
        `${id} must turn off in one press`
      );
    }
    await page.getByTestId('btn-general-settings-close').click();
    await page.getByTestId('general-settings').waitFor({ state: 'hidden', timeout: 5000 });
    assert.deepEqual(
      await blockCounts(),
      { runtime: 0, hints: 0, assessment: 0 },
      'turning a block off must take it off the page'
    );
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForEditor(page);
    assert.deepEqual(
      await blockCounts(),
      { runtime: 0, hints: 0, assessment: 0 },
      'the three blocks must stay away across a reload'
    );
    assert.deepEqual(
      await page.evaluate(() => ({
        runtime: localStorage.getItem('mechalab_show_runtime_strip_v1'),
        hints: localStorage.getItem('mechalab_show_hint_ladder_v1'),
        assessment: localStorage.getItem('mechalab_show_instructor_tests_v1'),
      })),
      { runtime: '0', hints: '0', assessment: '0' },
      'the switches must record their own choice'
    );
    await page.getByTestId('btn-general-settings').click();
    await page.getByTestId('general-blocks').waitFor({ timeout: 5000 });
    for (const id of ['btn-show-runtime-strip', 'btn-show-hint-ladder', 'btn-show-instructor-tests']) {
      assert.equal(
        await page.getByTestId(id).getAttribute('aria-pressed'),
        'false',
        `${id} must read its remembered state`
      );
      await page.getByTestId(id).click();
    }
    await page.getByTestId('btn-general-settings-close').click();
    await page.getByTestId('general-settings').waitFor({ state: 'hidden', timeout: 5000 });
    assert.deepEqual(
      await blockCounts(),
      { runtime: 1, hints: 1, assessment: 1 },
      'each block must come back from the same switch'
    );
    console.log('  ok General settings puts the runtime strip, hint ladder and assessment away and brings them back');

    console.log(
      '[PASS] Real-browser Chromium E2E tests passed (Starter fail, Print-spoof rejection, SyntaxError, Infinite-loop Stop/Timeout recovery, Solution pass, CDN failure protection, Reload persistence, Last-lesson resume, Home’s Continue & hand-off, draft restore & step count, run history restore, Diff panel lines & earned solution reference, share link copied, opened and loaded, a pair session over hand-carried codes, two editors co-editing one document with undo staying each person’s own, inline values drawn then cleared by an edit, F12/Ctrl-click go-to-definition across the lesson’s files, watch mode re-running on a pause, run verdicts announced with their failing line, Scope trace as plot & table, cursor/zoom/A-B overlay, Portfolio export categories, Diagnostic/Exit Review tabs, whitespace-vs-formatting grading, shared-plant import, Start here collapse & dismiss/restore, per-pass first-step collapse, 08.1 bench-gated pass, Tier 3 budget-gated pass, CodeMirror highlighting/read-only helper/slider re-run, ⌘K palette open/find/open/close, ⌘P quick-open over lessons only, ⌘⇧F inside-the-lesson search landing on the hit’s line and finding a course page at its section, the ? key sheet open and inert in the editor, a sheet row rebound to a new key, a clash refused and a reset, study note & pinned highlight across a reload, gutter breakpoints clicked, keyed and remembered, a dot following an edit, the Board card showing its own sketch, a prediction graded against the verified serial, the sketch copied for the simulator, the simulator tab rail folded to icons, remembered and expanded again, the Study preset stacking the code above the lesson text, the lesson list folded to a strip and back, the calculator’s keys keeping a readable tape, and General settings putting the runtime strip, hint ladder and assessment away and back).'
    );
  } finally {
    await browser.close();
    if (own) await own.viteServer.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runRealBrowserE2ETests({ baseUrl: process.env.E2E_BASE_URL }).catch((err) => {
    console.error('[FAIL] Real-browser E2E test failed:', err);
    process.exit(1);
  });
}
