import {
  REGIONS,
  emptyLayout,
  hasDesign,
  parseLayout,
  shippedArtRef,
  type DevLayout,
} from './learningPathDev.ts';

// One predicate, in the model: a page and the loader must agree on what counts as a design.
export { hasDesign };

/**
 * The design that ships with the build (`app/src/learningPathShipped.ts`).
 *
 * Developer mode used to end at the browser it was drawn in: the document lived in `localStorage`
 * and export produced a file nothing read. That is fine for a sandbox and useless for a map. This
 * module is the other half: the app looks for a layout beside itself at startup, so a finished
 * design can be committed (or dropped into a static host) and every visitor gets it.
 *
 * The order is deliberately simple:
 *
 * 1. **This browser's document** wins, because an admin revising the map must see their own work.
 * 2. Otherwise the **shipped document** is the map.
 * 3. Otherwise the generated city.
 *
 * There is no field-level merge of two designs. A local document is a whole layout — the editor
 * always writes one — so merging stops would make a saved stale stop fight a newly shipped one.
 * "Local overrides" means the local map is the map until it is cleared, which is also what Reset
 * does. The one compact exception is background storage: a local document may name a shipped
 * picture by reference instead of carrying its bytes. That is still one local document choosing
 * one of the two designs' pictures, not a merge of stops or links; references resolve when the
 * document is read, and export still writes the bytes.
 *
 * The file is read with `fetch` rather than imported so that publishing is a file replacement:
 * export, save as `app/public/learning-path/layout.json` in this repository, deploy. On a host that
 * serves the file, the app picks it up without a rebuild of its JavaScript.
 */

/** Where the design sits inside the app's base path. */
export const SHIPPED_LAYOUT_FILE = 'learning-path/layout.json';

/**
 * A local file read should not leave the editor blocked forever, but a shipped design can carry
 * four large backgrounds; eight seconds was tight enough that a cold, busy browser could abort a
 * read that would have succeeded, leaving a valid local document uncompacted.
 */
const SHIPPED_READ_TIMEOUT_MS = 15_000;

/** The shipped design's URL, respecting a sub-path deploy such as GitHub Pages. */
export function shippedLayoutUrl(base: string): string {
  const prefix = base.endsWith('/') ? base : `${base}/`;
  return `${prefix}${SHIPPED_LAYOUT_FILE}`;
}

/**
 * Read the design shipped with this build.
 *
 * Every failure — a build without the file, an offline visitor, a document from a newer version — is
 * the generated city, never a crash. `no-cache` asks the host to revalidate the small JSON so a new
 * deploy is seen without waiting out a long browser cache.
 */
export interface ShippedLayoutRead {
  layout: DevLayout;
  /** True only when the file really was read and is a version this build understands. */
  ok: boolean;
}

/**
 * Read the shipped design and say whether it was actually available.
 *
 * A 404, an offline visitor and a newer document all look like an empty layout, but they are not a
 * deploy that deliberately ships no design. The page must tell those apart: a local override that
 * only names shipped pictures cannot be resolved by a failed fetch, and clearing it would erase
 * the admin's choice. The boolean is that distinction; the legacy `readShippedLayout` below keeps
 * the simple fallback for callers that only draw.
 */
export async function readShippedLayoutResult(
  request: typeof fetch = fetch,
  base: string = import.meta.env.BASE_URL
): Promise<ShippedLayoutRead> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SHIPPED_READ_TIMEOUT_MS);
  try {
    const response = await request(shippedLayoutUrl(base), {
      cache: 'no-cache',
      signal: controller.signal,
    });
    if (!response.ok) return { layout: emptyLayout(), ok: false };
    const parsed = parseLayout(await response.json());
    if (!parsed) return { layout: emptyLayout(), ok: false };
    // A shipped design carries its own pictures. A reference can only point at another document,
    // so one copied into the shipped file would hand the plate a string it cannot draw.
    return { layout: resolveArt(parsed, emptyLayout()), ok: true };
  } catch {
    return { layout: emptyLayout(), ok: false };
  } finally {
    clearTimeout(timeout);
  }
}

/** The shipped design, or an empty layout when it cannot be read. */
export async function readShippedLayout(
  request: typeof fetch = fetch,
  base: string = import.meta.env.BASE_URL
): Promise<DevLayout> {
  return (await readShippedLayoutResult(request, base)).layout;
}

/**
 * The map a visitor should see: a real local override, else the shipped design.
 *
 * An empty local document is not an override. A visitor who has never opened the editor has none;
 * an imported file that changes nothing should also reveal the shipped map rather than hide it.
 */
export function effectiveLayout(
  local: DevLayout,
  localPresent: boolean,
  shipped: DevLayout
): DevLayout {
  return localPresent && hasDesign(local) ? local : shipped;
}

/**
 * Store a reference for art that is byte-identical to the shipped picture.
 *
 * This is what keeps a shipped design with several background photographs from filling the
 * browser's store: the local document says `shipped:programming` instead of carrying another copy
 * of the bytes. An uploaded or edited picture is kept as it is, and a stop the admin moved inside
 * a shipped picture keeps the reference and only stores its new centre.
 */
export function compactArt(layout: DevLayout, shipped: DevLayout): DevLayout {
  let changed = false;
  const art = { ...layout.art };
  for (const region of REGIONS) {
    const picture = art[region];
    const base = shipped.art[region];
    if (!picture || !base || picture.src !== base.src) continue;
    art[region] = { src: shippedArtRef(region), streetCentre: picture.streetCentre };
    changed = true;
  }
  return changed ? { ...layout, art } : layout;
}

/** True when the stored document still depends on pictures from the shipped design. */
export function hasArtReferences(layout: DevLayout): boolean {
  return REGIONS.some((region) => layout.art[region]?.src === shippedArtRef(region));
}

/** True when a stored reference has no picture in this shipped design to point at. */
export function hasUnresolvedArtReferences(
  layout: DevLayout,
  shipped: DevLayout
): boolean {
  return REGIONS.some((region) => {
    const picture = layout.art[region];
    return Boolean(picture && picture.src === shippedArtRef(region) && !shipped.art[region]);
  });
}

/** True when the document still carries a full copy of a picture the build also ships. */
export function hasFullShippedArt(layout: DevLayout, shipped: DevLayout): boolean {
  return REGIONS.some((region) => {
    const picture = layout.art[region];
    const base = shipped.art[region];
    return Boolean(picture && base && picture.src === base.src);
  });
}

/**
 * Apply an edit made before the shipped design is known.
 *
 * A reference cannot be resolved yet, and the displayed document may have omitted it. Keep the raw
 * stored pictures and let the edit override only the regions it actually carries. Developer mode is
 * not offered until the shipped file resolves, so this is the defensive path, not the normal one.
 */
export function keepStoredArt(next: DevLayout, stored: DevLayout): DevLayout {
  return { ...next, art: { ...stored.art, ...next.art } };
}

/**
 * Put the shipped bytes back under every reference.
 *
 * A reference whose picture this build no longer ships is dropped: the admin said to use the
 * shipped picture, and there is none. A changed picture is left alone, and an absent one stays
 * absent, so a background the admin removed does not come back.
 */
export function resolveArt(layout: DevLayout, shipped: DevLayout): DevLayout {
  let changed = false;
  const art = { ...layout.art };
  for (const region of REGIONS) {
    const picture = art[region];
    if (!picture || picture.src !== shippedArtRef(region)) continue;
    const base = shipped.art[region];
    if (base) art[region] = { src: base.src, streetCentre: picture.streetCentre };
    else delete art[region];
    changed = true;
  }
  return changed ? { ...layout, art } : layout;
}
