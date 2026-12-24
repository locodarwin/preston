import { describe, expect, it } from 'vitest';
import { around, bestLine, foldLines, mark } from './excerpt';

const said = (parts: { text: string; hit: boolean }[]) =>
	parts.map((p) => (p.hit ? `[${p.text}]` : p.text)).join('');

describe('the words around what was found', () => {
	it('is the line with the most of them, the first of those', () => {
		const lines = foldLines(['A cold day.', 'The cold frame.', 'A frame, cold.', 'Nothing.']);
		expect(bestLine(lines, ['cold', 'frame'])).toBe(1);
		expect(bestLine(lines, ['cold'])).toBe(0);
		expect(bestLine(lines, ['warm'])).toBe(-1);
		expect(bestLine(lines, [])).toBe(-1);
	});

	it('marks each of them as it is written, whatever its case and accents', () => {
		expect(said(around('Le Café et le CAFE\u0301.', ['cafe']))).toBe(
			'Le [Café] et le [CAFE\u0301].'
		);
		expect(said(around('Straße und strasse', ['strasse']))).toBe('[Straße] und [strasse]');
	});

	it('cuts a long line at a word a little before, and says that it did', () => {
		const line = `${'before it all '.repeat(20)}the heron ${'and after '.repeat(60)}`;
		const text = said(around(line, ['heron']));
		expect(text).toMatch(/^…all before it all the \[heron\] and after /);
		expect(text.endsWith('…')).toBe(true);
		expect(text.length).toBeLessThan(240);
	});

	it('cuts no character in half', () => {
		const text = said(around(`${'🌱'.repeat(50)}heron${'🌱'.repeat(300)}`, ['heron']));
		expect(text).toContain('[heron]');
		expect(text.isWellFormed()).toBe(true);
	});

	it('joins what overlaps, and leaves nothing out', () => {
		expect(said(mark('coldframe', ['cold', 'ldfr']))).toBe('[coldfr]ame');
		expect(said(mark('Nothing', []))).toBe('Nothing');
		expect(mark('', ['a'])).toEqual([]);
	});
});
