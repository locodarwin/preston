import { getSchema } from '@tiptap/core';
import katex from 'katex';
import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { docExtensions } from './extensions';
import { headless, type Headless } from './headless';
import { MarkdownCopy } from './markdownCopy';
import { drawnMath, formulasIn, InlineMath } from './math';
import { formula } from '../export/html';
import { HOW } from './mathDraw';
import { markdownReader } from './ownMarkdown';

const extensions = docExtensions();
const schema = getSchema(extensions);
const markdown = markdownReader(extensions);
const open: Headless[] = [];
afterEach(() => open.splice(0).forEach((h) => h.close()));
function noteOf(md = '') {
	const doc = new Y.Doc();
	if (md) new MarkdownCopy(doc, schema).write(markdown.parse(md));
	const h = headless(doc, [InlineMath]);
	open.push(h);
	return h;
}
const read = (h: Headless) => h.editor.getMarkdown().trim();
const formulas = (h: Headless) => formulasIn(h.editor.state.doc).map((f) => f.source);

describe('math in a line', () => {
	it('is code between dollar signs, which the Markdown keeps as it is', () => {
		const md = 'So $`a_1 * b_2`$ and **$`x`$**, `$y$` and $5.';
		const h = noteOf(md);
		expect(formulas(h)).toEqual(['a_1 * b_2', 'x']);
		expect(read(h)).toBe(md);
	});

	it.each([
		['$x^2$ is', '$`x^2`$ is'],
		['So ($a*b*c$), yes', 'So ($`a*b*c`$), yes'],
		['It costs $5 and $6 now', 'It costs $5 and $6 now'],
		['From $5-$6 up', 'From $5-$6 up'],
		['$HOME:$PATH is', '$HOME:$PATH is']
	])('typing %j gives %j', (typed, md) => {
		const h = noteOf();
		h.type(typed);
		expect(read(h)).toBe(md);
	});

	it('goes back to what was typed with one undo', () => {
		const h = noteOf();
		h.type('So $x$ ');
		expect(formulas(h)).toEqual(['x']);
		h.undo.undo();
		h.undo.undo();
		expect(h.text()).toBe('So $x$');
	});

	it('shows as it is written while the cursor is in its paragraph', () => {
		const h = noteOf('One $`x`$ two\n\nThree');
		const drawn = (isEditing: boolean) => drawnMath(h.editor.state, isEditing).find().length;
		h.editor.commands.setTextSelection(h.editor.state.doc.content.size - 1);
		expect(drawn(true)).toBe(2);
		h.editor.commands.setTextSelection(1);
		expect([drawn(true), drawn(false)]).toEqual([0, 2]);
	});
});

describe('what math may do', () => {
	const draw = (tex: string) => katex.renderToString(tex, { ...HOW, displayMode: true });
	it('draws formulas', () => {
		expect(draw('\\frac{a}{b}')).toContain('mfrac');
	});
	it.each([
		'\\href{javascript:alert(1)}{x}',
		'\\url{https://example.com}',
		'\\includegraphics{https://example.com/a.png}',
		'\\htmlStyle{color:red}{x}',
		'\\htmlClass{y}{x}',
		'\\htmlData{a=b}{x}',
		'<img src=x onerror=alert(1)>',
		'\\text{<img src=x onerror=alert(1)>}'
	])('makes no link, picture or HTML of %s', (tex) => {
		let made = '';
		try {
			made = draw(tex);
		} catch {
			// Refused.
		}
		const tags = [...made.matchAll(/<([a-z]+)([^>]*)>/g)];
		expect(tags.filter(([, tag]) => /^(a|img|script|iframe|object)$/.test(tag))).toEqual([]);
		expect(tags.filter(([, , attrs]) => /\b(href|src|on\w+|class="y")=?/.test(attrs))).toEqual([]);
	});
	it('stops at a definition that goes on for ever', () => {
		expect(() => draw('\\def\\a{\\a\\a}\\a')).toThrow();
	});
	// A browser ends a page whose elements go some thousand deep. In a note: e2e/tooMuch.e2e.ts.
	it('draws nothing that goes too deep in an export', () => {
		const roots = (n: number) => '\\sqrt{'.repeat(n) + 'x' + '}'.repeat(n);
		expect(formula(roots(400), false)).toBe(`<code>${roots(400)}</code>`);
		expect(formula(roots(8), true)).toContain('<math');
		expect(formula('\\frac{a}{b}+'.repeat(300) + 'c', true)).toContain('<math');
	});
});
