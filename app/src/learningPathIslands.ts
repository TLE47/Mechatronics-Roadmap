import type { PathDistrict } from './learningPath.ts';
import type { PathRegionId } from './learningPathRegions.ts';
import type { RoutePoint as RoadPoint } from './learningPathRoute.ts';
import { linkApex, linkKey, routeOrder } from './learningPathRoute.ts';

/**
 * The diorama (`app/src/learningPathIslands.ts`).
 *
 * The reference is a single frame: four large, irregular plateaus interlocking across one screen,
 * with sky between them and one road winding over all of them — every stop sitting on the road.
 *
 * The old arrangement stacked one island per district down a 6 700 px page. It was readable, but a
 * page is not a picture. Now the plateaus are **landmasses** built from whole regions (programming,
 * electronics with cad, robotics, mathematics), laid out once at a fixed height with real air
 * between them, and the stops on each plateau sit on a **meander** rather than a grid: one slow
 * sine sweep across the slab, sampled at even arc length, so the road flows through the district
 * instead of doubling back in parallel legs.
 *
 * The rules it still keeps:
 *
 * - **One node order.** Points come back plateau by plateau, and a plateau's own stops in
 *   curriculum order, so a district can never be drawn before the one before it.
 * - **A plateau owns its stops.** Every district belongs to exactly one landmass; a stop is placed
 *   inside its own slab and nowhere else.
 * - **Deterministic.** Phase, size and drift come from the plateau index through an integer hash,
 *   never from a clock or `Math.random`.
 *
 * A phone keeps the stacked chain, but as a trail: 97 stops cannot become a diorama on a 390 px
 * screen without shrinking every marker below a touch target, so `compact` returns a vertical page
 * that scrolls, one stop every 242 world px, with at most ten plaques in any screenful.
 */

const MIN_ISLAND_W = 620;

/** A platform's footprint, in world pixels. */
export const NODE_W = 68;
export const NODE_H = 62;

const REGION_NAME: Record<PathRegionId, string> = {
  programming: 'Python',
  mathematics: 'Math',
  electronics: 'Circuits',
  cad: 'CAD',
  robotics: 'Robotics',
};

const PLATEAU_REGIONS: readonly (readonly PathRegionId[])[] = [
  ['programming'],
  ['electronics', 'cad'],
  ['robotics'],
  ['mathematics'],
];


/**
 * The roadtrip: a highway that sweeps across the map in wide switchbacks, one lane at a time.
 *
 * The map is read like a paper road trip — the road leaves the top-left, runs across the frame, turns
 * in a wide hairpin at the edge and comes back on the next lane down. Stops are spaced by arc length
 * along that road, so each landmark keeps a real distance from its neighbours instead of crowding
 * into a ring, and the turn at each edge is a sweeping bend rather than a switchback you have to
 * squint at.
 */
const ROAD_PAD_X = 104;
const ROAD_PAD_TOP = 152;
const ROAD_PAD_BOTTOM = 118;
/** Distance between two lanes of the highway at full desktop width, in world pixels. */
const ROAD_LANE_GAP = 178;
/**
 * The narrowest a lane gap may become. A narrow window shows a short band of the map, so at 800 the
 * three lanes that fit left most of the painted plate bare — the crop scored *above* the reference
 * band because there was almost nothing drawn over it. Scaling the gap with the width packs the
 * same road into a shorter band, which is also how a roadtrip map reads when the page is narrow.
 */
const ROAD_LANE_GAP_MIN = 96;
/** The road a landmark keeps to its neighbours at full desktop width, measured along the road. */
const ROAD_STOP_SPACING = 118;
/** Narrowest gap between stops: still a landmark apart, never a pile. */
const ROAD_STOP_SPACING_MIN = 72;

/** `count` points at equal distance along a dense polyline. */
function spacedAlong(dense: readonly { x: number; y: number }[], count: number): { x: number; y: number }[] {
  const lengths: number[] = [0];
  for (let index = 1; index < dense.length; index += 1) {
    lengths.push(
      lengths[index - 1] +
        Math.hypot(dense[index].x - dense[index - 1].x, dense[index].y - dense[index - 1].y)
    );
  }
  const total = lengths[lengths.length - 1] ?? 0;
  const points: { x: number; y: number }[] = [];
  let cursor = 0;
  for (let index = 0; index < count; index += 1) {
    const target = count === 1 ? total / 2 : (total * index) / (count - 1);
    while (cursor < lengths.length - 2 && lengths[cursor + 1] < target) cursor += 1;
    const segment = lengths[cursor + 1] - lengths[cursor];
    const blend = segment > 0 ? Math.min(1, Math.max(0, (target - lengths[cursor]) / segment)) : 0;
    const from = dense[cursor];
    const to = dense[Math.min(dense.length - 1, cursor + 1)];
    points.push({ x: from.x + (to.x - from.x) * blend, y: from.y + (to.y - from.y) * blend });
  }
  return points;
}

/**
 * The roadtrip road: lanes across the map joined by wide hairpins, sampled at even distance.
 *
 * The height of the map follows from the number of stops: enough lanes that a landmark never sits
 * closer than `ROAD_STOP_SPACING` to the next, and a fresh lane for each band of them. That is what
 * makes the trail long — a map you travel down, not a ring you walk around.
 */
function roadTrip(width: number, count: number): { points: { x: number; y: number }[]; height: number } {
  const usable = Math.max(1, width - ROAD_PAD_X * 2);
  const laneGap = Math.round(Math.max(ROAD_LANE_GAP_MIN, Math.min(ROAD_LANE_GAP, (ROAD_LANE_GAP * width) / 1430)));
  // A narrow window shows a short band of the map: the road has to carry the same number of stops
  // through fewer pixels, so the spacing scales with the width the way the lane gap does. A 800 crop
  // otherwise held half the landmarks of the 1440 one and scored above the band for lack of anything
  // drawn over the plate.
  const spacing = Math.round(Math.max(ROAD_STOP_SPACING_MIN, Math.min(ROAD_STOP_SPACING, (ROAD_STOP_SPACING * width) / 1430)));
  const lanes = Math.max(2, Math.ceil((count * spacing) / usable));
  const height = ROAD_PAD_TOP + ROAD_PAD_BOTTOM + (lanes - 1) * laneGap;
  const dense: { x: number; y: number }[] = [];
  for (let lane = 0; lane < lanes; lane += 1) {
    const y = ROAD_PAD_TOP + lane * laneGap;
    const forward = lane % 2 === 0;
    const fromX = forward ? ROAD_PAD_X : width - ROAD_PAD_X;
    const toX = forward ? width - ROAD_PAD_X : ROAD_PAD_X;
    const steps = 240;
    for (let step = 0; step <= steps; step += 1) {
      dense.push({ x: fromX + ((toX - fromX) * step) / steps, y });
    }
    if (lane < lanes - 1) {
      // The hairpin: a half circle at the edge of the frame, wide enough to read as a bend in a road.
      const radius = laneGap / 2;
      const cx = toX;
      const cy = y + radius;
      const bulge = forward ? 1 : -1;
      const arcSteps = 96;
      for (let step = 1; step <= arcSteps; step += 1) {
        const angle = -Math.PI / 2 + (Math.PI * step) / arcSteps;
        dense.push({ x: cx + bulge * radius * Math.cos(angle), y: cy + radius * Math.sin(angle) });
      }
    }
  }
  return { points: spacedAlong(dense, count), height };
}

export interface ArchipelagoNode {
  /** Position of the platform's centre, relative to its island's top-left corner. */
  x: number;
  y: number;
  /** Index of this stop in the curriculum. A plateau owns stops far apart in the list. */
  lesson: number;
}

export interface ArchipelagoIsland {
  /** Index of this image in the world. */
  index: number;
  /** The track this image belongs to; the second image of a track keeps the same plate. */
  track: number;
  key: string;
  label: string;
  short: string;
  region: PathRegionId;
  /** Every region this landmass carries. */
  regions: PathRegionId[];
  /** Bounding box of this constellation's stretch of the arm, in the world, in pixels. */
  left: number;
  top: number;
  w: number;
  h: number;
  /** Corner of that box nearest the stretch itself: `tl`, `tr`, `bl` or `br`. */
  labelAnchor: string;
  /** Where the stretch's own centre of mass sits, relative to the box: the label's natural home. */
  labelAt: { x: number; y: number };
  first: number;
  last: number;
  count: number;
  done: number;
  nodes: ArchipelagoNode[];
}

export interface Archipelago {
  width: number;
  height: number;
  islands: ArchipelagoIsland[];
  /** Every platform's absolute position in the world, plateau by plateau. The road follows it. */
  points: { x: number; y: number }[];
  /** The road through every platform, in world pixels. */
  road: string;
  /**
   * Pads sampled evenly along that same road centreline, for the painted route's lit squares.
   * Never more than `CHIP_CAP`: one image carries at most thirty chips by construction.
   */
  chips: { x: number; y: number }[];
  /** The camera window's top edge in the full world, when this is a slice. */
  origin?: number;
  /** Height of the full world a slice was cut from. */
  totalHeight?: number;
}

/** A small, exact drift so no two slabs sit on the same axis. Integer hash: every engine agrees. */
function drift(seed: number): number {
  let value = Math.imul(seed + 7, 2246822519);
  value = Math.imul(value ^ (value >>> 15), 3266489917);
  return ((value ^ (value >>> 13)) >>> 0) / 4294967296;
}

/**
 * A stop is scattered on a disc around its survey position, and the road bends a few pixels off the
 * straight line between two stops: hand-laid, not plotted. Both are seeded by the stop's lesson
 * index, so the map looks scattered but a reload, a resize or a screenshot lands on the same pixels.
 * The phone trail deliberately does not scatter: its stops sit on one smooth curve.
 */
const STOP_SCATTER = 18;

/**
 * Row pitch of the phone trail, in world px. The band is 784 screen px at the 0.325 camera
 * (2412 world px), so 242 world px per stop shows at most ten plaques in any screenful. The phone
 * world is therefore taller than the band and scrolls; the trail runs down it rather than across.
 */
const PHONE_ROW_PITCH = 242;
/** Sky kept above the first phone stop so the painted backdrop opens the map. */
const PHONE_TOP_AIR = 120;
/** Sky kept below the last phone stop so the road does not end on the frame edge. */
const PHONE_BOTTOM_AIR = 140;
/** How far the trail sways either side of the centre line, as a share of the world width. */
const PHONE_SWAY = 0.26;
/** Radians the sway turns between two stops: a long S across a part, not a zigzag. */
const PHONE_SWAY_STEP = 0.5;

/**
 * An image shows at most this many stops. A longer track continues on a fresh image, and a track
 * always starts its own image — a short last image is left short rather than filled by the next
 * track.
 */
const IMAGE_CAPACITY = 30;

/** A uniform point on a disc of `radius` around the origin: any direction, any distance outward. */
function scatter(seed: number, radius: number): { x: number; y: number } {
  const angle = drift(seed * 2 + 1) * Math.PI * 2;
  const distance = radius * Math.sqrt(drift(seed * 2 + 2));
  return { x: Math.cos(angle) * distance, y: Math.sin(angle) * distance };
}

/**
 * Scatter a stop run on discs, then pull any pair that drifted past the road's spacing envelope back
 * toward each other. The stops stay off-grid; the road still never jumps a lane gap in one step.
 */
const ROAD_MAX_GAP = 172;

function scatterRun(
  points: readonly { x: number; y: number }[],
  radius: number
): { x: number; y: number }[] {
  const out = points.map((point, index) => {
    const off = scatter(index, radius);
    return { x: point.x + off.x, y: point.y + off.y };
  });
  for (let index = 1; index < out.length; index += 1) {
    const previous = out[index - 1];
    const point = out[index];
    const gap = Math.hypot(point.x - previous.x, point.y - previous.y);
    if (gap > ROAD_MAX_GAP) {
      const ratio = ROAD_MAX_GAP / gap;
      out[index] = {
        x: previous.x + (point.x - previous.x) * ratio,
        y: previous.y + (point.y - previous.y) * ratio,
      };
    }
  }
  return out;
}

const WANDER_MAX = 22;
const WANDER_SCALE = 0.2;

/** A stop on the road, with the lesson id that names it when the developer layout knows one. */
interface RoutePoint extends RoadPoint {
  id?: string;
}

function clampNumber(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/**
 * One extra control point between consecutive stops, pushed off the chord. The curve still passes
 * through every stop; the extra bends are what make the road read as a path laid over the city.
 *
 * The bends alternate sides — a stretch that bows up is followed by one that bows down — so the road
 * runs in one continuous S rather than drifting off in a single direction. How far it bows is random
 * but capped: enough to look laid by hand, never enough to lose the next stop behind a swing.
 *
 * `curve` scales that default: 0 leaves the chords straight, 1 is the generated road, 2 doubles the
 * bow. `bowOf` is the developer layout's answer for one drawn link, a signed share of the same box;
 * when it answers, that link follows the admin's bend instead of the alternating default.
 */
function wander(
  points: readonly RoutePoint[],
  curve = 1,
  bowOf?: (from: string | undefined, to: string | undefined) => number | undefined
): RoutePoint[] {
  if (curve <= 0 && !bowOf) return points.map((point) => ({ x: point.x, y: point.y }));
  const out: RoutePoint[] = [];
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index];
    out.push(point);
    const next = points[index + 1];
    if (!next) break;
    const dx = next.x - point.x;
    const dy = next.y - point.y;
    const length = Math.hypot(dx, dy);
    if (length < 24) continue;
    // A mostly horizontal stretch bows up or down; a mostly vertical one bows left or right, so the
    // curve always bends across the road, not along it.
    const horizontal = Math.abs(dx) >= Math.abs(dy);
    const manual = bowOf?.(point.id, next.id);
    if (manual !== undefined) {
      // A drawn link is authoritative in both directions: a bend follows the chord's normal, the
      // same one the editor's handle uses, and a bend of 0 means the admin asked for a straight
      // chord — not for the generated bow to reappear.
      if (Math.abs(manual) <= 0.001) continue;
      out.push(linkApex(point, next, manual).apex);
      continue;
    }
    if (curve <= 0) continue;
    const turn = index % 2 === 0 ? 1 : -1;
    const reach = Math.min(WANDER_MAX, length * WANDER_SCALE) * curve;
    const bulge = turn * reach * (0.6 + drift(index * 97 + 11) * 0.4);
    out.push(
      horizontal
        ? { x: (point.x + next.x) / 2, y: (point.y + next.y) / 2 + bulge }
        : { x: (point.x + next.x) / 2 + bulge, y: (point.y + next.y) / 2 }
    );
  }
  return out;
}

/**
 * A smooth path through the points: Catmull-Rom, converted to cubic segments.
 *
 * `tension` is the developer layout's curvature: at 1 this is the original road, and at 0 every
 * control point lands on its endpoint, which turns each segment into a straight line. Nothing else
 * changes, so the default map is pixel-identical.
 */
function smoothPath(points: readonly RoutePoint[], tension = 1): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  const k = tension / 6;
  const at = (index: number) => points[Math.max(0, Math.min(points.length - 1, index))];
  let d = `M ${points[0].x} ${points[0].y}`;
  for (let index = 0; index < points.length - 1; index += 1) {
    const p0 = at(index - 1);
    const p1 = at(index);
    const p2 = at(index + 1);
    const p3 = at(index + 2);
    d += ` C ${p1.x + (p2.x - p0.x) * k} ${p1.y + (p2.y - p0.y) * k}, ${
      p2.x - (p3.x - p1.x) * k
    } ${p2.y - (p3.y - p1.y) * k}, ${p2.x} ${p2.y}`;
  }
  return d;
}

/**
 * The 0% road, segment by segment: a straight chord everywhere, except a drawn link, which keeps
 * exactly the quadratic the editor shows.
 *
 * Catmull-Rom cannot express this. At tension 0 a bent midpoint becomes a V; at any smoothing the
 * straight stretches round off too, which is what made "0%" disagree with the editor the moment one
 * link was bent. Building the path from its own segments keeps both promises: the bend is an arc,
 * everything else is a line.
 */
function chordsAndBends(
  points: readonly RoutePoint[],
  bowOf: (from: string | undefined, to: string | undefined) => number | undefined
): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  let d = `M ${points[0].x} ${points[0].y}`;
  for (let index = 0; index < points.length - 1; index += 1) {
    const from = points[index];
    const to = points[index + 1];
    const bow = bowOf(from.id, to.id);
    if (bow !== undefined && Math.abs(bow) > 0.001) {
      const { control } = linkApex(from, to, bow);
      d += ` Q ${control.x} ${control.y} ${to.x} ${to.y}`;
    } else {
      d += ` L ${to.x} ${to.y}`;
    }
  }
  return d;
}

interface PlateauGroup {
  regions: PathRegionId[];
  indices: number[];
  first: number;
  last: number;
  done: number;
  label: string;
  short: string;
}

/**
 * Districts folded into the four landmasses.
 *
 * A region's districts are *not* contiguous — the curriculum alternates programming, mathematics,
 * electronics, mathematics again — so a plateau owns stops that are far apart in the list. That is
 * why every node carries its own `lesson` index instead of the page assuming `first + offset`.
 */
function plateauGroups(districts: readonly PathDistrict[]): PlateauGroup[] {
  const byRegion = new Map<PathRegionId, PathDistrict[]>();
  for (const district of districts) {
    const found = byRegion.get(district.region);
    if (found) found.push(district);
    else byRegion.set(district.region, [district]);
  }

  return PLATEAU_REGIONS.map((regions, index) => {
    const groups = regions.map((region) => byRegion.get(region) ?? []);
    const indices: number[] = [];
    let first = Number.POSITIVE_INFINITY;
    let last = -1;
    let done = 0;
    const labels: string[] = [];
    const shorts: string[] = [];
    for (const group of groups) {
      for (const district of group) {
        for (let lesson = district.first; lesson <= district.last; lesson += 1) {
          indices.push(lesson);
        }
        first = Math.min(first, district.first);
        last = Math.max(last, district.last);
        done += district.done;
      }
      const lead = group[0];
      if (lead) {
        // The merged plateau names both of its regions; a single-region one names its own.
        labels.push(lead.label);
        shorts.push(lead.short);
      }
    }
    return {
      regions,
      indices: [...new Set(indices)].sort((a, b) => a - b),
      first: Number.isFinite(first) ? first : 0,
      last: Math.max(0, last),
      done,
      // The chart label is the constellation's name — its regions, not a district code: "S0 · 02"
      // names nothing a learner recognises, and the long district labels ran off the frame.
      label: regions.map((region) => REGION_NAME[region]).join(' · ') || labels.join(' · '),
      short: shorts.join(' + '),
      index,
    } as PlateauGroup & { index: number };
  });
}

/**
 * A stop path for one plateau: one wide, slow meander instead of a grid with 180° switchbacks.
 *
 * The road is drawn through these points, so this curve *is* the shape of the road on the slab. A
 * sine of one to two and a half periods across the plateau, sampled at even arc length, gives a
 * ribbon that sweeps through the district in a single run — and because the samples are evenly
 * spaced on the curve itself, every marker lands on the road rather than near it.
 */
function meander(
  w: number,
  h: number,
  count: number,
  seed: number,
  flip: boolean,
  periods: number,
  amplitudeScale: number
): { x: number; y: number }[] {
  const padX = 54;
  const padY = 48;
  // A gentle sweep, not a rollercoaster: at 0.94 of the half-height the road read as a zigzag of
  // switchbacks again, only rounded. 0.62 leaves a winding road you can follow in one glance.
  const amplitude = Math.max(16, (h / 2 - padY) * amplitudeScale);
  // The wave shape comes from the constellation, not the count: four identical sines in four
  // quadrants is what made the map read as four boxy bands rather than a scatter of star groups.
  const wave = Math.min(2.6, Math.max(1.1, periods));
  const phase = drift(seed * 31 + 5) * Math.PI * 2;
  const span = Math.max(1, w - padX * 2);

  const dense: { x: number; y: number }[] = [];
  const steps = 720;
  for (let step = 0; step <= steps; step += 1) {
    const t = step / steps;
    const x = padX + t * span;
    const y = h / 2 + amplitude * Math.sin(Math.PI * 2 * wave * t + phase);
    dense.push({ x: flip ? w - x : x, y });
  }

  const lengths: number[] = [0];
  for (let index = 1; index < dense.length; index += 1) {
    lengths.push(
      lengths[index - 1] +
        Math.hypot(dense[index].x - dense[index - 1].x, dense[index].y - dense[index - 1].y)
    );
  }
  const total = lengths[lengths.length - 1];

  const points: { x: number; y: number }[] = [];
  let cursor = 0;
  for (let index = 0; index < count; index += 1) {
    const target = count === 1 ? total / 2 : (total * index) / (count - 1);
    while (cursor < lengths.length - 2 && lengths[cursor + 1] < target) cursor += 1;
    const segment = lengths[cursor + 1] - lengths[cursor];
    const blend = segment > 0 ? Math.min(1, Math.max(0, (target - lengths[cursor]) / segment)) : 0;
    points.push({
      x: dense[cursor].x + (dense[cursor + 1].x - dense[cursor].x) * blend,
      y: dense[cursor].y + (dense[cursor + 1].y - dense[cursor].y) * blend,
    });
  }
  return points;
}

export interface ArchipelagoDesign {
  /** Lesson id for each curriculum index: the generator thinks in indices, the editor in ids. */
  lessonIds: readonly string[];
  /** Lesson id → position as a fraction of the map width. Stops not listed keep their own place. */
  positions: Readonly<Record<string, { x: number; y: number }>>;
  /** The admin's drawn connections, which decide what follows what along the trail. */
  links: readonly { from: string; to: string }[];
  /** 0 = straight chords, 1 = the generated road, 2 = twice the bow. */
  curve: number;
  /** Link key (`linkKey`) → that link's own bend, -1..1. Missing links use the default bend. */
  bows: Readonly<Record<string, number>>;
}

export interface ArchipelagoOptions {
  /** The width the page will draw into, in pixels. */
  width: number;
  /** A phone: the stacked chain, one platform per row. */
  compact?: boolean;
  /** Minimum world height, so a short page still fills the frame it is scored in. */
  minHeight?: number;
  /** Developer mode's overrides. Absent, the map is exactly the generated city. */
  design?: ArchipelagoDesign;
}

const CHIP_CAP = 30;

/**
 * Pads at even distances along the road, ends excluded. One image never carries more than
 * `CHIP_CAP`; spacing is equal, so the route never crowds its last bend with chips.
 */
export function roadChips(points: readonly { x: number; y: number }[]): { x: number; y: number }[] {
  if (points.length < 2) return [];
  const spans: number[] = [0];
  for (let index = 1; index < points.length; index += 1) {
    spans.push(
      spans[index - 1] +
        Math.hypot(points[index].x - points[index - 1].x, points[index].y - points[index - 1].y)
    );
  }
  const total = spans[spans.length - 1];
  if (total <= 0) return [];
  const count = Math.min(CHIP_CAP, Math.max(4, Math.round(total / 420)));
  const out: { x: number; y: number }[] = [];
  for (let index = 1; index <= count; index += 1) {
    const target = (total * index) / (count + 1);
    let at = 0;
    while (at < spans.length - 2 && spans[at + 1] < target) at += 1;
    const span = spans[at + 1] - spans[at];
    const blend = span > 0 ? (target - spans[at]) / span : 0;
    out.push({
      x: points[at].x + (points[at + 1].x - points[at].x) * blend,
      y: points[at].y + (points[at + 1].y - points[at].y) * blend,
    });
  }
  return out;
}

export function buildArchipelago(
  districts: readonly PathDistrict[],
  options: ArchipelagoOptions
): Archipelago {
  const compact = options.compact ?? false;
  // Phones use the measured width itself: a clamped wide world is clipped to a narrow vertical
  // slice of the city, which stretches the plate and hides the band the reference shows.
  const width = compact
    ? Math.max(320, Math.round(options.width) || 390)
    : Math.max(MIN_ISLAND_W + 32, Math.round(options.width) || 1200);

  if (compact) return buildStacked(districts, width, options.minHeight);

  const groups = plateauGroups(districts);
  const total = groups.reduce((sum, group) => sum + group.indices.length, 0);
  // One road, every stop on it, in curriculum order down the map: the trip starts at the top-left
  // and travels the lanes, so a district is a stretch of road rather than a slice of a ring.
  const trip = roadTrip(width, total);
  const minHeight = Math.max(0, options.minHeight ?? 0);
  const spread = minHeight > trip.height ? minHeight / trip.height : 1;
  const height = Math.round(trip.height * spread);
  if (spread !== 1) for (const point of trip.points) point.y *= spread;
  const arm = scatterRun(trip.points, STOP_SCATTER);
  const design = options.design;
  // The stops brushed onto the road, in the order the plateaus claim them: a stop's lesson index is
  // not its slot in the arm, because a plateau owns stops scattered through the curriculum.
  const slotLessons: number[] = [];
  if (design) for (const group of groups) slotLessons.push(...group.indices);
  if (design) {
    for (let index = 0; index < arm.length; index += 1) {
      const placed = design.positions[design.lessonIds[slotLessons[index]] ?? ''];
      if (!placed) continue;
      // Width units keep the drawn shape when the window changes; the frame itself is the clamp,
      // so a stop dropped at the edge stays on the map.
      arm[index] = {
        x: clampNumber(placed.x * width, 40, width - 40),
        y: clampNumber(placed.y * width, 40, height - 40),
      };
    }
  }
  const points: { x: number; y: number }[] = [];
  const pointLessons: number[] = [];
  const islands: ArchipelagoIsland[] = [];
  const pad = 64;
  let cursor = 0;

  groups.forEach((group, track) => {
    const count = group.indices.length;
    const slice = arm.slice(cursor, cursor + count);
    cursor += count;

    for (let offset = 0; offset < count; offset += IMAGE_CAPACITY) {
      const lessons = group.indices.slice(offset, offset + IMAGE_CAPACITY);
      const chunk = slice.slice(offset, offset + IMAGE_CAPACITY);
      const xs = chunk.map((point) => point.x);
      const ys = chunk.map((point) => point.y);
      const left = Math.round(Math.max(0, Math.min(...xs) - pad));
      const top = Math.round(Math.max(0, Math.min(...ys) - pad));
      const right = Math.round(Math.min(width, Math.max(...xs) + pad));
      const bottom = Math.round(Math.min(height, Math.max(...ys) + pad));
      const centreX = xs.reduce((a, b) => a + b, 0) / Math.max(1, chunk.length);
      const centreY = ys.reduce((a, b) => a + b, 0) / Math.max(1, chunk.length);
      const nodes: ArchipelagoNode[] = chunk.map((point, at) => ({
        x: Math.round(point.x - left),
        y: Math.round(point.y - top),
        lesson: lessons[at],
      }));
      chunk.forEach((point, at) => {
        points.push(point);
        pointLessons.push(lessons[at]);
      });

      islands.push({
        index: islands.length,
        track,
        key: `${group.regions.join('-')}-${track}-${Math.floor(offset / IMAGE_CAPACITY)}`,
      label: group.regions.map((region) => REGION_NAME[region]).join(' · '),
      short: group.regions.map((region) => REGION_NAME[region]).join(' + '),
      region: group.regions[0],
      regions: [...group.regions],
      left,
      top,
      w: Math.max(120, right - left),
      h: Math.max(120, bottom - top),
      // The label goes to the corner of this stretch's box nearest its own stars, so a
      // constellation that sweeps across the frame is captioned where it actually is.
      labelAnchor:
        (centreY < (top + bottom) / 2 ? 't' : 'b') + (centreX < (left + right) / 2 ? 'l' : 'r'),
      labelAt: {
        x: Math.round(Math.min(Math.max(centreX - left, 70), right - left - 70)),
        y: Math.round(Math.min(Math.max(centreY - top, 20), bottom - top - 20)),
      },
      first: lessons[0],
      last: lessons[lessons.length - 1],
      count: lessons.length,
      done: Math.max(0, Math.min(lessons.length, group.done - offset)),
      nodes,
      });
    }
  });

  // The route is the arm itself: the stops come back in constellation order, and each
  // constellation's own stops in curriculum order, so the line through them never leaves the sweep.
  // A developer layout reorders the walk and bends it; the stops stay where the plateaus put them.
  const entries: RoutePoint[] = points.map((point, index) => ({
    x: point.x,
    y: point.y,
    id: design ? design.lessonIds[pointLessons[index]] : undefined,
  }));
  const ordered = design ? orderForDesign(entries, design) : entries;
  const bows = design
    ? (from: string | undefined, to: string | undefined) =>
        from && to ? design.bows[linkKey(from, to)] : undefined
    : undefined;
  const roadPoints = wander(ordered, design?.curve ?? 1, bows);
  // Straight chords need no smoothing, but a link the admin actually bent still does: a V-shaped
  // road would read as a mistake rather than a bend. Only bends on this page's own consecutive
  // stops count — the layout holds every part, and a bend drawn on another part used to raise this
  // page's smoothing for nothing.
  let bowed = false;
  if (design) {
    for (let index = 0; index < ordered.length - 1; index += 1) {
      const from = ordered[index].id;
      const to = ordered[index + 1].id;
      if (!from || !to) continue;
      const bow = design.bows[linkKey(from, to)];
      if (bow !== undefined && Math.abs(bow) > 0.001) {
        bowed = true;
        break;
      }
    }
  }
  const tension = design ? (bowed ? Math.max(0.55, Math.min(1, design.curve)) : Math.min(1, design.curve)) : 1;
  const road =
    design && design.curve <= 0 && bowed && bows
      ? chordsAndBends(ordered, bows)
      : smoothPath(roadPoints, tension);
  return {
    width,
    height,
    islands,
    points: ordered.map((point) => ({ x: point.x, y: point.y })),
    road,
    chips: roadChips(roadPoints),
  };
}

/**
 * The drawn order, as a prefix of the layout's chains plus everything those chains did not reach.
 *
 * A page shows one slice of the city, so the layout's full order names stops this map does not
 * have; those are skipped. A stop no link mentions is appended in its generated order, which keeps
 * every platform on the one road instead of stranding the unjoined tail of the curriculum.
 */
function orderForDesign(entries: readonly RoutePoint[], design: ArchipelagoDesign): RoutePoint[] {
  const byId = new Map<string, RoutePoint>();
  const ids: string[] = [];
  for (const entry of entries) {
    if (!entry.id) continue;
    byId.set(entry.id, entry);
    ids.push(entry.id);
  }
  // The same rule the editor's chain preview uses, applied to this map's own generated order: a
  // link moves what follows a stop, and every stop no link mentions keeps its place. With no links
  // the order is exactly the generated one, so moving a slider alone cannot rearrange the city.
  const out: RoutePoint[] = [];
  for (const id of routeOrder(ids, design.links)) {
    const entry = byId.get(id);
    if (entry) out.push(entry);
  }
  for (const entry of entries) if (!entry.id && !out.includes(entry)) out.push(entry);
  return out;
}


/**
 * A camera window onto one world. The slice carries the same road geometry as the full world
 * (so dashes and paint line up across a seam) but only the stops, islands and chips inside
 * its window, translated into slice coordinates.
 */
export function sliceArchipelago(world: Archipelago, top: number, bottom: number): Archipelago {
  const origin = Math.max(0, Math.round(top));
  const height = Math.max(1, Math.round(bottom) - origin);
  const inside = (y: number) => y >= origin && y < origin + height;
  const islands = world.islands
    .filter((island) => island.top < origin + height && island.top + island.h > origin)
    .map((island) => ({
      ...island,
      top: island.top - origin,
      nodes: island.nodes.filter((node) => inside(island.top + node.y)),
    }));
  const points = world.points
    .filter((point) => inside(point.y))
    .map((point) => ({ x: point.x, y: point.y - origin }));
  const chips = world.chips
    .filter((chip) => inside(chip.y))
    .map((chip) => ({ x: chip.x, y: chip.y - origin }));
  return { ...world, height, islands, points, chips, origin, totalHeight: world.height };
}
/**
 * The stacked chain, kept for phones: at most ten stops on a part, one mostly vertical trail down
 * the 1200x2412 plate.
 *
 * The five-column switchback crowded forty-five chips into the band and spent the whole road
 * crossing the frame left and right. The trail now runs down a scrolling world at one stop per
 * 242 world px - ten plaques at most in any screenful - on one long, smooth double-harmonic bend,
 * so the dashes read as a road going down the city rather than a jitter around a straight line.
 */
function buildStacked(districts: readonly PathDistrict[], width: number, minHeight = 0): Archipelago {
  const total = districts.reduce((sum, district) => sum + district.count, 0);
  // The world is at least the frozen 2412 px band, so a full ten-stop part uses all of it; a
  // shorter part keeps the pitch cap and centres its trail in the band instead of stranding it.
  const span = Math.max(1, total - 1);
  const height = Math.max(
    1,
    Math.round(minHeight),
    Math.round(PHONE_TOP_AIR + PHONE_BOTTOM_AIR + span * PHONE_ROW_PITCH)
  );
  const pitch = PHONE_ROW_PITCH;
  const startY = PHONE_TOP_AIR;
  const sway = width * PHONE_SWAY;
  const phase = drift(total * 17 + 3) * Math.PI * 2;
  const left = 12;
  const islandW = width - 24;

  const runs: ArchipelagoNode[][] = [];
  const points: { x: number; y: number }[] = [];
  let stop = 0;
  for (const district of districts) {
    const nodes: ArchipelagoNode[] = [];
    for (let offset = 0; offset < district.count; offset += 1) {
      const lesson = district.first + offset;
      // Two smooth harmonics: one long bend with a shallow second one, so the road keeps curving
      // across the part instead of stepping left and right at every stop.
      const t = stop * PHONE_SWAY_STEP + phase;
      const x = width / 2 + sway * (Math.sin(t) * 0.84 + Math.sin(t * 2 + 0.7) * 0.16);
      const y = startY + stop * pitch;
      const worldX = Math.round(Math.min(width - 90, Math.max(90, x)));
      const worldY = Math.round(Math.min(height - 60, Math.max(60, y)));
      nodes.push({ x: worldX, y: worldY, lesson });
      points.push({ x: worldX, y: worldY });
      stop += 1;
    }
    runs.push(nodes);
  }

  const islands: ArchipelagoIsland[] = districts.map((district, index) => {
    const run = runs[index];
    const ys = run.map((node) => node.y);
    const top = Math.round(Math.max(0, Math.min(...ys) - 92));
    const bottom = Math.round(Math.min(height, Math.max(...ys) + 92));
    return {
      index,
      track: index,
      key: `${district.key}-${index}`,
      label: district.label,
      short: district.short,
      region: district.region,
      regions: [district.region],
      left,
      top,
      w: islandW,
      h: Math.round(Math.max(120, bottom - top)),
      labelAnchor: 'tl',
      labelAt: { x: Math.round(islandW / 2), y: 24 },
      first: district.first,
      last: district.last,
      count: district.count,
      done: district.done,
      nodes: run.map((node) => ({ x: node.x - left, y: node.y - top, lesson: node.lesson })),
    };
  });

  // No wander on the phone: the trail is drawn exactly through its stops, so every bend comes from
  // the curve itself rather than from a random bow added between each pair of platforms.
  return {
    width,
    height,
    islands,
    points,
    road: smoothPath(points),
    chips: roadChips(points),
  };
}
