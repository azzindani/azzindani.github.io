// ============================================================
// The site's 3D drawings: a small engine and its scenes. The landing page has
// eight (stage 4's stack, and the seven of stages 2 and 6); the content pages
// have one each: a map of what they list, or a scene about their subject.
//
// Loaded through LibLoader.loadScenes, after the page's first paint; no page
// waits for it. Everything is built from flat-sided solids lit by one lamp, so
// there are straight edges only. A scene is drawn when it changes and never
// otherwise: one frame loop serves them all and stops when they rest.
//
// Like the mesh, it draws from a Worker where the browser allows it: this file is
// both the page's side (`mount`, at the end) and the worker, started again by
// itself. `createEngine` must not touch the DOM; what it needs arrives as
// messages, and it answers with where its signals run.
//
//   Scenes3D.mount(host, name, opts) -> handle    see `mount`
// ============================================================
(function () {
    'use strict';

    const REST = Math.PI / 4;        // corner on to the reader
    const PITCH = 0.54;              // how far above the plates the eye is
    const SP = Math.sin(PITCH), CP = Math.cos(PITCH);
    const EYE = 11;                  // eye distance, in half-plates: mild perspective
    const SHADES = 16;
    const LIGHT = (() => { const v = [0.16, 0.6, 0.86], m = Math.hypot(...v); return v.map(x => x / m); })();

    // ── Solids ──
    //
    // A Bag collects convex solids. Each face is a list of corners, turned to
    // face outward here and given its shade once, since the lamp turns with the
    // scene. Far solids are drawn first, by the spot they stand on, and `lvl`
    // settles what stands on what there. Parts that lean over each other share a
    // `group`, drawn as one thing: by lvl first, and only then by distance.
    class Bag {
        constructor(tint = 'ai') {
            this.tint = tint;
            this.v = [];                 // x, y, z ...
            this.solids = [];
            this.shadows = [];
            this.flows = [];
            this.at = null;
        }
        group(x, y) { this.at = x === undefined ? null : { x, y }; return this; }
        add(x, y, o) {
            this.last = { x, y, at: this.at, from: this.v.length / 3, to: 0, lvl: o.lvl || 0, mv: o.mv || 0, tint: o.tint || this.tint, tone: o.tone === undefined ? 1 : o.tone, late: 0, faces: [], marks: [] };
            this.solids.push(this.last);
            return this.last;
        }
        solid(faces, o = {}) {
            const all = faces.flat(), c = [0, 1, 2].map(k => all.reduce((s, p) => s + p[k], 0) / all.length);
            const s = this.add(c[0], c[1], o);
            for (let f of faces) {
                const [a, b, d] = f, u = b.map((x, k) => x - a[k]), w = d.map((x, k) => x - a[k]);
                let n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
                const m = Math.hypot(...n) || 1;
                n = n.map(x => x / m);
                if (n.reduce((t, x, k) => t + x * (a[k] - c[k]), 0) < 0) n = n.map(x => -x);
                const l = Math.max(0, n.reduce((t, x, k) => t + x * LIGHT[k], 0));
                s.faces.push({ i: this.put(f), n, shade: Math.min(SHADES - 1, Math.round((0.12 + 0.88 * l) * (SHADES - 1))) });
            }
            return this;
        }
        put(pts) { return pts.map(p => { this.v.push(p[0], p[1], p[2]); return this.v.length / 3 - 1; }); }
        // Lines or a filled patch on the solid just made, seen while the side
        // they are on (`n`) is. `ink`: 1 full, 0 faint, -1 the page's own colour.
        mark(n, lines, o = {}) {
            lines.forEach(p => this.last.marks.push({ n, i: this.put(p), w: o.w || 1, ink: o.ink === undefined ? 1 : o.ink, fill: !!o.fill }));
            return this;
        }
        wire(lines, o = {}) {
            const p = lines.flat(), c = [0, 1].map(k => p.reduce((s, q) => s + q[k], 0) / p.length);
            this.add(c[0], c[1], o);
            return this.mark(null, lines, o);
        }
        // A shape that stands on `pts` and rises from z to z + h; `k` narrows its top.
        rise(pts, z, h, o = {}) {
            const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length, cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
            const k = o.k === undefined ? 1 : o.k, n = pts.length;
            const lo = pts.map(p => [p[0], p[1], z]), hi = pts.map(p => [cx + (p[0] - cx) * k, cy + (p[1] - cy) * k, z + h]);
            const sides = lo.map((p, i) => k ? [p, lo[(i + 1) % n], hi[(i + 1) % n], hi[i]] : [p, lo[(i + 1) % n], hi[0]]);
            if (o.shade !== false && z < 0.5) this.cast(pts, z, h);
            return this.solid(k ? [hi, lo, ...sides] : [lo, ...sides], o);
        }
        box(x, y, z, w, d, h, o = {}) {
            const c = Math.cos(o.rot || 0), s = Math.sin(o.rot || 0);
            return this.rise([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) =>
                [x + a * w / 2 * c - b * d / 2 * s, y + a * w / 2 * s + b * d / 2 * c]), z, h, o);
        }
        drum(n, x, y, z, r, h, o = {}) {
            const pts = [];
            for (let i = 0; i < n; i++) { const a = (i + 0.5) / n * Math.PI * 2; pts.push([x + r * Math.cos(a), y + r * Math.sin(a)]); }
            return this.rise(pts, z, h, o);
        }
        // A square bar from a to b, t thick, narrowing to `t2`.
        beam(a, b, t, o = {}) {
            const d = b.map((x, k) => x - a[k]), m = Math.hypot(...d) || 1, u = d.map(x => x / m);
            const flat = Math.hypot(u[0], u[1]);
            const p = flat > 0.05 ? [-u[1] / flat, u[0] / flat, 0] : [1, 0, 0];
            const q = [u[1] * p[2] - u[2] * p[1], u[2] * p[0] - u[0] * p[2], u[0] * p[1] - u[1] * p[0]];
            const ring = (e, r) => [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([i, j]) => e.map((x, k) => x + (p[k] * i + q[k] * j) * r / 2));
            const A = ring(a, t), B = ring(b, o.t2 === undefined ? t : o.t2);
            return this.solid([A, B, ...A.map((x, i) => [x, A[(i + 1) % 4], B[(i + 1) % 4], B[i]])], o);
        }
        gable(x, y, z, w, d, h, o = {}) {
            const X = [x - w / 2, x + w / 2], Y = [y - d / 2, y + d / 2];
            const r = X.map(a => [a, y, z + h]), c = X.map(a => Y.map(b => [a, b, z]));
            return this.solid([[c[0][0], c[0][1], r[0]], [c[1][0], c[1][1], r[1]],
                [c[0][0], c[1][0], r[1], r[0]], [c[0][1], c[1][1], r[1], r[0]], [c[0][0], c[0][1], c[1][1], c[1][0]]], o);
        }
        // The shadow a standing shape throws on what it stands on.
        cast(pts, z, h) {
            const k = Math.min(h, 0.55) / LIGHT[2], far = pts.map(p => [p[0] - LIGHT[0] * k, p[1] - LIGHT[1] * k]);
            const s = [...pts, ...far].sort((a, b) => a[0] - b[0] || a[1] - b[1]), hull = [];
            const turn = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
            for (const run of [s, s.slice().reverse()]) {
                const from = hull.length;
                for (const p of run) {
                    while (hull.length > from + 1 && turn(hull[hull.length - 2], hull[hull.length - 1], p) <= 0) hull.pop();
                    hull.push(p);
                }
                hull.pop();
            }
            // `of` is the solid about to be made, if any: it moves along with that.
            if (z < 0.02) this.shadows.push({ of: this.solids.length, pts: hull.map(p => [Math.max(-1, Math.min(1, p[0])), Math.max(-1, Math.min(1, p[1])), 0]) });
        }
        flow(pts, cls = '') { this.flows.push({ pts, cls }); return this; }
        // Contents rise one after another, the far corner first.
        done() {
            this.solids.forEach((s, i) => {
                s.late = Math.max(0, Math.min(1, (s.x + s.y + 2) / 4));
                // How far off the plate it starts: the exploded view lifts it by that.
                s.base = s.faces.length ? Math.min(...s.faces.flatMap(f => f.i.map(k => this.v[k * 3 + 2]))) : 0;
                s.to = i + 1 < this.solids.length ? this.solids[i + 1].from : this.v.length / 3;
            });
            this.shadows = this.shadows.map(w => ({ mv: this.solids[w.of] ? this.solids[w.of].mv : 0, i: this.put(w.pts) }));
            this.v = Float32Array.from(this.v);
            return this;
        }
    }

    // ── Parts used by more than one scene ──
    const TOP = [0, 0, 1], PX = [1, 0, 0], PY = [0, 1, 0];
    // Marks are written for a reader standing at the near corner: r to their
    // right, d toward them.
    const facing = (x, y, z, pts) => pts.map(([r, d]) => [x + (r + d) * Math.SQRT1_2, y + (d - r) * Math.SQRT1_2, z]);
    const TICK = [[-0.075, 0], [-0.02, 0.06], [0.085, -0.07]];
    const across = (y, a, b, z) => [[a, y, z], [b, y, z]];

    const SPAN = 1.84;                   // how much of a plate a map covers
    // A plate: three thin sheets, a ruled face and four studs.
    function plate(tint, o = {}) {
        const b = new Bag(tint), n = o.cols ? [o.cols, o.lanes] : null;
        b.box(0, 0, -0.17, 2, 2, 0.045, { tone: 0, shade: false, lvl: -3 });
        b.box(0, 0, -0.11, 1.9, 1.9, 0.045, { tone: 1, shade: false, lvl: -2 });
        b.box(0, 0, -0.05, 2, 2, 0.05, { tone: 0, shade: false, lvl: -1 });
        const grid = [];
        // A map's plate is ruled into its own cells.
        if (n) for (const k of [0, 1]) for (let i = 1; i < n[k]; i++) {
            const t = -SPAN / 2 + SPAN * i / n[k];
            grid.push(k ? across(t, -0.94, 0.94, 0) : [[t, -0.94, 0], [t, 0.94, 0]]);
        }
        else for (let i = -4; i <= 4; i++) grid.push(across(i * 0.22, -0.94, 0.94, 0), across(i * 0.22, -0.94, 0.94, 0).map(([x, y, z]) => [y, x, z]));
        b.mark(TOP, grid, { ink: 0 });
        b.mark(TOP, [[[-0.94, -0.94, 0], [0.94, -0.94, 0], [0.94, 0.94, 0], [-0.94, 0.94, 0], [-0.94, -0.94, 0]]], { ink: o.bound ? 1 : 0, w: o.bound ? 1.6 : 1 });
        for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) b.drum(6, x * 0.9, y * 0.9, 0, 0.035, 0.03, { shade: false });
        return b.done();
    }
    // A sheet of writing lying at z, its lines across x.
    function sheets(b, x, y, n, rot, w = 0.34, d = 0.46) {
        for (let i = 0; i < n; i++) {
            const r = rot + ((i * 7) % 5 - 2) * 0.045;
            b.box(x, y, i * 0.03, w, d, 0.018, { rot: r, lvl: i * 0.01, shade: i === 0 });
            if (i < n - 1) continue;
            const c = Math.cos(r), s = Math.sin(r), z = i * 0.03 + 0.0185;
            const at = (u, v) => [x + u * w * c - v * d * s, y + u * w * s + v * d * c, z];
            b.mark(TOP, [[at(-0.36, -0.36), at(0.1, -0.36)]], { w: 2.4 });
            b.mark(TOP, [0.32, 0.22, 0.34, 0.28, 0.05].map((e, k) => [at(-0.36, -0.2 + k * 0.14), at(e, -0.2 + k * 0.14)]));
        }
    }
    function crate(b, x, y, z, s, o = {}) {
        const h = s / 2;
        b.box(x, y, z, s, s, s, o);
        const q = 0.74 * h, ink = o.tone === 2 ? -1 : 1;
        b.mark(PX, [[[x + h, y - q, z + h - q], [x + h, y + q, z + h - q], [x + h, y + q, z + h + q], [x + h, y - q, z + h + q], [x + h, y - q, z + h - q], [x + h, y + q, z + h + q]]], { ink });
        b.mark(PY, [[[x - q, y + h, z + h - q], [x + q, y + h, z + h - q], [x + q, y + h, z + h + q], [x - q, y + h, z + h + q], [x - q, y + h, z + h - q], [x + q, y + h, z + h + q]]], { ink });
        b.mark(TOP, [[[x - h, y, z + s], [x + h, y, z + s]]], { ink, w: 2 });
    }
    // A cell: a body cut from two hexagons, and arms that branch once.
    function cell(b, x, y, r, o = {}) {
        const z = 0.34, tone = o.tone === undefined ? 1 : o.tone;
        b.drum(6, x, y, z - r * 0.8, r * 0.55, r * 0.8, { k: 1.82, tone, lvl: 1, shade: false });
        b.drum(6, x, y, z, r, r * 0.75, { k: 0.5, tone, lvl: 2 });
        (o.arms || []).forEach(([a, len, up]) => {
            const c = Math.cos(a), s = Math.sin(a), p = [x + c * r * 0.8, y + s * r * 0.8, z];
            const m = [x + c * (r + len * 0.55), y + s * (r + len * 0.55), z + up * 0.6], t = 0.055;
            b.beam(p, m, t, { t2: 0.034, tone, lvl: 1 });
            for (const k of [-0.5, 0.45]) {
                b.beam(m, [m[0] + Math.cos(a + k) * len * 0.55, m[1] + Math.sin(a + k) * len * 0.55, z + up * (1 + k * 0.5)], 0.03, { t2: 0.008, tone, lvl: 1 });
            }
        });
        b.cast([[x - r, y - r], [x + r, y - r], [x + r, y + r], [x - r, y + r]], 0, 0.2);
        for (const a of [0.6, 2.7, 4.8]) b.beam([x, y, z - r * 0.4], [x + Math.cos(a) * r * 1.5, y + Math.sin(a) * r * 1.5, 0], 0.035, { t2: 0.012, tone });
    }
    function robot(b, x, y, z = 0, o = {}) {
        b.group(x, y);
        const box = (dx, dy, dz, w, d, h, p = {}) => b.box(x + dx, y + dy, z + dz, w, d, h, { shade: false, ...o, ...p });
        for (const s of [-1, 1]) box(s * 0.085, 0, 0, 0.07, 0.22, 0.08, { tone: 1 });
        b.cast([[x - 0.14, y - 0.12], [x + 0.14, y - 0.12], [x + 0.14, y + 0.12], [x - 0.14, y + 0.12]], 0, 0.3);
        box(0, 0, 0.08, 0.26, 0.2, 0.2, { tone: 2, lvl: 1 });
        b.mark(PY, [across(y + 0.1, x - 0.07, x + 0.07, z + 0.14), across(y + 0.1, x - 0.07, x + 0.07, z + 0.19)], { ink: -1 });
        box(0, 0, 0.29, 0.2, 0.17, 0.13, { tone: 2, lvl: 2 });
        for (const [n, f] of [[PY, (u, v) => [x + u, y + 0.085, z + v]], [PX, (u, v) => [x + 0.1, y + u * 0.8, z + v]]]) {
            b.mark(n, [-1, 1].map(s => [f(s * 0.045 - 0.018, 0.34), f(s * 0.045 + 0.018, 0.34), f(s * 0.045 + 0.018, 0.375), f(s * 0.045 - 0.018, 0.375)]), { ink: -1, fill: true });
        }
        b.beam([x, y, z + 0.42], [x, y, z + 0.5], 0.018, { lvl: 3, ...o });
        b.drum(6, x, y, z + 0.5, 0.028, 0.04, { lvl: 4, tone: 2, shade: false, ...o });
        b.group();
    }
    // A step on a plan: a low block with a line or two on it.
    function step(b, x, y, o = {}) {
        const s = o.s || 0.3, h = 0.11, z = o.z || 0;
        b.box(x, y, z, s * 1.1, s * 1.1, 0.03, { ...o, tone: o.tone === 0 ? 0 : 1 });
        b.box(x, y, z + 0.03, s, s, h, { ...o, shade: false, lvl: 0.1 });
        if (o.tone === 0) return;
        b.mark(TOP, [facing(x, y, z + h + 0.031, TICK.map(q => q.map(e => e * s * 4)))], { ink: o.tone === 2 ? -1 : 1, w: 2 });
    }
    const link = (b, p, q, o = {}) => b.beam([...p, 0.09], [...q, 0.09], o.t || 0.045, { lvl: -0.1, ...o });
    const ring = (n, x, y, z, r) => Array.from({ length: n + 1 }, (_, i) => { const a = (i + 0.5) / n * Math.PI * 2; return [x + r * Math.cos(a), y + r * Math.sin(a), z]; });

    // ── Stage 4: the stack ──
    function collect() {
        const b = new Bag('bio');
        // Three stores, each in tiers.
        for (const [x, y, n] of [[-0.66, 0.62, 3], [-0.3, 0.72, 2], [-0.66, 0.2, 2], [-0.6, -0.6, 3]]) {
            for (let i = 0; i < n; i++) {
                b.drum(12, x, y, i * 0.125, 0.165, 0.105, { lvl: i, shade: i === 0, tone: i === n - 1 ? 2 : 1 });
                b.mark(TOP, [ring(12, x, y, i * 0.125 + 0.106, 0.12)], { ink: i === n - 1 ? -1 : 1 });
            }
        }
        sheets(b, 0.12, 0.66, 7, 0.1);
        sheets(b, 0.6, 0.62, 4, -0.25);
        sheets(b, 0.12, -0.5, 6, 0.3);
        b.group(0.72, 0);
        crate(b, 0.72, 0.12, 0, 0.27);
        crate(b, 0.72, -0.2, 0, 0.25);
        crate(b, 0.71, -0.04, 0.27, 0.2, { lvl: 2, tone: 2, shade: false });
        b.group();
        crate(b, 0.4, -0.05, 0, 0.2);
        crate(b, 0.74, -0.66, 0, 0.3, { tone: 2 });
        // Loose records still to pick up.
        [[0.34, 0.3], [-0.1, 0.34], [0.86, 0.36], [-0.36, 0.4], [0.42, -0.4], [0.4, -0.76], [0.05, 0.1], [-0.3, -0.2], [0.34, 0.86], [-0.88, -0.1]]
            .forEach(([x, y], i) => b.box(x, y, 0, 0.1, 0.075, 0.03, { rot: i * 0.7, tone: i % 3 ? 1 : 2 }));
        return b.done();
    }
    function structure() {
        const b = new Bag('mid');
        b.group(0, 0);
        const at = [[-0.76, 0.7, 0.1], [-0.34, 0.76, 0.24], [-0.5, 0.28, 0.32], [0.04, 0.5, 0.14], [0.36, 0.78, 0.22], [0.74, 0.72, 0.1], [0.42, 0.24, 0.34],
            [0.78, 0.24, 0.16], [0.6, -0.26, 0.28], [0.8, -0.66, 0.12], [0.24, -0.5, 0.26], [-0.1, 0, 0.3], [-0.62, -0.3, 0.2], [-0.3, -0.7, 0.14]];
        const joins = [[0, 1], [0, 2], [1, 3], [2, 3], [3, 4], [4, 5], [3, 6], [5, 7], [6, 7], [6, 8], [7, 8], [8, 9], [8, 10], [2, 11], [6, 11], [10, 11], [11, 12], [10, 13], [12, 13], [2, 12]];
        joins.forEach(([i, j]) => b.beam(at[i], at[j], 0.032, { lvl: 1 }));
        at.forEach(([x, y, z], i) => {
            b.drum(6, x, y, 0, 0.085, 0.022);
            b.beam([x, y, 0.02], [x, y, z - 0.05], 0.03);
            b.drum(6, x, y, z - 0.055, 0.082, 0.11, { lvl: 1.5, shade: false, tone: i % 4 === 2 ? 2 : 1 });
            b.mark(TOP, [ring(6, x, y, z + 0.056, 0.045)], { ink: i % 4 === 2 ? -1 : 1 });
        });
        // Where each kept record is filed: its row in the index below.
        const row = (x, y) => b.box(x, y, 0, 0.13, 0.05, 0.02, { shade: false });
        for (let i = 0; i < 5; i++) { row(-0.02 + i * 0.17, 0.95 - 0.04); b.box(0.94, -0.44 + i * 0.16, 0, 0.05, 0.12, 0.02, { shade: false }); }
        b.flow([at[0], at[1], at[3], at[4], at[5]]).flow([at[9], at[8], at[6], at[3]], 'd1');
        return b.done();
    }
    function check() {
        const b = new Bag('mid');
        b.group(0, 0);
        for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) {
            const x = -0.75 + i * 0.3, y = -0.75 + j * 0.3, bad = (i === 4 && j === 5) || (i === 1 && j === 2) || (i === 5 && j === 1);
            const h = bad ? 0.13 : 0.05, z = h + 0.001;
            b.box(x, y, 0, 0.24, 0.24, h, { tone: bad ? 2 : 1 });
            if (bad) b.mark(TOP, [[[x - 0.07, y, z], [x + 0.07, y, z]], [[x, y - 0.07, z], [x, y + 0.07, z]]], { ink: -1, w: 2.2 });
            else b.mark(TOP, [facing(x, y, z, TICK)], { w: 1.8 });
        }
        // The arch that reads them, on rails; it moves (`mv`).
        for (const s of [-1, 1]) {
            b.box(0, s * 0.945, 0, 1.9, 0.03, 0.025, { shade: false, lvl: -0.5 });
            b.box(0, s * 0.945, 0.02, 0.16, 0.07, 0.07, { mv: 1, lvl: s > 0 ? 3 : 0, shade: false });
            b.box(0, s * 0.945, 0.09, 0.07, 0.05, 0.3, { mv: 1, lvl: s > 0 ? 3 : 0, shade: false });
        }
        b.box(0, 0, 0.39, 0.13, 1.96, 0.08, { mv: 1, lvl: 4, shade: false, tone: 2 });
        b.mark(PX, Array.from({ length: 9 }, (_, i) => [[0.066, -0.8 + i * 0.2, 0.41], [0.066, -0.72 + i * 0.2, 0.41], [0.066, -0.72 + i * 0.2, 0.45], [0.066, -0.8 + i * 0.2, 0.45]]), { ink: -1, fill: true });
        b.wire([[[0, -0.9, 0.06], [0, 0.9, 0.06]]], { mv: 1, lvl: 2, w: 2 });
        b.wire(Array.from({ length: 13 }, (_, i) => [[0, -0.84 + i * 0.14, 0.39], [0, -0.84 + i * 0.14, 0.06]]), { mv: 1, lvl: 2, ink: 0 });
        return b.done();
    }
    function law() {
        const b = new Bag('ai'), X = -0.14, Y = -0.2;
        b.group(X, Y);
        for (let i = 0; i < 3; i++) b.box(X, Y, i * 0.05, 1.46 - i * 0.12, 1.1 - i * 0.12, 0.05, { lvl: -1 + i * 0.1, shade: i === 0 });
        b.box(X, Y, 0.15, 0.82, 0.5, 0.42, { lvl: 0, shade: false });
        const x1 = X + 0.411, y1 = Y + 0.251;
        b.mark(PX, [[[x1, Y - 0.09, 0.15], [x1, Y - 0.09, 0.42], [x1, Y + 0.09, 0.42], [x1, Y + 0.09, 0.15]]], { ink: 1, fill: true });
        b.mark(PY, [-0.25, 0, 0.25].map(d => [[X + d - 0.06, y1, 0.27], [X + d - 0.06, y1, 0.45], [X + d + 0.06, y1, 0.45], [X + d + 0.06, y1, 0.27]]), { fill: true });
        const post = (x, y) => {
            b.box(x, y, 0.15, 0.1, 0.1, 0.03, { shade: false });
            b.drum(8, x, y, 0.18, 0.038, 0.36, { shade: false, lvl: 0.1, k: 0.86 });
            b.box(x, y, 0.54, 0.1, 0.1, 0.03, { shade: false, lvl: 0.2 });
        };
        for (let i = 0; i < 7; i++) for (const s of [-1, 1]) post(X - 0.54 + i * 0.18, Y + s * 0.37);
        for (let j = 1; j < 5; j++) for (const s of [-1, 1]) post(X + s * 0.54, Y - 0.37 + j * 0.148);
        b.box(X, Y, 0.57, 1.24, 0.9, 0.08, { lvl: 5, shade: false });
        b.mark(PY, Array.from({ length: 12 }, (_, i) => [[X - 0.55 + i * 0.1, Y + 0.451, 0.585], [X - 0.55 + i * 0.1, Y + 0.451, 0.635]]));
        b.mark(PX, Array.from({ length: 8 }, (_, i) => [[X + 0.621, Y - 0.36 + i * 0.103, 0.585], [X + 0.621, Y - 0.36 + i * 0.103, 0.635]]));
        b.gable(X, Y, 0.65, 1.32, 0.98, 0.24, { lvl: 6, tone: 1 });
        const g = X + 0.661;
        b.mark(PX, [[[g, Y - 0.32, 0.69], [g, Y + 0.32, 0.69], [g, Y, 0.84], [g, Y - 0.32, 0.69]]], { w: 1.6 });
        const slope = (t) => [Y + 0.49 * (1 - t), 0.65 + 0.24 * t + 0.002];
        b.mark([0, 0.44, 0.9], [0.25, 0.5, 0.75].map(t => [[X - 0.66, ...slope(t)], [X + 0.66, ...slope(t)]]));
        // Volumes, and the page being read.
        b.group();
        [[0.36, 0.25, 0.1], [0.33, 0.23, 0.22], [0.34, 0.24, -0.06]].forEach(([w, d, r], i) => {
            b.box(-0.62, 0.72, i * 0.075, w, d, 0.068, { rot: r, lvl: i * 0.1, tone: i === 1 ? 2 : 1, shade: i === 0 });
        });
        sheets(b, 0.02, 0.7, 5, -0.5, 0.3, 0.42);
        b.group(0.74, 0.6);
        b.drum(8, 0.74, 0.6, 0, 0.13, 0.05);
        b.drum(8, 0.74, 0.6, 0.05, 0.1, 0.04, { lvl: 1, shade: false });
        b.beam([0.6, 0.76, 0.2], [0.88, 0.44, 0.2], 0.12, { lvl: 3, tone: 2 });
        b.beam([0.74, 0.6, 0.2], [0.5, 0.36, 0.27], 0.035, { lvl: 2 });
        return b.done();
    }
    function finance() {
        const b = new Bag('ai'), N = 7;
        const h = (i, j) => 0.07 + 0.5 * Math.pow((N - 1 - j) / (N - 1), 1.3) * (0.42 + 0.58 * i / (N - 1)) * (0.82 + 0.18 * Math.sin(i * 1.3 + j * 1.7));
        for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
            const x = -0.8 + i * 0.2, y = -0.8 + j * 0.2, z = h(i, j);
            b.box(x, y, 0, 0.145, 0.145, z, { tone: j === 3 ? 2 : 1 });
            const fl = [];
            for (let q = 0.07; q < z - 0.03; q += 0.075) fl.push(q);
            b.mark(PX, fl.map(q => [[x + 0.0726, y - 0.05, q], [x + 0.0726, y + 0.05, q]]), { ink: j === 3 ? -1 : 0 });
            b.mark(PY, fl.map(q => across(y + 0.0726, x - 0.05, x + 0.05, q)), { ink: j === 3 ? -1 : 0 });
        }
        // Coins, and the account they are entered in.
        [[0.78, -0.62, 7], [0.78, -0.3, 5], [0.8, 0.02, 3], [0.62, 0.74, 4], [0.84, 0.5, 6]].forEach(([x, y, n]) => {
            for (let i = 0; i < n; i++) b.drum(12, x, y, i * 0.042, 0.115, 0.034, { lvl: i * 0.01, shade: i === 0, tone: i === n - 1 ? 2 : 1 });
            b.mark(TOP, [ring(12, x, y, (n - 1) * 0.042 + 0.035, 0.075)], { ink: -1 });
        });
        b.box(-0.3, 0.76, 0, 1.06, 0.34, 0.04);
        b.mark(TOP, [0.66, 0.73, 0.8, 0.87].map(y => across(y, -0.78, 0.18, 0.041)), { ink: 0 });
        b.mark(TOP, [-0.56, -0.3, -0.06].map(x => [[x, 0.61, 0.041], [x, 0.91, 0.041]]));
        const t = Array.from({ length: N }, (_, i) => [-0.8 + i * 0.2, -0.2, h(i, 3) + 0.13]);
        for (let i = 1; i < N; i++) b.beam(t[i - 1], t[i], 0.022, { lvl: 0.05, tone: 2 });
        t.forEach(([x, y, z]) => b.drum(6, x, y, z - 0.03, 0.036, 0.06, { lvl: 0.06, shade: false }));
        b.flow(t);
        return b.done();
    }
    function medicine() {
        const b = new Bag('ai'), N = 12, X = -0.42, Y = -0.3, Z = 0.44;
        // The scanner: a ring of twelve blocks, and the table that runs through it.
        const at = (i, r) => { const a = (i + 0.5) / N * Math.PI * 2; return [Y + r * Math.cos(a), Z + r * Math.sin(a)]; };
        b.group(X, Y);
        b.box(X, Y, 0, 0.42, 0.86, 0.06);
        for (let i = 0; i < N; i++) {
            const [p, q, r, s] = [at(i, 0.25), at(i, 0.4), at(i + 1, 0.4), at(i + 1, 0.25)];
            const f = [p, q, r, s], x0 = X - 0.15, x1 = X + 0.15;
            b.solid([f.map(e => [x0, ...e]), f.map(e => [x1, ...e]), ...f.map((e, k) => [[x0, ...e], [x1, ...e], [x1, ...f[(k + 1) % 4]], [x0, ...f[(k + 1) % 4]]])], { lvl: 0.5, tone: i % 3 === 0 ? 2 : 1 });
        }
        for (let i = 0; i < 6; i++) {
            const x = -0.78 + i * 0.2;
            b.box(x, Y, 0.3, 0.2, 0.26, 0.04, { lvl: x > X ? 0.6 : 0.4, shade: false });
            if (x > X + 0.1) b.box(x, Y, 0.34, 0.17, 0.16 + 0.03 * (i % 2), 0.07, { lvl: 0.7, shade: false, k: 0.8 });
        }
        b.box(0.1, Y, 0, 0.3, 0.16, 0.3, { lvl: 0.45 });
        b.group();
        // What it returns: one slice after another.
        [[0.17, 0], [0.225, 1], [0.255, 2], [0.26, 3], [0.245, 4], [0.2, 5], [0.13, 6]].forEach(([r, i]) => {
            const z = 0.03 + i * 0.085, on = i === 3;
            b.drum(12, 0.42, 0.62, z, r, 0.026, { lvl: 1 + i * 0.1, shade: i === 0, tone: on ? 2 : 1 });
            b.mark(TOP, [ring(12, 0.42, 0.62, z + 0.027, r * 0.76), [[0.42 - r * 0.5, 0.62, z + 0.027], [0.42 + r * 0.5, 0.62, z + 0.027]],
                ...[-1, 1].map(s => ring(6, 0.42, 0.62 + s * r * 0.36, z + 0.027, r * 0.2))], { ink: on ? -1 : 1 });
        });
        // The screen beside it, with a pulse on both faces.
        b.box(-0.5, 0.7, 0, 0.3, 0.2, 0.03);
        b.box(-0.5, 0.7, 0.03, 0.05, 0.05, 0.12, { shade: false, lvl: 0.1 });
        b.box(-0.5, 0.7, 0.15, 0.68, 0.05, 0.4, { lvl: 0.2, shade: false });
        const beat = [[0, 0], [0.18, 0], [0.24, 0.05], [0.3, 0], [0.36, 0], [0.4, 0.14], [0.45, -0.09], [0.49, 0], [0.62, 0], [0.69, 0.06], [0.75, 0], [1, 0]].map(([u, v]) => [-0.8 + u * 0.6, 0.726, 0.36 + v]);
        b.mark(PY, [[[-0.81, 0.7255, 0.18], [-0.19, 0.7255, 0.18], [-0.19, 0.7255, 0.52], [-0.81, 0.7255, 0.52]]], { ink: -1, fill: true });
        b.mark(PY, [0.24, 0.3, 0.36, 0.42, 0.48].map(z => across(0.726, -0.8, -0.2, z)), { ink: 0 });
        b.mark(PY, [beat], { w: 2.2 });
        b.box(0.8, -0.62, 0, 0.26, 0.4, 0.28);
        b.mark(TOP, [[[0.77, -0.72, 0.281], [0.83, -0.72, 0.281], [0.83, -0.65, 0.281], [0.9, -0.65, 0.281], [0.9, -0.59, 0.281], [0.83, -0.59, 0.281], [0.83, -0.52, 0.281], [0.77, -0.52, 0.281], [0.77, -0.59, 0.281], [0.7, -0.59, 0.281], [0.7, -0.65, 0.281], [0.77, -0.65, 0.281]]], { fill: true });
        b.flow(beat);
        return b.done();
    }
    function speech() {
        const b = new Bag('ai'), NX = 15, NY = 8;
        // A voice as the machine keeps it: time one way, pitch the other.
        const loud = (i) => 0.25 + 0.75 * Math.abs(Math.sin(i * 0.62 + 0.4)) * (i % 7 === 5 ? 0.25 : 1);
        for (let i = 0; i < NX; i++) for (let j = 0; j < NY; j++) {
            const f1 = 1.4 + Math.sin(i * 0.5), f2 = 5 + 1.5 * Math.sin(i * 0.37 + 1);
            const e = Math.exp(-((j - f1) ** 2) / 1.1) + 0.7 * Math.exp(-((j - f2) ** 2) / 0.9), z = 0.03 + 0.44 * loud(i) * e;
            b.box(-0.86 + i * 0.122, -0.84 + j * 0.13, 0, 0.09, 0.098, z, { tone: e * loud(i) > 0.62 ? 2 : 1 });
        }
        b.group(-0.3, 0.5);
        // And as it was heard: one wave, standing along the edge.
        for (let i = 0; i < 22; i++) {
            const a = 0.03 + 0.11 * loud(i * 0.68) * (0.55 + 0.45 * Math.abs(Math.sin(i * 1.9)));
            b.box(-0.86 + i * 0.053, 0.5, 0.17 - a, 0.028, 0.05, a * 2, { shade: false, lvl: 0.1 });
        }
        b.box(-0.3, 0.5, 0, 1.24, 0.09, 0.02);
        b.group();
        // The microphone.
        const mx = 0.6, my = 0.62;
        b.drum(12, mx, my, 0, 0.2, 0.035);
        b.drum(12, mx, my, 0.035, 0.13, 0.03, { lvl: 1, shade: false });
        b.drum(8, mx, my, 0.065, 0.026, 0.25, { lvl: 2, shade: false });
        b.drum(10, mx, my, 0.3, 0.07, 0.09, { lvl: 3, shade: false, k: 1.75 });
        b.drum(10, mx, my, 0.39, 0.1225, 0.045, { lvl: 4, shade: false, tone: 2 });
        b.drum(10, mx, my, 0.435, 0.1225, 0.1, { lvl: 5, shade: false });
        b.drum(10, mx, my, 0.535, 0.1225, 0.085, { lvl: 6, shade: false, k: 0.62 });
        b.mark(TOP, [ring(10, mx, my, 0.621, 0.04)]);
        sheets(b, -0.3, 0.77, 3, 1.5, 0.24, 0.6);
        return b.done();
    }

    // ── Stage 2: one connection, three times ──
    const ARMS = [[2.6, 0.34, 0.12], [3.7, 0.4, -0.12], [4.9, 0.34, 0.1], [1.35, 0.3, -0.16]];
    const FROM = [-0.38, 0.64], TO = [0.64, -0.38];
    function pair(far, act) {
        const b = new Bag('bio').group(0, 0);
        // The others round them, low and faint.
        const near = [[-0.8, 0.1], [-0.62, -0.42], [-0.24, -0.76], [0.2, -0.8], [-0.3, -0.2], [0.72, 0.36], [0.42, 0.74], [0.8, 0.8], [0.12, 0.82], [0.84, 0.02]];
        near.forEach(([x, y], i) => {
            b.drum(6, x, y, 0, 0.055 + (i % 3) * 0.012, 0.05 + (i % 2) * 0.03, { lvl: -1, k: 0.7 });
            for (const a of [0.5, 2.4, 4.3]) b.beam([x, y, 0.03], [x + Math.cos(a + i) * 0.15, y + Math.sin(a + i) * 0.15, 0.01], 0.024, { t2: 0.006, lvl: -1.5 });
        });
        b.wire([[0, 1], [1, 2], [2, 3], [1, 4], [4, 3], [5, 6], [6, 7], [5, 7], [6, 8], [5, 9], [0, 4]].map(q => q.map(i => [...near[i], 0.012])), { ink: 0, lvl: -2 });
        cell(b, ...FROM, 0.2, { arms: ARMS.map(([a, l, u]) => [a - 0.6, l, u]), tone: 2 });
        cell(b, ...TO, 0.2, { arms: ARMS.map(([a, l, u]) => [a + Math.PI - 0.9, l, u]), tone: far });
        const at = (t, z = 0.34) => [FROM[0] + (TO[0] - FROM[0]) * t, FROM[1] + (TO[1] - FROM[1]) * t, z];
        act(b, at);
        return b.done();
    }
    // The fibre, and the sheath round it: `t` thick, in the stretches given.
    function fibre(b, at, t, runs, tone) {
        b.beam(at(0.16), at(0.84), 0.04, { lvl: 1.2 });
        runs.forEach(([p, q]) => {
            b.beam(at(p), at(q), t, { lvl: 1.4, tone });
            const m = at((p + q) / 2, 0);
            b.cast([[m[0] - 0.05, m[1]], [m[0], m[1] - 0.05], [m[0] + 0.05, m[1]], [m[0], m[1] + 0.05]], 0, 0.2);
        });
    }
    const repetition = () => pair(1, (b, at) => {
        fibre(b, at, 0.085, [[0.26, 0.34], [0.46, 0.54], [0.66, 0.74]], 1);
        b.flow([at(0.18, 0.37), at(0.82, 0.37)]).flow([at(0.18, 0.37), at(0.82, 0.37)], 'd1');
    });
    const strength = () => pair(2, (b, at) => {
        fibre(b, at, 0.2, [[0.21, 0.33], [0.35, 0.49], [0.51, 0.65], [0.67, 0.79]], 2);
        b.flow([at(0.18, 0.46), at(0.82, 0.46)]);
    });
    const decay = () => pair(0, (b, at) => {
        b.beam(at(0.16), at(0.3), 0.04, { t2: 0.01, lvl: 1.2 });
        b.beam(at(0.84), at(0.76), 0.03, { t2: 0.008, tone: 0, lvl: 1.2 });
        // What is left of it, where it fell.
        [[0.36, 0.05, 0.3], [0.45, -0.07, 1.2], [0.52, 0.06, 2.1], [0.6, -0.03, 0.8], [0.68, 0.08, 1.7]].forEach(([t, off, rot], i) => {
            const [x, y] = at(t);
            b.box(x + off, y + off, 0, 0.11 - i * 0.012, 0.05, 0.045 - i * 0.005, { rot, tone: i < 2 ? 1 : 0 });
        });
        b.wire([[at(0.32), at(0.74)]], { lvl: 1.1, ink: 0 });
    });

    // ── Stage 6: the plan above, the work below ──
    const LINE = [-0.6, -0.2, 0.2, 0.6];
    function planned() {
        const b = new Bag('bio');
        LINE.forEach((x, i) => {
            step(b, x, 0.1, { tone: 2, s: 0.23 });
            if (i) link(b, [LINE[i - 1] + 0.1, 0.1], [x - 0.1, 0.1], { t: 0.06, tone: 2 });
        });
        sheets(b, 0.5, 0.66, 3, 1.5, 0.3, 0.44);
        b.flow([[-0.6, 0.1, 0.17], [0.6, 0.1, 0.17]]);
        return b.done();
    }
    function conveyor() {
        const b = new Bag('ai');
        b.group(0, 0.3);
        for (const x of [-0.8, -0.27, 0.27, 0.8]) for (const y of [0.16, 0.44]) b.box(x, y, 0, 0.06, 0.06, 0.12, { lvl: -2 });
        b.box(0, 0.3, 0.12, 1.86, 0.4, 0.06, { lvl: -1 });
        b.mark(TOP, Array.from({ length: 19 }, (_, i) => [[-0.86 + i * 0.095, 0.13, 0.181], [-0.86 + i * 0.095, 0.47, 0.181]]), { ink: 0 });
        b.mark(PY, Array.from({ length: 10 }, (_, i) => ring(6, 0, 0, 0, 0.022).map(([u, v]) => [-0.8 + i * 0.178 + u, 0.501, 0.15 + v])));
        LINE.forEach((x, i) => {
            b.box(x, 0.02, 0, 0.12, 0.1, 0.5, { lvl: 0 });
            b.box(x, 0.16, 0.44, 0.1, 0.3, 0.07, { lvl: 3, shade: false });
            b.beam([x, 0.3, 0.45], [x, 0.3, 0.36], 0.05, { lvl: 2.5 });
            crate(b, x, 0.3, 0.18, 0.12 + i * 0.015, { lvl: 1, tone: 2, shade: false });
        });
        b.group();
        crate(b, 0.62, 0.76, 0, 0.2, { tone: 2 });
        crate(b, 0.34, 0.8, 0, 0.2, { tone: 2 });
        b.flow([[-0.9, 0.52, 0.18], [0.9, 0.52, 0.18]]);
        return b.done();
    }
    // Two slabs facing the reader: a question and what came back.
    function talk() {
        const b = new Bag('ai');
        const slab = (x, y, w, h, o, lines) => {
            b.group(x, y);
            b.box(x, y, 0.1, w, 0.09, h, { ...o, lvl: 1 });
            b.beam([x + o.tail * w * 0.3, y, 0.11], [x + o.tail * w * 0.42, y, 0], 0.09, { ...o, t2: 0.015, lvl: 0 });
            const f = y + 0.0455;
            b.last = b.solids[b.solids.length - 2];
            lines.forEach(([u, v], i) => {
                b.wire([[[x - w * 0.38, f, 0.1 + h * (0.78 - i * 0.2)], [x - w * 0.38 + w * 0.76 * u, f, 0.1 + h * (0.78 - i * 0.2)]]], { ink: -1, w: v, lvl: 2, tint: o.tint });
            });
            b.group();
        };
        slab(-0.3, -0.42, 1.1, 0.5, { tint: 'bio', tone: 2, tail: -1 }, [[0.9, 2.6], [0.6, 2.6]]);
        slab(0.2, 0.34, 1.2, 0.56, { tone: 2, tail: 1 }, [[1, 2.2], [0.86, 2.2], [0.95, 2.2], [0.5, 2.2]]);
        b.box(-0.62, 0.72, 0, 0.6, 0.26, 0.04);
        for (let i = 0; i < 6; i++) for (let j = 0; j < 3; j++) b.box(-0.84 + i * 0.088, 0.65 + j * 0.07, 0.04, 0.062, 0.048, 0.025, { lvl: 1, shade: false, tone: i === 5 && j === 2 ? 2 : 1 });
        b.flow([[-0.8, -0.36, 0.63], [0.2, -0.36, 0.63]]).flow([[-0.36, 0.4, 0.69], [0.76, 0.4, 0.69]], 'late');
        return b.done();
    }
    // The bounds are a wall someone else put up; inside it, the route is its own.
    function bounded() {
        const b = new Bag('ai'), W = { tint: 'bio', tone: 2 };
        for (const s of [-1, 1]) {
            b.group(0, s * 0.9).box(0, s * 0.9, 0, 1.86, 0.05, 0.12, W);
            b.group(s * 0.9, 0).box(s * 0.9, 0, 0, 0.05, 1.76, 0.12, W);
        }
        b.group();
        for (const x of [-1, 1]) for (const y of [-1, 1]) b.group(x * 0.92, y * 0.92).box(x * 0.9, y * 0.9, 0, 0.1, 0.1, 0.18, W);
        b.group();
        const at = [[-0.6, 0.3], [-0.2, -0.4], [-0.1, 0.55], [0.3, 0.1], [0.62, -0.46], [0.62, 0.56]];
        [[0, 1, 0], [1, 3, 0], [1, 4, 0], [0, 2, 1], [2, 3, 1], [3, 5, 1], [4, 3, 0]].forEach(([i, j, on]) => link(b, at[i], at[j], { tone: on ? 2 : 0, t: on ? 0.055 : 0.03 }));
        at.forEach(([x, y], i) => step(b, x, y, { s: 0.23, tone: i === 1 || i === 4 ? 0 : i === 5 ? 2 : 1 }));
        b.flow([0, 2, 3, 5].map(i => [...at[i], 0.16]));
        return b.done();
    }
    function errand() {
        const b = new Bag('ai');
        const tiles = [[-0.7, 0.62], [-0.44, 0.7], [-0.18, 0.62], [0.06, 0.48], [0.3, 0.38]];
        tiles.forEach(([x, y], i) => b.box(x, y, 0, 0.19, 0.19, 0.03, { rot: i * 0.2, tone: i < 2 ? 2 : 1 }));
        robot(b, -0.18, 0.62, 0.03);
        // The goal: rings, and a flag on them.
        b.group(0.66, 0.28);
        [[0.27, 0], [0.19, 1], [0.11, 2]].forEach(([r, i]) => b.drum(12, 0.66, 0.28, i * 0.035, r, 0.035, { lvl: i, shade: i === 0, tone: i % 2 ? 2 : 1 }));
        b.beam([0.66, 0.28, 0.1], [0.66, 0.28, 0.62], 0.03, { lvl: 3 });
        b.solid([[[0.66, 0.29, 0.62], [0.66, 0.29, 0.42], [0.94, 0.29, 0.52]], [[0.66, 0.27, 0.62], [0.66, 0.27, 0.42], [0.94, 0.27, 0.52]]], { lvl: 4, tone: 2, tint: 'bio' });
        b.group();
        crate(b, 0.16, 0.82, 0, 0.17);
        crate(b, 0.72, -0.3, 0, 0.22);
        crate(b, -0.8, 0.1, 0, 0.2);
        b.flow([...tiles, [0.66, 0.28]].map(([x, y]) => [x, y, 0.05]), 'd1');
        return b.done();
    }
    // Its own plan, still being drawn: built blocks, and the frame of the next.
    function redrawn() {
        const b = new Bag('ai'), at = [[-0.55, 0.45], [-0.45, -0.35], [0.2, -0.5], [0.15, 0.35]];
        at.forEach((p, i) => { step(b, ...p, { s: 0.28, tone: i === 3 ? 2 : 1 }); link(b, p, at[(i + 1) % 4], { tone: 2 }); });
        link(b, at[3], [0.66, 0.5], { t: 0.03 });
        const [x, y, h, z] = [0.68, 0.52, 0.17, 0.24];
        const base = [[x - h, y - h], [x + h, y - h], [x + h, y + h], [x - h, y + h]];
        b.group(x, y);
        base.forEach((p, i) => {
            const q = base[(i + 1) % 4];
            for (const e of [0.015, z]) b.beam([...p, e], [...q, e], 0.026, { lvl: e > 0.1 ? 2 : 0, tone: 2 });
            b.beam([...p, 0], [...p, z], 0.026, { lvl: 1, tone: 2 });
        });
        b.group();
        b.flow([...at, at[0]].map(p => [...p, 0.17]));
        return b.done();
    }
    // It works, checks the work, and sends back what fails.
    function workshop() {
        const b = new Bag('ai');
        b.box(-0.5, 0.42, 0, 0.62, 0.4, 0.12);
        b.mark(PY, [-0.66, -0.5, -0.34].map(x => [[x, 0.621, 0.02], [x, 0.621, 0.1]]));
        b.group(-0.5, 0.42);
        crate(b, -0.42, 0.44, 0.12, 0.2, { lvl: 1, tone: 2, shade: false });
        crate(b, -0.68, 0.44, 0.12, 0.13, { lvl: 1, shade: false });
        b.group();
        robot(b, 0.02, 0.55);
        // The gate everything has to go through.
        b.group(0.56, 0.42);
        for (const s of [-1, 1]) b.box(0.56, 0.42 + s * 0.27, 0, 0.12, 0.09, 0.46, { lvl: s });
        b.box(0.56, 0.42, 0.46, 0.14, 0.66, 0.09, { lvl: 3, tone: 2, shade: false });
        b.mark(PX, [[[0.631, 0.36, 0.5], [0.631, 0.41, 0.475], [0.631, 0.5, 0.54]]], { ink: -1, w: 2.4 });
        crate(b, 0.56, 0.42, 0, 0.2, { lvl: 0 });
        b.group();
        crate(b, 0.84, 0.72, 0, 0.17, { tone: 2 });
        crate(b, 0.8, -0.1, 0, 0.2, { tone: 2 });
        for (let i = 0; i < 5; i++) b.box(0.4 - i * 0.24, 0.88, 0, 0.13, 0.05, 0.02, { tone: 2 });
        b.flow([[0.6, 0.88, 0.04], [-0.66, 0.88, 0.04], [-0.8, 0.6, 0.04]], 'late');
        return b.done();
    }

    // What each scene is: its plates from the bottom up, and what can stand on
    // each. `gap` is the height between two of them.
    // ── The content pages' own ──
    function deck() {
        const b = new Bag('ai'), n = 6, w = 1.24, h = 0.72;
        for (let i = 0; i < n; i++) {
            const y = -0.62 + i * 0.23, x = (i % 2 - 0.5) * 0.05, front = i === n - 1, f = y + 0.0176, z = 0.05;
            for (const s of [-1, 1]) b.box(x + s * 0.4, y, 0, 0.16, 0.15, 0.05, { lvl: -1 });
            b.box(x, y, z, w, 0.035, h, { tone: front ? 2 : 1, lvl: 1 });
            const at = (u, v) => [x + u * w, f, z + v * h], ink = front ? -1 : 1;
            b.mark(PY, [[at(-0.4, 0.82), at(-0.02 - i * 0.03, 0.82)]], { ink, w: 3 });
            b.mark(PY, [0.66, 0.56, 0.46].map((v, k) => [at(-0.4, v), at(-0.06 - k * 0.06, v)]), { ink });
            b.mark(PY, [0.22, 0.34, 0.3, 0.48].map((v, k) => [at(0.1 + k * 0.08, 0.16), at(0.1 + k * 0.08, 0.16 + v), at(0.15 + k * 0.08, 0.16 + v), at(0.15 + k * 0.08, 0.16)]), { ink, fill: true });
            b.mark(PY, [[at(-0.4, 0.16), at(-0.12, 0.16)]], { ink });
        }
        sheets(b, -0.72, 0.8, 4, 1.2, 0.2, 0.28);
        b.flow([[-0.62, 0.78, 0.02], [0.66, 0.78, 0.02]]);
        return b.done();
    }
    // What is written, and the blocks it is made of.
    function code() {
        const b = new Bag('ai'), y = -0.34, w = 1.5, h = 0.92, z = 0.08, f = y + 0.041;
        for (const s of [-1, 1]) b.box(s * 0.5, y, 0, 0.14, 0.34, 0.08, { lvl: -1 });
        b.box(0, y, z, w, 0.08, h, { lvl: 1 });
        const at = (u, v) => [u * w, f, z + v * h];
        b.mark(PY, [[at(-0.47, 0.87), at(0.47, 0.87)]]);
        b.mark(PY, [-0.44, -0.4, -0.36].map(u => [at(u, 0.915), at(u + 0.02, 0.915), at(u + 0.02, 0.945), at(u, 0.945)]), { fill: true });
        [[0, 0.3], [1, 0.42], [2, 0.26], [2, 0.36], [1, 0.2], [1, 0.46], [2, 0.3], [0, 0.12]].forEach(([d, l], i) => {
            const v = 0.78 - i * 0.092, u = -0.34 + d * 0.07;
            b.mark(PY, [[at(-0.44, v), at(-0.41, v)]], { ink: 0, w: 2 });
            b.mark(PY, [[at(u, v), at(u + l * 0.4, v)]], { w: 3 });
            b.mark(PY, [[at(u + l * 0.4 + 0.03, v), at(u + l + 0.05, v)]], { w: 1.6 });
        });
        const brick = (x, d, k, lvl, tone) => {
            b.box(x, d, lvl * 0.13, 0.3, 0.3, 0.115, { lvl: lvl * 2, tone });
            for (const p of [-1, 1]) for (const q of [-1, 1]) b.drum(6, x + p * 0.075, d + q * 0.075, lvl * 0.13 + 0.115, 0.042, 0.03, { lvl: lvl * 2 + 1, shade: false, tone });
        };
        [[-0.6, 0.3, 1], [-0.24, 0.3, 2], [0.12, 0.3, 1], [0.52, 0.34, 3], [-0.42, 0.68, 1], [0.08, 0.7, 2], [0.52, 0.74, 1]].forEach(([x, d, n], i) => {
            b.group(x, d);
            for (let l = 0; l < n; l++) brick(x, d, i, l, l === n - 1 && i % 3 === 1 ? 2 : 1);
        });
        b.group();
        b.flow([[-0.72, 0.5, 0.02], [0.8, 0.52, 0.02]]).flow([[0.72, 0.9, 0.02], [0.72, 0.1, 0.02]], 'd1');
        return b.done();
    }
    function network() {
        const b = new Bag('mid'), sizes = [4, 5, 5, 3], at = [];
        b.group(0, 0);
        sizes.forEach((n, i) => at.push(Array.from({ length: n }, (_, j) => [-0.75 + i * 0.5, (j - (n - 1) / 2) * 0.38, 0.24 + 0.09 * Math.sin(i * 2.1 + j * 1.7)])));
        // Each to the nearest of the next layer.
        for (let i = 0; i < 3; i++) at[i].forEach((p, j) => at[i + 1].map((q, k) => [Math.abs(p[1] - q[1]), k]).sort((a, c) => a[0] - c[0]).slice(0, 3)
            .forEach(([, k], r) => b.beam(p, at[i + 1][k], r ? 0.016 : 0.032, { lvl: 1 })));
        at.forEach((l, i) => l.forEach(([x, y, z], j) => {
            const lit = (i * 2 + j) % 4 === 1;
            b.drum(6, x, y, 0, 0.09, 0.022);
            b.beam([x, y, 0.02], [x, y, z - 0.05], 0.03);
            b.drum(6, x, y, z - 0.06, 0.095, 0.12, { lvl: 1.5, shade: false, tone: lit ? 2 : 1 });
            b.mark(TOP, [ring(6, x, y, z + 0.061, 0.05)], { ink: lit ? -1 : 1 });
        }));
        b.flow([at[0][1], at[1][1], at[2][2], at[3][1]]).flow([at[0][3], at[1][4], at[2][3], at[3][2]], 'd1').flow([at[0][0], at[1][0], at[2][0], at[3][0]], 'd2');
        return b.done();
    }

    // ── A map: one block for each entry ──
    //
    // `cols` by `lanes` cells, and `items` of { col, lane, shape }, each cell's own
    // from the bottom up. Blocks are as large as lets the fullest cell stay low.
    // Worked out on both sides: the page asks which block is under the pointer.
    const SHAPES = {
        dataset: ['bio', (b, p, r, h, o) => { b.drum(8, p.x, p.y, p.z, r, h, o).mark(TOP, [ring(8, p.x, p.y, p.z + h + 0.001, r * 0.6)]); }],
        model: ['mid', (b, p, r, h, o) => { b.drum(6, p.x, p.y, p.z, r, h, { ...o, k: 0.8 }); }],
        code: ['ai', (b, p, r, h, o) => { b.box(p.x, p.y, p.z, r * 1.8, r * 1.8, h, o).mark(TOP, [[[p.x - r * 0.5, p.y, p.z + h + 0.001], [p.x + r * 0.5, p.y, p.z + h + 0.001]]]); }],
        pdf: ['deck', (b, p, r, h, o) => { b.box(p.x, p.y, p.z, r * 1.9, r * 1.5, h * 0.8, o).mark(TOP, [-0.4, 0, 0.4].map((d, i) => [[p.x - r * 0.6, p.y + d * r, p.z + h * 0.8 + 0.001], [p.x + r * (0.6 - i * 0.3), p.y + d * r, p.z + h * 0.8 + 0.001]])); }],
        article: ['text', (b, p, r, h, o) => { b.box(p.x, p.y, p.z, r * 1.4, r * 1.9, h * 0.8, o).mark(TOP, [-0.4, 0, 0.4].map((d, i) => [[p.x - r * 0.45, p.y + d * r, p.z + h * 0.8 + 0.001], [p.x + r * (0.45 - i * 0.2), p.y + d * r, p.z + h * 0.8 + 0.001]])); }],
    };
    function layMap({ cols, lanes, items }) {
        const cw = SPAN / cols, cd = SPAN / lanes, full = {}, n = {};
        items.forEach(p => { const k = p.col + ' ' + p.lane; full[k] = (full[k] || 0) + 1; });
        const most = Math.max(1, ...Object.values(full));
        let s = Math.min(cw, cd, 0.34) * 0.9, a, d, h;
        for (; ; s *= 0.96) {
            a = Math.floor(cw * 0.92 / s); d = Math.floor(cd * 0.92 / s); h = s * 0.52;
            if (Math.ceil(most / (a * d)) * h <= 0.62 || s < 0.05) break;
        }
        const blocks = items.map(p => {
            const k = p.col + ' ' + p.lane, i = n[k] = (n[k] || 0) + 1, at = (i - 1) % (a * d), up = Math.floor((i - 1) / (a * d));
            return {
                x: -SPAN / 2 + cw * (p.col + 0.5) + (Math.floor(at / d) - (a - 1) / 2) * s,
                y: -SPAN / 2 + cd * (p.lane + 0.5) + (at % d - (d - 1) / 2) * s,
                z: up * h, r: s * 0.46, h: h * 0.88, up, shape: p.shape,
            };
        });
        return { blocks };
    }
    function mapBag(data) {
        const b = new Bag('ai');
        for (const p of layMap(data).blocks) {
            const [tint, make] = SHAPES[p.shape] || SHAPES.article;
            make(b, p, p.r, p.h, { tint, lvl: p.up });
        }
        return b.done();
    }

    const SCENES = {
        map: { layers: [['ai']] },
        law: { top: 1.02, layers: [['ai', law]] },
        finance: { layers: [['ai', finance]] },
        medicine: { top: 0.85, layers: [['ai', medicine]] },
        speech: { layers: [['ai', speech]] },
        collect: { layers: [['bio', collect]] },
        structure: { layers: [['mid', structure]] },
        check: { top: 0.95, layers: [['mid', check]] },
        deck: { top: 0.86, layers: [['ai', deck]] },
        code: { top: 1.02, layers: [['ai', code]] },
        network: { layers: [['mid', network]] },
        stack: { gap: 0.86, layers: [['bio', collect], ['mid', structure], ['mid', check], ['ai', law, finance, medicine, speech]] },
        repetition: { layers: [['bio', repetition]] },
        strength: { layers: [['bio', strength]] },
        decay: { layers: [['bio', decay]] },
        automation: { gap: 0.98, layers: [['ai', conveyor], ['bio', planned]] },
        chatbot: { layers: [['ai', talk]] },
        agent: { gap: 0.98, layers: [['ai', errand], ['bio', bounded]] },
        agentic: { gap: 0.98, layers: [['ai', workshop], ['ai', redrawn]] },
    };

    // ── Placing ──
    //
    // Shared by both sides: the page asks which plate is under the pointer.
    const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
    const CORNERS = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    const spot = (f, x, y, z, c, s) => {
        const X = x * c - y * s, Y = x * s + y * c, k = EYE / (EYE - Y * CP - z * SP) * f.u;
        return [f.cx + X * k, f.cy + (Y * SP - z * CP) * k];
    };
    const quad = (f, i, c, s) => CORNERS.map(([x, y]) => spot(f, x, y, i * f.gap, c, s));
    const inside = (q, x, y) => {
        for (let k = 0; k < 4; k++) {
            const p = q[k], n = q[(k + 1) & 3];
            if ((n[0] - p[0]) * (y - p[1]) - (n[1] - p[1]) * (x - p[0]) < 0) return false;
        }
        return true;
    };
    // How far a scene reaches at every angle it can be turned to, at scale 1:
    // half its width, its top and its bottom. `top` is what stands on the last
    // plate, and `foot` how far the lowest hangs below its own face.
    function reach(gap, n, top, foot) {
        const f = { u: 1, cx: 0, cy: 0 }, d = Math.SQRT1_2, high = (n - 1) * gap;
        let x = 0, y0 = 1e9, y1 = -1e9;
        for (let a = 0; a < 8; a++) {
            const X = Math.cos(a * Math.PI / 4) * 1.414, Y = Math.sin(a * Math.PI / 4) * 1.414;
            for (const z of [-foot, high]) {
                const p = spot(f, X, Y, z, 1, 0);
                x = Math.max(x, Math.abs(p[0])); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]);
            }
        }
        y0 = Math.min(y0, spot(f, -0.35, -0.35, high + top, d, d)[1], spot(f, -1, -1, high + 0.2, d, d)[1]);
        return [x, y0, y1];
    }
    // As large as the box allows. `room` is
    // what the names down the right take, and `pad` how far the canvas runs on to
    // the left of the box, where a lifted plate goes.
    // A map brings its `blocks`, whose tallest may stand anywhere, and `side`, what
    // its two rows of names take: left, right and below.
    function fit(name, W, H, room, pad, blocks, side) {
        const def = SCENES[name], n = def.layers.length, gap = def.gap || 0, f = { gap, W, H, pad };
        let [x, y0, y1] = reach(gap, n, blocks ? 0.1 : def.top || (room ? 1.02 : n > 1 ? 0.32 : 0.72), 0.17);
        const [l, r, b] = side || [0, 0, 0];
        for (const p of blocks || []) y0 = Math.min(y0, spot({ u: 1, cx: 0, cy: 0 }, p.x - p.r, p.y - p.r, p.z + p.h, Math.SQRT1_2, Math.SQRT1_2)[1] - 0.02);
        const u = Math.min((W - l - r - room - 4) / (2 * x), (H - b - 6) / (y1 - y0));
        f.cx = room ? x * u + 2 : l + (W - l - r) / 2;
        f.cy = (H - b - (y0 + y1) * u) / 2;
        f.edge = f.cx + x * u + 20;
        f.u = u;
        f.slide = Math.min(0.62, pad / u);
        return f;
    }
    // The same scene pulled apart, in the room there is `above` and `below` its
    // box: the plates as far from each other as that allows, and no smaller than
    // it has to be for the things on each to be seen whole.
    function openFit(f, n, room, above, below) {
        const tall = f.H + above + below - 10;
        for (let u = f.u * 1.12; ; u *= 0.97) {
            for (let gap = 1.75; gap > 1.28; gap -= 0.05) {
                const [x, y0, y1] = reach(gap, n, 1.3, 0.44);
                if (u > f.u * 0.5 && ((y1 - y0) * u > tall || 2 * x * u > f.W - room - 4)) continue;
                return { ...f, u, gap, slide: 0, cx: f.cx, cy: (f.H + below - above - (y0 + y1) * u) / 2, edge: Math.max(f.edge, f.cx + x * u + 14) };
            }
        }
    }
    const between = (a, b, t) => {
        const f = { ...a };
        for (const k of ['u', 'cx', 'cy', 'gap', 'slide', 'edge']) f[k] = a[k] + (b[k] - a[k]) * t;
        return f;
    };
    const SPREAD = 0.62;                 // how far apart a plate's own parts go

    // ── The engine ──
    function createEngine(post, newCanvas) {
        // ── Colour ──
        //
        // The page sends its own variables, so both themes come from style.css. On
        // light the shaded side is the stronger colour, on dark the lit one is.
        // Tones: 0 a plate, or something faint; 1 an object; 2 the one that matters.
        let inks = null, calm = false;
        function paint({ ground, bio, ai, deck, text }) {
            const dark = ground[0] < 128;
            const mix = (a, b, t) => a.map((x, k) => x + (b[k] - x) * t), rgb = (c) => `rgb(${c.map(Math.round).join(',')})`;
            const far = dark ? [6, 10, 22] : [30, 27, 75];
            inks = { shadow: dark ? 'rgba(2,5,16,0.42)' : 'rgba(49,46,129,0.13)' };
            for (const [name, c] of [['bio', bio], ['ai', ai], ['mid', mix(bio, ai, 0.55)], ['deck', deck], ['text', text]]) {
                const amount = dark
                    ? [(l) => 0.1 + 0.1 * l, (l) => 0.16 + 0.34 * l, (l) => 0.42 + 0.58 * l]
                    : [(l) => 0.24 - 0.18 * l, (l) => 0.62 - 0.46 * l, (l) => 1.3 - 0.52 * l];
                inks[name] = {
                    face: amount.map(f => Array.from({ length: SHADES }, (_, i) => {
                        const t = f(i / (SHADES - 1));
                        return rgb(t > 1 ? mix(c, far, t - 1) : mix(ground, c, t));
                    })),
                    edge: [rgb(mix(ground, c, 0.5)), rgb(mix(ground, c, dark ? 0.86 : 0.95)), rgb(dark ? mix(c, [255, 255, 255], 0.4) : mix(c, far, 0.5))],
                    ink: [rgb(mix(ground, c, dark ? 0.34 : 0.26)), rgb(mix(ground, c, dark ? 0.95 : 1)), rgb(dark ? mix(ground, [0, 0, 0], 0.2) : [255, 255, 255])],
                };
            }
            scenes.forEach(s => { s.kept = null; s.draw(); });
        }

        const ease = (t) => 1 - Math.pow(1 - clamp(t, 0, 1), 3);
        const built = {}, plates = {};
        const bagOf = (f) => f instanceof Bag ? f : built[f.name] || (built[f.name] = f());
        const plateOf = (tint, bound) => typeof bound === 'object' ? bound : plates[tint + bound] || (plates[tint + bound] = plate(tint, { bound }));

        // One loop for all of them, and only while one of them is moving.
        const scenes = new Map(), moving = new Set();
        let frame = 0, last = 0;
        function run(now) {
            const dt = Math.max(0, Math.min(3, (now - last) / 16.667));
            last = now;
            moving.forEach(s => { if (!s.step(dt)) moving.delete(s); });
            frame = moving.size ? requestAnimationFrame(run) : 0;
        }
        function wake(s) {
            moving.add(s);
            if (!frame) { last = performance.now(); frame = requestAnimationFrame(run); }
        }

        class Scene {
            constructor(id, name, canvas, data) {
                const def = SCENES[name];
                this.id = id;
                this.canvas = canvas;
                this.g = canvas.getContext('2d');
                this.stack = name === 'stack';
                this.layers = def.layers.map(([tint, ...bags]) => ({ tint, bags, at: 0, next: -1, grow: 1, out: 0, want: 0, bound: bags[0] === bounded }));
                this.home = Math.PI / 2;         // it comes to rest on a whole number of these
                if (data) {
                    this.home *= 4;
                    Object.assign(this.layers[0], { bags: [mapBag(data)], bound: plate('ai', data) });
                }
                this.turned = 0;                 // what a drag has added, and its speed
                this.spin = 0;
                this.rest = undefined;
                this.held = false;
                this.open = this.openTo = 0;     // pulled apart
                this.apart = 0;                  // the same, eased
                this.lean = this.leanTo = 0;     // following the pointer
                this.scan = -0.7;
                this.sweep = -1;                 // the arch's run, 0..1, or none
                this.age = 0;                    // seconds since it came into view
                this.shown = false;
            }

            // ── What moves it ──
            size(shut, wide, above, below, dpr) {
                this.shut = shut; this.wide = wide; this.dpr = dpr; this.kept = null;
                this.above = above; this.below = below;
                this.canvas.width = Math.round((shut.W + shut.pad) * dpr); this.canvas.height = Math.round((shut.H + above + below) * dpr);
                this.draw();
            }
            enter() { if (!this.shown) { this.shown = true; if (calm) { this.age = 9; this.draw(); } else wake(this); } }
            leanBy(x) { if (calm) return; this.leanTo = clamp(x, -1, 1) * 0.34; wake(this); }
            lift(i) { this.layers.forEach((l, k) => { l.want = k === i ? 1 : 0; }); if (i === 2) this.sweep = 0; wake(this); }
            put(i) { const l = this.layers[this.layers.length - 1]; if (i !== (l.next < 0 ? l.at : l.next)) { l.next = i; wake(this); } }
            hold(on, v) {
                this.held = on;
                this.spin = on || calm ? 0 : clamp(v || 0, -0.3, 0.3);
                // Let go, it settles on the nearest corner, the view it was drawn for.
                this.rest = on ? undefined : Math.round((this.turned + this.spin * 9) / this.home) * this.home;
                wake(this);
            }
            // A map's blocks: which are pointed at, and which are what was asked for.
            light(lit, on) {
                this.layers[0].bags[0].solids.forEach((s, i) => { s.tone = lit.includes(i) ? 2 : !on || on.includes(i) ? 1 : 0; });
                wake(this);
            }
            turn(a) { this.turned += a; wake(this); }
            explode(on) { this.openTo = on && this.wide ? 1 : 0; wake(this); }
            step(dt) {
                const to = (v, w, r) => { const n = v + (w - v) * (1 - Math.pow(1 - r, dt)); return Math.abs(w - n) < 0.0015 ? w : n; };
                this.age += calm ? 9 : dt / 60;
                this.lean = to(this.lean, this.leanTo, 0.12);
                if (this.rest !== undefined) {
                    // A spring, started at the speed the hand left it with.
                    this.spin += ((this.rest - this.turned) * 0.012 - this.spin * 0.16) * dt;
                    this.turned += this.spin * dt;
                    if (calm || (Math.abs(this.rest - this.turned) < 0.0015 && Math.abs(this.spin) < 0.0005)) { this.turned = this.rest % (Math.PI * 2); this.rest = undefined; this.spin = 0; }
                }
                let busy = this.rest !== undefined || this.lean !== this.leanTo || this.age < this.layers.length * 0.14 + 1.4;
                for (const l of this.layers) {
                    l.out = calm ? l.want : to(l.out, l.want, 0.16);
                    if (l.next >= 0) {
                        l.grow = calm ? 0 : l.grow - dt / 20;
                        if (l.grow <= 0) { l.grow = 0; l.at = l.next; l.next = -1; }
                    } else if (l.grow < 1) l.grow = calm ? 1 : Math.min(1, l.grow + dt / 50);
                    if (l.out !== l.want || l.next >= 0 || l.grow < 1) busy = true;
                }
                if (this.open !== this.openTo) {
                    this.open = calm ? this.openTo : clamp(this.open + Math.sign(this.openTo - this.open) * dt / 54, 0, 1);
                    busy = busy || this.open !== this.openTo;
                }
                if (this.sweep >= 0) {
                    this.sweep += dt / 150;
                    if (this.sweep >= 1 || calm) this.sweep = -1; else busy = true;
                }
                this.scan = -0.7 * Math.cos(clamp(this.sweep, 0, 1) * Math.PI * 2);
                this.draw();
                return busy;
            }

            // ── Drawing ──
            ready(g) {
                g.setTransform(this.dpr, 0, 0, this.dpr, this.f.pad * this.dpr, this.above * this.dpr);
                g.lineJoin = 'round'; g.lineCap = 'round';
                return g;
            }
            draw() {
                if (!this.shown || !this.shut || !inks) return;
                // Slow, fast, slow: a pull, not a jump.
                const t = this.open;
                this.apart = t * t * t * (t * (t * 6 - 15) + 10);
                this.f = this.apart ? between(this.shut, this.wide, this.apart) : this.shut;
                const { f, layers } = this, g = this.ready(this.g), n = layers.length, top = layers[n - 1];
                const a = REST + this.lean + this.turned - 0.55 * (1 - ease(this.age / 1.2));
                this.c = Math.cos(a); this.s = Math.sin(a);
                g.clearRect(-f.pad, -this.above, f.W + f.pad, f.H + this.above + this.below);
                this.line = clamp(f.u / 125, 0.55, 1.15);
                const flows = [];
                this.still = this.age > 3 && layers.every(l => !l.want && !l.out);
                // With the rest standing still, a change of the top layer redraws only
                // that: what is under it is kept as a picture.
                const under = this.still && n > 2 && (top.next >= 0 || top.grow < 1);
                const key = under ? `${a} ${this.scan} ${t}` : null;
                if (under && this.kept !== key) {
                    const k = this.under || (this.under = newCanvas().getContext('2d'));
                    k.canvas.width = this.canvas.width; k.canvas.height = this.canvas.height;
                    this.g = this.ready(k);
                    for (let i = 0; i < n - 1; i++) this.layer(i, null, false);
                    this.g = g;
                }
                this.kept = key;
                if (under) {
                    g.setTransform(1, 0, 0, 1, 0, 0);
                    g.drawImage(this.under.canvas, 0, 0);
                    this.ready(g);
                }
                for (let i = 0; i < n; i++) this.layer(i, flows, under && i < n - 1);
                g.globalAlpha = 1;
                post({ id: this.id, yaw: a, apart: this.apart, flows });
            }
            layer(i, flows, kept) {
                const { f, g, layers } = this, l = layers[i], up = layers[i + 1];
                const come = ease((this.age - i * 0.14) / 0.55), bag = bagOf(l.bags[l.at]);
                if (come <= 0) return;
                const o = ease(l.out), ox = -o * f.slide * f.u, oy = o * f.slide * 0.32 * f.u, z = i * f.gap + (1 - come) * 0.5;
                const grow = Math.min(l.grow, (this.age - i * 0.14 - 0.25) / 1.0);
                const posts = up && !l.want && !up.want && this.age > 1 + i * 0.14;
                if (!kept) {
                    g.globalAlpha = come;
                    this.bag(plateOf(l.tint, l.bound), z, 2, ox, oy);
                    if (posts) this.posts(i, false);
                    if (grow > 0) this.bag(bag, z, grow, ox, oy, this.still && up ? quad(f, i + 1, this.c, this.s) : null);
                    if (posts) this.posts(i, true);
                    if (this.stack) this.leader(i, ox, oy);
                }
                if (!flows) return;
                const way = (pts, cls) => flows.push([`M${pts.map(p => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('L')}`, `sig ${cls}`]);
                if (grow >= 1 && !this.apart) bag.flows.forEach(w => way(w.pts.map(p => { const q = spot(f, p[0], p[1], p[2] + z, this.c, this.s); return [q[0] + ox, q[1] + oy]; }), w.cls));
                if (posts && this.stack) { const q = this.corners(i).sort((p, r) => r.far - p.far)[0]; way([q.a, q.b], `d${i % 3}`); }
            }
            // One bag of solids at height z: far ones first, `grow` of the way up.
            // `lid` is the plate above, as it is on screen: a solid wholly behind it
            // is not drawn.
            bag(b, z, grow, ox, oy, lid) {
                const { c, s, g, f } = this, u = f.u, v = b.v, cx = f.cx + ox, cy = f.cy + oy;
                const N = v.length / 3, sx = b.sx || (b.sx = new Float32Array(N)), sy = b.sy || (b.sy = new Float32Array(N));
                const spread = this.apart * SPREAD;
                const place = (i, mv, off, up) => {
                    const x = v[i * 3] + mv, y = v[i * 3 + 1], h = off + v[i * 3 + 2] * up;
                    const Y = x * s + y * c, k = EYE / (EYE - Y * CP - h * SP) * u;
                    sx[i] = cx + (x * c - y * s) * k;
                    sy[i] = cy + (Y * SP - h * CP) * k;
                };
                const order = b.order || (b.order = b.solids.slice());
                for (const o of b.solids) {
                    const up = o.up = grow >= 2 ? 1 : ease(grow * 1.6 - o.late * 0.6), mv = o.mv * this.scan;
                    const off = z + (o.base > 0 ? o.base * spread * up : o.base < -0.06 ? (o.base + 0.05) * spread * 3.4 : 0);
                    for (let i = o.from; i < o.to; i++) place(i, mv, off, up);
                    const p = o.at || o;
                    o.far = p.x * s + p.y * c;
                    o.own = o.x * s + o.y * c;
                }
                // Column by column, and lvl by lvl where they share a spot or a group.
                order.sort((p, q) => {
                    if (p.at && p.at === q.at) return p.lvl - q.lvl || p.own - q.own;
                    const d = p.far - q.far;
                    return Math.abs(d) > 1e-4 ? d : p.lvl - q.lvl;
                });
                const trace = (i) => {
                    g.moveTo(sx[i[0]], sy[i[0]]);
                    for (let k = 1; k < i.length; k++) g.lineTo(sx[i[k]], sy[i[k]]);
                };
                if (b.shadows.length) {
                    g.fillStyle = inks.shadow;
                    g.beginPath();
                    for (const w of b.shadows) { for (const i of w.i) place(i, w.mv * this.scan, z, 0); trace(w.i); g.closePath(); }
                    const was = g.globalAlpha;
                    g.globalAlpha = was * clamp(grow, 0, 1);
                    g.fill();
                    g.globalAlpha = was;
                }
                // Which way the eye is, in the scene's own terms.
                const ex = s * CP * EYE, ey = c * CP * EYE, ez = SP * EYE - z;
                const seen = (w) => {
                    const i = w.i[0] * 3;
                    return w.n[0] * (ex - v[i]) + w.n[1] * (ey - v[i + 1]) + w.n[2] * (ez - v[i + 2]) > 0;
                };
                for (const o of order) {
                    if (o.up <= 0.01) continue;
                    if (lid) {
                        let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
                        for (let i = o.from; i < o.to; i++) {
                            if (sx[i] < x0) x0 = sx[i];
                            if (sx[i] > x1) x1 = sx[i];
                            if (sy[i] < y0) y0 = sy[i];
                            if (sy[i] > y1) y1 = sy[i];
                        }
                        if (inside(lid, x0, y0) && inside(lid, x1, y0) && inside(lid, x0, y1) && inside(lid, x1, y1)) continue;
                    }
                    const ink = inks[o.tint];
                    // The seen sides of a convex solid never cover each other, so each
                    // shade is filled at once and every edge is stroked in one go.
                    const sides = o.faces.filter(seen);
                    let was = -1;
                    for (const w of sides) {
                        if (w.shade !== was) {
                            if (was >= 0) g.fill();
                            g.beginPath();
                            g.fillStyle = ink.face[o.tone][was = w.shade];
                        }
                        trace(w.i);
                        g.closePath();
                    }
                    if (sides.length) {
                        g.fill();
                        g.beginPath();
                        for (const w of sides) { trace(w.i); g.closePath(); }
                        g.lineWidth = this.line;
                        g.strokeStyle = ink.edge[o.tone];
                        g.stroke();
                    }
                    let kind = null;
                    const done = () => { if (kind) { if (kind.fill) g.fill(); else g.stroke(); } };
                    for (const m of o.marks) {
                        if (m.n && !seen(m)) continue;
                        if (!kind || m.w !== kind.w || m.ink !== kind.ink || m.fill !== kind.fill) {
                            done();
                            kind = m;
                            g.beginPath();
                            g.fillStyle = g.strokeStyle = ink.ink[m.ink < 0 ? 2 : m.ink];
                            g.lineWidth = this.line * m.w;
                        }
                        trace(m.i);
                    }
                    done();
                }
            }
            corners(i) {
                return CORNERS.map(([x, y]) => ({
                    far: x * this.s + y * this.c,
                    a: spot(this.f, x * 0.985, y * 0.985, i * this.f.gap, this.c, this.s),
                    b: spot(this.f, x * 0.985, y * 0.985, (i + 1) * this.f.gap - 0.17 - this.apart * 0.25, this.c, this.s),
                }));
            }
            posts(i, front) {
                const g = this.g;
                g.strokeStyle = inks[this.layers[i].tint].edge[1];
                g.lineWidth = this.line * 1.6;
                g.beginPath();
                this.corners(i).forEach(q => { if (q.far > 0.02 === front) { g.moveTo(...q.a); g.lineTo(...q.b); } });
                if (this.apart) g.setLineDash([3, 5]);
                g.stroke();
                g.setLineDash([]);
            }
            // From the plate's right-hand corner to its name.
            leader(i, ox, oy) {
                const l = this.layers[i], g = this.g, q = quad(this.f, i, this.c, this.s).sort((a, b) => b[0] - a[0])[0];
                g.strokeStyle = inks[l.tint].edge[l.want ? 1 : 0];
                g.lineWidth = this.line;
                g.beginPath();
                g.moveTo(q[0] + ox, q[1] + oy);
                g.lineTo(this.f.edge, spot(this.f, 0, 0, i * this.f.gap, 1, 0)[1]);
                g.stroke();
            }
        }

        return {
            add(id, name, canvas, data) { scenes.set(id, new Scene(id, name, canvas, data)); },
            call(id, what, args) { const s = scenes.get(id); if (s) s[what](...args); },
            drop(id) { moving.delete(scenes.get(id)); scenes.delete(id); },
            theme: paint,
            calm(on) { calm = on; },
            // Make every solid ahead of time, one bag at a time, so no stage has to
            // make its own as it arrives.
            warm() {
                const todo = Object.values(SCENES).flatMap(d => d.layers.flatMap(([, ...b]) => b));
                const next = () => { if (todo.length) { bagOf(todo.shift()); setTimeout(next, 30); } };
                next();
            },
        };
    }
    const hear = (engine, m) => engine[m.do](...m.args);

    // ── In the worker ──
    if (typeof document === 'undefined') {
        const engine = createEngine(m => self.postMessage(m), () => new OffscreenCanvas(1, 1));
        self.onmessage = (e) => hear(engine, e.data);
        return;
    }

    // ── On the page ──
    const SRC = document.currentScript ? document.currentScript.src : 'js/scenes-3d.js';
    const SVG = 'http://www.w3.org/2000/svg';
    const handles = new Map();
    let engine = null, worker = null, ids = 0;
    function answer({ id, yaw, apart, flows }) {
        const h = handles.get(id);
        if (!h) return;
        if (yaw !== h.yaw) { h.yaw = yaw; h.follow(); }
        if (apart !== h.apart) h.spread(apart);
        // The signals are CSS: a dash sent along each path, on a layer of its own,
        // so nothing is drawn again for them.
        const kids = h.svg.children;
        while (kids.length < flows.length) h.svg.appendChild(document.createElementNS(SVG, 'path')).setAttribute('pathLength', '100');
        while (kids.length > flows.length) h.svg.lastChild.remove();
        flows.forEach(([d, cls], k) => {
            if (kids[k].getAttribute('d') !== d) kids[k].setAttribute('d', d);
            if (kids[k].getAttribute('class') !== cls) kids[k].setAttribute('class', cls);
        });
    }
    const tell = (what, args = [], transfer = []) => {
        if (worker) worker.postMessage({ do: what, args }, transfer);
        else hear(engine, { do: what, args });
    };
    const can = () => {
        try {
            return !!window.Worker && 'transferControlToOffscreen' in HTMLCanvasElement.prototype && !!new OffscreenCanvas(1, 1).getContext('2d');
        } catch (e) { return false; }
    };
    const calmly = window.matchMedia('(prefers-reduced-motion: reduce)');
    const colours = () => {
        const css = getComputedStyle(document.documentElement), get = (n) => css.getPropertyValue(n).trim();
        const hex = (h) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
        tell('theme', [{ ground: get('--ground-rgb').split(',').map(Number), bio: hex(get('--bio')), ai: hex(get('--ai')), deck: hex(get('--color-warning')), text: hex(get('--color-success')) }]);
    };
    function start() {
        if (worker || engine) return;
        if (can()) {
            try { worker = new Worker(SRC); worker.onmessage = (e) => answer(e.data); } catch (e) { worker = null; }
            // It could not be fetched: draw here instead, on canvases of our own.
            if (worker) worker.onerror = (e) => { e.preventDefault(); if (e.message) console.error(`scenes-3d: ${e.message} (${e.lineno})`); worker.terminate(); worker = null; api.thread = 'main'; local(); handles.forEach(h => h.open(true)); };
        }
        if (!worker) local(); else begin();
        api.thread = worker ? 'worker' : 'main';
    }
    function local() { engine = createEngine(answer, () => document.createElement('canvas')); begin(); }
    function begin() { tell('calm', [calmly.matches]); colours(); }
    calmly.addEventListener('change', () => { if (worker || engine) tell('calm', [calmly.matches]); });
    const recolour = () => { if (handles.size) colours(); };
    new MutationObserver(recolour).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', recolour);

    // `labels`, for the stack, are the names of its plates, from the bottom up:
    // each is put level with its plate. `map` is what `layMap` takes, with `side`
    // (see `fit`), and its `names`: elements for the columns, then for the lanes.
    function mount(host, name, { labels = [], map = null } = {}) {
        start();
        const laid = map && layMap(map), data = map && { cols: map.cols, lanes: map.lanes, items: map.items };
        const id = ++ids, svg = document.createElementNS(SVG, 'svg');
        svg.setAttribute('aria-hidden', 'true');
        host.prepend(svg);
        let canvas = null, f = null, shut = null, wide = null, entered = false, apart = false;
        const call = (what, ...args) => tell('call', [id, what, args]);
        const size = () => {
            const W = host.clientWidth, H = host.clientHeight;
            if (!W || !H || (shut && shut.W === W && shut.H === H)) return;
            // On a phone what lies to the left of the stack is the margin, no more.
            const pad = labels.length ? Math.round(Math.min(W * 0.3, Math.max(0, host.getBoundingClientRect().left))) : 0;
            shut = fit(name, W, H, labels.length ? 112 : 0, pad, laid && laid.blocks, map && map.side);
            // Pulled apart, the stack may use the rest of its screen: down over the
            // topics, which step aside, and up to the navbar where nothing is
            // written over it.
            let above = 0, below = 0;
            if (labels.length) {
                const box = host.getBoundingClientRect(), stage = host.closest('.lp-stage').getBoundingClientRect();
                if (window.innerWidth > 900) above = Math.max(0, Math.round(box.top - stage.top - 64));
                below = Math.max(0, Math.round(stage.bottom - box.bottom - 14));
            }
            wide = labels.length ? openFit(shut, labels.length, 112, above, below) : null;
            Object.assign(canvas.style, { width: `${W + pad}px`, left: `${-pad}px`, height: `${H + above + below}px`, top: `${-above}px` });
            svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
            labels.forEach((el) => { el.style.left = el.style.top = '0'; });
            handle.spread(handle.apart);
            handle.follow();
            call('size', shut, wide, above, below, Math.min(window.devicePixelRatio || 1, 2));
        };
        const handle = {
            svg, yaw: REST, apart: 0,
            // The names keep level with their plates as these part.
            spread(t) {
                handle.apart = t;
                f = t && wide ? between(shut, wide, t) : shut;
                labels.forEach((el, i) => { el.style.transform = `translate(${(f.edge + 6).toFixed(1)}px, ${spot(f, 0, 0, i * f.gap, 1, 0)[1].toFixed(1)}px) translateY(-50%)`; });
            },
            // A map's names run along its two near edges, and go while it is turned.
            follow() {
                if (!map || !f) return;
                const c = Math.cos(handle.yaw), s = Math.sin(handle.yaw), off = Math.abs(handle.yaw - REST);
                map.names.forEach((el, i) => {
                    const lane = i - map.cols, [x, y] = lane < 0 ? [-SPAN / 2 + SPAN * (i + 0.5) / map.cols, 1.09] : [1.09, -SPAN / 2 + SPAN * (lane + 0.5) / map.lanes];
                    const p = spot(f, x, y, -0.08, c, s);
                    el.style.transform = `translate(${p[0].toFixed(1)}px, ${p[1].toFixed(1)}px) translate(${lane < 0 ? '-100%' : '0'}, -20%)`;
                    el.style.opacity = clamp(1.6 - off * 2.4, 0, 1).toFixed(2);
                });
            },
            // Which of a map's blocks is under a point: the nearest whose top or
            // sides cover it.
            block(x, y) {
                if (!f) return -1;
                const c = Math.cos(handle.yaw), s = Math.sin(handle.yaw);
                let best = -1, near = -1e9;
                laid.blocks.forEach((p, i) => {
                    const far = p.x * s + p.y * c + p.up * 1e-3;
                    if (far <= near) return;
                    const lo = CORNERS.map(([a, b]) => spot(f, p.x + a * p.r, p.y + b * p.r, p.z, c, s));
                    const hi = CORNERS.map(([a, b]) => spot(f, p.x + a * p.r, p.y + b * p.r, p.z + p.h, c, s));
                    if ([hi, ...hi.map((q, k) => [q, hi[(k + 1) & 3], lo[(k + 1) & 3], lo[k]])].some(q => inside(q, x, y) || inside(q.slice().reverse(), x, y))) { best = i; near = far; }
                });
                return best;
            },
            light: (lit, on) => call('light', lit, on),
            explode(on) { apart = on; call('explode', on); },
            open(again) {
                if (canvas) canvas.remove();
                canvas = document.createElement('canvas');
                canvas.setAttribute('aria-hidden', 'true');
                // Out of the flow whatever stylesheet the reader has cached: in it, the
                // canvas grows its box, which grows the canvas.
                canvas.style.position = 'absolute';
                host.prepend(canvas);
                const c = worker ? canvas.transferControlToOffscreen() : canvas;
                tell('add', [id, name, c, data], worker ? [c] : []);
                shut = null;
                size();
                if (again && entered) { call('enter'); call('explode', apart); }
            },
            enter() { entered = true; call('enter'); },
            leanBy: (x) => call('leanBy', x),
            lift: (i) => call('lift', i),
            put: (i) => call('put', i),
            hold: (on, v) => call('hold', on, v),
            turn: (a) => call('turn', a),
            // Which plate is under a point, by where the plates REST: a plate sliding
            // out from under the pointer would hand it to the next one down.
            under(x, y) {
                const c = Math.cos(handle.yaw), s = Math.sin(handle.yaw);
                for (let i = SCENES[name].layers.length - 1; f && i >= 0; i--) if (inside(quad(f, i, c, s), x, y)) return i;
                return -1;
            },
            drop() { watch.disconnect(); handles.delete(id); tell('drop', [id]); },
        };
        handles.set(id, handle);
        handle.open();
        const watch = new ResizeObserver(size);
        watch.observe(host);
        return handle;
    }

    const api = window.Scenes3D = { mount, warm: () => tell('warm'), thread: null };
})();
