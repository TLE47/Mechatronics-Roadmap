/**
 * Painted stop furniture (`components/learningPath/padArt.ts`).
 *
 * The islands are illustrations; the discs standing on them were CSS — a flat gradient, a bright
 * one-pixel ring and a lucide glyph. At 100% zoom that read as chrome dropped on a painting.
 *
 * So the pad is painted too, in the same language as the plates: a slanted ellipse of weathered deck
 * with brush arcs, grit, seams, a warm pool of light from below, a rim that catches magenta on the
 * light side and cyan on the bounce, and a state colour that changes the whole wash rather than
 * swapping a border. The seal in the corner is drawn the same way — a struck medal, not an icon.
 *
 * Nothing here is identical stop to stop: every pad is seeded from its stop id, so wear, grit count,
 * rim strength, pool warmth and the scuff marks vary the way a hand-painted set would, while a
 * reload reproduces the same pad exactly.
 *
 * Everything is a canvas rendered once at 2× and cached; the page asks for a `url()` and gets a
 * data URI. No network, no dependency, no layout cost (the images are background layers on spans
 * that already exist).
 */

export type StopState = 'current' | 'completed' | 'available' | 'locked';

interface PadPalette {
  /** Rim colour, the state's neon. */
  rim: string;
  /** Inner bounce of the rim, lighter. */
  rimLight: string;
  /** Light pooling on the deck from the city below. */
  pool: [number, number, number];
  poolAlpha: number;
  /** Deck's own colour at the top of the ellipse. */
  top: string;
  /** And at the bottom, in shadow. */
  bottom: string;
  /** What the light does to the far edge. */
  bounce: string;
}

const PALETTE: Record<StopState, PadPalette> = {
  current: {
    rim: '#ffcb57',
    rimLight: 'rgba(255,246,206,0.95)',
    pool: [255, 186, 96],
    poolAlpha: 0.5,
    top: '#52422c',
    bottom: '#221d19',
    bounce: 'rgba(255,150,90,0.55)',
  },
  completed: {
    rim: '#6fd8a6',
    rimLight: 'rgba(226,255,242,0.9)',
    pool: [255, 190, 128],
    poolAlpha: 0.32,
    top: '#182f44',
    bottom: '#0c1926',
    bounce: 'rgba(140,236,255,0.42)',
  },
  available: {
    rim: '#7fdcff',
    rimLight: 'rgba(232,250,255,0.95)',
    pool: [140, 208, 244],
    poolAlpha: 0.38,
    top: '#16305f',
    bottom: '#0a1a33',
    bounce: 'rgba(255,146,196,0.46)',
  },
  locked: {
    rim: '#6a83a6',
    rimLight: 'rgba(210,226,246,0.55)',
    pool: [126, 152, 186],
    poolAlpha: 0.26,
    top: '#182842',
    bottom: '#101d31',
    bounce: 'rgba(120,190,255,0.28)',
  },
};

const padCache = new Map<string, string>();

/** FNV-1a: a stop id in, a stable 32-bit number out. */
function hashSeed(text: string): number {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Deterministic grit: the same pad every reload, on every device, for the same stop. */
function grit(seed: number): () => number {
  let state = (seed % 4294967291) + 1;
  return () => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return state / 4294967296;
  };
}

/**
 * One painted pad, 256×256 at 2× (the disc is ~68 CSS pixels). The ellipse is drawn wide and low so
 * it sits in the same 2.5D plane as the plate it stands on.
 */
function paintPad(state: StopState, seed: number): string {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) return '';
  const palette = PALETTE[state];
  const random = grit(seed);
  const cx = size / 2;
  const cy = size * 0.5;
  const rx = size * 0.44;
  const ry = size * 0.35;

  // Per-stop hand: a little lean, a little wear, a different rim weight.
  const lean = (random() - 0.5) * 0.05;
  const rimWidth = 6.5 + random() * 3;
  const rimAlpha = 0.72 + random() * 0.26;
  const poolAlpha = palette.poolAlpha * (0.72 + random() * 0.5);
  const [pr, pg, pb] = palette.pool;

  // The cast shadow, already in the painting: soft, warm-black, offset down the tilt.
  context.save();
  context.filter = `blur(${6 + random() * 3}px)`;
  context.beginPath();
  context.ellipse(cx, cy + 10, rx * 0.98, ry * 0.95, lean, 0, Math.PI * 2);
  context.fillStyle = `rgba(4,8,16,${0.34 + random() * 0.16})`;
  context.fill();
  context.restore();

  // The deck itself, clipped so every mark stays inside the pad.
  context.save();
  context.beginPath();
  context.ellipse(cx, cy, rx, ry, lean, 0, Math.PI * 2);
  context.clip();

  const deck = context.createLinearGradient(0, cy - ry, 0, cy + ry);
  deck.addColorStop(0, palette.top);
  deck.addColorStop(0.55, palette.bottom);
  deck.addColorStop(1, palette.bottom);
  context.fillStyle = deck;
  context.fillRect(cx - rx, cy - ry, rx * 2, ry * 2);

  // Brushwork: broad low-alpha arcs in the light colours, so the deck is painted rather than filled.
  const strokes = 20 + Math.floor(random() * 12);
  for (let index = 0; index < strokes; index += 1) {
    const start = random() * Math.PI * 2;
    context.beginPath();
    context.ellipse(
      cx + (random() - 0.5) * rx * 0.5,
      cy + (random() - 0.5) * ry * 0.5,
      rx * (0.35 + random() * 0.6),
      ry * (0.35 + random() * 0.6),
      lean,
      start,
      start + 0.4 + random() * 0.9
    );
    context.strokeStyle =
      index % 3 === 0 ? 'rgba(255,236,206,0.075)' : 'rgba(10,18,32,0.09)';
    context.lineWidth = 2 + random() * 9;
    context.stroke();
  }

  // Grit: how much of it is a per-stop property.
  const specks = 300 + Math.floor(random() * 240);
  for (let index = 0; index < specks; index += 1) {
    const x = cx - rx + random() * rx * 2;
    const y = cy - ry + random() * ry * 2;
    context.fillStyle = index % 4 === 0 ? 'rgba(255,246,226,0.09)' : 'rgba(6,10,20,0.12)';
    context.fillRect(x, y, 1.5, 1.5);
  }

  // Scuffs: a couple of pale strokes where this pad has been walked on.
  const scuffs = 1 + Math.floor(random() * 3);
  for (let index = 0; index < scuffs; index += 1) {
    const start = random() * Math.PI * 2;
    context.beginPath();
    context.ellipse(cx, cy, rx * (0.45 + random() * 0.5), ry * (0.45 + random() * 0.5), lean, start, start + 0.25 + random() * 0.5);
    context.lineWidth = 1 + random() * 2.5;
    context.strokeStyle = `rgba(255,236,214,${0.05 + random() * 0.07})`;
    context.stroke();
  }

  // The pool of light the pad is standing in.
  const pool = context.createRadialGradient(cx, cy - ry * 0.15, 0, cx, cy, rx * 0.95);
  pool.addColorStop(0, `rgba(${pr},${pg},${pb},${poolAlpha})`);
  pool.addColorStop(1, 'rgba(0,0,0,0)');
  context.fillStyle = pool;
  context.fillRect(cx - rx, cy - ry, rx * 2, ry * 2);

  // A soft contact shadow where the landmark stands, so the structure is grounded in the painting
  // rather than dropped on top of it.
  const contact = context.createRadialGradient(
    cx,
    cy + ry * 0.24,
    0,
    cx,
    cy + ry * 0.24,
    rx * 0.62
  );
  contact.addColorStop(0, `rgba(3,6,14,${0.16 + random() * 0.1})`);
  contact.addColorStop(0.6, 'rgba(3,6,14,0.08)');
  contact.addColorStop(1, 'rgba(0,0,0,0)');
  context.fillStyle = contact;
  context.fillRect(cx - rx, cy - ry, rx * 2, ry * 2);

  // A warm glaze over the whole deck: the pale blue porcelain becomes stone in the same light as the
  // island under it.
  context.fillStyle = 'rgba(255,198,146,0.06)';
  context.fillRect(cx - rx, cy - ry, rx * 2, ry * 2);

  // Two seams, as if the pad were plated.
  context.strokeStyle = 'rgba(8,14,26,0.35)';
  context.lineWidth = 1.5;
  for (let ring = 1; ring <= 2; ring += 1) {
    context.beginPath();
    context.ellipse(cx, cy, rx * (0.3 + ring * 0.22), ry * (0.3 + ring * 0.22), lean, 0, Math.PI * 2);
    context.stroke();
  }
  context.restore();

  // The rim: a painted stroke, not a border. Thick, uneven, with the light on the upper left and the
  // city's bounce on the lower right.
  context.beginPath();
  context.ellipse(cx, cy, rx, ry, lean, 0, Math.PI * 2);
  context.lineWidth = rimWidth + 5;
  context.strokeStyle = 'rgba(5,9,18,0.55)';
  context.stroke();
  context.save();
  context.globalAlpha = rimAlpha;
  context.shadowColor = palette.rim;
  context.shadowBlur = 16 + random() * 6;
  context.beginPath();
  context.ellipse(cx, cy, rx, ry, lean, 0, Math.PI * 2);
  context.lineWidth = rimWidth;
  context.strokeStyle = palette.rim;
  context.stroke();
  context.restore();

  // The face's own light: weaker than the neon rim, so the pad reads as lit stone with a painted edge
  // rather than as a glass lid.
  context.save();
  context.globalAlpha = 0.36 + random() * 0.1;
  context.beginPath();
  context.ellipse(cx, cy, rx - 3, ry - 3, lean, Math.PI * 1.02, Math.PI * 1.72);
  context.lineWidth = 1.7;
  context.strokeStyle = palette.rimLight;
  context.stroke();
  context.globalAlpha = 0.26 + random() * 0.1;
  context.beginPath();
  context.ellipse(cx, cy, rx - 3, ry - 3, lean, Math.PI * 0.02, Math.PI * 0.52);
  context.lineWidth = 1.9;
  context.strokeStyle = palette.bounce;
  context.stroke();
  context.restore();

  return canvas.toDataURL('image/png');
}

/**
 * The pad as a CSS background. `stopId` seeds the wear, so sixteen locked stops are sixteen
 * different pads; the same stop is always the same pad.
 */
export function padArt(state: StopState, stopId = ''): string {
  const key = `${state}:${stopId}`;
  const cached = padCache.get(key);
  if (cached) return `url("${cached}")`;
  const painted = paintPad(state, hashSeed(key));
  padCache.set(key, painted);
  return `url("${painted}")`;
}

const sealCache = new Map<'completed' | 'locked', string>();

/**
 * The corner seal: a struck medal — gold for a finished stop, slate for a locked one — with the check
 * or the padlock drawn in the medal's own recess rather than dropped on as an icon.
 */
function paintSeal(kind: 'completed' | 'locked'): string {
  const size = 96;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) return '';
  const cx = size / 2;
  const cy = size / 2;
  const r = size * 0.4;

  context.save();
  context.filter = 'blur(3px)';
  context.beginPath();
  context.arc(cx, cy + 2, r * 0.95, 0, Math.PI * 2);
  context.fillStyle = 'rgba(3,6,14,0.55)';
  context.fill();
  context.restore();

  // The seat: bronze under a finished stop's tick, slate under a locked stop's lock. It is dark on
  // purpose. The seal used to be bright metal at nearly the landmark's own weight, so it read as a
  // badge pinned over the stop; at a small size a dark struck medal is a note of colour and the
  // stone disc stays the subject.
  const metal =
    kind === 'completed'
      ? ['#6d5a2c', '#3a2f16', '#120e07']
      : ['#59677f', '#2a3446', '#0b111b'];
  const face = context.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
  face.addColorStop(0, metal[0]);
  face.addColorStop(0.6, metal[1]);
  face.addColorStop(1, metal[2]);
  context.beginPath();
  context.arc(cx, cy, r, 0, Math.PI * 2);
  context.fillStyle = face;
  context.fill();
  context.lineWidth = 2.5;
  context.strokeStyle = 'rgba(8,12,22,0.7)';
  context.stroke();
  // The recess the device is struck into.
  context.beginPath();
  context.arc(cx, cy, r * 0.78, 0, Math.PI * 2);
  context.fillStyle = kind === 'completed' ? 'rgba(24,18,8,0.55)' : 'rgba(8,13,22,0.55)';
  context.fill();
  // The beat of light along the top-left edge, in the same direction as everything else in the frame.
  context.beginPath();
  context.arc(cx, cy, r - 1.5, Math.PI * 1.04, Math.PI * 1.5);
  context.lineWidth = 2.2;
  context.strokeStyle = 'rgba(255,255,255,0.34)';
  context.stroke();

  context.lineCap = 'round';
  context.lineJoin = 'round';
  if (kind === 'completed') {
    // The gold tick, with a dark seat under it so it survives the bronze and the small size.
    context.lineWidth = 9.5;
    context.strokeStyle = 'rgba(10,8,4,0.75)';
    context.beginPath();
    context.moveTo(cx - 13, cy + 2);
    context.lineTo(cx - 3, cy + 12);
    context.lineTo(cx + 15, cy - 11);
    context.stroke();
    context.lineWidth = 7;
    context.strokeStyle = '#ffd166';
    context.beginPath();
    context.moveTo(cx - 13, cy + 1);
    context.lineTo(cx - 3, cy + 11);
    context.lineTo(cx + 15, cy - 12);
    context.stroke();
  } else {
    // The slate lock: shackle and body a value lighter than its own seat, so it still reads.
    context.lineWidth = 7;
    context.strokeStyle = '#9db2ce';
    context.beginPath();
    context.arc(cx, cy - 4, 9, Math.PI, Math.PI * 2);
    context.stroke();
    context.beginPath();
    context.roundRect(cx - 12, cy - 4, 24, 17, 3.5);
    context.fillStyle = '#9db2ce';
    context.fill();
    context.beginPath();
    context.arc(cx, cy + 3, 2.6, 0, Math.PI * 2);
    context.fillStyle = '#131c2b';
    context.fill();
  }

  return canvas.toDataURL('image/png');
}

/** The seal as a CSS background. */
export function sealArt(kind: 'completed' | 'locked'): string {
  const cached = sealCache.get(kind);
  if (cached) return `url("${cached}")`;
  const painted = paintSeal(kind);
  sealCache.set(kind, painted);
  return `url("${painted}")`;
}
