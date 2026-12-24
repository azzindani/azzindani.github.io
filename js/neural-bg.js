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
        // turning before there is enough of it assembled to see. At rest the
        // angle is exactly 0 and nothing moves.
        TURN: 0.75,
        TURN_EASE: 0.052,
        // How far into a stage's own scroll range the figure is square on. Under
        // the ~0.38 a phone's tall stage rests at, and the 0.5 a desktop's does.
        TURN_REST: 0.36,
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
        // for the biggest mesh (the arm, 538) with no large cell on it at all.
        // Radius in px on the figure and adrift; on the figure never more than
        // SMALL_FIT of the shortest wire that meets it, or the eyes fill in.
        SMALL_COUNT: 540,
        SMALL_R: 4.2,
        SMALL_R_MIN: 1.3,
        SMALL_FIT: 0.34,
        SMALL_R_FREE: 1.5,
        SMALL_ALPHA_FREE: 0.42,
        SMALL_HOT: 20,            // ticks a cell stays lit after a signal passes it
        // A junction figure HOLDS STILL once it has formed. It used to float —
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
        '777788887887000560506667777777550400005550000000000555566777000007800050000000000000705500000' +
        '000000000000000007775650006560006660007770867606666777650787607800777566000000770777777666066' +
        '560500000888000066888800076778870000077655505656550000555500000666606666505666660000000005650' +
        '005888888555588888998888888888888888888888888898906089988877778888888999988888887778886666888' +
        '780807888888888899999888888888888666888888899999999999888888888887777888666888888707099988889' +
        '899899889999880855599988888888887870888555000777777777777777766658778788878777888888888888855' +
        '588899977888880000998888999888888989888888888440488888889988888888888888900008877888887878778' +
        '878898777777889888888777777777888888888767888787788888888866687777780886708888888888888776608' +
        '887888878888866568888888888808888999888888888788888555508888877880000888888888800000000000000' +
        '065676600008787888888855505500000000065666676077770000000506666500065500007777666665600000008' +
        '888000666666656000006767766660067555000776000666666660008878000667777777766666688866666666000' +
        '0886770000070087770008880077066770057000';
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
        '73.4 42.4 11.3 26.7 61.5 14.3 30.4 10.4 52.4 93.5 40 37.6 71.7 30.1 70.2 12.5 55 91.1 30.9 ' +
        '69.1 10.7 63.7 70.7 62.7 12 48.5 70.5 25.1 18.6 17.7 56.3 85.6 57 58.1 6.1 32.2 12.4 26.9 ' +
        '13.4 5.2 44.1 64.6 69 63.3 65.3 54.6 63.7 6.4 49.1 72.2 10.5 45.2 7.8 37.5 72.3 10.9 55.9 ' +
        '9.1 32.2 95.1 44.8 86.1 67.7 85.5 70.8 86.9 60.6 74.1 14.8 57.6 1.8 43.8 11 82.4 16.6 61.3 ' +
        '68.9 55.7 8.3 39.9 8.3 15.3 27 89.2 24.3 84.9 17.4 76.7 12.2 72.1 6.8 63.1 75.1 59.6 65.2 ' +
        '48.3 3.5 33.9 10.5 23.4 17.7 17.8 22.7 15.4 23.6 6.6 53.7 95.6 51.8 80 12.8 45.5 73.7 46.1 ' +
        '8.1 94.9 35.8 34.8 70.6 7.7 34.9 91.5 64.1 92.1 32.8 64.2 10.2 37.9 73.9 40.8 10.1 31.7 ' +
        '71.6 27.1 14.5 19.9 18.4 92 56.4 70.6 79.8 75.7 9.9 64.8 4.4 61 62.2 51.9 66.9 23.2 58.6 ' +
        '24.5 17.5 11.3 55.4 10.4 30.8 91 67.4 90.9 31.1 85.7 75.2 68.1 4.7 37.6 11 6.8 40.5 4.3 ' +
        '50.3 5.8 47.2 91.2 61.4 90.3 27 88.3 19.9 62.6 71.2 60.3 3.4 57.3 61.1 43.2 6.3 27.5 67.7 ' +
        '27.6 59.6 33.7 11 15.6 22 8.3 28.4 4.4 38.5 99.2 42.4 77.8 9.9 75.5 5.7 70.5 7.5 63.1 7.1 ' +
        '35.9 72.6 76.7 80.9 26.1 11.8 20.1 56.1 15.9 56.2 69.4 3.9 46.9 4.9 40.5 4.9 5.2 34.4 82.6 ' +
        '16.5 64.1 7.2 56.1 5.7 53.4 3.9 25.6 59 22.2 14.2 11.3 25.2 4 50.5 4.6 37.2 93.3 28 93 24.7 ' +
        '61.2 5.4 35.8 6.7 19.8 19.3 5.9 55.7 4 54.6 5.7 31.2 96.9 54.5 89.6 20.7 87.7 17 85.2 16.1 ' +
        '64.8 2.5 61.8 73.2 51.3 3.1 29 8.3 14 19.7 78.1 12 58.8 68.7 99.2 49 88.7 72.5 79.4 79.9 ' +
        '72.4 3.4 60.2 0.8 57.2 62.2 31.5 60 18.5 16.4 72.5 80.8 58.8 65.2 46.3 2.1 42.6 2.9 12.3 ' +
        '22.9 9.9 25.4 2.5 39.2 100 39.8 89.7 57.3 93.1 63.9 92.2 59.9 83.8 12.5 57.8 3 7.3 28.6 ' +
        '84.2 16.3 63.7 77.2 64.9 0.3 59.7 70.1 35.2 6.5 32.9 9.2 16.9 57.5 9.3 28.5 99.5 50.1 95.5 ' +
        '30 85.7 75.4 54.2 1.4 22 59.6 19 17.4 84.6 12.9 28.4 8.7 22.1 61.7 1.3 49.4 90.6 69.8 80.3 ' +
        '8.3 38.4 6.5 25.8 13 15.3 17.5 11.6 57.3 96.1 55.9 87.5 20.7 74.2 5 71 3.2 24 13.2 11.2 ' +
        '61.6 2.8 44.9 1.2 43.3 90.2 56.7 67.4 82.1 4.7 58 3.8 54 74.3 7.8 66.4 3.9 39.4 3.7 25.1 ' +
        '10.1 18.6 13.7 3.2 34.9 0.8 40.4 32.3 6.6 14 17.2 3.2 31.7 92.1 25.2 60.7 71.1 58.1 73.5 ' +
        '60.7 0.5 50.2 1.6 28.2 61.1 9.5 21.4 0.9 45.4 74.3 81.4 54 72.2 95.3 30.9 65.6 79.3 5.3 28 ' +
        '2.7 36.6 66.6 3.7 56.4 1.1 16 62.3 61 76.5 50.5 68.2 29.6 61 25.5 10 2.7 54.5 69.1 80.2 ' +
        '69.8 84.2 59.8 79 24.6 62.5 7.8 60.7 64.8 85.4 57.5 73.5 59.2 78 50.8 69.1 19 62.8 10.1 ' +
        '61.1 18.1 14 3.4 55.1 25.2 10.1 84.5 12.6 63.6 84 39.2 3.8 1.4 41.5 29 8.3 4.8 28.6 98 35.7 ' +
        '92.8 62.2 55.4 1 20.7 63.4 9.1 22 5.7 59.8 1.4 47.5 90.6 21.5 99.9 48.9 95.6 30.3 60.8 0 ' +
        '10.4 61.6 1 50.5 55.2 73.1 14.1 17.2 46.2 2.1 86 75.2 80.4 8.7 99.8 38.8 93.4 27.7 64.8 0.3 ' +
        '54.7 1.1 0 43.9 95.3 29.6 92.2 66 92.2 60.3 41.7 3 90.6 70.2 57.3 2.1 90.8 21.9 88.5 19.6 ' +
        '79.5 79.6 35.6 72.4 83.3 77.7 42.9 73.8 28.4 69.4 37.8 73.9 31.5 71.2 31.7 71.3 48.6 70.3 ' +
        '45.6 73.7 27.1 66.5 54.7 63.9 42.5 73.9';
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
        '67 52 58 52 68 52 75 52 80 53 81 53 172 54 60 55 60 55 61 56 67 56 99 57 92 57 134 58 68 59 ' +
        '69 59 77 59 81 59 82 59 86 59 123 59 124 60 61 60 78 61 62 61 63 61 78 61 79 62 63 62 74 62 ' +
        '78 62 135 62 136 63 74 63 79 63 94 63 104 63 106 64 65 64 71 64 84 64 89 65 66 65 89 66 67 ' +
        '66 89 66 111 66 130 67 72 67 91 67 99 67 111 68 75 68 85 68 113 69 77 70 71 70 88 70 97 70 ' +
        '129 71 84 71 88 71 109 72 91 72 111 72 132 72 194 73 97 73 133 73 134 74 83 74 94 74 95 74 ' +
        '135 75 80 75 113 75 147 75 157 76 80 76 101 76 122 76 148 77 82 77 87 78 136 79 104 79 115 ' +
        '80 148 80 157 81 86 81 121 81 172 82 87 82 103 82 124 83 95 83 96 83 117 83 135 84 89 84 ' +
        '109 84 110 84 141 85 113 85 119 85 120 86 121 86 123 86 173 87 103 87 136 87 167 88 109 88 ' +
        '127 88 129 89 128 89 130 89 141 89 144 89 170 90 98 90 112 90 142 90 171 90 178 90 237 91 ' +
        '99 91 119 91 132 91 163 92 100 92 172 92 217 93 104 93 105 93 106 93 137 93 143 93 160 94 ' +
        '95 94 106 94 140 95 96 95 140 96 107 96 108 96 117 96 126 96 140 96 161 97 129 97 133 97 ' +
        '184 98 112 98 118 98 133 98 171 98 184 98 186 99 119 100 172 100 217 101 102 101 122 101 ' +
        '165 102 115 102 116 102 165 102 166 103 124 103 167 103 174 103 189 104 105 104 106 104 115 ' +
        '104 125 105 125 105 160 106 139 106 140 106 143 107 126 107 138 107 161 107 168 107 191 108 ' +
        '140 108 161 108 192 109 110 109 127 109 176 110 128 110 141 110 176 110 209 110 234 111 130 ' +
        '111 145 111 194 112 118 112 131 112 142 113 114 113 120 113 147 114 120 114 147 114 196 114 ' +
        '221 115 116 115 125 116 125 116 159 116 166 117 126 117 135 117 149 117 153 118 131 118 164 ' +
        '118 186 118 226 120 196 120 216 121 172 121 173 121 188 121 210 122 148 122 158 122 165 122 ' +
        '205 123 124 123 173 123 174 124 174 125 152 125 159 125 160 126 153 126 168 127 129 127 176 ' +
        '127 177 128 141 128 144 128 209 128 213 129 177 129 184 130 145 130 170 130 202 130 247 131 ' +
        '142 131 146 131 164 131 185 132 163 132 194 133 134 133 184 133 186 134 155 134 186 134 277 ' +
        '135 136 135 149 135 150 136 150 136 151 136 167 137 143 137 160 137 200 138 161 138 169 138 ' +
        '191 139 140 139 143 139 154 139 181 139 207 140 154 140 192 142 146 142 162 142 178 142 235 ' +
        '142 236 143 181 143 200 144 170 144 213 144 246 145 194 145 202 146 162 146 185 146 195 146 ' +
        '201 147 157 147 187 147 221 148 157 148 180 148 205 149 150 149 151 149 153 150 151 151 153 ' +
        '151 167 151 168 151 190 151 199 152 159 152 160 152 198 152 218 153 168 154 192 154 207 154 ' +
        '233 156 277 157 180 157 187 157 197 158 165 158 166 158 205 158 244 159 166 159 198 159 222 ' +
        '160 200 160 218 161 169 161 182 161 183 161 192 162 193 162 201 162 236 163 214 163 229 164 ' +
        '185 164 215 164 225 164 226 165 166 166 222 166 244 166 253 167 189 167 190 167 206 168 191 ' +
        '168 199 169 175 169 183 169 191 169 208 169 212 170 246 170 247 171 184 171 220 171 237 172 ' +
        '188 172 204 172 217 173 174 173 210 173 211 173 270 174 189 174 211 175 183 175 208 175 224 ' +
        '175 228 176 177 176 234 176 258 176 273 177 184 177 220 177 273 178 235 178 237 178 265 178 ' +
        '291 179 203 179 214 180 197 180 205 181 200 181 207 181 245 181 255 182 183 182 192 182 224 ' +
        '182 233 182 288 183 224 184 220 185 195 185 215 185 250 186 226 186 277 187 197 187 221 187 ' +
        '321 188 204 188 210 188 231 189 206 189 211 190 199 190 206 190 279 190 299 191 199 191 212 ' +
        '192 233 193 201 193 236 193 285 193 310 194 202 195 201 195 250 195 274 196 216 196 221 196 ' +
        '267 196 295 197 205 197 230 197 252 197 261 197 321 198 218 198 222 198 223 199 279 199 312 ' +
        '200 218 200 254 200 255 200 272 201 274 201 310 202 241 202 247 203 214 203 216 203 267 203 ' +
        '276 203 286 204 217 204 231 204 260 205 230 205 240 205 244 206 211 206 298 207 233 207 245 ' +
        '208 212 208 228 208 232 208 257 209 213 209 234 209 262 209 266 209 304 210 231 210 270 211 ' +
        '270 211 298 212 219 212 232 213 246 213 266 214 229 214 249 214 286 215 225 215 250 215 294 ' +
        '216 267 217 260 218 223 218 254 219 232 220 237 220 273 220 291 220 362 221 239 221 243 221 ' +
        '295 222 223 222 253 223 253 223 254 224 228 224 288 224 289 225 226 225 242 225 294 225 345 ' +
        '226 242 226 251 226 277 227 277 227 278 228 257 228 289 229 249 229 275 231 268 231 270 232 ' +
        '257 232 313 233 245 233 264 233 282 233 288 234 258 234 304 234 346 235 236 235 265 235 283 ' +
        '236 283 236 285 237 291 238 275 239 243 239 295 239 320 239 350 239 417 240 244 241 247 241 ' +
        '259 241 318 241 365 242 251 242 351 242 355 243 320 243 321 244 253 245 255 245 256 245 282 ' +
        '245 302 245 324 246 247 246 266 246 292 248 259 248 275 248 305 249 275 249 286 249 306 250 ' +
        '274 250 294 250 340 250 369 251 277 251 296 251 351 252 261 252 315 252 321 252 341 254 272 ' +
        '255 256 255 272 256 272 256 301 256 324 257 281 257 289 257 332 258 273 258 335 258 346 259 ' +
        '305 259 365 260 268 260 278 261 297 261 315 262 266 262 304 262 361 262 377 263 268 263 270 ' +
        '264 288 264 303 264 317 264 334 265 283 265 291 265 363 265 364 266 284 266 292 266 377 267 ' +
        '276 267 295 267 308 268 309 269 297 269 330 270 309 271 311 272 301 273 335 273 362 273 392 ' +
        '274 310 274 354 274 369 275 305 275 306 276 286 276 308 276 314 279 299 280 311 280 323 281 ' +
        '332 282 302 282 334 283 285 283 347 283 363 283 386 284 327 284 377 285 310 285 347 285 348 ' +
        '285 378 286 307 286 314 287 330 288 303 288 398 289 290 289 325 289 332 289 333 290 398 291 ' +
        '362 291 364 292 293 292 327 292 328 293 328 293 336 293 337 293 338 294 340 294 345 295 308 ' +
        '295 329 295 350 297 315 297 316 297 330 297 356 297 357 300 311 300 330 301 324 301 331 301 ' +
        '343 301 358 301 359 302 324 302 334 302 359 302 367 303 317 303 326 303 360 303 398 303 399 ' +
        '304 346 304 361 304 376 305 306 305 344 305 365 305 387 306 387 307 349 308 319 308 329 310 ' +
        '348 311 323 311 330 311 342 311 396 312 380 313 332 313 380 313 391 314 339 314 349 315 356 ' +
        '316 330 316 357 316 372 316 388 317 326 317 334 317 409 318 338 318 365 318 368 319 339 320 ' +
        '321 320 379 321 341 321 379 322 380 323 331 323 353 324 359 325 333 325 385 325 398 325 403 ' +
        '326 360 326 409 327 328 327 377 327 414 327 424 328 336 329 339 329 350 330 342 330 372 330 ' +
        '373 331 343 331 353 332 333 332 391 332 402 333 402 333 403 334 367 334 409 335 346 335 376 ' +
        '335 392 336 337 337 338 337 393 339 349 339 350 339 370 340 345 340 369 340 371 341 379 341 ' +
        '418 342 383 342 396 343 353 343 358 343 390 344 365 344 387 345 355 345 371 345 423 345 432 ' +
        '346 376 347 378 347 386 348 354 348 378 349 370 349 394 349 395 349 404 349 405 350 370 350 ' +
        '417 351 355 352 380 353 390 353 396 353 407 353 408 354 369 354 401 354 422 355 432 356 357 ' +
        '356 418 357 388 357 406 358 359 358 390 358 412 358 420 359 367 359 375 359 420 360 399 360 ' +
        '409 360 410 361 376 361 377 362 364 362 392 362 400 363 364 363 386 364 400 365 368 365 382 ' +
        '365 387 366 379 366 429 367 409 367 413 367 420 367 426 368 382 369 401 370 405 370 417 370 ' +
        '428 371 416 371 423 372 406 372 411 374 380 374 391 374 397 379 418 379 429 380 384 380 397 ' +
        '380 419 381 408 382 387 383 396 383 407 383 411 383 434 384 397 384 419 384 433 384 439 385 ' +
        '398 385 403 385 421 385 435 388 406 389 407 390 408 390 412 391 397 391 402 396 407 397 402 ' +
        '397 430 397 439 397 440 398 399 398 421 399 410 399 421 401 422 402 403 402 435 402 440 403 ' +
        '435 406 411 407 408 408 412 409 410 409 413 409 427 410 421 411 434 412 420 413 426 413 427 ' +
        '415 416 415 431 416 423 416 431 416 438 416 442 418 429 420 426 423 432 423 442 423 444 423 ' +
        '469 425 431 425 441 430 439 430 445 431 438 431 441 432 444 436 437 437 441 438 441 438 442 ' +
        '438 443 438 451 439 445 441 451 442 443 442 469 445 459 446 459 447 449 447 470 448 468 449 ' +
        '454 450 473 452 482 453 478 455 460 456 474 457 481 458 477 461 467 462 468 462 478 463 485 ' +
        '464 474 465 475 466 476 466 484 471 482 472 489 474 479 475 479 480 483 485 486 487 489 488 ' +
        '492 490 492 491 493 491 494 491 497 495 496 496 498 496 499';
    const BRAIN_MESH_D =
        '99999999999999989999999999999999989999999999999999999999999998989999999898999998998998999999' +
        '88888999998989999999998888888888889888888888888888888888888887888888888888888888888888888888' +
        '89888988888888888888888888888888888888888888888888888788888888888888778778778888777777778887' +
        '87787888888888777777787887777777777777777777887777777887877778778777777777777777777777777777' +
        '77778777777777777666777777777777777777877777776677777777777777777777776677776677777677777677' +
        '77777767777777777777777776676777677677777777776677667776666666666666776776666676666666777777' +
        '77776676677777667666666666766666667666666666656676666666666666666666665566666665665666666666' +
        '66656666656666666666666666655566656665666665666666655565665565565546666666666665655555565556' +
        '65544435555555555565555555555555555565555545555555555555555555544555555554455555555555555554' +
        '55555555555555444455545545555555555444445545445554455554445444545554444444444454444554444444' +
        '44444444454544544445444443344444444444444444444344444444444444444334444443343434444334434434' +
        '34433443444344444344443343333433333334433344433433333334433333334333334443333333333333333333' +
        '333233322233323322222222222221112111111111111111111111111111111';
    const BRAIN_MESH_Z =
        '39 40 38 39 38 39 39 39 39 40 39 38 38 38 39 37 39 37 38 37 38 39 37 37 38 36 37 38 39 38 ' +
        '36 36 37 36 36 37 36 36 36 34 36 35 33 33 35 34 34 36 36 37 37 37 35 35 34 36 36 34 35 35 ' +
        '34 34 34 34 33 33 33 35 33 35 33 32 31 32 33 30 31 33 31 32 31 33 32 33 31 30 33 32 31 31 ' +
        '31 28 32 31 33 32 31 33 29 31 30 31 29 30 29 31 30 31 28 29 26 32 31 31 29 30 30 31 28 28 ' +
        '27 28 28 30 30 29 32 29 26 30 27 29 26 29 29 31 31 26 28 29 28 28 29 28 26 28 28 29 28 26 ' +
        '28 26 25 29 27 26 24 25 23 27 27 28 26 25 25 24 23 28 29 28 26 26 32 27 27 25 24 25 26 26 ' +
        '25 23 21 24 27 26 25 24 26 26 23 26 25 21 23 24 23 23 23 23 23 22 22 22 24 23 23 24 25 20 ' +
        '24 21 24 21 25 23 23 25 24 20 21 22 22 18 20 17 23 19 23 22 21 22 21 20 20 23 23 24 19 11 ' +
        '19 18 19 20 18 20 19 18 18 17 18 19 16 18 19 21 18 20 18 19 18 17 17 17 16 15 18 19 18 15 ' +
        '19 15 17 19 17 20 16 21 20 20 17 17 17 16 16 18 17 14 18 18 17 17 17 15 16 15 15 16 18 17 ' +
        '17 15 14 17 12 14 12 14 15 13 16 13 19 15 12 13 14 14 13 12 14 17 14 14 16 13 11 9 9 11 13 ' +
        '14 14 12 14 13 12 9 13 12 13 12 10 12 12 11 13 13 13 10 8 11 11 11 11 13 9 10 10 10 11 8 15 ' +
        '10 12 12 7 8 7 12 8 9 8 8 11 10 8 10 8 9 11 8 6 8 8 11 7 7 8 8 8 10 9 6 6 6 10 5 15 11 6 7 ' +
        '7 6 8 6 4 4 4 8 6 5 4 4 5 4 4 5 5 7 5 4 5 4 4 5 5 2 2 3 3 5 5 3 3 3 3 2 2 3 2 2 0 -2 -2 0 ' +
        '-1 -4 -2 -3 -6 -2 -5 -3 -3 -5 -5 -6 -3 -2 -6 -4 -2 -5 -7 -5 -5 -5 -7 -4 -5 -10 -8 -7 -7 -9 ' +
        '-9 -8 -7 -9 -12 -12 -10 -9 -10 -12 -15 -12 -13 -14 -15 -18 -17 -18 -21 -25 -19 -21 -21 -25';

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
        '44.9 96.4 37.6 98.3 27.6 99.3 16.9 99.1 7.6 97.8 1.6 95.6 0 93.1 3.2 90.6 10.5 88.7 20.4 ' +
        '87.7 31.1 87.9 40.4 89.2 46.4 91.4 48 93.9 44.9 93.1 37.6 95 27.6 95.9 16.9 95.7 7.6 94.4 ' +
        '1.6 92.3 0 89.7 3.2 87.3 10.5 85.4 20.4 84.4 31.1 84.6 40.4 85.9 46.4 88 48 90.6 41.2 92.6 ' +
        '35.2 94.1 27 94.9 18.2 94.7 10.6 93.7 5.6 91.9 4.3 89.8 6.9 87.8 12.9 86.2 21.1 85.4 29.9 ' +
        '85.6 37.5 86.7 42.4 88.4 43.8 90.5 38.9 88.9 33.7 90.3 26.6 91 19 90.8 12.3 89.9 8 88.4 6.9 ' +
        '86.5 9.1 84.8 14.3 83.4 21.5 82.7 29.1 82.9 35.7 83.8 40 85.3 41.2 87.1 36.7 74.4 32.3 75.6 ' +
        '26.2 76.1 19.7 76 14.1 75.2 10.4 73.9 9.4 72.4 11.4 70.9 15.8 69.7 21.8 69.1 28.3 69.3 34 ' +
        '70 37.6 71.3 38.6 72.9 39.7 74.8 34.2 76.3 26.7 77 18.7 76.8 11.7 75.8 7.2 74.2 6 72.3 8.4 ' +
        '70.5 13.8 69 21.3 68.3 29.3 68.5 36.3 69.4 40.8 71 42 73 39.7 70.7 34.2 72.1 26.7 72.8 18.7 ' +
        '72.6 11.7 71.7 7.2 70.1 6 68.1 8.4 66.3 13.8 64.9 21.3 64.1 29.3 64.3 36.3 65.3 40.8 66.9 ' +
        '42 68.8 31.5 69.5 28.9 70.2 25.3 70.5 21.5 70.5 18.2 70 16 69.2 15.4 68.3 16.6 67.4 19.2 ' +
        '66.7 22.7 66.4 26.6 66.5 29.9 66.9 32 67.7 32.6 68.6 24 68.5 31.7 53.6 36.4 54.2 36 51.9 ' +
        '34.7 49.8 32.7 48.5 30.6 48.2 28.7 49 27.4 50.7 26.9 52.9 27.4 55.3 28.7 57.3 30.6 58.6 ' +
        '32.7 58.9 34.7 58.2 36 56.5 35.2 54.7 34.8 52.4 33.4 50.3 31.5 49 29.4 48.7 27.5 49.5 26.2 ' +
        '51.2 25.7 53.4 26.2 55.8 27.5 57.8 29.4 59.1 31.5 59.4 33.4 58.7 34.8 57 41.7 55.6 40.5 50 ' +
        '37.4 45.3 33 42.2 28 41.5 23.5 43.3 20.4 47.2 19.3 52.5 20.4 58.1 23.5 62.9 28 65.9 33 66.6 ' +
        '37.4 64.8 40.5 60.9 35.2 58.3 34.1 52.8 31 48 26.5 44.9 21.5 44.2 17.1 46 14 49.9 12.8 55.2 ' +
        '14 60.8 17.1 65.6 21.5 68.6 26.5 69.3 31 67.5 34.1 63.6 28.7 61 27.6 55.5 24.5 50.7 20.1 ' +
        '47.6 15.1 46.9 10.6 48.7 7.5 52.6 6.4 57.9 7.5 63.5 10.6 68.3 15.1 71.3 20.1 72 24.5 70.2 ' +
        '27.6 66.3 22.3 60.2 21.9 57.8 20.5 55.7 18.6 54.4 16.5 54.1 14.6 54.9 13.3 56.6 12.8 58.8 ' +
        '13.3 61.2 14.6 63.2 16.5 64.5 18.6 64.8 20.5 64.1 21.9 62.4 21.1 60.7 20.7 58.3 19.3 56.2 ' +
        '17.4 54.9 15.3 54.6 13.4 55.4 12.1 57.1 11.6 59.3 12.1 61.7 13.4 63.8 15.3 65 17.4 65.3 ' +
        '19.3 64.6 20.7 62.9 16.4 60 16.4 47.8 19.3 50 27.9 54.5 31.1 55.2 35.7 53.7 36.2 52.3 33.4 ' +
        '50.1 24.8 45.6 21.6 44.9 17 46.4 19.1 37.9 22.2 40.2 31.4 45 34.8 45.8 39.6 44.2 40.2 42.7 ' +
        '37.1 40.4 27.9 35.6 24.5 34.8 19.6 36.4 23.3 27.6 26.2 29.8 34.7 34.3 37.9 35 42.6 33.4 ' +
        '43.1 32 40.2 29.9 31.6 25.4 28.5 24.7 23.8 26.2 27.3 18.9 29.8 20.9 37.5 24.9 40.4 25.5 ' +
        '44.7 24 45.3 22.8 42.7 20.8 35 16.8 32.1 16.2 27.8 17.6 29.7 13.8 32.1 15.6 39.1 19.3 41.8 ' +
        '19.9 45.8 18.5 46.4 17.3 44 15.6 36.9 11.9 34.3 11.3 30.3 12.7 45.7 9.2 49.6 9.7 49 7.5 ' +
        '47.6 5.7 45.7 4.8 43.7 5.1 42.3 6.5 41.8 8.6 42.3 10.9 43.7 12.7 45.7 13.5 47.6 13.2 49 ' +
        '11.8 48.4 10.2 47.8 8 46.4 6.2 44.5 5.3 42.5 5.7 41.1 7 40.6 9.1 41.1 11.4 42.5 13.2 44.5 ' +
        '14 46.4 13.7 47.8 12.3 53.1 10.9 52 5.9 48.8 1.9 44.5 0 40.2 0.7 37 3.8 35.8 8.5 37 13.5 ' +
        '40.2 17.5 44.5 19.4 48.8 18.7 52 15.6 48 13.1 46.8 8.1 43.6 4.1 39.3 2.2 35 2.9 31.8 6 30.7 ' +
        '10.6 31.8 15.6 35 19.6 39.3 21.5 43.6 20.8 46.8 17.7 42.8 15.2 41.6 10.2 38.5 6.2 34.2 4.3 ' +
        '29.8 5 26.7 8.1 25.5 12.8 26.7 17.8 29.8 21.8 34.2 23.7 38.5 23 41.6 19.9 38 14.6 37.5 12.3 ' +
        '36.1 10.5 34.2 9.7 32.2 10 30.8 11.4 30.3 13.5 30.8 15.7 32.2 17.5 34.2 18.4 36.1 18 37.5 ' +
        '16.6 36.8 15.1 36.3 12.8 34.9 11 32.9 10.2 31 10.5 29.6 11.9 29.1 14 29.6 16.2 31 18 32.9 ' +
        '18.9 34.9 18.5 36.3 17.2 32.9 14.5 42.1 8.1 41.2 11.7 40.6 19.7 41.4 21.3 45.2 20.1 46.9 ' +
        '18.2 47.8 14.7 48.4 6.7 47.6 5 43.8 6.3 51.9 11.1 51.1 14.3 50.5 21.6 51.3 23.1 54.8 21.9 ' +
        '56.4 20.3 57.2 17 57.7 9.7 57 8.2 53.5 9.4 63.9 14.7 63.2 17.6 62.8 24 63.4 25.3 66.6 24.2 ' +
        '68 22.8 68.8 19.9 69.2 13.4 68.6 12.1 65.4 13.2 76 18.3 75.4 20.8 75 26.4 75.6 27.5 78.4 ' +
        '26.5 79.7 25.2 80.3 22.7 80.7 17.2 80.1 16.1 77.3 17 87.5 20.7 90.3 21.1 89.7 19.2 88.3 ' +
        '17.9 86.6 17.6 85.2 18.6 84.6 20.4 85.2 22.3 86.6 23.6 88.3 23.9 89.7 22.9 89.1 21.6 88.5 ' +
        '19.7 87.1 18.4 85.4 18.1 84 19.1 83.4 20.9 84 22.8 85.4 24.1 87.1 24.4 88.5 23.4 92.2 22.1 ' +
        '91.1 18 88.1 15.2 84.4 14.6 81.4 16.7 80.3 20.4 81.4 24.5 84.4 27.3 88.1 27.9 91.1 25.9 ' +
        '88.3 23.7 87.1 19.7 84.1 16.8 80.5 16.3 77.5 18.3 76.3 22.1 77.5 26.2 80.5 29 84.1 29.5 ' +
        '87.1 27.5 84.3 25.4 83.2 21.3 80.2 18.5 76.5 18 73.5 20 72.4 23.7 73.5 27.8 76.5 30.7 80.2 ' +
        '31.2 83.2 29.2 81.2 25 80.6 23 79.2 21.7 77.5 21.4 76 22.4 75.5 24.2 76 26.1 77.5 27.5 79.2 ' +
        '27.7 80.6 26.8 80 25.5 79.4 23.5 78 22.2 76.3 21.9 74.8 22.9 74.3 24.7 74.8 26.6 76.3 28 78 ' +
        '28.2 79.4 27.3 77.1 25.1 87.5 25.3 85.5 26.1 83 27.3 80.9 28.2 80 28.7 80.6 28.4 82.6 27.6 ' +
        '85.1 26.4 87.2 25.5 88.1 25 89.2 29.2 87.2 30.1 84.7 31.2 82.6 32.1 81.7 32.6 82.4 32.3 ' +
        '84.3 31.5 86.9 30.4 89 29.4 89.9 29 90.5 28.6 87.8 29.8 84.3 31.3 81.4 32.7 80.1 33.3 81.1 ' +
        '32.9 83.8 31.8 87.3 30.2 90.2 28.9 91.4 28.3 91.6 31 88.9 32.1 85.4 33.7 82.4 35 81.2 35.6 ' +
        '82.1 35.3 84.8 34.1 88.3 32.6 91.3 31.2 92.5 30.6 91.4 31 78.2 37 82.3 35.3 95.5 29.3 93.5 ' +
        '35.7 80.3 41.7 84.4 40 97.6 34 88.9 37.8 93.7 35.7 93.5 35.7 90.9 36.9 93.8 35.7 96.5 34.5 ' +
        '97.4 44.3 95.1 45.4 97.6 44.3 100 43.2 97.3 50.4 96 50.2 97.6 49.6 98.9 49.8 97.5 50 84.2 ' +
        '40 84.1 40 81.4 41.2 84.4 40 87 38.8 87.9 48.7 85.6 49.7 88.2 48.7 90.5 47.6 91.9 52.1 91.2 ' +
        '53.3 92.7 52.6 93.4 51.4 92.3 52.4';
    const ARM_MESH_E =
        '14 15 1 15 0 1 0 14 15 16 2 16 1 2 16 17 3 17 2 3 17 18 4 18 3 4 18 19 5 19 4 5 19 20 6 20 ' +
        '5 6 20 21 7 21 6 7 21 22 8 22 7 8 22 23 9 23 8 9 23 24 10 24 9 10 24 25 11 25 10 11 25 26 ' +
        '12 26 11 12 26 27 13 27 12 13 14 27 0 13 28 29 15 29 14 28 29 30 16 30 30 31 17 31 31 32 18 ' +
        '32 32 33 19 33 33 34 20 34 34 35 21 35 35 36 22 36 36 37 23 37 37 38 24 38 38 39 25 39 39 ' +
        '40 26 40 40 41 27 41 28 41 42 43 29 43 28 42 43 44 30 44 44 45 31 45 45 46 32 46 46 47 33 ' +
        '47 47 48 34 48 48 49 35 49 49 50 36 50 50 51 37 51 51 52 38 52 52 53 39 53 53 54 40 54 54 ' +
        '55 41 55 42 55 56 57 43 57 42 56 57 58 44 58 58 59 45 59 59 60 46 60 60 61 47 61 61 62 48 ' +
        '62 62 63 49 63 63 64 50 64 64 65 51 65 65 66 52 66 66 67 53 67 67 68 54 68 68 69 55 69 56 ' +
        '69 70 71 57 71 56 70 71 72 58 72 72 73 59 73 73 74 60 74 74 75 61 75 75 76 62 76 76 77 63 ' +
        '77 77 78 64 78 78 79 65 79 79 80 66 80 80 81 67 81 81 82 68 82 82 83 69 83 70 83 84 85 71 ' +
        '85 70 84 85 86 72 86 86 87 73 87 87 88 74 88 88 89 75 89 89 90 76 90 90 91 77 91 91 92 78 ' +
        '92 92 93 79 93 93 94 80 94 94 95 81 95 95 96 82 96 96 97 83 97 84 97 98 99 85 99 84 98 99 ' +
        '100 86 100 100 101 87 101 101 102 88 102 102 103 89 103 103 104 90 104 104 105 91 105 105 ' +
        '106 92 106 106 107 93 107 107 108 94 108 108 109 95 109 109 110 96 110 110 111 97 111 98 ' +
        '111 99 112 98 112 100 112 101 112 102 112 103 112 104 112 105 112 106 112 107 112 108 112 ' +
        '109 112 110 112 111 112 114 115 113 114 113 115 115 116 113 116 116 117 113 117 117 118 113 ' +
        '118 118 119 113 119 119 120 113 120 120 121 113 121 121 122 113 122 122 123 113 123 123 124 ' +
        '113 124 124 125 113 125 125 126 113 126 126 127 113 127 114 127 115 129 128 129 114 128 116 ' +
        '130 129 130 117 131 130 131 118 132 131 132 119 133 132 133 120 134 133 134 121 135 134 135 ' +
        '122 136 135 136 123 137 136 137 124 138 137 138 125 139 138 139 126 140 139 140 127 141 140 ' +
        '141 128 141 129 143 142 143 128 142 130 144 143 144 131 145 144 145 132 146 145 146 133 147 ' +
        '146 147 134 148 147 148 135 149 148 149 136 150 149 150 137 151 150 151 138 152 151 152 139 ' +
        '153 152 153 140 154 153 154 141 155 154 155 142 155 143 157 156 157 142 156 144 158 157 158 ' +
        '145 159 158 159 146 160 159 160 147 161 160 161 148 162 161 162 149 163 162 163 150 164 163 ' +
        '164 151 165 164 165 152 166 165 166 153 167 166 167 154 168 167 168 155 169 168 169 156 169 ' +
        '157 171 170 171 156 170 158 172 171 172 159 173 172 173 160 174 173 174 161 175 174 175 162 ' +
        '176 175 176 163 177 176 177 164 178 177 178 165 179 178 179 166 180 179 180 167 181 180 181 ' +
        '168 182 181 182 169 183 182 183 170 183 171 185 184 185 170 184 172 186 185 186 173 187 186 ' +
        '187 174 188 187 188 175 189 188 189 176 190 189 190 177 191 190 191 178 192 191 192 179 193 ' +
        '192 193 180 194 193 194 181 195 194 195 182 196 195 196 183 197 196 197 184 197 185 199 198 ' +
        '199 184 198 186 200 199 200 187 201 200 201 188 202 201 202 189 203 202 203 190 204 203 204 ' +
        '191 205 204 205 192 206 205 206 193 207 206 207 194 208 207 208 195 209 208 209 196 210 209 ' +
        '210 197 211 210 211 198 211 199 212 198 212 200 212 201 212 202 212 203 212 204 212 205 212 ' +
        '206 212 207 212 208 212 209 212 210 212 211 212 213 214 214 224 223 224 213 223 214 215 215 ' +
        '225 224 225 215 216 216 226 225 226 216 217 217 227 226 227 217 218 218 228 227 228 218 219 ' +
        '219 229 228 229 219 220 220 230 229 230 220 221 221 231 230 231 221 222 222 232 231 232 213 ' +
        '222 223 232 224 234 233 234 223 233 225 235 234 235 226 236 235 236 227 237 236 237 228 238 ' +
        '237 238 229 239 238 239 230 240 239 240 231 241 240 241 232 242 241 242 233 242 234 244 243 ' +
        '244 233 243 235 245 244 245 236 246 245 246 237 247 246 247 238 248 247 248 239 249 248 249 ' +
        '240 250 249 250 241 251 250 251 242 252 251 252 243 252 244 254 253 254 243 253 245 255 254 ' +
        '255 246 256 255 256 247 257 256 257 248 258 257 258 249 259 258 259 250 260 259 260 251 261 ' +
        '260 261 252 262 261 262 253 262 264 265 263 264 263 265 265 266 263 266 266 267 263 267 267 ' +
        '268 263 268 268 269 263 269 269 270 263 270 270 271 263 271 271 272 263 272 272 273 263 273 ' +
        '273 274 263 274 274 275 263 275 264 275 265 277 276 277 264 276 266 278 277 278 267 279 278 ' +
        '279 268 280 279 280 269 281 280 281 270 282 281 282 271 283 282 283 272 284 283 284 273 285 ' +
        '284 285 274 286 285 286 275 287 286 287 276 287 277 289 288 289 276 288 278 290 289 290 279 ' +
        '291 290 291 280 292 291 292 281 293 292 293 282 294 293 294 283 295 294 295 284 296 295 296 ' +
        '285 297 296 297 286 298 297 298 287 299 298 299 288 299 289 301 300 301 288 300 290 302 301 ' +
        '302 291 303 302 303 292 304 303 304 293 305 304 305 294 306 305 306 295 307 306 307 296 308 ' +
        '307 308 297 309 308 309 298 310 309 310 299 311 310 311 300 311 301 313 312 313 300 312 302 ' +
        '314 313 314 303 315 314 315 304 316 315 316 305 317 316 317 306 318 317 318 307 319 318 319 ' +
        '308 320 319 320 309 321 320 321 310 322 321 322 311 323 322 323 312 323 313 325 324 325 312 ' +
        '324 314 326 325 326 315 327 326 327 316 328 327 328 317 329 328 329 318 330 329 330 319 331 ' +
        '330 331 320 332 331 332 321 333 332 333 322 334 333 334 323 335 334 335 324 335 325 337 336 ' +
        '337 324 336 326 338 337 338 327 339 338 339 328 340 339 340 329 341 340 341 330 342 341 342 ' +
        '331 343 342 343 332 344 343 344 333 345 344 345 334 346 345 346 335 347 346 347 336 347 337 ' +
        '348 336 348 338 348 339 348 340 348 341 348 342 348 343 348 344 348 345 348 346 348 347 348 ' +
        '349 350 350 360 359 360 349 359 350 351 351 361 360 361 351 352 352 362 361 362 352 353 353 ' +
        '363 362 363 353 354 354 364 363 364 354 355 355 365 364 365 355 356 356 366 365 366 356 357 ' +
        '357 367 366 367 357 358 358 368 367 368 349 358 359 368 360 370 369 370 359 369 361 371 370 ' +
        '371 362 372 371 372 363 373 372 373 364 374 373 374 365 375 374 375 366 376 375 376 367 377 ' +
        '376 377 368 378 377 378 369 378 370 380 379 380 369 379 371 381 380 381 372 382 381 382 373 ' +
        '383 382 383 374 384 383 384 375 385 384 385 376 386 385 386 377 387 386 387 378 388 387 388 ' +
        '379 388 390 391 389 390 389 391 391 392 389 392 392 393 389 393 393 394 389 394 394 395 389 ' +
        '395 395 396 389 396 396 397 389 397 397 398 389 398 398 399 389 399 390 399 391 401 400 401 ' +
        '390 400 392 402 401 402 393 403 402 403 394 404 403 404 395 405 404 405 396 406 405 406 397 ' +
        '407 406 407 398 408 407 408 399 409 408 409 400 409 401 411 410 411 400 410 402 412 411 412 ' +
        '403 413 412 413 404 414 413 414 405 415 414 415 406 416 415 416 407 417 416 417 408 418 417 ' +
        '418 409 419 418 419 410 419 411 421 420 421 410 420 412 422 421 422 413 423 422 423 414 424 ' +
        '423 424 415 425 424 425 416 426 425 426 417 427 426 427 418 428 427 428 419 429 428 429 420 ' +
        '429 421 431 430 431 420 430 422 432 431 432 423 433 432 433 424 434 433 434 425 435 434 435 ' +
        '426 436 435 436 427 437 436 437 428 438 437 438 429 439 438 439 430 439 431 441 440 441 430 ' +
        '440 432 442 441 442 433 443 442 443 434 444 443 444 435 445 444 445 436 446 445 446 437 447 ' +
        '446 447 438 448 447 448 439 449 448 449 440 449 441 451 450 451 440 450 442 452 451 452 443 ' +
        '453 452 453 444 454 453 454 445 455 454 455 446 456 455 456 447 457 456 457 448 458 457 458 ' +
        '449 459 458 459 450 459 451 460 450 460 452 460 453 460 454 460 455 460 456 460 457 460 458 ' +
        '460 459 460 461 462 462 472 471 472 461 471 462 463 463 473 472 473 463 464 464 474 473 474 ' +
        '464 465 465 475 474 475 465 466 466 476 475 476 466 467 467 477 476 477 467 468 468 478 477 ' +
        '478 468 469 469 479 478 479 469 470 470 480 479 480 461 470 471 480 472 482 481 482 471 481 ' +
        '473 483 482 483 474 484 483 484 475 485 484 485 476 486 485 486 477 487 486 487 478 488 487 ' +
        '488 479 489 488 489 480 490 489 490 481 490 482 492 491 492 481 491 483 493 492 493 484 494 ' +
        '493 494 485 495 494 495 486 496 495 496 487 497 496 497 488 498 497 498 489 499 498 499 490 ' +
        '500 499 500 491 500 501 502 502 506 505 506 501 505 502 503 503 507 506 507 503 504 504 508 ' +
        '507 508 501 504 505 508 506 509 505 509 507 509 508 509 511 512 510 511 510 512 512 513 510 ' +
        '513 513 514 510 514 511 514 512 516 515 516 511 515 513 517 516 517 514 518 517 518 515 518 ' +
        '516 520 519 520 515 519 517 521 520 521 518 522 521 522 519 522 520 523 519 523 521 523 522 ' +
        '523 525 526 524 525 524 526 526 527 524 527 527 528 524 528 525 528 526 530 529 530 525 529 ' +
        '527 531 530 531 528 532 531 532 529 532 530 534 533 534 529 533 531 535 534 535 532 536 535 ' +
        '536 533 536 534 537 533 537 535 537 536 537';
    const ARM_MESH_D =
        '666566666666665655540040000000000040045055665666666555544000000000445566566666655550000000000' +
        '045550650606060505000000000000050600606060605000000000000000566666666665555000000000405555666' +
        '606060500000000000005555050000000000000000000000000000000000000000000000000000000000000000000' +
        '005005000000000000000000000555650000000000000000000050556666060606660606060606006666666666666' +
        '666606060606060666666666666666606060606060666666666666666666660666066066066006000000000000066' +
        '667777666600000060670670776766000000600000007000000000000000000000000000000000000000000000000' +
        '000000000000000000606060000000000000000007077670000000000000000807878770707070707770788788777' +
        '777070707070707778887878770707070707777788777777777770888078077000000000000070777088888888000' +
        '000007088880880800000000080888000000000000000000000000000000000000000008008080000000000088898' +
        '888800000000008089999999090908090999999999999090909090999999999909090909999999999999999090809' +
        '000000000000000000008000090090908000000000089099999880000000080098990000809989809000000999900' +
        '8099990080800008000000888800808888088888888';
    const ARM_MESH_Z =
        '-8 0 3 3 -3 -11 -22 -31 -39 -43 -42 -37 -28 -18 -7 0 4 3 -2 -10 -21 -31 -38 -42 -41 -36 -27 ' +
        '-17 -9 -3 0 -1 -5 -12 -20 -29 -35 -38 -37 -33 -26 -18 -10 -4 -2 -2 -6 -12 -19 -26 -32 -35 ' +
        '-34 -30 -24 -17 -7 -3 -1 -1 -4 -9 -16 -22 -26 -29 -28 -25 -20 -14 -6 0 3 2 -2 -8 -16 -23 ' +
        '-29 -32 -31 -27 -21 -13 -5 1 4 3 -1 -7 -15 -22 -28 -31 -30 -26 -20 -12 -9 -7 -5 -6 -7 -10 ' +
        '-14 -18 -20 -22 -22 -20 -17 -13 -14 -24 -21 -21 -21 -22 -23 -24 -25 -26 -26 -26 -25 -24 -23 ' +
        '-22 -19 -18 -19 -20 -21 -22 -23 -24 -24 -24 -23 -22 -21 -20 -15 -14 -15 -17 -20 -23 -26 -28 ' +
        '-28 -28 -26 -23 -20 -17 -4 -4 -4 -6 -9 -12 -15 -17 -18 -17 -15 -12 -9 -6 6 7 7 5 2 -1 -4 -6 ' +
        '-7 -6 -4 -1 2 4 3 3 3 2 1 0 -2 -2 -3 -2 -2 0 1 2 5 5 5 4 3 2 0 0 -1 0 0 2 3 4 2 -5 -2 1 0 ' +
        '-7 -10 -13 -16 -15 -9 -1 2 6 5 -2 -6 -9 -12 -12 -4 4 7 10 9 2 -1 -4 -7 -6 1 8 11 14 13 6 3 ' +
        '1 -2 -2 5 10 13 15 15 9 6 3 1 1 7 -1 1 1 1 0 -1 -2 -3 -3 -3 -2 -1 0 3 3 3 2 1 0 -1 -1 -1 0 ' +
        '1 2 6 6 6 3 1 -2 -4 -4 -4 -1 1 4 15 15 14 12 9 7 5 4 5 7 10 13 23 24 23 21 18 15 14 13 14 ' +
        '16 19 21 21 21 20 19 18 17 16 16 16 17 18 20 23 23 22 21 20 19 18 18 18 19 21 22 20 19 19 ' +
        '17 14 8 5 5 8 11 17 24 24 21 19 13 11 11 14 16 22 30 30 27 25 20 18 18 20 22 28 35 35 33 32 ' +
        '27 25 25 27 29 33 24 25 26 25 24 23 22 22 23 24 25 27 28 27 26 25 24 24 25 26 27 29 30 28 ' +
        '26 24 22 22 23 25 28 36 36 35 33 31 29 29 30 32 34 42 43 42 40 37 36 35 37 39 41 41 41 40 ' +
        '39 38 38 37 38 39 40 43 43 42 41 40 40 39 40 41 42 41 35 37 37 35 33 30 28 28 30 32 35 37 ' +
        '37 35 33 30 28 28 30 32 36 38 39 37 33 29 27 27 29 32 36 38 39 37 33 29 27 27 29 32 41 31 ' +
        '25 34 41 32 25 34 33 36 39 38 33 35 39 38 33 35 36 36 33 34 35 29 33 31 26 28 32 31 26 28 ' +
        '33 32 29 30 31';

    const GRAPH_FIGURES = {
        brainGraph: {
            raw: [[BRAIN_MESH_XY, BRAIN_MESH_E, BRAIN_MESH_D, BRAIN_MESH_Z]],
            kind: 'bio',
            fitW: 'BRAIN_FIT_W', fitH: 'BRAIN_FIT_H', scale: 0.75,
            junctions: true,
            // Every bio cell sits on the brain. The other junction figures
            // thin their cells with the drawn area; the brain is landscape, so
            // that rule read it as small and left a third of the cells out.
            allCells: true,
            wireAlpha: 1.15, wireWidth: 1.6,
            // Faces the viewer's left as built; the copy is on the right.
            mirror: true,
        },
        armGraph: {
            kind: 'ai',
            raw: [[ARM_MESH_XY, ARM_MESH_E, ARM_MESH_D, ARM_MESH_Z]],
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
        },
        headGraph: {
            kind: 'bio',
            raw: [[HEAD_MESH_XY, HEAD_MESH_E, HEAD_MESH_D, HEAD_MESH_Z]],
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
            def.levels = def.raw.map(([xy, ed, dp, zs]) => {
                const f = xy.split(' ').map(Number), nodes = [];
                // Optional: how near each node is to the viewer, for the turn.
                const z = zs ? zs.split(' ').map(Number) : [];
                for (let i = 0; i + 1 < f.length; i += 2) nodes.push({ x: f[i], y: f[i + 1], d: z[i / 2] || 0 });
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
        const at = (n, s) => ({ x: sx * (n.x - cx) * k, y: (n.y - cy) * k, z: 0, d: (n.d || 0) * k, g: 1, s: s || 1 });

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
            // Cells go on REAL junctions only, where three or more runs meet,
            // and never on the far side. A degree-2 vertex is a point along a
            // curve, and a cell there sits in the middle of a line.
            const ok = new Uint8Array(N);
            let eligible = 0;
            for (let i = 0; i < N; i++) if (deg[i] >= 3 && nd[i] > 0) { ok[i] = 1; eligible++; }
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
                    const v = (P[i].x - P[cur].x) ** 2 + (P[i].y - P[cur].y) ** 2;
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
    let turn = 0, turnCos = 1, turnSin = 0, phaseDir = 1;   // see updateTurn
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
    // Edges at the back cost three times their length, so routes keep to
    // the side that is seen.
    function junctionLinks(shape, nc, at, len) {
        const N = nc + shape.junctions.length;
        const adj = Array.from({ length: N }, () => []);
        shape.edges.forEach(([a, b], i) => {
            const w = len(a, b) * (shape.depth && shape.depth[i] === 0 ? 3 : 1);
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
        shape.edges.forEach(([a, b], i) => {
            const oa = owner[a], ob = owner[b];
            if (oa < 0 || ob < 0 || oa === ob) return;
            const key = oa < ob ? oa * 4096 + ob : ob * 4096 + oa;
            const cost = dist[a] + dist[b] + len(a, b) * (shape.depth && shape.depth[i] === 0 ? 3 : 1);
            const cur = best.get(key);
            if (!cur || cost < cur.cost) best.set(key, { cost, a, b });
        });
        const linkEdges = [], linkPaths = [], linkPathsRev = [];
        for (const { a, b } of best.values()) {
            const path = trace(a).reverse().concat(trace(b));
            linkEdges.push([path[0], path[path.length - 1]]);
            linkPaths.push(path);
            linkPathsRev.push(path.slice().reverse());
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
                // Junction positions, placed exactly as the cells are, and
                // EVERY edge of the figure, sorted into one bucket per depth
                // digit — drawJunctionWires strokes each bucket once, at its
                // own width and alpha, so cell-to-cell wires take their depth
                // like the rest. An edge with no depth is the front.
                const nc = shape.pts.length;
                entry.junctions = shape.junctions.map(q => ({ x: q.x + dx, y: q.y + dy, d: q.d }));
                entry.axisX = dx;          // the upright axis it turns about
                entry.jBuckets = Array.from({ length: 10 }, () => []);
                // Each edge carries its own length: how far past it the two
                // cells are is how much of the wire is there yet (drawJunctionWires).
                const at = (v) => v < nc ? entry.pts[v] : entry.junctions[v - nc];
                const len = (a, b) => { const pa = at(a), pb = at(b);
                    return Math.hypot(pb.x - pa.x, pb.y - pa.y); };
                const near = new Uint8Array(nc + entry.junctions.length);
                const short = new Float32Array(near.length).fill(Infinity);
                shape.edges.forEach(([a, b], i) => {
                    const l = len(a, b), d = shape.depth ? shape.depth[i] : 9;
                    entry.jBuckets[d].push([a, b, l]);
                    for (const v of [a, b]) {
                        if (d > near[v]) near[v] = d;
                        if (l < short[v]) short[v] = l;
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
                // The small cell on every other vertex: sized by its depth, as
                // its wires are, and by the room it has.
                entry.junctions.forEach((q, k) => {
                    q.near = near[nc + k];
                    const back = CFG.JUNCTION_CELL_BACK + (1 - CFG.JUNCTION_CELL_BACK) * q.near / 9;
                    q.r = Math.max(CFG.SMALL_R_MIN * (q.near ? 1 : 0.7),
                        Math.min(CFG.SMALL_R * entry.wireScale * back, short[nc + k] * CFG.SMALL_FIT));
                });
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
    // while the stage is at rest, -TURN after it. It follows the scroll and never
    // the clock, so a figure that is not being scrolled is still.
    function turnTarget() {
        const i = PHASE_STOPS.findIndex(st => st.shape === formShapeName);
        const d = phase - i, hold = CFG.PHASE_HOLD;
        const ramp = (v) => smoothstep(Math.max(0, Math.min(1, v)));
        if (d < CFG.TURN_REST) return CFG.TURN * ramp((CFG.TURN_REST - d) / (CFG.TURN_REST + 0.45));
        return -CFG.TURN * ramp((d - hold) / (1 - hold));
    }

    function updateTurn(dt, solid, fresh) {
        if (!solid || reducedMotion) turn = 0;
        // Picked up at the full angle on the side it is arriving from, so a jump
        // straight to a stage turns in as a scroll to it does.
        else if (fresh) turn = CFG.TURN * phaseDir;
        else {
            const to = turnTarget();
            turn += (to - turn) * (1 - Math.pow(1 - CFG.TURN_EASE, dt));
            // The ease never arrives; under a third of a pixel, it has.
            if (Math.abs(to - turn) < 0.0012) turn = to;
        }
        turnCos = Math.cos(turn); turnSin = Math.sin(turn);
    }

    // Where a vertex of a turned figure is. Orthographic at rest, which is how
    // the meshes were projected, with perspective only on the depth the turn
    // ADDS, so at angle 0 this is the vertex exactly as authored.
    const turned = { x: 0, z: 0 };
    function turnPoint(q, axisX) {
        const x = q.x - axisX;
        turned.x = axisX + x * turnCos + q.d * turnSin;
        turned.z = q.d - (q.d * turnCos - x * turnSin);
        return turned;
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
        updateTurn(dt, !!(shape && shape.junctions), fresh);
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
                    // so they fly in with them and then hold still too.
                    // formAmount eases toward 1 and never quite gets there,
                    // and the remainder is a pull toward the cell's DRIFTING
                    // physics position, hundreds of px away: at 0.99 that is
                    // a few px of creep. kj reaches exactly 1 at 0.97.
                    const kj = Math.min(1, k * 1.03);
                    const q = turnPoint(tgt, shape.axisX);
                    n.wx = fx + (q.x + n.laneX - fx) * kj;
                    n.wy = fy + (tgt.y - fy) * kj;
                    n.wz = fz + (q.z - fz) * kj;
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
            }
        }

        // The shell rides the same lane as the neurons forming inside it.
        const laneTarget = figureKind(formShapeName) === 'ai' ? t.aiX : t.bioX;
        formLaneX += (laneTarget - formLaneX) * e;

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
        for (const n of neurons) {
            n.x += n.vx * dt; n.y += n.vy * dt; n.z += n.vz * dt;
            n.pulsePhase += 0.02 * dt;

            // Bleed any rupture impulse back off toward the baseline drift, so
            // the mesh settles instead of scattering permanently.
            n.vx += (n.bvx - n.vx) * 0.035 * dt;
            n.vy += (n.bvy - n.vy) * 0.035 * dt;
            n.vz += (n.bvz - n.vz) * 0.035 * dt;

            // Wrap around bounds
            if (n.x < -halfW) n.x = halfW;
            else if (n.x > halfW) n.x = -halfW;
            if (n.y < -halfH) n.y = halfH;
            else if (n.y > halfH) n.y = -halfH;
            if (n.z < -halfD) n.z = halfD;
            else if (n.z > halfD) n.z = -halfD;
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
        const live = new Set();
        for (const c of connections) {
            const lo = c.i < c.j ? c.i : c.j, hi = c.i < c.j ? c.j : c.i;
            live.add(lo * 10000 + hi);
        }
        for (let k = signals.length - 1; k >= 0; k--) {
            const s = signals[k];
            const lo = s.fromIdx < s.toIdx ? s.fromIdx : s.toIdx;
            const hi = s.fromIdx < s.toIdx ? s.toIdx : s.fromIdx;
            if (!live.has(lo * 10000 + hi)) signals.splice(k, 1);
        }
    }

    // A trail keeps one point per 60th of a second, not per frame, or it would be
    // half as long on a 120Hz screen. Between those the newest point moves.
    function pushTrail(sig, p) {
        const t = sig.trail;
        if (t.length > 1 && tick - sig.trailAt < 0.9) { t[t.length - 1] = p; return; }
        sig.trailAt = tick;
        t.push(p);
        if (t.length > CFG.TRAIL_LENGTH) t.shift();
    }

    function updateSignals(dt) {
        // Advance existing
        for (let k = signals.length - 1; k >= 0; k--) {
            const sig = signals[k];
            sig.progress += sig.speed * dt;

            // Record trail point (current 3D pos)
            const a = neurons[sig.fromIdx], b = neurons[sig.toIdx];
            if (a && b && !sig.path) {           // a route's trail is screen-space, kept by the draw
                const t = sig.progress;
                pushTrail(sig, {
                    x: a.wx + (b.wx - a.wx) * t,
                    y: a.wy + (b.wy - a.wy) * t,
                    z: a.wz + (b.wz - a.wz) * t,
                });
            }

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
                        const fromI = fwd ? pick.i : pick.j;
                        const toI = fwd ? pick.j : pick.i;
                        signals.push({
                            fromIdx: fromI, toIdx: toI,
                            progress: 0, speed: CFG.SIGNAL_SPEED * rand(0.8, 1.2),
                            type: targetKind,
                            trail: [],
                            path: pick.path ? (fwd ? pick.path : pick.pathRev) : null,
                        });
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

    // Send one signal down a wire; `dir` true runs it i -> j.
    function launchSignal(conn, dir) {
        signals.push({
            fromIdx: dir ? conn.i : conn.j,
            toIdx: dir ? conn.j : conn.i,
            progress: 0,
            speed: CFG.SIGNAL_SPEED * sigSpeedMul * rand(0.7, 1.3),
            type: conn.type,
            trail: [],   // 3D positions of recent points (for afterglow)
            // A junction route, oriented the way this signal runs.
            path: conn.path ? (dir ? conn.path : conn.pathRev) : null,
        });
    }

    // ── Stimulus: the page making particular cells fire ──
    //
    // Two entry points, both of which only ever ADD signals to cells that are
    // already there. Nothing moves, so a held figure still holds still:
    //   poke(x, y)    the cell nearest a point on the screen — the pointer.
    //   focus(area)   the cells in part of the held figure, for as long as it
    //                 is set — the copy naming that part.
    // `area` is { u, v, ru, rv }: an ellipse in fractions of the figure's own
    // box, so it means the same place at every size and in both layouts.
    function fireFrom(i, max) {
        const n = neurons[i];
        if (!n || n.presence < CFG.PRESENCE_CONNECT_MIN) return;
        n.pulseUntil = tick + CFG.ARRIVAL_PULSE_FRAMES;
        // Over the ambient cap, or a busy figure would answer the page with
        // nothing; bounded, so a pointer cannot flood it.
        const cap = Math.round(CFG.MAX_SIGNALS * sigMaxMul) + CFG.STIM_EXTRA;
        const from = connections.length ? Math.floor(Math.random() * connections.length) : 0;
        for (let k = 0; k < connections.length && max > 0 && signals.length < cap; k++) {
            const conn = connections[(from + k) % connections.length];
            if (conn.i !== i && conn.j !== i) continue;
            if (formDirected && conn.structured && conn.i !== i) continue;
            launchSignal(conn, conn.i === i);
            max--;
        }
    }

    function poke(x, y) {
        if (reducedMotion || !active || !projSx) return;
        let best = -1, d2 = CFG.STIM_REACH * CFG.STIM_REACH;
        for (let i = 0; i < neurons.length; i++) {
            if (neurons[i].presence < CFG.PRESENCE_CONNECT_MIN) continue;
            const dx = projSx[i] - x, dy = projSy[i] - y;
            const d = dx * dx + dy * dy;
            if (d < d2) { d2 = d; best = i; }
        }
        if (best >= 0) fireFrom(best, 3);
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
            fireFrom(focusCells[Math.floor(Math.random() * focusCells.length)], 2);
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
        if (n.presence < 0.35) return;
        // Spawn on the DISPLAY position, not the raw drift one. `n.x/y/z` is
        // where the neuron would be with no lane offset and no formation pull;
        // during a head stage that is most of a screen away from where the cell
        // is actually drawn, and the number pops off on its own in open space.
        // Everything else downstream reads n.wx/wy/wz — so does this.
        const r = n.radius * (n.formShrink ?? formShrink);
        numberBubbles.push({
            x: n.wx + rand(-r, r),
            y: n.wy - r * 1.6,
            z: n.wz,
            vx: rand(-0.15, 0.15),
            vy: -CFG.BUBBLE_RISE - rand(0, 0.25),
            text: randomFloatText(),
            kind: n.kind,
            // The cell can keep fading after the bubble is spawned; carry its
            // presence so the number goes with it instead of outliving it.
            presence: n.presence,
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
        const n = CFG.SMALL_COUNT, f = () => new Float32Array(n);
        const S = { kind, n, x: f(), y: f(), z: f(), vx: f(), vy: f(), vz: f(), bx: f(), by: f(),
            size: f(), hot: f().fill(-1e6), slot: new Int32Array(n).fill(-1),
            // Where it is drawn, and how large and strong, this frame.
            px: f(), py: f(), pr: f(), pa: f(),
            // Its own shape: where its arms end, in radii.
            arm: new Float32Array(n * SMALL_ARMS * 2),
            lane: 0, presence: 1 };
        const v = CFG.DRIFT_SPEED;
        for (let i = 0; i < n; i++) {
            S.x[i] = rand(-W / 2, W / 2); S.y[i] = rand(-H / 2, H / 2);
            S.z[i] = rand(-0.5, 0.5) * CFG.DEPTH_RANGE;
            S.vx[i] = S.bx[i] = rand(-v, v); S.vy[i] = S.by[i] = rand(-v, v); S.vz[i] = 0;
            S.size[i] = rand(0.75, 1.25);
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
        const free = CFG.SMALL_ALPHA_FREE * tissueBoost;
        const surplus = 1 - (figureKind(formShapeName) === S.kind ? formAmount : 0);
        for (let i = 0; i < S.n; i++) {
            let x = S.x[i] + S.lane, y = S.y[i], z = S.z[i];
            let r = CFG.SMALL_R_FREE * S.size[i], a = free;
            const at = shape ? S.slot[i] : -1;
            if (at >= 0) {
                const J = shape.junctions[at], q = turnPoint(J, shape.axisX);
                x += (q.x + formLaneX - x) * k; y += (J.y - y) * k; z += (q.z - z) * k;
                r += (J.r - r) * k;
                a += (0.95 * (0.35 + 0.65 * J.near / 9) - a) * k;
            } else a *= surplus;
            const s = D / (D + z);
            const px = S.px[i] = x * s + cx, py = S.py[i] = y * s + cy;
            S.pr[i] = r * s;
            S.pa[i] = a * Math.min(1, s) * S.presence;
            if (at >= 0) { const v = 2 * (shape.cellCount + at); vp[v] = px; vp[v + 1] = py; }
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
        const c = Math.cos(S.size[i] * 5) * r, d = Math.sin(S.size[i] * 5) * r;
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
        for (let q = 0; q < SMALL_SHADES; q++) shades[q].length = 0;
        lit.length = 0;
        for (let i = 0; i < S.n; i++) {
            const p = 4 * S.pr[i];
            if (S.pa[i] < 0.03 || S.px[i] < -p || S.px[i] > W + p || S.py[i] < -p || S.py[i] > H + p) continue;
            shades[Math.min(SMALL_SHADES - 1, Math.floor(S.pa[i] * SMALL_SHADES))].push(i);
            if (tick - S.hot[i] < CFG.SMALL_HOT) lit.push(i);
        }
        for (let q = 0; q < SMALL_SHADES; q++) {
            const list = shades[q];
            if (!list.length) continue;
            const a = Math.min(0.95, (q + 0.5) / SMALL_SHADES);
            ctx.fillStyle = rgba(body, bio ? a * 0.85 : a);
            ctx.beginPath();
            if (bio) for (const i of list) smallSpikes(S, i, S.pr[i]);
            else for (const i of list) if (S.pr[i] >= 2) smallHex(S, i, S.pr[i]);
            ctx.fill();
            ctx.fillStyle = rgba(core, a);
            ctx.beginPath();
            for (const i of list) smallDot(S, i, S.pr[i] * (bio || S.pr[i] >= 2 ? 0.62 : 0.9));
            ctx.fill();
        }
        for (const i of lit) {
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
    const shades = Array.from({ length: SMALL_SHADES }, () => []), lit = [];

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

    // A point a fraction t of the way along a junction route, by length, on
    // the vertices as placed this frame. Into `out`; false if a vertex of the
    // route has nowhere to be.
    function routePoint(path, t, out) {
        const vp = junctionPos;
        let total = 0;
        for (let k = 1; k < path.length; k++) {
            const a = path[k - 1], b = path[k];
            total += Math.hypot(vp[2 * b] - vp[2 * a], vp[2 * b + 1] - vp[2 * a + 1]);
        }
        if (!(total >= 0)) return false;                  // NaN
        let want = t * total;
        for (let k = 1; k < path.length; k++) {
            const a = path[k - 1], b = path[k];
            const ax = vp[2 * a], ay = vp[2 * a + 1], bx = vp[2 * b], by = vp[2 * b + 1];
            const l = Math.hypot(bx - ax, by - ay);
            if (want <= l || k === path.length - 1) {
                const u = l > 0 ? Math.min(1, want / l) : 0;
                out.x = ax + (bx - ax) * u; out.y = ay + (by - ay) * u;
                out.v = u < 0.5 ? a : b;
                return true;
            }
            want -= l;
        }
        return false;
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

    // Stroke a junction route as one polyline.
    function strokeRoute(path) {
        const vp = junctionPos;
        ctx.beginPath();
        ctx.moveTo(vp[2 * path[0]], vp[2 * path[0] + 1]);
        for (let k = 1; k < path.length; k++) ctx.lineTo(vp[2 * path[k]], vp[2 * path[k] + 1]);
        ctx.stroke();
    }

    // Every wire of a junction figure (GRAPH_FIGURES.junctions). Most run to a
    // bare vertex, so they are not connections; signals cross them on the
    // routes junctionLinks lays between cells, and the wire loop lights a
    // route (strokeRoute) only while a signal is on it. Every edge is drawn
    // here, cell-to-cell ones included, so the whole mesh takes one depth
    // treatment.
    //
    // DEPTH: one stroke per depth digit, nearer wires wider and stronger.
    // Ten draw calls for ~1060 segments, and the depth is what turns a flat
    // outline into a surface: the nose and near cheek come forward, the
    // silhouette and the far side seen through the mask fall back.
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
        // A wire joins two neurons, so while they are still flying in it is only
        // there once they are near each other, and firms up as they close: the
        // figure knits itself together out of its cells. In three steps, so it
        // stays a few strokes a depth; formed, every wire is on the last.
        const reach = CFG.KNIT_REACH * Math.min(1, connDist / CFG.CONNECTION_DIST);
        const steps = formAmount > 0.97 ? 1 : 3;
        for (let dep = 0; dep < 10; dep++) {
            const list = shape.jBuckets[dep];
            if (!list.length) continue;
            const u = dep / 9;
            ctx.lineWidth = width * (CFG.JUNCTION_WIDTH_BACK + (1 - CFG.JUNCTION_WIDTH_BACK) * u);
            for (let st = 1; st <= steps; st++) {
                ctx.beginPath();
                let any = false;
                for (const [a, b, rest] of list) {
                    const ax = vp[2 * a], ay = vp[2 * a + 1];
                    const bx = vp[2 * b], by = vp[2 * b + 1];
                    if (ax !== ax || bx !== bx) continue;      // NaN: a slot with no neuron
                    if (steps > 1) {
                        const over = (Math.hypot(bx - ax, by - ay) - rest * 1.3) / reach;
                        if (over >= 1 || (over <= 0 ? 3 : Math.ceil((1 - over) * 3)) !== st) continue;
                    }
                    ctx.moveTo(ax, ay);
                    ctx.lineTo(bx, by);
                    any = true;
                }
                if (!any) continue;
                ctx.strokeStyle = rgba(ai ? CFG.COLOR_AI : CFG.COLOR_BIO, alpha * (st / steps)
                    * (CFG.JUNCTION_ALPHA_BACK + (1 - CFG.JUNCTION_ALPHA_BACK) * u));
                ctx.stroke();
            }
        }
    }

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

        // Build a set of "wire is currently carrying a signal" pairs so we can
        // light those wires up as the data travels through them. Plain object
        // is faster than Set for these small lookups.
        const activeWires = Object.create(null);
        for (let s = 0; s < signals.length; s++) {
            const sig = signals[s];
            const lo = sig.fromIdx < sig.toIdx ? sig.fromIdx : sig.toIdx;
            const hi = sig.fromIdx < sig.toIdx ? sig.toIdx : sig.fromIdx;
            activeWires[lo * 10000 + hi] = 1;
        }

        ctx.lineCap = 'round';
        // A junction figure's vertices, placed once for everything below that
        // reads them: its wires, its lit routes and the signals on them.
        junctionsPlaced = placeJunctions();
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
            const distFalloff = conn.structured
                ? 1                                  // diagram wiring, not proximity
                : Math.max(0.15, 1 - conn.dist / connDist);
            const lo = i < j ? i : j, hi = i < j ? j : i;
            const isActive = activeWires[lo * 10000 + hi] === 1;
            // A junction figure strokes its own edges, cell-to-cell ones
            // included, by depth (drawJunctionWires). Here only a wire a signal
            // is lighting is drawn again, as the highlight.
            if (conn.structured && formJunctionShape && !isActive) continue;

            // A formation's own wiring *is* the picture, so it is drawn far
            // stronger than ambient proximity wiring, which is only texture.
            const wireBase = conn.structured
                ? (isActive ? CFG.WIRE_ALPHA_ACTIVE : CFG.WIRE_ALPHA_FORM * formWireAlpha)
                : (isActive ? CFG.WIRE_ALPHA_ACTIVE : CFG.WIRE_ALPHA_BASE);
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
            const baseWidth = (isActive ? CFG.WIRE_WIDTH_ACTIVE : restWidth) * avgScale;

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
                ctx.strokeStyle = rgba(glowColor, baseAlpha * 0.35);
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
        for (let s = 0; s < signals.length; s++) {
            const sig = signals[s];
            const a = neurons[sig.fromIdx], b = neurons[sig.toIdx];
            if (!a || !b) continue;
            const t = sig.progress;
            let px, py, ps;
            if (sig.path) {
                // On a junction route: along the mesh, in screen space, with
                // its trail recorded here rather than in world space.
                if (!junctionsPlaced || !routePoint(sig.path, t, routeScratch)) continue;
                px = routeScratch.x; py = routeScratch.y; ps = 1;
                heat(routeScratch.v);
                pushTrail(sig, { x: px, y: py, screen: true });
            } else {
                const sx = a.wx + (b.wx - a.wx) * t;
                const sy = a.wy + (b.wy - a.wy) * t;
                const sz = a.wz + (b.wz - a.wz) * t;
                ps = CFG.PERSPECTIVE / (CFG.PERSPECTIVE + sz);
                px = sx * ps + W / 2;
                py = sy * ps + H / 2;
            }

            let color, r, glowR;
            if (sig.type === 'bridge') {
                color = CFG.COLOR_SIGNAL_BRIDGE; r = 3 * ps; glowR = 9 * ps;
            } else if (sig.type === 'ai') {
                color = CFG.COLOR_SIGNAL_AI; r = 2.2 * ps; glowR = 6 * ps;
            } else {
                color = CFG.COLOR_SIGNAL_BIO; r = 2.5 * ps; glowR = 7 * ps;
            }

            // Trail — fading line through trail points (skip when degraded).
            if (perfLevel === 1 && sig.trail.length > 1) {
                const tl = sig.trail.length;
                for (let i = 1; i < tl; i++) {
                    const t0 = sig.trail[i - 1], t1 = sig.trail[i];
                    let x0, y0, x1, y1;
                    if (t0.screen) {
                        x0 = t0.x; y0 = t0.y; x1 = t1.x; y1 = t1.y;
                    } else {
                        const ps0 = CFG.PERSPECTIVE / (CFG.PERSPECTIVE + t0.z);
                        const ps1 = CFG.PERSPECTIVE / (CFG.PERSPECTIVE + t1.z);
                        x0 = t0.x * ps0 + W / 2; y0 = t0.y * ps0 + H / 2;
                        x1 = t1.x * ps1 + W / 2; y1 = t1.y * ps1 + H / 2;
                    }
                    const segAlpha = (i / tl) * 0.45 * ps;
                    ctx.strokeStyle = rgba(color, segAlpha);
                    ctx.lineWidth = (i / tl) * r * 1.4;
                    ctx.beginPath();
                    ctx.moveTo(x0, y0);
                    ctx.lineTo(x1, y1);
                    ctx.stroke();
                }
            }

            // Glow — radial gradient is one of the more expensive ops, but we
            // only have a few signals so this is acceptable.
            if (perfLevel === 1) {
                const grd = ctx.createRadialGradient(px, py, 0, px, py, glowR);
                grd.addColorStop(0, rgba(color, 0.7 * ps));
                grd.addColorStop(1, rgba(color, 0));
                ctx.fillStyle = grd;
                ctx.beginPath();
                ctx.arc(px, py, glowR, 0, Math.PI * 2);
                ctx.fill();
            }

            // Core
            ctx.fillStyle = rgba(color, Math.min(1, 0.95 * ps));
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
            const alpha = Math.min(0.95, Math.min(ps * 0.8, 0.85) * n.presence * glow * tissueBoost);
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
                const ps = CFG.PERSPECTIVE / (CFG.PERSPECTIVE + b.z);
                if (ps < 0.2) continue;
                const px = b.x * ps + W / 2;
                const py = b.y * ps + H / 2;
                const lifeFrac = 1 - b.age / b.maxAge;
                const alpha = Math.min(1, lifeFrac * 1.4) * ps * b.presence;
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
        if (frameQueued || paused || !active) return;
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
        if (paused || !active) return;
        if (!reducedMotion && paceSkip(now)) { schedule(); return; }
        const frameMs = lastTime ? now - lastTime : 16.667;
        const dt = Math.min(frameMs / 16.667, 3); // normalize to ~60fps, cap at 3
        if (!reducedMotion && lastTime) paceVerdict(now, frameMs);
        lastTime = now;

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
            if (active) { lastTime = 0; resetPacing(performance.now()); warmupFrames = 90; schedule(); warmShapes(250); }
            else render(performance.now());
        },
        setPaused(p) {
            paused = !!p;
            if (!paused) { lastTime = 0; resetPacing(performance.now()); schedule(); }
        },
        setTheme(dark) { darkTheme = !!dark; refreshInk(); },
        poke,
        setFocus,
        resize(w, h, ratio) {
            if (!canvas) return;
            resize(w, h, ratio);
            // Resizing clears the backing store; an idle canvas would stay
            // blank until the next route asked for a frame.
            if (!active) render(performance.now());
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
            case 'focus':  engine.setFocus(m.area); break;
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

function startOnMainThread(el) {
    const env = environment();
    env.canvas = el;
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
        }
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
        setFocus(area) { post({ type: 'focus', area }); },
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
    focus(area) { if (backend) backend.setFocus(area || null); },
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
