import { describe, expect, it } from 'vitest';
import { exportText, textWidth, wrapLine, type TextOptions } from './plain';
import type { Book } from '../book/types';
import { body, bookOf, everything, fullBook, node, p, section } from './testBook';

const write = async (book: Book, options: TextOptions = {}) =>
	new TextDecoder().decode((await exportText(book, options)).bytes);
const only = { titlePage: false, contents: false };

describe('plain text', () => {
	it('writes every kind of block', async () => {
		const book = bookOf([section('chapter', 'The Quay', { body: everything() })]);
		expect(await write(book, only)).toBe(`Chapter One: The Quay

The lamp went out at nine, and nobody on the quay saw.

Underlined and struck and coded and lit and sized and all of it.

See the almanac (https://example.com/a?b=1&c=2) or write (keeper@example.com).

One line
and the next.

A heading

Under it.

One that skips

    Keep the light.

    Keep it well.

- Oil
- Wicks
  - Long
  - Short
- Glass
  Handle with care.

3. Third
4. Fourth

[x] Trim
[ ] Fill

    let a = 1;
    	if (a < 2) b();

* * *

After the break.

Night | Ships
First | Two
Second | None

Warning:
    The stair is steep.

Left side.

Right side.

Older notes

Kept from before.

[The first lamp]

A mark [A star] in the line.
`);
	});

	it('wraps to a width, list marks and all, and never past it', async () => {
		const long = 'word '.repeat(60).trim();
		const item = node('listItem', null, p(long));
		const book = bookOf([
			section('chapter', 'A', { body: body(p(long), node('bulletList', null, item)) })
		]);
		const lines = (await write(book, { ...only, wrap: 40 })).split('\n');
		expect(Math.max(...lines.map(textWidth))).toBeLessThanOrEqual(40);
		expect(lines.filter((l) => l.startsWith('- '))).toHaveLength(1);
		expect(lines.filter((l) => l.startsWith('  word')).length).toBeGreaterThan(5);
		const flat = await write(book, only);
		expect(flat).toContain(`\n${long}\n`);
	});

	it('wraps scripts without spaces, a full stop never first on a line', () => {
		const lines = wrapLine('港は鐘の前に静かになっていた。イネスは数えた。', 14);
		expect(lines.join('')).toBe('港は鐘の前に静かになっていた。イネスは数えた。');
		expect(lines.length).toBeGreaterThan(2);
		for (const line of lines) expect(line).not.toMatch(/^[。、]/);
		expect(textWidth('港a\u0301')).toBe(3);
		// One word too wide for the line stays whole.
		expect(wrapLine('a verylongwordindeed b', 5)).toEqual(['a', 'verylongwordindeed', 'b']);
	});

	it('has a title page and contents', async () => {
		const text = await write(fullBook());
		expect(text.startsWith('The Lamp Keepers\nA Novel of the Coast\nWren Aldous\n')).toBe(true);
		expect(text).toContain('Part One: Low Water\n    Chapter One: The Quay\n    Chapter Two\n');
		expect(text).not.toContain('SECRET');
	});
});
