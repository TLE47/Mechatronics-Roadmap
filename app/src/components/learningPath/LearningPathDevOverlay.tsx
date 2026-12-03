import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronRight,
  Download,
  Image as ImageIcon,
  Link2,
  RotateCcw,
  Trash2,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import type { PathNode } from '../../learningPath.ts';
import type { Archipelago } from '../../learningPathIslands.ts';
import type { PathRegionId } from '../../learningPathRegions.ts';
import { linkApex, linkBowAt } from '../../learningPathRoute.ts';
import {
  DEFAULT_STREET_CENTRE,
  MAX_ART_BYTES,
  REGIONS,
  REGION_LABELS,
  clearTrackArt,
  connectNodes,
  connectProblem,
  describeLayout,
  disconnectNodes,
  emptyLayout,
  moveNode,
  parseLayout,
  resetNode,
  setCurve,
  setLinkBow,
  setStreetCentre,
  setTrackArt,
  type DevLayout,
} from '../../learningPathDev.ts';
import './learningPathDev.css';

/**
 * The Learning Path's developer overlay (`components/learningPath/LearningPathDevOverlay.tsx`).
 *
 * The map is drawn from `world.road` and `world.islands`; this layer edits the small document those
 * are built from and nothing else. It is deliberately a *layer*, not a second representation: the
 * plate, the road, the 3D ground and the real stops are all still painted underneath, so every drag
 * and every slider is judged against the actual city rather than against a mock-up beside it.
 *
 * Three gestures, each one already familiar:
 *
 * 1. **Drag a chip** to move a stop. It commits on release, so the map is rebuilt once per drop
 *    instead of sixty times a second while the pointer moves.
 * 2. **Drag the dot on a chip** onto another chip to join them, the way the workflow canvas draws
 *    an arrow. The stop that follows is replaced, never duplicated; a link that would close a loop
 *    is refused where the admin can see it.
 * 3. **Drag a link's round handle** to bow that one stretch, or use the inspector's curvature to
 *    shape the whole road.
 *
 * Backgrounds are uploaded per track, downscaled to keep `localStorage` honest, and laid on the
 * road by the same stamps as the shipped art. The street-centre slider is the one number that has
 * to be right for a handmade picture: the route is put down on that line, so this is how a street
 * that is not in the middle of the photograph still lines up.
 */

interface Spot {
  id: string;
  index: number;
  title: string;
  state: PathNode['state'];
  x: number;
  y: number;
}

type Selection = { kind: 'node'; id: string } | { kind: 'link'; from: string; to: string } | null;

export interface LearningPathDevOverlayProps {
  world: Archipelago;
  nodes: readonly PathNode[];
  layout: DevLayout;
  /** True when this browser's document overrides the shipped one. */
  local?: boolean;
  /** True when the build actually ships a design (not just the empty template). */
  shipped?: boolean;
  onChange: (next: DevLayout) => string | null;
  onImport: (next: DevLayout) => string | null;
  onExit: () => void;
  /** Why the last save did not happen, if it did not. */
  note?: string | null;
}

/**
 * The inspector, rendered into `<body>`.
 *
 * `position: fixed` is relative to the nearest ancestor with a transform, filter or zoom, and the
 * workbench shell gives this page one — inside the world the panel was laid against the shell's box
 * and ran off the right edge of the screen. The surface has to stay in the world (its coordinates are
 * world pixels); the panel only needs the viewport.
 */
const DevPortal: React.FC<{ children: React.ReactNode }> = ({ children }) =>
  typeof document === 'undefined' ? <>{children}</> : createPortal(children, document.body);

/** A pointer press's distance from where the gesture started: a click is not a drag. */
function distance(from: { x: number; y: number }, to: { x: number; y: number }): number {
  return Math.hypot(to.x - from.x, to.y - from.y);
}

/**
 * Read an uploaded picture at a size the document can carry.
 *
 * The map draws a plate at 860x560 world px, so a 1600 px photograph is already more detail than a
 * 2x screen resolves. Encoding to JPEG is what keeps four tracks inside a 5 MB browser store — and
 * an exported layout small enough to keep beside the project.
 */
function shrinkImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (typeof FileReader === 'undefined' || typeof Image === 'undefined') {
      reject(new Error('This browser cannot read that image.'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('The file could not be read.'));
    reader.onload = () => {
      const picture = new Image();
      picture.onerror = () => reject(new Error('That file is not an image this browser can open.'));
      picture.onload = () => {
        const scale = Math.min(1, 1600 / Math.max(1, picture.width));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(picture.width * scale));
        canvas.height = Math.max(1, Math.round(picture.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('This browser cannot prepare that image.'));
          return;
        }
        ctx.drawImage(picture, 0, 0, canvas.width, canvas.height);
        const url = canvas.toDataURL('image/jpeg', 0.82);
        if (url.length > MAX_ART_BYTES * 1.4) {
          reject(new Error('That picture is still too large. Try a wider, less detailed image.'));
          return;
        }
        resolve(url);
      };
      picture.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export const LearningPathDevOverlay: React.FC<LearningPathDevOverlayProps> = ({
  world,
  nodes,
  layout,
  local = false,
  shipped = false,
  onChange,
  onImport,
  onExit,
  note,
}) => {
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const importRef = useRef<HTMLInputElement | null>(null);
  const movedRef = useRef(false);
  // An upload is asynchronous: reading and shrinking the picture takes a moment, and an edit made
  // during that moment must still be there when the picture lands. `layout` in the closure below is
  // the document from before the wait, so the latest one is read from this ref instead.
  const layoutRef = useRef(layout);
  useEffect(() => {
    layoutRef.current = layout;
  }, [layout]);

  const spots = useMemo<Spot[]>(() => {
    const out: Spot[] = [];
    for (const island of world.islands) {
      for (const point of island.nodes) {
        const node = nodes[point.lesson];
        if (!node) continue;
        out.push({
          id: node.lesson.id,
          index: node.index,
          title: node.lesson.title,
          state: node.state,
          x: island.left + point.x,
          y: island.top + point.y,
        });
      }
    }
    return out;
  }, [world, nodes]);
  const byId = useMemo(() => new Map(spots.map((spot) => [spot.id, spot])), [spots]);
  // Every track is offered, not only the ones in this map part: an admin on Part 1 may well be
  // preparing the Robotics quarter, and the picture simply paints where that track appears.
  const trackRegions = REGIONS;

  const [drag, setDrag] = useState<{ id: string; x: number; y: number; startX: number; startY: number } | null>(null);
  const [linkDraft, setLinkDraft] = useState<{ from: string; x: number; y: number; startX: number; startY: number } | null>(null);
  const [bend, setBend] = useState<{ from: string; to: string; bow: number } | null>(null);
  const [selected, setSelected] = useState<Selection>(null);
  // A keyboard nudge is shown at once and committed when the key is released. Writing on every
  // keydown would serialise the whole document — pictures included — for each repeat of a held
  // arrow, and rebuild both scenes before the next repeat arrived.
  const [nudge, setNudge] = useState<{ id: string; x: number; y: number } | null>(null);
  const [panelOpen, setPanelOpen] = useState(true);
  const [linkTool, setLinkTool] = useState(false);
  const [source, setSource] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [curveDraft, setCurveDraft] = useState(layout.curve);
  const [bowDraft, setBowDraft] = useState(0);
  const [artRegion, setArtRegion] = useState<PathRegionId>(world.islands[0]?.region ?? 'programming');
  const [confirmReset, setConfirmReset] = useState(false);
  const [streetDraft, setStreetDraft] = useState(DEFAULT_STREET_CENTRE);
  const [artNote, setArtNote] = useState<string | null>(null);

  useEffect(() => {
    setCurveDraft(layout.curve);
  }, [layout.curve]);

  useEffect(() => {
    if (!confirmReset) return;
    const timeout = window.setTimeout(() => setConfirmReset(false), 4000);
    return () => window.clearTimeout(timeout);
  }, [confirmReset]);

  const selectedLink = useMemo(() => {
    if (selected?.kind !== 'link') return null;
    return (
      layout.links.find((link) => link.from === selected.from && link.to === selected.to) ?? null
    );
  }, [layout.links, selected]);

  useEffect(() => {
    setBowDraft(selectedLink?.bow ?? 0);
  }, [selectedLink?.from, selectedLink?.to, selectedLink?.bow]);

  const trackArt = layout.art[artRegion];
  useEffect(() => {
    setStreetDraft(trackArt?.streetCentre ?? DEFAULT_STREET_CENTRE);
  }, [trackArt?.src, trackArt?.streetCentre, artRegion]);

  const toWorld = (event: React.PointerEvent): { x: number; y: number } => {
    const rect = surfaceRef.current?.getBoundingClientRect();
    return {
      x: event.clientX - (rect?.left ?? 0),
      y: event.clientY - (rect?.top ?? 0),
    };
  };

  const shown = (spot: Spot): { x: number; y: number } => {
    if (drag?.id === spot.id) return { x: drag.x, y: drag.y };
    if (nudge?.id === spot.id) return { x: nudge.x, y: nudge.y };
    return { x: spot.x, y: spot.y };
  };

  const nearestSpot = (point: { x: number; y: number }, exclude?: string): Spot | null => {
    let best: Spot | null = null;
    let bestDistance = 40;
    for (const spot of spots) {
      if (spot.id === exclude) continue;
      const at = shown(spot);
      const distance = Math.hypot(at.x - point.x, at.y - point.y);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = spot;
      }
    }
    return best;
  };

  const startDrag = (event: React.PointerEvent, spot: Spot) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    (event.currentTarget as Element).setPointerCapture(event.pointerId);
    movedRef.current = false;
    setNotice(null);
    setNudge(null);
    setSelected({ kind: 'node', id: spot.id });
    const at = toWorld(event);
    setDrag({ id: spot.id, x: at.x, y: at.y, startX: at.x, startY: at.y });
  };

  const startLink = (event: React.PointerEvent, spot: Spot) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    (event.currentTarget as Element).setPointerCapture(event.pointerId);
    movedRef.current = false;
    setNotice(null);
    const at = toWorld(event);
    setLinkDraft({ from: spot.id, x: at.x, y: at.y, startX: at.x, startY: at.y });
  };

  const startBend = (event: React.PointerEvent, from: string, to: string, bow: number) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    (event.currentTarget as Element).setPointerCapture(event.pointerId);
    setBend({ from, to, bow });
    setSelected({ kind: 'link', from, to });
  };

  const onPointerMove = (event: React.PointerEvent) => {
    const at = toWorld(event);
    if (drag) {
      if (distance(at, { x: drag.startX, y: drag.startY }) > 3) movedRef.current = true;
      setDrag({ ...drag, x: at.x, y: at.y });
      return;
    }
    if (linkDraft) {
      if (distance(at, { x: linkDraft.startX, y: linkDraft.startY }) > 3) movedRef.current = true;
      setLinkDraft({ ...linkDraft, x: at.x, y: at.y });
      return;
    }
    if (bend) {
      const from = byId.get(bend.from);
      const to = byId.get(bend.to);
      if (!from || !to) return;
      const a = shown(from);
      const b = shown(to);
      const bow = linkBowAt(a, b, at);
      setBend({ ...bend, bow });
    }
  };

  const onPointerUp = (event: React.PointerEvent) => {
    if (drag) {
      const at = toWorld(event);
      if (distance(at, { x: drag.startX, y: drag.startY }) > 3) {
        onChange(moveNode(layout, drag.id, at.x, at.y, world.width));
      }
      setDrag(null);
      return;
    }
    if (linkDraft) {
      const at = toWorld(event);
      const target = movedRef.current ? nearestSpot(at, linkDraft.from) : null;
      if (target) {
        const problem = connectProblem(layout.links, linkDraft.from, target.id);
        if (problem) setNotice(problem);
        else {
          onChange(connectNodes(layout, linkDraft.from, target.id));
          setSelected({ kind: 'link', from: linkDraft.from, to: target.id });
          // The join is made: put the tool down so the next click on a chip selects it instead of
          // starting an unexpected second link. Re-arm it to chain another.
          setLinkTool(false);
          setSource(null);
          setNotice(null);
        }
      } else if (!movedRef.current) {
        // A press on the dot with no drag arms the link tool here: the next chip completes it. That
        // is the phone's gesture and the steady hand's gesture, and it uses one code path with the
        // drag for the connection itself.
        setSource(linkDraft.from);
        setLinkTool(true);
        setNotice(`Now pick the stop that follows #${byId.get(linkDraft.from)?.index ?? ''}.`);
      }
      setLinkDraft(null);
      return;
    }
    if (bend) {
      onChange(setLinkBow(layout, bend.from, bend.to, bend.bow));
      setBend(null);
    }
  };

  const onPointerCancel = () => {
    setDrag(null);
    setLinkDraft(null);
    setBend(null);
  };

  const pickChip = (spot: Spot) => {
    if (movedRef.current) {
      movedRef.current = false;
      return;
    }
    if (!linkTool) {
      setSelected({ kind: 'node', id: spot.id });
      return;
    }
    if (!source) {
      setSource(spot.id);
      setNotice(`Now pick the stop that follows #${spot.index}.`);
      return;
    }
    if (source === spot.id) {
      setSource(null);
      setNotice(null);
      return;
    }
    const problem = connectProblem(layout.links, source, spot.id);
    if (problem) {
      setNotice(problem);
      return;
    }
    onChange(connectNodes(layout, source, spot.id));
    setSelected({ kind: 'link', from: source, to: spot.id });
    setLinkTool(false);
    setSource(null);
    setNotice(null);
  };

  const commitNudge = (spot: Spot) => {
    if (nudge?.id !== spot.id) return;
    onChange(moveNode(layout, spot.id, nudge.x, nudge.y, world.width));
    setNudge(null);
  };

  const commitCurve = (value: number) => {
    if (Math.abs(value - layout.curve) > 0.001) onChange(setCurve(layout, value));
  };

  const commitBow = (value: number) => {
    if (!selectedLink || Math.abs(value - selectedLink.bow) < 0.001) return;
    onChange(setLinkBow(layout, selectedLink.from, selectedLink.to, value));
  };

  const commitStreet = (value: number) => {
    if (!trackArt || Math.abs(value - trackArt.streetCentre) < 0.001) return;
    onChange(setStreetCentre(layout, artRegion, value));
  };

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setArtNote(null);
    const region = artRegion;
    try {
      const src = await shrinkImage(file);
      const latest = layoutRef.current;
      onChange(
        setTrackArt(latest, region, {
          src,
          streetCentre: latest.art[region]?.streetCentre ?? DEFAULT_STREET_CENTRE,
        })
      );
    } catch (error) {
      setArtNote(error instanceof Error ? error.message : 'That image could not be added.');
    }
  };

  const exportLayout = () => {
    const blob = new Blob([JSON.stringify(layout, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'layout.json';
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const importLayout = async (file: File | undefined) => {
    if (!file) return;
    setArtNote(null);
    try {
      const text = await file.text();
      const parsed = parseLayout(JSON.parse(text));
      if (!parsed) throw new Error('unknown version');
      const problem = onImport(parsed);
      setSelected(null);
      setNotice(problem ? null : 'Layout imported.');
    } catch {
      setArtNote('That file is not a layout export.');
    }
  };

  const dragSpot = drag ? byId.get(drag.id) : null;

  return (
    <>
      <div
        ref={surfaceRef}
        className="lp-dev-surface"
        data-testid="lp-dev-surface"
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onPointerDown={() => {
          movedRef.current = false;
          setSelected(null);
        }}
      >
        <svg
          className="lp-dev-links"
          width={world.width}
          height={world.height}
          viewBox={`0 0 ${world.width} ${world.height}`}
          aria-hidden="true"
        >
          <defs>
            <marker
              id="lp-dev-arrow"
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="5"
              markerHeight="5"
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" fill="#5eead4" />
            </marker>
            <marker
              id="lp-dev-arrow-on"
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="5"
              markerHeight="5"
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" fill="#fbbf24" />
            </marker>
          </defs>
          {layout.links.map((link) => {
            const from = byId.get(link.from);
            const to = byId.get(link.to);
            if (!from || !to) return null;
            const a = shown(from);
            const b = shown(to);
            const bow = bend && bend.from === link.from && bend.to === link.to ? bend.bow : link.bow;
            const { apex, control } = linkApex(a, b, bow);
            const selectedLinkHere =
              selected?.kind === 'link' && selected.from === link.from && selected.to === link.to;
            return (
              <g key={`${link.from}>${link.to}`} className="lp-dev-link-group" data-selected={selectedLinkHere ? 'true' : 'false'}>
                <path
                  className="lp-dev-link-hit"
                  d={`M ${a.x} ${a.y} Q ${control.x} ${control.y} ${b.x} ${b.y}`}
                  onPointerDown={(event) => {
                    event.stopPropagation();
                    setSelected({ kind: 'link', from: link.from, to: link.to });
                  }}
                />
                <path
                  className="lp-dev-link"
                  d={`M ${a.x} ${a.y} Q ${control.x} ${control.y} ${b.x} ${b.y}`}
                  markerEnd={
                    selectedLinkHere ? 'url(#lp-dev-arrow-on)' : 'url(#lp-dev-arrow)'
                  }
                />
                <circle
                  className="lp-dev-bend-handle"
                  cx={apex.x}
                  cy={apex.y}
                  r={7}
                  onPointerDown={(event) => startBend(event, link.from, link.to, bow)}
                />
              </g>
            );
          })}
          {linkDraft && byId.get(linkDraft.from) && (
            <path
              className="lp-dev-link-draft"
              d={`M ${shown(byId.get(linkDraft.from) as Spot).x} ${shown(byId.get(linkDraft.from) as Spot).y} L ${linkDraft.x} ${linkDraft.y}`}
            />
          )}
          {(linkDraft?.from ?? (linkTool ? source : null)) && byId.get(linkDraft?.from ?? source ?? '') && (
            <circle
              className="lp-dev-source-ring"
              cx={shown(byId.get(linkDraft?.from ?? source ?? '') as Spot).x}
              cy={shown(byId.get(linkDraft?.from ?? source ?? '') as Spot).y}
              r={26}
            />
          )}
        </svg>

        {spots.map((spot) => {
          const at = shown(spot);
          const isSource = source === spot.id;
          return (
            <div
              key={spot.id}
              className="lp-dev-chip"
              data-state={spot.state}
              data-selected={selected?.kind === 'node' && selected.id === spot.id ? 'true' : 'false'}
              data-source={isSource ? 'true' : 'false'}
              data-dragging={drag?.id === spot.id ? 'true' : 'false'}
              style={{ left: `${at.x}px`, top: `${at.y}px` }}
              role="button"
              tabIndex={0}
              title={spot.title}
              aria-label={`Stop ${spot.index}: ${spot.title}. Drag to move, arrow keys to nudge, drag the dot to join it to the next stop.`}
              onPointerDown={(event) => startDrag(event, spot)}
              onClick={() => pickChip(spot)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  pickChip(spot);
                  return;
                }
                const step = event.shiftKey ? 20 : 5;
                const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
                const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
                if (!dx && !dy) return;
                event.preventDefault();
                const at = shown(spot);
                setNudge({ id: spot.id, x: at.x + dx, y: at.y + dy });
              }}
              onKeyUp={() => commitNudge(spot)}
              onBlur={() => commitNudge(spot)}
            >
              <span className="lp-dev-chip-index">{spot.index}</span>
              <span className="lp-dev-chip-name">{spot.title}</span>
              <span
                className="lp-dev-port"
                role="presentation"
                title="Drag onto the stop that follows this one"
                onPointerDown={(event) => startLink(event, spot)}
              />
            </div>
          );
        })}
        {dragSpot && drag && (
          <span
            className="lp-dev-drop"
            aria-hidden="true"
            style={{ left: `${drag.x}px`, top: `${drag.y}px` }}
          >
            {drag.x.toFixed(0)}, {drag.y.toFixed(0)}
          </span>
        )}
      </div>

      <DevPortal>
      {!panelOpen && (
        <button
          type="button"
          className="lp-dev-reopen"
          onClick={() => setPanelOpen(true)}
          aria-label="Show the city editor panel"
          data-testid="lp-dev-reopen"
        >
          <Wrench aria-hidden="true" />
          Editor
        </button>
      )}
      <aside
        className="lp-dev-panel"
        data-open={panelOpen ? 'true' : 'false'}
        data-testid="lp-dev-panel"
        aria-label="Developer mode"
        data-updated={layout.updatedAt}
        data-nodes={Object.keys(layout.nodes).length}
        data-links={layout.links.length}
        data-curve={layout.curve}
        data-art={Object.keys(layout.art).length}
      >
        <header className="lp-dev-panel-head">
          <div>
            <p className="lp-dev-eyebrow">Developer mode</p>
            <h2 className="lp-dev-title">City editor</h2>
          </div>
          <div className="lp-dev-head-actions">
            <button
              type="button"
              className="lp-dev-close"
              onClick={() => setPanelOpen(false)}
              aria-label="Hide the editor panel to reach the map beneath it"
              title="Hide the panel"
              data-testid="lp-dev-collapse"
            >
              <ChevronRight aria-hidden="true" />
            </button>
            <button
              type="button"
              className="lp-dev-close"
              onClick={onExit}
              aria-label="Leave developer mode"
              data-testid="lp-dev-exit"
            >
              <X aria-hidden="true" />
            </button>
          </div>
        </header>

        <p className="lp-dev-help">
          Drag a chip to place a stop. Drag its dot onto another chip to say what follows it — the
          dashed path is redrawn through those links. Links that would close a loop are refused.
          Hide the panel with the chevron to reach the map under it; the district bar steps aside
          while editing, so leave the editor to change part.
        </p>

        <div className="lp-dev-row">
          <button
            type="button"
            className="lp-dev-tool"
            data-on={linkTool ? 'true' : 'false'}
            aria-pressed={linkTool}
            onClick={() => {
              setLinkTool((on) => !on);
              setSource(null);
              setNotice(null);
            }}
            data-testid="lp-dev-link-tool"
          >
            <Link2 aria-hidden="true" />
            {linkTool ? 'Connecting — pick two stops' : 'Connect two stops'}
          </button>
        </div>

        {notice && <p className="lp-dev-notice">{notice}</p>}
        {note && <p className="lp-dev-error">{note}</p>}
        {artNote && <p className="lp-dev-error">{artNote}</p>}

        <section className="lp-dev-section">
          <div className="lp-dev-section-head">
            <span>Path curvature</span>
            <strong>{Math.round(curveDraft * 100)}%</strong>
          </div>
          <input
            type="range"
            min={0}
            max={2}
            step={0.05}
            value={curveDraft}
            aria-label="Path curvature"
            data-testid="lp-dev-curve"
            onChange={(event) => setCurveDraft(Number(event.target.value))}
            onPointerUp={(event) => commitCurve(Number(event.currentTarget.value))}
            onKeyUp={(event) => commitCurve(Number(event.currentTarget.value))}
            onBlur={(event) => commitCurve(Number(event.currentTarget.value))}
          />
          <p className="lp-dev-hint">
            0% joins the stops with straight chords; 100% is the generated road; 200% sweeps.
          </p>
        </section>

        {selected?.kind === 'node' && byId.get(selected.id) && (
          <section className="lp-dev-section">
            <div className="lp-dev-section-head">
              <span>Selected stop</span>
              <button
                type="button"
                className="lp-dev-mini"
                onClick={() => onChange(resetNode(layout, selected.id))}
                data-testid="lp-dev-reset-stop"
              >
                <RotateCcw aria-hidden="true" />
                Reset place
              </button>
            </div>
            <p className="lp-dev-strong">
              #{byId.get(selected.id)!.index} · {byId.get(selected.id)!.title}
            </p>
            <p className="lp-dev-hint">
              {Math.round(byId.get(selected.id)!.x)} px across, {Math.round(byId.get(selected.id)!.y)} px
              down. Dragging commits on release.
            </p>
          </section>
        )}

        {selectedLink && (
          <section className="lp-dev-section">
            <div className="lp-dev-section-head">
              <span>Selected link</span>
              <button
                type="button"
                className="lp-dev-mini lp-dev-danger"
                onClick={() => {
                  onChange(disconnectNodes(layout, selectedLink.from, selectedLink.to));
                  setSelected(null);
                }}
                data-testid="lp-dev-unlink"
              >
                <Trash2 aria-hidden="true" />
                Remove
              </button>
            </div>
            <p className="lp-dev-strong">
              #{byId.get(selectedLink.from)?.index} → #{byId.get(selectedLink.to)?.index}
            </p>
            <div className="lp-dev-section-head">
              <span>This link&apos;s bend</span>
              <strong>{Math.round(bowDraft * 100)}%</strong>
            </div>
            <input
              type="range"
              min={-1}
              max={1}
              step={0.05}
              value={bowDraft}
              aria-label="Link bend"
              data-testid="lp-dev-bow"
              onChange={(event) => setBowDraft(Number(event.target.value))}
              onPointerUp={(event) => commitBow(Number(event.currentTarget.value))}
              onKeyUp={(event) => commitBow(Number(event.currentTarget.value))}
              onBlur={(event) => commitBow(Number(event.currentTarget.value))}
            />
          </section>
        )}

        <section className="lp-dev-section">
          <div className="lp-dev-section-head">
            <span>Track background</span>
            <strong>{trackArt ? 'custom' : 'shipped art'}</strong>
          </div>
          <label className="lp-dev-field">
            <span>Track</span>
            <select
              value={artRegion}
              onChange={(event) => setArtRegion(event.target.value as PathRegionId)}
              aria-label="Track to paint"
              data-testid="lp-dev-track"
            >
              {trackRegions.map((region) => (
                <option key={region} value={region}>
                  {REGION_LABELS[region]}
                </option>
              ))}
            </select>
          </label>
          <div className="lp-dev-art">
            {trackArt ? (
              <img src={trackArt.src} alt={`${REGION_LABELS[artRegion]} background`} />
            ) : (
              <span className="lp-dev-art-empty">
                <ImageIcon aria-hidden="true" />
                No picture for {REGION_LABELS[artRegion]}
              </span>
            )}
          </div>
          <div className="lp-dev-row">
            <button
              type="button"
              className="lp-dev-tool"
              onClick={() => fileRef.current?.click()}
              data-testid="lp-dev-upload"
            >
              <Upload aria-hidden="true" />
              Upload image
            </button>
            {trackArt && (
              <button
                type="button"
                className="lp-dev-tool lp-dev-danger"
                onClick={() => onChange(clearTrackArt(layout, artRegion))}
              >
                <Trash2 aria-hidden="true" />
                Remove
              </button>
            )}
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            hidden
            data-testid="lp-dev-file"
            onChange={(event) => {
              void upload(event.target.files?.[0]);
              event.target.value = '';
            }}
          />
          <p className="lp-dev-hint">
            A wide top-down street reads best. The picture is shrunk to 1600 px and kept in this
            browser with the layout.
          </p>
          {trackArt && (
            <>
              <div className="lp-dev-section-head">
                <span>Street centre</span>
                <strong>{Math.round(streetDraft * 100)}%</strong>
              </div>
              <input
                type="range"
                min={0.2}
                max={0.8}
                step={0.01}
                value={streetDraft}
                aria-label="Street centre of the picture"
                data-testid="lp-dev-street"
                onChange={(event) => setStreetDraft(Number(event.target.value))}
                onPointerUp={(event) => commitStreet(Number(event.currentTarget.value))}
                onKeyUp={(event) => commitStreet(Number(event.currentTarget.value))}
                onBlur={(event) => commitStreet(Number(event.currentTarget.value))}
              />
              <p className="lp-dev-hint">
                Where the picture&apos;s own street runs down its height: the learning path is laid
                on that line.
              </p>
            </>
          )}
        </section>

        <section className="lp-dev-section">
          <div className="lp-dev-section-head">
            <span>Document</span>
            <strong>{describeLayout(layout)}</strong>
          </div>
          <div className="lp-dev-row">
            <button type="button" className="lp-dev-tool" onClick={exportLayout} data-testid="lp-dev-export">
              <Download aria-hidden="true" />
              Export
            </button>
            <button
              type="button"
              className="lp-dev-tool"
              onClick={() => importRef.current?.click()}
              data-testid="lp-dev-import"
            >
              <Upload aria-hidden="true" />
              Import
            </button>
            <button
              type="button"
              className="lp-dev-tool lp-dev-danger"
              data-confirm={confirmReset ? 'true' : 'false'}
              onClick={() => {
                if (!confirmReset) {
                  setConfirmReset(true);
                  setNotice(
                    shipped
                      ? 'Press Reset all again to erase this browser’s edits and return to the shipped design.'
                      : 'Press Reset all again to erase this browser’s edits and return to the generated city.'
                  );
                  return;
                }
                setConfirmReset(false);
                const problem = onChange(emptyLayout());
                if (problem) {
                  setNotice(null);
                  return;
                }
                setSelected(null);
                setSource(null);
                setNotice(shipped ? 'Back to the shipped design.' : 'Back to the generated city.');
              }}
              data-testid="lp-dev-reset-all"
            >
              <RotateCcw aria-hidden="true" />
              {confirmReset ? 'Press again' : 'Reset all'}
            </button>
          </div>
          <input
            ref={importRef}
            type="file"
            accept="application/json,.json"
            hidden
            data-testid="lp-dev-import-file"
            onChange={(event) => {
              void importLayout(event.target.files?.[0]);
              event.target.value = '';
            }}
          />
          <p className="lp-dev-hint">
            {local && shipped
              ? 'Your edits in this browser override the shipped design.'
              : local
                ? 'Saved in this browser; no design is shipped yet.'
                : shipped
                  ? 'Showing the design shipped with the app.'
                  : 'No design is shipped yet.'}{' '}
            Export downloads <code>layout.json</code>; replace
            <code>app/public/learning-path/layout.json</code> with it to publish to every visitor.
          </p>
        </section>
      </aside>
      </DevPortal>
    </>
  );
};
