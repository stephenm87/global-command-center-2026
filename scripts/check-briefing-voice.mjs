import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CASE_STUDIES_2026, countWords, stripCitationMarkers } from '../src/cases/index.mjs';

const TRAILING_SINGLE_CITE_REGEX = /\[\s*(\d+)\s*\][.!?]["”’')\]]*$/;
const ANY_CITE_REGEX = /\[\s*(\d+(?:\s*,\s*\d+)*)\s*\]/g;
const FORMULAIC_CONCEPT_CLOSING_REGEX = /^(?:Power|Sovereignty|Legitimacy|Interdependence)\s*[—–]\s*[^—–]+[—–]/i;

const MIN_SOURCES_FLOOR = 8;
const MIN_KEY_FIGURES_FLOOR = 2;
const MAX_CONSECUTIVE_SAME_CITE = 2;
const STACCATO_MIN_SENTENCES = 4;
const STACCATO_MAX_WORDS = 12;
const MAX_SENTENCE_WORDS = 35;

export function splitParagraphs(text) {
    return String(text || '')
        .split(/\n\s*\n/)
        .map(part => part.trim())
        .filter(Boolean);
}

export function splitSentences(paragraph) {
    const clean = String(paragraph || '').trim();
    if (!clean) return [];
    // Protect common abbreviations and decimal/currency dots before splitting on sentence terminators
    const protectedText = clean
        .replace(/\b(U\.S\.|U\.K\.|U\.N\.|Mr\.|Mrs\.|Ms\.|Dr\.|Prof\.|St\.|No\.|vs\.|etc\.)/g, m => m.replace(/\./g, '\u0000'))
        .replace(/(\d)\.(\d)/g, '$1\u0000$2');
    return protectedText
        .split(/(?<=[.!?]["”’')\]]*)\s+(?=[A-Z0-9"“‘'(])/)
        .map(s => s.replace(/\u0000/g, '.').trim())
        .filter(Boolean);
}

function collectReferencedSourceUrls(caseStudy) {
    const orderedSources = [
        ...(caseStudy.sources || []),
        ...(caseStudy.supplementalSources || []),
    ];
    const urlByNumber = new Map();
    orderedSources.forEach((src, index) => {
        if (src?.url) urlByNumber.set(index + 1, src.url);
    });

    const referenced = new Set();
    const proseBlocks = [
        caseStudy.background || '',
        ...(caseStudy.waypoints || []).map(wp => wp.narration || ''),
    ];
    for (const block of proseBlocks) {
        for (const match of String(block).matchAll(ANY_CITE_REGEX)) {
            for (const token of match[1].split(',')) {
                const num = Number.parseInt(token.trim(), 10);
                const url = urlByNumber.get(num);
                if (url) referenced.add(url);
            }
        }
    }

    const addUrl = url => { if (typeof url === 'string' && url.trim()) referenced.add(url.trim()); };
    const addUrls = urls => {
        if (Array.isArray(urls)) urls.forEach(addUrl);
        else addUrl(urls);
    };

    addUrls(caseStudy.backgroundSources);
    (caseStudy.keyFigures || []).forEach(item => addUrl(item?.sourceUrl));
    (caseStudy.timeline || []).forEach(item => addUrl(item?.sourceUrl));
    (caseStudy.keyTerms || []).forEach(item => addUrl(item?.sourceUrl));
    (caseStudy.debate || []).forEach(item => addUrls(item?.sourceUrls));
    (caseStudy.watchFor || []).forEach(item => addUrl(item?.sourceUrl));
    (caseStudy.influenceCheck || []).forEach(item => addUrls(item?.sourceUrls));
    addUrls(caseStudy.essayBuilder?.sourceUrls);
    (caseStudy.actorMap?.actors || []).forEach(item => addUrl(item?.sourceUrl));
    (caseStudy.actorMap?.connections || []).forEach(item => addUrl(item?.sourceUrl));

    return { orderedSources, referenced };
}

export function auditCaseVoice(caseStudy, { strictBudgets = false } = {}) {
    const issues = [];
    if (!caseStudy || caseStudy.briefingVersion !== 2) {
        return { id: caseStudy?.id || 'unknown', briefingVersion: caseStudy?.briefingVersion || 1, issues };
    }

    const push = (rule, location, message) => issues.push({ rule, location, message });
    const waypoints = Array.isArray(caseStudy.waypoints) ? caseStudy.waypoints : [];
    const minStepWords = strictBudgets ? 120 : 90;
    const minBgWords = strictBudgets ? 150 : 120;

    let consecutiveFormulaicClosings = 0;
    let totalFormulaicClosings = 0;

    waypoints.forEach((wp, idx) => {
        const stepLabel = `step ${idx + 1}`;
        const words = countWords(wp.narration || '');
        if (words < minStepWords || words > 160) {
            push('step-word-budget', stepLabel, `${words} words (target ${minStepWords}–160)`);
        }

        const paragraphs = splitParagraphs(wp.narration);
        if (paragraphs.length !== 2) {
            push('step-paragraph-count', stepLabel, `${paragraphs.length} paragraph(s) (expected 2)`);
        }

        paragraphs.forEach((para, pIdx) => {
            const pLabel = `${stepLabel} p${pIdx + 1}`;
            const sentences = splitSentences(para);

            // 1. Consecutive same-source [n] run
            let lastCite = null;
            let run = 0;
            for (const sentence of sentences) {
                const m = sentence.match(TRAILING_SINGLE_CITE_REGEX);
                const cite = m ? m[1] : null;
                if (cite && cite === lastCite) {
                    run += 1;
                } else {
                    lastCite = cite;
                    run = cite ? 1 : 0;
                }
                if (run === MAX_CONSECUTIVE_SAME_CITE + 1) {
                    push(
                        'repeated-citation-run',
                        pLabel,
                        `repeats [${cite}] on 3+ consecutive sentences; group once at the end of the shared point`,
                    );
                }
            }

            // 2. Staccato paragraph rhythm & overlong sentences
            const lengths = sentences.map(s => countWords(stripCitationMarkers(s)));
            if (lengths.length >= STACCATO_MIN_SENTENCES && lengths.every(len => len <= STACCATO_MAX_WORDS)) {
                push(
                    'staccato-paragraph',
                    pLabel,
                    `all ${lengths.length} sentences are <=${STACCATO_MAX_WORDS} words (max ${Math.max(...lengths)}w); add a linking sentence for flow`,
                );
            }
            lengths.forEach((len, sIdx) => {
                if (len > MAX_SENTENCE_WORDS) {
                    push('overlong-sentence', `${pLabel} s${sIdx + 1}`, `${len} words (>${MAX_SENTENCE_WORDS}w limit)`);
                }
            });
        });

        // 3. Repeated formulaic "Concept (em/en dash) definition" closing sentences
        const lastPara = paragraphs[paragraphs.length - 1] || '';
        const lastSentences = splitSentences(lastPara);
        const closing = stripCitationMarkers(lastSentences[lastSentences.length - 1] || '').trim();
        if (FORMULAIC_CONCEPT_CLOSING_REGEX.test(closing)) {
            consecutiveFormulaicClosings += 1;
            totalFormulaicClosings += 1;
            if (consecutiveFormulaicClosings === 2) {
                push(
                    'formulaic-concept-closings',
                    stepLabel,
                    'repeats formulaic concept-definition dash closing template on consecutive steps; vary natural phrasing',
                );
            }
        } else {
            consecutiveFormulaicClosings = 0;
        }
    });

    if (totalFormulaicClosings >= 3 && !issues.some(i => i.rule === 'formulaic-concept-closings')) {
        push(
            'formulaic-concept-closings',
            'waypoints',
            `uses formulaic concept-definition dash closing template on ${totalFormulaicClosings} steps; vary phrasing`,
        );
    }

    // 4. Background budget & sentence length
    const bgWords = countWords(caseStudy.background || '');
    if (bgWords < minBgWords || bgWords > 200) {
        push('background-word-budget', 'background', `${bgWords} words (target ${minBgWords}–200)`);
    }
    const bgParas = splitParagraphs(caseStudy.background);
    if (strictBudgets && bgParas.length !== 3) {
        push('background-paragraph-count', 'background', `${bgParas.length} paragraph(s) (target 3)`);
    }
    bgParas.forEach((para, pIdx) => {
        splitSentences(para).forEach((s, sIdx) => {
            const len = countWords(stripCitationMarkers(s));
            if (len > MAX_SENTENCE_WORDS) {
                push('overlong-sentence', `background p${pIdx + 1} s${sIdx + 1}`, `${len} words (>${MAX_SENTENCE_WORDS}w limit)`);
            }
        });
    });

    // 5. Credibility floor: source depth, keyFigures, and zero uncited sources
    const { orderedSources, referenced } = collectReferencedSourceUrls(caseStudy);
    if (orderedSources.length < MIN_SOURCES_FLOOR) {
        push(
            'source-count-floor',
            'sources',
            `${orderedSources.length} total sources (target >=${MIN_SOURCES_FLOOR} verified sources)`,
        );
    }
    const keyFiguresCount = Array.isArray(caseStudy.keyFigures) ? caseStudy.keyFigures.length : 0;
    if (keyFiguresCount < MIN_KEY_FIGURES_FLOOR) {
        push(
            'key-figures-floor',
            'keyFigures',
            `${keyFiguresCount} keyFigures (target ${MIN_KEY_FIGURES_FLOOR}–3)`,
        );
    }
    orderedSources.forEach((src, index) => {
        if (src?.url && !referenced.has(src.url)) {
            push(
                'uncited-source',
                `source [${index + 1}]`,
                `listed source "${src.publisher || src.title}" is never cited in prose or depth modules`,
            );
        }
    });

    // 6. Zero em dashes (U+2014) anywhere in case-study text fields
    const scanForEmDash = (value, fieldPath) => {
        if (typeof value === 'string') {
            if (value.includes('\u2014')) {
                push('no-em-dash', fieldPath, 'contains an em dash (U+2014); replace with natural punctuation');
            }
        } else if (Array.isArray(value)) {
            value.forEach((entry, idx) => scanForEmDash(entry, `${fieldPath}[${idx}]`));
        } else if (value && typeof value === 'object') {
            for (const [k, v] of Object.entries(value)) {
                if (k === 'url' || k === 'sourceUrl' || k === 'sourceUrls' || k === 'alternateUrls' || k === 'backgroundSources') {
                    continue;
                }
                scanForEmDash(v, fieldPath ? `${fieldPath}.${k}` : k);
            }
        }
    };
    scanForEmDash(caseStudy, '');

    return { id: caseStudy.id, briefingVersion: 2, issues };
}

export function auditBriefingPortfolio(cases, { caseIds = null, strictBudgets = false } = {}) {
    const idFilter = Array.isArray(caseIds) && caseIds.length > 0 ? new Set(caseIds) : null;
    const selected = cases.filter(c => {
        if (idFilter) return idFilter.has(c.id);
        return c.briefingVersion === 2;
    });

    const results = selected.map(c => auditCaseVoice(c, { strictBudgets }));
    const byRule = {};
    let totalIssues = 0;
    for (const r of results) {
        for (const issue of r.issues) {
            byRule[issue.rule] = (byRule[issue.rule] || 0) + 1;
            totalIssues += 1;
        }
    }
    return {
        checkedCount: results.length,
        cleanCount: results.filter(r => r.issues.length === 0).length,
        flaggedCount: results.filter(r => r.issues.length > 0).length,
        totalIssues,
        byRule,
        results,
    };
}

export function parseCliArgs(argv = []) {
    let strict = false;
    const caseIds = [];
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === '--strict') {
            strict = true;
        } else if (arg.startsWith('--case=')) {
            caseIds.push(...arg.slice(7).split(',').map(s => s.trim()).filter(Boolean));
        } else if (arg === '--case' && argv[i + 1]) {
            caseIds.push(...argv[i + 1].split(',').map(s => s.trim()).filter(Boolean));
            i += 1;
        }
    }
    return { strict, caseIds };
}

function runCli() {
    const { strict, caseIds } = parseCliArgs(process.argv.slice(2));
    if (caseIds.length > 0) {
        const known = new Set(CASE_STUDIES_2026.map(c => c.id));
        const unknown = caseIds.filter(id => !known.has(id));
        if (unknown.length > 0) {
            console.error(`[content:voice-check] Unknown case ID(s): ${unknown.join(', ')}`);
            process.exit(1);
        }
    }

    const report = auditBriefingPortfolio(CASE_STUDIES_2026, {
        caseIds,
        strictBudgets: strict,
    });

    console.log(
        `[content:voice-check] Checked ${report.checkedCount} v2 briefing(s) (${strict ? 'strict' : 'advisory'} mode): `
        + `${report.cleanCount} clean, ${report.flaggedCount} with findings (${report.totalIssues} total)`,
    );

    if (Object.keys(report.byRule).length > 0) {
        console.log('\nFindings by rule:');
        for (const [rule, count] of Object.entries(report.byRule).sort((a, b) => b[1] - a[1])) {
            console.log(`  • ${rule}: ${count}`);
        }
    }

    const flagged = report.results.filter(r => r.issues.length > 0);
    if (flagged.length > 0) {
        console.log('\nFlagged briefings:');
        for (const item of flagged) {
            console.log(`  ${item.id} (${item.issues.length}):`);
            for (const issue of item.issues) {
                console.log(`    - [${issue.rule}] ${issue.location}: ${issue.message}`);
            }
        }
    }

    if (strict && report.totalIssues > 0) {
        process.exit(1);
    }
}

const isDirectRun = process.argv[1]
    && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
    runCli();
}
