/**
 * Pure spherical camera, projection, framing, arc-profile, and floating-badge
 * geometry shared by the 3D WebGL actor map, 2D flat fallback, and Node tests.
 */
import { geoDistance, geoInterpolate, geoOrthographic } from 'd3-geo';

export const GLOBE_RADIUS = 100;
export const DEFAULT_FOV_DEG = 50;
export const FLIGHT_DURATION_MS = 1500;
export const MIN_3D_VISIBLE_ARROW_PX = 32;

export const DASH_SPEC = Object.freeze({
    conflict: [0, 0, 0],
    pressure: [0.024, 0.015, 4200],
    support: [0.011, 0.011, 3600],
    movement: [0.004, 0.011, 3000],
});

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export function cubicInOut(t) {
    const k = Math.max(0, Math.min(1, t));
    return k < 0.5 ? 4 * k * k * k : 1 - ((-2 * k + 2) ** 3) / 2;
}

export function visAltitudeBase(camDist = 0.5) {
    return 0.0012 + Math.max(0.03, camDist) * 0.011;
}

/** Matches three-globe's polar2Cartesian convention exactly. */
export function latLngAltToVec3(lat, lng, alt = 0, radius = GLOBE_RADIUS) {
    const phi = (90 - lat) * DEG_TO_RAD;
    const theta = (90 - lng) * DEG_TO_RAD;
    const r = radius * (1 + alt);
    const phiSin = Math.sin(phi);
    return [
        r * phiSin * Math.cos(theta),
        r * Math.cos(phi),
        r * phiSin * Math.sin(theta),
    ];
}

export function vec3ToLatLngAlt(x, y, z, radius = GLOBE_RADIUS) {
    const r = Math.hypot(x, y, z) || radius;
    const clampedCosPhi = Math.max(-1, Math.min(1, y / r));
    const phi = Math.acos(clampedCosPhi);
    const theta = Math.atan2(z, x);
    const lat = 90 - phi * RAD_TO_DEG;
    let lng = 90 - theta * RAD_TO_DEG;
    if (lng > 180) lng -= 360;
    if (lng < -180) lng += 360;
    return { lat, lng, alt: r / radius - 1 };
}

const add3 = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale3 = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len3 = a => Math.hypot(a[0], a[1], a[2]);
const norm3 = a => {
    const l = len3(a) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
};
const cross3 = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
];

/**
 * Computes custom camera position, up vector, and surface focus point.
 * Pointing lookAt at the focus point on the sphere avoids center-locked views
 * and enables horizon tilt on close-up views while staying outside the globe.
 */
export function computeCameraPose(cam, sway = { h: 0, t: 0 }, driftDeg = 0, radius = GLOBE_RADIUS) {
    const lat = Math.max(-85, Math.min(85, Number(cam?.lat) || 0));
    const lng = Number(cam?.lng) || 0;
    const dist = Math.max(0.035, Number(cam?.dist) || 0.5);
    const p = latLngAltToVec3(lat, lng, 0, radius);
    const n = norm3(p);
    const north = norm3(sub3(latLngAltToVec3(Math.min(89.5, lat + 0.05), lng, 0, radius), p));
    const east = norm3(cross3(north, n));

    const hRad = ((sway?.h || 0) + driftDeg) * DEG_TO_RAD;
    const tiltDeg = Math.max(0, Math.min(66, (Number(cam?.tilt) || 0) + (sway?.t || 0)));
    const tRad = tiltDeg * DEG_TO_RAD;

    const fwd = norm3(add3(scale3(north, Math.cos(hRad)), scale3(east, Math.sin(hRad))));
    const position = add3(
        add3(p, scale3(n, radius * dist * Math.cos(tRad))),
        scale3(fwd, -radius * dist * Math.sin(tRad)),
    );
    const up = norm3(add3(scale3(n, Math.sin(tRad)), scale3(fwd, Math.cos(tRad))));
    return {
        position,
        up,
        target: p,
        distanceFromCenter: len3(position),
        visBase: visAltitudeBase(dist),
    };
}

/**
 * Great-circle + logarithmic-altitude camera flight. Guarantees the camera
 * rises smoothly on wide hops and never passes through the globe.
 */
export function interpolateCamera(a, b, k) {
    const clampedK = Math.max(0, Math.min(1, k));
    const e = cubicInOut(clampedK);
    const [lng, lat] = geoInterpolate([a.lng, a.lat], [b.lng, b.lat])(e);
    const angRad = geoDistance([a.lng, a.lat], [b.lng, b.lat]);
    const distA = Math.max(0.035, a.dist);
    const distB = Math.max(0.035, b.dist);
    const baseDist = Math.exp(Math.log(distA) * (1 - e) + Math.log(distB) * e);
    const hop = angRad > 0.08 ? Math.min(0.6, angRad * 0.38) * Math.sin(Math.PI * clampedK) : 0;
    return {
        lat,
        lng,
        dist: Math.max(0.035, baseDist + hop),
        tilt: a.tilt + (b.tilt - a.tilt) * e,
    };
}

function cameraBasis(pose) {
    const forward = norm3(sub3(pose.target, pose.position));
    const right = norm3(cross3(forward, pose.up));
    const up = norm3(cross3(right, forward));
    return { forward, right, up };
}

export function projectPointWithPose(pointVec3, pose, width, height, fovDeg = DEFAULT_FOV_DEG) {
    const safeW = Math.max(1, width);
    const safeH = Math.max(1, height);
    const { forward, right, up } = cameraBasis(pose);
    const rel = sub3(pointVec3, pose.position);
    const cx = dot3(rel, right);
    const cy = dot3(rel, up);
    const cz = dot3(rel, forward);
    const tanHalf = Math.tan((fovDeg * DEG_TO_RAD) / 2);
    const aspect = safeW / safeH;
    const safeCz = cz > 0.001 ? cz : 0.001;
    const ndcX = cx / (safeCz * tanHalf * aspect);
    const ndcY = cy / (safeCz * tanHalf);
    const x = (ndcX * 0.5 + 0.5) * safeW;
    const y = (-ndcY * 0.5 + 0.5) * safeH;
    const surfaceNormal = norm3(pointVec3);
    const toCam = sub3(pose.position, pointVec3);
    const visibleOnHorizon = cz > 0.5 && dot3(surfaceNormal, toCam) > 0;
    return { x, y, ndcX, ndcY, inFront: cz > 0.5, visibleOnHorizon };
}

export function unprojectScreenToGlobeSpace(
    sx,
    sy,
    pose,
    width,
    height,
    fovDeg = DEFAULT_FOV_DEG,
    radius = GLOBE_RADIUS,
) {
    const safeW = Math.max(1, width);
    const safeH = Math.max(1, height);
    const { forward, right, up } = cameraBasis(pose);
    const ndcX = (sx / safeW) * 2 - 1;
    const ndcY = -(sy / safeH) * 2 + 1;
    const tanHalf = Math.tan((fovDeg * DEG_TO_RAD) / 2);
    const aspect = safeW / safeH;
    const ray = norm3(add3(add3(forward, scale3(right, ndcX * tanHalf * aspect)), scale3(up, ndcY * tanHalf)));
    const targetDist = len3(sub3(pose.target, pose.position));
    const depth = Math.max(radius * 0.12, targetDist * (safeW < 640 ? 0.72 : 0.8));
    let pt = add3(pose.position, scale3(ray, depth));
    const minRadius = radius * (1 + Math.max(0.035, len3(sub3(pose.position, pose.target)) / radius * 0.05));
    if (len3(pt) < minRadius) {
        pt = scale3(norm3(pt), minRadius);
    }
    return vec3ToLatLngAlt(pt[0], pt[1], pt[2], radius);
}

/**
 * Casts a camera ray through screen pixel (sx, sy) and returns the front
 * intersection with the sphere of radius `radius * (1 + alt)` as `[lng, lat]`.
 */
export function unprojectScreenToSurface(
    sx,
    sy,
    pose,
    width,
    height,
    fovDeg = DEFAULT_FOV_DEG,
    alt = 0,
    radius = GLOBE_RADIUS,
) {
    const safeW = Math.max(1, width);
    const safeH = Math.max(1, height);
    const { forward, right, up } = cameraBasis(pose);
    const ndcX = (sx / safeW) * 2 - 1;
    const ndcY = -(sy / safeH) * 2 + 1;
    const tanHalf = Math.tan((fovDeg * DEG_TO_RAD) / 2);
    const aspect = safeW / safeH;
    const dir = norm3(add3(add3(forward, scale3(right, ndcX * tanHalf * aspect)), scale3(up, ndcY * tanHalf)));
    const sphereR = radius * (1 + alt);
    const oc = pose.position;
    const b = dot3(oc, dir);
    const c = dot3(oc, oc) - sphereR * sphereR;
    const disc = b * b - c;
    if (disc < 0) return null;
    const t = -b - Math.sqrt(disc);
    if (t <= 0) return null;
    const hit = add3(oc, scale3(dir, t));
    const ll = vec3ToLatLngAlt(hit[0], hit[1], hit[2], radius);
    return [ll.lng, ll.lat];
}

/**
 * Projects a 3D arc path and measures exact visible screen length strictly
 * outside `fromCircle` and `toCircle`, plus the arrival arrowhead tip & angle.
 */
export function computeArcScreenMetrics(
    pts,
    pose,
    width,
    height,
    fovDeg = DEFAULT_FOV_DEG,
    fromCircle = null,
    toCircle = null,
    radius = GLOBE_RADIUS,
) {
    const projected = [];
    for (const p of pts || []) {
        const pr = projectPointWithPose(latLngAltToVec3(p[1], p[0], p[2], radius), pose, width, height, fovDeg);
        if (pr.visibleOnHorizon) {
            projected.push({ x: pr.x, y: pr.y, coord: p });
        }
    }
    let visiblePx = 0;
    let totalPx = 0;
    const subSamples = 8;
    for (let i = 0; i < projected.length - 1; i += 1) {
        const a = projected[i];
        const b = projected[i + 1];
        const seg = Math.hypot(b.x - a.x, b.y - a.y);
        totalPx += seg;
        for (let s = 0; s < subSamples; s += 1) {
            const frac = (s + 0.5) / subSamples;
            const mx = a.x + (b.x - a.x) * frac;
            const my = a.y + (b.y - a.y) * frac;
            const outF = !fromCircle || Math.hypot(mx - fromCircle.x, my - fromCircle.y) >= fromCircle.r;
            const outT = !toCircle || Math.hypot(mx - toCircle.x, my - toCircle.y) >= toCircle.r;
            if (outF && outT) visiblePx += seg / subSamples;
        }
    }

    let arrowTip = null;
    if (toCircle && projected.length >= 2) {
        const tipRadius = toCircle.r + 1.5;
        let tipIdx = -1;
        let tipFrac = 0;
        let tipX = 0;
        let tipY = 0;
        let tipCoord = null;
        for (let i = projected.length - 2; i >= 0; i -= 1) {
            const a = projected[i];
            const b = projected[i + 1];
            const da = Math.hypot(a.x - toCircle.x, a.y - toCircle.y);
            const db = Math.hypot(b.x - toCircle.x, b.y - toCircle.y);
            if (da >= tipRadius) {
                const span = da - db;
                tipFrac = span > 1e-4 ? Math.max(0, Math.min(1, (da - tipRadius) / span)) : 0;
                tipIdx = i;
                tipX = a.x + (b.x - a.x) * tipFrac;
                tipY = a.y + (b.y - a.y) * tipFrac;
                const ca = a.coord;
                const cb = b.coord;
                const dLng = (((cb[0] - ca[0]) + 540) % 360) - 180;
                tipCoord = [
                    ca[0] + dLng * tipFrac,
                    ca[1] + (cb[1] - ca[1]) * tipFrac,
                    ca[2] + (cb[2] - ca[2]) * tipFrac,
                ];
                break;
            }
        }
        if (tipIdx >= 0 && tipCoord) {
            let tailX = projected[tipIdx].x;
            let tailY = projected[tipIdx].y;
            let acc = Math.hypot(tipX - tailX, tipY - tailY);
            for (let j = tipIdx; j > 0 && acc < 7; j -= 1) {
                const prev = projected[j - 1];
                acc += Math.hypot(tailX - prev.x, tailY - prev.y);
                tailX = prev.x;
                tailY = prev.y;
            }
            const dirX = tipX - tailX;
            const dirY = tipY - tailY;
            if (Math.hypot(dirX, dirY) > 0.5) {
                arrowTip = {
                    coord: tipCoord,
                    x: tipX,
                    y: tipY,
                    angleDeg: Math.atan2(dirY, dirX) * RAD_TO_DEG,
                };
            }
        }
    }

    return { visiblePx, totalPx, projected, arrowTip };
}

/**
 * Expands camera distance cleanly so every surface actor in the step fits
 * inside the viewport with clear margins across 390px-1900px widths.
 */
export function fitCameraToActors(
    baseCam,
    surfaceCoords,
    width,
    height,
    { fovDeg = DEFAULT_FOV_DEG, hasFloatingBadges = false, maxScale = 3.2 } = {},
) {
    if (!baseCam || !surfaceCoords || surfaceCoords.length === 0 || width <= 0 || height <= 0) {
        return { ...baseCam };
    }
    const narrow = width < 640;
    const sidePad = narrow ? Math.max(36, width * 0.11) : Math.max(72, width * 0.11);
    const topPad = hasFloatingBadges ? (narrow ? 116 : 92) : (narrow ? 42 : 48);
    const bottomPad = narrow ? 118 : 68;

    let dist = Math.max(0.04, baseCam.dist);
    let tilt = Math.max(0, Math.min(64, baseCam.tilt ?? 40));
    const maxDist = Math.min(2.6, dist * maxScale);

    const fitsAll = candidate => {
        const pose = computeCameraPose(candidate);
        for (const coord of surfaceCoords) {
            const vec = latLngAltToVec3(coord.lat, coord.lng, coord.alt || pose.visBase);
            const proj = projectPointWithPose(vec, pose, width, height, fovDeg);
            if (!proj.visibleOnHorizon) return false;
            if (proj.x < sidePad || proj.x > width - sidePad) return false;
            if (proj.y < topPad || proj.y > height - bottomPad) return false;
        }
        return true;
    };

    if (narrow && dist < 1.3) {
        dist = Math.min(maxDist, dist * 1.18);
    }

    for (let iter = 0; iter < 28; iter += 1) {
        const candidate = { lat: baseCam.lat, lng: baseCam.lng, dist, tilt };
        if (fitsAll(candidate)) return candidate;
        dist = Math.min(maxDist, dist * 1.075);
        if (dist > 0.75) {
            tilt = Math.max(12, tilt * 0.96);
        }
        if (dist >= maxDist - 1e-4) break;
    }

    return { lat: baseCam.lat, lng: baseCam.lng, dist, tilt };
}

/**
 * Computes elevated geodesic connection path points, dash/gap lengths
 * proportional to view width, and whether a ground shadow should be drawn.
 * Close-view arcs stay low (lines over terrain, not tall loops), and only
 * short surface arcs (< 12 degrees) cast ground shadows.
 */
export function computeArcProfile(
    fromLngLat,
    toLngLat,
    {
        camDist = 0.5,
        visBase = visAltitudeBase(camDist),
        side = 0,
        isDrop = false,
        noShadow = false,
        fromAlt = visBase,
        toAlt = visBase,
        type = 'pressure',
        steps = 48,
        bow3D = null,
    } = {},
) {
    const it = geoInterpolate(fromLngLat, toLngLat);
    const angRad = geoDistance(fromLngLat, toLngLat);
    const lenDeg = angRad * RAD_TO_DEG;

    const closeBlend = Math.max(0, Math.min(1, (camDist - 0.2) / 0.5));
    const relCap = camDist * (0.02 + 0.036 * closeBlend);
    const rawPeak = (angRad > 0.2 ? 0.11 : 0.065) * angRad;
    const peak = isDrop ? 0 : Math.min(relCap, rawPeak, 0.14);

    const rawDx = toLngLat[0] - fromLngLat[0];
    const dx = ((rawDx + 540) % 360) - 180;
    const dy = toLngLat[1] - fromLngLat[1];
    const px = -dy;
    const py = dx;

    const pts = [];
    for (let i = 0; i <= steps; i += 1) {
        const t = i / steps;
        const s = Math.sin(Math.PI * t);
        const q = it(t);
        const alt = isDrop
            ? toAlt + (fromAlt - toAlt) * Math.pow(Math.cos((t * Math.PI) / 2), 1.35)
            : visBase + peak * s;
        pts.push([q[0] + side * px * s, q[1] + side * py * s, alt]);
    }

    const [dv, gv, anim] = DASH_SPEC[type] || DASH_SPEC.pressure;
    const safeLenDeg = Math.max(0.3, lenDeg);
    const viewDeg = 53 * Math.max(0.04, camDist);

    if (bow3D && !isDrop && bow3D.pose && bow3D.fromCircle && bow3D.toCircle) {
        const {
            pose,
            width,
            height,
            fovDeg = DEFAULT_FOV_DEG,
            fromCircle,
            toCircle,
            minVisiblePx = MIN_3D_VISIBLE_ARROW_PX,
            boundsPad = 14,
            radius = GLOBE_RADIUS,
        } = bow3D;
        const baseMetrics = computeArcScreenMetrics(pts, pose, width, height, fovDeg, fromCircle, toCircle, radius);
        if (baseMetrics.visiblePx < minVisiblePx) {
            const startLL = unprojectScreenToSurface(fromCircle.x, fromCircle.y, pose, width, height, fovDeg, visBase, radius) || fromLngLat;
            const endLL = unprojectScreenToSurface(toCircle.x, toCircle.y, pose, width, height, fovDeg, visBase, radius) || toLngLat;
            const bowIt = geoInterpolate(startLL, endLL);
            const bowRawDx = endLL[0] - startLL[0];
            const bowDx = ((bowRawDx + 540) % 360) - 180;
            const bowDy = endLL[1] - startLL[1];
            const midLat = (startLL[1] + endLL[1]) / 2;
            const cosLat = Math.max(0.2, Math.cos(midLat * DEG_TO_RAD));
            const dEast = bowDx * cosLat;
            const dNorth = bowDy;
            const chordMetric = Math.hypot(dEast, dNorth);
            const uEast = chordMetric > 1e-4 ? -dNorth / chordMetric : 0;
            const uNorth = chordMetric > 1e-4 ? dEast / chordMetric : 1;
            const perpLng = uEast / cosLat;
            const perpLat = uNorth;
            const keyX1 = (width < 480 ? 114 : 148) + 8;
            const keyY0 = height - (width < 480 ? 116 : 132) - 8;

            const evalBow = (sgn, ampDeg) => {
                const bowPts = [];
                const bowPeak = Math.min(relCap, Math.max(peak, 0.028 * (ampDeg * 2 + chordMetric) * DEG_TO_RAD), 0.14);
                for (let i = 0; i <= steps; i += 1) {
                    const t = i / steps;
                    const s = Math.sin(Math.PI * t);
                    const q = bowIt(t);
                    bowPts.push([q[0] + sgn * ampDeg * perpLng * s, q[1] + sgn * ampDeg * perpLat * s, visBase + bowPeak * s]);
                }
                const metrics = computeArcScreenMetrics(bowPts, pose, width, height, fovDeg, fromCircle, toCircle, radius);
                let inBounds = metrics.projected.length >= 2;
                for (const p of metrics.projected) {
                    if (p.x < boundsPad || p.x > width - boundsPad || p.y < boundsPad || p.y > height - boundsPad) {
                        inBounds = false;
                        break;
                    }
                    if (p.x <= keyX1 && p.y >= keyY0) {
                        inBounds = false;
                        break;
                    }
                }
                return { pts: bowPts, peak: bowPeak, metrics, inBounds };
            };

            const solveSign = sgn => {
                let lo = 0;
                let hi = Math.max(0.5, viewDeg * 0.08);
                let best = evalBow(sgn, hi);
                while (best.metrics.visiblePx < minVisiblePx && hi < viewDeg * 0.65) {
                    hi *= 1.5;
                    best = evalBow(sgn, hi);
                }
                for (let iter = 0; iter < 14; iter += 1) {
                    const mid = (lo + hi) / 2;
                    const cand = evalBow(sgn, mid);
                    if (cand.metrics.visiblePx >= minVisiblePx) {
                        hi = mid;
                        best = cand;
                    } else {
                        lo = mid;
                    }
                }
                return best;
            };

            const prefSign = side < 0 ? -1 : 1;
            let chosen = solveSign(prefSign);
            if (!chosen.inBounds) {
                const alt = solveSign(-prefSign);
                if (alt.inBounds) chosen = alt;
            }

            let pathLenDeg = 0;
            for (let i = 1; i < chosen.pts.length; i += 1) {
                pathLenDeg += geoDistance([chosen.pts[i - 1][0], chosen.pts[i - 1][1]], [chosen.pts[i][0], chosen.pts[i][1]]) * RAD_TO_DEG;
            }
            const safePathDeg = Math.max(0.3, pathLenDeg);
            const castShadow = !noShadow && pathLenDeg < 12 && chosen.peak > 0.0003;
            const shadowPts = castShadow ? chosen.pts.map(p => [p[0], p[1], visBase * 0.65]) : null;
            return {
                pts: chosen.pts,
                shadowPts,
                castShadow,
                peak: chosen.peak,
                lenDeg,
                pathLenDeg,
                dash: dv ? (dv * viewDeg) / safePathDeg : 1,
                gap: (gv * viewDeg) / safePathDeg,
                anim,
                bowed: true,
                visiblePx: chosen.metrics.visiblePx,
                totalPx: chosen.metrics.totalPx,
                arrowTip: chosen.metrics.arrowTip,
            };
        }

        const castShadow = !noShadow && !isDrop && lenDeg < 12 && peak > 0.0003;
        const shadowPts = castShadow ? pts.map(p => [p[0], p[1], visBase * 0.65]) : null;
        return {
            pts,
            shadowPts,
            castShadow,
            peak,
            lenDeg,
            dash: dv ? (dv * viewDeg) / safeLenDeg : 1,
            gap: (gv * viewDeg) / safeLenDeg,
            anim,
            bowed: false,
            visiblePx: baseMetrics.visiblePx,
            totalPx: baseMetrics.totalPx,
            arrowTip: baseMetrics.arrowTip,
        };
    }

    const castShadow = !noShadow && !isDrop && lenDeg < 12 && peak > 0.0003;
    const shadowPts = castShadow ? pts.map(p => [p[0], p[1], visBase * 0.65]) : null;

    return {
        pts,
        shadowPts,
        castShadow,
        peak,
        lenDeg,
        dash: dv ? (dv * viewDeg) / safeLenDeg : 1,
        gap: (gv * viewDeg) / safeLenDeg,
        anim,
    };
}

/**
 * Computes viewport-safe screen slots for global actors with no single place
 * so badges stay 100% inside the frame at 390px-1900px without shrinking text.
 */
export function computeFloatingBadgeScreenSlots(floatingActors, width, height) {
    if (!floatingActors || floatingActors.length === 0 || width <= 0) return [];
    const marginX = width < 640 ? 12 : 24;
    const topY = width < 640 ? 28 : 34;
    const rowStep = 44;
    const badgeW = actor => Math.min(width - marginX * 2, Math.max(124, actor.name.length * 7.4 + 32));
    const items = floatingActors.map(actor => ({
        actor,
        w: badgeW(actor),
        h: 38,
    }));

    const singleRowWidth = items.reduce((sum, item) => sum + item.w, 0) + Math.max(0, items.length - 1) * 18;
    const canShareRow = singleRowWidth <= width - marginX * 2;
    const slots = [];

    if (canShareRow) {
        let cursor = (width - singleRowWidth) / 2;
        for (const item of items) {
            const cx = Math.max(marginX + item.w / 2, Math.min(width - marginX - item.w / 2, cursor + item.w / 2));
            slots.push({
                id: item.actor.id,
                actor: item.actor,
                cx,
                cy: topY,
                w: item.w,
                h: item.h,
            });
            cursor += item.w + 18;
        }
    } else {
        items.forEach((item, idx) => {
            const cx = Math.max(marginX + item.w / 2, Math.min(width - marginX - item.w / 2, width / 2));
            const cy = Math.min(height * 0.4, topY + idx * rowStep);
            slots.push({
                id: item.actor.id,
                actor: item.actor,
                cx,
                cy,
                w: item.w,
                h: item.h,
            });
        });
    }
    return slots;
}

const FLAT_ZOOM_FLOOR_HALF_DEG = 1.2;
const FLAT_COMFORTABLE_PAIR_PX = 58;
const FLAT_MIN_ZOOM_BENEFIT_PAIR_PX = 44;

/**
 * Computes auto-fitted orthographic view framing for the 2D flat fallback map.
 */
export function computeFlatTargetView(step, surfaceCoords, width, height, hasFloating, linkedCoordPairs = null) {
    if (!step) return { lng: 96, lat: 20, half: 10 };
    if (step.key === 'all' || !surfaceCoords.length) {
        return { lng: step.cam.lng, lat: step.cam.lat, half: Math.min(62, Math.max(18, step.cam.dist * 34)) };
    }
    const baseHalf = step.cam.dist < 0.14
        ? 3.2
        : step.cam.dist < 0.28
            ? 6.2
            : step.cam.dist < 0.72
                ? 17.5
                : 30;
    const minAspectSpan = Math.min(width, height) / Math.max(width, height);
    let half = Math.max(baseHalf, baseHalf / Math.max(0.65, minAspectSpan));

    const testProj = geoOrthographic().clipAngle(90);
    const leftPad = width < 640 ? 34 : 64;
    const rightPad = width < 640 ? 34 : 64;
    const topPad = hasFloating ? (width < 640 ? 112 : 84) : 34;
    const bottomPad = 104;
    const ty = height / 2 + (hasFloating ? 16 : 0);

    const configureProj = h => {
        const scale = Math.min(width, height) / (2 * Math.sin((h * Math.PI) / 180));
        return testProj
            .translate([width / 2, ty])
            .rotate([-step.cam.lng, -step.cam.lat])
            .scale(scale);
    };

    const fitsFrame = (h, guardKeyBox = false) => {
        const proj = configureProj(h);
        const keyPad = 16;
        const keyX1 = (width < 480 ? 114 : 148) + keyPad;
        const keyY0 = height - (width < 480 ? 116 : 132) - keyPad;
        return surfaceCoords.every(c => {
            if (geoDistance(c, [step.cam.lng, step.cam.lat]) > 1.38) return false;
            const p = proj(c);
            if (!p) return false;
            if (p[0] < leftPad || p[0] > width - rightPad || p[1] < topPad || p[1] > height - bottomPad) return false;
            if (guardKeyBox && p[0] <= keyX1 && p[1] >= keyY0) return false;
            return true;
        });
    };

    for (let i = 0; i < 18; i += 1) {
        if (fitsFrame(half, false) || half >= 62) break;
        half = Math.min(62, half * 1.15);
    }

    if (Array.isArray(linkedCoordPairs) && linkedCoordPairs.length > 0 && half > FLAT_ZOOM_FLOOR_HALF_DEG) {
        const shortestPairPx = h => {
            const proj = configureProj(h);
            let minPx = Infinity;
            for (const [cA, cB] of linkedCoordPairs) {
                if (!cA || !cB) continue;
                const pA = proj(cA);
                const pB = proj(cB);
                if (!pA || !pB) continue;
                const d = Math.hypot(pB[0] - pA[0], pB[1] - pA[1]);
                if (d < minPx) minPx = d;
            }
            return minPx;
        };

        if (shortestPairPx(half) < FLAT_COMFORTABLE_PAIR_PX) {
            let cur = half;
            const maxZoomSteps = Math.max(
                24,
                Math.ceil(Math.log(half / FLAT_ZOOM_FLOOR_HALF_DEG) / Math.log(1.12)) + 2,
            );
            for (let i = 0; i < maxZoomSteps; i += 1) {
                if (cur <= FLAT_ZOOM_FLOOR_HALF_DEG || shortestPairPx(cur) >= FLAT_COMFORTABLE_PAIR_PX) break;
                const cand = Math.max(FLAT_ZOOM_FLOOR_HALF_DEG, cur / 1.12);
                if (fitsFrame(cand, true)) {
                    cur = cand;
                } else {
                    let lo = cand;
                    let hi = cur;
                    for (let b = 0; b < 6; b += 1) {
                        const mid = (lo + hi) / 2;
                        if (fitsFrame(mid, true)) {
                            hi = mid;
                            if (shortestPairPx(hi) >= FLAT_COMFORTABLE_PAIR_PX) break;
                        } else {
                            lo = mid;
                        }
                    }
                    cur = hi;
                    break;
                }
            }
            // Only commit tighter zoom when it actually opens the shortest pair enough
            // to draw an unbowed arrow; otherwise keep regional framing and let close-pair bowing handle it.
            if (shortestPairPx(cur) >= FLAT_MIN_ZOOM_BENEFIT_PAIR_PX) {
                half = cur;
            }
        }
    }

    return { lng: step.cam.lng, lat: step.cam.lat, half };
}
