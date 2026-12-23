import test from 'node:test';
import assert from 'node:assert/strict';
import {
    auditCaseVoice,
    auditBriefingPortfolio,
    parseCliArgs,
} from '../../scripts/check-briefing-voice.mjs';
import { CASE_STUDIES_2026 } from '../cases/index.mjs';

function makeSources(count) {
    return Array.from({ length: count }, (_, idx) => ({
        url: `https://example.org/source-${idx + 1}`,
        title: `Source ${idx + 1}`,
        publisher: `Publisher ${idx + 1}`,
    }));
}

function makeCleanStep(concept, num) {
    const p1 = `On 12 May 2026, municipal technicians restored electricity in District ${num} after three weeks of rolling outages disrupted clinics and bakeries [1]. Regional transmission lines cross contested administrative boundaries between competing ministries. Local crews therefore waited days for coordinated clearance from provincial regulators and national grid operators, delaying repairs even after spare transformers reached the depot [2]. Shopkeepers kept shutters closed until voltage stabilized across the main feeder line.`;
    const p2 = `Negotiations over repair financing stalled while rival ministries disagreed on tariff collection, emergency subsidies, and cross-border fuel transit fees [3]. Meanwhile, hospital directors spent reserve budgets on diesel fuel just to keep refrigeration running overnight. Residents ultimately carried the cost of institutional deadlock, showing how ${concept.toLowerCase()} shapes daily public services when formal authority and operational leverage diverge.`;
    return {
        title: `Step ${num}`,
        conceptInFocus: concept,
        narration: `${p1}\n\n${p2}`,
    };
}

function makeCleanV2Case() {
    const allSources = makeSources(8);
    const background = [
        'In 2018, regional energy ministers signed a framework agreement intended to integrate national electricity grids and stabilize winter supply across neighbouring provinces [4]. Early interconnection projects lowered wholesale costs during mild seasons and reduced diesel imports for rural towns. Multilateral banks backed the initial substations with concessional loans tied to transparent metering and shared dispatch rules.',
        'By 2024, however, disputes over transit fees, metering audits, and regulatory jurisdiction split the joint operating committee into competing political blocs [5]. When regional fuel deliveries slowed the following autumn, neither central authorities nor provincial operators controlled every physical link. Payment channels froze while each side blamed the other for unpaid balances and missed maintenance deadlines.',
        'Ordinary households, municipal water utilities, and small clinics now face recurring blackouts alongside sharply rising winter utility bills [6]. Communities increasingly rely on private backup generators and informal fuel markets while political talks move slowly toward an enforceable compromise [7]. Local mayors warn that prolonged uncertainty deters private investment across the region.',
    ].join('\n\n');

    return {
        id: 'synthetic-clean-v2',
        briefingVersion: 2,
        sources: allSources.slice(0, 3),
        supplementalSources: allSources.slice(3),
        background,
        backgroundSources: [allSources[3].url, allSources[7].url],
        keyFigures: [
            { value: '3 weeks', label: 'Outage duration', asOf: '2026-05', sourceUrl: allSources[0].url },
            { value: '25%', label: 'Tariff increase', asOf: '2026-05', sourceUrl: allSources[1].url },
        ],
        waypoints: [
            makeCleanStep('Power', 1),
            makeCleanStep('Sovereignty', 2),
            makeCleanStep('Legitimacy', 3),
            makeCleanStep('Interdependence', 4),
        ],
    };
}

test('auditCaseVoice passes a clean v2 briefing meeting all prose, flow, and credibility rules', () => {
    const clean = makeCleanV2Case();
    const result = auditCaseVoice(clean, { strictBudgets: true });
    assert.deepEqual(result.issues, []);
});

test('auditCaseVoice flags repeated same-source citations, staccato runs, formulaic closings, and credibility gaps', () => {
    const base = makeCleanV2Case();
    const badCase = {
        ...base,
        sources: base.sources,
        supplementalSources: [
            base.supplementalSources[0],
            { url: 'https://example.org/uncited-extra', title: 'Uncited Extra', publisher: 'Uncited Press' },
        ], // total 5 < 8; source #5 is uncited once background only cites [4]
        background: base.background.replace(/\[[567]\]/g, '[4]'),
        backgroundSources: [base.supplementalSources[0].url],
        keyFigures: [{ value: '3 weeks', label: 'Outage duration', asOf: '2026-05', sourceUrl: base.sources[0].url }], // 1 < 2
        waypoints: [
            {
                ...base.waypoints[0],
                narration: [
                    'Talks began in May [1]. Officials met in Rome [1]. Envoys left early [1]. Talks failed fast [2].',
                    'Tariffs rose sharply across towns this winter while rival agencies argued over billing rights [2]. Power\u2014the ability to shape choices\u2014drove the standoff.',
                ].join('\n\n'),
            },
            {
                ...base.waypoints[1],
                narration: [
                    base.waypoints[1].narration.split('\n\n')[0],
                    'Rival ministries disputed customs checkpoints across the border corridor [3]. Sovereignty\u2014legal authority over territory\u2014remained contested across the province.',
                ].join('\n\n'),
            },
        ],
    };

    const result = auditCaseVoice(badCase, { strictBudgets: false });
    const rules = new Set(result.issues.map(i => i.rule));
    assert.ok(rules.has('repeated-citation-run'), 'should flag 3+ consecutive sentences repeating [1]');
    assert.ok(rules.has('staccato-paragraph'), 'should flag paragraph with 4+ short sentences all <=12w');
    assert.ok(rules.has('formulaic-concept-closings'), 'should flag consecutive Concept-definition closings');
    assert.ok(rules.has('no-em-dash'), 'should flag any U+2014 em dash anywhere in a case study');
    assert.ok(rules.has('source-count-floor'), 'should flag <8 total sources');
    assert.ok(rules.has('key-figures-floor'), 'should flag <2 keyFigures');
    assert.ok(rules.has('uncited-source'), 'should flag listed source never cited in prose or depth modules');
});

test('parseCliArgs and auditBriefingPortfolio enforce zero issues across all 44 active v2 briefings', () => {
    assert.deepEqual(parseCliArgs(['--strict', '--case=a,b']), { strict: true, caseIds: ['a', 'b'] });
    assert.deepEqual(parseCliArgs(['--case', 'moldova-transnistria-energy-eu-accession']), {
        strict: false,
        caseIds: ['moldova-transnistria-energy-eu-accession'],
    });

    const report = auditBriefingPortfolio(CASE_STUDIES_2026);
    assert.equal(report.checkedCount, 44, 'audit should inspect all 44 active v2 briefings');
    assert.equal(report.cleanCount + report.flaggedCount, report.checkedCount);
    assert.equal(
        report.totalIssues,
        0,
        `All 44 active v2 briefings must pass voice and zero-em-dash audit with 0 issues (found ${report.totalIssues})`,
    );

    const batch3And4Report = auditBriefingPortfolio(CASE_STUDIES_2026, {
        caseIds: [
            'mongolia-coal-critical-minerals-transition',
            'mekong-energy-food-bargain',
            'amazon-indigenous-co-governance',
            'guyana-venezuela-essequibo-icj',
            'bangladesh-ldc-graduation-decision',
            'kyrgyzstan-tajikistan-border-peace',
            'indonesia-nickel-development-bargain',
            'rio-bravo-rio-grande-water-treaty',
            'eu-democracy-shield-fimi-blueprint',
            'subsea-cables-ai-infrastructure-security',
            'eu-critical-medicines-act-supply-chains',
            'pacific-correspondent-banking-financial-lifelines',
        ],
        strictBudgets: true,
    });
    assert.equal(batch3And4Report.checkedCount, 12);
    assert.equal(batch3And4Report.totalIssues, 0, 'Batch 3, Batch 4, and new 2026 briefings must pass strict voice check with 0 issues');
});
