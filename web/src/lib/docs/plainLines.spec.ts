import type { JSONContent } from '@tiptap/core';
import { describe, expect, it } from 'vitest';
import { canonical, parseMarkdown, writeMarkdown } from './vectors';

const text = (t: string): JSONContent => ({ type: 'text', text: t });
const p = (...content: JSONContent[]): JSONContent => ({ type: 'paragraph', content });
const doc = (...content: JSONContent[]): JSONContent => ({ type: 'doc', content });
const br: JSONContent = { type: 'hardBreak' };

/** Text that looks like the start of another block, or of none. */
const LINES = [
	'1986. It was a hard year.',
	'1986.',
	'1234567890. A long number.',
	'4) The fourth',
	'4)',
	'# 4',
	'#',
	'###### six',
	'####### seven',
	'#hashtag',
	'- Yes, she said',
	'-',
	'+ one',
	'+',
	'* a star',
	'*',
	'> quoted',
	'>',
	'---',
	'--',
	'-- -',
	'- - -',
	'* * *',
	'***',
	'___',
	'===',
	'=',
	':---',
	':-: | --:',
	'```js',
	'~~~',
	'\tset in with Tab',
	'    set in with four spaces',
	' one space',
	'\t# not a heading',
	'\t- not a list',
	' ',
	'\t'
];
const PLACES: Record<string, (n: JSONContent) => JSONContent> = {
	'on its own': (n) => n,
	'in a quote': (n) => ({ type: 'blockquote', content: [n] }),
	'in a bullet': (n) => ({
		type: 'bulletList',
		content: [{ type: 'listItem', content: [n] }]
	}),
	'in a numbered item': (n) => ({
		type: 'orderedList',
		attrs: { start: 1 },
		content: [{ type: 'listItem', content: [n] }]
	}),
	'in a checklist': (n) => ({
		type: 'taskList',
		content: [{ type: 'taskItem', attrs: { checked: false }, content: [n] }]
	}),
	'in a callout': (n) => ({ type: 'callout', attrs: { kind: 'note' }, content: [n] })
};

describe('text that looks like Markdown', () => {
	for (const [place, put] of Object.entries(PLACES)) {
		it(`comes back as the text it was, ${place}`, () => {
			const wrong: string[] = [];
			for (const line of LINES)
				for (const paragraph of [
					p(text(line)),
					p(text('before'), br, text(line)),
					p(text('before'), br, br, text(line)),
					p(text(`before\n${line}`)),
					p(text('a | b'), br, text(line)),
					p(text(`${line} `), { type: 'text', text: 'bold', marks: [{ type: 'bold' }] })
				]) {
					const was = doc(put(paragraph), p(text('after')));
					const md = writeMarkdown(was);
					if (canonical(parseMarkdown(md)) !== canonical(was)) wrong.push(JSON.stringify(md));
				}
			expect(wrong).toEqual([]);
		});
	}

	it('is written as the server writes it', () => {
		const write = (t: string) => writeMarkdown(doc(p(text(t))));
		expect(write('1986. It was a hard year.')).toBe('1986\\. It was a hard year.');
		expect(write('# 4')).toBe('\\# 4');
		expect(write('- Yes')).toBe('\\- Yes');
		expect(write('---')).toBe('\\---');
		expect(write('\ttabbed')).toBe('&#9;tabbed');
		expect(write('    set in four')).toBe('&#32;   set in four');
	});

	it('leaves ordinary text alone', () => {
		for (const t of ['It was 1986.', 'A - b', '3.14 is pi', '-5 degrees', '#hashtag', 'x = y'])
			expect(writeMarkdown(doc(p(text(t))))).toBe(t);
	});

	it('keeps a heading whole', () => {
		for (const t of ['\tset in', ' one', 'Part #', 'C#', '#', '# x #', '1. First', '- dash'])
			for (const level of [1, 3]) {
				const was = doc({ type: 'heading', attrs: { level }, content: [text(t)] });
				expect(canonical(parseMarkdown(writeMarkdown(was))), t).toBe(canonical(was));
			}
	});

	it('leaves the line under an image its caption', () => {
		const was = doc(
			p({ type: 'image', attrs: { src: '/b.png', alt: 'B', title: null, caption: '- Beds' } })
		);
		expect(canonical(parseMarkdown(writeMarkdown(was)))).toBe(canonical(was));
	});
});
