#!/usr/bin/env node
/**
 * Fetches public-domain NASA Blue Marble GIBS WMS textures (pre-graded to the
 * dark command-center palette) and Natural Earth 1:50m TopoJSON country borders
 * into public/assets/actor-map/ for self-hosted, CSP-compliant serving.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as topojson from 'topojson-client';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(REPO_ROOT, 'public/assets/actor-map');
const WMS_BASE = 'https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi';
const WORLD_ATLAS_50M_URL = 'https://cdn.jsdelivr.net/npm/world-atlas@2/countries-50m.json';
const WORLD_ATLAS_10M_URL = 'https://cdn.jsdelivr.net/npm/world-atlas@2/countries-10m.json';

const TEXTURES = [
    {
        file: 'blue-marble-base.jpg',
        bbox: [-180, -90, 180, 90],
        width: 4096,
        height: 2048,
        quality: 80,
    },
    {
        file: 'myanmar-region.jpg',
        bbox: [84, -12, 132, 34],
        width: 2400,
        height: 2300,
        quality: 80,
    },
    {
        file: 'myanmar-local.jpg',
        bbox: [90, 9, 103, 29],
        width: 1950,
        height: 3000,
        quality: 78,
    },
    {
        file: 'somaliland-region.jpg',
        bbox: [20, -12, 62, 36],
        width: 2100,
        height: 2400,
        quality: 80,
    },
    {
        file: 'somaliland-local.jpg',
        bbox: [38, 0, 53, 15],
        width: 2400,
        height: 2400,
        quality: 78,
    },
    {
        file: 'indus-region.jpg',
        bbox: [56, 12, 96, 46],
        width: 1920,
        height: 1632,
        quality: 75,
    },
    {
        file: 'indus-local.jpg',
        bbox: [67, 25, 81, 38],
        width: 1610,
        height: 1495,
        quality: 74,
    },
    {
        file: 'moldova-region.jpg',
        bbox: [8, 36, 48, 62],
        width: 2400,
        height: 1560,
        quality: 78,
    },
    {
        file: 'moldova-local.jpg',
        bbox: [24, 43, 34, 51],
        width: 2400,
        height: 1920,
        quality: 76,
    },
    {
        file: 'zambia-region.jpg',
        bbox: [14, -36, 46, 6],
        width: 1920,
        height: 2520,
        quality: 78,
    },
    {
        file: 'zambia-local.jpg',
        bbox: [21, -20, 35, -7],
        width: 2240,
        height: 2080,
        quality: 76,
    },
    {
        file: 'tuvalu-region.jpg',
        bbox: [130, -45, 180, 3],
        width: 2300,
        height: 2208,
        quality: 78,
    },
    {
        file: 'tuvalu-local.jpg',
        bbox: [172, -14, 180, -3],
        width: 1800,
        height: 2475,
        quality: 78,
    },
    {
        file: 'colombia-region.jpg',
        bbox: [-92, -10, -56, 20],
        width: 2160,
        height: 1800,
        quality: 76,
    },
    {
        file: 'colombia-local.jpg',
        bbox: [-80, -4, -66, 13],
        width: 1680,
        height: 2040,
        quality: 76,
    },
    {
        file: 'kenya-region.jpg',
        bbox: [24, -14, 52, 14],
        width: 2100,
        height: 2100,
        quality: 76,
    },
    {
        file: 'kenya-local.jpg',
        bbox: [33, -6, 43, 6],
        width: 1700,
        height: 2040,
        quality: 76,
    },
    {
        file: 'sri-lanka-region.jpg',
        bbox: [64, -4, 96, 24],
        width: 2240,
        height: 1960,
        quality: 76,
    },
    {
        file: 'sri-lanka-local.jpg',
        bbox: [77, 4, 84, 11],
        width: 1960,
        height: 1960,
        quality: 76,
    },
    {
        file: 'iraq-region.jpg',
        bbox: [30, 22, 58, 42],
        width: 2240,
        height: 1600,
        quality: 76,
    },
    {
        file: 'iraq-local.jpg',
        bbox: [38, 28, 50, 38],
        width: 2160,
        height: 1800,
        quality: 76,
    },
    {
        file: 'el-salvador-region.jpg',
        bbox: [-98, 4, -62, 42],
        width: 2160,
        height: 2280,
        quality: 76,
    },
    {
        file: 'el-salvador-local.jpg',
        bbox: [-92, 11, -86, 16],
        width: 2160,
        height: 1800,
        quality: 76,
    },
    {
        file: 'argentina-region.jpg',
        bbox: [-80, -56, -46, -18],
        width: 2040,
        height: 2280,
        quality: 76,
    },
    {
        file: 'argentina-local.jpg',
        bbox: [-70, -39, -54, -22],
        width: 1920,
        height: 2040,
        quality: 76,
    },
    {
        file: 'south-africa-region.jpg',
        bbox: [8, -40, 42, -12],
        width: 2210,
        height: 1820,
        quality: 76,
    },
    {
        file: 'south-africa-local.jpg',
        bbox: [16, -36, 34, -22],
        width: 2160,
        height: 1680,
        quality: 76,
    },
    {
        file: 'ottawa-region.jpg',
        bbox: [0, 30, 46, 68],
        width: 2300,
        height: 1900,
        quality: 76,
    },
    {
        file: 'ottawa-local.jpg',
        bbox: [32, 31, 40, 37],
        width: 2880,
        height: 2160,
        quality: 76,
    },
    {
        file: 'sudan-region.jpg',
        bbox: [12, 2, 58, 34],
        width: 2300,
        height: 1600,
        quality: 76,
    },
    {
        file: 'sudan-local.jpg',
        bbox: [20, 8, 40, 23],
        width: 2200,
        height: 1650,
        quality: 76,
    },
    {
        file: 'sahel-region.jpg',
        bbox: [-22, 0, 18, 28],
        width: 2200,
        height: 1540,
        quality: 76,
    },
    {
        file: 'sahel-local.jpg',
        bbox: [-12, 6, 10, 20],
        width: 2200,
        height: 1400,
        quality: 76,
    },
    {
        file: 'red-sea-region.jpg',
        bbox: [28, 6, 60, 32],
        width: 2240,
        height: 1820,
        quality: 76,
    },
    {
        file: 'red-sea-local.jpg',
        bbox: [40, 10, 52, 19],
        width: 2160,
        height: 1620,
        quality: 76,
    },
    {
        file: 'south-china-sea-region.jpg',
        bbox: [98, 0, 138, 43],
        width: 2000,
        height: 2150,
        quality: 76,
    },
    {
        file: 'south-china-sea-local.jpg',
        bbox: [108, 6, 125, 22],
        width: 2040,
        height: 1920,
        quality: 76,
    },
    {
        file: 'drc-region.jpg',
        bbox: [8, -14, 42, 10],
        width: 2210,
        height: 1560,
        quality: 76,
    },
    {
        file: 'drc-local.jpg',
        bbox: [24, -6, 34, 4],
        width: 2000,
        height: 2000,
        quality: 76,
    },
    {
        file: 'syria-region.jpg',
        bbox: [26, 28, 48, 42],
        width: 2200,
        height: 1400,
        quality: 76,
    },
    {
        file: 'syria-local.jpg',
        bbox: [34, 32, 42, 38],
        width: 2240,
        height: 1680,
        quality: 76,
    },
    {
        file: 'guyana-region.jpg',
        bbox: [-76, -4, -48, 18],
        width: 2240,
        height: 1760,
        quality: 76,
    },
    {
        file: 'guyana-local.jpg',
        bbox: [-68, 1, -54, 12],
        width: 2240,
        height: 1760,
        quality: 76,
    },
    {
        file: 'greenland-region.jpg',
        bbox: [-85, 32, 24, 82],
        width: 2398,
        height: 1100,
        quality: 76,
    },
    {
        file: 'greenland-local.jpg',
        bbox: [-64, 58, -32, 74],
        width: 2240,
        height: 1120,
        quality: 76,
    },
    {
        file: 'libya-region.jpg',
        bbox: [6, 16, 58, 40],
        width: 2288,
        height: 1056,
        quality: 76,
    },
    {
        file: 'libya-local.jpg',
        bbox: [8, 22, 26, 36],
        width: 2160,
        height: 1680,
        quality: 76,
    },
    {
        file: 'western-sahara-region.jpg',
        bbox: [-22, 18, 12, 46],
        width: 2040,
        height: 1680,
        quality: 76,
    },
    {
        file: 'western-sahara-local.jpg',
        bbox: [-18, 22, -2, 36],
        width: 2080,
        height: 1820,
        quality: 76,
    },
    {
        file: 'haiti-region.jpg',
        bbox: [-80, 14, -64, 24],
        width: 2240,
        height: 1400,
        quality: 76,
    },
    {
        file: 'haiti-local.jpg',
        bbox: [-75.5, 17.5, -69, 20.5],
        width: 2340,
        height: 1080,
        quality: 76,
    },
    {
        file: 'kyrgyz-tajik-region.jpg',
        bbox: [60, 34, 82, 47],
        width: 1760,
        height: 1040,
        quality: 74,
    },
    {
        file: 'kyrgyz-tajik-local.jpg',
        bbox: [67, 37.5, 76, 43.5],
        width: 1728,
        height: 1152,
        quality: 74,
    },
    {
        file: 'usmca-region.jpg',
        bbox: [-126, 12, -58, 58],
        width: 2040,
        height: 1380,
        quality: 75,
    },
    {
        file: 'usmca-local.jpg',
        bbox: [-106, 16, -70, 48],
        width: 1800,
        height: 1600,
        quality: 74,
    },
    {
        file: 'mekong-region.jpg',
        bbox: [92, 4, 116, 30],
        width: 1920,
        height: 2080,
        quality: 74,
    },
    {
        file: 'mekong-local.jpg',
        bbox: [98, 8, 110, 22],
        width: 1920,
        height: 2240,
        quality: 74,
    },
    {
        file: 'amazon-region.jpg',
        bbox: [-84, -14, -40, 12],
        width: 2200,
        height: 1300,
        quality: 75,
    },
    {
        file: 'amazon-local.jpg',
        bbox: [-81, -8, -45, 8],
        width: 2160,
        height: 960,
        quality: 75,
    },
    {
        file: 'rio-bravo-region.jpg',
        bbox: [-118, 14, -88, 38],
        width: 2100,
        height: 1680,
        quality: 75,
    },
    {
        file: 'rio-bravo-local.jpg',
        bbox: [-109, 23, -95, 34],
        width: 2100,
        height: 1650,
        quality: 74,
    },
    {
        file: 'indonesia-nickel-region.jpg',
        bbox: [98, -14, 138, 8],
        width: 2200,
        height: 1210,
        quality: 75,
    },
    {
        file: 'indonesia-nickel-local.jpg',
        bbox: [104, -9, 134, 4],
        width: 2250,
        height: 975,
        quality: 74,
    },
    {
        file: 'mongolia-region.jpg',
        bbox: [92, 36, 122, 56],
        width: 2100,
        height: 1400,
        quality: 74,
    },
    {
        file: 'mongolia-local.jpg',
        bbox: [99, 39, 113, 51],
        width: 1960,
        height: 1680,
        quality: 74,
    },
    {
        file: 'eu-ai-region.jpg',
        bbox: [-14, 40, 22, 60],
        width: 2160,
        height: 1200,
        quality: 75,
    },
    {
        file: 'eu-ai-local.jpg',
        bbox: [-9, 45, 15, 56],
        width: 2160,
        height: 990,
        quality: 74,
    },
    {
        file: 'australia-meta-region.jpg',
        bbox: [130, -46, 160, -24],
        width: 1950,
        height: 1430,
        quality: 75,
    },
    {
        file: 'australia-meta-local.jpg',
        bbox: [142, -41, 154, -31],
        width: 1920,
        height: 1600,
        quality: 74,
    },
    {
        file: 'bangladesh-region.jpg',
        bbox: [82, 16, 98, 30],
        width: 1920,
        height: 1680,
        quality: 75,
    },
    {
        file: 'bangladesh-local.jpg',
        bbox: [87, 20, 94, 27],
        width: 1820,
        height: 1820,
        quality: 74,
    },
    {
        file: 'pacific-seabed-region.jpg',
        bbox: [-178, -28, -108, 24],
        width: 2100,
        height: 1560,
        quality: 75,
    },
    {
        file: 'pacific-seabed-local.jpg',
        bbox: [130, -14, 180, 14],
        width: 2000,
        height: 1120,
        quality: 75,
    },
    {
        file: 'who-pabs-region.jpg',
        bbox: [-12, -40, 116, 22],
        width: 2048,
        height: 992,
        quality: 74,
    },
    {
        file: 'who-pabs-local.jpg',
        bbox: [-6, -38, 48, 16],
        width: 1800,
        height: 1800,
        quality: 74,
    },
    {
        file: 'high-seas-region.jpg',
        bbox: [108, -42, 180, 32],
        width: 1920,
        height: 1974,
        quality: 74,
    },
    {
        file: 'high-seas-local.jpg',
        bbox: [114, -38, 180, 28],
        width: 1848,
        height: 1848,
        quality: 74,
    },
    {
        file: 'vanuatu-region.jpg',
        bbox: [152, -28, 180, 14],
        width: 1400,
        height: 2100,
        quality: 75,
    },
    {
        file: 'vanuatu-local.jpg',
        bbox: [162, -22, 180, 10],
        width: 1260,
        height: 2240,
        quality: 75,
    },
    {
        file: 'ilo-seafarers-region.jpg',
        bbox: [-22, 22, 42, 54],
        width: 2240,
        height: 1120,
        quality: 74,
    },
    {
        file: 'ilo-seafarers-local.jpg',
        bbox: [-20, 25, 38, 50],
        width: 2088,
        height: 900,
        quality: 74,
    },
    {
        file: 'eu-fimi-region.jpg',
        bbox: [-12, 36, 46, 64],
        width: 2320,
        height: 1120,
        quality: 74,
    },
    {
        file: 'eu-fimi-local.jpg',
        bbox: [-2, 42, 40, 58],
        width: 2520,
        height: 960,
        quality: 74,
    },
    {
        file: 'subsea-cables-region.jpg',
        bbox: [88, -42, 162, 34],
        width: 2220,
        height: 2280,
        quality: 74,
    },
    {
        file: 'subsea-cables-local.jpg',
        bbox: [96, -38, 156, 30],
        width: 1920,
        height: 2176,
        quality: 74,
    },
    {
        file: 'eu-medicines-region.jpg',
        bbox: [-14, 36, 30, 62],
        width: 2200,
        height: 1300,
        quality: 74,
    },
    {
        file: 'eu-medicines-local.jpg',
        bbox: [-10, 42, 22, 58],
        width: 2240,
        height: 1120,
        quality: 74,
    },
    {
        file: 'pacific-banking-region.jpg',
        bbox: [136, -42, 180, 16],
        width: 1760,
        height: 2320,
        quality: 75,
    },
    {
        file: 'pacific-banking-local.jpg',
        bbox: [154, -24, 180, 12],
        width: 1560,
        height: 2160,
        quality: 75,
    },
];

// Matches the mockup's Canvas 2D compositing pass byte-for-byte:
// 1. drawImage(img)
// 2. globalCompositeOperation = 'overlay', globalAlpha = 0.6, drawImage(img)
// 3. globalCompositeOperation = 'multiply', fillStyle = '#a5c2cf', fillRect()
const PYTHON_GRADE_SCRIPT = `
import sys
from PIL import Image

raw_path, out_path, quality = sys.argv[1], sys.argv[2], int(sys.argv[3])
tint = (165 / 255.0, 194 / 255.0, 207 / 255.0)
luts = []
for ch in range(3):
    t_ch = tint[ch]
    lut = []
    for i in range(256):
        c = i / 255.0
        ov = 2.0 * c * c if c < 0.5 else 1.0 - 2.0 * (1.0 - c) * (1.0 - c)
        step1 = 0.4 * c + 0.6 * ov
        step2 = min(255, max(0, round(step1 * t_ch * 255.0)))
        lut.append(step2)
    luts.extend(lut)

with Image.open(raw_path) as im:
    rgb = im.convert('RGB')
    graded = rgb.point(luts)
    graded.save(out_path, format='JPEG', quality=quality, optimize=True, progressive=True)
    webp_out = out_path[:-4] + '.webp' if out_path.endswith('.jpg') else out_path + '.webp'
    graded.save(webp_out, format='WEBP', quality=max(70, quality - 6), method=6)
`;

async function downloadBuffer(url) {
    const res = await fetch(url);
    if (!res.ok) {
        throw new Error(`HTTP ${res.status} fetching ${url}`);
    }
    const contentType = res.headers.get('content-type') || '';
    const buf = Buffer.from(await res.arrayBuffer());
    return { buf, contentType };
}

function buildWmsUrl({ bbox, width, height }) {
    const params = new URLSearchParams({
        SERVICE: 'WMS',
        REQUEST: 'GetMap',
        LAYERS: 'BlueMarble_ShadedRelief_Bathymetry',
        VERSION: '1.1.1',
        STYLES: '',
        FORMAT: 'image/jpeg',
        SRS: 'EPSG:4326',
        BBOX: bbox.join(','),
        WIDTH: String(width),
        HEIGHT: String(height),
    });
    return `${WMS_BASE}?${params.toString()}`;
}

function quantizeRingToArc(ring, [sx, sy], [tx, ty]) {
    const arc = [];
    let prevX = 0;
    let prevY = 0;
    for (const [lng, lat] of ring) {
        const qx = Math.round((lng - tx) / sx);
        const qy = Math.round((lat - ty) / sy);
        if (arc.length === 0) {
            arc.push([qx, qy]);
            prevX = qx;
            prevY = qy;
        } else if (qx !== prevX || qy !== prevY) {
            arc.push([qx - prevX, qy - prevY]);
            prevX = qx;
            prevY = qy;
        }
    }
    return arc.length >= 2 ? arc : null;
}

async function appendMicrostatesFrom10m(topo) {
    const existingNames = new Set(topo.objects.countries.geometries.map(g => g.properties?.name).filter(Boolean));
    if (existingNames.has('Tuvalu')) return;
    if (!topo.transform?.scale || !topo.transform?.translate) return;

    console.log('Appending Tuvalu (10m) polygon into countries-50m.json...');
    const { buf: buf10 } = await downloadBuffer(WORLD_ATLAS_10M_URL);
    const topo10 = JSON.parse(buf10.toString('utf8'));
    const tuvaluGeom = topo10.objects?.countries?.geometries?.find(
        g => String(g.id) === '798' || g.properties?.name === 'Tuvalu',
    );
    if (!tuvaluGeom) throw new Error('Tuvalu (798) missing from countries-10m.json');
    const feat = topojson.feature(topo10, tuvaluGeom);
    const polys = feat.geometry.type === 'Polygon' ? [feat.geometry.coordinates] : feat.geometry.coordinates;
    const polyArcs = [];
    for (const poly of polys) {
        const rings = [];
        for (const ring of poly) {
            const arc = quantizeRingToArc(ring, topo.transform.scale, topo.transform.translate);
            if (arc) {
                const idx = topo.arcs.length;
                topo.arcs.push(arc);
                rings.push([idx]);
            }
        }
        if (rings.length > 0) polyArcs.push(rings);
    }
    topo.objects.countries.geometries.push({
        type: 'MultiPolygon',
        arcs: polyArcs,
        id: '798',
        properties: { name: 'Tuvalu' },
    });
}

async function main() {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const onlyArg = process.argv.find(a => a.startsWith('--only='));
    const onlyPrefixes = onlyArg
        ? onlyArg.slice('--only='.length).split(',').map(s => s.trim()).filter(Boolean)
        : null;

    for (const spec of TEXTURES) {
        if (onlyPrefixes && !onlyPrefixes.some(prefix => spec.file.startsWith(prefix))) {
            continue;
        }
        if (Math.max(spec.width, spec.height) > 4096) {
            throw new RangeError(`${spec.file} exceeds 4096px max dimension`);
        }
        const url = buildWmsUrl(spec);
        console.log(`Fetching ${spec.file} (${spec.width}x${spec.height})...`);
        const { buf, contentType } = await downloadBuffer(url);
        if (!contentType.includes('image/jpeg') || buf.length < 5000) {
            throw new Error(`Unexpected response for ${spec.file}: ${contentType}, ${buf.length} bytes`);
        }
        const tmpRaw = path.join(OUT_DIR, `.raw-${spec.file}`);
        const outPath = path.join(OUT_DIR, spec.file);
        fs.writeFileSync(tmpRaw, buf);
        try {
            execFileSync('python3', ['-c', PYTHON_GRADE_SCRIPT, tmpRaw, outPath, String(spec.quality)], { stdio: 'inherit' });
        } finally {
            if (fs.existsSync(tmpRaw)) fs.unlinkSync(tmpRaw);
        }
        const jpgKb = Math.round(fs.statSync(outPath).size / 1024);
        const webpPath = outPath.replace(/\.jpg$/, '.webp');
        const webpKb = fs.existsSync(webpPath) ? Math.round(fs.statSync(webpPath).size / 1024) : 0;
        console.log(`  Saved ${spec.file}: ${jpgKb} KB (.webp: ${webpKb} KB)`);
    }

    const topoPath = path.join(OUT_DIR, 'countries-50m.json');
    const topo = onlyPrefixes && fs.existsSync(topoPath)
        ? JSON.parse(fs.readFileSync(topoPath, 'utf8'))
        : await (async () => {
            console.log('Fetching countries-50m.json...');
            const { buf: topoBuf } = await downloadBuffer(WORLD_ATLAS_50M_URL);
            return JSON.parse(topoBuf.toString('utf8'));
        })();
    if (!topo?.objects?.countries?.geometries?.length) {
        throw new Error('Invalid countries-50m.json structure');
    }
    await appendMicrostatesFrom10m(topo);
    fs.writeFileSync(topoPath, `${JSON.stringify(topo)}\n`);
    console.log(`  Saved countries-50m.json: ${topo.objects.countries.geometries.length} countries (${Math.round(fs.statSync(topoPath).size / 1024)} KB)`);
}

main().catch(err => {
    console.error(err);
    process.exit(1);
});
