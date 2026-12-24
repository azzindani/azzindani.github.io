import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../../js/neural-bg.js', import.meta.url), 'utf8');
const data = (name) => [...src.match(new RegExp(`const ${name} =([\\s\\S]*?);\\n`))[1]
    .matchAll(/'([^']*)'/g)].map(m => m[1]).join('');
const nums = (name) => data(name).trim().split(/\s+/).map(Number);

describe('figure meshes', () => {
    for (const fig of ['BRAIN', 'HEAD', 'ARM']) {
        it(`${fig} has a depth for every node and every edge`, () => {
            const nodes = nums(`${fig}_MESH_XY`).length / 2;
            const edges = nums(`${fig}_MESH_E`);
            const z = nums(`${fig}_MESH_Z`);
            // A node with no z would stay behind while the figure turns.
            expect(z.length).toBe(nodes);
            expect(z.every(Number.isFinite)).toBe(true);
            expect(data(`${fig}_MESH_D`).length).toBe(edges.length / 2);
            expect(Math.max(...edges)).toBeLessThan(nodes);
            // Which way each node faces, a hex digit for x, y and depth.
            expect(data(`${fig}_MESH_N`)).toMatch(new RegExp(`^[0-9a-f]{${3 * nodes}}$`));
        });
    }

    it('has a neuron for every vertex of every figure', () => {
        const [, ai, bio] = src.match(/SMALL_COUNT: \{ ai: (\d+), bio: (\d+) \}/).map(Number);
        for (const [fig, spare] of [['BRAIN', bio], ['HEAD', bio], ['ARM', ai]]) {
            expect(spare).toBeGreaterThanOrEqual(nums(`${fig}_MESH_XY`).length / 2);
        }
    });

    it('has a brain with a far side, so it can spin', () => {
        // A closed surface: every edge has a face either side, so E = 3V - 6 or so.
        expect(nums('BRAIN_MESH_E').length / 2).toBeGreaterThan(2.9 * nums('BRAIN_MESH_XY').length / 2);
        const z = nums('BRAIN_MESH_Z');
        expect(Math.min(...z)).toBeLessThan(-30);
        expect(Math.max(...z)).toBeGreaterThan(30);
    });

    it('is drawn with straight lines only', () => {
        expect(src).not.toMatch(/quadraticCurveTo|bezierCurveTo/);
    });
});

describe('the arm at work', () => {
    const xy = nums('ARM_MESH_XY'), z = nums('ARM_MESH_Z'), edges = nums('ARM_MESH_E');
    const parts = data('ARM_MESH_P'), n = z.length;
    const rig = new Function(`return ${src.match(/const ARM_RIG = (.*);/)[1]}`)();
    const pairs = edges.filter((_, i) => i % 2 === 0).map((a, i) => [a, edges[2 * i + 1]]);

    it('is made of rigid parts: no wire joins two of them', () => {
        expect(parts.length).toBe(n);
        expect(new Set(parts).size).toBe(7 + rig.crates);
        for (const [a, b] of pairs) expect(parts[a]).toBe(parts[b]);
    });

    // The engine's own code, run on the figure as the generator wrote it.
    const start = () => {
        const from = src.indexOf('    const RIG = ARM_RIG'), to = src.indexOf('    // ── The face, talking');
        const col = (f) => Float32Array.from({ length: n }, (_, i) => f(i));
        const still = { x: col(i => xy[2 * i]), y: col(i => xy[2 * i + 1]), d: col(i => z[i]), nx: col(() => 0), ny: col(() => 0), nd: col(() => 1) };
        const T = { n, still, parts: Uint8Array.from(parts, Number), posed: 0, frame: rig.frame.map(([x, y, d]) => ({ x, y, d })) };
        for (const c in still) T[c] = still[c].slice();
        const engine = new Function('ARM_RIG', 'T', `const ENV = {}, reducedMotion = false, formAmount = 1;
            ${src.slice(from, to)}
            return { step: (dt) => updateArm(T, dt), work, get job() { return job; } };`)(rig, T);
        const middle = (c) => {
            const m = [0, 0, 0]; let k = 0;
            for (let i = 0; i < n; i++) if (T.parts[i] === 7 + c) { m[0] += T.x[i]; m[1] += T.y[i]; m[2] += T.d[i]; k++; }
            return m.map(v => v / k);
        };
        return { T, engine, middle };
    };
    const long = (T, [a, b]) => Math.hypot(T.x[a] - T.x[b], T.y[a] - T.y[b], T.d[a] - T.d[b]);
    // The crates' size as drawn, in the box's units.
    const size = rig.crate * Math.hypot(...rig.frame[1]);

    it('bends nothing, and never pushes one crate through another', () => {
        const { T, engine, middle } = start();
        const was = pairs.map(p => long({ ...T, ...T.still }, p));
        let most = 0;
        for (let i = 0; i < 6000; i++) {
            engine.step(1);
            most = Math.max(most, engine.job ? engine.job.done.length : 0);
            if (i % 20) continue;
            pairs.forEach((p, k) => expect(Math.abs(long(T, p) - was[k])).toBeLessThan(0.02));
            for (const [a, b] of [[0, 1], [0, 2], [1, 2]]) {
                const p = middle(a), q = middle(b);
                expect(Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])).toBeGreaterThan(size * 0.98);
            }
        }
        expect(most).toBeGreaterThan(6);
    });

    it('starts from the pose it is drawn in', () => {
        const { T, engine } = start();
        for (let i = 0; i < 48; i++) engine.step(1);
        const off = Math.max(...Array.from(T.x, (x, i) => Math.hypot(x - T.still.x[i], T.y[i] - T.still.y[i])));
        expect(off).toBeLessThan(0.5);
    });

    it('stops where it is, and undoes what it did, back to the start', () => {
        const { T, engine, middle } = start();
        const home = [0, 1, 2].map(middle);
        while (!engine.job || engine.job.done.length < 2 || engine.job.held < 0) engine.step(1);
        engine.work('stop');
        for (let i = 0; i < 90; i++) engine.step(1);
        const x = T.x.slice();
        for (let i = 0; i < 90; i++) engine.step(1);
        expect(T.x).toEqual(x);
        for (let k = 0; k < 5; k++) engine.work('undo');       // more than there is to undo
        for (let i = 0; i < 4000; i++) engine.step(1);
        expect(engine.job).toMatchObject({ held: -1, undoing: false, stopped: true });
        [0, 1, 2].forEach(c => middle(c).forEach((v, i) => expect(v).toBeCloseTo(home[c][i], 1)));
        engine.work('go');
        for (let i = 0; i < 600; i++) engine.step(1);
        expect(engine.job.done.length).toBeGreaterThan(0);
    });
});

describe('the face, talking', () => {
    const lists = data('HEAD_MESH_M').split(',').map(l => l.trim().split(' ').map(Number));
    const n = nums('HEAD_MESH_Z').length, y = nums('HEAD_MESH_XY').filter((_, i) => i % 2);
    it('has five movements, each of real vertices', () => {
        expect(lists.length).toBe(5);
        for (const l of lists) {
            expect(l.length % 4).toBe(0);
            for (let i = 0; i < l.length; i += 4) expect(l[i]).toBeLessThan(n);
        }
    });
    it('drops the chin with the jaw, and leaves the brow alone', () => {
        const down = new Map();
        for (let i = 0; i < lists[0].length; i += 4) down.set(lists[0][i], lists[0][i + 2]);
        const byHeight = y.map((v, i) => [v, down.get(i) || 0]).sort((a, b) => a[0] - b[0]);
        byHeight.slice(0, n / 4).forEach(([, d]) => expect(d).toBe(0));
        byHeight.slice(-10).forEach(([, d]) => expect(d).toBeGreaterThan(30));
    });
});

describe('frame pacing', () => {
    // The engine's own pacing code, run against a simulated screen.
    const from = src.indexOf('    let vsync = 16.667;');
    const pacing = new Function(`let lastTime = 0, warmupFrames = 0;
        ${src.slice(from, src.indexOf('    function animate(now)', from))}
        return (now) => {
            if (paceSkip(now)) return false;
            if (lastTime) paceVerdict(now, now - lastTime);
            lastTime = now;
            return true;
        };`);
    // hiccup: half a second of slow frames in the middle, as a transition has.
    const drawnPerSecond = (hz, cost, hiccup = 0) => {
        const frame = pacing();
        let drawn = 0, busy = 0, t = 1000;
        for (let n = 1; t < 21000; n++) {
            t += 1000 / hz;
            if (t < busy) continue;
            // Every few seconds one callback is stamped early.
            if (frame(n % 400 ? t : t - 550 / hz)) {
                drawn++;
                busy = t + (hiccup && t > 9000 && t < 9500 ? hiccup : cost);
            }
        }
        return drawn / 20;
    };
    it('aims for 90 or better, at an even share of the refresh rate', () => {
        for (const [hz, fps] of [[60, 60], [75, 75], [90, 90], [120, 120], [144, 144], [240, 120]]) {
            expect(drawnPerSecond(hz, 3)).toBeGreaterThan(fps * 0.95);
            expect(drawnPerSecond(hz, 3)).toBeLessThan(fps * 1.05);
        }
    });
    it('falls to an even 60 on a 120Hz screen that cannot hold 120', () => {
        expect(drawnPerSecond(120, 10)).toBeGreaterThan(57);
        expect(drawnPerSecond(120, 10)).toBeLessThan(63);
    });
    it('a short hiccup does not halve the rate after it', () => {
        expect(drawnPerSecond(60, 3, 25)).toBeGreaterThan(57);
        expect(drawnPerSecond(120, 3, 14)).toBeGreaterThan(114);
    });
    it('settles on an even 30 only where 60 cannot be held', () => {
        const fps = drawnPerSecond(60, 20);
        expect(fps).toBeGreaterThan(27);
        expect(fps).toBeLessThan(33);
    });
});
