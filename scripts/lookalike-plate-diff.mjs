/**
 * Pixel diagnostic for the look-alike metric: where do the points go?
 *
 * `lookalike-score.mjs` reports the score; this script reports *why* a capture is short of the
 * plate, in the same terms the scorer uses, plus the two numbers that separate the causes:
 *
 *   colour / luma / edge   the scorer's own components, capture against the stored plate
 *   gradCapture / gradPlate  mean |Sobel| of the luma grids, interior cells only
 *
 * A capture whose gradient magnitude matches the plate's but whose edge agreement is low is
 * *misaligned* (a scale or offset error). A capture whose gradient magnitude is materially lower is
 * *blurred* (a resampling error). The two are different bugs and this tells them apart.
 *
 * Measured with this script, on 2026-11-28:
 *
 *   bare plate in browser, full-viewport clip  , 1440x900  -> colour 99.0 / luma 99.1 / edge 91.6
 *                                               800x1024  -> colour 99.0 / luma 99.1 / edge 91.7
 *   bare plate in browser, 1430x840 clip of the 1440x900 page (the earlier harness bug, a 7% crop)
 *                                              -> colour 94.4 / luma 95.3 / edge 56.2 / grad 73.5 vs 75.3
 *   shipped map before the band fix            , 1440x900  -> colour 94.0 / luma 95.0 / edge 56.5
 *
 * The middle row is the finding: clipping a sub-region of the rendered page scales the artwork
 * against the plate and destroys ~35 edge points on an otherwise pixel-faithful capture. The real
 * map had the same bug in CSS — the plate was stretched over the world's full 880 px while the
 * measured crop is only the visible band (840 px at 1440, 553 px at 800) — so the artwork never
 * lined up with the 48x27 sample. Sizing the plate to `--lp-band` fixed it:
 *
 *   shipped map after the band fix              , 1440x900  -> colour 95.9 / luma 96.6 / edge 66.6
 *                                               800x1024  -> colour 95.8 / luma 96.4 / edge 67.5
 *                                               390x844   -> colour 89.7 / luma 90.5 / edge 36.0
 *
 * Phone ceiling, same method (bare `city-near` drawn into a 381x348 element, scored against the
 * city-near plate), two identical gated frames each:
 *
 *   object-fit: fill  (whole image mapped onto the band)  -> colour 99.5 / luma 99.6 / edge 95.5 / 98.9, grad 78.7 vs 78.3  faithful
 *   object-fit: cover (zoomed crop, 1.32x the fill scale) -> colour 93.3 / luma 93.7 / edge 48.7 / 86.7
 *   object-fit: none  (native 1:1, top-left slice)        -> colour 81.5 / luma 83.5 / edge  5.8 / 70.7
 *
 *   plate at oracle framing, 390x844                      -> 99.0 (mosaic ceiling)
 *
 * So 390's ceiling is 98.9, not 81.9: the loss came from a duplicated phone rule that still used
 * `center / cover` at opacity 0.75 and won the cascade. With the whole image mapped onto the band
 * the live phone crop scores 94.3 — the remaining 4.6 points are the route and the chips drawn over
 * it (route hidden 82.1 -> 94.4 at the time, all DOM hidden 83.3 -> 95.2, when the plate was fixed).
 *
 * Usage: node scripts/lookalike-plate-diff.mjs --crop <png> --plate city-mid
 *
 * PNG decoding uses node:zlib only; no dependencies.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const W = 48;
const H = 27;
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
  const ch = colorType === 6 ? 4 : colorType === 2 ? 3 : 1;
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

function grid(image) {
  const g = new Float64Array(W * H * 3);
  for (let j = 0; j < H; j += 1) {
    const y0 = Math.floor((j * image.h) / H);
    const y1 = Math.max(y0 + 1, Math.floor(((j + 1) * image.h) / H));
    for (let i = 0; i < W; i += 1) {
      const x0 = Math.floor((i * image.w) / W);
      const x1 = Math.max(x0 + 1, Math.floor(((i + 1) * image.w) / W));
      let r = 0;
      let g2 = 0;
      let b = 0;
      let n = 0;
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          const e = (y * image.w + x) * 3;
          r += image.px[e];
          g2 += image.px[e + 1];
          b += image.px[e + 2];
          n += 1;
        }
      }
      const o = (j * W + i) * 3;
      g[o] = r / n;
      g[o + 1] = g2 / n;
      g[o + 2] = b / n;
    }
  }
  return g;
}

function plateGrid(file) {
  const b = Buffer.from(fs.readFileSync(file, 'utf8'), 'base64');
  const g = new Float64Array(W * H * 3);
  for (let k = 0; k < W * H * 3; k += 1) g[k] = b[k];
  return g;
}

const lumaOf = (g) => {
  const l = new Float64Array(W * H);
  for (let k = 0; k < W * H; k += 1) l[k] = 0.299 * g[k * 3] + 0.587 * g[k * 3 + 1] + 0.114 * g[k * 3 + 2];
  return l;
};

const sobel = (l) => {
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
};

function compare(capture, plate) {
  let colourDist = 0;
  let lumaDist = 0;
  let dr = 0;
  let dg = 0;
  let db = 0;
  for (let k = 0; k < W * H; k += 1) {
    colourDist +=
      Math.hypot(capture[k * 3] - plate[k * 3], capture[k * 3 + 1] - plate[k * 3 + 1], capture[k * 3 + 2] - plate[k * 3 + 2]) /
      Math.sqrt(3 * 255 * 255);
    dr += capture[k * 3] - plate[k * 3];
    dg += capture[k * 3 + 1] - plate[k * 3 + 1];
    db += capture[k * 3 + 2] - plate[k * 3 + 2];
  }
  const cl = lumaOf(capture);
  const pl = lumaOf(plate);
  for (let k = 0; k < W * H; k += 1) lumaDist += Math.abs(cl[k] - pl[k]) / 255;
  const ce = sobel(cl);
  const pe = sobel(pl);
  let edgeDist = 0;
  let edgeNorm = 0;
  let gradCapture = 0;
  let gradPlate = 0;
  for (let k = 0; k < W * H; k += 1) {
    edgeDist += Math.abs(ce[k] - pe[k]);
    edgeNorm += Math.max(ce[k], pe[k]);
    gradCapture += ce[k];
    gradPlate += pe[k];
  }
  const colour = (1 - colourDist / (W * H)) * 100;
  const luma = (1 - lumaDist / (W * H)) * 100;
  const edge = (1 - edgeDist / edgeNorm) * 100;
  return {
    colour: +colour.toFixed(1),
    luma: +luma.toFixed(1),
    edge: +edge.toFixed(1),
    score: +(0.6 * colour + 0.25 * luma + 0.15 * edge).toFixed(1),
    dRGB: [Math.round(dr / (W * H)), Math.round(dg / (W * H)), Math.round(db / (W * H))],
    gradCapture: +(gradCapture / (W * H)).toFixed(1),
    gradPlate: +(gradPlate / (W * H)).toFixed(1),
  };
}

if (process.argv[1] && process.argv[1].endsWith('lookalike-plate-diff.mjs')) {
  const args = process.argv.slice(2);
  let crop = null;
  let plateName = 'city-mid';
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--crop') crop = args[(i += 1)];
    else if (args[i] === '--plate') plateName = args[(i += 1)];
  }
  const plateFile = PLATES[plateName];
  if (!crop || !plateFile) throw new Error('usage: --crop <png> --plate city-mid|city-near');
  const result = compare(grid(decodePng(crop)), plateGrid(plateFile));
  const verdict =
    result.gradCapture < result.gradPlate * 0.9
      ? 'blurred (gradient magnitude lost)'
      : result.edge < 80
        ? 'misaligned (gradients present, in the wrong cells)'
        : 'faithful';
  console.log(JSON.stringify({ file: path.basename(crop), plate: plateName, ...result, verdict }));
}
