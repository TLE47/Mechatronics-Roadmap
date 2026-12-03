#!/usr/bin/env node
/**
 * The Learning Path's pure halves (`scripts/test_learning_path.mjs`).
 *
 * `learningPath.ts` draws the whole registry, derives its districts and assigns a landmark in every
 * region; `learningPathLayout.ts` puts every row on the serpentine and draws the road and the
 * district bands; `learningPathScroll.ts` remembers where the learner left the city. None needs
 * React or a browser, so all three are pinned here — including the inputs a browser suite cannot
 * arrange on purpose (a blocked session store, an all-verified curriculum, a track and a module
 * subject this build has never seen).
 *
 * Run: node --experimental-strip-types scripts/test_learning_path.mjs (`npm run test:learning-path`)
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  LANDMARK_POOLS,
  buildLearningPath,
  landmarkFor,
  pathDistricts,
  pathPages,
  pathSummary,
  tierOf,
} from '../app/src/learningPath.ts';
import { bandForRows, layoutPath, pathD, pathRows } from '../app/src/learningPathLayout.ts';
import { buildArchipelago, roadChips } from '../app/src/learningPathIslands.ts';
import {
  DEV_LAYOUT_KEY,
  connectNodes,
  connectProblem,
  emptyLayout,
  linkKey,
  moveNode,
  parseLayout,
  readDevLayout,
  readDevLayoutResult,
  resetNode,
  routeOrder,
  sanitizeLayout,
  setCurve,
  setLinkBow,
  setTrackArt,
  shippedArtRef,
  writeDevLayout,
} from '../app/src/learningPathDev.ts';
import { linkApex, linkBowAt } from '../app/src/learningPathRoute.ts';
import {
  initialLocalLayout,
  persistChange,
  withDiscardedLayout,
  withImportedLayout,
  withLocalEdit,
  withShippedLayout,
  withStoredDocument,
} from '../app/src/learningPathLocal.ts';
import {
  compactArt,
  effectiveLayout,
  hasArtReferences,
  hasDesign,
  hasFullShippedArt,
  hasUnresolvedArtReferences,
  keepStoredArt,
  readShippedLayout,
  readShippedLayoutResult,
  resolveArt,
  shippedLayoutUrl,
} from '../app/src/learningPathShipped.ts';
import { plateStamps } from '../app/src/components/learningPath/trackPlates.ts';
import {
  moduleSubjectOf,
  regionForLesson,
  regionForTrack,
} from '../app/src/learningPathRegions.ts';
import {
  STORAGE_KEY_PATH_MEMORY,
  readPathMemory,
  rememberPath,
} from '../app/src/learningPathScroll.ts';
import { PYTHON_LESSONS } from '../app/src/data/pythonLessonsData.ts';

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  FAIL ${name}\n       ${error.message}`);
  }
}

async function checkAsync(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  FAIL ${name}\n       ${error.message}`);
  }
}

/** The session store shape the module uses, with an optional failing mode. */
function fakeStore({ broken = false } = {}) {
  const data = new Map();
  return {
    getItem(key) {
      if (broken) throw new Error('blocked');
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      if (broken) throw new Error('blocked');
      data.set(key, String(value));
    },
    removeItem(key) {
      data.delete(key);
    },
    clear() {
      data.clear();
    },
    key() {
      return null;
    },
    get length() {
      return data.size;
    },
    data,
  };
}

const registryIds = PYTHON_LESSONS.map((lesson) => lesson.id);
const ids = (nodes) => nodes.map((node) => node.lesson.id);
const states = (nodes) => nodes.map((node) => node.state);

check('the path is the whole registry, in its order, exactly once', () => {
  const nodes = buildLearningPath({ verified: {} });
  assert.equal(nodes.length, PYTHON_LESSONS.length);
  assert.equal(nodes.length, 97, 'the count the curriculum facts print');
  assert.deepEqual(ids(nodes), registryIds, 'no sorted, filtered or reordered copy');
  assert.equal(new Set(ids(nodes)).size, 97, 'no duplicate platform');
  assert.deepEqual(pathSummary(nodes), { done: 0, total: 97 });
});

check('districts are the curriculum tracks, with the module subjects split out', () => {
  const nodes = buildLearningPath({ verified: {} });
  const districts = pathDistricts(nodes);
  assert.equal(districts.length, 21);
  assert.deepEqual(
    districts.map((district) => district.count),
    [16, 6, 2, 3, 3, 6, 3, 3, 2, 1, 1, 1, 16, 7, 3, 3, 7, 5, 5, 3, 1]
  );
  assert.equal(
    districts.reduce((sum, district) => sum + district.count, 0),
    97,
    'every lesson belongs to exactly one district'
  );
  assert.deepEqual(
    districts.map((district) => district.short).slice(0, 4),
    ['Python', 'Ramp', 'S0', '00']
  );
  assert.deepEqual(
    districts.slice(-3).map((district) => district.short),
    ['06 lab', '07 lab', '08 lab']
  );
  assert.equal(districts[0].firstLessonId, 'P.1');
  assert.equal(districts[districts.length - 1].lastLessonId, 'EX.08-capstones.T3.07a');
  // The 50 module rows are nine subject districts, not one anonymous "modules" pile.
  assert.equal(districts.filter((district) => district.key.startsWith('modules:')).length, 9);
});

check('the registry order and the district runs agree with every node', () => {
  const nodes = buildLearningPath({ verified: {} });
  for (let index = 1; index < nodes.length; index += 1) {
    const previous = nodes[index - 1];
    const node = nodes[index];
    const sameDistrict = node.district === previous.district;
    assert.equal(
      node.indexInDistrict,
      sameDistrict ? previous.indexInDistrict + 1 : 0,
      `indexInDistrict at ${node.lesson.id}`
    );
    if (sameDistrict) {
      assert.equal(node.districtLabel, previous.districtLabel);
    }
  }
});

check('all five regions exist and every landmark belongs to its region', () => {
  const nodes = buildLearningPath({ verified: {} });
  const regions = new Set(nodes.map((node) => node.region));
  assert.deepEqual([...regions].sort(), [
    'cad',
    'electronics',
    'mathematics',
    'programming',
    'robotics',
  ]);
  for (const node of nodes) {
    const pool = LANDMARK_POOLS[node.region];
    assert.ok(pool.length > 0, `${node.region} has a landmark pool`);
    assert.ok(
      pool.includes(node.landmark),
      `${node.lesson.id} (${node.region}) raised ${node.landmark}, outside its pool`
    );
  }
  const landmarks = new Set(nodes.map((node) => node.landmark));
  assert.ok(landmarks.size >= 13, `a varied city, got ${landmarks.size} structures`);
});

check('a new lesson is assigned by its region without touching the page', () => {
  const nodes = buildLearningPath({ verified: {} });
  for (const node of nodes) {
    assert.equal(
      landmarkFor(node.lesson, { region: node.region, indexInDistrict: node.indexInDistrict }),
      node.landmark,
      `landmarkFor must be deterministic at ${node.lesson.id}`
    );
  }
  assert.equal(
    landmarkFor({ id: 'P.999', title: 'Clamp a sensor reading', track: 'track-p' }, {
      region: 'programming',
      indexInDistrict: 2,
    }),
    'branch-arch',
    'a title keyword inside the region still wins'
  );
  assert.equal(
    landmarkFor({ id: 'EX.01-electronics.T1.99z', title: 'A brand new lab', track: 'modules' }, {
      region: 'electronics',
      indexInDistrict: 1,
    }),
    'power-station',
    'a new module cycles its subject pool'
  );
  assert.equal(landmarkFor({ id: 'X.1', title: 'Nothing familiar', track: 'track-p' }), 'storage-tower');
  assert.equal(regionForTrack('not-a-track'), 'programming');
  assert.equal(regionForTrack(null), 'programming');
  assert.equal(regionForTrack('09-new-subject'), 'programming', 'no invented mapping for 09');
  assert.equal(regionForTrack('01-new-subject'), 'electronics', 'a future track lands by its number');
});

check('module ids resolve to their own subject and region', () => {
  assert.equal(moduleSubjectOf('EX.00-foundations.T1.00a'), '00-foundations');
  assert.equal(moduleSubjectOf('P.1'), null);
  assert.equal(regionForLesson({ id: 'EX.02-mechanics.T1.02a', track: 'modules' }), 'cad');
  assert.equal(regionForLesson({ id: 'EX.01-electronics.T2.01a', track: 'modules' }), 'electronics');
  assert.equal(regionForLesson({ id: 'EX.06-robotics.T3.06b', track: 'modules' }), 'robotics');
  assert.equal(regionForLesson({ id: 'P.3', track: 'track-p' }), 'programming');
  assert.equal(tierOf({ id: 'EX.00-foundations.T2.00c', track: 'modules' }), 2);
  assert.equal(tierOf({ id: 'P.3', track: 'track-p' }), null);
  const nodes = buildLearningPath({ verified: {} });
  const exercise = nodes.find((node) => node.lesson.id === 'EX.05-control.T3.05c');
  assert.equal(exercise.tier, 3);
  assert.equal(exercise.region, 'mathematics');
  assert.equal(exercise.districtShort, '05 lab');
});

// Nothing is gated any more: the map is open, so the only states are the current stop, every other
// stop as available, and completed once a lesson is verified.
check('with no progress: current first, every other stop available across all 97', () => {
  const nodes = buildLearningPath({ verified: {} });
  assert.deepEqual(states(nodes).slice(0, 3), ['current', 'available', 'available']);
  assert.ok(states(nodes).every((state) => state !== 'locked'));
  assert.equal(nodes[0].action.label, 'Start lesson');
  assert.equal(nodes[1].action.kind, 'start');
  assert.equal(nodes[2].action.kind, 'start');
  assert.equal(nodes[2].prerequisite, null);
  assert.equal(nodes[nodes.length - 1].prerequisite, null);
  assert.equal(nodes[0].prerequisite, null);
});

check('progress in the middle of the curriculum moves the window there', () => {
  const half = new Set(registryIds.slice(0, 50));
  const verified = Object.fromEntries([...half].map((id) => [id, true]));
  const nodes = buildLearningPath({ verified });
  assert.equal(nodes[49].state, 'completed');
  assert.equal(nodes[50].state, 'current');
  assert.equal(nodes[51].state, 'available');
  assert.equal(nodes[52].state, 'available');
  assert.deepEqual(pathSummary(nodes), { done: 50, total: 97 });
  const districts = pathDistricts(nodes);
  assert.equal(districts[0].done, 16, 'the Python district is complete');
  assert.equal(districts[0].count, 16);
  // The first fifty rows end inside the foundations lab district, which reports its own count.
  assert.equal(districts[11].done, 1, 'the capstone district is complete at row 47');
  assert.equal(districts[12].done, 3, 'three foundations labs are inside the verified prefix');
  assert.equal(districts[12].count, 16);
});

check('all verified completes the whole path and locks nothing', () => {
  const verified = Object.fromEntries(registryIds.map((id) => [id, true]));
  const nodes = buildLearningPath({ verified });
  assert.ok(nodes.every((node) => node.state === 'completed'));
  assert.ok(nodes.every((node) => node.action.kind === 'review'));
  assert.deepEqual(pathSummary(nodes), { done: 97, total: 97 });
  assert.ok(pathDistricts(nodes).every((district) => district.done === district.count));
});

check('the last opened lesson only turns the current node into Continue', () => {
  const nodes = buildLearningPath({ verified: { 'P.1': true }, lastLessonId: 'P.2' });
  assert.equal(nodes[1].action.kind, 'continue');
  assert.equal(nodes[2].action.label, 'Start lesson');
});

check('an explicit slice still renders in the order it is given', () => {
  const nodes = buildLearningPath({ verified: {}, lessonIds: ['P.1', 'P.999', 'P.2'] });
  assert.deepEqual(ids(nodes), ['P.1', 'P.2']);
  assert.deepEqual(states(nodes), ['current', 'available']);
});

check('the desktop layout is an island chain over every row', () => {
  const points = layoutPath(97, { columns: 3 });
  assert.equal(points.length, 97);
  assert.equal(pathRows(97, 3), 33);
  const near = (actual, expected) => Math.abs(actual - expected) < 1e-9;
  // Each row is a shelf that is narrower than the page and sways off centre, so the road winds
  // between islands instead of stepping down three columns.
  assert.ok(
    points.every((point) => point.x >= 7 && point.x <= 93),
    'every platform stays inside the island margin'
  );
  assert.ok(
    new Set(points.map((point) => point.x.toFixed(2))).size > 40,
    'the shelves do not repeat one column triple'
  );
  for (let row = 0; row < 33; row += 1) {
    const shelf = points.filter((point) => point.row === row);
    assert.ok(
      shelf.every((point) => point.y >= (row / 33) * 100 && point.y <= ((row + 1) / 33) * 100),
      `row ${row} keeps its platforms inside its own band`
    );
  }
  // The compact grid is one option away, and it is the arithmetic the old board used.
  const grid = layoutPath(97, { columns: 3, meander: 0 });
  assert.ok(grid.slice(0, 3).every((point, index) => near(point.x, [100 / 6, 50, 500 / 6][index])));
  assert.ok(grid.slice(3, 6).every((point, index) => near(point.x, [500 / 6, 50, 100 / 6][index])));
  assert.ok(points.every((point, index) => index === 0 || point.y >= points[index - 1].y));
  assert.equal(new Set(points.map((point) => point.y)).size, 33, 'one y per row');
  assert.ok(points[3].y > points[2].y, 'the next row starts below the first');
  assert.ok(Math.abs(points[0].y - 100 / 66) < 1e-9, 'half a row above the first platform');
  assert.ok(Math.abs(points[96].y - ((32 + 0.5) / 33) * 100) < 1e-9);
  const road = pathD(points);
  assert.equal((road.match(/ C /g) ?? []).length, 96, 'one curve per pair');
  assert.equal(layoutPath(0).length, 0);
  assert.equal(pathD([]), '');
});

check('a phone is one platform per row for the whole curriculum', () => {
  const points = layoutPath(97, { columns: 1 });
  assert.equal(pathRows(97, 1), 97);
  // The street is inset from the edge by enough to hold a 64vw label beside every platform.
  assert.deepEqual(points.slice(0, 4).map((point) => point.x), [36, 64, 36, 64]);
  assert.ok(points.every((point, index) => index === 0 || point.y > points[index - 1].y));
  assert.equal(points[0].side, 'left');
  // Ninety-seven is odd, so the last row is an even row and leans left like the first.
  assert.equal(points[96].side, 'left');
  assert.equal(points[95].side, 'right');
});

check('district-aware rows give every band a clean top edge', () => {
  const nodes = buildLearningPath({ verified: {} });
  const districts = pathDistricts(nodes);
  const points = layoutPath(97, {
    columns: 3,
    groups: districts.map((district) => district.count),
  });
  assert.equal(points.length, 97);
  const rows = points[points.length - 1].row + 1;
  assert.equal(rows, 39, 'a district that ends mid-row leaves the rest of the row open');

  let expectedRow = 0;
  for (const district of districts) {
    const first = points[district.first];
    const last = points[district.last];
    assert.equal(first.row, expectedRow, `${district.short} starts on a fresh row`);
    assert.equal(last.row, expectedRow + Math.ceil(district.count / 3) - 1);
    assert.ok(
      points
        .slice(district.first, district.last + 1)
        .every((point) => point.row >= first.row && point.row <= last.row),
      `${district.short} owns only its own rows`
    );
    expectedRow = last.row + 1;
  }
  assert.equal(expectedRow, rows);

  // The bands now tile the world: every seam is the previous band's end, with no overlap.
  let seam = 0;
  for (const district of districts) {
    const band = bandForRows(
      points[district.first].row,
      points[district.last].row,
      rows
    );
    assert.ok(Math.abs(band.top - seam) < 1e-9, `${district.short} band starts at the last seam`);
    seam = band.top + band.height;
  }
  assert.ok(Math.abs(seam - 100) < 1e-9, 'the last band reaches the bottom of the world');

  // A district's short last row still gets a whole row and a centred platform, not a half-row stub.
  // Python has sixteen nodes: five full rows and P.M alone on the sixth.
  assert.equal(points[15].x, 50);
  assert.equal(points[15].row, 5);
  assert.throws(() => layoutPath(5, { columns: 3, groups: [2, 2] }), /cover 4 nodes/);
});

check('a district band covers exactly the rows it owns', () => {
  const first = bandForRows(0, 0, 33);
  const last = bandForRows(32, 32, 33);
  assert.ok(Math.abs(first.top - 0) < 1e-9);
  assert.ok(Math.abs(first.height - 100 / 33) < 1e-9);
  assert.ok(Math.abs(last.top + last.height - 100) < 1e-9);
  const rows = Array.from({ length: 33 }, (_, row) => bandForRows(row, row, 33));
  assert.ok(Math.abs(rows.reduce((sum, band) => sum + band.height, 0) - 100) < 1e-6);
  assert.deepEqual(bandForRows(0, 0, 1), { top: 0, height: 100 });
});

check('the scroll memory round-trips and survives a blocked store', () => {
  const store = fakeStore();
  assert.deepEqual(readPathMemory(store), { y: 0, selectedId: null });
  assert.deepEqual(rememberPath({ y: 812.6, selectedId: 'P.3' }, store), {
    y: 813,
    selectedId: 'P.3',
  });
  assert.deepEqual(readPathMemory(store), { y: 813, selectedId: 'P.3' });
  assert.deepEqual(rememberPath({ y: 12 }, store), { y: 12, selectedId: 'P.3' });
  assert.ok(store.data.has(STORAGE_KEY_PATH_MEMORY));

  store.setItem(STORAGE_KEY_PATH_MEMORY, JSON.stringify({ y: -40, selectedId: 7 }));
  assert.deepEqual(readPathMemory(store), { y: 0, selectedId: null });
  store.setItem(STORAGE_KEY_PATH_MEMORY, 'not json');
  assert.deepEqual(readPathMemory(store), { y: 0, selectedId: null });

  const broken = fakeStore({ broken: true });
  assert.deepEqual(readPathMemory(broken), { y: 0, selectedId: null });
  assert.doesNotThrow(() => rememberPath({ y: 20, selectedId: 'P.1' }, broken));
  assert.deepEqual(rememberPath({ y: 20, selectedId: 'P.1' }, broken), {
    y: 20,
    selectedId: 'P.1',
  });
  assert.deepEqual(rememberPath({ y: 5 }, null), { y: 5, selectedId: null });
});

// --- the diorama -------------------------------------------------------------------------------
// The page stopped laying the path down as a long scrolling column: it is now one fixed frame of
// interlocking plateaus with a single road crossing them, and these pin that composition.

check('the galaxy is one continuous arm of four constellation stretches', () => {
  const nodes = buildLearningPath({ verified: {} });
  const world = buildArchipelago(pathDistricts(nodes), { width: 1400 });

  // Four tracks, as the curriculum has regions: programming, electronics+cad, robotics,
  // mathematics. They are stretches of one arm, and each track starts its own image; a track with
  // more than 30 stops continues onto another image (mathematics has 32, so this is five images).
  assert.equal(world.islands.length, 5);
  assert.ok(
    world.islands.every((island) => island.count > 0 && island.count <= 30),
    'an image carries more than 30 stops'
  );
  const imagesByTrack = new Map();
  for (const island of world.islands) {
    const images = imagesByTrack.get(island.track) ?? [];
    images.push(island);
    imagesByTrack.set(island.track, images);
  }
  assert.equal(imagesByTrack.size, 4, 'an image mixes two tracks');
  for (const images of imagesByTrack.values()) {
    const total = images.reduce((sum, island) => sum + island.count, 0);
    assert.equal(images.length, Math.ceil(total / 30), 'a track does not start on a fresh image');
    images.slice(0, -1).forEach((island) => {
      assert.equal(island.count, 30, 'only a track\'s last image may be short');
    });
    for (const island of images) {
      for (const node of island.nodes) {
        assert.ok(
          node.lesson >= island.first && node.lesson <= island.last,
          'a stop is labelled outside its image'
        );
      }
    }
  }
  // A track's images run consecutively: no other track's image sits between them.
  const trackOrder = world.islands.map((island) => island.track);
  assert.deepEqual(trackOrder, [...trackOrder].sort((a, b) => a - b));
  // The road is a roadtrip now: lanes across the map joined by hairpins, so the frame is as tall as
  // the number of stops needs and scrolls. Pin the bounds rather than a single laptop height.
  assert.ok(world.height >= 900, `a roadtrip of 97 stops should outgrow one screen, got ${world.height}`);
  assert.ok(world.height <= 2600, `frame should stay a map, not a column, got ${world.height}`);
  assert.equal(world.points.length, nodes.length);

  for (const point of world.points) {
    assert.ok(point.x >= 0 && point.x <= world.width, 'a stop leaves the frame horizontally');
    assert.ok(point.y >= 0 && point.y <= world.height, 'a stop leaves the frame vertically');
  }

  // One arm, evenly walked: consecutive stops sit at comparable spacing, so there is no 300 px warp
  // lane between constellations and no pile-up inside one.
  const gaps = [];
  for (let index = 1; index < world.points.length; index += 1) {
    const a = world.points[index - 1];
    const b = world.points[index];
    gaps.push(Math.hypot(b.x - a.x, b.y - a.y));
  }
  const shortest = Math.min(...gaps);
  const longest = Math.max(...gaps);
  assert.ok(shortest >= 40, `stops pile up on each other: ${shortest.toFixed(1)} px apart`);
  // Stops are spaced by arc length along the road, so the chord between two of them is shortest
  // across a hairpin (the road bulges away from the straight line) and can run past the arc gap.
  assert.ok(longest <= 175, `the road jumps between stops: ${longest.toFixed(1)} px in one step`);

  // The arm always turns. A long straight run would show up as a window of six stops whose heading
  // barely changes; a galaxy arm curves through every stretch of itself.
  let straights = 0;
  let turned = 0;
  let previous = null;
  for (let index = 3; index < world.points.length; index += 3) {
    const a = world.points[index - 3];
    const b = world.points[index];
    const heading = Math.atan2(b.y - a.y, b.x - a.x);
    if (previous !== null) {
      let turn = Math.abs(heading - previous);
      if (turn > Math.PI) turn = Math.PI * 2 - turn;
      turned += turn;
      if (turn < 0.02) straights += 1;
    }
    previous = heading;
  }
  // A roadtrip is straights joined by turns: the lanes are meant to be straight runs, and the
  // hairpin at each edge has to carry the road onto the next lane. Both must be present.
  assert.ok(turned > Math.PI * 3, `the route hardly curves: ${turned.toFixed(2)} rad of turning`);
  assert.ok(straights >= 2, `no straight lane on the route: ${straights} straight windows`);
});

check('every star sits in its own constellation, once, at its own lesson index', () => {
  const nodes = buildLearningPath({ verified: {} });
  const world = buildArchipelago(pathDistricts(nodes), { width: 1400 });

  const seen = new Set();
  let total = 0;
  for (const island of world.islands) {
    for (const point of island.nodes) {
      total += 1;
      assert.ok(typeof point.lesson === 'number', 'a plateau node lost its lesson index');
      assert.ok(!seen.has(point.lesson), `lesson ${point.lesson} appears on two plateaus`);
      seen.add(point.lesson);
      assert.ok(point.x >= 0 && point.x <= island.w, `node escapes ${island.key} horizontally`);
      assert.ok(point.y >= 0 && point.y <= island.h, `node escapes ${island.key} vertically`);
    }
  }

  // A region owns stops scattered through the curriculum, so the plateau's own list is not a run:
  // every lesson must still be placed exactly once, and that is the property the page relies on.
  assert.equal(total, nodes.length);
  assert.deepEqual([...seen].sort((a, b) => a - b), nodes.map((_, index) => index));
});

check('the route is one chain through every constellation, staying inside the frame', () => {
  const nodes = buildLearningPath({ verified: {} });
  const world = buildArchipelago(pathDistricts(nodes), { width: 1400 });

  assert.equal(world.points.length, nodes.length);
  assert.ok(world.road.startsWith('M'), 'the road path is empty');

  for (const point of world.points) {
    assert.ok(point.x >= 0 && point.x <= world.width, 'the road leaves the frame horizontally');
    assert.ok(point.y >= 0 && point.y <= world.height, 'the road leaves the frame vertically');
  }

  // The road walks the plateaus in order, one traversal each — the serpentine the reference draws —
  // rather than jumping between regions because the curriculum alternates them.
  let cursor = 0;
  for (const island of world.islands) {
    const slice = world.points.slice(cursor, cursor + island.nodes.length);
    assert.equal(slice.length, island.nodes.length);
    for (let index = 0; index < slice.length; index += 1) {
      const point = slice[index];
      const node = island.nodes[index];
      assert.ok(Math.abs(point.x - (island.left + node.x)) <= 1.5, 'the road does not pass through its stops');
      assert.ok(Math.abs(point.y - (island.top + node.y)) <= 1.5, 'the road does not pass through its stops');
    }
    cursor += island.nodes.length;
  }
});

check('every map image carries at most thirty chips', () => {
  const districts = pathDistricts(buildLearningPath({ verified: {} }));
  const pages = pathPages(districts, 30);
  assert.equal(pages.length, 4, 'ninety-seven stops split into four balanced images');
  assert.equal(pages.reduce((sum, page) => sum + page.count, 0), 97);
  // The three scored viewports: the world is built at each, and the first band is the image the
  // sample sees. Chips are both the stop chips the DOM draws (points) and the pads the canvas
  // paints (chips); neither may exceed thirty in the whole image or in its first band.
  const views = [
    { width: 1440, compact: false, minHeight: 900, band: 840 },
    { width: 800, compact: false, minHeight: 1024, band: 553 },
    { width: 390, compact: true, minHeight: 0, band: 381 },
  ];
  for (const page of pages) {
    assert.ok(page.count <= 30, `page at ${page.first} carries ${page.count} stops`);
    for (const view of views) {
      const world = buildArchipelago(page.districts, {
        width: view.width,
        compact: view.compact,
        minHeight: view.minHeight,
      });
      assert.ok(world.points.length <= 30, 'the image draws more than thirty stop chips');
      assert.ok(world.chips.length <= 30, 'the image paints more than thirty pads');
      assert.ok(
        world.points.filter((point) => point.y <= view.band).length <= 30,
        'the first band shows more than thirty stop chips'
      );
      assert.ok(
        world.chips.filter((chip) => chip.y <= view.band).length <= 30,
        'the first band paints more than thirty pads'
      );
    }
  }
  // The sampler itself: chips on a straight road are equally spaced, with equal margins at both
  // ends, so a page can never crowd its last bend.
  const straight = Array.from({ length: 21 }, (_, index) => ({ x: index * 100, y: 0 }));
  const chips = roadChips(straight);
  assert.ok(chips.length <= 30);
  const gaps = chips.slice(1).map((chip, index) => chip.x - chips[index].x);
  const head = chips[0].x;
  const tail = 2000 - chips[chips.length - 1].x;
  assert.ok(Math.abs(head - tail) <= 0.01, 'chips are not centred on the road');
  assert.ok(Math.max(...gaps) - Math.min(...gaps) <= 0.01, 'chips are not equally spaced');
});

check('phones get the stacked chain instead of the galaxy', () => {
  const nodes = buildLearningPath({ verified: {} });
  const world = buildArchipelago(pathDistricts(nodes), { width: 390, compact: true });

  assert.equal(world.islands.length, pathDistricts(nodes).length);
  assert.ok(world.height > 4000, 'the stacked chain should scroll');
  assert.equal(world.points.length, nodes.length);
  for (let index = 1; index < world.islands.length; index += 1) {
    assert.ok(
      world.islands[index].top >= world.islands[index - 1].top + world.islands[index - 1].h - 1,
      'stacked islands overlap'
    );
  }
});

check('district plates ride the road under the learning path', () => {
  const island = {
    index: 0,
    track: 0,
    key: 'programming',
    label: 'Python',
    short: 'Python',
    region: 'programming',
    regions: ['programming'],
    left: 0,
    top: 0,
    w: 1200,
    h: 400,
    labelAnchor: 'tl',
    labelAt: { x: 0, y: 0 },
    first: 0,
    last: 2,
    count: 3,
    done: 0,
    nodes: [
      { x: 0, y: 100, lesson: 0 },
      { x: 400, y: 100, lesson: 1 },
      { x: 800, y: 100, lesson: 2 },
    ],
  };
  const stamps = plateStamps(island, 300);
  // The first plate starts at the track's first stop and repeats at the sampler's spacing, so the
  // painted street is under every dash rather than near it.
  assert.deepEqual(stamps.map((stamp) => stamp.x), [0, 300, 600]);
  assert.ok(stamps.every((stamp) => stamp.y === 100));
  assert.ok(stamps.every((stamp) => Math.abs(stamp.angle) < 1e-9));
  // The mirrored rhythm alternates, so a lane shows the district from both approaches instead of
  // repeating one facade.
  assert.deepEqual(stamps.map((stamp) => stamp.mirror), [false, true, false]);

  // A lane running right-to-left is folded and mirrored, never turned half a turn: the artwork's
  // rooftops stay at the top instead of hanging from the ceiling.
  const back = {
    ...island,
    nodes: [
      { x: 800, y: 100, lesson: 0 },
      { x: 400, y: 100, lesson: 1 },
      { x: 0, y: 100, lesson: 2 },
    ],
  };
  const folded = plateStamps(back, 300);
  assert.deepEqual(folded.map((stamp) => stamp.x), [800, 500, 200]);
  assert.ok(
    folded.every((stamp) => Math.abs(stamp.angle) < 1e-9),
    'a left-going lane was rotated half a turn'
  );
  assert.deepEqual(folded.map((stamp) => stamp.mirror), [true, false, true]);

  // A track with a single stop has no segment to walk, but it still gets its district: one plate
  // on the stop itself, with its street lying east-west under the trail.
  const lonely = { ...island, nodes: [{ x: 500, y: 200, lesson: 0 }] };
  const only = plateStamps(lonely, 300);
  assert.equal(only.length, 1);
  assert.deepEqual([only[0].x, only[0].y, only[0].angle, only[0].mirror], [500, 200, 0, false]);
});

// --- developer mode ----------------------------------------------------------------------------
// The editor is a document of overrides, not a second map: these pin the rules that decide what a
// link means, what a picture may contain, and that a layout with nothing in it is the old city.

check('developer links reorder the trail without losing a stop', () => {
  const ids = ['a', 'b', 'c', 'd', 'e'];
  assert.deepEqual(routeOrder(ids, []), ids, 'no links keeps the curriculum order');

  const joined = connectNodes(emptyLayout(), 'c', 'a');
  const order = routeOrder(ids, joined.links);
  assert.equal(order.length, ids.length);
  assert.equal(order.indexOf('a'), order.indexOf('c') + 1, 'A must follow C');

  // A chain is walked end to end; the stops no link mentions keep their place.
  const chain = connectNodes(connectNodes(joined, 'a', 'e'), 'e', 'b');
  assert.deepEqual(routeOrder(ids, chain.links), ['c', 'a', 'e', 'b', 'd']);
  assert.equal(routeOrder(ids, chain.links).length, ids.length, 'a stop fell off the trail');

  // A link naming a stop this map does not have is ignored rather than creating a gap.
  assert.equal(routeOrder(['a', 'b'], [{ from: 'a', to: 'z', bow: 0 }]).length, 2);
});

check('a stop has one follower, and a loop is refused', () => {
  const layout = connectNodes(connectNodes(emptyLayout(), 'a', 'b'), 'b', 'c');
  const rerouted = connectNodes(layout, 'a', 'd');
  assert.deepEqual(
    rerouted.links.map((link) => [link.from, link.to]),
    [['b', 'c'], ['a', 'd']],
    'connecting a second follower must replace the first, not branch the one road'
  );
  assert.match(connectProblem(layout.links, 'c', 'a') ?? '', /loop/);
  assert.equal(connectProblem(rerouted.links, 'c', 'a'), null, 'a dead end is not a loop');
  assert.equal(connectProblem(rerouted.links, 'a', 'a'), 'A stop cannot follow itself.');
  assert.equal(connectNodes(rerouted, 'a', 'd'), rerouted, 'a duplicate link must change nothing');

  // A link to a stop that already has a feeder moves the feeder instead of doubling it.
  const moved = connectNodes(rerouted, 'd', 'c');
  assert.deepEqual(
    moved.links.map((link) => [link.from, link.to]),
    [['a', 'd'], ['d', 'c']],
    'a link into d must survive d gaining a follower'
  );
  const welded = connectNodes(connectNodes(emptyLayout(), 'x', 'b'), 'a', 'b');
  assert.deepEqual(welded.links.map((link) => [link.from, link.to]), [['a', 'b']]);
});

check('a layout is clamped, filtered and never trusts its input', () => {
  const clean = sanitizeLayout({
    version: 1,
    curve: 9,
    updatedAt: '2026-01-01T00:00:00.000Z',
    nodes: {
      a: { x: 0.5, y: 1.2 },
      b: { x: 3, y: 0 },
      c: { x: 'no', y: 1 },
      d: { x: Number.POSITIVE_INFINITY, y: 0 },
    },
    links: [
      { from: 'a', to: 'a' },
      { from: 'a', to: 'b', bow: 9 },
      { from: 'a', to: 'c' },
      { from: 'b', to: 'c' },
    ],
    art: {
      programming: { src: 'https://example.com/city.jpg', streetCentre: 0.5 },
      mathematics: { src: 'data:image/jpeg;base64,AAAA', streetCentre: 0.95 },
    },
  });
  assert.equal(clean.curve, 2, 'curvature must be clamped to the slider');
  assert.deepEqual(Object.keys(clean.nodes), ['a']);
  assert.deepEqual(clean.nodes.a, { x: 0.5, y: 1.2 });
  assert.deepEqual(
    clean.links.map((link) => [link.from, link.to]),
    [['a', 'b'], ['b', 'c']],
    'a second follower must be dropped on read'
  );
  assert.equal(clean.links[0].bow, 1);
  assert.equal(clean.art.programming, undefined, 'a remote picture must not ride in the document');
  assert.ok(clean.art.mathematics, 'an uploaded picture survives');
  assert.equal(clean.art.mathematics.streetCentre, 0.8, 'the street centre is clamped to its range');

  // Junk and a document from a newer build fall back to the generated city, not to a crash.
  assert.equal(sanitizeLayout('nope').curve, 1);
  assert.deepEqual(sanitizeLayout('nope').nodes, {});
  assert.equal(sanitizeLayout(null).version, 1);
});

check('moving and resetting a stop is reversible', () => {
  const width = 1000;
  let layout = moveNode(emptyLayout(), 'P.1', 250, 400, width);
  assert.deepEqual(layout.nodes['P.1'], { x: 0.25, y: 0.4 });
  assert.equal(setCurve(layout, 0.25).curve, 0.25);
  layout = resetNode(layout, 'P.1');
  assert.equal(layout.nodes['P.1'], undefined);
  // Out-of-frame coordinates are clamped to the document's bounds, never stored as a stop the
  // generator would have to draw outside the map.
  assert.deepEqual(moveNode(emptyLayout(), 'P.1', 2000, -20, width).nodes['P.1'], { x: 1, y: 0 });
});

/** Every cubic in a road path, with whether its control points lie on its own chord. */
function parseCubics(path) {
  const numbers = (path.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
  const segments = [];
  let index = 2;
  let end = { x: numbers[0], y: numbers[1] };
  while (index + 5 < numbers.length) {
    const first = { x: numbers[index], y: numbers[index + 1] };
    const second = { x: numbers[index + 2], y: numbers[index + 3] };
    const to = { x: numbers[index + 4], y: numbers[index + 5] };
    segments.push({
      flat:
        Math.hypot(first.x - end.x, first.y - end.y) < 0.01 &&
        Math.hypot(second.x - to.x, second.y - to.y) < 0.01,
    });
    end = to;
    index += 6;
  }
  return segments;
}

check('a developer layout moves stops, reorders the trail and shapes its curve', () => {
  const nodes = buildLearningPath({ verified: {} });
  const districts = pathDistricts(nodes);
  const lessonIds = nodes.map((node) => node.lesson.id);
  const base = buildArchipelago(districts, { width: 1400 });
  const spotOf = (world, lesson) => {
    for (const island of world.islands) {
      const point = island.nodes.find((node) => node.lesson === lesson);
      if (point) return { x: island.left + point.x, y: island.top + point.y };
    }
    return null;
  };
  const design = (extra = {}) => ({
    lessonIds,
    positions: {},
    links: [],
    curve: 1,
    bows: {},
    ...extra,
  });

  // A dragged stop lands where it was dropped, and its neighbours do not move.
  const moved = buildArchipelago(districts, {
    width: 1400,
    design: design({ positions: { [lessonIds[0]]: { x: 0.1, y: 0.08 } } }),
  });
  const dropped = spotOf(moved, 0);
  assert.ok(Math.abs(dropped.x - 140) <= 2, `dropped stop x: ${dropped.x}`);
  assert.ok(Math.abs(dropped.y - 112) <= 2, `dropped stop y: ${dropped.y}`);
  const before = spotOf(base, 1);
  const after = spotOf(moved, 1);
  assert.ok(Math.hypot(before.x - after.x, before.y - after.y) <= 1.5, 'an untouched stop moved');

  // Joining stop 5 → stop 0 walks the trail ... 5, 0 ... rather than the generated order.
  const reordered = buildArchipelago(districts, {
    width: 1400,
    design: design({ links: [{ from: lessonIds[5], to: lessonIds[0], bow: 0 }] }),
  });
  const anchor = spotOf(reordered, 5);
  const joinedStop = spotOf(reordered, 0);
  const anchorIndex = reordered.points.findIndex(
    (point) => Math.hypot(point.x - anchor.x, point.y - anchor.y) <= 1.5
  );
  const joinedIndex = reordered.points.findIndex(
    (point) => Math.hypot(point.x - joinedStop.x, point.y - joinedStop.y) <= 1.5
  );
  assert.ok(anchorIndex >= 0 && joinedIndex >= 0, 'a joined stop is missing from the route');
  assert.equal(joinedIndex, anchorIndex + 1, 'the road does not follow the drawn link');

  // Curvature 0 draws straight chords; a link with a bend is still a curve.
  const straight = buildArchipelago(districts, { width: 1400, design: design({ curve: 0 }) });
  const flat = parseCubics(straight.road);
  assert.ok(flat.length > 50, `straight road has ${flat.length} segments`);
  assert.ok(flat.every((segment) => segment.flat), 'curvature 0 is not a straight road');

  const bowedDesign = {
    ...design({ curve: 0, links: [{ from: lessonIds[0], to: lessonIds[1], bow: 0.8 }] }),
    bows: { [linkKey(lessonIds[0], lessonIds[1])]: 0.8 },
  };
  const bowed = buildArchipelago(districts, { width: 1400, design: bowedDesign });
  // At 0% the road is built segment by segment: one quadratic for the bend, straight lines for
  // everything else. Smoothing the whole path would round the other stretches too, which is exactly
  // the disagreement the setting is supposed to avoid.
  const commands = bowed.road.match(/[A-Z]/g) ?? [];
  assert.equal(
    commands.filter((command) => command === 'Q').length,
    1,
    'the bent link is not a quadratic'
  );
  assert.equal(
    commands.filter((command) => command === 'C').length,
    0,
    'a bent link at 0% smoothed the straight stretches'
  );
  assert.ok(
    commands.filter((command) => command === 'L').length >= flat.length - 2,
    'the chords around a bent link are no longer straight'
  );

  // A link bent to exactly 0 is a straight chord, and it must not switch smoothing on for the
  // whole road: curve 0 with a zero-bend link is still a straight road.
  const zeroBend = buildArchipelago(districts, {
    width: 1400,
    design: {
      ...design({ curve: 0, links: [{ from: lessonIds[0], to: lessonIds[1], bow: 0 }] }),
      bows: { [linkKey(lessonIds[0], lessonIds[1])]: 0 },
    },
  });
  assert.ok(
    parseCubics(zeroBend.road).every((segment) => segment.flat),
    'a zero-bend link made curvature 0 wobble'
  );

  // A bend stored for a pair that is not consecutive on this map (the layout carries every part)
  // must not raise this map's smoothing, which would reshape a road it does not belong to.
  const elsewhere = buildArchipelago(districts, {
    width: 1400,
    design: {
      ...design(),
      bows: { [linkKey(lessonIds[lessonIds.length - 1], lessonIds[0])]: 0.8 },
    },
  });
  assert.equal(elsewhere.road, base.road, 'a bend on another part changed this page');

  // The default road is untouched: no design is byte-identical to the generated curve.
  const same = buildArchipelago(districts, { width: 1400, design: design() });
  assert.equal(same.road, base.road, 'an empty layout must not perturb the generated road');
});

check('a drawn link bends the same way in every direction', () => {
  const right = { from: { x: 100, y: 300 }, to: { x: 900, y: 300 } };
  const left = { from: { x: 900, y: 300 }, to: { x: 100, y: 300 } };
  const down = { from: { x: 300, y: 100 }, to: { x: 300, y: 900 } };
  // The handle and the road share `linkApex`, so the value under the pointer must project back to
  // the slider's value on every heading — not only the rightward links a screenshot happens to show.
  for (const [name, chord] of Object.entries({ right, left, down })) {
    const apex = linkApex(chord.from, chord.to, 0.6).apex;
    assert.ok(
      Math.abs(linkBowAt(chord.from, chord.to, apex) - 0.6) < 0.001,
      `${name}: the bend did not round-trip`
    );
  }
  assert.ok(linkApex(right.from, right.to, 1).apex.y > 300, 'rightward bend lost its side');
  assert.ok(linkApex(left.from, left.to, 1).apex.y < 300, 'a leftward bend must not mirror the road');
  assert.ok(linkApex(down.from, down.to, 1).apex.x < 300, 'a downward bend must not mirror the road');
  assert.equal(linkBowAt(right.from, right.to, { x: 500, y: 300 }), 0);

  const bare = emptyLayout();
  assert.equal(setLinkBow(bare, 'a', 'b', 1), bare, 'bending a link that is not there must not stamp');
});

check('a layout survives storage, and a blocked store is not a crash', () => {
  const store = fakeStore();
  const layout = setCurve(
    moveNode(emptyLayout('2026-01-01T00:00:00.000Z'), 'P.1', 250, 400, 1000),
    0.4
  );
  assert.equal(writeDevLayout(layout, store), null);
  const read = readDevLayout(store);
  assert.equal(read.curve, 0.4);
  assert.deepEqual(read.nodes['P.1'], { x: 0.25, y: 0.4 });

  // A document from a newer build is left alone instead of half-read, and junk falls back.
  store.setItem(DEV_LAYOUT_KEY, JSON.stringify({ version: 2, curve: 0.1 }));
  assert.equal(readDevLayout(store).curve, 1, 'a newer document must not be guessed at');
  store.setItem(DEV_LAYOUT_KEY, '{not json');
  assert.equal(readDevLayout(store).curve, 1);

  // A browser that refuses storage still opens the generated city and reports the failed save.
  assert.equal(readDevLayout(fakeStore({ broken: true })).curve, 1);
  assert.match(writeDevLayout(layout, fakeStore({ broken: true })) ?? '', /too large|storage/i);
  assert.match(writeDevLayout(layout, null) ?? '', /local storage/i);

  // Import and storage agree about the version: a newer file is refused, not half-read.
  assert.equal(parseLayout({ version: 2, curve: 0.1 }), null, 'a newer file was half-read');
  assert.equal(parseLayout({ version: 1, curve: 0.2 })?.curve, 0.2);
  assert.equal(parseLayout('nope'), null);

  // An empty local document is not an override: a visitor must still see the shipped design.
  writeDevLayout(layout, store);
  assert.equal(readDevLayoutResult(store).present, true);
  store.setItem(DEV_LAYOUT_KEY, JSON.stringify(emptyLayout()));
  assert.equal(readDevLayoutResult(store).present, false, 'an empty document hid the shipped map');
});

check('a local copy of shipped backgrounds is stored once, by reference', () => {
  // Four 1600x1000 pictures, the amount a shipped design can carry. A local document used to copy
  // every byte it could see, so the first edit after a shipped design with several backgrounds
  // could not be saved at all.
  const picture = (fill) => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000">' +
      `<rect width="1600" height="1000" fill="${fill}"/>` +
      `<!--${'x'.repeat(900_000)}--></svg>`;
    return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
  };
  const shipped = {
    ...emptyLayout(),
    curve: 0.5,
    nodes: { 'P.1': { x: 0.4, y: 0.3 } },
    art: {
      programming: { src: picture('#111111'), streetCentre: 0.49 },
      electronics: { src: picture('#222222'), streetCentre: 0.49 },
      cad: { src: picture('#333333'), streetCentre: 0.49 },
      robotics: { src: picture('#444444'), streetCentre: 0.49 },
    },
  };
  const local = {
    ...shipped,
    nodes: { 'P.1': { x: 0.1, y: 0.1 } },
    art: {
      ...shipped.art,
      programming: { ...shipped.art.programming, streetCentre: 0.42 },
    },
  };
  assert.ok(
    JSON.stringify(local).length > 4_500_000,
    'the test pictures are too small to stand for a shipped design'
  );
  const compact = compactArt(local, shipped);
  assert.equal(compact.art.programming.src, shippedArtRef('programming'));
  assert.equal(compact.art.programming.streetCentre, 0.42);
  assert.equal(compact.art.electronics.src, shippedArtRef('electronics'));
  const stored = JSON.stringify(compact);
  assert.ok(
    stored.length < 5000,
    `four shipped pictures filled the local document with ${stored.length} chars`
  );
  assert.equal(hasArtReferences(compact), true, 'a stored reference was not recognised');
  assert.equal(hasArtReferences(local), false, 'a full copy looked like a reference');
  assert.equal(hasUnresolvedArtReferences(compact, shipped), false);
  assert.equal(
    hasUnresolvedArtReferences(compact, emptyLayout()),
    true,
    'a reference with no shipped picture was not recognised'
  );
  assert.equal(hasFullShippedArt(local, shipped), true, 'a full copy was not recognised');
  assert.equal(
    hasFullShippedArt(compact, shipped),
    false,
    'a compact document would be rewritten on every load'
  );

  // Resolving hands the page the shipped bytes back, with the local street centre.
  const resolved = resolveArt(compact, shipped);
  assert.equal(resolved.art.programming.src, shipped.art.programming.src);
  assert.equal(resolved.art.programming.streetCentre, 0.42);
  assert.deepEqual(resolved.nodes['P.1'], { x: 0.1, y: 0.1 });

  // An edit before the shipped design lands keeps the raw references it cannot resolve yet.
  const early = keepStoredArt(
    { ...emptyLayout(), nodes: { 'P.1': { x: 0.2, y: 0.2 } } },
    compact
  );
  assert.equal(early.art.programming.src, shippedArtRef('programming'));
  assert.equal(early.art.electronics.src, shippedArtRef('electronics'));
  const replaced = keepStoredArt(
    {
      ...emptyLayout(),
      art: { programming: { src: 'data:image/png;base64,AAAA', streetCentre: 0.5 } },
    },
    compact
  );
  assert.equal(replaced.art.programming.src, 'data:image/png;base64,AAAA');
  assert.equal(
    replaced.art.electronics.src,
    shippedArtRef('electronics'),
    'an early edit forgot a background it did not touch'
  );

  // A changed picture keeps its own bytes, and a removed picture stays removed.
  const changed = {
    ...local,
    art: {
      ...local.art,
      programming: { ...local.art.programming, src: 'data:image/png;base64,AAAA' },
    },
  };
  assert.equal(compactArt(changed, shipped).art.programming.src, 'data:image/png;base64,AAAA');
  const removed = { ...local, art: { ...local.art } };
  delete removed.art.robotics;
  assert.equal(compactArt(removed, shipped).art.robotics, undefined, 'a removed picture came back');

  // A reference names its own region, and one whose picture this build does not ship is dropped.
  assert.equal(
    sanitizeLayout({
      version: 1,
      art: { programming: { src: shippedArtRef('electronics'), streetCentre: 0.5 } },
    }).art.programming,
    undefined
  );
  const withoutShipped = resolveArt(compact, emptyLayout());
  assert.equal(withoutShipped.art.programming, undefined, 'a reference outlived its picture');
  assert.deepEqual(withoutShipped.nodes['P.1'], { x: 0.1, y: 0.1 });
});

check('shipped → local → reset keeps the raw document at every step', () => {
  const picture = (fill) =>
    `data:image/svg+xml;base64,${Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="10"><rect width="16" height="10" fill="${fill}"/></svg>`
    ).toString('base64')}`;
  const shipped = {
    ...emptyLayout(),
    curve: 0.5,
    nodes: { 'P.1': { x: 0.4, y: 0.3 } },
    art: { programming: { src: picture('#111111'), streetCentre: 0.49 } },
  };
  const compact = {
    ...shipped,
    nodes: { 'P.1': { x: 0.1, y: 0.1 } },
    art: { programming: { src: shippedArtRef('programming'), streetCentre: 0.49 } },
  };

  // Before the shipped design arrives, the raw reference is stored but not yet paintable.
  const initial = initialLocalLayout(compact, true);
  assert.equal(initial.stored.art.programming.src, shippedArtRef('programming'));
  assert.equal(initial.shown.art.programming, undefined, 'a reference reached the page as an image');

  // A storage event in that window keeps the raw document instead of compacting against nothing.
  const stored = withStoredDocument(compact, true, null);
  assert.equal(stored.stored.art.programming.src, shippedArtRef('programming'));
  assert.equal(stored.shown.art.programming, undefined);

  // An edit before the fetch keeps the pictures it did not touch.
  const early = withLocalEdit(
    { stored: compact, present: true },
    { ...initial.shown, nodes: { 'P.1': { x: 0.2, y: 0.2 } } },
    null
  );
  assert.equal(early.layout.stored.art.programming.src, shippedArtRef('programming'));

  // An imported document is a whole document, not an edit of the current one. If it names a
  // picture this build does not ship, the reference is preserved as dormant; it is never stripped,
  // and a document whose only design is that reference must not become an accidental Reset.
  const importedUnresolved = {
    ...emptyLayout(),
    nodes: { 'P.1': { x: 0.3, y: 0.2 } },
    art: { robotics: { src: shippedArtRef('robotics'), streetCentre: 0.49 } },
  };
  const imported = withImportedLayout(importedUnresolved, emptyLayout());
  assert.equal(imported.clear, false, 'an unresolved import was treated as Reset');
  assert.equal(imported.layout.present, true);
  assert.equal(imported.layout.stored.art.robotics.src, shippedArtRef('robotics'));
  assert.equal(imported.layout.stored.art.programming, undefined, 'old art was merged into an import');
  assert.equal(imported.write, imported.layout.stored);
  assert.equal(imported.layout.shown.art.robotics, undefined);
  const onlyUnresolved = withImportedLayout(
    { ...emptyLayout(), art: { robotics: { src: shippedArtRef('robotics'), streetCentre: 0.49 } } },
    emptyLayout()
  );
  assert.equal(onlyUnresolved.clear, false, 'a reference-only import erased the document');
  assert.equal(onlyUnresolved.layout.present, true);
  assert.equal(onlyUnresolved.layout.stored.art.robotics.src, shippedArtRef('robotics'));

  // The shipped design resolves the reference without rewriting the already-compact document.
  const after = withShippedLayout({ stored: early.layout.stored, present: true }, shipped);
  assert.equal(after.write, null, 'a compact document was written again on load');
  assert.equal(after.clear, false);
  assert.equal(after.layout.shown.art.programming.src, shipped.art.programming.src);
  assert.deepEqual(after.layout.shown.nodes['P.1'], { x: 0.2, y: 0.2 });

  // A valid but art-less shipped design (the repository's empty template) must not erase the
  // reference: keep it raw and dormant, and show only what can resolve.
  const emptyShipped = withShippedLayout({ stored: compact, present: true }, emptyLayout());
  assert.equal(emptyShipped.clear, false, 'an empty shipped file erased the background');
  assert.equal(emptyShipped.layout.present, true);
  assert.equal(
    emptyShipped.layout.stored.art.programming.src,
    shippedArtRef('programming'),
    'the dormant reference was dropped'
  );
  assert.equal(emptyShipped.layout.shown.art.programming, undefined);

  // A storage event while the reference is dormant must preserve it too; that is the path another
  // tab's write takes, and it must not become an accidental discard.
  const dormantStored = withStoredDocument(compact, true, emptyLayout());
  assert.equal(dormantStored.present, true);
  assert.equal(
    dormantStored.stored.art.programming.src,
    shippedArtRef('programming'),
    'a storage event dropped the dormant reference'
  );
  assert.equal(dormantStored.shown.art.programming, undefined);

  // Giving up the local document is a policy transition too: no raw pictures, and the shipped
  // design becomes the painted one. A browser that refuses the removal reports the failure rather
  // than letting the page pretend the document is gone.
  const discarded = withDiscardedLayout(shipped);
  assert.equal(discarded.clear, true);
  assert.equal(discarded.layout.present, false);
  assert.equal(discarded.layout.stored.art.programming, undefined);
  assert.equal(discarded.layout.shown.art.programming.src, shipped.art.programming.src);
  const blocked = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {
      throw new Error('storage blocked');
    },
  };
  assert.match(
    persistChange(withDiscardedLayout(null), blocked) ?? '',
    /blocks local storage/,
    'a refused discard was reported as success'
  );

  // An edit writes the compact form; the painted form keeps the real image.
  const edited = withLocalEdit(
    { stored: after.layout.stored, present: true },
    { ...after.layout.shown, curve: 0.3 },
    shipped
  );
  assert.equal(edited.layout.stored.art.programming.src, shippedArtRef('programming'));
  assert.equal(edited.write, edited.layout.stored);
  assert.equal(edited.layout.shown.art.programming.src, shipped.art.programming.src);
  assert.equal(edited.layout.shown.curve, 0.3);

  // Reset removes the document and shows the shipped design.
  const reset = withLocalEdit(
    { stored: edited.layout.stored, present: true },
    emptyLayout(),
    shipped
  );
  assert.equal(reset.clear, true);
  assert.equal(reset.write, null);
  assert.equal(reset.layout.present, false);
  assert.deepEqual(reset.layout.shown.nodes['P.1'], { x: 0.4, y: 0.3 });

  // A full-copy document migrates once, and persistence follows clear/write.
  const full = { ...shipped, nodes: { 'P.1': { x: 0.1, y: 0.1 } } };
  const migrated = withShippedLayout({ stored: full, present: true }, shipped);
  assert.equal(migrated.write, migrated.layout.stored, 'the full copy was not migrated');
  assert.equal(migrated.layout.stored.art.programming.src, shippedArtRef('programming'));

  const store = fakeStore();
  assert.equal(persistChange(edited, store), null);
  assert.ok(store.getItem(DEV_LAYOUT_KEY));
  assert.equal(persistChange(reset, store), null);
  assert.equal(store.getItem(DEV_LAYOUT_KEY), null, 'reset did not remove the stored document');
});

check('the shipped layout file is a valid version-1 document', () => {
  const file = JSON.parse(
    readFileSync(new URL('../app/public/learning-path/layout.json', import.meta.url), 'utf8')
  );
  const layout = parseLayout(file);
  assert.ok(layout, 'the shipped file is not a version-1 document');
  assert.equal(layout.version, 1);
  // Emptiness is not the contract: the moment a real design ships, this file is meant to change.
  // The loader tests above cover the empty and missing cases.
});

check('the worker serves the shipped design network-first', () => {
  const worker = readFileSync(new URL('../app/public/sw.js', import.meta.url), 'utf8');
  assert.ok(
    worker.includes("url.pathname.endsWith('/learning-path/layout.json')"),
    'the worker no longer recognises the shipped layout'
  );
  const branch = worker.slice(worker.indexOf("endsWith('/learning-path/layout.json')"));
  assert.ok(
    branch.includes('networkFirst(request)'),
    'the shipped layout is not on the network-first path'
  );
  assert.match(worker, /async function networkFirst\(request\)/, 'networkFirst is gone');
});

await checkAsync('the shipped design loads from the app base, and a local override wins', async () => {
  const shippedDoc = {
    version: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    curve: 0.5,
    nodes: { a: { x: 0.2, y: 0.1 } },
    links: [],
    art: {},
  };
  let requested = '';
  const request = async (url) => {
    requested = url;
    return { ok: true, json: async () => shippedDoc };
  };
  const shipped = await readShippedLayout(request, '/repo/');
  assert.equal(requested, '/repo/learning-path/layout.json');
  assert.equal(shippedLayoutUrl('/repo'), '/repo/learning-path/layout.json');
  assert.equal(shipped.curve, 0.5);
  assert.ok(hasDesign(shipped), 'a moved stop must count as a design');

  // The whole precedence rule in one place: local first, shipped for everyone else, and an empty
  // local document must not hide the shipped map.
  assert.equal(effectiveLayout(setCurve(emptyLayout(), 0), true, shipped).curve, 0, 'local lost');
  assert.equal(effectiveLayout(emptyLayout(), false, shipped).curve, 0.5, 'shipped did not apply');
  assert.equal(
    effectiveLayout(emptyLayout(), true, shipped).curve,
    0.5,
    'an empty local document hid the shipped map'
  );

  // A missing file, a newer document and an offline request are all the generated city.
  const missing = async () => ({ ok: false, json: async () => ({}) });
  const invalid = async () => ({ ok: true, json: async () => ({ version: 2 }) });
  const emptyFile = async () => ({ ok: true, json: async () => ({ version: 1 }) });
  assert.equal((await readShippedLayoutResult(missing, '/repo/')).ok, false);
  assert.equal((await readShippedLayoutResult(invalid, '/repo/')).ok, false);
  assert.equal(
    (await readShippedLayoutResult(emptyFile, '/repo/')).ok,
    true,
    'a deliberately empty shipped file was treated as a failed read'
  );
  const referenced = async () => ({
    ok: true,
    json: async () => ({
      version: 1,
      art: { programming: { src: shippedArtRef('programming'), streetCentre: 0.5 } },
    }),
  });
  assert.equal(
    (await readShippedLayout(referenced, '/repo/')).art.programming,
    undefined,
    'a shipped file handed a reference to the plate'
  );
  const offline = async () => {
    throw new Error('offline');
  };
  assert.equal((await readShippedLayout(missing, '/')).curve, 1);
  assert.equal((await readShippedLayout(invalid, '/')).curve, 1);
  assert.equal((await readShippedLayout(offline, '/')).curve, 1);
});

console.log(`\nlearning path: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
