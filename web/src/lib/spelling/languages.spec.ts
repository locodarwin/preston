import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { languageFor, type Language } from './languages.js';

const folder = new URL('../../../static/dictionaries/', import.meta.url);
const { languages } = JSON.parse(readFileSync(new URL('index.json', folder), 'utf8')) as {
	languages: Language[];
};
const tag = (wanted: string) => languageFor(languages, wanted)?.tag ?? null;

describe('languageFor', () => {
	it('finds the language itself, however its tag is written', () => {
		expect(tag('en-GB')).toBe('en-GB');
		expect(tag('en_us')).toBe('en-US');
	});

	it('finds the nearest English', () => {
		expect(tag('en')).toBe('en-US');
		expect(tag('en-CA')).toBe('en-US');
		expect(tag('en-AU')).toBe('en-GB');
		expect(tag('en-Latn-IE')).toBe('en-GB');
	});

	it('has nothing for other languages', () => {
		expect(tag('de-DE')).toBeNull();
		expect(tag('')).toBeNull();
	});

	it('finds a language by its base when only another region is there', () => {
		const portuguese = { ...languages[0], tag: 'pt-BR' };
		expect(languageFor([portuguese], 'pt-PT')).toBe(portuguese);
	});
});

describe('the dictionaries', () => {
	it.each(languages)('$tag has its files and its license', (language) => {
		const { affixes, words, common, license } = language;
		for (const file of [affixes, ...words, common!, license]) {
			// Compressed by the build because of the ending, and served as text.
			expect(file).toMatch(/\.txt$/);
			expect(existsSync(new URL(file, folder)), file).toBe(true);
		}
		expect(readFileSync(new URL(license, folder), 'utf8')).toContain('Copyright');
	});
});
