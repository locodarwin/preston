import { describe, expect, it } from 'vitest';
import { pulled } from './arrange';
import { fmt } from './geometry';
import { shapeFrom, type Point } from './model';
import * as path from './path';

const wave = [[0], [0, 0, 0, 0, 10, 20], [30, 0, 20, -20, 30, 0], [1], [0, 5], [9, 5], [9, 9]];
const near = (a: Point, b: Point) => {
	expect(a[0]).toBeCloseTo(b[0]);
	expect(a[1]).toBeCloseTo(b[1]);
};

describe('paths', () => {
	it('are the same once taken apart and put together', () => {
		expect(path.pack(path.unpack(wave))).toEqual(wave);
		expect(path.dOf(path.unpack(wave), fmt)).toBe('M0 0C10 20 20 -20 30 0M0 5L9 5L9 9Z');
	});
	it('take any numbers without failing', () => {
		expect(path.unpack([[1], [3], [1, 2]])).toEqual([{ closed: false, nodes: [{ at: [1, 2] }] }]);
		expect(path.unpack([[1, 2]])).toHaveLength(1);
		expect(path.unpack(null)).toEqual([]);
	});
	it('have the box they are drawn in, not the one of their handles', () => {
		const [curve] = path.unpack([[0], [0, 0, 0, 0, 0, 100], [100, 0, 100, 100, 100, 0]]);
		expect(path.boundsOfParts([curve])).toEqual({ x: 0, y: 0, w: 100, h: 75 });
	});
	it('stretch with their box, and are written anew where they are', () => {
		const s = shapeFrom({
			...{ id: 'p', kind: 'path', sortKey: 'a' },
			box: { x: 10, y: 10, w: 20, h: 40 },
			points: [[0], [0, 0], [10, 10]],
			style: { frame: [10, 10] }
		});
		const parts = path.partsOf(s);
		near(parts[0].nodes[1].at, [30, 50]);
		const again = path.shapedBy(s, path.moveNode(parts, { part: 0, node: 1 }, [10, 0]));
		expect(again.box).toEqual({ x: 10, y: 10, w: 30, h: 40 });
		near(path.partsOf(again)[0].nodes[1].at, [40, 50]);
	});
	it('stay as they run when a point is put in', () => {
		const parts = path.unpack([[0], [0, 0, 0, 0, 10, 20], [30, 0, 20, -20, 30, 0]]);
		const more = path.addNode(parts, { part: 0, node: 0 }, 0.4);
		const [whole] = path.piecesOf(parts[0]);
		const [, second] = path.piecesOf(more[0]);
		near(path.pointOn(second, 0.5), path.pointOn(whole, 0.7));
		expect(path.removeNode(more, { part: 0, node: 1 })[0].nodes).toHaveLength(2);
		expect(path.removeNode(parts, { part: 0, node: 1 })).toEqual([]);
	});
	it('turn the handle across with one that is moved, but not at a corner', () => {
		const at = { part: 0, node: 1 };
		const smooth = path.setSmooth(path.unpack([[0], [0, 0], [10, 0], [20, 10]]), at, true);
		expect(path.isSmooth(smooth[0].nodes[1])).toBe(true);
		const turned = path.moveHandle(smooth, at, 'after', [10, 8]);
		expect(turned[0].nodes[1].before![0]).toBeCloseTo(10);
		const corner = path.moveHandle(smooth, at, 'after', [10, 8], true);
		expect(corner[0].nodes[1].before).toEqual(smooth[0].nodes[1].before);
		expect(path.setSmooth(smooth, at, false)[0].nodes[1]).toEqual({ at: [10, 0] });
	});
	it('close, and curve through the points they were drawn with', () => {
		const ring = path.curveThrough(
			[
				[0, 0],
				[10, 0],
				[10, 10]
			],
			true
		);
		expect(ring.nodes.every(path.isSmooth)).toBe(true);
		expect(path.piecesOf(ring)).toHaveLength(3);
		expect(path.piecesOf(path.setClosed([ring], 0, false)[0])).toHaveLength(2);
	});
	it('drawn by hand lose the points that make no difference', () => {
		const line = Array.from({ length: 50 }, (_, i): Point => [i, i % 2 ? 0.1 : 0]);
		expect(path.thin(line, 0.5)).toEqual([line[0], line[49]]);
		expect(
			path.thin(
				[
					[0, 0],
					[5, 5],
					[10, 0]
				],
				0.5
			)
		).toHaveLength(3);
	});
});

describe('sizing by a handle', () => {
	it('leaves the side across where it is, turned or not', () => {
		const box = { x: 0, y: 0, w: 100, h: 40 };
		expect(pulled(box, 0, 'w', [-10, 5])).toEqual({ x: -10, y: 0, w: 110, h: 40 });
		// Turned a quarter, its right side is at the bottom: pulled down, it grows longer.
		const down = pulled(box, 90, 'e', [0, 20]);
		expect(down.w).toBeCloseTo(120);
		expect(down.y + down.h / 2 - down.w / 2).toBeCloseTo(-30);
		expect(pulled(box, 0, 'se', [100, 0], { keep: true })).toMatchObject({ w: 200, h: 80 });
	});
});
