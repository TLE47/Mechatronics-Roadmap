import type { Archipelago, ArchipelagoIsland } from '../../learningPathIslands.ts';
import type { PathRegionId } from '../../learningPathRegions.ts';

/**
 * The district layer of the learning-path plate (`components/learningPath/trackPlates.ts`).
 *
 * Every track gets its own picture of a district — a wide strip of top-down city with one street
 * running through it — and that picture is laid along the track's own stretch of the road. The
 * strip is turned to the direction the road travels, and shifted so the artwork's own dashed lane
 * line sits exactly under the route: the learning path stops being a line over a city and becomes
 * the street the city is built around. The city above and below the street wraps the path on both
 * sides, and neighbouring plates overlap while they are still opaque, so one track's district fades
 * into the next one's without the base artwork showing between them.
 *
 * These are AI-generated illustrations, so the draggable numbers below are measured from the
 * assets, not chosen: `streetCentre` is where each picture's lane line actually runs.
 *
 * Weight: each plate is 1200x648 and 119-134 kB, paid only by the tracks a world shows (three on
 * this curriculum; robotics is never fetched until it has stops). They load after the base plate,
 * so the first paint is not waiting on them.
 */

// Public files travel with the built bundle: Pages serves the app under `/Mechatronics-Roadmap/`,
// where a root-relative path is a 404 and the district layer would silently disappear.
const BASE = (import.meta as ImportMeta & { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/';

export interface TrackArt {
  /** Public path of the artwork without the site's base, or a `data:` URL an admin uploaded. */
  src: string;
  /** Where the artwork's dashed lane line runs down its height: the route is laid on that line. */
  streetCentre: number;
}

interface TrackPlate extends TrackArt {}

/**
 * One plate per track. Circuits and CAD are the same department in the curriculum and read as one
 * street on the map; robotics has its own, and a world with no robotics stops never asks for it.
 */
const TRACK_PLATES: Record<PathRegionId, TrackPlate> = {
  programming: { src: 'learning-path/track-python.jpg', streetCentre: 0.49 },
  electronics: { src: 'learning-path/track-circuits.jpg', streetCentre: 0.49 },
  cad: { src: 'learning-path/track-circuits.jpg', streetCentre: 0.49 },
  robotics: { src: 'learning-path/track-robotics.jpg', streetCentre: 0.49 },
  mathematics: { src: 'learning-path/track-math.jpg', streetCentre: 0.5 },
};

/**
 * One plate in world px at desktop: most of a lane long, and wide enough that the street plus the
 * blocks either side of it reach past the neighbouring lane. The artwork is 1200x648, so an 860x560
 * plate is its own picture with the street still across the middle at a believable width.
 */
const TILE_ALONG = 860;
const TILE_ACROSS = 560;
/** A phone shows 390 of its 1200 world px across: its plate is scaled up so the district fills the frame. */
const PHONE_TILE_ACROSS = 1100;
/**
 * Distance between two plates along the road: shorter than one plate, so a lane is one continuous
 * avenue. A lane is ~1,200 px, so it takes two plates; the second one is mirrored along the street,
 * which shows the district from the other approach rather than repeating the same facade.
 */
const STEP = 720;

/**
 * A plate's place on the road: where its street is centred, which way the road travels there, and
 * whether the artwork is mirrored along the street.
 */
export interface PlateStamp {
  x: number;
  y: number;
  angle: number;
  /** Mirrored front-to-back along the street, not flipped over it: the rooftops stay at the top. */
  mirror: boolean;
}

/**
 * The road positions a track's plates are stamped at.
 *
 * A lane is sampled every `step` world px, starting at the track's first stop, so the artwork's
 * street follows the road around its bends. A stretch heading left is laid along the road backwards
 * (the angle is folded into the right half plane and the plate is mirrored on x) — turning the whole
 * district upside down is what a raw 180° stamp does, and it shows in every window.
 */
export function plateStamps(island: ArchipelagoIsland, step = STEP): PlateStamp[] {
  const points = island.nodes.map((node) => ({
    x: island.left + node.x,
    y: island.top + node.y,
  }));
  const stamps: PlateStamp[] = [];
  // Distance already travelled since the previous stamp; starting it at one step puts the first
  // stamp at the track's first stop.
  let since = step;
  for (let index = 1; index < points.length; index += 1) {
    const from = points[index - 1];
    const to = points[index];
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    if (length < 0.5) continue;
    const angle = Math.atan2(to.y - from.y, to.x - from.x);
    const ux = (to.x - from.x) / length;
    const uy = (to.y - from.y) / length;
    let cursor = step - since;
    while (cursor <= length) {
      // Fold the direction into the right half plane: the street still lies on the road, and the
      // rooftop order stays the right way up.
      const direction =
        angle > Math.PI / 2 ? angle - Math.PI : angle < -Math.PI / 2 ? angle + Math.PI : angle;
      const folded = direction !== angle;
      stamps.push({
        x: from.x + ux * cursor,
        y: from.y + uy * cursor,
        angle: direction,
        // The index of the stamp, not of the segment: the mirrored rhythm keeps running across a
        // bend, and a folded angle adds its half turn back as a mirror.
        mirror: (stamps.length % 2 === 1) !== folded,
      });
      cursor += step;
    }
    since = length - (cursor - step);
  }
  // A track with a single stop has no segment to walk, but it is still a district: one plate goes
  // down on the stop itself, with its street lying east-west under the trail.
  if (!stamps.length && points.length) {
    stamps.push({ x: points[0].x, y: points[0].y, angle: 0, mirror: false });
  }
  return stamps;
}

const plateLoads = new Map<string, Promise<HTMLImageElement | null>>();

/** One district plate, by its public path or its uploaded `data:` URL. A failure resolves to `null`. */
function loadPlate(src: string): Promise<HTMLImageElement | null> {
  const cached = plateLoads.get(src);
  if (cached) return cached;
  if (typeof Image === 'undefined') return Promise.resolve(null);
  const load = new Promise<HTMLImageElement | null>((resolve) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    // A picture the admin supplied lives in the document itself; only the shipped art is a path
    // under the site base.
    image.src = /^(data:|https?:)/.test(src) ? src : `${BASE}${src}`;
  });
  plateLoads.set(src, load);
  return load;
}

/**
 * Lay every track's district around its own road.
 *
 * Only the plates the world actually shows are downloaded, all of them requested at once; the
 * caller strokes the deck again afterwards, because the plates cover the ground it was laid on.
 */
export async function paintTrackPlates(
  ctx: CanvasRenderingContext2D,
  world: Archipelago,
  compact: boolean,
  art: Partial<Record<PathRegionId, TrackArt>> = {}
): Promise<void> {
  const scale = compact ? PHONE_TILE_ACROSS / TILE_ACROSS : 1;
  const along = TILE_ALONG * scale;
  const across = TILE_ACROSS * scale;
  // Developer mode's own picture replaces the shipped one for that track; everything else about
  // the plate — turning it to the road, feathering its edges, laying its street on the route — is
  // the same rule, which is what lets an uploaded photo become part of the map instead of a sticker.
  const plateFor = (region: PathRegionId): TrackArt | undefined => art[region] ?? TRACK_PLATES[region];
  // One request per distinct plate, all in flight together: a world with no robotics stops never
  // asks for that plate, and a track that shares a picture (circuits and CAD) pays for it once.
  const images = new Map(
    await Promise.all(
      Array.from(
        new Set(
          world.islands
            .map((island) => plateFor(island.region)?.src)
            .filter((src): src is string => Boolean(src))
        )
      ).map(async (src) => [src, await loadPlate(src)] as const)
    )
  );
  for (const island of world.islands) {
    const plate = plateFor(island.region);
    const image = plate ? images.get(plate.src) : null;
    if (!image || !plate) continue;
    const tile = maskedTile(image);
    if (!tile) continue;
    for (const stamp of plateStamps(island, STEP * scale)) {
      ctx.save();
      // A plate's street runs along its own x axis: turning the stamp by the road's angle lays that
      // street on the road, and the shift puts the artwork's lane line under the dashes.
      ctx.translate(stamp.x, stamp.y);
      ctx.rotate(stamp.angle);
      if (stamp.mirror) ctx.scale(-1, 1);
      ctx.drawImage(tile, -along / 2, -plate.streetCentre * across, along, across);
      ctx.restore();
    }
  }
}

const TILE_CACHE = new WeakMap<HTMLImageElement, HTMLCanvasElement | null>();

/**
 * One plate, feathered where it meets the map and the district beside it.
 *
 * The fade runs across the strip — the street and its pavements stay fully opaque, the blocks on
 * the far sides dissolve — with a short fade at the strip's ends that the next plate covers. Two
 * stamps therefore join as one avenue, and two neighbouring tracks overlap while both are still
 * opaque, so their districts blend into each other instead of into the old base artwork. Built once
 * per image and reused for every stamp.
 */
function maskedTile(image: HTMLImageElement): HTMLCanvasElement | null {
  const cached = TILE_CACHE.get(image);
  if (cached !== undefined) return cached;
  if (typeof document === 'undefined') return null;
  const width = image.width || TILE_ALONG;
  const height = image.height || TILE_ACROSS;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  // The artwork was composed at the plate's own proportions, so it maps whole: the street stays in
  // the middle and every rooftop above and below it stays where it was drawn.
  ctx.drawImage(image, 0, 0, width, height);
  ctx.globalCompositeOperation = 'destination-in';
  const across = ctx.createLinearGradient(0, 0, 0, height);
  across.addColorStop(0, 'rgba(0,0,0,0)');
  across.addColorStop(0.12, 'rgba(0,0,0,1)');
  across.addColorStop(0.88, 'rgba(0,0,0,1)');
  across.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = across;
  ctx.fillRect(0, 0, width, height);
  const ends = ctx.createLinearGradient(0, 0, width, 0);
  ends.addColorStop(0, 'rgba(0,0,0,0)');
  ends.addColorStop(0.06, 'rgba(0,0,0,1)');
  ends.addColorStop(0.94, 'rgba(0,0,0,1)');
  ends.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = ends;
  ctx.fillRect(0, 0, width, height);
  TILE_CACHE.set(image, canvas);
  return canvas;
}
