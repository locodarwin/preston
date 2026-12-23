import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { noteName, shownName, UNTITLED } from './noteName';

const vectors: { names: { title: string; body: string; name: string }[] } = JSON.parse(
	readFileSync(new URL('../../../shared/name-vectors.json', import.meta.url), 'utf8')
);

describe('what a note is called', () => {
	it.each(vectors.names)('is the same as on the server: $name', ({ title, body, name }) => {
		expect(noteName(title, body)).toBe(name);
	});

	it('says so when there is nothing to call it by', () => {
		expect(shownName({ title: '', body: '&nbsp;\n' })).toBe(UNTITLED);
		expect(shownName({ title: ' ', body: 'Milk' })).toBe('Milk');
	});

	// A name is worked out for every row of a list.
	it('is quick for text made to be slow', () => {
		const start = performance.now();
		for (const bit of ['[', '![', '> ', '- ', '`', '<', '&', '[a](', '\\', '**', '| '])
			expect(Array.from(noteName('', bit.repeat(1_000_000 / bit.length))).length).toBeLessThan(81);
		expect(performance.now() - start).toBeLessThan(5000);
	});
});
