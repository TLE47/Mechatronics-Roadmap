import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Check, ChevronDown, Search, X } from 'lucide-react';
import {
  PATH_GROUPS,
  buildLearningPath,
  filterPathLessons,
  pathDistricts,
  pathSummary,
  shortLessonId,
  stateLabel,
  type PathDistrict,
  type PathGroup,
  type PathNode,
} from '../../learningPath.ts';
import { readPathMemory, rememberPath } from '../../learningPathScroll.ts';
import { readLastLessonId } from '../../lastLesson.ts';
import { parseInline } from '../../readerMarkdown';
import { MathView } from '../MathView';
import './learningPath.css';

interface LearningPathPageProps {
  verified: Record<string, boolean>;
  onStartLesson: (lessonId: string) => void;
  onOpenRunner: () => void;
}

interface PartEntry {
  district: PathDistrict;
  index: number;
  lessons: PathNode[];
}

interface GroupSection {
  group: PathGroup;
  parts: PartEntry[];
}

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

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** The goal's inline marks (`**bold**`, code, maths) in plain list typography. */
function goalRuns(text: string, keyPrefix: string): React.ReactNode[] {
  return parseInline(text).map((run, index) => {
    const key = `${keyPrefix}${index}`;
    switch (run.k) {
      case 'code':
        return <code key={key}>{run.v}</code>;
      case 'strong':
        return <strong key={key}>{goalRuns(run.v, `${key}-`)}</strong>;
      case 'em':
        return <em key={key}>{goalRuns(run.v, `${key}-`)}</em>;
      case 'u':
        return <u key={key}>{goalRuns(run.v, `${key}-`)}</u>;
      case 'link':
        return <React.Fragment key={key}>{goalRuns(run.v, `${key}-`)}</React.Fragment>;
      case 'math':
        return <MathView key={key} math={run.v} className="lp-math" />;
      default:
        return <React.Fragment key={key}>{run.v}</React.Fragment>;
    }
  });
}

/** The row's goal line. Hidden for module rows whose goal only repeats the title. */
function GoalLine({ lesson }: { lesson: PathNode['lesson'] }) {
  const goal = lesson.goal.trim();
  if (!goal) return null;
  if (lesson.track === 'modules' && lesson.title.trim().startsWith(goal)) return null;
  return <span className="lp-goal">{goalRuns(lesson.goal, 'goal')}</span>;
}

const LessonRow: React.FC<{
  node: PathNode;
  total: number;
  showPart?: boolean;
  onOpen: (lessonId: string) => void;
}> = ({ node, total, showPart = false, onOpen }) => {
  const { lesson } = node;
  const checks = lesson.instructorTestSummary.length;
  return (
    <li className="lp-entry">
      <button
        type="button"
        className="lp-row"
        data-testid={`lp-lesson-${lesson.id}`}
        data-state={node.state}
        data-district={node.district}
        onClick={() => onOpen(lesson.id)}
      >
        <span className="sr-only">
          {`Lesson ${node.index} of ${total}: ${lesson.title}. ${node.districtLabel}. ${stateLabel(node.state)}. ${node.action.label}.`}
        </span>
        <span className="lp-rail" aria-hidden="true">
          <span className="lp-stop">{node.state === 'completed' && <Check strokeWidth={3.4} />}</span>
        </span>
        <span className="lp-index" aria-hidden="true">
          {node.index}
        </span>
        <span className="lp-id" aria-hidden="true">
          {shortLessonId(lesson)}
        </span>
        <span className="lp-main" aria-hidden="true">
          <span className="lp-name">{lesson.title}</span>
          <GoalLine lesson={lesson} />
          <span className="lp-meta">
            <span className="lp-state" data-state={node.state}>
              {stateLabel(node.state)}
            </span>
            {checks > 0 && (
              <>
                <span className="lp-dot" aria-hidden="true">
                  ·
                </span>
                <span>
                  {checks} {checks === 1 ? 'check' : 'checks'}
                </span>
              </>
            )}
            {node.tier !== null && (
              <>
                <span className="lp-dot" aria-hidden="true">
                  ·
                </span>
                <span>Tier {node.tier}</span>
              </>
            )}
            {showPart && (
              <>
                <span className="lp-dot" aria-hidden="true">
                  ·
                </span>
                <span>{node.districtLabel}</span>
              </>
            )}
          </span>
        </span>
        <span className="lp-go" aria-hidden="true">
          {node.action.short}
          <ArrowRight />
        </span>
      </button>
    </li>
  );
};

export const LearningPathPage: React.FC<LearningPathPageProps> = ({
  verified,
  onStartLesson,
  onOpenRunner,
}) => {
  const [query, setQuery] = useState(() => readPathMemory().query);
  const [tocOpen, setTocOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const lastLessonId = useMemo(() => readLastLessonId(), []);
  const nodes = useMemo(
    () => buildLearningPath({ verified, lastLessonId }),
    [verified, lastLessonId]
  );
  const summary = useMemo(() => pathSummary(nodes), [nodes]);

  const { groups, parts } = useMemo(() => {
    const districts = pathDistricts(nodes);
    const byDistrict = new Map<string, PathNode[]>();
    for (const node of nodes) {
      const list = byDistrict.get(node.district);
      if (list) list.push(node);
      else byDistrict.set(node.district, [node]);
    }
    let partIndex = 0;
    const builtGroups: GroupSection[] = PATH_GROUPS.map((group) => ({
      group,
      parts: districts
        .filter((district) => district.group === group.id)
        .map((district) => ({
          district,
          index: partIndex++,
          lessons: byDistrict.get(district.key) ?? [],
        })),
    }));
    return { groups: builtGroups, parts: builtGroups.flatMap((section) => section.parts) };
  }, [nodes]);

  const current = useMemo(() => nodes.find((node) => node.state === 'current') ?? null, [nodes]);
  const trimmedQuery = query.trim();
  const searching = trimmedQuery.length > 0;
  const matches = useMemo(
    () => (searching ? filterPathLessons(nodes, trimmedQuery) : []),
    [nodes, searching, trimmedQuery]
  );

  // Back from a lesson returns to where the list was left, search query and all. Two frames let the
  // fonts and layout settle before the offset is applied.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const memory = readPathMemory();
    if (!memory || memory.y <= 0) return;
    let inner = 0;
    let outer = 0;
    outer = window.requestAnimationFrame(() => {
      inner = window.requestAnimationFrame(() => {
        window.scrollTo(0, memory.y);
      });
    });
    return () => {
      window.cancelAnimationFrame(outer);
      window.cancelAnimationFrame(inner);
    };
  }, []);

  const jumpToPart = (index: number) => {
    setTocOpen(false);
    // Wait one tick so the phone's collapsed map stops pushing the list down before measuring.
    window.setTimeout(() => {
      const target = document.getElementById(`lp-part-${index}`);
      if (!target) return;
      target.scrollIntoView({
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
        block: 'start',
      });
      // On a phone the clicked link is now hidden inside the folded map; move focus to the part.
      target.querySelector<HTMLElement>('.lp-part-name')?.focus({ preventScroll: true });
    }, 30);
  };

  const handleOpen = (lessonId: string) => {
    if (typeof window !== 'undefined') {
      rememberPath({ y: window.scrollY, query });
    }
    onStartLesson(lessonId);
  };

  const clearSearch = () => {
    setQuery('');
    searchRef.current?.focus();
  };

  const percent = summary.total > 0 ? Math.round((summary.done / summary.total) * 100) : 0;

  return (
    <div className="lp-root" data-testid="learning-path">
      <header className="lp-header">
        <div className="lp-intro">
          <p className="lp-eyebrow">Lessons</p>
          <h1 className="lp-title">The whole course, in order</h1>
          <p className="lp-sub">
            All {summary.total} lessons in {parts.length} parts. Start at the top or jump to any
            part. Every lesson is open, and each one keeps your verified progress.
          </p>
          <p className="lp-facts">
            <span>
              <strong>{summary.total}</strong> lessons
            </span>
            <span>
              <strong>{parts.length}</strong> parts
            </span>
            <span>
              <strong>{summary.done}</strong> verified
            </span>
          </p>
        </div>

        <aside className="lp-next" aria-label="Your progress">
          <div className="lp-next-top">
            <span className="lp-next-label">Your progress</span>
            <span className="lp-next-percent" aria-hidden="true">
              {percent}%
            </span>
          </div>
          <p className="lp-progress" data-testid="lp-progress">
            {summary.done} of {summary.total} verified
          </p>
          <span className="lp-meter" aria-hidden="true">
            <span className="lp-meter-fill" style={{ width: `${percent}%` }} />
          </span>
          {current ? (
            <>
              <p className="lp-upnext">
                <span className="lp-upnext-label">Up next</span>
                <span className="lp-upnext-title">
                  <strong>{shortLessonId(current.lesson)}</strong> {current.lesson.title}
                </span>
              </p>
              <button
                type="button"
                className="lp-primary"
                data-testid="lp-continue"
                onClick={() => handleOpen(current.lesson.id)}
              >
                {current.action.label}
                <ArrowRight aria-hidden="true" />
              </button>
            </>
          ) : (
            <p className="lp-upnext" data-testid="lp-all-verified">
              <span className="lp-upnext-label">Course complete</span>
              <span className="lp-upnext-title">
                All {summary.total} lessons verified. Pick any lesson below to review it.
              </span>
            </p>
          )}
          <button type="button" className="lp-secondary" onClick={onOpenRunner}>
            Open the workbench
          </button>
        </aside>
      </header>

      <div className="lp-search" role="search" aria-label="Search lessons">
        <label className="sr-only" htmlFor="lp-search-input">
          Search lessons
        </label>
        <div className="lp-search-box">
          <Search aria-hidden="true" />
          <input
            ref={searchRef}
            id="lp-search-input"
            data-testid="lp-search"
            type="search"
            autoComplete="off"
            spellCheck={false}
            placeholder="Search by topic, code or part"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && query) {
                event.preventDefault();
                setQuery('');
              }
            }}
          />
          {query.length > 0 && (
            <button
              type="button"
              className="lp-search-clear"
              data-testid="lp-search-clear"
              aria-label="Clear the search field"
              onClick={clearSearch}
            >
              <X aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      <div className="lp-layout" data-searching={searching ? 'true' : 'false'}>
        {!searching && (
          <aside className="lp-toc" data-open={tocOpen ? 'true' : 'false'}>
            <button
              type="button"
              className="lp-toc-toggle"
              data-testid="lp-toc-toggle"
              aria-expanded={tocOpen}
              aria-controls="lp-course-map"
              onClick={() => setTocOpen((open) => !open)}
            >
              <span>Course map</span>
              <span className="lp-toc-toggle-note">{parts.length} parts</span>
              <ChevronDown aria-hidden="true" />
            </button>
            <nav className="lp-toc-body" id="lp-course-map" aria-label="Course map">
              {groups.map((section) => (
                <div className="lp-toc-section" key={section.group.id}>
                  <p className="lp-toc-group">{section.group.label}</p>
                  <ol className="lp-toc-list">
                    {section.parts.map(({ district, index }) => (
                      <li key={district.key}>
                        <button
                          type="button"
                          className="lp-toc-link"
                          data-testid={`lp-district-${index}`}
                          data-done={district.done === district.count ? 'true' : 'false'}
                          onClick={() => jumpToPart(index)}
                        >
                          <span className="lp-toc-num">
                            {pad2(index + 1)}
                          </span>
                          <span className="lp-toc-name">{district.label}</span>
                          <span className="lp-toc-count">
                            {district.done}/{district.count}
                          </span>
                          <span className="sr-only">
                            {`. Jump to part ${index + 1}: ${district.label}, ${district.done} of ${district.count} verified.`}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ol>
                </div>
              ))}
            </nav>
          </aside>
        )}

        <div className="lp-content">
          {searching ? (
            <section className="lp-results" aria-labelledby="lp-results-title">
              <div className="lp-results-head">
                <h2 id="lp-results-title" data-testid="lp-results-count">
                  {matches.length === 0
                    ? `No lessons match “${trimmedQuery}”`
                    : `${matches.length} ${matches.length === 1 ? 'lesson matches' : 'lessons match'} “${trimmedQuery}”`}
                </h2>
                <button
                  type="button"
                  className="lp-clear"
                  data-testid="lp-clear-search"
                  onClick={clearSearch}
                >
                  Clear search
                </button>
              </div>
              {matches.length === 0 ? (
                <p className="lp-empty" data-testid="lp-empty">
                  Check the spelling, use fewer words, or search by lesson code. Examples: “damping”,
                  “P.3”, “sensors”, “Python track”.
                </p>
              ) : (
                <ol className="lp-rows" data-testid="lp-results">
                  {matches.map((node) => (
                    <LessonRow
                      key={node.lesson.id}
                      node={node}
                      total={summary.total}
                      showPart
                      onOpen={handleOpen}
                    />
                  ))}
                </ol>
              )}
            </section>
          ) : (
            <div data-testid="lp-list">
              {groups.map((section) => (
                <section
                  className="lp-group"
                  key={section.group.id}
                  aria-labelledby={`lp-group-${section.group.id}`}
                >
                  <div className="lp-group-head">
                    <h2 id={`lp-group-${section.group.id}`}>{section.group.label}</h2>
                    <p>{section.group.note}</p>
                  </div>
                  {section.parts.map(({ district, index, lessons }) => {
                    const pct =
                      district.count > 0 ? Math.round((district.done / district.count) * 100) : 0;
                    return (
                      <section
                        className="lp-part"
                        key={district.key}
                        id={`lp-part-${index}`}
                        data-testid={`lp-part-${index}`}
                        data-done={district.done === district.count ? 'true' : 'false'}
                        aria-labelledby={`lp-part-title-${index}`}
                      >
                        <div className="lp-part-head">
                          <span className="lp-part-num" aria-hidden="true">
                            {pad2(index + 1)}
                          </span>
                          <h3
                            className="lp-part-name"
                            id={`lp-part-title-${index}`}
                            tabIndex={-1}
                          >
                            {district.label}
                          </h3>
                          <span
                            className="lp-part-count"
                            data-testid={`lp-part-count-${index}`}
                          >
                            {district.done} of {district.count} verified
                          </span>
                          <span className="lp-part-meter" aria-hidden="true">
                            <span style={{ width: `${pct}%` }} />
                          </span>
                        </div>
                        <ol className="lp-rows">
                          {lessons.map((node) => (
                            <LessonRow
                              key={node.lesson.id}
                              node={node}
                              total={summary.total}
                              onOpen={handleOpen}
                            />
                          ))}
                        </ol>
                      </section>
                    );
                  })}
                </section>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
