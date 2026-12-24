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
        });
    }

    it('has a neuron for every vertex of every figure', () => {
        const spare = Number(src.match(/SMALL_COUNT: (\d+)/)[1]);
        for (const fig of ['BRAIN', 'HEAD', 'ARM']) {
            expect(spare).toBeGreaterThanOrEqual(nums(`${fig}_MESH_XY`).length / 2);
        }
    });

    it('is drawn with straight lines only', () => {
        expect(src).not.toMatch(/quadraticCurveTo|bezierCurveTo/);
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
