import type { Archipelago } from '../../learningPathIslands.ts';

/**
 * The map's painted plate: the generated cyberpunk city, with the learning path's own road
 * stroked over it from the same geometry the dashes use.
 *
 * The artwork is a single realistic 2.5D render (`cyberpunk-city.jpg`). The road is not part of
 * the picture — it is drawn here from `world.road`, the polyline that also feeds the dashed SVG
 * and the stop positions, so the street lies exactly under the route on every page and width.
 */
const CITY_IMAGE = '/learning-path/city-mid.jpg';

/**
 * One band of the phone plate, in world px: 784 screen px at the 0.325 camera. The frozen reference
 * strip is drawn at this size; a taller scrolling world repeats it in bands of this height.
 */
export const PHONE_PLATE_HEIGHT = 2412;

let city: Promise<HTMLImageElement | null> | null = null;

function loadCity(): Promise<HTMLImageElement | null> {
  if (!city) {
    city = new Promise((resolve) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => resolve(null);
      image.src = CITY_IMAGE;
    });
  }
  return city;
}

export async function paintPlate({
  world,
  band,
  compact,
  scale = 1,
}: {
  world: Archipelago;
  band: number;
  compact: boolean;
  /** World px per displayed px: the phone world is wider than its frame. */
  scale?: number;
}): Promise<Blob | null> {
  void band;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(world.width));
  canvas.height = Math.max(1, Math.round(world.height));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const w = canvas.width;
  const h = canvas.height;

  const image = await loadCity();
  if (image) {
    const fitH = w / (image.width / image.height);
    if (h > fitH * 1.5) {
      // A tall phone world: the frozen reference strip is drawn as the first band, then repeated in
      // vertically mirrored bands so the city keeps scrolling under the trail instead of stopping or
      // being stretched. The first band is exactly the frozen plate: the x=522 w=347 h=752 crop of
      // the 1392x752 source, stretched 347 -> 1200 across (3.46x) and 752 -> 2412 down (3.21x); at
      // the 0.325 camera that is 390x784 on screen, the whole frozen band, not 347*0.325 (113 px).
      const cropW = image.width * (347 / 1392);
      const band = Math.max(1, Math.min(PHONE_PLATE_HEIGHT, h));
      // Bake the strip and its vignette once. Flipping the finished band keeps both the picture and
      // the darkening continuous across every seam, so the repeat reads as one long city.
      const tile = document.createElement('canvas');
      tile.width = w;
      tile.height = band;
      const tctx = tile.getContext('2d');
      if (!tctx) return null;
      tctx.drawImage(
        image,
        (image.width - cropW) / 2,
        0,
        cropW,
        image.height,
        0,
        0,
        w,
        band
      );
      const tileFade = tctx.createLinearGradient(0, 0, 0, band);
      tileFade.addColorStop(0, 'rgba(4,7,16,0.06)');
      tileFade.addColorStop(0.32, 'rgba(4,7,16,0.01)');
      tileFade.addColorStop(0.72, 'rgba(4,7,16,0.02)');
      tileFade.addColorStop(1, 'rgba(4,7,16,0.14)');
      tctx.fillStyle = tileFade;
      tctx.fillRect(0, 0, w, band);
      for (let top = 0, flip = false; top < h; top += band, flip = !flip) {
        const room = Math.min(band, h - top);
        // The seam takes the previous band's bottom edge: a flipped band starts from its own bottom.
        const sy = flip ? band - room : 0;
        ctx.save();
        // A flipped band is drawn downward from its own top edge: translate past the room it fills,
        // then flip the axis, or the tile lands back over the band above and leaves a black gap.
        ctx.translate(0, flip ? top + room : top);
        if (flip) ctx.scale(1, -1);
        ctx.drawImage(tile, 0, sy, w, room, 0, 0, w, room);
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

  // Seat the city into the map: darken the far top and bottom so the HUD and legend read,
  // and cool the whole plate toward the route's neon rather than leaving a raw photo.
  const vignette = ctx.createLinearGradient(0, 0, 0, h);
  vignette.addColorStop(0, 'rgba(4,7,16,0.06)');
  vignette.addColorStop(0.32, 'rgba(4,7,16,0.01)');
  vignette.addColorStop(0.72, 'rgba(4,7,16,0.02)');
  vignette.addColorStop(1, 'rgba(4,7,16,0.14)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, w, h);

  const road = new Path2D(world.road);
  paintRoad(ctx, road, compact, scale);

  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), 'image/png');
  });
}

/** The road along the learning path: wide dark deck, neon kerb lines, plazas on the chips. */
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
