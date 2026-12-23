import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Checker } from './checker.js';
import type { Language } from './languages.js';
import { findWords } from './words.js';

const folder = new URL('../../../static/dictionaries/', import.meta.url);
const read = (path: string) => new Uint8Array(readFileSync(new URL(path, folder)));
const { languages } = JSON.parse(new TextDecoder().decode(read('index.json'))) as {
	languages: Language[];
};

function checker(tag: string): Checker {
	const language = languages.find((one) => one.tag === tag)!;
	return new Checker({
		tag,
		script: language.script,
		affixes: read(language.affixes),
		words: language.words.map(read),
		common: new TextDecoder().decode(read(language.common!))
	});
}

const us = checker('en-US');
const gb = checker('en-GB');
/** What would be underlined in a text. */
const wrong = (text: string, by = us) =>
	findWords(text).flatMap(({ key, parts }) => {
		const bits = by.check(key);
		return parts.length === 1
			? bits
				? [text.slice(...parts[0])]
				: []
			: parts.filter((_, i) => bits & (1 << i)).map((part) => text.slice(...part));
	});

describe('right words', () => {
	it.each([
		[
			'plain prose',
			'The captain unfolded the letter, read it twice and burned it over the candle.'
		],
		['contractions', 'I can’t, won’t, shouldn’t’ve; they’d gone. She’ll say it’s ours.'],
		['possessives', 'The captain’s dogs’ bowls and James’s chair, the children’s room'],
		['contractions of any word', 'The captain’d know. There’d’ve been time. The dog’ll bark.'],
		['dropped letters', '’Tis nothin’ to me. Rock ’n’ roll. Get ’em, ol’ man. She’s goin’ ’ome.'],
		['hyphens', 'a well-known, half-finished, twenty-first-century T-shirt'],
		['stammering', '“W-what? Th-that is n-not mine, S-Sir.”'],
		['numbers', 'the 1st, 2nd, 3rd, 11th, 21st and 112th; 1980s, 10am, mp3, 4x4'],
		['capitals', 'STOP! DON’T TOUCH THAT! NASA and the NPCs'],
		['Roman numerals', 'Part XXVIII, Henry VIII, MCMLXXXIV'],
		['initials', 'J. R. R. Tolkien of the U.S. at 5 a.m.'],
		['accents', 'The naïve fiancée ate crème brûlée in a café. Voilà, déjà vu.'],
		['combined accents', 'a cafe\u0301 and a fianc\u0065\u0301'],
		['other scripts', 'She read Война и мир and Ελλάδα aloud: 日本語.'],
		['interrupted speech', '“But I never mea—” “Shut up.”'],
		['story words', 'The elven gryphon and two dwarves drew longswords.']
	])('%s', (_, text) => {
		expect(wrong(text)).toEqual([]);
	});
});

describe('wrong words', () => {
	it.each([
		['Teh captian recieved a leter.', ['Teh', 'captian', 'recieved', 'leter']],
		['I dont know. She cant have.', ['dont']],
		['He would’nt go.', ['would’nt']],
		['a well-knwon man', ['knwon']],
		['the 21th and the 12st', ['21th', '12st']],
		['HELLO WROLD, SHUT THE DOOOR', ['WROLD', 'DOOOR']],
		['in london with london’s people', ['london', 'london’s']],
		['the captian’s dog', ['captian’s']],
		['‘Shadwo,’ she said', ['Shadwo']],
		['definately seperate occured accomodate', ['definately', 'seperate', 'occured', 'accomodate']]
	])('%s', (text, expected) => {
		expect(wrong(text)).toEqual(expected);
	});
});

describe('two kinds of English', () => {
	it('spells each its own way', () => {
		const british = 'The colour of the grey theatre was realised';
		expect(wrong(british, gb)).toEqual([]);
		expect(wrong('colour, realised')).toEqual(['colour', 'realised']);
		expect(wrong('the color of honor', gb)).toEqual(['color', 'honor']);
		expect(wrong('the color of honor')).toEqual([]);
	});

	it('takes -ize in British English when asked to', () => {
		const oxford = checker('en-GB-oxendict');
		expect(wrong('She realized the colour was realised', gb)).toEqual(['realized']);
		expect(wrong('She realized the colour was realised', oxford)).toEqual([]);
	});

	it('knows British words its list lacks', () => {
		const text = 'Among the learned, an inquiry. He leant onward and spoiled the judgment.';
		expect(wrong(text, gb)).toEqual([]);
	});
});

describe('lists', () => {
	it('change what is right at once', () => {
		const one = checker('en-US');
		const text = 'Ysolde and Kael’thorin met Ysolde’s ysolde and Kaelthorin';
		expect(wrong(text, one)).toHaveLength(5);
		one.setLists([
			{ id: 'mine', words: ['Ysolde'] },
			{ id: 'subnotebook', words: ["Kael'thorin"] }
		]);
		expect(wrong(text, one)).toEqual(['ysolde', 'Kaelthorin']);
		expect(one.suggest('Kaelthorin')[0]).toBe("Kael'thorin");
		expect(one.suggest('ysolde')[0]).toBe('Ysolde');
		one.setLists([]);
		expect(wrong(text, one)).toHaveLength(5);
	});

	it('take a hyphenated name whole', () => {
		const one = checker('en-US');
		one.setLists([{ id: 'notebook', words: ['Al-Zahrik'] }]);
		expect(wrong('Al-Zahrik’s ship, Al-Zahrok’s ship', one)).toEqual(['Zahrok’s']);
	});
});

describe('suggestions', () => {
	it.each([
		['teh', 'the'],
		['recieve', 'receive'],
		['definately', 'definitely'],
		['becuase', 'because'],
		['tommorrow', 'tomorrow'],
		['dont', "don't"],
		['alot', 'a lot'],
		['london', 'London'],
		['Shadwo', 'Shadow'],
		['WROLD', 'WORLD'],
		["captian's", "captain's"],
		["'Shadwo", 'Shadow'],
		['resturant', 'restaurant']
	])('%s: %s comes first', (word, expected) => {
		expect(us.suggest(word)[0]).toBe(expected);
	});

	it('are all right themselves, and no more than asked for', () => {
		for (const word of ['wispered', 'lanturn', 'embarassed', 'neccessary']) {
			const found = us.suggest(word, { most: 4 });
			expect(found.length).toBeGreaterThan(0);
			expect(found.length).toBeLessThanOrEqual(4);
			for (const one of found)
				expect(one.split(' ').every((part) => us.check(part) === 0)).toBe(true);
		}
	});

	it('stop when their time is up', () => {
		const began = performance.now();
		us.suggest('incomprehensibilitiesness', { milliseconds: 1 });
		expect(performance.now() - began).toBeLessThan(60);
	});

	it('leave crude words out, though they are spelled right', () => {
		expect(us.check('shit')).toBe(0);
		expect(us.suggest('shiit')).not.toContain('shit');
	});
});
