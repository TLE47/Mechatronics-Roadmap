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

console.log(`\nlearning path: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
