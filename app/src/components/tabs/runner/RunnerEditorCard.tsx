import { lazy, Suspense, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ChevronDown, ChevronRight, ChevronUp, Columns2, FileCode2, Lock, Settings2 } from 'lucide-react';
import type { PythonEditorHandle } from '../../PythonEditor';
import { RunVerdict } from './RunVerdict';
import { SelfDoneChecklist } from './SelfDoneChecklist';
import { EditorGoalCard } from './EditorGoal';
import { EditorPaneBody } from './EditorPaneBody';
import { EditorSettingsPanel } from './EditorSettingsPanel';
import { resultTabMeta } from './resultTabMeta';
import {
  EDITOR_SETTINGS_EVENT,
  readEditorSettings,
  writeEditorSettings,
} from '../../../editor/editorSettings';
import { readBlockSettings } from '../../../pythonBlocks/settings.ts';
import { MAIN_FILE_NAME, type LessonFile } from '../../../lessonFiles';
import {
  EDITOR_TAB_DRAG_TYPE,
  MAX_PANES,
  isSplit,
  showView,
  slotFor,
  splitPane,
  viewsForLayout,
  visibleViews,
  type EditorPanes,
  type EditorView,
} from '../../../editorPanes';
import type { WorkspaceLayout } from '../../../workspaceLayout';
import type { AnalysisSession } from '../../../analysisClient';
import type { HarnessGate } from '../../../harnessGrading';
import type { PredictGate } from './usePredictGate';
import { vimModeLabel as vimModeLabelFor } from '../../../vimMode';

/**
 * Views that are instruments rather than reports on the last run. They are the tools rail's list;
 * a future view defaults to the checks rail, and moving it here is one line. Order still follows
 * the surface's own view order, so a preset can put Study first without changing this set.
 */
const TOOL_VIEWS = new Set<EditorView>(['workflow', 'robot', 'calculator', 'study']);

// Axis, Add, Swap and Close only exist after a split, so the arrangement is a second lazy boundary.
const EditorPaneArrangement = lazy(() =>
  import('./EditorPaneArrangement').then((module) => ({ default: module.EditorPaneArrangement }))
);

/** Which surface the card is on, and what that surface may show. */
interface EditorSurface {
  panelRef: RefObject<HTMLDivElement | null>;
  phoneCode: boolean;
  editorShown: boolean;
  /** The preset in force shows the run's results, so its tabs and panes belong on screen. */
  resultsAllowed: boolean;
  /** False on the phone's Lesson surface: the editor is hidden but stays mounted once opened. */
  phoneEditorVisible: boolean;
  isPhone: boolean;
  deferPhoneEditor: boolean;
  /** The preset in force where the card belongs to one; a lesson-less surface has no preset. */
  layout?: WorkspaceLayout;
}

/** The text in the editor, its writer, the files it may open, and the editor's own settings. */
interface EditorDraft {
  code: string;
  commitCode: (next: string) => void;
  mainEditorRef: RefObject<PythonEditorHandle | null>;
  helperEditorRef: RefObject<PythonEditorHandle | null>;
  helperFiles: LessonFile[];
  openHelper: string | null;
  onOpenHelper: (name: string | null) => void;
  pendingJump: { file: string; line: number; lesson: string } | null;
  onClearJump: () => void;
  symbolMiss: string | null;
  sliderCount: number;
  vim: { on: boolean; mode: string; onMode: (mode: string) => void };
  lesson: { id: string; question: string; goal: string; requirements: string[] };
  onSliderCommit: () => void;
  /** Null in a workspace with no interpreter to ask; the free-study editor has no lesson files. */
  getAnalysis?: () => AnalysisSession | null;
  onGoToDefinition?: (name: string) => void;
  onRunCell?: (line: number) => void;
  /** Absent where nothing can stop at a line, so the gutter offers no dot it cannot honour. */
  breakpoints?: {
    entries: { line: number; condition: string }[];
    onToggle: (line: number) => void;
    onMoved: (entries: { line: number; condition: string }[]) => void;
  };
  /** The test bridge id for the main editor; the runner's is `editor-main`. */
  editorTestId?: string;
}

/** The editor's panes and the arrangement they are drawn in. */
interface EditorPaneSet {
  value: EditorPanes;
  /** Write the arrangement. Everything else about the panes is a view of `value`. */
  onPanes: (next: EditorPanes) => void;
}

/** What the last run said, as the verdict and the gate's lead line read it. */
interface EditorRun {
  isRunning: boolean;
  passStatus: Parameters<typeof RunVerdict>[0]['passStatus'];
  harnessResult: HarnessGate | null;
  asksForFinish: boolean;
  /** The line the Trace tab is on, so the code keeps that line marked while the tab is open. */
  traceLine?: number | null;
  /** The line Python failed on, marked red with a quiet note above it. */
  errorLine?: { line: number; message: string } | null;
}

/** The regions laid out inside the card but owned by the caller. */
interface EditorSlots {
  toolbar: ReactNode;
  feedback: ReactNode;
  actualOutputPane: ReactNode;
  expectedOutputPane: ReactNode;
  casesPane?: ReactNode;
  workflowPane: ReactNode;
  /** The breakpoint list, as a pane beside the code (`runner/BreakpointPanel.tsx`). */
  breakpointsPane?: ReactNode;
  tracePane?: ReactNode;
  robotPane?: ReactNode;
  studyPane?: ReactNode;
}

/** The other workbench, when this document is shared. */
interface EditorCollab {
  coEdit: { lesson: string; remote: number } | null;
  collabNotice: string | null;
  peerLabel: string | null | undefined;
}

interface RunnerEditorCardProps {
  surface: EditorSurface;
  draft: EditorDraft;
  panes: EditorPaneSet;
  /** The prediction gate, where the surface has one: the free-study editor has nothing to predict. */
  gate?: PredictGate;
  run: EditorRun;
  slots: EditorSlots;
  collab: EditorCollab;
  onClosePredict?: () => void;
  /** The next lesson after a verified pass, offered in the header while the win is fresh. */
  nextChapter?: { label: string; title: string; onOpen: () => void } | null;
  /**
   * The result views this surface really has. The runner offers all four; the studio offers the run
   * output alone, because it has no expected output, no prediction and no lesson workflow.
   */
  resultViews?: EditorView[];
  /**
   * The self-done checklist's own inputs, not a node: the card renders it beside the pass mark, and the
   * tab passes the three facts the checklist needs instead of building its markup.
   */
  selfDone?: { lessonId: string; marked: boolean; onChange: (next: boolean) => void };
}

/**
 * Code editor: a small project, not a scratch pad. `main.py` is the learner's; a helper the lesson
 * imports is a second, locked tab whose text is the module Pyodide loads.
 *
 * One body, up to two panes (`editorPanes.ts`). Every view stays mounted and a pane that is not
 * showing is `display:none`: that is what keeps exactly one `pre-actual-stdout` on the page, so the
 * last run can be read without selecting its tab. `order` follows the slots, which is what lets an
 * arrangement opened on an output read left to right.
 */
export function RunnerEditorCard(props: RunnerEditorCardProps) {
  const {
    panelRef,
    phoneCode,
    editorShown,
    resultsAllowed,
    phoneEditorVisible,
    isPhone,
    deferPhoneEditor,
    layout,
  } = props.surface;
  const {
    code,
    commitCode,
    mainEditorRef,
    helperEditorRef,
    helperFiles,
    openHelper,
    onOpenHelper,
    pendingJump,
    onClearJump,
    symbolMiss,
    sliderCount,
    vim: { on: vimOn, mode: vimMode, onMode: onVimMode },
    lesson: { id: lessonId, question: writeQuestion, goal: lessonGoal, requirements: lessonRequirements },
    onSliderCommit,
    getAnalysis,
    onGoToDefinition,
    onRunCell,
    breakpoints,
    editorTestId = 'editor-main',
  } = props.draft;
  /** The badge's word, from the mode the editor is reading keys in. */
  const vimModeLabel = vimModeLabelFor(vimMode);
  const { value: panes, onPanes } = props.panes;
  // Study and Read open folded: their job is the reading, and the editor is one press away. Write
  // and Debug open the body because those presets exist for typing and for reading a failure. A
  // phone's Code surface is the exception: there the editor is the whole task.
  //
  // A desktop learner who chose Visual is the other exception. Blocks are not a phone-only face:
  // remembering Visual and then being handed a folded card on the next visit made the choice look
  // forgotten, so a stored `visual` opens the body with it in front.
  const startsFolded = (preset: WorkspaceLayout | null | undefined, phone: boolean) =>
    // Folded is the reading answer: Study and Read hand the screen to the text on a desktop, and a
    // phone hands it to the lesson everywhere. Opening those surfaces unfolded also paints the
    // editor's tokens at first paint, and the light theme's token colours do not clear the 4.5:1
    // contrast floor (the Lighthouse audit caught exactly that) - so the default stays folded, and
    // the learner who wants the code presses Expand or the shortcut.
    (preset === 'study' || preset === 'read') && !phone && readBlockSettings().mode !== 'visual';
  const [bodyCollapsed, setBodyCollapsed] = useState(startsFolded(layout, isPhone));
  const [editorSettingsOpen, setEditorSettingsOpen] = useState(false);
  const [editorTooltips, setEditorTooltips] = useState(() => readEditorSettings().tooltips);
  const settingsButtonRef = useRef<HTMLButtonElement>(null);
  const closeEditorSettings = () => {
    setEditorSettingsOpen(false);
    settingsButtonRef.current?.focus();
  };
  // Escape belongs to the open panel before any page-level shortcut: the panel is a disclosure,
  // and closing it must put focus back on the door that opened it.
  useEffect(() => {
    if (!editorSettingsOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      closeEditorSettings();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [editorSettingsOpen]);
  // Runner lessons and Free study can both be mounted: a change in one editor's menu reaches the
  // other through the same event the preference writes, rather than leaving two surfaces disagreeing.
  useEffect(() => {
    const refresh = () => setEditorTooltips(readEditorSettings().tooltips);
    window.addEventListener(EDITOR_SETTINGS_EVENT, refresh);
    return () => window.removeEventListener(EDITOR_SETTINGS_EVENT, refresh);
  }, []);
  useEffect(() => {
    setBodyCollapsed(startsFolded(layout, isPhone));
  }, [layout, isPhone]);
  // Opening the trace from More is a request for the editor body even when Study folded it.
  useEffect(() => {
    if (visibleViews(panes).includes('trace')) setBodyCollapsed(false);
  }, [panes]);
  /** The prediction gate and the result views this surface has; read before `shownViews` uses them. */
  const {
    gate,
    onClosePredict,
    nextChapter,
    resultViews: declaredResultViews,
  } = props;
  // A held run is a question that has to be visible. Study opens folded, but the gate lives in the
  // body: a Run that opens it must not leave the learner with an invisible question and a held run.
  useEffect(() => {
    if (gate?.holding) setBodyCollapsed(false);
  }, [gate?.holding]);
  /**
   * What the editor body shows right now.
   *
   * The stored arrangement is the learner's, but a preset still owns the regions: Write has no
   * results, so an output tab there would be a door into a hidden room. In that preset the body
   * falls back to the editor and the stored tab comes back with Study, which is why this is derived
   * here rather than written back to the store.
   */
  /**
   * The result views this preset allows. A preset owns the region (Read has no results, Write has
   * Predict and Workflow but no run output), and the stored arrangement is still the learner's: a
   * view the preset forbids is not shown and is not written away, so it comes back with Study.
   */
  const baseResultViews =
    declaredResultViews ??
    ['requirements', 'predict', 'actual', 'expected', 'cases', 'workflow', 'breakpoints', 'trace', 'calculator', 'study'];
  // The Robot tab exists only where the lesson has a robot reading; every other lesson keeps the
  // same strip. It is a normal result view, so a split can put it beside the code.
  const resultViews: EditorView[] =
    props.slots.robotPane && !baseResultViews.includes('robot')
      ? [...baseResultViews, 'robot']
      : baseResultViews;
  const allowedViews: EditorView[] = layout
    ? viewsForLayout(layout)
    : resultsAllowed
      ? resultViews
      : [];
  const shownViews = new Set<EditorView>(
    visibleViews(panes).filter((view) => view === 'main' || allowedViews.includes(view))
  );
  /** Every view on screen, in slot order: the pane strip and the body read the same list. */
  const views = visibleViews(panes);
  /** A split only when two or more views are really on screen. */
  const paneSplit = allowedViews.length > 0 && isSplit(panes) && shownViews.size > 1;
  /** The helper the strip names, from the file the tab picked. */
  const openHelperFile = helperFiles.find((file) => file.name === openHelper) ?? null;
  /** One writer for every tab press and every arrangement control below. */
  const onShowView = (view: EditorView) => {
    setBodyCollapsed(false);
    onPanes(showView(panes, view));
  };
  const { isRunning, passStatus, harnessResult, asksForFinish, traceLine } = props.run;
  /** A result tab released over the body opens in a pane; a full body swaps the focused one. */
  const onDropView = (view: EditorView) => {
    setBodyCollapsed(false);
    if (slotFor(panes, view) !== null) {
      onPanes(showView(panes, view));
      return;
    }
    onPanes(panes.views.length < MAX_PANES ? splitPane(panes, view, allowedViews) : showView(panes, view));
  };
  // A failure is read in the traceback that sits under the panes. Study still opens folded, but a
  // red verdict is the one moment the body must come to the learner rather than wait to be found.
  useEffect(() => {
    if (passStatus === 'untested' || passStatus === 'passed') return;
    setBodyCollapsed(false);
  }, [passStatus]);
  const { toolbar, feedback } = props.slots;
  // A preset owns a bounded workbench; a lesson-less surface such as the studio lets its card size
  // itself to its content. Only a bounded body may make its panes shrink and scroll inside it.
  const boundedBody = layout !== undefined;
  /** The tabs this surface can draw, in its order, split into the two rails they belong to. */
  const visibleResultViews = resultViews.filter(
    (view) =>
      allowedViews.includes(view) &&
      (view !== 'requirements' || lessonRequirements.length > 0)
  );
  const checkViews = visibleResultViews.filter((view) => !TOOL_VIEWS.has(view));
  const toolViews = visibleResultViews.filter((view) => TOOL_VIEWS.has(view));

  /** One tab, whether it opens a report or a tool. The active state is a pill, not an underline. */
  const resultTab = (view: EditorView) => {
    const selected = shownViews.has(view);
    const meta = resultTabMeta(view);
    return (
      <button
        key={view}
        role="tab"
        aria-selected={selected}
        data-testid={`editor-tab-${view}`}
        title={`${meta.title} — drag this tab onto the editor to split it`}
        draggable
        onDragStart={(event) => {
          event.dataTransfer.setData(EDITOR_TAB_DRAG_TYPE, view);
          event.dataTransfer.effectAllowed = 'copy';
        }}
        onClick={() => onShowView(view)}
        // Predict has its own fixed button in the phone bar; its tab would take the width that
        // keeps Run output and Expected on screen.
        className={`flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border px-2 py-1 font-mono text-[12px] transition-colors ${
          selected
            ? 'border-accent/25 bg-accent/10 text-accent shadow-sm'
            : 'border-transparent text-muted hover:border-line-soft hover:bg-raise hover:text-body'
        } ${view === 'predict' ? 'hidden md:flex' : ''}`}
      >
        {meta.icon}
        {meta.label}
      </button>
    );
  };

  return (
    <div
      ref={panelRef}
      id="python-runner-editor"
      data-testid="editor-panel"
      data-tour="editor"
      // The phone's Code surface is the one place the editor may take the theme's taller frame
      // (`index.css`), and 16 px is the size a phone keyboard will not zoom on.
      data-phone-code={phoneCode ? '1' : undefined}
      // Read hides the editor rather than shrinking it: a traceback is what that preset is for. On a
      // phone's Lesson surface it is hidden too, and kept mounted once opened so a switch back is
      // instant.
      style={{ display: editorShown && phoneEditorVisible ? undefined : 'none' }}
      className="bg-panel border border-line rounded-xl overflow-hidden scroll-mt-4 shadow-[var(--shadow-sm)]"
    >
      <div className="bg-canvas border-b border-line-soft">
        <div className="px-3 pb-1.5 pt-1.5">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <div role="tablist" aria-label="Editor files" className="flex min-w-0 flex-wrap items-center gap-1">
              <button
                role="tab"
                aria-selected={openHelper === null && shownViews.has('main')}
                data-testid="editor-tab-main"
                title="main.py — F12 on a name jumps to the line that defines it"
                onClick={() => {
                  onClearJump();
                  onOpenHelper(null);
                  onShowView('main');
                }}
                className={`flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border px-2 py-1 font-mono text-[12px] transition-colors ${
                  openHelper === null && shownViews.has('main')
                    ? 'border-accent/30 bg-panel text-accent shadow-sm'
                    : 'border-line-soft bg-panel/55 text-muted hover:bg-panel hover:text-body'
                }`}
              >
                <FileCode2 className="hidden h-3 w-3 sm:block" aria-hidden="true" />
                {MAIN_FILE_NAME}
              </button>
              {helperFiles.map((file) => (
                <button
                  key={file.name}
                  role="tab"
                  aria-selected={openHelper === file.name && shownViews.has('main')}
                  data-testid={`editor-tab-${file.name}`}
                  onClick={() => {
                    onClearJump();
                    onOpenHelper(file.name);
                    onShowView('main');
                  }}
                  title={`${file.name} is read-only: it is the module the checks import. F12 on a name jumps to its definition.`}
                  className={`flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border px-2 py-1 font-mono text-[12px] transition-colors ${
                    openHelper === file.name && shownViews.has('main')
                      ? 'border-accent/30 bg-panel text-accent shadow-sm'
                      : 'border-line-soft bg-panel/55 text-muted hover:bg-panel hover:text-body'
                  }`}
                >
                  <Lock className="hidden h-3 w-3 sm:block" aria-hidden="true" />
                  {file.name}
                </button>
              ))}
            </div>

            {/* The card's own controls, deliberately outside both tablists: they are properties of
                the body, not tabs, and they wrap below the files rather than squeezing a rail into
                one tab per line on a phone. */}
            <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1.5">
              <span className="min-w-0 max-w-full truncate whitespace-nowrap font-mono text-[11px] tabular-nums text-faint">
                {symbolMiss ? (
                  <span role="status" data-testid="symbol-miss" style={{ color: 'var(--muted)' }}>
                    no definition for <code style={{ color: 'var(--accent)' }}>{symbolMiss}</code>
                  </span>
                ) : openHelperFile ? (
                  `${openHelperFile.content.split('\n').length} lines · read-only`
                ) : (
                  // On a phone the count costs the strip the width of a tab, so it steps aside
                  // there; a symbol miss and a read-only helper still say their piece.
                  <span className="hidden sm:inline">
                    {`${code.split('\n').length} lines${sliderCount ? ` · ${sliderCount} slider${sliderCount === 1 ? '' : 's'}` : ''}`}
                  </span>
                )}
                {/* Which mode is reading the keys. A live region, not decoration: with Vim on, a
                    keystroke that does nothing is correct behaviour, and this is the only place the
                    screen says which mode it is correct in. */}
                {vimOn && (
                  <span
                    role="status"
                    data-testid="vim-mode"
                    title="The mode the editor is reading keys in — Escape for NORMAL, i for INSERT"
                    className="ml-2 rounded border px-1.5 py-0.5 text-[11px] font-semibold tracking-[0.08em]"
                    style={{ borderColor: 'var(--border)', color: 'var(--accent)' }}
                  >
                    {vimModeLabel}
                  </span>
                )}
              </span>
              <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                <button
                  ref={settingsButtonRef}
                  type="button"
                  data-testid="btn-editor-settings"
                  aria-expanded={editorSettingsOpen}
                  aria-controls="editor-settings-panel"
                  aria-label="Python runner editor settings"
                  title="Python runner editor settings — put the hover cards away, and keep the rest of the editor"
                  onClick={() =>
                    editorSettingsOpen ? closeEditorSettings() : setEditorSettingsOpen(true)
                  }
                  className={`flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border px-2 font-mono text-[12px] transition-colors ${
                    editorSettingsOpen
                      ? 'border-accent/50 bg-accent-soft text-accent'
                      : 'border-line-soft bg-panel text-body hover:border-accent/40 hover:text-accent'
                  }`}
                >
                  <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Settings</span>
                </button>
                {allowedViews.length > 0 && (
                  <>
                    {!paneSplit ? (
                      <button
                        type="button"
                        data-testid="btn-pane-split"
                        aria-label="Split the editor into panes"
                        title="Split the editor: a second pane beside this one"
                        onClick={() => onPanes(splitPane(panes, undefined, allowedViews))}
                        className="flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-line-soft bg-panel px-2 font-mono text-[12px] text-body transition-colors hover:border-accent/40 hover:text-accent"
                      >
                        <Columns2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span className="hidden sm:inline">Split</span>
                      </button>
                    ) : (
                      <Suspense fallback={null}>
                        <EditorPaneArrangement panes={panes} onPanes={onPanes} candidates={allowedViews} />
                      </Suspense>
                    )}
                    <button
                      type="button"
                      data-testid="btn-toggle-editor"
                      aria-expanded={!bodyCollapsed}
                      aria-controls="editor-panes-body"
                      aria-label={bodyCollapsed ? 'Expand editor and goal' : 'Collapse editor and goal'}
                      title={bodyCollapsed ? 'Expand the editor and the goal' : 'Collapse the editor and the goal'}
                      onClick={() => setBodyCollapsed((open) => !open)}
                      className="flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-line-soft bg-panel px-1.5 font-mono text-[12px] text-muted transition-colors hover:border-accent/40 hover:text-accent"
                    >
                      {bodyCollapsed ? (
                        <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span className="hidden sm:inline">{bodyCollapsed ? 'Expand' : 'Collapse'}</span>
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Two rails, one row of files. Reports and instruments are different questions, and with
              more tools arriving the split is the part that scales: Checks can keep growing without
              pushing Study out of reach, and a new tool is one entry in TOOL_VIEWS. Each rail is its
              own tablist because a tablist may only own tabs; labels sit beside them, never inside.
              Both rails wrap rather than scroll, so every view stays on screen at 390 px. */}
          {allowedViews.length > 0 && (
            <div
              data-testid="editor-viewbar"
              className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 border-t border-line-soft pt-1.5"
            >
              {checkViews.length > 0 && (
                <div className="contents sm:flex sm:min-w-0 sm:flex-1 sm:flex-wrap sm:items-center sm:gap-x-2 sm:gap-y-1">
                  <span className="hidden shrink-0 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-faint sm:inline">
                    Checks
                  </span>
                  <div
                    role="tablist"
                    aria-label="Editor checks"
                    className="contents sm:flex sm:min-w-0 sm:max-w-full sm:flex-wrap sm:items-center sm:gap-1"
                  >
                    {checkViews.map(resultTab)}
                  </div>
                </div>
              )}
              {checkViews.length > 0 && toolViews.length > 0 && (
                <span aria-hidden="true" className="hidden h-4 w-px shrink-0 bg-line sm:block" />
              )}
              {toolViews.length > 0 && (
                <div className="contents sm:flex sm:min-w-0 sm:flex-wrap sm:items-center sm:gap-x-2 sm:gap-y-1">
                  <span className="hidden shrink-0 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-faint sm:inline">
                    Tools
                  </span>
                  <div
                    role="tablist"
                    aria-label="Editor tools"
                    className="contents sm:flex sm:min-w-0 sm:max-w-full sm:flex-wrap sm:items-center sm:gap-1"
                  >
                    {toolViews.map(resultTab)}
                  </div>
                </div>
              )}
            </div>
          )}
          {editorSettingsOpen && (
            <EditorSettingsPanel
              tooltips={editorTooltips}
              onTooltips={(on) => {
                const next = writeEditorSettings({ tooltips: on });
                setEditorTooltips(next.tooltips);
              }}
              onClose={closeEditorSettings}
            />
          )}
        </div>
        {/* The run controls live in the editor's own header: a learner's eyes are in the code, and
            crossing the screen to press Run was the one trip this card can save. Read hides this
            header, so the toolbar falls back to the top of the page there. Its own row, because a
            toolbar sharing a row with four tabs was what pushed this header to 175 px - more than
            the editor it sits above. */}
        {editorShown && (
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-t border-line-soft px-3 pb-1.5 pt-1.5">
            <RunVerdict passStatus={passStatus} harnessResult={harnessResult} />
            {passStatus === 'passed' && props.selfDone && (
              <SelfDoneChecklist {...props.selfDone} />
            )}
            {passStatus === 'passed' && nextChapter && (
              <button
                type="button"
                data-testid="btn-next-chapter"
                title={nextChapter.title}
                onClick={nextChapter.onOpen}
                className="flex min-h-8 shrink-0 items-center gap-1 rounded border border-emerald/50 bg-emerald/10 px-2 py-1 font-mono text-[12px] font-bold text-emerald hover:bg-emerald/20 cursor-pointer"
              >
                {nextChapter.label}
                <ChevronRight className="h-3 w-3" aria-hidden="true" />
              </button>
            )}
            <div className="ml-auto flex min-w-0 items-center gap-2">{toolbar}</div>
          </div>
        )}
      </div>
      {/* Write hides the prose, so the question it asks is printed here as the one comment a Python
          file would carry. The task is read from the starter's marked functions, in plain text, and
          the word "Question:" is visible: a beginner should not have to decode backticks to know
          what the file is for. Read-only. */}
      {!bodyCollapsed && layout === 'write' && writeQuestion && (
        <p
          data-testid="write-question"
          className="border-b border-line-soft bg-canvas px-3 py-2 font-mono text-[11.5px] leading-relaxed text-muted"
        >
          <span className="font-semibold text-accent"># Question:</span> {writeQuestion}
        </p>
      )}
      {/* The lesson's own goal as the comment the file would carry, before the first line of code.
          It gives the starter a direction without changing a byte of the starter: drafts, checks
          and the learner's undo history all still compare against exactly the text the lesson ships. */}
      {/* The goal belongs to the editor, so the editor's one disclosure owns it too: collapsed, the
          card keeps its header and hides the goal with the body rather than leaving a paragraph
          floating above a closed pane. Styled as the micro lessons ask a question — a label, a
          readable prompt, then the requirements as answers, not a mono comment block. */}
      {editorShown && lessonGoal && !bodyCollapsed && (
        <div data-testid="editor-goal" className="border-b border-line-soft p-3">
          <EditorGoalCard goal={lessonGoal} />
        </div>
      )}
      <EditorPaneBody
        panes={panes}
        onPanes={onPanes}
        views={views}
        shownViews={shownViews}
        allowedViews={allowedViews}
        collapsed={bodyCollapsed}
        boundedBody={boundedBody}
        isPhone={isPhone}
        deferPhoneEditor={deferPhoneEditor}
        draft={props.draft}
        gate={gate}
        requirements={lessonRequirements}
        asksForFinish={asksForFinish}
        running={isRunning}
        slots={props.slots}
        collab={props.collab}
        onClosePredict={onClosePredict}
        onDropView={onDropView}
        runLine={shownViews.has('trace') ? traceLine ?? null : null}
        errorLine={props.run.errorLine}
        tooltipsEnabled={editorTooltips}
      />
      {!bodyCollapsed && feedback}
    </div>
  );
}
