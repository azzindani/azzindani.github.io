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
 * with the eye and lip loops a face mesh is built around. Four steps:
 *
 *   1. Open the eyes and the mouth. The model closes them with triangles
 *      spanning the lid and lip contours; dropping those leaves the openings
 *      the rings are drawn round.
 *   2. Pair triangles into quads. The mesh is triangulated, and triangles read
 *      as a low-poly model rather than as the flowing rows and columns of a
 *      face mesh. Every interior edge is scored by the quad its two triangles
 *      would make — corner angles off 90 degrees plus the fold between them,
 *      in 3D — and removed greedily, best first, each triangle used once.
 *   3. Give it a mask's outline. The model stops flat at the hairline and runs
 *      straight down beside the ears, which turned three-quarter on is a
 *      corner at the temple and a ruled line down the side. Rows are grown
 *      past the edge onto a head ellipsoid (a domed forehead, temples that
 *      wrap), then everything is trimmed to one smooth rim drawn in the VIEW.
 *   4. Turn it three-quarter on, project orthographically (the canvas applies
 *      its own perspective), and give every edge a depth digit, 0 back .. 9
 *      front: real depth from the rotated z, and 0 for an edge facing away or
 *      hidden behind the nose.
 *
 *   5. Say how it moves: five shapes a face can make (EXPRESSIONS), each as how
 *      far it carries every vertex. The canvas adds them up to talk and blink.
 *
 * Output is the 0..100 box the other graphs use, y DOWN, facing the viewer's
 * left; GRAPH_FIGURES mirrors it toward the copy.
 *
 * Usage:  node tools/make-face.js [--svg out.svg]
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { vertexNormals, writeMesh } = require('./make-brain.js');

const OBJ = path.join(__dirname, 'data', 'mediapipe-canonical-face.obj');

// The view. Yaw turns the nose toward the viewer's left: at 45 the nose tip
// lines up with the brow and the PROFILE is the far edge, as on the reference;
// at 35 the far cheek bulged out past the nose, and at 52 the far eye is gone
// behind the bridge. A little pitch looks down onto the brow so the eye
// sockets read as recessed.
const YAW = -45;
const PITCH = 8;

// A merge is accepted below this score (degrees: worst corner off square,
// plus half the fold across the shared edge). Above it the pair stays two
// triangles — a forced quad across a crease reads worse than a triangle.
const QUAD_MAX = 45;

// The model stops at the hairline with a FLAT top and runs straight down
// beside the ears, so turned three-quarter on its outline had a corner at the
// temple and a ruled line down the far side — nothing like a mask. Each
// column of the mesh is carried on past the edge by its own last step and
// put back on the HEAD ellipsoid, so the forehead domes back over the crown
// and the temples wrap round. (Continuing each column's curvature instead
// compounds it: at the temple the rows curled out into a loose flap.)
// HEAD is fitted by hand to the model's own forehead edge, which it meets
// within ~5% everywhere from the brow centre to the ear (model units).
const HEAD = { c: [0, 1, -3], r: [8, 11, 10] };
const onHead = (p) => {
    const d = sub(p, HEAD.c);
    const s = 1 / Math.hypot(d[0] / HEAD.r[0], d[1] / HEAD.r[1], d[2] / HEAD.r[2]);
    return add(HEAD.c, mul(d, s));
};
// How many rows each edge vertex grows, by its height on the face (model
// units, y up: forehead edge ~8, ears ~0, chin -9.4). The jaw grows none.
const EXTEND_ROWS = (y) => y > 6 ? 4 : y > 3 ? 3 : y > -1.5 ? 2 : y > -4 ? 1 : 0;

// The rim: every wire outside it is cut away and the cut points are joined
// into one edge. It is defined in the VIEW, because the outline is what is
// seen — a rim cut in the model's own front view stops being smooth once the
// mask turns, and came out with a notch at the near temple. Four quarter
// superellipses (view units, y down) round the far side of the temple, the
// crown and the chin, and meet with matching tangents; the profile side
// reaches well past the nose, so the nose, lips and chin keep their own
// silhouette. `back` (model z) drops what wraps round behind the ears.
const RIM = { cx: 0.8, cy: 0.5, right: 6.8, left: 30, up: 12.5, down: 9.6, pUp: 2, pDown: 1.6, back: -4 };
// Each new row's outline is smoothed along itself, or the extrapolated
// columns' small disagreements come out as a wobbly rim.
const EXTEND_SMOOTH = 6;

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

// What the face can do, each at its fullest, in model units: how far a vertex at
// p is carried. The jaw swings about a hinge by the ears and takes the lower lip
// with it, not the upper; the line between the two runs from the corners of the
// mouth up to that hinge, and widens on the way or the cheek tears along it.
const MOUTH = { x: 2.15, y: -4.28, hinge: [7.6, 0.4, -2.4], open: 15 * Math.PI / 180 };
const smooth = (u) => { u = Math.max(0, Math.min(1, u)); return u * u * (3 - 2 * u); };
function jawShare([x, y]) {
    const ax = Math.abs(x), side = ax - MOUTH.x;
    if (side <= 0) {
        // Between the lips it is one or the other, meeting halfway at the corners:
        // the further in, the less of the way across the line it takes.
        const c = Math.sqrt(-side / MOUTH.x), d = Math.abs(y - MOUTH.y);
        const above = smooth(0.5 - d / 0.6) * (1 - c * smooth(d / 0.3));
        return y > MOUTH.y ? above : 1 - above;
    }
    const line = MOUTH.y + (MOUTH.hinge[1] - MOUTH.y) * Math.min(1, side / (MOUTH.hinge[0] - MOUTH.x));
    const band = Math.min(3.6, 0.6 + side * 1.1);
    return smooth((line - y) / band + 0.5);
}
// Rows of the upper lid from the rim up, each with the share of the blink it
// takes, and the lower rim it comes down to; the right eye's, then the left's.
const LIDS = [
    { to: [7, 163, 144, 145, 153, 154, 155], rows: [[0.94, [246, 161, 160, 159, 158, 157, 173]],
        [0.5, [247, 30, 29, 27, 28, 56, 190]], [0.12, [113, 225, 224, 223, 222, 221, 189]]] },
    { to: [249, 390, 373, 374, 380, 381, 382], rows: [[0.94, [466, 388, 387, 386, 385, 384, 398]],
        [0.5, [467, 260, 259, 257, 258, 286, 414]], [0.12, [342, 445, 444, 443, 442, 441, 413]]] },
];
const EXPRESSIONS = {
    jaw: (p) => {
        const w = jawShare(p), [, hy, hz] = MOUTH.hinge, a = MOUTH.open;
        const y = p[1] - hy, z = p[2] - hz;
        return [0, w * (y * Math.cos(a) - z * Math.sin(a) - y), w * (y * Math.sin(a) + z * Math.cos(a) - z)];
    },
    // Corners out and a little back, as for "ee".
    wide: ([x, y]) => {
        const g = Math.exp(-(((Math.abs(x) - 2.3) / 1.5) ** 2) - ((y - MOUTH.y) / 1.7) ** 2);
        return [Math.sign(x) * 0.75 * g, 0.22 * g, -0.28 * g];
    },
    // Corners in and lips out, as for "oo".
    round: ([x, y]) => {
        const g = Math.exp(-((x / 2.9) ** 4) - ((y - MOUTH.y) / 1.9) ** 2);
        return [-0.38 * x * g, 0, 0.75 * g];
    },
    blink: (p, v, V) => {
        for (const { to, rows } of LIDS) for (const [share, row] of rows) {
            const i = row.indexOf(v);
            if (i < 0) continue;
            const a = V[rows[0][1][i]], b = V[to[i]];
            return [(b[0] - a[0]) * share, (b[1] - a[1]) * share, (b[2] - a[2]) * share + 0.12 * share];
        }
        return [0, 0, 0];
    },
    brow: ([x, y, z]) => {
        const g = z > 0 ? Math.exp(-(((Math.abs(x) - 3.6) / 2.6) ** 2) - ((y - 5) / 1.1) ** 2) : 0;
        return [0, 0.6 * g, 0.05 * g];
    },
};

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

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];

// Grow rows outward from the mesh's outer edge (see EXTEND_ROWS). New faces
// are added to F as triangle pairs with their diagonal already in `merged`,
// so they come out as quads like the rest.
function extend(V, F, faces, merged) {
    // The outer edge, as one ordered loop.
    const bnext = new Map();
    for (const [key, fs2] of faces) {
        if (fs2.length !== 1) continue;
        const [a, b] = key.split(' ').map(Number);
        // Walk the loop the way the triangle beside it does NOT: the new
        // faces on the other side then wind the same way as the old ones.
        const t = F[fs2[0]], i = t.indexOf(a);
        if (t[(i + 1) % 3] === b) bnext.set(b, a); else bnext.set(a, b);
    }
    const start = 10;                              // forehead centre: the outer loop, not an eye's
    const loop = [start];
    for (let v = bnext.get(start); v !== start; v = bnext.get(v)) loop.push(v);

    // Quad-mesh neighbours (diagonals excluded), to find each column.
    const nb = new Map();
    for (const key of faces.keys()) {
        if (merged.has(key)) continue;
        const [a, b] = key.split(' ').map(Number);
        if (!nb.has(a)) nb.set(a, []); if (!nb.has(b)) nb.set(b, []);
        nb.get(a).push(b); nb.get(b).push(a);
    }
    const onEdge = new Set(loop);
    const n = loop.length;
    // The column into the mesh at each edge vertex: the inner neighbour most
    // square to the edge, then the next step on along the same line.
    const cols = loop.map((b, i) => {
        const tan = sub(V[loop[(i + 1) % n]], V[loop[(i + n - 1) % n]]);
        const inner = nb.get(b).filter(v => !onEdge.has(v));
        const pick = (from, cands, dir) => cands.reduce((best, v) => {
            const d = sub(V[v], V[from]);
            const s = dir ? dot(d, dir) / norm(d) : -Math.abs(dot(d, tan)) / norm(d);
            return !best || s > best.s ? { v, s } : best;
        }, null).v;
        const c1 = pick(b, inner, null);
        const c2 = pick(c1, nb.get(c1).filter(v => v !== b), sub(V[c1], V[b]));
        return [V[c2], V[c1], V[b]];
    });

    const rows = loop.map(v => EXTEND_ROWS(V[v][1]));
    let prev = loop.slice();                       // vertex ids of the row inside
    for (let k = 1; k <= Math.max(...rows); k++) {
        // Extrapolate every column that grows this row.
        const pts = loop.map((v, i) => {
            if (rows[i] < k) return null;
            const [p1, p2] = cols[i].slice(-2);
            return onHead(add(p2, sub(p2, p1)));
        });
        // Smooth along the row, ends held.
        for (let it = 0; it < EXTEND_SMOOTH; it++) {
            const q = pts.map(p => p && p.slice());
            for (let i = 0; i < n; i++) {
                const a = pts[(i + n - 1) % n], b = pts[(i + 1) % n];
                if (pts[i] && a && b) q[i] = onHead(add(mul(pts[i], 0.5), mul(add(a, b), 0.25)));
            }
            q.forEach((p, i) => { pts[i] = p; });
        }
        const ids = pts.map((p, i) => {
            if (!p) return null;
            cols[i].push(p);
            V.push(p);
            return V.length - 1;
        });
        // Faces between the row inside and this one.
        for (let i = 0; i < n; i++) {
            const j = (i + 1) % n;
            const a = prev[i], b = prev[j], a2 = ids[i], b2 = ids[j];
            // The loop runs against the faces inside it, so a new face takes
            // a -> b to wind the same way they do.
            if (a2 !== null && b2 !== null) {
                F.push([a, b, b2], [a, b2, a2]);
                merged.add(ekey(a, b2));
            } else if (a2 !== null && rows[j] >= k - 1) {
                F.push([a, b, a2]);
            } else if (b2 !== null && rows[i] >= k - 1) {
                F.push([a, b, b2]);
            }
        }
        prev = prev.map((v, i) => ids[i] !== null ? ids[i] : v);
    }
}

// Three-quarter view, orthographic: [x right, y down, z toward the viewer].
function view([x, y, z]) {
    const ya = YAW * Math.PI / 180, pa = PITCH * Math.PI / 180;
    const rx = x * Math.cos(ya) + z * Math.sin(ya);
    const rz = -x * Math.sin(ya) + z * Math.cos(ya);
    const ry = y * Math.cos(pa) - rz * Math.sin(pa);
    return [rx, -ry, y * Math.sin(pa) + rz * Math.cos(pa)];
}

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

    // 2b. The outline: grow the forehead and temples, then trim to the rim.
    extend(V, F, faces, merged);
    const tfaces = new Map();
    F.forEach((t, fi) => {
        for (let k = 0; k < 3; k++) {
            const key = ekey(t[k], t[(k + 1) % 3]);
            if (!tfaces.has(key)) tfaces.set(key, []);
            tfaces.get(key).push(fi);
        }
    });
    // Faces as drawn: a merged pair is one quad, the rest stay triangles.
    const polys = [], paired = new Set();
    for (const key of merged) {
        const fs2 = tfaces.get(key);
        if (!fs2 || fs2.length !== 2) continue;
        const [a, b] = key.split(' ').map(Number);
        const o1 = F[fs2[0]].find(v => v !== a && v !== b);
        const o2 = F[fs2[1]].find(v => v !== a && v !== b);
        polys.push({ v: [o1, a, o2, b], t: fs2 });
        paired.add(fs2[0]); paired.add(fs2[1]);
    }
    F.forEach((t, fi) => { if (!paired.has(fi)) polys.push({ v: t, t: [fi] }); });

    // Trim. A wire crossing the rim ends on it, and each face the rim crosses
    // contributes one piece of the rim between its two cut points — so the
    // rim is a wire of the mesh, and every line reaching it stops there.
    const rimF = (q) => {
        const [x, y] = view(q), dx = x - RIM.cx, dy = y - RIM.cy;
        const pw = dy < 0 ? RIM.pUp : RIM.pDown;
        const e = Math.abs(dx / (dx > 0 ? RIM.right : RIM.left)) ** pw +
            Math.abs(dy / (dy < 0 ? RIM.up : RIM.down)) ** pw - 1;
        return Math.max(e, (RIM.back - q[2]) / 4);
    };
    const inside = V.map(p => rimF(p) < 0);
    const cuts = new Map();
    function cutAt(a, b) {
        const key = ekey(a, b);
        if (cuts.has(key)) return cuts.get(key);
        const [i, o] = inside[a] ? [a, b] : [b, a];
        let lo = 0, hi = 1;
        for (let it = 0; it < 40; it++) {
            const m = (lo + hi) / 2;
            if (rimF(add(V[i], mul(sub(V[o], V[i]), m))) < 0) lo = m; else hi = m;
        }
        V.push(add(V[i], mul(sub(V[o], V[i]), lo)));
        cuts.set(key, V.length - 1);
        return V.length - 1;
    }
    const wires = [];
    for (const [key, fs2] of [...tfaces].sort((x, y) => (x[0] < y[0] ? -1 : 1))) {
        if (merged.has(key)) continue;
        const [a, b] = key.split(' ').map(Number);
        if (inside[a] && inside[b]) wires.push({ a, b, t: fs2 });
        else if (inside[a] !== inside[b]) wires.push({ a: inside[a] ? a : b, b: cutAt(a, b), t: fs2 });
    }
    for (const p of polys) {
        const cs = [];
        p.v.forEach((a, k) => {
            const b = p.v[(k + 1) % p.v.length];
            if (inside[a] !== inside[b]) cs.push(cutAt(a, b));
        });
        if (cs.length === 2) wires.push({ a: cs[0], b: cs[1], t: p.t, rim: true });
    }

    // 3. Three-quarter view, orthographic.
    const P = V.map(view);

    // A face looks at the viewer when its normal has positive z. y was
    // flipped, which flips the winding, so the sign is taken in the
    // un-flipped frame.
    const facing = F.map(t => {
        const [a, b, c] = t.map(i => [P[i][0], -P[i][1], P[i][2]]);
        return cross(sub(b, a), sub(c, a))[2] > 0;
    });

    // Hidden behind something nearer (the nose, from this side)? Only faces
    // the rim keeps can hide anything.
    const front = F.map((t, i) => i).filter(i => facing[i] && F[i].every(v => inside[v]));
    const keep = new Set();
    wires.forEach(w => { keep.add(w.a); keep.add(w.b); });
    const kz = [...keep].map(v => P[v][2]);
    const z0 = Math.min(...kz), z1 = Math.max(...kz);
    const EPS = (z1 - z0) * 0.01;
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

    // Renumber the vertices the trim kept, in order.
    const ids = [...keep].sort((a, b) => a - b);
    const idOf = new Map(ids.map((v, i) => [v, i]));
    const edges = [], depth = [];
    let back = 0;
    for (const { a, b, t: fs2 } of wires) {
        let hidden = !fs2.some(fi => facing[fi]);
        if (!hidden) {
            let n = 0;
            for (const s of [0.25, 0.5, 0.75]) {
                const x = P[a][0] + (P[b][0] - P[a][0]) * s;
                const y = P[a][1] + (P[b][1] - P[a][1]) * s;
                const z = P[a][2] + (P[b][2] - P[a][2]) * s;
                if (covered(x, y, z, [a, b])) n++;
            }
            hidden = n >= 2;
        }
        edges.push([idOf.get(a), idOf.get(b)]);
        if (hidden) { depth.push(0); back++; continue; }
        const zn = ((P[a][2] + P[b][2]) / 2 - z0) / (z1 - z0);
        depth.push(1 + Math.round(8 * Math.max(0, Math.min(1, zn))));
    }

    // Fit the 0..100 box.
    const KP = ids.map(v => P[v]);
    const xs = KP.map(p => p[0]), ys = KP.map(p => p[1]);
    const x0 = Math.min(...xs), y0 = Math.min(...ys);
    const k = 100 / Math.max(Math.max(...xs) - x0, Math.max(...ys) - y0);
    const nodes = KP.map(([x, y]) => [+((x - x0) * k).toFixed(1), +((y - y0) * k).toFixed(1)]);
    // Nearness to the viewer, about the middle of the figure's own depth: the
    // axis the canvas turns it on as its stage arrives.
    const zv = KP.map(p => p[2]), zc = (Math.min(...zv) + Math.max(...zv)) / 2;
    const z = zv.map(v => Math.round((v - zc) * k));
    const faceNormals = F.map(t => {
        const [a, b, c] = t.map(i => [P[i][0], -P[i][1], P[i][2]]);
        const n = cross(sub(b, a), sub(c, a));
        return [n[0], -n[1], n[2]];
    });
    const normals = vertexNormals(wires, faceNormals, ids);
    // Each expression as the vertices it moves, "v dx dy dz" in tenths of the
    // box's units. view() is linear, so it carries a movement as it does a point.
    const moves = Object.values(EXPRESSIONS).map(f => ids.map((v, i) => {
        const d = view(f(V[v], v, V)).map(c => Math.round(c * k * 10));
        return d.some(c => c) ? [i, ...d].join(' ') : null;
    }).filter(Boolean).join(' ')).join(', ');
    return { nodes, z, edges, depth, normals, moves, back, merged: merged.size, tris: F.length };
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
    if (args.includes('--write')) writeMesh('HEAD', r);
    const i = args.indexOf('--svg');
    if (i >= 0) preview(r, args[i + 1]);
    console.error(`${r.nodes.length} nodes / ${r.edges.length} edges, ` +
        `${r.merged} quads from ${r.tris} triangles, ${r.back} edges at the back`);
    console.log(`XY: '${fmt(r.nodes)}'`);
    console.log(`E:  '${fmtE(r.edges)}'`);
    console.log(`D:  '${r.depth.join('')}'`);
    console.log(`Z:  '${r.z.join(' ')}'`);
}
