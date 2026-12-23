import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportBook } from '../../export';
import { fullBook } from '../../export/testBook';
import { DEFAULTS, FORMATS, keepChoices, lastChoices, optionsFor, readChoices } from './choices';
import { choosable, choose, countWords, partlyChosen } from './sectionChoice';

let store: Record<string, string>;
beforeEach(() => {
	store = {};
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => store[k] ?? null,
		setItem: (k: string, v: string) => void (store[k] = v)
	});
});
afterEach(() => void vi.unstubAllGlobals());

describe('the choices of a project', () => {
	it('come back for it, and only who the writer is for another', () => {
		expect(lastChoices('a')).toEqual(DEFAULTS);
		const mine = { ...DEFAULTS, format: 'docx', numbers: 'roman', name: 'Wren' } as const;
		keepChoices('a', mine);
		expect(lastChoices('a')).toEqual(mine);
		expect(lastChoices('b')).toEqual({ ...DEFAULTS, name: 'Wren' });
	});

	it('are left at their defaults where what was kept makes no sense', () => {
		expect(
			readChoices({
				format: 'exe',
				numbers: 7,
				matter: 'yes',
				sections: [1],
				separator: '~',
				__proto__: { titles: false },
				extra: true
			})
		).toEqual({ ...DEFAULTS, separator: '~' });
		for (const bad of [
			'{',
			'[]',
			'null',
			'{"projects":[1],"writer":"x"}',
			'{"projects":{"a":3}}'
		]) {
			store['preston.export'] = bad;
			expect(lastChoices('a')).toEqual(DEFAULTS);
		}
	});

	it('are kept for the hundred latest projects', () => {
		for (let i = 0; i < 105; i++) keepChoices(`p${i}`, { ...DEFAULTS, titles: false });
		expect(lastChoices('p4').titles).toBe(true);
		expect(lastChoices('p5').titles).toBe(false);
	});

	it('do no harm where nothing can be kept', () => {
		vi.stubGlobal('localStorage', {
			getItem: () => {
				throw new Error('blocked');
			},
			setItem: () => {
				throw new Error('blocked');
			}
		});
		keepChoices('a', DEFAULTS);
		expect(lastChoices('a')).toEqual(DEFAULTS);
	});

	it('make a file in every format', async () => {
		for (const format of FORMATS) {
			// A book file is made of the rows (bookfile/).
			if (format === 'preston') continue;
			const { bytes, name } = await exportBook(
				fullBook(),
				format,
				optionsFor(format, { ...DEFAULTS, name: 'Wren', contact: '1 Quay' })
			);
			expect(bytes.length, name).toBeGreaterThan(100);
		}
	});
});

describe('choosing sections', () => {
	const row = (id: string, parentId: string | null, included = true) => ({
		id,
		parentId,
		included
	});
	const rows = [
		row('part', null),
		row('one', 'part'),
		row('a', 'one'),
		row('b', 'one'),
		row('two', 'part'),
		row('out', null, false),
		row('in-out', 'out')
	];

	it('chooses what is in one with it, and what it is in once all of that is', () => {
		let on = choose(rows, new Set(), 'a', true);
		expect([...on]).toEqual(['a']);
		expect([...partlyChosen(rows, on)]).toEqual(['one', 'part']);
		on = choose(rows, on, 'b', true);
		expect([...on].sort()).toEqual(['a', 'b', 'one']);
		on = choose(rows, on, 'two', true);
		expect(on.has('part')).toBe(true);
		on = choose(rows, on, 'a', false);
		expect([...on].sort()).toEqual(['b', 'two']);
		expect(choose(rows, on, 'part', false).size).toBe(0);
	});

	it('offers nothing that is left out of the book', () => {
		expect(choosable(rows).map((r) => r.id)).toEqual(['part', 'one', 'a', 'b', 'two']);
	});

	it('says how much there is', () => {
		const of = (...kinds: ('part' | 'chapter' | 'scene' | 'matter')[]) =>
			countWords(kinds.map((kind) => ({ kind })));
		expect(of('part', 'chapter', 'scene')).toBe('1 scene');
		expect(of('part', 'chapter', 'chapter')).toBe('2 chapters');
		expect(of('matter')).toBe('1 section');
	});
});
