import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, readAppWorkspaceSource } from './_helpers/readAppSources.mjs';

function hexToLuminance(hex) {
    const clean = hex.replace('#', '');
    const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
    const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
    const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
    const toLinear = c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(fgHex, bgHex) {
    const l1 = hexToLuminance(fgHex);
    const l2 = hexToLuminance(bgHex);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test('intel-card uses valid phrasing content inside <button>, calls openBriefing on BRIEFING ->, and avoids raw footer asterisks', () => {
    const appSource = readAppWorkspaceSource();
    const appRootJsx = fs.readFileSync(path.join(REPO_ROOT, 'src/App.jsx'), 'utf8');
    const teacherGuide = fs.readFileSync(path.join(REPO_ROOT, 'teacher-guide.html'), 'utf8');

    assert.ok(!appSource.includes('aria-label={`Open intelligence detail:'), 'intel-card must not override visible text with mismatched aria-label');
    assert.match(appSource, /<article[\s\S]{0,200}?className=\{`intel-card\b/, 'intel-card must render as <article>');

    const triggerBlockMatch = appSource.match(/className="intel-card-trigger"[\s\S]*?<\/button>/);
    assert.ok(triggerBlockMatch, 'Expected <button className="intel-card-trigger"> block');
    assert.ok(!/<div\b/.test(triggerBlockMatch[0]), 'HTML <button className="intel-card-trigger"> must contain phrasing <span> elements, never <div>');

    // Blocker #2 regression guard: card BRIEFING -> must invoke onOpenBriefing/openBriefing(forecast.caseStudyId) and App.jsx wires onOpenBriefing={openBriefing}
    assert.match(
        appSource,
        /className="card-briefing-btn"[\s\S]{0,160}?onClick=\{\(\)\s*=>\s*(?:onOpenBriefing|openBriefing)\(forecast\.caseStudyId\)\}/,
        'card-briefing-btn must call openBriefing/onOpenBriefing(forecast.caseStudyId) rather than navigateView directly'
    );
    assert.match(appRootJsx, /onOpenBriefing=\{openBriefing\}/, 'App.jsx must pass openBriefing to IntelSidebar');

    assert.ok(!appSource.includes('**Stephen Martinez'), 'Footer attribution must use <strong> rather than raw Markdown asterisks');
    assert.match(appSource, /<strong>Stephen Martinez/);

    assert.ok(!teacherGuide.includes('fonts.googleapis.com'), 'teacher-guide.html must use self-hosted /assets/fonts/fonts.css');
    assert.match(teacherGuide, /href="\/assets\/fonts\/fonts\.css"/);
});

test('GuidedBriefings displays Showing X of Y cases with Show all button and UI accent text colors pass >=4.5:1 WCAG AA contrast', () => {
    const briefingsSource = fs.readFileSync(path.join(REPO_ROOT, 'src/GuidedBriefings.jsx'), 'utf8');
    const appRootJsx = fs.readFileSync(path.join(REPO_ROOT, 'src/App.jsx'), 'utf8');

    assert.match(briefingsSource, /Showing\s+\{displayedTours\.length\}\s+of\s+\{visibleTours\.length\}/, 'GuidedBriefings must report Showing X of Y cases');
    assert.match(briefingsSource, /Show all \{visibleTours\.length\}/, 'GuidedBriefings must offer Show all button');
    assert.match(appRootJsx, /\['globe',\s*'🌎',\s*'LIVE GLOBE'\]/, 'Top nav must include LIVE GLOBE');
    assert.match(appRootJsx, /\['briefings',\s*'▤',\s*'GUIDED BRIEFINGS'\]/, 'Top nav must include GUIDED BRIEFINGS');
    assert.ok(!appRootJsx.includes("'NEXUS'") && !appRootJsx.includes('NexusWorkspace'), 'Top nav and App shell must remove NEXUS tab and NexusWorkspace');
    assert.ok(!briefingsSource.includes('Explore this actor in Nexus'), 'GuidedBriefings must remove Explore this actor in Nexus button');

    // Verify computed WCAG 2.1 AA (>= 4.5:1) contrast on accessible text accents
    assert.ok(contrastRatio('#ff5c99', '#0a0e1a') >= 4.5, '#ff5c99 conflict category label must achieve >=4.5:1 on #0a0e1a');
    assert.ok(contrastRatio('#ff5c99', '#1b2b28') >= 4.5, '#ff5c99 conflict category label must achieve >=4.5:1 on active Africa-tinted library card (#8fda66 @ 9% over #101a22)');
    const briefingsCss = fs.readFileSync(path.join(REPO_ROOT, 'src/GuidedBriefings.css'), 'utf8');
    assert.match(briefingsCss, /\.briefing-tour-list button\.active\s*\{[^}]*9%,\s*var\(--briefing-raised\)/);
    assert.ok(contrastRatio('#ff6b6b', '#101624') >= 4.5, '#ff6b6b Marxism theory label must achieve >=4.5:1 on #101624');
    assert.ok(contrastRatio('#ffffff', '#7a0099') >= 4.5, 'Code of Conduct #ffffff on #7a0099 must achieve >=4.5:1');
});

test('GuidedBriefings C4 depth panels preserve [hidden] display:none and constrain CSS Grid tracks across desktop and mobile', () => {
    const briefingsCss = fs.readFileSync(path.join(REPO_ROOT, 'src/GuidedBriefings.css'), 'utf8');
    assert.match(briefingsCss, /\.guided-briefings\s+\[hidden\]\s*\{\s*display:\s*none;\s*\}/, 'GuidedBriefings CSS must preserve [hidden] display:none across display:grid panels');
    assert.match(briefingsCss, /\.go-deeper-panel\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/, '.go-deeper-panel must constrain grid track to minmax(0, 1fr)');
    assert.match(briefingsCss, /\.depth-block\s*\{[^}]*min-width:\s*0/, '.depth-block must set min-width: 0 inside .go-deeper-panel');
    assert.match(briefingsCss, /\.concept-cards\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/, '.concept-cards must render 2x2 on desktop');
    assert.match(briefingsCss, /\.timeline-strip\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fill,\s*minmax\(min\(/, '.timeline-strip must wrap cards so none are cut off');
    assert.ok(
        !/\.(?:influence-steps|key-figures-grid|debate-pair|go-deeper-panel)[^{]*\{[^}]*grid-template-columns:\s*1fr\b/.test(briefingsCss),
        'C4 grid containers must use minmax(0, 1fr) rather than bare 1fr across desktop and mobile rules',
    );
    const desktopKeyFiguresIdx = briefingsCss.indexOf('.key-figures-grid {\n    display: grid;');
    const mobileKeyFiguresIdx = briefingsCss.lastIndexOf('.key-figures-grid { grid-template-columns: minmax(0, 1fr); }');
    assert.ok(desktopKeyFiguresIdx > -1 && mobileKeyFiguresIdx > desktopKeyFiguresIdx,
        '.key-figures-grid mobile single-column @media rule must appear after the 3-column desktop rule so cards stack on phones');
});

test('user-facing UI, active briefings, HTML pages, public datasets, and Netlify functions contain zero U+2014 em dashes', () => {
    const collectFiles = (relDir, { ignoreDirs = [] } = {}) => {
        const absDir = path.join(REPO_ROOT, relDir);
        const results = [];
        for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
            const relPath = path.join(relDir, entry.name);
            if (entry.isDirectory()) {
                if (ignoreDirs.includes(entry.name)) continue;
                results.push(...collectFiles(relPath, { ignoreDirs }));
            } else if (/\.(?:js|jsx|mjs|css|html|json|csv)$/.test(entry.name)) {
                results.push(relPath);
            }
        }
        return results;
    };

    const filesToCheck = [
        'index.html',
        'teacher-guide.html',
        'public/context-cards/index.html',
        'public/live_intel.json',
        'public/historical_2023.json',
        'public/historical_2024.json',
        'public/historical_2025.json',
        'public/Global_Forecasts_2026_Enriched.csv',
        ...collectFiles('src', { ignoreDirs: ['__tests__'] }),
        ...collectFiles('netlify/functions', { ignoreDirs: ['__tests__'] }),
    ];

    const offenders = [];
    for (const relPath of filesToCheck) {
        const content = fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
        if (content.includes('\u2014')) {
            const count = (content.match(/\u2014/g) || []).length;
            offenders.push(`${relPath} (${count})`);
        }
    }

    assert.deepEqual(offenders, [], `Found forbidden U+2014 em dashes in user-facing files: ${offenders.join(', ')}`);
});

test('MineralsModal contrast passes WCAG AA, modals use dark scrollbars, mobile header keeps brand visible, and App traps modal Tab focus & guards Space/KeyL', () => {
    const appCss = fs.readFileSync(path.join(REPO_ROOT, 'src/App.css'), 'utf8');
    const appJsx = fs.readFileSync(path.join(REPO_ROOT, 'src/App.jsx'), 'utf8');
    const mineralsJsx = fs.readFileSync(path.join(REPO_ROOT, 'src/components/MineralsModal.jsx'), 'utf8');

    // MineralsModal colors on #0a0e1a must pass WCAG AA (>= 4.5:1)
    assert.match(appCss, /\.minerals-table thead th\s*\{[^}]*color:\s*#b8c7dc;/);
    assert.match(appCss, /\.price-unit\s*\{[^}]*color:\s*#a3b4cb;/);
    assert.match(appCss, /\.origins-cell\s*\{[^}]*color:\s*#ccd7e6;/);
    assert.match(appCss, /\.players-cell\s*\{[^}]*color:\s*#b8c7dc;/);
    assert.match(appCss, /\.minerals-footer\s*\{[^}]*color:\s*#9fb1c8;/);
    for (const hex of ['#b8c7dc', '#a3b4cb', '#ccd7e6', '#9fb1c8']) {
        assert.ok(contrastRatio(hex, '#0a0e1a') >= 4.5, `MineralsModal color ${hex} must achieve >=4.5:1 on #0a0e1a`);
    }
    assert.match(mineralsJsx, /className="minerals-table-scroll"/, 'MineralsModal must wrap table in horizontal scroll region');

    // Dark-theme modal scrollbars
    assert.match(appCss, /\.modal-content\s*\{[^}]*color-scheme:\s*dark;/);
    assert.match(appCss, /\.modal-content\s*\{[^}]*scrollbar-color:/);
    assert.match(appCss, /\.modal-content::-webkit-scrollbar-thumb/);

    // Narrow mobile (<480px / 30rem) keeps brand label visible
    const narrowMediaIdx = appCss.indexOf('@media (max-width: 30rem)');
    assert.ok(narrowMediaIdx > -1, 'Expected @media (max-width: 30rem) block');
    const narrowBlock = appCss.slice(narrowMediaIdx, narrowMediaIdx + 350);
    assert.ok(!narrowBlock.includes('display: none'), 'Mobile <480px header must keep .logo-text visible');
    assert.match(narrowBlock, /\.logo-text\s*\{[^}]*display:\s*inline;/);

    // Keyboard shortcut guards & modal Tab focus trap
    assert.match(appJsx, /if\s*\(viewMode !== 'globe' \|\| hasOpenModal \|\| hasModifier\)\s*return;/);
    assert.match(appJsx, /if\s*\(e\.code === 'Space' && !isInteractive\)/);
    assert.match(appJsx, /if\s*\(e\.code === 'KeyL' && !isTyping && stressLevel > 70\)/);
    assert.match(appJsx, /const handleModalTab = e => \{\s*if \(e\.key !== 'Tab'\) return;/);
    assert.match(appJsx, /document\.addEventListener\('keydown', handleModalTab\)/);
});

test('App.css dark-surface rules pass WCAG AA, public/robots.txt is valid, and CaseActorMapFlat aria-labels include visible text', () => {
    const appCss = fs.readFileSync(path.join(REPO_ROOT, 'src/App.css'), 'utf8');
    const screenCss = appCss.slice(0, appCss.indexOf('@media print'));
    assert.doesNotMatch(screenCss, /color:\s*#(?:666|888)\b/i, 'App.css dark-mode rules must not use low-contrast #666 or #888 text');

    const robots = fs.readFileSync(path.join(REPO_ROOT, 'public/robots.txt'), 'utf8');
    assert.match(robots, /^User-agent:\s*\*/m, 'public/robots.txt must declare User-agent');
    assert.match(robots, /^Allow:\s*\//m, 'public/robots.txt must allow crawling');

    const flatMap = fs.readFileSync(path.join(REPO_ROOT, 'src/components/CaseActorMapFlat.jsx'), 'utf8');
    assert.match(flatMap, /aria-label=\{\`\$\{slot\.actor\.name\} No single place, global level\`\}/);
    assert.match(flatMap, /const ariaLabel = visibleNote\s*\?\s*\`\$\{m\.actor\.name\} \$\{visibleNote\}, \$\{m\.actor\.level\} level\`/);
});

