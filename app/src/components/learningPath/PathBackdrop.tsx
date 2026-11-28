import React from 'react';

/**
 * The sky behind the galaxy (`components/learningPath/PathBackdrop.tsx`).
 *
 * The painted city plates are gone. A lesson is a star and a district is a constellation, so the
 * ground of the page is space: a deep violet field, three clouds of gas and two parallax fields of
 * stars. All of it is CSS — three spans, no raster, no network — and it sits under the canvas so the
 * map still reads as a galaxy if WebGL never starts.
 *
 * The layer is decoration and nothing else: `aria-hidden`, no pointer events, no lesson.
 */

export const PathBackdrop: React.FC = () => (
  <div className="lp-backdrop lp-space" aria-hidden="true">
    <span className="lp-space-nebula" />
    <span className="lp-space-stars lp-space-stars-far" />
    <span className="lp-space-stars" />
  </div>
);
