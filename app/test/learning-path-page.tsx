/**
 * Browser harness for the Learning Path editor (`scripts/e2e_shipped_layout.mjs`).
 *
 * The editor is admin-only, and the integration suite must not need a staging account to press its
 * Reset or Export buttons. This page mounts the real `LearningPathPage` with the real `admin` prop
 * and seeds developer mode from storage, so the suite drives the actual editor against the actual
 * page. It is served by the Vite dev server only; the production build's input is `app/index.html`,
 * so this file is not part of the shipped bundle.
 */
import { createRoot } from 'react-dom/client';
import { LearningPathPage } from '../src/components/learningPath/LearningPathPage.tsx';
import '../src/index.css';

const root = document.getElementById('root');
if (!root) throw new Error('the harness has no root');

// The recovery card is offered to anyone holding a dormant document; `?admin=0` lets the browser
// suite prove that path without the editor role.
const admin = new URLSearchParams(window.location.search).get('admin') !== '0';

createRoot(root).render(
  <LearningPathPage
    verified={{}}
    onStartLesson={() => {}}
    onOpenRunner={() => {}}
    admin={admin}
  />
);
