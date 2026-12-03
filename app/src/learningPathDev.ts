import type { PathRegionId } from './learningPathRegions.ts';

// The chain rules are shared with the map generator, which must not depend on this editor document.
// They are re-exported here so the editor and its tests have one import for the whole model.
export { linkKey, routeOrder } from './learningPathRoute.ts';

/**
 * The Learning Path's developer layout (`app/src/learningPathDev.ts`).
 *
 * The map is generated: the road is a switchback, the stops are sampled along it, and each district
 * is painted from a picture that ships with the build. That is a good default and a bad ceiling —
 * an admin who wants the Python quarter to open on a plaza, or the path to sweep around a landmark,
 * has no way to say so.
 *
 * Developer mode is that way. It keeps one small document of *overrides* beside the generated map:
 * where a stop has been carried to, which stop follows which, how hard each link bows, and a picture
 * uploaded for a track. Nothing here replaces the generator — an override is drawn on top of it, and
 * a layout with no overrides is byte-for-byte the old map. That is what makes Reset honest: delete
 * the document and the generated city is back.
 *
 * The document lives in `localStorage`, not on the server: this is a map editor, not a second
 * curriculum store, and the map has to open without a network. Export/Import is how a layout leaves
 * the browser it was drawn in.
 *
 * Everything in this file is pure (except the four storage helpers at the bottom, which take a store
 * so a test can pass a fake one). `scripts/test_learning_path.mjs` runs it under Node's type
 * stripping, so it must not import React or read `import.meta.env`.
 */

export const DEV_LAYOUT_KEY = 'mechalab.learningPath.layout.v1';
export const DEV_MODE_KEY = 'mechalab.learningPath.devMode.v1';
export const DEV_LAYOUT_VERSION = 1 as const;

/** A stop's place, as a fraction of the map's width. Width units keep the shape across resizes. */
export interface DevPoint {
  x: number;
  y: number;
}

/**
 * One drawn connection. The stop order the trail follows is the chain these links make; `bow` is
 * how far that one link bends off its chord, -1..1, on top of the map's own curvature.
 */
export interface DevLink {
  from: string;
  to: string;
  bow: number;
}

/** A track's own background picture, and where its street runs down the picture's height. */
export interface DevArt {
  src: string;
  streetCentre: number;
}

export interface DevLayout {
  version: typeof DEV_LAYOUT_VERSION;
  updatedAt: string;
  /** Global curvature, 0 (straight chords) to 2 (sweeping bends). 1 is the generated road. */
  curve: number;
  /** Lesson id → position, as a fraction of the map width. A stop not listed keeps its own place. */
  nodes: Record<string, DevPoint>;
  links: DevLink[];
  art: Partial<Record<PathRegionId, DevArt>>;
}

export const REGION_LABELS: Record<PathRegionId, string> = {
  programming: 'Python',
  electronics: 'Circuits',
  cad: 'CAD',
  robotics: 'Robotics',
  mathematics: 'Math',
};

export const REGIONS: readonly PathRegionId[] = [
  'programming',
  'electronics',
  'cad',
  'robotics',
  'mathematics',
];

/** The centre the artwork's own street sits at, before anyone moves it. */
export const DEFAULT_STREET_CENTRE = 0.49;

/**
 * A compact reference to the picture shipped for a region.
 *
 * A local override used to store a full copy of every background it could see, so a shipped design
 * with several photographs could fill the browser's store before the admin moved a single stop. The
 * stored document now says "use the shipped picture for this region"; the page resolves it once the
 * shipped design arrives, and export still writes the bytes, so a published file is self-contained.
 */
export const SHIPPED_ART_PREFIX = 'shipped:';

export function shippedArtRef(region: PathRegionId): string {
  return `${SHIPPED_ART_PREFIX}${region}`;
}

export function isShippedArtRef(src: string, region: PathRegionId): boolean {
  return src === shippedArtRef(region);
}

export function emptyLayout(now = new Date().toISOString()): DevLayout {
  return {
    version: DEV_LAYOUT_VERSION,
    updatedAt: now,
    curve: 1,
    nodes: {},
    links: [],
    art: {},
  };
}

function stamp(layout: DevLayout): DevLayout {
  return { ...layout, updatedAt: new Date().toISOString() };
}

function round(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/** Why a connection cannot be drawn, or `null` when it can. */
export function connectProblem(
  links: readonly DevLink[],
  from: string,
  to: string
): string | null {
  if (!from || !to) return 'Pick two stops.';
  if (from === to) return 'A stop cannot follow itself.';
  if (links.some((link) => link.from === from && link.to === to)) {
    return 'Those stops are already joined.';
  }
  // A cycle would have no start, and the trail would never leave it. Refuse it at the seam the
  // admin can see rather than silently reordering half the map.
  const next = new Map<string, string>();
  for (const link of links) if (!next.has(link.from)) next.set(link.from, link.to);
  let cursor: string | undefined = to;
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor)) {
    if (cursor === from) return 'That would close a loop in the trail.';
    seen.add(cursor);
    cursor = next.get(cursor);
  }
  return null;
}

/** Join two stops. An existing follower of `from`, or feeder of `to`, is replaced. */
export function connectNodes(layout: DevLayout, from: string, to: string): DevLayout {
  if (connectProblem(layout.links, from, to)) return layout;
  const kept = layout.links.filter((link) => link.from !== from && link.to !== to);
  return stamp({ ...layout, links: [...kept, { from, to, bow: 0 }] });
}

export function disconnectNodes(layout: DevLayout, from: string, to: string): DevLayout {
  const links = layout.links.filter((link) => !(link.from === from && link.to === to));
  return links.length === layout.links.length ? layout : stamp({ ...layout, links });
}

export function setLinkBow(layout: DevLayout, from: string, to: string, bow: number): DevLayout {
  if (!layout.links.some((link) => link.from === from && link.to === to)) return layout;
  const value = clamp(Number.isFinite(bow) ? bow : 0, -1, 1);
  return stamp({
    ...layout,
    links: layout.links.map((link) =>
      link.from === from && link.to === to ? { ...link, bow: round(value) } : link
    ),
  });
}

/** Move a stop to a fraction of the map's width. */
export function moveNode(
  layout: DevLayout,
  id: string,
  x: number,
  y: number,
  width: number
): DevLayout {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !(width > 0)) return layout;
  return stamp({
    ...layout,
    nodes: {
      ...layout.nodes,
      [id]: { x: round(clamp(x / width, 0, 1)), y: round(clamp(y / width, 0, 10)) },
    },
  });
}

/** Give a stop back to the generator. */
export function resetNode(layout: DevLayout, id: string): DevLayout {
  if (!(id in layout.nodes)) return layout;
  const nodes = { ...layout.nodes };
  delete nodes[id];
  return stamp({ ...layout, nodes });
}

export function setCurve(layout: DevLayout, curve: number): DevLayout {
  return stamp({ ...layout, curve: round(clamp(Number.isFinite(curve) ? curve : 1, 0, 2)) });
}

export function setTrackArt(layout: DevLayout, region: PathRegionId, art: DevArt): DevLayout {
  return stamp({
    ...layout,
    art: {
      ...layout.art,
      [region]: {
        src: art.src,
        streetCentre: round(clamp(art.streetCentre, 0.2, 0.8)),
      },
    },
  });
}

export function setStreetCentre(
  layout: DevLayout,
  region: PathRegionId,
  streetCentre: number
): DevLayout {
  const current = layout.art[region];
  if (!current) return layout;
  return setTrackArt(layout, region, { ...current, streetCentre });
}

export function clearTrackArt(layout: DevLayout, region: PathRegionId): DevLayout {
  if (!layout.art[region]) return layout;
  const art = { ...layout.art };
  delete art[region];
  return stamp({ ...layout, art });
}

/** iOS Safari's data-URL ceiling is the smallest one worth respecting here. */
export const MAX_ART_BYTES = 900_000;

/**
 * Read one document, refusing a version this build does not know.
 *
 * `sanitizeLayout` is deliberately tolerant of fields, but the version is the one thing it cannot
 * guess at: a file from a newer build may mean something else by its shape. Returns `null` so an
 * import can say so, while a stored document simply falls back to the generated city.
 */
export function parseLayout(value: unknown): DevLayout | null {
  if (!value || typeof value !== 'object') return null;
  if ((value as { version?: unknown }).version !== DEV_LAYOUT_VERSION) return null;
  return sanitizeLayout(value);
}

/**
 * Read a layout back from anything: an export file, a hand-edit, a document written by an older
 * build. Unknown and out-of-range values are dropped rather than trusted — a corrupt position would
 * throw the whole map into the corner, and the generator is always a safe place to fall back to.
 */
export function sanitizeLayout(value: unknown): DevLayout {
  const empty = emptyLayout();
  if (!value || typeof value !== 'object') return empty;
  const raw = value as Record<string, unknown>;
  const curve =
    typeof raw.curve === 'number' && Number.isFinite(raw.curve)
      ? round(clamp(raw.curve, 0, 2))
      : 1;

  const nodes: Record<string, DevPoint> = {};
  if (raw.nodes && typeof raw.nodes === 'object') {
    for (const [id, point] of Object.entries(raw.nodes as Record<string, unknown>)) {
      if (!id || !point || typeof point !== 'object') continue;
      const entry = point as Record<string, unknown>;
      if (typeof entry.x !== 'number' || typeof entry.y !== 'number') continue;
      if (!Number.isFinite(entry.x) || !Number.isFinite(entry.y)) continue;
      if (entry.x < 0 || entry.x > 1 || entry.y < 0 || entry.y > 10) continue;
      nodes[id] = { x: round(entry.x), y: round(entry.y) };
    }
  }

  const links: DevLink[] = [];
  const takenFrom = new Set<string>();
  const takenTo = new Set<string>();
  if (Array.isArray(raw.links)) {
    for (const entry of raw.links) {
      if (!entry || typeof entry !== 'object') continue;
      const link = entry as Record<string, unknown>;
      if (typeof link.from !== 'string' || typeof link.to !== 'string') continue;
      if (!link.from || !link.to || link.from === link.to) continue;
      if (takenFrom.has(link.from) || takenTo.has(link.to)) continue;
      takenFrom.add(link.from);
      takenTo.add(link.to);
      links.push({
        from: link.from,
        to: link.to,
        bow:
          typeof link.bow === 'number' && Number.isFinite(link.bow)
            ? round(clamp(link.bow, -1, 1))
            : 0,
      });
    }
  }

  const art: Partial<Record<PathRegionId, DevArt>> = {};
  if (raw.art && typeof raw.art === 'object') {
    for (const region of REGIONS) {
      const entry = (raw.art as Record<string, unknown>)[region];
      if (!entry || typeof entry !== 'object') continue;
      const picture = entry as Record<string, unknown>;
      // Only a picture carried inside the document, or a reference to the one the build ships: an
      // imported URL would make every map open a request to a server nobody chose, and the plate
      // canvas has no error surface to show. A reference names its own region, so a hand-edited file
      // cannot point the Python quarter at the robotics picture.
      if (typeof picture.src !== 'string') continue;
      const carried = picture.src.startsWith('data:image/');
      const referenced = isShippedArtRef(picture.src, region);
      if (!carried && !referenced) continue;
      if (carried && picture.src.length > MAX_ART_BYTES * 1.4) continue;
      const centre =
        typeof picture.streetCentre === 'number' && Number.isFinite(picture.streetCentre)
          ? picture.streetCentre
          : DEFAULT_STREET_CENTRE;
      art[region] = { src: picture.src, streetCentre: round(clamp(centre, 0.2, 0.8)) };
    }
  }

  const updatedAt =
    typeof raw.updatedAt === 'string' && raw.updatedAt.length > 0
      ? raw.updatedAt
      : empty.updatedAt;

  return { version: DEV_LAYOUT_VERSION, updatedAt, curve, nodes, links, art };
}

/** Whether the document asks the generator for anything at all. */
export function hasGeometry(layout: DevLayout): boolean {
  return (
    Object.keys(layout.nodes).length > 0 || layout.links.length > 0 || layout.curve !== 1
  );
}

export function hasArt(layout: DevLayout): boolean {
  return Object.keys(layout.art).length > 0;
}

export function artCount(layout: DevLayout): number {
  return Object.keys(layout.art).length;
}

/** True when a document actually changes the generated map; an empty document is not a design. */
export function hasDesign(layout: DevLayout): boolean {
  return hasGeometry(layout) || hasArt(layout);
}

/** A summary for the editor's status line. */
export function describeLayout(layout: DevLayout): string {
  const moved = Object.keys(layout.nodes).length;
  const parts: string[] = [];
  if (moved) parts.push(`${moved} stop${moved === 1 ? '' : 's'} moved`);
  if (layout.links.length) {
    parts.push(`${layout.links.length} link${layout.links.length === 1 ? '' : 's'}`);
  }
  if (layout.curve !== 1) parts.push(`curve ${Math.round(layout.curve * 100)}%`);
  const pictures = artCount(layout);
  if (pictures) parts.push(`${pictures} background${pictures === 1 ? '' : 's'}`);
  return parts.length ? parts.join(' · ') : 'The generated city';
}

/** The store shape the helpers need, so a test can pass a fake and a locked browser can pass null. */
export interface DevStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function browserStore(): DevStore | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

export interface DevLayoutState {
  layout: DevLayout;
  /** True only for a document that actually changes the map; an empty file is not an override. */
  present: boolean;
}

/**
 * Read this browser's override, and whether it really is one.
 *
 * A visitor with no stored document must fall through to the shipped design, and a stored document
 * that changes nothing must not hide that design either. That distinction is why the page cannot
 * just ask `Boolean(localStorage.getItem(…))`.
 */
export function readDevLayoutResult(store: DevStore | null = browserStore()): DevLayoutState {
  if (!store) return { layout: emptyLayout(), present: false };
  try {
    const raw = store.getItem(DEV_LAYOUT_KEY);
    if (!raw) return { layout: emptyLayout(), present: false };
    // A document from a newer build is not guessed at: its version field is what says the shape.
    const layout = parseLayout(JSON.parse(raw));
    if (!layout) return { layout: emptyLayout(), present: false };
    return { layout, present: hasDesign(layout) };
  } catch {
    return { layout: emptyLayout(), present: false };
  }
}

export function readDevLayout(store: DevStore | null = browserStore()): DevLayout {
  return readDevLayoutResult(store).layout;
}

/** Returns what could not be saved, so the editor can say "too large" instead of "saved". */
export function writeDevLayout(layout: DevLayout, store: DevStore | null = browserStore()): string | null {
  if (!store) return 'This browser blocks local storage, so the layout was not saved.';
  try {
    store.setItem(DEV_LAYOUT_KEY, JSON.stringify(layout));
    return null;
  } catch {
    return 'The layout is too large for this browser’s storage. Remove a background image and try again.';
  }
}

export function clearDevLayout(store: DevStore | null = browserStore()): string | null {
  if (!store) return 'This browser blocks local storage, so the local design cannot be discarded here.';
  try {
    store.removeItem(DEV_LAYOUT_KEY);
    return null;
  } catch {
    return 'This browser blocks local storage, so the local design cannot be discarded here.';
  }
}

export function readDevMode(store: DevStore | null = browserStore()): boolean {
  try {
    return store?.getItem(DEV_MODE_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeDevMode(on: boolean, store: DevStore | null = browserStore()): void {
  try {
    if (on) store?.setItem(DEV_MODE_KEY, '1');
    else store?.removeItem(DEV_MODE_KEY);
  } catch {
    // A closed store only forgets the toggle between visits.
  }
}
