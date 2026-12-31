import { common, createLowlight } from 'lowlight';
import { describe, expect, it, vi } from 'vitest';
import { withinLimits } from './colored';

const words = (n: number) => 'the tide comes in over the flat sand '.repeat(n / 37);
const plain = (c: { children: unknown[] }) => c.children.length === 1;

describe('the colors of code', () => {
	it('are those of its language, and of a short one in none', () => {
		const all = withinLimits(createLowlight(common));
		expect(plain(all.highlight('js', 'const a = 1; // one'))).toBe(false);
		expect(plain(all.highlightAuto('const a = 1; // one\nreturn a;'))).toBe(false);
		expect(all.registered('js')).toBe(true);
	});

	it('are left out of what is too long, and every word stays', () => {
		const all = withinLimits(createLowlight(common));
		const [long, longer] = [words(8_000), words(200_000)];
		const began = performance.now();
		expect(all.highlightAuto(long).children).toEqual([{ type: 'text', value: long }]);
		expect(all.highlight('cpp', longer).children).toEqual([{ type: 'text', value: longer }]);
		expect(performance.now() - began).toBeLessThan(200);
	});

	it('are read once, and many blocks at a time take no longer than a few', () => {
		const from = createLowlight(common);
		let time = 0;
		const read = vi.fn((_: string, text: string) => {
			time += 60;
			return from.highlight('js', text);
		});
		const all = withinLimits({ ...from, highlight: read as never }, () => time);
		const pass = () => {
			for (let i = 0; i < 10; i++) all.highlight('js', `let a${i} = 1;`);
		};
		pass();
		expect(read).toHaveBeenCalledTimes(4);
		// A key pressed later: those read stay, and some more are.
		time += 1000;
		pass();
		expect(read).toHaveBeenCalledTimes(8);
		time += 1000;
		pass();
		pass();
		expect(read).toHaveBeenCalledTimes(10);
	});
});
