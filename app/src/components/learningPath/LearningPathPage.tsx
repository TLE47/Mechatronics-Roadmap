import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Compass,
  Wrench,
} from 'lucide-react';
import {
  buildLearningPath,
  pathDistricts,
  pathPages,
  pathSummary,
  stateLabel,
  type PathDistrict,
  type PathNode,
  type PathState,
} from '../../learningPath.ts';
import { buildArchipelago } from '../../learningPathIslands.ts';
import {
  DEV_LAYOUT_KEY,
  linkKey,
  readDevLayoutResult,
  readDevMode,
  writeDevMode,
  type DevLayout,
} from '../../learningPathDev.ts';
import type { LocalLayoutChange } from '../../learningPathLocal.ts';
import {
  initialLocalLayout,
  persistChange,
  withDiscardedLayout,
  withImportedLayout,
  withLocalEdit,
  withShippedLayout,
  withStoredDocument,
} from '../../learningPathLocal.ts';
import {
  hasArtReferences,
  hasDesign,
  hasUnresolvedArtReferences,
  readShippedLayoutResult,
} from '../../learningPathShipped.ts';
import { readPathMemory, rememberPath } from '../../learningPathScroll.ts';
import { readLastLessonId } from '../../lastLesson.ts';
import { PHONE_VIEWPORT_QUERY } from '../../phoneViewport.ts';
import { useMediaQuery } from '../../useMediaQuery.ts';
import { Sheet } from '../Sheet';
import { districtTheme } from './CityScenery.tsx';
import { LearningPathDevOverlay } from './LearningPathDevOverlay.tsx';
import { LessonNode } from './LessonNode.tsx';
import { paintPlate } from './paintedPlate.ts';

/**
 * Keep a stop's label inside the frame without moving the stop.
 *
 * The label is centred under its marker and can be 284 px wide, so a stop in the first or last
 * column used to run off the edge — the current lesson's label was cut to "iables and Fundamental
 * Data T..." at 1440. The page knows the stop's x in world space, so it hands the label the shift it
 * needs and the marker stays exactly on the road.
 */
function clampLabelShift(centreX: number, width: number): number {
  const half = 146;
  const margin = 14;
  const left = centreX - half;
  const right = centreX + half;
  if (left < margin) return margin - left;
  if (right > width - margin) return width - margin - right;
  return 0;
}
import { LessonPreviewBody, LessonPreviewCard } from './LessonPreview.tsx';
import { PathBackdrop } from './PathBackdrop.tsx';
import { IslandScene } from './islandScene.ts';
import './learningPath.css';

/**
 * The Learning Path (`app/src/components/learningPath/LearningPathPage.tsx`).
 *
 * A page, not a tab: the shell owns sixteen tabs and this is a destination reached from Home and
 * from Lessons, in the same way Home and the introduction are. It is lazy-loaded, so the
 * workbench's initial bundle does not carry the city or its style sheet.
 *
 * The world is an archipelago. Every district is an island — a slab sized by the lessons it carries,
 * holding a small serpentine of platforms — and the islands are stacked down the page in a zig-zag,
 * joined by one neon road. `learningPathIslands` owns that geometry; this page measures the box it
 * will draw into and hands the width over, which is the only measurement the layout needs.
 *
 * Everything drawn here is still derived: the platforms are every row of `pythonLessonsData` in its
 * own order, the islands are contiguous runs of those rows (`pathDistricts`), their counts and states
 * come from the verified map the workbench already reads. There is no page-size limit and no phase
 * filter: a row added to the registry appears here on the next build.
 *
 * The page is still a page. It scrolls, a district chip scrolls to its island, the scroll offset is
 * remembered, and every platform is a focusable button in document order — the archipelago changes
 * what the world looks like, not how it is read.
 */

interface LearningPathPageProps {
  verified: Record<string, boolean>;
  onStartLesson: (lessonId: string) => void;
  onOpenRunner: () => void;
  /**
   * An admin account may open developer mode. The role is read from the account and re-checked by
   * the server on every admin action; this flag only decides whether the map editor is offered.
   */
  admin?: boolean;
}

const STATES: PathState[] = ['completed', 'current', 'available', 'locked'];

/**
 * The phone camera in world px per screen px: the frozen 390 px capture's 1200 px world. It is a
 * constant rather than a width, so the map's plaques, plates and type keep one physical size on
 * every phone; the world is widened or narrowed to the screen instead of the screen being zoomed.
 */
const PHONE_WORLD_PER_PX = 1200 / 390;

/** The line under each legend entry: what the state means for the next stop. */
const STATE_NOTE: Record<PathState, string> = {
  completed: 'verified',
  current: 'the next one to earn',
  available: 'one step ahead',
  locked: 'preview only',
};

function prefersReducedMotion(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  } catch {
    return false;
  }
}

export const LearningPathPage: React.FC<LearningPathPageProps> = ({
  verified,
  onStartLesson,
  onOpenRunner,
  admin = false,
}) => {
  const phone = useMediaQuery(PHONE_VIEWPORT_QUERY);
  // The short half of the phone query: a phone on its side is wider than 767 px, so the path's
  // phone styles are keyed on the same query the shell uses. Landscape is a phone too, but its
  // frame is the viewport, so the trail scrolls inside the map instead of the document.
  const landscape = useMediaQuery('(max-height: 500px) and (pointer: coarse) and (orientation: landscape)');
  const [lastLessonId] = useState<string | null>(() => {
    try {
      return readLastLessonId();
    } catch {
      return null;
    }
  });
  const nodes = useMemo(
    () => buildLearningPath({ verified, lastLessonId }),
    [verified, lastLessonId]
  );
  const districts = useMemo(() => pathDistricts(nodes), [nodes]);
  // One page at a time: the composition carries at most thirty chips, so the road has room in the
  // image. Pages are balanced by the splitter; `pathPages` is pinned by the suite.
  const pages = useMemo(() => pathPages(districts), [districts]);
  const [pageIndex, setPageIndex] = useState(() => {
    // Deep link: `?part=2` opens the second map image, so a page can be shared or captured.
    try {
      const part = Number(new URLSearchParams(window.location.search).get('part'));
      return Number.isFinite(part) && part >= 1 ? part - 1 : 0;
    } catch {
      return 0;
    }
  });
  // Developer mode's document. It is read before the world is built, because a saved layout is the
  // map — the editor is how it got there, not a mode the map needs to be in to honour it.
  const [initialLocal] = useState(() => {
    const state = readDevLayoutResult();
    return initialLocalLayout(state.layout, state.present);
  });
  // The raw document keeps references; the page only ever paints the resolved form.
  const localDocRef = useRef<DevLayout>(initialLocal.stored);
  const [layout, setLayout] = useState<DevLayout>(initialLocal.shown);
  const localOverride = useRef(initialLocal.present);
  // The design that ships with the build. A browser with its own document keeps it; everyone else
  // receives this one as soon as it lands. The ref is what the reset/storage paths read.
  const [shippedLayout, setShippedLayout] = useState<DevLayout | null>(null);
  const shippedRef = useRef<DevLayout | null>(null);
  const hasShipped = Boolean(shippedLayout && hasDesign(shippedLayout));
  // Developer mode waits for this: resolving a reference needs the shipped bytes, and an edit or
  // export before then could forget the pictures the page has not seen yet.
  const [shippedReady, setShippedReady] = useState(false);
  // True once the shipped file has been read, successfully or not. The recovery control waits for
  // this so a slow fetch does not offer to erase a document it has not tried to resolve yet.
  const [shippedChecked, setShippedChecked] = useState(false);
  // A bounded read that timed out or failed can be tried again without a reload.
  const [shippedAttempt, setShippedAttempt] = useState(0);
  // A storage event can arrive while the fetch is still in flight. The listener needs the settled
  // value synchronously, not the state captured when it was registered.
  const shippedCheckedRef = useRef(false);
  // A discard is two clicks: the first arms the control for four seconds, so a mistaken click
  // cannot erase the only copy of a background the admin uploaded.
  const [discardArmed, setDiscardArmed] = useState(false);
  const [discardError, setDiscardError] = useState<string | null>(null);
  const recoveryButtonRef = useRef<HTMLButtonElement | null>(null);
  // Bumped by every edit, and only by an edit. The plate's key uses it so two documents stamped in
  // the same millisecond still repaint; a timestamp alone could collide.
  const [layoutRevision, setLayoutRevision] = useState(0);
  const [devMode, setDevMode] = useState<boolean>(() => admin && readDevMode());
  const [saveNote, setSaveNote] = useState<string | null>(null);
  const page = pages[Math.min(pageIndex, Math.max(0, pages.length - 1))] ?? null;
  const pageDistricts = page?.districts ?? districts;
  const districtOffset = pages
    .slice(0, Math.min(pageIndex, pages.length))
    .reduce((sum, part) => sum + part.districts.length, 0);
  // The map's rail names every district in the city, not only the ones on this image: a learner who
  // wants the capstone should not have to guess which part it lives on. Each chip remembers its
  // image, and choosing one turns to that image before it scrolls.
  const pageFirst = useMemo(() => {
    const firsts: number[] = [];
    let seen = 0;
    for (const part of pages) {
      firsts.push(seen);
      seen += part.districts.length;
    }
    return firsts;
  }, [pages]);
  const districtPart = useMemo(() => {
    const partOf: number[] = [];
    pages.forEach((entry, index) => {
      entry.districts.forEach(() => partOf.push(index));
    });
    return partOf;
  }, [pages]);
  const summary = pathSummary(nodes);
  const percent = summary.total === 0 ? 0 : Math.round((summary.done / summary.total) * 100);
  const districtsDone = districts.filter((district) => district.done === district.count).length;
  const quarters = new Set(nodes.map((node) => node.region)).size;

  // The archipelago needs the pixel width it will be drawn into. Measure once, then follow resizes:
  // the platforms and landmarks are pixels, so an island cannot be a percentage of anything.
  const worldRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<HTMLDivElement | null>(null);
  const [worldWidth, setWorldWidth] = useState(0);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  useEffect(() => {
    const update = () => {
      setViewportWidth(window.innerWidth);
      setViewportHeight(window.innerHeight);
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  useEffect(() => {
    const element = worldRef.current;
    if (!element) return;
    const measure = () => setWorldWidth(Math.round(element.clientWidth));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // The phone camera never changes: every screen shows the same slice of city at the same scale,
  // 1200 world px to 390 screen px, so a 320 px phone and a 430 px one both get a 43 px plaque to
  // hit and the same 9.5 px name. Only the world's width follows the screen, which is what makes
  // the trail fill the frame instead of being cut on a small phone or stranded on a large one.
  const phoneWorldWidth = Math.max(320, Math.round((viewportWidth || 390) * PHONE_WORLD_PER_PX));
  const lessonIds = useMemo(() => nodes.map((node) => node.lesson.id), [nodes]);
  // Geometry overrides only. A background picture changes what the plate paints, not where a stop
  // stands, so it does not rebuild the world.
  const designNodes = layout.nodes;
  const designLinks = layout.links;
  const designCurve = layout.curve;
  const design = useMemo(() => {
    if (phone) return undefined;
    if (!Object.keys(designNodes).length && !designLinks.length && designCurve === 1) return undefined;
    // Every drawn link answers, including one bent to 0: a link the admin has placed is the shape
    // the editor draws, so its straight chord must stay straight instead of taking the generated
    // road's alternating bow. Only the stops no link mentions keep the default bend.
    const bows: Record<string, number> = {};
    for (const link of designLinks) bows[linkKey(link.from, link.to)] = link.bow;
    return {
      lessonIds,
      positions: designNodes,
      links: designLinks,
      curve: designCurve,
      bows,
    };
    // The picture is not a dependency: an upload changes what the plate paints, not where a stop
    // stands, and keeping `layout` out of this list is what stops it rebuilding both Three.js scenes.
  }, [phone, designNodes, designLinks, designCurve, lessonIds]);
  const world = useMemo(
    () =>
      buildArchipelago(pageDistricts, {
        // The phone map is built at the screen's own width through one camera (`screen / 0.325`):
        // a world no wider than the frame can never show the band it was frozen from, so the band
        // exists in world space and the camera frames every phone from it.
        width: phone ? phoneWorldWidth : worldWidth || 1200,
        compact: phone,
        // A phone part is a trail, not one screen: the world is 120 + 140 + 242 x (stops - 1) px
        // tall, so a 784 px band holds ten plaques at the 0.325 camera. This floor only keeps a
        // very short part a full band tall; the plate draws the frozen strip as its first band.
        minHeight: phone ? 2412 : viewportHeight,
        // A phone keeps its frozen trail: a layout drawn on a 1440 px map has no meaning at a
        // 390 px camera, and the editor is not offered there.
        design,
      }),
    [pageDistricts, worldWidth, phone, phoneWorldWidth, viewportHeight, design]
  );
  const camera =
    phone && world.width > 0 ? Math.min(1, (viewportWidth || 390) / world.width) : 1;

  // The phone trail names every stop: the compact plate sits beside its plaque, and the side
  // alternates down the map so the names weave with the road instead of stacking on one edge. A
  // stop near an edge takes the side that has room instead — the plate is 230 world px wide, so on
  // a 320 px phone a right-hand name at the far right of the trail would be cut by the frame, while
  // the opposite side is empty sky.
  const labelSides = useMemo(() => {
    const sides = new Map<number, 'left' | 'right'>();
    if (!phone) return sides;
    // Plaque half, gap and the plate's own max width, all in world px (the phone camera is fixed).
    const reach = 66 + 14 + 230;
    const edge = 6;
    let index = 0;
    for (const island of world.islands) {
      for (const point of island.nodes) {
        const alternate = index % 2 === 0 ? 'left' : 'right';
        const fitsRight = point.x + reach <= world.width - edge;
        const fitsLeft = point.x - reach >= edge;
        sides.set(
          point.lesson,
          alternate === 'right' && !fitsRight && fitsLeft
            ? 'left'
            : alternate === 'left' && !fitsLeft && fitsRight
              ? 'right'
              : alternate
        );
        index += 1;
      }
    }
    return sides;
  }, [world, phone]);

  // The plate is redrawn per layout with the road painted into it: the artwork at the visible band,
  // then the world's own polyline stroked in the plate's palette, so the painted road and the
  // dashes are the same line at every width and scroll. It is drawn into the page's own canvas —
  // the city and the road are on screen the moment the artwork is decoded, with no PNG/WebP
  // encode, no blob URL and no second decode. One plate per geometry: a phone's address bar
  // changes `innerHeight` while the map is already drawn, which rebuilt `world` and used to
  // repaint the plate for nothing.
  const plateRef = useRef<HTMLCanvasElement | null>(null);
  const paintedKey = useRef('');
  /**
   * Take one edit: show it, save the compact form, and treat an empty document as Reset.
   *
   * The editor commits once per gesture — a drop, a link, a slider release, an upload — so there is
   * no stream of writes to debounce. The one policy lives in `learningPathLocal`: it keeps the raw
   * references separate from the painted document, so a write cannot drop a shipped background or
   * store a second copy of it. An empty document means "remove my overrides", not "hide the shipped
   * map": storage is cleared and the design everybody else sees comes back.
   */
  const applyLayoutChange = (change: LocalLayoutChange): string | null => {
    const problem = persistChange(change);
    if (problem && change.clear) {
      // Reset all refused storage. Keep the map and the document exactly where they were; an
      // overlay that showed the shipped design would disagree with the next reload.
      setSaveNote(problem);
      return problem;
    }
    localOverride.current = change.layout.present;
    localDocRef.current = change.layout.stored;
    setLayout(change.layout.shown);
    setLayoutRevision((value) => value + 1);
    // An import can introduce a reference this build cannot resolve. Close the editor in the same
    // transition that stores it, so the page never offers an export that would omit its picture.
    let ready: boolean | null = null;
    if (shippedCheckedRef.current) {
      ready = shippedRef.current
        ? !hasUnresolvedArtReferences(change.layout.stored, shippedRef.current)
        : !hasArtReferences(change.layout.stored);
      setShippedReady(ready);
    }
    if (ready === false) {
      // The recovery card is the only surface left after the editor closes. If the write that
      // introduced the dormant reference also failed, say so there rather than only in the editor
      // that is about to unmount.
      setDiscardError(problem);
    }
    setSaveNote(problem);
    return problem;
  };
  const updateLayout = (next: DevLayout): string | null =>
    applyLayoutChange(
      withLocalEdit(
        { stored: localDocRef.current, present: localOverride.current },
        next,
        shippedRef.current
      )
    );
  const importLayout = (next: DevLayout): string | null =>
    applyLayoutChange(withImportedLayout(next, shippedRef.current));
  /** Try the bounded shipped read once more, without throwing away the dormant document. */
  const retryShippedLayout = () => {
    shippedCheckedRef.current = false;
    setShippedChecked(false);
    setShippedReady(false);
    setDiscardArmed(false);
    setDiscardError(null);
    setShippedAttempt((value) => value + 1);
  };
  /**
   * Erase the stored local document without exporting it.
   *
   * This is the way out of a dormant document: the editor and Export are closed while a reference
   * cannot resolve, but the admin must still be able to give up the override deliberately. The
   * first click only arms the control; the second clears storage and returns to the shipped design
   * (or the generated city when the shipped file could not be read). Nothing is downloaded.
   */
  const discardLocalLayout = () => {
    if (!discardArmed) {
      setDiscardArmed(true);
      setDiscardError(null);
      return;
    }
    const change = withDiscardedLayout(shippedRef.current);
    const problem = persistChange(change);
    if (problem) {
      // Storage refused the removal: keep the dormant document and the page exactly as it was, so
      // the admin can retry after freeing space rather than being told a false success.
      setDiscardArmed(false);
      setDiscardError(problem);
      return;
    }
    localOverride.current = change.layout.present;
    localDocRef.current = change.layout.stored;
    setLayout(change.layout.shown);
    setLayoutRevision((value) => value + 1);
    setShippedReady(true);
    setDiscardArmed(false);
    setDiscardError(null);
    setSaveNote(
      shippedRef.current && hasDesign(shippedRef.current)
        ? 'Local design discarded. The shipped design is back.'
        : 'Local design discarded.'
    );
  };
  useEffect(() => {
    if (!discardArmed) return;
    const timeout = window.setTimeout(() => setDiscardArmed(false), 4000);
    return () => window.clearTimeout(timeout);
  }, [discardArmed]);
  // If the picture comes back while the confirmation is armed, the banner disappears; do not leave
  // a primed discard behind for the next time the editor is blocked.
  useEffect(() => {
    if (shippedReady) {
      setDiscardArmed(false);
      setDiscardError(null);
    }
  }, [shippedReady]);
  // The card is the only control left when the editor is closed; move focus to it once it appears
  // so a keyboard or screen-reader user can act without hunting the end of the document.
  useEffect(() => {
    if (shippedChecked && !shippedReady) recoveryButtonRef.current?.focus();
  }, [shippedChecked, shippedReady]);
  // The role arrives after the first render. Restoring the remembered mode here, rather than only
  // in the initial state, is what lets an admin who signed in on this visit land back in the editor.
  useEffect(() => {
    setDevMode(admin ? readDevMode() : false);
  }, [admin]);
  // The design shipped with the build. A local document wins; without one this becomes the map.
  // A failed or missing file is the generated city, so an older deploy simply keeps working. The
  // attempt counter lets a transient timeout be retried without reloading the page.
  useEffect(() => {
    let cancelled = false;
    void readShippedLayoutResult().then((read) => {
      if (cancelled) return;
      if (!read.ok) {
        // A missing, offline or invalid file is not a deploy that deliberately ships no design.
        // Keep the raw local document; when it names shipped pictures, withhold the editor rather
        // than offer an export that cannot contain their bytes. The next successful load resolves it.
        shippedRef.current = null;
        setShippedLayout(null);
        setShippedReady(!hasArtReferences(localDocRef.current));
        shippedCheckedRef.current = true;
        setShippedChecked(true);
        return;
      }
      const shipped = read.layout;
      shippedRef.current = shipped;
      setShippedLayout(shipped);
      const change = withShippedLayout(
        { stored: localDocRef.current, present: localOverride.current },
        shipped
      );
      localOverride.current = change.layout.present;
      localDocRef.current = change.layout.stored;
      setLayout(change.layout.shown);
      setLayoutRevision((value) => value + 1);
      // A reference the shipped file cannot fill keeps the document dormant: the map paints what
      // resolves, but the editor stays closed so an export cannot silently omit the picture.
      setShippedReady(!hasUnresolvedArtReferences(change.layout.stored, shipped));
      shippedCheckedRef.current = true;
      setShippedChecked(true);
      // A full-copy document is compacted once here; a document already using references is left
      // alone, so opening the map does not write on every load.
      const problem = persistChange(change);
      if (problem) setSaveNote(problem);
    });
    return () => {
      cancelled = true;
    };
  }, [shippedAttempt]);
  // Another tab is another editor. `storage` is the one notification the browser sends when a tab
  // writes; without it two open maps hold a snapshot each and the later save erases the other's
  // moves. Reloading the document here keeps both tabs on the same city.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== DEV_LAYOUT_KEY) return;
      const state = readDevLayoutResult();
      const next = withStoredDocument(
        state.layout,
        state.present,
        shippedRef.current
      );
      localOverride.current = next.present;
      localDocRef.current = next.stored;
      setLayout(next.shown);
      setLayoutRevision((value) => value + 1);
      setSaveNote(null);
      // Another tab must not be able to open the editor before this page has tried to resolve the
      // reference against the shipped file. Until then readiness stays exactly as it was.
      if (shippedCheckedRef.current) {
        setShippedReady(
          shippedRef.current
            ? !hasUnresolvedArtReferences(next.stored, shippedRef.current)
            : !hasArtReferences(next.stored)
        );
      }
      setDiscardArmed(false);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  useEffect(() => {
    const host = worldRef.current;
    const surface = plateRef.current;
    if (!host || !surface) return;
    const key = `${world.width}x${world.height}:${phone ? 'phone' : 'wide'}:${layout.updatedAt}:${layoutRevision}`;
    // A paint that was cancelled by a re-render leaves the plate drawn but unmarked: the next pass
    // for the same geometry has to paint it again, or the plate never reports that it is ready.
    if (paintedKey.current === key && surface.dataset.ready === 'true') return;
    paintedKey.current = key;
    let cancelled = false;
    const box = host.getBoundingClientRect();
    const band = Math.max(1, Math.min(box.height, window.innerHeight - box.top));
    delete surface.dataset.ready;
    void paintPlate({
      world,
      band,
      compact: phone,
      scale: Math.max(1, world.width / Math.max(1, host.clientWidth)),
      displayWidth: box.width,
      pixelRatio: window.devicePixelRatio || 1,
      canvas: surface,
      art: layout.art,
    }).then((painted) => {
      if (cancelled || !painted) return;
      surface.dataset.ready = 'true';
    });
    return () => {
      cancelled = true;
    };
  }, [world, phone, layout, layoutRevision]);

  // The 3D ground. `three` is a large dependency and a WebGL context can fail, so the scene is
  // built here rather than at import time: if construction throws, the page keeps its CSS islands and
  // every platform, label and test id behaves exactly as before.
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const routeRef = useRef<HTMLCanvasElement | null>(null);
  const sceneRef = useRef<IslandScene | null>(null);
  const routeSceneRef = useRef<IslandScene | null>(null);
  const [stage3d, setStage3d] = useState(false);
  useEffect(() => {
    const canvas = canvasRef.current;
    const host = worldRef.current;
    if (!canvas || !host) return;
    let scene: IslandScene;
    try {
      scene = new IslandScene(canvas, {
        width: world.width,
        height: world.height,
        islands: world.islands,
        points: world.points,
      });
    } catch {
      setStage3d(false);
      return;
    }
    sceneRef.current = scene;
    // The road gets its own surface above the artwork; it is the same scene code in route mode.
    let routeScene: IslandScene | null = null;
    if (routeRef.current) {
      try {
        routeScene = new IslandScene(routeRef.current, {
          width: world.width,
          height: world.height,
          islands: world.islands,
          points: world.points,
        }, 'route');
        routeSceneRef.current = routeScene;
      } catch {
        routeScene = null;
      }
    }
    setStage3d(true);
    const resize = () => {
      scene.resize(host.clientWidth, Math.max(320, window.innerHeight));
      routeScene?.resize(host.clientWidth, Math.max(320, window.innerHeight));
    };
    resize();
    scene.start();
    routeScene?.start();
    window.addEventListener('resize', resize);
    return () => {
      window.removeEventListener('resize', resize);
      scene.dispose();
      routeScene?.dispose();
      sceneRef.current = null;
      routeSceneRef.current = null;
      setStage3d(false);
    };
  }, [world]);

  /**
   * Keep every constellation label clear of the floating HUD.
   *
   * The chart labels sit on a corner of their island, and a corner is exactly where the HUD plates
   * live: `Python` sat under the district bar at 1440 and was invisible. The corner is chosen from
   * the four by measurement — the first one that is inside the viewport and touches no plate and no
   * other label — so the rule holds at every breakpoint without hand-tuned offsets.
   */
  const [selectedId, setSelectedId] = useState<string | null>(null);

  /**
   * Place the four constellation plates in genuine empty sky.
   *
   * A plate may not touch the floating HUD, another plate, or a planet: on a dense arm a centred
   * 140 px chip usually has a marker under it, so the search starts at the stretch's own centre of
   * mass, steps outward, and only then falls back to a compact chip (number and name, no count) and
   * to a corner of the stretch's box. Phones keep their CSS-anchored plates — the stacked chain has
   * room by construction.
   */
  useLayoutEffect(() => {
    const host = worldRef.current;
    if (!host) return;
    const place = () => {
      if (window.innerWidth < 768) return;
      const boxes = (selector: string) =>
        Array.from(document.querySelectorAll<HTMLElement>(selector))
          .filter((element) => element.offsetParent !== null)
          .map((element) => {
            const rect = element.getBoundingClientRect();
            return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
          });
      const taken = boxes('.lp-header, .lp-districts, .lp-legend, .lp-tagline');
      // The planet itself, plus the orbit ring that sticks out past it — not the 44 px button box,
      // which is mostly empty and would push every plate into the corners.
      const planets = boxes('.lp-node .lp-marker').map((rect) => ({
        left: rect.left - 5,
        top: rect.top - 5,
        right: rect.right + 5,
        bottom: rect.bottom + 5,
      }));
      for (const island of Array.from(host.querySelectorAll<HTMLElement>('.lp-island'))) {
        const label = island.querySelector<HTMLElement>('.lp-band-label');
        if (!label) continue;
        const base = island.getBoundingClientRect();
        const [ax, ay] = (island.dataset.labelAt ?? '').split(',').map(Number);
        const home = {
          left: Number.isFinite(ax) ? base.left + ax : base.left + base.width / 2,
          top: Number.isFinite(ay) ? base.top + ay : base.top + 30,
        };
        const offsets: [number, number][] = [
          [0, 0],
          [0, -86],
          [0, 86],
          [-116, 0],
          [116, 0],
          [-88, -74],
          [88, -74],
          [-88, 74],
          [88, 74],
          [0, -156],
          [0, 156],
          [-186, 0],
          [186, 0],
        ];
        // The two gaps a spiral leaves beside its own curve. A plate dropped just outside its
        // stretch reads as belonging to it and sits in the channel between two windings.
        const own = Array.from(island.querySelectorAll<HTMLElement>('.lp-node')).map((el) => {
          const rect = el.getBoundingClientRect();
          return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        });
        const normal: [number, number] = (() => {
          if (own.length < 3) return [0, -1];
          const mid = Math.floor(own.length / 2);
          const before = own[Math.max(0, mid - 1)];
          const after = own[Math.min(own.length - 1, mid + 1)];
          const dx = after.x - before.x;
          const dy = after.y - before.y;
          const length = Math.hypot(dx, dy) || 1;
          return [-dy / length, dx / length];
        })();
        const beside = [46, 72, 100].flatMap((step) => [
          [normal[0] * step, normal[1] * step] as [number, number],
          [-normal[0] * step, -normal[1] * step] as [number, number],
        ]);

        // Outward from the frame centre is where a spiral leaves empty sky: the edges. These
        // candidates matter at tablet width, where the arm fills the middle of the frame.
        const away = Math.hypot(
          home.left - window.innerWidth / 2,
          home.top - window.innerHeight / 2
        ) || 1;
        const radial = [1.1, 1.4, 1.75].map((scale) => {
          const step = 200 * scale;
          return [
            Math.round(((home.left - window.innerWidth / 2) / away) * step),
            Math.round(((home.top - window.innerHeight / 2) / away) * step),
          ] as [number, number];
        });
        const search = (compact: boolean) => {
          if (compact) label.dataset.compact = 'true';
          else delete label.dataset.compact;
          const w = label.offsetWidth;
          const h = label.offsetHeight;
          const boxAt = (cx: number, cy: number) => {
            const left = Math.round(cx - w / 2);
            const top = Math.round(cy - h / 2);
            if (
              left < 4 ||
              top < 4 ||
              left + w > window.innerWidth - 4 ||
              top + h > window.innerHeight - 4
            ) {
              return null;
            }
            const box = { left, top, right: left + w, bottom: top + h, w, h };
            const hit = [...taken, ...planets].some(
              (rect) =>
                box.left < rect.right &&
                rect.left < box.right &&
                box.top < rect.bottom &&
                rect.top < box.bottom
            );
            return hit ? null : box;
          };
          for (const [dx, dy] of [...beside, ...offsets, ...radial]) {
            const box = boxAt(home.left + dx, home.top + dy);
            if (box) return box;
          }
          for (const cx of [base.left + 13 + w / 2, base.right - 13 - w / 2]) {
            for (const cy of [base.top + 9 + h / 2, base.bottom - 9 - h / 2]) {
              const box = boxAt(cx, cy);
              if (box) return box;
            }
          }
          return null;
        };
        // Below desktop the arm is half the size, so the compact chip is the default there: it is
        // the difference between fitting in a channel between windings and sitting on a planet.
        const narrow = window.innerWidth < 1024;
        let box = narrow ? search(true) ?? search(false) : search(false) ?? search(true);
        if (!box) {
          // Nothing is clear: take the spot that covers the least of a planet. A plate on the very
          // edge of a marker beats one sitting across its middle, and the compact chip is smaller.
          const w = label.offsetWidth;
          const h = label.offsetHeight;
          let best = null as null | {
            left: number;
            top: number;
            right: number;
            bottom: number;
            w: number;
            h: number;
          };
          let bestArea = Number.POSITIVE_INFINITY;
          for (const [dx, dy] of [...beside, ...offsets, ...radial]) {
            const left = Math.round(home.left + dx - w / 2);
            const top = Math.round(home.top + dy - h / 2);
            if (left < 4 || top < 4 || left + w > window.innerWidth - 4 || top + h > window.innerHeight - 4) {
              continue;
            }
            const area = [...planets, ...taken].reduce(
              (sum, rect) =>
                sum +
                Math.max(0, Math.min(left + w, rect.right) - Math.max(left, rect.left)) *
                  Math.max(0, Math.min(top + h, rect.bottom) - Math.max(top, rect.top)),
              0
            );
            if (area < bestArea) {
              bestArea = area;
              best = { left, top, right: left + w, bottom: top + h, w, h };
            }
          }
          box = best;
        }
        if (!box) continue;
        // Still grazing a planet by a few pixels? Step it aside: the plate keeps its place on the
        // map but finds the narrow channel between two windings.
        const grazes = (candidate: { left: number; top: number; right: number; bottom: number }) =>
          planets.some(
            (rect) =>
              candidate.left < rect.right &&
              rect.left < candidate.right &&
              candidate.top < rect.bottom &&
              rect.top < candidate.bottom
          );
        if (grazes(box)) {
          let bestNudge = box;
          let bestOverlap = Number.POSITIVE_INFINITY;
          for (const dx of [0, -12, 12, -24, 24, -36, 36, -48, 48, -60, 60]) {
            for (const dy of [0, -12, 12, -24, 24, -36, 36, -48, 48, -60, 60]) {
              const left = box.left + dx;
              const top = box.top + dy;
              if (left < 4 || top < 4 || left + box.w > window.innerWidth - 4 || top + box.h > window.innerHeight - 4) {
                continue;
              }
              const candidate = { left, top, right: left + box.w, bottom: top + box.h };
              const overlap = planets.reduce(
                (sum, rect) =>
                  sum +
                  Math.max(0, Math.min(candidate.right, rect.right) - Math.max(candidate.left, rect.left)) *
                    Math.max(0, Math.min(candidate.bottom, rect.bottom) - Math.max(candidate.top, rect.top)),
                0
              );
              if (overlap < bestOverlap) {
                bestOverlap = overlap;
                bestNudge = { ...candidate, w: box.w, h: box.h };
              }
            }
          }
          box = bestNudge;
        }
        island.dataset.anchor = 'at';
        island.style.setProperty('--lp-label-x', `${Math.round(box.left + box.w / 2 - base.left)}px`);
        island.style.setProperty('--lp-label-y', `${Math.round(box.top + box.h / 2 - base.top)}px`);
        taken.push(box);
      }
    };
    place();
    const frame = requestAnimationFrame(place);
    window.addEventListener('resize', place);
    // A plate is sized from its own text, so it has to be placed again once the webfont swaps in.
    void document.fonts?.ready.then(place);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', place);
    };
  }, [world, stage3d, selectedId]);

  const selected = nodes.find((node) => node.lesson.id === selectedId) ?? null;
  const nodeRefs = useRef(new Map<string, HTMLButtonElement>());
  const bandRefs = useRef(new Map<string, HTMLDivElement>());
  const chipRefs = useRef(new Map<number, HTMLButtonElement>());
  const navRef = useRef<HTMLDivElement | null>(null);
  const [activeDistrict, setActiveDistrict] = useState(0);
  // The rail and the pager speak in the whole city's district numbers, not the image's.
  const activeGlobal = districtOffset + activeDistrict;
  const [allDistricts, setAllDistricts] = useState(false);
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  const active = pageDistricts[Math.min(activeDistrict, pageDistricts.length - 1)] ?? null;

  // A lesson started from the path unmounts it. Put the learner back where they were when they
  // come back: the offset is read once, after the world has been laid out.
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    const { y } = readPathMemory();
    if (y <= 0) return;
    let inner = 0;
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => {
        if (landscape && mapRef.current) mapRef.current.scrollTop = y;
        else window.scrollTo(0, y);
      });
    });
    return () => {
      cancelAnimationFrame(outer);
      if (inner) cancelAnimationFrame(inner);
    };
  }, []);

  useEffect(() => {
    if (!selected) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelectedId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected]);

  // The card sits beside its platform. It follows a scroll or a resize, and never leaves the
  // viewport, so a platform near the right edge gets its card on the left.
  useEffect(() => {
    if (!selected || phone) {
      setAnchor(null);
      return;
    }
    let frame = 0;
    const place = () => {
      const element = nodeRefs.current.get(selected.lesson.id);
      if (!element) return;
      const rect = element.getBoundingClientRect();
      const width = 336;
      const height = 360;
      const gap = 14;
      const margin = 12;
      const right = rect.right + gap;
      const left = rect.left - gap - width;
      const x = right + width <= window.innerWidth - margin ? right : Math.max(margin, left);
      const y = Math.min(
        window.innerHeight - height - margin,
        Math.max(margin, rect.top - 24)
      );
      setAnchor({ x, y });
    };
    frame = requestAnimationFrame(place);
    const onMove = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    };
    window.addEventListener('scroll', onMove, { passive: true });
    window.addEventListener('resize', onMove);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', onMove);
      window.removeEventListener('resize', onMove);
    };
  }, [selected, phone]);

  // Which island is on screen: the last one whose top has passed under the sticky strip. This is
  // the map's cursor, not a second progress store. The same frame also pins the painted backdrop to
  // the viewport and reports progress through the world, straight onto the node — a scroll must not
  // re-render ninety-seven platforms to move three background images.
  useEffect(() => {
    let frame = 0;
    // Landscape gives the map its own scroller (`.lp-map-viewport`); portrait and desktop keep the
    // document as the scroller. One set of numbers, whichever box is moving.
    const host = landscape ? mapRef.current : null;
    const measure = () => {
      frame = 0;
      const frameTop = host ? host.getBoundingClientRect().top : 0;
      const frameHeight = host ? host.clientHeight : window.innerHeight;
      const element = worldRef.current;
      if (element) {
        const box = element.getBoundingClientRect();
        const travel = Math.max(1, box.height - frameHeight);
        const pin = Math.min(Math.max(frameTop - box.top, 0), travel);
        element.style.setProperty('--lp-pin', `${pin.toFixed(1)}px`);
        // The artwork must cover exactly the band the measured crop sees: the world box clipped to
        // the viewport. Sizing it to the full world height stretches it by (worldH / bandH) and the
        // 48x27 cells stop lining up with the sample — 56.4 edge instead of 91.6.
        const band = Math.max(1, Math.min(box.height, frameTop + frameHeight - box.top));
        element.style.setProperty('--lp-band', `${band.toFixed(1)}px`);
        element.style.setProperty('--lp-progress', (pin / travel).toFixed(4));
        // The same number drives the camera and the canvas's pin, so the 3D ground and the DOM
        // platforms can never slide apart: one scroll frame, one offset.
        sceneRef.current?.setScroll(pin);
        routeSceneRef.current?.setScroll(pin);
      }
      let next = 0;
      world.islands.forEach((island, index) => {
        const band = bandRefs.current.get(String(index));
        if (band && band.getBoundingClientRect().top <= frameTop + 170) next = index;
      });
      // The last island cannot reach the top of the frame: the map ends beneath it. At the bottom
      // of the scroller the final district is the one on screen, by definition.
      const scrolled = host ? host.scrollTop : window.scrollY;
      const bottom = host ? host.scrollHeight : document.documentElement.scrollHeight;
      if (scrolled + frameHeight >= bottom - 8) {
        next = Math.max(0, pageDistricts.length - 1);
      }
      setActiveDistrict((prev) => (prev === next ? prev : next));
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    host?.addEventListener('scroll', onScroll, { passive: true });
    measure();
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      host?.removeEventListener('scroll', onScroll);
    };
  }, [world, pageDistricts.length, phone, landscape]);

  const select = (node: PathNode) => {
    setSelectedId(node.lesson.id);
    rememberPath({ selectedId: node.lesson.id });
  };

  // Keep the phone's chapter strip centred on the district that is on screen. The desktop board
  // is a wrapping grid with no overflow, so this is a no-op there.
  useEffect(() => {
    const nav = navRef.current;
    const chip = chipRefs.current.get(activeGlobal);
    if (!nav || !chip || nav.scrollWidth <= nav.clientWidth + 2) return;
    const target = chip.offsetLeft - nav.clientWidth / 2 + chip.clientWidth / 2;
    nav.scrollTo({
      left: Math.max(0, target),
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
  }, [activeGlobal]);

  const jumpTo = (district: PathDistrict) => {
    const element = nodeRefs.current.get(district.firstLessonId);
    if (!element) return;
    element.scrollIntoView({
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      block: 'start',
    });
  };

  /** Turn to the image a district lives on, then scroll to its first platform. */
  const travelTo = (globalIndex: number) => {
    const district = districts[globalIndex];
    if (!district) return;
    const part = districtPart[globalIndex] ?? 0;
    if (part !== pageIndex) {
      setPageIndex(part);
      setActiveDistrict(Math.max(0, globalIndex - (pageFirst[part] ?? 0)));
      setAllDistricts(false);
      if (landscape && mapRef.current) mapRef.current.scrollTop = 0;
      window.scrollTo({ top: 0, behavior: 'auto' });
      // The platforms of the image being turned to do not exist yet, so the scroll waits for the
      // first one to be placed rather than racing the render that is about to draw it.
      const id = district.firstLessonId;
      const scrollWhenPlaced = (attempt: number) => {
        const element = nodeRefs.current.get(id);
        if (element) {
          element.scrollIntoView({
            behavior: prefersReducedMotion() ? 'auto' : 'smooth',
            block: 'start',
          });
          return;
        }
        if (attempt < 20) window.setTimeout(() => scrollWhenPlaced(attempt + 1), 50);
      };
      window.setTimeout(() => scrollWhenPlaced(0), 60);
      return;
    }
    jumpTo(district);
  };

  const stepDistrict = (delta: number) => travelTo(activeGlobal + delta);

  return (
    <main
      className="lp-root"
      data-testid="learning-path"
      data-dev={devMode && !phone ? 'true' : undefined}
    >
      <header className="lp-header">
        <div className="lp-header-copy">
          <p className="lp-kicker">
            <Compass className="h-4 w-4" aria-hidden="true" /> MechaLab Learning Path
          </p>
          <h1 className="lp-title">Explore the engineering city</h1>
          <p className="lp-sub">
            One road through all {summary.total} lessons and {districts.length} islands, from Python
            to the capstone. Preview a landmark; verified stops light their windows and the next
            raises a flag.
          </p>
          <p className="lp-facts" aria-label="The city at a glance">
            <span>
              <strong>{summary.total}</strong> stops
            </span>
            <span>
              <strong>{districts.length}</strong> islands
            </span>
            <span>
              <strong>{quarters}</strong> quarters
            </span>
            <span>one continuous road</span>
          </p>
          {admin && !phone && shippedReady && !devMode && (
            <button
              type="button"
              className="lp-dev-open"
              onClick={() => {
                setDevMode(true);
                writeDevMode(true);
              }}
              data-testid="lp-dev-open"
            >
              <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
              Developer mode
            </button>
          )}
        </div>
        <aside className="lp-aside" aria-label="Your progress through the city">
          <div className="lp-aside-top">
            <div>
              <span className="lp-aside-label">Expedition progress</span>
              <p className="lp-progress" data-testid="lp-progress">
                {summary.done} of {summary.total} verified
              </p>
            </div>
            <span className="lp-aside-percent">{percent}%</span>
          </div>
          <div
            className="lp-meter"
            role="progressbar"
            aria-label="Lessons verified"
            aria-valuemin={0}
            aria-valuemax={summary.total}
            aria-valuenow={summary.done}
          >
            <span className="lp-meter-fill" style={{ width: `${percent}%` }} />
          </div>
          <div className="lp-aside-foot">
            <p className="lp-aside-note">
              {districtsDone === 0
                ? 'The first island is waiting.'
                : `${districtsDone} of ${districts.length} islands fully lit.`}
            </p>
            <button type="button" className="lp-runner-link" onClick={onOpenRunner}>
              Open the runner
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </aside>
      </header>
      {shippedChecked &&
        !shippedReady &&
        createPortal(
          <div
            className="lp-dev-recovery"
            data-testid="lp-dev-recovery"
            role="region"
            aria-label="Local design recovery"
          >
            <p id="lp-dev-recovery-copy">
              This local design uses a shipped picture that is not available right now. Editing and
              Export are closed so it cannot be dropped. It stays stored; try loading the picture
              again, or discard the local design instead.
            </p>
            {discardError && (
              <p className="lp-dev-recovery-error" role="alert" data-testid="lp-dev-recovery-error">
                {discardError}
              </p>
            )}
            <div className="lp-dev-recovery-actions">
              <button
                type="button"
                className="lp-dev-recovery-action"
                onClick={retryShippedLayout}
                aria-describedby="lp-dev-recovery-copy"
                data-testid="lp-dev-recovery-retry"
              >
                Try loading again
              </button>
              <button
                ref={recoveryButtonRef}
                type="button"
                className="lp-dev-recovery-action"
                data-confirm={discardArmed ? 'true' : 'false'}
                onClick={discardLocalLayout}
                aria-describedby="lp-dev-recovery-copy"
                data-testid="lp-dev-recovery-discard"
              >
                {discardArmed ? 'Discard local design?' : 'Discard local design'}
              </button>
            </div>
          </div>,
          document.body
        )}

      <ul className="lp-legend" aria-label="Platform states">
        <li className="lp-legend-title" aria-hidden="true">
          Reading the city
        </li>
        {/* Nothing is gated any more: every lesson opens from the map, so there is no lock to explain. */}
        {STATES.filter((state) => state !== 'locked').map((state) => (
          <li key={state} className="lp-legend-item" data-state={state}>
            <span className="lp-legend-dot" aria-hidden="true" />
            <span className="lp-legend-name">{stateLabel(state)}</span>
            <span className="lp-legend-note">{STATE_NOTE[state]}</span>
          </li>
        ))}
      </ul>

      <nav
        className="lp-districts"
        aria-label="Learning Path districts"
        data-testid="lp-districts"
        data-expanded={allDistricts ? 'true' : 'false'}
      >
        <div className="lp-map-bar">
          <div className="lp-map-heading">
            <p className="lp-map-eyebrow">Course map</p>
            <div className="lp-map-current" aria-live="polite">
              <span className="lp-map-index">
                {String(districtOffset + activeDistrict + 1).padStart(2, '0')}
              </span>
              <span className="lp-map-title">{active?.label ?? 'The city'}</span>
              {active && (
                <span className="lp-map-count">
                  {active.done}/{active.count} verified
                </span>
              )}
              <span className="lp-pager-count" aria-live="polite">
                Part {pageIndex + 1}/{Math.max(1, pages.length)}
              </span>
            </div>
          </div>
          <div className="lp-map-actions">
            <button
              type="button"
              className="lp-map-step"
              onClick={() => stepDistrict(-1)}
              disabled={activeGlobal <= 0}
              aria-label="Previous district"
            >
              <ChevronLeft aria-hidden="true" />
            </button>
            <label className="lp-map-jump">
              <span className="lp-map-jump-label">Travel to</span>
              <select
                aria-label="Jump to district"
                value={activeGlobal}
                onChange={(event) => travelTo(Number(event.target.value))}
              >
                {districts.map((district, globalIndex) => (
                  <option key={`${district.key}-${globalIndex}`} value={globalIndex}>
                    {String(globalIndex + 1).padStart(2, '0')} · {district.label} (
                    {district.done}/{district.count})
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="lp-map-step"
              onClick={() => stepDistrict(1)}
              disabled={activeGlobal >= districts.length - 1}
              aria-label="Next district"
            >
              <ChevronRight aria-hidden="true" />
            </button>
            <button
              type="button"
              className="lp-map-toggle"
              aria-expanded={allDistricts}
              aria-controls="lp-districts-track"
              onClick={() => setAllDistricts((open) => !open)}
            >
              {allDistricts ? 'Compact map' : `All ${districts.length} districts`}
              {allDistricts ? (
                <ChevronUp aria-hidden="true" />
              ) : (
                <ChevronDown aria-hidden="true" />
              )}
            </button>
          </div>
        </div>
        <div className="lp-districts-track" id="lp-districts-track" ref={navRef}>
          {districts.map((district, globalIndex) => (
            <button
              key={`${district.key}-${globalIndex}`}
              type="button"
              ref={(element) => {
                if (element) chipRefs.current.set(globalIndex, element);
                else chipRefs.current.delete(globalIndex);
              }}
              className="lp-district-chip"
              data-active={activeGlobal === globalIndex ? 'true' : 'false'}
              data-testid={`lp-district-${globalIndex}`}
              data-part={districtPart[globalIndex] ?? 0}
              aria-current={activeGlobal === globalIndex ? 'location' : undefined}
              aria-label={`${district.label}: ${district.done} of ${district.count} verified. Jump to its first lesson.`}
              onClick={() => travelTo(globalIndex)}
            >
              <span className="lp-district-name">{district.short}</span>
              <span className="lp-district-full">{district.label}</span>
              <span className="lp-district-count">
                {district.done}/{district.count}
              </span>
              <span className="lp-district-meter" aria-hidden="true">
                <span
                  className="lp-district-meter-fill"
                  style={{
                    width: `${district.count === 0 ? 0 : (district.done / district.count) * 100}%`,
                  }}
                />
              </span>
            </button>
          ))}
        </div>
      </nav>

      <div ref={mapRef} className="lp-map-viewport" data-testid="lp-map-viewport">
        <div
          ref={worldRef}
          className="lp-world"
          data-testid="lp-world"
          data-stage={stage3d ? '3d' : '2d'}
          data-dev={devMode && !phone ? 'true' : undefined}
          style={
            phone
              ? { width: `${world.width}px`, height: `${world.height}px`, zoom: camera }
              : { height: `${world.height}px` }
          }
        >
          <canvas ref={canvasRef} className="lp-stage3d" aria-hidden="true" />
          <PathBackdrop />
          <span className="lp-plate-base" aria-hidden="true" />
          <canvas ref={plateRef} className="lp-plate-drawn" aria-hidden="true" />
          {/* One painting per track, laid over the ground plate and under the road, so each stretch of
              the map has its own ground and no single picture carries every stop. */}
          <canvas ref={routeRef} className="lp-stage3d lp-stage-route" aria-hidden="true" />

          <svg
            className="lp-road"
            viewBox={`0 0 ${world.width} ${world.height}`}
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <path className="lp-road-glow" d={world.road} vectorEffect="non-scaling-stroke" />
            <path className="lp-road-curb" d={world.road} vectorEffect="non-scaling-stroke" />
            <path className="lp-road-bed" d={world.road} vectorEffect="non-scaling-stroke" />
            <path className="lp-road-line" d={world.road} vectorEffect="non-scaling-stroke" />
          </svg>

          {world.islands.map((island) => (
            <div
              key={`${island.key}-${island.index}`}
              ref={(element) => {
                if (element) bandRefs.current.set(String(island.index), element);
                else bandRefs.current.delete(String(island.index));
              }}
              className="lp-island"
              data-region={island.region}
              data-theme={districtTheme(island.key, island.region)}
              data-active={activeDistrict === island.index ? 'true' : 'false'}
              data-preferred={island.labelAnchor}
              data-label-at={`${island.labelAt.x},${island.labelAt.y}`}
              data-testid={`lp-band-${island.index}`}
              style={
                {
                  left: `${island.left}px`,
                  top: `${island.top}px`,
                  width: `${island.w}px`,
                  height: `${island.h}px`,
                  '--lp-label-x': `${island.labelAt.x}px`,
                  '--lp-label-y': `${island.labelAt.y}px`,
                } as React.CSSProperties
              }
            >
              <span className="lp-island-slab" aria-hidden="true" />
              <span className="lp-island-top" aria-hidden="true" />
              <span className="lp-band-label" aria-hidden="true">
                <span className="lp-band-number">
                  {String(island.index + 1).padStart(2, '0')}
                </span>
                <span className="lp-band-name">{island.label}</span>
                <span className="lp-band-count">
                  {island.done}/{island.count}
                </span>
              </span>
              {island.nodes.map((point) => {
                // A plateau owns stops that are scattered through the curriculum, so the node carries
                // its own index rather than the slab assuming a contiguous run.
                const node = nodes[point.lesson];
                if (!node) return null;
                return (
                  <LessonNode
                    key={node.lesson.id}
                    node={node}
                    total={nodes.length}
                    theme={districtTheme(node.district, node.region)}
                    x={point.x}
                    y={point.y}
                    selected={selectedId === node.lesson.id}
                    labelShift={clampLabelShift(island.left + point.x + 22, world.width)}
                    labelSide={phone ? labelSides.get(point.lesson) : undefined}
                    hideLabel={selectedId !== null && selectedId !== node.lesson.id}
                    onSelect={select}
                    registerButton={(lessonId, element) => {
                      if (element) nodeRefs.current.set(lessonId, element);
                      else nodeRefs.current.delete(lessonId);
                    }}
                  />
                );
              })}
            </div>
          ))}

          {devMode && !phone && shippedReady && (
            <LearningPathDevOverlay
              world={world}
              nodes={nodes}
              layout={layout}
              local={localOverride.current}
              shipped={hasShipped}
              note={saveNote}
              onChange={updateLayout}
              onImport={importLayout}
              onExit={() => {
                setDevMode(false);
                writeDevMode(false);
              }}
            />
          )}
        </div>
      </div>

      <footer className="lp-foot">
        <p>
          A lock is this page&apos;s rule, not the runner&apos;s: every lesson in the registry still
          opens from its own link or the lesson list.
        </p>
        <button type="button" className="lp-runner-link" onClick={onOpenRunner}>
          Open the runner
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </footer>

      {selected && !phone && anchor && !devMode && (
        <LessonPreviewCard
          node={selected}
          total={nodes.length}
          x={anchor.x}
          y={anchor.y}
          onStart={onStartLesson}
          onClose={() => setSelectedId(null)}
        />
      )}

      <p className="lp-tagline" aria-hidden="true">
        <span className="lp-tagline-icon" />
        Explore · Learn · Build a Better Tomorrow
      </p>

      {selected && phone && (
        <Sheet
          open
          onClose={() => setSelectedId(null)}
          title={selected.lesson.title}
          testId="lp-preview-sheet"
          size="md"
          titleLines={2}
        >
          <LessonPreviewBody node={selected} total={nodes.length} onStart={onStartLesson} />
        </Sheet>
      )}
    </main>
  );
};
