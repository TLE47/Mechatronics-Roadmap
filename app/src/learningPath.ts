/**
 * The Lessons page's data model (`app/src/learningPath.ts`).
 *
 * Pure functions over the real curriculum and the real progress maps, so the page lists exactly
 * what the runner already grades and nothing else. There is no prototype slice, no phase filter
 * and no second curriculum: the path is the generated `PYTHON_LESSONS` registry, in its order, all
 * 97 rows of it. A row added to the registry appears here on the next build with no page change.
 *
 * The registry carries a `track`, not a "phase". The page's **parts** are contiguous runs of that
 * track, and the 50 module exercises are split by the subject embedded in their id
 * (`EX.00-foundations.T1.00a` belongs to the foundations labs, not to a generic "modules" pile).
 * That gives 21 parts over three display groups: Start here, Core lessons and Practice labs.
 *
 * States, with no gating:
 *
 * - **completed** — the lesson is verified in this browser (or the account) already.
 * - **current** — the first unverified lesson in the path.
 * - **available** — every other lesson. Any row opens its lesson directly.
 *
 * There is no authored prerequisite graph in this repository (see `docs/PLAN-learning-path.md`):
 * the path's order is the curriculum's own, and nothing here invents a lock, a duration, XP or a
 * star.
 */

import { PYTHON_LESSONS, type PythonLessonItem } from './data/pythonLessonsData.ts';

export type PathState = 'completed' | 'current' | 'available';

export type PathGroupId = 'start' | 'core' | 'labs';

export interface PathGroup {
  id: PathGroupId;
  label: string;
  note: string;
}

/** The three headings the list is read under, in display order. */
export const PATH_GROUPS: readonly PathGroup[] = [
  { id: 'start', label: 'Start here', note: 'Python, maths and circuits from zero.' },
  {
    id: 'core',
    label: 'Core lessons',
    note: 'Modelling, power, mechanics, sensors, control and the capstone.',
  },
  { id: 'labs', label: 'Practice labs', note: 'Graded exercises tied to each subject.' },
];

export interface PathAction {
  kind: 'review' | 'continue' | 'start';
  /** Spoken and header-button wording: "Review lesson", "Continue lesson", "Start lesson". */
  label: string;
  /** The short word on the row itself: "Review", "Continue", "Start". */
  short: string;
}

export interface PathNode {
  lesson: PythonLessonItem;
  /** 1-based position in the whole path. */
  index: number;
  /** The part's stable key (`track-p`, `modules:00-foundations`, …). */
  district: string;
  districtLabel: string;
  districtShort: string;
  /** Module exercises carry their authored tier; route lessons do not claim one. */
  tier: number | null;
  group: PathGroupId;
  state: PathState;
  action: PathAction;
}

export interface PathDistrict {
  key: string;
  label: string;
  group: PathGroupId;
  /** 0-based node indices, inclusive. */
  first: number;
  last: number;
  count: number;
  done: number;
  firstLessonId: string;
  lastLessonId: string;
}

export interface PathInput {
  verified: Record<string, boolean>;
  /** The lesson the learner last opened, for Continue versus Start. */
  lastLessonId?: string | null;
  /** The registry to read. Injected so the unit suite can name its own rows. */
  lessons?: readonly PythonLessonItem[];
}

interface DistrictMeta {
  key: string;
  label: string;
  short: string;
  group: PathGroupId;
}

/** The names the page prints for each registry track. */
const TRACK_META: Record<string, { label: string; short: string }> = {
  'track-p': { label: 'Python track', short: 'Python' },
  ramp: { label: 'Math on-ramp', short: 'Ramp' },
  'stage-0': { label: 'Stage 0 — circuits', short: 'S0' },
  '00-foundations': { label: '00 — Foundations', short: '00' },
  '01-electronics-and-power': { label: '01 — Electronics & power', short: '01' },
  '02-mechanics-kinematics-dynamics': { label: '02 — Mechanics & kinematics', short: '02' },
  '03-sensors-and-actuators': { label: '03 — Sensors & actuators', short: '03' },
  '04-embedded-and-realtime': { label: '04 — Embedded & real-time', short: '04' },
  '05-control-and-estimation': { label: '05 — Control & estimation', short: '05' },
  '06-robotics-and-autonomy': { label: '06 — Robotics & autonomy', short: '06' },
  '07-systems-hil-and-production': { label: '07 — Systems & production', short: '07' },
  '08-capstone-projects': { label: '08 — Capstone', short: '08' },
  modules: { label: 'Module labs', short: 'Labs' },
};

/** The module parts, named by the subject embedded in the exercise id. */
const MODULE_META: Record<string, { label: string; short: string }> = {
  '00-foundations': { label: 'Foundations labs', short: '00 lab' },
  '01-electronics': { label: 'Electronics labs', short: '01 lab' },
  '02-mechanics': { label: 'Mechanics labs', short: '02 lab' },
  '03-sensors': { label: 'Sensors labs', short: '03 lab' },
  '04-embedded': { label: 'Embedded labs', short: '04 lab' },
  '05-control': { label: 'Control labs', short: '05 lab' },
  '06-robotics': { label: 'Robotics labs', short: '06 lab' },
  '07-systems': { label: 'Systems labs', short: '07 lab' },
  '08-capstones': { label: 'Capstone labs', short: '08 lab' },
};

function humanize(slug: string): string {
  const words = slug.replace(/^\d+-/, '').replace(/[-_]+/g, ' ').trim();
  return words ? words.replace(/\b\w/g, (letter) => letter.toUpperCase()) : 'Module';
}

/** A track the table has not met yet still gets a readable part, not a blank one. */
function trackMeta(track: string): { label: string; short: string } {
  const known = TRACK_META[track];
  if (known) return known;
  const numbered = /^(\d{2})-/.exec(track);
  const name = humanize(track);
  return numbered ? { label: `${numbered[1]} — ${name}`, short: numbered[1] } : { label: name, short: name };
}

function moduleMeta(slug: string): { label: string; short: string } {
  const known = MODULE_META[slug];
  if (known) return known;
  const name = humanize(slug);
  return { label: `${name} labs`, short: `${name} lab` };
}

/** The module subject in an exercise id (`EX.00-foundations.T1.00a` → `00-foundations`). */
export function moduleSubjectOf(id: string): string | null {
  const match = /^EX\.([^.]+)\./.exec(String(id ?? ''));
  return match ? match[1] : null;
}

/** The tier an exercise id carries (`EX.00-foundations.T2.00c`), or null for prose lessons. */
export function tierOf(lesson: Pick<PythonLessonItem, 'id' | 'track'>): number | null {
  if (lesson.track !== 'modules') return null;
  const match = /\.T(\d)\./.exec(lesson.id);
  return match ? Number(match[1]) : null;
}

/**
 * The short code a row prints: the last two segments of a module exercise (`T1.00a`), so the long
 * `EX.00-foundations.T1.00a` never has to wrap beside the title. Every other lesson keeps its id.
 */
export function shortLessonId(lesson: Pick<PythonLessonItem, 'id' | 'track'>): string {
  if (lesson.track !== 'modules') return lesson.id;
  const parts = lesson.id.split('.');
  return parts.length > 2 ? parts.slice(-2).join('.') : lesson.id;
}

function trackGroup(track: string): PathGroupId {
  return track === 'track-p' || track === 'ramp' || track === 'stage-0' ? 'start' : 'core';
}

function districtOf(lesson: PythonLessonItem): DistrictMeta {
  if (lesson.track === 'modules') {
    const slug = moduleSubjectOf(lesson.id) ?? 'modules';
    return { key: `modules:${slug}`, ...moduleMeta(slug), group: 'labs' };
  }
  return { key: lesson.track, ...trackMeta(lesson.track), group: trackGroup(lesson.track) };
}

/**
 * Build every row, in path order.
 *
 * The first unverified lesson is `current`; every verified one is `completed`; everything else is
 * `available`. When every lesson is verified there is no current row. `lastLessonId` only softens
 * the current row's action from Start to Continue — it never changes the state or the order.
 */
export function buildLearningPath(input: PathInput): PathNode[] {
  const verified = input.verified ?? {};
  const lessons = input.lessons ?? PYTHON_LESSONS;
  const lastId = input.lastLessonId ?? null;

  let firstUnverified = -1;
  for (let index = 0; index < lessons.length; index += 1) {
    if (!verified[lessons[index].id]) {
      firstUnverified = index;
      break;
    }
  }

  return lessons.map((lesson, zeroIndex) => {
    const meta = districtOf(lesson);

    let state: PathState;
    if (verified[lesson.id]) state = 'completed';
    else if (firstUnverified === -1) state = 'completed';
    else if (zeroIndex === firstUnverified) state = 'current';
    else state = 'available';

    const action: PathAction =
      state === 'completed'
        ? { kind: 'review', label: 'Review lesson', short: 'Review' }
        : state === 'current' && lastId === lesson.id
          ? { kind: 'continue', label: 'Continue lesson', short: 'Continue' }
          : { kind: 'start', label: 'Start lesson', short: 'Start' };

    return {
      lesson,
      index: zeroIndex + 1,
      district: meta.key,
      districtLabel: meta.label,
      districtShort: meta.short,
      tier: tierOf(lesson),
      group: meta.group,
      state,
      action,
    };
  });
}

/** The parts, as consecutive runs of the same track or module subject. */
export function pathDistricts(nodes: readonly PathNode[]): PathDistrict[] {
  const districts: PathDistrict[] = [];
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    const current = districts[districts.length - 1];
    if (current && current.key === node.district) {
      current.last = index;
      current.count += 1;
      current.done += node.state === 'completed' ? 1 : 0;
      current.lastLessonId = node.lesson.id;
      continue;
    }
    districts.push({
      key: node.district,
      label: node.districtLabel,
      group: node.group,
      first: index,
      last: index,
      count: 1,
      done: node.state === 'completed' ? 1 : 0,
      firstLessonId: node.lesson.id,
      lastLessonId: node.lesson.id,
    });
  }
  return districts;
}

/** How much of the list is verified, for the header's progress line. */
export function pathSummary(nodes: readonly PathNode[]): { done: number; total: number } {
  return {
    done: nodes.filter((node) => node.state === 'completed').length,
    total: nodes.length,
  };
}

/** The words a row announces, including its state: state is never colour alone. */
export function stateLabel(state: PathState): string {
  switch (state) {
    case 'completed':
      return 'Verified';
    case 'current':
      return 'Current lesson';
    case 'available':
      return 'Open';
  }
}

/** The lower-case text a search reads: id, title, goal, ideas and the part's two names. */
export function lessonSearchText(node: PathNode): string {
  return [
    node.lesson.id,
    node.lesson.title,
    node.lesson.goal,
    node.lesson.ideas.join(' '),
    node.districtLabel,
    node.districtShort,
  ]
    .join(' ')
    .toLowerCase();
}

/**
 * Lessons that match every word of the query across id, title, goal, ideas and part name.
 * A blank query returns the whole path in order.
 */
export function filterPathLessons(nodes: readonly PathNode[], query: string): PathNode[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...nodes];
  return nodes.filter((node) => {
    const haystack = lessonSearchText(node);
    return words.every((word) => haystack.includes(word));
  });
}
