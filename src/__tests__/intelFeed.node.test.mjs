import test from 'node:test';
import assert from 'node:assert/strict';

import {
    LIVE_INTEL_CATEGORY,
    filterIntelForecasts,
    getCurrentFeedLabel,
    getFeedEmptyState,
    isUnInstitutionalOnly,
    mergeIntelSources,
    searchIntelForecasts,
    summarizeIntelSources,
} from '../intelFeed.mjs';

const linkedRecord = overrides => ({
    url: 'https://example.org/report',
    'Entity/Subject': 'Regional ceasefire talks',
    'Topic/Sector': 'Geopolitics / Diplomacy',
    Broad_Category: 'Geopolitics & Conflict',
    Timeline: '2026',
    ...overrides,
});

test('public fallback records remain linked references and are never relabelled as live', () => {
    const [record] = mergeIntelSources({
        publicReferenceItems: [linkedRecord({ isLive: true, Timeline: 'LIVE - Mar 2026' })],
    });

    assert.equal(record.url, 'https://example.org/report');
    assert.equal(record.isLive, false);
    assert.equal(record.isReference, true);
    assert.equal(record._contentStatus, 'public-reference');
    assert.equal(record.Timeline, 'Dated reference · Mar 2026');
    assert.deepEqual(summarizeIntelSources([record]), {
        totalItemCount: 1,
        liveItemCount: 0,
        linkedReferenceCount: 1,
        sourceMode: 'public-reference',
        feedStatus: 'reference-only',
        provider: null,
        coverage: null,
    });
});

test('provider-current records lead public references and exact duplicates are removed', () => {
    const providerRecord = linkedRecord({ _contentStatus: 'provider-current' });
    const distinctSharedSource = linkedRecord({ 'Entity/Subject': 'Regional aid access' });
    const records = mergeIntelSources({
        providerItems: [providerRecord],
        publicReferenceItems: [linkedRecord({}), distinctSharedSource],
    });

    assert.equal(records.length, 2);
    assert.equal(records[0].isLive, true);
    assert.equal(records[1]['Entity/Subject'], 'Regional aid access');
    assert.equal(records[1].isLive, false);
    assert.equal(summarizeIntelSources(records, { sourceMode: 'provider' }).sourceMode, 'provider');
});

test('provider static fallback records are dated references rather than live items', () => {
    const [record] = mergeIntelSources({
        providerItems: [linkedRecord({
            isLive: false,
            _contentStatus: 'static-fallback',
            Timeline: 'LIVE - Feb 2026',
        })],
        publicReferenceItems: [linkedRecord({ Timeline: 'LIVE - Feb 2026' })],
    });

    assert.equal(record.isLive, false);
    assert.equal(record.Timeline, 'Dated reference · Feb 2026');
});

test('live-only filtering over references returns a clear public-source recovery action', () => {
    const records = mergeIntelSources({ publicReferenceItems: [linkedRecord({})] });
    const filtered = filterIntelForecasts({
        forecasts: records,
        selectedCategory: LIVE_INTEL_CATEGORY,
    });
    const emptyState = getFeedEmptyState({
        feedItems: filtered,
        selectedCategory: LIVE_INTEL_CATEGORY,
    });

    assert.deepEqual(filtered, []);
    assert.equal(emptyState.title, 'NO CURRENT UPDATES AVAILABLE');
    assert.equal(emptyState.action, 'show-public-sources');
    assert.match(emptyState.message, /cached provider snapshot/i);
});

test('public cached updates expose accurate fresh and unavailable labels', () => {
    const records = mergeIntelSources({
        providerItems: [linkedRecord({ _contentStatus: 'provider-current', _scraperSource: 'serper-public-cache' })],
    });
    const summary = summarizeIntelSources(records, {
        sourceMode: 'public-cache',
        status: 'fresh',
        provider: 'Serper',
    });

    assert.equal(summary.sourceMode, 'public-cache');
    assert.equal(summary.feedStatus, 'fresh');
    assert.equal(getCurrentFeedLabel(summary), 'CACHED CURRENT UPDATES (1)');
    assert.equal(isUnInstitutionalOnly('UN News RSS'), true);
    const sanitized = mergeIntelSources({
        providerItems: [{
            'Entity/Subject': 'Regional summit \u2014 climate finance talks',
            'Expected Impact/Value': 'Delegates debated debt relief \u2014 and adaptation funds.',
            Timeline: 'CURRENT \u2014 2026-12-21',
            url: 'https://example.org/rss-em-dash',
        }],
    });
    assert.equal(sanitized[0]['Entity/Subject'].includes('\u2014'), false);
    assert.equal(sanitized[0]['Expected Impact/Value'].includes('\u2014'), false);
    assert.equal(sanitized[0].Timeline, 'CURRENT: 2026-12-21');
    assert.equal(isUnInstitutionalOnly('UN News RSS + BBC News RSS'), false);
    assert.equal(
        getCurrentFeedLabel({ liveItemCount: 16, sourceMode: 'public-cache', provider: 'UN News RSS + BBC News RSS' }),
        'CACHED CURRENT UPDATES (16)'
    );
    assert.equal(
        getCurrentFeedLabel({ liveItemCount: 12, sourceMode: 'public-cache', provider: 'UN News RSS' }),
        'UN INSTITUTIONAL REPORTING (12)'
    );
    assert.equal(getCurrentFeedLabel({ liveItemCount: 0, feedStatus: 'not-configured' }), 'CURRENT UPDATES: NOT CONFIGURED');
    assert.equal(getCurrentFeedLabel({ liveItemCount: 0, feedStatus: 'provider-error' }), 'CURRENT UPDATES: PROVIDER ERROR');
    assert.equal(getCurrentFeedLabel({ liveItemCount: 0, feedStatus: 'unavailable' }), 'CURRENT UPDATES: PROVIDER ERROR');
    assert.equal(getCurrentFeedLabel({ liveItemCount: 0, feedStatus: 'empty' }), 'CURRENT UPDATES: NONE QUALIFIED');
    assert.equal(getCurrentFeedLabel({ liveItemCount: 0, feedStatus: 'network-error' }), 'CURRENT UPDATES: CONNECTION FAILED');
    assert.equal(getCurrentFeedLabel({ liveItemCount: 0, feedStatus: 'store-error' }), 'CURRENT UPDATES: CONNECTION FAILED');
    assert.match(getFeedEmptyState({
        feedItems: [],
        selectedCategory: LIVE_INTEL_CATEGORY,
        intelStatus: 'provider-error',
    }).title, /PROVIDER ERROR/);
    assert.match(getFeedEmptyState({
        feedItems: [],
        selectedCategory: LIVE_INTEL_CATEGORY,
        intelStatus: 'empty',
    }).title, /NO QUALIFYING CURRENT ITEMS/);
    assert.match(getFeedEmptyState({
        feedItems: [],
        selectedCategory: LIVE_INTEL_CATEGORY,
        intelStatus: 'network-error',
    }).title, /CONNECTION FAILED/);
});

test('searching supports source metadata and reports a clear no-match action', () => {
    const records = [linkedRecord({
        Source: 'UN News',
        coverage: {
            region: 'Africa',
            issue: 'Governance & Rights',
            sourceRoleLabel: 'Institutional / primary',
            fundingLabel: 'Public broadcaster, UK licence fee',
        },
    })];

    assert.equal(searchIntelForecasts(records, 'un news').length, 1);
    assert.equal(searchIntelForecasts(records, 'africa').length, 1);
    assert.equal(searchIntelForecasts(records, 'governance').length, 1);
    assert.equal(searchIntelForecasts(records, 'institutional').length, 1);
    assert.equal(searchIntelForecasts(records, 'uk licence fee').length, 1);
    assert.equal(searchIntelForecasts(records, 'antarctica').length, 0);
    assert.equal(getFeedEmptyState({
        feedItems: [],
        feedSearch: 'antarctica',
    }).action, 'clear-search');
});

test('loading suppresses false failures and archived years ignore a saved live-only filter', () => {
    const historicalData = [linkedRecord({ isHistorical: true, Timeline: '2025' })];
    const filtered = filterIntelForecasts({
        forecasts: [],
        historicalData,
        selectedCategory: LIVE_INTEL_CATEGORY,
        timelineYear: '2025',
    });

    assert.equal(filtered.length, 1);
    assert.equal(getFeedEmptyState({
        feedItems: [],
        intelLoading: true,
    }), null);
    assert.notEqual(getFeedEmptyState({
        feedItems: [],
        selectedCategory: LIVE_INTEL_CATEGORY,
        historicalData: [],
    }).title, 'NO CURRENT PROVIDER UPDATES');
});
