import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { Header } from './components/Header';
import { StudyTips } from './components/StudyTips';
import { PHONE_VIEWPORT_QUERY } from './phoneViewport';
import { GuidedTourBar, TourStepInfo } from './components/GuidedTourBar';
import { CheatSheetModal } from './components/CheatSheetModal';
// The palette is opened on demand — `⌘K`, the header's Search button — so it is its own chunk,
// fetched on idle after the first paint rather than paid for by every learner who never presses it
// (`docs/VERIFICATION.md`, "UI primitives").
const CommandPalette = React.lazy(() => import('./components/CommandPalette'));
import { Toaster } from 'sonner';
import { dismissCard, showCard } from './toastPolicy';
import { ShortcutsModal } from './components/ShortcutsModal';
import { lessonSearchItems } from './lessonSearch';
import { termSearchItems } from './termSearch';
const ReviewModePanel = React.lazy(() =>
  import('./components/ReviewModePanel').then((module) => ({ default: module.ReviewModePanel }))
);
// The guide is a destination, not part of the shell: its fourteen drawn panels arrive only when a
// learner opens it from General settings.
const LearnerGuideLazy = React.lazy(() =>
  import('./components/LearnerGuide').then((module) => ({ default: module.LearnerGuide }))
);
// The guide's second mode is its own surface: a spotlit tooltip that walks the real workbench.
const FeatureWalkthroughLazy = React.lazy(() =>
  import('./components/FeatureWalkthrough').then((module) => ({
    default: module.FeatureWalkthrough,
  }))
);
import { loadProseIndex, proseSearchItems, type ProsePage } from './proseSearch';
import { SimulatorTierBanner } from './components/SimulatorTierBanner';
import { PhoneTabPicker } from './components/PhoneTabPicker';
import { StartHereCard } from './components/StartHereCard';
import { StoryCard } from './components/game/StoryCard';
import { markStorySeen, readStorySeen } from './story';
import { readTimer, writeTimer, STUDY_CLOCK_EVENT } from './studyTimer';
// The toast ships with the reward engine, not with the first screen: it can only appear after a
// verification, and by then its chunk is already fetched beside the rules that decided it.
const AwardToast = React.lazy(() =>
  import('./components/game/AwardToast').then((module) => ({ default: module.AwardToast }))
);
// Every Bridge Notes visual on one page, for review (`?gallery=bridges`). Fetched only when the
// query asks for it, so a learner's first paint never pays for a page they did not ask to see.
const BridgeGallery = React.lazy(() => import('./components/BridgeGallery'));
// The reward engine is fetched when a verification earns something, not on every visit: the rules,
// the ladder and the mission model are ~4 kB gzipped that a learner who never verifies never needs.
// `import type` is erased, so the type does not pull the module back into the entry chunk.
import type { Award } from './gamification/rewards';
import { readPredictions } from './predictGate';
import { STORAGE_KEY_START_HERE_DISMISSED } from './startHere';
import { readRailCollapsed, writeRailCollapsed } from './railCollapse';
import { LazyPending } from './components/LazyPending';
import { SPINE_STEP_COUNT, stepForMilestone } from './spine';
import { passChangesContent } from './courseLevels';
// One entry per tab — its id, labels, icon, chunk and render — lives in `tabRegistry.tsx`. The shell
// asks it for the active tab; a new tab is one entry there, not six edits here.
import { HOME_LABS, WORKBENCH_TABS, prefetchTab, renderTab, type WorkbenchTabContext } from './tabRegistry';
// Kept exported for the suites that read the registry through this module.
// A capture is a browser-only idea: the server render has a `window` shim with no `location`, and
// reading through it took the whole app down in the SSR smoke.
const CAPTURE_MODE =
  typeof window !== 'undefined' && window.location
    ? new URLSearchParams(window.location.search).has('capture')
    : false;

export { WORKBENCH_TABS };

// Every other tab is its own chunk (`React.lazy` + the import below), fetched when the learner opens
// it. Ten tabs' code — the simulators, the placement quiz, the roadmap's matrix, the link history —
// used to be in the one bundle every visit downloaded, whether or not the tab was ever opened
// (`npm run check:weight` measures the result: `entry_gzip` in docs/weight-budget.json).
//
// `React.lazy` needs a default export per module, and these are named, so each import is reshaped.
// The Suspense fallback is deliberately the tab's own frame rather than a spinner: a tab switch
// keeps the rail, the header and the scroll position, and the panel fills in behind it.
//
// The same importer function is what `prefetchTab` calls, so the rail can fetch a chunk on intent
// (pointer-enter, focus) and the module registry is asked exactly once: Vite resolves both calls to
// the same dynamic import, and the browser's module cache serves the second.
import { PresetRequest, tabForPreset } from './demoPresets';
import type { SignUpOutcome } from './components/AccountPanel';
import {
  accountsConfigured,
  currentSession,
  isRecoveryLink,
  loadMyRole,
  onSessionChange,
  sendMagicLink,
  sendPasswordReset,
  sessionProviders,
  signInWithGoogle,
  signInWithPassword,
  signOutNow,
  signUpWithPassword,
  updatePassword,
} from './accounts';
import { deleteAccount, exportAccountData } from './accountActions';
import { authCallbackProblem, emailProblem, isAdminRole, passwordProblem } from './accountRules';
import { loadProgress, saveProgress } from './cloudProgress';
import { parseReturnTarget } from './returnTo';
import { defaultPublicSettings, flagOn, type PublicSettings } from './siteSettingsModel';
import { loadPublicSettings } from './siteSettings';
import {
  mergeAndApplyWorkspace,
  previewWorkspace,
  resetWorkspace,
  setWorkspaceSyncEnabled,
  workspaceSyncEnabled,
  type WorkspaceSyncReport,
} from './workspaceSync';
import type { DashboardEvent, DashboardStudy } from './dashboardData';
import { readDrafts } from './lessonDraft';
import { dueCards, syncCards } from './studyCards';
import { mergeProgress, PROGRESS_SCHEMA, type ProgressSnapshot } from './progressMerge';
import {
  STORAGE_KEY_COMPLETED,
  STORAGE_KEY_MILESTONES,
  STORAGE_KEY_PROGRESS_UPDATED,
  STORAGE_KEY_VERIFIED,
  readFlagMap,
} from './progressKeys';
import { STORE_RESTORED_EVENT } from './backupBundle';
import { RESET_EVENT, readResetAt, type ResetReport } from './resetEvent';
import { FOCUS_EVENT, focusLabel, readFocus, setFocus } from './focusMode';
import { MICRO_SETTINGS_EVENT, readMicroEnabled } from './micro/settings';
import { SoundControlLazy } from './components/SoundControlLazy';
import { SoundClicks } from './components/SoundClicks';
import { attemptsByLesson, downloadLearningLog, readLearningLog, replaceLearningLog } from './learningLog';
import type { Session } from '@supabase/supabase-js';
import { TabId } from './types';
import { WALKTHROUGH_TAB_COUNTS } from './walkthroughTabs';
import { PYTHON_LESSONS } from './data/pythonLessonsData';
import { useTheme } from './useTheme';
import { actionForEvent } from './keymap';
import { playShortcut } from './audio/shortcutSound';
import { useKeymap } from './useKeymap';
import { ThemeTokens } from './components/ThemeTokens';
import { themeViewFromLocation, themeViewSearch } from './themeRoute';
import { PYTHON_TAB_NAME, labsSwitchLabel } from './tabNames';
import { APP_BUILD, APP_VERSION } from './appVersion';
import { isKnownLesson, lessonIdFromLocation } from './lessonRoute';
import { OPEN_LEARNER_GUIDE_EVENT, readGuideReopen } from './learnerGuideDoor';
import { readSharedAttempt, type SharedAttempt } from './shareLink';
import { readTrySnippet } from './tryLink';
import { readLastLessonId, lessonOffer } from './lastLesson';
import {
  hasLocalProgress,
  landingPage,
  noteVisit,
  readLastVisit,
  type HomePage,
} from './homeLanding';
import { rememberPath } from './learningPathScroll';
import { readReadingPosition } from './readingPosition';
import { editedLines, readDraft } from './lessonDraft';
import { draftProgress } from './lessonCoach';
import { lessonIdOf, type PaletteItem, type PaletteMode } from './palette';
import { paletteCatalog } from './paletteCatalog';
import {
  ActiveTierPass,
  hasTierGuide,
  LEVEL_0_STEPS,
  TIER_1_LINEAR_PASS,
  TIER_2_LINEAR_PASS,
  TIER_3_LINEAR_PASS,
} from './curriculumData';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  FlaskConical,
  GraduationCap,
  Maximize2,
  Minimize2,
  X,
} from 'lucide-react';

/**
 * The three whole-screen views. The account panel, the learner dashboard and the admin area are
 * split into their own chunks: a visitor who never signs in should not download them, and the weight
 * budget is a promise to the first lesson, not to a settings page.
 */
const AccountPanel = React.lazy(() =>
  import('./components/AccountPanel').then((module) => ({ default: module.AccountPanel }))
);const HomeDashboard = React.lazy(() =>
  import('./components/home/HomeDashboard').then((module) => ({ default: module.HomeDashboard }))
);

const AdminDashboard = React.lazy(() =>
  import('./components/AdminDashboard').then((module) => ({ default: module.AdminDashboard }))
);

/**
 * The introduction, behind the wordmark. Its own chunk: a learner who never clicks the lockup does
 * not download a page whose figures and route list are already emitted for the lessons and Home.
 */
const IntroPage = React.lazy(() =>
  import('./components/intro/IntroPage').then((module) => ({ default: module.IntroPage }))
);

/**
 * The Learning Path. A page, not a tab: the shell's sixteen tabs keep their snapshot and their
 * names, and a learner who never presses Lessons never downloads the city or its style sheet.
 */
const LearningPathPage = React.lazy(() =>
  import('./components/learningPath/LearningPathPage').then((module) => ({
    default: module.LearningPathPage,
  }))
);

/**
 * The whole-screen pages. Home replaced the old `dashboard` route; `?view=dashboard` is kept as an
 * alias so a bookmark, an account-mail link and `e2e_game.mjs` still land on the same page.
 */
type WholePage = HomePage;

/** A phone is a narrow screen or a short one with a thumb: a landscape phone is 844 px wide. */
function isPhoneViewport(): boolean {
  try {
    return typeof window !== 'undefined' && window.matchMedia(PHONE_VIEWPORT_QUERY).matches;
  } catch {
    return false;
  }
}

function pageFromLocation(): WholePage {
  if (typeof window === 'undefined' || !window.location) return 'workbench';
  const params = new URLSearchParams(window.location.search || '');
  return landingPage({
    view: params.get('view'),
    hasLesson: params.has('lesson'),
    lastVisit: readLastVisit(),
    hasProgress: hasLocalProgress(),
  });
}

/** The sentence shown after a workspace merge: what arrived, and what was kept twice. */
function workspaceReportLine(report: WorkspaceSyncReport): string {
  const parts: string[] = [];
  if (report.addedDrafts) parts.push(`${report.addedDrafts} draft(s)`);
  if (report.addedNotes) parts.push(`${report.addedNotes} note(s)`);
  if (report.addedHighlights) parts.push(`${report.addedHighlights} highlight(s)`);
  if (report.addedChecks) parts.push(`${report.addedChecks} checklist tick(s)`);
  const arrived = parts.length
    ? `${parts.join(', ')} came in from your account.`
    : 'This browser and your account were already in step.';
  const kept = report.conflicts
    ? ` ${report.conflicts} version(s) differed; both copies were kept.`
    : '';
  const stored = report.stored ? '' : ' This browser refused the write — the account still has the merged copy.';
  return `${arrived}${kept}${stored}`;
}

const TOUR_STEPS: TourStepInfo[] = [
  {
    tab: 'tab-arch',
    targetId: null,
    title: 'Tour 1 / 8 — The Ten-Step Roadmap (Steps 1–10, Depths 1–3)',
    desc: 'Steps 1 and 2 are Python and circuits; Steps 3–10 are one joint and then the 2-DOF arm, in order. Depth 2 and Depth 3 keep the same step numbers and raise what each step asks for. Click "Next Step →" to test the simulators.',
  },
  {
    tab: 'tab-bode',
    targetId: 'sl-fn',
    title: 'Tour 2 / 8 — Canceling Mechanical Vibration with a Notch Filter',
    desc: 'Notice the highlighted Notch Center slider. When detuned from the resonance frequency, the green curve has a large vibration peak. Drag the slider or click "Apply Demo Preset" to watch the filter surgically erase the vibration peak.',
  },
  {
    tab: 'tab-foc',
    targetId: 'btn-dec-toggle',
    title: 'Tour 3 / 8 — Brushless Motor Field-Oriented Control (FOC) & Decoupling',
    desc: 'At high RPM, spinning magnets induce cross-coupling voltages (±ω_e L i_q). Click the highlighted "Toggle Decoupling Feedforward" button to see how turning off feedforward decoupling causes a large rose-colored i_d current error spike.',
  },
  {
    tab: 'tab-pend',
    targetId: 'sl-xmax',
    title: 'Tour 4 / 8 — Pendulum Energy Swing-Up, Balancing & Safety Walls',
    desc: 'Watch the Furuta Pendulum pump energy until upright and catch itself. Drag the highlighted Safety Wall slider (x_max) inward or click "Apply Demo Preset" to inject a +3.2 rad/s kick—the safety filter brakes the cart before crossing the red walls.',
  },
  {
    tab: 'tab-models',
    targetId: 'sl-rq2',
    title: 'Tour 5 / 8 — 3D Robot Arm Kinematics & Sub-Microsecond Safety Cutoff (STO)',
    desc: 'Drag the highlighted Joint q_2 slider to articulate the 3-DOF Hopping Leg, or click "Apply Demo Preset" to inject a 42A Overcurrent Short and watch the dual-channel hardware STO trip the MOSFET gates to SAFE HIGH-Z in 0.65 μs.',
  },
  {
    tab: 'tab-cadpcb',
    targetId: 'sl-pcbl',
    title: 'Tour 6 / 8 — 3D Flexure Hinges & Motor Driver PCB Voltage Spikes',
    desc: 'Drag the highlighted Loop Inductance slider (L_loop) above 4.0 nH: notice how V_DS,peak turns red (>60V) because stray PCB trace inductance spikes during turn-off. Click "Apply Demo Preset" to snap back to our 6-layer 1.6 nH layout.',
  },
  {
    tab: 'tab-sysid',
    targetId: 'btn-sysmode-toggle',
    title: 'Tour 7 / 8 — Sine-Sweep & Multisine System Identification',
    desc: 'Notice how zero-phase cosines (φ_k = 0) create a giant impulse spike at t=0 (CF = 8.00) that clips the actuator. Click "Apply Demo Preset" to switch to Schroeder quadratic phasing—compressing Crest Factor to 1.71 and locking onto the true cyan plant curve.',
  },
  {
    tab: 'tab-eskf',
    targetId: 'btn-seqlock-toggle',
    title: 'Tour 8 / 8 — IMU Attitude Sensor Fusion & Torn-Read Protection',
    desc: 'When WaitFreeSeqLock is disabled, the 40 kHz motor ISR overwrites the telemetry struct mid-read—causing violent red torn-read spikes. Click "Apply Demo Preset" to enable atomic sequence locking (0 torn reads in 29.6 ns) while estimating gyro bias.',
  },
];

export const STORAGE_KEY_TIER = 'mechalab_active_tier_pass_v1';
export const STORAGE_KEY_VIEW_MODE = 'mechalab_view_mode_v1';
// The progress keys live in `progressKeys.ts` (the backup reads the same stores without importing
// React); re-exported here so the existing importers keep their names.
export { STORAGE_KEY_COMPLETED, STORAGE_KEY_MILESTONES, STORAGE_KEY_VERIFIED };

function readProgressUpdatedAt(): number {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_PROGRESS_UPDATED);
    return raw ? Number(raw) || 0 : 0;
  } catch {
    return 0;
  }
}

/** What this browser would upload: the same three maps the UI reads, plus the learning log. */
function localSnapshot(): ProgressSnapshot {
  return {
    schema: PROGRESS_SCHEMA,
    updatedAt: readProgressUpdatedAt(),
    verifiedLessons: readFlagMap(STORAGE_KEY_VERIFIED),
    completedLessons: readFlagMap(STORAGE_KEY_COMPLETED),
    completedMilestones: readFlagMap(STORAGE_KEY_MILESTONES),
    learningLog: readLearningLog(),
    // Carried so a merge on this machine can tell "erased" from "nothing to say" (`progressReset.ts`).
    resetAt: readResetAt(),
    // The sitting travels with the flags so a lesson started on one device is on the clock on the
    // next one. Read here, at upload time, rather than held in state: the timer writes itself to
    // storage on every press, and this snapshot must carry the clock as it is now.
    studyTimer: readTimer(),
  };
}

/**
 * What a snapshot says, with the timestamps that say *when* it said it taken out.
 *
 * Two devices that have converged hold snapshots that differ only in `updatedAt`; without this, every
 * pull would look like news and every pulse would write the row again. The learning log is compared by
 * its length and its last entry — entries are only ever appended or merged by time, so a change at the
 * end is the only change a second device can add.
 */
export function progressFingerprint(snapshot: ProgressSnapshot): string {
  const flags = (map: Record<string, unknown>): string =>
    Object.keys(map)
      .sort()
      .map((key) => `${key}:${String(map[key])}`)
      .join(',');
  const last = snapshot.learningLog[snapshot.learningLog.length - 1];
  const timer = snapshot.studyTimer;
  return [
    flags(snapshot.verifiedLessons),
    flags(snapshot.completedLessons),
    flags(snapshot.completedMilestones),
    String(snapshot.learningLog.length),
    last ? JSON.stringify(last) : '',
    timer
      ? `${timer.lesson}~${timer.bankedMs}~${timer.runningSince}~${timer.lastTick}~${timer.log.length}`
      : '',
  ].join('|');
}

export type WorkbenchViewMode = 'beginner' | 'advanced';

// The document itself lives in its own module so a unit suite can pin it without React; this stays
// exported because the smoke suite and the modal have always imported it from here.
export { buildPortfolioMarkdown } from './portfolio';
import { buildPortfolioMarkdown } from './portfolio';
import { readStudy } from './studyNotes';
import { readCardList } from './studyCards';
import { readSittings } from './sittingClock';
import { LAYOUT_CHANGE_EVENT, readLayout } from './workspaceLayout';
import { CompactChromeContext, type CompactChrome } from './compactChrome';

/**
 * The one footer, so the palette page and the workbench cannot drift apart. The token reference is
 * linked rather than hidden behind a typed URL: a page nobody can find is a page nobody checks.
 */
const SiteFooter: React.FC<{ onOpenIntro?: () => void }> = ({ onOpenIntro }) => (
  <footer
    data-chrome="footer"
    className="border-t border-line-soft bg-canvas px-4 py-3 text-center text-[11.5px] text-faint"
  >
    MechaLab <span data-testid="app-version">{APP_VERSION}</span> ·{' '}
    <span data-testid="app-build">build {APP_BUILD}</span> · Ten-Step Spiral Mechatronics
    Curriculum (Track P → Stage 0 → Depths 1–3) · Dual License: CC BY 4.0 (Docs) &amp; MIT (Code)
    ·{' '}
    {/* A real `href` with a click handler, the same shape as the wordmark: a modified click opens
        the introduction in its own tab, a plain one stays in this one. */}
    <a
      href="?view=intro"
      data-testid="link-intro-footer"
      onClick={(event) => {
        if (!onOpenIntro || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        onOpenIntro();
      }}
      className="underline decoration-dotted hover:text-muted"
    >
      What is this?
    </a>{' '}
    ·{' '}
    <a
      href={themeViewSearch()}
      data-testid="link-theme-tokens"
      className="underline decoration-dotted hover:text-muted"
    >
      Theme tokens
    </a>
  </footer>
);

export const App: React.FC = () => {
  // The theme is mounted here, once, and handed to both the header's toggle and the palette page:
  // two `useTheme` mounts would be two writers for one attribute, and the button could label a mode
  // the page is not in.
  const {
    theme,
    fallback: themeFallback,
    toggle: toggleThemeMode,
    toggleContrast: toggleContrastMode,
    togglePaper: togglePaperMode,
  } = useTheme();
  // `?view=theme` is a page of its own, read once on arrival. It is not a workbench tab: the rail
  // stays the twelve tabs a learner needs, and this is a reference for whoever is adding a colour.
  const [themeView] = useState<boolean>(() => themeViewFromLocation());

  // A newcomer arrives to run the first lesson, not to read the advanced roadmap: open the Python
  // runner by default. The roadmap tab is still one click away for anyone who wants the map.
  const [activeTab, setActiveTab] = useState<TabId>('tab-pyodide');
  // A runtime beta switch, not a build flag: hiding the tab leaves every micro event in place.
  const [microEnabled, setMicroEnabled] = useState<boolean>(() => readMicroEnabled());
  // A workflow card cites a part by id; this is the request that opens Project Mode on it. The
  // nonce makes a second press on the same badge a second ask, like the runner's lesson request.
  useEffect(() => {
    const sync = () => setMicroEnabled(readMicroEnabled());
    window.addEventListener(MICRO_SETTINGS_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(MICRO_SETTINGS_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  useEffect(() => {
    if (!microEnabled && activeTab === 'tab-micro') setActiveTab('tab-pyodide');
  }, [microEnabled, activeTab]);
  const [projectRequest, setProjectRequest] = useState<{ id: string; nonce: number } | null>(null);
  const [requirementRequest, setRequirementRequest] = useState<{ id: string; nonce: number } | null>(null);
  const [tourIndex, setTourIndex] = useState<number>(0);
  const [isCheatSheetOpen, setIsCheatSheetOpen] = useState<boolean>(false);
  // The new-learner guide is opened by a control inside General settings, which is inside the
  // header. The event keeps that door from having to thread a callback through Header; App owns
  // the tab change, so the guide's "take me there" buttons can navigate the workbench.
  const [isLearnerGuideOpen, setIsLearnerGuideOpen] = useState<boolean>(false);
  const [isFeatureWalkthroughOpen, setIsFeatureWalkthroughOpen] = useState<boolean>(false);
  // Beginner View hides the non-core tabs. A tour stop may still name one (the final Link Health
  // stop); the walkthrough lends that tab to the rail for the stop's lifetime, without navigating.
  const [walkthroughPeekTab, setWalkthroughPeekTab] = useState<TabId | null>(null);
  const peekWalkthroughTab = useCallback((tab: TabId | null) => {
    setWalkthroughPeekTab(tab);
  }, []);
  // The header's page tour scopes the same tooltip engine to the tab it was opened from; null is
  // the full walk that General settings opens.
  const [walkthroughScope, setWalkthroughScope] = useState<TabId | null>(null);
  const openPageWalkthrough = () => {
    // The header already hides the door on a tab with no stops. Guarding here too keeps a stale or
    // programmatic call from mounting an empty scope, which used to fall back to the full walk.
    if (!WALKTHROUGH_TAB_COUNTS[activeTab]) return;
    setWalkthroughScope(activeTab);
    setIsLearnerGuideOpen(false);
    setIsFeatureWalkthroughOpen(true);
  };
  useEffect(() => {
    const open = () => setIsLearnerGuideOpen(true);
    window.addEventListener(OPEN_LEARNER_GUIDE_EVENT, open);
    return () => window.removeEventListener(OPEN_LEARNER_GUIDE_EVENT, open);
  }, []);
  // Reopening on a visit is the guide's default, not an opt-in: a first-run walkthrough hidden in
  // General settings is one most learners never find. The preference is read once per boot, so
  // closing the guide is still closing it for this visit; the next boot honours the stored answer.
  useEffect(() => {
    if (readGuideReopen()) setIsLearnerGuideOpen(true);
  }, []);
  // `⌘K` is the keyboard's table of contents: one dialog over lessons, tabs and commands. `⌘P` and
  // `⌘⇧F` open the same dialog on a narrower question, so there is one search box to learn
  // (`app/src/palette.ts`).
  const [isPaletteOpen, setIsPaletteOpen] = useState<boolean>(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [paletteMode, setPaletteMode] = useState<PaletteMode>('all');
  // The header's Search button is a text search, not the command palette: a learner typing
  // "eight-bit range" wants the term and the lesson that explains it, which only search mode reads.
  const openSearchPalette = React.useCallback(() => {
    setPaletteMode('search');
    setIsPaletteOpen(true);
  }, []);
  // Refs because the key handler below is registered once: it closes over the first render, and
  // "is this door already open?" has to be answered by the value on screen now.
  const paletteOpenRef = useRef<boolean>(false);
  paletteOpenRef.current = isPaletteOpen;
  const paletteModeRef = useRef<PaletteMode>(paletteMode);
  paletteModeRef.current = paletteMode;
  // The app-wide keys as the sheet has them (`app/src/keymap.ts`). Read through a ref inside the
  // one window listener, so a rebind reaches the next keypress without re-installing it.
  const keymap = useKeymap();
  const keymapRef = useRef(keymap);
  keymapRef.current = keymap;
  // The course pages `⌘⇧F` also searches. They are a 200 kB file, fetched the first time that door
  // opens and never on a normal visit; `idle` is "not asked for yet", not "empty".
  const [prosePages, setProsePages] = useState<ProsePage[] | null>(null);
  const [proseStatus, setProseStatus] = useState<'idle' | 'loading' | 'ready' | 'unavailable'>('idle');
  const proseTried = useRef<boolean>(false);
  // `?` — the sheet that lists the keys, including `?` itself.
  const [isShortcutsOpen, setIsShortcutsOpen] = useState<boolean>(false);
  // Focus mode: the chrome off, the work left. Read once from the store and then owned here, because
  // the header's button, the pill and the `data-focus` attribute must be one state, not three.
  const [focus, setFocusOn] = useState<boolean>(() => readFocus());
  const focusRef = useRef<boolean>(focus);
  focusRef.current = focus;
  // Bumped by the palette's "Run the lesson" command; the runner watches it (see `runRequest`).
  const [runRequest, setRunRequest] = useState<number>(0);
  // And its "Format with Black" command, for the same reason: the runner owns the editor's text.
  const [formatRequest, setFormatRequest] = useState<number>(0);
  // Bumped by the palette and the `?` sheet for "Replay the first-lesson tour"; the runner watches it
  // (`tourRequest`), because the tour lives where its anchors are and this shell only asks.
  const [tourRequest, setTourRequest] = useState<number>(0);
  const requestTour = () => {
    setActiveTab('tab-pyodide');
    setIsCheatSheetOpen(false);
    setTourRequest((nonce) => nonce + 1);
  };
  // Bumped whenever a learner asks for a specific entry, so the runner can tell a new pick from a
  // render that happens to carry the same id.
  const [lessonRequest, setLessonRequest] = useState<{
    id: string;
    nonce: number;
    /** A line of the lesson's starter to put the caret on — what `⌘⇧F` names when it hits code. */
    line?: number;
    /** A term or prose row's words to land on in the lesson text. */
    focus?: string;
    /** The section a prose row's words belong to, when they came from a page hit. */
    focusAnchor?: string;
  } | null>(null);
  // The collapsed Start here line can be dismissed for good; the roadmap tab carries the control
  // that restores it, so nothing is lost without a way back.
  const [startHereDismissed, setStartHereDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(STORAGE_KEY_START_HERE_DISMISSED) === '1';
    } catch {
      return false;
    }
  });
  // At `xl` the rail is a 232 px activity bar on every lesson; a press folds it to its icons. A
  // preference like the layout, so it is remembered (`app/src/railCollapse.ts`).
  const [railCollapsed, setRailCollapsed] = useState<boolean>(() => readRailCollapsed());
  // Compact folds the page's own chrome as well as the lesson's: the mode bar keeps its short labels
  // and the rail is its icon column, so the lesson's dock is the first full row on the page.
  const [compactChrome, setCompactChrome] = useState<boolean>(() => readLayout() === 'compact');
  const railFolded = railCollapsed || compactChrome;
  const [isPortfolioModalOpen, setIsPortfolioModalOpen] = useState<boolean>(false);
  const [portfolioCopied, setPortfolioCopied] = useState<boolean>(false);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  // Each preset click is a new request with a higher nonce; a simulator applies it once (see demoPresets.ts).
  const [presetRequest, setPresetRequest] = useState<PresetRequest | null>(null);
  const presetNonce = useRef<number>(0);

  // Accounts are optional: with no Supabase build variables nothing below ever fires.
  const [isAccountOpen, setIsAccountOpen] = useState<boolean>(false);
  const [accountEmail, setAccountEmail] = useState<string | null>(null);
  const [accountUserId, setAccountUserId] = useState<string | null>(null);
  const [accountBusy, setAccountBusy] = useState<boolean>(false);
  const [accountError, setAccountError] = useState<string | null>(null);
  const [syncNote, setSyncNote] = useState<string>('');
  // True only after the account's copy has been merged in; a save before that would overwrite it.
  const syncReady = useRef<boolean>(false);
  /** What the account was last told, so a pulse with nothing new to say writes nothing (`progressFingerprint`). */
  const lastPushed = useRef<string>('');
  const [accountProviders, setAccountProviders] = useState<string[]>([]);
  const [accountRole, setAccountRole] = useState<string | null>(null);
  // A reset link lands on `?type=recovery`: the panel then opens on "set a new password".
  const [recovery, setRecovery] = useState<boolean>(() => isRecoveryLink());
  const [wholePage, setWholePage] = useState<WholePage>(() => pageFromLocation());
  // Bumped by Home's Review button. The deck lives in the runner's Study panel, which is the one
  // review surface; the request only scrolls it into view, so there is no second schedule to keep.
  const [reviewRequest, setReviewRequest] = useState<number>(0);
  // Workspace sync is opt-in per browser; its preview and last report are what the panel shows.
  const [workspaceSync, setWorkspaceSync] = useState<boolean>(() => workspaceSyncEnabled());
  const [workspacePreview, setWorkspacePreview] = useState<Awaited<
    ReturnType<typeof previewWorkspace>
  > | null>(null);
  const [workspaceReport, setWorkspaceReport] = useState<string | null>(null);
  const [workspaceConflicts, setWorkspaceConflicts] = useState<number>(0);
  // Public settings: one announcement line and one live flag. The defaults are "no banner, feature on".
  const [siteSettings, setSiteSettings] = useState<PublicSettings>(() => defaultPublicSettings());

  const [viewMode, setViewMode] = useState<WorkbenchViewMode>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_VIEW_MODE) as WorkbenchViewMode | null;
      if (saved === 'beginner' || saved === 'advanced') {
        return saved;
      }
    } catch {
      // ignore storage errors
    }
    return 'beginner';
  });

  const [activeTierPass, setActiveTierPass] = useState<ActiveTierPass>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_TIER) as ActiveTierPass | null;
      if (saved && ['level0', 'tier1', 'tier2', 'tier3'].includes(saved)) {
        return saved;
      }
    } catch {
      // ignore storage errors
    }
    return 'tier1';
  });

  const [completedMilestones, setCompletedMilestones] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_MILESTONES);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });

  // 3.0's game state: the award ledger (its own key, idempotent on write) and the one toast the
  // last verification earned. Both are local; a restore merges rather than replaces.
  const [awardsLedger, setAwardsLedger] = useState<Award[]>([]);
  const [gameAwards, setGameAwards] = useState<Award[]>([]);

  // The ledger's newest lines, said once. The card is still `AwardToast` — the certificate a learner
  // reads — but the toast around it is sonner's: the queue, the portal, the live region, the
  // six-second hold and its dismissal are the library's rules, not a `setTimeout` this file owns.
  // `unstyled` keeps the card's own skin, which is drawn from the workbench tokens below.
  useEffect(() => {
    if (gameAwards.length === 0) return;
    const id = showCard('award', (toastId) => (
        <React.Suspense fallback={<LazyPending what="award-toast" />}>
          <AwardToast
            awards={gameAwards}
            onClose={() => {
              dismissCard(toastId);
              setGameAwards([]);
            }}
          />
        </React.Suspense>
      ));
    return () => {
      dismissCard(id);
    };
  }, [gameAwards]);

  // The palette's chunk is fetched once the first screen is idle: `⌘K` still opens it on a cold
  // cache (the dialog's Suspense fallback is nothing), and a learner who never asks pays for none
  // of it.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const load = () => {
      void import('./components/CommandPalette');
    };
    const idle =
      typeof window.requestIdleCallback === 'function'
        ? window.requestIdleCallback(load, { timeout: 2500 })
        : window.setTimeout(load, 1200);
    return () => {
      if (typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(idle);
      window.clearTimeout(idle);
    };
  }, []);
  const [storySeen, setStorySeen] = useState<boolean>(() => readStorySeen());
  const [verifiedLessons, setVerifiedLessons] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_VERIFIED);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });

  const [completedLessons, setCompletedLessons] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_COMPLETED);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });

  // A zip restore writes the stores; this component's copies of them did not change. Re-read on the
  // event rather than reloading the page, so the learner keeps their tab and unsaved editor text.
  const [storeNonce, setStoreNonce] = useState(0);

  // The award ledger, read after the engine's chunk arrives (and again after a restore): the
  // dashboard's achievement wall and Scrap shelf read it, and nothing on the first screen needs it.
  useEffect(() => {
    let alive = true;
    void import('./gamification/awardStore').then((store) => {
      if (alive) setAwardsLedger(store.readAwards());
    });
    return () => {
      alive = false;
    };
  }, [storeNonce]);

  useEffect(() => {
    const onRestored = () => {
      setVerifiedLessons(readFlagMap(STORAGE_KEY_VERIFIED));
      setCompletedLessons(readFlagMap(STORAGE_KEY_COMPLETED));
      setCompletedMilestones(readFlagMap(STORAGE_KEY_MILESTONES));
      setStoreNonce((nonce) => nonce + 1);
    };
    window.addEventListener(STORE_RESTORED_EVENT, onRestored);
    return () => window.removeEventListener(STORE_RESTORED_EVENT, onRestored);
  }, []);

  // A reset writes the stores directly, and a restore's listener is the wrong shape for it: the erased
  // part may also live on the account, and the row has to be rewritten now rather than at the 1.2 s
  // debounce below — a tab closed inside that window would leave the old flags on the server, and the
  // next sign-in would merge them back into the browser that just erased them.
  useEffect(() => {
    const onReset = (event: Event) => {
      const detail = (event as CustomEvent<ResetReport>).detail;
      setVerifiedLessons(readFlagMap(STORAGE_KEY_VERIFIED));
      setCompletedLessons(readFlagMap(STORAGE_KEY_COMPLETED));
      setCompletedMilestones(readFlagMap(STORAGE_KEY_MILESTONES));
      setStoreNonce((nonce) => nonce + 1);
      if (!accountsConfigured || !accountUserId) return;
      if (detail?.progress) {
        saveProgress(accountUserId, localSnapshot())
          .then(() => setSyncNote('Reset saved to your account.'))
          .catch((error) =>
            setSyncNote(error instanceof Error ? `Sync failed: ${error.message}` : 'Sync failed.')
          );
      }
      // Drafts, notes and ticks sync only when this browser opted in, and that row merges rather than
      // replaces — so erasing the account's copy is a write, not a merge.
      if (detail?.workspace && workspaceSyncEnabled()) {
        // Name what was erased: resetting drafts must not take the account's notes or its ticks.
        resetWorkspace(accountUserId, {
          drafts: detail.areas.includes('drafts'),
          study: detail.areas.includes('notes'),
          checks: detail.areas.includes('checks'),
        }).catch((error) =>
          setSyncNote(
            error instanceof Error ? `Workspace reset failed: ${error.message}` : 'Workspace reset failed.'
          )
        );
      }
    };
    window.addEventListener(RESET_EVENT, onReset);
    return () => window.removeEventListener(RESET_EVENT, onReset);
  }, [accountUserId]);

  // The account service is public: an announcement banner is not worth a sign-in.
  useEffect(() => {
    let live = true;
    loadPublicSettings()
      .then((settings) => {
        if (live) setSiteSettings(settings);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  // Where a sign-in round trip asked to come back to, and what an OAuth refusal said.
  useEffect(() => {
    if (typeof window === 'undefined' || !window.location) return;
    const search = window.location.search || '';
    const target = parseReturnTarget(search, isKnownLesson);
    if (target?.view) setWholePage(target.view === 'dashboard' ? 'home' : target.view);
    if (target?.lessonId) {
      setActiveTab('tab-pyodide');
      setLessonRequest({ id: target.lessonId, nonce: Date.now() });
    }
    // Google and Supabase report a refused sign-in in the query string. Show the sentence once, then
    // take it out of the address so a reload does not resurrect it.
    const params = new URLSearchParams(search);
    const callback = authCallbackProblem(
      params.get('error') ?? params.get('error_code'),
      params.get('error_description')
    );
    if (callback) {
      setAccountError(callback);
      setIsAccountOpen(true);
    }
    if (search.includes('return=') || callback) {
      const url = new URL(window.location.href);
      for (const key of ['return', 'error', 'error_description', 'error_code']) {
        url.searchParams.delete(key);
      }
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_VIEW_MODE, viewMode);
    } catch {
      // ignore
    }
  }, [viewMode]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_TIER, activeTierPass);
    } catch {
      // ignore
    }
  }, [activeTierPass]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_START_HERE_DISMISSED, startHereDismissed ? '1' : '0');
    } catch {
      // ignore
    }
  }, [startHereDismissed]);

  useEffect(() => {
    writeRailCollapsed(railCollapsed);
  }, [railCollapsed]);

  useEffect(() => {
    const sync = () => setCompactChrome(readLayout() === 'compact');
    window.addEventListener(LAYOUT_CHANGE_EVENT, sync);
    return () => window.removeEventListener(LAYOUT_CHANGE_EVENT, sync);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_MILESTONES, JSON.stringify(completedMilestones));
    } catch {
      // ignore
    }
  }, [completedMilestones]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_VERIFIED, JSON.stringify(verifiedLessons));
    } catch {
      // ignore
    }
  }, [verifiedLessons]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_COMPLETED, JSON.stringify(completedLessons));
    } catch {
      // ignore
    }
  }, [completedLessons]);

  // The clock is not React state at the top of the app — it lives in storage and in its own rows — so
  // this is the one signal that it moved: a Start, a Pause, or the completion a passing run writes.
  // Counting them is what makes the debounced upload below run for a clock change as well as a flag.
  const [clockNonce, setClockNonce] = useState(0);
  useEffect(() => {
    const bump = () => setClockNonce((nonce) => nonce + 1);
    window.addEventListener(STUDY_CLOCK_EVENT, bump);
    return () => window.removeEventListener(STUDY_CLOCK_EVENT, bump);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_PROGRESS_UPDATED, String(Date.now()));
    } catch {
      // ignore storage errors
    }
  }, [completedMilestones, verifiedLessons, completedLessons, clockNonce]);

  useEffect(() => {
    if (!accountsConfigured) return;
    let cancelled = false;

    const applySession = async (session: Session | null, event = '') => {
      if (cancelled) return;
      // A reset link creates a session *and* says why it exists. Open the panel on the new-password
      // field instead of dropping the learner into the workbench with no way to set one.
      if (event === 'PASSWORD_RECOVERY') {
        setRecovery(true);
        setIsAccountOpen(true);
      }
      setAccountEmail(session?.user.email ?? null);
      setAccountUserId(session?.user.id ?? null);
      setAccountProviders(sessionProviders(session));
      setAccountRole(null);
      if (session) {
        // The role decides whether the admin entry is offered; the server checks it again on every
        // admin action, so a failure here is only a missing button, never an open door.
        loadMyRole(session.user.id)
          .then((role) => {
            if (!cancelled) setAccountRole(role);
          })
          .catch(() => undefined);
      }
      if (!session) {
        syncReady.current = false;
        setSyncNote('');
        return;
      }
      setSyncNote('Loading your saved progress…');
      const local = localSnapshot();
      try {
        const remote = await loadProgress(session.user.id);
        const merged = remote ? mergeProgress(local, remote) : local;
        setVerifiedLessons(merged.verifiedLessons);
        setCompletedLessons(merged.completedLessons);
        setCompletedMilestones(merged.completedMilestones);
        replaceLearningLog(merged.learningLog);
        // The clock the merge chose is now this browser's clock — the row and the reminder read the
        // same storage, so one write plus the event moves the digits on this screen too.
        if (merged.studyTimer) {
          writeTimer(merged.studyTimer);
          window.dispatchEvent(new Event(STUDY_CLOCK_EVENT));
        }
        syncReady.current = true;
        await saveProgress(session.user.id, { ...merged, updatedAt: Date.now() });
        lastPushed.current = progressFingerprint(merged);
        if (!cancelled) setSyncNote(remote ? 'Progress merged with your account.' : 'Progress saved to your account.');
        // Only when this browser opted in. A project without the workspace migration throws here;
        // that must not take progress sync down with it, so it has its own catch.
        if (workspaceSyncEnabled()) {
          try {
            const report = await mergeAndApplyWorkspace(session.user.id);
            if (!cancelled) {
              setWorkspaceConflicts(report.conflicts);
              setWorkspaceReport(workspaceReportLine(report));
            }
          } catch (workspaceError) {
            if (!cancelled) {
              setWorkspaceReport(
                workspaceError instanceof Error
                  ? `Draft sync unavailable: ${workspaceError.message}`
                  : 'Draft sync unavailable.'
              );
            }
          }
        }
      } catch (error) {
        // Signed in but the row is unreachable: keep the learner working locally and say so.
        syncReady.current = false;
        if (!cancelled) {
          setSyncNote(error instanceof Error ? `Cloud sync unavailable: ${error.message}` : 'Cloud sync unavailable.');
        }
      }
    };

    currentSession().then(applySession).catch(() => undefined);
    let unsubscribe: (() => void) | null = null;
    onSessionChange(applySession).then((stop) => {
      // The effect may have been torn down while the SDK chunk was loading.
      if (cancelled) stop();
      else unsubscribe = stop;
    });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, []);

  useEffect(() => {
    if (!accountsConfigured || !accountUserId || !syncReady.current) return;
    const userId = accountUserId;
    const timer = window.setTimeout(() => {
      const snapshot = localSnapshot();
      const fingerprint = progressFingerprint(snapshot);
      // Nothing has been said since the last save: a pulse that fired between two real changes must not
      // rewrite the row, and a merge applied from the other device must not be echoed straight back.
      if (fingerprint === lastPushed.current) return;
      setSyncNote('Saving…');
      saveProgress(userId, snapshot)
        .then(() => {
          lastPushed.current = fingerprint;
          setSyncNote('Saved to your account.');
        })
        .catch((error) =>
          setSyncNote(error instanceof Error ? `Sync failed: ${error.message}` : 'Sync failed.')
        );
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [completedMilestones, verifiedLessons, completedLessons, accountUserId, clockNonce]);

  /**
   * The pull half of sync, on a pulse rather than only at sign-in.
   *
   * Signing in was the only moment this browser ever asked the account what it knew, so a clock started
   * on the laptop never appeared on the desktop that was already open — the two sat side by side at
   * different times until someone reloaded. Now a signed-in screen asks every 45 seconds, and again the
   * moment it comes back into view, is focused, or finds the network again, which is when the learner is
   * looking at it and a stale number would be the thing they notice.
   *
   * Two rules keep it quiet. It never writes back what it just read: the row it uploads has to differ
   * from the account's own copy, so converged devices trade no traffic at all. And it never overwrites a
   * clock this browser is already running: `mergeProgress` picks the later `lastTick`, and the write is
   * made only when the chosen clock is ahead of the one held here — a pull can start a stale clock, never
   * stop a moving one.
   */
  useEffect(() => {
    if (!accountsConfigured || !accountUserId) return;
    const userId = accountUserId;
    let cancelled = false;
    let inFlight = false;
    const pull = async () => {
      if (cancelled || inFlight || !syncReady.current) return;
      // A hidden tab has nobody to show a merged flag to; it also has no reason to spend a request.
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      inFlight = true;
      try {
        const remote = await loadProgress(userId);
        if (cancelled || !remote) return;
        const local = localSnapshot();
        const merged = mergeProgress(local, remote);
        if (progressFingerprint(merged) !== progressFingerprint(local)) {
          setVerifiedLessons(merged.verifiedLessons);
          setCompletedLessons(merged.completedLessons);
          setCompletedMilestones(merged.completedMilestones);
          replaceLearningLog(merged.learningLog);
          const chosen = merged.studyTimer;
          const held = readTimer();
          if (chosen && chosen.lastTick > held.lastTick) {
            writeTimer(chosen);
            window.dispatchEvent(new Event(STUDY_CLOCK_EVENT));
          }
          if (!cancelled) setSyncNote('Picked up changes from your other device.');
        }
        if (progressFingerprint(merged) !== progressFingerprint(remote)) {
          await saveProgress(userId, { ...merged, updatedAt: Math.max(Date.now(), merged.updatedAt + 1) });
          lastPushed.current = progressFingerprint(merged);
        }
      } catch {
        // Offline is not a failure to shout about: the work is in storage and the next pulse retries it.
      } finally {
        inFlight = false;
      }
    };
    const timer = window.setInterval(() => void pull(), 45_000);
    const wake = () => {
      if (document.visibilityState === 'visible') void pull();
    };
    window.addEventListener('focus', wake);
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', wake);
      window.removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [accountUserId]);

  /** The address bar as an internal destination: `?lesson=P.1`, `?view=dashboard`, or the root. */
  const intendedDestination = (): string =>
    typeof window === 'undefined' || !window.location ? '' : window.location.search || '';

  const handleSendMagicLink = async (address: string): Promise<string | null> => {
    const problem = emailProblem(address);
    if (problem) return problem;
    setAccountBusy(true);
    setAccountError(null);
    const failure = await sendMagicLink(address.trim(), intendedDestination());
    setAccountBusy(false);
    return failure;
  };

  const handleSignIn = async (address: string, password: string): Promise<string | null> => {
    const problem = emailProblem(address) ?? (password ? null : 'Enter your password.');
    if (problem) return problem;
    setAccountBusy(true);
    setAccountError(null);
    const failure = await signInWithPassword(address.trim(), password);
    setAccountBusy(false);
    return failure;
  };

  const handleCreateAccount = async (address: string, password: string): Promise<SignUpOutcome> => {
    const problem = emailProblem(address) ?? passwordProblem(password, address);
    if (problem) return { problem, needsVerification: false };
    setAccountBusy(true);
    setAccountError(null);
    const outcome = await signUpWithPassword(address.trim(), password, intendedDestination());
    setAccountBusy(false);
    return outcome;
  };

  const handlePasswordReset = async (address: string): Promise<string | null> => {
    const problem = emailProblem(address);
    if (problem) return problem;
    setAccountBusy(true);
    setAccountError(null);
    const failure = await sendPasswordReset(address.trim(), intendedDestination());
    setAccountBusy(false);
    return failure;
  };

  const handleSetPassword = async (password: string): Promise<string | null> => {
    const problem = passwordProblem(password, accountEmail ?? '');
    if (problem) return problem;
    setAccountBusy(true);
    const failure = await updatePassword(password);
    setAccountBusy(false);
    if (!failure) setRecovery(false);
    return failure;
  };

  const handleGoogle = async (): Promise<string | null> => {
    setAccountBusy(true);
    setAccountError(null);
    const failure = await signInWithGoogle(intendedDestination());
    setAccountBusy(false);
    return failure;
  };

  const handleExportData = async (): Promise<string | null> => {
    setAccountBusy(true);
    const result = await exportAccountData();
    setAccountBusy(false);
    if (result.problem) return result.problem;
    try {
      const blob = new Blob([JSON.stringify(result.data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'mechalab-account.json';
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch {
      return 'The export was built but the browser refused the download.';
    }
    return null;
  };

  const handleDeleteAccount = async (confirmation: string): Promise<string | null> => {
    setAccountBusy(true);
    const result = await deleteAccount(confirmation);
    setAccountBusy(false);
    if (result.problem) return result.problem;
    syncReady.current = false;
    setAccountEmail(null);
    setAccountUserId(null);
    setAccountProviders([]);
    setAccountRole(null);
    setSyncNote('');
    setAccountError(null);
    setWorkspaceSync(false);
    setWorkspaceSyncEnabled(false);
    setWorkspaceReport(null);
    setWorkspaceConflicts(0);
    setIsAccountOpen(false);
    return null;
  };

  const handleToggleWorkspaceSync = async (on: boolean) => {
    if (!on) {
      setWorkspaceSyncEnabled(false);
      setWorkspaceSync(false);
      setWorkspaceReport('Drafts, notes and checklists stay in this browser now. Nothing was deleted.');
      return;
    }
    if (!accountUserId) {
      setAccountError('Sign in first, then turn on draft and note sync.');
      return;
    }
    setAccountBusy(true);
    setAccountError(null);
    try {
      // Show what each side holds before the merge writes anything.
      setWorkspacePreview(await previewWorkspace(accountUserId));
      const report = await mergeAndApplyWorkspace(accountUserId);
      setWorkspaceSyncEnabled(true);
      setWorkspaceSync(true);
      setWorkspaceConflicts(report.conflicts);
      setWorkspaceReport(workspaceReportLine(report));
    } catch (error) {
      setAccountError(
        error instanceof Error ? `Draft sync is unavailable: ${error.message}` : 'Draft sync is unavailable.'
      );
    } finally {
      setAccountBusy(false);
    }
  };

  const handleSignOut = async () => {
    const problem = await signOutNow();
    if (problem) {
      setAccountError(problem);
      return;
    }
    syncReady.current = false;
    setAccountEmail(null);
    setAccountUserId(null);
    setAccountProviders([]);
    setAccountRole(null);
    setSyncNote('');
    setAccountError(null);
    setWorkspacePreview(null);
    setWorkspaceReport(null);
  };

  /** Move between the workbench, Home and the admin area, and keep the address in step. */
  const openPage = (next: WholePage) => {
    setWholePage(next);
    noteVisit(next);
    if (typeof window === 'undefined' || !window.location) return;
    const url = new URL(window.location.href);
    if (next === 'workbench') url.searchParams.delete('view');
    else url.searchParams.set('view', next);
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  };

  const openLessonFromHome = (id: string) => {
    openPage('workbench');
    setActiveTab('tab-pyodide');
    setHighlightedId(null);
    setLessonRequest({ id, nonce: Date.now() });
  };

  /** A workflow part badge is a door to the object, by the id the card stores. */
  const openProjectPart = (componentId: string) => {
    setActiveTab('tab-project');
    setHighlightedId(null);
    setProjectRequest({ id: componentId, nonce: Date.now() });
  };

  /** The reverse door: a part's requirement opens the register on that requirement. */
  const openRequirement = (requirementId: string) => {
    setActiveTab('tab-req');
    setHighlightedId(null);
    setRequirementRequest({ id: requirementId, nonce: Date.now() });
  };

  /** A lab card is a door, not a detail panel: the workbench opens on that tab. */
  const openTabFromHome = (id: TabId) => {
    openPage('workbench');
    setActiveTab(id);
    setHighlightedId(null);
  };

  const openRouteFromHome = () => {
    openPage('workbench');
    setActiveTab('tab-arch');
    setHighlightedId(null);
  };

  /** The deck is answered in the runner's Study panel; Home only says how many are waiting. */
  const reviewFromHome = () => {
    openPage('workbench');
    setActiveTab('tab-pyodide');
    setHighlightedId(null);
    setReviewRequest((nonce) => nonce + 1);
  };

  const handleRestoreStartHere = () => {
    setStartHereDismissed(false);
    // Show the restored block where it lives, rather than flipping a flag on a screen the
    // learner cannot see.
    setActiveTab('tab-pyodide');
  };

  const handleToggleMilestone = (id: string) => {
    setCompletedMilestones((prev) => ({
      ...prev,
      [id]: !prev[id],
    }));
  };

  // One verification, three things: the flag, the stamp that says what it was taken against, and
  // whatever it earned. The context is read from the stores themselves, so the counts a reward
  // depends on cannot drift from the work that was actually done.
  const handleMarkLessonVerified = (lessonId: string) => {
    const next = { ...verifiedLessons, [lessonId]: true };
    setVerifiedLessons(next);

    const predictions = readPredictions().filter(
      (record) => record.verdict === 'match' && !record.skipped
    ).length;
    const events = readLearningLog();
    const lesson = PYTHON_LESSONS.find((entry) => entry.id === lessonId);
    void Promise.all([
      import('./gamification/rewards'),
      import('./gamification/context'),
      import('./gamification/awardStore'),
      import('./gamification/verifyStamp'),
    ]).then(([rewards, gameContext, store, stamp]) => {
      const context = gameContext.awardContextFor({ verified: next, events, matchedPredictions: predictions });
      const granted = store.recordAwards(rewards.candidateAwards(context));
      if (granted.length > 0) {
        setAwardsLedger(store.readAwards());
        setGameAwards(granted);
      }
      if (lesson) stamp.writeStamp(lessonId, stamp.graderFingerprint(lesson));
    });
  };

  const handleToggleLessonCompleted = (lessonId: string, forceValue?: boolean) => {
    setCompletedLessons((prev) => ({
      ...prev,
      [lessonId]: forceValue !== undefined ? forceValue : !prev[lessonId],
    }));
  };

  // A step's practice is opened by id, so the roadmap and the runner agree on the join; coming
  // back from the runner lands on the same pass the entry belongs to.
  const handleOpenRoadmap = (pass: ActiveTierPass, _milestoneId: string) => {
    setActiveTierPass(pass);
    setActiveTab('tab-arch');
  };

  // One catalogue, built from the lesson registry and the rail's own metadata, so the palette can
  // never list a lesson the runner does not have or name a tab the strip does not show.
  const paletteItems = React.useMemo(
    () => paletteCatalog(WORKBENCH_TABS, PYTHON_LESSONS, verifiedLessons),
    [verifiedLessons]
  );
  // `⌘P`'s list: the same rows, without the tabs and commands. Built from the catalogue rather than
  // from the registry so a lesson can never appear in one door and not the other.
  const lessonPaletteItems = React.useMemo(
    () => paletteItems.filter((item) => item.kind === 'lesson'),
    [paletteItems]
  );

  // The searchable course pages are fetched when `⌘⇧F` opens the door that reads them — one
  // attempt per open, so a failure on a train is retried the next time the palette is opened and
  // never on a keystroke. The fetch itself is memoised in `proseSearch.ts`; a second door costs
  // nothing.
  useEffect(() => {
    if (!isPaletteOpen) {
      proseTried.current = false;
      return;
    }
    if (paletteMode !== 'search' || proseTried.current) return;
    proseTried.current = true;
    setProseStatus('loading');
    void loadProseIndex().then((pages) => {
      setProsePages(pages);
      setProseStatus(pages ? 'ready' : 'unavailable');
    });
  }, [isPaletteOpen, paletteMode]);

  // A reading page's path is the same on both sides, so the runner's entry is found without
  // keeping a second list of page ids. The 12 pages the runner does not carry keep their source link.
  const proseLessonByPath = React.useMemo(
    () => new Map(PYTHON_LESSONS.map((lesson) => [lesson.readerPath, lesson.id])),
    []
  );

  /** `⌘⇧F`'s list: the lesson text first, then the reading pages, each group in its own band. */
  const paletteSearch = React.useCallback(
    (query: string) => {
      // Terms first: a learner who typed "eight-bit range" wants the idea, then the lesson that
      // explains it, before a list of every line that happens to contain the words.
      const terms = termSearchItems(query);
      const rows = lessonSearchItems(query, PYTHON_LESSONS, verifiedLessons);
      const pages = prosePages
        ? proseSearchItems(query, prosePages, { lessonByPath: proseLessonByPath })
        : [];
      return [...terms, ...rows, ...pages];
    },
    [prosePages, proseLessonByPath, verifiedLessons]
  );

  // What the footer says while the file is in flight, or when it could not be had at all. Silent
  // once the pages are in: "65 course pages searched" on every keystroke is furniture.
  const proseNote =
    paletteMode !== 'search'
      ? null
      : proseStatus === 'loading'
        ? 'course pages loading…'
        : proseStatus === 'unavailable'
          ? 'course pages unavailable offline'
          : null;

  const openLesson = (lessonId: string, line?: number, focus?: string, focusAnchor?: string) => {
    setPyodideLessonId(lessonId);
    // The id alone is not enough: re-choosing the lesson a deep link already named is a no-op prop
    // change, so the runner gets a request it can count. The line rides along for a search hit; the
    // phrase and section ride along for a term or prose hit.
    setLessonRequest((prev) => ({
      id: lessonId,
      nonce: (prev?.nonce ?? 0) + 1,
      ...(line && Number.isFinite(line) ? { line } : {}),
      ...(focus ? { focus } : {}),
      ...(focusAnchor ? { focusAnchor } : {}),
    }));
    setActiveTab('tab-pyodide');
    setHighlightedId(null);
    // On a phone this would scroll past the tab picker, the mode switch and the lesson strip, so
    // a chosen lesson would open with its own title off-screen. The runner's surface switch is the
    // phone's navigation; the desktop keeps the scroll that puts the editor under the header.
    if (!isPhoneViewport()) {
      document.getElementById('python-runner')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  /**
   * Start a lesson from the Learning Path.
   *
   * The runner's own `openLesson` does the work — the same lesson, the same request, the same
   * verified map — but the address has to become the lesson's first. A push, not a replace, so the
   * browser's Back returns to the path rather than to whatever page preceded it, and the path
   * remembers the offset it was left at for that return.
   */
  const startLessonFromPath = (lessonId: string) => {
    rememberPath({
      y: typeof window === 'undefined' ? 0 : window.scrollY,
      selectedId: lessonId,
    });
    if (typeof window !== 'undefined' && window.location) {
      const url = new URL(window.location.href);
      url.searchParams.delete('view');
      url.searchParams.set('lesson', lessonId);
      window.history.pushState(
        { from: 'learning-path' },
        '',
        `${url.pathname}${url.search}${url.hash}`
      );
    }
    openLesson(lessonId);
    setWholePage('workbench');
    noteVisit('workbench');
  };

  const handlePaletteSelect = (item: PaletteItem) => {
    // A reading page the runner does not carry is not a panel in this window: open it beside the
    // workbench instead of navigating away from the learner's draft.
    if (item.href) {
      window.open(item.href, '_blank', 'noopener,noreferrer');
      return;
    }
    /** A pick that belongs to a tab must land on the workbench, even when the palette opened on Home. */
    const openWorkbench = () => {
      if (wholePage !== 'workbench') openPage('workbench');
    };
    const lessonId = lessonIdOf(item);
    if (lessonId) {
      openWorkbench();
      openLesson(lessonId, item.line, item.focus, item.focusAnchor);
      return;
    }
    if (item.kind === 'tab') {
      const target = WORKBENCH_TABS.find((tab) => `tab-${tab.id}` === item.id);
      if (target) {
        openWorkbench();
        setActiveTab(target.id);
        setHighlightedId(null);
      }
      return;
    }
    switch (item.id) {
      case 'action-run-lesson':
        openWorkbench();
        setActiveTab('tab-pyodide');
        setRunRequest((nonce) => nonce + 1);
        break;
      case 'action-format-file':
        openWorkbench();
        setActiveTab('tab-pyodide');
        setFormatRequest((nonce) => nonce + 1);
        break;
      case 'action-tour-replay':
        openWorkbench();
        requestTour();
        break;
      case 'action-toggle-theme':
        toggleThemeMode();
        break;
      case 'action-beginner-view':
        openWorkbench();
        setViewMode('beginner');
        break;
      case 'action-advanced-view':
        openWorkbench();
        setViewMode('advanced');
        break;
      case 'action-open-home':
        openPage('home');
        break;
      case 'action-open-cheatsheet':
        openWorkbench();
        setIsCheatSheetOpen(true);
        break;
      case 'action-open-shortcuts':
        openWorkbench();
        setIsShortcutsOpen(true);
        break;
      case 'action-export-portfolio':
        openWorkbench();
        setIsPortfolioModalOpen(true);
        break;
      case 'action-export-log':
        downloadLearningLog();
        break;
      case 'action-theme-tokens':
        if (typeof window !== 'undefined') window.location.assign(themeViewSearch());
        break;
      case 'action-pass-level0':
      case 'action-pass-tier1':
      case 'action-pass-tier2':
      case 'action-pass-tier3': {
        openWorkbench();
        const pass = item.id.replace('action-pass-', '') as ActiveTierPass;
        setActiveTierPass(pass);
        setActiveTab('tab-arch');
        setHighlightedId(null);
        break;
      }
      default:
        break;
    }
  };

  const reviewOverlay = reviewOpen ? (
    <React.Suspense fallback={null}>
      <ReviewModePanel
        open
        onClose={() => setReviewOpen(false)}
        verified={verifiedLessons}
        onOpen={(id) => {
          setReviewOpen(false);
          openLesson(id);
        }}
      />
    </React.Suspense>
  ) : null;

  // One dialog for both whole-page and workbench layouts: Home has the same header search, and the
  // palette's own results move to the workbench when the target lives there.
  const paletteOverlay = (
    <React.Suspense fallback={null}>
      <CommandPalette
        isOpen={isPaletteOpen}
        mode={paletteMode}
        items={paletteMode === 'lessons' || paletteMode === 'search' ? lessonPaletteItems : paletteItems}
        search={paletteSearch}
        note={proseNote}
        onClose={() => setIsPaletteOpen(false)}
        onSelect={handlePaletteSelect}
      />
    </React.Suspense>
  );

  // ⌘K / Ctrl+K from anywhere, including inside the editor: a palette that only opens when no
  // field has focus is the one you cannot use while typing, which is when you want it.
  // Focus mode's two keys live in the same listener as the palette's, because a page with three
  // keyboard effects is a page where two of them fight over Escape.
  useEffect(() => {
    const apply = (on: boolean) => setFocusOn(setFocus(on));
    /** The same door twice closes it; a different door switches the list without closing. */
    const showPalette = (next: PaletteMode) => {
      if (paletteOpenRef.current && paletteModeRef.current === next) {
        setIsPaletteOpen(false);
        return;
      }
      setPaletteMode(next);
      setIsPaletteOpen(true);
    };
    /** Is the keystroke going into a field or the editor? Then it is text, not a shortcut. */
    const typing = (target: EventTarget | null): boolean => {
      const element = target as HTMLElement | null;
      if (!element) return false;
      if (element.isContentEditable) return true;
      const tag = element.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    };
    const onKey = (event: KeyboardEvent) => {
      // One lookup, from the map the sheet edits. The defaults are the keys this app has always
      // answered; a rebind changes which press lands here, never what the press does.
      const action = actionForEvent(keymapRef.current, event);
      if (action === 'palette') {
        playShortcut('primary', event);
        event.preventDefault();
        showPalette('all');
        return;
      }
      // ⌘P is the browser's Print on every platform; this app takes it for quick-open the way a
      // code editor does, and the cheat sheet's own Print button stays the way to print the page.
      if (action === 'lessons') {
        playShortcut('primary', event);
        event.preventDefault();
        showPalette('lessons');
        return;
      }
      if (action === 'search') {
        playShortcut('primary', event);
        event.preventDefault();
        showPalette('search');
        return;
      }
      // `?` is a character before it is a shortcut: in the editor or a field it has to stay text.
      // The rule follows the chord, not the row: a rebind that holds ⌘ or ⌥ is not a character, so
      // it may open the sheet from anywhere a shortcut works.
      if (action === 'sheet') {
        const chord = keymapRef.current.sheet;
        if (event.defaultPrevented) return;
        if (!chord.mod && !chord.alt && typing(event.target)) return;
        playShortcut('primary', event);
        event.preventDefault();
        setIsShortcutsOpen((open) => !open);
        return;
      }
      if (action === 'focus') {
        playShortcut('toggle', event);
        event.preventDefault();
        apply(!focusRef.current);
        return;
      }
      // Escape leaves focus, unless a dialog already claimed it: `defaultPrevented` is how a modal
      // that closes on Escape says so, and closing two things with one press is not a shortcut.
      if (event.key === 'Escape' && focusRef.current && !event.defaultPrevented) {
        playShortcut('close', event);
        event.preventDefault();
        apply(false);
      }
    };
    // The header's button and this attribute are two surfaces of one fact; a store write from
    // anywhere else (a test, a future palette command) reaches both through this event.
    const onFocusEvent = (event: Event) =>
      setFocusOn(Boolean((event as CustomEvent<{ on?: boolean }>).detail?.on));
    window.addEventListener('keydown', onKey);
    window.addEventListener(FOCUS_EVENT, onFocusEvent);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener(FOCUS_EVENT, onFocusEvent);
    };
  }, []);

  const toggleFocusMode = () => setFocusOn(setFocus(!focusRef.current));

  // Back and Forward now cross a page boundary that pushes history: a path start pushes the
  // lesson's address. Without this listener the address would move and the screen would not, so the
  // page (and the lesson, when the arrival names one) is re-derived from the location on every pop.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPop = () => {
      const next = pageFromLocation();
      setWholePage(next);
      noteVisit(next);
      const lesson = lessonIdFromLocation();
      if (next === 'workbench' && lesson) {
        setPyodideLessonId(lesson);
        setLessonRequest((prev) => ({ id: lesson, nonce: (prev?.nonce ?? 0) + 1 }));
        setActiveTab('tab-pyodide');
        setHighlightedId(null);
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // Arriving is a visit too: a reload inside the sitting returns to the page on screen, and the
  // address names the page that is actually open — a learner who lands on Home can copy the URL, and
  // a reload resumes the sitting rather than re-deciding from a bare `/`. `openPage` owns every other
  // transition; this is the same write for the arrival it did not make.
  useEffect(() => {
    noteVisit(wholePage);
    if (typeof window === 'undefined' || !window.location) return;
    // `?view=theme` is a page of its own, and its address is the only thing that keeps it open: the
    // rewrite below deletes a view the whole-page rule does not own, and doing so made the next
    // reload open the workbench instead of the palette reference. Leave that address as it arrived.
    if (themeView) return;
    const url = new URL(window.location.href);
    if (wholePage === 'workbench') {
      if (!url.searchParams.has('view')) return;
      url.searchParams.delete('view');
    } else if (url.searchParams.get('view') !== wholePage) {
      url.searchParams.set('view', wholePage);
    } else {
      return;
    }
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  }, [wholePage, themeView]);

  const allMilestoneIds = [
    ...LEVEL_0_STEPS,
    ...TIER_1_LINEAR_PASS,
    ...TIER_2_LINEAR_PASS,
    ...TIER_3_LINEAR_PASS,
  ].map((s) => s.milestoneId);

  const totalCompletedMilestones = allMilestoneIds.filter((id) => completedMilestones[id]).length;
  const totalVerifiedLessons = PYTHON_LESSONS.filter((l) => verifiedLessons[l.id]).length;
  const totalCompletedLessons = PYTHON_LESSONS.filter((l) => completedLessons[l.id]).length;

  // Opened versus attempted, from the log the runner already writes: an `lesson_open` with no `run`
  // is a lesson read and left, which no progress flag can tell apart from one never touched. Read
  // when the visible tab changes - opening the roadmap re-renders, and anywhere else would parse the
  // log on every keystroke in the editor.
  const lessonAttempts = useMemo(() => attemptsByLesson(readLearningLog()), [activeTab, storeNonce]);

  // A page's "Run this in the workbench" link arrives as `?lesson=<id>`: the runner opens on that
  // entry instead of making the reader find it in the search box again. An id the registry does not
  // list is ignored rather than shown as an empty editor. With no query string the workbench reopens
  // the lesson the learner was last on (`src/lastLesson.ts`), and only then falls back to P.1 - the
  // address is the deliberate pick, storage is the ordinary one, and both are validated by id.
  // A share link carries someone's attempt in the fragment (`src/shareLink.ts`). It is read once,
  // offered by the runner as a card, and never applied by itself: the learner's draft is the work,
  // and a link opening a page should not be able to replace it. An id the runner does not list is
  // dropped rather than trusted, the same rule the query string follows.
  const [sharedAttempt, setSharedAttempt] = useState<SharedAttempt | null>(() => {
    if (typeof window === 'undefined' || !window.location) return null;
    const attempt = readSharedAttempt(window.location.hash || '');
    return attempt && isKnownLesson(attempt.lesson) ? attempt : null;
  });
  // A page's try-it block arrives as `#try=…` (`src/tryLink.ts`): the same payload as a share link,
  // read under its own key because the workbench does something different with it - the snippet opens
  // in a scratch editor, ungraded, and the learner's draft for that lesson is not touched.
  const [trySnippet, setTrySnippet] = useState<SharedAttempt | null>(() => {
    if (typeof window === 'undefined' || !window.location) return null;
    const snippet = readTrySnippet(window.location.hash || '');
    return snippet && isKnownLesson(snippet.lesson) ? snippet : null;
  });
  const [pyodideLessonId, setPyodideLessonId] = useState<string>(
    () =>
      lessonIdFromLocation() ?? trySnippet?.lesson ?? sharedAttempt?.lesson ?? readLastLessonId() ?? 'P.1'
  );

  // A deep link is a promise about the editor being on screen, so land on it rather than on the
  // hero above it. Only on arrival, and only when the address named a lesson.
  useEffect(() => {
    if (!lessonIdFromLocation() || isPhoneViewport()) return;
    document.getElementById('python-runner')?.scrollIntoView({ block: 'start' });
  }, []);

  const visibleLabs = microEnabled ? HOME_LABS : HOME_LABS.filter((lab) => lab.id !== 'tab-micro');
  const visibleTabs = (
    viewMode === 'beginner'
      ? WORKBENCH_TABS.filter(
          (t) => t.isBeginnerCore || t.id === activeTab || t.id === walkthroughPeekTab
        )
      : WORKBENCH_TABS
  ).filter((t) => microEnabled || t.id !== 'tab-micro');

  // The dock's `Mode` and `Tabs` modules (`runner/CompactPageChrome.tsx`): the page's own controls,
  // typed once here, so the folded rail and the dock cannot disagree about which tab is open.
  const compactChromeData: CompactChrome | null = compactChrome
    ? {
        mode: viewMode,
        onMode: setViewMode,
        tabs: visibleTabs.map((tab) => {
          const Icon = tab.Icon;
          return {
            id: tab.id,
            label: viewMode === 'beginner' ? tab.beginnerLabel : tab.technicalLabel,
            active: activeTab === tab.id,
            icon: <Icon className="h-3.5 w-3.5" aria-hidden="true" />,
            onSelect: () => setActiveTab(tab.id),
          };
        }),
        counts: {
          verified: totalVerifiedLessons,
          lessons: PYTHON_LESSONS.length,
          marked: totalCompletedLessons,
          milestones: totalCompletedMilestones,
          milestoneTotal: allMilestoneIds.length,
        },
      }
    : null;

  // The phone picker lists every tab, not the rail's filtered subset: on a 390 px screen the rail
  // is one row and a beginner's five-tab view would leave seven labs with no way in. The mode still
  // decides the words, which is the promise the mode switch makes.
  const phoneTabItems = useMemo(
    () =>
      WORKBENCH_TABS.filter((tab) => microEnabled || tab.id !== 'tab-micro').map((tab) => ({
        id: tab.id,
        label: viewMode === 'beginner' ? tab.beginnerLabel : tab.technicalLabel,
        subtitle: viewMode === 'beginner' ? tab.beginnerSubtitle : tab.technicalSubtitle,
        Icon: tab.Icon,
      })),
    [viewMode, microEnabled]
  );

  // The tour's own index is what its three buttons *step from*, so it is read at click time rather
  // than from the render the button was drawn with: two tour clicks queued in one task (or a click
  // right after another) must compose into two steps, and Apply Demo Preset must apply the step the
  // learner is on now. `tourIndexRef` is written by the two steppers; the effect re-confirms it.
  const tourIndexRef = useRef<number>(tourIndex);
  useEffect(() => {
    tourIndexRef.current = tourIndex;
  }, [tourIndex]);

  const handleNextTourStep = () => {
    const nextIdx = (tourIndexRef.current + 1) % TOUR_STEPS.length;
    tourIndexRef.current = nextIdx;
    setTourIndex(nextIdx);
    const nextStep = TOUR_STEPS[nextIdx];
    setActiveTab(nextStep.tab);
    setHighlightedId(nextStep.targetId);
  };

  const handlePrevTourStep = () => {
    const prevIdx = (tourIndexRef.current - 1 + TOUR_STEPS.length) % TOUR_STEPS.length;
    tourIndexRef.current = prevIdx;
    setTourIndex(prevIdx);
    const prevStep = TOUR_STEPS[prevIdx];
    setActiveTab(prevStep.tab);
    setHighlightedId(prevStep.targetId);
  };

  const handleApplyPreset = () => {
    const step = TOUR_STEPS[tourIndexRef.current];
    if (step.tab === 'tab-bode') handleLoadPreset('wafer_scanner');
    else if (step.tab === 'tab-foc') handleLoadPreset('foc_drone_prop');
    else if (step.tab === 'tab-pend') handleLoadPreset('pend_swingup');
    else if (step.tab === 'tab-models') handleLoadPreset('sto_desat_short');
    else if (step.tab === 'tab-cadpcb') handleLoadPreset('pcb_6layer_opt');
    else if (step.tab === 'tab-sysid') handleLoadPreset('sysid_schroeder_clean');
    else if (step.tab === 'tab-eskf') handleLoadPreset('eskf_seqlock_clean');
  };

  const handleLoadPreset = (presetId: string) => {
    presetNonce.current += 1;
    setPresetRequest({ presetId, nonce: presetNonce.current });
    const destination = tabForPreset(presetId);
    if (destination) setActiveTab(destination);
  };

  // Built on the render that opens the modal, and not on any other: the document reads four stores, a
  // learner who typed a note a keystroke earlier must find it in the file, and the preview must never
  // be a frame of empty text before the effect fills it in.
  const portfolioMarkdown = useMemo(
    () =>
      isPortfolioModalOpen
        ? buildPortfolioMarkdown(verifiedLessons, completedLessons, completedMilestones, {
            study: readStudy(),
            cards: readCardList(),
            sittings: readSittings(),
            pythonTabName: PYTHON_TAB_NAME,
            now: Date.now(),
          })
        : '',
    [isPortfolioModalOpen, verifiedLessons, completedLessons, completedMilestones]
  );

  const handleDownloadPortfolioFile = () => {
    const blob = new Blob([portfolioMarkdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'mechalab-progress-portfolio.md';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleCopyPortfolio = async () => {
    try {
      await navigator.clipboard.writeText(portfolioMarkdown);
      setPortfolioCopied(true);
      setTimeout(() => setPortfolioCopied(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  // One account panel, shared by the workbench and the whole-page views. It is built only while it is
  // open: a lazy element is fetched when React renders it, so an always-present one would download
  // its chunk on every visit and render inside the server-side smoke test, which has no browser.
  const accountPanel = isAccountOpen ? (
    <React.Suspense fallback={null}>
      <AccountPanel
        isOpen={isAccountOpen}
        onClose={() => setIsAccountOpen(false)}
        configured={accountsConfigured}
        email={accountEmail}
        note={syncNote}
        error={accountError}
        busy={accountBusy}
        providers={accountProviders}
        recovery={recovery}
        workspaceSync={workspaceSync}
        workspacePreview={workspacePreview}
        workspaceReport={workspaceReport}
        role={accountRole}
        onMagicLink={handleSendMagicLink}
        onSignIn={handleSignIn}
        onCreateAccount={handleCreateAccount}
        onPasswordReset={handlePasswordReset}
        onSetPassword={handleSetPassword}
        onGoogle={handleGoogle}
        onSignOut={handleSignOut}
        onToggleWorkspaceSync={(on) => void handleToggleWorkspaceSync(on)}
        onExportData={handleExportData}
        onDeleteAccount={handleDeleteAccount}
        onOpenDashboard={() => {
          setIsAccountOpen(false);
          openPage('home');
        }}
        onOpenAdmin={() => {
          setIsAccountOpen(false);
          openPage('admin');
        }}
      />
    </React.Suspense>
  ) : null;

  // The dashboard reads the same stores the workbench writes, and only reads them when it is on
  // screen. `storeNonce` re-reads after a backup restore, so the counts match the files on disk.
  const dashboardData = useMemo(() => {
    if (wholePage === 'workbench') return null;
    const lastId = readLastLessonId();
    const position = lastId ? readReadingPosition(lastId) : null;
    return {
      drafts: readDrafts(),
      // `LessonStudy` and `DashboardStudy` describe the same shape; Home only needs note and
      // quote, so it cannot depend on the parts it does not render.
      study: readStudy() as unknown as DashboardStudy,
      events: readLearningLog() as unknown as DashboardEvent[],
      due: dueCards(syncCards()).length,
      reading: lastId && position ? { [lastId]: position } : {},
    };
  }, [wholePage, storeNonce]);

  if (wholePage !== 'workbench') {
    const offer = lessonOffer(
      readLastLessonId(),
      PYTHON_LESSONS.map((lesson) => lesson.id),
      { verified: verifiedLessons, completed: completedLessons }
    );
    return (
      <div id="top" className="min-h-screen flex flex-col bg-canvas text-ink">
        {/* The interface's ear: one delegated listener for every control on every screen. It
            renders nothing, costs a muted learner no fetch, and is mounted here so the dashboard
            and the admin area tick the same as the workbench. */}
        <SoundClicks />
        <Header
          theme={theme}
          fallback={themeFallback}
          onToggle={toggleThemeMode}
          onToggleContrast={toggleContrastMode}
          onTogglePaper={togglePaperMode}
          onOpenCheatSheet={() => setIsCheatSheetOpen(true)}
          onExportPortfolio={() => setIsPortfolioModalOpen(true)}
          activeTierPass={activeTierPass}
          onSelectTierPass={setActiveTierPass}
          // The dashboard and the admin area read no pass: the links would only move a
          // highlight.
          showCourseLevels={false}
          accountEmail={accountEmail}
          onOpenAccount={() => setIsAccountOpen(true)}
          onOpenPalette={openSearchPalette}
          onOpenReview={() => setReviewOpen(true)}
          onOpenHome={() => openPage('home')}
          onOpenStudio={() => openTabFromHome('tab-studio')}
          onOpenLessons={() => openPage('lessons')}
          // Hidden with the beta tab itself: the tray never offers a door to a tab it hides.
          onOpenMicro={microEnabled ? () => openTabFromHome('tab-micro') : undefined}
          onOpenIntro={() => openPage('intro')}
          focus={focus}
          onToggleFocus={toggleFocusMode}
        />
        {siteSettings.announcement && (
          <div
            role="status"
            data-testid="site-announcement"
            className="border-b px-4 py-2 text-center text-xs"
            style={{ backgroundColor: 'var(--accent-soft)', borderColor: 'var(--border)', color: 'var(--accent)' }}
          >
            {siteSettings.announcement}
          </div>
        )}
        <main id="main" tabIndex={-1} className="flex-1 w-full outline-none">
          <React.Suspense
            fallback={
              <p className="p-6 text-xs" style={{ color: 'var(--muted)' }}>
                Loading…
              </p>
            }
          >
            {wholePage === 'intro' ? (
              <IntroPage
                labs={visibleLabs}
                signedIn={Boolean(accountEmail)}
                onOpenHome={() => openPage('home')}
                onOpenWorkbench={() => openPage('workbench')}
                onOpenLesson={openLessonFromHome}
                onOpenTab={openTabFromHome}
              />
            ) : wholePage === 'home' ? (
              <HomeDashboard
                email={accountEmail}
                role={accountRole}
                lessons={PYTHON_LESSONS.map((lesson) => ({ id: lesson.id, title: lesson.title }))}
                verified={verifiedLessons}
                completed={completedLessons}
                milestones={completedMilestones}
                continueLesson={offer}
                drafts={dashboardData?.drafts ?? {}}
                study={dashboardData?.study ?? {}}
                events={dashboardData?.events ?? []}
                dueCards={dashboardData?.due ?? 0}
                awards={awardsLedger}
                workspaceSync={workspaceSync}
                conflicts={workspaceConflicts}
                syncNote={syncNote}
                reading={dashboardData?.reading ?? {}}
                labs={visibleLabs}
                focus={focus}
                onOpenLesson={openLessonFromHome}
                onOpenTab={openTabFromHome}
                onOpenRoute={openRouteFromHome}
                onReview={reviewFromHome}
                onBack={() => openPage('workbench')}
                onOpenAccount={() => setIsAccountOpen(true)}
                onOpenAdmin={() => openPage('admin')}
                onOpenIntro={() => openPage('intro')}
                onToggleFocus={toggleFocusMode}
                onOpenCheatSheet={() => setIsCheatSheetOpen(true)}
                onExportPortfolio={() => setIsPortfolioModalOpen(true)}
                onExportLog={downloadLearningLog}
              />
            ) : wholePage === 'lessons' ? (
              <LearningPathPage
                verified={verifiedLessons}
                onStartLesson={startLessonFromPath}
                onOpenRunner={() => openTabFromHome('tab-pyodide')}
                admin={isAdminRole(accountRole)}
              />
            ) : (
              <AdminDashboard
                configured={accountsConfigured}
                signedIn={Boolean(accountEmail)}
                role={accountRole}
                version={APP_VERSION}
                onBack={() => openPage('workbench')}
                onOpenAccount={() => setIsAccountOpen(true)}
              />
            )}
          </React.Suspense>
        </main>
        <SiteFooter onOpenIntro={() => openPage('intro')} />
        {paletteOverlay}
        {reviewOverlay}
        {accountPanel}
        {/* The guide's door is in General settings, which every page shares. The guide itself must
            therefore live above the whole-page branches too, or pressing that door on Home would
            set a flag no branch draws. */}
        {!CAPTURE_MODE && isLearnerGuideOpen && (
          <React.Suspense fallback={null}>
            <LearnerGuideLazy
              onClose={() => setIsLearnerGuideOpen(false)}
              onNavigate={openTabFromHome}
              onWalkthrough={() => {
                setWalkthroughScope(null);
                setIsLearnerGuideOpen(false);
                setIsFeatureWalkthroughOpen(true);
              }}
            />
          </React.Suspense>
        )}
        {/* The walkthrough is a guide across pages, not a workbench drawer: a stop may open Home
            or the introduction, so the card has to survive the whole-page branch it lands in. */}
        {!CAPTURE_MODE && isFeatureWalkthroughOpen && (
          <React.Suspense fallback={null}>
            <FeatureWalkthroughLazy
              key={walkthroughScope ?? 'all'}
              scopeTab={walkthroughScope ?? undefined}
              onClose={() => {
                setIsFeatureWalkthroughOpen(false);
                setWalkthroughScope(null);
              }}
              onPeekTab={peekWalkthroughTab}
              onNavigate={openTabFromHome}
            />
          </React.Suspense>
        )}
      </div>
    );
  }

  if (themeView) {
    return (
      <div id="top" className="min-h-screen flex flex-col bg-canvas text-ink">
        {/* The interface's ear: one delegated listener for every control on every screen. It
            renders nothing, costs a muted learner no fetch, and is mounted here so the dashboard
            and the admin area tick the same as the workbench. */}
        <SoundClicks />
        <Header
          theme={theme}
          fallback={themeFallback}
          onToggle={toggleThemeMode}
          onToggleContrast={toggleContrastMode}
          onTogglePaper={togglePaperMode}
          onOpenCheatSheet={() => setIsCheatSheetOpen(true)}
          onExportPortfolio={() => setIsPortfolioModalOpen(true)}
          activeTierPass={activeTierPass}
          onSelectTierPass={setActiveTierPass}
          // The dashboard and the admin area read no pass: the links would only move a highlight.
          showCourseLevels={false}
          accountEmail={accountEmail}
          onOpenAccount={() => setIsAccountOpen(true)}
          onOpenPalette={openSearchPalette}
          onOpenReview={() => setReviewOpen(true)}
          onOpenHome={() => openPage('home')}
          onOpenStudio={() => openTabFromHome('tab-studio')}
          onOpenLessons={() => openPage('lessons')}
          // Hidden with the beta tab itself: the tray never offers a door to a tab it hides.
          onOpenMicro={microEnabled ? () => openTabFromHome('tab-micro') : undefined}
          onOpenIntro={() => openPage('intro')}
        />
        <main
          id="main"
          tabIndex={-1}
          className="flex-1 p-3.5 sm:p-5 max-w-[1540px] w-full mx-auto outline-none"
        >
          <ThemeTokens
            theme={theme}
            fallback={themeFallback}
            onToggle={toggleThemeMode}
            onToggleContrast={toggleContrastMode}
            onTogglePaper={togglePaperMode}
          />
        </main>
        <SiteFooter onOpenIntro={() => openPage('intro')} />
      </div>
    );
  }

  /** One bag for the tab registry: each entry takes what it needs and nothing here knows which. */
  const workbenchTabContext: WorkbenchTabContext = {
    onLoadPreset: handleLoadPreset,
    highlightedId,
    presetRequest,
    beginnerView: viewMode === 'beginner',
    activeTierPass,
    onSelectTierPass: setActiveTierPass,
    completedMilestones,
    onToggleMilestone: handleToggleMilestone,
    startHereDismissed,
    onRestoreStartHere: handleRestoreStartHere,
    openLesson,
    lessonAttempts,
    verifiedLessons,
    completedLessons,
    onMarkLessonVerified: handleMarkLessonVerified,
    onToggleLessonCompleted: handleToggleLessonCompleted,
    onOpenRoadmap: handleOpenRoadmap,
    // The placement quiz still numbers its follow-ups by the old simulator order; one table maps
    // that order to tab ids, so the quiz never stores a tab id itself.
    switchSimulatorTab: (tabIdx) => {
      const legacyOrder: TabId[] = [
        'tab-arch',
        'tab-bode',
        'tab-foc',
        'tab-pend',
        'tab-models',
        'tab-cadpcb',
        'tab-sysid',
        'tab-eskf',
        'tab-pyodide',
        'tab-placement',
      ];
      setActiveTab(legacyOrder[tabIdx] || 'tab-arch');
    },
    projectFocus: projectRequest,
    requirementFocus: requirementRequest,
    openProjectPart,
    openRequirement,
    pyodideLessonId,
    runRequest,
    formatRequest,
    tourRequest,
    reviewRequest,
    lessonRequest,
    sharedAttempt,
    dismissShared: () => setSharedAttempt(null),
    trySnippet,
    dismissTry: () => setTrySnippet(null),
  };

  // A review page, not a route: `?gallery=bridges` renders the cards and nothing else. Guarded for
  // the server-side render, where there is no `window` and therefore no gallery a reader asked for.
  const gallery =
    typeof window !== 'undefined' && typeof window.location !== 'undefined'
      ? new URLSearchParams(window.location.search).get('gallery')
      : null;
  if (gallery === 'bridges') {
    return (
      <React.Suspense
        fallback={
          <p className="p-6 text-xs" style={{ color: 'var(--muted)' }}>
            Loading…
          </p>
        }
      >
        <BridgeGallery />
      </React.Suspense>
    );
  }

  return (
    <div
      id="top"
      data-focus={focus ? 'on' : 'off'}
      data-density={compactChrome ? 'compact' : undefined}
      className="min-h-screen flex flex-col bg-canvas text-ink"
    >
      <SoundClicks />
      {/* Keyboard users can jump the header, the mode bar and the tab rail in one key. */}
      <a href="#main" className="skip-link">
        Skip to the workbench
      </a>
      <Header
        theme={theme}
        fallback={themeFallback}
        onToggle={toggleThemeMode}
        onToggleContrast={toggleContrastMode}
        onTogglePaper={togglePaperMode}
        onOpenCheatSheet={() => setIsCheatSheetOpen(true)}
        onExportPortfolio={() => setIsPortfolioModalOpen(true)}
        activeTierPass={activeTierPass}
        onSelectTierPass={setActiveTierPass}
        // The workbench: the roadmap cuts its ten steps by the pass, and the lab tabs swap their
        // guide banner. Everywhere else the links had nothing to change (`courseLevels.ts`).
        showCourseLevels={passChangesContent(activeTab)}
        accountEmail={accountEmail}
        onOpenAccount={() => setIsAccountOpen(true)}
        onOpenPalette={openSearchPalette}
        onOpenReview={() => setReviewOpen(true)}
        onOpenHome={() => openPage('home')}
        onOpenStudio={() => openTabFromHome('tab-studio')}
        onOpenLessons={() => openPage('lessons')}
        // The workbench renders its own header branch; without this line the tray's Micro door
        // vanished the moment a learner left Home for a lesson.
        onOpenMicro={microEnabled ? () => openTabFromHome('tab-micro') : undefined}
        // Only a tab with stops offers a page tour; the full walk stays in General settings.
        onOpenPageTour={WALKTHROUGH_TAB_COUNTS[activeTab] ? openPageWalkthrough : undefined}
        pageTourStops={WALKTHROUGH_TAB_COUNTS[activeTab]}
        onOpenIntro={() => openPage('intro')}
        focus={focus}
        onToggleFocus={toggleFocusMode}
      />

      {/* Workspace mode and the running tally: one segmented control, three counters. The labels
          are the ones the smoke test asserts, so a redesign cannot reword what the tabs mean. */}
      <div
        data-chrome="mode-bar"
        className="border-b"
        style={{ backgroundColor: 'var(--panel)', borderColor: 'var(--border)' }}
      >
        <div className="mx-auto flex max-w-[var(--shell-max)] flex-wrap items-center justify-between gap-3 px-4 py-2 sm:px-6">
          <div className="flex flex-wrap items-center gap-3">
            <div
              role="group"
              aria-label="Workbench Complexity Mode"
              className="flex max-w-full items-center gap-0.5 overflow-x-auto rounded-[var(--r-md)] border p-1"
              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg)' }}
            >
              <button
                onClick={() => setViewMode('beginner')}
                data-testid="btn-mode-beginner"
                aria-pressed={viewMode === 'beginner'}
                className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--r-sm)] px-3 py-1.5 text-[12px] font-semibold transition-colors"
                style={
                  viewMode === 'beginner'
                    ? { backgroundColor: 'var(--accent-soft)', color: 'var(--text)' }
                    : { color: 'var(--muted)' }
                }
              >
                <GraduationCap className="h-3.5 w-3.5" aria-hidden="true" />
                {/* The long label is the desktop promise; on a phone two of them do not fit in
                    one row, and a mode switch that scrolls is a mode switch a newcomer misses. */}
                <span className="sm:hidden">Beginner</span>
                <span className="hidden sm:inline">Beginner View (Plain-English Path)</span>
              </button>
              <button
                onClick={() => setViewMode('advanced')}
                data-testid="btn-mode-advanced"
                aria-pressed={viewMode === 'advanced'}
                className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--r-sm)] px-3 py-1.5 text-[12px] font-semibold transition-colors"
                style={
                  viewMode === 'advanced'
                    ? { backgroundColor: 'var(--accent-soft)', color: 'var(--text)' }
                    : { color: 'var(--muted)' }
                }
              >
                <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="sm:hidden">All labs</span>
                <span className="hidden sm:inline">{labsSwitchLabel(WORKBENCH_TABS.length)}</span>
              </button>
            </div>

            <span className="hidden text-[11.5px] xl:inline" style={{ color: 'var(--dim)' }}>
              {viewMode === 'beginner'
                ? `Core beginner tabs first, in plain English. All ${WORKBENCH_TABS.length} workbench tabs stay one switch away.`
                : `All ${WORKBENCH_TABS.length} workbench tabs, with their technical names.`}
            </span>
          </div>

          {/* The three counters are a second row on a phone and a second screen before the
              lesson. The dashboard and the runner's own header carry the same numbers; the mode
              switch is the one thing this bar exists for at 390 px. */}
          <div
            className="hidden flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] font-medium tnum sm:flex"
            aria-label="Progress in this browser"
          >
            <span data-testid="progress-verified-count" style={{ color: 'var(--emerald)' }}>
              Executed &amp; Passed: {totalVerifiedLessons}/{PYTHON_LESSONS.length}
            </span>
            <span aria-hidden="true" style={{ color: 'var(--dim)' }}>·</span>
            <span data-testid="progress-lessons-count" style={{ color: 'var(--muted)' }}>
              Self-Marked: {totalCompletedLessons}/{PYTHON_LESSONS.length}
            </span>
            <span aria-hidden="true" style={{ color: 'var(--dim)' }}>·</span>
            <span data-testid="progress-milestones-count" style={{ color: 'var(--accent)' }}>
              Track Milestones: {totalCompletedMilestones}/{allMilestoneIds.length}
            </span>
          </div>
        </div>
      </div>

      {siteSettings.announcement && (
        <div
          role="status"
          data-testid="site-announcement"
          className="border-b px-4 py-2 text-center text-xs"
          style={{ backgroundColor: 'var(--accent-soft)', borderColor: 'var(--border)', color: 'var(--accent)' }}
        >
          {siteSettings.announcement}
        </div>
      )}

      {/* The simulator tour is for exploring the labs, not for the first lesson. On the Python
          runner it would put a tier-matrix paragraph between a newcomer and Lesson P.1, so it
          appears once they open the roadmap (or any simulator tab). The admin's `guided_tour` flag
          can hide it site-wide, and an absent setting means on. */}
      {flagOn(siteSettings, 'guided_tour') && activeTab !== 'tab-pyodide' && (
        <div data-chrome="tour">
          <GuidedTourBar
            currentStepIndex={tourIndex}
            totalSteps={TOUR_STEPS.length}
            stepInfo={TOUR_STEPS[tourIndex]}
            onPrev={handlePrevTourStep}
            onNext={handleNextTourStep}
            onApplyPreset={handleApplyPreset}
          />
        </div>
      )}

      {/* Below `xl` the rail is one scrollable line instead of a ten-card grid: the workbench fits
          on a strip, so the page below starts a full row higher and a newcomer sees one continuous
          strip of choices rather than a wall of tiles. At `xl` it is an activity bar instead: a
          vertical strip down the left edge, all eleven tabs in one column, so the last three no
          longer wait behind a sideways scroll. The wrapper is what makes the two a row; the rail's
          inner block is the sticky part, so the strip keeps its buttons in view while a long
          lesson scrolls past it. Every label and subtitle is unchanged in both. */}
      <div className="xl:flex">
        <nav
          aria-label="Simulator Tabs"
          data-chrome="rail"
          data-testid="tab-rail-nav"
          data-collapsed={railFolded ? 'true' : 'false'}
          className={`border-b xl:shrink-0 xl:border-b-0 xl:border-r ${
            railFolded ? 'xl:w-[68px]' : 'xl:w-[232px]'
          }`}
          style={{ backgroundColor: 'var(--panel)', borderColor: 'var(--border)' }}
        >
          <div className="relative mx-auto max-w-[var(--shell-max)] xl:sticky xl:top-0 xl:max-h-screen xl:max-w-none xl:overflow-y-auto">
            {/* The fold is the rail's own first row, so a folded rail is not a hidden one: the press
                that took the names away is the press that brings them back. Below `xl` the rail is a
                strip whose labels are the row, so there is nothing to fold and this is `xl`-only. */}
            <button
              type="button"
              onClick={() => setRailCollapsed((collapsed) => !collapsed)}
              data-testid="btn-rail-toggle"
              data-sound="nav"
              aria-expanded={!railFolded}
              aria-controls="simulator-tab-rail"
              aria-label={railFolded ? 'Expand the simulator tabs' : 'Collapse the simulator tabs'}
              title={
                railFolded
                  ? 'Expand the rail: every tab by name and subtitle'
                  : 'Collapse the rail to its icons; every tab keeps its name for a keyboard and a screen reader'
              }
              className="mx-2 mb-1 mt-2 hidden w-[calc(100%-1rem)] cursor-pointer items-center justify-center gap-2 rounded-[var(--r-sm)] border border-line-soft px-2 py-1 text-[11px] font-mono uppercase tracking-wider text-muted transition-colors hover:border-line hover:text-ink xl:flex"
            >
              {railFolded ? (
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <>
                  <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Collapse</span>
                </>
              )}
            </button>
            {/* One row on a phone instead of a twelve-tab sideways scroller. It sits where the
                rail sat, so the page below starts in the same place; the rail returns at `md`. */}
            <PhoneTabPicker
              items={phoneTabItems}
              activeId={activeTab}
              onSelect={(id) => {
                setActiveTab(id);
                setHighlightedId(null);
              }}
            />
            <div
              id="simulator-tab-rail"
              data-testid="tab-rail"
              className="hidden gap-2 overflow-x-auto px-3 py-2 sm:px-5 md:flex xl:flex-col xl:gap-1 xl:overflow-visible xl:px-2 xl:py-3"
              style={{ scrollbarWidth: 'thin', scrollSnapType: 'x proximity' }}
            >
            {visibleTabs.map((tab) => {
              const Icon = tab.Icon;
              const isActive = activeTab === tab.id;
              const label = viewMode === 'beginner' ? tab.beginnerLabel : tab.technicalLabel;
              const subtitle = viewMode === 'beginner' ? tab.beginnerSubtitle : tab.beginnerLabel;
              return (
                <button
                  key={tab.id}
                  data-testid={`tab-btn-${tab.id}`}
                  data-sound="nav"
                  onClick={() => {
                    setActiveTab(tab.id);
                    setHighlightedId(null);
                  }}
                  // Pointer and focus intent, not a click: the chunk is usually in memory by the time
                  // the button is released, so the tab appears instead of a panel saying "Loading".
                  // Nothing is fetched for a tab the learner never points at.
                  onPointerEnter={() => prefetchTab(tab.id)}
                  onFocus={() => prefetchTab(tab.id)}
                  aria-current={isActive ? 'page' : undefined}
                  aria-label={railFolded ? `${label} — ${subtitle}` : undefined}
                  title={railFolded ? `${label} — ${subtitle}` : undefined}
                  className={`group flex min-w-[12rem] shrink-0 cursor-pointer snap-start items-center gap-2.5 rounded-[var(--r-md)] border px-2.5 py-2 text-left transition-colors xl:w-full xl:min-w-0 ${
                    railFolded ? 'xl:justify-center xl:px-0' : ''
                  }`}
                  style={{
                    borderColor: isActive ? 'var(--accent)' : 'var(--border)',
                    backgroundColor: isActive ? 'var(--accent-soft)' : 'transparent',
                  }}
                >
                  <span
                    className="grid h-8 w-8 shrink-0 place-items-center rounded-[var(--r-sm)] border"
                    style={{
                      borderColor: isActive ? 'var(--accent)' : 'var(--border)',
                      color: isActive ? 'var(--accent)' : 'var(--dim)',
                      backgroundColor: isActive
                        ? 'color-mix(in srgb, var(--accent) 12%, transparent)'
                        : 'var(--bg)',
                    }}
                    aria-hidden="true"
                  >
                    <Icon className="h-4 w-4" />
                  </span>
                  <span className={`min-w-0${railFolded ? ' xl:hidden' : ''}`}>
                    <span
                      className="block text-[12px] font-semibold leading-tight"
                      style={{ color: isActive ? 'var(--accent)' : 'var(--text)' }}
                    >
                      {label}
                    </span>
                    <span
                      className="mt-0.5 block text-[10.5px] leading-snug"
                      style={{ color: isActive ? 'var(--muted)' : 'var(--dim)' }}
                    >
                      {subtitle}
                    </span>
                  </span>
                </button>
              );
            })}
            </div>
            {/* The rail scrolls; the fade says so without a scrollbar squatting under it. */}
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 right-0 hidden w-10 md:block xl:hidden"
              style={{ background: 'linear-gradient(90deg, transparent, var(--panel))' }}
            />
          </div>
        </nav>

        {/* Main Tab Pane. One Suspense boundary around the pane: only one tab is on screen, and every
            lazy tab's chunk is fetched the first time it is opened, so the fallback is a panel rather
            than a page. The runner is static, so the opening screen never shows it. */}
        <CompactChromeContext.Provider value={compactChromeData}>
        <main id="main" tabIndex={-1} className="flex-1 min-w-0 p-3.5 sm:p-5 max-w-[1540px] w-full mx-auto space-y-4 outline-none">
          <React.Suspense
            fallback={
              <div
                data-testid="tab-loading"
                role="status"
                className="bg-panel border border-line rounded-xl p-6 text-sm text-muted"
              >
                Loading this tab…
              </div>
            }
          >
          {/* The landing screen is where a newcomer arrives, so it opens with the README's own
              "Start here" block: one heading, one Lesson 1 link, one plain-English line. Once Lesson 1
              is verified the same block closes to a single line. */}
          {/* Both intro cards are a desktop landing: on a phone they are a screen and a half of
              reading before the paragraph a learner opened the lesson for. The tour still greets a
              first-time phone visitor inside the runner, and Home keeps the same doors. */}
          {activeTab === 'tab-pyodide' && !startHereDismissed && (
            <div className="hidden md:block">
              <StartHereCard
                lessonOneVerified={!!verifiedLessons['P.1']}
                onDismiss={() => setStartHereDismissed(true)}
                onStartLesson={() => {
                  // The reading link leaves for GitHub; this button stays and puts Lesson 1 under the
                  // cursor, so the two doors are never confused for each other. `openLesson` also
                  // handles the case where P.1 was already the prop but the reader had browsed away.
                  openLesson('P.1');
                }}
              />
            </div>
          )}
          {/* The story, once, on the landing screen and never over the editor. It carries the one
              sentence a first-timer needs before their first Run: the red is the starter, not them. */}
          {activeTab === 'tab-pyodide' && !storySeen && !verifiedLessons['P.1'] && (
            <div className="hidden md:block">
              <StoryCard
                onStartLesson={() => {
                  markStorySeen();
                  setStorySeen(true);
                  openLesson('P.1');
                }}
                onDismiss={() => {
                  markStorySeen();
                  setStorySeen(true);
                }}
              />
            </div>
          )}
          {hasTierGuide(activeTab) && (
            <SimulatorTierBanner
              tabId={activeTab}
              activeTierPass={activeTierPass}
              onSelectTierPass={setActiveTierPass}
            />
          )}

          {renderTab(activeTab, workbenchTabContext)}
          </React.Suspense>
        </main>
        </CompactChromeContext.Provider>
      </div>

      {/* The new-learner guide. Mounted only while open, and lazily: a first visit does not pay
          for fourteen drawn panels until the learner asks for the tour. */}
      {!CAPTURE_MODE && isLearnerGuideOpen && (
        <React.Suspense fallback={null}>
          <LearnerGuideLazy
            onClose={() => setIsLearnerGuideOpen(false)}
            onNavigate={openTabFromHome}
            onWalkthrough={() => {
              setWalkthroughScope(null);
              setIsLearnerGuideOpen(false);
              setIsFeatureWalkthroughOpen(true);
            }}
          />
        </React.Suspense>
      )}

      {/* The tooltip walkthrough: General settings opens the full walk; the header's Tour button
          scopes the same card to the tab it was pressed on. */}
      {!CAPTURE_MODE && isFeatureWalkthroughOpen && (
        <React.Suspense fallback={null}>
          <FeatureWalkthroughLazy
            key={walkthroughScope ?? 'all'}
            scopeTab={walkthroughScope ?? undefined}
            onClose={() => {
              setIsFeatureWalkthroughOpen(false);
              setWalkthroughScope(null);
            }}
            onPeekTab={peekWalkthroughTab}
            onNavigate={openTabFromHome}
          />
        </React.Suspense>
      )}

      {/* Cheat sheet modal */}
      <CheatSheetModal
        isOpen={isCheatSheetOpen}
        onClose={() => setIsCheatSheetOpen(false)}
        onReplayTour={requestTour}
      />

      {/* `?`: which key does what, from the one table in `src/shortcuts.ts`. */}
      <ShortcutsModal isOpen={isShortcutsOpen} onClose={() => setIsShortcutsOpen(false)} />

      {/* ⌘K / ⌘P / ⌘⇧F. Rendered last so it sits above every panel, and only mounted while open. */}
      {paletteOverlay}
        {reviewOverlay}

      {/* Export Progress Portfolio Modal */}
      {isPortfolioModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="bg-panel border border-line rounded-xl max-w-2xl w-full p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-line-soft pb-3">
              <div>
                <h2 className="text-base font-bold text-ink">
                  Export Verified Progress &amp; Portfolio Certificate (`.md`)
                </h2>
                <p className="text-xs text-muted mt-0.5">
                  Save your completed Python lessons and roadmap milestones as a portable Markdown certificate for your GitHub profile or study log.
                </p>
              </div>
              <button
                onClick={() => setIsPortfolioModalOpen(false)}
                className="p-1.5 rounded-lg text-muted hover:text-ink bg-canvas border border-line cursor-pointer"
                aria-label="Close export modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <pre
              data-testid="portfolio-markdown-preview"
              className="p-3.5 rounded-lg bg-canvas border border-line-soft font-mono text-xs text-ink whitespace-pre-wrap max-h-80 overflow-y-auto"
            >
              {portfolioMarkdown}
            </pre>

            <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2">
              <button
                onClick={handleCopyPortfolio}
                className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-raise hover:bg-elevate text-ink border border-line flex items-center gap-1.5 cursor-pointer"
              >
                {portfolioCopied ? <Check className="w-3.5 h-3.5 text-emerald" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{portfolioCopied ? 'Copied to Clipboard' : 'Copy Markdown'}</span>
              </button>
              <button
                onClick={handleDownloadPortfolioFile}
                data-testid="btn-download-portfolio-md"
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-emerald hover:bg-emerald-strong text-inverse flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download mechalab-progress-portfolio.md</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {accountPanel}

      {/* What the last verification earned. It never takes focus and never blocks the editor, and
          its source is the ledger write that just happened — not a replay of the whole ledger. */}
      {/* One stack for the whole app. The cards are the app's own, the queue and the live region are
          sonner's, and its position is per-toast so the pass card can sit bottom-centre while an
          award sits in the corner. */}
      <Toaster
        position="bottom-right"
        closeButton={false}
        visibleToasts={2}
        offset={{ bottom: 80, right: 16 }}
        mobileOffset={{ bottom: 96 }}
      />

      {/* Focus mode hides every control that would offer a different task, so the way out has to be
          on screen itself: one pill, and Escape doing the same thing. */}
      {focus && (
        <div className="fixed bottom-4 right-4 z-50 flex items-center gap-1.5">
          {/* The header is hidden in focus, so the mute travels with the way out: a mute you cannot
              reach is not one click away. The pill variant is the button only — no panel over the
              work — and it reads the same store as the header's control. */}
          <React.Suspense fallback={null}>
            <SoundControlLazy variant="pill" />
          </React.Suspense>
          <button
            type="button"
            data-testid="btn-focus-pill"
            onClick={() => setFocusOn(setFocus(false))}
            title="Leave focus mode (Esc)"
            aria-keyshortcuts="Escape"
            className="flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[11.5px] font-semibold shadow-lg"
            style={{
              borderColor: 'var(--border-strong)',
              backgroundColor: 'var(--panel)',
              color: 'var(--accent)',
            }}
          >
            <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
            Focus · Esc to leave
          </button>
        </div>
      )}

      <StudyTips suppressed={isFeatureWalkthroughOpen} />

      <SiteFooter onOpenIntro={() => openPage('intro')} />
    </div>
  );
};

export default App;
