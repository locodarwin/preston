import { describe, expect, it } from 'vitest';
import { ALL_ON, quotesOf, typeset } from './typography';

/** Types a line a character at a time. */
function type(line: string, language = 'en-US', on = ALL_ON): string {
	let out = '';
	for (const c of line) {
		const edits = typeset(out, c, language, on);
		if (!edits) out += c;
		for (const e of edits ?? []) out = out.slice(0, e.from) + e.text + out.slice(e.to);
	}
	return out;
}

describe('typeset', () => {
	it.each([
		['"Hello," she said. "Go."', '“Hello,” she said. “Go.”'],
		["it's the dogs' bowl", 'it’s the dogs’ bowl'],
		["'Yes,' he said", '‘Yes,’ he said'],
		['"\'Go,\' he said."', '“‘Go,’ he said.”'],
		["'tis late", '’tis late'],
		["in the '90s now", 'in the ’90s now'],
		['("so")', '(“so”)'],
		['"I was--"', '“I was—”'],
		['He left--"Never," she said.', 'He left—“Never,” she said.'],
		['wait...', 'wait…'],
		['a-b', 'a-b']
	])('types %s', (typed, want) => expect(type(typed)).toBe(want));

	it('uses the language of the book', () => {
		expect(type('"Ja," sagte er -- "gut."', 'de')).toBe('„Ja,“ sagte er – „gut.“');
		expect(type('"oui"', 'fr')).toBe('«\u202foui\u202f»');
		expect(type('"si"', 'es-ES')).toBe('«si»');
		expect(type('"si"', 'es-MX')).toBe('“si”');
		expect(type("c'est", 'fr')).toBe('c’est');
		expect(quotesOf('xx').double).toEqual(['“', '”']);
	});

	it('leaves alone what is turned off', () => {
		const line = '"a"--b...';
		expect(type(line, 'en', { quotes: false, dashes: false, ellipses: false })).toBe(line);
		expect(type(line, 'en', { ...ALL_ON, dashes: false })).toBe('“a”--b…');
	});

	it('leaves longer runs of hyphens and periods to be typed', () => {
		expect(type('---')).toBe('—-');
		expect(typeset('...', '.', 'en', ALL_ON)).toBeNull();
	});
});
