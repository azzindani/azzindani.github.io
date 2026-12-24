/* ============================================
   3D Neural Network Background
   AI ↔ Human Brain Neuron Interconnection
   ============================================ */
(function () {
'use strict';

// ── Where this runs ──
//
// The SAME file runs in two places. Loaded by app.js it is the main-thread
// bootstrap at the bottom of this file; that bootstrap then starts it AGAIN as
// a dedicated Worker, hands it the canvas with transferControlToOffscreen(),
// and the engine below draws from there. See "Off the main thread" at the end.
//
// createEngine() therefore touches no DOM at all: everything it used to read
// from window or document (viewport size, device ratio, theme, reduced motion,
// the mono font) arrives in ENV, and later changes arrive through its API.
const IN_WORKER = typeof document === 'undefined';

// Whether WebGL here is a processor pretending to be a graphics card. Asked on a
// throwaway canvas, because a canvas that has given out one kind of context can
// never give another. failIfMajorPerformanceCaveat is meant to answer this and
// does not: Chrome hands over SwiftShader with it set.
function softwareGL() {
    const c = typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
    const gl = c.getContext('webgl2', { failIfMajorPerformanceCaveat: true });
    if (!gl) return true;
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name);
}

// ── The graphics-card painter ──
//
// A frame of the mesh is 3,000-odd separate strokes and fills, and a 2D canvas
// takes them one at a time: that, not the engine, was the whole cost of a
// frame. This is the handful of 2D-context calls the engine makes, answered
// with WebGL2 instead: every shape is written into one buffer and the frame
// goes out as ONE draw call, in the order it was drawn. The drawing code below
// does not know which painter it has, so there is one picture to keep, not two.
//
// Every shape is a quad whose fragment works out its own coverage, so edges are
// as smooth as the 2D canvas's and a line thinner than a pixel fades the same
// way. Five kinds, told apart by i_k.w:
//   0 segment  p = ends, k = half width at either end, bit 1/2 = round cap
//   1 disc     p.xy = centre, k.x = radius, colour runs centre -> edge
//   2 ring     p.xy = centre, k.x = radius, k.y = half width
//   3 wedge    centre k.xy to edge p.xy-p.zw: a polygon is one per side,
//              colour runs from the centre over radius k.z
//   4 glyph    p = centre and size, k.xy = its place in the atlas
//
// Returns null where there is no WebGL2 or only a software one, which would be
// slower than the 2D canvas it stands in for; the engine then asks for '2d'.
function createGLPainter(canvas) {
    if (typeof WebGL2RenderingContext === 'undefined' || softwareGL()) return null;
    const gl = canvas.getContext('webgl2', {
        alpha: true, premultipliedAlpha: true, antialias: false,
        depth: false, stencil: false,
    });
    if (!gl) return null;

    const VERT = `#version 300 es
    precision highp float;
    layout(location=0) in vec2 corner;
    layout(location=1) in vec4 i_p;
    layout(location=2) in vec4 i_k;
    layout(location=3) in vec4 i_c0;
    layout(location=4) in vec4 i_c1;
    uniform vec2 u_size;
    uniform float u_dpr;
    out vec2 v_q;
    flat out vec4 v_k;
    flat out vec4 v_e;
    flat out vec4 v_c0;
    flat out vec4 v_c1;
    void main() {
        vec4 p = i_p * u_dpr;
        vec4 k = i_k;
        float kind = k.w;
        vec2 at;
        v_c0 = i_c0; v_c1 = i_c1; v_e = vec4(0.0);
        if (kind < 0.5) {
            vec2 d = p.zw - p.xy;
            float len = max(length(d), 1e-4);
            vec2 u = d / len;
            k.xy *= u_dpr;
            float pad = max(k.x, k.y) + 1.0;
            v_q = vec2(mix(-pad, len + pad, corner.x), mix(-pad, pad, corner.y));
            at = p.xy + u * v_q.x + vec2(-u.y, u.x) * v_q.y;
            v_e.x = len;
        } else if (kind < 2.5) {
            k.xy *= u_dpr;
            float pad = k.x + (kind > 1.5 ? k.y : 0.0) + 1.0;
            v_q = (corner * 2.0 - 1.0) * pad;
            at = p.xy + v_q;
        } else if (kind < 3.5) {
            // Two corners on the centre, two pushed a pixel past the side, so
            // neighbouring wedges share an edge exactly and only the outline
            // is feathered.
            vec2 c = k.xy * u_dpr;
            vec2 e = corner.x < 0.5 ? p.xy : p.zw;
            vec2 o = e - c;
            at = corner.y < 0.5 ? c : e + o / max(length(o), 1e-4) * 1.5;
            vec2 d = p.zw - p.xy;
            vec2 n = vec2(-d.y, d.x) / max(length(d), 1e-4);
            if (dot(c - p.xy, n) < 0.0) n = -n;
            v_q = at - c;
            v_e = vec4(n, dot(c - p.xy, n), 0.0);
            k.z *= u_dpr;
        } else {
            at = p.xy + (corner - 0.5) * p.zw;
            v_q = vec2(k.x + corner.x * k.z, corner.y);
        }
        v_k = k;
        gl_Position = vec4(at.x / u_size.x * 2.0 - 1.0, 1.0 - at.y / u_size.y * 2.0, 0.0, 1.0);
    }`;
    const FRAG = `#version 300 es
    precision highp float;
    in vec2 v_q;
    flat in vec4 v_k;
    flat in vec4 v_e;
    flat in vec4 v_c0;
    flat in vec4 v_c1;
    uniform sampler2D u_glyphs;
    out vec4 o;
    // How much of a pixel centred at x lies inside [lo, hi].
    float span(float x, float lo, float hi) {
        return clamp(min(x + 0.5, hi) - max(x - 0.5, lo), 0.0, 1.0);
    }
    void main() {
        float kind = v_k.w, cov;
        vec4 c = v_c0;
        if (kind < 0.5) {
            float len = v_e.x, t = v_q.x, caps = v_k.z;
            float w = mix(v_k.x, v_k.y, clamp(t / len, 0.0, 1.0));
            float over = t < 0.0 ? -t : max(t - len, 0.0);
            bool rounded = t < 0.0 ? mod(caps, 2.0) > 0.5 : caps > 1.5;
            if (over > 0.0 && rounded) {
                cov = span(length(vec2(over, v_q.y)), -w, w);
            } else {
                float lo = mod(caps, 2.0) > 0.5 ? -2.0 : 0.0;
                float hi = caps > 1.5 ? len + 2.0 : len;
                cov = span(v_q.y, -w, w) * span(t, lo, hi);
            }
        } else if (kind < 1.5) {
            float r = length(v_q);
            cov = min(clamp(v_k.x - r + 0.5, 0.0, 1.0), 3.1416 * v_k.x * v_k.x);
            c = mix(v_c0, v_c1, clamp(r / v_k.x, 0.0, 1.0));
        } else if (kind < 2.5) {
            cov = span(length(v_q) - v_k.x, -v_k.y, v_k.y);
        } else if (kind < 3.5) {
            cov = clamp(dot(v_q, v_e.xy) + v_e.z + 0.5, 0.0, 1.0);
            c = mix(v_c0, v_c1, clamp(length(v_q) / v_k.z, 0.0, 1.0));
        } else {
            cov = texture(u_glyphs, v_q).a;
        }
        float a = c.a * cov;
        o = vec4(c.rgb * a, a);
    }`;

    const FLOATS = 10;                      // p, k, then two packed colours
    // Room for the busiest frame from the start: growing it copies the whole
    // buffer in the middle of the transition that needed more.
    let cap = 20480, count = 0;
    let f32 = new Float32Array(cap * FLOATS), u32 = new Uint32Array(f32.buffer);
    let program = null, buffer = null, uSize, uDpr, texture = null;
    let lost = false, ratio = 1;

    function setup() {
        const shader = (type, src) => {
            const s = gl.createShader(type);
            gl.shaderSource(s, src);
            gl.compileShader(s);
            return s;
        };
        program = gl.createProgram();
        gl.attachShader(program, shader(gl.VERTEX_SHADER, VERT));
        gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAG));
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return false;
        gl.useProgram(program);
        uSize = gl.getUniformLocation(program, 'u_size');
        uDpr = gl.getUniformLocation(program, 'u_dpr');
        gl.bindVertexArray(gl.createVertexArray());
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        buffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        const at = (loc, size, type, norm, off) => {
            gl.enableVertexAttribArray(loc);
            gl.vertexAttribPointer(loc, size, type, norm, FLOATS * 4, off);
            gl.vertexAttribDivisor(loc, 1);
        };
        at(1, 4, gl.FLOAT, false, 0);
        at(2, 4, gl.FLOAT, false, 16);
        at(3, 4, gl.UNSIGNED_BYTE, true, 32);
        at(4, 4, gl.UNSIGNED_BYTE, true, 36);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.clearColor(0, 0, 0, 0);
        texture = null;
        return true;
    }

    // ── Glyphs: the numbers a firing cell prints ──
    const CHARS = '0123456789.−';          // a real minus sign, see randomFloatText
    const CELL_W = 9, CELL_H = 16;          // CSS px, roomy for an 11px mono digit
    let advance = 6.6;
    function buildGlyphs() {
        const c = typeof OffscreenCanvas !== 'undefined'
            ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
        c.width = Math.ceil(CELL_W * CHARS.length * ratio);
        c.height = Math.ceil(CELL_H * ratio);
        const g = c.getContext('2d');
        g.setTransform(c.width / (CELL_W * CHARS.length), 0, 0, c.height / CELL_H, 0, 0);
        g.font = painter.font;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillStyle = '#fff';
        advance = g.measureText('0').width;
        for (let i = 0; i < CHARS.length; i++) g.fillText(CHARS[i], (i + 0.5) * CELL_W, CELL_H / 2);
        texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }

    function put(x0, y0, x1, y1, a, b, c, kind, c0, c1) {
        if (count === cap) {
            cap *= 2;
            const next = new Float32Array(cap * FLOATS);
            next.set(f32);
            f32 = next; u32 = new Uint32Array(f32.buffer);
        }
        const o = count++ * FLOATS;
        f32[o] = x0; f32[o + 1] = y0; f32[o + 2] = x1; f32[o + 3] = y1;
        f32[o + 4] = a; f32[o + 5] = b; f32[o + 6] = c; f32[o + 7] = kind;
        u32[o + 8] = c0; u32[o + 9] = c1;
    }

    // The current path: points in pts, a start index per subpath, circles apart.
    // Fixed buffers with a count each. They were plain arrays emptied by setting
    // their length to 0, which throws the storage away: for thousands of paths
    // a frame that was the largest single cost here, and most of the garbage.
    let pts = new Float64Array(16384), nPts = 0;
    let subs = new Int32Array(4096), nSubs = 0;
    let arcs = new Float64Array(6144), nArcs = 0, closed = false;
    const grown = (a) => { const b = new a.constructor(a.length * 2); b.set(a); return b; };
    // One gradient at a time is all the engine ever holds.
    const grad = {
        x: 0, y: 0, r: 1, c0: 0, c1: 0,
        addColorStop(at, color) { if (at < 0.5) this.c0 = color; else this.c1 = color; },
    };

    const painter = {
        // Colours are packed numbers here, not CSS strings: nothing to parse.
        color(c, a) {
            const v = a <= 0 ? 0 : a >= 1 ? 255 : (a * 255 + 0.5) | 0;
            return ((v << 24) | (c[2] << 16) | (c[1] << 8) | c[0]) >>> 0;
        },
        fillStyle: 0, strokeStyle: 0, lineWidth: 1, font: '11px monospace',
        lineCap: 'round', textAlign: 'center', textBaseline: 'middle',
        setTransform(scale) { if (scale !== ratio) { ratio = scale; texture = null; } },
        clearRect() { count = 0; },
        beginPath() { nPts = nSubs = nArcs = 0; closed = false; },
        moveTo(x, y) {
            if (nSubs === subs.length) subs = grown(subs);
            subs[nSubs++] = nPts;
            painter.lineTo(x, y);
        },
        lineTo(x, y) {
            if (nPts + 2 > pts.length) pts = grown(pts);
            pts[nPts++] = x; pts[nPts++] = y;
        },
        closePath() { closed = true; },
        arc(x, y, r) {
            if (nArcs + 3 > arcs.length) arcs = grown(arcs);
            arcs[nArcs++] = x; arcs[nArcs++] = y; arcs[nArcs++] = r;
        },
        createRadialGradient(x, y, r0, x1, y1, r) {
            grad.x = x; grad.y = y; grad.r = r;
            return grad;
        },
        stroke() {
            const c = painter.strokeStyle, hw = painter.lineWidth / 2;
            for (let i = 0; i < nArcs; i += 3) {
                put(arcs[i], arcs[i + 1], 0, 0, arcs[i + 2], hw, 0, 2, c, c);
            }
            for (let s = 0; s < nSubs; s++) {
                const from = subs[s], to = s + 1 < nSubs ? subs[s + 1] : nPts;
                const last = to - 4;
                for (let i = from; i <= last; i += 2) {
                    // Round where the line ends, flat where it carries on: two
                    // round caps on one joint would paint it twice.
                    const caps = closed ? 0 : (i === from ? 1 : 0) + (i === last ? 2 : 0);
                    put(pts[i], pts[i + 1], pts[i + 2], pts[i + 3], hw, hw, caps, 0, c, c);
                }
                if (closed) put(pts[to - 2], pts[to - 1], pts[from], pts[from + 1], hw, hw, 0, 0, c, c);
            }
        },
        fill() {
            const g = painter.fillStyle === grad;
            const c0 = g ? grad.c0 : painter.fillStyle, c1 = g ? grad.c1 : c0;
            for (let i = 0; i < nArcs; i += 3) {
                put(arcs[i], arcs[i + 1], 0, 0, arcs[i + 2], 0, 0, 1, c0, c1);
            }
            for (let s = 0; s < nSubs; s++) {
                const from = subs[s], n = (s + 1 < nSubs ? subs[s + 1] : nPts) - from;
                if (n === 6) {
                    // A neurite: a spike from its base to a point.
                    const ax = pts[from], ay = pts[from + 1], bx = pts[from + 4], by = pts[from + 5];
                    put((ax + bx) / 2, (ay + by) / 2, pts[from + 2], pts[from + 3],
                        Math.hypot(bx - ax, by - ay) / 2, 0, 0, 0, c0, c0);
                } else if (n > 6) {
                    // A cell body: star-shaped about its centre, one wedge a side.
                    let x = grad.x, y = grad.y;
                    if (!g) {
                        x = y = 0;
                        for (let i = 0; i < n; i += 2) { x += pts[from + i]; y += pts[from + i + 1]; }
                        x /= n / 2; y /= n / 2;
                    }
                    for (let i = 0; i < n; i += 2) {
                        const j = (i + 2) % n;
                        put(pts[from + i], pts[from + i + 1], pts[from + j], pts[from + j + 1],
                            x, y, g ? grad.r : 1, 3, c0, c1);
                    }
                }
            }
        },
        // Straight into the buffer, for the small cells: there are a thousand, and
        // building a path only to take it apart again was most of their cost.
        spike(x, y, tx, ty, hw) { put(x, y, tx, ty, hw, 0, 0, 0, painter.fillStyle, painter.fillStyle); },
        // And for a figure's wires, up to two thousand on a turning brain.
        segment(ax, ay, bx, by) {
            const c = painter.strokeStyle, hw = painter.lineWidth / 2;
            put(ax, ay, bx, by, hw, hw, 3, 0, c, c);
        },
        dot(x, y, r) { put(x, y, 0, 0, r, 0, 0, 1, painter.fillStyle, painter.fillStyle); },
        fillText(text, x, y) {
            if (!texture) { if (lost) return; buildGlyphs(); }
            const x0 = x - (text.length - 1) * advance / 2;
            for (let i = 0; i < text.length; i++) {
                const at = CHARS.indexOf(text[i]);
                if (at < 0) continue;
                put(x0 + i * advance, y, CELL_W, CELL_H,
                    at / CHARS.length, 0, 1 / CHARS.length, 4, painter.fillStyle, 0);
            }
        },
        // The end of a frame: everything above, in one call.
        flush() {
            if (lost) return;
            gl.viewport(0, 0, canvas.width, canvas.height);
            gl.clear(gl.COLOR_BUFFER_BIT);
            if (!count) return;
            gl.uniform2f(uSize, canvas.width, canvas.height);
            gl.uniform1f(uDpr, ratio);
            gl.bufferData(gl.ARRAY_BUFFER, f32.subarray(0, count * FLOATS), gl.STREAM_DRAW);
            gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
        },
    };

    // The driver can take the context away (a GPU reset, too many tabs). Asking
    // for it back means the mesh returns by itself on the next frame.
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); lost = true; });
    canvas.addEventListener('webglcontextrestored', () => {
        lost = !setup();
        if (!lost && painter.onrestore) painter.onrestore();
    });
    // A driver that cannot build the program leaves a blank canvas and nothing
    // to fall back to: the context is already taken. The bootstrap swaps in a
    // fresh canvas on a throw, and is told to stay with 2D.
    if (!setup()) throw new Error('mesh: webgl setup failed');
    return painter;
}

function createEngine(ENV) {
    const CFG = {
        // Stimulus (poke / focus): how far from the pointer a cell answers,
        // frames between cells firing in a focused region, and how many
        // signals the page may add over the ambient cap.
        STIM_REACH: 130,
        STIM_EVERY: 7,
        STIM_EXTRA: 24,
        // A burst: a wave out from a click, px a tick and how far it goes, and
        // how many more signals it may add on top of that.
        BURST_SPEED: 11,
        BURST_REACH: 420,
        BURST_EXTRA: 40,
        // 200, not 150. A head graph needs one cell per junction and the
        // reference has 89 of them; 150 yields ~75 bio cells, which cannot fill
        // it, and a graph with empty junctions is broken rather than sparse.
        // 200 gives ~110. Measured at 1440x900, the binding stage is 0 — the
        // drifting one, where wiring is O(n^2) over every pair, not the
        // formations, which supply their own edge list: 150 -> 16.6ms,
        // 200 -> 16.5ms, 240 -> 17.6ms with a 53ms worst frame. 200 is the
        // ceiling. Mobile stays at 70 and falls back to the coarse levels.
        // ── FIDELITY IS NOT NEGOTIABLE ──
        //
        // The brain, the network, the face and the arm are the argument this
        // page makes; the section transitions are what the whole landing page
        // is FOR. None of them may be softened to buy frame rate, on any
        // device. Three mechanisms used to do it and all three are now closed:
        //
        //   1. Backing-store scale   — no longer steps (scaleMayDrop = false).
        //   2. perfLevel             — pinned at 1; every branch it guarded
        //                              shed cell halos, soma and nucleus
        //                              gradients, dendrite sub-branches, axon
        //                              terminals or signal trails, all of
        //                              which ARE the figures.
        //   3. Graph LEVEL selection — the quiet one. The budget below picks
        //                              between a figure's fine and coarse
        //                              levels, and a coarse level is not a
        //                              sparser figure but a different, worse
        //                              one.
        //
        // If frame rate ever has to be bought again, take it from somewhere
        // that is not these four: signal spawn rate, the number bubbles, the
        // drifting stages' O(n^2) wiring. Not from the figures.
        NEURON_COUNT: 200,
        // Was 70, and that quietly made a PHONE a different site: at 45% ai
        // it gave ~31 ai and ~38 bio cells, so every figure fell to its coarse
        // level — the brain at 30 nodes instead of 97, the face at 34 instead
        // of 89 (a head, not a face), the arm at its flat 29 instead of 90.
        // All four section transitions are the argument this page makes, and
        // half the audience was seeing the stand-ins.
        //
        // 200 is what the fine levels needed. The brain, the face and the arm
        // are junction figures now, one mesh for every budget, so this no longer
        // picks a level; it is how many cells there are to live on them, and
        // the network band's five layers still want 39 ai cells.
        // See the measured mobile cost in CLAUDE.md.
        NEURON_COUNT_MOBILE: 200,
        AI_RATIO: 0.45,
        // At the REFERENCE viewport. The live reach is connDist, scaled to the
        // screen — see wiringReach().
        CONNECTION_DIST: 220,
        CONNECTION_REF_AREA: 1440 * 900,
        MIN_NEIGHBORS: 3,
        SIGNAL_SPEED: 0.0085,
        SIGNAL_SPAWN_RATE: 0.018,
        MAX_SIGNALS: 60,          // moves with NEURON_COUNT
        MAX_BUBBLES: 30,
        PERSPECTIVE: 800,
        DEPTH_RANGE: 600,
        DRIFT_SPEED: 0.25,
        TRAIL_LENGTH: 10,
        ARRIVAL_PULSE_FRAMES: 22,
        BUBBLE_LIFE_FRAMES: 70,
        BUBBLE_RISE: 0.45,
        // Wire (connection) visibility
        WIRE_ALPHA_BASE: 0.28,
        WIRE_ALPHA_FORM: 0.72,    // wiring that draws a formation, not texture
        WIRE_ALPHA_ACTIVE: 0.85,
        WIRE_LIT_MIN: 0.55,       // the least of that a wire carrying a signal shows
        WIRE_WIDTH_BASE: 0.7,
        WIRE_WIDTH_ACTIVE: 1.6,
        // A held figure IS the screen for that stage, so its own wiring is
        // drawn heavier than ambient texture. Width matters here as much as
        // alpha: a 0.7px line antialiases to a grey smear at any opacity, and
        // the figures measured 14.0% lit / 24.1 mean contrast (brain), 11.2 /
        // 14.3 (network) and 6.7 / 11.5 (head) against 17-19% / 29-33 for a
        // drifting stage.
        WIRE_WIDTH_FORM: 1.3,
        // A formation's SHORT wires are drawn finer than its long ones. Length
        // in screen pixels: below WIRE_FINE_LEN a wire is tapered toward
        // WIRE_FINE_MIN of full width, above it nothing changes. The head's
        // features sit around 45px and its cranium spans around 85px, so the
        // face thins and the silhouette does not; the brain's median edge is
        // near 106px and is untouched.
        WIRE_FINE_LEN: 78,
        WIRE_FINE_MIN: 0.4,
        FORM_GLOW: 1.4,           // multiplies cell + wire alpha, faded by formAmount

        // ── The network band (stage 3) ──
        // A feed-forward diagram reads left to right. Sized into half a
        // viewport it came out 546 wide by 642 tall — PORTRAIT — which forces
        // every layer's fan-out to overlap itself into a scribble, and it
        // measured the weakest stage of the seven at 11.2% lit / 14.3 contrast.
        // Full bleed and landscape, with the copy below it rather than beside.
        NET_FIT_W: 0.96,
        NET_FIT_H: 0.30,
        // The panel is anchored to the bottom of stage 3, so this centres the
        // band in what is left above it rather than in the viewport.
        NET_CENTER_Y: 0.33,       // band centre as a fraction of H
        NET_FORM_SCALE: 0.8,      // nodes are the layers; at FORM_SCALE they vanish
        NET_FANOUT: 4,            // wires per node into the next layer, not all of them
        COLOR_AI: [37, 99, 235],
        COLOR_AI_GLOW: [96, 165, 250],
        COLOR_BIO: [168, 85, 247],
        COLOR_BIO_GLOW: [236, 130, 200],
        COLOR_SIGNAL_AI: [96, 205, 255],
        COLOR_SIGNAL_BIO: [232, 160, 255],
        COLOR_SIGNAL_BRIDGE: [200, 190, 255],
        CONN_RECALC_INTERVAL: 60,
        // Adaptive degradation thresholds (ms per frame).
        //
        // 21ms was too tight and it cost the figure its resolution. A healthy
        // frame on a 60Hz display IS 16.7ms, and ordinary jitter clears 21
        // constantly — so a perfectly capable machine walked itself down two
        // steps during a quiet scroll and the mesh came out visibly soft.
        // Measured: a canvas backing store of 1656x1035 against the 2880x1800
        // the display could show.
        //
        // 30ms means "sustained below 33fps", which is the case where a softer
        // figure genuinely beats a stuttering one. Between 16.7 and 30 the
        // machine is coping and keeps every pixel.
        SLOW_FRAME_MS: 30,
        FAST_FRAME_MS: 18,

        // ── Render scale: the one lever that actually moves the needle ──
        //
        // This canvas is PAINT-bound, not script-bound. A CPU profile over a
        // full scroll attributes 84% of the time to (program) — rasterisation —
        // against 3.3% for render() and 0.3% for buildConnections, the O(n^2)
        // that looks like the obvious suspect and is not.
        //
        // So the cost is pixels. At devicePixelRatio 2 the backing store is
        // 2880x1800 = 5.18 MEGAPIXELS, cleared and repainted every frame.
        // Measured medians over an identical scroll:
        //
        //   dpr   1x CPU    4x CPU
        //   2.0   25.8ms    131.9ms
        //   1.5   23.2ms     94.2ms
        //   1.0   18.9ms     48.2ms
        //
        // With the canvas switched off the same page holds 19.5ms at 4x, so
        // every millisecond of jank is this file, and three quarters of it is
        // resolution alone.
        //
        // The cap was 1.5 for one release and that was the wrong trade. The
        // reasoning — "a decorative background does not need full resolution"
        // — is true of a blurred wash and FALSE of this mesh: it is 1px
        // strokes and small somata, exactly the content that a fractional
        // backing store softens most, and on a retina display the difference
        // is visible at a glance. The landing figure is the product on a
        // portfolio site; it does not get to look worse to save 3ms on a
        // machine that had the headroom anyway.
        //
        // So full resolution is the TOP step, and the lower ones stay as what
        // they should always have been: an emergency for devices that cannot
        // hold a frame rate, not a tax on devices that can.
        MAX_DPR: 2,
        // Stepped down only under sustained load — see the note in animate.
        // A capable machine never leaves DPR_STEPS[0].
        DPR_STEPS: [2, 1.5, 1.15],

        // ── Phase / split system (driven by landing-page scroll) ──
        // The mesh splits into its bio and ai halves and recombines as the
        // visitor scrolls. Each phase pushes one kind into a "lane" so the
        // opposite side of the viewport is left clear for page content.
        LANE_FRACTION: 0.21,      // lane offset as a fraction of viewport width
        EXIT_FRACTION: 0.78,      // how far the departing kind is pushed off
        // Easing toward phase targets, as a fraction per frame at 60fps —
        // updatePhase converts it with dt, so it means the same thing at any
        // frame rate. It is the ONE number that decides whether the mesh
        // arrives with the page or long after it: the settle glide runs
        // 300-720ms, and an exponential ease is 95% done after
        // ln(0.05)/ln(1 - e) frames. At 0.055 that was 883ms, so the mesh was
        // still visibly morphing most of a second after the scroll had come to
        // rest, which reads as the graphic being detached from the page.
        PHASE_EASE: 0.09,         // ~530ms to settle, against a ~490ms glide
        // Fraction of a stage that HOLDS its state before morphing to the next.
        // Without this the mesh is permanently mid-transition, which reads as
        // aimless drifting; holding then breaking late is what makes each
        // split feel like a deliberate event.
        PHASE_HOLD: 0.55,
        // A 3D figure arrives turned by TURN radians about its own upright axis
        // and comes round to rest as its stage settles; leaving, it turns on
        // the other way. Slower than PHASE_EASE, or the figure has finished
        // turning before there is enough of it assembled to see.
        TURN: 0.75,
        TURN_EASE: 0.052,
        // How far into a stage's own scroll range the figure is square on. Under
        // the ~0.38 a phone's tall stage rests at, and the 0.5 a desktop's does.
        TURN_REST: 0.36,
        // Once its stage is at rest a figure SPINS, one turn in ~24s, and can be
        // dragged and flicked (see updateTurn). Radians per frame at 60fps.
        SPIN_SPEED: 0.0044,
        SPIN_EASE: 0.03,          // how fast a flick settles back to that
        SPIN_MAX: 0.14,           // the hardest flick
        TILT_MAX: 0.65,           // how far a drag can tip it
        // How much of true perspective a figure has, about its own centre. All of
        // it swells whatever is nearest until the outline stops being the drawing.
        FIGURE_DEPTH: 0.45,
        // Neurons shrink as they gather into a figure — at full size the
        // somata and dendrites blur the silhouette into a smudge.
        FORM_SCALE: 0.3,
        // Graph figures declare their own cell size (GRAPH_FIGURES.scale): the
        // drawn head figures need theirs small or the somata smear the
        // silhouette, while a graph's nodes ARE the figure and vanish at 0.3.
        // A figure with `sizeByEdge` then modulates that per cell, by the
        // length of the edges meeting it — MIN/MAX are the band a cell may be
        // scaled within and GAMMA is how hard the ratio is applied. Gamma is
        // ABOVE 1, which widens the ratio rather than taming it: the head's raw
        // ratios only span 0.81 to 1.88, so the first version's 0.75 compressed
        // an already narrow range and the face stayed a mush.
        //
        // The arm is the one figure on the RIGHT, so its width ceiling is the
        // same centre line the others respect, measured from the other side.
        // It was held to 0.35/0.58 while it was a sparse frame, to raise its
        // ink per unit of figure; as a surface mesh it has the face's density
        // and is sized like the face.
        ARM_FIT_W: 0.37,
        ARM_FIT_H: 0.70,
        GRAPH_CELL_MIN: 0.35,
        GRAPH_CELL_MAX: 1.90,
        GRAPH_CELL_GAMMA: 1.5,
        // A bio cell is a starburst — soma, dendrites, axon — and on the head
        // 72 of the 89 nodes fall in the eyes, nose and mouth. Scaling those
        // cells down shrinks the spikes but does not remove them, and 72
        // overlapping starbursts is the noise that was left. Below
        // GRAPH_NEURITE_MIN a cell keeps its soma and drops its neurites
        // entirely; above GRAPH_NEURITE_FULL it is a whole cell. The node still
        // holds its wires either way, which is why this is the right thing to
        // take away — dropping the node would leave its edges joining nothing.
        GRAPH_NEURITE_MIN: 0.80,
        GRAPH_NEURITE_FULL: 1.25,
        // A formation pins every cell exactly on its target, which reads as a
        // diagram rather than tissue. A slow orbit around the target keeps it
        // alive; the wires follow the cells, so the whole figure breathes.
        FORM_FLOAT: 5.5,
        RUPTURE_DECAY: 0.045,     // per-frame decay of the rupture flash
        RUPTURE_IMPULSE: 2.6,     // velocity kick applied when the mesh snaps
        SEVER_FRAMES: 26,         // life of a cut wire's recoiling stub
        MAX_SEVERED: 70,
        PRESENCE_CONNECT_MIN: 0.25,   // below this a neuron makes no wires
        PRESENCE_CROSS_MIN: 0.55,     // both kinds must exceed this to bridge

        // ── Head figures ──
        // The head is a LINE. Nothing about it is filled or shaded, so the
        // whole figure rests on the accuracy of the geometry — which is why
        // the lines are a head mesh's own edges rather than a drawing of one.
        // Width only binds below ~1420px, where the figure stops being limited
        // by height. It has to stay under (0.5 - LANE_FRACTION) * 2 or the
        // figure's inner edge lands on the viewport centre — which is where the
        // panel's edge now is — and the two touch on a narrow desktop.
        // The brain is LANDSCAPE (100 x 86), where the head figures are
        // tall and narrow, so width binds here rather than height and it needs
        // its own pair. The ceiling is not the viewport: the figure sits in the
        // left half and must not cross the centre line, where the panel's edge
        // is. Centred in that half (see the dx in getShapePoints) the widest it
        // can be is 0.5 of W. 0.46 left ~29px either side at 1440, which the
        // FORM_FLOAT orbit and the soma radius then spent: the figure was
        // measured touching x = 0. The fit is the SKELETON's width, not the
        // drawn width, so it needs the cells' own margin on top of it.
        BRAIN_FIT_W: 0.44,
        BRAIN_FIT_H: 0.62,
        // The head graph is tall (0.64 wide per unit high) like the head figure
        // it replaces, so height binds and width never does. It cannot use the
        // head figure's 0.9 though: that one is allowed to run off the bottom
        // because the rim fade dissolves the neck, and a graph has no fade — a
        // chin cut off at the viewport edge just looks cut off. 0.78 leaves
        // about 75px top and bottom at 900.
        HEAD_GRAPH_FIT_W: 0.40,
        HEAD_GRAPH_FIT_H: 0.78,
        // A junction figure (GRAPH_FIGURES.junctions) places its full cell
        // budget at this drawn height — the face at 1440x900 — and
        // proportionally to its area below it, so a phone gets the same
        // spacing of cells over the mesh rather than four times as many.
        JUNCTION_REF_H: 700,
        // Depth on a junction figure whose edges carry it (HEAD_MESH_D). A wire
        // at the back is drawn at JUNCTION_WIDTH_BACK of the front's width and
        // JUNCTION_ALPHA_BACK of its alpha, linear in between; a cell at the
        // back is JUNCTION_CELL_BACK of the front's size. Width carries the
        // depth more than alpha does: a hairline at full alpha still reads as
        // a line, where a faded one reads as dirt.
        JUNCTION_WIDTH_BACK: 0.22,
        JUNCTION_ALPHA_BACK: 0.25,
        JUNCTION_CELL_BACK: 0.45,
        // A figure starts to form here, and a wire is drawn once its two neurons
        // are within KNIT_REACH px of the length it will have.
        KNIT_FROM: 0.04,
        KNIT_REACH: 95,
        // The small cells: one for every vertex the ~110 large ones do not reach,
        // so there is no bare corner anywhere on a figure. Per kind, and enough
        // for its biggest mesh (the arm and its crates, 630; the brain, 1154, both sides of it)
        // with no large cell on it at all.
        SMALL_COUNT: { ai: 632, bio: 1160 },
        SMALL_R: 4.2,
        SMALL_R_MIN: 1.3,
        SMALL_FIT: 0.34,
        SMALL_R_FREE: 1.5,
        SMALL_ALPHA_FREE: 0.42,
        SMALL_HOT: 20,            // ticks a cell stays lit after a signal passes it
        // A junction figure is RIGID once it has formed: it spins as one
        // solid, and nothing in it moves against the rest. It used to float —
        // a travelling wave across the mesh plus an orbit per cell — and the
        // owner read that as slop: a wireframe is a drawing of a solid object,
        // and a solid object does not ripple. What moves on it is what is
        // ALIVE: cells pulse and flash as signals arrive, and the signals
        // themselves run the mesh between them. The figure still flies in and
        // scatters with every transition; it only stops once it is there.
        // Both graph figures are centred low rather than on H/2: at the height
        // they fill, a figure centred in the viewport puts its crown under the
        // navbar.
        HEAD_CENTER_Y: 0.545,         // figure centre, as a fraction of H

        // ── Stacked layout: below 900px the figure heads its stage ──
        // The same breakpoint as the CSS, where the copy goes full width. Side
        // lanes there put the figure BEHIND the text and only a sliver showed at
        // the screen edge, so a stacked figure is centred in x and placed in the
        // band the stage leaves clear above its copy (nav + 40vh). Lanes go to
        // zero, so the two kinds share the screen as they do between figures.
        STACK_BELOW: 900,
        STACK_FIT_W: 0.86,
        STACK_FIT_H: 0.34,
        STACK_CENTER_Y: 0.27,         // centre of the clear band, fraction of H
        // A stacked figure is about half its desktop size while a cell is drawn
        // at the same pixel size, so the brain and the face clotted into lumps.
        // Cells shrink with the figure; the node count and every edge stay.
        STACK_CELL: 0.68,
    };

    // Phase stops. Index = integer phase; the renderer interpolates between
    // neighbouring stops using the fractional part of the current phase.
    //   0 hero        — full mesh, centered
    //   1 section 1   — human/bio neurons only, pulled into the left lane
    //   2 section 2   — recombined, centered
    //   3 section 3   — artificial neurons only, pulled into the right lane
    //   4 section 4   — recombined, centered
    // `shape` pulls the visible neurons into a formation for that stage;
    // null lets them drift freely.
    // The departing kind RECEDES; it does not leave. At 0 presence and an exit
    // lane, 45% of the cells vanished and the rest collapsed into the figure,
    // so a figure stage had nothing at all outside the figure's bounding box —
    // measured at 6.7% of its half lit on stage 5 against 17-19% while
    // drifting. GHOST (0.3) keeps it above PRESENCE_CONNECT_MIN so it still
    // wires into a faint field, and below PRESENCE_CROSS_MIN so the bio-ai
    // bridge still breaks, which is what makes the split read as a split. It
    // is also below the 0.5 that assignFormationTargets and signal spawning
    // both test, so ghosts never take formation slots and never fire.
    //
    // The lane it recedes into is short (0.35 of a lane width, not the 1.6 that
    // means "exit"): pushed the full distance the ghosts are simply off-screen
    // and fill nothing.
    const GHOST = 0.45;
    // The ghost keeps its lane at 0 — it recedes in DEPTH, not sideways. Pushed
    // even a third of a lane it bunches on the figure's side and leaves the
    // corners as bare as before; left where it is, it covers the whole frame at
    // an alpha well under the figure's, which is what a background should do.
    const PHASE_STOPS = [
        { bio: 1,     ai: 1,     bioX:  0, aiX: 0, shape: null },
        { bio: 1,     ai: GHOST, bioX: -1, aiX: 0, shape: 'brainGraph' },
        { bio: 1,     ai: 1,     bioX:  0, aiX: 0, shape: null },
        // The network is a full-bleed band, so it takes no lane either. Its
        // ghost is bio, and a bio cell is a starburst with dendrites and a glow
        // where an ai cell is a plain circle — so the same GHOST value reads
        // markedly busier here than the ai ghosts do on stages 1 and 5. It gets
        // its own, lower.
        { bio: 0.34,  ai: 1,     bioX:  0, aiX: 0, shape: 'network' },
        { bio: 1,     ai: 1,     bioX:  0, aiX: 0, shape: null },
        { bio: 1,     ai: GHOST, bioX: -1, aiX: 0, shape: 'headGraph' },
        { bio: 1,     ai: 1,     bioX:  0, aiX: 0, shape: null },
        // 7 — the arm. The only figure that rides the RIGHT lane, because its
        // stage puts the copy on the left; aiX is +1 where every other figure
        // stop is -1 on bioX. The ghost is bio and keeps its lane at 0.
        { bio: GHOST, ai: 1,     bioX:  0, aiX: 1, shape: 'armGraph' },
        { bio: 1,     ai: 1,     bioX:  0, aiX: 0, shape: null },
    ];

    // ── Head mesh ──
    //
    // Stage 5 is a face MASK in three-quarter view: a quad mesh whose lines
    // flow — rows arch over the brows, rings close round the eyes and lips,
    // columns run down the nose and the cheeks. That flow is what makes a
    // wireframe face read as a face.
    //
    // Built by tools/make-face.js from MediaPipe's canonical face model
    // (Apache-2.0, tools/data/MEDIAPIPE-LICENSE) — a real 3D face mesh, not a
    // trace: the eyes and the mouth are opened, the triangles are paired into
    // quads, the forehead and temples are grown onto a head ellipsoid and the
    // whole is trimmed to one smooth rim, and the mask is turned three-quarter
    // on and projected. Three
    // earlier versions traced a small stock preview and could not recover the
    // eyes, nostril or lips from it; see CLAUDE.md, "The face mesh".
    //
    // HEAD_MESH_D is one depth digit per edge, 0 (back) .. 9 (front), from the
    // mesh's real depth after rotation; an edge facing away or hidden behind
    // the nose is 0. The draw weights width and alpha by it
    // (drawJunctionWires).
    //
    // More vertices than the bio budget has cells, so this figure uses
    // JUNCTIONS (GRAPH_FIGURES.junctions): cells sit on an even spread of the
    // real junctions (degree 3 and up) and everything else is drawn as wire.
    //
    // The source faces the viewer's left; `mirror` turns it toward the copy.
    // 533 nodes / 1063 edges
    const HEAD_MESH_XY =
        '9 73.4 4.1 63.7 8.7 67.5 5.3 53.6 3.7 60.8 4.9 56.8 9.6 46.6 3.9 43 11.2 39.3 10.9 35.4 ' +
        '13.8 19.6 9.3 74.8 10.3 75.6 11.4 75.8 10.8 78.4 10.4 79.3 10.2 80.6 10.4 82.2 11.9 85.5 ' +
        '5.3 65.3 6.1 64.6 5 27.3 7.4 46.5 5.7 46.4 4.3 45.9 3.6 43.6 8.9 46 4.6 40.9 6.4 41.2 3.3 ' +
        '40.9 2.8 41.1 2.9 45.4 6.8 90 3.6 42.5 4.7 41.7 2.4 42.9 4.7 59.2 7 72.7 8.7 75.3 5.9 73 ' +
        '5.8 73.9 7.9 75.2 7.6 75.3 6.2 78.7 3.1 63.3 2.6 60.5 0.4 36.7 8 52.1 4.3 61.4 4.9 59.8 1.4 ' +
        '57.8 3.8 56.9 1.5 35 0.3 35.4 3.4 22.9 7.8 38.1 8.3 41.9 5 75.5 12.2 73.2 5.9 63.2 7.1 64.8 ' +
        '6.5 75.8 7.7 75.7 0 32.8 5.5 62.7 3.8 35.6 3.1 33 4.8 18.8 1.3 27.9 3.7 26 0.6 34.5 2.5 ' +
        '31.2 7.6 74.3 6.7 74.3 6.5 74.7 6.6 64 7 75.8 7 76.7 8.3 75.5 4.2 62.4 8.7 75 9.1 75.2 10 ' +
        '75.5 9.7 84.9 8.4 81.5 8.3 80 8.6 78.8 9.2 77.9 8 76.8 7.5 77 7 77.7 6.8 78.6 4.9 70.5 11.8 ' +
        '55.5 7 66.1 8.2 76.4 7.5 76.5 7.4 66.8 6.8 64.8 7.2 65.9 6.8 53.5 4.2 55.1 5.7 61 3.1 20 ' +
        '1.7 26 0.9 32.1 6.9 81 6.6 34.1 7.1 26.6 8.4 18.8 3.8 44.7 1.9 47.3 9.9 45.4 2.2 40.3 8.5 ' +
        '50.4 3.3 60.6 1.9 48.8 1.6 49.9 2.5 51.5 5.1 51.5 7.4 50.8 8.8 49.6 8.5 47 1.7 55.6 1.5 ' +
        '39.3 4.6 65 7.3 55.1 9.8 40 9.4 48.2 6.8 61.1 3.2 42.4 4.3 58.7 12.1 64.1 10.2 44.3 3.7 ' +
        '57.5 6 81.8 9.6 85.9 5.4 55.6 6.4 76.9 3.8 35.7 7.2 93.6 6.5 65.8 6.7 57.1 2.5 42.8 4.7 ' +
        '44.4 5.8 45 6.7 77.2 2.7 62 10.9 98.8 8.9 93.9 8.9 90.7 12.1 27.7 14.6 100 7.3 45.1 9 44.9 ' +
        '9.9 44.6 1.9 37.9 8.7 42.7 7 42.2 5.5 42 4.4 41.9 4 41.9 7.1 32.6 4.2 43.6 9.1 69.4 5.7 69 ' +
        '5.1 62.7 7.1 69.1 11.4 42.7 6.3 86.4 6.6 90.1 8.9 96.1 11.2 80.6 9.7 43.5 6.8 51.8 12.5 ' +
        '97.4 9.2 96.7 6.2 63.1 8.2 77.3 7.7 77.9 7.3 78.8 7.2 80.2 7.9 83.2 7.7 75.4 6.7 75.2 6.1 ' +
        '74.7 4.6 72.6 1.9 64.3 8.4 48.4 10.4 42.4 10 43.1 8.6 75 3.9 72.1 10.1 42.6 7.4 86.5 6.4 ' +
        '53.4 6.7 50.5 7.9 50.2 5.9 56.2 11.6 93.7 11.7 89.4 9 88.6 5.4 80 6 63.4 6.4 83.7 2.5 62.4 ' +
        '4.3 66.2 2.3 67.1 8.3 92.6 6.5 57.5 5 82.5 6 86.6 4.1 75.7 3.8 67.7 3.8 76 6.8 70.2 3.6 ' +
        '70.1 7.1 53.4 3.5 61.9 4.5 62.4 2.6 60.4 8.6 40.3 5.7 39.1 3.4 38.7 1.9 38.5 1.5 38.9 2.9 ' +
        '42.5 4.8 48.4 3 47 3.9 48.2 5.6 48.7 7.6 48.4 9.1 47.6 10 46.8 11.4 47.6 5.6 63.2 5.3 54.6 ' +
        '2.9 62.5 4.8 64.2 3.9 62.8 6.6 64.4 4.5 64.6 6.2 65.3 10.5 44.6 10.7 45.3 10.1 46 3.8 42.2 ' +
        '2.8 41.4 8.4 54.1 31.6 46.9 8.8 65 51.2 33.7 24.5 48.9 26.5 49.3 28.8 49.3 32.7 47.6 22.9 ' +
        '48 25.5 43.8 23.8 43.7 27.7 44.3 29.9 44.8 35.9 49.9 21.5 92.1 32.6 46.5 51.7 48.2 40.1 ' +
        '48.1 23.3 61.8 11.6 73.4 12.7 75.8 15.2 74.3 18.3 75.7 15.2 76.2 17.8 76.7 23.4 81.1 5.9 ' +
        '63.7 5.8 61 34.6 41.4 19.2 53.6 14.7 62.9 15.6 61.3 32.4 62.2 6.9 57.3 25.8 38.4 30.2 39.5 ' +
        '44.2 28.6 15.8 39.2 22.5 43.9 25.2 78.3 56 79.3 13.6 64.3 11.8 65.4 22.5 78 22.1 77.7 32.4 ' +
        '37.3 15.9 64.1 21 38 21.1 35.5 27.8 22 37.8 32.9 23.7 28.7 37.8 39.7 44 37 11.9 74.9 14.9 ' +
        '75.5 17.8 76.3 13.4 64.9 22.1 77.9 20.4 78.6 22.3 77.5 10.3 63.3 18.2 76.3 15.7 76.1 13.4 ' +
        '76 14.7 85.6 13 82.1 12.7 80.6 12.8 79.4 13 78.5 18 78.2 18 78.5 18.3 79.2 18.7 80.2 20.3 ' +
        '72.6 60.9 62.3 20.1 78.1 20.1 78.2 11.3 67.3 15.9 66 11.5 66.5 22.1 55.6 25.9 58.1 16.9 ' +
        '62.6 36.5 24.6 31.2 30.1 26.9 35.8 21 83 15.7 35.4 17.7 28.1 20.7 20.5 31.1 48.5 39.2 52.5 ' +
        '22 47.1 34.6 44.9 16.9 51.5 11.8 61.8 44 54.6 35.9 54.6 31.4 55.5 26.6 54.5 23.2 53 20.6 ' +
        '51.3 12.1 47.5 42.9 61.3 37.9 44.3 6.2 65.2 17.7 56.6 60.1 47 18.5 49.4 18.5 62.7 33.6 46.6 ' +
        '12.9 59.9 59.4 70.7 22.2 46 9.7 58.3 38.5 86.3 42.6 90.5 52 62.1 44.4 82.2 48.3 41.9 22.9 ' +
        '95.8 7.6 66 20.4 59 44.2 48.6 28.5 47.8 26.5 47.9 21 79.2 43.3 67.6 19.3 100 29.8 96.8 35.4 ' +
        '94.3 25 47.6 23.8 47 22.9 46.4 41.7 43.4 23.6 44.8 24.7 44.7 26.1 44.9 28.2 45.2 30.2 45.6 ' +
        '56.2 39.5 30.3 47.3 17.2 70.6 13 63.8 11.9 69.7 33.2 90.2 28.2 93.1 17.4 97.3 49.8 86 22.7 ' +
        '45.3 12.6 52.6 24.2 98.8 51.5 69.4 15.3 78.3 15.4 79 15.5 80 15.8 81.4 18 84.6 20.4 77.2 ' +
        '20.5 77.1 21 76.8 23.1 75.2 36.3 69.1 14.6 49.3 18.9 43.6 21.6 44.7 20.6 76.6 39.2 77 15.1 ' +
        '43.3 20 88.3 10.1 51 14 57.3 15.5 89.5 26.8 82.9 21 65.5 23.8 86.1 27.4 65.8 23.6 68.9 30.8 ' +
        '71.1 16.2 93.7 16.5 58.9 30.3 86 26.1 89.4 28.5 79.1 43.5 73.2 33.7 80.2 49.6 76.2 26.4 ' +
        '73.2 15.2 54.5 10.8 62.9 13.9 63.7 8.6 61.2 20.1 41.9 22.8 41.5 25.4 41.7 28.4 42.2 31.6 ' +
        '43.1 36.6 47.2 52.3 55 33.6 51.2 30.4 51.9 26.9 51.7 24.1 50.7 21.9 49.4 20.3 48.2 61.3 ' +
        '54.5 14.7 64.5 11 55.4 7.9 63.2 7.8 64.6 8.7 63.5 14.6 65.5 7.1 65 8.3 65.6 21.2 46.1 18.8 ' +
        '46.4 16.8 46.9 31.5 46 32.3 45.5 18 12.8 24.8 14.4 32.7 17.2 40.9 21.2 48.8 26.2 55.8 32.2 ' +
        '61.4 39 13.8 39.3 11.5 32 9.4 25.7 8 20.5 7.8 16.6 9.3 14 12.7 12.7 23.6 6.6 30.3 8.3 37.8 ' +
        '11.7 45.7 16.7 53.3 23 15.3 31.2 13.4 23.8 12.4 17.3 12.7 12.1 14.6 8.5 18.3 6.6 30.5 1.7 ' +
        '36.7 3.5 43.6 7.2 50.7 12.8 17.9 21.9 17.7 14.3 18.8 8.3 21.3 4.1 25.3 1.9 25.9 6 29.3 1.7 ' +
        '17.6 64.4 15.6 47.4 57.1 78.4 62.8 62.5 62.8 46.8 60.5 70.7 63.4 54.5 59.7 30.3 61.9 39.9 ' +
        '61.7 38.9 15.6 46.9 15.8 39.3 59.6 29.9 56.2 20.8 16.3 34.4 16.7 31 35 0.2 40.5 2.1 46.2 ' +
        '6.1 53.7 15.9 51.5 12.4 18.3 23.9 20.4 17.5 22.3 12.6 31.5 0 24.8 8.6 32.4 0 17.9 65.6 16.3 ' +
        '55.9';
    const HEAD_MESH_E =
        '0 11 0 164 0 267 0 37 1 19 1 274 1 4 1 44 10 109 10 151 10 338 10 468 100 101 100 120 100 ' +
        '142 101 118 101 119 102 129 103 104 103 479 104 105 106 182 106 204 107 108 108 109 108 151 ' +
        '109 481 11 12 11 302 11 72 110 163 110 228 111 116 111 117 112 133 112 155 112 233 112 243 ' +
        '113 124 113 130 113 247 114 128 114 188 114 217 115 131 115 218 115 220 116 117 116 123 116 ' +
        '143 116 227 117 118 117 228 118 119 118 229 119 120 119 230 12 13 12 268 12 38 120 121 120 ' +
        '231 121 128 121 232 122 188 122 193 122 196 123 137 123 147 124 156 124 226 125 141 125 241 ' +
        '126 142 126 209 126 217 127 162 127 234 127 475 128 233 128 245 129 142 129 203 129 209 13 ' +
        '312 13 82 130 226 130 247 131 134 131 198 132 177 132 504 133 155 133 173 133 243 134 220 ' +
        '134 236 135 136 135 138 135 169 135 214 136 150 136 172 137 177 137 227 138 172 138 192 138 ' +
        '215 139 156 139 162 14 15 14 317 14 87 140 170 140 171 140 176 141 242 142 209 143 156 144 ' +
        '145 144 163 145 153 147 177 147 187 147 213 148 152 148 171 148 176 149 150 149 170 149 176 ' +
        '15 16 15 316 15 86 150 169 151 337 152 175 152 377 153 154 154 155 157 158 157 173 158 159 ' +
        '159 160 16 17 16 315 16 85 160 161 161 246 162 476 164 167 164 393 165 167 165 203 166 219 ' +
        '168 193 168 417 169 170 169 210 17 18 17 314 17 84 170 211 171 175 171 208 173 190 173 243 ' +
        '174 188 174 196 174 217 174 236 175 199 175 396 177 215 178 179 179 180 18 200 18 313 18 83 ' +
        '180 181 181 182 182 194 183 184 183 191 184 185 185 186 186 212 186 216 187 192 187 207 188 ' +
        '245 189 190 189 193 189 221 189 244 19 125 19 354 19 94 190 243 192 213 192 214 193 245 194 ' +
        '201 194 204 195 197 195 248 196 197 197 419 198 209 198 217 198 236 199 200 199 208 199 428 ' +
        '2 164 2 326 2 94 2 97 20 238 20 242 20 60 20 79 20 99 200 201 200 421 201 208 202 204 202 ' +
        '210 202 212 203 206 204 211 205 206 205 207 206 216 207 214 207 216 21 162 21 477 21 54 21 ' +
        '71 210 211 210 214 212 214 212 216 213 215 218 219 218 237 218 239 219 235 22 153 22 23 22 ' +
        '231 22 26 220 237 221 222 222 223 223 224 224 225 225 247 227 234 228 229 229 230 23 145 23 ' +
        '230 23 24 230 231 231 232 232 233 233 244 234 505 235 240 237 239 238 239 238 241 239 241 ' +
        '24 110 24 144 24 229 241 242 243 244 244 245 246 247 248 281 248 419 248 456 249 255 249 ' +
        '263 249 390 25 110 25 130 25 31 25 33 250 290 250 309 250 328 250 458 250 462 251 284 251 ' +
        '301 251 389 251 473 252 253 252 256 252 380 252 451 253 254 253 374 253 450 254 339 254 373 ' +
        '254 449 255 261 255 263 255 339 255 359 256 341 256 381 256 452 257 258 257 259 257 386 257 ' +
        '443 258 286 258 385 258 442 259 260 259 387 259 444 26 112 26 154 26 232 260 388 260 445 ' +
        '260 467 261 340 261 446 261 448 262 369 262 418 262 428 262 431 263 359 263 466 263 467 264 ' +
        '356 264 368 264 372 264 447 265 340 265 353 265 372 265 446 266 330 266 371 266 423 266 425 ' +
        '267 269 267 302 267 393 268 271 268 302 268 312 269 270 269 303 269 391 27 159 27 223 27 28 ' +
        '27 29 270 304 270 322 270 409 271 272 271 303 271 311 272 304 272 310 272 407 273 287 273 ' +
        '335 273 375 273 422 274 275 274 354 274 457 274 461 275 281 275 440 276 293 276 300 276 342 ' +
        '276 353 276 445 277 329 277 343 277 350 277 355 278 279 278 294 278 344 278 439 279 331 279 ' +
        '358 279 360 279 429 28 158 28 222 28 56 280 330 280 346 280 347 280 352 280 411 280 425 281 ' +
        '363 282 283 282 295 282 334 282 443 283 293 283 444 283 445 284 298 284 301 284 332 284 472 ' +
        '285 295 285 336 285 417 285 441 286 384 286 414 286 441 287 291 287 375 287 410 287 432 288 ' +
        '361 288 397 288 435 288 506 289 305 289 392 289 455 29 160 29 224 29 30 290 305 290 328 290 ' +
        '392 291 306 291 375 291 409 292 306 292 308 292 325 292 407 293 300 293 333 293 334 294 327 ' +
        '294 331 294 358 294 455 295 296 295 442 296 299 296 334 296 336 297 299 297 332 297 338 297 ' +
        '470 298 300 298 333 299 333 299 337 3 195 3 196 3 236 3 51 30 161 30 225 30 247 300 301 300 ' +
        '383 301 368 302 303 303 304 304 408 305 328 305 392 305 460 306 307 306 375 306 408 307 320 ' +
        '307 325 307 375 308 324 308 415 309 392 309 438 309 459 31 111 31 226 31 228 310 311 310 ' +
        '415 311 312 313 314 313 406 313 421 314 315 314 405 315 316 315 404 316 317 316 403 317 402 ' +
        '318 319 318 324 318 402 319 320 319 325 319 403 32 140 32 194 32 208 32 211 320 321 320 404 ' +
        '321 335 321 375 321 405 322 391 322 410 322 426 323 361 323 366 323 454 323 507 324 325 326 ' +
        '327 326 328 326 370 326 393 326 460 326 462 327 358 327 391 327 460 328 460 329 330 329 349 ' +
        '329 371 33 130 33 246 33 247 330 347 330 348 331 358 332 333 332 471 333 334 335 406 335 ' +
        '424 336 337 337 338 338 469 339 390 339 448 34 127 34 139 34 143 34 227 340 345 340 346 341 ' +
        '362 341 382 341 453 341 463 342 353 342 359 342 467 343 357 343 412 343 437 344 360 344 438 ' +
        '344 440 345 346 345 352 345 372 345 447 346 347 346 448 347 348 347 449 348 349 348 450 349 ' +
        '350 349 451 35 111 35 124 35 143 35 226 350 357 350 452 351 412 351 417 351 419 352 366 352 ' +
        '376 353 383 353 446 354 370 354 461 355 371 355 429 355 437 356 389 356 454 356 508 357 453 ' +
        '357 465 358 371 358 423 358 429 359 446 359 467 36 101 36 142 36 203 36 205 360 363 360 420 ' +
        '361 401 361 509 362 382 362 398 362 463 363 440 363 456 364 365 364 367 364 394 364 434 365 ' +
        '379 365 397 366 401 366 447 367 397 367 416 367 435 368 383 368 389 369 395 369 396 369 400 ' +
        '37 167 37 39 37 72 370 462 371 429 372 383 373 374 373 390 374 380 376 401 376 411 376 433 ' +
        '377 396 377 400 378 379 378 395 378 400 379 394 38 41 38 72 38 82 380 381 381 382 384 385 ' +
        '384 398 385 386 386 387 387 388 388 466 389 474 39 165 39 40 39 73 391 393 391 423 392 439 ' +
        '394 395 394 430 395 431 396 428 398 414 398 463 399 412 399 419 399 437 399 456 4 275 4 45 ' +
        '4 5 40 185 40 74 40 92 401 435 402 403 403 404 404 405 405 406 406 418 407 408 407 415 408 ' +
        '409 409 410 41 42 41 73 41 81 410 432 410 436 411 416 411 427 412 465 413 414 413 417 413 ' +
        '441 413 464 414 463 416 433 416 434 417 465 418 421 418 424 42 183 42 74 42 80 420 429 420 ' +
        '437 420 456 421 428 422 424 422 430 422 432 423 426 424 431 425 426 425 427 426 436 427 434 ' +
        '427 436 43 106 43 146 43 202 43 57 430 431 430 434 432 434 432 436 433 435 438 439 438 457 ' +
        '438 459 439 455 44 125 44 237 44 241 44 45 440 457 441 442 442 443 443 444 444 445 445 467 ' +
        '447 454 448 449 449 450 45 220 45 51 450 451 451 452 452 453 453 464 454 510 455 460 457 ' +
        '459 458 459 458 461 459 461 46 113 46 124 46 225 46 63 46 70 461 462 463 464 464 465 466 ' +
        '467 468 469 468 481 468 482 469 470 469 483 47 100 47 114 47 121 47 126 470 471 470 484 471 ' +
        '472 471 485 472 473 472 486 473 474 473 511 474 512 474 513 48 115 48 219 48 49 48 64 475 ' +
        '514 475 476 475 515 476 477 476 487 477 478 477 488 478 479 478 489 479 480 479 490 480 481 ' +
        '480 491 481 492 482 483 482 492 482 493 49 102 49 129 49 131 49 209 483 484 483 494 484 485 ' +
        '484 495 485 486 485 496 486 516 486 517 5 195 5 281 5 51 50 101 50 117 50 118 50 123 50 187 ' +
        '50 205 487 518 487 488 487 519 488 489 488 497 489 490 489 498 490 491 490 499 491 492 491 ' +
        '500 492 501 493 494 493 501 493 520 494 495 494 521 51 134 495 496 495 522 496 523 496 524 ' +
        '497 525 497 498 497 526 498 499 498 527 499 500 499 502 500 501 500 503 52 105 52 223 52 53 ' +
        '52 65 501 528 502 529 502 503 503 530 53 224 53 225 53 63 54 103 54 478 54 68 54 71 55 107 ' +
        '55 193 55 221 55 65 56 157 56 190 56 221 57 146 57 186 57 212 57 61 58 132 58 172 58 215 58 ' +
        '531 59 166 59 235 59 75 6 122 6 168 6 197 6 351 60 166 60 75 60 99 61 146 61 185 61 76 62 ' +
        '183 62 76 62 78 62 96 63 104 63 105 63 70 64 102 64 129 64 235 64 98 65 222 65 66 66 105 66 ' +
        '107 66 69 67 103 67 109 67 480 67 69 68 104 68 70 69 104 69 108 7 163 7 25 7 33 70 156 70 ' +
        '71 71 139 72 73 73 74 74 184 75 166 75 240 75 99 76 146 76 184 76 77 77 146 77 90 77 96 78 ' +
        '191 78 95 79 166 79 218 79 239 8 168 8 285 8 55 8 9 80 191 80 81 81 82 83 182 83 201 83 84 ' +
        '84 181 84 85 85 180 85 86 86 179 86 87 87 178 88 178 88 89 88 95 89 179 89 90 89 96 9 107 9 ' +
        '151 9 336 90 180 90 91 91 106 91 146 91 181 92 165 92 186 92 206 93 132 93 137 93 234 93 ' +
        '532 94 141 94 370 95 96 97 141 97 167 97 240 97 242 97 98 97 99 98 129 98 165 98 240 99 240 ' +
        '512 508 508 510 510 507 507 509 504 532 532 505 505 514 516 511 511 513 512 513 514 515 515 ' +
        '518 523 517 516 517 519 525 520 521 521 522 522 524 523 524 527 529 530 528 528 520 506 509 ' +
        '504 531 518 519 527 526';
    const HEAD_MESH_D =
        '77778888788700056050666777777755040000555000000000055556677700000780005000000000000070550000' +
        '00000000000000000077756500065600066600077708676066667776507876078007775660000007707777776660' +
        '66560500000888000066888800076778870000077655505656550000555500000666606666505666660000000005' +
        '65000588888855558888899888888888888888888888888889890608998887777888888899998888888777888666' +
        '68887808078888888888999998888888888886668888888999999999998888888888877778886668888887070999' +
        '88889899899889999880855599988888888887870888555000777777777777777766658778788878777888888888' +
        '88885558889997788888000099888899988888898988888888844048888888998888888888888890000887788888' +
        '78787788788987777778898888887777777778888888887678887877888888888666877777808867088888888888' +
        '88776608887888878888866568888888888808888999888888888788888555508888877880000888888888800000' +
        '00000000006567660000878788888885550550000000006566667607777000000050666650006550000777766666' +
        '56000000088880006666666560000067677666600675550007760006666666600088780006677777777666666888' +
        '666666660000886770000070087770008880077066770057000';
    const HEAD_MESH_Z =
        '21 27 22 24 28 27 24 2 23 24 23 20 19 18 18 18 19 18 16 26 22 -15 9 7 5 1 11 9 10 6 4 -2 6 ' +
        '1 -18 -6 8 18 17 15 11 14 12 5 25 26 0 13 17 16 -1 25 9 5 -8 19 11 4 -27 17 19 7 7 3 15 14 ' +
        '14 9 -2 13 -3 -9 18 15 12 18 7 9 7 21 11 14 16 13 16 16 16 16 11 11 11 10 10 -29 24 9 9 19 ' +
        '15 19 10 6 15 0 5 8 8 20 19 17 2 -6 12 0 16 20 -11 -3 1 6 10 12 21 -11 -4 25 14 -26 15 13 0 ' +
        '19 -29 11 22 -10 -15 -20 -16 -14 4 23 11 -11 5 7 8 -12 7 -3 -8 24 11 9 10 11 -7 10 9 8 6 4 ' +
        '-21 3 21 13 18 18 23 -6 -1 9 -21 11 20 14 2 -21 14 14 13 13 10 9 9 8 7 -6 19 15 12 9 -10 19 ' +
        '8 26 23 25 18 15 16 12 2 10 4 4 7 0 11 15 -2 2 1 -13 -5 -20 4 17 21 17 23 14 12 9 6 3 -3 ' +
        '-20 0 3 6 9 11 13 -28 16 21 23 23 22 16 24 23 12 15 17 2 2 27 30 25 30 26 27 29 30 24 29 28 ' +
        '31 31 30 20 30 29 31 27 23 21 24 24 21 22 22 28 29 34 25 27 27 30 28 33 34 33 27 26 24 17 ' +
        '25 24 23 21 35 26 31 32 32 34 32 34 32 22 23 23 24 22 22 21 27 21 20 19 18 20 20 20 20 21 ' +
        '22 22 22 25 19 21 22 23 24 24 25 28 26 34 34 34 22 29 29 29 29 31 24 32 24 28 31 31 30 27 ' +
        '25 24 25 30 32 26 25 24 24 24 30 27 18 23 28 22 18 26 22 30 19 24 25 31 29 28 22 28 15 18 ' +
        '18 26 24 24 32 25 27 28 29 30 27 29 24 26 23 21 20 18 17 24 26 17 24 21 21 22 21 20 22 23 ' +
        '23 25 28 25 24 24 21 25 24 20 26 26 18 23 25 22 28 26 28 19 25 23 22 25 26 25 23 26 25 28 ' +
        '27 29 26 29 31 32 33 31 28 30 29 27 25 24 23 21 25 27 28 26 27 24 26 25 23 23 23 30 31 20 ' +
        '25 28 29 28 26 23 -31 -26 -20 -12 -4 5 13 15 21 24 25 24 -30 -24 -16 -8 1 9 9 14 18 19 -27 ' +
        '-20 -12 -4 3 -17 -10 -35 -34 16 18 22 17 19 23 23 23 -34 -33 22 21 -32 -31 5 10 14 19 18 ' +
        '-28 -25 -23 -3 -20 -6 -35 -35';
    const HEAD_MESH_N =
        '29d3cc3db14827d35d34c07929d28d34d3db5f96f834d35d28d3bc2ac4ea2b515427c18c17a08925c3cb3cb2ca2c' +
        '90790891aa17508817b19b5e80991b85f87f80891b80790970581951540791491aa0991551ba3da19a2933d81b72' +
        '9c88f0781a41ba18b14906716a0760752ca2d93d81b827d23aa7f3d6af78f76f71ab1aa17b25c24b419329159079' +
        '0891835e970a41a1a809709716a16b18314706807909928c26c24b07906815a1b815607607607816a16b16b15914' +
        '80860a73d70671731570751a915528307a1561a61a51841950750a83d707907617b28c15a0852d91b61a526d4db2' +
        '7d25c15a0863da4db3da3d93d916407a29d0793d718b26d0a60a71b91a41ba1563cb1b718423a24a06a0990998f8' +
        '4e92d90a90971561a81b9ae809608808a34c14834c15529d28d18b09907a08908a08a09819b16509808809909509' +
        '71940891562c62d70772ca2cb2bb1b91b809917406917a18b17c16b1591732d71561b63c43d51b83c42b50890770' +
        '562d92c975f68facdb7e37d38e58e68f45d3cc3cb5dc6dc67f69f5bea8e79f48e4ae6f96ae6cd6f96f769f6cd68f' +
        '7ae76faaeb7e68f75f5ae6aea6e4bd4db5aecad7ec8ce39d07778facd4bd48e64e97f56e99fa8f5dc5dc6eb7cd38' +
        'd64e1658eb7e47f67f84ae4bd48e45e44d71c63d65f68f69fc9d60961c7be8ae7af57f47ec9d84e77f68f69f38d3' +
        '6e44d68f77f56e7ce96f99f98f77f57f46e56e66f85f99f7be7eb87fc9e86fa9f6bea6ecad58f96f9beabdb9eabe' +
        'a8f7be7eb67f98f58e38d56e9ae6dc9ce9be27d35d55e99f4db4db4db5eb6ebb8e68f68f8eb48e9be8be5cdbbd5b' +
        'da6f8cdbae64e54e57f6ae5ae6f65ea5dc6ae8afa6f7be5cd6e49ae79f59f75fa6e48e69f58f69f59f58f79f49ea' +
        '7f7af69f6ae9ae8afbae69fa6f9dc8dc88f5dc4cc3bd5be6be6aeb9e67f58e48e47e56e76fc9d7eca6f9cdbdbaeb' +
        '7ceadc9cd69f88f97f5dc6cd42c63d83ea4eb4dc5dd7d26325324423522622832a51b72c93da4db5d35224323423' +
        '632741960a81b92cb3d343334325416518425416283173cadc9dc8dcadc9dc6dd7dd7d272362c5dc4d3623527098' +
        '1ba2bb4db3c352333334508324517292283';
    const HEAD_MESH_M =
        '14 50 77 -62 15 52 78 -64 16 55 78 -66 17 57 77 -69 18 63 69 -74 32 73 58 -82 42 2 3 -3 43 ' +
        '53 62 -62 50 1 2 -1 57 47 63 -56 58 44 -7 -44 61 44 61 -53 62 31 42 -37 76 40 54 -48 77 46 ' +
        '63 -55 78 23 31 -28 80 1 1 -1 83 63 68 -73 84 57 76 -68 85 54 77 -65 86 52 77 -63 87 50 76 ' +
        '-61 88 42 61 -51 89 47 67 -56 90 50 71 -61 91 52 70 -62 93 12 -4 -11 95 39 54 -47 96 40 56 ' +
        '-48 106 57 64 -66 116 0 1 0 123 5 21 -8 132 28 -7 -27 135 60 32 -65 136 67 16 -70 137 11 20 ' +
        '-13 138 51 23 -55 140 80 52 -88 146 50 66 -60 147 22 38 -28 148 89 49 -97 149 81 36 -87 150 ' +
        '75 27 -80 152 90 51 -98 169 68 39 -74 170 74 45 -81 171 84 58 -93 172 58 3 -59 175 85 60 ' +
        '-95 176 86 44 -93 177 26 19 -29 178 46 70 -57 179 50 75 -61 180 52 75 -63 181 55 74 -66 182 ' +
        '60 66 -70 183 11 17 -14 184 7 11 -9 185 13 19 -16 186 20 34 -25 187 21 41 -27 191 3 5 -4 ' +
        '192 42 40 -48 194 67 61 -76 199 79 65 -89 200 71 68 -81 201 70 66 -80 202 56 56 -64 204 62 ' +
        '58 -71 207 21 41 -27 208 78 63 -87 210 61 49 -68 211 68 53 -76 212 48 58 -57 213 35 35 -40 ' +
        '214 49 49 -56 215 39 17 -42 216 21 36 -26 227 0 7 -1 234 -1 0 1 262 73 58 -82 272 2 3 -3 ' +
        '273 53 62 -62 280 1 2 -1 287 47 63 -56 288 44 -7 -44 291 44 61 -53 292 31 42 -37 306 40 54 ' +
        '-48 307 46 63 -55 308 23 31 -28 310 1 1 -1 313 63 68 -73 314 57 76 -68 315 54 77 -65 316 52 ' +
        '77 -63 317 50 76 -61 318 42 61 -51 319 47 67 -56 320 50 71 -61 321 52 70 -62 323 12 -4 -11 ' +
        '324 39 54 -47 325 40 56 -48 335 57 64 -66 345 0 1 0 352 5 21 -8 361 28 -7 -27 364 60 32 -65 ' +
        '365 67 16 -70 366 11 20 -13 367 51 23 -55 369 80 52 -88 375 50 66 -60 376 22 38 -28 377 89 ' +
        '49 -97 378 81 36 -87 379 75 27 -80 394 68 39 -74 395 74 45 -81 396 84 58 -93 397 58 3 -59 ' +
        '400 86 44 -93 401 26 19 -29 402 46 70 -57 403 50 75 -61 404 52 75 -63 405 55 74 -66 406 60 ' +
        '66 -70 407 11 17 -14 408 7 11 -9 409 13 19 -16 410 20 34 -25 411 21 41 -27 415 3 5 -4 416 ' +
        '42 40 -48 418 67 61 -76 421 70 66 -80 422 56 56 -64 424 62 58 -71 427 21 41 -27 428 78 63 ' +
        '-87 430 61 49 -68 431 68 53 -76 432 48 58 -57 433 35 35 -40 434 49 49 -56 435 39 17 -42 436 ' +
        '21 36 -26 447 0 7 -1 454 -1 0 1 504 28 -28 -24 505 -1 -8 2 506 43 -9 -42 507 12 -11 -11 509 ' +
        '28 -11 -27 510 -1 -2 1 514 -2 -7 3 531 30 -29 -26 532 13 -23 -9, 0 1 -1 -1 11 1 -1 -1 12 1 ' +
        '-1 -1 13 1 -1 -1 14 1 -1 -1 15 1 -1 -1 16 1 -1 -1 17 1 -1 0 32 0 0 -1 37 -4 -3 -8 38 -4 -4 ' +
        '-8 39 -9 -9 -18 40 -13 -13 -27 41 -8 -8 -17 42 -12 -11 -25 43 -12 -12 -25 48 0 0 -1 57 -11 ' +
        '-11 -24 59 0 0 -1 60 0 0 -1 61 -15 -15 -31 62 -15 -15 -32 64 -1 0 -1 72 -4 -4 -9 73 -9 -8 ' +
        '-18 74 -13 -12 -27 75 0 0 -1 76 -15 -15 -32 77 -15 -14 -31 78 -15 -15 -31 80 -11 -11 -23 81 ' +
        '-7 -7 -15 82 -4 -4 -8 83 -2 -2 -4 84 -3 -3 -7 85 -4 -4 -8 86 -4 -4 -9 87 -4 -4 -8 88 -12 ' +
        '-11 -24 89 -12 -12 -25 90 -13 -12 -26 91 -13 -12 -26 92 -9 -9 -20 95 -14 -13 -29 96 -14 -14 ' +
        '-30 97 -1 -1 -1 98 -1 -1 -2 99 -1 -1 -1 102 0 0 -1 106 -10 -9 -20 129 0 0 -1 146 -15 -14 ' +
        '-31 165 -6 -5 -12 166 0 0 -1 167 -2 -2 -4 169 0 0 -1 178 -8 -8 -17 179 -8 -8 -18 180 -9 -8 ' +
        '-18 181 -8 -8 -16 182 -5 -5 -11 183 -14 -14 -30 184 -15 -14 -31 185 -15 -14 -31 186 -12 -11 ' +
        '-24 191 -14 -13 -29 194 -2 -2 -5 201 -1 -1 -1 202 -7 -6 -14 203 -1 -1 -2 204 -4 -4 -9 205 0 ' +
        '0 -1 206 -3 -3 -7 207 -1 -1 -2 210 -2 -2 -4 211 -1 -1 -3 212 -6 -6 -12 214 -1 -1 -3 216 -5 ' +
        '-5 -11 219 0 0 -1 235 -1 -1 -1 240 -1 -1 -2 262 1 0 1 267 8 -2 4 268 9 -2 4 269 19 -5 10 ' +
        '270 29 -7 14 271 18 -4 9 272 26 -6 13 273 26 -6 13 278 1 0 0 287 25 -6 12 289 1 0 0 290 1 0 ' +
        '0 291 33 -8 16 292 33 -8 16 294 1 0 1 302 9 -2 5 303 19 -4 9 304 28 -7 14 305 1 0 1 306 33 ' +
        '-8 17 307 32 -8 16 308 33 -8 16 310 24 -6 12 311 16 -4 8 312 8 -2 4 313 4 -1 2 314 8 -2 4 ' +
        '315 9 -2 4 316 9 -2 5 317 9 -2 4 318 26 -6 13 319 27 -6 13 320 28 -7 14 321 27 -6 14 322 21 ' +
        '-5 10 324 30 -7 15 325 31 -7 15 326 2 0 1 327 2 -1 1 328 1 0 1 331 1 0 0 335 21 -5 10 358 1 ' +
        '0 0 375 32 -8 16 391 12 -3 6 392 1 0 0 393 4 -1 2 394 1 0 0 402 17 -4 9 403 19 -4 9 404 19 ' +
        '-4 9 405 17 -4 9 406 11 -3 6 407 32 -7 16 408 33 -8 16 409 33 -8 16 410 26 -6 13 415 30 -7 ' +
        '15 418 5 -1 2 421 1 0 1 422 14 -3 7 423 3 -1 1 424 10 -2 5 425 1 0 0 426 7 -2 3 427 2 0 1 ' +
        '430 4 -1 2 431 3 -1 1 432 13 -3 6 434 3 -1 2 436 12 -3 6 439 1 0 0 455 1 0 1 460 2 0 1, 0 ' +
        '-20 3 20 1 -2 0 2 2 -6 1 6 11 -22 3 22 12 -24 3 23 13 -24 3 24 14 -24 3 24 15 -23 3 23 16 ' +
        '-21 3 21 17 -18 2 17 18 -9 1 9 19 -3 0 3 20 -2 0 3 32 0 0 2 36 0 0 1 37 -12 4 25 38 -16 4 ' +
        '30 39 -5 5 33 40 -1 5 37 41 -10 5 36 42 -5 6 39 43 4 3 24 44 -1 0 2 45 0 0 1 48 0 0 2 49 0 ' +
        '0 1 57 4 2 17 59 -1 0 3 60 -2 1 4 61 4 5 32 62 2 5 37 64 0 0 3 72 -15 4 29 73 -8 5 36 74 -3 ' +
        '5 39 75 -1 1 4 76 3 5 35 77 1 5 38 78 2 5 37 79 -1 0 2 80 -6 5 39 81 -11 5 35 82 -17 4 30 ' +
        '83 -6 2 13 84 -12 3 25 85 -14 4 28 86 -16 4 30 87 -17 4 31 88 -5 6 39 89 -4 6 39 90 -3 5 39 ' +
        '91 -1 5 37 92 2 3 23 94 -4 1 4 95 -2 6 40 96 0 5 39 97 -4 1 8 98 -1 1 6 99 -3 1 6 102 0 0 2 ' +
        '106 1 4 26 115 0 0 1 125 -2 0 3 129 0 0 2 141 -3 1 4 146 2 5 36 164 -10 1 10 165 -1 3 20 ' +
        '166 -1 0 3 167 -7 2 14 178 -11 5 37 179 -9 5 37 180 -8 5 36 181 -6 4 32 182 -3 3 21 183 0 5 ' +
        '39 184 1 5 37 185 3 5 35 186 4 3 21 191 -1 6 39 194 0 1 9 199 -1 0 1 200 -3 0 3 201 -2 1 5 ' +
        '202 2 1 9 203 0 1 5 204 2 2 11 206 1 1 7 208 0 0 1 210 0 0 1 211 1 0 3 212 1 1 4 216 2 1 6 ' +
        '218 0 0 2 219 0 0 3 220 0 0 1 235 -1 1 4 237 -1 0 2 238 -2 0 3 239 -1 0 2 240 -1 1 5 241 -2 ' +
        '0 3 242 -3 1 4 250 -3 0 2 262 -2 0 0 266 -1 0 0 267 -26 2 12 268 -31 2 16 269 -34 1 5 270 ' +
        '-37 0 1 271 -37 1 10 272 -40 1 5 273 -25 -1 -4 274 -2 0 1 275 -1 0 0 278 -2 0 0 279 -1 0 0 ' +
        '287 -17 -1 -4 289 -3 0 1 290 -5 0 2 291 -33 0 -4 292 -37 0 -2 294 -3 0 0 302 -30 2 14 303 ' +
        '-36 1 8 304 -39 0 3 305 -4 0 1 306 -35 0 -3 307 -38 0 -1 308 -38 0 -2 309 -2 0 1 310 -39 1 ' +
        '6 311 -36 2 11 312 -30 2 17 313 -14 1 6 314 -25 2 12 315 -29 2 14 316 -31 2 16 317 -31 2 17 ' +
        '318 -40 1 5 319 -40 1 4 320 -39 0 3 321 -37 0 1 322 -23 0 -2 324 -40 0 2 325 -39 0 0 326 -8 ' +
        '1 4 327 -6 0 1 328 -6 0 3 331 -2 0 0 335 -26 0 -1 344 -1 0 0 354 -3 0 2 358 -2 0 0 370 -4 0 ' +
        '3 375 -36 0 -2 391 -20 0 1 392 -3 0 1 393 -14 1 7 395 -1 0 0 402 -37 1 10 403 -37 1 9 404 ' +
        '-36 1 8 405 -32 1 6 406 -21 0 3 407 -39 0 0 408 -38 0 -1 409 -35 0 -3 410 -21 -1 -4 415 -40 ' +
        '0 1 418 -9 0 0 421 -5 0 2 422 -9 0 -2 423 -5 0 0 424 -11 0 -2 426 -7 0 -1 428 -1 0 0 430 -1 ' +
        '0 0 431 -3 0 -1 432 -4 0 -1 436 -6 0 -2 438 -2 0 0 439 -3 0 0 440 -1 0 0 455 -4 0 1 457 -2 ' +
        '0 1 458 -3 0 2 459 -2 0 1 460 -5 0 1 461 -3 0 2 462 -4 0 3, 27 0 15 -2 28 0 15 -2 29 -1 13 ' +
        '-1 30 -1 9 0 56 -1 11 -1 113 0 1 0 157 -1 21 -2 158 -1 28 -3 159 -1 29 -3 160 -1 24 -2 161 ' +
        '-2 16 0 173 -2 11 0 189 0 1 0 190 -1 6 0 221 0 3 0 222 0 4 0 223 0 4 0 224 0 3 0 225 0 2 0 ' +
        '246 -3 9 1 247 -1 5 1 257 0 15 -2 258 0 15 -2 259 -1 13 -1 260 -1 9 0 286 -1 11 -1 342 0 1 ' +
        '0 384 -1 21 -2 385 -1 28 -3 386 -1 29 -3 387 -1 24 -2 388 -2 16 0 398 -2 11 0 413 0 1 0 414 ' +
        '-1 6 0 441 0 3 0 442 0 4 0 443 0 4 0 444 0 3 0 445 0 2 0 466 -3 9 1 467 -1 5 1, 8 0 -2 0 9 ' +
        '0 -4 1 21 0 -4 1 27 0 -2 0 28 0 -2 0 29 0 -2 0 30 0 -1 0 46 0 -6 1 52 -1 -22 4 53 -1 -16 3 ' +
        '54 0 -1 0 55 0 -6 1 56 0 -1 0 63 -1 -20 4 65 -1 -20 4 66 -1 -24 5 68 -1 -10 2 69 0 -3 1 70 ' +
        '-1 -9 2 71 -1 -8 2 104 0 -6 1 105 -2 -26 5 107 -1 -13 3 108 0 -2 0 113 0 -1 0 124 0 -1 0 ' +
        '139 0 -1 0 151 0 -1 0 156 0 -1 0 157 0 -1 0 158 0 -1 0 159 0 -1 0 160 0 -1 0 161 0 -1 0 189 ' +
        '0 -1 0 193 0 -1 0 221 0 -3 1 222 0 -6 1 223 0 -7 1 224 0 -6 1 225 0 -3 1 247 0 -1 0 251 0 ' +
        '-4 1 257 0 -2 0 258 0 -2 0 259 0 -2 0 260 0 -1 0 276 0 -6 1 282 -1 -22 4 283 -1 -16 3 284 0 ' +
        '-1 0 285 0 -6 1 286 0 -1 0 293 -1 -20 4 295 -1 -20 4 296 -1 -24 5 298 -1 -10 2 299 0 -3 1 ' +
        '300 -1 -9 2 301 -1 -8 2 333 0 -6 1 334 -2 -26 5 336 -1 -13 3 337 0 -2 0 342 0 -1 0 353 0 -1 ' +
        '0 368 0 -1 0 383 0 -1 0 384 0 -1 0 385 0 -1 0 386 0 -1 0 387 0 -1 0 388 0 -1 0 413 0 -1 0 ' +
        '417 0 -1 0 441 0 -3 1 442 0 -6 1 443 0 -7 1 444 0 -6 1 445 0 -3 1 467 0 -1 0';

    // ── Brain mesh (stage 1) ──
    //
    // The ICBM 152 average brain seen from its left: cerebrum, cerebellum and
    // stem, a real 3D surface simplified to triangles that crowd along the
    // folds. Built by tools/make-brain.js (--write replaces these arrays).
    // Same storage as the face: vertices, edges, and one depth digit per edge,
    // 1 back .. 9 front. Only what the viewer can see is in it.
    const BRAIN_MESH_XY =
        '63.4 42.7 59.1 41.4 68.7 43.2 56.4 49.3 59.7 35.6 57.1 56.5 56.1 45.6 53.3 38.8 50.9 45.3 ' +
        '63.1 50.1 65.6 37.5 66.5 33.6 61.1 29.5 54.7 24.1 49.4 33.2 71.7 47.5 64.4 46.5 63.1 56.8 ' +
        '56.5 33.3 51 37.8 48.1 49.4 47.5 51.6 44.1 27.2 59.6 23.5 51.9 31.6 53.6 36.4 50 59.1 45.6 ' +
        '38.9 48.4 54.6 46.7 44.6 72.4 36.4 64 59.3 47.3 26.7 72.1 32.9 53.6 62.8 45.3 60.5 45.2 ' +
        '42.2 41.8 33.2 38.9 30.1 59.5 15.6 49.7 25.7 39.3 46.3 34.4 26.2 63.6 18.7 43.9 50.7 43.5 ' +
        '24 41.7 23.9 40 40.9 74.6 39.1 70.6 51.2 66.8 54 67.1 27.8 49.7 20.1 48.1 62.7 41.4 42.7 ' +
        '36.2 37.5 65.6 21.2 59 61.9 53.1 20.6 38.5 57.2 37.7 45.3 34.3 38.4 31.9 41.8 30.7 31.8 ' +
        '77.7 37.7 75.9 35.4 77.3 30.4 70.9 23 54.7 17.6 41.1 53 78.8 48.6 80.5 41.1 73.8 17.6 69.4 ' +
        '60.7 30 39.5 48.6 13.6 44.1 16.4 38.5 54.1 35.4 46.5 33.4 30.7 47.1 17.5 43.8 65.6 36.4 ' +
        '56.6 26.7 43.8 81.4 38 56.1 16.7 39.8 65.8 33.1 51.7 81 47.4 81.6 30.8 77.8 64.3 70 15.1 ' +
        '53.2 64.9 26.2 29.4 25.5 34.4 22 40.5 20.7 43.2 74.8 57.6 73.2 61.1 67.9 14.8 49.4 69.1 ' +
        '38.3 19.6 37.5 22.4 32 58.8 32.9 28.2 30.9 25.9 25.3 32.2 19.2 51.1 16.3 40.7 85.7 45.9 89 ' +
        '41.3 76.6 23.1 72 68.4 53.7 14.8 58.3 11.1 34.8 24.5 34.3 20.1 28 48.7 67 64 64.3 12 61 ' +
        '14.3 40.3 70.2 39.8 15.3 33.3 64.2 34.9 59.9 31.6 23.8 22.3 48.4 84.6 50.5 87.6 33.8 79.1 ' +
        '55 80.9 21.4 68.8 69.8 72.8 12.5 71.4 60.5 65.6 61.9 30.2 45.4 33.8 47.8 23.7 24.5 16.5 ' +
        '49.9 17.5 35.5 18.7 39.2 85.1 34.8 77 70.7 21 29.7 85.3 27.1 79.3 19.1 73.7 74.7 52.3 10.4 ' +
        '43.9 14.8 29.6 49.9 32.8 49.3 29.6 54.2 28 19.7 26.3 51.2 15.1 37.3 58.1 61 54.6 62.8 48.3 ' +
        '13.3 40.8 11.1 31.2 18.4 26.3 22.2 13.9 44.5 79.6 73.7 68.9 15 65.3 68.8 37.6 14.9 36.4 ' +
        '11.2 28.9 58.1 21.4 55.5 13.5 51.4 84.1 22.7 81.7 59 47 69.1 35.1 70.4 31.7 64.3 10.3 48.3 ' +
        '91.5 50.7 86.1 55.4 85.2 66.1 65.7 13.7 46.2 10.5 17.3 27.5 7.5 40.3 8.4 44.1 75.6 57.8 ' +
        '67.1 73.6 66.1 62.2 53.6 9.1 41.8 73.6 28.9 63.9 28.6 57.3 16.5 57.1 11 37.6 82.1 76.9 76.7 ' +
        '13 70.4 77.6 62.7 7.8 51.1 7 30.3 16 23.1 57.4 21.7 22.6 74 79.7 81.6 16.4 66.5 8.4 45.1 ' +
        '73.4 42.4 11.3 26.7 61.5 14.3 30.4 10.4 52.4 93.5 40 50 67.7 37.6 71.7 30.1 70.2 12.5 55 ' +
        '91.1 30.9 69.1 10.7 63.7 70.7 62.7 12 48.5 70.5 25.1 18.6 17.7 56.3 85.6 57 58.1 6.1 32.2 ' +
        '12.4 26.9 13.4 5.2 44.1 64.6 69 63.3 65.3 54.6 63.7 6.4 49.1 72.2 10.5 45.2 7.8 37.5 72.3 ' +
        '10.9 55.9 9.1 32.2 95.1 44.8 86.1 67.7 85.5 70.8 86.9 60.6 74.1 14.8 57.6 1.8 43.8 11 82.4 ' +
        '16.6 61.3 68.9 55.7 8.3 39.9 8.3 15.3 27 89.2 24.3 84.9 17.4 76.7 12.2 72.1 6.8 63.1 75.1 ' +
        '59.6 65.2 48.3 3.5 33.9 10.5 29.3 60.2 23.4 17.7 17.8 22.7 15.4 23.6 6.6 53.7 95.6 51.8 80 ' +
        '12.8 45.5 73.7 46.1 8.1 94.9 35.8 34.8 70.6 31.4 62.7 7.7 34.9 91.5 64.1 92.1 32.8 64.2 ' +
        '10.2 37.9 73.9 40.8 10.1 31.7 71.6 31.4 13.6 27.1 14.5 19.9 18.4 92 56.4 70.6 79.8 75.7 9.9 ' +
        '64.8 4.4 61 62.2 51.9 66.9 23.2 58.6 24.5 17.5 11.3 55.4 10.4 30.8 91 67.4 90.9 31.1 85.7 ' +
        '75.2 84.2 20 68.1 4.7 37.6 11 6.8 40.5 4.3 50.3 5.8 47.2 91.2 61.4 90.3 27 88.3 19.9 62.6 ' +
        '71.2 60.3 3.4 57.3 61.1 47.6 66.6 43.2 6.3 27.5 67.7 27.6 59.6 33.7 11 28 64.5 15.6 22 8.3 ' +
        '28.4 4.4 38.5 99.2 42.4 77.8 9.9 75.5 5.7 70.5 7.5 63.1 7.1 35.9 72.6 76.7 80.9 44.6 72.8 ' +
        '26.1 11.8 20.1 56.1 15.9 56.2 69.4 3.9 46.9 4.9 40.5 4.9 33.2 62.1 5.2 34.4 82.6 16.5 64.1 ' +
        '7.2 56.1 5.7 53.4 3.9 25.6 59 22.2 14.2 11.3 25.2 4 50.5 4.6 37.2 93.3 28 93 24.7 61.2 5.4 ' +
        '39.5 70.7 36.8 60.7 33.5 67.5 35.8 6.7 19.8 19.3 5.9 55.7 4 54.6 5.7 31.2 96.9 54.5 89.6 ' +
        '20.7 87.7 17 85.2 16.1 64.8 2.5 61.8 73.2 51.3 3.1 31.8 68.2 29 8.3 14 19.7 78.1 12 58.8 ' +
        '68.7 99.2 49 88.7 72.5 79.4 79.9 72.4 3.4 60.2 0.8 57.2 62.2 47.6 65.9 31.5 60 18.5 16.4 ' +
        '72.5 80.8 58.8 65.2 46.3 2.1 41.2 68.1 42.6 2.9 12.3 22.9 9.9 25.4 2.5 39.2 100 39.8 89.7 ' +
        '57.3 93.1 63.9 92.2 59.9 87.1 21.2 83.8 12.5 57.8 3 50.2 61.9 37.9 64.6 7.3 28.6 84.2 16.3 ' +
        '63.7 77.2 64.9 0.3 59.7 70.1 35.7 60.6 35.2 6.5 32.9 9.2 16.9 57.5 9.3 28.5 99.5 50.1 95.5 ' +
        '30 85.7 75.4 50.9 62.5 54.2 1.4 49.6 5.8 42.7 65.1 22 59.6 19 17.4 84.6 12.9 64.4 72 40.9 ' +
        '60.5 28.4 8.7 22.1 61.7 1.3 49.4 90.6 69.8 80.3 8.3 48.3 59.1 38.4 6.5 25.8 13 15.3 17.5 ' +
        '11.6 57.3 96.1 55.9 87.5 20.7 74.2 5 71 3.2 33.3 60.5 24 13.2 11.2 61.6 2.8 44.9 1.2 43.3 ' +
        '92.6 61.7 90.2 56.7 43.3 54.9 37.8 58 78.3 8.3 67.4 82.1 44.3 58.8 4.7 58 3.8 54 94.3 54.4 ' +
        '74.3 7.8 66.4 3.9 65.1 74.8 67.7 47.1 61.1 49.8 48 62.5 45 4.8 42.6 3.8 39.4 3.7 25.1 10.1 ' +
        '18.6 13.7 3.2 34.9 0.8 40.4 46.8 55.6 32.3 6.6 14 17.2 3.2 31.7 99 38 92.1 25.2 86.5 20 ' +
        '67.9 6.7 67.8 6.7 60.7 71.1 58.1 73.5 60.7 0.5 50.2 1.6 28.2 61.1 9.5 21.4 0.9 45.4 91 66.7 ' +
        '78 77.5 74.3 81.4 67.8 6 67.8 7.3 67.8 7.3 67.8 7.3 61.3 43.2 54 72.2 48.6 58.1 44.5 53.2 ' +
        '10.2 21.9 95.3 30.9 89.5 21.2 70.7 6 69.5 46.3 65.6 79.3 67.8 7.8 67.8 7.8 67.8 7.8 63.5 ' +
        '47.2 64.7 42.1 61.1 3.5 40.4 56.1 36.4 5.3 5.3 28 2.7 36.6 86.8 55.7 90.6 61.7 84.7 73.3 85 ' +
        '60 85.1 57.3 83.7 53.9 81 12.3 77.5 72 76.4 10.4 68.2 41.4 67.3 7.8 68.2 47.9 66.6 3.7 64.1 ' +
        '52.3 61.4 48.7 58 45.1 56.4 1.1 41 53.3 16 62.3 95.7 35.4 85.6 25 76.2 78.6 67.9 8.8 61 ' +
        '76.5 50.5 68.2 46.6 54.7 29.6 61 25.5 10 6.2 28.7 2.7 54.5 99.4 44.1 97.6 48.8 81.6 71.4 ' +
        '83.4 15.4 69.1 80.2 69.8 84.2 45.8 7.8 28.6 11.8 2.3 41.1 92.2 46.3 86.1 64.2 83.9 22.1 ' +
        '80.9 16.6 71.3 77.9 68.2 41 63.5 52.8 59.8 79 52.6 2 48.6 52.5 36.6 57.1 24.6 62.5 26.3 ' +
        '14.9 19.1 14.5 14.6 22.4 8.8 31.9 6.6 42 5.2 47.4 94.2 41.7 84.5 67.2 53.7 6.3 51.7 56.6 ' +
        '38.7 52.6 39.8 8.3 33.2 10.7 21.5 16.6 7.8 60.7 1.9 49.3 91.2 32.9 70.2 45.6 64.8 85.4 64.7 ' +
        '7.4 57.5 73.5 58.3 4.4 49 58.2 49.9 5.7 42.4 52.6 32.7 55.2 32.7 58.8 6.9 34.3 7.1 36.9 5.3 ' +
        '43.9 86.5 51.5 74.5 77.6 76 12.5 71.5 10.3 67.4 50.6 9.9 27.7 93.5 50.9 93.2 54.5 91.1 53.4 ' +
        '86.5 64.9 75.7 73.4 76 78.8 68.3 80.9 67.6 8 62.5 42.4 59.2 78 59 41.4 50.8 69.1 48.9 3.3 ' +
        '45.1 54.9 37.6 5.5 19 62.8 20.8 14 10.6 59.3 13.1 24.2 6.7 30.2 9.9 22.2 5.2 50.5 92.1 25.9 ' +
        '82.8 13.3 57.3 45.9 48.4 58.5 45.6 8.1 32.9 55.1 10.1 61.1 6.3 55.6 89.9 60.9 87.3 24.7 ' +
        '78.8 14.6 73.8 7.4 68.3 84.4 65.2 39.8 42.7 3.5 28.4 61.2 18.1 14 3.4 55.1 1.9 38.3 95.5 ' +
        '35.7 87.2 21.1 82.5 70.3 66.8 3.7 61.9 4 59.3 47.1 46.9 54.5 44.9 5 37.2 52.1 25.2 10.1 3.4 ' +
        '34.2 98.9 43.5 84.9 59.8 84.5 12.6 63.6 84 39.4 53.6 39.2 3.8 1.4 41.5 88.5 69.3 78.5 72.4 ' +
        '78.1 76.5 69.8 4.4 33.4 6.2 29 8.3 4.8 28.6 98 35.7 92.8 62.2 90.1 57 84.4 74.8 74.9 9 64.9 ' +
        '42.3 58.5 73.3 55.4 1 28.6 8.4 20.7 63.4 15.9 61.8 9.1 22 5.7 59.8 1.4 47.5 90.6 21.5 87.1 ' +
        '55.8 86.3 19.1 65.6 49.4 61 77.6 47.5 2.2 40.4 56 28.5 61.1 99.9 48.9 95.6 30.3 87.3 18.6 ' +
        '71.3 82.4 67.4 45.6 61 71 60.8 0 44.6 53.2 36.8 55.1 10.4 61.6 1 50.5 84 16.2 66.5 3.9 63 ' +
        '47.1 61.5 42.9 55.2 73.1 58.3 2.7 48.2 63.4 49.8 2.1 45 57.3 24.1 61.7 14.1 17.2 97.6 50.2 ' +
        '94.5 54.4 91.5 66.5 75.9 79.8 46.2 2.1 43.8 54.5 35.2 59.2 3.4 32.2 96.1 55.5 86 75.2 80.4 ' +
        '8.7 65.1 77.5 48.8 57.7 32.9 9.1 25.8 12.8 19 17.4 99.8 38.8 78 8 64.9 72 16.6 17.5 7.4 ' +
        '26.7 3.4 34.7 93.4 27.7 73.5 4 64.8 0.3 54.7 1.1 49.5 5.3 38.5 6.3 35.4 60.6 10.8 57.1 7.5 ' +
        '29.1 3.8 53.8 1.8 38.5 99.7 42.3 74 6.9 63 73.7 56.6 5 40.2 59.8 9.8 25.5 87.6 20.7 83.7 ' +
        '12.6 60.5 1.6 51 62.8 45.7 61.2 33.5 60.3 35.2 6.2 24.5 12.5 20.5 13.5 16.6 61 1.7 41.2 0 ' +
        '43.9 95.3 29.6 92.2 66 92.2 60.3 77.6 8.4 74.6 80.1 59.1 69.9 59.5 2.3 42.5 65.1 41.7 3 7.2 ' +
        '28.8 1.8 48.9 1.9 46.3 71.9 4.1 49.7 61.9 38.5 56.7 29 8.5 1.8 41.9 90.6 70.2 66.9 81.7 ' +
        '57.3 2.1 38.5 65.2 34.9 68 12.7 23.2 96.9 37.6 64.8 2.6 61.6 71.8 52.4 67.3 58.4 64.9 54.1 ' +
        '3.2 12.4 21.4 9.2 26.3 98.9 49.1 90.8 21.9 88.5 19.6 79.5 79.6 85.9 15.4 82.4 16.4 78.4 ' +
        '11.8 70.5 7.4 66.5 78.9 67 5.2 62.3 74.1 61.5 6 57.8 62.6 35.6 72.4 36 6.5 26.3 59.2 18 ' +
        '17.7 4.7 37.2 93.1 29.9 91.8 27.1 62.5 68.4 17 57.5 14.4 19.6 8 56.1 6.9 30.9 85.4 17.6 ' +
        '78.6 10.6 46.1 5.9 39.8 70.5 36.7 60.6 4.2 49.9 94 33.3 82.4 14.2 71.3 80 75 5.7 31.4 67.1 ' +
        '26.8 11.6 21.8 59.6 20.4 19.5 91.2 63 82.6 19 68.3 4.8 56.5 60.4 44.6 68.4 32.7 62.1 29.3 ' +
        '14.3 3.8 55 5.1 34.6 88.1 72.9 83.3 77.7 72.2 6.5 47.7 65.9 46.1 70.8 15 56.1 4.5 38.4 38 ' +
        '10.7 20.1 55.7 16.8 21.5 15.2 23.1 8.2 34.2 96.8 54.7 89.8 57.2 90.8 30.9 87.2 22.2 63.4 ' +
        '76.2 64.7 69.4 42.9 73.8 42.5 5.7 32.4 11.3 24.5 17.1 22.2 14.9 18.1 57 11.9 26.3 3.5 45.8 ' +
        '97.9 42.9 61.9 6.3 61.2 68.9 51.3 64.8 44.4 11 39.7 8 33.4 12.2 31.8 62.2 19 18.9 11.4 30.1 ' +
        '5.8 47.2 95.8 51.2 86.9 20.2 68.3 6 55.9 6.4 94.9 41 92.9 56.4 62.8 7.4 47.6 6.9 6 42.8 ' +
        '92.5 32.6 89.2 60.3 76.9 80.8 75.7 9 55.7 6.6 27.6 64.7 5 49.8 88.1 64.2 77.1 15.6 48.4 3.4 ' +
        '28.4 69.4 16 26.5 7.4 54.5 8.7 32.7 7.9 38.2 84.7 67.9 82.4 16.9 73.1 80.3 77.2 11.8 64.1 ' +
        '4.8 37.8 73.9 31.5 71.2 26.3 13.9 83.1 16.5 72 10 64 10.7 45.3 7.7 30.8 12.4 18.3 22.4 93.9 ' +
        '47.3 91.8 37.3 89.5 68.4 72.6 13.9 59.2 62.1 55.9 9.3 35.4 71.3 5.9 41.6 65.2 9.7 61.1 65.4 ' +
        '53 6 44.2 9.9 31.7 71.3 29 59.8 21.9 19.2 91.2 44.8 76.9 13.4 70.5 78.9 62.6 12.7 48.6 70.3 ' +
        '90 36.2 86.2 56.8 45.6 73.7 40 73.2 40 10.1 27.1 66.5 23.3 58.7 17.1 56.4 84.8 72 70.9 13.8 ' +
        '64.2 72.2 63.8 66.1 37.9 71.8 30.6 16.3 14.1 29 9.7 37 65.3 69 54.7 63.9 42.5 73.9 42.8 ' +
        '10.4 35.3 13.3 27.5 59.7 22.7 23.4 8.8 55.1 89.4 55.1 82.2 57.1 75.3 78 63 70.4 64.7 10.5 ' +
        '11.7 53.2 7.9 50.9 86.7 33.8 81.9 76.6 81.5 21.2 57.8 6.2 37.7 14.8 35.4 70.4 27.7 58 16.3 ' +
        '57.3 11.7 42.2 87.7 28 84.4 22.5 68.9 11.3 50.1 67.6 53.6 9.1 48.7 12.9 29.5 18.9 18.2 26.8 ' +
        '85 26.3 67.2 73.4 68.6 15.3 65.7 13.6 59.5 62.1 61.5 10.1 31.8 65.8 29 21.9 23.2 57.3 8.4 ' +
        '47.1 85.2 49.8 85.4 61.3 72.3 13.7 51.7 65.9 46.6 9.8 42.8 14.4 39.7 15.2 29.8 53.8 23.8 ' +
        '25.3 14 35.3 79 18.3 67.1 61.8 64.2 66.8 60.3 14.5 46.6 15.2 34.3 20 25 21.5 10 44.3 90.5 ' +
        '41 76 72 75.7 14 69.9 14.6 56.6 8.6 13.2 48.6 43.8 16.3 33.3 48.3 20.2 57.7 14.3 44.8 82.9 ' +
        '55.4 72.3 59.8 72 74.2 24.5 51.2 27.3 53.5 18.5 39.3 16.1 48.5 77.7 63.7 75.7 58 68.8 69.7 ' +
        '56 61.6 57.4 12.1 49.2 11.7 36.8 19.8 30.8 48.3 30.5 60 28.8 24.1 19.7 32.8 20 52.9 16.3 ' +
        '39.9 79.6 37.9 73.9 18.9 63.6 12.3 33.3 28 30.8 63.6 31.6 23.8 23.2 32.7 17 35.8 16.5 53.2 ' +
        '82.3 65.7 76.9 24.8 74.5 60.8 67.7 64.2 65.3 61.8 56 16.9 51.2 66.8 40.4 69.7 36.9 23.1 ' +
        '85.9 46.8 85 40.3 81.5 43.6 80 25.8 72.2 65.4 38.5 19.5 80 52.7 74 69.6 68.8 61.2 57.1 15.9 ' +
        '47.1 18.9 32.9 64.6 30.1 29.6 25.4 30 73.9 58.1 66.2 16.1 63.6 13.6 49.9 13.4 45.4 70.3 ' +
        '38.3 67.4 34.6 25.7 34.9 48.9 28.4 48.4 80.6 32.7 69.9 17.3 63.5 18.7 36.1 56.7 34.6 60.2 ' +
        '35.5 46.5 29.8 44.3 22.7 44.6 20 47.3 26.5 34.6 41.6 22.4 38.7 56.7 33.3 30.4 20.5 39.7 ' +
        '54.4 17.7 44.5 22 33.7 50.9 34.3 38 29.8 39.4 27.2 42.4 74.2 36.1 65.2 21.7 50.4 65 50.5 20 ' +
        '38.1 60.5 38.8 54.1 37.5 45.7 30.4 31.8 76.8 32.3 69.3 25 41.4 42.7 32 41.9 78.5 48 63.5 ' +
        '58.3 58.7 62 57.8 61.5 42 27.3 43.5 42.5 78.1 42.2 75.7 55 51.5 22.4 43.7 64.1 48 21.2 43.7 ' +
        '51 39.3 27.3 35.7 34.2 62.3 21.9 60.4 20.8 53 36.8 45.7 65.3 71 33.1 51.1 37.9 49.9 59 49.6 ' +
        '26.1 42.4 47.6 36.3 38.4 42.2 34 66.1 28.8 54.4 63 46.7 41.7 45.5 60.6 40.4 41 72.8 38.5 ' +
        '66.6 56.2 54 23.9 56.1 35.9 52.3 31.7 48.1 30.1 44 29 71.4 47.3 66.6 35.7 59.2 34.5 62.1 ' +
        '30.7 58.2 28.2 50.4 35.3 48.8 49.4 52 39.5 68.5 43.5 69.1 51.6 55.2 33.2 56.5 44.9 55.7 ' +
        '48.5 44.4 54.2 45.4 37.9 65.1 41.3 61 43.8 60.3 53.6 57.8 54.4 54 58.1 60.2 38 47.6 45.4 ' +
        '64.6 51.4 48.7 52';
    const BRAIN_MESH_E =
        '0 1 0 2 0 3 0 6 0 10 0 16 0 30 1 4 1 6 1 7 1 10 2 15 2 16 2 30 2 48 2 70 3 5 3 6 3 9 3 16 3 ' +
        '17 3 21 4 7 4 10 4 11 4 12 4 18 4 25 5 17 5 21 5 28 5 31 5 34 5 57 6 7 6 8 6 20 6 21 7 8 7 ' +
        '19 7 25 7 29 8 20 8 29 9 16 9 17 9 49 9 50 10 11 10 30 10 33 11 12 11 33 11 51 12 18 12 23 ' +
        '12 51 12 56 13 18 13 23 13 24 13 39 13 40 13 58 14 19 14 22 14 24 14 27 14 32 15 16 15 49 ' +
        '15 70 16 49 17 31 17 50 18 23 18 24 18 25 19 24 19 25 19 27 19 29 19 36 20 21 20 29 20 44 ' +
        '21 28 21 44 21 59 21 69 22 27 22 32 22 37 22 45 22 52 22 80 23 39 23 56 24 25 24 32 24 40 ' +
        '26 28 26 34 26 35 26 53 27 36 27 37 27 47 28 34 28 35 28 59 29 36 29 41 29 44 30 33 30 48 ' +
        '30 64 30 65 30 66 31 50 31 57 31 73 31 97 31 134 32 40 32 52 33 51 33 66 33 67 34 53 34 57 ' +
        '34 92 34 172 35 53 35 59 35 81 36 41 36 47 36 54 37 38 37 45 37 47 37 55 38 42 38 45 38 46 ' +
        '38 55 39 43 39 56 39 58 39 68 39 85 39 99 39 119 40 52 40 58 41 44 41 54 41 60 41 69 41 77 ' +
        '41 78 41 87 41 136 42 46 42 55 42 61 42 79 42 102 42 115 43 56 43 99 44 69 45 46 45 76 45 ' +
        '80 46 76 46 101 46 102 47 54 47 55 47 60 48 64 48 70 48 71 49 50 49 70 49 97 50 97 51 56 51 ' +
        '67 52 58 52 68 52 75 52 80 53 81 53 172 54 60 55 60 55 61 56 67 56 99 57 92 57 134 57 155 ' +
        '58 68 59 69 59 77 59 81 59 82 59 86 59 123 59 124 60 61 60 78 61 62 61 63 61 78 61 79 62 63 ' +
        '62 74 62 78 62 135 62 136 63 74 63 79 63 94 63 104 63 106 64 65 64 71 64 84 64 89 65 66 65 ' +
        '89 66 67 66 89 66 111 66 130 67 72 67 91 67 99 67 111 68 75 68 85 68 113 69 77 70 71 70 88 ' +
        '70 97 70 129 71 84 71 88 71 109 72 91 72 111 72 132 72 194 73 97 73 133 73 134 74 83 74 94 ' +
        '74 95 74 135 75 80 75 113 75 147 75 157 76 80 76 101 76 122 76 148 77 82 77 87 78 136 79 ' +
        '104 79 115 80 148 80 157 81 86 81 121 81 172 82 87 82 103 82 124 83 95 83 96 83 117 83 135 ' +
        '84 89 84 109 84 110 84 141 85 113 85 119 85 120 86 121 86 123 86 173 87 103 87 136 87 167 ' +
        '88 109 88 127 88 129 89 128 89 130 89 141 89 144 89 170 90 98 90 112 90 142 90 171 90 178 ' +
        '90 238 91 99 91 119 91 132 91 163 92 100 92 155 92 156 92 172 92 210 92 218 93 104 93 105 ' +
        '93 106 93 137 93 143 93 160 94 95 94 106 94 140 95 96 95 140 96 107 96 108 96 117 96 126 96 ' +
        '140 96 161 97 129 97 133 97 184 98 112 98 118 98 133 98 171 98 184 98 186 99 119 100 172 ' +
        '100 218 101 102 101 122 101 165 102 115 102 116 102 165 102 166 103 124 103 167 103 174 103 ' +
        '189 104 105 104 106 104 115 104 125 105 125 105 160 106 139 106 140 106 143 107 126 107 138 ' +
        '107 161 107 168 107 191 108 140 108 161 108 192 109 110 109 127 109 176 110 128 110 141 110 ' +
        '176 110 209 110 235 111 130 111 145 111 194 112 118 112 131 112 142 113 114 113 120 113 147 ' +
        '114 120 114 147 114 196 114 222 115 116 115 125 116 125 116 159 116 166 117 126 117 135 117 ' +
        '149 117 153 118 131 118 164 118 186 118 227 119 120 119 163 119 179 120 179 120 196 120 217 ' +
        '121 172 121 173 121 188 121 211 122 148 122 158 122 165 122 205 123 124 123 173 123 174 124 ' +
        '174 125 152 125 159 125 160 126 153 126 168 127 129 127 176 127 177 128 141 128 144 128 209 ' +
        '128 214 129 177 129 184 130 145 130 170 130 202 130 248 131 142 131 146 131 164 131 185 132 ' +
        '163 132 194 132 239 133 134 133 184 133 186 134 155 134 186 134 281 135 136 135 149 135 150 ' +
        '136 150 136 151 136 167 137 143 137 160 137 200 138 161 138 169 138 191 139 140 139 143 139 ' +
        '154 139 181 139 207 140 154 140 192 142 146 142 162 142 178 142 236 142 237 143 181 143 200 ' +
        '144 170 144 214 144 247 145 194 145 202 146 162 146 185 146 195 146 201 147 157 147 187 147 ' +
        '222 148 157 148 180 148 205 149 150 149 151 149 153 150 151 151 153 151 167 151 168 151 190 ' +
        '151 199 152 159 152 160 152 198 152 219 153 168 154 192 154 207 154 234 155 156 155 281 156 ' +
        '210 156 228 156 281 156 282 157 180 157 187 157 197 158 165 158 166 158 205 158 245 159 166 ' +
        '159 198 159 223 160 200 160 219 161 169 161 182 161 183 161 192 162 193 162 201 162 237 163 ' +
        '179 163 215 163 230 163 239 164 185 164 216 164 226 164 227 165 166 166 223 166 245 166 254 ' +
        '167 189 167 190 167 206 168 191 168 199 169 175 169 183 169 191 169 208 169 213 170 247 170 ' +
        '248 171 184 171 221 171 238 172 188 172 204 172 218 173 174 173 211 173 212 173 273 174 189 ' +
        '174 212 175 183 175 208 175 225 175 229 176 177 176 235 176 260 176 277 177 184 177 221 177 ' +
        '277 178 236 178 238 178 268 178 296 179 203 179 215 179 217 180 197 180 205 181 200 181 207 ' +
        '181 246 181 257 182 183 182 192 182 225 182 234 182 293 183 225 184 221 185 195 185 216 185 ' +
        '251 186 227 186 281 187 197 187 222 187 244 187 330 188 204 188 211 188 232 189 206 189 212 ' +
        '190 199 190 206 190 255 190 283 190 305 191 199 191 213 191 220 192 234 193 201 193 237 193 ' +
        '289 193 317 194 202 194 239 195 201 195 251 195 278 196 217 196 222 196 270 196 300 197 205 ' +
        '197 231 197 253 197 263 197 330 198 219 198 223 198 224 199 220 199 283 199 320 200 219 200 ' +
        '256 200 257 200 276 201 278 201 317 202 239 202 242 202 248 203 215 203 217 203 270 203 280 ' +
        '203 291 204 218 204 232 204 262 205 231 205 241 205 245 206 212 206 255 206 304 206 307 207 ' +
        '234 207 246 208 213 208 229 208 233 208 259 209 214 209 235 209 264 209 269 209 311 210 218 ' +
        '210 262 210 282 211 232 211 273 212 273 212 304 213 220 213 233 214 247 214 269 215 230 215 ' +
        '250 215 291 216 226 216 251 216 299 217 270 218 262 219 224 219 256 220 233 220 320 220 321 ' +
        '221 238 221 277 221 296 221 377 222 240 222 244 222 300 223 224 223 254 224 254 224 256 224 ' +
        '274 224 275 225 229 225 293 225 294 225 295 226 227 226 243 226 299 226 358 226 369 227 243 ' +
        '227 252 227 281 228 281 228 282 228 301 229 259 229 294 230 239 230 250 230 279 231 241 231 ' +
        '263 232 262 232 265 232 271 232 273 233 259 233 285 233 321 234 246 234 267 234 286 234 293 ' +
        '235 260 235 311 235 359 236 237 236 268 236 287 237 287 237 289 238 296 239 242 239 249 239 ' +
        '261 239 279 240 244 240 300 240 329 240 363 240 382 240 460 241 245 241 263 241 272 242 248 ' +
        '242 261 242 290 242 327 242 381 243 252 243 364 243 369 244 329 244 330 245 254 245 272 246 ' +
        '257 246 258 246 286 246 309 246 333 247 248 247 269 247 290 247 297 248 290 249 261 249 279 ' +
        '249 312 250 279 250 291 250 313 250 314 251 278 251 299 251 352 251 387 252 281 252 301 252 ' +
        '364 253 263 253 323 253 330 253 353 254 272 254 274 254 292 254 306 255 266 255 305 255 307 ' +
        '255 325 256 275 256 276 256 284 257 258 257 276 258 276 258 308 258 333 259 285 259 294 259 ' +
        '344 260 277 260 347 260 359 261 312 261 381 262 271 262 282 262 318 263 272 263 303 263 323 ' +
        '264 269 264 311 264 376 264 396 265 271 265 273 265 316 266 307 266 325 267 286 267 293 267 ' +
        '310 267 326 267 346 268 287 268 296 268 378 268 379 269 288 269 297 269 396 270 280 270 300 ' +
        '270 315 271 316 271 318 272 292 272 303 272 342 273 304 273 316 273 354 274 275 274 306 274 ' +
        '319 275 284 275 319 276 284 276 308 276 343 277 347 277 377 277 417 278 317 278 361 278 368 ' +
        '278 387 279 312 279 313 280 291 280 315 280 322 280 328 281 301 282 301 282 302 282 318 283 ' +
        '305 283 320 283 331 284 319 284 332 284 343 285 321 285 344 286 309 286 346 287 289 287 360 ' +
        '287 378 287 410 288 297 288 336 288 396 289 317 289 360 289 361 289 397 290 297 290 298 290 ' +
        '327 290 350 291 314 291 322 292 306 292 342 293 295 293 310 293 424 294 295 294 334 294 344 ' +
        '294 345 295 334 295 424 296 377 296 379 297 298 297 336 297 337 298 337 298 348 298 349 298 ' +
        '350 299 352 299 358 300 315 300 338 300 363 301 302 301 364 301 365 301 383 302 318 302 365 ' +
        '302 371 303 323 303 324 303 342 303 370 303 372 304 307 304 354 305 325 305 331 305 366 306 ' +
        '319 306 342 307 325 307 341 307 354 308 333 308 343 308 356 308 373 308 374 309 333 309 346 ' +
        '309 374 309 385 309 394 310 326 310 335 310 375 310 424 310 425 311 359 311 376 311 395 312 ' +
        '313 312 357 312 381 312 411 313 314 313 411 313 430 313 436 314 322 314 362 314 436 315 328 ' +
        '315 338 316 318 316 339 316 341 316 354 317 361 318 339 318 371 319 332 319 342 319 355 319 ' +
        '422 320 321 320 331 320 402 321 344 321 393 321 402 321 416 322 328 322 351 322 362 323 353 ' +
        '323 370 323 400 324 342 324 372 324 391 324 413 325 340 325 341 325 366 325 384 326 335 326 ' +
        '346 326 447 327 350 327 381 327 386 328 338 328 351 329 330 329 382 329 399 330 353 330 399 ' +
        '331 366 331 402 332 343 332 367 332 422 333 374 334 345 334 409 334 424 334 434 335 375 335 ' +
        '447 336 337 336 396 336 454 336 477 337 348 337 454 337 478 338 351 338 363 339 341 339 371 ' +
        '339 384 340 366 340 384 340 390 340 429 341 354 341 384 342 355 342 391 342 392 343 356 343 ' +
        '367 344 345 344 416 344 433 345 433 345 434 346 385 346 447 347 359 347 395 347 417 348 349 ' +
        '348 380 348 418 348 478 349 350 349 380 349 386 349 418 349 455 350 386 351 362 351 363 351 ' +
        '388 352 358 352 387 352 389 352 405 353 399 353 400 353 461 355 392 355 407 355 422 356 367 ' +
        '356 373 356 415 357 381 357 411 358 369 358 389 358 473 358 516 359 395 360 397 360 410 361 ' +
        '368 361 397 361 466 362 388 362 419 362 420 362 436 362 437 363 388 363 460 364 369 364 383 ' +
        '364 398 365 371 365 383 365 401 366 390 366 402 366 421 366 462 367 403 367 415 367 422 367 ' +
        '445 367 446 368 387 368 431 368 466 368 467 369 398 369 516 370 372 370 400 370 442 370 461 ' +
        '371 384 371 401 372 413 372 442 372 443 372 444 373 374 373 415 373 451 373 463 374 385 374 ' +
        '394 374 463 375 425 375 447 375 448 376 395 376 396 376 453 376 477 376 522 377 379 377 417 ' +
        '377 427 377 435 378 379 378 410 378 426 378 465 379 426 379 427 380 418 381 386 381 404 381 ' +
        '411 382 399 382 460 382 487 382 508 383 398 383 401 383 412 384 401 384 406 384 429 385 394 ' +
        '385 447 385 452 385 463 385 490 386 404 386 455 387 405 387 431 387 481 388 437 388 460 388 ' +
        '504 389 405 389 458 389 459 389 473 390 421 390 429 391 392 391 413 391 444 391 450 392 407 ' +
        '392 450 393 402 393 416 393 423 395 417 395 522 395 523 396 477 397 410 397 466 397 494 398 ' +
        '412 398 441 398 474 398 516 399 461 399 508 400 461 401 406 401 412 402 408 402 423 402 462 ' +
        '403 415 403 446 404 411 404 430 404 455 404 498 404 525 405 438 405 458 405 481 406 412 406 ' +
        '429 406 432 407 414 407 422 407 445 407 450 407 519 408 423 408 462 408 518 408 542 409 424 ' +
        '409 434 409 464 409 521 409 558 410 465 410 494 411 430 412 432 412 449 412 474 413 444 414 ' +
        '422 414 445 415 446 415 451 416 423 416 433 417 435 417 523 418 455 418 478 418 512 418 533 ' +
        '419 420 419 436 419 479 419 500 420 437 420 479 421 429 421 462 421 518 421 541 421 569 422 ' +
        '445 423 433 423 510 423 542 423 557 424 425 424 464 425 448 425 464 426 427 426 465 426 493 ' +
        '426 495 427 435 427 492 427 495 427 581 428 429 428 432 428 449 428 475 428 488 428 509 429 ' +
        '432 429 509 429 541 429 553 430 436 430 498 430 500 430 575 431 467 431 481 431 526 431 535 ' +
        '432 449 433 434 433 521 433 557 434 521 435 523 435 579 435 581 436 500 437 457 437 468 437 ' +
        '471 437 479 437 504 438 458 438 481 438 515 439 440 439 480 439 485 439 501 439 503 439 505 ' +
        '440 472 440 485 440 505 440 506 440 507 441 474 441 516 441 565 441 590 441 604 441 684 442 ' +
        '443 442 461 442 528 442 539 442 566 443 444 443 489 443 528 443 554 444 450 444 489 445 446 ' +
        '445 519 445 544 446 451 446 544 447 448 447 452 447 491 448 464 448 491 448 530 449 474 449 ' +
        '475 449 517 450 489 450 519 451 463 451 476 451 544 452 490 452 491 452 520 452 570 453 477 ' +
        '453 511 453 522 454 477 454 478 455 525 455 533 456 457 456 468 456 469 456 470 457 468 457 ' +
        '469 457 471 458 459 458 515 459 473 459 515 459 538 459 563 460 487 460 504 461 508 461 539 ' +
        '462 518 463 476 463 490 463 520 464 530 464 558 464 572 465 493 465 494 465 550 466 467 466 ' +
        '494 466 499 466 513 466 574 466 583 467 513 467 535 468 470 468 479 468 514 469 470 469 471 ' +
        '469 482 470 482 470 483 470 514 471 482 471 484 471 504 472 485 472 486 472 507 472 587 472 ' +
        '589 473 516 473 563 473 590 473 682 474 517 474 565 475 488 475 517 475 592 476 520 476 544 ' +
        '476 545 476 578 477 478 477 511 477 559 477 610 478 512 478 610 479 500 479 514 479 576 480 ' +
        '501 480 503 480 560 481 515 481 526 481 527 481 561 482 483 482 484 483 484 483 502 483 514 ' +
        '484 502 484 504 485 486 485 501 486 501 486 587 486 614 487 504 487 508 487 564 488 509 488 ' +
        '553 488 567 488 592 489 519 489 529 489 554 489 555 490 520 491 530 491 570 491 571 492 495 ' +
        '492 496 492 497 492 573 492 581 493 495 493 532 493 550 494 499 494 524 494 550 495 496 495 ' +
        '532 496 497 496 532 496 632 496 660 497 573 497 660 498 525 498 534 498 575 499 524 499 583 ' +
        '500 575 500 576 501 536 501 560 501 614 502 504 502 514 503 505 503 560 503 577 503 662 504 ' +
        '514 504 562 504 564 505 506 505 537 505 577 506 507 506 537 506 603 506 625 507 589 507 603 ' +
        '508 539 508 564 509 553 510 542 510 557 510 594 511 522 511 549 511 559 512 533 512 610 512 ' +
        '621 513 535 513 574 514 562 514 576 514 586 515 538 515 561 516 590 517 540 517 565 517 592 ' +
        '518 542 518 569 518 616 519 529 519 543 519 544 520 546 520 570 520 578 521 557 521 558 521 ' +
        '608 522 523 522 531 522 549 523 531 523 579 524 550 524 582 524 583 524 622 524 639 525 533 ' +
        '525 534 526 527 526 535 526 585 527 561 527 585 527 613 528 554 528 566 528 605 529 543 529 ' +
        '555 529 629 529 643 530 547 530 571 530 572 531 549 531 579 531 631 531 689 532 550 532 582 ' +
        '532 632 533 534 533 621 533 661 534 575 534 602 534 611 534 661 535 574 535 585 535 670 536 ' +
        '560 536 614 536 650 536 671 537 577 537 625 537 662 538 561 538 563 538 588 538 634 539 551 ' +
        '539 564 539 566 540 552 540 565 540 592 540 604 540 626 541 553 541 568 541 569 541 628 542 ' +
        '594 542 616 543 544 543 556 543 595 543 629 544 545 544 556 545 556 545 578 545 595 545 597 ' +
        '545 599 546 570 546 578 546 598 547 571 547 572 547 619 547 637 548 558 548 572 548 600 549 ' +
        '559 549 620 549 631 550 582 551 564 551 566 551 652 552 565 552 604 553 567 553 628 554 555 ' +
        '554 593 554 605 554 615 555 593 555 643 556 595 557 594 557 596 557 608 558 572 558 600 558 ' +
        '608 559 601 559 610 559 620 560 662 560 671 561 613 561 634 562 564 562 586 562 623 562 624 ' +
        '563 588 563 651 563 682 564 624 564 652 565 604 566 591 566 605 566 627 566 652 567 592 567 ' +
        '628 567 635 567 665 568 569 568 606 568 628 569 606 569 616 569 675 569 695 570 571 570 598 ' +
        '570 630 571 619 571 630 572 600 572 637 572 658 573 581 573 660 574 583 574 584 574 670 575 ' +
        '576 575 611 575 612 575 649 575 706 576 586 576 612 576 641 577 662 578 597 578 598 578 599 ' +
        '579 580 579 581 579 689 580 581 580 647 580 660 580 689 580 690 581 660 582 609 582 622 582 ' +
        '632 582 638 582 691 583 584 583 639 583 640 584 640 584 670 584 692 585 613 585 634 585 663 ' +
        '585 670 585 700 585 758 586 623 586 641 586 679 587 589 587 614 587 650 587 681 588 634 588 ' +
        '651 588 663 589 603 589 625 589 681 590 682 590 684 590 766 591 627 591 652 591 664 592 626 ' +
        '592 665 592 674 593 615 593 636 593 643 594 596 594 607 594 616 594 654 595 599 595 617 595 ' +
        '629 596 607 596 608 597 599 598 599 598 630 598 644 599 617 599 644 599 656 599 688 600 608 ' +
        '600 618 600 658 601 610 601 620 601 659 601 668 601 711 602 611 602 633 602 661 602 699 602 ' +
        '706 603 625 604 626 604 674 604 684 604 701 605 615 605 627 606 628 606 675 607 608 607 618 ' +
        '607 654 607 655 607 657 607 676 608 618 609 632 609 646 609 647 609 691 610 621 610 659 611 ' +
        '706 612 641 612 649 612 712 613 634 614 650 615 627 615 636 615 748 616 654 616 666 616 687 ' +
        '616 695 617 629 617 688 617 704 617 708 617 736 618 657 618 658 618 677 618 720 619 630 619 ' +
        '637 619 710 619 721 619 738 620 631 620 645 620 668 621 659 621 661 621 669 621 728 622 638 ' +
        '622 639 622 648 623 624 623 673 623 679 623 713 624 652 624 673 624 683 625 662 625 680 625 ' +
        '681 626 674 627 664 627 693 627 748 628 635 628 675 629 643 629 653 629 703 629 736 630 644 ' +
        '630 696 630 710 631 645 631 667 631 689 631 705 632 647 632 660 633 661 633 678 633 699 633 ' +
        '729 634 663 635 665 635 675 635 694 636 642 636 643 636 716 636 748 637 658 637 738 637 739 ' +
        '638 648 638 691 638 698 638 757 639 640 639 648 640 648 640 692 641 679 641 712 642 643 642 ' +
        '653 642 702 642 716 642 734 643 653 644 656 644 696 644 709 644 719 645 668 645 705 645 740 ' +
        '646 647 646 691 646 741 646 742 647 660 647 690 647 742 647 832 648 692 648 698 648 774 649 ' +
        '706 649 712 649 723 650 671 650 680 650 681 651 663 651 672 651 682 652 664 652 683 652 685 ' +
        '652 714 653 702 653 703 653 735 653 755 654 655 654 687 655 676 655 687 656 688 656 709 656 ' +
        '727 656 769 657 676 657 718 657 720 657 794 657 817 658 677 658 739 658 751 659 711 659 728 ' +
        '659 772 661 669 661 678 662 671 662 680 663 672 663 700 664 685 664 693 664 715 665 674 665 ' +
        '694 666 687 666 695 666 717 666 733 666 808 667 689 667 697 667 705 667 722 667 771 667 831 ' +
        '668 711 668 740 669 678 669 728 669 773 669 775 670 692 670 744 670 758 671 680 672 682 672 ' +
        '700 672 707 672 745 673 683 673 713 673 730 673 746 673 759 674 694 674 701 675 694 675 695 ' +
        '675 754 676 687 676 718 676 737 677 720 677 750 677 751 678 729 678 775 678 776 679 712 679 ' +
        '713 680 681 682 745 682 766 683 714 683 725 683 759 684 701 684 731 684 766 685 714 685 715 ' +
        '685 768 686 694 686 701 686 726 686 732 687 737 687 808 688 708 688 769 689 690 689 697 690 ' +
        '697 690 832 691 741 691 757 692 744 692 774 693 715 693 748 693 798 693 838 694 701 694 726 ' +
        '694 754 695 733 695 754 696 710 696 719 697 831 697 832 697 861 698 757 698 774 698 819 698 ' +
        '820 699 706 699 729 699 743 699 777 699 805 700 707 700 724 700 758 700 781 701 731 701 732 ' +
        '701 753 702 734 702 755 702 785 703 735 703 736 704 708 704 736 705 722 705 740 705 763 706 ' +
        '723 706 805 707 724 707 745 708 736 708 769 708 787 708 793 709 719 709 727 710 719 710 721 ' +
        '710 749 710 788 710 795 710 818 711 740 711 772 711 789 712 713 712 723 712 752 713 730 713 ' +
        '752 713 764 714 725 714 768 715 768 715 798 715 874 716 734 716 748 716 838 717 733 717 754 ' +
        '717 786 717 800 717 808 717 815 718 737 718 792 718 794 718 824 719 727 719 749 720 750 720 ' +
        '801 720 817 721 738 721 756 721 788 722 763 722 771 722 845 723 752 723 778 723 805 724 745 ' +
        '724 765 724 781 725 759 725 768 725 859 726 732 726 747 726 754 726 760 726 800 727 749 727 ' +
        '762 727 769 727 770 728 772 728 773 729 776 729 777 729 797 729 803 729 811 730 746 730 764 ' +
        '730 782 731 753 731 766 731 767 731 783 731 813 732 747 732 753 733 754 734 785 734 838 735 ' +
        '736 735 755 735 807 735 841 736 787 736 841 737 792 737 808 738 739 738 756 739 751 739 756 ' +
        '740 763 740 789 740 802 741 742 741 757 741 810 741 896 742 810 742 832 742 866 743 777 743 ' +
        '797 743 805 743 868 744 758 744 774 744 779 744 804 744 867 744 882 745 765 745 766 745 767 ' +
        '745 791 746 759 746 782 746 846 746 862 746 869 746 948 747 753 747 760 747 814 747 822 748 ' +
        '838 749 770 749 795 750 751 750 801 750 844 751 756 751 844 752 764 752 778 752 780 752 812 ' +
        '753 813 753 822 754 800 755 785 755 807 756 788 756 825 756 844 757 819 757 896 758 779 758 ' +
        '781 759 859 759 869 760 761 760 799 760 800 760 806 760 814 760 815 761 784 761 799 761 806 ' +
        '762 769 762 770 762 793 762 828 762 829 763 802 763 845 763 860 763 895 764 780 764 782 765 ' +
        '781 765 791 765 836 765 941 766 767 767 783 767 791 767 813 767 847 767 898 767 903 768 859 ' +
        '768 874 768 904 769 793 770 795 770 829 770 843 770 854 771 831 771 845 771 856 772 773 772 ' +
        '789 772 790 773 775 773 790 773 796 773 834 774 820 774 867 775 776 775 796 776 796 776 811 ' +
        '777 797 778 805 778 812 778 821 779 781 779 804 779 835 780 782 780 812 780 862 780 884 781 ' +
        '835 781 941 782 862 783 813 784 799 784 806 784 837 784 885 784 886 784 900 785 807 785 826 ' +
        '785 838 785 851 786 808 786 815 786 827 786 907 786 920 786 951 787 793 787 809 787 828 787 ' +
        '841 788 818 788 825 789 790 789 802 789 833 789 865 790 833 790 834 791 836 791 847 791 925 ' +
        '792 808 792 824 793 828 794 817 794 824 794 877 795 818 795 830 795 854 796 811 796 834 797 ' +
        '803 797 868 797 883 798 838 798 849 798 863 798 874 799 814 799 823 799 837 800 815 801 817 ' +
        '801 844 801 855 801 871 802 865 802 895 803 811 803 873 803 881 803 883 804 835 804 882 804 ' +
        '911 805 821 805 868 806 815 806 870 806 875 806 886 807 816 807 840 807 841 807 851 808 824 ' +
        '808 827 808 842 809 828 809 840 809 841 809 853 810 866 810 872 810 880 810 896 811 834 811 ' +
        '857 811 881 812 821 812 858 812 884 813 822 813 848 813 898 813 931 814 822 814 823 814 848 ' +
        '815 852 815 870 815 907 816 839 816 840 816 851 816 887 817 871 817 877 818 825 818 830 819 ' +
        '820 819 896 819 922 819 946 820 867 820 946 821 858 821 868 821 889 822 848 823 837 823 848 ' +
        '823 916 823 931 824 842 824 877 824 937 825 830 825 844 825 864 825 879 826 838 826 849 826 ' +
        '850 826 851 827 842 827 920 827 921 827 970 828 829 828 853 829 843 829 853 829 876 829 893 ' +
        '829 961 830 854 830 878 830 879 831 856 831 861 832 861 832 866 832 915 832 939 833 834 833 ' +
        '857 833 865 834 857 835 911 835 924 835 941 836 925 836 930 836 941 837 885 837 916 838 849 ' +
        '839 850 839 851 839 887 839 892 840 841 840 853 840 887 840 908 842 921 842 937 843 854 843 ' +
        '876 844 855 844 864 845 856 845 860 846 862 846 890 846 948 846 967 846 994 847 903 847 925 ' +
        '848 931 849 850 849 863 849 891 849 933 850 851 850 892 850 918 850 933 852 870 852 907 853 ' +
        '893 853 908 854 876 854 878 854 928 855 864 855 871 855 901 856 860 856 861 856 894 856 938 ' +
        '857 865 857 881 857 888 857 954 857 955 858 884 858 889 858 902 858 942 858 956 859 869 859 ' +
        '904 860 894 860 895 860 914 860 990 861 915 861 938 862 884 862 890 862 902 863 874 863 891 ' +
        '863 904 864 879 864 901 865 895 865 914 865 954 866 872 866 939 866 973 867 882 867 940 867 ' +
        '946 868 883 868 889 869 899 869 904 869 948 870 875 870 907 870 919 870 935 871 877 871 901 ' +
        '871 937 871 944 871 971 872 880 872 973 872 1029 873 881 873 883 873 888 873 897 873 910 ' +
        '874 904 875 886 875 906 875 919 876 928 876 961 877 937 878 879 878 928 878 929 879 901 879 ' +
        '929 880 896 880 922 880 991 880 1029 880 1045 881 888 882 911 882 940 883 889 883 897 884 ' +
        '902 885 900 885 916 885 917 886 900 886 906 887 892 887 908 887 960 887 988 888 910 888 947 ' +
        '888 955 888 982 889 897 889 956 890 902 890 912 890 942 890 967 891 904 891 905 891 933 891 ' +
        '976 892 918 892 927 892 934 892 960 893 908 893 936 893 961 894 909 894 938 894 972 894 990 ' +
        '894 1038 895 914 896 922 897 910 897 923 897 956 898 903 898 931 898 966 898 983 898 1033 ' +
        '899 904 899 948 899 958 900 906 900 917 900 926 901 929 901 953 901 971 901 989 902 942 903 ' +
        '925 903 983 904 958 904 976 905 933 905 976 905 977 905 986 906 919 906 926 906 950 906 968 ' +
        '906 1024 906 1049 907 935 907 951 907 979 908 936 908 988 909 990 909 1038 909 1039 910 923 ' +
        '910 974 910 982 910 992 911 924 911 940 911 963 911 1002 912 942 912 965 912 967 912 985 ' +
        '913 916 913 932 913 957 913 1035 913 1056 914 945 914 954 914 990 915 938 915 939 915 1000 ' +
        '916 917 916 931 916 932 916 957 917 926 917 932 918 933 918 934 918 949 918 977 918 978 919 ' +
        '935 919 1024 920 951 920 970 921 937 921 943 921 952 921 970 921 998 922 946 922 991 923 ' +
        '956 923 964 923 965 923 974 924 930 924 941 924 963 925 930 925 983 925 984 926 932 926 950 ' +
        '926 1036 927 960 928 929 928 961 928 981 928 1017 928 1027 929 953 929 981 930 941 930 963 ' +
        '930 984 930 1009 931 957 931 966 931 1010 932 1036 932 1056 933 977 934 949 934 960 934 987 ' +
        '934 1013 935 979 935 997 935 1015 935 1024 935 1077 936 961 936 980 936 988 937 943 937 944 ' +
        '938 972 938 1000 939 973 939 1000 939 1007 939 1008 939 1031 940 946 940 991 940 1002 942 ' +
        '956 942 965 943 944 943 952 943 971 943 995 943 1028 944 971 945 954 945 990 945 1020 945 ' +
        '1039 945 1061 946 991 947 955 947 982 947 1030 947 1041 948 958 948 994 948 1012 949 978 ' +
        '949 1013 949 1043 950 1036 950 1049 950 1057 951 970 951 979 952 998 952 1028 953 981 953 ' +
        '989 953 999 953 1019 954 955 954 962 954 1061 955 962 955 1041 956 965 957 975 957 1010 957 ' +
        '1035 958 959 958 976 958 1012 959 976 959 986 959 1012 960 969 960 987 960 988 960 1025 961 ' +
        '980 961 1017 962 1041 962 1061 963 1002 963 1009 964 965 964 974 964 993 965 985 965 993 ' +
        '965 1022 966 1010 966 1033 967 985 967 994 967 1011 968 1024 968 1049 969 988 969 1016 969 ' +
        '1025 970 979 970 998 970 1004 971 989 971 995 972 1000 972 1038 972 1040 972 1044 973 1007 ' +
        '973 1029 974 992 974 993 974 1021 975 1010 975 1035 976 986 977 978 977 986 977 996 978 996 ' +
        '978 1043 979 997 979 1003 979 1004 979 1014 980 988 980 1016 980 1017 980 1051 981 1019 981 ' +
        '1027 982 992 982 1030 983 984 983 1001 983 1031 983 1032 983 1033 983 1046 984 1009 984 ' +
        '1032 985 1011 985 1022 985 1034 986 996 986 1012 986 1048 986 1055 986 1103 987 1013 987 ' +
        '1025 987 1037 988 1016 989 995 989 999 990 1039 991 1002 991 1009 991 1045 992 1021 992 ' +
        '1030 993 1021 993 1022 993 1054 993 1062 994 1011 994 1012 994 1055 995 999 995 1006 995 ' +
        '1028 996 1043 996 1048 996 1071 996 1076 997 1014 997 1059 997 1066 997 1067 997 1077 997 ' +
        '1092 998 1004 998 1018 998 1028 999 1006 999 1019 999 1069 1000 1008 1000 1044 1001 1008 ' +
        '1001 1031 1001 1046 1001 1052 1002 1009 1003 1004 1003 1014 1003 1018 1003 1060 1003 1069 ' +
        '1004 1018 1005 1017 1005 1019 1005 1026 1005 1027 1005 1068 1005 1069 1005 1074 1006 1028 ' +
        '1006 1069 1007 1029 1007 1031 1007 1042 1007 1045 1008 1031 1008 1044 1008 1052 1008 1100 ' +
        '1009 1032 1009 1042 1009 1045 1010 1033 1010 1035 1010 1095 1011 1034 1011 1055 1012 1055 ' +
        '1013 1037 1013 1043 1014 1060 1014 1067 1015 1024 1015 1064 1015 1065 1015 1077 1016 1025 ' +
        '1016 1050 1016 1051 1017 1026 1017 1027 1017 1051 1018 1028 1018 1069 1019 1027 1019 1069 ' +
        '1020 1039 1020 1040 1020 1061 1020 1081 1020 1099 1020 1123 1021 1030 1021 1062 1021 1090 ' +
        '1022 1034 1022 1047 1022 1054 1023 1025 1023 1037 1023 1050 1023 1058 1023 1073 1023 1088 ' +
        '1024 1049 1024 1065 1025 1037 1025 1050 1026 1050 1026 1051 1026 1070 1026 1074 1028 1069 ' +
        '1029 1045 1030 1041 1030 1089 1030 1090 1031 1032 1031 1042 1032 1042 1033 1046 1033 1094 ' +
        '1033 1095 1034 1047 1034 1055 1034 1075 1035 1056 1035 1083 1035 1095 1035 1096 1035 1119 ' +
        '1036 1056 1036 1057 1036 1110 1037 1043 1037 1058 1037 1071 1038 1039 1038 1040 1039 1040 ' +
        '1040 1044 1040 1093 1040 1099 1041 1061 1041 1089 1042 1045 1043 1071 1044 1093 1044 1100 ' +
        '1046 1052 1046 1094 1047 1054 1047 1075 1047 1101 1047 1108 1047 1125 1048 1076 1048 1103 ' +
        '1049 1057 1049 1065 1049 1085 1050 1051 1050 1070 1050 1088 1052 1094 1052 1100 1052 1124 ' +
        '1052 1139 1053 1054 1053 1062 1053 1063 1053 1082 1054 1062 1054 1063 1054 1108 1055 1075 ' +
        '1055 1084 1055 1103 1056 1083 1056 1110 1057 1085 1057 1102 1057 1110 1058 1071 1058 1073 ' +
        '1058 1078 1058 1105 1058 1106 1059 1066 1059 1077 1059 1087 1059 1104 1059 1115 1060 1067 ' +
        '1060 1068 1060 1069 1060 1080 1061 1081 1061 1089 1062 1082 1062 1090 1063 1082 1063 1107 ' +
        '1063 1108 1064 1065 1064 1072 1064 1077 1064 1086 1065 1072 1065 1085 1066 1078 1066 1087 ' +
        '1066 1092 1067 1079 1067 1080 1067 1092 1068 1069 1068 1070 1068 1074 1068 1080 1070 1074 ' +
        '1070 1079 1070 1080 1070 1088 1071 1076 1071 1097 1071 1105 1072 1085 1072 1086 1072 1104 ' +
        '1072 1121 1072 1143 1072 1153 1073 1078 1073 1088 1075 1084 1075 1101 1076 1097 1076 1103 ' +
        '1076 1129 1077 1086 1077 1104 1078 1087 1078 1088 1078 1092 1078 1106 1078 1116 1079 1080 ' +
        '1079 1088 1079 1092 1081 1089 1081 1111 1081 1123 1081 1131 1081 1145 1082 1090 1082 1107 ' +
        '1082 1111 1082 1118 1083 1110 1083 1113 1083 1119 1084 1101 1084 1103 1085 1102 1085 1121 ' +
        '1086 1104 1087 1091 1087 1098 1087 1115 1087 1116 1087 1122 1088 1092 1089 1090 1089 1111 ' +
        '1090 1111 1091 1098 1091 1122 1093 1099 1093 1100 1093 1130 1093 1138 1094 1095 1094 1096 ' +
        '1094 1124 1094 1147 1094 1149 1095 1096 1096 1119 1096 1149 1097 1105 1097 1117 1097 1129 ' +
        '1098 1115 1098 1120 1098 1122 1098 1144 1098 1151 1099 1123 1099 1138 1100 1130 1100 1139 ' +
        '1101 1103 1101 1114 1101 1125 1102 1110 1102 1121 1103 1114 1103 1128 1103 1129 1104 1115 ' +
        '1104 1136 1104 1153 1105 1106 1105 1117 1106 1116 1106 1117 1107 1108 1107 1118 1107 1133 ' +
        '1108 1125 1108 1133 1108 1134 1109 1112 1109 1126 1109 1127 1110 1113 1110 1121 1111 1118 ' +
        '1111 1131 1112 1120 1112 1126 1112 1127 1112 1135 1112 1137 1113 1119 1113 1121 1113 1143 ' +
        '1113 1149 1114 1125 1114 1127 1114 1128 1115 1136 1115 1151 1116 1117 1116 1122 1117 1122 ' +
        '1117 1129 1117 1144 1118 1131 1118 1133 1119 1149 1120 1135 1120 1137 1120 1144 1120 1151 ' +
        '1121 1143 1122 1144 1123 1138 1123 1145 1124 1139 1124 1147 1124 1152 1125 1127 1125 1134 ' +
        '1125 1140 1126 1127 1126 1132 1126 1137 1126 1140 1126 1150 1127 1128 1127 1135 1127 1140 ' +
        '1128 1129 1128 1135 1128 1144 1129 1144 1130 1138 1130 1139 1131 1132 1131 1133 1131 1145 ' +
        '1131 1150 1132 1133 1132 1134 1132 1140 1132 1150 1133 1134 1134 1140 1135 1144 1136 1141 ' +
        '1136 1142 1136 1151 1136 1153 1137 1141 1137 1150 1137 1151 1138 1139 1138 1145 1138 1152 ' +
        '1139 1152 1141 1142 1141 1146 1141 1150 1141 1151 1142 1146 1142 1147 1142 1148 1142 1152 ' +
        '1142 1153 1143 1149 1143 1153 1145 1146 1145 1150 1145 1152 1146 1150 1146 1152 1147 1148 ' +
        '1147 1149 1147 1152 1148 1149 1148 1153 1149 1153';
    const BRAIN_MESH_D =
        '99999999999999989999999999999999989999999999999999999999999998989999999898999998998998999999' +
        '88888999998989999999998888888888889888888888888888888888888887888888888888888888888888888888' +
        '89888988888888888888088888888888888888888888888888888878888888888888877877877888877777777888' +
        '78778788888888877777778788777777777777777777780080777777788787777877877777777777777777777777' +
        '77777777877777777777766677777777777777777787777777000066777777777777777777777766777766777776' +
        '07777767777777767777777777777777776676777677677777777776677667776000060666666666667767766606' +
        '60766666667777777777667667777766766666666676666666706666666666566766666606666666606666066655' +
        '60666666566566666066666665066666566666666060666666665550006665666566666566666006655565665500' +
        '65506554066666066066000066605655555565556600055444035005505555555506555555050555555055556555' +
        '55400000000050555555555555555005555445500005555554455555550055050000050505555045555550000050' +
        '05500555554404455540000550405555550555544444554544000000055544000005500055444544405455544444' +
        '44040004044000050044440055044044040444400004444440450454045404445444443340044000000000444444' +
        '44444444440004003004444440404044444444433444440433434340000004000443344030440030040034433443' +
        '44434000444043000404443003000000043333004033300330000330044300000000000330004440330000000000' +
        '04333333344330000000303333400000000000000000333334443000000000000000000000030000333300000000' +
        '00000000000000000000000000000030300303333000000330033000000000000000033333200300030000000000' +
        '00000000000000000000003222000000000000000000000300300000000000000000000000000000000000000000' +
        '00000000000000000000000000000000000030200000000000332000000000000000000000000000200200000000' +
        '00000000000000000000000000002222000000000000200000000000000000000000000000000000000000000000' +
        '00000200002020000000000000000000000000000000000000000000000000000000000000000000000000000000' +
        '00000000000000000020000000000000000000000000000000000000200000000000000000000000110000010000' +
        '00000000000000000000000000002000000000000001000000001001000000000000000010000100001000000000' +
        '00000000001000000000000100001100010000000000000000001000100000000000000100100000000000000000' +
        '00000000000000000000000000001000000000000000100000000000000000000100000000000000000100000000' +
        '00000000000000000000000000000000000000000000000000000000000000000000000000000000000100000000' +
        '00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000100' +
        '00001000000000000000000000001000000000000000000000000000000000000000000000000000000000000000' +
        '00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000' +
        '00000001000000000000000000000000000000000000000000000000000000000000000000000000000000000000' +
        '00000000000000000000001110000000000000000000000000000000000000000000000000000000000000000000' +
        '00000000000000000000000000000000000000000010000000000011000000000000000000000000000000000000' +
        '00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000' +
        '00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000' +
        '00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000' +
        '00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000' +
        '00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000' +
        '00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000' +
        '000000000000000000000000000000000000000000000';
    const BRAIN_MESH_Z =
        '39 40 38 39 38 39 39 39 39 40 39 38 38 38 39 37 39 37 38 37 38 39 37 37 38 36 37 38 39 38 ' +
        '36 36 37 36 36 37 36 36 36 34 36 35 33 33 35 34 34 36 36 37 37 37 35 35 34 36 36 34 35 35 ' +
        '34 34 34 34 33 33 33 35 33 35 33 32 31 32 33 30 31 33 31 32 31 33 32 33 31 30 33 32 31 31 ' +
        '31 28 32 31 33 32 31 33 29 31 30 31 29 30 29 31 30 31 28 29 26 32 31 31 29 30 30 31 28 28 ' +
        '27 28 28 30 30 29 32 29 26 30 27 29 26 29 29 31 31 26 28 29 28 28 29 28 26 28 28 29 28 26 ' +
        '28 26 25 29 27 26 24 25 23 27 27 28 26 25 25 24 23 28 29 28 26 26 32 27 27 25 24 25 26 26 ' +
        '25 23 21 24 27 26 25 24 26 26 23 26 25 21 23 24 23 23 23 23 23 22 22 22 24 23 23 24 25 20 ' +
        '24 24 21 24 21 25 23 23 25 24 20 21 22 22 18 20 17 23 19 23 22 21 22 21 20 20 23 23 24 19 ' +
        '11 19 18 19 20 18 20 19 18 18 17 18 19 16 18 20 19 21 18 20 18 19 18 17 17 17 18 16 15 18 ' +
        '19 18 15 19 16 15 17 19 17 20 16 21 20 20 17 17 17 16 16 18 16 17 14 18 18 17 17 17 15 16 ' +
        '15 15 14 16 18 17 17 18 15 14 17 12 14 12 14 15 13 16 14 13 19 15 12 13 14 15 14 13 12 14 ' +
        '17 14 14 16 13 11 9 9 11 11 14 11 13 14 14 12 14 13 12 9 13 12 13 12 12 10 12 12 11 13 13 ' +
        '13 10 8 11 12 11 11 11 13 9 12 10 10 10 11 8 15 10 12 9 12 7 10 11 8 7 12 8 9 10 8 8 11 10 ' +
        '8 10 8 8 9 10 9 11 8 6 8 8 8 8 11 7 7 8 8 8 8 10 9 6 6 6 6 10 5 15 11 6 6 8 11 4 7 6 7 6 5 ' +
        '8 6 6 6 5 4 3 2 4 4 4 8 6 6 5 4 4 4 5 3 4 4 4 4 5 5 7 5 4 4 5 5 5 4 4 4 6 4 6 5 2 4 4 2 4 5 ' +
        '3 3 3 6 3 2 2 2 5 2 5 2 4 3 0 0 3 3 2 2 3 0 2 3 0 3 3 7 3 2 0 2 2 5 5 3 3 3 2 3 4 4 2 1 3 2 ' +
        '2 0 2 0 1 0 0 0 -2 -2 2 2 0 3 3 0 2 0 1 0 1 0 1 0 0 2 0 0 0 2 2 0 -3 2 0 0 0 2 0 0 1 0 0 0 ' +
        '0 0 0 0 0 0 0 0 -3 0 -1 0 -2 -4 -3 0 -2 -1 -2 -2 0 -2 0 -1 0 -1 -2 -2 0 -3 -2 0 -3 -1 -1 -1 ' +
        '0 -2 0 -2 -2 -3 0 -2 -2 -4 -2 -2 -2 -5 -2 -3 -2 -5 -3 -4 0 -3 -2 -3 -3 -6 -2 -2 -5 -3 -3 -3 ' +
        '-4 -4 -6 -3 -5 -5 -6 -6 -5 -6 -3 -4 -3 -7 -2 -4 -6 -4 -2 -5 -5 -2 -6 -5 -5 -2 -8 -7 -5 -6 ' +
        '-5 -5 -5 -5 -5 -2 -5 -7 -8 -7 -6 -5 -4 -6 -4 -6 -6 -6 -5 -5 -6 -4 -8 -10 -7 -4 -6 -9 -8 -7 ' +
        '-5 -7 -8 -8 -8 -7 -4 -8 -8 -7 -9 -9 -6 -9 -8 -10 -8 -10 -10 -9 -7 -9 -11 -9 -10 -10 -8 -10 ' +
        '-9 -12 -9 -8 -8 -6 -9 -12 -9 -8 -8 -7 -9 -12 -12 -14 -11 -10 -12 -9 -10 -12 -12 -9 -11 -10 ' +
        '-10 -11 -13 -9 -8 -10 -11 -11 -11 -14 -13 -15 -7 -12 -13 -9 -14 -13 -12 -15 -12 -10 -12 -11 ' +
        '-14 -12 -12 -13 -11 -11 -13 -13 -14 -13 -11 -13 -15 -15 -11 -12 -13 -15 -15 -15 -15 -11 -14 ' +
        '-14 -17 -17 -14 -13 -12 -14 -11 -14 -16 -15 -15 -13 -14 -15 -14 -10 -14 -16 -14 -17 -12 -14 ' +
        '-15 -17 -14 -19 -15 -17 -16 -13 -14 -16 -17 -16 -17 -15 -16 -19 -17 -15 -17 -17 -15 -15 -21 ' +
        '-19 -17 -17 -18 -17 -18 -17 -17 -17 -18 -18 -20 -15 -19 -17 -16 -19 -16 -18 -20 -17 -19 -19 ' +
        '-18 -20 -23 -20 -16 -18 -20 -18 -19 -19 -24 -17 -20 -18 -16 -17 -18 -19 -21 -21 -21 -20 -21 ' +
        '-21 -21 -22 -18 -21 -18 -21 -19 -20 -20 -21 -22 -24 -21 -20 -20 -25 -22 -22 -24 -25 -24 -21 ' +
        '-19 -21 -22 -21 -19 -21 -23 -24 -24 -23 -25 -23 -23 -23 -24 -21 -25 -21 -25 -26 -24 -21 -24 ' +
        '-24 -25 -20 -24 -26 -24 -27 -22 -26 -22 -24 -28 -22 -25 -26 -24 -25 -25 -24 -24 -25 -26 -24 ' +
        '-25 -26 -26 -26 -23 -26 -25 -26 -23 -23 -29 -26 -27 -28 -25 -26 -28 -26 -27 -25 -27 -26 -25 ' +
        '-28 -28 -30 -25 -26 -24 -28 -25 -28 -26 -28 -31 -30 -26 -28 -28 -28 -28 -29 -28 -28 -28 -31 ' +
        '-27 -29 -25 -30 -28 -28 -27 -29 -30 -29 -30 -28 -32 -31 -28 -29 -27 -29 -29 -28 -28 -28 -32 ' +
        '-29 -29 -30 -30 -32 -28 -29 -29 -30 -31 -30 -31 -31 -31 -31 -31 -33 -31 -30 -31 -31 -33 -32 ' +
        '-31 -30 -31 -31 -33 -33 -31 -32 -32 -33 -32 -30 -31 -31 -32 -32 -33 -34 -35 -32 -31 -33 -33 ' +
        '-33 -34 -33 -33 -34 -36 -35 -35 -34 -33 -34 -33 -33 -36 -34 -34 -34 -36 -34 -35 -35 -36 -34 ' +
        '-34 -35 -34 -35 -35 -35 -36 -36 -37 -35 -33 -36 -37 -37 -36 -36 -36 -36 -38 -36 -36 -37 -35 ' +
        '-36 -37 -38 -37 -38 -38 -37 -37 -38 -38 -38 -38 -38 -38 -39 -39 -37 -39 -39 -39 -38 -38 -38 ' +
        '-39 -38 -39 -39 -39 -39 -39 -39';
    const BRAIN_MESH_N =
        '87f88fa7f77f76f8ae77f65e78f99f97f97f87f65f87fa8e97f9ae78f87f57f56e55e86f88f67f7ae69f69f57eb7' +
        'e9cd85fb7e8cd7be58f57f76f72d75f46e35c93d47e75e55e7aeb6ea9eaae96f64e7be68f58f94eaea64e37e59e5' +
        '8e6af65eb6eb6eb7ea5e72d46ec8db8ea3daea68f43c73d47e49e34d53d6ce48e89fc7e71a6be47eb9eb6ea7f91b' +
        'cd867f45e47e57ebcc64ea3dbea25c54d5ae75f96f55e49e55eb8ec7dc5d69fa5ea4e35d75fabe36d807b3c6dc52' +
        'c28c38d75f8afb9ed6dcbcc5d4ae6099ec8f97ce27c34d49e46e46ec7eaae45dd5cc4c8ce51b82cabe3ad49e53db' +
        'bd36e9f8ce862d72c44d53d47ebbda1b18b43d72d17b9cd4aec4ca3d8dc4db3ad28dd9dbdcdac71b73e34c15b27d' +
        'bad3bc39d61b6ea3bc2ba5dc45ebdbb1a5dbd4b72c43c7f934c8ebc2942caf861b07834c3bde6cdc85ea2ca4ebe5' +
        'ba3d06a92ddd843c7f7d8d61a42b41906a19a29cce728dc6d3286f85e924ae7cd9cdacc5db2c328508d393d951a8' +
        '0924ce49d28b4da1a1ba19b41951719422934c33b3dadaba3dbe832be5b5f834325ce8ae4981c5f852c5f8319419' +
        '419bda5f8d5c3295ebdc75e941b6f824beaad39dd9c29a1a71b16b089069e6be59c3b16ac299f7cc473d1a65e852' +
        'c24332a23a25ce7ad39908b199096e49f8bc353d5f86f9a1b70950928216bd4a52b80aa1a6f833b33b09a15ae49e' +
        '58b2c9906d247152c32b4ea1a924bec9c27e4691b73e1b74182a351833bc282bce9aec8af6c2a71a2caad37f832a' +
        '8f92bc90a9b160823a24a14af68ec9f88f58e55e496078e457123ad382c8a075f9ae65195196eb23afa7d3acd62b' +
        'b90a70a8b16eb319e461b65a14188fa1a9ec6d296c25194193197ebce6d35d36915ae64186eb19c079e55d935c28' +
        'c19236f76802da1a9bd5b1792339d452b3208961382350841932815a0673b2419227156e64e46e651556325bd4dc' +
        '5155088f9239086da3dc4ae6154622089c349c24ea1a77f7343d44b247321653cb822335d727908d38145e662314' +
        '8163bb2b61ac2d53f78f97b32ad3a234c3c43137c34615d27e759065e77f8c62a06cc371449e2bb3e6af74243521' +
        'b6d83da3be6b42dd8dba722317272f97f75f66c289f74dba091b96225e7cb38f841743323714616a371f77db3607' +
        '0789e470751a4184d5282e4707a5ebc293d78060754194e8da4dc81560770769f7dd8b17908238137ea8bdb9f7d9' +
        'deb9dcb9e5a2c9f81b6cd81c653c8f762d7f853d4e835d35d34c079d4bb3df5808a71bdac5eb1c7b5eb18a3dc3ca' +
        'e49f891caf83172bb16bc6dd4bbdcd3b82dd5c5eb61caf841a16bd8cd5ce483d46dc51816bbbcbdbcbc62d51551b' +
        '147e5af69e8cadcc2a8dd3b281b4167f77f62353d618bc29bbde5b44d4a16086ea8f7f99e4ae498fa5ae6b16095f' +
        '8bcc6f5097e38b2b78f8dd5e460819551578f8f5326dacbeae9bbe98066cdbe9156be9cd9c271a52bc515417327f' +
        '6882c2c9416244156e37c29a07a157065169f86e41451b6155f76b181aa81548e235d29e468133b38bebea516317' +
        '3166d3067077e36f96f56e468f73d5a158ce507137195086b338ddbdc516065ec84e723758f69f235e547410853b' +
        '31a4915234235e95e37d35ae9a07b24d26a164e65141b7a322a35eb5235f7433155d34d633c46e42346e5253822d' +
        '266139ae5be195d44d535f790738d5326e5334e85e479077f8abe29d4161b6164dc6ce7a16bdccbd6f62636226f7' +
        '324235253dc6dc6e45c432c61659eb6235194253337f6352282e74c254e5ccb51670851525c317243075e94e3881' +
        '4706e63be6806326273d45e549f7c3451515b185e93b164162c93434e6146155da3d377f6c524165f75e9326c26c' +
        '42914417514433d83e54ea4c344e67145f71653341939144334e51a8324d72a085e4932dd7d639f6be85f67231a5' +
        '5e67f8da39131a42b46e5b41333253185ce87f56157320753334e5cc3c719d30663343b2292c72bd4c434165325d' +
        '36e44e5461d53c53b51dc7615523442343c623a27068149f7d534c36327f6282b91c52705dd87327135235a13423' +
        '62c33392184a23533751442362d62ab1b239058234818322837e4471ad3ac27c1ab1ac2571481961cb24a1be7a51' +
        '3267418c14a16315617b1461b71a326085324b27604714714a1c92b527413528f6614cd66d2451c81c71b81c5267' +
        '0353bb29a19e5523632293750570bc38319226328d36c2243362ab1b61a328314813824818b15805805616513624' +
        '42362722641381481690890a719418c1850491461471641b71a615a16a1c819c2ae5ad3650581c71cb26516c1541' +
        '4717604719419518707c1b718507b17515815916709609c26707a16a1a519a1651561880860461a8197077087087' +
        '0990570551a70a916907707705806909608709a09908b1770570980551';

    // Parse the flat strings once and cache. Nodes keep their index: the edge
    // list refers to them, and so does formIdx once a neuron is assigned.
    // ── Graph figures ──
    //
    // Two figures, one mechanism. Each is a list of density levels of the SAME
    // graph, and the neuron budget picks between them: `NEURON_COUNT` is 200
    // (70 on mobile) and 45% of that is ai, so a bio stage has about 110 cells
    // on a desktop and 38 on a phone. A level whose junctions the budget cannot
    // fill is not a sparser figure, it is a broken one — the edges meeting an
    // empty node have nothing to join — so only levels that fit are offered.

    // ── Robot arm (stage 7) ──
    //
    // A quad mesh of a generic industrial arm, built by tools/make-arm.js the
    // way tools/make-face.js builds the face: a base turned about its axis,
    // three joint drums with hubs, two tapering links, a flange, a palm and two
    // fingers — lofted surfaces, turned three-quarter on with the tool toward
    // the viewer, and projected orthographically (the mesh applies its own
    // perspective). Re-run that tool to change the pose; do not edit these
    // arrays by hand.
    //
    // ARM_MESH_D carries real depth, one digit per edge as HEAD_MESH_D does:
    // 0 where every face beside the wire looks away or a nearer face covers it
    // (a link passing behind a drum), else 3..9 from the rotated z. It is a
    // junction figure, so there is one level for every budget.
    // 538 nodes / 1066 edges
    const ARM_MESH_XY =
        '41.7 89.6 34.9 91.3 25.6 92.2 15.7 92 7.1 90.8 1.5 88.8 0 86.5 2.9 84.2 9.7 82.4 19 81.5 ' +
        '28.9 81.7 37.5 82.9 43.1 84.9 44.6 87.3 41.7 86.5 34.9 88.2 25.6 89.1 15.7 88.9 7.1 87.7 ' +
        '1.5 85.7 0 83.4 2.9 81.1 9.7 79.3 19 78.4 28.9 78.6 37.5 79.8 43.1 81.8 44.6 84.2 38.2 86 ' +
        '32.7 87.4 25.1 88.2 16.9 88 9.8 87 5.2 85.4 4 83.4 6.4 81.5 12 80.1 19.6 79.4 27.7 79.5 ' +
        '34.8 80.5 39.4 82.1 40.6 84.1 36.2 82.6 31.3 83.9 24.7 84.5 17.6 84.4 11.4 83.5 7.4 82.1 ' +
        '6.4 80.4 8.5 78.7 13.3 77.5 19.9 76.8 27 77 33.2 77.8 37.2 79.2 38.3 80.9 34.1 69.1 30 70.2 ' +
        '24.3 70.7 18.3 70.6 13.1 69.9 9.7 68.7 8.8 67.2 10.5 65.8 14.7 64.8 20.3 64.2 26.3 64.3 ' +
        '31.6 65.1 35 66.3 35.9 67.7 34.1 69.1 30 70.2 24.3 70.7 18.3 70.6 13.1 69.9 9.7 68.7 8.8 ' +
        '67.2 10.5 65.8 14.7 64.8 20.3 64.2 26.3 64.3 31.6 65.1 35 66.3 35.9 67.7 36.8 69.5 31.8 ' +
        '70.8 24.8 71.5 17.4 71.4 10.9 70.5 6.7 69 5.6 67.2 7.8 65.4 12.9 64.1 19.8 63.5 27.3 63.6 ' +
        '33.7 64.5 37.9 66 39.1 67.8 36.8 65.6 31.8 67 24.8 67.6 17.4 67.5 10.9 66.6 6.7 65.1 5.6 ' +
        '63.3 7.8 61.6 12.9 60.2 19.8 59.6 27.3 59.7 33.7 60.6 37.9 62.1 39.1 63.9 29.2 64.6 26.8 ' +
        '65.2 23.5 65.5 20 65.4 16.9 65 14.9 64.3 14.3 63.5 15.4 62.6 17.8 62 21.1 61.7 24.7 61.8 ' +
        '27.8 62.2 29.8 62.9 30.3 63.7 22.3 63.6 29.4 49.8 33.9 50.4 33.4 48.2 32.2 46.3 30.4 45.1 ' +
        '28.4 44.8 26.7 45.5 25.4 47.1 25 49.1 25.4 51.4 26.7 53.3 28.4 54.5 30.4 54.7 32.2 54 33.4 ' +
        '52.5 32.7 50.8 32.3 48.6 31.1 46.7 29.3 45.5 27.3 45.3 25.5 46 24.3 47.5 23.9 49.6 24.3 ' +
        '51.8 25.5 53.7 27.3 54.9 29.3 55.2 31.1 54.5 32.3 52.9 38.7 51.7 37.7 46.5 34.8 42 30.6 ' +
        '39.2 26 38.6 21.8 40.2 19 43.9 17.9 48.8 19 54 21.8 58.4 26 61.2 30.6 61.9 34.8 60.2 37.7 ' +
        '56.6 32.7 54.2 31.7 49 28.8 44.6 24.6 41.7 20 41.1 15.8 42.7 13 46.4 11.9 51.3 13 56.5 15.8 ' +
        '60.9 20 63.8 24.6 64.4 28.8 62.7 31.7 59.1 26.7 56.7 25.7 51.5 22.8 47.1 18.6 44.2 14 43.6 ' +
        '9.8 45.3 7 48.9 5.9 53.8 7 59 9.8 63.4 14 66.3 18.6 66.9 22.8 65.3 25.7 61.6 20.8 55.9 20.3 ' +
        '53.7 19.1 51.8 17.3 50.6 15.3 50.3 13.6 51 12.3 52.5 11.9 54.6 12.3 56.8 13.6 58.7 15.3 60 ' +
        '17.3 60.2 19.1 59.5 20.3 58 19.6 56.3 19.2 54.1 18 52.2 16.2 51 14.2 50.7 12.4 51.5 11.2 53 ' +
        '10.8 55.1 11.2 57.3 12.4 59.2 14.2 60.4 16.2 60.7 18 60 19.2 58.4 15.2 55.7 15.2 44.4 17.9 ' +
        '46.4 25.9 50.6 28.8 51.3 33.1 49.8 33.7 48.5 31 46.5 23 42.3 20 41.7 15.8 43.1 17.7 35.2 ' +
        '20.6 37.3 29.2 41.8 32.3 42.6 36.8 41 37.3 39.7 34.4 37.5 25.9 33 22.7 32.3 18.2 33.8 21.6 ' +
        '25.6 24.3 27.7 32.3 31.8 35.2 32.5 39.5 31.1 40.1 29.8 37.4 27.7 29.4 23.6 26.4 22.9 22.1 ' +
        '24.3 25.3 17.6 27.7 19.4 34.8 23.1 37.5 23.7 41.5 22.3 42 21.1 39.7 19.3 32.5 15.6 29.9 15 ' +
        '25.9 16.4 27.6 12.9 29.8 14.5 36.3 18 38.8 18.5 42.5 17.2 43.1 16.1 40.9 14.4 34.3 11 31.8 ' +
        '10.5 28.1 11.8 42.4 8.5 46 9 45.5 6.9 44.2 5.3 42.4 4.5 40.6 4.8 39.3 6.1 38.8 8 39.3 10.1 ' +
        '40.6 11.8 42.4 12.6 44.2 12.3 45.5 11 44.9 9.5 44.4 7.4 43.1 5.8 41.3 5 39.5 5.3 38.2 6.5 ' +
        '37.7 8.5 38.2 10.6 39.5 12.2 41.3 13 43.1 12.7 44.4 11.4 49.3 10.1 48.3 5.5 45.3 1.8 41.3 0 ' +
        '37.3 0.6 34.4 3.5 33.3 7.9 34.4 12.5 37.3 16.2 41.3 18 45.3 17.3 48.3 14.5 44.5 12.1 43.5 ' +
        '7.5 40.5 3.8 36.5 2 32.5 2.7 29.6 5.5 28.5 9.9 29.6 14.5 32.5 18.2 36.5 20 40.5 19.4 43.5 ' +
        '16.5 39.8 14.1 38.7 9.5 35.7 5.8 31.7 4 27.7 4.7 24.8 7.5 23.7 11.9 24.8 16.5 27.7 20.2 ' +
        '31.7 22 35.7 21.4 38.7 18.5 35.3 13.5 34.8 11.4 33.5 9.8 31.7 9 29.9 9.3 28.6 10.6 28.1 ' +
        '12.5 28.6 14.6 29.9 16.3 31.7 17 33.5 16.8 34.8 15.5 34.2 14 33.7 11.9 32.4 10.2 30.6 9.5 ' +
        '28.8 9.7 27.5 11 27 13 27.5 15.1 28.8 16.7 30.6 17.5 32.4 17.2 33.7 15.9 30.6 13.5 39.1 7.5 ' +
        '38.3 10.9 37.7 18.3 38.4 19.8 42 18.6 43.6 17 44.4 13.6 45 6.2 44.2 4.7 40.7 5.8 48.2 10.3 ' +
        '47.4 13.3 46.9 20.1 47.6 21.5 50.9 20.4 52.4 18.8 53.1 15.8 53.6 9 53 7.6 49.7 8.7 59.4 ' +
        '13.6 58.7 16.3 58.3 22.3 58.9 23.5 61.9 22.5 63.2 21.1 63.9 18.4 64.3 12.5 63.7 11.3 60.7 ' +
        '12.2 70.6 17 70 19.3 69.7 24.5 70.2 25.5 72.8 24.6 74 23.4 74.6 21.1 75 16 74.4 14.9 71.8 ' +
        '15.8 81.2 19.3 83.9 19.6 83.4 17.8 82 16.6 80.4 16.4 79.1 17.2 78.6 18.9 79.1 20.7 80.4 22 ' +
        '82 22.2 83.4 21.3 82.7 20.1 82.2 18.3 80.9 17.1 79.3 16.8 78 17.7 77.5 19.4 78 21.2 79.3 ' +
        '22.4 80.9 22.7 82.2 21.8 85.7 20.5 84.6 16.7 81.8 14.1 78.4 13.6 75.6 15.5 74.6 19 75.6 ' +
        '22.8 78.4 25.4 81.8 25.9 84.6 24 82 22.1 80.9 18.3 78.2 15.6 74.7 15.1 72 17 70.9 20.5 72 ' +
        '24.3 74.7 26.9 78.2 27.4 80.9 25.6 78.3 23.6 77.2 19.8 74.5 17.2 71.1 16.7 68.3 18.6 67.2 ' +
        '22 68.3 25.8 71.1 28.5 74.5 29 77.2 27.1 75.4 23.2 74.9 21.4 73.6 20.1 72 19.9 70.6 20.8 ' +
        '70.1 22.5 70.6 24.3 72 25.5 73.6 25.7 74.9 24.9 74.3 23.7 73.8 21.9 72.5 20.6 70.8 20.4 ' +
        '69.5 21.3 69 22.9 69.5 24.7 70.8 26 72.5 26.2 73.8 25.3 71.6 23.3 81.2 23.5 79.4 24.3 77.1 ' +
        '25.3 75.1 26.2 74.3 26.6 74.9 26.4 76.7 25.6 79.1 24.6 81 23.7 81.9 23.2 82.9 27.1 81 27.9 ' +
        '78.7 29 76.7 29.9 75.9 30.3 76.5 30 78.3 29.2 80.7 28.2 82.6 27.3 83.5 26.9 84.1 26.6 81.6 ' +
        '27.7 78.3 29.1 75.6 30.3 74.4 30.9 75.3 30.6 77.8 29.5 81.1 28.1 83.8 26.8 84.9 26.3 85.1 ' +
        '28.8 82.5 29.9 79.3 31.3 76.6 32.5 75.4 33.1 76.3 32.8 78.8 31.7 82 30.2 84.8 29 85.9 28.4 ' +
        '84.9 28.8 72.6 34.4 76.5 32.8 88.7 27.2 86.8 33.2 74.6 38.7 78.4 37.1 90.6 31.6 82.6 35.2 ' +
        '87 33.1 86.9 33.2 84.4 34.3 87.2 33.1 89.6 32 90.5 41.2 88.3 42.2 90.7 41.2 92.9 40.2 90.4 ' +
        '46.8 89.2 46.6 90.6 46 91.9 46.2 90.5 46.4 78.2 37.2 78.1 37.2 75.6 38.3 78.4 37.1 80.8 36 ' +
        '81.7 45.2 79.5 46.2 81.9 45.2 84.1 44.2 85.3 48.4 84.7 49.5 86.1 48.9 86.8 47.8 85.7 48.6 ' +
        '61.1 95.6 61.1 89.4 56.2 90.4 56.2 96.6 51.3 91.4 51.3 97.6 61.1 83.2 56.2 84.2 51.3 85.2 ' +
        '69.3 98 69.3 91.8 64.4 92.8 64.4 99 59.5 93.8 59.5 100 69.3 85.6 64.4 86.6 59.5 87.6 60.3 ' +
        '97.8 65.2 96.8 55.4 98.8 60.3 85.4 65.2 84.4 55.4 86.4 65.2 90.6 55.4 92.6 61.1 83.2 61.1 ' +
        '77 56.2 78 56.2 84.2 51.3 79 51.3 85.2 61.1 70.8 56.2 71.8 51.3 72.8 69.3 85.6 69.3 79.4 ' +
        '64.4 80.4 64.4 86.6 59.5 81.4 59.5 87.6 69.3 73.2 64.4 74.2 59.5 75.2 60.3 85.4 65.2 84.4 ' +
        '55.4 86.4 60.3 73 65.2 72 55.4 74 65.2 78.2 55.4 80.2 61.1 70.8 61.1 64.6 56.2 65.6 56.2 ' +
        '71.8 51.3 66.6 51.3 72.8 61.1 58.4 56.2 59.4 51.3 60.4 69.3 73.2 69.3 67 64.4 68 64.4 74.2 ' +
        '59.5 69 59.5 75.2 69.3 60.8 64.4 61.8 59.5 62.8 60.3 73 65.2 72 55.4 74 60.3 60.6 65.2 59.6 ' +
        '55.4 61.6 65.2 65.8 55.4 67.8';
    const ARM_MESH_E =
        '14 15 1 15 0 1 0 14 15 16 2 16 1 2 16 17 3 17 2 3 17 18 4 18 3 4 18 19 5 19 4 5 19 20 6 20 ' +
        '5 6 20 21 7 21 6 7 21 22 8 22 7 8 22 23 9 23 8 9 23 24 10 24 9 10 24 25 11 25 10 11 25 26 ' +
        '12 26 11 12 26 27 13 27 12 13 14 27 0 13 28 29 15 29 14 28 29 30 16 30 30 31 17 31 31 32 18 ' +
        '32 32 33 19 33 33 34 20 34 34 35 21 35 35 36 22 36 36 37 23 37 37 38 24 38 38 39 25 39 39 ' +
        '40 26 40 40 41 27 41 28 41 42 43 29 43 28 42 43 44 30 44 44 45 31 45 45 46 32 46 46 47 33 ' +
        '47 47 48 34 48 48 49 35 49 49 50 36 50 50 51 37 51 51 52 38 52 52 53 39 53 53 54 40 54 54 ' +
        '55 41 55 42 55 56 57 43 57 42 56 57 58 44 58 58 59 45 59 59 60 46 60 60 61 47 61 61 62 48 ' +
        '62 62 63 49 63 63 64 50 64 64 65 51 65 65 66 52 66 66 67 53 67 67 68 54 68 68 69 55 69 56 ' +
        '69 84 85 71 85 70 71 70 84 85 86 72 86 71 72 86 87 73 87 72 73 87 88 74 88 73 74 88 89 75 ' +
        '89 74 75 89 90 76 90 75 76 90 91 77 91 76 77 91 92 78 92 77 78 92 93 79 93 78 79 93 94 80 ' +
        '94 79 80 94 95 81 95 80 81 95 96 82 96 81 82 96 97 83 97 82 83 84 97 70 83 98 99 85 99 84 ' +
        '98 99 100 86 100 100 101 87 101 101 102 88 102 102 103 89 103 103 104 90 104 104 105 91 105 ' +
        '105 106 92 106 106 107 93 107 107 108 94 108 108 109 95 109 109 110 96 110 110 111 97 111 ' +
        '98 111 112 113 99 113 98 112 113 114 100 114 114 115 101 115 115 116 102 116 116 117 103 ' +
        '117 117 118 104 118 118 119 105 119 119 120 106 120 120 121 107 121 121 122 108 122 122 123 ' +
        '109 123 123 124 110 124 124 125 111 125 112 125 113 126 112 126 114 126 115 126 116 126 117 ' +
        '126 118 126 119 126 120 126 121 126 122 126 123 126 124 126 125 126 128 129 127 128 127 129 ' +
        '129 130 127 130 130 131 127 131 131 132 127 132 132 133 127 133 133 134 127 134 134 135 127 ' +
        '135 135 136 127 136 136 137 127 137 137 138 127 138 138 139 127 139 139 140 127 140 140 141 ' +
        '127 141 128 141 129 143 142 143 128 142 130 144 143 144 131 145 144 145 132 146 145 146 133 ' +
        '147 146 147 134 148 147 148 135 149 148 149 136 150 149 150 137 151 150 151 138 152 151 152 ' +
        '139 153 152 153 140 154 153 154 141 155 154 155 142 155 143 157 156 157 142 156 144 158 157 ' +
        '158 145 159 158 159 146 160 159 160 147 161 160 161 148 162 161 162 149 163 162 163 150 164 ' +
        '163 164 151 165 164 165 152 166 165 166 153 167 166 167 154 168 167 168 155 169 168 169 156 ' +
        '169 157 171 170 171 156 170 158 172 171 172 159 173 172 173 160 174 173 174 161 175 174 175 ' +
        '162 176 175 176 163 177 176 177 164 178 177 178 165 179 178 179 166 180 179 180 167 181 180 ' +
        '181 168 182 181 182 169 183 182 183 170 183 171 185 184 185 170 184 172 186 185 186 173 187 ' +
        '186 187 174 188 187 188 175 189 188 189 176 190 189 190 177 191 190 191 178 192 191 192 179 ' +
        '193 192 193 180 194 193 194 181 195 194 195 182 196 195 196 183 197 196 197 184 197 185 199 ' +
        '198 199 184 198 186 200 199 200 187 201 200 201 188 202 201 202 189 203 202 203 190 204 203 ' +
        '204 191 205 204 205 192 206 205 206 193 207 206 207 194 208 207 208 195 209 208 209 196 210 ' +
        '209 210 197 211 210 211 198 211 199 213 212 213 198 212 200 214 213 214 201 215 214 215 202 ' +
        '216 215 216 203 217 216 217 204 218 217 218 205 219 218 219 206 220 219 220 207 221 220 221 ' +
        '208 222 221 222 209 223 222 223 210 224 223 224 211 225 224 225 212 225 213 226 212 226 214 ' +
        '226 215 226 216 226 217 226 218 226 219 226 220 226 221 226 222 226 223 226 224 226 225 226 ' +
        '227 228 228 238 237 238 227 237 228 229 229 239 238 239 229 230 230 240 239 240 230 231 231 ' +
        '241 240 241 231 232 232 242 241 242 232 233 233 243 242 243 233 234 234 244 243 244 234 235 ' +
        '235 245 244 245 235 236 236 246 245 246 227 236 237 246 238 248 247 248 237 247 239 249 248 ' +
        '249 240 250 249 250 241 251 250 251 242 252 251 252 243 253 252 253 244 254 253 254 245 255 ' +
        '254 255 246 256 255 256 247 256 248 258 257 258 247 257 249 259 258 259 250 260 259 260 251 ' +
        '261 260 261 252 262 261 262 253 263 262 263 254 264 263 264 255 265 264 265 256 266 265 266 ' +
        '257 266 258 268 267 268 257 267 259 269 268 269 260 270 269 270 261 271 270 271 262 272 271 ' +
        '272 263 273 272 273 264 274 273 274 265 275 274 275 266 276 275 276 267 276 278 279 277 278 ' +
        '277 279 279 280 277 280 280 281 277 281 281 282 277 282 282 283 277 283 283 284 277 284 284 ' +
        '285 277 285 285 286 277 286 286 287 277 287 287 288 277 288 288 289 277 289 278 289 279 291 ' +
        '290 291 278 290 280 292 291 292 281 293 292 293 282 294 293 294 283 295 294 295 284 296 295 ' +
        '296 285 297 296 297 286 298 297 298 287 299 298 299 288 300 299 300 289 301 300 301 290 301 ' +
        '291 303 302 303 290 302 292 304 303 304 293 305 304 305 294 306 305 306 295 307 306 307 296 ' +
        '308 307 308 297 309 308 309 298 310 309 310 299 311 310 311 300 312 311 312 301 313 312 313 ' +
        '302 313 303 315 314 315 302 314 304 316 315 316 305 317 316 317 306 318 317 318 307 319 318 ' +
        '319 308 320 319 320 309 321 320 321 310 322 321 322 311 323 322 323 312 324 323 324 313 325 ' +
        '324 325 314 325 315 327 326 327 314 326 316 328 327 328 317 329 328 329 318 330 329 330 319 ' +
        '331 330 331 320 332 331 332 321 333 332 333 322 334 333 334 323 335 334 335 324 336 335 336 ' +
        '325 337 336 337 326 337 327 339 338 339 326 338 328 340 339 340 329 341 340 341 330 342 341 ' +
        '342 331 343 342 343 332 344 343 344 333 345 344 345 334 346 345 346 335 347 346 347 336 348 ' +
        '347 348 337 349 348 349 338 349 339 351 350 351 338 350 340 352 351 352 341 353 352 353 342 ' +
        '354 353 354 343 355 354 355 344 356 355 356 345 357 356 357 346 358 357 358 347 359 358 359 ' +
        '348 360 359 360 349 361 360 361 350 361 351 362 350 362 352 362 353 362 354 362 355 362 356 ' +
        '362 357 362 358 362 359 362 360 362 361 362 363 364 364 374 373 374 363 373 364 365 365 375 ' +
        '374 375 365 366 366 376 375 376 366 367 367 377 376 377 367 368 368 378 377 378 368 369 369 ' +
        '379 378 379 369 370 370 380 379 380 370 371 371 381 380 381 371 372 372 382 381 382 363 372 ' +
        '373 382 374 384 383 384 373 383 375 385 384 385 376 386 385 386 377 387 386 387 378 388 387 ' +
        '388 379 389 388 389 380 390 389 390 381 391 390 391 382 392 391 392 383 392 384 394 393 394 ' +
        '383 393 385 395 394 395 386 396 395 396 387 397 396 397 388 398 397 398 389 399 398 399 390 ' +
        '400 399 400 391 401 400 401 392 402 401 402 393 402 404 405 403 404 403 405 405 406 403 406 ' +
        '406 407 403 407 407 408 403 408 408 409 403 409 409 410 403 410 410 411 403 411 411 412 403 ' +
        '412 412 413 403 413 404 413 405 415 414 415 404 414 406 416 415 416 407 417 416 417 408 418 ' +
        '417 418 409 419 418 419 410 420 419 420 411 421 420 421 412 422 421 422 413 423 422 423 414 ' +
        '423 415 425 424 425 414 424 416 426 425 426 417 427 426 427 418 428 427 428 419 429 428 429 ' +
        '420 430 429 430 421 431 430 431 422 432 431 432 423 433 432 433 424 433 425 435 434 435 424 ' +
        '434 426 436 435 436 427 437 436 437 428 438 437 438 429 439 438 439 430 440 439 440 431 441 ' +
        '440 441 432 442 441 442 433 443 442 443 434 443 435 445 444 445 434 444 436 446 445 446 437 ' +
        '447 446 447 438 448 447 448 439 449 448 449 440 450 449 450 441 451 450 451 442 452 451 452 ' +
        '443 453 452 453 444 453 445 455 454 455 444 454 446 456 455 456 447 457 456 457 448 458 457 ' +
        '458 449 459 458 459 450 460 459 460 451 461 460 461 452 462 461 462 453 463 462 463 454 463 ' +
        '455 465 464 465 454 464 456 466 465 466 457 467 466 467 458 468 467 468 459 469 468 469 460 ' +
        '470 469 470 461 471 470 471 462 472 471 472 463 473 472 473 464 473 465 474 464 474 466 474 ' +
        '467 474 468 474 469 474 470 474 471 474 472 474 473 474 475 476 476 486 485 486 475 485 476 ' +
        '477 477 487 486 487 477 478 478 488 487 488 478 479 479 489 488 489 479 480 480 490 489 490 ' +
        '480 481 481 491 490 491 481 482 482 492 491 492 482 483 483 493 492 493 483 484 484 494 493 ' +
        '494 475 484 485 494 486 496 495 496 485 495 487 497 496 497 488 498 497 498 489 499 498 499 ' +
        '490 500 499 500 491 501 500 501 492 502 501 502 493 503 502 503 494 504 503 504 495 504 496 ' +
        '506 505 506 495 505 497 507 506 507 498 508 507 508 499 509 508 509 500 510 509 510 501 511 ' +
        '510 511 502 512 511 512 503 513 512 513 504 514 513 514 505 514 515 516 516 520 519 520 515 ' +
        '519 516 517 517 521 520 521 517 518 518 522 521 522 515 518 519 522 520 523 519 523 521 523 ' +
        '522 523 525 526 524 525 524 526 526 527 524 527 527 528 524 528 525 528 526 530 529 530 525 ' +
        '529 527 531 530 531 528 532 531 532 529 532 530 534 533 534 529 533 531 535 534 535 532 536 ' +
        '535 536 533 536 534 537 533 537 535 537 536 537 539 540 538 539 538 540 540 541 538 541 541 ' +
        '542 538 542 539 542 540 544 543 544 539 543 541 545 544 545 542 546 545 546 543 546 544 548 ' +
        '547 548 543 547 545 549 548 549 546 550 549 550 547 550 548 551 547 551 549 551 550 551 554 ' +
        '555 553 554 552 553 552 555 556 557 554 556 555 557 554 559 558 559 553 558 556 560 559 560 ' +
        '561 562 562 563 563 564 561 564 563 565 565 566 564 566 562 567 567 568 563 568 568 569 565 ' +
        '569 570 571 555 570 552 571 564 570 561 571 570 572 557 572 566 572 559 573 573 574 558 574 ' +
        '568 573 567 574 560 575 573 575 569 575 553 576 571 576 574 576 562 576 572 577 556 577 575 ' +
        '577 565 577 580 581 579 580 578 579 578 581 582 583 580 582 581 583 580 585 584 585 579 584 ' +
        '582 586 585 586 587 588 588 589 589 590 587 590 589 591 591 592 590 592 588 593 593 594 589 ' +
        '594 594 595 591 595 596 597 581 596 578 597 590 596 587 597 596 598 583 598 592 598 585 599 ' +
        '599 600 584 600 594 599 593 600 586 601 599 601 595 601 579 602 597 602 600 602 588 602 598 ' +
        '603 582 603 601 603 591 603 606 607 605 606 604 605 604 607 608 609 606 608 607 609 606 611 ' +
        '610 611 605 610 608 612 611 612 613 614 614 615 615 616 613 616 615 617 617 618 616 618 614 ' +
        '619 619 620 615 620 620 621 617 621 622 623 607 622 604 623 616 622 613 623 622 624 609 624 ' +
        '618 624 611 625 625 626 610 626 620 625 619 626 612 627 625 627 621 627 605 628 623 628 626 ' +
        '628 614 628 624 629 608 629 627 629 617 629';
    const ARM_MESH_D =
        '66656666666665555454004000000000004004505556566666655544400000000044555656666665555000000000' +
        '00445506506060605050000000000000506000600600600600500000000000000000000000506666666666555500' +
        '00000004055556556060605000000000000055550500000000000000000000000000000000000000000000000000' +
        '00000000000000000005005000000000000000000000555650000000000000000000050556666060606560606050' +
        '50600666666666666666660606060606066666666666666660606060606066666666666666666666066606606606' +
        '60060000000000000666666676666000000606606707767660000006000000070000000000000000000000000000' +
        '00000000000000000000000000000000000000606060000000000000000007067670000000000000000707777770' +
        '70707070777077777777777707070707070777777777777070707070777777777777777777077707707700000000' +
        '00000707770788878780000000070888808808000000000808880000000000000000000000000000000000000000' +
        '08008080000000000088888888800000000008089988989080808088889999999998080808080989999999909090' +
        '90999999999999999908080800000000000000000000800008008080800000000008808888888000000008008889' +
        '00008088888080000008888008088880080800008000000888800808888088888888000080000080888888888888' +
        '00000088000008080000888800008000008088889988889900000088000008090000888800008000808888989998' +
        '9999000000898889889900008899';
    const ARM_MESH_Z =
        '-9.4 -2.3 1.2 0.5 -4.3 -12.3 -21.9 -31.1 -38.2 -41.7 -41 -36.2 -28.2 -18.6 -8.6 -1.5 2 1.3 ' +
        '-3.6 -11.5 -21.1 -30.3 -37.4 -41 -40.2 -35.4 -27.4 -17.9 -10.6 -4.7 -1.8 -2.4 -6.4 -13 ' +
        '-20.8 -28.4 -34.2 -37.1 -36.5 -32.6 -26 -18.1 -11 -5.9 -3.4 -3.9 -7.3 -13 -19.9 -26.5 -31.5 ' +
        '-34 -33.5 -30.1 -24.4 -17.5 -8.8 -4.5 -2.4 -2.8 -5.8 -10.6 -16.4 -22 -26.3 -28.5 -28 -25.1 ' +
        '-20.2 -14.4 -8.8 -4.5 -2.4 -2.8 -5.8 -10.6 -16.4 -22 -26.3 -28.5 -28 -25.1 -20.2 -14.4 -7.3 ' +
        '-2 0.7 0.1 -3.5 -9.5 -16.6 -23.6 -28.9 -31.5 -31 -27.4 -21.4 -14.2 -6.3 -1 1.6 1.1 -2.5 ' +
        '-8.5 -15.7 -22.6 -27.9 -30.6 -30 -26.4 -20.4 -13.2 -10.6 -8 -6.8 -7 -8.8 -11.6 -15 -18.3 ' +
        '-20.9 -22.1 -21.9 -20.1 -17.3 -13.9 -14.5 -23.7 -21.2 -20.9 -21.2 -21.9 -23 -24.3 -25.4 ' +
        '-26.2 -26.5 -26.2 -25.5 -24.4 -23.1 -22 -19.3 -19 -19.3 -20.1 -21.2 -22.4 -23.5 -24.3 -24.6 ' +
        '-24.3 -23.6 -22.5 -21.2 -20.1 -16 -15.3 -15.9 -17.7 -20.3 -23.2 -25.8 -27.6 -28.3 -27.7 ' +
        '-25.9 -23.4 -20.5 -17.8 -5.9 -5.2 -5.9 -7.6 -10.2 -13.1 -15.7 -17.6 -18.2 -17.6 -15.9 -13.3 ' +
        '-10.4 -7.8 4.1 4.8 4.2 2.4 -0.1 -3 -5.7 -7.5 -8.2 -7.6 -5.8 -3.2 -0.3 2.3 0.8 1.1 0.8 0.1 ' +
        '-1 -2.3 -3.4 -4.2 -4.4 -4.2 -3.4 -2.3 -1.1 0 2.7 3 2.7 2 0.9 -0.4 -1.5 -2.3 -2.6 -2.3 -1.6 ' +
        '-0.4 0.8 1.9 0.2 -6.5 -4.1 -0.8 -1.6 -8 -11.3 -13.7 -17 -16.2 -9.8 -2.4 0.2 3.7 2.9 -3.8 ' +
        '-7.2 -9.8 -13.3 -12.6 -5.8 2 4.4 7.6 6.9 0.4 -2.8 -5.3 -8.5 -7.7 -1.3 5.7 7.9 10.8 10 4 1 ' +
        '-1.2 -4.1 -3.4 2.7 7.7 9.8 12.5 11.7 6.1 3.3 1.3 -1.4 -0.7 4.9 -2.8 -0.8 -0.6 -0.9 -1.8 -3 ' +
        '-4.1 -4.8 -5.1 -4.7 -3.8 -2.7 -1.6 1.1 1.3 0.9 0.1 -1.1 -2.2 -3 -3.2 -2.8 -2 -0.8 0.3 3.5 ' +
        '4.1 3.2 1.3 -1.3 -3.7 -5.4 -6 -5.1 -3.2 -0.6 1.8 11.6 12.1 11.3 9.4 6.8 4.3 2.6 2.1 2.9 4.9 ' +
        '7.4 9.9 19.7 20.2 19.4 17.4 14.9 12.4 10.7 10.2 11 12.9 15.5 17.9 17.2 17.4 17 16.2 15 13.9 ' +
        '13.2 12.9 13.3 14.2 15.3 16.4 19.1 19.3 18.9 18.1 16.9 15.8 15 14.8 15.2 16 17.2 18.3 17 ' +
        '16.2 16.1 13.5 11.4 5.3 3.1 3.2 5.8 7.9 14 20.5 20.4 18 16.1 10.4 8.4 8.4 10.8 12.7 18.4 ' +
        '25.7 25.6 23.5 21.8 16.7 14.9 14.9 17 18.7 23.8 30.9 30.8 29 27.5 23 21.4 21.4 23.2 24.7 ' +
        '29.2 20.2 21.7 21.9 21.4 20.5 19.5 18.8 18.6 19.1 20 21 23.6 23.7 23.3 22.4 21.4 20.7 20.5 ' +
        '21 21.9 22.9 25.2 25.5 24.6 22.6 20.5 19 18.7 19.7 21.6 23.7 31.4 31.7 30.7 28.8 26.7 25.2 ' +
        '24.9 25.9 27.8 29.9 37.6 37.9 36.9 35 32.9 31.4 31.1 32.1 34 36.1 36 36.1 35.6 34.7 33.7 33 ' +
        '32.9 33.3 34.2 35.2 37.8 38 37.5 36.6 35.6 34.9 34.7 35.2 36.1 37.1 36.4 30.6 32.2 32.4 31 ' +
        '28.6 26.1 24.5 24.3 25.7 28.1 30.7 32.3 32.4 31 28.6 26.2 24.5 24.4 25.8 28.2 31.5 33.8 34 ' +
        '32.1 28.7 25.3 23.1 22.9 24.8 28.1 31.6 33.8 34 32.1 28.8 25.3 23.1 22.9 24.8 28.1 36 27.3 ' +
        '20.9 29.6 36.1 27.4 21 29.6 28.5 31.6 34.8 33.1 28.5 30.2 34.6 33 29 30.5 32 31.3 28.9 29.5 ' +
        '30.4 25.4 28.5 26.8 22.2 24 28.3 26.8 22.7 24.3 28.6 27.9 25.5 26.1 27 15 16.5 20.5 19 24.5 ' +
        '22.9 18.1 22 26 24.5 26 30 28.5 34 32.4 27.6 31.5 35.5 23.7 19.7 27.7 26.8 22.8 30.8 21.3 ' +
        '29.2 18.1 19.6 23.6 22 27.6 26 21.2 25.1 29.1 27.6 29.1 33.1 31.5 37.1 35.5 30.7 34.6 38.6 ' +
        '26.8 22.8 30.8 29.9 25.9 33.9 24.4 32.3 21.2 22.7 26.7 25.1 30.7 29.1 24.2 28.2 32.2 30.7 ' +
        '32.2 36.2 34.6 40.2 38.6 33.7 37.7 41.7 29.9 25.9 33.9 33 29 37 27.4 35.4';
    const ARM_MESH_N =
        'e8bc9e99f59e29d18a077174361660a61d62e75f88c3ba3d84e63e43d33b228326515714914b15c27d29a1b92c82' +
        'c72c52b41a419518606706806a07b18b19d5cb6e96f56f36d15b148245433632a32c33e46e59e7bc8e98f58f28d1' +
        '7a067154352641a51d53e65f688f68f68f68f68f68f68f68f68f68f68f68f68f68f6cd9aea8eb6eb4ea3d82d63c4' +
        '5c27b19c1bc2cc4dd7c3ba3d84e63e43d33b228326515714914b15c27d2980980980980980980980980980980980' +
        '9809809809809b61f76e56d36b259147226416606807a09b1bb2db4e95f76e56d36b259147226416606807a09b1b' +
        'b2db4e95f76e56d36b259147226416606807a09b1bb2db4e95e8bd5cc2b91a6083172451742a33d46e59f7ce8dba' +
        '99f97f85f64e44d24b16a0891a92c94da6eb8dd9be99f97f85f64e44d24b16a0891a92c94da6eb8dd9be99f97f85' +
        'f64e44d24b16a0891a92c94da6eb8dd9be49e17a39d6aebcdeb9e94c7195044215616a39d6aebbdeb9e95c629514' +
        '4214616b38e6afbbdea9e85c6294143214616b38e6afcadeaaf85c6294143314616b38e69fcadeaaf85c62941433' +
        '146b61f75e46c25a148236316606808a1ab2cb3e95f75e46c25a148236316606808a1ab2cb3e95f75e46c25a1482' +
        '36316606808a1ab2cb3e95e8bd5cb2b7094172351742a34d48f6be8dca99f97f75e54d34c16a08a1b93da5eb7dc9' +
        'ce99f97f75e54d34c16a08a1b93da5eb7dc9ce99f97f75e54d34c16a08a1b93da5eb7dc9ce49e64e48e4cd6f88e5' +
        'ab2b71c33a0781b64e48e4cd6f88e5ab2b71c33a0781b64e48e4cd6f88e5ab2b71c33a0781b64e48e4cd6f88e5ab' +
        '2b71c33a0781bb61f75e46c259137326607909b1cb3ea4f75e46c259137326607909b1cb3ea4f75e46c259137326' +
        '607909b1cb3ea4e8bd4ca1a5082261742b35e5af7dd999f86f64e34c15b08a1b93da6ec8cd99f86f64e34c15b08a' +
        '1b93da6ec8cd99f86f64e34c15b08a1b93da6ec8cd49ed5ca6e68f2ac1b82a3591970d53e4791a72c43c24b15814' +
        '5433722914a0791a72c43c24b158145433722914a07d5ca6e68f2ac1b82a3591970d53e4797f1a9680e56bdc6f99' +
        'e3eb7be841762c14842390699f1a9680f769fa4e77d2bd57f641762c14842390696f2c97a0e46cad9eacd6f98dca' +
        '8a18603624c20771c6823415138ec7f88c9dbea79f7dce39b3d75e8f6cc33da809c2533cd6329c8a18603624c207' +
        '71c6823415138ec7f88c9dbea79f7dce39b3d75e8f6cc33da809c2533cd6329c8a18603624c20771c6823415138e' +
        'c7f88c9dbea79f7dce39b3d75e8f6cc33da809c2533cd6329c';
    const ARM_MESH_P =
        '00000000000000000000000000000000000000000000000000000000000000000000001111111111111111111111' +
        '11111111111111111111111111111111111222222222222222222222222222222222222222222222222222222222' +
        '22222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222' +
        '23333333333333333333333333333333333333333333333333333333333333333333333333333333333333333333' +
        '33333333333333333333333333333333333444444444444444444444444444444444444444444444444444444444' +
        '44444444444444444444444444444444444444444444444444444444444444445555555555555566666666666666' +
        '777777777777777777777777778888888888888888888888888899999999999999999999999999';
    const ARM_RIG = { frame: [[22.3146,86.861,-20.254],[1.3842,0.1933,0.7754],[0,-1.5509,0.3867],[-0.7992,0.3349,1.3431]], rest: { upper: 70, fore: -6, tool: -62}, L1: 30, L2: 29, shoulder: 22, roots: [[46.74,40.462],[40.383,37.081]], crate: 8, crates: 3, pads: [[20,37],[-44,37]], hold: 15.5, open: 34, shut: 15 };

    const GRAPH_FIGURES = {
        brainGraph: {
            raw: [[BRAIN_MESH_XY, BRAIN_MESH_E, BRAIN_MESH_D, BRAIN_MESH_Z, BRAIN_MESH_N]],
            kind: 'bio',
            fitW: 'BRAIN_FIT_W', fitH: 'BRAIN_FIT_H', scale: 0.75,
            junctions: true,
            // Every bio cell sits on the brain. The other junction figures
            // thin their cells with the drawn area; the brain is landscape, so
            // that rule read it as small and left a third of the cells out.
            allCells: true,
            // Solid: what faces away is not drawn, rather than drawn faint.
            opaque: true,
            // Half the routes are on the far side at any moment.
            sigSpawn: 1.8, sigMax: 1.6,
            wireAlpha: 1.15, wireWidth: 1.6,
            // Faces the viewer's left as built; the copy is on the right.
            mirror: true,
        },
        armGraph: {
            kind: 'ai',
            raw: [[ARM_MESH_XY, ARM_MESH_E, ARM_MESH_D, ARM_MESH_Z, ARM_MESH_N]],
            fitW: 'ARM_FIT_W', fitH: 'ARM_FIT_H',
            // A junction figure, as the face is: the mesh is the figure, cells
            // take an even spread of its junctions, and the rest is wire drawn
            // by depth. So it no longer sits on its node budget — the old
            // 90-node frame needed every ai cell there was, and one fewer
            // dropped the stage to a flat 29-node level.
            junctions: true,
            // Authored reaching right; stage 7 puts it on the right of the
            // viewport, so it turns to reach toward the copy.
            mirror: true,
            // An ai cell is a small hexagon; at the face's 0.75 the arm's cells
            // were ~2px marks lost in the wire colour, and with the figure
            // held still the cells and the signals between them are ALL the
            // life it has. Drawn big enough to read as nodes that fire.
            scale: 1.35,
            // The FRONT wire's weight, as on the face; depth thins it back.
            wireAlpha: 1.15, wireWidth: 1.6,
            // Signal traffic. Signals run cell to cell along the mesh
            // (junctionLinks), and the arm is drawn smaller than the face so
            // it gets fewer cells and so fewer routes: ~90 against the face's
            // ~250. At 1.6 it matched the old arm's count and still read as
            // idle once the figure stopped floating — the owner's word was
            // "no neural active". sigMax lifts the shared cap to match.
            sigSpawn: 5, sigMax: 1.4,
            // Its nearest digit band, as tools/make-arm.js deals them.
            digitLo: 3,
            pitch: -14 * Math.PI / 180,
            // It works: see "The arm at work".
            parts: ARM_MESH_P, rig: ARM_RIG,
        },
        headGraph: {
            kind: 'bio',
            raw: [[HEAD_MESH_XY, HEAD_MESH_E, HEAD_MESH_D, HEAD_MESH_Z, HEAD_MESH_N]],
            fitW: 'HEAD_GRAPH_FIT_W', fitH: 'HEAD_GRAPH_FIT_H',
            // More vertices than cells. Cells take an even spread of them and
            // the rest are bare junctions the mesh's wire runs through — see
            // buildGraphShape and drawJunctionWires.
            junctions: true,
            // Cells are spread evenly, so they all have room: one size — and
            // a small one, because here the MESH is the figure and the cells
            // are what lives on it. At the brain's size they read as noise
            // over the features.
            scale: 0.75,
            pitch: -8 * Math.PI / 180,
            // It talks: see "The face, talking".
            moves: HEAD_MESH_M,
            // Faces the viewer's left in the source; turned toward the copy.
            mirror: true,
            // The FRONT wire's weight; depth thins it toward the back
            // (JUNCTION_WIDTH_BACK, JUNCTION_ALPHA_BACK), so the near cheek
            // is drawn at ~2px and the far side at a hairline.
            wireAlpha: 1.15, wireWidth: 1.6,
            // No signal multiplier: ~250 mesh routes at the ambient rate run
            // as many live signals as the old 89-node face did.
        },
    };

    // Which half of the mesh a figure is made of — for the lane the figure
    // rides, and for deciding which neurons a formation is allowed to fade out.
    function figureKind(name) {
        if (!name) return null;
        if (name === 'network') return 'ai';
        if (GRAPH_FIGURES[name]) return GRAPH_FIGURES[name].kind || 'bio';
        return null;
    }

    function graphLevels(name, count) {
        const def = GRAPH_FIGURES[name];
        if (!def) return null;
        if (!def.levels) {
            def.levels = def.raw.map(([xy, ed, dp, zs, ns]) => {
                const f = xy.split(' ').map(Number), nodes = [];
                // Optional: how near each node is to the viewer, for the turn.
                const z = zs ? zs.split(' ').map(Number) : [];
                for (let i = 0; i + 1 < f.length; i += 2) {
                    const v = i / 2, n = { x: f[i], y: f[i + 1], d: z[v] || 0 };
                    // Which way it faces: a hex digit each for x, y and depth.
                    if (ns) [n.nx, n.ny, n.nd] = [0, 1, 2].map(k => parseInt(ns[3 * v + k], 16) / 7.5 - 1);
                    nodes.push(n);
                }
                const e = ed.split(' ').map(Number), edges = [];
                for (let i = 0; i + 1 < e.length; i += 2) edges.push([e[i], e[i + 1]]);
                // Optional: one depth digit per edge, 0 (back) .. 9 (front).
                const depth = dp ? Array.from(dp, Number) : null;
                return { nodes, edges, depth };
            });
        }
        let pick = def.levels[0];
        for (const lv of def.levels) if (lv.nodes.length <= count) pick = lv;
        // A figure with junctions never needs a cell per vertex, so it always
        // takes its densest level.
        if (def.junctions) pick = def.levels[def.levels.length - 1];
        return { def, level: pick };
    }

    // Per-node cell size, from the edges that meet each node.
    //
    // A node's local edge length is a direct measure of how much room it has:
    // a feature IS its short edges — an eye ring, a nostril, a lip — while the
    // cranium and cheek panels span the long ones. So the median incident edge
    // length, against the median across the figure, says how big that cell may
    // be without covering what it sits on.
    //
    // GRAPH_CELL_GAMMA is above 1, which WIDENS the ratio rather than taming it.
    // That is the opposite of the first version, and the first version was
    // wrong: the head's raw ratios only span 0.81 to 1.88, so a gamma under 1
    // compressed an already narrow range and the face stayed a mush. The clamp
    // holds both ends — nothing smaller than a dot, nothing wider than the
    // brain's own cells.
    function nodeCellScales(g) {
        const P = g.nodes;
        const len = g.edges.map(([a, b]) => Math.hypot(P[a].x - P[b].x, P[a].y - P[b].y));
        const inc = P.map(() => []);
        g.edges.forEach(([a, b], i) => { inc[a].push(len[i]); inc[b].push(len[i]); });
        const med = (arr) => {
            if (!arr.length) return 0;
            const s = arr.slice().sort((p, q) => p - q), h = s.length >> 1;
            return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
        };
        const per = inc.map(med);
        const ref = med(per.filter(v => v > 0)) || 1;
        const shape = (v) => Math.min(CFG.GRAPH_CELL_MAX, Math.max(CFG.GRAPH_CELL_MIN,
            Math.pow((v || ref) / ref, CFG.GRAPH_CELL_GAMMA)));
        return { node: per.map(shape), edge: len.map(shape) };
    }

    // Lay `count` neuron targets on a graph.
    //
    // Nodes come FIRST and are never dropped. Whatever is left over is spread
    // along the edges BY LENGTH rather than per edge, so the cells are evenly
    // spaced instead of bunching on the short ones, and the rounding remainder
    // is carried along the list or the total lands tens of cells short.
    function buildGraphShape(name, count) {
        const got = graphLevels(name, count || 0);
        if (!got) return null;
        const { def, level: g } = got;
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const n of g.nodes) {
            x0 = Math.min(x0, n.x); x1 = Math.max(x1, n.x);
            y0 = Math.min(y0, n.y); y1 = Math.max(y1, n.y);
        }
        const bw = Math.max(1, x1 - x0), bh = Math.max(1, y1 - y0);
        const fitW = stacked() ? CFG.STACK_FIT_W : CFG[def.fitW];
        const fitH = stacked() ? CFG.STACK_FIT_H : CFG[def.fitH];
        const k = Math.min((W * fitW) / bw, (H * fitH) / bh);
        const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
        const sx = def.mirror ? -1 : 1;
        const at = (n, s) => ({ x: sx * (n.x - cx) * k, y: (n.y - cy) * k, z: 0, d: (n.d || 0) * k, g: 1, s: s || 1,
            nx: sx * (n.nx || 0), ny: n.ny || 0, nd: n.nd || 0 });

        // Junctions: more vertices than cells. Pick `count` of them spread as
        // evenly as possible (farthest-point sampling, deterministic), put
        // those first so a cell's slot IS its vertex index, and return the
        // rest as bare junctions. Edges keep pointing into the reordered list,
        // so an edge with an end past pts.length runs to a junction; those are
        // drawn by drawJunctionWires, and buildConnections simply finds no
        // neuron for them.
        if (def.junctions && count > 0 && g.nodes.length > count) {
            // Cells stay one density whatever size the figure is drawn at.
            // On a phone the face is half its desktop height, and all ~110
            // cells on a quarter of the area buried the mesh in somata; the
            // cells left without a slot simply fade, as on stage 3.
            const area = def.allCells ? 1 : Math.pow(bh * k / CFG.JUNCTION_REF_H, 2);
            count = Math.max(1, Math.round(count * Math.min(1, Math.max(0.3, area))));
            const N = g.nodes.length, P = g.nodes;
            // Each vertex's degree, and its depth: the nearest of the wires
            // that meet it (an edge with no depth counts as the front).
            const deg = new Int32Array(N), nd = new Uint8Array(N);
            g.edges.forEach(([a, b], i) => {
                deg[a]++; deg[b]++;
                const v = g.depth ? g.depth[i] : 9;
                if (v > nd[a]) nd[a] = v;
                if (v > nd[b]) nd[b] = v;
            });
            // Cells go on REAL junctions only, where three or more runs meet: a
            // degree-2 vertex is a point along a curve, and a cell there sits in
            // the middle of a line. Spread over the solid, far side included,
            // because it spins and there is no side that is always the back.
            const ok = new Uint8Array(N);
            let eligible = 0;
            for (let i = 0; i < N; i++) if (deg[i] >= 3) { ok[i] = 1; eligible++; }
            count = Math.min(count, eligible);
            const d = new Float64Array(N).fill(Infinity);
            let mx = 0, my = 0;
            for (let i = 0; i < N; i++) if (ok[i]) { mx += P[i].x; my += P[i].y; }
            mx /= eligible || 1; my /= eligible || 1;
            let cur = -1, best = Infinity;
            for (let i = 0; i < N; i++) {
                if (!ok[i]) continue;
                const v = (P[i].x - mx) ** 2 + (P[i].y - my) ** 2;
                if (v < best) { best = v; cur = i; }
            }
            const order = [], taken = new Uint8Array(N);
            for (let c = 0; c < count && cur >= 0; c++) {
                order.push(cur); taken[cur] = 1;
                let far = -1, fd = -1;
                for (let i = 0; i < N; i++) {
                    if (taken[i] || !ok[i]) continue;
                    const v = (P[i].x - P[cur].x) ** 2 + (P[i].y - P[cur].y) ** 2 + (P[i].d - P[cur].d) ** 2;
                    if (v < d[i]) d[i] = v;
                    if (d[i] > fd) { fd = d[i]; far = i; }
                }
                cur = far;
            }
            const cells = order.length;
            for (let i = 0; i < N; i++) if (!taken[i]) order.push(i);
            const pos = new Int32Array(N);
            order.forEach((v, i) => { pos[v] = i; });
            // A cell is sized by its depth as the wires are: nearer, larger.
            const all = order.map((i, o) => at(P[i], o < cells
                ? CFG.JUNCTION_CELL_BACK + (1 - CFG.JUNCTION_CELL_BACK) * nd[i] / 9 : 1));
            return {
                pts: all.slice(0, cells),
                junctions: all.slice(cells),
                edges: g.edges.map(([a, b]) => [pos[a], pos[b]]),
                depth: g.depth, drawnH: bh * k,
                // For a figure that moves, in the new order: the part each vertex
                // belongs to with the frame its joints turn in, and what each
                // expression does to which vertices.
                parts: def.parts && Uint8Array.from(order, i => +def.parts[i]),
                frame: def.rig && def.rig.frame.map(([x, y, z], i) => at(
                    i ? { x: x + cx, y: y + cy, d: z } : { x, y, d: z })),
                moves: def.moves && def.moves.split(',').map(list => {
                    const f = list.trim().split(' ').map(Number), n = f.length / 4;
                    const m = { n, v: new Uint16Array(n), x: new Float32Array(n), y: new Float32Array(n), d: new Float32Array(n) };
                    for (let i = 0; i < n; i++) {
                        const q = at({ x: f[4 * i + 1] / 10 + cx, y: f[4 * i + 2] / 10 + cy, d: f[4 * i + 3] / 10 });
                        m.v[i] = pos[f[4 * i]]; m.x[i] = q.x; m.y[i] = q.y; m.d[i] = q.d;
                    }
                    return m;
                }),
                scale: def.scale, sizeByEdge: false,
            };
        }

        // `s` is a per-cell multiplier on the figure's own scale, 1 where the
        // figure does not ask for it.
        const cell = def.sizeByEdge ? nodeCellScales(g) : null;
        const pts = g.nodes.map((n, i) => at(n, cell ? cell.node[i] : 1));
        const extra = Math.max(0, (count || 0) - pts.length);
        if (extra > 0) {
            const P = g.nodes;
            const len = g.edges.map(([a, b]) => Math.hypot(P[a].x - P[b].x, P[a].y - P[b].y));
            const total = len.reduce((m, v) => m + v, 0) || 1;
            let carry = 0;
            for (let i = 0; i < g.edges.length; i++) {
                const want = (len[i] / total) * extra + carry;
                const take = Math.floor(want);
                carry = want - take;
                if (take <= 0) continue;
                const [a, b] = g.edges[i];
                for (let j = 1; j <= take; j++) {
                    const t = j / (take + 1);
                    // A cell sitting ON an edge takes that edge's own size, so
                    // the fill along a lip stays as fine as the lip's nodes.
                    pts.push(at({ x: P[a].x + (P[b].x - P[a].x) * t,
                                  y: P[a].y + (P[b].y - P[a].y) * t },
                                cell ? cell.edge[i] : 1));
                }
            }
        }
        return { pts, edges: g.edges, scale: def.scale, sizeByEdge: !!def.sizeByEdge };
    }

    // A structured feed-forward network: evenly spaced columns of nodes with
    // explicit layer-to-layer edges, so in this formation the mesh is wired
    // like the diagram rather than by proximity.
    // Two levels, picked by the ai budget the way the graph figures pick
    // theirs — 25 nodes cannot fill a band this wide, and a phone cannot fill
    // 58. Edges are the product across each consecutive pair, so the count
    // climbs fast: [6,10,13,13,10,6] is 58 nodes and 549 wires.
    // Density has a ceiling that node count reaches long before edge count
    // does: [6,10,13,13,10,6] is 58 nodes but 549 wires, and across a band
    // 270px tall every fan-out overlapped the next into a solid moiré ribbon
    // with the layers no longer legible inside it. Fewer, wider-spaced columns
    // read as a network; more of them read as hatching.
    const NETWORK_LEVELS = [
        [5, 9, 11, 9, 5],
        [4, 6, 7, 5],
    ];
    function networkLevel(budget) {
        for (const lv of NETWORK_LEVELS) {
            let n = 0;
            for (const c of lv) n += c;
            if (n <= budget) return lv;
        }
        return NETWORK_LEVELS[NETWORK_LEVELS.length - 1];
    }

    function buildNetworkShape(layers, spanX, spanY, fanout) {
        const pts = [], edges = [];
        const cols = layers.length;
        const layerIdx = [];
        // Each layer's vertical extent scales with its node count, so the net
        // bulges through the middle. That is not decoration: with every layer
        // spanning the full height, all five columns share a top, a bottom and
        // (every count being odd) a centre node at exactly the same y, and the
        // fan then draws three dead-straight rails right across the viewport.
        // Different extents mean no edge is horizontal.
        let lo = Infinity, hi = 0;
        for (const c of layers) { if (c < lo) lo = c; if (c > hi) hi = c; }
        for (let c = 0; c < cols; c++) {
            const count = layers[c];
            const x = (c / (cols - 1) - 0.5) * spanX;
            const ext = hi === lo ? 1 : 0.55 + 0.45 * (count - lo) / (hi - lo);
            const idxs = [];
            for (let r = 0; r < count; r++) {
                const y = count === 1 ? 0 : (r / (count - 1) - 0.5) * spanY * ext;
                idxs.push(pts.length);
                pts.push({ x, y, z: 0 });
            }
            layerIdx.push(idxs);
        }
        // Each node fans to the FANOUT nodes nearest its own height in the next
        // layer, not to all of them. All-to-all is 288 wires across a 270px
        // band, which overlap into a mat: stage 3 measured 18.6% of the
        // viewport lit at mean alpha 26.8, against 4.2-12.5% and 5.3-7.9 for
        // every other stage — 3.4x the ink of the next heaviest. It also
        // destroys the thing it is meant to show, because no layer is legible
        // inside the crossing. A banded fan leaves the diagonals visible.
        for (let c = 0; c < cols - 1; c++) {
            const from = layerIdx[c], to = layerIdx[c + 1];
            const k = Math.max(1, Math.min(fanout, to.length));
            const wired = new Set();
            for (let a = 0; a < from.length; a++) {
                const centre = from.length === 1
                    ? (to.length - 1) / 2
                    : (a / (from.length - 1)) * (to.length - 1);
                const start = Math.max(0, Math.min(to.length - k, Math.round(centre - (k - 1) / 2)));
                for (let t = start; t < start + k; t++) {
                    edges.push([from[a], to[t]]);
                    wired.add(t);
                }
            }
            // A node with no incoming edge sits on the diagram unwired, which
            // reads as a mistake rather than as sparsity.
            for (let t = 0; t < to.length; t++) {
                if (wired.has(t)) continue;
                const src = Math.round((t / Math.max(1, to.length - 1)) * (from.length - 1));
                edges.push([from[src], to[t]]);
            }
        }
        return { pts, edges };
    }

    // Scroll positions (in phase units) at which the mesh visibly snaps apart.
    // These sit just past PHASE_HOLD, so the tear fires exactly when the stage
    // stops holding and starts morphing into the next one.
    const RUPTURE_POINTS = [0.58, 1.58, 2.58, 3.58, 4.58, 5.58, 6.58, 7.58];

    let canvas, ctx, W, H, dpr;
    let neurons = [], connections = [], signals = [], numberBubbles = [];
    let tick = 0, lastTime = 0, paused = false;
    // The mesh ANIMATES on the landing route only. Everywhere else it is a
    // static texture behind body text.
    //
    // It used to drift at ~55fps on every reading page, and `reset()` parks it
    // at phase 0 — the full undivided mesh, the most expensive state there is.
    // Measured on /blog at 4x CPU: median 36.1ms with it against 22.8ms
    // without, and 61 of 76 frames over 32ms against 1. A reader scrolling an
    // article was paying for an animation they had no reason to look at.
    //
    // Defaults to FALSE, not true. Starting active and letting the landing
    // route's Cleanup switch it off would leave the loop running forever for
    // anyone who opened a post link directly, which is most inbound traffic.
    // init paints one frame either way, so the canvas still has its texture.
    let active = false;
    // Off the landing page: a short run, for as long as the pointer stirs it.
    let visiting = false, visitUntil = 0, pace = 0;
    // ── Phase state ──
    // `phase` is the scroll-driven target (0..PHASE_STOPS.length-1). Presence
    // and lane offsets ease toward the interpolated stop every frame, so the
    // mesh never teleports even if the visitor scroll-jumps.
    let phase = 0, lastPhase = 0;
    let bioPresence = 1, aiPresence = 1;
    let rupture = 0;
    let severed = [];
    // Formation state: which figure the visible neurons are gathering into,
    // how strongly, and the sampled target points per shape (keyed by name,
    // cleared on resize).
    let shapeCache = {};
    let formAmount = 0, formShapeName = null, formEdges = null, formMemberCount = 0;
    // Signal weather, asked for by the held shape and faded in with it. 1 is
    // the ambient behaviour every other stage runs at.
    let formDirected = false, sigSpeedMul = 1, sigSpawnMul = 1, sigMaxMul = 1;
    // Per-shape wire weight. A figure whose wiring is sparse wants the full
    // WIRE_ALPHA_FORM; one that covers the screen in lines does not, and the
    // per-point `g` cannot express that because wire alpha is already at its
    // 0.95 clamp — scaling underneath the clamp moved the band's mean ink by
    // 4% where cutting the base moved it by a third.
    let formWireAlpha = 1, formWireWidth = 1;
    // Whether the held figure wants its short wires tapered — see WIRE_FINE_LEN
    // and the gate in updatePhase.
    let formWireFine = false;
    // A figure with bare junctions (GRAPH_FIGURES.junctions): its shape entry
    // while held, and the neuron on each cell slot.
    let formJunctionShape = null, formSlotNeuron = null;
    let turn = 0, phaseDir = 1;   // see updateTurn
    let junctionPos = null;   // per-frame scratch: every vertex's screen x, y (placeJunctions)
    const small = { ai: null, bio: null };   // see Small cells
    let smallWaiting = null;  // a figure whose small cells get their places next frame
    let junctionsPlaced = false;
    const routeScratch = { x: 0, y: 0 };
    // What the page has asked to fire: an ellipse on the held figure, and the
    // neurons inside it. See the Stimulus section.
    let focusArea = null, focusCells = null, focusClock = 0;
    const WIRE_FINE_LEN2 = CFG.WIRE_FINE_LEN * CFG.WIRE_FINE_LEN;
    // Lane offset the current figure is assembling in. The drawn shell and
    // the neurons inside it both read this, so they can never separate.
    let formLaneX = 0;
    // Global fallback. Every neuron also carries n.formShrink, which is this
    // value except for a cell formed into a figure that sizes per node — see
    // GRAPH_FIGURES.sizeByEdge. Draw sites read the per-neuron one.
    let formShrink = 1;      // radius/neurite multiplier, 1 = free, FORM_SCALE = formed
    // Reused per-frame buffers — avoid per-frame array allocations (a major
    // GC pressure source that shows up as jitter).
    let projSx = null, projSy = null, projS = null;
    let zSortedIdx = null;   // Int32Array of neuron indices sorted by z asc
    let bubbleFontCache = null;
    // Reused point pool for soma outlines — grown once, mutated per draw.
    const somaScratch = [];
    // Adaptive perf state — if frames take too long, we shed work.
    // Pinned at 1, permanently. Every branch guarded by `perfLevel === 1` sheds
    // something that IS the figure — cell halos, the soma and nucleus
    // gradients, dendrite sub-branches, axon terminals, signal trails. Those
    // are not "extras" around the brain, the network, the face and the arm;
    // they are what those four are drawn out of.
    //
    // It was also measured worthless: forcing 0.5 for a whole scroll at 4x CPU
    // moved the median from 131.9ms to 133.7ms. It cost the look and bought
    // nothing, which is the worst possible trade.
    const perfLevel = 1;
    let slowFrames = 0, fastFrames = 0;
    // FIDELITY IS NOT NEGOTIABLE — see the note at the top of CFG.
    // Nothing may step the backing store down, on any device.
    const scaleMayDrop = false;

    // Frames to let pass before the adaptive loop is allowed to judge anything.
    // ~1.5s at 60fps, re-armed every time the mesh becomes active.
    let warmupFrames = 90;
    // Index into CFG.DPR_STEPS. Never rises above what the display can show.
    //
    // Always the top step. There WAS a device guess here — cores, deviceMemory
    // and a phone query picking a lower starting rung — and it is gone for the
    // same reason the stepping is: a phone that guesses itself down starts the
    // page with a soft figure and never recovers, which is exactly the outcome
    // this file is no longer allowed to produce.
    let dprStep = 0;
    const isMobile = !!ENV.isMobile;
    const reducedMotion = !!ENV.reducedMotion;
    const neuronCount = reducedMotion
        ? Math.floor((isMobile ? CFG.NEURON_COUNT_MOBILE : CFG.NEURON_COUNT) * 0.5)
        : (isMobile ? CFG.NEURON_COUNT_MOBILE : CFG.NEURON_COUNT);

    // ── 3D → 2D Projection ──
    function project(x, y, z) {
        const s = CFG.PERSPECTIVE / (CFG.PERSPECTIVE + z);
        return { sx: x * s + W / 2, sy: y * s + H / 2, s };
    }

    // A colour in whichever form the painter takes: packed for the graphics
    // card, a CSS string for a 2D canvas.
    let glPaint = null;
    function rgba(c, a) {
        return glPaint ? glPaint.color(c, a) : `rgba(${c[0]},${c[1]},${c[2]},${a})`;
    }

    // Glowing tissue has a dark page to bloom against; on white it washes
    // out, so the light theme needs the points carrying more of it.
    // The theme itself is watched by the bootstrap, which owns the DOM.
    let tissueBoost = 1;
    let darkTheme = !!ENV.dark;
    function refreshInk() {
        tissueBoost = darkTheme ? 1 : 1.45;
    }

    function rand(min, max) { return min + Math.random() * (max - min); }

    // ── Straight edges only ──
    //
    // Nothing in the mesh is curved: wires, neurites and cell bodies are all
    // drawn with lineTo, so a cell is cut from the same straight lines as the
    // figure it sits on. Circles are left for what is round: a nucleus, a
    // bouton, a signal. Straight wires also match the signals, which have
    // always travelled in a straight line between two cells.

    // Trace a closed polygon through `pts` ([{x,y}, …]).
    function traceClosed(pts, len) {
        if (len < 3) return;
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < len; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.closePath();
    }

    // Trace a neurite (dendrite / axon) as a spike: `halfW` either side of the
    // base, a point at the tip. Filled, that is a continuous taper, which a
    // constant-width stroke cannot express.
    function traceNeurite(bx, by, tipX, tipY, perpX, perpY, halfW) {
        const ox = perpX * halfW, oy = perpY * halfW;
        ctx.moveTo(bx + ox, by + oy);
        ctx.lineTo(tipX, tipY);
        ctx.lineTo(bx - ox, by - oy);
        ctx.closePath();
    }

    // ── Neuron Creation ──
    //
    // Bio neuron: soma (cell body) + nucleus + nucleolus + branching dendrite
    //             tree + a single longer axon ending in a terminal bulb.
    // AI neuron:  hexagon ('node') or hex-with-inner-hex ('layer'), crisp edges.
    function createNeuron(isAI) {
        const kind = isAI ? 'ai' : 'bio';
        let subtype, radius, color;

        if (isAI) {
            subtype = Math.random() < 0.33 ? 'layer' : 'node';
            radius = subtype === 'layer' ? rand(5, 7) : rand(3, 4.5);
            color = CFG.COLOR_AI;
        } else {
            // 'pyramidal' (large) vs 'interneuron' (small) — both look cell-like.
            subtype = Math.random() < 0.5 ? 'pyramidal' : 'interneuron';
            radius = subtype === 'pyramidal' ? rand(6, 9) : rand(3.5, 5);
            color = CFG.COLOR_BIO;
        }

        const halfD = CFG.DEPTH_RANGE / 2;
        const bvx = rand(-CFG.DRIFT_SPEED, CFG.DRIFT_SPEED);
        const bvy = rand(-CFG.DRIFT_SPEED, CFG.DRIFT_SPEED);
        const bvz = rand(-CFG.DRIFT_SPEED * 0.3, CFG.DRIFT_SPEED * 0.3);
        const n = {
            x: rand(-W / 2, W / 2),
            y: rand(-H / 2, H / 2),
            z: rand(-halfD, halfD),
            vx: bvx, vy: bvy, vz: bvz,
            // Baseline drift, restored after a rupture impulse decays.
            bvx, bvy, bvz,
            radius, kind, subtype, color,
            // Phase-driven display state. `presence` fades the neuron in/out,
            // `laneX` slides it sideways without disturbing drift/wrap logic
            // (which still operates on the untouched x).
            presence: 1,
            laneX: 0,
            // Display position (drift + lane + formation), refreshed each
            // frame in updatePhase. Seeded here so the first connection build
            // has real coordinates to work with.
            wx: 0, wy: 0, wz: 0,
            formIdx: -1,      // slot in the active formation, -1 = not taking part
            formGlow: 1,      // per-path brightness within a formation
            pulsePhase: rand(0, Math.PI * 2),
            rotation: rand(0, Math.PI * 2),    // for AI hex orientation
            soma: null,
            dendrites: null,
            axon: null,
            nucleus: null,
        };

        if (isAI) {
            // Random orientation for hex variety. The halo is the widest part.
            n.reach = radius * 2.2;
            return n;
        }

        // ── Build bio anatomy ──

        // Fixed first: the soma is shaped around this axis and the dendrites
        // are distributed away from it.
        const axonAngle = rand(0, Math.PI * 2);

        // Nucleus inside soma, slightly off-center.
        n.nucleus = {
            offX: rand(-0.15, 0.15) * radius,
            offY: rand(-0.15, 0.15) * radius,
            r: radius * 0.45,
            nucleolusR: radius * 0.13,
        };

        // Branching dendrite tree.
        const dendCount = subtype === 'pyramidal'
            ? Math.floor(rand(5, 8))
            : Math.floor(rand(3, 5));

        // Dendrites are biased away from the axon (so they don't overlap).
        n.dendrites = [];
        for (let i = 0; i < dendCount; i++) {
            // Distribute dendrites in the half-plane opposite the axon.
            const baseAngle = axonAngle + Math.PI + rand(-Math.PI * 0.65, Math.PI * 0.65);
            const length = rand(2.0, 3.4) * radius;
            const dend = {
                angle: baseAngle,
                length,
                width: rand(0.5, 0.9),
                branches: [],
            };
            // Each dendrite has 0–2 sub-branches starting at ~60–80% of length.
            const subCount = Math.random() < 0.7 ? Math.floor(rand(1, 3)) : 0;
            for (let j = 0; j < subCount; j++) {
                dend.branches.push({
                    fromT: rand(0.55, 0.85),
                    angleOff: rand(-Math.PI * 0.45, Math.PI * 0.45),
                    length: length * rand(0.35, 0.6),
                });
            }
            n.dendrites.push(dend);
        }

        // Axon: 1 long line opposite the dendrite cluster, ending in a terminal bulb.
        n.axon = {
            angle: axonAngle,
            length: rand(4.5, 7) * radius,
            width: rand(0.7, 1.0),
            terminalR: radius * 0.35,
            // Optional: 0–2 small terminal branches (axon arborization)
            terminals: Math.random() < 0.5 ? Math.floor(rand(1, 3)) : 0,
        };

        n.soma = buildSoma(n, radius, subtype, axonAngle);
        // How far anything this cell draws can reach from its centre, at
        // ps = pulse = 1: the axon with its terminal arbor, a dendrite with a
        // sub-branch forking off its far end, or the glow. render() skips a
        // cell whose reach is entirely off-screen — and only then, so the cut
        // is invisible.
        let dend = 0;
        // A neurite never turns, so its direction is worked out once, here.
        const aim = (o, angle) => { o.cos = Math.cos(angle); o.sin = Math.sin(angle); };
        aim(n.axon, n.axon.angle);
        for (const d of n.dendrites) {
            aim(d, d.angle);
            for (const b of d.branches) aim(b, d.angle + b.angleOff);
        }
        for (const d of n.dendrites) dend = Math.max(dend, d.length * 1.5);
        n.reach = Math.max(n.axon.length * 1.25 + n.axon.terminalR, dend, radius * 3.2);
        return n;
    }

    // ── Soma outline ──
    //
    // Built last, because its shape is a consequence of where the neurites
    // leave the cell. A real multipolar soma is not an oval: the membrane
    // flares outward into each dendrite root and falls away *inward* between
    // adjacent roots, so the outline is a scalloped rounded star. Deriving it
    // from the neurite angles is what makes dendrites look grown out of the
    // body rather than pasted onto it.
    //
    // Vertices are placed where they matter instead of at uniform angles: a
    // peak on every neurite, a valley in every gap between neighbours. Wide
    // gaps get extra valley points so the outline doesn't cut across them.
    // Returns offsets in pixels, ready to scale — no trigonometry per frame.
    function buildSoma(n, radius, subtype, axonAngle) {
        const PEAK = subtype === 'pyramidal' ? 1.16 : 1.1;   // bulge at a root
        const VALLEY = subtype === 'pyramidal' ? 0.66 : 0.72; // dip between roots
        const MAX_GAP = 1.15;                                 // rad before subdividing

        // Collect neurite directions, axon included — the axon hillock is a
        // flare too, usually a slightly narrower one.
        const roots = [{ angle: axonAngle, weight: 0.9 }];
        for (const d of n.dendrites) roots.push({ angle: d.angle, weight: 1 });

        // Normalise to [0, 2π) and order around the cell.
        for (const r of roots) {
            r.angle = ((r.angle % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
        }
        roots.sort((a, b) => a.angle - b.angle);

        const verts = [];
        const push = (angle, rr) => {
            verts.push({ dx: Math.cos(angle) * rr, dy: Math.sin(angle) * rr });
        };

        for (let i = 0; i < roots.length; i++) {
            const cur = roots[i];
            const next = roots[(i + 1) % roots.length];

            // Peak at this root. Two dendrites leaving close together share one
            // broad flare rather than each getting a spike, so the bulge is
            // damped when a neighbour is very near.
            let gapPrev = cur.angle - roots[(i - 1 + roots.length) % roots.length].angle;
            if (gapPrev < 0) gapPrev += Math.PI * 2;
            const crowd = Math.min(1, gapPrev / 0.5);
            push(cur.angle, radius * (1 + (PEAK - 1) * cur.weight * crowd) * rand(0.94, 1.06));

            // Valley(s) spanning the gap to the next root.
            let gap = next.angle - cur.angle;
            if (gap <= 0) gap += Math.PI * 2;
            const steps = Math.max(1, Math.ceil(gap / MAX_GAP));
            for (let s = 1; s <= steps; s++) {
                const t = s / (steps + 1);
                // Dip hardest mid-gap; a wide gap stays fuller so the cell
                // doesn't collapse into a thin sliver on its axon side.
                const depth = Math.sin(t * Math.PI);
                const fullness = Math.min(1, 1.6 / gap);
                const rr = radius * (1 - (1 - VALLEY) * depth * fullness) * rand(0.95, 1.05);
                push(cur.angle + gap * t, rr);
            }
        }
        return verts;
    }

    // ── Init ──
    function init() {
        canvas = ENV.canvas;
        if (!canvas) return;
        glPaint = ENV.no3d ? null : createGLPainter(canvas);
        ctx = glPaint || canvas.getContext('2d');
        // An idle canvas has no next frame to come back on.
        if (glPaint) glPaint.onrestore = () => { if (!active) render(performance.now()); };
        dpr = renderScale();

        resize(ENV.width, ENV.height, ENV.deviceRatio);

        // Spawn neurons. The ai/bio split is EXACT, not a coin flip per cell.
        //
        // `Math.random() < AI_RATIO` gives Binomial(200, 0.45): a mean of 90
        // with a standard deviation near 7, so the ai half was anywhere from
        // about 76 to 104 between reloads. Every figure budget in this file is
        // reasoned against a fixed 90/110 — and the arm's fine level was then
        // exactly 90 nodes, so it fell back to its 29-node COARSE level on more
        // than half of all loads. That does not look like a sparser arm; it looks
        // like a different, broken one, and it is invisible in code review
        // because the same build renders correctly on the next reload.
        //
        // Shuffled after, so the kinds are still interleaved in draw order.
        const aiTotal = Math.round(neuronCount * CFG.AI_RATIO);
        const kinds = [];
        for (let i = 0; i < neuronCount; i++) kinds.push(i < aiTotal);
        for (let i = kinds.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            const t = kinds[i]; kinds[i] = kinds[j]; kinds[j] = t;
        }
        for (let i = 0; i < neuronCount; i++) {
            const n = createNeuron(kinds[i]);
            n.wx = n.x; n.wy = n.y; n.wz = n.z;
            neurons.push(n);
        }

        small.ai = makeSmall('ai');
        small.bio = makeSmall('bio');

        // Pre-allocate reusable per-frame buffers.
        projSx = new Float32Array(neuronCount);
        projSy = new Float32Array(neuronCount);
        projS  = new Float32Array(neuronCount);
        zSortedIdx = new Int32Array(neuronCount);
        for (let i = 0; i < neuronCount; i++) zSortedIdx[i] = i;

        // The font string is resolved once, by the bootstrap — reading a
        // custom property is a style lookup, and a worker cannot do it at all.
        const monoFamily = ENV.monoFamily || 'monospace';
        bubbleFontCache = `500 11px ${monoFamily}, 'JetBrains Mono', monospace`;

        refreshInk();

        lastTime = performance.now();
        // One frame unconditionally, so a reading route gets the mesh as a
        // still texture. The loop itself only runs once a route asks for it.
        buildConnections();
        render(lastTime);
        schedule();
    }

    // The backing-store scale: the display's own ratio, capped, and stepped
    // down again by the adaptive loop. Never ABOVE the device ratio — painting
    // more pixels than the screen can show is pure waste.
    function renderScale() {
        const device = deviceRatio || 1;
        return Math.min(device, CFG.DPR_STEPS[dprStep]);
    }

    // Re-scale the backing store WITHOUT touching W/H. Shapes are sampled in
    // CSS pixels, so the figures do not move and shapeCache stays valid — this
    // is the whole reason the scale can be changed mid-scroll without the mesh
    // reshuffling under the reader.
    function applyRenderScale() {
        const next = renderScale();
        if (next === dpr || !canvas) return;
        dpr = next;
        canvas.width = Math.round(W * dpr);
        canvas.height = Math.round(H * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    // ── Wiring reach, scaled to the screen ──
    //
    // Every viewport scatters the same 200 cells, and proximity wiring joined
    // any two within a fixed 220px. On a 390x844 phone that is a quarter of a
    // desktop's area holding the same cells, so each had ~4x the neighbours in
    // reach: the drifting mesh — exactly the state BETWEEN figures — measured
    // 2,000-4,000 wires on a phone against ~900 at 1440x900, and its frames
    // were the slowest on the page by far. That was the jitter during every
    // transition on a phone.
    //
    // The reach now scales with the cube root of the area (neighbours in a
    // depth slab of fixed thickness go as reach^3 / area), so a smaller screen
    // gets the same wire density as the reference, drawn proportionally finer.
    // Capped at 1: a screen larger than the reference keeps 220. The figures
    // supply their own edge lists and are untouched; this is the drifting
    // stages' wiring, which the fidelity note names as fair game.
    let connDist = CFG.CONNECTION_DIST;
    function wiringReach() {
        const k = Math.cbrt((W * H) / CFG.CONNECTION_REF_AREA);
        connDist = CFG.CONNECTION_DIST * Math.min(1, k);
    }

    // Viewport size and device ratio come from the bootstrap: a worker has no
    // window to read them from. It also sets the element's CSS size, because
    // the canvas this engine holds may be an OffscreenCanvas with no style.
    let deviceRatio = ENV.deviceRatio || 1;
    function resize(w, h, ratio) {
        W = w;
        H = h;
        if (ratio) deviceRatio = ratio;
        wiringReach();
        dpr = renderScale();
        // Shapes are sampled in viewport units, so they must be rebuilt and
        // re-assigned when the viewport changes.
        shapeCache = {};
        if (formShapeName) assignFormationTargets(formShapeName);
        canvas.width = W * dpr;
        canvas.height = H * dpr;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        warmShapes(250);
    }

    // ── Phase system ──

    // Below the CSS stacking breakpoint figures head their stage rather than
    // riding a lane beside it — see STACK_* in CFG.
    function stacked() { return W < CFG.STACK_BELOW; }

    function smoothstep(t) { return t * t * (3 - 2 * t); }

    // Resolve the interpolated stop for the current phase value.
    function phaseTargets() {
        const maxI = PHASE_STOPS.length - 1;
        const p = Math.max(0, Math.min(maxI, phase));
        const i = Math.min(maxI - 1, Math.floor(p));
        // Hold this stage's state for the first PHASE_HOLD of its scroll range,
        // then morph to the next stop over the remainder.
        const raw = Math.max(0, Math.min(1, p - i));
        const hold = CFG.PHASE_HOLD;
        const f = smoothstep(Math.max(0, Math.min(1, (raw - hold) / (1 - hold))));
        const a = PHASE_STOPS[i], b = PHASE_STOPS[i + 1] || PHASE_STOPS[maxI];
        const lane = stacked() ? 0 : W * CFG.LANE_FRACTION, exit = W * CFG.EXIT_FRACTION;
        // bioX/aiX are authored as multiples of the lane width; values beyond
        // ±1 push the departing kind off toward the exit distance instead.
        const toPx = (v) => (Math.abs(v) <= 1 ? v * lane : Math.sign(v) * exit);
        // Formation does not morph one figure directly into the next — it
        // falls to zero mid-transition so the mesh scatters and re-gathers.
        // That gives the rupture something to tear apart and keeps two
        // unrelated silhouettes from sliding through each other.
        const formShape = f < 0.5 ? a.shape : b.shape;
        const formAmt = f < 0.5
            ? (a.shape ? 1 - f * 2 : 0)
            : (b.shape ? f * 2 - 1 : 0);

        return {
            bio:  a.bio + (b.bio - a.bio) * f,
            ai:   a.ai  + (b.ai  - a.ai)  * f,
            bioX: toPx(a.bioX) + (toPx(b.bioX) - toPx(a.bioX)) * f,
            aiX:  toPx(a.aiX)  + (toPx(b.aiX)  - toPx(a.aiX))  * f,
            shape: formShape,
            form: Math.max(0, Math.min(1, formAmt)),
        };
    }

    // Resolve (and memoise) a shape's target points at the current viewport
    // size. Sampled once per shape per member-count per resize, never per frame.
    //
    // Head figures place their neurons *inside* the brain, not along an
    // outline, so a slot going unfilled costs nothing — the shell is drawn
    // separately and is never made of neurons.
    // ── Junction figures: signal routes and skinning ──
    //
    // A junction figure has ~5x more vertices than cells, so almost none of
    // its edges join two cells: the arm has 40 such edges against the 168
    // its old frame had, and the face 98. Signals only ever ran cell to cell,
    // so on these figures they all but stopped — and with them the firing
    // that makes a figure read as alive.
    //
    // LINKS route signals along the mesh instead. Every vertex is claimed by
    // its nearest cell, measured along the mesh (Dijkstra from all cells at
    // once, never passing through another cell); wherever an edge joins two
    // cells' territories, those two cells are neighbours, and the route
    // between them is the shortest path through that edge. A signal then
    // runs that route over the drawn lines and fires the cell at the end.
    function junctionLinks(shape, nc, at, len) {
        const N = nc + shape.junctions.length;
        const adj = Array.from({ length: N }, () => []);
        shape.edges.forEach(([a, b]) => {
            const w = len(a, b);
            adj[a].push(b, w); adj[b].push(a, w);
        });
        const dist = new Float64Array(N).fill(Infinity);
        const owner = new Int32Array(N).fill(-1), prev = new Int32Array(N).fill(-1);
        const done = new Uint8Array(N);
        for (let c = 0; c < nc; c++) { dist[c] = 0; owner[c] = c; }
        // O(N^2) Dijkstra: ~540 vertices, once per resize.
        for (;;) {
            let u = -1, best = Infinity;
            for (let v = 0; v < N; v++) if (!done[v] && dist[v] < best) { best = dist[v]; u = v; }
            if (u < 0) break;
            done[u] = 1;
            const nb = adj[u];
            for (let k = 0; k < nb.length; k += 2) {
                const v = nb[k];
                if (v < nc || done[v]) continue;          // cells are sources, never passed through
                const d = dist[u] + nb[k + 1];
                if (d < dist[v]) { dist[v] = d; owner[v] = owner[u]; prev[v] = u; }
            }
        }
        const trace = (v) => { const out = []; for (; v >= 0; v = prev[v]) out.push(v); return out; };
        const best = new Map();
        shape.edges.forEach(([a, b]) => {
            const oa = owner[a], ob = owner[b];
            if (oa < 0 || ob < 0 || oa === ob) return;
            const key = oa < ob ? oa * 4096 + ob : ob * 4096 + oa;
            const cost = dist[a] + dist[b] + len(a, b);
            const cur = best.get(key);
            if (!cur || cost < cur.cost) best.set(key, { cost, a, b });
        });
        // Which wire each step of a route runs on, so a signal knows whether the
        // wire under it is there to be seen (wires.key, wires.knit).
        const wireOf = new Map();
        shape.edges.forEach(([a, b], i) => { wireOf.set(a * N + b, i); wireOf.set(b * N + a, i); });
        const withWires = (path) => {
            path.on = path.slice(1).map((v, k) => wireOf.get(path[k] * N + v));
            return path;
        };
        const linkEdges = [], linkPaths = [], linkPathsRev = [];
        for (const { a, b } of best.values()) {
            const path = trace(a).reverse().concat(trace(b));
            linkEdges.push([path[0], path[path.length - 1]]);
            linkPaths.push(withWires(path));
            linkPathsRev.push(withWires(path.slice().reverse()));
        }
        // The routes ride on the edge list itself, so whatever wires from
        // these edges reads the routes that belong to them.
        linkEdges.paths = linkPaths;
        linkEdges.pathsRev = linkPathsRev;
        return { linkEdges };
    }

    function getShapePoints(name, count) {
        if (!name) return null;
        const key = name + ':' + (count || 0);
        if (shapeCache[key]) return shapeCache[key];

        let entry = null;
        if (GRAPH_FIGURES[name]) {
            const shape = buildGraphShape(name, count || neuronCount);
            if (!shape) return null;
            // The lane offset alone parks the figure at LANE_FRACTION from the
            // centre, which is not the middle of the half it has to fill. This
            // nudge centres it there, which is what lets BRAIN_FIT_W reach 0.46
            // without the figure crossing the centre line or the viewport edge.
            //
            // The SIGN follows the side the figure rides on. It was a bare
            // negative while every figure sat left; the arm is the first on the
            // right, and left there it would have been nudged further right
            // still, off the viewport edge rather than into the middle of its
            // own half.
            const side = figureKind(name) === 'ai' ? 1 : -1;
            const dx = stacked() ? 0 : side * (0.25 - CFG.LANE_FRACTION) * W;
            const dy = ((stacked() ? CFG.STACK_CENTER_Y : CFG.HEAD_CENTER_Y) - 0.5) * H;
            const def = GRAPH_FIGURES[name];
            entry = { pts: shape.pts.map(q => ({ ...q, x: q.x + dx, y: q.y + dy,
                                                g: CFG.FORM_GLOW })),
                      edges: shape.edges,
                      scale: shape.scale * (stacked() ? CFG.STACK_CELL : 1),
                      // sizeByEdge reaches the draw loop through here: it gates
                      // both the per-node neurite allowance and the short-wire
                      // taper, and the head is the only figure that wants either.
                      sizeByEdge: shape.sizeByEdge,
                      // Which half the figure is made of: a junction figure's
                      // wires take its colour and its presence.
                      kind: figureKind(name),
                      wireAlpha: def.wireAlpha, wireWidth: def.wireWidth,
                      sigSpawn: def.sigSpawn, sigMax: def.sigMax };
            if (shape.junctions) {
                // Junction positions, placed exactly as the cells are.
                const nc = shape.pts.length;
                entry.junctions = shape.junctions.map(q => ({ ...q, x: q.x + dx, y: q.y + dy }));
                const all = entry.pts.concat(entry.junctions), N = all.length;
                // The solid, flat: every vertex about the axes it turns on (the
                // middle of the figure), and the way it faces. See spinShape.
                // A figure drawn from a little above (PITCH in its generator) is
                // stood up straight first and tipped again as it is drawn, or it
                // spins about the screen's upright and leans like a falling tower.
                const col = (f) => Float32Array.from(all, f);
                const pitch = def.pitch || 0, pc = Math.cos(pitch), ps = Math.sin(pitch);
                entry.solid = {
                    n: N, ax: dx, ay: dy,
                    x: col(q => q.x - dx), y: col(q => (q.y - dy) * pc + q.d * ps),
                    d: col(q => q.d * pc - (q.y - dy) * ps),
                    nx: col(q => q.nx), ny: col(q => q.ny * pc + q.nd * ps), nd: col(q => q.nd * pc - q.ny * ps),
                    pitch,
                    R: Math.max(1, ...all.map(q => Math.hypot(q.x - dx, q.d))),
                    lo: def.digitLo || 1, opaque: !!def.opaque,
                    // Where it is as turned this frame: position, scale and depth
                    // digit, 0 for a vertex facing away.
                    tx: new Float32Array(N), ty: new Float32Array(N),
                    ts: new Float32Array(N), near: new Float32Array(N),
                };
                // The mean of the normals: nothing for a closed body, and the way
                // it looks for a mask, whose inside shows when it is turned round.
                const mean = ['nx', 'ny', 'nd'].map(k => entry.solid[k].reduce((m, v) => m + v, 0) / N);
                const lean = Math.hypot(...mean);
                entry.solid.mean = lean > 0.3 ? mean.map(v => v / lean) : null;
                // What it needs to move: where every vertex is at rest, and the
                // rest of the figure's own frame stood up as the solid is.
                if (shape.moves || shape.parts) {
                    const T = entry.solid;
                    T.still = {};
                    for (const c of ['x', 'y', 'd', 'nx', 'ny', 'nd']) T.still[c] = T[c].slice();
                    const up = (q) => ({ x: q.x, y: q.y * pc + q.d * ps, d: q.d * pc - q.y * ps });
                    T.posed = 0;
                    if (shape.parts) { T.parts = shape.parts; T.frame = shape.frame.map(up); }
                    else T.moves = shape.moves.map(m => {
                        for (let i = 0; i < m.n; i++) {
                            const q = up({ x: m.x[i], y: m.y[i], d: m.d[i] });
                            m.y[i] = q.y; m.d[i] = q.d;
                        }
                        return m;
                    });
                }
                const at = (v) => all[v];
                // Each edge's length in space: how far past it the two cells are
                // is how much of the wire is there yet (drawJunctionWires).
                const len = (a, b) => Math.hypot(all[b].x - all[a].x, all[b].y - all[a].y, all[b].d - all[a].d);
                const E = shape.edges.length;
                entry.wires = { n: E, a: new Uint16Array(E), b: new Uint16Array(E), d: new Uint8Array(E),
                    len: new Float32Array(E), key: new Uint8Array(E), order: new Uint16Array(E),
                    knit: new Uint8Array(E) };
                // The nearest and the shortest of each vertex's wires: as drawn
                // square on (flat), and in space.
                const near = entry.solid.rest = new Uint8Array(N);
                const short = new Float32Array(N).fill(Infinity), short3 = short.slice();
                shape.edges.forEach(([a, b], i) => {
                    const w = entry.wires, l3 = len(a, b), d = shape.depth ? shape.depth[i] : 9;
                    const l = Math.hypot(all[b].x - all[a].x, all[b].y - all[a].y);
                    w.a[i] = a; w.b[i] = b; w.d[i] = d; w.len[i] = l3;
                    for (const v of [a, b]) {
                        if (d > near[v]) near[v] = d;
                        if (d && l < short[v]) short[v] = l;
                        if (l3 < short3[v]) short3[v] = l3;
                    }
                });
                entry.cellCount = nc;
                Object.assign(entry, junctionLinks(shape, nc, at, len));
                // A wire's width is authored for the figure at JUNCTION_REF_H.
                // Drawn smaller (a phone draws the face at a third of that) the
                // same stroke fills the eye rings and lips in solid, so it
                // thins with the figure — slower than the figure shrinks, or
                // the mesh goes faint before it goes legible.
                entry.wireScale = Math.pow(Math.max(0.3,
                    Math.min(1, shape.drawnH / CFG.JUNCTION_REF_H)), 0.7);
                // The cells shrink with it, for the same reason.
                entry.scale *= entry.wireScale;
                // The most room the small cell on every other vertex has, square on
                // and turned; its depth takes the rest off (placeSmall).
                const top = CFG.SMALL_R * entry.wireScale;
                entry.room3 = short3.slice(nc).map(l => Math.min(top, l * CFG.SMALL_FIT));
                entry.room = short.slice(nc).map((l, k) => (
                    l < Infinity ? Math.min(top, l * CFG.SMALL_FIT) : entry.room3[k]));
            }
        } else if (name === 'network') {
            // A band across the whole viewport, with the copy below it — not a
            // figure in a lane. Edges are authored layer c -> layer c+1 and
            // buildConnections preserves that order into conn.i/j, which is
            // what `directed` then spends: signals run with the network
            // instead of a coin flip per signal.
            const net = buildNetworkShape(
                networkLevel(Math.round((count || neuronCount) * 0.9)),
                W * CFG.NET_FIT_W,
                Math.min(H * (stacked() ? CFG.STACK_FIT_H : CFG.NET_FIT_H), 300), CFG.NET_FANOUT);
            const dy = ((stacked() ? CFG.STACK_CENTER_Y : CFG.NET_CENTER_Y) - 0.5) * H;
            entry = {
                // Less emphasis than the graph figures, not more: the band's
                // wires supply their own weight by sheer count, and at
                // FORM_GLOW it turned into a solid block of colour.
                pts: net.pts.map(q => ({ ...q, y: q.y + dy, g: 0.95 })),
                edges: net.edges,
                scale: CFG.NET_FORM_SCALE * (stacked() ? CFG.STACK_CELL : 1),
                // The band covers the whole viewport in lines where the graph
                // figures occupy a corner of it, so it is drawn lighter and
                // thinner. Same wires, a third of the ink.
                wireAlpha: 0.55, wireWidth: 0.8,
                directed: true,
                // Tuned for this stage alone. Raising SIGNAL_SPEED and
                // SIGNAL_SPAWN_RATE globally would change stage 0's character
                // and its cost; a formation can ask for its own weather.
                sigSpeed: 2.6, sigSpawn: 9, sigMax: 1.7,
            };
        }
        if (entry) {
            // The figure's own box, which stimulus regions are given in.
            let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
            for (const q of entry.junctions ? entry.pts.concat(entry.junctions) : entry.pts) {
                if (q.x < x0) x0 = q.x; if (q.x > x1) x1 = q.x;
                if (q.y < y0) y0 = q.y; if (q.y > y1) y1 = q.y;
            }
            entry.box = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
            // The order its points are handed out in, worked out here, ahead of
            // time, and not on the frame a figure starts to form.
            const turnOf = entry.pts.map(q => Math.atan2(q.y, q.x));
            entry.order = entry.pts.map((_, i) => i).sort((i, j) => turnOf[i] - turnOf[j]);
            if (entry.junctions) {
                const J = entry.junctions;
                entry.junctionOrder = gridOrder(J.length, i => J[i].x, i => J[i].y, J.length);
            }
        }
        shapeCache[key] = entry;
        return entry;
    }

    // The mesh "breaks": cut every cross-kind wire into recoiling stubs, kick
    // every neuron outward toward the lane it is heading for, and drop signals
    // that were mid-flight along wires which no longer exist.
    function triggerRupture(targets) {
        if (reducedMotion) return;
        rupture = 1;

        severed.length = 0;
        for (let c = 0; c < connections.length && severed.length < CFG.MAX_SEVERED; c++) {
            const conn = connections[c];
            if (conn.type !== 'bridge') continue;
            severed.push({ i: conn.i, j: conn.j, life: CFG.SEVER_FRAMES });
        }

        // Scaled with the wiring reach, so the tear covers the same share of
        // the screen everywhere: ~70px of travel is 5% of a desktop and 18% of
        // a phone, where it read as the whole mesh being shaken.
        const kick = CFG.RUPTURE_IMPULSE * (connDist / CFG.CONNECTION_DIST);
        // A stacked layout has no lanes, so every target is 0 and the direction
        // fell to a coin flip per cell — a scatter, not a tear. There the two
        // kinds part from each other instead.
        const stack = stacked();
        for (const n of neurons) {
            const lane = n.kind === 'ai' ? targets.aiX : targets.bioX;
            const dir = Math.sign(lane || 0)
                || (stack ? (n.kind === 'ai' ? 1 : -1) : (Math.random() < 0.5 ? -1 : 1));
            n.vx += dir * kick * rand(0.5, 1.4);
            n.vy += rand(-kick, kick) * 0.7;
            n.vz += rand(-kick, kick) * 0.5;
        }
        for (const S of [small.ai, small.bio]) {
            const lane = S.kind === 'ai' ? targets.aiX : targets.bioX;
            const dir = Math.sign(lane || 0) || (S.kind === 'ai' ? 1 : -1);
            for (let i = 0; i < S.n; i++) {
                S.vx[i] += dir * kick * rand(0.3, 1);
                S.vy[i] += rand(-kick, kick) * 0.6;
            }
        }

        signals.length = 0;
        buildConnections();
    }

    // Called by the landing page with a continuous scroll-derived value.
    function setPhase(p) {
        if (typeof p !== 'number' || !isFinite(p)) return;
        const maxI = PHASE_STOPS.length - 1;
        phase = Math.max(0, Math.min(maxI, p));

        // Fire a rupture whenever the scroll crosses a break point, in either
        // direction, so scrolling back up breaks the mesh again.
        const targets = phaseTargets();
        for (const t of RUPTURE_POINTS) {
            const crossedDown = lastPhase < t && phase >= t;
            const crossedUp   = lastPhase > t && phase <= t;
            if (crossedDown || crossedUp) { triggerRupture(targets); break; }
        }
        if (phase !== lastPhase) phaseDir = phase > lastPhase ? 1 : -1;
        lastPhase = phase;
    }

    // The turn of a 3D figure about its upright axis: +TURN before its stage, 0
    // while the stage is at rest, -TURN after it. It follows the scroll; the
    // spin below is added to it.
    function turnTarget() {
        const i = PHASE_STOPS.findIndex(st => st.shape === formShapeName);
        const d = phase - i, hold = CFG.PHASE_HOLD;
        const ramp = (v) => smoothstep(Math.max(0, Math.min(1, v)));
        if (d < CFG.TURN_REST) return CFG.TURN * ramp((CFG.TURN_REST - d) / (CFG.TURN_REST + 0.45));
        return -CFG.TURN * ramp((d - hold) / (1 - hold));
    }

    // Spin and tilt: what the clock and the reader's hand add to that. The spin
    // starts once the stage is at rest, the way the arrival was already turning,
    // so the two read as one movement. A drag moves the figure with the pointer;
    // let go, it keeps the speed it was given and eases back to its own, still
    // going that way, while the tilt rights itself. A tap holds it still, and
    // another lets it go. Reduced motion never spins, and can still be dragged.
    let spin = 0, spinV = 0, spinDir = 1, tilt = 0, spinning = false, spinHeld = false;
    let grabbed = false;
    let yaw = 0;
    function updateTurn(dt, shape, fresh) {
        if (!shape || fresh) {
            spin = tilt = spinV = 0;
            spinning = spinHeld = false;
            spinDir = -phaseDir;
        }
        if (!shape || reducedMotion) turn = 0;
        // Picked up at the full angle on the side it is arriving from, so a jump
        // straight to a stage turns in as a scroll to it does.
        else if (fresh) turn = CFG.TURN * phaseDir;
        else {
            const to = turnTarget();
            turn += (to - turn) * (1 - Math.pow(1 - CFG.TURN_EASE, dt));
            // The ease never arrives; under a third of a pixel, it has.
            if (Math.abs(to - turn) < 0.0012) turn = to;
            if (Math.abs(turn) < 0.08 && formAmount > 0.9) spinning = true;
        }
        if (fresh) { restArm(shape); restFace(shape); }
        if (!shape) return;
        const T = shape.solid;
        if (T.parts) updateArm(T, dt); else if (T.moves) updateFace(T, dt);
        // In hand it is moved by turnBy, as the pointer moves.
        if (grabbed || reducedMotion) spinV = 0;
        // Talking, it comes round to whoever it is talking to, and stays.
        else if (T.moves && tick < talkUntil && !spinHeld) {
            const off = Math.atan2(Math.sin(lookYaw - spin), Math.cos(lookYaw - spin));
            const to = Math.max(-0.075, Math.min(0.075, off * 0.06));
            spinV += (to - spinV) * (1 - Math.pow(0.8, dt));
            spin += spinV * dt;
            tilt *= Math.pow(1 - CFG.SPIN_EASE, dt);
        }
        else {
            // Half as fast for one that is working, or the job is hard to follow.
            const to = spinning && !spinHeld ? CFG.SPIN_SPEED * spinDir * (T.parts ? 0.5 : 1) : 0;
            spinV += (to - spinV) * (1 - Math.pow(1 - CFG.SPIN_EASE, dt));
            spin += spinV * dt;
            if (!spinHeld) tilt *= Math.pow(1 - CFG.SPIN_EASE, dt);
            if (Math.abs(tilt) < 0.0005) tilt = 0;
        }
        yaw = turn + spin;
        spinShape(shape.solid);
    }

    // Take hold of the held figure, turn it by an angle each way, let go at a
    // speed (radians per frame at 60fps, measured by the page from the pointer's
    // own clock: frames here are too coarse to read a flick from).
    function grab(on, v) {
        if (on && !(formJunctionShape && formAmount > 0.5)) return;
        if (!on && grabbed) {
            spinV = Math.max(-CFG.SPIN_MAX, Math.min(CFG.SPIN_MAX, v || 0));
            if (Math.abs(spinV) > CFG.SPIN_SPEED) { spinDir = Math.sign(spinV); spinHeld = false; }
        }
        grabbed = !!on;
    }
    function turnBy(a, b) {
        if (!grabbed) return;
        spin += a;
        // Harder to tip the further it is tipped, rather than stopping dead.
        const room = 1 - Math.min(1, Math.abs(tilt) / CFG.TILT_MAX);
        tilt += b * (Math.sign(b) === Math.sign(tilt) ? room : 1);
    }

    // Every vertex of the figure as turned: where it is, how large that makes
    // it, and its depth digit. Square on, the digits are the ones the generators
    // worked out, covered edges and all; away from there each vertex goes by the
    // way it faces and how near it is, and `turnedAway` is how far that has taken
    // over. Perspective is about the figure's own centre, so turning never
    // slides it sideways into the copy.
    let turnedAway = 0;
    function spinShape(S) {
        const c = Math.cos(yaw), s = Math.sin(yaw), tip = tilt + S.pitch + (S.moves ? nod : 0);
        const ct = Math.cos(tip), st = Math.sin(tip);
        // An arm at work is not in the pose its digits were worked out for either.
        const off = Math.min(1, (1 - c * Math.cos(tilt)) / 0.07);
        const w = turnedAway = Math.max(off * off * (3 - 2 * off), S.posed || 0);
        const D = CFG.PERSPECTIVE, K = CFG.FIGURE_DEPTH, lo = S.lo, span = 9 - lo, R = S.R;
        // A mask seen from behind shows its inside.
        const m = S.mean, inside = m
            ? Math.max(0, Math.min(1, 0.1 - 1.5 * ((m[2] * c - m[0] * s) * ct + m[1] * st))) * 1.3 : 0;
        for (let v = 0; v < S.n; v++) {
            const x = S.x[v], y = S.y[v], d = S.d[v];
            const xr = x * c + d * s, dr = d * c - x * s;
            const yr = y * ct - dr * st, z = dr * ct + y * st;
            const k = D / (D - K * z);
            S.tx[v] = S.ax + xr * k; S.ty[v] = S.ay + yr * k; S.ts[v] = k;
            let near = S.rest[v];
            if (w > 0) {
                const nz = (S.nd[v] * c - S.nx[v] * s) * ct + S.ny[v] * st;
                let f = Math.max(0, Math.min(1, (nz + 0.1) / 0.3));
                if (f < inside) f = inside;
                const u = Math.max(0, Math.min(1, (z / R + 1) / 2));
                near += (Math.min(9, f * (lo + span * u)) - near) * w;
            }
            S.near[v] = near;
        }
    }

    // ── The arm at work (stage 7) ──
    //
    // It takes the crates off one stack and sets them on another, one at a time,
    // and then takes them back. It is posed the way a real one is: a job is a few
    // places for the hand to be (turned so far round, so far out, so high, the tool
    // at this angle and the fingers this wide), each reached on a curve with no jerk
    // at either end, and the joints are worked out from the hand. Every part is
    // rigid, so nothing on it bends, and its wires, its cells and the signals on
    // them go where the part goes.
    //
    // The reader can stop it where it is, and undo what it did, one crate at a time.
    const RIG = ARM_RIG, RAD = Math.PI / 180;
    const REST_R = RIG.L1 * Math.cos(RIG.rest.upper * RAD) + RIG.L2 * Math.cos(RIG.rest.fore * RAD);
    const REST_Y = RIG.shoulder + RIG.L1 * Math.sin(RIG.rest.upper * RAD) + RIG.L2 * Math.sin(RIG.rest.fore * RAD);
    const partAt = new Float32Array(12 * (7 + RIG.crates));
    let job = null;
    function newJob() {
        return {
            // The hand: degrees round, out, up, tool angle, fingers.
            at: [0, REST_R, REST_Y, RIG.rest.tool, 0], from: [0, 0, 0, 0, 0],
            steps: [], u: 0, wait: 45, rate: 0, stopped: false, undoing: false, undos: 0,
            // Each crate's stack and place in it, the one in hand, and what was done.
            where: Array.from({ length: RIG.crates }, (_, i) => ({ pad: 0, level: i })),
            held: -1, source: 0, done: [],
        };
    }
    function restArm(shape) {
        job = null;
        if (!shape || !shape.solid.parts) return;
        const T = shape.solid;
        T.posed = 0;
        for (const c in T.still) T[c].set(T.still[c]);
        tellWork();
    }
    function tellWork() {
        if (ENV.onWork) ENV.onWork(job && { moved: job.done.length, held: job.held >= 0,
            stopped: job.stopped, undoing: job.undoing });
    }
    const handAt = (level) => RIG.crate * (level + 0.5) + RIG.hold;
    const stackOn = (pad) => job.where.reduce((n, w, i) => n + (w.pad === pad && i !== job.held ? 1 : 0), 0);
    // The steps that take crate c to a stack; from the hand, if it is holding it.
    function carry(c, pad, undo) {
        const w = job.where[c], [a0, r0] = RIG.pads[w.pad], [a1, r1] = RIG.pads[pad];
        const y0 = handAt(w.level), level = stackOn(pad), y1 = handAt(level);
        const over = Math.max(y0, y1) + 5, out = [];
        const go = (a, r, y, g, act) => out.push({ to: [a, r, y, -90, g], act });
        if (job.held !== c) {
            // Called back while its hand is down among the crates: up and out first.
            if (undo && job.at[2] < over) go(job.at[0], job.at[1], over, RIG.open);
            go(a0, r0, y0 + 8, RIG.open);
            go(a0, r0, y0, RIG.open);
            go(a0, r0, y0, RIG.shut, () => { job.held = c; });
            go(a0, r0, over, RIG.shut);
        } else go(job.at[0], job.at[1], Math.max(job.at[2], over), RIG.shut);
        go(a1, r1, over, RIG.shut);
        go(a1, r1, y1, RIG.shut, () => {
            job.held = -1; job.where[c] = { pad, level };
            if (!undo) job.done.push({ c, pad: w.pad });
        });
        go(a1, r1, y1, RIG.open);
        go(a1, r1, y1 + 8, RIG.open);
        begin(out);
    }
    function begin(steps) {
        job.steps = steps; job.u = 0;
        for (let i = 0; i < 5; i++) job.from[i] = job.at[i];
    }
    function nextJob() {
        if (job.undos > 0) {
            job.undos--;
            const last = job.done.pop();
            if (last) { job.undoing = true; job.source = last.pad; carry(last.c, last.pad, true); return; }
        }
        job.undoing = false;
        if (job.stopped) return;
        if (!stackOn(job.source)) job.source = 1 - job.source;
        let top = -1;
        job.where.forEach((w, i) => { if (w.pad === job.source && (top < 0 || w.level > job.where[top].level)) top = i; });
        carry(top, 1 - job.source);
    }
    // 'stop' and 'go', or 'undo': put back what is in hand, or the last one moved.
    // It does not start again by itself after that.
    function work(what) {
        if (!job) return;
        if (what === 'undo') {
            job.stopped = true;
            if (job.held >= 0 && !job.undoing) {
                job.undoing = true; job.source = job.where[job.held].pad;
                carry(job.held, job.source, true);
            } else if (job.done.length > job.undos) {
                job.undos++;
                // On its way to the next one, with nothing in hand: never mind that.
                if (!job.undoing) { job.undoing = true; job.steps = []; nextJob(); }
            }
        } else job.stopped = what === 'stop';
        tellWork();
    }
    // One part: where a point p of it was at rest goes to (r, y) in the arm's own
    // plane, turned `bend` in that plane and the plane turned `round` about the
    // upright. Worked out in the arm's frame and written for the solid's.
    function setPart(T, k, round, bend, r, y, px, py, pz, was) {
        const F = T.frame, o = F[0], cr = Math.cos(round), sr = Math.sin(round), cb = Math.cos(bend), sb = Math.sin(bend);
        const cw = Math.cos(was), sw = Math.sin(was), n = F[1].x * F[1].x + F[1].y * F[1].y + F[1].d * F[1].d;
        // R = round . bend . (unturn), row by row.
        const m00 = cr * cb * cw + sr * sw, m01 = -cr * sb, m02 = cr * cb * sw - sr * cw;
        const m10 = sb * cw, m11 = cb, m12 = sb * sw;
        const m20 = sr * cb * cw - cr * sw, m21 = -sr * sb, m22 = sr * cb * sw + cr * cw;
        const tx = cr * r - (m00 * px + m01 * py + m02 * pz), ty = y - (m10 * px + m11 * py + m12 * pz);
        const tz = sr * r - (m20 * px + m21 * py + m22 * pz);
        // The images of the frame's axes, then the frame changed on the right.
        const X = F[1], Y = F[2], Z = F[3], O = 12 * k;
        for (let i = 0; i < 3; i++) {
            const c = i === 0 ? 'x' : i === 1 ? 'y' : 'd';
            const ax = X[c] * m00 + Y[c] * m10 + Z[c] * m20, ay = X[c] * m01 + Y[c] * m11 + Z[c] * m21;
            const az = X[c] * m02 + Y[c] * m12 + Z[c] * m22;
            const a = (ax * X.x + ay * Y.x + az * Z.x) / n, b = (ax * X.y + ay * Y.y + az * Z.y) / n;
            const d = (ax * X.d + ay * Y.d + az * Z.d) / n;
            partAt[O + 4 * i] = a; partAt[O + 4 * i + 1] = b; partAt[O + 4 * i + 2] = d;
            partAt[O + 4 * i + 3] = X[c] * tx + Y[c] * ty + Z[c] * tz + o[c] - (a * o.x + b * o.y + d * o.d);
        }
    }
    function updateArm(T, dt) {
        if (reducedMotion || formAmount < 0.97) return;
        if (!job) { job = newJob(); nextJob(); tellWork(); }
        const J = job;
        const to = J.stopped && !J.undoing ? 0 : 1;
        J.rate += (to - J.rate) * (1 - Math.pow(0.86, dt));
        if (!to && J.rate < 0.002) J.rate = 0;
        let left = dt * J.rate;
        if (J.wait > 0) { J.wait -= left; return; }
        if (T.posed >= 1 && left === 0) return;
        T.posed = Math.min(1, T.posed + 0.05 * dt);
        if (left > 0 && !J.steps.length) nextJob();
        const step = J.steps[0];
        if (step && left > 0) {
            const a = J.from, b = step.to;
            const far = Math.hypot((b[0] - a[0]) * 0.75, b[1] - a[1], b[2] - a[2], (b[3] - a[3]) * 0.3, (b[4] - a[4]) * 0.3);
            J.u = Math.min(1, J.u + left / (14 + 1.25 * far));
            const u = J.u, e = u * u * u * (10 + u * (6 * u - 15));
            for (let i = 0; i < 5; i++) J.at[i] = a[i] + (b[i] - a[i]) * e;
            if (u >= 1) {
                J.steps.shift(); J.u = 0;
                for (let i = 0; i < 5; i++) a[i] = b[i];
                if (step.act) { step.act(); tellWork(); }
                if (!J.steps.length) { nextJob(); if (!J.steps.length) tellWork(); }
            }
        }
        poseArm(T);
    }
    function poseArm(T) {
        const J = job, round = J.at[0] * RAD, r = J.at[1], y = J.at[2], tool = J.at[3] * RAD, g = J.at[4] * RAD;
        const { L1, L2, shoulder, rest, roots, pads, crate, hold } = RIG;
        // From the hand back: the triangle of shoulder, elbow and wrist.
        const dy = y - shoulder, reach = Math.min(L1 + L2 - 0.01, Math.hypot(r, dy));
        const up = Math.atan2(dy, r) + Math.acos((L1 * L1 + reach * reach - L2 * L2) / (2 * L1 * reach));
        const ex = L1 * Math.cos(up), ey = shoulder + L1 * Math.sin(up), fore = Math.atan2(y - ey, r - ex);
        const u0 = rest.upper * RAD, f0 = rest.fore * RAD, t0 = rest.tool * RAD;
        const bend = tool - t0, cb = Math.cos(bend), sb = Math.sin(bend);
        setPart(T, 0, 0, 0, 0, 0, 0, 0, 0, 0);
        setPart(T, 1, round, 0, 0, 0, 0, 0, 0, 0);
        setPart(T, 2, round, up - u0, 0, shoulder, 0, shoulder, 0, 0);
        setPart(T, 3, round, fore - f0, ex, ey, L1 * Math.cos(u0), shoulder + L1 * Math.sin(u0), 0, 0);
        setPart(T, 4, round, bend, r, y, REST_R, REST_Y, 0, 0);
        for (let s = 0; s < 2; s++) {
            const [qx, qy] = roots[s], hx = qx - REST_R, hy = qy - REST_Y;
            setPart(T, 5 + s, round, bend + (s ? -g : g), r + hx * cb - hy * sb, y + hx * sb + hy * cb, qx, qy, 0, 0);
        }
        const a0 = pads[0][0] * RAD, r0 = pads[0][1];
        for (let c = 0; c < J.where.length; c++) {
            const w = J.where[c], inHand = c === J.held, p = pads[w.pad];
            setPart(T, 7 + c, inHand ? round : p[0] * RAD, 0, inHand ? r : p[1],
                inHand ? y - hold : crate * (w.level + 0.5),
                r0 * Math.cos(a0), crate * (c + 0.5), r0 * Math.sin(a0), a0);
        }
        const Q = T.still, M = partAt;
        for (let v = 0; v < T.n; v++) {
            const o = 12 * T.parts[v], x = Q.x[v], yy = Q.y[v], d = Q.d[v], nx = Q.nx[v], ny = Q.ny[v], nd = Q.nd[v];
            T.x[v] = M[o] * x + M[o + 1] * yy + M[o + 2] * d + M[o + 3];
            T.y[v] = M[o + 4] * x + M[o + 5] * yy + M[o + 6] * d + M[o + 7];
            T.d[v] = M[o + 8] * x + M[o + 9] * yy + M[o + 10] * d + M[o + 11];
            T.nx[v] = M[o] * nx + M[o + 1] * ny + M[o + 2] * nd;
            T.ny[v] = M[o + 4] * nx + M[o + 5] * ny + M[o + 6] * nd;
            T.nd[v] = M[o + 8] * nx + M[o + 9] * ny + M[o + 10] * nd;
        }
    }

    // ── The face, talking (stage 5) ──
    //
    // The page says a word and how long it takes (`say`), as the shapes a mouth
    // makes for it, one letter each (Pure.mouthShapes); this moves the jaw, the lips
    // and the brows through them, each eased, and turns the head to the reader. The
    // eyes blink whether it is talking or not. HEAD_MESH_M holds what each movement
    // does to which vertices, so what does not move costs nothing.
    const MOUTHS = {                       // jaw, wide, round
        a: [0.9, 0.2, 0], e: [0.45, 0.7, 0], i: [0.28, 1, 0], o: [0.65, 0, 0.75], u: [0.3, 0, 1.1],
        m: [-0.27, 0.05, 0.05], f: [-0.12, 0.3, 0], s: [0.06, 0.5, 0], l: [0.26, 0.25, 0], r: [0.2, 0, 0.45],
    };
    const SHUT_MOUTH = [0, 0, 0], face = new Float32Array(5);
    let words = '', wordAt = 0, wordFor = 1, talkUntil = -1, blinkAt = 0, browUp = 0, nod = 0;
    // Drawn, it is nearly in profile. To talk it faces the reader more than that.
    const TO_READER = -0.55;
    let lookYaw = TO_READER;
    function restFace(shape) {
        words = ''; talkUntil = -1; lookYaw = TO_READER; nod = browUp = 0; blinkAt = tick + 150;
        face.fill(0);
        if (shape && shape.solid.moves) bendFace(shape.solid);
    }
    function say(shapes, ms) {
        if (reducedMotion) return;
        words = shapes; wordAt = tick; wordFor = Math.max(1, ms / 16.667);
        talkUntil = tick + wordFor + 110;
        browUp = Math.random() < 0.3 ? 1 : 0;
    }
    function updateFace(T, dt) {
        if (reducedMotion || formAmount < 0.9) return;
        const at = (tick - wordAt) / wordFor;
        const m = (words && at < 1 && MOUTHS[words[Math.floor(at * words.length)]]) || SHUT_MOUTH;
        const e = 1 - Math.pow(0.7, dt), slow = 1 - Math.pow(0.88, dt);
        for (let i = 0; i < 3; i++) face[i] += (m[i] - face[i]) * e;
        if (at >= 1) browUp = 0;
        face[4] += (browUp - face[4]) * slow;
        nod += ((at < 1 ? 0.035 * m[0] : 0) - nod) * slow;
        // Down in 5 frames, up again in 8, every few seconds.
        const age = tick - blinkAt;
        face[3] = age < 0 ? 0 : age < 5 ? age / 5 : Math.max(0, 1 - (age - 7) / 8);
        if (age > 15) blinkAt = tick + 100 + Math.random() * 260;
        bendFace(T);
    }
    function bendFace(T) {
        const Q = T.still, { x, y, d } = T;
        for (const m of T.moves) {
            for (let i = 0; i < m.n; i++) { const v = m.v[i]; x[v] = Q.x[v]; y[v] = Q.y[v]; d[v] = Q.d[v]; }
        }
        for (let k = 0; k < 5; k++) {
            const m = T.moves[k], a = Math.min(face[k], 1.1);
            if (Math.abs(a) < 0.002) continue;
            for (let i = 0; i < m.n; i++) { const v = m.v[i]; x[v] += m.x[i] * a; y[v] += m.y[i] * a; d[v] += m.d[i] * a; }
        }
    }
    // The pointer has moved: while it talks, it looks that way.
    function lookTo(x) {
        const T = formJunctionShape && formJunctionShape.solid;
        if (T && T.moves) {
            lookYaw = TO_READER + Math.max(-0.2, Math.min(0.35, (x - W / 2 - T.ax - formLaneX) / W * 0.7));
        }
    }

    // Tell the page where the held figure is, so it can be taken hold of; null
    // while there is none. Only when that changes.
    let toldBox = null;
    function tellFigure(lane) {
        const box = formJunctionShape && formAmount > 0.8 ? formJunctionShape.box : null;
        if (box === toldBox) return;
        toldBox = box;
        if (ENV.onFigure) ENV.onFigure(box && {
            x: box.x + lane + W / 2, y: box.y + H / 2, w: box.w, h: box.h });
    }

    // Ease per-neuron presence / lane offset toward the current phase targets.
    function updatePhase(dt) {
        const t = phaseTargets();
        // PHASE_EASE is authored per frame at 60fps; dt is already frames at
        // 60fps, so compounding it over dt keeps the ease running at the same
        // speed in wall-clock time whatever the frame rate. Without this the
        // mesh eased half as fast on a 30fps device as on a 60fps one — the
        // last frame-rate-dependent update left in the file.
        const e = reducedMotion ? 1 : 1 - Math.pow(1 - CFG.PHASE_EASE, dt);
        bioPresence += (t.bio - bioPresence) * e;
        aiPresence  += (t.ai  - aiPresence)  * e;

        // Fading applies to the FORMING kind only. The receding half has no
        // formation slots by definition, so fading every slotless neuron took
        // the ghost field to zero and emptied the screen exactly as before.
        const formKind = t.form > 0 ? figureKind(t.shape) : null;
        for (const n of neurons) {
            let tp = n.kind === 'ai' ? t.ai  : t.bio;
            const tx = n.kind === 'ai' ? t.aiX : t.bioX;
            // A visible neuron with no slot in the active figure would drift
            // across it and blur the silhouette, so it fades for the duration.
            if (t.form > 0 && n.formIdx < 0 && n.kind === formKind) tp *= 1 - t.form;
            n.presence += (tp - n.presence) * e;
            n.laneX    += (tx - n.laneX)    * e;
        }

        // A frame after the large cells, so one frame never does both. Nothing
        // has moved yet: a figure starts to form from nothing.
        if (smallWaiting) { assignSmall(small[smallWaiting.kind], smallWaiting); smallWaiting = null; }
        small.ai.presence += (t.ai - small.ai.presence) * e;
        small.bio.presence += (t.bio - small.bio.presence) * e;
        small.ai.lane += (t.aiX - small.ai.lane) * e;
        small.bio.lane += (t.bioX - small.bio.lane) * e;

        let fresh = false;
        // Formation strength eases; the shape identity switches only while the
        // mesh is scattered (form ≈ 0), so a figure never snaps into another.
        formAmount += (t.form - formAmount) * e;
        // Under reduced motion there is no ease to wait on: formAmount is already
        // at its target, neither test could pass, and no figure ever formed.
        if (t.shape !== formShapeName &&
            (reducedMotion || formAmount < 0.02 || t.form > formAmount)) {
            formShapeName = t.shape;
            assignFormationTargets(formShapeName);
            fresh = true;
        }

        // World-space display positions: free drift, slid by the lane offset,
        // then pulled toward the formation. Everything downstream (projection,
        // connections, signals) reads these rather than the raw x/y/z, so the
        // wiring follows what is actually on screen.
        const shape = formAmount > 0.001 ? getShapePoints(formShapeName, formMemberCount) : null;
        // A junction figure wires its cells by their mesh routes (linkEdges),
        // not by its raw edges, almost none of which join two cells.
        formEdges = (shape && shape.edges && formAmount > 0.35)
            ? (shape.linkEdges || shape.edges) : null;
        formDirected = !!(formEdges && shape.directed);
        const mix = (v) => 1 + ((v || 1) - 1) * formAmount;
        sigSpeedMul = shape ? mix(shape.sigSpeed) : 1;
        sigSpawnMul = shape ? mix(shape.sigSpawn) : 1;
        sigMaxMul   = shape ? mix(shape.sigMax)   : 1;
        formWireAlpha = shape ? mix(shape.wireAlpha) : 1;
        formWireWidth = shape ? mix(shape.wireWidth) : 1;
        // The short-wire taper is per figure, on the same gate as the neurite
        // allowance and for the same reason. It was written for the head, where
        // the short edges are the eye rings, nostrils and lips and thinning them
        // is what makes the face legible. On the ARM the short edges are the
        // joint rings and the claw — the mechanism itself — so the same taper
        // erased exactly the feature that makes it read as articulated. A figure
        // that never asked for per-node sizing does not want its wires graded
        // by length either.
        formWireFine = !!(shape && shape.sizeByEdge);
        // From the moment the cells start to gather, well before the wiring
        // switches over: every vertex is a neuron on its way in (Small cells).
        formJunctionShape = (shape && shape.junctions && formAmount > CFG.KNIT_FROM) ? shape : null;
        updateTurn(dt, shape && shape.junctions ? shape : null, fresh);
        // Per shape, not global: graph figures declare their own cell size.
        // Computed before the loop because each cell now scales off it.
        const fScale = (shape && shape.scale) || CFG.FORM_SCALE;
        formShrink = 1 - (1 - fScale) * formAmount;

        const k = formAmount;
        for (const n of neurons) {
            const fx = n.x + n.laneX, fy = n.y, fz = n.z;
            if (shape && n.formIdx >= 0) {
                const tgt = shape.pts[n.formIdx % shape.pts.length];
                // Each formed cell carries its own shrink, easing in with the
                // figure like the global one so a scatter is unaffected.
                const cs = tgt.s || 1;
                n.formShrink = 1 - (1 - fScale * cs) * formAmount;
                // ...and its own neurite allowance, on the same easing — but
                // ONLY where the shape sizes per node. Every other figure
                // reports s = 1, which lands mid-ramp and quietly cut the
                // brain's dendrites by 58%: a figure that never asked for this
                // must not pay for it.
                if (shape.sizeByEdge) {
                    const u = Math.min(1, Math.max(0, (cs - CFG.GRAPH_NEURITE_MIN)
                        / (CFG.GRAPH_NEURITE_FULL - CFG.GRAPH_NEURITE_MIN)));
                    n.formNeurite = 1 - (1 - (u * u * (3 - 2 * u))) * formAmount;
                } else {
                    n.formNeurite = 1;
                }
                n.formAxon = shape.junctions ? 1 - formAmount : 1;
                n.formVis = 1;
                const tx = tgt.x + n.laneX;   // figure assembles inside the lane
                // Orbit the target rather than sitting on it. pulsePhase is
                // already seeded per neuron and advanced with dt, so two
                // different multiples of it give a slow, per-cell, frame-rate
                // independent wander without another field or another clock.
                const amp = CFG.FORM_FLOAT * k;
                if (shape.junctions) {
                    // On a junction figure a cell is one vertex of a solid
                    // mesh, so it sits ON its vertex: no float, no orbit. The
                    // other vertices are neurons too (Small cells),
                    // so they fly in with them and are then as rigid.
                    // formAmount eases toward 1 and never quite gets there,
                    // and the remainder is a pull toward the cell's DRIFTING
                    // physics position, hundreds of px away: at 0.99 that is
                    // a few px of creep. kj reaches exactly 1 at 0.97.
                    const kj = Math.min(1, k * 1.03);
                    const S = shape.solid, v = n.formIdx;
                    n.wx = fx + (S.tx[v] + n.laneX - fx) * kj;
                    n.wy = fy + (S.ty[v] - fy) * kj;
                    // Flat on the screen: its perspective is already in S. A
                    // hair of depth draws the nearer cells last.
                    n.wz = fz + (S.near[v] * 0.05 - fz) * kj;
                    const back = CFG.JUNCTION_CELL_BACK + (1 - CFG.JUNCTION_CELL_BACK) * S.near[v] / 9;
                    n.formShrink = 1 - (1 - fScale * back * S.ts[v]) * formAmount;
                    n.formVis = S.opaque ? 1 - (1 - Math.min(1, S.near[v])) * kj : 1;
                } else {
                    n.wx = fx + (tx - fx) * k + Math.sin(n.pulsePhase * 0.35) * amp;
                    n.wy = fy + (tgt.y - fy) * k + Math.cos(n.pulsePhase * 0.27) * amp;
                    n.wz = fz + (tgt.z - fz) * k;
                }
            } else {
                n.wx = fx; n.wy = fy; n.wz = fz;
                n.formShrink = formShrink;
                n.formNeurite = 1;
                n.formAxon = 1;
                n.formVis = 1;
            }
        }

        // The shell rides the same lane as the neurons forming inside it.
        const laneTarget = figureKind(formShapeName) === 'ai' ? t.aiX : t.bioX;
        formLaneX += (laneTarget - formLaneX) * e;
        tellFigure(laneTarget);

        if (rupture > 0) rupture = Math.max(0, rupture - CFG.RUPTURE_DECAY);
        for (let k2 = severed.length - 1; k2 >= 0; k2--) {
            if (--severed[k2].life <= 0) severed.splice(k2, 1);
        }
    }

    function membersOf(stop) {
        return neurons.filter(n => (n.kind === 'ai' ? stop.ai : stop.bio) > 0.5);
    }

    // Build every figure before it is needed, one at a time with a rest between.
    // Built on demand, each cost one long frame in the MIDDLE of the transition
    // that first showed it: 85ms for the brain on a phone-speed CPU, the one
    // stutter a first scroll down the page always had. A figure reached before
    // its turn is still built on the spot, and a resize starts over.
    let warmTimer = 0;
    function warmShapes(delay) {
        clearTimeout(warmTimer);
        if (!active) return;
        warmTimer = setTimeout(() => {
            const next = PHASE_STOPS.find(st => st.shape
                && !shapeCache[st.shape + ':' + membersOf(st).length]);
            if (!active) return;
            if (!next) { rehearse(); return; }
            const n = membersOf(next).length;
            // Nothing to build for, or a shape that cannot be built: stop.
            if (n && getShapePoints(next.shape, n)) warmShapes(90);
        }, delay);
    }

    // Hand every figure its neurons once while nothing is on screen to notice:
    // code that has never run is several times slower the first time, and that
    // first time was the opening frame of the first transition. Only while no
    // figure is held or forming, so what it leaves behind is what it found.
    function rehearse() {
        if (formShapeName || formAmount > 0.001) return;
        for (const st of PHASE_STOPS) {
            if (!st.shape) continue;
            assignFormationTargets(st.shape);
            if (smallWaiting) assignSmall(small[smallWaiting.kind], smallWaiting);
        }
        assignFormationTargets(null);
    }

    // Hand out formation slots. Only the neurons that are actually visible in
    // this stage take part, and they are matched to targets in angular order
    // around the centre so the swarm converges without threading through
    // itself. Runs once per shape change, never per frame.
    function assignFormationTargets(name) {
        for (const n of neurons) n.formIdx = -1;
        small.ai.slot.fill(-1); small.bio.slot.fill(-1);
        smallWaiting = null;
        focusCells = null;
        formSlotNeuron = null;
        if (!name) return;

        // Take the stop that OWNS this shape, not the one nearest the current
        // phase. The two disagree, and only in one direction: `phaseTargets`
        // switches shape when the eased fraction f crosses 0.5, which happens
        // at raw 0.775 of a stage's range (f = smoothstep((raw - PHASE_HOLD) /
        // (1 - PHASE_HOLD))), while Math.round(phase) flips at raw 0.5. Coming
        // DOWN into stage 3 that lands on stop 3 and is right; going UP into it
        // the phase reads 3.775, rounds to 4 — a stop where both kinds are
        // present — so every neuron became a member, bio cells took network
        // slots, and since bio is invisible at stage 3 those nodes simply did
        // not appear. Measured: 124 cells drawn arriving downward, 112 upward.
        const stop = PHASE_STOPS.find(st => st.shape === name) || PHASE_STOPS[0];
        const members = membersOf(stop);
        if (!members.length) return;

        const shape = getShapePoints(name, members.length);
        if (!shape) return;
        formMemberCount = members.length;

        // Both sides are sorted by angle around the centre before being
        // paired, so the swarm converges without threading through itself.
        // The target ORDER is a permutation, not a reindexing — formIdx stays
        // the real point index, which is what the formation edges refer to.
        for (const n of members) n.angle = Math.atan2(n.y, n.x);
        members.sort((p, q) => p.angle - q.angle);
        const total = shape.pts.length, order = shape.order;
        for (let m = 0; m < members.length; m++) {
            // One neuron per point while points last; any surplus (the
            // structured network has far fewer nodes than neurons) sits out —
            // stacking neurons on a node only thickens it, and leaving them
            // adrift smears the figure. They fade instead, see updatePhase.
            const slot = m < total ? order[m] : -1;
            members[m].formIdx = slot;
            members[m].formGlow = slot >= 0 ? (shape.pts[slot].g || 1) : 1;
        }
        formSlotNeuron = new Map();
        neurons.forEach((n, i) => { if (n.formIdx >= 0) formSlotNeuron.set(n.formIdx, i); });
        if (shape.junctions) smallWaiting = shape;
    }

    // ── Update Neurons ──
    function updateNeurons(dt) {
        const halfW = W / 2 + 100, halfH = H / 2 + 100, halfD = CFG.DEPTH_RANGE / 2;
        driftSmall(small.ai, dt); driftSmall(small.bio, dt);
        for (let i = 0; i < neurons.length; i++) {
            const n = neurons[i];
            n.x += n.vx * dt; n.y += n.vy * dt; n.z += n.vz * dt;
            n.pulsePhase += 0.02 * dt;

            // Bleed any rupture impulse back off toward the baseline drift, so
            // the mesh settles instead of scattering permanently.
            n.vx += (n.bvx - n.vx) * 0.035 * dt;
            n.vy += (n.bvy - n.vy) * 0.035 * dt;
            n.vz += (n.bvz - n.vz) * 0.035 * dt;

            // Wrap around bounds
            const x = n.x, y = n.y, z = n.z;
            if (x < -halfW) n.x = halfW;
            else if (x > halfW) n.x = -halfW;
            if (y < -halfH) n.y = halfH;
            else if (y > halfH) n.y = -halfH;
            if (z < -halfD) n.z = halfD;
            else if (z > halfD) n.z = -halfD;
            if (n.x !== x || n.y !== y || n.z !== z) letGo(i);
        }
    }

    // ── Build Connections (throttled) ──
    // First pass: collect pairs within CONNECTION_DIST. Second pass: force-add
    // MIN_NEIGHBORS-nearest for any under-connected neuron so nothing floats.
    // Allocates only per-recalc (every CONN_RECALC_INTERVAL frames), never per
    // frame, so the GC stays quiet.
    const _connTypeOf = (a, b) =>
        (a.kind === 'ai' && b.kind === 'ai') ? 'ai'
        : (a.kind === 'bio' && b.kind === 'bio') ? 'bio'
        : 'bridge';

    // The wires are the same few hundred objects every time: made anew on each
    // rebuild they were most of the garbage the mesh produced, and collecting it
    // is a dropped frame.
    const wirePool = [];
    function addWire(i, j, dist, type) {
        const k = connections.length;
        const c = wirePool[k] || (wirePool[k] = {
            i: 0, j: 0, dist: 0, type: '', structured: false, path: null, pathRev: null });
        c.i = i; c.j = j; c.dist = dist; c.type = type;
        c.structured = false; c.path = c.pathRev = null;
        connections.push(c);
        return c;
    }
    let wireSeen = null, wireDeg = null, wireAt = null, wireKind = null;

    function buildConnections() {
        connections.length = 0;

        // In a structured formation the wiring is the diagram's, not
        // proximity's: every node of one layer joins every node of the next.
        if (formEdges) {
            const slot = formSlotNeuron || new Map();
            // A junction figure's links carry the mesh route between their
            // two cells (junctionLinks), which signals and the lit wire follow.
            const paths = formEdges.paths;
            for (let e = 0; e < formEdges.length; e++) {
                const from = formEdges[e][0], to = formEdges[e][1];
                const i = slot.get(from), j = slot.get(to);
                if (i === undefined || j === undefined) continue;
                const a = neurons[i], b = neurons[j];
                const dx = a.wx - b.wx, dy = a.wy - b.wy, dz = a.wz - b.wz;
                const conn = addWire(i, j, Math.sqrt(dx * dx + dy * dy + dz * dz), _connTypeOf(a, b));
                conn.structured = true;
                if (paths) { conn.path = paths[e]; conn.pathRev = formEdges.pathsRev[e]; }
            }
            // The ghost field still wires. This branch replaces proximity
            // wiring wholesale, so without a pass of its own the receding half
            // is a scatter of unconnected dots. Restricted to neurons with no
            // formation slot, and to same-kind pairs, so it can never throw a
            // wire across the figure: ~90 ghosts is 4k pairs against 20k for
            // the full mesh, and the degree cap keeps a clump from mattting.
            const gd2 = connDist * connDist;
            const ghosts = [];
            for (let g = 0; g < neurons.length; g++) {
                const n = neurons[g];
                if (n.formIdx < 0 && n.presence >= CFG.PRESENCE_CONNECT_MIN) ghosts.push(g);
            }
            const gdeg = new Int32Array(neurons.length);
            for (let ga = 0; ga < ghosts.length; ga++) {
                const i = ghosts[ga], na = neurons[i];
                if (gdeg[i] >= CFG.MIN_NEIGHBORS) continue;
                for (let gb = ga + 1; gb < ghosts.length; gb++) {
                    const j = ghosts[gb], nb = neurons[j];
                    if (na.kind !== nb.kind || gdeg[j] >= CFG.MIN_NEIGHBORS) continue;
                    const gx = na.wx - nb.wx, gy = na.wy - nb.wy, gz = na.wz - nb.wz;
                    const d2 = gx * gx + gy * gy + gz * gz;
                    if (d2 > gd2) continue;
                    gdeg[i]++; gdeg[j]++;
                    addWire(i, j, Math.sqrt(d2), _connTypeOf(na, nb));
                    if (gdeg[i] >= CFG.MIN_NEIGHBORS) break;
                }
            }
            return;
        }

        const dist2 = connDist * connDist;
        const N = neurons.length;
        // Everything the pair loop reads, laid flat first: 20,000 pairs through
        // two objects and a closure each was 17ms on a slow phone, a whole frame
        // gone once a second.
        if (!wireDeg || wireDeg.length !== N) {
            wireSeen = new Uint8Array(N * N); wireDeg = new Int32Array(N);
            wireAt = new Float32Array(N * 3); wireKind = new Uint8Array(N);
        }
        const seen = wireSeen, degree = wireDeg, at = wireAt, kind = wireKind;
        seen.fill(0); degree.fill(0);
        // Phase gating: faded-out neurons make no wires (kind 0), and the bio↔ai
        // bridge wires only exist while both halves are actually present.
        const minP = CFG.PRESENCE_CONNECT_MIN;
        const crossOk = Math.min(bioPresence, aiPresence) >= CFG.PRESENCE_CROSS_MIN;
        for (let i = 0; i < N; i++) {
            const n = neurons[i];
            at[3 * i] = n.wx; at[3 * i + 1] = n.wy; at[3 * i + 2] = n.wz;
            kind[i] = n.presence < minP ? 0 : n.kind === 'ai' ? 1 : 2;
        }
        const typeOf = (p, q) => p !== q ? 'bridge' : p === 1 ? 'ai' : 'bio';

        for (let i = 0; i < N; i++) {
            const ki = kind[i];
            if (!ki) continue;
            const ax = at[3 * i], ay = at[3 * i + 1], az = at[3 * i + 2];
            for (let j = i + 1; j < N; j++) {
                const kj = kind[j];
                if (!kj || (kj !== ki && !crossOk)) continue;
                const dx = ax - at[3 * j], dy = ay - at[3 * j + 1], dz = az - at[3 * j + 2];
                const d2 = dx * dx + dy * dy + dz * dz;
                if (d2 < dist2) {
                    seen[i * N + j] = 1;
                    addWire(i, j, Math.sqrt(d2), typeOf(ki, kj));
                    degree[i]++; degree[j]++;
                }
            }
        }

        // Top up neurons that are still under-connected with their nearest
        // unwired neighbours, found one at a time: they need two or three, and
        // sorting all 200 candidates to get them cost more than the rest.
        const minN = CFG.MIN_NEIGHBORS;
        for (let i = 0; i < N; i++) {
            const ki = kind[i];
            if (!ki) continue;
            while (degree[i] < minN) {
                let best = Infinity, bj = -1;
                for (let j = 0; j < N; j++) {
                    const kj = kind[j];
                    if (j === i || !kj || (kj !== ki && !crossOk)) continue;
                    if (seen[i < j ? i * N + j : j * N + i]) continue;
                    const dx = at[3 * i] - at[3 * j], dy = at[3 * i + 1] - at[3 * j + 1], dz = at[3 * i + 2] - at[3 * j + 2];
                    const d2 = dx * dx + dy * dy + dz * dz;
                    if (d2 < best) { best = d2; bj = j; }
                }
                if (bj < 0) break;
                seen[i < bj ? i * N + bj : bj * N + i] = 1;
                addWire(i, bj, Math.sqrt(best), typeOf(ki, kind[bj]));
                degree[i]++; degree[bj]++;
            }
        }
    }

    // ── Update Signals ──
    // A signal outlives the wire it was fired down. Connections are rebuilt
    // every CONN_RECALC_INTERVAL frames — proximity pairs drift apart, and a
    // formation replaces proximity wiring wholesale with its own edge list — so
    // a pair joined a moment ago may not be joined now. The signal keeps
    // travelling between the two cells with nothing drawn under it, which reads
    // as a dot shooting across open space rather than down a wire. Measured
    // over a full scroll of the landing page before this existed: 20% of live
    // signals were in that state, and some frames were 100% of them.
    //
    // Called right after every rebuild, which is the only moment a wire can
    // disappear. Dropping is what rupture already does to every signal at once.
    function cullOrphanSignals() {
        if (!signals.length) return;
        const live = new Map();
        for (const c of connections) {
            const lo = c.i < c.j ? c.i : c.j, hi = c.i < c.j ? c.j : c.i;
            live.set(lo * 10000 + hi, c);
        }
        for (let k = signals.length - 1; k >= 0; k--) {
            const s = signals[k];
            const lo = s.fromIdx < s.toIdx ? s.fromIdx : s.toIdx;
            const hi = s.fromIdx < s.toIdx ? s.toIdx : s.fromIdx;
            const c = live.get(lo * 10000 + hi);
            // The same two cells can be joined another way now: straight across in
            // the drift, along the mesh in a figure. A signal still on the old way
            // is on no wire at all.
            if (!c || (s.path !== c.path && s.path !== c.pathRev)) signals.splice(k, 1);
        }
    }

    // A cell drifting off one edge comes back on the opposite one, and its wires
    // would stretch right across the screen until the next rebuild, taking their
    // signals with them. They are let go instead; it is wired again within a second.
    function letGo(i) {
        for (let k = connections.length - 1; k >= 0; k--) {
            const c = connections[k];
            if (!c.structured && (c.i === i || c.j === i)) connections.splice(k, 1);
        }
        for (let k = signals.length - 1; k >= 0; k--) {
            if (!signals[k].path && (signals[k].fromIdx === i || signals[k].toIdx === i)) signals.splice(k, 1);
        }
        for (const b of numberBubbles) if (b.idx === i) b.age = b.maxAge;
    }

    function updateSignals(dt) {
        // Advance existing
        for (let k = signals.length - 1; k >= 0; k--) {
            const sig = signals[k];
            // The wire under it came apart as the figure did (see render).
            if (sig.lost) { signals.splice(k, 1); continue; }
            sig.progress += sig.speed * dt;

            if (signals[k].progress >= 1) {
                triggerArrival(signals[k].toIdx);
                // Bridge cascade: spawn 1 follow-up signal from target
                const s = signals[k];
                if (s.type === 'bridge' && signals.length < CFG.MAX_SIGNALS) {
                    const targetIdx = s.toIdx;
                    const targetKind = neurons[targetIdx].kind;
                    // Find a connection from target to same-kind neighbor
                    const candidates = connections.filter(c =>
                        (c.i === targetIdx || c.j === targetIdx) && c.type === targetKind
                    );
                    if (candidates.length > 0) {
                        const pick = candidates[Math.floor(Math.random() * candidates.length)];
                        const fwd = pick.i === targetIdx;
                        launchSignal(pick, fwd);
                    }
                }
                signals.splice(k, 1);
            }
        }

        // Spawn new signals
        const sigCap = Math.round(CFG.MAX_SIGNALS * sigMaxMul);
        if (connections.length > 0 && signals.length < sigCap) {
            const rate = CFG.SIGNAL_SPAWN_RATE * sigSpawnMul * dt / 60;
            for (const conn of connections) {
                if (Math.random() < rate) {
                    // Don't fire down a wire whose endpoints are fading out.
                    const na = neurons[conn.i], nb = neurons[conn.j];
                    if (!na || !nb) continue;
                    if (Math.min(na.presence, nb.presence) < 0.5) continue;
                    // A directed formation already knows which way its wires
                    // run — formEdges is authored layer c -> layer c+1 and
                    // buildConnections keeps that order in conn.i/j. A coin
                    // flip here sent half the network's signals BACKWARDS
                    // through it. Proximity wiring has no direction to respect,
                    // so it keeps the flip.
                    const dir = (formDirected && conn.structured) || Math.random() < 0.5;
                    launchSignal(conn, dir);
                    if (signals.length >= sigCap) break;
                }
            }
        }
    }

    // Send one signal down a wire; `dir` true runs it i -> j. False if there is
    // no wire to run on yet: a mesh route is only there once every wire along it
    // has knit, and a signal sent sooner flies through open space.
    function launchSignal(conn, dir) {
        if (conn.path) {
            const knit = formJunctionShape && formJunctionShape.wires.knit;
            if (!knit || conn.path.on.some(e => knit[e] < 3)) return false;
        }
        signals.push({
            fromIdx: dir ? conn.i : conn.j,
            toIdx: dir ? conn.j : conn.i,
            progress: 0,
            speed: CFG.SIGNAL_SPEED * sigSpeedMul * rand(0.7, 1.3),
            type: conn.type,
            // A junction route, oriented the way this signal runs.
            path: conn.path ? (dir ? conn.path : conn.pathRev) : null,
            lost: false,
        });
        return true;
    }

    // ── Stimulus: the page making particular cells fire ──
    //
    // Three entry points, all of which only ever ADD signals to cells that are
    // already there. Nothing is moved:
    //   poke(x, y)    the cell nearest a point on the screen — the pointer.
    //   burst(x, y)   every cell round a point, nearest first — a click.
    //   focus(area)   the cells in part of the held figure, for as long as it
    //                 is set — the copy naming that part.
    // `area` is { u, v, ru, rv }: an ellipse in fractions of the figure's own
    // box, so it means the same place at every size and in both layouts.
    function fireFrom(i, max, extra = CFG.STIM_EXTRA) {
        const n = neurons[i];
        // Never a ghost: its lit wires would be drawn right across the figure.
        if (!n || n.presence < 0.5) return;
        n.pulseUntil = tick + CFG.ARRIVAL_PULSE_FRAMES;
        // Over the ambient cap, or a busy figure would answer the page with
        // nothing; bounded, so a pointer cannot flood it.
        const cap = Math.round(CFG.MAX_SIGNALS * sigMaxMul) + extra;
        const from = connections.length ? Math.floor(Math.random() * connections.length) : 0;
        for (let k = 0; k < connections.length && max > 0 && signals.length < cap; k++) {
            const conn = connections[(from + k) % connections.length];
            if (conn.i !== i && conn.j !== i) continue;
            if (formDirected && conn.structured && conn.i !== i) continue;
            if (launchSignal(conn, conn.i === i)) max--;
        }
    }

    function poke(x, y) {
        if (reducedMotion || !(active || visiting) || !projSx) return;
        lookTo(x);
        let best = -1, d2 = CFG.STIM_REACH * CFG.STIM_REACH;
        for (let i = 0; i < neurons.length; i++) {
            if (neurons[i].presence < 0.5 || neurons[i].formVis < 0.5) continue;
            const dx = projSx[i] - x, dy = projSy[i] - y;
            const d = dx * dx + dy * dy;
            if (d < d2) { d2 = d; best = i; }
        }
        if (best >= 0) fireFrom(best, 3);
    }

    let waves = [];
    function burst(x, y) {
        if (reducedMotion || !(active || visiting) || !projSx) return;
        if (waves.length > 2) waves.shift();
        waves.push({ x, y, r: 0 });
    }
    function updateWaves(dt) {
        if (!waves.length) return;
        for (const w of waves) {
            const from = w.r;
            w.r += CFG.BURST_SPEED * dt;
            for (let i = 0; i < neurons.length; i++) {
                if (neurons[i].presence < 0.5 || neurons[i].formVis < 0.5) continue;
                const d = Math.hypot(projSx[i] - w.x, projSy[i] - w.y);
                if (d >= from && d < w.r) fireFrom(i, d < CFG.STIM_REACH ? 3 : 1, CFG.STIM_EXTRA + CFG.BURST_EXTRA);
            }
        }
        waves = waves.filter(w => w.r < CFG.BURST_REACH);
    }

    function setFocus(area) {
        focusArea = area || null;
        focusCells = null;
        focusClock = CFG.STIM_EVERY;          // the first cell fires at once
    }

    function updateFocus(dt) {
        // Only on a figure that has arrived: mid-flight, "the front of the
        // brain" is wherever its cells happen to be passing.
        const ready = focusArea && formAmount > 0.8;
        if (ready && !focusCells) {
            const shape = getShapePoints(formShapeName, formMemberCount);
            const { u, v, ru, rv } = focusArea, b = shape.box;
            focusCells = [];
            for (let i = 0; i < neurons.length; i++) {
                const s = neurons[i].formIdx;
                if (s < 0 || !shape.pts[s]) continue;
                const du = ((shape.pts[s].x - b.x) / b.w - u) / ru;
                const dv = ((shape.pts[s].y - b.y) / b.h - v) / rv;
                if (du * du + dv * dv <= 1) focusCells.push(i);
            }
        }
        // Lit cells ease up and back, so a region warms rather than switches.
        const e = 1 - Math.pow(0.88, dt);
        for (const n of neurons) if (n.lit) { n.lit -= n.lit * e; if (n.lit < 0.01) n.lit = 0; }
        if (!ready || !focusCells.length) return;
        for (const i of focusCells) neurons[i].lit = Math.min(1, (neurons[i].lit || 0) + 2 * e);
        focusClock += dt;
        if (focusClock >= CFG.STIM_EVERY) {
            focusClock = 0;
            // One that can be seen, if the first pick is round the back.
            const any = () => focusCells[Math.floor(Math.random() * focusCells.length)];
            let i = any();
            for (let tries = 4; tries && neurons[i].formVis < 0.5; tries--) i = any();
            fireFrom(i, 2);
        }
    }

    // Random readable float for a "neuron is computing" feel.
    // Returns strings like "0.482", "-0.193", "1.024".
    function randomFloatText() {
        const v = (Math.random() * 2 - 1) * (Math.random() < 0.15 ? 10 : 1);
        const fixed = v.toFixed(Math.random() < 0.5 ? 3 : 4);
        // Use a real minus sign for typographic crispness.
        return fixed.replace('-', '−');
    }

    // Spawn a small floating-point number bubble at a neuron position.
    function spawnNumberBubble(idx) {
        const n = neurons[idx];
        if (!n || numberBubbles.length >= CFG.MAX_BUBBLES) return;
        if (perfLevel < 1) return;     // skip extras on degraded perf
        // A neuron in the hidden lane is skipped by the draw loop but still
        // receives signals, so without this its numbers print into empty space
        // with nothing anywhere near them — which is most of what read as the
        // bubbles being detached from the cells.
        if (n.presence < 0.35 || n.formVis < 0.5) return;
        // One at a time to a cell, or a busy one prints a pile nobody can read.
        for (const b of numberBubbles) if (b.idx === idx && b.age < b.maxAge * 0.6) return;
        // Held as an offset from its CELL, not as a place on the screen: the cell
        // goes on drifting, or round with its figure, and a number left where the
        // cell was a second ago belongs to nothing.
        const r = n.radius * (n.formShrink ?? formShrink);
        numberBubbles.push({
            idx,
            x: rand(-r, r),
            y: -r * 1.6,
            vx: rand(-0.15, 0.15),
            vy: -CFG.BUBBLE_RISE - rand(0, 0.25),
            text: randomFloatText(),
            kind: n.kind,
            age: 0,
            maxAge: CFG.BUBBLE_LIFE_FRAMES,
        });
    }

    // Trigger an arrival "ping" on the target neuron when a signal completes.
    function triggerArrival(idx) {
        const n = neurons[idx];
        if (!n) return;
        n.pulseUntil = tick + CFG.ARRIVAL_PULSE_FRAMES;
        // ~70% of arrivals show a floating number — sparse enough to feel alive,
        // not noisy. Skipped entirely under reduced motion.
        if (!reducedMotion && Math.random() < 0.7) spawnNumberBubble(idx);
    }

    // Stroke the wire from a→b. Raw form takes coords directly (no
    // proj-object alloc).
    function drawWirePathRaw(ax, ay, bx, by) {
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();
    }

    // ── Small cells ──
    //
    // EVERY vertex of a figure is a neuron. The ~110 large cells of a kind take
    // the spread-out vertices and wire up into the drifting mesh; these take all
    // the rest. They are neurons like the others: always there, drifting, flying
    // in to a vertex of their own when a figure forms and back out when it
    // breaks. They are not in `neurons` because that list is wired by proximity,
    // which is O(n^2): a thousand of them would cost every frame of the drifting
    // stages for wires nobody wants. So each set is a few flat arrays, and is
    // drawn in one path per shade.
    const SMALL_ARMS = 4;
    function makeSmall(kind) {
        const n = CFG.SMALL_COUNT[kind], f = () => new Float32Array(n);
        const S = { kind, n, x: f(), y: f(), z: f(), vx: f(), vy: f(), vz: f(), bx: f(), by: f(),
            size: f(), hot: f().fill(-1e6), slot: new Int32Array(n).fill(-1),
            // Where it is drawn, and how large and strong, this frame.
            px: f(), py: f(), pr: f(), pa: f(),
            // Its own shape: where its arms end, in radii.
            arm: new Float32Array(n * SMALL_ARMS * 2),
            hx: f(), hy: f(),                          // a hexagon's first corner
            lane: 0, presence: 1 };
        const v = CFG.DRIFT_SPEED;
        for (let i = 0; i < n; i++) {
            S.x[i] = rand(-W / 2, W / 2); S.y[i] = rand(-H / 2, H / 2);
            S.z[i] = rand(-0.5, 0.5) * CFG.DEPTH_RANGE;
            S.vx[i] = S.bx[i] = rand(-v, v); S.vy[i] = S.by[i] = rand(-v, v); S.vz[i] = 0;
            S.size[i] = rand(0.75, 1.25);
            S.hx[i] = Math.cos(S.size[i] * 5); S.hy[i] = Math.sin(S.size[i] * 5);
            const turn0 = rand(0, Math.PI * 2);
            for (let m = 0; m < SMALL_ARMS; m++) {
                const a = turn0 + (m + rand(-0.3, 0.3)) * Math.PI * 2 / SMALL_ARMS;
                const l = rand(2.1, 3.4);
                const o = (i * SMALL_ARMS + m) * 2;
                S.arm[o] = Math.cos(a) * l; S.arm[o + 1] = Math.sin(a) * l;
            }
        }
        return S;
    }

    // Pair cells with vertices by where they are: both sides cut into columns
    // left to right, each column top to bottom, so nobody crosses the screen and
    // neighbours on the figure were neighbours in the drift.
    function gridOrder(n, x, y, of) {
        const kx = new Float32Array(n), ky = new Float32Array(n);
        for (let i = 0; i < n; i++) { kx[i] = x(i); ky[i] = y(i); }
        const ids = Array.from(kx.keys()).sort((a, b) => kx[a] - kx[b]);
        const col = Math.ceil(Math.sqrt(of)), out = [];
        for (let i = 0; i < n; i += col) out.push(...ids.slice(i, i + col).sort((a, b) => ky[a] - ky[b]));
        return out;
    }
    function assignSmall(S, shape) {
        S.slotsOf = null;
        const total = shape.junctions.length, n = Math.min(S.n, total);
        // Which cells take part: all but the surplus, spread evenly.
        const pick = (i) => Math.floor(i * S.n / total);
        const cells = gridOrder(n, i => S.x[pick(i)], i => S.y[pick(i)], total);
        for (let m = 0; m < n; m++) S.slot[pick(cells[m])] = shape.junctionOrder[m];
    }

    function driftSmall(S, dt) {
        const hw = W / 2 + 60, hh = H / 2 + 60, back = 0.035 * dt;
        for (let i = 0; i < S.n; i++) {
            S.x[i] += S.vx[i] * dt; S.y[i] += S.vy[i] * dt;
            S.vx[i] += (S.bx[i] - S.vx[i]) * back; S.vy[i] += (S.by[i] - S.vy[i]) * back;
            if (S.x[i] < -hw) S.x[i] = hw; else if (S.x[i] > hw) S.x[i] = -hw;
            if (S.y[i] < -hh) S.y[i] = hh; else if (S.y[i] > hh) S.y[i] = -hh;
        }
    }

    // Where every small cell is this frame. One with a vertex is pulled onto it
    // as the figure forms, and sits exactly on it once formed (see updatePhase
    // for why the pull has to reach 1).
    function placeSmall(S) {
        const shape = formJunctionShape && formJunctionShape.kind === S.kind ? formJunctionShape : null;
        const vp = junctionPos, D = CFG.PERSPECTIVE, cx = W / 2, cy = H / 2;
        const k = shape ? Math.min(1, formAmount * 1.03) : 0;
        const T = shape && shape.solid, tiny = CFG.SMALL_R_MIN * 0.7;
        const free = CFG.SMALL_ALPHA_FREE * tissueBoost;
        const surplus = 1 - (figureKind(formShapeName) === S.kind ? formAmount : 0);
        const { x: X, y: Y, z: Z, size, slot, px: PX, py: PY, pr: PR, pa: PA, lane, presence, n } = S;
        const r0 = CFG.SMALL_R_FREE, rMin = CFG.SMALL_R_MIN, back0 = CFG.JUNCTION_CELL_BACK;
        const nc = shape ? shape.cellCount : 0, solid = !!(T && T.opaque);
        const held = k >= 1;
        for (let i = 0; i < n; i++) {
            const at = shape ? slot[i] : -1;
            let x, y, z, r, a;
            if (at >= 0) {
                const v = nc + at, near = T.near[v];
                r = (shape.room[at] + (shape.room3[at] - shape.room[at]) * turnedAway)
                    * (back0 + (1 - back0) * near / 9) * T.ts[v];
                const least = near < 1 ? tiny : rMin;
                if (r < least) r = least;
                a = 0.95 * (0.35 + 0.65 * near / 9);
                if (solid && near < 1) a *= near;
                x = T.tx[v] + formLaneX; y = T.ty[v]; z = 0;
                if (!held) {
                    const u = 1 - k;
                    x += (X[i] + lane - x) * u; y += (Y[i] - y) * u; z = Z[i] * u;
                    r += (r0 * size[i] - r) * u; a += (free - a) * u;
                }
            } else {
                x = X[i] + lane; y = Y[i]; z = Z[i]; r = r0 * size[i]; a = free * surplus;
            }
            const s = D / (D + z);
            const px = PX[i] = x * s + cx, py = PY[i] = y * s + cy;
            PR[i] = r * s;
            PA[i] = a * (s < 1 ? s : 1) * presence;
            if (at >= 0) { const v = 2 * (nc + at); vp[v] = px; vp[v + 1] = py; }
        }
    }

    // A bio cell is four spikes, wide at the root so that together they are its
    // body, and a core; an ai cell is a hexagon and a core, or just the core
    // where it is too small for six sides to show. On a 2D canvas each of those
    // is ONE path per shade: two dozen fills for a thousand cells. Lit ones are
    // drawn on top, singly.
    const SMALL_SHADES = 8;
    function smallSpikes(S, i, r) {
        const x = S.px[i], y = S.py[i], arm = S.arm;
        for (let o = i * SMALL_ARMS * 2, e = o + SMALL_ARMS * 2; o < e; o += 2) {
            const ux = arm[o] * r, uy = arm[o + 1] * r;
            if (glPaint) { glPaint.spike(x, y, x + ux, y + uy, r * 0.7); continue; }
            ctx.moveTo(x - uy * 0.27, y + ux * 0.27);
            ctx.lineTo(x + ux, y + uy);
            ctx.lineTo(x + uy * 0.27, y - ux * 0.27);
        }
    }
    function smallHex(S, i, r) {
        const x = S.px[i], y = S.py[i];
        // Six corners from one sine and cosine: 60 degrees apart, by symmetry.
        const c = S.hx[i] * r, d = S.hy[i] * r;
        const p = c * 0.5 - d * 0.866, q = d * 0.5 + c * 0.866;
        ctx.moveTo(x + c, y + d);
        ctx.lineTo(x + p, y + q);
        ctx.lineTo(x + p - c, y + q - d);
        ctx.lineTo(x - c, y - d);
        ctx.lineTo(x - p, y - q);
        ctx.lineTo(x + c - p, y + d - q);
    }
    function smallDot(S, i, r) {
        const x = S.px[i], y = S.py[i];
        if (glPaint) { glPaint.dot(x, y, r); return; }
        // A square on its corner under two pixels, where nobody can tell and an
        // arc costs several times as much.
        if (r < 1) {
            ctx.moveTo(x + r * 1.25, y); ctx.lineTo(x, y + r * 1.25);
            ctx.lineTo(x - r * 1.25, y); ctx.lineTo(x, y - r * 1.25);
            return;
        }
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, Math.PI * 2);
    }
    function drawSmall(S) {
        const bio = S.kind === 'bio';
        const body = bio ? CFG.COLOR_BIO : CFG.COLOR_AI, core = bio ? CFG.COLOR_BIO_GLOW : CFG.COLOR_AI_GLOW;
        // Counted into one array by shade, lit ones last.
        shadeEnd.fill(0);
        let nLit = 0;
        const { px: PX, py: PY, pr: PR, pa: PA, hot, n } = S;
        for (let i = 0; i < n; i++) {
            const p = 4 * PR[i];
            if (PA[i] < 0.03 || PX[i] < -p || PX[i] > W + p || PY[i] < -p || PY[i] > H + p) { shadeOf[i] = 255; continue; }
            shadeEnd[1 + (shadeOf[i] = Math.min(SMALL_SHADES - 1, PA[i] * SMALL_SHADES | 0))]++;
            if (tick - hot[i] < CFG.SMALL_HOT) lit[nLit++] = i;
        }
        for (let q = 1; q <= SMALL_SHADES; q++) shadeEnd[q] += shadeEnd[q - 1];
        for (let i = 0; i < n; i++) if (shadeOf[i] < 255) shaded[shadeEnd[shadeOf[i]]++] = i;
        // shadeEnd[q] is now where shade q ends.
        for (let q = 0; q < SMALL_SHADES; q++) {
            const from = q ? shadeEnd[q - 1] : 0, to = shadeEnd[q];
            if (from === to) continue;
            const a = Math.min(0.95, (q + 0.5) / SMALL_SHADES);
            ctx.fillStyle = rgba(body, bio ? a * 0.85 : a);
            ctx.beginPath();
            for (let o = from; o < to; o++) {
                const i = shaded[o];
                if (bio) smallSpikes(S, i, PR[i]);
                else if (PR[i] >= 2) smallHex(S, i, PR[i]);
            }
            ctx.fill();
            ctx.fillStyle = rgba(core, a);
            ctx.beginPath();
            for (let o = from; o < to; o++) {
                const i = shaded[o];
                smallDot(S, i, PR[i] * (bio || PR[i] >= 2 ? 0.62 : 0.9));
            }
            ctx.fill();
        }
        for (let o = 0; o < nLit; o++) {
            const i = lit[o];
            const u = 1 - (tick - S.hot[i]) / CFG.SMALL_HOT, r = S.pr[i] * (1 + 0.3 * u);
            const glow = ctx.createRadialGradient(S.px[i], S.py[i], 0, S.px[i], S.py[i], r * 3.4);
            glow.addColorStop(0, rgba(core, 0.55 * u));
            glow.addColorStop(1, rgba(core, 0));
            ctx.fillStyle = glow;
            ctx.beginPath(); ctx.arc(S.px[i], S.py[i], r * 3.4, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = rgba(core, 0.5 + 0.45 * u);
            ctx.beginPath();
            if (bio) smallSpikes(S, i, r); else smallHex(S, i, r);
            ctx.fill();
        }
    }
    const SMALL_MAX = Math.max(CFG.SMALL_COUNT.ai, CFG.SMALL_COUNT.bio);
    const shadeOf = new Uint8Array(SMALL_MAX), shadeEnd = new Int32Array(SMALL_SHADES + 1);
    const shaded = new Int32Array(SMALL_MAX), lit = new Int32Array(SMALL_MAX);

    // Screen position of every vertex of a junction figure, once per frame, into
    // junctionPos: where its neuron is drawn, large or small. A slot with no
    // neuron is NaN and draws nothing.
    function placeJunctions() {
        const shape = formJunctionShape;
        const held = !!(shape && formSlotNeuron);
        if (held) {
            const nc = shape.cellCount, n2 = (nc + shape.junctions.length) * 2;
            if (!junctionPos || junctionPos.length < n2) junctionPos = new Float32Array(n2);
            junctionPos.fill(NaN);
            for (let c = 0; c < nc; c++) {
                const i = formSlotNeuron.get(c);
                if (i !== undefined) { junctionPos[2 * c] = projSx[i]; junctionPos[2 * c + 1] = projSy[i]; }
            }
        }
        placeSmall(small.ai); placeSmall(small.bio);
        return held;
    }

    // Measure a junction route on the vertices as placed this frame: how far
    // along it each vertex is, into routeAt. Its whole length, or NaN if a vertex
    // of the route has nowhere to be.
    let routeAt = new Float32Array(64);
    function measureRoute(path) {
        const vp = junctionPos;
        if (routeAt.length < path.length) routeAt = new Float32Array(path.length * 2);
        let d = routeAt[0] = 0;
        for (let k = 1; k < path.length; k++) {
            const a = 2 * path[k - 1], b = 2 * path[k];
            const dx = vp[b] - vp[a], dy = vp[b + 1] - vp[a + 1];
            routeAt[k] = d += Math.sqrt(dx * dx + dy * dy);
        }
        return d;
    }
    // The point a distance d along the route just measured, on its k-th wire.
    function onRoute(path, k, d, out) {
        const vp = junctionPos, a = 2 * path[k - 1], b = 2 * path[k];
        const l = routeAt[k] - routeAt[k - 1];
        const u = l > 0 ? Math.min(1, Math.max(0, (d - routeAt[k - 1]) / l)) : 0;
        out.x = vp[a] + (vp[b] - vp[a]) * u; out.y = vp[a + 1] + (vp[b + 1] - vp[a + 1]) * u;
        out.v = u < 0.5 ? path[k - 1] : path[k];
    }

    // Light the small cell on a vertex a signal is passing.
    function heat(v) {
        const shape = formJunctionShape, k = v - shape.cellCount;
        if (k < 0) return;
        const S = small[shape.kind];
        if (S.slotsOf !== shape) {
            S.slotsOf = shape; S.cellAt = new Int32Array(shape.junctions.length).fill(-1);
            for (let i = 0; i < S.n; i++) if (S.slot[i] >= 0) S.cellAt[S.slot[i]] = i;
        }
        const i = S.cellAt[k];
        if (i >= 0) S.hot[i] = tick;
    }

    // Stroke a junction route as one polyline, over the wires that are drawn:
    // not round the back of a solid figure, nor where it has yet to knit.
    function strokeRoute(path) {
        const vp = junctionPos, key = formJunctionShape.wires.key;
        ctx.beginPath();
        let pen = false;
        for (let k = 1; k < path.length; k++) {
            if (!key[path.on[k - 1]]) { pen = false; continue; }
            const a = 2 * path[k - 1], b = 2 * path[k];
            if (!pen) ctx.moveTo(vp[a], vp[a + 1]);
            ctx.lineTo(vp[b], vp[b + 1]);
            pen = true;
        }
        // Mitred, a sharp corner grows a spike that sticks out past the mesh.
        ctx.lineJoin = 'round';
        ctx.stroke();
        ctx.lineJoin = 'miter';
    }

    // Every wire of a junction figure (GRAPH_FIGURES.junctions). Most run to a
    // bare vertex, so they are not connections; signals cross them on the
    // routes junctionLinks lays between cells, and the wire loop lights a
    // route (strokeRoute) only while a signal is on it. Every edge is drawn
    // here, cell-to-cell ones included, so the whole mesh takes one depth
    // treatment.
    //
    // DEPTH: one stroke per depth digit, nearer wires wider and stronger.
    // A few dozen strokes for the lot, and the depth is what turns a flat
    // outline into a surface: the nose and near cheek come forward, the
    // silhouette and the far side seen through the mask fall back.
    //
    // Sorted before anything is drawn, because the lit routes and the signals
    // ask which wires are there: `knit` 0 is a wire that has not come together,
    // `key` 0 one that is not drawn, for that or for being round the back.
    function sortJunctionWires() {
        const shape = formJunctionShape;
        // A wire joins two neurons, so while they are still flying in it is only
        // there once they are near each other, and firms up as they close: the
        // figure knits itself together out of its cells. In three steps, so it
        // stays a few strokes a depth; formed, every wire is on the last.
        const reach = CFG.KNIT_REACH * Math.min(1, connDist / CFG.CONNECTION_DIST);
        const steps = formAmount > 0.97 ? 1 : 3;
        // Sorted, back to front, into one stroke per depth and step: a figure that
        // is turning has a new depth for every wire on every frame. Half a digit
        // at a time, or a wire visibly changes weight as it comes round.
        const T = shape.solid, wires = shape.wires, w = turnedAway;
        const from = wireFrom.fill(0);
        const vp = junctionPos;
        for (let i = 0; i < wires.n; i++) {
            const a = wires.a[i], b = wires.b[i];
            const u = wires.d[i] + ((T.near[a] + T.near[b]) / 2 - wires.d[i]) * w;
            const ax = vp[2 * a], ay = vp[2 * a + 1], bx = vp[2 * b], by = vp[2 * b + 1];
            let st = 3;
            if (ax !== ax || bx !== bx) st = 0;   // NaN: a slot with no neuron
            else if (steps > 1) {
                const dx = bx - ax, dy = by - ay;
                const over = (Math.sqrt(dx * dx + dy * dy) - wires.len[i] * 1.3) / reach;
                st = over >= 1 ? 0 : over <= 0 ? 3 : Math.ceil((1 - over) * 3);
            }
            wires.knit[i] = st;
            if (T.opaque && u < 0.25) st = 0;
            const key = wires.key[i] = st ? Math.round(u * 2) * 3 + st : 0;
            from[key + 1]++;
        }
        for (let q = 1; q < from.length; q++) from[q] += from[q - 1];
        for (let i = 0; i < wires.n; i++) wires.order[from[wires.key[i]]++] = i;
    }

    function drawJunctionWires() {
        const shape = formJunctionShape;
        if (!shape || !junctionsPlaced) return;
        const fade = Math.min(1, Math.max(0, (formAmount - CFG.KNIT_FROM) / 0.2));
        const ai = shape.kind === 'ai';
        const alpha = Math.min(0.95, CFG.WIRE_ALPHA_FORM * formWireAlpha * fade
            * (ai ? aiPresence : bioPresence) * tissueBoost);
        if (alpha < 0.02) return;
        const width = CFG.WIRE_WIDTH_FORM * formWireWidth * shape.wireScale;
        const vp = junctionPos;
        const T = shape.solid, wires = shape.wires, from = wireFrom;
        // from[key] is now where that key's run ends.
        for (let key = 1; key < 58; key++) {
            const lo = from[key - 1], hi = from[key];
            if (lo === hi) continue;
            const st = (key - 1) % 3 + 1, dep = (key - st) / 6, u = dep / 9;
            ctx.lineWidth = width * (CFG.JUNCTION_WIDTH_BACK + (1 - CFG.JUNCTION_WIDTH_BACK) * u);
            ctx.strokeStyle = rgba(ai ? CFG.COLOR_AI : CFG.COLOR_BIO, alpha * (st / 3)
                * (T.opaque ? Math.min(1, dep) : 1)
                * (CFG.JUNCTION_ALPHA_BACK + (1 - CFG.JUNCTION_ALPHA_BACK) * u));
            if (!glPaint) ctx.beginPath();
            for (let o = lo; o < hi; o++) {
                const i = wires.order[o], a = 2 * wires.a[i], b = 2 * wires.b[i];
                if (glPaint) { glPaint.segment(vp[a], vp[a + 1], vp[b], vp[b + 1]); continue; }
                ctx.moveTo(vp[a], vp[a + 1]);
                ctx.lineTo(vp[b], vp[b + 1]);
            }
            if (!glPaint) ctx.stroke();
        }
    }
    const wireFrom = new Int32Array(60);

    // ── Update Number Bubbles ──
    function updateNumberBubbles(dt) {
        for (let k = numberBubbles.length - 1; k >= 0; k--) {
            const b = numberBubbles[k];
            b.x += b.vx * dt;
            b.y += b.vy * dt;
            b.age += dt;
            // Decelerate and fade over time
            b.vy *= Math.pow(0.985, dt);
            if (b.age >= b.maxAge) numberBubbles.splice(k, 1);
        }
    }

    // ── Render ──

    function render(time) {
        ctx.clearRect(0, 0, W, H);

        const N = neurons.length;

        // Project all neurons into the reused Float32Arrays (no per-frame
        // object allocation).
        for (let i = 0; i < N; i++) {
            const n = neurons[i];
            const s = CFG.PERSPECTIVE / (CFG.PERSPECTIVE + n.wz);
            // wx/wy/wz are the display positions computed in updatePhase:
            // drift + lane offset + formation pull. n.x/y/z stay untouched so
            // drift and edge-wrapping keep working underneath.
            projSx[i] = n.wx * s + W / 2;
            projSy[i] = n.wy * s + H / 2;
            projS[i]  = s;
        }

        // Insertion-sort indices by z. We reuse the array across frames, so it
        // is already nearly sorted — insertion sort is O(N) on near-sorted
        // input, far faster than a fresh map+sort each frame.
        for (let i = 1; i < N; i++) {
            const cur = zSortedIdx[i];
            const cz = neurons[cur].wz;
            let j = i - 1;
            while (j >= 0 && neurons[zSortedIdx[j]].wz > cz) {
                zSortedIdx[j + 1] = zSortedIdx[j];
                j--;
            }
            zSortedIdx[j + 1] = cur;
        }

        // How lit each wire carrying a signal is, so it shows the way the data is
        // going. It comes up as the signal leaves and goes down as it lands: a
        // long wire switched on and off is a flash. Plain object is faster than
        // Map for these small lookups.
        const activeWires = Object.create(null);
        for (let s = 0; s < signals.length; s++) {
            const sig = signals[s];
            const lo = sig.fromIdx < sig.toIdx ? sig.fromIdx : sig.toIdx;
            const hi = sig.fromIdx < sig.toIdx ? sig.toIdx : sig.fromIdx;
            const key = lo * 10000 + hi, t = sig.progress;
            activeWires[key] = Math.max(activeWires[key] || 0.3, Math.min(1, t * 8, (1 - t) * 8));
        }

        ctx.lineCap = 'round';
        // A junction figure's vertices, placed once for everything below that
        // reads them: its wires, its lit routes and the signals on them.
        junctionsPlaced = placeJunctions();
        if (junctionsPlaced) sortJunctionWires();
        // Draw connections (wires) — visible enough to read as a network.
        for (let c = 0; c < connections.length; c++) {
            const conn = connections[c];
            const i = conn.i, j = conn.j;
            const a = neurons[i], b = neurons[j];
            const sax = projSx[i], say = projSy[i], sa = projS[i];
            const sbx = projSx[j], sby = projSy[j], sb = projS[j];
            // A wire wholly beyond one edge draws nothing. The pad covers the
            // widest stroke, active halo included.
            const wpad = 8;
            if ((sax < -wpad && sbx < -wpad) || (sax > W + wpad && sbx > W + wpad) ||
                (say < -wpad && sby < -wpad) || (say > H + wpad && sby > H + wpad)) continue;
            const avgScale = (sa + sb) * 0.5;
            const lo = i < j ? i : j, hi = i < j ? j : i;
            const lit = activeWires[lo * 10000 + hi] || 0, isActive = lit > 0;
            // A long wire is barely there, which is right until it carries a
            // signal: a bright dot on a line nobody can see is a dot on no line.
            const distFalloff = conn.structured
                ? 1                                  // diagram wiring, not proximity
                : Math.max(0.15, 1 - conn.dist / connDist, CFG.WIRE_LIT_MIN * Math.min(1, lit * 2));
            // A junction figure strokes its own edges, cell-to-cell ones
            // included, by depth (drawJunctionWires). Here only a wire a signal
            // is lighting is drawn again, as the highlight.
            if (conn.structured && formJunctionShape && !isActive) continue;

            // A formation's own wiring *is* the picture, so it is drawn far
            // stronger than ambient proximity wiring, which is only texture.
            const restAlpha = !conn.structured ? CFG.WIRE_ALPHA_BASE
                : formJunctionShape ? 0 : CFG.WIRE_ALPHA_FORM * formWireAlpha;
            const wireBase = restAlpha + (CFG.WIRE_ALPHA_ACTIVE - restAlpha) * lit;
            const wireGlow = 1 + (Math.min(a.formGlow, b.formGlow) - 1) * formAmount;
            // tissueBoost belongs here as much as on the dust. It used to apply
            // to dust alone, which is why the light theme looked washed out the
            // moment a figure was made of wires and cells rather than fill.
            const baseAlpha = Math.min(0.95, wireBase * distFalloff * avgScale
                * Math.min(a.presence, b.presence) * wireGlow * tissueBoost);
            if (baseAlpha < 0.04) continue;       // skip near-invisible wires
            // A figure's own wiring is drawn thicker as well as brighter. At
            // WIRE_WIDTH_BASE the line antialiases to a grey smear and the
            // figure reads as a stain rather than a diagram, whatever its alpha.
            //
            // A figure that asks for it (formWireFine) is also drawn FINER where
            // its wires are short. This is what makes the head's face legible:
            // its features are built out of edges a third the length of the
            // cranium's, and at one width every stroke in the eye rings,
            // nostrils and lips merges into a solid tangle long before the
            // somata matter. Screen length rather than the authored edge,
            // because that is what actually overlaps.
            // Squared first, so a long wire — most of them — never pays for a
            // square root. This is per structured wire per frame, and stage 3's
            // band has the most of any stage.
            let fine = 1;
            if (formWireFine && conn.structured && formAmount > 0.001) {
                const dxw = sbx - sax, dyw = sby - say, d2w = dxw * dxw + dyw * dyw;
                if (d2w < WIRE_FINE_LEN2) {
                    const t = Math.sqrt(d2w) / CFG.WIRE_FINE_LEN;
                    fine = 1 - (1 - (CFG.WIRE_FINE_MIN + (1 - CFG.WIRE_FINE_MIN) * t)) * formAmount;
                }
            }
            const restWidth = conn.structured
                ? CFG.WIRE_WIDTH_FORM * formWireWidth * fine : CFG.WIRE_WIDTH_BASE;
            const baseWidth = (restWidth + (CFG.WIRE_WIDTH_ACTIVE - restWidth) * lit) * avgScale;

            // Bridge connections used to allocate a linear gradient per frame
            // (very expensive). Use the average kind color instead — visually
            // similar at this opacity.
            if (conn.type === 'bridge') {
                ctx.strokeStyle = rgba(CFG.COLOR_SIGNAL_BRIDGE, baseAlpha);
            } else if (conn.type === 'ai') {
                ctx.strokeStyle = rgba(CFG.COLOR_AI, baseAlpha);
            } else {
                ctx.strokeStyle = rgba(CFG.COLOR_BIO, baseAlpha);
            }
            ctx.lineWidth = baseWidth;

            // Active wires get a cheap "halo" via a wider, softer over-stroke
            // instead of shadowBlur (which is 5–10× slower on canvas).
            if (isActive && perfLevel === 1) {
                const glowColor = conn.type === 'bridge' ? CFG.COLOR_SIGNAL_BRIDGE
                    : conn.type === 'ai' ? CFG.COLOR_SIGNAL_AI : CFG.COLOR_SIGNAL_BIO;
                ctx.lineWidth = baseWidth + 3 * avgScale;
                ctx.strokeStyle = rgba(glowColor, baseAlpha * 0.35 * lit);
                if (conn.path && junctionsPlaced) strokeRoute(conn.path);
                else drawWirePathRaw(sax, say, sbx, sby);
                ctx.lineWidth = baseWidth;
                ctx.strokeStyle = conn.type === 'bridge' ? rgba(CFG.COLOR_SIGNAL_BRIDGE, baseAlpha)
                    : conn.type === 'ai' ? rgba(CFG.COLOR_AI, baseAlpha)
                    : rgba(CFG.COLOR_BIO, baseAlpha);
            }
            // A junction route is lit along the mesh it runs over.
            if (conn.path && junctionsPlaced) strokeRoute(conn.path);
            else drawWirePathRaw(sax, say, sbx, sby);
        }

        drawJunctionWires();
        drawSmall(small.ai);
        drawSmall(small.bio);

        // ── Severed wires ──
        // On a phase rupture every bio↔ai wire is cut. Each stub retracts from
        // the break point back toward its own neuron and fades, so the split
        // reads as the mesh tearing rather than the halves drifting apart.
        for (let s = 0; s < severed.length; s++) {
            const cut = severed[s];
            const i = cut.i, j = cut.j;
            if (i >= N || j >= N) continue;
            const t = cut.life / CFG.SEVER_FRAMES;        // 1 → 0 over its life
            const ax = projSx[i], ay = projSy[i];
            const bx = projSx[j], by = projSy[j];
            const scale = (projS[i] + projS[j]) * 0.5;
            // Stub length collapses toward each endpoint as it retracts.
            const reach = 0.5 * t;
            ctx.strokeStyle = rgba(CFG.COLOR_SIGNAL_BRIDGE, t * 0.9);
            ctx.lineWidth = (CFG.WIRE_WIDTH_ACTIVE + 0.6) * scale * t;
            ctx.beginPath();
            ctx.moveTo(ax, ay);
            ctx.lineTo(ax + (bx - ax) * reach, ay + (by - ay) * reach);
            ctx.moveTo(bx, by);
            ctx.lineTo(bx + (ax - bx) * reach, by + (ay - by) * reach);
            ctx.stroke();

            // Spark at each retracting tip while the cut is fresh.
            if (perfLevel === 1 && t > 0.45) {
                const spark = (t - 0.45) / 0.55;
                ctx.fillStyle = rgba(CFG.COLOR_SIGNAL_BRIDGE, spark);
                const tipR = 1.8 * scale * spark;
                ctx.beginPath();
                ctx.arc(ax + (bx - ax) * reach, ay + (by - ay) * reach, tipR, 0, Math.PI * 2);
                ctx.arc(bx + (ax - bx) * reach, by + (ay - by) * reach, tipR, 0, Math.PI * 2);
                ctx.fill();
            }
        }

        // Draw signals (with motion trails)
        //
        // Both are placed ON THE WIRE, as it is this frame. The trail is the
        // stretch of it just behind the signal, not a record of where the signal
        // has been: the wire moves (cells drift, a figure turns), and a trail of
        // old positions was left hanging in space beside it.
        const TL = CFG.TRAIL_LENGTH, at = routeScratch;
        for (let s = 0; s < signals.length; s++) {
            const sig = signals[s];
            const a = neurons[sig.fromIdx], b = neurons[sig.toIdx];
            if (!a || !b) continue;
            const t = Math.min(1, sig.progress);
            // No brighter than the wire it is on.
            const seen = Math.min(1, a.presence, b.presence);
            if (seen < 0.05) continue;
            const path = sig.path;
            let px, py, ps, wire = 0, total = 0, wires = null;
            if (path) {
                // On a junction route: along the mesh, in screen space.
                if (!junctionsPlaced || !((total = measureRoute(path)) >= 0)) { sig.lost = true; continue; }
                wires = formJunctionShape.wires;
                for (wire = 1; wire < path.length - 1 && routeAt[wire] < t * total; wire++);
                if (!wires.knit[path.on[wire - 1]]) { sig.lost = true; continue; }
                onRoute(path, wire, t * total, at);
                px = at.x; py = at.y; ps = 1;
                heat(at.v);
            } else {
                ps = CFG.PERSPECTIVE / (CFG.PERSPECTIVE + a.wz + (b.wz - a.wz) * t);
                px = (a.wx + (b.wx - a.wx) * t) * ps + W / 2;
                py = (a.wy + (b.wy - a.wy) * t) * ps + H / 2;
            }

            let color, r, glowR;
            if (sig.type === 'bridge') {
                color = CFG.COLOR_SIGNAL_BRIDGE; r = 3 * ps; glowR = 9 * ps;
            } else if (sig.type === 'ai') {
                color = CFG.COLOR_SIGNAL_AI; r = 2.2 * ps; glowR = 6 * ps;
            } else {
                color = CFG.COLOR_SIGNAL_BIO; r = 2.5 * ps; glowR = 7 * ps;
            }

            // Trail: from the signal back, fading (skip when degraded).
            if (perfLevel === 1) {
                const step = sig.speed;              // how far it goes in a tick
                let x1 = px, y1 = py, k = wire;
                for (let i = TL; i > 0 && t - (TL - i) * step > 0; i--) {
                    const t0 = Math.max(0, t - (TL - i + 1) * step), f = i / TL;
                    ctx.strokeStyle = rgba(color, f * 0.45 * ps * seen);
                    ctx.lineWidth = f * r * 1.4;
                    if (path) {
                        // Round each corner it has passed, not across it.
                        for (;;) {
                            const turn = k > 1 && routeAt[k - 1] > t0 * total;
                            onRoute(path, k, turn ? routeAt[k - 1] : t0 * total, at);
                            if (wires.key[path.on[k - 1]]) drawWirePathRaw(at.x, at.y, x1, y1);
                            x1 = at.x; y1 = at.y;
                            if (!turn) break;
                            k--;
                        }
                    } else {
                        const p0 = CFG.PERSPECTIVE / (CFG.PERSPECTIVE + a.wz + (b.wz - a.wz) * t0);
                        const x0 = (a.wx + (b.wx - a.wx) * t0) * p0 + W / 2;
                        const y0 = (a.wy + (b.wy - a.wy) * t0) * p0 + H / 2;
                        drawWirePathRaw(x0, y0, x1, y1);
                        x1 = x0; y1 = y0;
                    }
                }
            }
            // Round the back of a solid figure, it runs on unseen.
            if (path && !wires.key[path.on[wire - 1]]) continue;

            // Glow — radial gradient is one of the more expensive ops, but we
            // only have a few signals so this is acceptable.
            if (perfLevel === 1) {
                const grd = ctx.createRadialGradient(px, py, 0, px, py, glowR);
                grd.addColorStop(0, rgba(color, 0.7 * ps * seen));
                grd.addColorStop(1, rgba(color, 0));
                ctx.fillStyle = grd;
                ctx.beginPath();
                ctx.arc(px, py, glowR, 0, Math.PI * 2);
                ctx.fill();
            }

            // Core
            ctx.fillStyle = rgba(color, Math.min(1, 0.95 * ps) * seen);
            ctx.beginPath();
            ctx.arc(px, py, r, 0, Math.PI * 2);
            ctx.fill();
        }

        // Draw neurons (sorted back to front, indices reused across frames).
        for (let k = 0; k < N; k++) {
            const idx = zSortedIdx[k];
            const n = neurons[idx];
            const px = projSx[idx], py = projSy[idx], ps = projS[idx];
            let pulse = 1 + Math.sin(n.pulsePhase) * 0.08;
            // Arrival burst: brief expand + flash when a signal hits this neuron.
            let arrival = 0;
            if (n.pulseUntil && tick < n.pulseUntil) {
                const left = (n.pulseUntil - tick) / CFG.ARRIVAL_PULSE_FRAMES;
                arrival = left;
                pulse += 0.6 * left;
            }
            const lit = n.lit || 0;          // see updateFocus
            const r = n.radius * ps * pulse * (n.formShrink ?? formShrink) * (1 + 0.35 * lit);
            const glow = (1 + (n.formGlow - 1) * formAmount) * (1 + 0.6 * lit);
            const alpha = Math.min(0.95, Math.min(ps * 0.8, 0.85) * n.presence * glow * tissueBoost) * (n.formVis ?? 1);
            if (r < 0.3 || alpha < 0.02) continue;
            // Entirely off-screen: skip it. About 12-17% of visible cells at
            // any moment, more on a phone, where wrap margins and perspective
            // push the drifting mesh well past a narrow viewport. Pixel-for-
            // pixel identical — the reach covers everything the cell draws.
            const reach = n.reach * ps * pulse + (arrival > 0 ? 18 * ps : 0) + 2;
            if (px < -reach || px > W + reach || py < -reach || py > H + reach) continue;

            // Arrival ring (fades outward)
            if (arrival > 0) {
                const ringR = r + (1 - arrival) * 18 * ps;
                const ringColor = n.kind === 'ai' ? CFG.COLOR_AI_GLOW : CFG.COLOR_BIO_GLOW;
                ctx.strokeStyle = rgba(ringColor, arrival * 0.7);
                ctx.lineWidth = 1.2 * ps;
                ctx.beginPath();
                ctx.arc(px, py, ringR, 0, Math.PI * 2);
                ctx.stroke();
            }

            if (n.kind === 'ai') {
                drawAINeuron(n, px, py, ps, r, alpha);
            } else {
                drawBioNeuron(n, px, py, ps, r, alpha, pulse);
            }
        }

        // ── Number bubbles (rendered last so they sit on top) ──
        ctx.font = bubbleFontCache;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        // Skip the bubble layer entirely on degraded perf — it's the most
        // expensive text/effect work in the loop.
        if (perfLevel === 1) {
            for (let i = 0; i < numberBubbles.length; i++) {
                const b = numberBubbles[i];
                const n = neurons[b.idx], ps = projS[b.idx];
                if (!n || ps < 0.2) continue;
                const px = projSx[b.idx] + b.x * ps;
                const py = projSy[b.idx] + b.y * ps;
                const lifeFrac = 1 - b.age / b.maxAge;
                const alpha = Math.min(1, lifeFrac * 1.4) * ps * n.presence * (n.formVis ?? 1);
                if (alpha < 0.02) continue;

                const color = b.kind === 'ai' ? CFG.COLOR_SIGNAL_AI : CFG.COLOR_SIGNAL_BIO;
                // shadowBlur is the single most expensive 2D-canvas op per draw;
                // a darker outer color stop gives the same legibility for ~free.
                ctx.fillStyle = rgba(color, Math.min(1, alpha * 1.1));
                ctx.fillText(b.text, px, py);
            }
        }
        ctx.textAlign = 'start';
        ctx.textBaseline = 'alphabetic';
        if (glPaint) glPaint.flush();
    }

    // ── AI neuron drawing — hexagons & nested hexagons ──
    // Corners of the body and of the smaller hexagon inside it, turned 30 degrees.
    const hexagon = (r, at) => Array.from({ length: 12 }, (_, k) =>
        (k % 2 ? Math.sin : Math.cos)(at + (k >> 1) * Math.PI / 3) * r);
    const HEX = hexagon(1, 0), HEX_IN = hexagon(0.55, Math.PI / 6);
    function drawAINeuron(n, sx, sy, ps, r, alpha) {
        const sides = 6;
        const rc = Math.cos(n.rotation), rs = Math.sin(n.rotation);

        // Outer glow halo (skipped on degraded perf — biggest fill area).
        if (perfLevel === 1) {
            const halo = ctx.createRadialGradient(sx, sy, 0, sx, sy, r * 2.2);
            halo.addColorStop(0, rgba(CFG.COLOR_AI_GLOW, alpha * 0.25));
            halo.addColorStop(1, rgba(CFG.COLOR_AI_GLOW, 0));
            ctx.fillStyle = halo;
            ctx.beginPath();
            ctx.arc(sx, sy, r * 2.2, 0, Math.PI * 2);
            ctx.fill();
        }

        // Filled hexagon body
        ctx.beginPath();
        for (let i = 0; i < sides; i++) {
            const x = sx + (rc * HEX[2 * i] - rs * HEX[2 * i + 1]) * r;
            const y = sy + (rs * HEX[2 * i] + rc * HEX[2 * i + 1]) * r;
            i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
        }
        ctx.closePath();
        ctx.fillStyle = rgba(n.color, alpha * 0.9);
        ctx.fill();

        // Crisp outer stroke
        ctx.strokeStyle = rgba(CFG.COLOR_AI_GLOW, alpha);
        ctx.lineWidth = Math.max(0.6, 0.8 * ps);
        ctx.stroke();

        if (n.subtype === 'layer') {
            // Inner hex (smaller, rotated 30°) for "layer node" look
            ctx.beginPath();
            for (let i = 0; i < sides; i++) {
                const x = sx + (rc * HEX_IN[2 * i] - rs * HEX_IN[2 * i + 1]) * r;
                const y = sy + (rs * HEX_IN[2 * i] + rc * HEX_IN[2 * i + 1]) * r;
                i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
            }
            ctx.closePath();
            ctx.strokeStyle = rgba(CFG.COLOR_AI_GLOW, alpha * 0.85);
            ctx.lineWidth = Math.max(0.5, 0.7 * ps);
            ctx.stroke();
        }

        // Center dot — pulse anchor
        ctx.fillStyle = rgba(CFG.COLOR_AI_GLOW, alpha);
        ctx.beginPath();
        ctx.arc(sx, sy, Math.max(0.8, r * 0.18), 0, Math.PI * 2);
        ctx.fill();
    }

    // ── Bio neuron drawing — soma + nucleus + dendrite tree + axon ──
    function drawBioNeuron(n, sx, sy, ps, r, alpha, pulse) {
        // Soft cell-body glow (only for larger pyramidal cells, full perf only).
        if (n.subtype === 'pyramidal' && perfLevel === 1) {
            const grd = ctx.createRadialGradient(sx, sy, 0, sx, sy, r * 3.2);
            grd.addColorStop(0, rgba(CFG.COLOR_BIO_GLOW, alpha * 0.2));
            grd.addColorStop(1, rgba(CFG.COLOR_BIO_GLOW, 0));
            ctx.fillStyle = grd;
            ctx.beginPath();
            ctx.arc(sx, sy, r * 3.2, 0, Math.PI * 2);
            ctx.fill();
        }

        // ── Dendrites (drawn first so soma sits on top of their roots) ──
        if (n.dendrites && (n.formNeurite ?? 1) > 0.06) {
            for (const d of n.dendrites) {
                const baseLen = d.length * ps * pulse * (n.formShrink ?? formShrink) * (n.formNeurite ?? 1);
                const cosA = d.cos, sinA = d.sin;
                // Unit perpendicular, for the width at the base
                const perpX = -sinA, perpY = cosA;
                const endX = sx + cosA * baseLen;
                const endY = sy + sinA * baseLen;
                // Real dendrites are thick at the soma and taper to a fine
                // tip. A stroke has one width for its whole length, so at full
                // perf the neurite is a filled spike instead; degraded perf
                // falls back to the cheaper constant-width stroke.
                if (perfLevel === 1) {
                    const halfW = Math.max(0.35, d.width * ps * 1.5);
                    ctx.fillStyle = rgba(n.color, alpha * 0.65);
                    ctx.beginPath();
                    traceNeurite(sx, sy, endX, endY, perpX, perpY, halfW);
                    ctx.fill();
                } else {
                    ctx.strokeStyle = rgba(n.color, alpha * 0.65);
                    ctx.lineWidth = Math.max(0.4, d.width * ps);
                    ctx.beginPath();
                    ctx.moveTo(sx, sy);
                    ctx.lineTo(endX, endY);
                    ctx.stroke();
                }

                // Sub-branches — skip when degraded.
                if (perfLevel < 1) continue;
                for (const b of d.branches) {
                    const bx = sx + (endX - sx) * b.fromT;
                    const by = sy + (endY - sy) * b.fromT;
                    const cLen = b.length * ps * pulse * (n.formShrink ?? formShrink) * (n.formNeurite ?? 1);
                    const childCosA = b.cos, childSinA = b.sin;
                    const childPerpX = -childSinA, childPerpY = childCosA;
                    const cEndX = bx + childCosA * cLen;
                    const cEndY = by + childSinA * cLen;
                    // Branches taper too, and start narrower than their parent
                    // so the fork reads as a smooth split rather than a joint.
                    const cHalfW = Math.max(0.25, d.width * ps * 0.95);
                    ctx.fillStyle = rgba(n.color, alpha * 0.55);
                    ctx.beginPath();
                    traceNeurite(bx, by, cEndX, cEndY, childPerpX, childPerpY, cHalfW);
                    ctx.fill();
                }
            }
        }

        // ── Axon (single long line + terminal bulb) ──
        // A junction figure fades its axons out as it forms (n.formAxon): an
        // axon runs off in whatever direction it was dealt, so on a mesh its
        // terminal bulbs landed between the wires as loose dots — the "slop"
        // the owner pointed at. The dendrites stay; they are the cell.
        const axonA = alpha * (n.formAxon ?? 1);
        if (n.axon && (n.formNeurite ?? 1) > 0.06 && axonA > 0.01) {
            const a = n.axon;
            const len = a.length * ps * pulse * (n.formShrink ?? formShrink) * (n.formNeurite ?? 1);
            const cosA = a.cos, sinA = a.sin;
            const perpX = -sinA, perpY = cosA;
            const endX = sx + cosA * len;
            const endY = sy + sinA * len;
            // The axon keeps a near-constant calibre for most of its length,
            // so it tapers far less than a dendrite — hence the tip is pulled
            // back to a stub width rather than a point.
            if (perfLevel === 1) {
                const halfW = Math.max(0.4, a.width * ps * 0.9);
                const stubX = endX - cosA * len * 0.06;
                const stubY = endY - sinA * len * 0.06;
                ctx.fillStyle = rgba(n.color, axonA * 0.55);
                ctx.beginPath();
                traceNeurite(sx, sy, stubX, stubY, perpX, perpY, halfW);
                ctx.fill();
            } else {
                ctx.strokeStyle = rgba(n.color, axonA * 0.55);
                ctx.lineWidth = Math.max(0.5, a.width * ps);
                ctx.beginPath();
                ctx.moveTo(sx, sy);
                ctx.lineTo(endX, endY);
                ctx.stroke();
            }

            // Terminal bulb (synaptic bouton)
            const bulbR = Math.max(0.6, a.terminalR * ps);
            ctx.fillStyle = rgba(CFG.COLOR_BIO_GLOW, axonA * 0.85);
            ctx.beginPath();
            ctx.arc(endX, endY, bulbR, 0, Math.PI * 2);
            ctx.fill();

            // Optional: tiny axon-terminal branches (skipped on degraded perf).
            if (perfLevel === 1 && a.terminals > 0) {
                ctx.strokeStyle = rgba(n.color, axonA * 0.45);
                ctx.lineWidth = Math.max(0.3, a.width * ps * 0.6);
                for (let i = 0; i < a.terminals; i++) {
                    const spread = (i - (a.terminals - 1) / 2) * 0.6;
                    const ta = a.angle + spread;
                    const tlen = len * 0.18;
                    const tx = endX + Math.cos(ta) * tlen;
                    const ty = endY + Math.sin(ta) * tlen;
                    ctx.beginPath();
                    ctx.moveTo(endX, endY);
                    ctx.lineTo(tx, ty);
                    ctx.stroke();
                    ctx.beginPath();
                    ctx.arc(tx, ty, bulbR * 0.6, 0, Math.PI * 2);
                    ctx.fillStyle = rgba(CFG.COLOR_BIO_GLOW, axonA * 0.7);
                    ctx.fill();
                }
            }
        }

        // ── Soma (cell body) — irregular polygon, gradient-filled ──
        if (n.soma && n.soma.length) {
            // Reused scratch array — this runs for every bio neuron every
            // frame, so it must not allocate.
            const count = n.soma.length;
            while (somaScratch.length < count) somaScratch.push({ x: 0, y: 0 });
            // Offsets are baked at creation, so this is a scale — no
            // trigonometry in the per-frame path.
            //
            // The soma has never followed formShrink: only its gradient,
            // neurites and glow did, and every figure's cell size was chosen
            // on that basis. A junction figure is the exception: its cells
            // sit on a dense mesh and have to come out smaller than a
            // whole soma, or they cover the lines they sit on. So there, and
            // only there, the outline shrinks with the rest of the cell.
            const k = ps * pulse * (formJunctionShape && n.formIdx >= 0
                ? (n.formShrink ?? formShrink) : 1);
            for (let i = 0; i < count; i++) {
                const v = n.soma[i];
                const p = somaScratch[i];
                p.x = sx + v.dx * k;
                p.y = sy + v.dy * k;
            }
            ctx.beginPath();
            traceClosed(somaScratch, count);
            // Gradient on degraded perf becomes a flat fill — visually similar
            // at this scale, far cheaper.
            if (perfLevel === 1) {
                const bodyGrd = ctx.createRadialGradient(sx, sy, 0, sx, sy, r);
                bodyGrd.addColorStop(0, rgba(CFG.COLOR_BIO_GLOW, alpha * 0.95));
                bodyGrd.addColorStop(1, rgba(n.color, alpha));
                ctx.fillStyle = bodyGrd;
            } else {
                ctx.fillStyle = rgba(n.color, alpha * 0.95);
            }
            ctx.fill();
            // Faint cell-membrane outline
            ctx.strokeStyle = rgba(n.color, alpha * 0.6);
            ctx.lineWidth = Math.max(0.4, 0.5 * ps);
            ctx.stroke();
        }

        // ── Nucleus + nucleolus inside the soma ──
        if (n.nucleus) {
            const nx = sx + n.nucleus.offX * ps;
            const ny = sy + n.nucleus.offY * ps;
            const nr = n.nucleus.r * ps * pulse;

            // Nucleus — flat fill on degraded perf.
            if (perfLevel === 1) {
                const nucGrd = ctx.createRadialGradient(nx, ny, 0, nx, ny, nr);
                nucGrd.addColorStop(0, rgba([255, 220, 250], alpha * 0.55));
                nucGrd.addColorStop(1, rgba(n.color, alpha * 0.4));
                ctx.fillStyle = nucGrd;
            } else {
                ctx.fillStyle = rgba(n.color, alpha * 0.45);
            }
            ctx.beginPath();
            ctx.arc(nx, ny, nr, 0, Math.PI * 2);
            ctx.fill();

            // Nucleolus (small dark spot inside nucleus)
            ctx.fillStyle = rgba([90, 30, 110], alpha * 0.65);
            ctx.beginPath();
            ctx.arc(nx, ny, Math.max(0.5, n.nucleus.nucleolusR * ps), 0, Math.PI * 2);
            ctx.fill();
        }
    }

    // ── Animation Loop ──
    // ── Frame scheduling: ONE loop, ever ──
    //
    // Every path that (re)starts the loop goes through schedule(), and
    // schedule() refuses while a frame is already queued. Before this, each
    // caller queued its own requestAnimationFrame, and two of them could
    // overlap with the loop that was already running:
    //
    //   - setActive(false) then setActive(true) in the same tick — the route
    //     tearing down and rebuilding the landing page — left the old frame
    //     still queued, and it saw `active` true again when it fired. Measured:
    //     57 animate calls a second, then 96 after one re-render and 102 after
    //     two, while the page fell from 57fps to 34. The canvas was being
    //     painted two and three times per displayed frame.
    //   - Hiding the tab does not drop a queued frame, it holds it. Coming back
    //     queued a second one beside it, so every tab switch could add a loop.
    //
    // Workers have requestAnimationFrame where OffscreenCanvas does; the
    // timeout is only for an engine that has neither.
    let frameQueued = false;
    const raf = typeof requestAnimationFrame === 'function'
        ? (f) => requestAnimationFrame(f)
        : (f) => setTimeout(() => f(performance.now()), 16);
    function schedule() {
        if (frameQueued || paused || !(active || visiting)) return;
        frameQueued = true;
        raf(animate);
    }

    // Wiring is rebuilt on a clock, and IMMEDIATELY whenever the figure's own
    // edge list comes or goes. It used to wait for the next frameCount % 60,
    // i.e. a full second at 60fps and two or three at the frame rates this
    // canvas actually ran at, so a figure assembled under the drifting mesh's
    // 860 proximity wires — bridges thrown right across the screen — and only
    // snapped to its own 168-300 edges well after it had arrived. That reads
    // as the graphic lagging the scroll, and it was also the most expensive
    // state there is: the figure's cells AND the full mesh's wiring at once.
    //
    // The clock counts dt (frames at 60fps), not frames, so it means the same
    // interval at any frame rate.
    let connClock = 0, wiredEdges = null;

    // ── Frame pacing: an EVEN rate beats a higher, uneven one ──
    //
    // Most Android phones refresh at 90 or 120Hz, so requestAnimationFrame
    // asks for a frame every 8-11ms. A frame that takes a little longer than
    // that is shown twice while its neighbours are shown once, and the motion
    // comes out in uneven steps: reported as a slight jitter even after the
    // frame rate itself had improved. The same happens on a 60Hz screen that
    // can hold 45fps but not 60.
    //
    // So the engine draws on every k-th vsync. THE TARGET IS 90 OR BETTER, held
    // evenly. A frame can only change on a refresh, so what that means depends on
    // the screen: 60 on 60Hz, 90 on 90Hz, 120 on 120Hz, every other refresh (120)
    // on 240Hz. A device that cannot hold it falls to the next even rate, which
    // on a 120Hz screen is 60.
    //
    // k goes up only when a device really cannot hold that: more than a third of
    // the frames late in PACE_PATIENCE windows running, ~1.2s. One bad window used
    // to be enough, so a single hiccup in a transition halved the rate for the
    // next three seconds, which is the frame drop it was meant to prevent. After a
    // clean run it tries one step back. Each try that fails within ten seconds
    // doubles the wait before the next, up to 24s, so a device on its limit stays
    // at the lower rate instead of swinging between the two.
    //
    // Motion is unaffected: every update takes dt from the frames actually
    // drawn, so a skipped vsync changes the sampling, never the speed.
    let vsync = 16.667;          // estimated display interval, ms
    const gaps = new Float32Array(60);   // the last 60 rAF intervals
    let gapAt = 0;
    let lastRaf = 0;             // previous rAF callback, drawn or skipped
    let paceK = 1;               // draw every paceK-th vsync
    let paceBase = 1;            // the k that shows PACE_FPS on this screen
    let paceBad = 0;
    let paceDrawn = 0, paceLate = 0, paceClean = 0;
    let paceRetryAt = 0, paceBackoff = 1, paceTriedAt = -1e9;
    const PACE_WINDOW = 24;      // drawn frames per verdict
    const PACE_LATE_SHARE = 0.34; // late share that counts as a bad window
    const PACE_PATIENCE = 3;     // bad windows running that step k up
    const PACE_FPS = 90;
    const PACE_MAX_MS = 34;      // never pace below ~30fps
    function resetPacing(now) {
        lastRaf = 0;
        paceDrawn = paceLate = paceClean = paceBad = 0;
        paceRetryAt = now + 2000;
    }
    // True when this vsync should be skipped rather than drawn.
    function paceSkip(now) {
        const raw = lastRaf ? now - lastRaf : 0;
        lastRaf = now;
        // The display interval is a SHORT gap, but not the shortest: that was
        // the first version, and a single odd one (a late callback, then one on
        // time) passed for a faster screen. Every frame then counted as late,
        // and a 60Hz display was paced down to 30fps for seconds with nothing
        // wrong. The tenth percentile of the last 60 needs six of them to agree.
        if (raw > 3 && raw < 50) {
            gaps[gapAt++ % 60] = raw;
            // First from ten, so a fast screen is known for one almost at once.
            if (gapAt === 10 || (gapAt >= 60 && gapAt % 30 === 0)) {
                const n = Math.min(gapAt, 60);
                vsync = gaps.slice(0, n).sort()[Math.floor(n / 10)];
                const base = Math.max(1, Math.floor(1000 / vsync / PACE_FPS + 0.1));
                if (base !== paceBase) { paceK = Math.max(1, paceK + base - paceBase); paceBase = base; }
            }
        }
        if (!lastTime) return false;
        return now - lastTime < (warmupFrames > 0 ? paceBase : paceK) * vsync - vsync * 0.5;
    }
    function paceVerdict(now, interval) {
        if (warmupFrames > 0) return;
        const target = paceK * vsync;
        if (interval > target + vsync * 0.5) paceLate++;
        if (++paceDrawn < PACE_WINDOW) return;
        const lateShare = paceLate / paceDrawn;
        paceDrawn = paceLate = 0;
        paceBad = lateShare > PACE_LATE_SHARE ? paceBad + 1 : 0;
        if (paceBad >= PACE_PATIENCE && (paceK + 1) * vsync <= PACE_MAX_MS) {
            paceBackoff = now - paceTriedAt < 10000 ? Math.min(paceBackoff * 2, 16) : 1;
            paceK++;
            paceClean = paceBad = 0;
            paceRetryAt = now + 1500 * paceBackoff;
        } else if (lateShare < 0.05) {
            paceClean++;
            if (paceK > paceBase && now > paceRetryAt) { paceK--; paceClean = 0; paceTriedAt = now; }
        } else {
            paceClean = 0;
        }
    }

    function animate(now) {
        frameQueued = false;
        if (paused || !(active || visiting)) return;
        if (!reducedMotion && paceSkip(now)) { schedule(); return; }
        const frameMs = lastTime ? now - lastTime : 16.667;
        let dt = Math.min(frameMs / 16.667, 3); // normalize to ~60fps, cap at 3
        if (!reducedMotion && lastTime) paceVerdict(now, frameMs);
        lastTime = now;
        if (!active) {
            // A visit: time comes up to speed, and runs down once left alone.
            pace += ((now < visitUntil ? 1 : 0) - pace) * Math.min(1, 0.07 * dt);
            if (now >= visitUntil && pace < 0.02) { visiting = false; return; }
            dt *= pace;
        }

        // Adaptive load shedding, in the order the costs actually rank.
        //
        // RESOLUTION FIRST. Measured at 4x CPU, forcing perfLevel 0.5 for a
        // whole scroll moved the median from 131.9ms to 133.7ms — the halos,
        // trails, bubbles and gradients it sheds are worth nothing, because
        // the page is paint-bound and they are a rounding error against the
        // 5.18 megapixels underneath them. Dropping the backing store one step
        // is worth 30-40% on its own. perfLevel is kept as a second, later
        // step; it is nearly free to keep and it does help a little once the
        // resolution floor is reached.
        //
        // 20 frames of hysteresis each way, and a step at a time, so a single
        // slow patch cannot visibly re-scale the canvas under the reader.
        // Ignore the first stretch entirely. Script parse, style resolution,
        // font swap and the first route render all land in the same window as
        // the opening frames, and they are slow for reasons that have nothing
        // to do with this canvas — but the loop read them as "this device
        // cannot cope" and cost the mesh a resolution step it then kept for
        // the whole visit. That is what made the figure look worse: not the
        // cap, a load burst being mistaken for a weak machine.
        if (warmupFrames > 0) { warmupFrames--; }
        else if (frameMs > CFG.SLOW_FRAME_MS) {
            slowFrames++; fastFrames = 0;
            // scaleMayDrop is false on a desktop — see its declaration.
            // SUSTAINED, not momentary. 8 frames was enough for a scroll-start
            // hitch or a garbage collection to cost the figure a resolution
            // step it never got back inside the same visit. Half a second of
            // genuinely bad frames is the bar now, and recovery below is
            // deliberately slower still.
            if (slowFrames > 30) {
                if (scaleMayDrop && dprStep < CFG.DPR_STEPS.length - 1) {
                    dprStep++; applyRenderScale(); slowFrames = 0;
                }
            }
        } else if (frameMs < CFG.FAST_FRAME_MS) {
            fastFrames++; slowFrames = 0;
            // Recovery is deliberately slow and in the reverse order: the
            // cheap extras come back first, and only a sustained run of
            // healthy frames buys the pixels back.
            if (fastFrames > 240 && dprStep > 0) { dprStep--; applyRenderScale(); fastFrames = 0; }
        } else {
            // CONSECUTIVE, not cumulative. Decaying by one meant a page that
            // ran at a mediocre-but-fine 25ms accumulated slow frames faster
            // than it shed them, and eventually stepped its own resolution
            // down over a long scroll even though it was never actually
            // struggling. Any frame inside the healthy band clears the count.
            slowFrames = 0;
            fastFrames = Math.max(0, fastFrames - 1);
        }

        // Phase easing runs even under reduced motion (it snaps instantly
        // there), so the landing page still shows the correct split state.
        updatePhase(dt);

        // Reduced-motion users get a (mostly) static frame: no drift, slow signals.
        if (!reducedMotion) updateNeurons(dt);

        tick += dt;
        connClock += dt;
        if (connClock >= CFG.CONN_RECALC_INTERVAL || formEdges !== wiredEdges) {
            connClock = 0;
            wiredEdges = formEdges;
            buildConnections();
            cullOrphanSignals();
        }

        if (!reducedMotion) {
            updateFocus(dt);
            updateWaves(dt);
            updateSignals(dt);
            updateNumberBubbles(dt);
        }
        render(now);

        // Throttle to ~30fps when motion is reduced (still draw, but cheaper).
        // The frame stays marked as queued across the timeout, so nothing can
        // slip a second loop in while it waits.
        if (reducedMotion) {
            frameQueued = true;
            setTimeout(() => { frameQueued = false; schedule(); }, 33);
        } else {
            schedule();
        }
    }

    // ── Engine API ──
    // What the bootstrap drives, on whichever thread the engine lives. The
    // page itself only ever sees window.NeuralBG, defined further down.
    return {
        init,
        setPhase,
        // Called by the router: true on the landing route, false everywhere
        // else. Going idle paints one last frame so the canvas keeps its
        // texture rather than blanking, then stops the loop entirely — the
        // point is to stop PAINTING, not to hide the mesh.
        setActive(on) {
            const next = !!on;
            if (next === active) return;
            active = next;
            visiting = false;
            if (active) { lastTime = 0; resetPacing(performance.now()); warmupFrames = 90; schedule(); warmShapes(250); }
            else render(performance.now());
        },
        setPaused(p) {
            paused = !!p;
            if (!paused) { lastTime = 0; resetPacing(performance.now()); schedule(); }
        },
        setTheme(dark) { darkTheme = !!dark; refreshInk(); },
        poke,
        burst,
        // A still mesh, touched: see `visiting`.
        stir(x, y, wave) {
            if (reducedMotion) return;
            if (!active) {
                const now = performance.now();
                visitUntil = Math.max(visitUntil, now + (wave ? 2600 : 1400));
                if (!visiting) { visiting = true; pace = 0; lastTime = 0; resetPacing(now); schedule(); }
            }
            if (wave) burst(x, y); else poke(x, y);
        },
        setFocus,
        grab, turnBy, say, work,
        holdSpin() { spinHeld = !spinHeld; },
        resize(w, h, ratio) {
            if (!canvas) return;
            resize(w, h, ratio);
            // Resizing clears the backing store; an idle canvas would stay
            // blank until the next route asked for a frame.
            if (!active && !visiting) render(performance.now());
        },
        phaseCount: PHASE_STOPS.length,
        painter() { return glPaint ? 'webgl' : '2d'; },
    };
}


// ════════════════════════════════════════════════════════════════════
// Off the main thread
// ════════════════════════════════════════════════════════════════════
//
// The engine draws from a dedicated Worker wherever the browser can hand it
// the canvas (transferControlToOffscreen + a 2D OffscreenCanvas context), and
// on the main thread everywhere else. Nothing about the drawing changes — it is
// the same engine, the same frame, the same pixels — only the thread it costs.
//
// Why it matters more than any single drawing saving: the page's own scroll
// work runs on the main thread too. Measured at 1440x900, dpr 2, a scroll down
// the landing page spent ~42ms of main-thread time per frame, 37 of them in the
// canvas, so the settle glide (a scrollTo per frame), the scroll -> phase
// mapping and every reveal were all queued behind a frame of drawing. That is
// the latency that reads as the page lagging the wheel. With the engine in a
// worker the main thread only maps scroll to a number and posts it.
//
// The worker is THIS file again: one fetch, already in the HTTP cache, and no
// second copy of the engine to keep in step.

if (IN_WORKER) {
    let engine = null;
    self.onmessage = (e) => {
        const m = e.data || {};
        if (m.type === 'init') {
            m.env.canvas = m.canvas;
            m.env.onFigure = (box) => self.postMessage({ type: 'figure', box });
            m.env.onWork = (job) => self.postMessage({ type: 'work', job });
            engine = createEngine(m.env);
            engine.init();
            self.postMessage({ type: 'ready', phaseCount: engine.phaseCount, painter: engine.painter() });
            return;
        }
        if (!engine) return;
        switch (m.type) {
            case 'phase':  engine.setPhase(m.p); break;
            case 'active': engine.setActive(m.on); break;
            case 'paused': engine.setPaused(m.paused); break;
            case 'theme':  engine.setTheme(m.dark); break;
            case 'resize': engine.resize(m.w, m.h, m.ratio); break;
            case 'poke':   engine.poke(m.x, m.y); break;
            case 'burst':  engine.burst(m.x, m.y); break;
            case 'stir':   engine.stir(m.x, m.y, m.wave); break;
            case 'focus':  engine.setFocus(m.area); break;
            case 'grab':   engine.grab(m.on, m.v); break;
            case 'turn':   engine.turnBy(m.a, m.b); break;
            case 'hold':   engine.holdSpin(); break;
            case 'say':    engine.say(m.shapes, m.ms); break;
            case 'work':   engine.work(m.what); break;
        }
    };
    return;
}

// ── Main thread: the bootstrap, and the page-facing API ──

// Captured now: currentScript is only set while this script first executes.
const scriptSrc = document.currentScript && document.currentScript.src;
const mqDark = window.matchMedia('(prefers-color-scheme: dark)');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function isDarkTheme() {
    const attr = document.documentElement.getAttribute('data-theme');
    return attr === 'dark' || (attr !== 'light' && mqDark.matches);
}

// ── A canvas that ignores the phone's toolbars ──
//
// On a phone the address bar slides away as you scroll down and back as you
// scroll up, and every slide fires `resize` with a new innerHeight. Each one
// re-fitted the figure to the new height (it moved and rescaled under the
// reader), reallocated the backing store, and stretched the old bitmap to the
// new CSS size for a frame until the engine caught up — mid-scroll, which is
// exactly when it was seen.
//
// So the canvas is sized to the LARGE viewport — the height with the toolbars
// retracted — from the start. When the toolbars are showing it simply runs
// under them. A height change only counts when the width changes too (a
// rotation, a real window resize) or, on a desktop, when it is not a touch
// screen's toolbar at all.
const touchScreen = window.matchMedia('(pointer: coarse)').matches;
let stableW = 0, stableH = 0;
function largeViewportHeight() {
    let lvh = 0;
    if (window.CSS && CSS.supports && CSS.supports('height', '100lvh')) {
        const probe = document.createElement('div');
        probe.style.cssText = 'position:fixed;top:0;left:0;width:0;height:100lvh;visibility:hidden;pointer-events:none';
        document.body.appendChild(probe);
        lvh = probe.getBoundingClientRect().height;
        probe.remove();
    }
    return Math.max(window.innerHeight, Math.round(lvh));
}
function viewportSize() {
    const w = window.innerWidth, h = window.innerHeight;
    if (w !== stableW || !stableH) {
        stableW = w;
        stableH = touchScreen ? largeViewportHeight() : h;
    } else if (!touchScreen || h > stableH) {
        stableH = h;
    }
    return { w: stableW, h: stableH };
}

// Set once a graphics-card painter has failed to start; see worker.onerror.
let no3d = false;

// Everything the engine used to read from window and document, read once.
function environment() {
    const size = viewportSize();
    return {
        width: size.w,
        height: size.h,
        deviceRatio: window.devicePixelRatio || 1,
        isMobile: window.matchMedia('(max-width: 768px)').matches,
        reducedMotion,
        dark: isDarkTheme(),
        no3d,
        monoFamily: (getComputedStyle(document.documentElement)
            .getPropertyValue('--font-mono') || 'monospace').trim(),
    };
}

const canOffload = !!scriptSrc
    && typeof Worker === 'function'
    && typeof HTMLCanvasElement !== 'undefined'
    && typeof HTMLCanvasElement.prototype.transferControlToOffscreen === 'function'
    && typeof OffscreenCanvasRenderingContext2D !== 'undefined';

// What the page last asked for, so whichever backend ends up drawing — or a
// fallback that replaces a worker that never started — begins in that state.
const wanted = { phase: 0, active: false };
let backend = null;

// The element's CSS size. The engine cannot set it: in a worker it holds an
// OffscreenCanvas, which has no style.
function sizeElement(el) {
    el.style.width = stableW + 'px';
    el.style.height = stableH + 'px';
}

// The first frame exists: css/style.css fades the canvas in on this.
function markReady() { document.documentElement.classList.add('mesh-ready'); }

function setFigure(box) {
    api.figure = box;
    if (api.onfigure) api.onfigure(box);
}

function setWork(job) {
    api.job = job;
    if (api.onwork) api.onwork(job);
}

function startOnMainThread(el) {
    const env = environment();
    env.canvas = el;
    env.onFigure = setFigure;
    env.onWork = setWork;
    let engine = createEngine(env);
    try { engine.init(); }
    catch (err) {
        // The painter took the canvas and could not start: a fresh one, in 2D.
        if (no3d) throw err;
        no3d = true;
        const fresh = el.cloneNode(false);
        el.replaceWith(fresh);
        env.canvas = fresh; env.no3d = true;
        engine = createEngine(env);
        engine.init();
    }
    if (wanted.phase) engine.setPhase(wanted.phase);
    engine.setActive(wanted.active);
    api.phaseCount = engine.phaseCount;
    api.painter = engine.painter();
    api.thread = 'main';
    markReady();
    return engine;
}

function startInWorker(el) {
    const worker = new Worker(scriptSrc);
    let off;
    try { off = el.transferControlToOffscreen(); }
    catch (err) { worker.terminate(); return null; }
    worker.postMessage({ type: 'init', canvas: off, env: environment() }, [off]);
    let ready = false;
    worker.onmessage = (e) => {
        if (e.data && e.data.type === 'ready') {
            ready = true; api.phaseCount = e.data.phaseCount; api.painter = e.data.painter; markReady();
        } else if (e.data && e.data.type === 'figure') setFigure(e.data.box);
        else if (e.data && e.data.type === 'work') setWork(e.data.job);
    };
    // A worker that fails to START (blocked, 404, a throw during init) has
    // already taken the canvas with it — a transferred canvas cannot be drawn
    // from this side again. A fresh element takes its place and the engine runs
    // here instead, so the mesh is never simply missing.
    worker.onerror = (e) => {
        if (ready) return;
        if (e && e.preventDefault) e.preventDefault();
        worker.terminate();
        const fresh = el.cloneNode(false);
        el.replaceWith(fresh);
        sizeElement(fresh);
        no3d = true;
        backend = startOnMainThread(fresh);
    };
    api.thread = 'worker';
    const post = (m) => worker.postMessage(m);
    return {
        setPhase(p) { post({ type: 'phase', p }); },
        setActive(on) { post({ type: 'active', on }); },
        setPaused(p) { post({ type: 'paused', paused: p }); },
        setTheme(dark) { post({ type: 'theme', dark }); },
        resize(w, h, ratio) { post({ type: 'resize', w, h, ratio }); },
        poke(x, y) { post({ type: 'poke', x, y }); },
        burst(x, y) { post({ type: 'burst', x, y }); },
        stir(x, y, wave) { post({ type: 'stir', x, y, wave }); },
        setFocus(area) { post({ type: 'focus', area }); },
        grab(on, v) { post({ type: 'grab', on, v }); },
        turnBy(a, b) { post({ type: 'turn', a, b }); },
        holdSpin() { post({ type: 'hold' }); },
        say(shapes, ms) { post({ type: 'say', shapes, ms }); },
        work(what) { post({ type: 'work', what }); },
    };
}

function start() {
    const el = document.getElementById('neural-bg');
    if (!el) return;
    viewportSize();
    sizeElement(el);
    if (canOffload) {
        try { backend = startInWorker(el); } catch (err) { backend = null; }
    }
    if (!backend) backend = startOnMainThread(document.getElementById('neural-bg'));

    let lastW = stableW, lastH = stableH, lastRatio = window.devicePixelRatio || 1;
    window.addEventListener('resize', () => {
        const { w, h } = viewportSize();
        const ratio = window.devicePixelRatio || 1;
        // A toolbar sliding lands here and changes nothing; only a real change
        // of size or ratio reaches the engine, which clears the canvas.
        if (w === lastW && h === lastH && ratio === lastRatio) return;
        lastW = w; lastH = h; lastRatio = ratio;
        const cur = document.getElementById('neural-bg');
        if (cur) sizeElement(cur);
        backend.resize(w, h, ratio);
    });
    document.addEventListener('visibilitychange', () => backend.setPaused(document.hidden));
    const pushTheme = () => backend.setTheme(isDarkTheme());
    new MutationObserver(pushTheme).observe(document.documentElement,
        { attributes: true, attributeFilter: ['data-theme'] });
    if (mqDark.addEventListener) mqDark.addEventListener('change', pushTheme);
    else if (mqDark.addListener) mqDark.addListener(pushTheme);
}

// ── Public API ──
// The landing page drives `setPhase` from scroll position; every other route
// resets to phase 0 so the mesh returns to its normal full state. The calls are
// the same whichever thread draws; in a worker they are posted, not run.
const api = window.NeuralBG = {
    setPhase(p) {
        wanted.phase = p;
        if (backend) backend.setPhase(p);
    },
    reset() {
        wanted.phase = 0;
        if (backend) backend.setPhase(0);
    },
    setActive(on) {
        wanted.active = !!on;
        if (backend) backend.setActive(!!on);
    },
    // Make cells fire: the one nearest a viewport point, or — until cleared
    // with null — those in part of the held figure. See Stimulus.
    poke(x, y) { if (backend) backend.poke(x, y); },
    // A wave of firing out from a point.
    burst(x, y) { if (backend) backend.burst(x, y); },
    // Either of those on a page where the mesh stands still: it runs, then slows to a stop.
    stir(x, y, wave) { if (backend) backend.stir(x, y, !!wave); },
    focus(area) { if (backend) backend.setFocus(area || null); },
    // The figure on screen, as a box in viewport px, or null; `onfigure` hears
    // when that changes. Take hold of it, turn it (radians about its upright
    // axis, and toward the viewer), let go; or stop and start its spin.
    figure: null,
    onfigure: null,
    grab(on, v) { if (backend) backend.grab(!!on, v || 0); },
    turnBy(a, b) { if (backend) backend.turnBy(a, b || 0); },
    holdSpin() { if (backend) backend.holdSpin(); },
    // The face: move the mouth through one word, a letter for each shape it makes
    // (Pure.mouthShapes), in so many ms.
    say(shapes, ms) { if (backend) backend.say(shapes, ms); },
    // The arm: 'stop', 'go' or 'undo'. `job` is what it has done, and `onwork` hears
    // when that changes: { moved, held, stopped, undoing }, or null before it starts.
    work(what) { if (backend) backend.work(what); },
    job: null,
    onwork: null,
    // Filled in once an engine exists; nothing in the page reads it.
    phaseCount: undefined,
    reducedMotion,
    // 'worker' or 'main' — which thread is drawing. For diagnostics and tests.
    thread: null,
    // 'webgl' or '2d' — which painter it has. Also for diagnostics and tests.
    painter: null,
};

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
} else {
    start();
}
})();
