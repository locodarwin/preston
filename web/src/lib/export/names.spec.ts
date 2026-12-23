import { describe, expect, it } from 'vitest';
import { NamesInFolder, safeName } from './names';
import { HOSTILE } from './testBook';

describe('a file name from a title', () => {
	it('keeps an ordinary title', () => {
		expect(safeName('The Lamp Keepers')).toBe('The Lamp Keepers');
		expect(safeName('Dust: A Life')).toBe('Dust - A Life');
		expect(safeName('灯台守')).toBe('灯台守');
	});

	it.each([
		['../../etc/passwd', 'etc-passwd'],
		['...', 'Untitled'],
		['', 'Untitled'],
		['CON', 'CON_'],
		['nul.txt', 'nul_.txt'],
		['com1', 'com1_'],
		['trailing. ', 'trailing'],
		['-rf', 'rf'],
		['Book.{645FF040-5081-101B-9F08-00AA002F954E}', 'Book-{645FF040-5081-101B-9F08-00AA002F954E}'],
		['a\u202egnp.exe', 'agnp.exe'],
		['a/b\\c:d*e?f"g<h>i|j', 'a-b-c-d-e-f-g-h-i-j']
	])('makes %j safe', (title, name) => expect(safeName(title)).toBe(name));

	it('is never too long, or cut inside a letter', () => {
		const name = safeName('😀'.repeat(300));
		expect(new TextEncoder().encode(name).length).toBeLessThanOrEqual(180);
		expect(name).toMatch(/^(😀)+$/u);
	});

	it('holds nothing Windows refuses, whatever goes in', () => {
		for (const s of HOSTILE)
			// eslint-disable-next-line no-control-regex
			expect(safeName(s)).toMatch(/^[^<>:"/\\|?*\u0000-\u001f]*[^<>:"/\\|?*\u0000-\u001f. ]$/);
	});

	it('is given once in a folder, whatever its case', () => {
		const names = new NamesInFolder();
		expect([names.take('A', '.md'), names.take('a', '.md'), names.take('A', '.md')]).toEqual([
			'A.md',
			'a (2).md',
			'A (3).md'
		]);
		expect([names.take('σ'), names.take('ς')]).toEqual(['σ', 'ς (2)']);
	});
});
