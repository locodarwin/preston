// Backspace after a list and Delete before one, on the notes' own editor.
import type { JSONContent } from '@tiptap/core';
import type { Node } from '@tiptap/pm/model';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { commentExtensions } from './comments';
import { headless } from './headless';

const make =
	(type: string, attrs?: object) =>
	(...content: JSONContent[]): JSONContent => ({ type, attrs, content });
const line = (type: string, attrs?: object) => (text: string) =>
	make(type, attrs)(...(text ? [{ type: 'text', text }] : []));
const [p, h, code] = [line('paragraph'), line('heading', { level: 2 }), line('codeBlock')];
const [ul, li] = [make('bulletList'), make('listItem')];
const [tasks, task] = [make('taskList'), make('taskItem')];
const box = make('callout');
const rule = make('horizontalRule')();

/** A document as one line: the words of each line in it, and [what is in a list](kind). */
const SHORT: Record<string, string> = {
	bulletList: 'ul',
	taskList: 'tasks',
	heading: 'h',
	codeBlock: 'code'
};
function show(node: Node): string {
	const inside = node.children.map(show).join(' ');
	if (node.isTextblock)
		return node.type.name === 'paragraph'
			? node.textContent || '_'
			: `${SHORT[node.type.name]}:${node.textContent}`;
	if (node.isLeaf) return '---';
	if (node.type.name === 'doc') return inside;
	return node.type.name.endsWith('Item')
		? `(${inside})`
		: `${SHORT[node.type.name] ?? node.type.name}[${inside}]`;
}

/** Presses a key at the start (Backspace) or the end (Delete) of a line; says what came of it. */
function press(key: 'Backspace' | 'Delete', at: string, ...content: JSONContent[]) {
	const e = headless(new Y.Doc());
	e.editor.commands.setContent({ type: 'doc', content: [...content, p('end')] });
	e.undo.clear();
	const was = e.editor.getJSON();
	let pos = -1;
	e.editor.state.doc.descendants((n, start) => {
		if (n.isTextblock && n.textContent === at && pos < 0)
			pos = start + 1 + (key === 'Delete' ? n.content.size : 0);
	});
	e.editor.commands.setTextSelection(pos);
	e.press(key);
	const { doc, selection } = e.editor.state;
	const { $from } = selection;
	const text = $from.parent.textContent;
	const now = {
		doc: show(doc).replace(/ end$/, ''),
		caret: `${text.slice(0, $from.parentOffset)}|${text.slice($from.parentOffset)}`
	};
	expect(selection.empty).toBe(true);
	e.undo.undo();
	expect(e.editor.getJSON()).toEqual(was);
	e.close();
	return now;
}
/** An item with a list in it, and then a line of its own. */
const harbor = li(p('Harbor'), ul(li(p('Boats'))), p('Nets'));

describe('Backspace at the start of the line after a list', () => {
	it.each([
		['a line of the item below its nested list', p('Fish'), 'ul[(Harbor ul[(Boats)] NetsFish)]'],
		['the same for a heading', h('Fish'), 'ul[(Harbor ul[(Boats)] NetsFish)]'],
		['the same for code', code('Fish'), 'ul[(Harbor ul[(Boats)] NetsFish)]']
	])('joins %s', (_, after, doc) => {
		expect(press('Backspace', 'Fish', ul(harbor), after)).toEqual({ doc, caret: 'Nets|Fish' });
	});

	it('joins the last item when that is nested', () => {
		const list = ul(li(p('Harbor'), ul(li(p('Boats')))));
		const now = { doc: 'ul[(Harbor ul[(BoatsFish)])]', caret: 'Boats|Fish' };
		expect(press('Backspace', 'Fish', list, p('Fish'))).toEqual(now);
	});

	it('takes an empty line away, and leaves the cursor at the end of what stands before it', () => {
		const now = { doc: 'ul[(Harbor ul[(Boats)] Nets)]', caret: 'Nets|' };
		expect(press('Backspace', '', ul(harbor), p(''))).toEqual(now);
	});

	it('does so in a box, and after a line in a checklist', () => {
		const inBox = box(ul(harbor), p('Fish'));
		expect(press('Backspace', 'Fish', inBox).doc).toBe(
			'callout[ul[(Harbor ul[(Boats)] NetsFish)]]'
		);
		const list = tasks(task(p('Harbor'), tasks(task(p('Boats'))), p('Nets')));
		const now = 'tasks[(Harbor tasks[(Boats)] NetsFish)]';
		expect(press('Backspace', 'Fish', list, p('Fish')).doc).toBe(now);
	});

	it('goes below a divider that the list ends with, in the same item', () => {
		const list = ul(li(p('Harbor'), ul(li(p('Boats'))), rule));
		const now = { doc: 'ul[(Harbor ul[(Boats)] --- Fish)]', caret: '|Fish' };
		expect(press('Backspace', 'Fish', list, p('Fish'))).toEqual(now);
	});

	it('joins the end of a nested list from the line of the item after it', () => {
		const now = { doc: 'ul[(Harbor ul[(BoatsNets)])]', caret: 'Boats|Nets' };
		expect(press('Backspace', 'Nets', ul(harbor))).toEqual(now);
	});
});

it('Backspace in the first item of a list right after another takes it out, and no more', () => {
	const now = { doc: 'tasks[(Harbor)] Nets ul[(Fish)]', caret: '|Nets' };
	const after = ul(li(p('Nets')), li(p('Fish')));
	expect(press('Backspace', 'Nets', tasks(task(p('Harbor'))), after)).toEqual(now);
});

describe('Delete at the end of a line before a list', () => {
	it.each([
		['one item', [ul(li(p('Boats')))], 'TideBoats'],
		['more items', [ul(li(p('Boats')), li(p('Nets')))], 'TideBoats ul[(Nets)]'],
		['a checklist', [tasks(task(p('Boats')), task(p('Nets')))], 'TideBoats tasks[(Nets)]'],
		[
			'an item with a line of its own below',
			[ul(li(p('Boats'), p('Nets')))],
			'TideBoats ul[(Nets)]'
		],
		[
			'an item with a nested list, whose items move up',
			[ul(li(p('Boats'), ul(li(p('Nets')))), li(p('Fish')))],
			'TideBoats ul[(Nets) (Fish)]'
		],
		[
			'an item with a nested list and a line',
			[ul(harbor, li(p('Fish')))],
			'TideHarbor ul[(Boats)] Nets ul[(Fish)]'
		],
		['an item with code', [ul(li(p('Boats'), code('x')))], 'TideBoats code:x']
	])('joins its first line: %s', (_, after, doc) => {
		const caret = `Tide|${doc.split(' ')[0].slice(4)}`;
		expect(press('Delete', 'Tide', p('Tide'), ...after)).toEqual({ doc, caret });
	});

	it('leaves a list that begins with a picture as it is after code, which holds none', () => {
		const e = headless(new Y.Doc());
		const picture = make('paragraph')({ type: 'image', attrs: { src: '/x.png' } });
		const list = ul(li(picture, ul(li(p('Boats')))), li(p('Nets')));
		e.editor.commands.setContent({ type: 'doc', content: [code('Tide'), list, p('end')] });
		const was = e.editor.getJSON();
		e.editor.commands.setTextSelection(5);
		e.press('Delete');
		expect(e.editor.getJSON()).toEqual(was);
		e.close();
	});

	it('takes an empty line away, and the list stays as it is', () => {
		const now = { doc: 'ul[(Boats) (Nets)]', caret: '|Boats' };
		expect(press('Delete', '', p(''), ul(li(p('Boats')), li(p('Nets'))))).toEqual(now);
	});

	it('joins the first nested item from the line of its item', () => {
		const list = ul(li(p('Tide'), ul(li(p('Boats')), li(p('Nets')))));
		const now = { doc: 'ul[(TideBoats ul[(Nets)])]', caret: 'Tide|Boats' };
		expect(press('Delete', 'Tide', list)).toEqual(now);
	});
});

it('Backspace still takes back what letters were just made into', () => {
	const e = headless(new Y.Doc());
	e.editor.commands.setContent({ type: 'doc', content: [ul(li(p('Boats'))), p(''), p('end')] });
	e.editor.commands.setTextSelection(e.editor.state.doc.content.size - 6);
	e.type('## ');
	expect(show(e.editor.state.doc)).toMatch(/^ul\[\(Boats\)\] h:/);
	e.press('Backspace');
	expect(show(e.editor.state.doc)).toBe('ul[(Boats)] ##  end');
	e.close();
});

it.each([
	['after a list', [ul(harbor), p('Fish')], 'Backspace', 'Fish'],
	[
		'in a list right after another',
		[tasks(task(p('Nets'))), ul(li(p('Fish')))],
		'Backspace',
		'Fish'
	],
	['before a list', [p('Tide'), ul(harbor)], 'Delete', 'Tide']
] as const)('a key %s is one change', (_, content, key, at) => {
	// A phone's keyboard changes the page itself and says nothing of a key. The editor makes
	// a key of it, and takes the cursor from the changed page with the first thing it is sent.
	const e = headless(new Y.Doc());
	e.editor.commands.setContent({ type: 'doc', content: [...content, p('end')] });
	e.editor.state.doc.descendants((n, pos) => {
		if (n.isTextblock && n.textContent === at)
			e.editor.commands.setTextSelection(pos + 1 + (key === 'Delete' ? n.content.size : 0));
	});
	const changes: boolean[] = [];
	e.editor.on('transaction', ({ transaction }) => changes.push(transaction.docChanged));
	e.press(key);
	expect(changes).toEqual([true]);
	e.close();
});

it('comments have the same keys', () => {
	expect(commentExtensions().map((x) => x.name)).toContain('listJoin');
});
