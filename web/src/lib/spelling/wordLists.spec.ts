import { describe, expect, it } from 'vitest';
import { wordsOf, WordLists } from './wordLists.js';

const lists = (...words: string[]) => new WordLists([{ id: 'notebook', words }]);

describe('WordLists', () => {
	it('takes a name with its capital, or shouted, and no other way', () => {
		const names = lists('Mara');
		expect(names.has('Mara')).toBe(true);
		expect(names.has('MARA')).toBe(true);
		expect(names.has('mara')).toBe(false);
		expect(names.has('MAra')).toBe(false);
	});

	it('takes a word in small letters at the start of a sentence too', () => {
		const words = lists('skimmer');
		expect(['skimmer', 'Skimmer', 'SKIMMER'].every((word) => words.has(word))).toBe(true);
		expect(words.has('skiMMer')).toBe(false);
	});

	it('keeps capitals inside a word where they are', () => {
		const words = lists('McAra', 'NPC');
		expect(words.has('McAra')).toBe(true);
		expect(words.has('MCARA')).toBe(true);
		expect(words.has('Mcara')).toBe(false);
		expect(words.has('NPCs')).toBe(true);
		expect(words.has('npc')).toBe(false);
	});

	it('takes possessives and plurals', () => {
		const names = lists('Mara', 'Voss', "Kael'thorin", 'Kelly', 'scurry');
		for (const word of [
			"Mara's",
			'Maras',
			"MARA'S",
			"Voss's",
			'Vosses',
			"Kael'thorin's",
			'Kellys',
			'scurries',
			'Scurries'
		])
			expect(names.has(word), word).toBe(true);
		for (const word of ["mara's", 'Vosss', 'Kaelthorin', 'Marass', 'scurrys'])
			expect(names.has(word), word).toBe(false);
	});

	it('takes a name of several words word by word', () => {
		expect(wordsOf(' Mara  Voss ')).toEqual(['Mara', 'Voss']);
		expect(wordsOf('Ysolde Al‑Sayid')).toEqual(['Ysolde', 'Al-Sayid']);
		expect(wordsOf('')).toEqual([]);
		expect(lists('Mara Voss').has('Voss')).toBe(true);
	});

	it('counts several lists at once', () => {
		const both = new WordLists([
			{ id: 'mine', words: ['skimmer'] },
			{ id: 'subnotebook', words: ['Mara'] }
		]);
		expect(both.has('skimmer') && both.has('Mara')).toBe(true);
		expect(both.names).toEqual(['skimmer', 'Mara']);
	});

	it('lets an ignored word through without its plural, and never offers it', () => {
		const words = new WordLists([{ id: 'ignored', words: ['teh'], ignored: true }]);
		expect(words.has('teh') && words.has('Teh')).toBe(true);
		expect(words.has('tehs')).toBe(false);
		expect(words.names).toEqual([]);
	});
});
