// Rows as anyone may have stored them, which must never hold the page up.
import { describe, expect, it } from 'vitest';
import { shapeFrom, type Shape } from './model';
import { drawingSvg } from './paint';
import { partsOf } from './path';
import { plainPaint } from './testhost.svelte';
import { roughMeasure, wrapText } from './text';

const draw = (over: Partial<Shape>) =>
	drawingSvg(
		[
			shapeFrom({
				...{ id: 'a', kind: 'rect', sortKey: 'a0' },
				...{ box: { x: 0, y: 0, w: 100, h: 50 }, ...over }
			})
		],
		plainPaint,
		'',
		null
	);

describe('dashes', () => {
	it('are drawn as they are', () => {
		expect(draw({ style: { dashes: [4, 2] } })).toContain('stroke-dasharray="4 2"');
		expect(draw({ style: { dash: 'dashed' } })).toContain('stroke-dasharray="8 6"');
	});
	it('that nobody could see, or millions of them, make a plain line', () => {
		expect(draw({ style: { dashes: [0.1, 0.1] } })).not.toContain('dasharray');
		const box = { x: 0, y: 0, w: 1_000_000, h: 9 };
		expect(draw({ box, style: { dashes: [1, 1] } })).not.toContain('dasharray');
		const points = Array.from({ length: 5000 }, (_, i) => [(i % 2) * 1_000_000, i]);
		for (const kind of ['pen', 'path'] as const)
			expect(
				draw({
					kind,
					points: kind === 'path' ? [[0], ...points] : points,
					style: { dash: 'dotted' }
				})
			).not.toContain('dasharray');
	});
});

describe('a frame', () => {
	it('of next to nothing is none', () => {
		const points = [[0], [0, 0], [1e6, 1e6]];
		const path = shapeFrom({
			...{ id: 'p', kind: 'path', sortKey: 'a0', points },
			...{ box: { x: 0, y: 0, w: 1000, h: 1000 }, style: { frame: [1e-320, 1e-320] } }
		});
		expect(partsOf(path)[0].nodes.map((n) => n.at)).toEqual([
			[0, 0],
			[1e6, 1e6]
		]);
		expect(draw(path)).not.toMatch(/NaN|Infinity/);
	});
});

describe('words', () => {
	it('without a space are broken where they fit, and soon', () => {
		let count = 0;
		const measure: typeof roughMeasure = (text, ...rest) => {
			count += text.length;
			return roughMeasure(text, ...rest);
		};
		expect(wrapText('abcdefghij kl', 27, 10, false, measure)).toEqual(['abcd', 'efgh', 'ij', 'kl']);
		expect(wrapText('ab', 0, 10, false, measure)).toEqual(['a', 'b']);
		count = 0;
		expect(wrapText('x'.repeat(2000), 0, 16, false, measure)).toHaveLength(2000);
		expect(count).toBeLessThan(20_000);
	});
});
