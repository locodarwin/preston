import { describe, expect, it } from 'vitest';
import vectors from '../../../../../shared/doc-vectors.json';
import { blocksOfText, blocksToPut, readsWhole } from './read';

describe('a text to put back', () => {
	it('is read whole, however it is written down', () => {
		const texts = [...vectors.parse, ...vectors.render].map((v) => v.md);
		expect(texts.length).toBeGreaterThan(400);
		expect(texts.filter((md) => !readsWhole(md, blocksOfText(md)))).toEqual([]);
	});

	it('is told from one that lost a word', () => {
		const md = 'No. She would not.\n\nMr. Vale *la*ughed &amp; left.';
		const all = blocksOfText(md);
		expect(readsWhole(md, all)).toBe(true);
		expect(readsWhole(md, all.slice(1))).toBe(false);
		expect(readsWhole(md, blocksOfText('She would not.\n\nMr. Vale laughed & left.'))).toBe(false);
		expect(readsWhole(md, blocksOfText('No. She would not.\n\nVale laughed & left.'))).toBe(false);
		// In another order they are not the same text either.
		expect(readsWhole(md, [...all].reverse())).toBe(false);
	});

	it('may begin a list item with a box, whose kind is no word of it', () => {
		for (const md of [
			'- > [!NOTE]\n  > Low tide.',
			'> 1. > [!TIP]\n>    > Low tide.',
			'- [ ] > [!TIP]\n  > Low tide.'
		])
			expect(readsWhole(md, blocksOfText(md)), md).toBe(true);
		// So are the numbers of a list in a quote in a list.
		const list = '- > 1986. Low tide.\n  > 1987. High tide.';
		expect(readsWhole(list, blocksOfText(list))).toBe(true);
		// The same letters where they are words still count.
		expect(readsWhole('- [!NOTE] Low tide.', blocksOfText('- Low tide.'))).toBe(false);
	});

	it('is refused where words would be lost', () => {
		expect(blocksToPut('No. She would not.')).toHaveLength(1);
		expect(() => blocksToPut('Here.\n\n[Vale]: /lantern "The keeper"')).toThrow(/would be lost/);
	});
});
