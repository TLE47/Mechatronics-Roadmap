/**
 * The painted cloud sea (`components/learningPath/cloudSeaArt.ts`).
 *
 * The reference's foreground is not a photograph of cumulus: it is a wash of dusk haze, lit rose
 * where the city's neon reaches it and deep indigo where it falls away, with no edge anywhere. The
 * first pass used a photograph of clouds, and at 1440×900 its cotton outlines read as a hard slab
 * laid across the bottom of the frame — the least painted thing on a painted page.
 *
 * So it is painted the same way as the pads: banks of colour layered from the horizon down, each one
 * a blurred ellipse whose alpha has reached zero long before its own outline. There is no straight
 * line anywhere in the raster. The plate's CSS mask then dissolves what is left into the city above,
 * so the cloud sea rises out of the dusk instead of starting on a seam.
 *
 * Rendered once, at 2× the frame's lower third, and cached. It is a data URI, so it costs the bundle
 * nothing: the browser paints it on first use.
 */

const cache: { url: string | null } = { url: null };

/**
 * One bank of haze: a soft ellipse, blurred, with the gradient's alpha already at zero at its rim so
 * even the blur has nothing to cut against.
 */
function bank(
  context: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  colour: string,
  alpha: number,
  blur: number
): void {
  context.save();
  context.filter = `blur(${blur}px)`;
  const wash = context.createRadialGradient(cx, cy, 0, cx, cy, Math.max(rx, ry));
  wash.addColorStop(0, `rgba(${colour},${alpha})`);
  wash.addColorStop(0.5, `rgba(${colour},${alpha * 0.55})`);
  wash.addColorStop(0.8, `rgba(${colour},${alpha * 0.16})`);
  wash.addColorStop(1, `rgba(${colour},0)`);
  context.fillStyle = wash;
  context.beginPath();
  context.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  context.fill();
  context.restore();
}

function paintCloudSea(): string {
  const width = 1200;
  const height = 675;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return '';

  // The floor of the haze: one indigo mass low in the frame, so the bank has depth without a base
  // line. Everything else is layered over it in the frame's own three colours.
  bank(context, width * 0.5, height * 0.99, width * 0.74, height * 0.34, '22,30,68', 0.62, 64);
  // Teal, where the city's cold light reaches the cloud.
  bank(context, width * 0.16, height * 0.88, width * 0.44, height * 0.24, '32,112,142', 0.42, 56);
  bank(context, width * 0.76, height * 0.92, width * 0.4, height * 0.22, '38,120,150', 0.32, 60);
  // Violet through the middle distance.
  bank(context, width * 0.46, height * 0.86, width * 0.52, height * 0.21, '94,76,148', 0.32, 58);
  // Rose where the neon catches the tops.
  bank(context, width * 0.3, height * 0.83, width * 0.3, height * 0.13, '178,108,150', 0.3, 46);
  bank(context, width * 0.7, height * 0.85, width * 0.28, height * 0.12, '190,116,148', 0.26, 44);
  // The brightest note, still with no outline: a pale glint along the crest.
  bank(context, width * 0.56, height * 0.81, width * 0.2, height * 0.07, '226,206,226', 0.3, 34);
  bank(context, width * 0.12, height * 0.85, width * 0.14, height * 0.06, '210,196,224', 0.2, 30);

  // The foreground roofs: two low masses in the bottom corners, the framing the photograph had, but
  // painted as silhouettes with one lit edge rather than as a detail study. They sit at the very
  // bottom of the plate, under the legend, and carry the frame's cyan on their roofline.
  const roof = (x0: number, y0: number, x1: number, y1: number): void => {
    context.beginPath();
    context.moveTo(x0, height + 4);
    context.lineTo(x0, y0);
    context.lineTo(x1, y1);
    context.lineTo(x1, height + 4);
    context.closePath();
    context.fillStyle = '#060a14';
    context.fill();
    context.beginPath();
    context.moveTo(x0, y0);
    context.lineTo(x1, y1);
    context.lineWidth = 2;
    context.strokeStyle = 'rgba(120,220,255,0.26)';
    context.stroke();
  };
  roof(-12, height * 0.95, width * 0.33, height * 0.89);
  roof(width * 0.73, height * 0.91, width + 12, height * 0.96);

  // One antenna on the left roof: a vertical stroke and two crossbars, the only straight lines in the
  // plate, and they are the city's, not the cloud's.
  context.strokeStyle = 'rgba(6,10,20,0.9)';
  context.lineWidth = 3;
  context.beginPath();
  context.moveTo(width * 0.1, height * 0.94);
  context.lineTo(width * 0.1, height * 0.79);
  context.stroke();
  context.lineWidth = 2;
  for (const [offset, span] of [[0.79, 0.035], [0.825, 0.026]] as Array<[number, number]>) {
    context.beginPath();
    context.moveTo(width * (0.1 - span), height * offset);
    context.lineTo(width * (0.1 + span), height * offset);
    context.stroke();
  }

  return `url("${canvas.toDataURL('image/png')}")`;
}

/** The cloud sea as a CSS background. Painted once, reused for the life of the page. */
export function cloudSeaArt(): string {
  if (cache.url === null) cache.url = paintCloudSea();
  return cache.url;
}
