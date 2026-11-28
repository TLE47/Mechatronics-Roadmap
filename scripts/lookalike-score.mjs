/**
 * The learning-path look-alike metric. One definition, committed, so every number reported is
 * comparable.
 *
 *   crop   = the rendered `.lp-world` laid-out box (captured by the harness, see scripts/README
 *            note in the report)
 *   grid   = crop and reference plate box-downsampled to 48x27
 *   score  = 0.60 * colour + 0.25 * luma + 0.15 * edge
 *   colour = 1 - mean(|crop - plate| in RGB) / sqrt(3 * 255^2)
 *   luma   = 1 - mean(|Y_crop - Y_plate|) / 255,            Y = 0.299R + 0.587G + 0.114B
 *   edge   = 1 - sum(|g_crop - g_plate|) / sum(max(g_crop, g_plate)),
 *            g = |Sobel| on the luma grid, compared pixel-for-pixel. Position-sensitive by design:
 *            a looser, position-invariant variant (gradient histograms) scores several points
 *            higher and is deliberately NOT used.
 *
 * Plates: city-mid for 1440x900 and 800x1024, city-near for 390x844.
 *
 * Usage:
 *   node scripts/lookalike-score.mjs --crop <png> --plate city-mid
 *   node scripts/lookalike-score.mjs --crop <png> --plate city-mid --gate
 *   node scripts/lookalike-score.mjs --crop a.png --crop b.png --plate city-mid --gate
 *
 * --gate applies the blank-frame rejection (mean 12..120, and two crops must agree within 1.5% of
 * the max sub-score) and exits non-zero if the frames are not scoreable. A gate-failed frame is
 * never scored.
 *
 * PNG decoding uses node:zlib only; no dependencies.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const W = 48;
const H = 27;
// The plates are sampled to the 48x27 grid inside the page (canvas box-downsample of the same
// artwork the map paints) and stored beside this script as base64 RGB, so scoring needs no image
// dependency.
const PLATES = {
  'city-mid': path.join('scripts', 'plate-city-mid.b64'),
  'city-near': path.join('scripts', 'plate-city-near.b64'),
};

function decodePng(file) {
  const buf = fs.readFileSync(file);
  let p = 8;
  let w = 0;
  let h = 0;
  let colorType = 0;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString('ascii', p + 4, p + 8);
    const data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      colorType = data[9];
    } else if (type === 'IDAT') {
      idat.push(data);
    }
    p += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const ch = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : 3;
  const stride = w * ch;
  let prev = Buffer.alloc(stride);
  const out = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = Buffer.alloc(stride);
    for (let x = 0; x < stride; x += 1) {
      const a = x >= ch ? cur[x - ch] : 0;
      const b = prev[x];
      const c = x >= ch ? prev[x - ch] : 0;
      let v = line[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const pa = Math.abs(b - c);
        const pb = Math.abs(a - c);
        const pc = Math.abs(a + b - 2 * c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[x] = v & 255;
    }
    for (let x = 0; x < w; x += 1) {
      const s = x * ch;
      const e = (y * w + x) * 3;
      out[e] = cur[s];
      out[e + 1] = ch === 1 ? cur[s] : cur[s + 1];
      out[e + 2] = ch === 1 ? cur[s] : cur[s + 2];
    }
    prev = cur;
  }
  return { w, h, px: out };
}

/** Box-average the rendered crop down to the 48x27 grid. */
function downsampleCrop(img) {
  const grid = new Float64Array(W * H * 3);
  for (let j = 0; j < H; j += 1) {
    const y0 = Math.floor((j * img.h) / H);
    const y1 = Math.max(y0 + 1, Math.floor(((j + 1) * img.h) / H));
    for (let i = 0; i < W; i += 1) {
      const x0 = Math.floor((i * img.w) / W);
      const x1 = Math.max(x0 + 1, Math.floor(((i + 1) * img.w) / W));
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          const e = (y * img.w + x) * 3;
          r += img.px[e];
          g += img.px[e + 1];
          b += img.px[e + 2];
          n += 1;
        }
      }
      const o = (j * W + i) * 3;
      grid[o] = r / n;
      grid[o + 1] = g / n;
      grid[o + 2] = b / n;
    }
  }
  return grid;
}

/** The reference plate, sampled in the page at 48x27 and stored as base64 RGB by the harness. */
function readPlateB64(file) {
  const b = Buffer.from(fs.readFileSync(file, 'utf8'), 'base64');
  const grid = new Float64Array(W * H * 3);
  for (let k = 0; k < W * H; k += 1) {
    grid[k * 3] = b[k * 3];
    grid[k * 3 + 1] = b[k * 3 + 1];
    grid[k * 3 + 2] = b[k * 3 + 2];
  }
  return grid;
}

function luma(grid) {
  const l = new Float64Array(W * H);
  for (let k = 0; k < W * H; k += 1) {
    l[k] = 0.299 * grid[k * 3] + 0.587 * grid[k * 3 + 1] + 0.114 * grid[k * 3 + 2];
  }
  return l;
}

function sobel(l) {
  const g = new Float64Array(W * H);
  for (let y = 1; y < H - 1; y += 1) {
    for (let x = 1; x < W - 1; x += 1) {
      const i = y * W + x;
      const gx = -l[i - W - 1] - 2 * l[i - 1] - l[i + W - 1] + l[i - W + 1] + 2 * l[i + 1] + l[i + W + 1];
      const gy = -l[i - W - 1] - 2 * l[i - W] - l[i - W + 1] + l[i + W - 1] + 2 * l[i + W] + l[i + W + 1];
      g[i] = Math.hypot(gx, gy);
    }
  }
  return g;
}

function frameMean(img) {
  let s = 0;
  for (let k = 0; k < img.w * img.h; k += 1) s += img.px[k * 3] + img.px[k * 3 + 1] + img.px[k * 3 + 2];
  return +(s / (img.w * img.h * 3)).toFixed(1);
}

export function score(cropFile, plateFile) {
  const img = decodePng(cropFile);
  const crop = downsampleCrop(img);
  const plate = readPlateB64(plateFile);
  const n = W * H;
  let colorDist = 0;
  let lumaDist = 0;
  let dr = 0;
  let dg = 0;
  let db = 0;
  for (let k = 0; k < n; k += 1) {
    const c0 = crop[k * 3];
    const c1 = crop[k * 3 + 1];
    const c2 = crop[k * 3 + 2];
    const p0 = plate[k * 3];
    const p1 = plate[k * 3 + 1];
    const p2 = plate[k * 3 + 2];
    dr += c0 - p0;
    dg += c1 - p1;
    db += c2 - p2;
    colorDist += Math.hypot(c0 - p0, c1 - p1, c2 - p2) / Math.sqrt(3 * 255 * 255);
  }
  const cl = luma(crop);
  const pl = luma(plate);
  for (let k = 0; k < n; k += 1) lumaDist += Math.abs(cl[k] - pl[k]) / 255;
  const ce = sobel(cl);
  const pe = sobel(pl);
  let edgeDist = 0;
  let edgeNorm = 0;
  for (let k = 0; k < n; k += 1) {
    edgeDist += Math.abs(ce[k] - pe[k]);
    edgeNorm += Math.max(ce[k], pe[k]);
  }
  const colour = (1 - colorDist / n) * 100;
  const lumaScore = (1 - lumaDist / n) * 100;
  const edge = (1 - (edgeNorm > 0 ? edgeDist / edgeNorm : 0)) * 100;
  return {
    file: path.basename(cropFile),
    mean: frameMean(img),
    colour: +colour.toFixed(1),
    luma: +lumaScore.toFixed(1),
    edge: +edge.toFixed(1),
    score: +(0.6 * colour + 0.25 * lumaScore + 0.15 * edge).toFixed(1),
    dRGB: [Math.round(dr / n), Math.round(dg / n), Math.round(db / n)],
  };
}

function gatePass(frames) {
  const bad = frames.filter((f) => f.mean < 12 || f.mean > 120);
  if (bad.length) {
    return { ok: false, why: `blank/washed frame: ${bad.map((b) => `${b.file} mean ${b.mean}`).join(', ')}` };
  }
  if (frames.length >= 2) {
    const spread = Math.max(...frames.map((f) => f.score)) - Math.min(...frames.map((f) => f.score));
    if (spread > 1.5) return { ok: false, why: `frames disagree by ${spread.toFixed(1)} points` };
  }
  return { ok: true, why: 'gate passed' };
}

if (process.argv[1] && process.argv[1].endsWith('lookalike-score.mjs')) {
  const args = process.argv.slice(2);
  const crops = [];
  let plateName = 'city-mid';
  let useGate = false;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--crop') crops.push(args[(i += 1)]);
    else if (args[i] === '--plate') plateName = args[(i += 1)];
    else if (args[i] === '--gate') useGate = true;
  }
  const plateFile = PLATES[plateName];
  if (!plateFile) throw new Error(`unknown plate ${plateName}`);
  const frames = crops.map((c) => score(c, plateFile));
  if (useGate) {
    const g = gatePass(frames);
    if (!g.ok) {
      console.error(JSON.stringify({ gate: g.why }, null, 2));
      process.exit(2);
    }
    console.error(JSON.stringify({ gate: g.why }));
  }
  for (const f of frames) console.log(JSON.stringify(f));
}
