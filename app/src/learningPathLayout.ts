/**
 * Where the platforms stand (`app/src/learningPathLayout.ts`).
 *
 * One node order, one arrangement: an island chain. Every row of the curriculum is a shelf of the
 * world — narrower than the page, swaying off centre, and lifted a little inside its own band — so
 * the road winds between islands instead of stepping down a column grid. A phone is one platform per
 * row, alternating sides around the centre line, and the chain keeps that street intact.
 *
 * The chain is deterministic. Every number below comes from a row index through an integer hash, so
 * the same curriculum draws the same city on every device, in every test run, with no clock and no
 * randomness. `meander: 0` restores the plain column grid exactly, which is what the compact list
 * wants and what the layout suite uses to pin the old arithmetic.
 *
 * A district starts on a fresh row. That is not cosmetic: a district's band is a stripe, so two
 * districts sharing a row would paint two decks over each other and print their labels in the same
 * corner. The page therefore passes the district counts as `groups`; a district that ends mid-row
 * leaves the rest of that row open, and the next district's label has a clean top edge.
 *
 * The module is pure: no DOM, no measurement. `pathD` turns the points into one smooth SVG path in
 * the same 0–100 space, which is why the road and the platforms cannot drift apart.
 */

export interface PathPoint {
  /** Left edge in the world, 0–100. */
  x: number;
  /** Top edge in the world, 0–100. */
  y: number;
  row: number;
  column: number;
  /** Which way a one-column phone path leans; `center` for the wide rows. */
  side: 'left' | 'right' | 'center';
}

export interface LayoutOptions {
  /** Platforms per row. Desktop 3, phone 1. */
  columns?: number;
  /**
   * District sizes, in order. Each group begins on a new row so every district owns whole rows and
   * its band can never overlap the next one. Omit for plain packing.
   */
  groups?: readonly number[];
  /**
   * How far the chain departs from a plain column grid, 0–1. Omitted means `1`: the shipped island
   * chain. `0` is the compact grid — full-width rows, every platform on its own column — kept as an
   * explicit request so a caller that wants the arithmetic of the old board can still have it.
   */
  meander?: number;
}

export interface PathBand {
  top: number;
  height: number;
}

/** The clear edge the chain keeps at each side of the world, in percent. */
export const ISLAND_MARGIN = 7;

/** How far a row's spine may drift off centre, in percent. */
const ISLAND_SWAY = 9;

/** The narrowest a row's shelf may become, as a fraction of the full row width. */
const ISLAND_NARROW = 0.66;

/** Vertical wobble of a shelf, in rows. Kept under half a row so a platform stays in its band. */
const ISLAND_LIFT = 0.26;

/**
 * A row index to a number in [0, 1): a 32-bit integer hash, not `Math.random` and not `Math.sin`
 * tricks. The arithmetic is exact, so every engine, every build and every test run agree on where
 * the islands are.
 */
function hashRow(seed: number): number {
  let value = Math.imul(seed + 1, 374761393);
  value = Math.imul(value ^ (value >>> 13), 1274126177);
  return ((value ^ (value >>> 16)) >>> 0) / 4294967296;
}

interface RowShape {
  /** Fraction of the row's width the shelf occupies, 0.66–1. */
  spread: number;
  /** Percent the shelf's centre drifts left or right. */
  sway: number;
  /** Rows the shelf's centre is lifted or dropped, inside its own band. */
  lift: number;
}

/**
 * One row's shelf. The first and last rows keep their exact centre: the opening and closing shelf is
 * the one the eye measures the whole road against, and a lift there would be the one place a
 * platform could meet its band's edge.
 */
function rowShape(row: number, totalRows: number, meander: number): RowShape {
  if (meander <= 0) return { spread: 1, sway: 0, lift: 0 };
  const width = hashRow(row);
  const lift =
    row === 0 || row === totalRows - 1
      ? 0
      : (hashRow(row + 977) - 0.5) * 2 * ISLAND_LIFT * meander;
  return {
    spread: 1 - (1 - ISLAND_NARROW) * width * meander,
    sway: Math.sin(row * 0.62 + 0.4) * ISLAND_SWAY * meander,
    lift,
  };
}

function clampX(x: number): number {
  return Math.min(100 - ISLAND_MARGIN, Math.max(ISLAND_MARGIN, x));
}

/**
 * The vertical extent of a district: exactly the rows it owns. Because a platform's centre is the
 * middle of its row (give or take the shelf's lift, which stays well inside the row), a band from the
 * first row's edge to the last row's edge never cuts a platform or overlaps the next district,
 * whatever the total row count.
 */
export function bandForRows(startRow: number, endRow: number, rows: number): PathBand {
  if (rows <= 0) return { top: 0, height: 100 };
  return {
    top: (startRow / rows) * 100,
    height: ((endRow - startRow + 1) / rows) * 100,
  };
}

/** How many rows a slice needs at this column count. */
export function pathRows(count: number, columns = 3): number {
  return Math.max(1, Math.ceil(count / Math.max(1, columns)));
}

/**
 * The points, in lesson order.
 *
 * A short last row is spread across the same usable width as a full one, so six nodes in three
 * columns fill two rows exactly and a seventh would not sit half off the edge. A row with one
 * platform sits on the island's crown, centred, whatever the shelf is doing.
 */
export function layoutPath(count: number, options: LayoutOptions = {}): PathPoint[] {
  if (count <= 0) return [];
  const columns = Math.max(1, Math.floor(options.columns ?? 3));
  const meander = Math.min(1, Math.max(0, options.meander ?? 1));
  const rows: number[][] = [];

  const groups = (options.groups ?? []).filter((size) => size > 0);
  let offset = 0;
  if (groups.length > 0) {
    for (const groupCount of groups) {
      for (let inGroup = 0; inGroup < groupCount; inGroup += columns) {
        const size = Math.min(columns, groupCount - inGroup);
        rows.push(Array.from({ length: size }, (_, slot) => offset + inGroup + slot));
      }
      offset += groupCount;
    }
    // The groups are derived from the same node list; a mismatch is a caller bug, not a layout.
    if (offset !== count) {
      throw new Error(`layoutPath groups cover ${offset} nodes, expected ${count}`);
    }
  } else {
    for (let index = 0; index < count; index += columns) {
      const size = Math.min(columns, count - index);
      rows.push(Array.from({ length: size }, (_, slot) => index + slot));
    }
  }

  return rows.flatMap((indices, row) => {
    const shape = rowShape(row, rows.length, meander);
    // The platform sits at the middle of its own row, lifted by the shelf's wobble. The world is
    // exactly `rows` rows tall, so the first and last rows each keep half a row of clearance without
    // a percentage inset that would grow with the curriculum.
    const y = ((row + 0.5 + shape.lift) / rows.length) * 100;
    return indices.map((index, inRow) => {
      const rowCount = indices.length;
      // Serpentine: odd rows run the other way, so the road never jumps across the page.
      const slot = row % 2 === 1 ? rowCount - 1 - inRow : inRow;
      const slotSpan = 100 / rowCount;
      const slotCentre = (slot + 0.5) * slotSpan;
      // One column is the phone's street: alternate sides so the road keeps its width and the label
      // has room, rather than stacking every platform on the centre line. The 36/64 split leaves
      // enough viewport for a 64vw lesson label on each side on a 320 px screen.
      const x =
        columns === 1
          ? row % 2 === 1
            ? 64
            : 36
          : rowCount === 1
            ? 50
            : clampX(50 + (slotCentre - 50) * shape.spread + shape.sway);
      return {
        x,
        y,
        row,
        column: slot,
        side: columns === 1 ? (row % 2 === 1 ? 'right' : 'left') : 'center',
      };
    });
  });
}

/**
 * The road: a cubic through each pair of platforms, in the same 0–100 coordinates.
 *
 * One path, not a polyline with joins: the control points put the vertical tangent at each platform,
 * so the road enters and leaves a platform straight and curves between them. On the island chain the
 * platforms also move sideways between rows, which is what turns those vertical tangents into the
 * winding road the world is drawn around.
 */
export function pathD(points: readonly PathPoint[]): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  let d = `M ${points[0].x} ${points[0].y}`;
  for (let index = 1; index < points.length; index += 1) {
    const from = points[index - 1];
    const to = points[index];
    const middle = (from.y + to.y) / 2;
    d += ` C ${from.x} ${middle}, ${to.x} ${middle}, ${to.x} ${to.y}`;
  }
  return d;
}
