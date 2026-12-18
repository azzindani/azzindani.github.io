#!/usr/bin/env node
/**
 * make-face.js — the stage 5 face, built from a real 3D face mesh.
 *
 * Three versions traced a 225px stock preview and all three were rejected:
 * at that size the eyes, nostril and lips are lines two or three pixels apart
 * over the see-through back of the mask, and no trace, fit or cleanup recovers
 * a face from them. A face mask is a 3D object, so this starts from one.
 *
 * The source is MediaPipe's canonical face model (tools/data, Apache-2.0, see
 * tools/data/MEDIAPIPE-LICENSE): 468 vertices, 898 triangles, a face mask
 * with the eye and lip loops a face mesh is built around. Three steps:
 *
 *   1. Open the eyes and the mouth. The model closes them with triangles
 *      spanning the lid and lip contours; dropping those leaves the openings
 *      the rings are drawn round.
 *   2. Pair triangles into quads. The mesh is triangulated, and triangles read
 *      as a low-poly model rather than as the flowing rows and columns of a
 *      face mesh. Every interior edge is scored by the quad its two triangles
 *      would make — corner angles off 90 degrees plus the fold between them,
 *      in 3D — and removed greedily, best first, each triangle used once.
 *   3. Turn it three-quarter on, project orthographically (the canvas applies
 *      its own perspective), and give every edge a depth digit, 0 back .. 9
 *      front: real depth from the rotated z, and 0 for an edge facing away or
 *      hidden behind the nose.
 *
 * Output is the 0..100 box the other graphs use, y DOWN, facing the viewer's
 * left; GRAPH_FIGURES mirrors it toward the copy.
 *
 * Usage:  node tools/make-face.js [--svg out.svg]
 */

'use strict';

const fs = require('fs');
const path = require('path');

const OBJ = path.join(__dirname, 'data', 'mediapipe-canonical-face.obj');

// The view. Yaw turns the nose toward the viewer's left; a little pitch looks
// down onto the brow so the eye sockets read as recessed.
const YAW = -35;
const PITCH = 8;

// A merge is accepted below this score (degrees: worst corner off square,
// plus half the fold across the shared edge). Above it the pair stays two
// triangles — a forced quad across a crease reads worse than a triangle.
const QUAD_MAX = 45;

// MediaPipe landmark loops. Triangles with all three corners on one of these
// fill an opening, and go.
const OPENINGS = [
    // right eye, lid contour
    [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246],
    // left eye, lid contour
    [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466],
    // inner lips
    [78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308, 415, 310, 311, 312, 13, 82, 81, 80, 191],
];

function readObj(file) {
    const V = [], F = [];
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        const p = line.trim().split(/\s+/);
        if (p[0] === 'v') V.push(p.slice(1, 4).map(Number));
        else if (p[0] === 'f') F.push(p.slice(1).map(t => parseInt(t, 10) - 1));
    }
    return { V, F };
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => Math.hypot(a[0], a[1], a[2]);
const angle = (a, b) => Math.acos(Math.max(-1, Math.min(1, dot(a, b) / (norm(a) * norm(b))))) * 180 / Math.PI;
const ekey = (a, b) => a < b ? `${a} ${b}` : `${b} ${a}`;

function face() {
    const { V, F: all } = readObj(OBJ);

    // 1. Open the eyes and the mouth.
    const loopOf = new Map();
    OPENINGS.forEach((loop, k) => loop.forEach(v => loopOf.set(v, k)));
    const F = all.filter(t => !(loopOf.has(t[0]) &&
        loopOf.get(t[0]) === loopOf.get(t[1]) && loopOf.get(t[0]) === loopOf.get(t[2])));

    // Every edge, with the faces either side of it.
    const faces = new Map();
    F.forEach((t, fi) => {
        for (let k = 0; k < 3; k++) {
            const key = ekey(t[k], t[(k + 1) % 3]);
            if (!faces.has(key)) faces.set(key, []);
            faces.get(key).push(fi);
        }
    });

    // 2. Pair triangles into quads, best candidate first.
    const cand = [];
    for (const [key, fs2] of faces) {
        if (fs2.length !== 2) continue;
        const [a, b] = key.split(' ').map(Number);
        const t1 = F[fs2[0]], t2 = F[fs2[1]];
        const o1 = t1.find(v => v !== a && v !== b), o2 = t2.find(v => v !== a && v !== b);
        const q = [o1, a, o2, b].map(i => V[i]);
        let worst = 0;
        for (let i = 0; i < 4; i++) {
            const c = q[i], p = q[(i + 3) % 4], n = q[(i + 1) % 4];
            worst = Math.max(worst, Math.abs(angle(sub(p, c), sub(n, c)) - 90));
        }
        const n1 = cross(sub(V[t1[1]], V[t1[0]]), sub(V[t1[2]], V[t1[0]]));
        const n2 = cross(sub(V[t2[1]], V[t2[0]]), sub(V[t2[2]], V[t2[0]]));
        cand.push({ key, fs: fs2, score: worst + 0.5 * angle(n1, n2) });
    }
    // Stable order on ties, so a run is byte-identical to the last.
    cand.sort((x, y) => x.score - y.score || (x.key < y.key ? -1 : 1));
    const used = new Set(), merged = new Set();
    for (const c of cand) {
        if (c.score > QUAD_MAX) break;
        if (used.has(c.fs[0]) || used.has(c.fs[1])) continue;
        used.add(c.fs[0]); used.add(c.fs[1]);
        merged.add(c.key);
    }

    // 3. Three-quarter view, orthographic.
    const ya = YAW * Math.PI / 180, pa = PITCH * Math.PI / 180;
    const P = V.map(([x, y, z]) => {
        const rx = x * Math.cos(ya) + z * Math.sin(ya);
        const rz = -x * Math.sin(ya) + z * Math.cos(ya);
        const ry = y * Math.cos(pa) - rz * Math.sin(pa);
        const rz2 = y * Math.sin(pa) + rz * Math.cos(pa);
        return [rx, -ry, rz2];                       // y down, z toward the viewer
    });

    // A face looks at the viewer when its normal has positive z. y was
    // flipped, which flips the winding, so the sign is taken in the
    // un-flipped frame.
    const facing = F.map(t => {
        const [a, b, c] = t.map(i => [P[i][0], -P[i][1], P[i][2]]);
        return cross(sub(b, a), sub(c, a))[2] > 0;
    });

    // Hidden behind something nearer (the nose, from this side)?
    const front = F.map((t, i) => i).filter(i => facing[i]);
    const zScale = Math.max(...P.map(p => p[2])) - Math.min(...P.map(p => p[2]));
    const EPS = zScale * 0.01;
    function covered(x, y, z, skip) {
        for (const fi of front) {
            const t = F[fi];
            if (t.includes(skip[0]) || t.includes(skip[1])) continue;
            const [A, B, C] = t.map(i => P[i]);
            const d = (B[1] - C[1]) * (A[0] - C[0]) + (C[0] - B[0]) * (A[1] - C[1]);
            if (Math.abs(d) < 1e-12) continue;
            const l1 = ((B[1] - C[1]) * (x - C[0]) + (C[0] - B[0]) * (y - C[1])) / d;
            const l2 = ((C[1] - A[1]) * (x - C[0]) + (A[0] - C[0]) * (y - C[1])) / d;
            const l3 = 1 - l1 - l2;
            if (l1 < 0 || l2 < 0 || l3 < 0) continue;
            if (l1 * A[2] + l2 * B[2] + l3 * C[2] > z + EPS) return true;
        }
        return false;
    }

    const edges = [], depth = [];
    let back = 0;
    const visZ = P.map(p => p[2]);
    const z0 = Math.min(...visZ), z1 = Math.max(...visZ);
    for (const [key, fs2] of [...faces].sort((x, y) => (x[0] < y[0] ? -1 : 1))) {
        if (merged.has(key)) continue;
        const [a, b] = key.split(' ').map(Number);
        let hidden = !fs2.some(fi => facing[fi]);
        if (!hidden) {
            let n = 0;
            for (const t of [0.25, 0.5, 0.75]) {
                const x = P[a][0] + (P[b][0] - P[a][0]) * t;
                const y = P[a][1] + (P[b][1] - P[a][1]) * t;
                const z = P[a][2] + (P[b][2] - P[a][2]) * t;
                if (covered(x, y, z, [a, b])) n++;
            }
            hidden = n >= 2;
        }
        edges.push([a, b]);
        if (hidden) { depth.push(0); back++; continue; }
        const zn = ((P[a][2] + P[b][2]) / 2 - z0) / (z1 - z0);
        depth.push(1 + Math.round(8 * Math.max(0, Math.min(1, zn))));
    }

    // Fit the 0..100 box.
    const xs = P.map(p => p[0]), ys = P.map(p => p[1]);
    const x0 = Math.min(...xs), y0 = Math.min(...ys);
    const k = 100 / Math.max(Math.max(...xs) - x0, Math.max(...ys) - y0);
    const nodes = P.map(([x, y]) => [+((x - x0) * k).toFixed(1), +((y - y0) * k).toFixed(1)]);
    return { nodes, edges, depth, back, merged: merged.size, tris: F.length };
}

const fmt  = (n) => n.map(([x, y]) => `${x} ${y}`).join(' ');
const fmtE = (e) => e.map(([a, b]) => `${a} ${b}`).join(' ');

// Preview with the depth weights the canvas uses: width and alpha both fall
// toward the back. A check on the geometry only — validate the rendered page.
function preview(r, file) {
    const order = r.edges.map((e, i) => i).sort((i, j) => r.depth[i] - r.depth[j]);
    const line = order.map(i => {
        const [a, b] = r.edges[i], u = r.depth[i] / 9;
        return `<line x1="${r.nodes[a][0]}" y1="${r.nodes[a][1]}" x2="${r.nodes[b][0]}" ` +
            `y2="${r.nodes[b][1]}" stroke-width="${(0.08 + 0.22 * u).toFixed(3)}" ` +
            `stroke-opacity="${(0.25 + 0.75 * u).toFixed(2)}"/>`;
    }).join('');
    fs.writeFileSync(file,
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-4 -4 108 108" width="900" height="900">` +
        `<rect x="-4" y="-4" width="108" height="108" fill="#fff"/>` +
        `<g stroke="#222" fill="none" stroke-linecap="round">${line}</g></svg>`);
}

module.exports = { face, fmt, fmtE };

if (require.main === module) {
    const args = process.argv.slice(2);
    const r = face();
    const i = args.indexOf('--svg');
    if (i >= 0) preview(r, args[i + 1]);
    console.error(`${r.nodes.length} nodes / ${r.edges.length} edges, ` +
        `${r.merged} quads from ${r.tris} triangles, ${r.back} edges at the back`);
    console.log(`XY: '${fmt(r.nodes)}'`);
    console.log(`E:  '${fmtE(r.edges)}'`);
    console.log(`D:  '${r.depth.join('')}'`);
}
