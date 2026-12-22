import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GUIDED_TOURS, ARCHIVED_GUIDED_TOURS, ALL_GUIDED_TOURS } from './nexusTours';
import { BRIEFING_ACTORS } from './briefingActors';
import { computeBriefingReadingTimes, IB_THEME_LABELS } from './caseStudies2026';
import { categoryColors, getAccessibleTextAccent, getCaseReviewNotice, isReviewOverdue, safeHttpUrl } from './navigationState.mjs';
import { indexSourceHealth, shouldPreferAlternate, sourceHealthLabel } from './sourceHealth.mjs';
import CaseLocatorMap from './components/CaseLocatorMap';
import PrintErrorBoundary from './components/PrintErrorBoundary';
import CaseActorMap, { ActorMapSidePanel } from './components/CaseActorMap';
import {
    buildSourceByNumber,
    buildSourceIndex,
    ConceptLens,
    GoDeeper,
    InfluenceCheck,
    KeyFigures,
    StepNarration,
} from './components/BriefingDepth';
import { buildCasePrintUrl, formatExportDate } from './utils/briefingPrint.mjs';
import './GuidedBriefings.css';

const PrintBriefingHost = lazy(() => import('./components/PrintBriefingDocument'));

const INITIAL_LIBRARY_COUNT = 6;
const NARROW_LIBRARY_QUERY = '(max-width: 1100px)';

const isNarrowLibraryViewport = () => (
    typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia(NARROW_LIBRARY_QUERY).matches
);

export const resolveInitialTour = (
    allTours,
    activeTours,
    tourId,
    nodeId,
    { fallbackToFirst = true } = {},
) => (
    allTours.find(item => item.id === tourId)
    || (nodeId ? activeTours.find(item => item.waypoints?.some(wp => wp.nodeId === nodeId)) : null)
    || (fallbackToFirst ? activeTours[0] : null)
);

export const resolveStepIndex = (allTours, activeTours, tourId, nodeId, step) => {
    const requestedTour = resolveInitialTour(allTours, activeTours, tourId, nodeId);
    const numericStep = Number(step);
    if (Number.isInteger(numericStep) && numericStep >= 1) {
        return Math.min(numericStep - 1, Math.max((requestedTour?.waypoints.length || 1) - 1, 0));
    }
    const actorIndex = requestedTour?.waypoints.findIndex(item => item.nodeId === nodeId) ?? -1;
    return actorIndex >= 0 ? actorIndex : 0;
};

function SourceCitation({ source, number, healthByUrl, supplemental = false }) {
    const health = healthByUrl.get(source.url);
    const healthLabel = sourceHealthLabel(health);
    const preferAlternate = shouldPreferAlternate(health);
    const alternates = Array.isArray(source.alternateUrls) ? source.alternateUrls : [];
    const safeSourceUrl = safeHttpUrl(source.url);

    return (
        <li
            id={number ? `briefing-source-${number}` : undefined}
            tabIndex={number ? -1 : undefined}
            className={supplemental ? 'source-citation source-citation-supplemental' : 'source-citation'}
        >
            {(number || (!supplemental && source.perspectiveType) || healthLabel) && (
                <div className="source-citation-header">
                    {number && <span className="source-number">[{number}]</span>}
                    {!supplemental && source.perspectiveType && <strong className={`source-perspective source-perspective-${source.perspectiveType}`}>{source.perspectiveType}</strong>}
                    {healthLabel && <em className={`source-health source-health-${health.status}`}>{healthLabel}{health.httpStatus ? ` · ${health.httpStatus}` : ''}</em>}
                </div>
            )}
            <div className="source-citation-main">
                {safeSourceUrl ? (
                    <a className="source-title" href={safeSourceUrl} target="_blank" rel="noopener noreferrer">{source.title}<span aria-hidden="true"> ↗</span></a>
                ) : (
                    <span className="source-title">{source.title}</span>
                )}
                <span className="source-meta">{source.publisher}{source.dateLabel ? ` · ${source.dateLabel}` : ''}</span>
                {source.perspective && <p className="source-perspective-copy">{source.perspective}</p>}
                {source.supports && <p className="source-supports"><strong>Why this source is included:</strong> {source.supports}</p>}
                {alternates.length > 0 && (
                    <div className="source-actions">
                        {alternates.map(alternate => {
                            const safeAltUrl = safeHttpUrl(alternate.url);
                            if (!safeAltUrl) return null;
                            return (
                                <a
                                    className={`source-alternate ${preferAlternate ? 'recommended' : ''}`}
                                    href={safeAltUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    key={alternate.url}
                                >
                                    {preferAlternate ? 'Recommended fallback: ' : 'Alternate: '}{alternate.label || 'Open alternate source'} ↗
                                </a>
                            );
                        })}
                    </div>
                )}
            </div>
        </li>
    );
}

export default function GuidedBriefings({
    initialTourId,
    initialNodeId,
    initialStep,
    onRouteChange,
    activeTours = GUIDED_TOURS,
    archivedTours = ARCHIVED_GUIDED_TOURS,
}) {
    const allTours = useMemo(
        () => (activeTours === GUIDED_TOURS && archivedTours === ARCHIVED_GUIDED_TOURS
            ? ALL_GUIDED_TOURS
            : [...activeTours, ...archivedTours]),
        [activeTours, archivedTours]
    );
    const isValidTourId = useMemo(() => {
        const ids = new Set(allTours.map(item => item.id));
        return id => ids.has(id);
    }, [allTours]);

    const [tourId, setTourId] = useState(() => resolveInitialTour(allTours, activeTours, initialTourId, initialNodeId)?.id);
    const [stepIndex, setStepIndex] = useState(() => resolveStepIndex(allTours, activeTours, initialTourId, initialNodeId, initialStep));
    const [showAllView, setShowAllView] = useState(() => {
        const initTour = resolveInitialTour(allTours, activeTours, initialTourId, initialNodeId);
        return Boolean(initTour?.actorMap && initialStep === 'all');
    });
    const [mapSelected, setMapSelected] = useState(null);
    const [librarySearch, setLibrarySearch] = useState('');
    const [regionFilter, setRegionFilter] = useState('all');
    const [issueFilter, setIssueFilter] = useState('all');
    const [showArchived, setShowArchived] = useState(false);
    const [sourceHealth, setSourceHealth] = useState(null);
    const [libraryOpen, setLibraryOpen] = useState(() => !isNarrowLibraryViewport());
    const [visibleCaseCount, setVisibleCaseCount] = useState(INITIAL_LIBRARY_COUNT);
    const [printJob, setPrintJob] = useState(null);
    const stageHeadingRef = useRef(null);
    const progressRef = useRef(null);
    const supplementalDetailsRef = useRef(null);

    const tour = useMemo(() => allTours.find(item => item.id === tourId) || activeTours[0], [allTours, activeTours, tourId]);
    const waypoint = tour?.waypoints[stepIndex];
    const actor = waypoint ? BRIEFING_ACTORS[waypoint.nodeId] : null;
    const perspectiveLabel = waypoint?.perspectiveLabel || actor?.shortName || waypoint?.nodeId;
    const isArchivedTour = tour?.status === 'archived';
    const reviewOverdue = !isArchivedTour && isReviewOverdue(tour?.reviewBy);
    const reviewNotice = !isArchivedTour ? getCaseReviewNotice(tour) : null;

    const catalogTours = useMemo(
        () => (showArchived ? allTours : activeTours),
        [showArchived, allTours, activeTours]
    );
    const regionOptions = useMemo(() => [...new Set(catalogTours
        .map(item => item.coverageRegion || item.regionTags?.[0])
        .filter(Boolean))].sort(), [catalogTours]);
    const issueOptions = useMemo(() => [...new Set(catalogTours
        .map(item => item.broadCategory)
        .filter(Boolean))].sort(), [catalogTours]);

    useEffect(() => {
        if (regionFilter !== 'all' && !regionOptions.includes(regionFilter)) {
            setRegionFilter('all');
        }
        if (issueFilter !== 'all' && !issueOptions.includes(issueFilter)) {
            setIssueFilter('all');
        }
    }, [regionFilter, regionOptions, issueFilter, issueOptions]);
    const visibleTours = useMemo(() => {
        const query = librarySearch.trim().toLowerCase();
        return catalogTours.filter(item => {
            const region = item.coverageRegion || item.regionTags?.[0];
            if (regionFilter !== 'all' && region !== regionFilter) return false;
            if (issueFilter !== 'all' && item.broadCategory !== issueFilter) return false;
            if (!query) return true;
            return [
                item.title,
                item.subtitle,
                ...(item.regionTags || []),
                ...(item.issueDimensions || []),
                ...(item.actors || []),
                ...(item.sources || []).map(source => `${source.publisher} ${source.title}`),
            ].join(' ').toLowerCase().includes(query);
        });
    }, [catalogTours, librarySearch, regionFilter, issueFilter]);
    const healthByUrl = useMemo(() => indexSourceHealth(sourceHealth), [sourceHealth]);
    const sourceIndex = useMemo(() => buildSourceIndex(tour), [tour]);
    const sourceByNumber = useMemo(() => buildSourceByNumber(sourceIndex), [sourceIndex]);
    const readingTimes = useMemo(() => computeBriefingReadingTimes(tour), [tour]);
    const displayedTours = visibleTours.slice(0, visibleCaseCount);
    const remainingTourCount = Math.max(visibleTours.length - displayedTours.length, 0);

    useEffect(() => {
        const controller = new AbortController();
        fetch('/.netlify/functions/source-health', { signal: controller.signal })
            .then(response => response.ok ? response.json() : null)
            .then(snapshot => { if (snapshot) setSourceHealth(snapshot); })
            .catch(() => {});
        return () => controller.abort();
    }, []);

    useEffect(() => {
        const matched = resolveInitialTour(allTours, activeTours, initialTourId, initialNodeId, {
            fallbackToFirst: false,
        });
        if (!matched) return;
        setTourId(matched.id);
        setStepIndex(resolveStepIndex(allTours, activeTours, matched.id, initialNodeId, initialStep));
        setShowAllView(Boolean(matched.actorMap && initialStep === 'all'));
        setMapSelected(null);
    }, [allTours, activeTours, initialTourId, initialNodeId, initialStep]);

    useEffect(() => {
        setVisibleCaseCount(INITIAL_LIBRARY_COUNT);
    }, [librarySearch, regionFilter, issueFilter]);

    useEffect(() => {
        setMapSelected(null);
    }, [stepIndex, showAllView, tour?.id]);

    useEffect(() => {
        const activeStep = progressRef.current?.querySelector('.active');
        if (!activeStep) return;
        const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        activeStep.scrollIntoView({
            behavior: reduceMotion ? 'auto' : 'smooth',
            block: 'nearest',
            inline: 'center',
        });
    }, [stepIndex, showAllView, tour?.id]);

    useEffect(() => {
        if (!tour) return;
        const isAll = Boolean(tour.actorMap && showAllView);
        const stepParam = isAll ? 'all' : String(stepIndex + 1);
        const url = new URL(window.location.href);
        url.searchParams.set('view', 'briefings');
        url.searchParams.set('tour', tour.id);
        url.searchParams.set('step', stepParam);
        url.searchParams.delete('actor');
        window.history.replaceState({ view: 'briefings', tour: tour.id, step: stepParam }, '', url);
        onRouteChange?.({ tourId: tour.id, nodeId: tour.waypoints[stepIndex]?.nodeId, step: stepParam });
    }, [tour, stepIndex, showAllView, onRouteChange]);

    if (!tour || !waypoint) return <div className="briefings-empty">No guided briefings are available.</div>;

    const hasActorMap = Boolean(tour.actorMap);
    const isAllStep = hasActorMap && showAllView;
    const activeMapStepKey = isAllStep ? 'all' : String(stepIndex + 1);
    const allStepMeta = hasActorMap ? tour.actorMap.steps?.find(item => item.key === 'all') : null;

    const chooseTour = id => {
        setTourId(id);
        setStepIndex(0);
        setShowAllView(false);
        setMapSelected(null);
        if (isNarrowLibraryViewport()) {
            setLibraryOpen(false);
            window.requestAnimationFrame(() => stageHeadingRef.current?.focus());
        }
    };

    const move = delta => {
        if (delta > 0) {
            if (isAllStep) return;
            if (stepIndex === tour.waypoints.length - 1 && hasActorMap) {
                setShowAllView(true);
            } else {
                setStepIndex(index => Math.min(index + 1, tour.waypoints.length - 1));
            }
            return;
        }
        if (isAllStep) {
            setShowAllView(false);
            setStepIndex(tour.waypoints.length - 1);
            return;
        }
        setStepIndex(index => Math.max(index - 1, 0));
    };

    const handleJumpToSource = (event, number, src) => {
        event?.preventDefault?.();
        if (typeof document === 'undefined') return;
        if (src?.isSupplemental && supplementalDetailsRef.current) {
            supplementalDetailsRef.current.open = true;
        }
        const target = document.getElementById(`briefing-source-${number}`);
        if (!target) return;
        const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        window.requestAnimationFrame(() => {
            target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
            target.focus({ preventScroll: true });
        });
    };

    const handleSaveAsPdf = useCallback(() => {
        if (!tour) return;
        const pageUrl = buildCasePrintUrl(
            tour.id,
            typeof window !== 'undefined' ? window.location.href : undefined,
        );
        setPrintJob({
            mode: 'case',
            tour,
            exportedAt: formatExportDate(),
            pageUrl,
        });
    }, [tour]);

    const handlePrintComplete = useCallback(() => {
        setPrintJob(null);
    }, []);

    return (
        <section
            className={`guided-briefings ${libraryOpen ? '' : 'library-collapsed'}`.trim()}
            aria-label="Guided geopolitical briefings"
            onKeyDown={event => {
                if (event.target.closest('button, a, input, select, textarea, [contenteditable="true"]')) return;
                if (event.key === 'ArrowLeft') { event.preventDefault(); move(-1); }
                if (event.key === 'ArrowRight') { event.preventDefault(); move(1); }
            }}
        >
            <aside id="briefing-case-library" className="briefing-library" aria-label="Guided briefing case library" hidden={!libraryOpen}>
                <div className="briefing-library-heading">
                    <span>GUIDED BRIEFINGS</span>
                    <p>Explore {activeTours.length} sourced, multi-perspective cases.</p>
                    <button
                        type="button"
                        className="briefing-library-close"
                        onClick={() => setLibraryOpen(false)}
                        aria-controls="briefing-case-library"
                        aria-expanded={libraryOpen}
                    >
                        Close library
                    </button>
                </div>
                <div className="briefing-library-tools" role="search" aria-label="Filter guided briefings">
                    <label>
                        <span>Search cases</span>
                        <input
                            type="search"
                            value={librarySearch}
                            onChange={event => setLibrarySearch(event.target.value)}
                            placeholder="Region, issue, actor, source…"
                        />
                    </label>
                    <div className="briefing-library-filters">
                        <label>
                            <span>Region</span>
                            <select value={regionFilter} onChange={event => setRegionFilter(event.target.value)}>
                                <option value="all">All regions</option>
                                {regionOptions.map(region => <option key={region} value={region}>{region}</option>)}
                            </select>
                        </label>
                        <label>
                            <span>Issue area</span>
                            <select value={issueFilter} onChange={event => setIssueFilter(event.target.value)}>
                                <option value="all">All issues</option>
                                {issueOptions.map(issue => <option key={issue} value={issue}>{issue}</option>)}
                            </select>
                        </label>
                    </div>
                    {archivedTours.length > 0 && (
                        <label className="briefing-archive-toggle">
                            <input
                                type="checkbox"
                                checked={showArchived}
                                onChange={event => setShowArchived(event.target.checked)}
                            />
                            <span>Show archived snapshots ({archivedTours.length})</span>
                        </label>
                    )}
                    <div className="briefing-results-status" role="status">
                        <span>
                            Showing {displayedTours.length} of {visibleTours.length} {visibleTours.length === 1 ? 'case' : 'cases'}
                        </span>
                        <div className="briefing-results-actions">
                            {remainingTourCount > 0 && (
                                <button
                                    type="button"
                                    aria-controls="briefing-case-list"
                                    onClick={() => setVisibleCaseCount(visibleTours.length)}
                                >
                                    Show all {visibleTours.length}
                                </button>
                            )}
                            {(librarySearch || regionFilter !== 'all' || issueFilter !== 'all') && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        setLibrarySearch('');
                                        setRegionFilter('all');
                                        setIssueFilter('all');
                                    }}
                                >Clear</button>
                            )}
                        </div>
                    </div>
                </div>
                <div id="briefing-case-list" className="briefing-tour-list">
                    {displayedTours.map(item => {
                        const categoryAccent = getAccessibleTextAccent(categoryColors[item.broadCategory]) || item.color;
                        return (
                            <button
                                key={item.id}
                                type="button"
                                className={item.id === tour.id ? 'active' : ''}
                                onClick={() => chooseTour(item.id)}
                                aria-pressed={item.id === tour.id}
                                style={{ '--tour-color': item.color }}
                            >
                                <strong>{item.title}</strong>
                                <span>{item.subtitle}</span>
                                {item.broadCategory && (
                                    <span className="briefing-card-category" style={{ color: categoryAccent }}>
                                        {item.broadCategory}
                                    </span>
                                )}
                                <small>
                                    {item.waypoints.length} steps · {item.coverageRegion || item.regionTags?.[0]} · {item.sources?.length || 0} perspectives
                                    {item.reviewStatus === 'update-in-progress'
                                        ? ' · Update in progress'
                                        : getCaseReviewNotice(item)
                                            ? ' · Review pending'
                                            : ''}
                                </small>
                            </button>
                        );
                    })}
                    {visibleTours.length === 0 && (
                        <div className="briefing-library-empty">No cases match these filters.</div>
                    )}
                </div>
                {visibleTours.length > INITIAL_LIBRARY_COUNT && (
                    <div className="briefing-library-more-group">
                        <button
                            type="button"
                            className="briefing-library-more"
                            aria-controls="briefing-case-list"
                            onClick={() => setVisibleCaseCount(current => (
                                current >= visibleTours.length
                                    ? INITIAL_LIBRARY_COUNT
                                    : Math.min(current + INITIAL_LIBRARY_COUNT, visibleTours.length)
                            ))}
                        >
                            {remainingTourCount > 0
                                ? `Show ${Math.min(INITIAL_LIBRARY_COUNT, remainingTourCount)} more cases`
                                : 'Show fewer cases'}
                        </button>
                        {remainingTourCount > INITIAL_LIBRARY_COUNT && (
                            <button
                                type="button"
                                className="briefing-library-more briefing-library-more--all"
                                aria-controls="briefing-case-list"
                                onClick={() => setVisibleCaseCount(visibleTours.length)}
                            >
                                Show all {visibleTours.length}
                            </button>
                        )}
                    </div>
                )}
                <p className="briefing-library-note">Every case has three perspective-labelled readings and appears on the globe.</p>
            </aside>

            <div
                className="briefing-stage"
                style={{
                    '--tour-color': tour.color,
                    '--tour-text-color': getAccessibleTextAccent(tour.color) || tour.color,
                }}
            >
                <div className="briefing-stage-toolbar">
                    <button
                        type="button"
                        className="briefing-library-toggle"
                        onClick={() => setLibraryOpen(value => !value)}
                        aria-controls="briefing-case-library"
                        aria-expanded={libraryOpen}
                    >
                        {libraryOpen ? 'Hide case library' : `Browse ${activeTours.length} cases`}
                    </button>
                    <button
                        type="button"
                        className="briefing-pdf-export-btn"
                        onClick={handleSaveAsPdf}
                        disabled={Boolean(printJob)}
                    >
                        {printJob ? 'Preparing PDF…' : 'Save as PDF'}
                    </button>
                </div>
                <header className="briefing-stage-header">
                    <div>
                        <span className="briefing-kicker">
                            {isArchivedTour
                                ? `ARCHIVED HISTORICAL SNAPSHOT${tour.updatedAt ? ` · REVIEWED ${tour.updatedAt}` : ''}`
                                : `EDITORIAL BRIEFING${tour.updatedAt ? ` · LAST REVIEWED ${tour.updatedAt}` : ''}`}
                            {tour.broadCategory && (
                                <>
                                    {' · '}
                                    <span
                                        className="briefing-stage-category"
                                        style={{ color: getAccessibleTextAccent(categoryColors[tour.broadCategory]) || tour.color }}
                                    >
                                        {tour.broadCategory}
                                    </span>
                                </>
                            )}
                        </span>
                        <h1 ref={stageHeadingRef} tabIndex="-1">{tour.title}</h1>
                        <p>{tour.subtitle}</p>
                        <div className="briefing-case-meta">
                            <span className="briefing-chip reading-time">
                                {tour.briefingVersion === 2
                                    ? `Quick ${readingTimes.quickMinutes} min · Full ${readingTimes.fullMinutes} min`
                                    : `${readingTimes.quickMinutes} min read`}
                            </span>
                            {tour.concepts?.map(concept => (
                                <span key={concept} className="briefing-chip">{concept}</span>
                            ))}
                            {tour.ibThemes?.map(theme => (
                                <span key={theme} className="briefing-chip">{IB_THEME_LABELS[theme] || theme}</span>
                            ))}
                        </div>
                    </div>
                    <div className="briefing-progress-label">
                        {isAllStep ? 'ALL STEPS' : `STEP ${stepIndex + 1} / ${tour.waypoints.length}`}
                    </div>
                </header>

                {reviewNotice && (
                    <div
                        className={`briefing-update-banner${tour.reviewStatus === 'update-in-progress' ? '' : ' briefing-update-banner--snapshot'}`}
                        role="status"
                    >
                        <strong>{tour.reviewStatus === 'update-in-progress' ? 'Editorial review notice:' : 'Snapshot note:'}</strong>{' '}
                        {reviewNotice} (scheduled review {tour.reviewBy}).{' '}
                        {tour.reviewStatus === 'update-in-progress'
                            ? 'Verify recent developments against primary sources before treating earlier figures or mandates as current.'
                            : 'This briefing remains a sourced snapshot as of its review date; check primary sources for newer developments.'}
                    </div>
                )}

                {isArchivedTour && (
                    <div className="briefing-archived-banner" role="status">
                        <div>
                            <strong>Archived historical snapshot{tour.archivedAt ? ` (${tour.archivedAt})` : ''}:</strong>{' '}
                            {tour.archivedReason || `Frozen as reviewed on ${tour.updatedAt} for syllabus continuity and longitudinal comparison.`}
                        </div>
                        {tour.supersededById && isValidTourId(tour.supersededById) && (
                            <button
                                type="button"
                                className="briefing-successor-btn"
                                onClick={() => chooseTour(tour.supersededById)}
                            >
                                Open current successor briefing →
                            </button>
                        )}
                    </div>
                )}

                <nav className="briefing-stepnav" aria-label={`Step navigation (${isAllStep ? 'All' : `${stepIndex + 1} of ${tour.waypoints.length}`})`}>
                    <button
                        type="button"
                        className="briefing-stepnav-arrow"
                        onClick={() => { if (isAllStep || stepIndex > 0) move(-1); }}
                        aria-disabled={!isAllStep && stepIndex === 0}
                        aria-label="Previous step"
                    >
                        ←<span className="stepnav-word"> Prev</span>
                    </button>
                    <div ref={progressRef} className="briefing-progress">
                        {tour.waypoints.map((item, index) => {
                            const isCurrent = !isAllStep && index === stepIndex;
                            const isPast = isAllStep || index < stepIndex;
                            return (
                                <button
                                    key={`${item.nodeId}-${index}`}
                                    type="button"
                                    className={isCurrent ? 'active' : isPast ? 'complete' : ''}
                                    onClick={() => { setShowAllView(false); setStepIndex(index); }}
                                    aria-label={`Go to step ${index + 1}: ${item.title}`}
                                    aria-current={isCurrent ? 'step' : undefined}
                                >
                                    <span>{index + 1}</span>
                                    <small>{item.perspectiveLabel || BRIEFING_ACTORS[item.nodeId]?.shortName || item.nodeId}</small>
                                </button>
                            );
                        })}
                        {hasActorMap && (
                            <button
                                key="step-all"
                                type="button"
                                className={`is-all${isAllStep ? ' active' : ''}`}
                                onClick={() => setShowAllView(true)}
                                aria-label="Show all actors and connections on the globe"
                                aria-current={isAllStep ? 'step' : undefined}
                            >
                                <span>All</span>
                                <small>Every level</small>
                            </button>
                        )}
                    </div>
                    <button
                        type="button"
                        className="briefing-stepnav-arrow"
                        onClick={() => { if (!isAllStep && (stepIndex < tour.waypoints.length - 1 || hasActorMap)) move(1); }}
                        aria-disabled={isAllStep || (!hasActorMap && stepIndex === tour.waypoints.length - 1)}
                        aria-label="Next step"
                    >
                        <span className="stepnav-word">Next </span>→
                    </button>
                </nav>

                {hasActorMap ? (
                    <div className="briefing-actor-stage">
                        <div className="actor-stage-mapcol">
                            <CaseActorMap
                                actorMap={tour.actorMap}
                                mapLocations={tour.map?.locations || []}
                                activeStepKey={activeMapStepKey}
                                selected={mapSelected}
                                onSelect={setMapSelected}
                                sourceIndex={sourceIndex}
                                onJumpToSource={handleJumpToSource}
                            />
                        </div>
                        <div className="actor-stage-readingcol">
                            {isAllStep ? (
                                <div className="actor-all-summary">
                                    <span className="briefing-step-label">All steps · Every scale</span>
                                    <h2>The whole picture</h2>
                                    <p>{allStepMeta?.summary || tour.whyItMatters}</p>
                                </div>
                            ) : (
                                <div className="briefing-narrative">
                                    <span className="briefing-step-label">{perspectiveLabel}</span>
                                    <h2>{waypoint.title}</h2>
                                    {waypoint.conceptInFocus && (
                                        <span className="briefing-chip briefing-concept-focus">
                                            Concept in focus · {waypoint.conceptInFocus}
                                        </span>
                                    )}
                                    <StepNarration
                                        key={`${tour.id}-${stepIndex}`}
                                        narration={waypoint.narration}
                                        sourceByNumber={sourceByNumber}
                                        onJumpToSource={handleJumpToSource}
                                    />
                                    {waypoint.focusQuestion && <blockquote>{waypoint.focusQuestion}</blockquote>}
                                </div>
                            )}
                            <ActorMapSidePanel
                                actorMap={tour.actorMap}
                                mapLocations={tour.map?.locations || []}
                                activeStepKey={activeMapStepKey}
                                selected={mapSelected}
                                onSelect={setMapSelected}
                                sourceIndex={sourceIndex}
                                onJumpToSource={handleJumpToSource}
                            />
                        </div>
                    </div>
                ) : (
                    <div className="briefing-focus-card">
                        <div className="briefing-visual" style={{ '--actor-color': actor?.color || tour.color }}>
                            <CaseLocatorMap map={tour.map} color={tour.color} title={tour.title} />
                            <div className="briefing-perspective-chip">
                                <span className={`briefing-perspective-type type-${waypoint.perspectiveType || 'other'}`}>
                                    {waypoint.perspectiveType || actor?.type || 'Perspective'}
                                </span>
                                <strong>{perspectiveLabel}</strong>
                            </div>
                        </div>
                        <div className="briefing-narrative">
                            <span className="briefing-step-label">{perspectiveLabel}</span>
                            <h2>{waypoint.title}</h2>
                            {waypoint.conceptInFocus && (
                                <span className="briefing-chip briefing-concept-focus">
                                    Concept in focus · {waypoint.conceptInFocus}
                                </span>
                            )}
                            <StepNarration
                                key={`${tour.id}-${stepIndex}`}
                                narration={waypoint.narration}
                                sourceByNumber={sourceByNumber}
                                onJumpToSource={handleJumpToSource}
                            />
                            {waypoint.focusQuestion && <blockquote>{waypoint.focusQuestion}</blockquote>}
                        </div>
                    </div>
                )}

                <KeyFigures figures={tour.keyFigures} sourceIndex={sourceIndex} />
                <InfluenceCheck stages={tour.influenceCheck} sourceIndex={sourceIndex} />
                <ConceptLens lens={tour.conceptLens} />
                <GoDeeper
                    tour={tour}
                    activeWaypoint={waypoint}
                    sourceIndex={sourceIndex}
                    sourceByNumber={sourceByNumber}
                    onJumpToSource={handleJumpToSource}
                    allTours={allTours}
                    onSelectTour={chooseTour}
                />

                <div className="briefing-evidence">
                    <div>
                        <h3>Three-perspective reading set</h3>
                        <p>{tour.sources?.length ? `${tour.sources.length} core readings · ${tour.confidence || 'unrated'} evidence confidence.` : 'Source review is required before this briefing is presented as current intelligence.'}</p>
                        {tour.issueDimensions?.length > 0 && <p className="briefing-issues">{tour.issueDimensions.join(' · ')}</p>}
                        {!isArchivedTour && tour.reviewBy && (
                            <p className={`briefing-review-date ${tour.reviewStatus === 'update-in-progress' && reviewOverdue ? 'overdue' : ''}`}>
                                Scheduled review: {tour.reviewBy}
                            </p>
                        )}
                        {tour.uncertainty && <p className="briefing-uncertainty"><strong>Uncertainty:</strong> {tour.uncertainty}</p>}
                    </div>
                    {tour.sources?.length > 0 && (
                        <div className="briefing-reading-list">
                            <ul>
                                {tour.sources.map(source => (
                                    <SourceCitation
                                        key={source.url}
                                        source={source}
                                        number={sourceIndex.get(source.url)?.number}
                                        healthByUrl={healthByUrl}
                                    />
                                ))}
                            </ul>
                            {tour.supplementalSources?.length > 0 && (
                                <details ref={supplementalDetailsRef} className="briefing-supplemental">
                                    <summary>{tour.supplementalSources.length} supplemental {tour.supplementalSources.length === 1 ? 'source' : 'sources'}</summary>
                                    <ul>
                                        {tour.supplementalSources.map(source => (
                                            <SourceCitation
                                                key={source.url}
                                                source={source}
                                                number={sourceIndex.get(source.url)?.number}
                                                healthByUrl={healthByUrl}
                                                supplemental
                                            />
                                        ))}
                                    </ul>
                                </details>
                            )}
                        </div>
                    )}
                </div>

                <footer className="briefing-controls">
                    <button type="button" onClick={() => { if (isAllStep || stepIndex > 0) move(-1); }} aria-disabled={!isAllStep && stepIndex === 0}>← Previous</button>
                    <button type="button" onClick={() => { if (!isAllStep && (stepIndex < tour.waypoints.length - 1 || hasActorMap)) move(1); }} aria-disabled={isAllStep || (!hasActorMap && stepIndex === tour.waypoints.length - 1)}>Next →</button>
                </footer>
            </div>
            {printJob && (
                <PrintErrorBoundary onError={handlePrintComplete}>
                    <Suspense fallback={null}>
                        <PrintBriefingHost
                            job={printJob}
                            MapComponent={CaseLocatorMap}
                            onComplete={handlePrintComplete}
                        />
                    </Suspense>
                </PrintErrorBoundary>
            )}
        </section>
    );
}
