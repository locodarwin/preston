import { describe, expect, it } from 'vitest';
import { findWords, plainWord } from './words.js';

const keys = (text: string) => findWords(text).map((word) => word.key);

describe('findWords', () => {
	it('gives each word its place', () => {
		const text = 'The  old “lantern” swung.';
		expect(findWords(text).map(({ from, to }) => text.slice(from, to))).toEqual([
			'The',
			'old',
			'lantern',
			'swung'
		]);
	});

	it('reads straight and curly apostrophes alike', () => {
		expect(keys("don't")).toEqual(["don't"]);
		expect(keys('don’t')).toEqual(["don't"]);
		expect(keys('Kael’thorin’s')).toEqual(["Kael'thorin's"]);
	});

	it('keeps an apostrophe against a word, which may be a quote', () => {
		expect(keys('’Tis goin’ now')).toEqual(["'Tis", "goin'", 'now']);
		expect(keys("'Run,' she said")).toEqual(["'Run", 'she', 'said']);
		expect(keys("the dogs' bowls")).toEqual(['the', "dogs'", 'bowls']);
	});

	it('knows the pieces of a hyphenated word', () => {
		const text = 'a well-knwon man';
		const word = findWords(text)[1];
		expect(word.key).toBe('well-knwon');
		expect(word.parts.map(([from, to]) => text.slice(from, to))).toEqual(['well', 'knwon']);
		expect(keys('non‑breaking')).toEqual(['non-breaking']);
	});

	it('parts words at dashes', () => {
		expect(keys('dark—darker than night')).toEqual(['dark', 'darker', 'than', 'night']);
		expect(keys('dark--darker still')).toEqual(['dark', 'darker', 'still']);
		expect(keys('pages–chapters here')).toEqual(['pages', 'chapters', 'here']);
	});

	it('leaves out speech that is cut off, and halves of pairs', () => {
		expect(keys('“I didn’t mea—”')).toEqual(['I', "didn't"]);
		expect(keys('I didn’t mea--')).toEqual(['I', "didn't"]);
		expect(keys('He was gon-” she said')).toEqual(['He', 'was', 'she', 'said']);
		expect(keys('pre- and postwar')).toEqual(['and', 'postwar']);
		// In the middle of a sentence it is a word like any other.
		expect(keys('the shadwo—it moved')).toContain('shadwo');
		expect(keys('the shadwo — it moved')).toContain('shadwo');
	});

	it('leaves out addresses, handles, files and names from code', () => {
		expect(keys('see https://exampel.com/pagee?q=wrod now')).toEqual(['see', 'now']);
		expect(keys('write to jonh.smtih@exampel.co.uk today')).toEqual(['write', 'to', 'today']);
		expect(keys('at www.exampel.org, or exampel.com.')).toEqual(['at', 'or']);
		expect(keys('ask @jonhsmtih about #amwritting')).toEqual(['ask', 'about']);
		expect(keys('open drfat_two and chaptr.docx')).toEqual(['open', 'and']);
		expect(keys('in /home/usr/drfat or C:\\Usrs\\me')).toEqual(['in', 'or']);
		expect(keys('one—https://exampel.com')).toEqual(['one']);
	});

	it('does not take a missing space for an address', () => {
		expect(keys('It ended.The nxet day')).toEqual(['It', 'ended.', 'The', 'nxet', 'day']);
		expect(keys('and/or')).toEqual(['and', 'or']);
	});

	it('leaves out abbreviations with periods inside', () => {
		expect(keys('J.R.R. Tolkien at 5 a.m. in the U.S. with a Ph.D.')).toEqual([
			'Tolkien',
			'at',
			'in',
			'the',
			'with',
			'a'
		]);
	});

	it('keeps the period of what may be an abbreviation, but not an ellipsis', () => {
		expect(keys('Mr. Voss')).toEqual(['Mr.', 'Voss']);
		expect(keys('wait... what')).toEqual(['wait', 'what']);
	});

	it('gives numbers with letters, and no others', () => {
		expect(keys('42 people, the 21st, 1,000 and 3.14')).toEqual(['people', 'the', '21st', 'and']);
	});

	it('composes accents and drops what cannot be seen', () => {
		expect(keys('cafe\u0301')).toEqual(['café']);
		const text = 'lan\u00ADtern';
		expect(findWords(text)[0]).toMatchObject({ from: 0, to: 8, key: 'lantern' });
	});

	it('stops at what is not text', () => {
		expect(keys('word\uFFFCanother\nthird')).toEqual(['word', 'another', 'third']);
	});

	it('cuts writing that has no spaces', () => {
		expect(keys('สวัสดีครับ').length).toBeGreaterThan(1);
	});

	it('takes hostile text in its stride', () => {
		const began = performance.now();
		findWords('a'.repeat(200_000));
		findWords('a.'.repeat(100_000));
		findWords("a'".repeat(100_000));
		findWords('a-'.repeat(100_000) + '@');
		findWords(('a@'.repeat(450) + ' ').repeat(100));
		expect(performance.now() - began).toBeLessThan(2000);
	});
});

describe('plainWord', () => {
	it('writes a word one way', () => {
		expect(plainWord('Kael‘thorin')).toBe("Kael'thorin");
		expect(plainWord('Zoe\u0308')).toBe('Zoë');
	});
});
