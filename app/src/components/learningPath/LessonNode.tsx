import React from 'react';
import {
  Activity,
  Boxes,
  Calculator,
  Check,
  CircuitBoard,
  Cog,
  Compass,
  Database,
  Factory,
  FileText,
  Flag,
  GitBranch,
  Library,
  Radio,
  Zap,
} from 'lucide-react';
import type { LandmarkKey } from '../../learningPath.ts';

/** The lesson's landmark decides its glyph: a vault looks like storage, a rig like a sensor. */
const SYMBOL: Record<LandmarkKey, React.ComponentType<{ className?: string; strokeWidth?: number }>> = {
  'storage-tower': Database,
  'operator-tower': Calculator,
  'blueprint-tower': FileText,
  'branch-arch': GitBranch,
  'library-ring': Library,
  'robot-factory': Factory,
  'data-vault': Boxes,
  'circuit-yard': CircuitBoard,
  'power-station': Zap,
  'sensor-rig': Radio,
  'assembly-gantry': Cog,
  'autonomy-dome': Compass,
  'capstone-spire': Compass,
  'model-arch': Compass,
  'control-observatory': Activity,
  'region-tower': Boxes,
};
import { stateLabel, type PathNode } from '../../learningPath.ts';
import type { DistrictTheme } from './CityScenery.tsx';

/**
 * One lesson marker (`app/src/components/learningPath/LessonNode.tsx`).
 *
 * The reference marks a stop with a symbol on the road, not with a model: a green check for a
 * verified lesson, a gold flag for the one you are on, a cyan ring for the next, a padlock for the
 * rest. That is the whole vocabulary, and it reads at a glance from any scroll position, which a
 * 44 px building never did.
 *
 * The button is still the positioned element and still owns the test id, the accessible label and
 * the state attributes, so routing, keyboard order and the page's node map do not change.
 */

export interface LessonNodeProps {
  node: PathNode;
  total: number;
  theme: DistrictTheme;
  x: number;
  y: number;
  selected: boolean;
  /** Pixels to slide the label so it stays inside the frame; the marker itself never moves. */
  labelShift: number;
  /** Phone only: the name plate sits beside the plaque, alternating sides down the trail. */
  labelSide?: 'left' | 'right';
  /** Another stop is open: this one keeps its planet but drops its name plate. */
  hideLabel: boolean;
  onSelect: (node: PathNode) => void;
  registerButton: (lessonId: string, element: HTMLButtonElement | null) => void;
}

export const LessonNode: React.FC<LessonNodeProps> = ({
  node,
  total,
  theme,
  x,
  y,
  selected,
  labelShift,
  labelSide,
  hideLabel,
  onSelect,
  registerButton,
}) => (
  <button
    type="button"
    ref={(element) => registerButton(node.lesson.id, element)}
    className="lp-node"
    data-state={node.state}
    data-district={node.district}
    data-theme={theme}
    data-testid={`lp-lesson-${node.lesson.id}`}
    aria-label={`Lesson ${node.index} of ${total}: ${node.lesson.title}. ${node.districtLabel}. ${stateLabel(node.state)}`}
    data-selected={selected ? 'true' : 'false'}
    data-side={labelSide}
    data-label={
      hideLabel || selected ? 'none' : node.state === 'current' ? 'full' : 'compact'
    }
    style={
      {
        left: `${x}px`,
        top: `${y}px`,
        // The label is centred on the marker; near an edge the page slides it back inside the
        // frame, so a stop at the boundary still names itself. Only the label moves.
        '--lp-shift': `${labelShift}px`,
      } as React.CSSProperties
    }
    onClick={() => onSelect(node)}
  >
    <span className="lp-marker" data-state={node.state} aria-hidden="true">
      {node.state === 'completed' && <Check className="lp-marker-icon" strokeWidth={3.6} />}
      {node.state === 'current' && <Flag className="lp-marker-icon" strokeWidth={3} />}
      {node.state === 'available' && (
        <>
          <span className="lp-marker-ring" aria-hidden="true" />
          {(() => {
            const Glyph = SYMBOL[node.landmark] ?? Compass;
            return <Glyph className="lp-marker-symbol" strokeWidth={2.2} />;
          })()}
        </>
      )}
    </span>
    <span className="lp-label">
      <span className="lp-number">{node.index}</span>
      <span className="lp-name">{node.lesson.title}</span>
    </span>
  </button>
);
