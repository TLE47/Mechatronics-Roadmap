import {
  clearDevLayout,
  emptyLayout,
  hasDesign,
  writeDevLayout,
  type DevLayout,
  type DevStore,
} from './learningPathDev.ts';
import {
  compactArt,
  hasFullShippedArt,
  hasUnresolvedArtReferences,
  keepStoredArt,
  resolveArt,
} from './learningPathShipped.ts';

/**
 * The local Learning Path override's state (`app/src/learningPathLocal.ts`).
 *
 * A stored document and the document the page paints are no longer the same thing. The stored
 * form may name a shipped background with `shipped:<region>` instead of carrying its bytes, so
 * that four shipped photographs do not fill the browser's store; the painted form always has a
 * real image source. Keeping both forms in one place, with every operation returning the next
 * state and what storage must do, is what stops the editor, the shipped fetch, a second tab and
 * Reset from disagreeing about which document is authoritative.
 *
 * The shipped document is `null` until its fetch resolves. References cannot be resolved then,
 * and a displayed document may be missing pictures it has not seen. In that window the raw stored
 * document is kept exactly as it is; only developer mode is held back, so there is no edit or
 * export to lose it.
 */

/** The raw stored document and whether it changes the map. */
export interface LocalLayoutDocument {
  stored: DevLayout;
  present: boolean;
}

/** The raw document, plus what the page paints. */
export interface LocalLayoutState extends LocalLayoutDocument {
  shown: DevLayout;
}

/** The next state, and the one storage operation that belongs with it. */
export interface LocalLayoutChange {
  layout: LocalLayoutState;
  /** A document that needs writing, or null when storage needs no change. */
  write: DevLayout | null;
  /** True when this change removes the local document. */
  clear: boolean;
}

function resetTo(shipped: DevLayout | null): LocalLayoutChange {
  return {
    layout: { stored: emptyLayout(), present: false, shown: shipped ?? emptyLayout() },
    write: null,
    clear: true,
  };
}

/** The state before the shipped design is known. References are kept raw, not painted. */
export function initialLocalLayout(raw: DevLayout, present: boolean): LocalLayoutState {
  return { stored: raw, present, shown: resolveArt(raw, emptyLayout()) };
}

/**
 * Apply the shipped design.
 *
 * A compact document is resolved for painting but not rewritten: a reference is already the
 * smallest form. A document written before references existed carries a full copy, so it is
 * compacted once. A document with no design and no unresolved references is removed and the
 * shipped design takes over; one whose references this build cannot fill stays dormant.
 */
export function withShippedLayout(
  document: LocalLayoutDocument,
  shipped: DevLayout
): LocalLayoutChange {
  const shown = resolveArt(document.stored, shipped);
  if (hasUnresolvedArtReferences(document.stored, shipped)) {
    // The local document still names a picture this build does not ship. Keep the reference raw
    // and dormant instead of erasing the admin's choice; the map paints only what resolves. The
    // page withholds the editor while the reference is unresolvable.
    const stored = compactArt(document.stored, shipped);
    return {
      layout: { stored, present: document.present, shown },
      write: hasFullShippedArt(document.stored, shipped) ? stored : null,
      clear: false,
    };
  }
  const present = document.present && hasDesign(shown);
  if (!present) {
    const removed = resetTo(shipped);
    return { ...removed, clear: document.present };
  }
  const stored = compactArt(shown, shipped);
  return {
    layout: { stored, present: true, shown },
    write: hasFullShippedArt(document.stored, shipped) ? stored : null,
    clear: false,
  };
}

/**
 * Take one editor change.
 *
 * After the shipped design is known, the edit is resolved for painting and compacted for storage.
 * Before it is known, developer mode is not offered; this path still preserves the raw pictures
 * and applies only the regions the edit actually carries, for callers that arrive early.
 */
export function withLocalEdit(
  document: LocalLayoutDocument,
  next: DevLayout,
  shipped: DevLayout | null
): LocalLayoutChange {
  if (!hasDesign(next)) return resetTo(shipped);
  if (!shipped || hasUnresolvedArtReferences(next, shipped)) {
    // A reference cannot be resolved yet, so keep it raw. The check must use `next` as well as
    // the current document: an imported layout is a whole document, and resolving against a build
    // that no longer has one of its pictures used to strip that reference (or, when it was the only
    // design, turn the import into a Reset). The editor is withheld while that is true.
    const stored = keepStoredArt(next, document.stored);
    const shown = resolveArt(stored, shipped ?? emptyLayout());
    return {
      layout: { stored, present: hasDesign(stored), shown },
      write: stored,
      clear: false,
    };
  }
  const shown = resolveArt(next, shipped);
  if (!hasDesign(shown)) return resetTo(shipped);
  const stored = compactArt(shown, shipped);
  return {
    layout: { stored, present: true, shown },
    write: stored,
    clear: false,
  };
}

/**
 * Take an imported document as a whole.
 *
 * An import is not an edit of the current document: pictures the file omits must disappear, not be
 * merged back from the old local copy. It still follows the same reference policy — a picture this
 * build does not ship stays raw and dormant rather than being stripped or turned into Reset.
 */
export function withImportedLayout(
  next: DevLayout,
  shipped: DevLayout | null
): LocalLayoutChange {
  if (!hasDesign(next)) return resetTo(shipped);
  const stored = shipped ? compactArt(next, shipped) : next;
  const shown = resolveArt(stored, shipped ?? emptyLayout());
  if (!shipped || hasUnresolvedArtReferences(next, shipped)) {
    return {
      layout: { stored, present: hasDesign(stored), shown },
      write: stored,
      clear: false,
    };
  }
  if (!hasDesign(shown)) return resetTo(shipped);
  return {
    layout: { stored, present: true, shown },
    write: stored,
    clear: false,
  };
}

/**
 * Re-read another tab's document without writing.
 *
 * Before the shipped design arrives, the raw document is kept so its references survive; the page
 * shows only what it can resolve. Once the design is known, the incoming document is resolved and
 * compacted in memory; the next edit persists the compact form.
 */
export function withStoredDocument(
  raw: DevLayout,
  present: boolean,
  shipped: DevLayout | null
): LocalLayoutState {
  if (!shipped) {
    return { stored: raw, present, shown: resolveArt(raw, emptyLayout()) };
  }
  const shown = resolveArt(raw, shipped);
  if (hasUnresolvedArtReferences(raw, shipped)) {
    return { stored: compactArt(raw, shipped), present, shown };
  }
  const presentNow = present && hasDesign(shown);
  if (!presentNow) {
    return { stored: raw, present: false, shown: shipped };
  }
  return { stored: compactArt(shown, shipped), present: true, shown };
}

/**
 * Give up the local document and return to the shipped design (or the generated city).
 *
 * This is Reset, expressed only as a state: the caller performs the one storage operation the
 * change names. It is deliberately separate from `withLocalEdit(empty)` so the two reset paths cannot
 * drift, and it gives a dormant document a way out that does not depend on the editor mounting.
 */
export function withDiscardedLayout(shipped: DevLayout | null): LocalLayoutChange {
  return resetTo(shipped);
}

/** Apply the storage half of a change, returning what could not be saved. */
export function persistChange(
  change: LocalLayoutChange,
  store?: DevStore | null
): string | null {
  if (change.clear) return clearDevLayout(store);
  return change.write ? writeDevLayout(change.write, store) : null;
}
