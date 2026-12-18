#!/usr/bin/env node
/**
 * trace-mesh.js — a wireframe image to a node-and-edge graph, for meshes of
 * STRAIGHT edges (the stage 5 face mask).
 *
 * trace-lineart.js follows the ink: it walks skeleton runs between junctions
 * and simplifies them. That suits line art with curves and fails on a mesh,
 * whose every edge is a straight segment — at low resolution the runs break,
 * and the dense parts (eye rings, lips) merge into blobs it cannot walk.
 *
 * This one tests the geometry instead, the way the brain graph was lifted:
 *
 *   1. ink mask, Zhang-Suen thinning (shared with trace-lineart.js)
 *   2. vertices = skeleton junctions, clustered
 *   3. an edge between two vertices when the STRAIGHT segment joining them is
 *      ink the whole way and no other vertex sits on it
 *   4. weld vertices closer than --weld
 *   5. planarise: shortest edges first, reject any that crosses a kept edge
 *      or leaves a vertex within ~12 degrees of one it already has. A
 *      projected front surface has no crossings, so whatever crosses is a
 *      false edge through a dense region — this is what untangles the eyes.
 *   6. prune spurs
 *
 * Upscale a small source first (4x Lanczos) so lines are a few px thick.
 * Output is fitted to the 0..100 box the other graphs use, y down.
 *
 * Usage:  node tools/trace-mesh.js input.png [--threshold 235] [--reach 180]
 *                                            [--weld 9] [--svg out.svg]
 *
 * Dev-only, like everything in tools/. Nothing here ships.
 */

'use strict';

const fs = require('fs');
const T = require('./trace-lineart');

function extract(img, { threshold = 235, reach = 180 } = {}) {
    const { w, h } = img;
    const mask = T.inkMask(img, threshold);
    const sk = T.thin(mask, w, h);
    // Vertices: junction pixels, clustered.
    const V = [];
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        if (!sk[y * w + x] || T.crossings(sk, w, h, x, y) < 3) continue;
        const v = V.find(q => Math.hypot(q.x - x, q.y - y) < 7);
        if (v) { v.sx += x; v.sy += y; v.n++; v.x = v.sx / v.n; v.y = v.sy / v.n; }
        else V.push({ x, y, sx: x, sy: y, n: 1 });
    }
    // Edges: the straight segment is ink (within 2px) the whole way.
    const ink = (x, y) => {
        x = Math.round(x); y = Math.round(y);
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
            const xx = x + dx, yy = y + dy;
            if (xx >= 0 && yy >= 0 && xx < w && yy < h && mask[yy * w + xx]) return true;
        }
        return false;
    };
    const E = [];
    for (let a = 0; a < V.length; a++) for (let b = a + 1; b < V.length; b++) {
        const A = V[a], B = V[b], d = Math.hypot(A.x - B.x, A.y - B.y);
        if (d > reach || d < 4) continue;
        const n = Math.ceil(d / 2);
        let ok = 0;
        for (let k = 1; k < n; k++) if (ink(A.x + (B.x - A.x) * k / n, A.y + (B.y - A.y) * k / n)) ok++;
        if (ok / (n - 1) < 0.97) continue;
        const onIt = V.some((C, c) => {
            if (c === a || c === b) return false;
            const t = ((C.x - A.x) * (B.x - A.x) + (C.y - A.y) * (B.y - A.y)) / (d * d);
            if (t <= 0.05 || t >= 0.95) return false;
            return Math.hypot(C.x - (A.x + (B.x - A.x) * t), C.y - (A.y + (B.y - A.y) * t)) < 6;
        });
        if (!onIt) E.push([a, b]);
    }
    return { V: V.map(v => [v.x, v.y]), E };
}

function clean(V, E, { weld = 9 } = {}) {
    // Weld.
    const par = V.map((_, i) => i);
    const f = (i) => (par[i] === i ? i : (par[i] = f(par[i])));
    for (let a = 0; a < V.length; a++) for (let b = a + 1; b < V.length; b++)
        if (Math.hypot(V[a][0] - V[b][0], V[a][1] - V[b][1]) < weld) par[f(b)] = f(a);
    const groups = new Map();
    V.forEach((_, i) => { const r = f(i); (groups.get(r) || groups.set(r, []).get(r)).push(i); });
    const idx = new Map(), W = [];
    for (const [r, g] of groups) {
        idx.set(r, W.length);
        W.push([g.reduce((m, i) => m + V[i][0], 0) / g.length, g.reduce((m, i) => m + V[i][1], 0) / g.length]);
    }
    const seen = new Set();
    let F = E.map(([a, b]) => [idx.get(f(a)), idx.get(f(b))]).filter(([a, b]) => {
        const k = Math.min(a, b) + ',' + Math.max(a, b);
        if (a === b || seen.has(k)) return false;
        seen.add(k); return true;
    });
    // Planarise.
    const len = ([a, b]) => Math.hypot(W[a][0] - W[b][0], W[a][1] - W[b][1]);
    F.sort((p, q) => len(p) - len(q));
    const side = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const crosses = (p1, p2, p3, p4) => {
        const d1 = side(p3, p4, p1), d2 = side(p3, p4, p2), d3 = side(p1, p2, p3), d4 = side(p1, p2, p4);
        return (d1 > 0) !== (d2 > 0) && (d3 > 0) !== (d4 > 0) &&
               Math.min(Math.abs(d1), Math.abs(d2), Math.abs(d3), Math.abs(d4)) > 1e-6;
    };
    const ang = (a, b) => Math.atan2(W[b][1] - W[a][1], W[b][0] - W[a][0]);
    const kept = [], inc = W.map(() => []);
    for (const [a, b] of F) {
        let bad = kept.some(([p, q]) => p !== a && p !== b && q !== a && q !== b &&
                                        crosses(W[a], W[b], W[p], W[q]));
        for (const [v, o] of [[a, b], [b, a]]) for (const u of inc[v]) {
            let d = Math.abs(ang(v, o) - ang(v, u));
            d = Math.min(d, 2 * Math.PI - d);
            if (d < 0.21) bad = true;
        }
        if (bad) continue;
        kept.push([a, b]); inc[a].push(b); inc[b].push(a);
    }
    // Prune spurs.
    let K = kept;
    for (;;) {
        const deg = new Map();
        K.forEach(([a, b]) => { deg.set(a, (deg.get(a) || 0) + 1); deg.set(b, (deg.get(b) || 0) + 1); });
        const next = K.filter(([a, b]) => deg.get(a) > 1 && deg.get(b) > 1);
        if (next.length === K.length) break;
        K = next;
    }
    const used = [...new Set(K.flat())];
    const map = new Map(used.map((v, i) => [v, i]));
    return { nodes: T.normalise(used.map(i => W[i])),
             edges: K.map(([a, b]) => [map.get(a), map.get(b)]) };
}

module.exports = { extract, clean };

if (require.main === module) {
    const args = process.argv.slice(2);
    if (!args[0]) { console.error('usage: node tools/trace-mesh.js input.png [--svg out]'); process.exit(1); }
    const opt = (name, d) => { const i = args.indexOf('--' + name); return i < 0 ? d : Number(args[i + 1]); };
    const img = T.decodePNG(fs.readFileSync(args[0]));
    const raw = extract(img, { threshold: opt('threshold', 235), reach: opt('reach', 180) });
    const r = clean(raw.V, raw.E, { weld: opt('weld', 9) });
    const svgI = args.indexOf('--svg');
    if (svgI >= 0) T.preview(r.nodes, r.edges, args[svgI + 1]);
    console.error(`${img.w}x${img.h}  ${raw.V.length} vertices / ${raw.E.length} edges raw` +
                  `  -> ${r.nodes.length} nodes / ${r.edges.length} edges`);
    console.log(`XY: '${T.fmt(r.nodes)}'`);
    console.log(`E:  '${T.fmtE(r.edges)}'`);
}
