import { getSchema } from '@tiptap/core';
import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { docExtensions } from './extensions';
import { headless, type Headless } from './headless';
import { MarkdownCopy } from './markdownCopy';
import { markdownReader } from './ownMarkdown';
import { addUp, orderOf, sortTable, totalColumn } from './tableColumns';

const extensions = docExtensions();
const schema = getSchema(extensions);
const markdown = markdownReader(extensions);
const open: Headless[] = [];
afterEach(() => open.splice(0).forEach((h) => h.close()));
function noteOf(md: string, doc = new Y.Doc()) {
	new MarkdownCopy(doc, schema).write(markdown.parse(md));
	const h = headless(doc);
	open.push(h);
	return h;
}
function put(h: Headless, words: string) {
	let at = 0;
	h.editor.state.doc.descendants((n, pos) => {
		if (!at && n.isText && n.text!.includes(words)) at = pos + n.text!.indexOf(words);
	});
	h.editor.commands.setTextSelection(at);
}
const table = (...rows: string[]) =>
	[
		'Before',
		'| Name | Cost |\n| --- | --- |\n' + rows.map((r) => `| ${r} |`).join('\n'),
		'After'
	].join('\n\n');
const cells = (h: Headless) => {
	const out: string[] = [];
	h.editor.state.doc.descendants((n) => {
		if (n.type.name === 'tableRow') out.push(n.children.map((c) => c.textContent).join('/'));
	});
	return out.slice(1);
};
const rowsRead = (h: Headless) => h.editor.getMarkdown();

describe('the order of a column', () => {
	const by = (list: string[], isDown = false) => orderOf(list, isDown).map((i) => list[i]);
	it('is by size for numbers and by the alphabet for words, with empty cells last', () => {
		expect(by(['10', '9', '', '-1.5', '1,000'])).toEqual(['-1.5', '9', '10', '1,000', '']);
		expect(by(['10', '9', '', '1,000'], true)).toEqual(['1,000', '10', '9', '']);
		expect(by(['$12.50', '$3'])).toEqual(['$3', '$12.50']);
		expect(by(['pear', 'Apple', 'éclair', 'fig'])).toEqual(['Apple', 'éclair', 'fig', 'pear']);
		expect(by(['2026-03-01', '2025-12-31'])).toEqual(['2025-12-31', '2026-03-01']);
		expect(by(['b 10', 'b 9'])).toEqual(['b 9', 'b 10']);
	});
});

it.each([
	[['1', '2', '3'], '6', 0],
	[['0.1', '0.2'], '0.3', 0],
	[['$1,200.50', '$3'], '$1,203.50', 0],
	[['5 kg', '7 kg'], '12 kg', 0],
	[['10%', '5%'], '15%', 0],
	[['-5', '2', ''], '-3', 0],
	[['1', 'about 2', '3'], '4', 1],
	[['3,5', '1'], '1', 1]
])('adds up %j to %s', (list, sum, left) => {
	expect(addUp(list)).toEqual({ sum, left });
});
it('adds up nothing where there is no number', () => {
	expect(addUp(['a', ''])).toBeNull();
});

describe('sorting a table', () => {
	const NOTE = table('pear | **3** kg', 'fig | 10', '[apple](/a) | 2<br>x', 'date | ');
	it('moves whole rows with all that is in them, in one step to undo', () => {
		const h = noteOf(NOTE);
		const before = rowsRead(h);
		put(h, 'fig');
		expect(sortTable(h.editor, false)).toBe('sorted');
		expect(cells(h).map((r) => r.split('/')[0])).toEqual(['apple', 'date', 'fig', 'pear']);
		// Every line that was there is there, and no other.
		expect(rowsRead(h).split('\n').sort()).toEqual(before.split('\n').sort());
		expect(h.editor.state.selection.$from.parent.textContent).toBe('fig');
		h.undo.undo();
		expect(rowsRead(h)).toBe(before);
		h.undo.redo();
		expect(sortTable(h.editor, false)).toBe('as it was');
		sortTable(h.editor, true);
		expect(cells(h).map((r) => r.split('/')[0])).toEqual(['pear', 'fig', 'date', 'apple']);
	});

	it('keeps every row of a long table', () => {
		const names = Array.from({ length: 60 }, (_, i) => `r${(i * 37) % 60}`);
		const h = noteOf(table(...names.map((n) => `${n} | 1`)));
		put(h, 'r0');
		sortTable(h.editor, false);
		expect(cells(h)).toEqual(Array.from({ length: 60 }, (_, i) => `r${i}/1`));
	});

	it('keeps what someone else types at the same time in a row that stays', () => {
		const h = noteOf(table('a | 1', 'd | 4', 'b | 2', 'c | 3'));
		const there = noteOfDoc(h);
		put(there, 'b');
		there.type('big ');
		put(h, 'a');
		sortTable(h.editor, false);
		Y.applyUpdate(h.doc, Y.encodeStateAsUpdate(there.doc));
		expect(cells(h)).toEqual(['a/1', 'big b/2', 'c/3', 'd/4']);
	});
	function noteOfDoc(from: Headless) {
		const doc = new Y.Doc();
		Y.applyUpdate(doc, Y.encodeStateAsUpdate(from.doc));
		const h = headless(doc);
		open.push(h);
		return h;
	}
});

describe('adding up a column', () => {
	it('writes a last row, writes in it again, and sorting leaves it last', () => {
		const h = noteOf(table('b | 2', 'a | 3'));
		const before = rowsRead(h);
		put(h, '2');
		expect(totalColumn(h.editor)).toEqual({ sum: '5', left: 0 });
		expect(cells(h)).toEqual(['b/2', 'a/3', 'Total/5']);
		put(h, '2');
		h.type('1');
		totalColumn(h.editor);
		expect(cells(h)).toEqual(['b/12', 'a/3', 'Total/15']);
		put(h, 'b');
		sortTable(h.editor, false);
		expect(cells(h)).toEqual(['a/3', 'b/12', 'Total/15']);
		for (let i = 0; i < 4; i++) h.undo.undo();
		expect(rowsRead(h)).toBe(before);
	});
});
