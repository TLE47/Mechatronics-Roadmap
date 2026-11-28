import type { PathDistrict } from './learningPath.ts';
import type { PathRegionId } from './learningPathRegions.ts';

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
 * A phone keeps the stacked chain: 97 stops cannot become a diorama on a 390 px screen without
 * shrinking every marker below a touch target, so `compact` returns the vertical arrangement.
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
  /** Index into the plateau list. */
  index: number;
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
}

/** A small, exact drift so no two slabs sit on the same axis. Integer hash: every engine agrees. */
function drift(seed: number): number {
  let value = Math.imul(seed + 7, 2246822519);
  value = Math.imul(value ^ (value >>> 15), 3266489917);
  return ((value ^ (value >>> 13)) >>> 0) / 4294967296;
}

/**
 * A smooth path through the points: Catmull-Rom, converted to cubic segments.
 */
function smoothPath(points: readonly { x: number; y: number }[]): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  const at = (index: number) => points[Math.max(0, Math.min(points.length - 1, index))];
  let d = `M ${points[0].x} ${points[0].y}`;
  for (let index = 0; index < points.length - 1; index += 1) {
    const p0 = at(index - 1);
    const p1 = at(index);
    const p2 = at(index + 1);
    const p3 = at(index + 2);
    d += ` C ${p1.x + (p2.x - p0.x) / 6} ${p1.y + (p2.y - p0.y) / 6}, ${
      p2.x - (p3.x - p1.x) / 6
    } ${p2.y - (p3.y - p1.y) / 6}, ${p2.x} ${p2.y}`;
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

export interface ArchipelagoOptions {
  /** The width the page will draw into, in pixels. */
  width: number;
  /** A phone: the stacked chain, one platform per row. */
  compact?: boolean;
}

export function buildArchipelago(
  districts: readonly PathDistrict[],
  options: ArchipelagoOptions
): Archipelago {
  const width = Math.max(MIN_ISLAND_W + 32, Math.round(options.width) || 1200);
  const compact = options.compact ?? false;

  if (compact) return buildStacked(districts, width);

  const groups = plateauGroups(districts);
  const total = groups.reduce((sum, group) => sum + group.indices.length, 0);
  // One road, every stop on it, in curriculum order down the map: the trip starts at the top-left
  // and travels the lanes, so a district is a stretch of road rather than a slice of a ring.
  const trip = roadTrip(width, total);
  const height = trip.height;
  const arm = trip.points;
  const points: { x: number; y: number }[] = [];
  const islands: ArchipelagoIsland[] = [];
  const pad = 64;
  let cursor = 0;

  groups.forEach((group, index) => {
    const count = group.indices.length;
    const slice = arm.slice(cursor, cursor + count);
    cursor += count;
    const xs = slice.map((point) => point.x);
    const ys = slice.map((point) => point.y);
    const left = Math.round(Math.max(0, Math.min(...xs) - pad));
    const top = Math.round(Math.max(0, Math.min(...ys) - pad));
    const right = Math.round(Math.min(width, Math.max(...xs) + pad));
    const bottom = Math.round(Math.min(height, Math.max(...ys) + pad));
    const centreX = xs.reduce((a, b) => a + b, 0) / Math.max(1, count);
    const centreY = ys.reduce((a, b) => a + b, 0) / Math.max(1, count);
    const nodes: ArchipelagoNode[] = slice.map((point, offset) => ({
      x: Math.round(point.x - left),
      y: Math.round(point.y - top),
      lesson: group.indices[offset],
    }));
    for (const point of slice) points.push(point);

    islands.push({
      index,
      key: `${group.regions.join('-')}-${index}`,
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
      first: group.first,
      last: group.last,
      count,
      done: group.done,
      nodes,
    });
  });

  // The route is the arm itself: the stops come back in constellation order, and each
  // constellation's own stops in curriculum order, so the line through them never leaves the sweep.
  return {
    width,
    height,
    islands,
    points,
    road: smoothPath(points),
  };
}

/**
 * The stacked chain, kept for phones. One platform per row, narrower slabs, down the page.
 */
function buildStacked(districts: readonly PathDistrict[], width: number): Archipelago {
  const islands: ArchipelagoIsland[] = [];
  const points: { x: number; y: number }[] = [];
  let cursor = 0;

  districts.forEach((district, index) => {
    const rows = district.count;
    const islandW = width - 24;
    const h = (rows - 1) * 72 + NODE_H + 96 + 70;
    const left = 12;
    const top = Math.round(cursor);

    const nodes: ArchipelagoNode[] = [];
    for (let offset = 0; offset < district.count; offset += 1) {
      const x = islandW / 2 + (offset % 2 === 1 ? 1 : -1) * Math.min(96, islandW * 0.16);
      const y = 96 + NODE_H / 2 + offset * 72;
      nodes.push({ x: Math.round(x), y: Math.round(y), lesson: district.first + offset });
      points.push({ x: left + Math.round(x), y: top + Math.round(y) });
    }

    islands.push({
      index,
      key: `${district.key}-${index}`,
      label: district.label,
      short: district.short,
      region: district.region,
      regions: [district.region],
      left,
      top,
      w: islandW,
      h: Math.round(h),
      labelAnchor: 'tl',
      labelAt: { x: Math.round(islandW / 2), y: 24 },
      first: district.first,
      last: district.last,
      count: district.count,
      done: district.done,
      nodes,
    });

    cursor += h + 26;
  });

  return {
    width,
    height: Math.max(1, Math.round(cursor - 26)),
    islands,
    points,
    road: smoothPath(points),
  };
}
