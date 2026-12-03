/**
 * The rules a drawn trail follows (`app/src/learningPathRoute.ts`).
 *
 * Developer mode lets an admin join one stop to another, and both sides of that gesture need the
 * same answer: the editor draws the curve under the pointer, and `learningPathIslands` strokes the
 * road through the same stop. The bend geometry therefore lives here, once, and is imported by both
 * — the map generator has no business importing the editor's document, and two copies of a normal
 * vector is exactly how a handle ends up bending the road the other way.
 *
 * Pure, dependency-free, and exercised by `scripts/test_learning_path.mjs` under Node.
 */

export interface RoutePoint {
  x: number;
  y: number;
}

/** A connection, with no view on how it is drawn. */
export interface RouteLink {
  from: string;
  to: string;
}

/** The stable key two stops are joined by: a link is identified by its ends, not a stored id. */
export function linkKey(from: string, to: string): string {
  return `${from}\u0000${to}`;
}

/**
 * The order the trail walks, from the links and the order the caller supplies.
 *
 * A layout may join any stop to any other, but the map still has one dashed path: the links are read
 * as chains, and every stop appears exactly once. A link chooses what follows a stop; it never
 * removes a stop from the map. Stops no link mentions keep the caller's order, which for the map is
 * the generated road order — so joining two stops cannot silently rearrange the rest.
 */
export function routeOrder(
  ids: readonly string[],
  links: readonly RouteLink[]
): string[] {
  const present = new Set(ids);
  const next = new Map<string, string>();
  const previous = new Map<string, string>();
  for (const link of links) {
    if (!present.has(link.from) || !present.has(link.to) || link.from === link.to) continue;
    // One successor and one predecessor per stop is what keeps the result a set of chains rather
    // than a graph the single road cannot express.
    if (next.has(link.from) || previous.has(link.to)) continue;
    next.set(link.from, link.to);
    previous.set(link.to, link.from);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (start: string) => {
    let cursor: string | undefined = start;
    while (cursor && !seen.has(cursor)) {
      out.push(cursor);
      seen.add(cursor);
      cursor = next.get(cursor);
    }
  };
  // A chain starts where nothing points; a closed loop has no such stop, so the second pass picks
  // it up at its first supplied stop.
  for (const id of ids) if (!previous.has(id)) walk(id);
  for (const id of ids) if (!seen.has(id)) walk(id);
  return out;
}

/** How far a bend reaches off its chord, as a share of the chord's length. */
export const LINK_BEND_REACH = 0.28;

/**
 * The on-curve point a drawn link bends through, and the quadratic control that draws it.
 *
 * The offset is measured along the chord's **normal**, so the gesture is the same in every
 * direction: a positive bow lands on the normal's side — below a rightward chord, above a leftward
 * one — and a negative bow on the other. A downward or leftward link used to take a fixed-axis bow
 * instead, which mirrored the handle's meaning on half the map.
 *
 * The control point sits twice as far out because a quadratic reaches half its control offset at
 * its midpoint — that makes `apex` both the road's midpoint and the editor's handle.
 */
export function linkApex(
  from: RoutePoint,
  to: RoutePoint,
  bow: number
): { apex: RoutePoint; control: RoutePoint } {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy) || 1;
  const normal = { x: -dy / length, y: dx / length };
  const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
  const offset = bow * length * LINK_BEND_REACH;
  return {
    apex: { x: mid.x + normal.x * offset, y: mid.y + normal.y * offset },
    control: { x: mid.x + normal.x * offset * 2, y: mid.y + normal.y * offset * 2 },
  };
}

/** The bend a pointer at `point` describes for the link, clamped to the slider's -1..1. */
export function linkBowAt(from: RoutePoint, to: RoutePoint, point: RoutePoint): number {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy) || 1;
  const normal = { x: -dy / length, y: dx / length };
  const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
  const reach = length * LINK_BEND_REACH;
  if (reach <= 0) return 0;
  const value = ((point.x - mid.x) * normal.x + (point.y - mid.y) * normal.y) / reach;
  return Math.min(1, Math.max(-1, value));
}
