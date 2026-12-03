import type { Archipelago } from '../../learningPathIslands.ts';
import type { PathRegionId } from '../../learningPathRegions.ts';
import { paintTrackPlates, type TrackArt } from './trackPlates.ts';

/**
 * The map's painted ground (`components/learningPath/paintedPlate.ts`).
 *
 * The base artwork is a single 2.5D render of the city, stretched under the whole world. On top of
 * it `trackPlates` lays one district picture per track along that track's own road, so the learning
 * path travels down a street that belongs to the district around it. The road itself is not part of
 * either picture: it is stroked here from `world.road`, the polyline that also feeds the dashes and
 * the stop positions, so the deck lies exactly under the route on every page and width.
 */
// Public files travel with the built bundle: Pages serves the app under `/Mechatronics-Roadmap/`,
// where a root-relative path is a 404 and the plate would fall back to its flat base.
const BASE = (import.meta as ImportMeta & { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/';
const CITY_IMAGE = `${BASE}learning-path/city-mid.jpg`;

/**
 * One band of the phone plate, in world px: 784 screen px at the 0.325 camera. The frozen reference
 * strip is drawn at this size; a taller scrolling world repeats it in bands of this height.
 */
export const PHONE_PLATE_HEIGHT = 2412;

let city: Promise<HTMLImageElement | null> | null = null;

function loadCity(): Promise<HTMLImageElement | null> {
  if (city) return city;
  if (typeof Image === 'undefined') return Promise.resolve(null);
  city = new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = CITY_IMAGE;
  });
  return city;
}

/**
 * Start the base plate's download with the page's own code, not with its first paint.
 *
 * The map cannot draw its plate until this one 108 kB JPEG has arrived, and the paint effect used
 * to ask for it only after React had rendered the whole city and measured the world. Requesting it
 * while this module is evaluated overlaps the download with that work — which on a cold visit is
 * the difference between the city arriving with the map and arriving after it.
 */
if (typeof Image !== 'undefined') void loadCity();

/**
 * Paint the plate straight into the page's own canvas.
 *
 * This used to be a detached canvas encoded with `toBlob('image/png')`, then shown as an object
 * URL. On a phone that was a 2,215 x 5,826 surface — 12.9 MP — which Chrome spent **7.3 s**
 * turning into a 14.5 MB PNG that took another 1.4 s to decode: the map sat on its placeholder for
 * ten seconds before the road and the city arrived. Drawing into an on-page canvas removes the
 * encode, the blob and the decode, and painting for the screen instead of the world removes most
 * of the pixels.
 */
export async function paintPlate({
  world,
  band,
  compact,
  scale = 1,
  displayWidth = 0,
  pixelRatio = 1,
  canvas,
  art = {},
}: {
  world: Archipelago;
  band: number;
  compact: boolean;
  /** World px per displayed px: the phone world is wider than its frame. */
  scale?: number;
  /** The plate's rendered width in CSS px (zoom included), and the device pixel ratio. */
  displayWidth?: number;
  pixelRatio?: number;
  /** The element in the map to paint into. */
  canvas: HTMLCanvasElement;
  /** Developer mode's per-track pictures, replacing the shipped art for those tracks. */
  art?: Partial<Record<PathRegionId, TrackArt>>;
}): Promise<boolean> {
  void band;
  const w = Math.max(1, Math.round(world.width));
  const h = Math.max(1, Math.round(world.height));
  // Load first, resize second: resizing clears the surface, and a cleared plate over the loaded
  // placeholder is a flash of nothing at all.
  const image = await loadCity();
  // Paint for the screen, not for the world. A phone world is ~3x wider than the frame it is
  // zoomed into, so drawing 1,200 x 5,826 and showing it at 390 x 1,893 spent 9.5x the pixels for
  // detail no eye can resolve. One and a half device pixels per screen pixel keeps the city's
  // thin neon edges smooth (a strict 1:1 plate measured 1.7 points rougher against the reference);
  // two is the cap, where phones with a very high density stop telling the difference.
  const target = displayWidth > 0 ? displayWidth * Math.max(1.5, Math.min(pixelRatio, 2)) : w;
  const resolution = Math.max(0.25, Math.min(1, target / w));
  canvas.width = Math.max(1, Math.round(w * resolution));
  canvas.height = Math.max(1, Math.round(h * resolution));
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  // Every coordinate below stays in world px; the transform maps them onto the painted pixels.
  ctx.setTransform(canvas.width / w, 0, 0, canvas.height / h, 0, 0);
  const deviceY = canvas.height / h;
  if (image) {
    const fitH = w / (image.width / image.height);
    if (h > fitH * 1.5) {
      // A tall phone world: the frozen reference strip is drawn as the first band, then repeated in
      // vertically mirrored bands so the city keeps scrolling under the trail instead of stopping or
      // being stretched. The first band is exactly the frozen plate: the x=522 w=347 h=752 crop of
      // the 1392x752 source, stretched 347 -> 1200 across (3.46x) and 752 -> 2412 down (3.21x); at
      // the 0.325 camera that is 390x784 on screen, the whole frozen band, not 347*0.325 (113 px).
      const cropW = image.width * (347 / 1392);
      // The band is measured in painted pixels, and every tile boundary is rounded in that space,
      // so two bands cannot leave a hairline of background between them.
      const bandWorld = Math.max(1, Math.min(PHONE_PLATE_HEIGHT, h));
      const bandPixels = Math.max(1, Math.round(bandWorld * deviceY));
      // Bake the strip and its vignette once. Flipping the finished band keeps both the picture and
      // the darkening continuous across every seam, so the repeat reads as one long city.
      const tile = document.createElement('canvas');
      tile.width = canvas.width;
      tile.height = bandPixels;
      const tctx = tile.getContext('2d');
      if (!tctx) return false;
      tctx.setTransform(tile.width / w, 0, 0, tile.height / bandWorld, 0, 0);
      tctx.drawImage(
        image,
        (image.width - cropW) / 2,
        0,
        cropW,
        image.height,
        0,
        0,
        w,
        bandWorld
      );
      const tileFade = tctx.createLinearGradient(0, 0, 0, bandWorld);
      tileFade.addColorStop(0, 'rgba(4,7,16,0.06)');
      tileFade.addColorStop(0.32, 'rgba(4,7,16,0.01)');
      tileFade.addColorStop(0.72, 'rgba(4,7,16,0.02)');
      tileFade.addColorStop(1, 'rgba(4,7,16,0.14)');
      tctx.fillStyle = tileFade;
      tctx.fillRect(0, 0, w, bandWorld);
      for (let top = 0, flip = false; top < canvas.height; top += bandPixels, flip = !flip) {
        const room = Math.min(bandPixels, canvas.height - top);
        // The seam takes the previous band's bottom edge: a flipped band starts from its own bottom.
        const sy = flip ? bandPixels - room : 0;
        ctx.save();
        // A flipped band is drawn downward from its own top edge: translate past the room it fills,
        // then flip the axis, or the tile lands back over the band above and leaves a black gap.
        ctx.translate(0, flip ? (top + room) / deviceY : top / deviceY);
        if (flip) ctx.scale(1, -1);
        ctx.drawImage(tile, 0, sy, tile.width, room, 0, 0, w, room / deviceY);
        ctx.restore();
      }
    } else {
      // Width-fit, not cover: the measured band is the artwork's own frame, so the plate must
      // show the whole picture instead of a zoomed centre crop. The world runs on below the
      // band; a stretched slice of the plate's dark base fades into it.
      const dh = w / (image.width / image.height);
      ctx.drawImage(image, 0, 0, w, dh);
      if (dh < h) {
        const strip = Math.min(48, image.height * 0.08);
        ctx.drawImage(image, 0, image.height - strip, image.width, strip, 0, dh, w, h - dh);
        const fade = ctx.createLinearGradient(0, dh - 24, 0, h);
        fade.addColorStop(0, 'rgba(4,6,15,0)');
        fade.addColorStop(1, 'rgba(4,6,15,0.96)');
        ctx.fillStyle = fade;
        ctx.fillRect(0, dh - 24, w, h - dh + 24);
      }
    }
  } else {
    ctx.fillStyle = '#0a1020';
    ctx.fillRect(0, 0, w, h);
  }

  const road = new Path2D(world.road);
  // The road goes down with the base, so the map is complete while the districts download; it is
  // stroked again over the districts, which cover the deck they were laid over.
  paintRoad(ctx, road, compact, scale);

  await paintTrackPlates(ctx, world, compact, art);

  // Seat the city into the map: darken the far top and bottom so the HUD and legend read,
  // and cool the whole plate toward the route's neon rather than leaving a raw photo.
  paintVignette(ctx, w, h);
  // The final deck goes over whatever ground arrived last — the districts, or the base when they
  // could not be loaded, which is why this is not conditional.
  paintRoad(ctx, road, compact, scale);

  return true;
}

/** The map's own dusk: a thin veil at the top and bottom so the floating HUD reads over the city. */
function paintVignette(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number
): void {
  const vignette = ctx.createLinearGradient(0, 0, 0, h);
  vignette.addColorStop(0, 'rgba(4,7,16,0.06)');
  vignette.addColorStop(0.32, 'rgba(4,7,16,0.01)');
  vignette.addColorStop(0.72, 'rgba(4,7,16,0.02)');
  vignette.addColorStop(1, 'rgba(4,7,16,0.14)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, w, h);
}

/** The road along the learning path: wide dark deck, neon kerb lines, a lit core. */
function paintRoad(
  ctx: CanvasRenderingContext2D,
  path: Path2D,
  compact: boolean,
  scale: number
): void {
  const width = (compact ? 26 : 30) * scale;
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // Soft halo, then the deck: the street has to sit on the render, not float on top of it.
  ctx.strokeStyle = 'rgba(64,196,255,0.10)';
  ctx.lineWidth = width + 30 * scale;
  ctx.stroke(path);
  ctx.strokeStyle = 'rgba(18,24,42,0.82)';
  ctx.lineWidth = width + 14 * scale;
  ctx.stroke(path);
  ctx.strokeStyle = '#202a44';
  ctx.lineWidth = width;
  ctx.stroke(path);
  ctx.strokeStyle = 'rgba(126,152,198,0.5)';
  ctx.lineWidth = Math.max(1.4, 1.6 * scale);
  ctx.stroke(path);

  ctx.strokeStyle = 'rgba(120,230,255,0.22)';
  ctx.lineWidth = Math.max(2, 2.4 * scale);
  ctx.stroke(path);
  ctx.strokeStyle = 'rgba(255,130,225,0.18)';
  ctx.lineWidth = Math.max(1.2, 1.6 * scale);
  ctx.stroke(path);

  // No plaza squares: a second square under every chip is exactly the outline the design forbids,
  // and each one added a high-contrast edge the reference plate does not have.
  ctx.restore();
}
