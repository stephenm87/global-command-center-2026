export const ALL_INTEL_CATEGORY = 'All';
export const LIVE_INTEL_CATEGORY = 'Live Intel';

const cleanKeyPart = value => String(value || '').trim().toLowerCase();

const recordKey = item => [
    cleanKeyPart(item.url),
    cleanKeyPart(item['Entity/Subject']),
    cleanKeyPart(item['Topic/Sector']),
].join('|');

const sanitizeEmDashes = value => {
    if (typeof value !== 'string' || !value.includes('\u2014')) return value;
    return value
        .replace(/^CURRENT\s*\u2014\s*/i, 'CURRENT: ')
        .replace(/\s*\u2014\s*(?=open link to read full report)/i, ': ')
        .replace(/\s*\u2014\s*/g, ', ')
        .replace(/([,:;])\s*,\s*/g, '$1 ');
};

const normalizeIntelItem = (item, sourceKind) => {
    const source = item && typeof item === 'object' ? item : {};
    const defaultContentStatus = {
        'public-reference': 'public-reference',
        'curated-reference': 'verified-case',
        'legacy-reference': 'legacy-reference',
    }[sourceKind];
    const contentStatus = source._contentStatus || defaultContentStatus;
    const isLive = sourceKind === 'public-reference'
        ? false
        : source.isLive ?? contentStatus === 'provider-current';
    const rawTimeline = !isLive && /^LIVE\s*-\s*/i.test(source.Timeline || '')
        ? String(source.Timeline).replace(/^LIVE\s*-\s*/i, 'Dated reference · ')
        : source.Timeline;
    const timeline = sanitizeEmDashes(rawTimeline);

    return {
        ...source,
        ...(typeof source['Entity/Subject'] === 'string' ? { 'Entity/Subject': sanitizeEmDashes(source['Entity/Subject']) } : {}),
        ...(typeof source['Topic/Sector'] === 'string' ? { 'Topic/Sector': sanitizeEmDashes(source['Topic/Sector']) } : {}),
        ...(typeof source['Expected Impact/Value'] === 'string' ? { 'Expected Impact/Value': sanitizeEmDashes(source['Expected Impact/Value']) } : {}),
        ...(timeline ? { Timeline: timeline } : {}),
        isLive: Boolean(isLive),
        isEditorial: source.isEditorial ?? contentStatus === 'editorial-archive',
        isReference: sourceKind === 'public-reference' ? true : source.isReference ?? !isLive,
        ...(contentStatus ? { _contentStatus: contentStatus } : {}),
    };
};

export function mergeIntelSources({
    providerItems = [],
    publicReferenceItems = [],
    curatedItems = [],
    legacyItems = [],
} = {}) {
    const orderedSources = [
        ...providerItems.map(item => normalizeIntelItem(item, 'provider')),
        ...publicReferenceItems.map(item => normalizeIntelItem(item, 'public-reference')),
        ...curatedItems.map(item => normalizeIntelItem(item, 'curated-reference')),
        ...legacyItems.map(item => normalizeIntelItem(item, 'legacy-reference')),
    ];
    const seen = new Set();

    return orderedSources.filter(item => {
        const key = recordKey(item);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

export function filterIntelForecasts({
    forecasts = [],
    historicalData = null,
    selectedCategory = ALL_INTEL_CATEGORY,
    timelineYear = 'ALL',
    globeNewsOnly = false,
} = {}) {
    if (globeNewsOnly) return forecasts.filter(item => item.isNews);

    const source = historicalData || forecasts;
    const effectiveCategory = historicalData && selectedCategory === LIVE_INTEL_CATEGORY
        ? ALL_INTEL_CATEGORY
        : selectedCategory;
    const categoryFiltered = effectiveCategory === ALL_INTEL_CATEGORY
        ? source
        : effectiveCategory === LIVE_INTEL_CATEGORY
            ? source.filter(item => item.isLive)
            : source.filter(item => item.Broad_Category === effectiveCategory);

    if (timelineYear === 'ALL') return categoryFiltered;
    return categoryFiltered.filter(item => String(item.Timeline || '').includes(timelineYear));
}

export function searchIntelForecasts(items = [], search = '') {
    const query = search.trim().toLowerCase();
    if (!query) return items;

    return items.filter(item => [
        item['Entity/Subject'], item['Topic/Sector'], item['Expected Impact/Value'],
        item['Key Player/Organization'], item.Broad_Category, item.Source,
        item.author, item.coverage?.author, item.coverage?.contentType,
        item.coverage?.region, item.coverage?.issue, item.coverage?.sourceRoleLabel,
        item.coverage?.fundingLabel, item.coverage?.matchedPlace,
    ].some(value => String(value || '').toLowerCase().includes(query)));
}

export function summarizeIntelSources(items = [], providerMeta = null) {
    const liveItemCount = items.filter(item => item.isLive).length;
    const linkedReferenceCount = items.filter(item => !item.isLive && /^https:\/\//i.test(item.url || '')).length;
    const requestedMode = providerMeta?.sourceMode;
    const sourceMode = liveItemCount > 0 && ['provider', 'public-cache'].includes(requestedMode)
        ? requestedMode
        : 'public-reference';

    return {
        totalItemCount: items.length,
        liveItemCount,
        linkedReferenceCount,
        sourceMode,
        feedStatus: providerMeta?.status || (sourceMode === 'public-reference' ? 'reference-only' : 'fresh'),
        provider: providerMeta?.provider || null,
        coverage: providerMeta?.coverage || null,
    };
}

export function isUnInstitutionalOnly(provider = '') {
    return /^UN News RSS(?:\s*\+\s*ReliefWeb)?$/i.test(String(provider || '').trim());
}

export function getCurrentFeedLabel(summary = {}) {
    if (summary.liveItemCount > 0) {
        if (summary.sourceMode === 'public-cache' && isUnInstitutionalOnly(summary.provider)) {
            return `UN INSTITUTIONAL REPORTING (${summary.liveItemCount})`;
        }
        return `${summary.sourceMode === 'public-cache' ? 'CACHED CURRENT UPDATES' : 'CURRENT PROVIDER UPDATES'} (${summary.liveItemCount})`;
    }
    if (summary.feedStatus === 'not-configured') return 'CURRENT UPDATES: NOT CONFIGURED';
    if (['provider-error', 'unavailable'].includes(summary.feedStatus)) return 'CURRENT UPDATES: PROVIDER ERROR';
    if (['network-error', 'store-error'].includes(summary.feedStatus)) return 'CURRENT UPDATES: CONNECTION FAILED';
    if (summary.feedStatus === 'empty') return 'CURRENT UPDATES: NONE QUALIFIED';
    if (summary.feedStatus === 'warming') return 'CURRENT UPDATES: WARMING';
    return 'CURRENT UPDATES: NONE AVAILABLE';
}

export function getFeedEmptyState({
    feedItems = [],
    selectedCategory = ALL_INTEL_CATEGORY,
    feedSearch = '',
    historicalLoading = false,
    historicalData = null,
    intelLoading = false,
    intelStatus = 'reference-only',
} = {}) {
    if (intelLoading || historicalLoading || feedItems.length > 0) return null;
    const effectiveCategory = historicalData && selectedCategory === LIVE_INTEL_CATEGORY
        ? ALL_INTEL_CATEGORY
        : selectedCategory;

    if (effectiveCategory === LIVE_INTEL_CATEGORY) {
        const providerErrorCopy = {
            title: 'CURRENT FEED PROVIDER ERROR',
            message: 'The live news provider queries failed to refresh. Curated cases and public source links remain available.',
        };
        const connectionFailedCopy = {
            title: 'CURRENT FEED CONNECTION FAILED',
            message: 'The cached update service could not be reached. Public source links remain available.',
        };
        const statusCopy = {
            'not-configured': {
                title: 'CURRENT FEED NOT CONFIGURED',
                message: 'The public institutional feed snapshot is awaiting its first refresh.',
            },
            'provider-error': providerErrorCopy,
            unavailable: providerErrorCopy,
            empty: {
                title: 'NO QUALIFYING CURRENT ITEMS',
                message: 'The provider responded, but no recent articles met editorial relevance thresholds. Public source links remain available.',
            },
            'network-error': connectionFailedCopy,
            'store-error': connectionFailedCopy,
            warming: {
                title: 'CURRENT FEED IS WARMING',
                message: 'The first fixed-query snapshot is being prepared. Public source links remain available.',
            },
        }[intelStatus];
        return {
            title: statusCopy?.title || 'NO CURRENT UPDATES AVAILABLE',
            message: statusCopy?.message || 'The cached provider snapshot returned no current items. Public source links remain available.',
            actionLabel: 'SHOW PUBLIC SOURCES',
            action: 'show-public-sources',
        };
    }

    if (feedSearch.trim()) {
        return {
            title: 'NO MATCHING SOURCES',
            message: 'Try a broader actor, issue, region, or publisher.',
            actionLabel: 'CLEAR SEARCH',
            action: 'clear-search',
        };
    }

    if (effectiveCategory !== ALL_INTEL_CATEGORY) {
        return {
            title: 'NO SOURCES IN THIS SECTOR',
            message: 'Return to all sourced intelligence to continue browsing.',
            actionLabel: 'SHOW ALL SOURCES',
            action: 'show-public-sources',
        };
    }

    return {
        title: 'SOURCE LIST UNAVAILABLE',
        message: 'The public reference list could not be loaded. Please try again shortly.',
        actionLabel: null,
        action: null,
    };
}
