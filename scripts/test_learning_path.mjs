#!/usr/bin/env node
/**
 * The Lessons page's pure halves (`scripts/test_learning_path.mjs`).
 *
 * `learningPath.ts` builds the whole registry as 97 rows in 21 parts over three groups, derives
 * the three states and the action words, and filters the rows for search; `learningPathScroll.ts`
 * remembers where the learner left the list. None needs React or a browser, so both are pinned
 * here — including the inputs a browser suite cannot arrange on purpose (a blocked session
 * store, an all-verified curriculum, a track and a module subject this build has never seen).
 *
 * Run: node --experimental-strip-types scripts/test_learning_path.mjs (`npm run test:learning-path`)
 */

import assert from 'node:assert/strict';
import {
  PATH_GROUPS,
  buildLearningPath,
  filterPathLessons,
  lessonSearchText,
  moduleSubjectOf,
  pathDistricts,
  pathSummary,
  shortLessonId,
  stateLabel,
  tierOf,
} from '../app/src/learningPath.ts';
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
const idsOf = (nodes) => nodes.map((node) => node.lesson.id);
const statesOf = (nodes) => nodes.map((node) => node.state);

const EXPECTED_KEYS = [
  'track-p',
  'ramp',
  'stage-0',
  '00-foundations',
  '01-electronics-and-power',
  '02-mechanics-kinematics-dynamics',
  '03-sensors-and-actuators',
  '04-embedded-and-realtime',
  '05-control-and-estimation',
  '06-robotics-and-autonomy',
  '07-systems-hil-and-production',
  '08-capstone-projects',
  'modules:00-foundations',
  'modules:01-electronics',
  'modules:02-mechanics',
  'modules:03-sensors',
  'modules:04-embedded',
  'modules:05-control',
  'modules:06-robotics',
  'modules:07-systems',
  'modules:08-capstones',
];
const EXPECTED_COUNTS = [16, 6, 2, 3, 3, 6, 3, 3, 2, 1, 1, 1, 16, 7, 3, 3, 7, 5, 5, 3, 1];

/** A minimal fake registry row for the extensibility checks. */
function fakeLesson(id, track, title = `Lesson ${id}`) {
  return {
    id,
    track,
    title,
    goal: `Goal for ${title}.`,
    requirements: [],
    instructorTestSummary: [],
    ideas: ['synthetic idea'],
    readerPath: '',
    starterCode: '',
    hints: [],
    path: '',
  };
}

check('the path is the whole registry, in its order, exactly once', () => {
  const nodes = buildLearningPath({ verified: {} });
  assert.equal(nodes.length, PYTHON_LESSONS.length);
  assert.equal(nodes.length, 97, 'the count the header prints');
  assert.deepEqual(idsOf(nodes), registryIds, 'no sorted, filtered or reordered copy');
  assert.equal(new Set(idsOf(nodes)).size, 97, 'no duplicate lesson');
  assert.deepEqual(pathSummary(nodes), { done: 0, total: 97 });
  assert.deepEqual(
    nodes.map((node) => node.index),
    Array.from({ length: 97 }, (_, index) => index + 1),
    'rows are numbered 1..97'
  );
});

check('21 parts with the curriculum counts, split over three groups', () => {
  const nodes = buildLearningPath({ verified: {} });
  const districts = pathDistricts(nodes);
  assert.deepEqual(PATH_GROUPS.map((group) => group.label), [
    'Start here',
    'Core lessons',
    'Practice labs',
  ]);
  assert.equal(districts.length, 21);
  assert.deepEqual(
    districts.map((district) => district.key),
    EXPECTED_KEYS
  );
  assert.deepEqual(
    districts.map((district) => district.count),
    EXPECTED_COUNTS
  );
  assert.equal(
    districts.reduce((sum, district) => sum + district.count, 0),
    97,
    'every lesson belongs to exactly one part'
  );
  const byGroup = (group) => districts.filter((district) => district.group === group);
  assert.equal(byGroup('start').length, 3);
  assert.equal(byGroup('core').length, 9);
  assert.equal(byGroup('labs').length, 9);
  const lessonsIn = (group) =>
    byGroup(group).reduce((sum, district) => sum + district.count, 0);
  assert.equal(lessonsIn('start'), 24, 'Python 16 + ramp 6 + Stage 0 2');
  assert.equal(lessonsIn('core'), 23, 'tracks 00-08');
  assert.equal(lessonsIn('labs'), 50, 'the five module tiers');
  assert.deepEqual(
    districts.slice(0, 4).map((district) => district.label),
    ['Python track', 'Math on-ramp', 'Stage 0 — circuits', '00 — Foundations']
  );
  assert.deepEqual(
    districts.slice(-3).map((district) => district.label),
    ['Robotics labs', 'Systems labs', 'Capstone labs']
  );
  assert.equal(districts[0].firstLessonId, 'P.1');
  assert.equal(districts[districts.length - 1].lastLessonId, 'EX.08-capstones.T3.07a');
  assert.equal(districts.filter((district) => district.key.startsWith('modules:')).length, 9);
});

check('every part run agrees with the registry order', () => {
  const nodes = buildLearningPath({ verified: {} });
  const districts = pathDistricts(nodes);
  for (let index = 1; index < nodes.length; index += 1) {
    const previous = nodes[index - 1];
    const node = nodes[index];
    if (node.district === previous.district) {
      assert.equal(node.districtLabel, previous.districtLabel);
    }
  }
  for (const district of districts) {
    assert.equal(nodes[district.first].lesson.id, district.firstLessonId);
    assert.equal(nodes[district.last].lesson.id, district.lastLessonId);
    assert.equal(district.last - district.first + 1, district.count);
  }
});

check('module ids give subject, tier and a short code; route lessons claim no tier', () => {
  const nodes = buildLearningPath({ verified: {} });
  const modules = nodes.filter((node) => node.lesson.track === 'modules');
  assert.equal(modules.length, 50);
  assert.equal(new Set(modules.map((node) => node.tier)).size, 3, 'tiers 1, 2 and 3 all appear');
  for (const node of modules) {
    assert.ok(node.tier !== null && node.tier >= 1 && node.tier <= 3, `tier at ${node.lesson.id}`);
    assert.equal(tierOf(node.lesson), node.tier);
    assert.equal(node.group, 'labs');
    assert.ok(node.district.startsWith('modules:'));
  }
  for (const node of nodes) {
    if (node.lesson.track !== 'modules') {
      assert.equal(node.tier, null, `${node.lesson.id} claims no module tier`);
      assert.notEqual(node.group, 'labs');
    }
  }
  assert.equal(moduleSubjectOf('EX.00-foundations.T1.00a'), '00-foundations');
  assert.equal(moduleSubjectOf('P.1'), null);
  assert.equal(moduleSubjectOf('EX.07-systems.T2.04d'), '07-systems');
  assert.equal(shortLessonId(PYTHON_LESSONS[0]), 'P.1');
  const last = nodes[nodes.length - 1];
  assert.equal(shortLessonId(last.lesson), 'T3.07a', 'a module row prints its last two segments');
  assert.ok(last.lesson.id.length > shortLessonId(last.lesson).length);
});

check('empty progress: first lesson current, every other lesson open', () => {
  const nodes = buildLearningPath({ verified: {} });
  assert.equal(nodes[0].state, 'current');
  assert.equal(nodes[0].action.kind, 'start');
  assert.equal(nodes[0].action.label, 'Start lesson');
  assert.equal(nodes[0].action.short, 'Start');
  assert.ok(nodes.slice(1).every((node) => node.state === 'available'));
  assert.ok(
    nodes.every((node, index) => index === 0 || node.action.kind === 'start'),
    'every open row offers Start'
  );
  assert.deepEqual(statesOf(nodes).filter((state) => state === 'current').length, 1);
  assert.equal(nodes.some((node) => node.state === 'locked'), false, 'nothing is gated');
  assert.deepEqual(pathSummary(nodes), { done: 0, total: 97 });
});

check('the last opened lesson turns the current row into Continue, nothing else', () => {
  const nodes = buildLearningPath({ verified: {}, lastLessonId: 'P.1' });
  assert.equal(nodes[0].state, 'current');
  assert.deepEqual(nodes[0].action, { kind: 'continue', label: 'Continue lesson', short: 'Continue' });
  assert.equal(nodes[1].state, 'available');
  assert.equal(nodes[1].action.kind, 'start');
  // A stale id that is not the current row changes nothing.
  const stale = buildLearningPath({ verified: { 'P.1': true }, lastLessonId: 'P.1' });
  assert.equal(stale[0].state, 'completed');
  assert.equal(stale[1].state, 'current');
  assert.equal(stale[1].action.kind, 'start', 'Continue only belongs to the current row');
});

check('verified lessons are completed, the first gap is current, the rest are open', () => {
  const verified = {};
  for (const id of registryIds.slice(0, 16)) verified[id] = true;
  const nodes = buildLearningPath({ verified });
  assert.ok(nodes.slice(0, 16).every((node) => node.state === 'completed'));
  assert.equal(nodes[16].state, 'current');
  assert.equal(nodes[16].lesson.id, registryIds[16]);
  assert.ok(nodes.slice(17).every((node) => node.state === 'available'));
  for (const node of nodes.slice(0, 16)) {
    assert.deepEqual(node.action, { kind: 'review', label: 'Review lesson', short: 'Review' });
  }
  assert.deepEqual(pathSummary(nodes), { done: 16, total: 97 });
});

check('a gap in the middle becomes current; verified later rows stay completed', () => {
  const verified = { [registryIds[0]]: true, [registryIds[5]]: true };
  const nodes = buildLearningPath({ verified });
  assert.equal(nodes[0].state, 'completed');
  assert.equal(nodes[1].state, 'current');
  assert.equal(nodes[5].state, 'completed', 'progress after a gap is still verified');
  assert.equal(nodes[4].state, 'available');
  assert.equal(pathSummary(nodes).done, 2);
});

check('all verified: every row is completed and there is no current row', () => {
  const verified = Object.fromEntries(registryIds.map((id) => [id, true]));
  const nodes = buildLearningPath({ verified, lastLessonId: registryIds[0] });
  assert.ok(nodes.every((node) => node.state === 'completed'));
  assert.ok(nodes.every((node) => node.action.kind === 'review'));
  assert.equal(nodes.some((node) => node.state === 'current'), false);
  assert.deepEqual(pathSummary(nodes), { done: 97, total: 97 });
  assert.equal(stateLabel('completed'), 'Verified');
  assert.equal(stateLabel('current'), 'Current lesson');
  assert.equal(stateLabel('available'), 'Open');
});

check('search reads id, title, goal, ideas and part name, all words must match', () => {
  const nodes = buildLearningPath({ verified: {} });
  assert.deepEqual(idsOf(filterPathLessons(nodes, '')), registryIds, 'blank returns everything');
  assert.deepEqual(idsOf(filterPathLessons(nodes, '   ')), registryIds, 'spaces return everything');

  const byId = filterPathLessons(nodes, 'P.3');
  assert.ok(idsOf(byId).includes('P.3'), 'a lesson code finds its lesson');
  assert.ok(byId.length < 97);

  const byTitle = filterPathLessons(nodes, 'encoder');
  assert.ok(byTitle.length > 0 && byTitle.length < 97, 'a topic word finds some lessons');
  assert.deepEqual(idsOf(filterPathLessons(nodes, 'ENCODER')), idsOf(byTitle), 'case folds');
  for (const node of byTitle) {
    assert.ok(lessonSearchText(node).includes('encoder'), `${node.lesson.id} really matches`);
  }

  const words = PYTHON_LESSONS[1].title
    .split(/\s+/)
    .map((word) => word.replace(/[^A-Za-z0-9]/g, ''))
    .filter((word) => word.length >= 4)
    .slice(0, 2)
    .map((word) => word.toLowerCase());
  assert.equal(words.length, 2, 'the fixture title has two searchable words');
  const byTwoWords = filterPathLessons(nodes, words.join(' '));
  assert.ok(idsOf(byTwoWords).includes(PYTHON_LESSONS[1].id), 'both title words find the lesson');
  for (const node of byTwoWords) {
    const haystack = lessonSearchText(node);
    assert.ok(words.every((word) => haystack.includes(word)), `${node.lesson.id} misses a word`);
  }
  const first = PYTHON_LESSONS[0];
  const idea = first.ideas.find((item) => /^[A-Za-z][A-Za-z -]{3,}$/.test(item.trim()));
  assert.ok(idea, 'the first lesson lists a plain-text idea');
  const byIdea = filterPathLessons(nodes, idea.trim());
  assert.ok(idsOf(byIdea).includes(first.id), 'an idea finds its lesson');
  assert.ok(
    byIdea.every((node) => lessonSearchText(node).includes(idea.trim().toLowerCase())),
    'every idea hit carries the idea in its haystack'
  );

  const byPart = filterPathLessons(nodes, 'Python track');
  assert.equal(byPart.length, 16, 'the part name finds its 16 lessons');
  assert.ok(byPart.every((node) => node.district === 'track-p'));

  assert.deepEqual(filterPathLessons(nodes, 'zzzz'), [], 'no match returns nothing');
  assert.deepEqual(filterPathLessons(nodes, 'encoder zzzz'), [], 'one missing word rejects the row');
  assert.equal(idsOf(filterPathLessons(nodes, '  encoder  ')).length, byTitle.length, 'spaces trim');
});

check('a new track and a new module subject become parts without a page edit', () => {
  const lessons = [
    fakeLesson('P.1', 'track-p'),
    fakeLesson('X1.0', '09-new-track'),
    fakeLesson('EX.09-new-subject.T2.01a', 'modules'),
    fakeLesson('EX.09-new-subject.T2.01b', 'modules'),
  ];
  const nodes = buildLearningPath({ verified: {}, lessons });
  assert.equal(nodes.length, 4);
  const districts = pathDistricts(nodes);
  assert.deepEqual(
    districts.map((district) => district.key),
    ['track-p', '09-new-track', 'modules:09-new-subject']
  );
  assert.deepEqual(
    districts.map((district) => district.group),
    ['start', 'core', 'labs']
  );
  assert.equal(districts[1].label, '09 — New Track');
  assert.equal(districts[2].label, 'New Subject labs');
  assert.equal(nodes[2].tier, 2);
  assert.equal(nodes[2].districtLabel, 'New Subject labs');
  // An unknown module subject with no dot still lands in the labs group.
  const orphan = buildLearningPath({ verified: {}, lessons: [fakeLesson('EX.odd', 'modules')] });
  assert.equal(orphan[0].group, 'labs');
  assert.equal(orphan[0].district, 'modules:modules');
  assert.equal(orphan[0].districtLabel, 'Modules labs');
});

check('the path memory round-trips a scroll offset, a lesson and a search query', () => {
  const store = fakeStore();
  assert.deepEqual(
    readPathMemory(store),
    { y: 0, selectedId: null, query: '' },
    'nothing stored yet'
  );
  const written = rememberPath({ y: 412.6, selectedId: 'P.3', query: 'encoder' }, store);
  assert.deepEqual(written, { y: 413, selectedId: 'P.3', query: 'encoder' });
  assert.deepEqual(readPathMemory(store), { y: 413, selectedId: 'P.3', query: 'encoder' });
  assert.ok(store.data.has(STORAGE_KEY_PATH_MEMORY));
  assert.deepEqual(
    readPathMemory(fakeStore()),
    { y: 0, selectedId: null, query: '' },
    'a fresh tab starts at the top with no search'
  );
  // A partial update keeps the other fields; negative offsets clamp to the top.
  assert.deepEqual(rememberPath({ y: 640 }, store), {
    y: 640,
    selectedId: 'P.3',
    query: 'encoder',
  });
  assert.deepEqual(rememberPath({ selectedId: null, query: '' }, store), {
    y: 640,
    selectedId: null,
    query: '',
  });
  assert.deepEqual(rememberPath({ y: -50 }, store), { y: 0, selectedId: null, query: '' });
  // A record written before the query joined the shape reads as an empty search.
  const older = fakeStore();
  older.data.set(STORAGE_KEY_PATH_MEMORY, JSON.stringify({ y: 200, selectedId: 'P.1' }));
  assert.deepEqual(readPathMemory(older), { y: 200, selectedId: 'P.1', query: '' });
  // Garbage in storage is ignored, never thrown.
  const garbage = fakeStore();
  garbage.data.set(STORAGE_KEY_PATH_MEMORY, '{not json');
  assert.deepEqual(readPathMemory(garbage), { y: 0, selectedId: null, query: '' });
  garbage.data.set(
    STORAGE_KEY_PATH_MEMORY,
    JSON.stringify({ y: 'high', selectedId: 7, query: 9 })
  );
  assert.deepEqual(readPathMemory(garbage), { y: 0, selectedId: null, query: '' });
});

check('private mode or a missing store costs the memory, not the visit', () => {
  const broken = fakeStore({ broken: true });
  assert.deepEqual(readPathMemory(broken), { y: 0, selectedId: null, query: '' });
  assert.deepEqual(rememberPath({ y: 120, selectedId: 'P.1', query: 'damping' }, broken), {
    y: 120,
    selectedId: 'P.1',
    query: 'damping',
  });
  assert.deepEqual(readPathMemory(null), { y: 0, selectedId: null, query: '' });
  assert.deepEqual(rememberPath({ y: 99 }, null), { y: 99, selectedId: null, query: '' });
});

console.log(`\nlearning path: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
