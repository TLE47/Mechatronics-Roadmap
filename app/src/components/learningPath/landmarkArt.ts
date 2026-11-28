/**
 * Painted landmarks (`components/learningPath/landmarkArt.ts`).
 *
 * The stops' structures are authored as isometric SVG scenes, and at 68 pixels a flat vector frame
 * reads as a sticker on a painting. So the SVG is rasterised once per landmark kind and then
 * *painted*: the silhouette is kept exactly — that is how a stop stays recognisable — and the light
 * is painted back into it. Dusk from the upper right, magenta on the shadow side, cyan bouncing off
 * the city below, one warm window accent, a grain pass and a painted contact shadow.
 *
 * The SVG is only ever the source silhouette; what the page shows is the painted raster. Each kind
 * is painted once (per locked/unlocked state) and cached, so 95 stops cost at most a few dozen
 * canvases.
 */

import type { LandmarkKey } from '../../learningPath.ts';

/**
 * Hand-painted accents for the kinds whose silhouette still collides with a neighbour at pad size.
 *
 * Each is the kind's *own* distinguishing feature — the spire, the stepped tiers, the drum's bands,
 * the vault's dome — redrawn in a few bold strokes at the scale the pad is actually seen, in the
 * frame's dusk light. Nothing new is invented; the existing outline is simply said again, louder.
 */
const ACCENTS: Partial<Record<LandmarkKey, (context: CanvasRenderingContext2D, w: number, h: number) => void>> = {
  'capstone-spire': (context, w, h) => {
    stroke(context, [[0.5, 0.06], [0.38, 0.3], [0.62, 0.3], [0.5, 0.06]], w * 0.028);
    stroke(context, [[0.26, 0.46], [0.74, 0.46]], w * 0.026);
  },
  'region-tower': (context, w, h) => {
    stroke(context, [[0.22, 0.44], [0.76, 0.44]], w * 0.026);
    stroke(context, [[0.28, 0.58], [0.72, 0.58]], w * 0.026);
    stroke(context, [[0.34, 0.72], [0.68, 0.72]], w * 0.026);
  },
  'library-ring': (context, w, h) => {
    stroke(context, [[0.24, 0.5], [0.74, 0.44]], w * 0.03);
    stroke(context, [[0.24, 0.66], [0.75, 0.6]], w * 0.03);
  },
  'autonomy-dome': (context, w, h) => {
    // This kind was the densest at 1:1: three small domes and a plinth of detail that only resolves
    // above pad size. So the pad shows fewer, bigger masses — three bold domes on a plinth — which is
    // the kind's idea said at the size it is seen. The authored art behind is blurred, so it reads as
    // the same scene's ground rather than competing line work.
    const domes: Array<[number, number]> = [[0.28, 0.42], [0.5, 0.4], [0.72, 0.42]];
    for (const [cx, cy] of domes) {
      context.beginPath();
      context.arc(w * cx, h * cy, w * 0.12, Math.PI, 0);
      context.lineWidth = w * 0.036;
      context.strokeStyle = 'rgba(9,14,26,0.5)';
      context.stroke();
      context.beginPath();
      context.arc(w * cx, h * cy - 2, w * 0.12, Math.PI, 0);
      context.lineWidth = w * 0.026;
      context.strokeStyle = 'rgba(255,232,196,0.8)';
      context.stroke();
    }
    // The plinth they stand on: one bold line, the only other mass in the pad.
    stroke(context, [[0.12, 0.55], [0.88, 0.53]], w * 0.034);
  },
  'data-vault': (context, w, h) => {
    // The vault's dome sits left of centre in the authored art; the first pass put this arc dead
    // centre and it read as a floating circle beside the building.
    context.beginPath();
    context.arc(w * 0.44, h * 0.44, w * 0.16, Math.PI * 1.02, Math.PI * 1.98);
    context.lineWidth = w * 0.03;
    context.strokeStyle = 'rgba(9,14,26,0.42)';
    context.stroke();
    context.beginPath();
    context.arc(w * 0.44, h * 0.432, w * 0.16, Math.PI * 1.02, Math.PI * 1.98);
    context.lineWidth = w * 0.022;
    context.strokeStyle = 'rgba(255,228,188,0.62)';
    context.stroke();
  },
};

/** One accent stroke: a warm lit edge with a dark seat under it, so it reads as paint at any size. */
function stroke(
  context: CanvasRenderingContext2D,
  points: Array<[number, number]>,
  width: number
): void {
  const draw = (colour: string, offset: number, lineWidth: number): void => {
    context.beginPath();
    points.forEach(([x, y], index) => {
      const px = x * context.canvas.width;
      const py = y * context.canvas.height + offset;
      if (index === 0) context.moveTo(px, py);
      else context.lineTo(px, py);
    });
    context.lineWidth = lineWidth;
    context.strokeStyle = colour;
    context.lineCap = 'round';
    context.stroke();
  };
  draw('rgba(9,14,26,0.5)', 0.7, width * 1.42);
  draw('rgba(255,228,188,0.62)', 0, width);
}

/** Kinds whose authored profile is too low-contrast to read at pad size. */
const BOLD_KINDS = new Set<LandmarkKey>([
  'region-tower',
  'model-arch',
  'sensor-rig',
  'autonomy-dome',
  'capstone-spire',
  'blueprint-tower',
]);

const cache = new Map<string, string>();
const inflight = new Map<string, Promise<string | null>>();

const cacheKey = (kind: LandmarkKey, locked: boolean): string => `${kind}|${locked ? 'L' : 'O'}`;

/** Already-painted art for this kind, or null while it is still being painted. */
export function cachedLandmark(kind: LandmarkKey, locked: boolean): string | null {
  return cache.get(cacheKey(kind, locked)) ?? null;
}

function inlineStyles(source: SVGSVGElement): SVGSVGElement {
  const clone = source.cloneNode(true) as SVGSVGElement;
  const originals = Array.from(source.querySelectorAll('*'));
  const copies = Array.from(clone.querySelectorAll('*'));

  const copyStyles = (from: Element, to: Element): void => {
    const style = getComputedStyle(from);
    const set = (name: string, value: string): void => {
      if (value) to.setAttribute(name, value);
    };
    set('fill', style.fill);
    set('stroke', style.stroke);
    set('fill-opacity', style.fillOpacity);
    set('stroke-opacity', style.strokeOpacity);
    set('opacity', style.opacity);
    if (style.stroke !== 'none') {
      set('stroke-width', style.strokeWidth);
      set('stroke-linecap', style.strokeLinecap);
      set('stroke-linejoin', style.strokeLinejoin);
    }
    if (style.display === 'none' || style.visibility === 'hidden') to.setAttribute('display', 'none');
    to.removeAttribute('class');
  };

  originals.forEach((element, index) => {
    const copy = copies[index];
    if (copy) copyStyles(element, copy);
  });
  copyStyles(source, clone);
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', '280');
  clone.setAttribute('height', '260');
  clone.removeAttribute('class');
  return clone;
}

/**
 * Crop the raster to the structure's own alpha bounds and scale it to fill the frame.
 *
 * Every authored landmark leaves different margins inside the 280×260 viewBox, so at 52 pixels some
 * kinds arrived 30% smaller than others. Framing each one to its own silhouette makes every stop's
 * glyph the same size in the disc — and bigger than before — without touching the pad or the layout.
 */
function frameArt(
  image: HTMLImageElement,
  width: number,
  height: number,
  padding = 0.08
): HTMLCanvasElement {
  const framed = document.createElement('canvas');
  framed.width = width;
  framed.height = height;
  const context = framed.getContext('2d');
  if (!context) return framed;

  // Sample the silhouette at the source's own resolution, then crop and scale down in one draw. An
  // earlier version measured the alpha bounds on the small destination canvas and then cropped the
  // *source* with those numbers — two different coordinate spaces — so every landmark was framed from
  // the wrong part of its own art. It survived at 216 pixels by accident and produced an empty raster
  // at 88.
  const sourceWidth = image.naturalWidth || image.width;
  const sourceHeight = image.naturalHeight || image.height;
  const scratch = document.createElement('canvas');
  scratch.width = sourceWidth;
  scratch.height = sourceHeight;
  const scratchContext = scratch.getContext('2d', { willReadFrequently: true });
  if (!scratchContext) return framed;

  scratchContext.drawImage(image, 0, 0, sourceWidth, sourceHeight);
  const { data } = scratchContext.getImageData(0, 0, sourceWidth, sourceHeight);
  let minX = sourceWidth;
  let minY = sourceHeight;
  let maxX = 0;
  let maxY = 0;
  for (let y = 0; y < sourceHeight; y += 1) {
    for (let x = 0; x < sourceWidth; x += 1) {
      if (data[(y * sourceWidth + x) * 4 + 3] > 10) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX <= minX || maxY <= minY) return framed;

  const boxWidth = maxX - minX + 1;
  const boxHeight = maxY - minY + 1;
  const scale = Math.min(
    (width * (1 - padding * 2)) / boxWidth,
    (height * (1 - padding * 2)) / boxHeight
  );
  const drawWidth = boxWidth * scale;
  const drawHeight = boxHeight * scale;
  context.imageSmoothingQuality = 'high';
  context.drawImage(
    scratch,
    minX,
    minY,
    boxWidth,
    boxHeight,
    (width - drawWidth) / 2,
    (height - drawHeight) / 2,
    drawWidth,
    drawHeight
  );
  return framed;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('landmark image failed'));
    image.src = url;
  });
}

/**
 * A painted ink outline around the whole silhouette.
 *
 * At 47 pixels a structure's internal light is barely a dozen pixels, so what identifies a stop is its
 * *shape*. A soft drop shadow blurs that shape away; a dilated, hard-edged keyline holds it: the same
 * silhouette, drawn once in near-black and offset in eight directions, with its own interior carved
 * back out so only the ring outside the building remains.
 */
function outlineLayer(
  image: CanvasImageSource,
  width: number,
  height: number,
  weight = 4.2
): HTMLCanvasElement {
  const ring = document.createElement('canvas');
  ring.width = width;
  ring.height = height;
  const context = ring.getContext('2d');
  const tint = document.createElement('canvas');
  tint.width = width;
  tint.height = height;
  const tintContext = tint.getContext('2d');
  if (!context || !tintContext) return ring;

  tintContext.drawImage(image, 0, 0, width, height);
  tintContext.globalCompositeOperation = 'source-in';
  tintContext.fillStyle = '#070b14';
  tintContext.fillRect(0, 0, width, height);

  for (let step = 0; step < 8; step += 1) {
    const angle = (step / 8) * Math.PI * 2;
    context.drawImage(tint, Math.cos(angle) * weight, Math.sin(angle) * weight);
  }
  context.globalCompositeOperation = 'destination-out';
  context.drawImage(image, 0, 0, width, height);
  return ring;
}

/**
 * Bold line work, generated from the structure's own raster.
 *
 * The authored landmarks carry their identity in roofs, bands, masts and window rows — detail that is
 * a few pixels wide at 68px and therefore the first thing to disappear. This finds those edges with a
 * Sobel pass over the painted raster, dilates them by a pixel and lays them back down as ink. Because
 * the lines come from the art itself, they can never drift from the silhouette; they just make the
 * already-present structure readable at pad size.
 */
function edgeInk(
  source: HTMLCanvasElement,
  width: number,
  height: number
): { dark: HTMLCanvasElement; light: HTMLCanvasElement } {
  const holes = (): HTMLCanvasElement => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  };
  const blank = { dark: holes(), light: holes() };
  const sourceContext = source.getContext('2d', { willReadFrequently: true });
  if (!sourceContext) return blank;
  const { data } = sourceContext.getImageData(0, 0, width, height);

  const luminance = new Float32Array(width * height);
  const solid = new Uint8Array(width * height);
  for (let index = 0; index < width * height; index += 1) {
    const alpha = data[index * 4 + 3];
    solid[index] = alpha > 40 ? 1 : 0;
    luminance[index] =
      0.299 * data[index * 4] + 0.587 * data[index * 4 + 1] + 0.114 * data[index * 4 + 2];
  }

  const mask = document.createElement('canvas');
  mask.width = width;
  mask.height = height;
  const maskContext = mask.getContext('2d');
  if (!maskContext) return blank;
  const image = maskContext.createImageData(width, height);
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const index = y * width + x;
      if (!solid[index]) continue;
      const at = (dx: number, dy: number): number => luminance[(y + dy) * width + (x + dx)];
      const gx =
        -at(-1, -1) - 2 * at(-1, 0) - at(-1, 1) + at(1, -1) + 2 * at(1, 0) + at(1, 1);
      const gy =
        -at(-1, -1) - 2 * at(0, -1) - at(1, -1) + at(-1, 1) + 2 * at(0, 1) + at(1, 1);
      const magnitude = Math.hypot(gx, gy);
      if (magnitude < 34) continue;
      const offset = index * 4;
      image.data[offset] = 255;
      image.data[offset + 1] = 255;
      image.data[offset + 2] = 255;
      image.data[offset + 3] = Math.min(255, 90 + magnitude * 1.6);
    }
  }
  maskContext.putImageData(image, 0, 0);

  const build = (colour: string, passes: number): HTMLCanvasElement => {
    const out = holes();
    const context = out.getContext('2d');
    if (!context) return out;
    // Dilation: the same mask stamped around itself. One pass is a 1 px edge in this 88 px raster,
    // which is half a device pixel in the 44 px slot — the downscale averaged it into the body and
    // left exactly the blob this pass exists to remove. Two passes give a 2 px edge: one visible
    // pixel at 1:1, two crisp ones on a retina screen. The light edges stay at one pass so they read
    // as a rim rather than thickening into a second silhouette.
    let current = mask;
    for (let pass = 0; pass < passes; pass += 1) {
      const grown = holes();
      const grownContext = grown.getContext('2d');
      if (!grownContext) break;
      for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
        grownContext.drawImage(current, dx, dy);
      }
      current = grown;
    }
    context.drawImage(current, 0, 0);
    context.globalCompositeOperation = 'source-in';
    context.fillStyle = colour;
    context.fillRect(0, 0, width, height);
    return out;
  };

  // Only the dark line work ships. The light mask measured as a blanket over detailed art (0.91 →
  // 0.38 saturation at the draw step), so it is built empty rather than painted.
  return { dark: build('#080d18', 2), light: holes() };
}

/**
 * Which of the frame's three neons a kind is painted in.
 *
 * A single diagonal ramp put violet-magenta across the middle of every glyph — the widest band of the
 * ramp — so the whole page read one hue no matter how saturated it was. Each kind is now assigned a
 * family, cycling teal → magenta → gold through the kind list so two neighbours on an island never
 * share one. Within a family the ramp still runs dark-shadow → saturated body → lit edge, so a glyph
 * is still painted rather than flatly filled, and the edge accents carry the other two hues.
 *
 * The lit stop sits at 0.86, not 0.74. `t` is a diagonal across the whole glyph, so a quarter of the
 * ramp is not a rim — it is most of the upper-right face. At 0.74 the pastel end covered that face
 * and the raster measured a mean saturation of 0.24: a mauve slab rather than neon. The vivid stop
 * now holds to 0.86 and the pastel is a corner highlight, which is what a lit edge is.
 */
type NeonFamily = 'teal' | 'magenta' | 'gold';

const HUE_FAMILY: Record<LandmarkKey, NeonFamily> = {
  'storage-tower': 'teal',
  'operator-tower': 'magenta',
  'blueprint-tower': 'gold',
  'branch-arch': 'teal',
  'library-ring': 'magenta',
  'robot-factory': 'gold',
  'data-vault': 'teal',
  'circuit-yard': 'magenta',
  'power-station': 'gold',
  'sensor-rig': 'teal',
  'assembly-gantry': 'magenta',
  'control-observatory': 'gold',
  'autonomy-dome': 'teal',
  'capstone-spire': 'magenta',
  'model-arch': 'gold',
  'region-tower': 'teal',
};

/** Shadow → body → lit edge, one ramp per family. */
const NEON_RAMPS: Record<NeonFamily, Array<[number, [number, number, number]]>> = {
  teal: [
    [0, [6, 56, 82]],
    [0.4, [15, 159, 196]],
    [0.86, [63, 224, 255]],
    [1, [190, 244, 255]],
  ],
  magenta: [
    [0, [45, 10, 51]],
    [0.4, [143, 31, 143]],
    [0.86, [255, 79, 195]],
    [1, [255, 170, 225]],
  ],
  gold: [
    [0, [58, 33, 6]],
    [0.4, [168, 98, 13]],
    [0.86, [255, 176, 46]],
    [1, [255, 226, 150]],
  ],
};

function neonAt(t: number, family: NeonFamily): [number, number, number] {
  const ramp = NEON_RAMPS[family];
  const clamped = Math.min(1, Math.max(0, t));
  for (let index = 1; index < ramp.length; index += 1) {
    const [stop, colour] = ramp[index];
    const [previousStop, previousColour] = ramp[index - 1];
    if (clamped <= stop) {
      const k = (clamped - previousStop) / (stop - previousStop || 1);
      return [
        previousColour[0] + (colour[0] - previousColour[0]) * k,
        previousColour[1] + (colour[1] - previousColour[1]) * k,
        previousColour[2] + (colour[2] - previousColour[2]) * k,
      ];
    }
  }
  return ramp[ramp.length - 1][1];
}

/**
 * The structure's body: the authored silhouette with the frame's neon painted into it.
 *
 * The authored walls are cream, and cream at 44 pixels is paper. Each pixel keeps its own luminance —
 * that is the silhouette, the roofs, the window rows — and takes its *hue* from where it stands on the
 * frame's diagonal, then its *value* from that luminance. Shadows are held down by a dark floor, so
 * the glyph is seated on the stone instead of floating on it, and the lit planes reach full neon.
 *
 * Done as pixel maths rather than a `color` blend: a blend left the result at a measured 0.18
 * saturation, because the later contrast pass kept redrawing the original cream art over it. A ramp
 * cannot be undone by a later draw, and it makes the dark underlayer a property of the paint instead
 * of something to remember to add.
 */
function colorisedBody(
  image: CanvasImageSource,
  width: number,
  height: number,
  locked: boolean,
  family: NeonFamily
): HTMLCanvasElement {
  const body = document.createElement('canvas');
  body.width = width;
  body.height = height;
  const context = body.getContext('2d', { willReadFrequently: true });
  if (!context) return body;

  // A gentle lift before the ramp, and a small blur: at 44 pixels the art is drawn five times smaller,
  // so thin cream window frames average into the walls and turn the whole glyph pastel. Merging them
  // into masses first means the downscale averages one neon colour with itself. The structure's line
  // work is drawn afterwards from the sharp original, so nothing is lost.
  // Less blur and more contrast than the first pass: 0.8 px merged the window rows into the wall, so
  // the glyph arrived at 44 px as one mass. 0.55 still stops the thin cream frames averaging into
  // pastel, and the contrast keeps the roofs and the shadow side apart as values, not just as hue.
  context.filter = locked
    ? 'brightness(1.02) contrast(1.24) blur(0.55px)'
    : 'brightness(1.08) contrast(1.3) blur(0.55px)';
  context.drawImage(image, 0, 0, width, height);
  context.filter = 'none';

  const frame = context.getImageData(0, 0, width, height);
  const data = frame.data;
  // A locked stop keeps a little more of its authored material, so it reads as the same building
  // switched off rather than a different one.
  const strength = locked ? 0.9 : 1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      if (data[offset + 3] === 0) continue;
      const red = data[offset];
      const green = data[offset + 1];
      const blue = data[offset + 2];
      // The authored locked stops are drawn semi-transparent, and keeping that alpha meant the neon
      // ramp was composited onto the pad at 30% — the glyph arrived desaturated no matter how vivid
      // the paint. It is paint, not a tint: make it opaque, and let anti-aliased edges stay soft.
      if (data[offset + 3] < 40) continue;
      data[offset + 3] = Math.min(255, data[offset + 3] * 3);
      const luma = (0.299 * red + 0.587 * green + 0.114 * blue) / 255;
      // Lower-left is the city's bounce, upper-right the dusk.
      const [neonRed, neonGreen, neonBlue] = neonAt((x / width + (1 - y / height)) / 2, family);
      // A value band held above black and below white: the glyph must stay one saturated colour at 44
      // pixels, so the wall, its shadow and its window are steps of the same hue — not cream, grey and
      // black averaging back to khaki. It was 0.5–1.0, which is a third of the range the eye reads as
      // structure; widened to 0.46–1.02 so a recessed band is a visible step down from a lit one.
      const value = 0.46 + 0.56 * luma;
      data[offset] = Math.min(255, red * (1 - strength) + neonRed * value * strength);
      data[offset + 1] = Math.min(255, green * (1 - strength) + neonGreen * value * strength);
      data[offset + 2] = Math.min(255, blue * (1 - strength) + neonBlue * value * strength);
    }
  }
  context.putImageData(frame, 0, 0);

  // A last saturation push: the ramp has already chosen the hue, this just keeps the small glyph
  // reading as neon rather than as pastel once it is drawn at 44 pixels.
  const boosted = document.createElement('canvas');
  boosted.width = width;
  boosted.height = height;
  const boostedContext = boosted.getContext('2d');
  if (boostedContext) {
    boostedContext.filter = 'saturate(1.7)';
    boostedContext.drawImage(body, 0, 0);
    return boosted;
  }
  return body;
}

async function paint(source: SVGSVGElement, kind: LandmarkKey, locked: boolean): Promise<string | null> {
  const clone = inlineStyles(source);
  const xml = new XMLSerializer().serializeToString(clone);
  const source0 = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`);

  // Painted at twice the size it is shown (the slot is 44×40 CSS pixels), not at 216 pixels. A
  // 216-pixel raster is averaged five to one on the way to the screen, which mixes the neon walls with
  // the cream windows and hands back exactly the khaki the neon pass removed. At 2× the glyph arrives
  // on screen as painted, and the line work stays a line instead of dissolving into the fill.
  const width = 88;
  const height = 80;
  const image = frameArt(source0, width, height);
  const ink = outlineLayer(image, width, height, BOLD_KINDS.has(kind) ? 2.2 : 1.7);
  const lines = edgeInk(image, width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return null;

  // Grounding: a painted contact shadow under the structure, on the pad's own plane.
  context.save();
  context.filter = 'blur(2.6px)';
  context.beginPath();
  context.ellipse(width * 0.5, height * 0.94, width * 0.33, height * 0.065, 0, 0, Math.PI * 2);
  context.fillStyle = 'rgba(2,5,12,0.6)';
  context.fill();
  context.restore();

  // Six kinds carry their identity in a profile that is low-contrast in the authored art (a ramp, a
  // spire, an arch, a dish). They get a heavier keyline and heavier line work, which is the same
  // structure drawn with fewer, bolder features rather than a different building.
  const bold = BOLD_KINDS.has(kind) ? 1 : 0;

  // The seat: the silhouette again, grown a couple of pixels and painted near-black, under the art.
  // A neon glyph needs something dark to sit on. Without it the lit stone of the pad and the lit
  // structure meet at the same value, and the building reads as a paper cutout lying flat on a disc.
  const seat = document.createElement('canvas');
  seat.width = width;
  seat.height = height;
  const seatContext = seat.getContext('2d');
  if (seatContext) {
    seatContext.drawImage(image, 0, 0, width, height);
    seatContext.globalCompositeOperation = 'source-in';
    seatContext.fillStyle = '#050a14';
    seatContext.fillRect(0, 0, width, height);
    context.save();
    context.globalAlpha = 0.9;
    context.drawImage(seat, -1.2, -0.8, width + 2.4, height + 1.6);
    context.restore();
  }

  // The keyline, under the art: this is what keeps each stop's profile legible at 100%.
  context.drawImage(ink, 0, 0);

  // The silhouette itself, painted in the frame's neon. A locked stop is painted down and desaturated.
  const family = HUE_FAMILY[kind];
  const body = colorisedBody(image, width, height, locked, family);
  context.save();
  // The densest kind gets its fine detail softened so the bold accent masses are what reads at 1:1.
  if (kind === 'autonomy-dome') context.filter = 'blur(0.3px)';
  context.drawImage(body, 0, 0, width, height);
  context.restore();

  // The internal contrast push happens here, *before* the ink, and nowhere else. It used to run after
  // the line work and redraw the body over it at half opacity — which is precisely why the roofs,
  // bands and window rows washed back out at 44 px: the structure was painted and then painted over.
  context.save();
  context.globalAlpha = 0.45;
  context.filter = 'contrast(1.5) brightness(1.02)';
  context.drawImage(body, 0, 0, width, height);
  context.restore();

  // The dusk catching the upper-right faces: a small gold specular, screened on, so the lit planes
  // lift without flattening the ink that gives the kind its identity.
  context.save();
  context.globalCompositeOperation = 'screen';
  const specular = context.createRadialGradient(
    width * 0.74,
    height * 0.24,
    0,
    width * 0.74,
    height * 0.24,
    width * 0.44
  );
  specular.addColorStop(0, locked ? 'rgba(255,206,128,0.1)' : 'rgba(255,214,140,0.18)');
  specular.addColorStop(1, 'rgba(255,206,128,0)');
  context.fillStyle = specular;
  context.fillRect(0, 0, width, height);
  context.restore();

  // The structure's own line work, drawn bold over the art: roofs, bands, masts and window rows. This
  // is what makes one kind distinguishable from another at 44 pixels — and because the lines are
  // derived from the art's own luminance edges, they cannot drift from the silhouette.
  context.globalCompositeOperation = 'source-atop';
  // Achromatic ink, at full strength: black turns the value down without touching the hue/saturation
  // the ramp chose, and white turns the lit edge up the same way. Tinted ink (the first pass) pulled
  // the glyph toward grey from both ends, and half-strength ink let the body redraw over it.
  context.filter = 'brightness(0)';
  context.globalAlpha = bold ? 0.74 : 0.64;
  context.drawImage(lines.dark, 0, 0);
  context.filter = 'none';
  context.globalAlpha = 1;
  // The white half of the line work is gone, and it is not a loss: on a detailed illustration the
  // Sobel mask covers most of the face, so drawing it in white at 0.42 laid a pink film over the
  // whole glyph — measured mean saturation fell from 0.91 to 0.38 at this exact step. The dark ink
  // is what carries structure; white light belongs in the authored accents, not over every edge.
  // Accents paint over the art, not clipped to it: on a dark kind the distinguishing feature may fall
  // where the silhouette is thin, and a clipped accent vanished exactly when it was needed.
  context.globalCompositeOperation = 'source-over';
  const accent = ACCENTS[kind];
  if (accent) accent(context, width, height);

  // Everything below paints only where the structure is.
  context.globalCompositeOperation = 'source-atop';

  // No dusk wash here any more. It existed to pull cream walls into the night, and every such film
  // added on top of the neon ramp pulls the glyph back toward grey — at 44 pixels a 0.16 wash is the
  // difference between magenta and dusty rose.

  // The city's magenta on the shadow side.
  const magenta = context.createLinearGradient(0, 0, width * 0.62, height);
  magenta.addColorStop(0, locked ? 'rgba(255,92,176,0.09)' : 'rgba(255,92,176,0.18)');
  magenta.addColorStop(1, 'rgba(255,92,176,0)');
  context.fillStyle = magenta;
  context.fillRect(0, 0, width, height);

  // Cyan bouncing up off the roofs below.
  const cyan = context.createRadialGradient(
    width * 0.76,
    height * 0.92,
    0,
    width * 0.76,
    height * 0.92,
    width * 0.62
  );
  cyan.addColorStop(0, locked ? 'rgba(120,232,255,0.07)' : 'rgba(120,232,255,0.14)');
  cyan.addColorStop(1, 'rgba(120,232,255,0)');
  context.fillStyle = cyan;
  context.fillRect(0, 0, width, height);

  // One warm accent where the structure reads best: a lit window, low and central.
  const warm = context.createRadialGradient(
    width * 0.48,
    height * 0.58,
    0,
    width * 0.48,
    height * 0.58,
    width * 0.18
  );
  warm.addColorStop(0, locked ? 'rgba(255,196,110,0.05)' : 'rgba(255,200,118,0.1)');
  warm.addColorStop(1, 'rgba(255,196,110,0)');
  context.fillStyle = warm;
  context.fillRect(0, 0, width, height);

  context.globalCompositeOperation = 'source-over';

  // Rim light on the upper right and the cyan bounce on the lower left, both following the outline.
  // The edge carries the hues the body is not: a gold rim on teal and magenta kinds, and a stronger
  // cyan bounce on the gold ones, so every glyph still shows the frame's other two neons at 1:1.
  // The cream and cyan rim bands are gone. Measured stage by stage, the cream band was laying two
  // pale stripes straight across the glyph — `edgeBand` follows every alpha gap in the art, not only
  // the outer silhouette — and it pulled mean saturation down a further 0.4. A lit edge that cuts
  // through the middle of a building is not a lit edge. The second hue is carried by the authored
  // accents, which paint deliberate features instead of an outline.

  // Grain, so the raster carries the painting's tooth rather than a clean vector edge.
  let seed = kind.length * 7919 + (locked ? 17 : 3);
  const random = (): number => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return seed / 4294967296;
  };
  for (let index = 0; index < 80; index += 1) {
    const x = random() * width;
    const y = random() * height;
    context.fillStyle = index % 3 === 0 ? 'rgba(255,244,222,0.1)' : 'rgba(6,10,20,0.12)';
    context.fillRect(x, y, 1, 1);
  }
  context.globalCompositeOperation = 'source-over';

  return canvas.toDataURL('image/png');
}

/**
 * Paint this landmark once and hand back the data URL. Concurrent calls for the same kind share one
 * job; a failed serialisation or decode resolves to null and the node keeps its vector art.
 */
export function prepareLandmark(
  source: SVGSVGElement,
  kind: LandmarkKey,
  locked: boolean
): Promise<string | null> {
  const key = cacheKey(kind, locked);
  const hit = cache.get(key);
  if (hit) return Promise.resolve(hit);
  const running = inflight.get(key);
  if (running) return running;
  const job = paint(source, kind, locked)
    .then((url) => {
      if (url) cache.set(key, url);
      return url;
    })
    .catch(() => null)
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, job);
  return job;
}
