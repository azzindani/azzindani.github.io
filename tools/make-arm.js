#!/usr/bin/env node
/**
 * make-arm.js — the stage 7 robot arm: a quad mesh of a generic industrial
 * arm, authored in 3D and turned three-quarter on, with real depth on every
 * wire. Built the way tools/make-face.js builds the face, so both figures
 * read the same way: a surface whose lines flow, with the side facing away
 * thinned back rather than drawn at full weight.
 *
 * The first version was a frame of boxes and rings, 90 nodes / 168 edges,
 * sized so that every node could carry a cell. It read as scaffolding: a
 * machine is read from its SURFACES — the turned base, the joint drums, the
 * links tapering away from the shoulder — and a box of eight corners has
 * none. With junctions (GRAPH_FIGURES.junctions) the mesh no longer has to
 * fit the cell budget, so the parts are lofted surfaces instead:
 *
 *   - a base turned about the vertical axis (plate, column, turret);
 *   - three joints, each a drum on the pivot axis with a hub at either end;
 *   - two links, rounded-rectangle sections tapering toward the tool;
 *   - a flange, a palm and two fingers with a knuckle, closing inward.
 *
 * It also works: it picks crates off one stack and sets them on another. Every
 * vertex belongs to one rigid PART (base, turret, two links, hand, two fingers,
 * three crates) and `rig` says where the joints are, so the canvas can pose the
 * whole figure from a few numbers. Nothing on it bends.
 *
 * Every face is oriented OUTWARD by its part's own profile, so facing is
 * exact. A wire is at the back (depth 0) when every face beside it looks away
 * or when a nearer face covers it — the link passing behind a drum — and
 * otherwise takes its depth from the rotated z. Same rules as the face.
 *
 * Deterministic: no randomness, so re-running is a no-op rather than a diff.
 *
 * Usage:  node tools/make-arm.js [--svg out.svg]
 */

'use strict';

const fs = require('fs');
const { vertexNormals, writeMesh } = require('./make-brain.js');

// The view. Negative yaw brings the TOOL end toward the viewer, so the
// gripper is the nearest and boldest part and the base recedes; at +35 it was
// the other way round and the gripper, the part that says what an arm is for,
// came out as the faintest. A little pitch looks down onto the turret.
const YAW = -30;
const PITCH = 14;

// Sections round each part. Chosen against the face's 533 vertices / 1063
// edges, which is what the canvas has been measured to carry at parity with
// the drawn figures before it; the arm lands near it, and its crates
// bring it to 630 / 1224.
const SEG = { base: 14, joint: 14, elbow: 12, wrist: 10, link: 10, flange: 10 };

// The joints as drawn, in degrees from level, and the lengths between them.
const REST = { upper: 70, fore: -6, tool: -62 };
const L1 = 30, L2 = 29, SHOULDER = 22;
// The crates and where they stand: `pads` are [degrees round from the front,
// distance out], both inside the arm's reach and clear of the base, and far
// enough apart on the screen to be told apart. All of them start on the first.
const CRATE = 8, CRATES = 3;
const PADS = [[20, 37], [-44, 37]];
// The hand holds a crate with this much between the wrist and its middle; a
// finger turns out this far to clear it and this far to hold it (degrees).
const HOLD = 15.5, OPEN = 34, SHUT = 15;

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => mul(a, 1 / (Math.hypot(a[0], a[1], a[2]) || 1));
const ekey = (a, b) => a < b ? `${a} ${b}` : `${b} ${a}`;

// Three-quarter view, orthographic: in [x right, y up, z toward the viewer],
// out [x right, y down, z toward the viewer]. Orthographic because the canvas
// applies its own perspective, and two stacked read as a lens error.
function view([x, y, z]) {
    const ya = YAW * Math.PI / 180, pa = PITCH * Math.PI / 180;
    const rx = x * Math.cos(ya) + z * Math.sin(ya);
    const rz = -x * Math.sin(ya) + z * Math.cos(ya);
    const ry = y * Math.cos(pa) - rz * Math.sin(pa);
    return [rx, -ry, y * Math.sin(pa) + rz * Math.cos(pa)];
}

// A cross-section: n points round a superellipse of exponent p (Infinity is a
// rectangle, at its corners when phase is an eighth of a turn).
function section(n, p = 2, phase = 0) {
    const out = [];
    for (let i = 0; i < n; i++) {
        const t = (i / n + phase) * Math.PI * 2, c = Math.cos(t), s = Math.sin(t);
        if (p === Infinity) out.push([Math.sign(c), Math.sign(s)]);
        else out.push([Math.sign(c) * Math.abs(c) ** (2 / p), Math.sign(s) * Math.abs(s) ** (2 / p)]);
    }
    return out;
}

// ── The mesh: vertices, and faces as polygons with their triangles ──
function mesh() {
    const V = [], F = [], P = [];
    let part = 0;
    const vert = (p) => { V.push(p); P.push(part); return V.length - 1; };

    // Loft rings along an axis. A ring is { c, u, v, w, a, b }: its centre,
    // the axis tangent there, and the two section axes scaled by a and b;
    // a = 0 is a pole. Faces are oriented OUTWARD by the profile: walking the
    // rings from one end to the other round the outside, a step (dt, ds)
    // faces -ds along the axis plus dt along the section's radius — so a cap
    // looks along the axis and a side looks out from it, whichever way the
    // vertices happen to wind.
    function loft(rings, sec) {
        const ids = rings.map(r => r.a === 0
            ? [vert(r.c)]
            : sec.map(([x, y]) => vert(add(r.c, add(mul(r.v, x * r.a), mul(r.w, y * r.b))))));
        const n = sec.length;
        for (let k = 0; k + 1 < rings.length; k++) {
            const r0 = rings[k], r1 = rings[k + 1], A = ids[k], B = ids[k + 1];
            const axis = unit(add(r0.u, r1.u));
            const dt = dot(sub(r1.c, r0.c), axis);
            const ds = (r1.a + r1.b) / 2 - (r0.a + r0.b) / 2;
            for (let i = 0; i < n; i++) {
                const j = (i + 1) % n;
                const poly = A.length === 1 ? [A[0], B[i], B[j]]
                    : B.length === 1 ? [A[i], A[j], B[0]]
                    : [A[i], A[j], B[j], B[i]];
                const P = poly.map(q => V[q]);
                const cen = mul(P.reduce(add, [0, 0, 0]), 1 / P.length);
                const radial = unit(sub(cen, add(r0.c, mul(axis, dot(sub(cen, r0.c), axis)))));
                const ref = add(mul(axis, -ds), mul(radial, dt));
                if (dot(cross(sub(P[1], P[0]), sub(P[P.length - 1], P[0])), ref) < 0) poly.reverse();
                F.push({ v: poly, tris: poly.length === 3 ? [poly]
                    : [[poly[0], poly[1], poly[2]], [poly[0], poly[2], poly[3]]] });
            }
        }
    }
    // A crate: a cube with each side quartered, its corners and the middles of
    // its edges shared between the sides that meet there.
    function crate(c, half, yaw) {
        const seen = new Map(), co = Math.cos(yaw), si = Math.sin(yaw);
        const at = (q) => {
            const key = q.join();
            if (!seen.has(key)) {
                const [x, y, z] = mul(q, half);
                seen.set(key, vert(add(c, [x * co - z * si, y, x * si + z * co])));
            }
            return seen.get(key);
        };
        for (const ax of [0, 1, 2]) for (const s of [-1, 1]) for (const i of [-1, 0]) for (const j of [-1, 0]) {
            const q = (a, b) => { const o = [0, 0, 0]; o[ax] = s; o[(ax + 1) % 3] = a; o[(ax + 2) % 3] = b; return at(o); };
            const poly = [q(i, j), q(i + 1, j), q(i + 1, j + 1), q(i, j + 1)];
            const n = cross(sub(V[poly[1]], V[poly[0]]), sub(V[poly[3]], V[poly[0]]));
            const cen = mul(poly.map(v => V[v]).reduce(add, [0, 0, 0]), 1 / 4);
            if (dot(n, sub(cen, c)) < 0) poly.reverse();
            F.push({ v: poly, tris: [[poly[0], poly[1], poly[2]], [poly[0], poly[2], poly[3]]] });
        }
    }
    return { V, F, P, loft, crate, on: (k) => { part = k; } };
}

// Rings for a straight part: from c along axis u, with section axes v and w,
// one ring per profile row [t, a, b] (b defaults to a).
function along(c, u, v, w, rows) {
    return rows.map(([t, a, b]) => ({ c: add(c, mul(u, t)), u, v, w, a, b: b === undefined ? a : b }));
}

// ── The figure ──
// Model units, y up, the arm swinging in the z = 0 plane and reaching +x;
// every joint pivots about z. The canvas mirrors it (GRAPH_FIGURES.mirror) so
// it reaches toward the copy on its left.
const X = [1, 0, 0], Y = [0, 1, 0], Z = [0, 0, 1];
const inPlane = (deg) => { const r = deg * Math.PI / 180; return [Math.cos(r), Math.sin(r), 0]; };
const perp = (u) => [-u[1], u[0], 0];

function build() {
    const { V, F, P, loft, crate, on } = mesh();

    // Base, turned about y: a floor plate, a column narrowing up to a turret,
    // and the turret's top closed to a hub the shoulder sits on.
    loft(along([0, 0, 0], Y, X, Z, [
        [0, 14], [2, 14], [2, 11.5], [4, 10], [12.5, 8.5],
    ]), section(SEG.base));
    // The turret is a part of its own, because it turns on the column.
    on(1);
    loft(along([0, 0, 0], Y, X, Z, [
        [12.5, 8.5], [12.5, 10.5], [15, 10.5], [15, 5], [15, 0],
    ]), section(SEG.base));

    // A joint is a drum on the pivot axis with a hub at either end. The hubs'
    // spokes are what say "this turns" — a plain cylinder reads as a can.
    const joint = (c, r, h, hub, n) => loft(along(c, Z, X, Y, [
        [-h - 1.4, 0], [-h - 1.4, hub], [-h, hub], [-h, r], [0, r],
        [h, r], [h, hub], [h + 1.4, hub], [h + 1.4, 0],
    ]), section(n));
    const S = [0, SHOULDER, 0];
    on(2);
    joint(S, 7.5, 7.5, 3.2, SEG.joint);

    // The links run from drum to drum and stop inside them, so a link's open
    // ends are hidden by the drum in front (and drawn at the back). Rounded
    // rectangles (superellipse 4), thickest just past the shoulder and
    // tapering toward the tool, as a cast link is.
    const u1 = inPlane(REST.upper);                   // upper arm: 20 deg forward
    const E = add(S, mul(u1, L1));
    loft(along(S, u1, perp(u1), Z, [
        [4.5, 5.6, 4.6], [11, 6.0, 4.8], [18, 5.6, 4.6], [24, 5.0, 4.3], [27.5, 4.6, 4.0],
    ]), section(SEG.link, 4, 1 / 8));
    on(3);
    joint(E, 5.8, 6, 2.6, SEG.elbow);

    const u2 = inPlane(REST.fore);                    // forearm: near level
    const W = add(E, mul(u2, L2));
    loft(along(E, u2, perp(u2), Z, [
        [3.5, 4.6, 4.2], [10, 4.2, 3.9], [18, 3.7, 3.5], [26, 3.2, 3.1],
    ]), section(SEG.link, 4, 1 / 8));
    on(4);
    joint(W, 4.0, 4.6, 1.9, SEG.wrist);

    // The tool points down and forward: a stepped flange, a palm, and two
    // fingers. Each finger bends at a knuckle and turns in toward the other —
    // an open hand about to close, rather than two prongs.
    const d = inPlane(REST.tool), dv = perp(d);
    loft(along(W, d, dv, Z, [[2.5, 2.6], [5, 2.6], [5, 3.6], [6.5, 3.6]]), section(SEG.flange));
    const palmEnd = 9.5;
    loft(along(W, d, dv, Z, [[6.5, 5.0, 2.4], [palmEnd, 5.0, 2.4], [palmEnd, 0]]),
        section(4, Infinity, 1 / 8));
    const roots = [];
    for (const side of [1, -1]) {
        on(side > 0 ? 5 : 6);
        const root = add(add(W, mul(d, palmEnd)), mul(dv, side * 3.6));
        roots.push(root);
        const knuckle = add(root, mul(d, 5.5));
        const inward = unit(add(d, mul(dv, -side * 0.55)));
        const tip = add(knuckle, mul(inward, 3.4));
        const ring = (c, u, a, b) => ({ c, u, v: perp(u), w: Z, a, b });
        loft([
            ring(root, d, 0, 0), ring(root, d, 1.0, 1.7), ring(knuckle, d, 0.9, 1.5),
            ring(tip, inward, 0.45, 0.9), ring(tip, inward, 0, 0),
        ], section(4, Infinity, 1 / 8));
    }
    for (let i = 0; i < CRATES; i++) {
        on(7 + i);
        const a = PADS[0][0] * Math.PI / 180, r = PADS[0][1];
        crate([r * Math.cos(a), CRATE * (i + 0.5), r * Math.sin(a)], CRATE / 2, a);
    }
    return { V, F, P, roots };
}

// ── Project, and give every wire its depth ──
function arm() {
    const { V, F, P: part, roots } = build();
    const edges = new Map();                          // edge -> the faces beside it
    F.forEach((f, fi) => f.v.forEach((a, k) => {
        const key = ekey(a, f.v[(k + 1) % f.v.length]);
        if (!edges.has(key)) edges.set(key, []);
        edges.get(key).push(fi);
    }));
    const P = V.map(view);
    // view() is linear, so it carries a normal too; facing = toward +z.
    const facing = F.map(f => {
        const [a, b, c] = f.tris[0].map(i => V[i]);
        return view(cross(sub(b, a), sub(c, a)))[2] > 0;
    });
    const tris = [];
    F.forEach((f, fi) => { if (facing[fi]) tris.push(...f.tris); });
    const zs = P.map(p => p[2]), z0 = Math.min(...zs), z1 = Math.max(...zs);
    const EPS = (z1 - z0) * 0.004;
    function covered(x, y, z, a, b) {
        for (const t of tris) {
            if (t.includes(a) || t.includes(b)) continue;
            const [A, B, C] = t.map(i => P[i]);
            const dd = (B[1] - C[1]) * (A[0] - C[0]) + (C[0] - B[0]) * (A[1] - C[1]);
            if (Math.abs(dd) < 1e-12) continue;
            const l1 = ((B[1] - C[1]) * (x - C[0]) + (C[0] - B[0]) * (y - C[1])) / dd;
            const l2 = ((C[1] - A[1]) * (x - C[0]) + (A[0] - C[0]) * (y - C[1])) / dd;
            const l3 = 1 - l1 - l2;
            if (l1 < -1e-9 || l2 < -1e-9 || l3 < -1e-9) continue;
            if (l1 * A[2] + l2 * B[2] + l3 * C[2] > z + EPS) return true;
        }
        return false;
    }
    const out = [], depth = [];
    let back = 0;
    for (const [key, fs2] of edges) {
        const [a, b] = key.split(' ').map(Number);
        let hidden = !fs2.some(fi => facing[fi]);
        if (!hidden) {
            let n = 0;
            for (const s of [0.25, 0.5, 0.75]) {
                if (covered(P[a][0] + (P[b][0] - P[a][0]) * s, P[a][1] + (P[b][1] - P[a][1]) * s,
                    P[a][2] + (P[b][2] - P[a][2]) * s, a, b)) n++;
            }
            hidden = n >= 2;
        }
        out.push([a, b]);
        if (hidden) { depth.push(0); back++; continue; }
        // Visible wires take digits 3..9, not the face's 1..9. The arm runs
        // much deeper than a mask — base to gripper is most of its own width
        // — so on 1..9 the whole base sat in the bottom digits and read as
        // hidden line work; starting at 3 keeps a clear step between a wire
        // that is seen and one that is not.
        const zn = ((P[a][2] + P[b][2]) / 2 - z0) / (z1 - z0);
        depth.push(3 + Math.round(6 * Math.max(0, Math.min(1, zn))));
    }
    // Fit the 0..100 box the other graphs use.
    const xs = P.map(p => p[0]), ys = P.map(p => p[1]);
    const x0 = Math.min(...xs), y0 = Math.min(...ys);
    const k = 100 / Math.max(Math.max(...xs) - x0, Math.max(...ys) - y0);
    const nodes = P.map(([x, y]) => [+((x - x0) * k).toFixed(1), +((y - y0) * k).toFixed(1)]);
    // Nearness to the viewer, about the middle of the figure's own depth: the
    // axis the canvas turns it on as its stage arrives.
    const zv = P.map(p => p[2]), zc = (Math.min(...zv) + Math.max(...zv)) / 2;
    const z = zv.map(v => +((v - zc) * k).toFixed(1));
    const faceNormals = F.map(f => {
        const [a, b, c] = f.tris[0].map(i => V[i]);
        return view(cross(sub(b, a), sub(c, a)));
    });
    const wires = [...edges].map(([key, t]) => {
        const [a, b] = key.split(' ').map(Number);
        return { a, b, t };
    });
    const normals = vertexNormals(wires, faceNormals, V.map((_, i) => i));
    // The model's own frame in the box: where its origin is, and one unit along
    // each of its axes. With it the canvas can turn a joint in model space.
    const frame = [[0, 0, 0], X, Y, Z].map((p, i) => {
        const q = view(p);
        return (i ? q : [q[0] - x0, q[1] - y0, q[2] - zc]).map(c => +(c * k).toFixed(4));
    });
    const rig = JSON.stringify({ frame, rest: REST, L1, L2, shoulder: SHOULDER,
        roots: roots.map(q => q.slice(0, 2).map(c => +c.toFixed(3))),
        crate: CRATE, crates: CRATES, pads: PADS, hold: HOLD, open: OPEN, shut: SHUT })
        .replace(/"(\w+)":/g, ' $1: ').replace(/}$/, ' }');
    return { nodes, z, edges: out, depth, normals, parts: part.join(''), rig, back, faces: F.length };
}

const fmt  = (n) => n.map(([x, y]) => `${x} ${y}`).join(' ');
const fmtE = (e) => e.map(([a, b]) => `${a} ${b}`).join(' ');

// Preview with the depth weights the canvas uses. A check on the geometry
// only: it has no cells, no float and no ghost field — validate the rendered
// page, never this.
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
        `<g stroke="#1d3fa8" fill="none" stroke-linecap="round">${line}</g></svg>`);
}

module.exports = { arm, fmt, fmtE };

if (require.main === module) {
    const args = process.argv.slice(2);
    const r = arm();
    if (args.includes('--write')) writeMesh('ARM', r);
    const i = args.indexOf('--svg');
    if (i >= 0) preview(r, args[i + 1]);
    console.error(`${r.nodes.length} nodes / ${r.edges.length} edges, ${r.faces} faces, ` +
        `${r.back} edges at the back`);
    console.log(`XY: '${fmt(r.nodes)}'`);
    console.log(`E:  '${fmtE(r.edges)}'`);
    console.log(`D:  '${r.depth.join('')}'`);
    console.log(`Z:  '${r.z.join(' ')}'`);
}
