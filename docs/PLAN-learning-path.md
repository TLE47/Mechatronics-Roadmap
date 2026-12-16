# The Lessons page (`?view=lessons`)

Status: shipped in 4.23.0 as a map; redesigned on 2026-12-16 as a plain course list. This page
describes the page as it is now. The old city map, its nine background pictures and its three.js
sky scene are removed.

```mermaid
flowchart LR
    P["?view=lessons"] --> H["Header: counts and progress card"]
    P --> S["Search: filters rows by word or code"]
    P --> M["Course map: 21 parts, sticky at 1024 px+"]
    P --> L["List: 97 rows"]
    L --> G1["Start here: 24 lessons in 3 parts"]
    L --> G2["Core lessons: 23 lessons in 9 parts"]
    L --> G3["Practice labs: 50 lessons in 9 parts"]
    L --> R["Lesson row button"]
    R --> W["startLessonFromPath opens the runner"]
```

## What the page is

- A whole page, not a seventeenth tab. The header's **Lessons** button
  (`data-testid="btn-open-lessons"`) opens it at `?view=lessons`; the workbench tabs keep their
  state underneath and a learner who never presses Lessons downloads neither the list nor its
  style sheet (it is a `React.lazy` chunk).
- The list is the generated registry, in its order: all 97 lessons, never a filtered or
  prototype slice.
- Each row is one button. It opens the runner on that lesson through `startLessonFromPath`:
  `rememberPath({ y, selectedId })`, `history.pushState` to `?lesson=<id>` (no `view`), then the
  workbench. Back mounts the list again and restores `window.scrollY` from sessionStorage
  (`learningPathScroll.ts`).
- "Open the workbench" opens the runner tab without choosing a lesson.

## Layout

- **Header.** Eyebrow "Lessons", the title "The whole course, in order", one sentence and three
  counts (97 lessons, 21 parts, N verified). Beside it, the progress card: `N of 97 verified`, a
  meter, the "Up next" lesson (code and title) and a primary button that names the current row's
  action (`Start lesson` / `Continue lesson`). When all 97 are verified there is no current row:
  the primary button is replaced by "All 97 lessons verified."
- **Search.** One field above the list. It matches every word of the query, case-insensitive,
  across lesson code, title, goal, ideas and part name. While a query is present the grouped list
  and the course map are replaced by a flat result list (each row names its part), a result count
  or an empty state with examples, and "Clear search". Escape or the field's clear button empties
  the field and returns focus to it. The query is saved with the scroll offset in the same
  session record, so Back from a lesson returns to the filtered list, the same results and the
  same offset.
- **Course map.** At 1024 px and wider, a sticky left column with the 21 parts under the three
  group headings; each link shows its part number, name and `done/count`. Clicking a link scrolls
  its part under the sticky header (`scroll-margin-top` honours `--header-h`) and moves keyboard
  focus to the part's heading, so focus is not dropped when the map folds. Below 1024 px the map
  is a "Course map · 21 parts" toggle that starts folded and folds again after a jump.
- **List.** Three groups: **Start here** (Python track 16, Math on-ramp 6, Stage 0 — circuits 2),
  **Core lessons** (tracks 00–08: 23 lessons in 9 parts) and **Practice labs** (the 50 module
  exercises split into 9 subject parts). Each part has a number, a name, `N of M verified` and a
  small meter, then its rows.
- **Row.** Route rail | index | short code | title, goal, meta | action word.
  - The rail is a 2 px line with one 18 px stop per row. A verified stop is filled emerald with a
    check and its line segment is emerald; the current stop is amber; an open stop is hollow. The
    first and last stops end the line.
  - The title is the registry title, complete, never truncated. The goal is rendered with the
    page's inline renderer (`parseInline` plus `MathView`: bold, code and KaTeX maths, in plain
    list colours) and is hidden for a module row whose goal merely repeats the title. Meta
    prints the state word (`Verified` / `Current lesson` / `Open`), the check count
    (`instructorTestSummary.length`, omitted when zero) and the module tier when there is one.
  - The action word is `Review`, `Continue` (only on the current row when it is also the last
    opened lesson) or `Start`.
  - Short code: `P.1`, `S0.0` and similar ids as they are; module exercises print the last two
    segments (`T1.00a`) so `EX.00-foundations.T1.00a` never wraps.
  - The button's accessible name is one `.sr-only` line — "Lesson N of 97: title. Part. State.
    Action." — and the visible cells are `aria-hidden`, so the row announces once. State is
    never colour alone. The focus ring is drawn inside the row because the list clips its
    rounded corners.
- **Phones.** 320–430 px: one column, the index column and the facts row hidden, compact
  progress card, goals clamped to three lines. At 390×844 the first row already peeks in at the
  bottom of the first screen. Rows, the two header buttons and the expanded course-map links
  are at least 44 px tall; the in-field clear button is 44 px on phones. No horizontal scroll
  at 320–430 px, and the page scrolls normally in portrait and landscape.

## Data model (`app/src/learningPath.ts`)

Pure functions over `PYTHON_LESSONS` and the verified map:

- `buildLearningPath({ verified, lastLessonId, lessons })` returns one `PathNode` per lesson
  with `index` (1-based), `district` (key), `districtLabel`, `districtShort`, `tier`, `group`,
  `state` and `action { kind, label, short }`.
- States: `completed` when verified; `current` for the first unverified lesson; `available` for
  every other lesson. Nothing is locked or gated. When all are verified there is no current row.
- `pathDistricts(nodes)` returns the 21 contiguous part runs with `first`, `last`, `count`,
  `done`, `firstLessonId`, `lastLessonId` and `group`.
- `pathSummary(nodes)` returns `{ done, total }`.
- `stateLabel(state)` returns `Verified`, `Current lesson` or `Open`.
- `filterPathLessons(nodes, query)` implements the search; `lessonSearchText(node)` is the
  haystack it reads.
- `moduleSubjectOf(id)`, `tierOf(lesson)` and `shortLessonId(lesson)` read the exercise id
  (`EX.<subject>.T<tier>.<code>`).
- A new track or module subject becomes a new part with no page edit: `track-p`, `ramp` and
  `stage-0` belong to Start here, other tracks to Core lessons, and every `EX.*` exercise to
  Practice labs. Unknown names are humanised.

`learningPathScroll.ts` keeps one `sessionStorage` record (`readPathMemory`, `rememberPath`,
`STORAGE_KEY_PATH_MEMORY`) with the scroll offset `y`, the selected lesson and the search
`query`. The page saves the query and offset when a row opens; `startLessonFromPath` merges the
selected lesson and the offset; the page restores the query and offset on mount.

## What was removed on 2026-12-16

- The city map components (`CityScenery.tsx`, `LandmarkRenderer.tsx`, `Landmarks.tsx`,
  `LessonNode.tsx`, `LessonPreview.tsx`, `PathBackdrop.tsx`), the painted-art modules
  (`cloudSeaArt.ts`, `islandScene.ts`, `landmarkArt.ts`, `padArt.ts`, `paintedPlate.ts`), the old
  `learningPath.css` (about 7,800 lines), and the old data helpers `learningPathIslands.ts`,
  `learningPathLayout.ts`, `learningPathRegions.ts`.
- The nine background pictures in `app/public/learning-path/`.
- `?part=` paging, `pathPages`, landmark pools, regions, the preview card/sheet and the old
  one-step `locked` state.
- The `three` and `@types/three` packages and the `vendor-three` manual chunk in
  `vite.config.ts` (only `islandScene.ts` imported three).
- The plate-scoring scripts: `scripts/lookalike-plate-diff.mjs`, `scripts/lookalike-score.mjs`,
  `scripts/plate-city-mid.b64`, `scripts/plate-city-near.b64`.

## What the page deliberately does not add

- No new curriculum rows, prose, durations, XP, stars, phases or a prerequisite graph. The only
  order is the registry's own.
- No gating and no separate preview step: the row is the button.
- No new dependency, animation loop or image. The page uses the app's existing tokens, fonts and
  icons; the only motion is the smooth course-map scroll (instant under reduced motion) and two
  short colour transitions.

## Files and checks

- Page: `app/src/components/learningPath/LearningPathPage.tsx`,
  `app/src/components/learningPath/learningPath.css`.
- Model: `app/src/learningPath.ts`, `app/src/learningPathScroll.ts`.
- Wiring: `app/src/App.tsx` (`LearningPathPage` lazy import, `startLessonFromPath`, popstate).
- Checks:
  - `npm run test:learning-path` — model, states, search and scroll memory including the query
    (13 checks, no browser).
  - `npm run test:e2e:learning-path` — browser: 97 rows in order with full titles, 21 parts,
    course map jumps with focus on the part heading, search and clear, row-to-runner with Back
    restoring both the plain list and a filtered search (query, results, offset), seeded and
    all-verified states, Continue, phone 320–430 px layout, 44 px rows, header buttons, map
    links and clear target, axe scan.
  - `npm run build`, `npm run check:weight`, `npm run check:animations`, `npm run test:weight`.
  - `scripts/e2e_micro.mjs` clicks `lp-lesson-P.1` directly after the preview sheet was removed.

## History

The 4.23.0 map drew four city images (at most 30 stops each) and a landmark scene. On the live
page at 1024 px the hero title collapsed to 1×1 px, the subtitle and facts were hidden, the
backdrop layered a galaxy under a city photo, and only one of 24 stop labels on the first image
was readable. The list keeps the same route, data and links without the map's geometry.
