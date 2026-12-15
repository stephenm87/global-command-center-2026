import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { geoDistance, geoOrthographic } from 'd3-geo';
import { REPO_ROOT } from './_helpers/readAppSources.mjs';
import {
    GLOBE_RADIUS,
    MIN_3D_VISIBLE_ARROW_PX,
    computeArcProfile,
    computeArcScreenMetrics,
    computeCameraPose,
    computeFlatTargetView,
    computeFloatingBadgeScreenSlots,
    fitCameraToActors,
    interpolateCamera,
    latLngAltToVec3,
    projectPointWithPose,
    unprojectScreenToGlobeSpace,
    vec3ToLatLngAlt,
} from '../components/actorMapCamera.mjs';
import {
    CLUSTER_DOT_RADIUS,
    actorLabelBox,
    boxIntersectsArcs,
    buildFlatArcGeometry,
    buildStepClusterIndex,
    countryLabelBox,
    isRelatedActorMapItem,
    isStepConnectionVisible,
    linkLabelBox,
    resolveMarkerCollisions,
    segmentIntersectsBox,
    solveActorMapLabels,
    splitActorLabelLines,
} from '../components/actorMapLayout.mjs';
import {
    HONEST_3D_LOADING_MESSAGE,
    SLOW_THROUGHPUT_BYTES_PER_SEC,
    actorMapLoadingStatus,
    chooseActorMapMode,
    isLowPowerDeviceConfig,
    isSlowConnectionConfig,
    isSlowMeasuredThroughput,
    measureResourceThroughput,
    preferWebpUrl,
} from '../components/actorMapMode.mjs';
import { parseBriefingEntryFromSearch } from '../navigationState.mjs';
import { normalizeCaseStudy } from '../cases/schema.mjs';
import { CASE_STUDIES_2026 } from '../cases/index.mjs';
import { EXPECTED_ACTOR_MAP_IDS } from './_helpers/expectedActorMaps.mjs';

test('latLngAltToVec3 and vec3ToLatLngAlt invert accurately and camera flights never enter the globe', () => {
    for (const [lat, lng, alt] of [[21.3349, 95.0844, 0], [9.5611, 44.0667, 0.04], [-12.5, -75.2, 0.25], [31.5, 34.75, 0]]) {
        const v = latLngAltToVec3(lat, lng, alt);
        const back = vec3ToLatLngAlt(v[0], v[1], v[2]);
        assert.ok(Math.abs(back.lat - lat) < 1e-4, `lat mismatch ${back.lat} vs ${lat}`);
        assert.ok(Math.abs(back.lng - lng) < 1e-4, `lng mismatch ${back.lng} vs ${lng}`);
        assert.ok(Math.abs(back.alt - alt) < 1e-4, `alt mismatch ${back.alt} vs ${alt}`);
    }

    const endpoints = [
        { lat: 20.6, lng: 95.5, dist: 0.09, tilt: 54 },
        { lat: 16.5, lng: 107.0, dist: 0.56, tilt: 36 },
        { lat: 13.0, lng: 36.5, dist: 0.92, tilt: 26 },
        { lat: 16.0, lng: 106.0, dist: 1.65, tilt: 14 },
    ];
    for (let i = 0; i < endpoints.length; i += 1) {
        for (let j = 0; j < endpoints.length; j += 1) {
            for (let s = 0; s <= 20; s += 1) {
                const k = s / 20;
                const cam = interpolateCamera(endpoints[i], endpoints[j], k);
                const pose = computeCameraPose(cam);
                assert.ok(
                    pose.distanceFromCenter > GLOBE_RADIUS * 1.02,
                    `camera dipped too close to sphere during flight (${i}->${j} k=${k}: ${pose.distanceFromCenter})`,
                );
            }
        }
    }
});

test('fitCameraToActors frames every actor in all actorMap steps across 390px-1900px', () => {
    const actorMapCases = CASE_STUDIES_2026.filter(c => c.actorMap);
    assert.equal(actorMapCases.length, EXPECTED_ACTOR_MAP_IDS.length);
    assert.equal(
        CASE_STUDIES_2026.filter(c => !c.actorMap).length,
        CASE_STUDIES_2026.length - EXPECTED_ACTOR_MAP_IDS.length,
    );

    const viewports = [
        [358, 440],
        [362, 440],
        [534, 540],
        [700, 520],
        [840, 580],
        [1200, 620],
    ];

    for (const cs of actorMapCases) {
        const actorById = new Map(cs.actorMap.actors.map(a => [a.id, a]));
        for (const step of cs.actorMap.steps) {
            const { clusters, actorToCluster } = buildStepClusterIndex(step);
            const surface = [
                ...step.actors
                    .filter(entry => !actorToCluster.has(entry.id))
                    .map(entry => actorById.get(entry.id))
                    .filter(actor => actor && actor.location.kind !== 'noSinglePlace')
                    .map(actor => (
                        actor.location.kind === 'pin'
                            ? { lat: actor.location.latitude, lng: actor.location.longitude }
                            : { lat: actor.location.anchor.latitude, lng: actor.location.anchor.longitude }
                    )),
                ...clusters.map(c => ({ lat: c.lat, lng: c.lng })),
            ];
            const floatingActors = step.actors
                .map(entry => actorById.get(entry.id))
                .filter(actor => actor?.location.kind === 'noSinglePlace');
            const hasFloating = floatingActors.length > 0;

            for (const [w, h] of viewports) {
                const fitted = fitCameraToActors(step.cam, surface, w, h, { hasFloatingBadges: hasFloating });
                const pose = computeCameraPose(fitted);
                for (const pt of surface) {
                    const proj = projectPointWithPose(latLngAltToVec3(pt.lat, pt.lng, pose.visBase), pose, w, h);
                    assert.ok(proj.visibleOnHorizon, `${cs.id} step ${step.key} at ${w}x${h}: actor behind horizon`);
                    assert.ok(proj.x >= 18 && proj.x <= w - 18, `${cs.id} step ${step.key} at ${w}x${h}: x=${proj.x} out of margins`);
                    assert.ok(proj.y >= 18 && proj.y <= h - 18, `${cs.id} step ${step.key} at ${w}x${h}: y=${proj.y} out of margins`);
                }
                const slots = computeFloatingBadgeScreenSlots(floatingActors, w, h);
                for (let i = 0; i < slots.length; i += 1) {
                    const s = slots[i];
                    const geo = unprojectScreenToGlobeSpace(s.cx, s.cy, pose, w, h, 50, GLOBE_RADIUS);
                    const back = projectPointWithPose(latLngAltToVec3(geo.lat, geo.lng, geo.alt, GLOBE_RADIUS), pose, w, h, 50);
                    assert.ok(
                        back.x >= 10 && back.x <= w - 10 && back.y >= 10 && back.y <= h - 10,
                        `${cs.id} step ${step.key} at ${w}x${h}: floating actor ${s.id} projected out of 3D frame (${back.x.toFixed(1)}, ${back.y.toFixed(1)})`,
                    );
                    for (let j = i + 1; j < slots.length; j += 1) {
                        const b = slots[j];
                        const ox = Math.min(s.cx + s.w / 2, b.cx + b.w / 2) - Math.max(s.cx - s.w / 2, b.cx - b.w / 2);
                        const oy = Math.min(s.cy + 35, b.cy + 35) - Math.max(s.cy - 19, b.cy - 19);
                        assert.ok(
                            !(ox > 0 && oy > 0),
                            `${cs.id} step ${step.key} at ${w}x${h}: floating badge overlap ${s.id} <-> ${b.id}`,
                        );
                    }
                }
            }
        }
    }
});

test('computeArcProfile stays low on close views and casts ground shadows only on short non-drop arcs', () => {
    const shortClose = computeArcProfile([96.13, 19.75], [95.08, 21.33], { camDist: 0.09, type: 'conflict' });
    assert.ok(shortClose.peak <= 0.003, `close-view arc peak should read as line over ground, got ${shortClose.peak}`);
    assert.equal(shortClose.castShadow, true);
    assert.ok(Array.isArray(shortClose.shadowPts));

    const longRegional = computeArcProfile([34.75, 31.5], [44.07, 9.56], { camDist: 0.58, type: 'support' });
    assert.ok(longRegional.lenDeg > 12);
    assert.equal(longRegional.castShadow, false);
    assert.equal(longRegional.shadowPts, null);

    const dropArc = computeArcProfile([38.0, 42.0], [96.15, 16.8], { camDist: 0.5, isDrop: true, fromAlt: 0.25 });
    assert.equal(dropArc.castShadow, false);
    assert.equal(dropArc.shadowPts, null);
});

test('computeFloatingBadgeScreenSlots keeps floating badges inside frame and unprojection round-trips cleanly', () => {
    const pose = computeCameraPose({ lat: 16.0, lng: 106.0, dist: 1.65, tilt: 14 });
    for (const [w, h] of [[358, 440], [700, 520], [1100, 620]]) {
        const slots = computeFloatingBadgeScreenSlots(
            [{ id: 'a', name: 'Donor governments' }, { id: 'b', name: 'UN Security Council (14 of 15)' }],
            w,
            h,
        );
        for (const s of slots) {
            assert.ok(s.cx - s.w / 2 >= 10 && s.cx + s.w / 2 <= w - 10, `badge horizontal overflow at ${w}`);
            assert.ok(s.cy - s.h / 2 >= 8 && s.cy + s.h / 2 <= h * 0.5, `badge vertical overflow at ${w}x${h}`);
            const geo = unprojectScreenToGlobeSpace(s.cx, s.cy, pose, w, h);
            assert.ok(geo.alt > pose.visBase * 2, 'floating anchor must sit cleanly above terrain');
            const back = projectPointWithPose(latLngAltToVec3(geo.lat, geo.lng, geo.alt), pose, w, h);
            assert.ok(Math.abs(back.x - s.cx) < 1.5 && Math.abs(back.y - s.cy) < 1.5);
        }
    }
});

test('solveActorMapLabels avoids all marker/label overlaps and keeps lower-priority labels hidden on narrow views', () => {
    const boxOverlap = (a, b) => !(a.x1 <= b.x0 || a.x0 >= b.x1 || a.y1 <= b.y0 || a.y0 >= b.y1);
    const placed = solveActorMapLabels({
        width: 358,
        height: 440,
        reservedBoxes: [{ x0: 8, y0: 320, x1: 140, y1: 432 }],
        floatingBadges: [{ cx: 179, cy: 28, w: 220, h: 38 }],
        markers: [
            { id: 'a', x: 180, y: 200, r: 9 },
            { id: 'b', x: 192, y: 206, r: 9 },
            { id: 'c', x: 165, y: 215, r: 7 },
        ],
        actorLabels: [
            { id: 'a', name: 'Military authorities', note: 'Naypyidaw', x: 180, y: 200, r: 9, preferredSide: 'r', priority: 100 },
            { id: 'b', name: 'Displaced villagers', note: 'Pakokku', x: 192, y: 206, r: 9, preferredSide: 't', priority: 80 },
            { id: 'c', name: 'Magwe interim government', note: 'formed March 2026', x: 165, y: 215, r: 7, preferredSide: 'l', priority: 60 },
        ],
        linkLabels: [
            { id: 'l1', label: 'Intensifies offensives', priority: 50, candidates: [{ x: 185, y: 203 }, { x: 140, y: 245 }] },
        ],
        countryLabels: [
            { name: 'Myanmar', x: 182, y: 202 },
        ],
    });

    const visibleBoxes = [];
    for (const res of placed.actors.values()) {
        if (res.visible) visibleBoxes.push(res.box);
    }
    for (const res of placed.links.values()) {
        if (res.visible) visibleBoxes.push(res.box);
    }
    for (const res of placed.countries.values()) {
        if (res.visible) visibleBoxes.push(res.box);
    }

    assert.ok(placed.actors.get('a').visible, 'highest-priority actor label should stay visible');
    for (let i = 0; i < visibleBoxes.length; i += 1) {
        const b = visibleBoxes[i];
        assert.ok(b.x0 >= 8 && b.x1 <= 350 && b.y0 >= 8 && b.y1 <= 432, 'label must stay inside frame');
        for (let j = i + 1; j < visibleBoxes.length; j += 1) {
            assert.ok(!boxOverlap(b, visibleBoxes[j]), 'no two visible labels may overlap');
        }
    }

    assert.ok(actorLabelBox(100, 100, 8, 'r', 'Test').x0 > 100);
    assert.ok(actorLabelBox(100, 100, 8, 't', 'Test Title', '', 24).x0 > actorLabelBox(100, 100, 8, 't', 'Test Title', '', 0).x0);
    assert.ok(linkLabelBox(100, 100, 'Link').x0 < 100);
    assert.ok(countryLabelBox(100, 100, 'Myanmar').y1 > 100);
    assert.deepEqual(splitActorLabelLines('Federal Government of Somalia'), ['Federal Government', 'of Somalia']);
    assert.equal(segmentIntersectsBox({ x: 0, y: 10 }, { x: 100, y: 10 }, { x0: 40, y0: 5, x1: 60, y1: 15 }, 0), true);
    assert.equal(segmentIntersectsBox({ x: 0, y: 30 }, { x: 100, y: 30 }, { x0: 40, y0: 5, x1: 60, y1: 15 }, 2), false);
});

test('chooseActorMapMode, isLowPowerDeviceConfig, antimeridian wrap, and step=all parsing enforce lazy-loading rules', () => {
    // WebGL unavailable, reduced-motion, or forced fallback must stay flat regardless of userChoice/inView
    for (const forceFlat of [
        { webgl: false, reducedMotion: false, fallbackForced: false },
        { webgl: true, reducedMotion: true, fallbackForced: false },
        { webgl: true, reducedMotion: false, fallbackForced: true },
    ]) {
        for (const lowPower of [false, true]) {
            for (const userChoice of [null, '3d', 'flat']) {
                for (const inView of [false, true]) {
                    assert.equal(
                        chooseActorMapMode({ ...forceFlat, lowPower, userChoice, inView }),
                        'flat',
                    );
                }
            }
        }
    }

    // Mobile/low-power defaults to flat even in view, until explicit tap
    assert.equal(chooseActorMapMode({ webgl: true, lowPower: true, userChoice: null, inView: false }), 'flat');
    assert.equal(chooseActorMapMode({ webgl: true, lowPower: true, userChoice: null, inView: true }), 'flat');
    assert.equal(chooseActorMapMode({ webgl: true, lowPower: true, userChoice: '3d', inView: true }), '3d');

    // Desktop defers 3D until scrolled into view, and respects manual switch back to 2D
    assert.equal(chooseActorMapMode({ webgl: true, lowPower: false, userChoice: null, inView: false }), 'flat');
    assert.equal(chooseActorMapMode({ webgl: true, lowPower: false, userChoice: null, inView: true }), '3d');
    assert.equal(chooseActorMapMode({ webgl: true, lowPower: false, userChoice: 'flat', inView: true }), 'flat');

    // Device capability heuristics
    assert.equal(isLowPowerDeviceConfig({ innerWidth: 390, hardwareConcurrency: 8, deviceMemory: 8, saveData: false }), true);
    assert.equal(isLowPowerDeviceConfig({ innerWidth: 1440, hardwareConcurrency: 4, deviceMemory: 8, saveData: false }), true);
    assert.equal(isLowPowerDeviceConfig({ innerWidth: 1440, hardwareConcurrency: 8, deviceMemory: 2, saveData: false }), true);
    assert.equal(isLowPowerDeviceConfig({ innerWidth: 1440, hardwareConcurrency: 8, deviceMemory: 8, saveData: true }), true);
    assert.equal(isLowPowerDeviceConfig({ innerWidth: 1440, hardwareConcurrency: 8, deviceMemory: 8, saveData: false }), false);

    // URL query ?step=all parsing and antimeridian bow wrapping
    assert.equal(parseBriefingEntryFromSearch('?view=briefings&tour=myanmar-fragmented-sovereignty&step=all').step, 'all');
    const pacificArc = computeArcProfile([175, -18], [-175, -17], { camDist: 0.5, side: 0.1 });
    assert.ok(pacificArc.lenDeg < 15, `expected short antimeridian arc, got ${pacificArc.lenDeg}`);
    assert.ok(Math.abs(pacificArc.pts[24][1] + 17.5) < 5, 'perpendicular bow near antimeridian must stay wrapped');
});

test('Slow-connection gating, WebP preference with JPG fallback, honest loading status, and trimmed 50m borders stay consistent', () => {
    assert.equal(isSlowConnectionConfig({ effectiveType: '3g', downlink: 10, saveData: false }), true);
    assert.equal(isSlowConnectionConfig({ effectiveType: '2g', downlink: 10, saveData: false }), true);
    assert.equal(isSlowConnectionConfig({ effectiveType: 'slow-2g', downlink: 10, saveData: false }), true);
    assert.equal(isSlowConnectionConfig({ effectiveType: '4g', downlink: 1.2, saveData: false }), true);
    assert.equal(isSlowConnectionConfig({ effectiveType: '4g', downlink: 5.0, saveData: true }), true);
    assert.equal(isSlowConnectionConfig({ effectiveType: '4g', downlink: 2.0, saveData: false }), false);

    // Timed fallback ignores sub-20ms bursts, HTTP 304/300B cache revalidations, and cold TLS RTT before responseStart
    assert.equal(isSlowMeasuredThroughput(105000, 10), false);
    assert.equal(isSlowMeasuredThroughput(100000, 1000), true);
    assert.equal(isSlowMeasuredThroughput(SLOW_THROUGHPUT_BYTES_PER_SEC * 2, 1000), false);
    const reval304 = measureResourceThroughput({ responseStatus: 304, transferSize: 300, encodedBodySize: 38000, decodedBodySize: 107761, fetchStart: 100, responseStart: 140, responseEnd: 145 }, 107761, 45);
    assert.equal(reval304.bytes, 0);
    assert.equal(isSlowMeasuredThroughput(reval304.bytes, reval304.durationMs), false);
    const fastCdnColdTls = measureResourceThroughput({ responseStatus: 200, transferSize: 38276, encodedBodySize: 37976, decodedBodySize: 107761, fetchStart: 2765.7, responseStart: 3033.9, responseEnd: 3039.4 }, 107761, 273.7);
    assert.equal(isSlowMeasuredThroughput(fastCdnColdTls.bytes, fastCdnColdTls.durationMs), false);
    const slow150k = measureResourceThroughput({ responseStatus: 200, transferSize: 38276, encodedBodySize: 37976, decodedBodySize: 107761, fetchStart: 100, responseStart: 200, responseEnd: 460 }, 107761, 360);
    assert.equal(isSlowMeasuredThroughput(slow150k.bytes, slow150k.durationMs), true);

    // Slow connection holds on flat map even on high-power desktop in view until user opts in
    assert.equal(
        chooseActorMapMode({ webgl: true, lowPower: false, slowConnection: true, userChoice: null, inView: true }),
        'flat',
    );
    assert.equal(
        chooseActorMapMode({ webgl: true, lowPower: false, slowConnection: true, userChoice: '3d', inView: true }),
        '3d',
    );

    assert.equal(actorMapLoadingStatus('3d', false), HONEST_3D_LOADING_MESSAGE);
    assert.equal(actorMapLoadingStatus('3d', true), '');
    assert.equal(actorMapLoadingStatus('flat', false), '');
    assert.equal(preferWebpUrl('/assets/actor-map/myanmar-region.jpg'), '/assets/actor-map/myanmar-region.webp');

    const assetDir = path.resolve('public/assets/actor-map');
    const actorMapCases = CASE_STUDIES_2026.filter(c => c.actorMap);
    const expectedJpgs = new Set(['blue-marble-base.jpg']);
    for (const cs of actorMapCases) {
        for (const patch of cs.actorMap.terrainPatches || []) {
            expectedJpgs.add(path.basename(patch.url));
        }
    }
    for (const jpg of expectedJpgs) {
        assert.equal(fs.existsSync(path.join(assetDir, jpg)), true, `missing fallback ${jpg}`);
        assert.equal(fs.existsSync(path.join(assetDir, jpg.replace(/\.jpg$/, '.webp'))), true, `missing WebP ${jpg}`);
    }

    const topo = JSON.parse(fs.readFileSync(path.join(assetDir, 'countries-50m.json'), 'utf8'));
    assert.deepEqual(Object.keys(topo.objects), ['countries']);
    const names = new Set(topo.objects.countries.geometries.map(g => g.properties?.name).filter(Boolean));
    const requiredCountries = new Set(['Somaliland']);
    for (const cs of actorMapCases) {
        requiredCountries.add(cs.actorMap.focusCountry);
        for (const m of cs.actorMap.bloc?.members || []) requiredCountries.add(m);
        for (const a of cs.actorMap.actors || []) {
            for (const c of a.location?.countries || []) requiredCountries.add(c);
        }
    }
    for (const required of requiredCountries) {
        assert.ok(names.has(required), `trimmed countries-50m.json missing required country "${required}"`);
    }
});

test('Rule 4d.6 geometry: all actorMap steps keep markers inside frame, non-overlapping at 1440px, and clear of crossing arcs/IGAD-AU collision', () => {
    const W = 533;
    const H = 540;
    const fovDeg = 50;
    const actorMapCases = CASE_STUDIES_2026.filter(item => item.actorMap);
    assert.equal(actorMapCases.length, EXPECTED_ACTOR_MAP_IDS.length);
    const coordOf = actor => (
        actor?.location?.kind === 'pin'
            ? { lat: actor.location.latitude, lng: actor.location.longitude }
            : actor?.location?.kind === 'area' && actor.location.anchor
                ? { lat: actor.location.anchor.latitude, lng: actor.location.anchor.longitude }
                : null
    );
    const dotR = (actor, entry) => (entry.small ? 5 : actor.level === 'regional' ? 10.5 : actor.level === 'state' ? 8.5 : 7);

    for (const c of actorMapCases) {
        const id = c.id;
        assert.ok(c?.actorMap, `missing actorMap case ${id}`);
        const byId = new Map(c.actorMap.actors.map(a => [a.id, a]));
        const connsById = new Map(c.actorMap.connections.map(x => [x.id, x]));

        for (const step of c.actorMap.steps) {
            const { clusters, actorToCluster } = buildStepClusterIndex(step);
            const entries = step.actors || [];
            const surfaceCoords = [
                ...entries.filter(e => !actorToCluster.has(e.id)).map(e => coordOf(byId.get(e.id))).filter(Boolean),
                ...clusters.map(cl => ({ lat: cl.lat, lng: cl.lng })),
            ];
            const floatingActors = entries.map(e => byId.get(e.id)).filter(a => a?.location?.kind === 'noSinglePlace');
            const cam = fitCameraToActors(step.cam, surfaceCoords, W, H, {
                fovDeg,
                hasFloatingBadges: floatingActors.length > 0,
            });
            const pose = computeCameraPose(cam, { h: 0, t: 0 }, 0, GLOBE_RADIUS);

            const markers = [];
            const rawActorMarkers = [];
            const labelRequests = [];
            for (const entry of entries) {
                if (actorToCluster.has(entry.id)) continue;
                const actor = byId.get(entry.id);
                const co = coordOf(actor);
                if (!actor || !co) continue;
                const proj = projectPointWithPose(
                    latLngAltToVec3(co.lat, co.lng, pose.visBase, GLOBE_RADIUS),
                    pose,
                    W,
                    H,
                    fovDeg,
                );
                assert.ok(proj.visibleOnHorizon, `${id} step ${step.key} actor ${actor.id} must stay visible in frame`);
                assert.ok(proj.x >= 8 && proj.x <= W - 8 && proj.y >= 8 && proj.y <= H - 8, `${id} step ${step.key} actor ${actor.id} projected out of bounds`);
                const r = dotR(actor, entry);
                const m = { id: actor.id, x: proj.x, y: proj.y, r };
                markers.push(m);
                rawActorMarkers.push({ ...m });
                labelRequests.push({
                    id: actor.id,
                    name: actor.name,
                    note: entry.note || (actor.location.kind === 'pin' ? actor.location.place : actor.location.label),
                    x: proj.x,
                    y: proj.y,
                    r,
                    preferredSide: entry.preferredSide || 'r',
                    hidden: Boolean(entry.small),
                    priority: actor.level === 'regional' ? 96 : actor.level === 'state' ? 88 : 78,
                });
            }
            for (const cl of clusters) {
                const proj = projectPointWithPose(
                    latLngAltToVec3(cl.lat, cl.lng, pose.visBase, GLOBE_RADIUS),
                    pose,
                    W,
                    H,
                    fovDeg,
                );
                assert.ok(proj.visibleOnHorizon, `${id} step ${step.key} cluster ${cl.id} must stay visible in frame`);
                assert.ok(proj.x >= 8 && proj.x <= W - 8 && proj.y >= 8 && proj.y <= H - 8, `${id} step ${step.key} cluster ${cl.id} projected out of bounds`);
                markers.push({ id: cl.id, x: proj.x, y: proj.y, r: CLUSTER_DOT_RADIUS });
                labelRequests.push({
                    id: cl.id,
                    name: cl.name,
                    note: cl.note || `${cl.memberIds.length} actors`,
                    x: proj.x,
                    y: proj.y,
                    r: CLUSTER_DOT_RADIUS,
                    preferredSide: cl.preferredSide || 'b',
                    hidden: false,
                    priority: 94,
                });
            }

            // Include legacy extraPlaces (e.g. Berbera, Las Anod / Laascaanood)
            for (const loc of c.map?.locations || []) {
                const lat = Number(loc.latitude);
                const lng = Number(loc.longitude);
                const matched = entries.some(e => {
                    const ac = coordOf(byId.get(e.id));
                    return ac && Math.hypot(ac.lat - lat, ac.lng - lng) < 0.08;
                });
                if (matched) continue;
                const proj = projectPointWithPose(
                    latLngAltToVec3(lat, lng, pose.visBase, GLOBE_RADIUS),
                    pose,
                    W,
                    H,
                    fovDeg,
                );
                if (!proj.visibleOnHorizon || proj.x < 12 || proj.x > W - 12 || proj.y < 12 || proj.y > H - 12) continue;
                markers.push({ id: `place:${loc.label}`, x: proj.x, y: proj.y, r: 5.5 });
                labelRequests.push({
                    id: `place:${loc.label}`,
                    name: loc.label,
                    note: '',
                    x: proj.x,
                    y: proj.y,
                    r: 5.5,
                    preferredSide: 'r',
                    hidden: Boolean(step.quietLabels),
                    priority: 52,
                });
            }

            // Raw geo actors (without offset) must already satisfy dist >= r1 + r2 on focused narrative steps
            if (id === 'somaliland-recognition-red-sea-order' || ['1', '2', '3'].includes(String(step.key))) {
                for (let i = 0; i < rawActorMarkers.length; i += 1) {
                    for (let j = i + 1; j < rawActorMarkers.length; j += 1) {
                        const a = rawActorMarkers[i];
                        const b = rawActorMarkers[j];
                        const d = Math.hypot(a.x - b.x, a.y - b.y);
                        assert.ok(d >= a.r + b.r, `${id} step ${step.key} raw overlap ${a.id} vs ${b.id}: ${d.toFixed(1)} < ${a.r + b.r}`);
                    }
                }
            }

            const resolved = resolveMarkerCollisions(markers, { width: W, height: H, padding: 10, minGap: 2 });
            const resolvedList = markers.map(m => ({ ...m, ...resolved.get(m.id) }));
            for (const m of resolvedList) {
                assert.ok(
                    Math.hypot(m.dx, m.dy) <= 12,
                    `${id} step ${step.key} marker ${m.id} moved too far (${Math.hypot(m.dx, m.dy).toFixed(1)}px)`,
                );
            }
            for (let i = 0; i < resolvedList.length; i += 1) {
                for (let j = i + 1; j < resolvedList.length; j += 1) {
                    const a = resolvedList[i];
                    const b = resolvedList[j];
                    const d = Math.hypot(a.x - b.x, a.y - b.y);
                    assert.ok(
                        d >= a.r + b.r,
                        `${id} step ${step.key} marker diameter overlap: ${a.id} vs ${b.id} (${d.toFixed(1)} < ${a.r + b.r})`,
                    );
                }
            }

            if (id === 'somaliland-recognition-red-sea-order' && String(step.key) === '4') {
                const adjReqs = labelRequests.map(req => ({ ...req, ...resolved.get(req.id) }));
                const arcPts = (step.connections || []).map(cid => {
                    const conn = connsById.get(cid);
                    const pf = coordOf(byId.get(conn.from));
                    const pt = coordOf(byId.get(conn.to));
                    if (!pf || !pt) return null;
                    const prof = computeArcProfile([pf.lng, pf.lat], [pt.lng, pt.lat], {
                        camDist: cam.dist,
                        visBase: pose.visBase,
                        side: conn.side || 0,
                    });
                    return {
                        id: cid,
                        points: prof.pts.map(p => projectPointWithPose(latLngAltToVec3(p[1], p[0], p[2], GLOBE_RADIUS), pose, W, H, fovDeg))
                            .filter(pr => pr.visibleOnHorizon),
                    };
                }).filter(Boolean);
                const solved = solveActorMapLabels({
                    width: W,
                    height: H,
                    markers: resolvedList,
                    actorLabels: adjReqs,
                    arcPoints: arcPts,
                });
                const igadLabel = solved.actors.get('igad');
                const auMarker = resolvedList.find(m => m.id === 'african-union');
                assert.ok(igadLabel?.visible, 'IGAD label must stay visible in Somaliland step 4');
                assert.ok(
                    igadLabel.box.x1 <= auMarker.x - auMarker.r - 2
                    || igadLabel.box.x0 >= auMarker.x + auMarker.r + 2
                    || igadLabel.box.y1 <= auMarker.y - auMarker.r - 2
                    || igadLabel.box.y0 >= auMarker.y + auMarker.r + 2,
                    'IGAD label box must not sit over African Union marker',
                );
            }
        }
    }

    // noShadow suppresses arc shadow even on short arcs, and solveActorMapLabels avoids crossing arcPoints
    const shortNoShadow = computeArcProfile([96.13, 19.74], [95.08, 21.33], { camDist: 0.1, side: 0.14, noShadow: true });
    assert.equal(shortNoShadow.castShadow, false);

    const arcAvoid = solveActorMapLabels({
        width: 400,
        height: 400,
        markers: [{ id: 'p', x: 200, y: 200, r: 6 }],
        actorLabels: [{ id: 'p', name: 'Las Anod', x: 200, y: 200, r: 6, preferredSide: 'b', priority: 50 }],
        arcPoints: [{ id: 'a1', points: [{ x: 200, y: 222 }, { x: 205, y: 225 }] }],
    });
    assert.notEqual(arcAvoid.actors.get('p')?.side, 'b', 'actor label should avoid crossing arcPoints when clear side exists');

    // Section C regression checks & cluster/strict-arc geometry across every step at 1440px and 390px
    const my = CASE_STUDIES_2026.find(c => c.id === 'myanmar-fragmented-sovereignty');
    const india = my.actorMap.actors.find(a => a.id === 'india');
    assert.equal(india.location.label, 'Imphal, Manipur');
    assert.equal(india.location.anchor.latitude, 24.8081);
    assert.equal(india.location.anchor.longitude, 93.9442);
    assert.match(india.location.anchor.gazetteer, /1269771/);

    const som = CASE_STUDIES_2026.find(c => c.id === 'somaliland-recognition-red-sea-order');
    const somAuth = som.actorMap.actors.find(a => a.id === 'somaliland-authorities');
    assert.equal(somAuth.level, 'local');
    assert.match(somAuth.role, /Self-declared state.*recognised by Israel.*claimed by the Federal Government of Somalia/i);
    assert.equal(som.actorMap.boundaryNote, 'The outline shows the territory Somaliland claims and does not imply recognition.');
    const nes = som.actorMap.actors.find(a => a.id === 'ssc-khaatumo');
    assert.equal(nes.name, 'North Eastern State of Somalia');

    // Step cluster metadata must survive schema normalization cleanly
    const normalizedMy = normalizeCaseStudy(my);
    const myStep4 = normalizedMy.actorMap.steps.find(s => String(s.key) === '4');
    assert.equal(myStep4.clusters?.length, 1);
    assert.equal(myStep4.clusters[0].memberIds.length, 2);
    const myAllStep = normalizedMy.actorMap.steps.find(s => String(s.key) === 'all');
    assert.equal(myAllStep.clusters?.length, 1);
    assert.equal(myAllStep.clusters[0].memberIds.length, 6);

    const normalizedSom = normalizeCaseStudy(som);
    const somAllStep = normalizedSom.actorMap.steps.find(s => String(s.key) === 'all');
    assert.equal(somAllStep.clusters?.length, 1);
    assert.equal(somAllStep.clusters[0].memberIds.length, 2);
});

test('Strict geometry across every step (1-4 & All) at 1440px and 390px (3D & Flat): zero label/marker/arc overlaps', () => {
    const coordOf = actor => (
        actor?.location?.kind === 'pin'
            ? { lat: actor.location.latitude, lng: actor.location.longitude }
            : actor?.location?.kind === 'area' && actor.location.anchor
                ? { lat: actor.location.anchor.latitude, lng: actor.location.anchor.longitude }
                : null
    );
    const boxOverlap = (a, b) => !(a.x1 <= b.x0 || a.x0 >= b.x1 || a.y1 <= b.y0 || a.y0 >= b.y1);
    const circleHitsBox = (m, b) => {
        const cx = Math.max(b.x0, Math.min(b.x1, m.x));
        const cy = Math.max(b.y0, Math.min(b.y1, m.y));
        return Math.hypot(m.x - cx, m.y - cy) < m.r;
    };
    const findUnlabelledStepActors = (entries, byId, actorToCluster, slotById, solved, { width = Infinity, height = Infinity } = {}) => {
        const missing = [];
        for (const entry of entries) {
            const actor = byId.get(entry.id);
            if (!actor) {
                missing.push(`${entry.id} (missing actor def)`);
                continue;
            }
            if (actor.location.kind === 'noSinglePlace') {
                const slot = slotById.get(actor.id);
                const onScreen = slot
                    && slot.cx - slot.w / 2 >= 8
                    && slot.cx + slot.w / 2 <= width - 8
                    && slot.cy - slot.h / 2 >= 6
                    && slot.cy + slot.h / 2 <= height * 0.5;
                if (!onScreen) missing.push(actor.id);
                continue;
            }
            const cl = actorToCluster.get(entry.id);
            if (cl) {
                if (!solved.actors.get(cl.id)?.visible) missing.push(`${entry.id} (cluster ${cl.id})`);
                continue;
            }
            if (!solved.actors.get(entry.id)?.visible) missing.push(entry.id);
        }
        return missing;
    };

    const configs = [
        { label: '1440px-3d', mode: '3d', width: 533, height: 540 },
        { label: '1440px-flat', mode: 'flat', width: 533, height: 540 },
        { label: '390px-flat', mode: 'flat', width: 360, height: 440 },
        { label: '390px-3d', mode: '3d', width: 360, height: 440 },
    ];
    const fovDeg = 50;

    const allActorMapCases = CASE_STUDIES_2026.filter(c => c.actorMap);
    assert.equal(allActorMapCases.length, EXPECTED_ACTOR_MAP_IDS.length);
    for (const cs of allActorMapCases) {
        const byId = new Map(cs.actorMap.actors.map(a => [a.id, a]));
        const connsById = new Map(cs.actorMap.connections.map(x => [x.id, x]));

        for (const step of cs.actorMap.steps) {
            const { clusters, actorToCluster } = buildStepClusterIndex(step);
            const entries = step.actors || [];
            const floatingActors = entries.map(e => byId.get(e.id)).filter(a => a?.location?.kind === 'noSinglePlace');
            const surfaceCoords = [
                ...entries.filter(e => !actorToCluster.has(e.id)).map(e => coordOf(byId.get(e.id))).filter(Boolean),
                ...clusters.map(cl => ({ lat: cl.lat, lng: cl.lng })),
            ];

            for (const cfg of configs) {
                const { mode, width: W, height: H, label: vpLabel } = cfg;
                const floatingSlots = computeFloatingBadgeScreenSlots(floatingActors, W, H);
                const slotById = new Map(floatingSlots.map(s => [s.id, s]));

                let cam = null;
                let pose = null;
                let projection = null;
                let flatHalf = 0;
                if (mode === '3d') {
                    cam = fitCameraToActors(step.cam, surfaceCoords, W, H, { fovDeg, hasFloatingBadges: floatingActors.length > 0 });
                    pose = computeCameraPose(cam, { h: 0, t: 0 }, 0, GLOBE_RADIUS);
                } else {
                    const coordForActorId = id => {
                        const cl = actorToCluster.get(id);
                        if (cl) return [cl.lng, cl.lat];
                        const co = coordOf(byId.get(id));
                        return co ? [co.lng, co.lat] : null;
                    };
                    const linkedCoordPairs = step.key === 'all'
                        ? []
                        : (step.connections || [])
                            .map(cid => connsById.get(cid))
                            .filter(conn => conn && isStepConnectionVisible(conn, actorToCluster))
                            .map(conn => [coordForActorId(conn.from), coordForActorId(conn.to)])
                            .filter(([cA, cB]) => cA && cB);
                    const view = computeFlatTargetView(
                        step,
                        surfaceCoords.map(c => [c.lng, c.lat]),
                        W,
                        H,
                        floatingActors.length > 0,
                        linkedCoordPairs,
                    );
                    flatHalf = view.half;
                    const radius = Math.min(W, H) / (2 * Math.sin((Math.max(1, view.half) * Math.PI) / 180));
                    projection = geoOrthographic()
                        .clipAngle(90)
                        .precision(0.4)
                        .translate([W / 2, H / 2 + (floatingActors.length > 0 ? 18 : 0)])
                        .rotate([-view.lng, -view.lat])
                        .scale(radius);
                }

                const markers = [];
                const actorLabels = [];
                const posMap = new Map();

                for (const entry of entries) {
                    if (actorToCluster.has(entry.id)) continue;
                    const actor = byId.get(entry.id);
                    if (!actor) continue;
                    if (actor.location.kind === 'noSinglePlace') {
                        const sl = slotById.get(actor.id);
                        if (sl) {
                            posMap.set(
                                actor.id,
                                mode === 'flat'
                                    ? [sl.cx, sl.cy + sl.h / 2]
                                    : unprojectScreenToGlobeSpace(sl.cx, sl.cy, pose, W, H, fovDeg, GLOBE_RADIUS),
                            );
                        }
                        continue;
                    }
                    const co = coordOf(actor);
                    const pt = mode === 'flat'
                        ? projection([co.lng, co.lat])
                        : (() => {
                            const pr = projectPointWithPose(latLngAltToVec3(co.lat, co.lng, pose.visBase, GLOBE_RADIUS), pose, W, H, fovDeg);
                            return pr.visibleOnHorizon ? [pr.x, pr.y] : null;
                        })();
                    assert.ok(pt, `${cs.id} ${step.key} ${vpLabel}: actor ${actor.id} not visible`);
                    const flatR = step.quietLabels
                        ? Math.max(3.5, (actor.level === 'regional' ? 9.5 : actor.level === 'state' ? 8 : 6) * 0.72)
                        : (actor.level === 'regional' ? 9.5 : actor.level === 'state' ? 8 : 7);
                    const r = mode === 'flat'
                        ? flatR
                        : (entry.small ? 5 : actor.level === 'regional' ? 10.5 : actor.level === 'state' ? 8.5 : 7);
                    markers.push({ id: actor.id, x: pt[0], y: pt[1], r });
                    posMap.set(actor.id, mode === 'flat' ? pt : { lat: co.lat, lng: co.lng, alt: pose.visBase, isFloating: false });
                    actorLabels.push({
                        id: actor.id,
                        name: actor.name,
                        note: entry.note || (actor.location.kind === 'pin' ? actor.location.place : actor.location.label),
                        x: pt[0],
                        y: pt[1],
                        r,
                        preferredSide: entry.preferredSide || 'r',
                        hidden: Boolean(entry.small),
                        priority: actor.level === 'regional' ? (mode === 'flat' ? 95 : 96) : actor.level === 'state' ? 88 : 78,
                    });
                }

                for (const cl of clusters) {
                    const pt = mode === 'flat'
                        ? projection([cl.lng, cl.lat])
                        : (() => {
                            const pr = projectPointWithPose(latLngAltToVec3(cl.lat, cl.lng, pose.visBase, GLOBE_RADIUS), pose, W, H, fovDeg);
                            return pr.visibleOnHorizon ? [pr.x, pr.y] : null;
                        })();
                    assert.ok(pt, `${cs.id} ${step.key} ${vpLabel}: cluster ${cl.id} not visible`);
                    markers.push({ id: cl.id, x: pt[0], y: pt[1], r: CLUSTER_DOT_RADIUS });
                    posMap.set(cl.id, mode === 'flat' ? pt : { lat: cl.lat, lng: cl.lng, alt: pose.visBase, isFloating: false });
                    actorLabels.push({
                        id: cl.id,
                        name: cl.name,
                        note: cl.note || `${cl.memberIds.length} actors`,
                        x: pt[0],
                        y: pt[1],
                        r: CLUSTER_DOT_RADIUS,
                        preferredSide: cl.preferredSide || 'b',
                        hidden: false,
                        priority: 94,
                    });
                }

                for (const loc of cs.map?.locations || []) {
                    const lat = Number(loc.latitude);
                    const lng = Number(loc.longitude);
                    const matched = entries.some(e => {
                        const ac = coordOf(byId.get(e.id));
                        return ac && Math.hypot(ac.lat - lat, ac.lng - lng) < 0.08;
                    });
                    if (matched) continue;
                    const pt = mode === 'flat'
                        ? projection([lng, lat])
                        : (() => {
                            const pr = projectPointWithPose(latLngAltToVec3(lat, lng, pose.visBase, GLOBE_RADIUS), pose, W, H, fovDeg);
                            return pr.visibleOnHorizon ? [pr.x, pr.y] : null;
                        })();
                    const margin = mode === 'flat' ? 16 : 12;
                    if (!pt || pt[0] < margin || pt[0] > W - margin || pt[1] < margin || pt[1] > H - margin) continue;
                    markers.push({ id: `place:${loc.label}`, x: pt[0], y: pt[1], r: 5.5 });
                    actorLabels.push({
                        id: `place:${loc.label}`,
                        name: loc.label,
                        note: '',
                        x: pt[0],
                        y: pt[1],
                        r: 5.5,
                        preferredSide: 'r',
                        hidden: Boolean(step.quietLabels),
                        priority: 52,
                    });
                }

                const resolved = resolveMarkerCollisions(markers, { width: W, height: H, padding: 10, minGap: 2 });
                const resolvedList = markers.map(m => {
                    const r = resolved.get(m.id);
                    const updated = r ? { ...m, x: r.x, y: r.y } : m;
                    if (mode === 'flat' && posMap.has(m.id) && r) posMap.set(m.id, [r.x, r.y]);
                    return updated;
                });
                for (const req of actorLabels) {
                    const r = resolved.get(req.id);
                    if (r) { req.x = r.x; req.y = r.y; }
                }

                const stepActorMap = new Map(entries.map(e => [e.id, e]));
                const endpointPad = (actorId, isTo) => {
                    if (actorToCluster.has(actorId)) return CLUSTER_DOT_RADIUS + (isTo ? 5 : 4);
                    const a = byId.get(actorId);
                    if (a?.location?.kind === 'noSinglePlace') return isTo ? 5 : 4;
                    const baseR = a?.level === 'regional' ? 9.5 : a?.level === 'state' ? 8 : 7;
                    return (stepActorMap.get(actorId)?.small ? 4 : baseR) + (isTo ? 5 : 4);
                };

                const arcPoints = [];
                const linkLabels = [];
                const markerCircleById = new Map(resolvedList.map(m => [m.id, { x: m.x, y: m.y, r: m.r + 2 }]));
                for (const cid of step.connections || []) {
                    const conn = connsById.get(cid);
                    if (!conn || !isStepConnectionVisible(conn, actorToCluster)) continue;
                    const clFrom = actorToCluster.get(conn.from);
                    const clTo = actorToCluster.get(conn.to);
                    const pF = clFrom ? posMap.get(clFrom.id) : posMap.get(conn.from);
                    const pT = clTo ? posMap.get(clTo.id) : posMap.get(conn.to);
                    if (!pF || !pT) continue;
                    if (mode === 'flat') {
                        const fromFloat = byId.get(conn.from)?.location?.kind === 'noSinglePlace';
                        const { len, drawnLen, quadAt, samplePts } = buildFlatArcGeometry(pF, pT, {
                            padA: endpointPad(conn.from, false),
                            padB: endpointPad(conn.to, true),
                            side: (conn.sideFlat ?? conn.side) || 0.16,
                            fromFloating: fromFloat,
                            minLength: step.key === 'all' ? 0 : undefined,
                            bounds: { width: W, height: H, padding: 6 },
                        });
                        arcPoints.push({ id: conn.id, points: samplePts });
                        const halfW = Math.ceil((String(conn.label || '').length * 6.6 + 16) / 2) + 8;
                        const labelCheckLen = step.key === 'all' ? len : (drawnLen ?? len);
                        linkLabels.push({
                            id: conn.id,
                            label: conn.label,
                            priority: conn.type === 'pressure' ? 68 : 60,
                            hidden: Boolean(step.quietLabels || labelCheckLen < 22),
                            candidates: [
                                ...[0.5, 0.4, 0.6, 0.34, 0.66, 0.26, 0.74].map(t => {
                                    const p = quadAt(t);
                                    return { x: p[0], y: p[1] - 10 };
                                }),
                                ...[1, -1].map(dir => {
                                    const p = quadAt(0.5);
                                    return { x: p[0] + dir * halfW, y: p[1] - 6 };
                                }),
                            ],
                        });
                    } else {
                        const fromKey = clFrom ? clFrom.id : conn.from;
                        const toKey = clTo ? clTo.id : conn.to;
                        const fromCircle = !pF.isFloating ? markerCircleById.get(fromKey) : null;
                        const toCircle = !pT.isFloating ? markerCircleById.get(toKey) : null;
                        const allowBow = String(step.key) !== 'all' && !pF.isFloating && !pT.isFloating && Boolean(fromCircle && toCircle);
                        const prof = computeArcProfile([pF.lng, pF.lat], [pT.lng, pT.lat], {
                            camDist: cam.dist,
                            visBase: pose.visBase,
                            side: conn.side || 0,
                            isDrop: Boolean(pF.isFloating),
                            fromAlt: pF.alt,
                            toAlt: pT.alt,
                            type: conn.type,
                            bow3D: allowBow ? {
                                pose,
                                width: W,
                                height: H,
                                fovDeg,
                                fromCircle,
                                toCircle,
                                minVisiblePx: MIN_3D_VISIBLE_ARROW_PX,
                            } : null,
                        });
                        const pts = [];
                        const lastSampleIdx = Math.max(1, prof.pts.length - 2);
                        const ast = Math.max(1, Math.floor((prof.pts.length - 1) / 22));
                        const indices = [];
                        for (let si = 1; si <= lastSampleIdx; si += ast) indices.push(si);
                        if (indices[indices.length - 1] !== lastSampleIdx) indices.push(lastSampleIdx);
                        for (const si of indices) {
                            const ptS = prof.pts[si];
                            const pr = projectPointWithPose(latLngAltToVec3(ptS[1], ptS[0], ptS[2], GLOBE_RADIUS), pose, W, H, fovDeg);
                            if (pr.visibleOnHorizon) pts.push({ x: pr.x, y: pr.y });
                        }
                        arcPoints.push({ id: conn.id, points: pts });
                        const candidates = [];
                        for (const frac of [0.5, 0.4, 0.6, 0.34, 0.66, 0.26, 0.74]) {
                            const pt = prof.pts[Math.round((prof.pts.length - 1) * frac)];
                            const pr = projectPointWithPose(latLngAltToVec3(pt[1], pt[0], pt[2], GLOBE_RADIUS), pose, W, H, fovDeg);
                            if (pr.visibleOnHorizon) candidates.push({ x: pr.x, y: pr.y });
                        }
                        linkLabels.push({
                            id: conn.id,
                            label: conn.label,
                            priority: conn.type === 'pressure' ? 68 : 60,
                            hidden: Boolean(step.quietLabels),
                            candidates,
                        });
                    }
                }

                const stepActorIds = new Set(entries.map(e => e.id));
                const showCountries = mode === '3d' ? cam.dist < 0.88 : flatHalf < 36;
                const countryLabels = showCountries
                    ? (cs.actorMap.contextLabels || [])
                        .filter(cl => mode === 'flat' || !stepActorIds.has(cl.name.toLowerCase()))
                        .map(cl => {
                            const pt = mode === 'flat'
                                ? projection([cl.longitude, cl.latitude])
                                : (() => {
                                    const pr = projectPointWithPose(latLngAltToVec3(cl.latitude, cl.longitude, 0.0005, GLOBE_RADIUS), pose, W, H, fovDeg);
                                    return pr.visibleOnHorizon ? [pr.x, pr.y] : null;
                                })();
                            return pt ? { name: cl.name, x: pt[0], y: pt[1] } : null;
                        })
                        .filter(Boolean)
                    : [];

                const reservedBoxes = [
                    { x0: 6, y0: H - (W < 480 ? 116 : 132), x1: W < 480 ? 114 : 148, y1: H - 6 },
                    ...(mode === '3d' && W >= 480 ? [{ x0: W - 250, y0: H - 40, x1: W - 6, y1: H - 6 }] : []),
                    ...(mode === '3d' && floatingSlots.length > 0 ? [{ x0: 8, y0: 4, x1: Math.min(W - 8, 250), y1: 22 }] : []),
                ];

                const solved = solveActorMapLabels({
                    width: W,
                    height: H,
                    markers: resolvedList,
                    floatingBadges: floatingSlots,
                    actorLabels,
                    linkLabels,
                    countryLabels,
                    arcPoints,
                    reservedBoxes,
                    padding: 8,
                });

                const placedEntries = [];
                for (const [aid, res] of solved.actors.entries()) {
                    if (res.visible) placedEntries.push({ tag: `actor:${aid}`, box: res.box, excludeArcId: null, checkAllArcs: true });
                }
                for (const [lid, res] of solved.links.entries()) {
                    if (res.visible) placedEntries.push({ tag: `link:${lid}`, box: res.box, excludeArcId: lid, checkAllArcs: false });
                }
                for (const [cname, res] of solved.countries.entries()) {
                    if (res.visible) placedEntries.push({ tag: `country:${cname}`, box: res.box, excludeArcId: null, checkAllArcs: true });
                }

                // 1) No pairwise label overlap & no overlap with floating badges
                for (let i = 0; i < placedEntries.length; i += 1) {
                    const a = placedEntries[i];
                    for (let j = i + 1; j < placedEntries.length; j += 1) {
                        const b = placedEntries[j];
                        assert.equal(
                            boxOverlap(a.box, b.box),
                            false,
                            `${cs.id} step ${step.key} (${vpLabel}): ${a.tag} overlaps ${b.tag}`,
                        );
                    }
                    for (const fb of floatingSlots) {
                        const fbBox = { x0: fb.cx - fb.w / 2, y0: fb.cy - fb.h / 2, x1: fb.cx + fb.w / 2, y1: fb.cy + fb.h / 2 + 14 };
                        assert.equal(
                            boxOverlap(a.box, fbBox),
                            false,
                            `${cs.id} step ${step.key} (${vpLabel}): ${a.tag} overlaps floating badge ${fb.id}`,
                        );
                    }
                    // 2) No label overlaps any visible marker circle
                    for (const m of resolvedList) {
                        assert.equal(
                            circleHitsBox(m, a.box),
                            false,
                            `${cs.id} step ${step.key} (${vpLabel}): ${a.tag} overlaps marker ${m.id}`,
                        );
                    }
                    // 3) No label overlaps arcs
                    assert.equal(
                        boxIntersectsArcs(a.box, arcPoints, { excludeArcId: a.excludeArcId, pad: 1 }),
                        false,
                        `${cs.id} step ${step.key} (${vpLabel}): ${a.tag} crosses an arc`,
                    );
                }

                // 4) Every actor shown in step.actors must have a readable label (floating pill, visible cluster, or visible actor label)
                const unlabelled = findUnlabelledStepActors(entries, byId, actorToCluster, slotById, solved, { width: W, height: H });
                assert.deepEqual(
                    unlabelled,
                    [],
                    `${cs.id} step ${step.key} (${vpLabel}): unlabelled actors: ${unlabelled.join(', ')}`,
                );

                // Step-specific invariants required by review
                if (cs.id === 'myanmar-fragmented-sovereignty' && String(step.key) === '4') {
                    assert.ok(solved.actors.get('myanmar-step4-actors')?.visible, `Myanmar Step 4 cluster label must be visible (${vpLabel})`);
                }
                if (cs.id === 'myanmar-fragmented-sovereignty' && String(step.key) === 'all') {
                    assert.ok(solved.actors.get('myanmar-actors')?.visible, `Myanmar cluster label must be visible (${vpLabel})`);
                    assert.ok(solved.actors.get('india')?.visible, `India label must be visible in Myanmar All (${vpLabel})`);
                    assert.ok(solved.actors.get('asean')?.visible, `ASEAN label must be visible in Myanmar All (${vpLabel})`);
                }
                if (cs.id === 'somaliland-recognition-red-sea-order' && String(step.key) === '4') {
                    assert.ok(solved.actors.get('somaliland-authorities')?.visible, `Somaliland authorities must be visible in Step 4 (${vpLabel})`);
                }
                if (cs.id === 'somaliland-recognition-red-sea-order' && String(step.key) === 'all') {
                    assert.ok(solved.actors.get('somaliland-local-actors')?.visible, `Somaliland cluster label must be visible in All (${vpLabel})`);
                    assert.ok(solved.actors.get('igad')?.visible, `IGAD label must be visible in Somaliland All (${vpLabel})`);
                }
                if (cs.id === 'somaliland-recognition-red-sea-order' && vpLabel === '390px-flat') {
                    const fg = solved.actors.get('somalia-fg');
                    assert.ok(fg?.visible, `Federal Government of Somalia must stay visible in Somaliland step ${step.key} at 390px flat`);
                    assert.equal(boxIntersectsArcs(fg.box, arcPoints, { pad: 1 }), false, `Federal Government of Somalia must stay clear of every arc in step ${step.key}`);
                }
            }
        }
    }

    // Cluster selection highlights, intra-cluster connection suppression, and selected-item arc fallback
    const my = CASE_STUDIES_2026.find(c => c.id === 'myanmar-fragmented-sovereignty');
    const allStep = my.actorMap.steps.find(s => String(s.key) === 'all');
    const connMap = new Map(my.actorMap.connections.map(c => [c.id, c]));
    assert.equal(isRelatedActorMapItem({ kind: 'cluster', id: 'myanmar-actors' }, 'actor', 'military-authorities', allStep, connMap), true);
    assert.equal(isRelatedActorMapItem({ kind: 'cluster', id: 'myanmar-actors' }, 'connection', 'asean-ban', allStep, connMap), true);
    assert.equal(isRelatedActorMapItem({ kind: 'actor', id: 'military-authorities' }, 'cluster', 'myanmar-actors', allStep, connMap), true);
    assert.equal(isRelatedActorMapItem({ kind: 'connection', id: 'donor-funding' }, 'cluster', 'myanmar-actors', allStep, connMap), true);
    assert.equal(isRelatedActorMapItem({ kind: 'connection', id: 'asean-ban' }, 'actor', 'india', allStep, connMap), false);

    // When every side touches an arc, unselected actor hides while allowArcFallback keeps selected actor visible
    const crowdedArcs = [
        { id: 'n', points: [{ x: 150, y: 185 }, { x: 250, y: 185 }] },
        { id: 's', points: [{ x: 150, y: 215 }, { x: 250, y: 215 }] },
        { id: 'w', points: [{ x: 180, y: 160 }, { x: 180, y: 240 }] },
        { id: 'e', points: [{ x: 220, y: 160 }, { x: 220, y: 240 }] },
    ];
    const hiddenCrowded = solveActorMapLabels({
        width: 400,
        height: 400,
        markers: [{ id: 'p', x: 200, y: 200, r: 8 }],
        actorLabels: [{ id: 'p', name: 'Crowded', x: 200, y: 200, r: 8, priority: 50 }],
        arcPoints: crowdedArcs,
    });
    assert.equal(hiddenCrowded.actors.get('p').visible, false);

    const visibleSelected = solveActorMapLabels({
        width: 400,
        height: 400,
        markers: [{ id: 'p', x: 200, y: 200, r: 8 }],
        actorLabels: [{ id: 'p', name: 'Crowded', x: 200, y: 200, r: 8, priority: 200, allowArcFallback: true }],
        arcPoints: crowdedArcs,
    });
    assert.equal(visibleSelected.actors.get('p').visible, true);

    // An unclustered hidden/small actor or misspelled actor id fails findUnlabelledStepActors
    const unlabelledCatch = solveActorMapLabels({
        width: 400,
        height: 400,
        markers: [{ id: 'igad', x: 180, y: 260, r: 9 }],
        actorLabels: [{ id: 'igad', name: 'IGAD', x: 180, y: 260, r: 9, hidden: true, priority: 96 }],
    });
    const somMap = new Map([['igad', { id: 'igad', location: { kind: 'area' } }]]);
    assert.deepEqual(
        findUnlabelledStepActors([{ id: 'igad', small: true }, { id: 'typo-actor' }], somMap, new Map(), new Map(), unlabelledCatch),
        ['igad', 'typo-actor (missing actor def)'],
    );
});

test('Phone flat maps draw every arrow between two placed actors at least 24px long across all numbered steps', () => {
    const W = 358;
    const H = 440;
    const MIN_DRAWN_PX = 24;
    const coordOf = actor => (
        actor?.location?.kind === 'pin'
            ? [actor.location.longitude, actor.location.latitude]
            : actor?.location?.kind === 'area' && actor.location.anchor
                ? [actor.location.anchor.longitude, actor.location.anchor.latitude]
                : null
    );
    const measureQuadLength = (p0, p1, p2, segs = 24) => {
        let total = 0;
        let px = p0[0];
        let py = p0[1];
        for (let i = 1; i <= segs; i += 1) {
            const t = i / segs;
            const u = 1 - t;
            const x = u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0];
            const y = u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1];
            total += Math.hypot(x - px, y - py);
            px = x;
            py = y;
        }
        return total;
    };

    const failures = [];
    for (const caseId of EXPECTED_ACTOR_MAP_IDS) {
        const cs = CASE_STUDIES_2026.find(c => c.id === caseId);
        assert.ok(cs?.actorMap, `Expected actorMap on ${caseId}`);
        const byId = new Map(cs.actorMap.actors.map(a => [a.id, a]));
        const connsById = new Map(cs.actorMap.connections.map(c => [c.id, c]));

        for (const step of cs.actorMap.steps) {
            if (String(step.key) === 'all') continue;
            const { clusters, actorToCluster } = buildStepClusterIndex(step);
            const entries = step.actors || [];
            const hasFloating = entries.some(e => byId.get(e.id)?.location?.kind === 'noSinglePlace');
            const surfaceCoords = [
                ...entries.filter(e => !actorToCluster.has(e.id)).map(e => coordOf(byId.get(e.id))).filter(Boolean),
                ...clusters.map(cl => [cl.lng, cl.lat]),
            ];
            const coordForActorId = id => {
                const cl = actorToCluster.get(id);
                if (cl) return [cl.lng, cl.lat];
                return coordOf(byId.get(id));
            };
            const linkedCoordPairs = (step.connections || [])
                .map(cid => connsById.get(cid))
                .filter(conn => conn && isStepConnectionVisible(conn, actorToCluster))
                .map(conn => [coordForActorId(conn.from), coordForActorId(conn.to)])
                .filter(([cA, cB]) => cA && cB);

            const view = computeFlatTargetView(step, surfaceCoords, W, H, hasFloating, linkedCoordPairs);
            const radius = Math.min(W, H) / (2 * Math.sin((Math.max(1, view.half) * Math.PI) / 180));
            const projection = geoOrthographic()
                .clipAngle(90)
                .precision(0.4)
                .translate([W / 2, H / 2 + (hasFloating ? 18 : 0)])
                .rotate([-view.lng, -view.lat])
                .scale(radius);

            const NODE_RADIUS = { local: 6, state: 8, regional: 9.5, global: 7.5 };
            const isVisible = coord => geoDistance(coord, [view.lng, view.lat]) < 1.44;
            const markers = [];
            const posMap = new Map();
            for (const entry of entries) {
                if (actorToCluster.has(entry.id)) continue;
                const actor = byId.get(entry.id);
                const co = coordOf(actor);
                if (!co || !isVisible(co)) continue;
                const pt = projection(co);
                assert.ok(pt, `${caseId} step ${step.key}: actor ${actor.id} failed to project`);
                const r = NODE_RADIUS[actor.level] || 7;
                markers.push({ id: actor.id, x: pt[0], y: pt[1], r });
                posMap.set(actor.id, pt);
            }
            for (const cl of clusters) {
                const co = [cl.lng, cl.lat];
                if (!isVisible(co)) continue;
                const pt = projection(co);
                assert.ok(pt, `${caseId} step ${step.key}: cluster ${cl.id} failed to project`);
                markers.push({ id: cl.id, x: pt[0], y: pt[1], r: CLUSTER_DOT_RADIUS });
                posMap.set(cl.id, pt);
            }
            for (const loc of cs.map?.locations || []) {
                const lat = Number(loc.latitude);
                const lng = Number(loc.longitude);
                const matched = entries.some(e => {
                    const co = coordOf(byId.get(e.id));
                    return co && Math.hypot(co[0] - lng, co[1] - lat) < 0.08;
                });
                if (matched || !isVisible([lng, lat])) continue;
                const pt = projection([lng, lat]);
                if (!pt || pt[0] < 16 || pt[0] > W - 16 || pt[1] < 16 || pt[1] > H - 16) continue;
                markers.push({ id: `place:${loc.label}`, x: pt[0], y: pt[1], r: 5.5 });
            }

            const resolved = resolveMarkerCollisions(markers, { width: W, height: H, padding: 10, minGap: 2 });
            for (const m of markers) {
                const r = resolved.get(m.id);
                if (r && posMap.has(m.id)) posMap.set(m.id, [r.x, r.y]);
            }

            const stepActorMap = new Map(entries.map(e => [e.id, e]));
            const endpointPad = (actorId, isTo) => {
                if (actorToCluster.has(actorId)) return CLUSTER_DOT_RADIUS + (isTo ? 5 : 4);
                const a = byId.get(actorId);
                const baseR = NODE_RADIUS[a?.level] || 7;
                return (stepActorMap.get(actorId)?.small ? 4 : baseR) + (isTo ? 5 : 4);
            };

            for (const cid of step.connections || []) {
                const conn = connsById.get(cid);
                if (!conn || !isStepConnectionVisible(conn, actorToCluster)) continue;
                const fromActor = byId.get(conn.from);
                const toActor = byId.get(conn.to);
                if (fromActor?.location?.kind === 'noSinglePlace' || toActor?.location?.kind === 'noSinglePlace') continue;
                const clFrom = actorToCluster.get(conn.from);
                const clTo = actorToCluster.get(conn.to);
                const pF = clFrom ? posMap.get(clFrom.id) : posMap.get(conn.from);
                const pT = clTo ? posMap.get(clTo.id) : posMap.get(conn.to);
                assert.ok(pF && pT, `${caseId} step ${step.key}: missing placed endpoints for ${conn.id}`);
                const geom = buildFlatArcGeometry(pF, pT, {
                    padA: endpointPad(conn.from, false),
                    padB: endpointPad(conn.to, true),
                    side: (conn.sideFlat ?? conn.side) || 0.16,
                    fromFloating: false,
                    bounds: { width: W, height: H, padding: 6 },
                });
                const arcPx = measureQuadLength(geom.a2, geom.ctrl, geom.b2);
                assert.ok(Number.isFinite(arcPx), `${caseId} step ${step.key} ${conn.id}: non-finite arrow length`);
                if (arcPx < MIN_DRAWN_PX) {
                    failures.push(`${caseId} step ${step.key} ${conn.id}: ${arcPx.toFixed(1)}px (< ${MIN_DRAWN_PX}px)`);
                }
            }
        }
    }
    assert.deepEqual(failures, [], `Short phone arrows found:\n${failures.join('\n')}`);

    // Targeted invariants: wide-start zoom reaches 1.2° floor, "all" view stays invariant, and bowing flips away from top clip
    const wideStart = computeFlatTargetView(
        { key: '1', cam: { lat: 0, lng: 0, dist: 0.72 } },
        [[-0.2, 0], [0.2, 0]],
        358,
        440,
        false,
        [[[-0.2, 0], [0.2, 0]]],
    );
    assert.ok(wideStart.half >= 1.2 - 1e-6 && wideStart.half <= 1.25, `Expected zoom floor near 1.2°, got ${wideStart.half}`);

    const allViewWithPairs = computeFlatTargetView(
        { key: 'all', cam: { lat: 0, lng: 0, dist: 0.5 } },
        [[-0.2, 0], [0.2, 0]],
        358,
        440,
        false,
        [[[-0.2, 0], [0.2, 0]]],
    );
    const allViewWithoutPairs = computeFlatTargetView(
        { key: 'all', cam: { lat: 0, lng: 0, dist: 0.5 } },
        [[-0.2, 0], [0.2, 0]],
        358,
        440,
        false,
    );
    assert.deepEqual(allViewWithPairs, allViewWithoutPairs);

    const clippedFlip = buildFlatArcGeometry([100, 18], [119, 18], {
        padA: 10,
        padB: 13,
        side: -0.24,
        fromFloating: false,
        bounds: { width: 358, height: 440, padding: 6 },
    });
    assert.ok(clippedFlip.quadAt(0.5)[1] >= 6, `Expected bowed arc near top edge to flip inward, got y=${clippedFlip.quadAt(0.5)[1]}`);
});

test('Flat actor maps never render out-of-frame, marker-overlapping, or >14px-shifted place diamonds at phone and desktop sizes', async t => {
    const vite = await createServer({
        configFile: false,
        root: REPO_ROOT,
        cacheDir: `/tmp/vite-gcc-flat-place-test-${process.pid}`,
        appType: 'custom',
        logLevel: 'silent',
        esbuild: { jsx: 'automatic' },
        optimizeDeps: { noDiscovery: true },
        plugins: [
            {
                name: 'ignore-css-in-flat-place-test',
                load(id) {
                    if (id.endsWith('.css')) return 'export default {};';
                    return null;
                },
            },
        ],
        server: { middlewareMode: true },
    });
    t.after(() => vite.close());

    const { default: CaseActorMapFlat } = await vite.ssrLoadModule('/src/components/CaseActorMapFlat.jsx');
    const coordOf = actor => (
        actor?.location?.kind === 'pin'
            ? [actor.location.longitude, actor.location.latitude]
            : actor?.location?.kind === 'area' && actor.location.anchor
                ? [actor.location.anchor.longitude, actor.location.anchor.latitude]
                : null
    );
    const decodeXml = s => s
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#x27;|&#39;/g, "'");

    const PLACE_MARGIN = 16;
    const MAX_SHIFT_PX = 14;
    const PLACE_RADIUS = 5.5;
    const byCaseId = new Map(CASE_STUDIES_2026.map(cs => [cs.id, cs]));
    const failures = [];
    let renderedPlaceCount = 0;
    let clusterCircleCount = 0;
    const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
    const prevWindow = globalThis.window;

    try {
        for (const vp of [
            { tag: 'phone 358x440', innerWidth: 390, width: 358, height: 440 },
            { tag: 'desktop 533x540', innerWidth: null, width: 533, height: 540 },
        ]) {
            if (vp.innerWidth == null) {
                delete globalThis.window;
            } else {
                globalThis.window = { innerWidth: vp.innerWidth };
            }

            for (const caseId of EXPECTED_ACTOR_MAP_IDS) {
                const cs = byCaseId.get(caseId);
                assert.ok(cs?.actorMap, `Expected actorMap on ${caseId}`);
                const byId = new Map(cs.actorMap.actors.map(a => [a.id, a]));
                const connsById = new Map(cs.actorMap.connections.map(c => [c.id, c]));
                const locByLabel = new Map((cs.map?.locations || []).map(l => [l.label, l]));

                for (const step of cs.actorMap.steps) {
                    const markup = renderToStaticMarkup(React.createElement(CaseActorMapFlat, {
                        actorMap: cs.actorMap,
                        mapLocations: cs.map?.locations || [],
                        activeStepKey: String(step.key),
                        reducedMotion: true,
                    }));

                    const { clusters, actorToCluster } = buildStepClusterIndex(step);
                    const entries = step.actors || [];
                    const hasFloating = entries.some(e => byId.get(e.id)?.location?.kind === 'noSinglePlace');
                    const surfaceCoords = [
                        ...entries.filter(e => !actorToCluster.has(e.id)).map(e => coordOf(byId.get(e.id))).filter(Boolean),
                        ...clusters.map(cl => [cl.lng, cl.lat]),
                    ];
                    const coordForActorId = id => {
                        const cl = actorToCluster.get(id);
                        return cl ? [cl.lng, cl.lat] : coordOf(byId.get(id));
                    };
                    const linkedCoordPairs = String(step.key) === 'all'
                        ? []
                        : (step.connections || [])
                            .map(cid => connsById.get(cid))
                            .filter(conn => conn && isStepConnectionVisible(conn, actorToCluster))
                            .map(conn => [coordForActorId(conn.from), coordForActorId(conn.to)])
                            .filter(([cA, cB]) => cA && cB);
                    const view = computeFlatTargetView(step, surfaceCoords, vp.width, vp.height, hasFloating, linkedCoordPairs);
                    const radius = Math.min(vp.width, vp.height) / (2 * Math.sin((Math.max(1, view.half) * Math.PI) / 180));
                    const projection = geoOrthographic()
                        .clipAngle(90)
                        .precision(0.4)
                        .translate([vp.width / 2, vp.height / 2 + (hasFloating ? 18 : 0)])
                        .rotate([-view.lng, -view.lat])
                        .scale(radius);

                    // Collect rendered actor and cluster marker circles from SVG markup
                    const actorCircles = [];
                    const nodeRe = /<g\b[^>]*class="[^"]*\bflat-node\b[^"]*"[^>]*>[\s\S]*?<\/g>/g;
                    let nm;
                    while ((nm = nodeRe.exec(markup)) !== null) {
                        const block = nm[0];
                        const tr = block.match(/transform="translate\(([-\d.]+),([-\d.]+)\)"/);
                        const circleTags = [...block.matchAll(/<circle\b([^>]*)>/g)];
                        let coreRadius = null;
                        let isClusterCircle = false;
                        for (const [, attrs] of circleTags) {
                            const clsMatch = attrs.match(/class="([^"]+)"/);
                            if (!clsMatch || !/\bflat-node-core\b/.test(clsMatch[1])) continue;
                            const rMatch = attrs.match(/\br="([-\d.]+)"/);
                            if (!rMatch) continue;
                            coreRadius = Number(rMatch[1]);
                            isClusterCircle = /\bflat-cluster-core\b/.test(clsMatch[1]);
                            break;
                        }
                        const al = block.match(/aria-label="([^"]+)"/);
                        if (tr && coreRadius != null) {
                            if (isClusterCircle) clusterCircleCount += 1;
                            actorCircles.push({
                                x: Number(tr[1]),
                                y: Number(tr[2]),
                                r: coreRadius,
                                isCluster: isClusterCircle,
                                label: al ? decodeXml(al[1]) : 'marker',
                            });
                        }
                    }

                    const gTagRe = /<g\b[^>]*class="[^"]*\bflat-place-pin\b[^"]*"[^>]*>/g;
                    let match;
                    while ((match = gTagRe.exec(markup)) !== null) {
                        const tag = match[0];
                        const tr = tag.match(/transform="translate\(([-\d.]+),([-\d.]+)\)"/);
                        const al = tag.match(/aria-label="Mapped place: ([^"]+)"/);
                        assert.ok(tr && al, `${caseId} step ${step.key} (${vp.tag}): malformed place-pin markup`);
                        renderedPlaceCount += 1;
                        const drawnX = Number(tr[1]);
                        const drawnY = Number(tr[2]);
                        const label = decodeXml(al[1]);
                        const loc = locByLabel.get(label);
                        assert.ok(loc, `${caseId} step ${step.key} (${vp.tag}): unknown rendered place ${label}`);
                        const pt = projection([Number(loc.longitude), Number(loc.latitude)]);
                        assert.ok(pt, `${caseId} step ${step.key} (${vp.tag}): rendered place ${label} failed to project`);
                        const outOfFrame = pt[0] < PLACE_MARGIN || pt[0] > vp.width - PLACE_MARGIN || pt[1] < PLACE_MARGIN || pt[1] > vp.height - PLACE_MARGIN;
                        const shift = Math.hypot(drawnX - pt[0], drawnY - pt[1]);
                        if (outOfFrame) {
                            failures.push(`${caseId} step ${step.key} (${vp.tag}) ${label}: rendered outside frame proj=(${pt[0].toFixed(1)},${pt[1].toFixed(1)}) drawn=(${drawnX.toFixed(1)},${drawnY.toFixed(1)})`);
                        }
                        if (shift > MAX_SHIFT_PX) {
                            failures.push(`${caseId} step ${step.key} (${vp.tag}) ${label}: shifted ${shift.toFixed(1)}px (> ${MAX_SHIFT_PX}px) from projected position`);
                        }
                        for (const ac of actorCircles) {
                            const dist = Math.hypot(drawnX - ac.x, drawnY - ac.y);
                            if (dist < ac.r) {
                                failures.push(`${caseId} step ${step.key} (${vp.tag}) ${label}: center inside marker ${ac.label} (dist=${dist.toFixed(1)}px < r=${ac.r})`);
                            } else if (dist < ac.r + PLACE_RADIUS - 0.1) {
                                failures.push(`${caseId} step ${step.key} (${vp.tag}) ${label}: overlaps marker ${ac.label} (dist=${dist.toFixed(1)}px < ${(ac.r + PLACE_RADIUS).toFixed(1)}px)`);
                            }
                        }
                    }
                }
            }
        }
    } finally {
        if (hadWindow) globalThis.window = prevWindow;
        else delete globalThis.window;
    }

    assert.ok(renderedPlaceCount > 100, `Expected >100 rendered place diamonds across phone+desktop views, got ${renderedPlaceCount}`);
    assert.ok(clusterCircleCount >= 1, `Expected at least one cluster marker circle to be checked against place diamonds, got ${clusterCircleCount}`);
    assert.deepEqual(failures, [], `Flat place-diamond violations:\n${failures.join('\n')}`);
});

test('Desktop 3D maps draw every arrow between two placed actors with at least 24px visible outside both marker circles and keep arcs clear of unrelated markers and places', () => {
    const W = 532;
    const H = 538;
    const fovDeg = 50;
    const MIN_VISIBLE_PX = 24;
    const MIN_ACTOR_CLEARANCE_PX = 3;
    const MIN_PLACE_CLEARANCE_PX = 0;
    const coordOf = actor => (
        actor?.location?.kind === 'pin'
            ? { lat: actor.location.latitude, lng: actor.location.longitude }
            : actor?.location?.kind === 'area' && actor.location.anchor
                ? { lat: actor.location.anchor.latitude, lng: actor.location.anchor.longitude }
                : null
    );
    const pointToSegmentDistance = (px, py, ax, ay, bx, by) => {
        const dx = bx - ax;
        const dy = by - ay;
        const lenSq = dx * dx + dy * dy;
        if (lenSq < 1e-9) return Math.hypot(px - ax, py - ay);
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
        return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
    };
    const minPolylineClearance = (pts, mx, my, mr) => {
        let md = Infinity;
        for (let k = 0; k < pts.length - 1; k += 1) {
            const d = pointToSegmentDistance(mx, my, pts[k].x, pts[k].y, pts[k + 1].x, pts[k + 1].y) - mr;
            if (d < md) md = d;
        }
        return md;
    };
    const measureVisibleOutsideCircles = (pts, pose, fromCircle, toCircle) => {
        const proj = pts
            .map(p => projectPointWithPose(latLngAltToVec3(p[1], p[0], p[2], GLOBE_RADIUS), pose, W, H, fovDeg))
            .filter(p => p.visibleOnHorizon);
        let vis = 0;
        const sub = 8;
        for (let i = 0; i < proj.length - 1; i += 1) {
            const a = proj[i];
            const b = proj[i + 1];
            const seg = Math.hypot(b.x - a.x, b.y - a.y);
            for (let s = 0; s < sub; s += 1) {
                const frac = (s + 0.5) / sub;
                const mx = a.x + (b.x - a.x) * frac;
                const my = a.y + (b.y - a.y) * frac;
                if (
                    Math.hypot(mx - fromCircle.x, my - fromCircle.y) >= fromCircle.r
                    && Math.hypot(mx - toCircle.x, my - toCircle.y) >= toCircle.r
                ) {
                    vis += seg / sub;
                }
            }
        }
        return vis;
    };

    // Pre-existing main-branch Colombia cosmetic place-diamond grazes kept when Colombia reverts to main's
    // (0.24, 0.22, -0.12) values to preserve >=15px UN->US clearance and 390px-3d label geometry.
    const KNOWN_MAIN_PLACE_GRAZES = new Set([
        'colombia-peace-accord-ten-year-test:4:us-lifts-farc-sanctions->place:Bogotá',
        'colombia-peace-accord-ten-year-test:4:us-blacklists-dissidents->place:Miravalle, Caquetá',
        'colombia-peace-accord-ten-year-test:all:un-monitors-reintegration->place:Bogotá',
        'colombia-peace-accord-ten-year-test:all:us-lifts-farc-sanctions->place:Bogotá',
    ]);

    const failures = [];
    const actorClearanceFailures = [];
    const placeClearanceFailures = [];
    let checkedLinks = 0;

    for (const caseId of EXPECTED_ACTOR_MAP_IDS) {
        const cs = CASE_STUDIES_2026.find(c => c.id === caseId);
        assert.ok(cs?.actorMap, `Expected actorMap on ${caseId}`);
        const byId = new Map(cs.actorMap.actors.map(a => [a.id, a]));
        const connsById = new Map(cs.actorMap.connections.map(c => [c.id, c]));

        for (const step of cs.actorMap.steps) {
            const isAll = String(step.key) === 'all';
            const { clusters, actorToCluster } = buildStepClusterIndex(step);
            const entries = step.actors || [];
            const floating = entries.map(e => byId.get(e.id)).filter(a => a?.location?.kind === 'noSinglePlace');
            const surf = [
                ...entries.filter(e => !actorToCluster.has(e.id)).map(e => coordOf(byId.get(e.id))).filter(Boolean),
                ...clusters.map(cl => ({ lat: cl.lat, lng: cl.lng })),
            ];
            const cam = fitCameraToActors(step.cam, surf, W, H, { fovDeg, hasFloatingBadges: floating.length > 0 });
            const pose = computeCameraPose(cam, { h: 0, t: 0 }, 0, GLOBE_RADIUS);
            const slots = computeFloatingBadgeScreenSlots(floating, W, H);
            const posMap = new Map();
            const markers = [];

            for (const entry of entries) {
                if (actorToCluster.has(entry.id)) continue;
                const actor = byId.get(entry.id);
                if (actor.location.kind === 'noSinglePlace') {
                    const sl = slots.find(s => s.id === actor.id);
                    posMap.set(actor.id, { ...unprojectScreenToGlobeSpace(sl.cx, sl.cy, pose, W, H, fovDeg, GLOBE_RADIUS), isFloating: true });
                    continue;
                }
                const co = coordOf(actor);
                posMap.set(actor.id, { lat: co.lat, lng: co.lng, alt: pose.visBase, isFloating: false });
                const pr = projectPointWithPose(latLngAltToVec3(co.lat, co.lng, pose.visBase, GLOBE_RADIUS), pose, W, H, fovDeg);
                const r = entry.small ? 5 : actor.level === 'regional' ? 10.5 : actor.level === 'state' ? 8.5 : 7;
                assert.ok(pr.visibleOnHorizon && pr.x >= 8 && pr.x <= W - 8 && pr.y >= 8 && pr.y <= H - 8, `${caseId} step ${step.key} actor ${actor.id} projected outside frame`);
                markers.push({ id: actor.id, x: pr.x, y: pr.y, r, isPlace: false });
            }
            for (const cl of clusters) {
                posMap.set(cl.id, { lat: cl.lat, lng: cl.lng, alt: pose.visBase, isFloating: false });
                const pr = projectPointWithPose(latLngAltToVec3(cl.lat, cl.lng, pose.visBase, GLOBE_RADIUS), pose, W, H, fovDeg);
                assert.ok(pr.visibleOnHorizon && pr.x >= 8 && pr.x <= W - 8 && pr.y >= 8 && pr.y <= H - 8, `${caseId} step ${step.key} cluster ${cl.id} projected outside frame`);
                markers.push({ id: cl.id, x: pr.x, y: pr.y, r: CLUSTER_DOT_RADIUS, isPlace: false });
            }
            for (const loc of cs.map?.locations || []) {
                const lat = Number(loc.latitude);
                const lng = Number(loc.longitude);
                const matched = entries.some(e => {
                    const co = coordOf(byId.get(e.id));
                    return co && Math.hypot(co.lat - lat, co.lng - lng) < 0.08;
                });
                if (matched) continue;
                const pr = projectPointWithPose(latLngAltToVec3(lat, lng, pose.visBase, GLOBE_RADIUS), pose, W, H, fovDeg);
                if (!pr.visibleOnHorizon || pr.x < 12 || pr.x > W - 12 || pr.y < 12 || pr.y > H - 12) continue;
                markers.push({ id: `place:${loc.label}`, x: pr.x, y: pr.y, r: 5.5, isPlace: true });
            }

            const res = resolveMarkerCollisions(markers, { width: W, height: H, padding: 10, minGap: 2 });
            const resolved = markers.map(m => ({ ...m, ...(res.get(m.id) || {}) }));
            const circleById = new Map(resolved.map(m => [m.id, { x: m.x, y: m.y, r: m.r + 2 }]));

            for (const cid of step.connections || []) {
                const conn = connsById.get(cid);
                if (!conn || !isStepConnectionVisible(conn, actorToCluster)) continue;
                const fromKey = actorToCluster.get(conn.from)?.id || conn.from;
                const toKey = actorToCluster.get(conn.to)?.id || conn.to;
                const pF = posMap.get(fromKey);
                const pT = posMap.get(toKey);
                if (!pF || !pT) continue;
                const fromCircle = !pF.isFloating ? circleById.get(fromKey) : null;
                const toCircle = !pT.isFloating ? circleById.get(toKey) : null;
                const allowBow = !isAll && !pF.isFloating && !pT.isFloating && Boolean(fromCircle && toCircle);

                const prof = computeArcProfile([pF.lng, pF.lat], [pT.lng, pT.lat], {
                    camDist: cam.dist,
                    visBase: pose.visBase,
                    side: conn.side || 0,
                    isDrop: Boolean(pF.isFloating),
                    fromAlt: pF.alt,
                    toAlt: pT.alt,
                    type: conn.type,
                    bow3D: allowBow ? {
                        pose,
                        width: W,
                        height: H,
                        fovDeg,
                        fromCircle,
                        toCircle,
                        minVisiblePx: MIN_3D_VISIBLE_ARROW_PX,
                    } : null,
                });

                if (allowBow) {
                    checkedLinks += 1;
                    const visPx = measureVisibleOutsideCircles(prof.pts, pose, fromCircle, toCircle);
                    if (visPx < MIN_VISIBLE_PX) {
                        failures.push(`${caseId} step ${step.key} ${conn.id}: ${visPx.toFixed(1)}px (< ${MIN_VISIBLE_PX}px outside visual circles)`);
                    }
                    const tip = prof.arrowTip || computeArcScreenMetrics(prof.pts, pose, W, H, fovDeg, fromCircle, toCircle).arrowTip;
                    assert.ok(tip && Number.isFinite(tip.angleDeg), `${caseId} step ${step.key} ${conn.id}: missing readable arrowhead tip`);
                    if (prof.bowed && conn.type !== 'conflict') {
                        assert.ok(prof.dash < 0.6, `${caseId} step ${step.key} ${conn.id}: bowed dash fraction too large (${prof.dash.toFixed(2)})`);
                    }
                }

                const pts = prof.pts
                    .map(p => projectPointWithPose(latLngAltToVec3(p[1], p[0], p[2], GLOBE_RADIUS), pose, W, H, fovDeg))
                    .filter(p => p.visibleOnHorizon);
                for (const m of resolved) {
                    if (m.id === fromKey || m.id === toKey) continue;
                    const md = minPolylineClearance(pts, m.x, m.y, m.r);
                    if (!m.isPlace && md < MIN_ACTOR_CLEARANCE_PX) {
                        actorClearanceFailures.push(`${caseId} step ${step.key} ${conn.id} -> ${m.id} (${md.toFixed(2)}px < ${MIN_ACTOR_CLEARANCE_PX}px)`);
                    }
                    if (m.isPlace && md < MIN_PLACE_CLEARANCE_PX) {
                        const grazeKey = `${caseId}:${step.key}:${conn.id}->${m.id}`;
                        if (!KNOWN_MAIN_PLACE_GRAZES.has(grazeKey)) {
                            placeClearanceFailures.push(`${caseId} step ${step.key} ${conn.id} -> ${m.id} (${md.toFixed(2)}px < ${MIN_PLACE_CLEARANCE_PX}px)`);
                        }
                    }
                }
            }
        }
    }

    assert.ok(checkedLinks >= 60, `Expected >=60 placed 3D arrows checked, got ${checkedLinks}`);
    assert.deepEqual(failures, [], `Short 1440px 3D arrows found:\n${failures.join('\n')}`);
    assert.deepEqual(
        actorClearanceFailures,
        [],
        `1440px 3D arcs within ${MIN_ACTOR_CLEARANCE_PX}px of unrelated actor or cluster markers:\n${actorClearanceFailures.join('\n')}`,
    );
    assert.deepEqual(
        placeClearanceFailures,
        [],
        `1440px 3D arcs crossing place diamonds:\n${placeClearanceFailures.join('\n')}`,
    );

    // Colombia UN arc must clear the United States marker by >= 15px in 1440px step 4 & All and 390px step 4
    const col = CASE_STUDIES_2026.find(c => c.id === 'colombia-peace-accord-ten-year-test');
    const colById = new Map(col.actorMap.actors.map(a => [a.id, a]));
    const unConn = col.actorMap.connections.find(c => c.id === 'un-monitors-reintegration');
    for (const cfg of [
        { tag: '1440px step 4', sk: '4', w: 532, h: 538 },
        { tag: '1440px all', sk: 'all', w: 532, h: 538 },
        { tag: '390px step 4', sk: '4', w: 360, h: 438 },
    ]) {
        const step = col.actorMap.steps.find(s => String(s.key) === cfg.sk);
        const { clusters, actorToCluster } = buildStepClusterIndex(step);
        const entries = step.actors || [];
        const floating = entries.map(e => colById.get(e.id)).filter(a => a?.location?.kind === 'noSinglePlace');
        const surf = [
            ...entries.filter(e => !actorToCluster.has(e.id)).map(e => coordOf(colById.get(e.id))).filter(Boolean),
            ...clusters.map(cl => ({ lat: cl.lat, lng: cl.lng })),
        ];
        const cam = fitCameraToActors(step.cam, surf, cfg.w, cfg.h, { fovDeg, hasFloatingBadges: floating.length > 0 });
        const pose = computeCameraPose(cam, { h: 0, t: 0 }, 0, GLOBE_RADIUS);
        const slots = computeFloatingBadgeScreenSlots(floating, cfg.w, cfg.h);
        const slUn = slots.find(s => s.id === 'un-verification-mission');
        const pF = unprojectScreenToGlobeSpace(slUn.cx, slUn.cy, pose, cfg.w, cfg.h, fovDeg, GLOBE_RADIUS);
        const toCluster = actorToCluster.get(unConn.to);
        const toCo = toCluster ? { lat: toCluster.lat, lng: toCluster.lng } : coordOf(colById.get(unConn.to));
        const usCo = coordOf(colById.get('us-gov'));
        const usPr = projectPointWithPose(latLngAltToVec3(usCo.lat, usCo.lng, pose.visBase, GLOBE_RADIUS), pose, cfg.w, cfg.h, fovDeg);
        const prof = computeArcProfile([pF.lng, pF.lat], [toCo.lng, toCo.lat], {
            camDist: cam.dist,
            visBase: pose.visBase,
            side: unConn.side || 0,
            isDrop: true,
            fromAlt: pF.alt,
            toAlt: pose.visBase,
            type: unConn.type,
        });
        const pts = prof.pts
            .map(p => projectPointWithPose(latLngAltToVec3(p[1], p[0], p[2], GLOBE_RADIUS), pose, cfg.w, cfg.h, fovDeg))
            .filter(p => p.visibleOnHorizon);
        const unToUs = minPolylineClearance(pts, usPr.x, usPr.y, 8.5);
        assert.ok(unToUs >= 15, `Colombia ${cfg.tag}: un-monitors-reintegration cleared us-gov by ${unToUs.toFixed(2)}px (< 15px)`);
    }

    // Somaliland sideFlat keeps 0.54 for flat while 3D uses 0.16
    const som = CASE_STUDIES_2026.find(c => c.id === 'somaliland-recognition-red-sea-order');
    const rej = som.actorMap.connections.find(c => c.id === 'somalia-rejects-israel');
    assert.equal(rej.side, 0.16);
    assert.equal(rej.sideFlat, 0.54);
});
