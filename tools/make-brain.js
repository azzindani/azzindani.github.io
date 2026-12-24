#!/usr/bin/env node
/**
 * make-brain.js — the stage 1 brain, built from a real 3D brain surface.
 *
 * The source is tools/data/icbm152-brain.obj: the ICBM 152 average brain
 * (permissive licence, tools/data/ICBM152-LICENSE), cerebrum, cerebellum and
 * stem, simplified to 2300 triangles by tools/derive-brain.py. Simplification
 * drops vertices from flat runs first, so the ones left sit on the folds and
 * the triangles crowd along them. That is what reads as a brain here.
 *
 * It stays TRIANGLES, evenly weighted by depth alone. Two richer versions were
 * drawn and the site owner picked this one over them: quads remeshed along the
 * surface lost the folds, and a mesh forced to follow traced sulci (the lobe
 * lines drawn heavy, ribs between them) read as an anatomy diagram.
 *
 * Seen from the brain's left, straight on, orthographic: the profile everyone
 * knows, with the temporal lobe, the cerebellum and the stem all in it. Edges
 * facing away or covered by a nearer lobe are dropped rather than drawn faint;
 * a brain is opaque, and its far side only tangles the near one.
 *
 * Output is the 0..100 box the other graphs use, y DOWN, facing the viewer's
 * left; GRAPH_FIGURES mirrors it toward the copy. Deterministic.
 *
 * Usage:  node tools/make-brain.js [--write]
 *         --write replaces the BRAIN_MESH_* arrays in js/neural-bg.js
 */

'use strict';

const fs = require('fs');
const path = require('path');

const OBJ = path.join(__dirname, 'data', 'icbm152-brain.obj');
const TARGET = path.join(__dirname, '..', 'js', 'neural-bg.js');

const YAW = 0, PITCH = 0;       // degrees; a turn swaps the profile for the crown
const COVER = 1.5;              // mm nearer before a face hides an edge
const BACK = 0.02;              // this share of edges sits at the lowest depth

function readObj(file) {
    const V = [], F = [];
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        const p = line.trim().split(/\s+/);
        if (p[0] === 'v') V.push(p.slice(1, 4).map(Number));
        else if (p[0] === 'f') F.push(p.slice(1).map(t => parseInt(t, 10) - 1));
    }
    return { V, F };
}

// mm (x right, y front, z up) to [x right, y down, z toward the viewer], seen
// from the brain's left with its front to the viewer's left.
function view([x, y, z]) {
    const ya = YAW * Math.PI / 180, pa = PITCH * Math.PI / 180;
    const rx = -y * Math.cos(ya) - x * Math.sin(ya);
    const rz = y * Math.sin(ya) - x * Math.cos(ya);
    return [rx, -(z * Math.cos(pa) - rz * Math.sin(pa)), z * Math.sin(pa) + rz * Math.cos(pa)];
}

function brain() {
    const { V, F } = readObj(OBJ);
    const P = V.map(view);
    // Signed area on screen. The obj winds its faces outward; which sign that
    // is after the view is read off the nearest face, which must face us.
    const area = F.map(([a, b, c]) =>
        (P[b][0] - P[a][0]) * (P[c][1] - P[a][1]) - (P[c][0] - P[a][0]) * (P[b][1] - P[a][1]));
    const zMid = F.map(t => (P[t[0]][2] + P[t[1]][2] + P[t[2]][2]) / 3);
    const nearest = zMid.indexOf(Math.max(...zMid));
    const facing = area.map(s => s * area[nearest] > 0);

    const faces = new Map();
    F.forEach((t, fi) => {
        for (let k = 0; k < 3; k++) {
            const a = Math.min(t[k], t[(k + 1) % 3]), b = Math.max(t[k], t[(k + 1) % 3]);
            const key = a * V.length + b;
            if (!faces.has(key)) faces.set(key, { a, b, t: [] });
            faces.get(key).t.push(fi);
        }
    });

    const front = F.filter((t, i) => facing[i]);
    function covered(x, y, z, a, b) {
        return front.some(t => {
            if (t.includes(a) || t.includes(b)) return false;
            const [A, B, C] = t.map(i => P[i]);
            const d = (B[1] - C[1]) * (A[0] - C[0]) + (C[0] - B[0]) * (A[1] - C[1]);
            if (Math.abs(d) < 1e-9) return false;
            const l1 = ((B[1] - C[1]) * (x - C[0]) + (C[0] - B[0]) * (y - C[1])) / d;
            const l2 = ((C[1] - A[1]) * (x - C[0]) + (A[0] - C[0]) * (y - C[1])) / d;
            const l3 = 1 - l1 - l2;
            return l1 >= 0 && l2 >= 0 && l3 >= 0 &&
                l1 * A[2] + l2 * B[2] + l3 * C[2] > z + COVER;
        });
    }
    const wires = [...faces.values()].filter(({ a, b, t }) => {
        if (!t.some(fi => facing[fi])) return false;
        let n = 0;
        for (const s of [0.2, 0.5, 0.8]) {
            const q = [0, 1, 2].map(k => P[a][k] + (P[b][k] - P[a][k]) * s);
            if (covered(q[0], q[1], q[2], a, b)) n++;
        }
        return n < 2;
    }).sort((p, q) => p.a - q.a || p.b - q.b);

    // Depth: the edge's own z, 1 back .. 9 front.
    const zs = wires.map(w => (P[w.a][2] + P[w.b][2]) / 2);
    const sorted = zs.slice().sort((p, q) => p - q);
    const z0 = sorted[Math.floor(sorted.length * BACK)], z1 = sorted[sorted.length - 1];
    const depth = zs.map(z => 1 + Math.round(8 * Math.max(0, Math.min(1, (z - z0) / (z1 - z0)))));

    const ids = [...new Set(wires.flatMap(w => [w.a, w.b]))].sort((p, q) => p - q);
    const idOf = new Map(ids.map((v, i) => [v, i]));
    const xs = ids.map(v => P[v][0]), ys = ids.map(v => P[v][1]);
    const x0 = Math.min(...xs), y0 = Math.min(...ys);
    const k = 100 / Math.max(Math.max(...xs) - x0, Math.max(...ys) - y0);
    return {
        nodes: ids.map(v => [+((P[v][0] - x0) * k).toFixed(1), +((P[v][1] - y0) * k).toFixed(1)]),
        // Nearness to the viewer, from the midline: the axis the figure turns on.
        z: ids.map(v => Math.round(P[v][2] * k)),
        edges: wires.map(w => [idOf.get(w.a), idOf.get(w.b)]),
        depth,
    };
}

// A flat string as a wrapped JS constant.
function constant(name, text) {
    const lines = [];
    for (let s = text; s.length;) {
        let n = Math.min(92, s.length);
        if (n < s.length && s.includes(' ')) n = s.lastIndexOf(' ', n - 1) + 1;
        lines.push(`        '${s.slice(0, n)}'`);
        s = s.slice(n);
    }
    return `    const ${name} =\n${lines.join(' +\n')};\n`;
}

if (require.main === module) {
    const r = brain();
    const out = constant('BRAIN_MESH_XY', r.nodes.map(p => p.join(' ')).join(' ')) +
        constant('BRAIN_MESH_E', r.edges.map(e => e.join(' ')).join(' ')) +
        constant('BRAIN_MESH_D', r.depth.join('')) +
        constant('BRAIN_MESH_Z', r.z.join(' '));
    console.error(`${r.nodes.length} nodes / ${r.edges.length} edges`);
    if (process.argv.includes('--write')) {
        const src = fs.readFileSync(TARGET, 'utf8');
        const re = /    const BRAIN_MESH_XY =[\s\S]*?    const BRAIN_MESH_Z =[\s\S]*?;\n/;
        if (!re.test(src)) throw new Error('BRAIN_MESH_* not found in js/neural-bg.js');
        fs.writeFileSync(TARGET, src.replace(re, () => out));
    } else {
        process.stdout.write(out);
    }
}

module.exports = { brain };
