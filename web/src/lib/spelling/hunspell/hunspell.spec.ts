import { describe, expect, it } from 'vitest';
import { CASES } from './cases.js';
import { Dictionary } from './dictionary.js';
import { suggest } from './suggest.js';

const bytes = (text: string) => new TextEncoder().encode(text);
const open = (aff: string, dic: string) => new Dictionary(bytes(aff), bytes(dic));

describe('agrees with Hunspell about', () => {
	it.each(CASES)('$name', ({ aff, dic, right, wrong }) => {
		const dictionary = open(aff, dic);
		expect(right.filter((word) => !dictionary.check(word))).toEqual([]);
		expect(wrong.filter((word) => dictionary.check(word))).toEqual([]);
	});
});

describe('Dictionary', () => {
	it('reads files in an older encoding', () => {
		const latin = (text: string) => Uint8Array.from(text, (one) => one.charCodeAt(0));
		const dictionary = new Dictionary(
			latin('SET ISO8859-1\nSFX \xe9 Y 1\nSFX \xe9 0 s .'),
			latin('1\ncaf\xe9/\xe9')
		);
		expect(dictionary.check('cafés')).toBe(true);
		expect(dictionary.check('cafe')).toBe(false);
	});

	it('capitalizes a Turkish name the Turkish way', () => {
		const dictionary = open('SET UTF-8\nLANG tr_TR', '1\nİzmir');
		expect(dictionary.check('İZMİR')).toBe(true);
		expect(dictionary.check('IZMIR')).toBe(false);
	});

	it('passes over notes, comments and escaped slashes in a word list', () => {
		const dictionary = open('SET UTF-8', '3\nriver\tpo:noun\nlake po:noun\n1\\/2\n# a note\n');
		expect(['river', 'lake', '1/2'].filter((word) => !dictionary.check(word))).toEqual([]);
		expect(dictionary.check('a')).toBe(false);
	});

	it('opens a damaged file rather than failing', () => {
		const dictionary = open(
			'SFX\nPFX A\nSFX B Y x\nREP\nAF\nCOMPOUNDRULE 1\nMAP 1\n\0',
			'a/ZZ\n\n/'
		);
		expect(dictionary.check('a')).toBe(true);
	});

	it('gives up on a word that could be cut endlessly', () => {
		const dictionary = open('COMPOUNDFLAG C\nCOMPOUNDMIN 1', '3\na/C\naa/C\naaa/C');
		const began = performance.now();
		expect(dictionary.check('a'.repeat(90) + 'b')).toBe(false);
		expect(dictionary.check('a'.repeat(5000))).toBe(false);
		expect(performance.now() - began).toBeLessThan(500);
	});
});

describe('suggest', () => {
	const aff = `SET UTF-8
TRY esianrtolcdugmphbyfvkwz
NOSUGGEST !
REP 2
REP f ph
REP alot a_lot
MAP 1
MAP uúü
OCONV 1
OCONV ' ’
SFX S Y 1
SFX S 0 s .`;
	const dic = `11
phone/S
fine
a
lot
damn/!
dam
mütze
Lisbon
don't
understand/S
house`;
	const dictionary = open(aff, dic);

	it.each([
		['fone', 'phone'],
		['alot', 'a lot'],
		['mutze', 'mütze'],
		['lisbon', 'Lisbon'],
		['dont', 'don’t'],
		['FONES', 'PHONES'],
		['Huose', 'House'],
		['undrestnads', 'understands']
	])('%s: %s', (word, expected) => {
		expect(suggest(dictionary, word)[0]).toBe(expected);
	});

	it('never offers what the dictionary marks as not to be offered', () => {
		expect(suggest(dictionary, 'damnn')).toEqual(['dam']);
	});

	it('offers names first', () => {
		expect(suggest(dictionary, 'Finne', { names: ['Finney'] })[0]).toBe('Finney');
	});

	it('gives nothing for what is like nothing', () => {
		expect(suggest(dictionary, 'xqzjwv')).toEqual([]);
	});
});
