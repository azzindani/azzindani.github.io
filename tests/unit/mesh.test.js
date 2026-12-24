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

    it('is drawn with straight lines only', () => {
        expect(src).not.toMatch(/quadraticCurveTo|bezierCurveTo/);
    });
});
