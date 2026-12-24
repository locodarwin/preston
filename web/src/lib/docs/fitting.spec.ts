import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { headless } from './headless';
import { MarkdownCopy } from './markdownCopy';
import { FRAGMENT } from './vectors';

type Tree = string | [string, ...Tree[]];
function el([name, ...inside]: [string, ...Tree[]]): Y.XmlElement {
	const it = new Y.XmlElement(name);
	it.insert(
		0,
		inside.map((c) => (typeof c === 'string' ? new Y.XmlText(c) : el(c)))
	);
	return it;
}
const p = (s: string): Tree => ['paragraph', s];
function note(...blocks: [string, ...Tree[]][]) {
	const doc = new Y.Doc();
	const frag = doc.getXmlFragment(FRAGMENT);
	frag.insert(0, blocks.map(el));
	return { doc, frag };
}
const shown = (e: ReturnType<typeof headless>) => e.editor.state.doc.toString();

describe('text the editor would delete', () => {
	const firsts: [string, ...Tree[]][] = [
		['heading', 'Boats'],
		['blockquote', p('Boats')],
		['codeBlock', 'Boats'],
		['bulletList', ['listItem', p('Boats')]],
		['taskList', ['taskItem', p('Boats')]],
		['callout', p('Boats')],
		['table', ['tableRow', ['tableHeader', p('Boats')]]]
	];
	it.each(firsts)('is kept when a list item begins with a %s', (...first) => {
		for (const [list, item] of [
			['bulletList', 'listItem'],
			['orderedList', 'listItem'],
			['taskList', 'taskItem']
		]) {
			const { doc, frag } = note([list, [item, first as Tree], [item, p('plain')]]);
			const e = headless(doc);
			expect(shown(e)).toContain('Boats');
			expect(shown(e)).toContain(`${item}(paragraph, ${first[0]}`);
			expect(frag.toString()).toContain('Boats');
			e.close();
		}
	});

	it('is kept in more columns than anyone can make here', () => {
		const cols = ['a', 'b', 'c', 'd'].map((w): Tree => ['column', p(w)]);
		const { doc, frag } = note(['columns', ...cols], ['columns', cols[0]]);
		const e = headless(doc);
		expect(shown(e)).toBe(
			'doc(columns(column(paragraph("a")), column(paragraph("b")), column(paragraph("c")), column(paragraph("d"))), columns(column(paragraph("a")), column(paragraph)), paragraph)'
		);
		expect(frag.toString()).toContain('d</paragraph>');
		e.close();
	});

	it('is kept when two windows mend it at the same moment', () => {
		const one = note(['fold', p('Boats')]);
		const two = new Y.Doc();
		Y.applyUpdate(two, Y.encodeStateAsUpdate(one.doc));
		const open = [headless(one.doc), headless(two)];
		for (let i = 0; i < 3; i++) {
			Y.applyUpdate(two, Y.encodeStateAsUpdate(one.doc));
			Y.applyUpdate(one.doc, Y.encodeStateAsUpdate(two));
		}
		for (const e of open) {
			expect(shown(e)).toBe('doc(fold(foldTitle, paragraph("Boats")), paragraph)');
			e.close();
		}
	});

	it('is kept when it arrives while the note is open', () => {
		const { doc, frag } = note(['paragraph', 'Before']);
		const e = headless(doc);
		const other = new Y.Doc();
		Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
		const theirs = other.getXmlFragment(FRAGMENT);
		theirs.insert(1, [el(['bulletList', ['listItem', ['heading', 'Boats']]])]);
		Y.applyUpdate(doc, Y.encodeStateAsUpdate(other));
		expect(shown(e)).toContain('bulletList(listItem(paragraph, heading("Boats")))');
		// Its first line goes and what is under it stays, as when two people change one item.
		Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
		const item = (theirs.get(1) as Y.XmlElement).get(0) as Y.XmlElement;
		item.delete(0, 1);
		Y.applyUpdate(doc, Y.encodeStateAsUpdate(other));
		expect(shown(e)).toContain('listItem(paragraph, heading("Boats"))');
		expect(frag.toString()).toContain('Boats');
		e.close();
	});

	it('is kept when two people empty and indent one item between them', () => {
		const { doc, frag } = note(['bulletList', ['listItem', p('one'), ['blockquote', p('Boats')]]]);
		const other = new Y.Doc();
		Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
		const [mine, theirs] = [headless(doc), headless(other)];
		// Each takes one of the two lines out, at the same moment.
		const item = (d: Y.Doc) =>
			(d.getXmlFragment(FRAGMENT).get(0) as Y.XmlElement).get(0) as Y.XmlElement;
		doc.transact(() => item(doc).delete(0, 1));
		other.transact(() => item(other).insert(1, [el(['heading', 'Harbor'])]));
		const [a, b] = [Y.encodeStateAsUpdate(doc), Y.encodeStateAsUpdate(other)];
		Y.applyUpdate(doc, b);
		Y.applyUpdate(other, a);
		Y.applyUpdate(doc, Y.encodeStateAsUpdate(other));
		Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
		for (const e of [mine, theirs]) {
			expect(shown(e)).toContain('Boats');
			expect(shown(e)).toContain('Harbor');
		}
		expect(frag.toString()).toBe(other.getXmlFragment(FRAGMENT).toString());
		mine.close();
		theirs.close();
	});

	it('is kept when one of the two writes in the Markdown view', () => {
		const { doc } = note([
			'bulletList',
			['listItem', p('one'), p('two'), ['blockquote', p('Boats')]],
			['listItem', p('three')]
		]);
		const e = headless(doc);
		const { schema } = e.editor;
		const copy = new MarkdownCopy(doc, schema);
		const other = new Y.Doc();
		Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
		((other.getXmlFragment(FRAGMENT).get(0) as Y.XmlElement).get(0) as Y.XmlElement).delete(0, 1);
		Y.applyUpdate(doc, Y.encodeStateAsUpdate(other));
		// What the view has is from before that, with "two" taken out of it.
		const { bulletList, listItem, paragraph, blockquote } = schema.nodes;
		const line = (text: string) => paragraph.create(null, schema.text(text));
		const list = bulletList.create(null, [
			listItem.create(null, [line('one'), blockquote.create(null, line('Boats'))]),
			listItem.create(null, line('three'))
		]);
		copy.write({ type: 'doc', content: [list.toJSON()] });
		expect(shown(e)).toContain('listItem(paragraph, blockquote(paragraph("Boats")))');
		e.close();
	});

	const others: [string, Tree, string][] = [
		['a quote with nothing in it', ['blockquote'], 'blockquote(paragraph)'],
		['a fold with no title', ['fold', p('Boats')], 'fold(foldTitle, paragraph("Boats"))'],
		[
			'one column alone',
			['columns', ['column', p('Boats')]],
			'columns(column(paragraph("Boats")), column(paragraph))'
		],
		['a box with nothing in it', ['callout'], 'callout(paragraph)']
	];
	it.each(others)('is kept beside %s', (_, broken, mended) => {
		const { doc } = note(['blockquote', p('Harbor'), broken]);
		const e = headless(doc);
		expect(shown(e)).toBe(`doc(blockquote(paragraph("Harbor"), ${mended}), paragraph)`);
		e.close();
	});

	it('is kept as no step of undo', () => {
		const { doc, frag } = note(['bulletList', ['listItem', ['heading', 'Boats']]], p('b') as never);
		const e = headless(doc);
		expect(e.undo.canUndo()).toBe(false);
		e.editor.commands.focus('end');
		e.type('c');
		e.undo.undo();
		expect(e.undo.canUndo()).toBe(false);
		expect(shown(e)).toBe('doc(bulletList(listItem(paragraph, heading("Boats"))), paragraph("b"))');
		expect(frag.toString()).toContain('Boats');
		e.close();
	});

	it('changes nothing on a note that keeps the rules', () => {
		const { doc } = note(
			['paragraph', 'Before'],
			['bulletList', ['listItem', p('one'), ['heading', 'two']]],
			['blockquote', p('three')]
		);
		let writes = 0;
		doc.on('update', () => writes++);
		headless(doc).close();
		expect(writes).toBe(0);
	});
});
