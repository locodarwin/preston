import { describe, expect, it } from 'vitest';
import { Counts, headingOf, layOut, place, writeNumber } from './outline';
import type { SectionRow } from './source';

let n = 0;
const row = (id: string, kind: SectionRow['kind'], more: Partial<SectionRow> = {}): SectionRow => ({
	id,
	kind,
	parentId: null,
	role: '',
	title: '',
	numbered: true,
	included: true,
	sortKey: `a${String(n++).padStart(4, '0')}`,
	...more
});
const style = { numbers: 'words', sceneTitles: false, language: 'en-US' } as const;

describe('numbers', () => {
	it('are written in words, digits or Roman numerals', () => {
		expect([1, 20, 21, 99, 100, 342].map((x) => writeNumber(x, 'words'))).toEqual([
			'One',
			'Twenty',
			'Twenty-One',
			'Ninety-Nine',
			'One Hundred',
			'Three Hundred Forty-Two'
		]);
		expect([4, 9, 14, 40, 1994].map((x) => writeNumber(x, 'roman'))).toEqual([
			'IV',
			'IX',
			'XIV',
			'XL',
			'MCMXCIV'
		]);
		expect(writeNumber(3, 'words', 'de')).toBe('3');
		expect(writeNumber(3, 'none')).toBe('');
	});

	it('go through the parts and pass over what stands outside them', () => {
		const placed = place([
			row('title', 'matter', { role: 'title-page' }),
			row('pro', 'chapter', { role: 'prologue' }),
			row('p1', 'part'),
			row('c1', 'chapter', { parentId: 'p1' }),
			row('cut', 'chapter', { parentId: 'p1', included: false }),
			row('mid', 'chapter', { parentId: 'p1', role: 'interlude' }),
			row('plain', 'chapter', { parentId: 'p1', numbered: false }),
			row('p2', 'part'),
			row('c2', 'chapter', { parentId: 'p2' }),
			row('epi', 'chapter', { role: 'epilogue' })
		]);
		const labels = Object.fromEntries(placed.map((p) => [p.row.id, headingOf(p, style).label]));
		expect(labels).toEqual({
			title: 'Title page',
			pro: 'Prologue',
			p1: 'Part One',
			c1: 'Chapter One',
			cut: '',
			mid: 'Interlude',
			plain: '',
			p2: 'Part Two',
			c2: 'Chapter Two',
			epi: 'Epilogue'
		});
	});
});

describe('the page', () => {
	const rows = [
		row('part', 'part', { title: 'Harbor' }),
		row('one', 'chapter', { parentId: 'part', title: 'Rain' }),
		row('a', 'scene', { parentId: 'one' }),
		row('b', 'scene', { parentId: 'one', included: false }),
		row('two', 'chapter')
	];
	it('puts the headings of what only holds others over the first text in it', () => {
		const out = layOut(place(rows), style, () => false);
		expect(out.map((r) => [r.id, r.headings.map((h) => h.id), r.separator, r.excluded])).toEqual([
			['a', ['part', 'one'], false, false],
			['b', [], true, true],
			['two', ['two'], false, false]
		]);
	});
	it("never hides a chapter's own words", () => {
		const out = layOut(place(rows), style, (id) => id === 'one');
		expect(out.map((r) => r.id)).toEqual(['one', 'a', 'b', 'two']);
	});
});

describe('counts', () => {
	it('go up to the book, less what is left out and the matter around it', () => {
		const rows = [
			row('ded', 'matter', { role: 'dedication' }),
			row('one', 'chapter'),
			row('a', 'scene', { parentId: 'one' }),
			row('b', 'scene', { parentId: 'one', included: false })
		];
		const c = new Counts();
		c.setOutline(place(rows));
		c.set('ded', { words: 5, chars: 20 });
		c.set('a', { words: 10, chars: 50 });
		c.set('b', { words: 7, chars: 30 });
		expect(c.set('a', { words: 10, chars: 50 })).toBe(false);
		expect(c.set('a', { words: 12, chars: 60 })).toBe(true);
		expect([c.of('ded').words, c.of('one').words, c.of('b').words, c.book.words]).toEqual([
			5, 12, 7, 12
		]);
		c.setOutline(place(rows.map((r) => ({ ...r, included: true }))));
		expect([c.of('one').words, c.book.words]).toEqual([19, 19]);
	});
});
