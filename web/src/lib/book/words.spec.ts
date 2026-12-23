import { describe, expect, it } from 'vitest';
import vectors from '../../../../shared/word-vectors.json';
import { countWords, lastWords, wordsLabel, wordsOf, wordTotals } from './words';

describe('countWords', () => {
	// A draft's words are counted by the server (countWords in syncer), which
	// is held to the same answers.
	it('counts as the server does', () => {
		expect(vectors.length).toBeGreaterThan(15);
		for (const v of vectors) expect(countWords(v.text), v.text).toBe(v.words);
	});

	it('counts what is written, not the marks around it', () => {
		expect(countWords('')).toBe(0);
		expect(countWords('She shut the door.')).toBe(4);
		expect(countWords('# The gate\n\n**Un**done, *again*.\n\n- one\n- two')).toBe(6);
		expect(countWords('> A line\\\nand another')).toBe(4);
	});

	it('leaves out addresses, pictures, tags and comments', () => {
		expect(countWords('See [the ford](/projects/p?section=s) now')).toBe(4);
		expect(countWords('Before ![a wide river](/x.png) after')).toBe(2);
		expect(countWords('<u>under</u> <!-- not this --> line')).toBe(2);
		// An empty line between two paragraphs.
		expect(countWords('One\n\n&nbsp;\n\ntwo')).toBe(2);
		expect(lastWords('One\n\n&nbsp;\n\ntwo', 5)).toBe('One two');
	});

	it('takes hyphens and apostrophes as part of a word, and a dash as a gap', () => {
		expect(countWords("a well-kept garden isn't hers")).toBe(5);
		expect(countWords('She stopped\u2014listened \u2013 and ran')).toBe(5);
		expect(countWords('***')).toBe(0);
	});

	it('counts words in other scripts', () => {
		expect(countWords('Elle a été là')).toBe(4);
		expect(countWords('Она закрыла дверь')).toBe(3);
	});

	const row = (id: string, parentId: string | null, body: string, more = {}) => ({
		id,
		parentId,
		sortKey: id,
		kind: 'scene' as const,
		role: '' as const,
		title: '',
		numbered: true,
		included: true,
		body,
		...more
	});

	it('adds up sections, without what is left out or stands around the book', () => {
		const sections = [
			row('a', null, 'For Ada', { kind: 'matter' }),
			row('b', null, 'one', { kind: 'chapter' }),
			row('c', 'b', 'two three'),
			row('d', 'b', 'four five six', { included: false }),
			row('e', null, '', { kind: 'chapter', included: false }),
			row('f', 'e', 'seven')
		];
		expect(wordsOf(sections)).toBe(3);
		// Each still says how long it is.
		expect(Object.fromEntries(wordTotals(sections).of)).toEqual({
			a: 2,
			b: 3,
			c: 2,
			d: 3,
			e: 1,
			f: 1
		});
		// What is being typed counts before it is in the row.
		expect(wordTotals(sections, () => 1).book).toBe(2);
	});

	it('says how many', () => {
		expect(wordsLabel(1)).toBe('1 word');
		expect(wordsLabel(12480)).toBe('12,480 words');
	});
});

describe('lastWords', () => {
	it('gives the end of a text', () => {
		expect(lastWords('She went in and **shut** the door.', 4)).toBe('…and shut the door.');
		expect(lastWords('The door.', 4)).toBe('The door.');
		expect(lastWords('', 4)).toBe('');
	});
});
