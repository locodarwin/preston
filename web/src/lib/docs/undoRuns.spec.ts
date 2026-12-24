// Undo and redo in the notes' own editor, with no page: long random runs, and the
// everyday cases by name. To run many more by hand, printing how it goes:
//   UNDO_SEEDS=2000 UNDO_STEPS=60 UNDO_FROM=1 npx vitest --run src/lib/docs/undoRuns.spec.ts
// A run that fails names its seed; UNDO_FROM=<seed> UNDO_SEEDS=1 is that run again.
import { TextSelection } from '@tiptap/pm/state';
import { writeSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { headless, type Headless } from './headless';
import { alone, apart, together } from './undoRuns';

const { UNDO_SEEDS, UNDO_STEPS, UNDO_FROM } = process.env;
const STEPS = Number(UNDO_STEPS ?? 60);
const from = (first: number, n: number) => Array.from({ length: n }, (_, i) => first + i);

/** Runs each seed, and says every one that fails. */
async function every(name: string, usual: number[], run: (seed: number) => number) {
	const seeds = UNDO_SEEDS ? from(Number(UNDO_FROM ?? 1), Number(UNDO_SEEDS)) : usual;
	const failed: string[] = [];
	let done = 0;
	for (const [i, seed] of seeds.entries()) {
		// A step Yjs stumbled on, half taken: undo says so there and goes on.
		const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
		try {
			done += run(seed);
			if (warned.mock.calls.length) throw new Error(`seed ${seed}: ${warned.mock.calls[0]}`);
		} catch (err) {
			failed.push(
				String(err instanceof Error && err.message.startsWith('seed') ? err.message : err)
			);
		}
		warned.mockRestore();
		if (UNDO_SEEDS && (i + 1) % 100 === 0)
			writeSync(1, `${name}: ${i + 1} seeds, ${done} steps, ${failed.length} failed\n`);
		// Lets go of what the run before held.
		await new Promise((r) => setTimeout(r));
	}
	expect(failed.join('\n\n'), `${name}, seeds ${seeds.join(' ')}`).toBe('');
}
const LONG = UNDO_SEEDS ? 3_600_000 : 60_000;

describe('long random runs', () => {
	it(
		'alone, every step undone and done again gives the note as it was',
		() => every('alone', [39, 73, 85, 1096, 1143, ...from(1, 5)], (s) => alone(s, STEPS)),
		LONG
	);

	it(
		'and so when somebody else comes by and leaves nothing',
		() => every('visited', [12, 18, 34, 82, 1, 2], (s) => alone(s, STEPS, true)),
		LONG
	);

	it(
		'with somebody else writing, takes and brings back only one’s own',
		() =>
			every('together', [33, 63, 135, 148, 1027, 1040, 1302, 20233, 20697, 40032, 1, 2], (s) =>
				together(s, STEPS)
			),
		LONG
	);

	it(
		'with line breaks and pictures in empty lines, and words that are there already',
		async () => {
			await every('alone, more', from(1, 6), (s) => alone(s, STEPS, false, true));
			await every('visited, more', from(1, 4), (s) => alone(s, STEPS, true, true));
			await every('apart, more', from(1, 8), (s) => apart(s, STEPS, true));
		},
		LONG
	);

	// Of many seeds some 7 in 100 go wrong here, for the known case at the end of this file.
	it(
		'and so with somebody else writing',
		() => every('together, more', from(1, 8), (s) => together(s, STEPS, undefined, true)),
		LONG
	);

	it(
		'with somebody who is heard late, both end with one note',
		() => every('apart', from(1, 10), (s) => apart(s, STEPS)),
		LONG
	);
});

/** Two people in one note, each hearing the other at once. */
function two(lines: string[]) {
	const [a, b] = [1, 2].map((id) => {
		const doc = new Y.Doc();
		doc.clientID = id;
		return headless(doc);
	});
	for (const [one, other] of [
		[a, b],
		[b, a]
	])
		one.doc.on('update', (u: Uint8Array, origin: unknown) => {
			if (origin !== 'heard') Y.applyUpdate(other.doc, u, 'heard');
		});
	a.editor.commands.setContent({
		type: 'doc',
		content: lines.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] }))
	});
	a.undo.stopCapturing();
	return [a, b];
}
/** Picks from the start of some words to the end of others. */
function pick(h: Headless, first: string, last = first) {
	const { doc, tr } = h.editor.state;
	let [start, end] = [0, 0];
	doc.descendants((node, pos) => {
		if (!node.isText) return;
		const [i, j] = [node.text!.indexOf(first), node.text!.indexOf(last)];
		if (i >= 0) start = pos + i;
		if (j >= 0) end = pos + j + last.length;
	});
	h.editor.view.dispatch(tr.setSelection(TextSelection.create(doc, start, end)));
}
function before(h: Headless, words: string) {
	pick(h, words);
	h.editor.commands.setTextSelection(h.editor.state.selection.from);
}
const drop = (words: string) => (h: Headless) => {
	pick(h, words);
	h.editor.commands.deleteSelection();
};
const dropLine = (words: string) => (h: Headless) => {
	pick(h, words);
	const { $from } = h.editor.state.selection;
	h.editor.view.dispatch(h.editor.state.tr.delete($from.before(), $from.after()));
};
const cut = (words: string) => (h: Headless) => {
	before(h, words);
	h.press('Enter');
};
const typed = (words: string, at: string) => (h: Headless) => {
	before(h, at);
	h.type(words);
};
const heading = (first: string, last?: string) => (h: Headless) => {
	pick(h, first, last);
	h.editor.commands.toggleHeading({ level: 2 });
};
const list = (first: string, last?: string) => (h: Headless) => {
	pick(h, first, last);
	h.editor.commands.toggleBulletList();
};
const lines = (h: Headless) =>
	h.doc
		.getXmlFragment('default')
		.toString()
		.replace(/ \w+="\w+"/g, '')
		.replace(/paragraph>/g, 'p>')
		.replace(/heading>/g, 'h>')
		.replace(/bulletlist>/g, 'ul>')
		.replace(/listitem>/g, 'li>');

describe('undone after somebody else has changed the lines around', () => {
	const cases: [
		what: string,
		note: string[],
		one: (h: Headless) => void,
		other: (h: Headless) => void,
		undone: string
	][] = [
		[
			'a word deleted from a line since made a heading is in the heading',
			['hello cruel world'],
			drop('cruel '),
			heading('hello'),
			'<h>hello cruel world</h><p></p>'
		],
		[
			'a word deleted from a line since made a list is in the list',
			['hello cruel world'],
			drop('cruel '),
			list('hello'),
			'<ul><li><p>hello cruel world</p></li></ul><p></p>'
		],
		[
			'a word deleted from a line cut in two before it',
			['hello cruel world'],
			drop('cruel '),
			cut('lo'),
			'<p>hel</p><p>lo cruel world</p>'
		],
		[
			'a word deleted from a line cut in two after it',
			['hello cruel world'],
			drop('cruel '),
			cut('ld'),
			'<p>hello cruel wor</p><p>ld</p>'
		],
		[
			'the first line is above the one made a heading',
			['One', 'Two', 'Three'],
			dropLine('One'),
			heading('Two'),
			'<p>One</p><h>Two</h><p>Three</p>'
		],
		[
			'a line between two made headings is between them',
			['One', 'Two', 'Three'],
			dropLine('Two'),
			heading('One', 'Three'),
			'<h>One</h><p>Two</p><h>Three</h><p></p>'
		],
		[
			'a line whose neighbors are one list now is right under it',
			['One', 'Two', 'Three'],
			dropLine('Two'),
			list('One', 'Three'),
			'<ul><li><p>One</p></li><li><p>Three</p></li></ul><p>Two</p><p></p>'
		],
		[
			'bold goes and what the other typed in it stays',
			['hello world'],
			(h) => {
				pick(h, 'hello');
				h.editor.commands.toggleBold();
			},
			typed('XX', 'lo'),
			'<p>helXXlo world</p>'
		],
		[
			'a line cut in two is one again, with what was typed in its first half',
			['hello world'],
			cut('world'),
			typed('XX', 'lo'),
			'<p>helXXlo world</p>'
		]
	];
	it.each(cases)('%s', (_, note, one, other, undone) => {
		const [a, b] = two(note);
		one(a);
		a.undo.stopCapturing();
		other(b);
		const was = lines(a);
		a.press('Mod-z');
		expect(lines(a)).toBe(undone);
		expect(lines(b)).toBe(undone);
		a.press('Mod-y');
		expect(lines(a)).toBe(was);
		expect(lines(b)).toBe(was);
	});

	it('never takes what the other wrote in a list, nor puts its lines there twice', () => {
		const [a, b] = two(['hello', 'world']);
		list('hello', 'world')(a);
		a.undo.stopCapturing();
		typed('XX', 'ld')(b);
		for (let i = 0; i < 3; i++) a.press('Mod-z');
		expect(b.text()).toContain('worXXld');
		expect(b.text().match(/ld/g)).toHaveLength(1);
		for (let i = 0; i < 3; i++) a.press('Mod-y');
		expect(b.text().match(/hello|worXXld/g)).toEqual(['hello', 'worXXld']);
		expect(a.text()).toBe(b.text());
	});

	it('leaves a table whole that the other has written in', () => {
		const [a, b] = two(['hello', 'world']);
		before(a, 'hello');
		a.editor.commands.insertTable({ rows: 2, cols: 2 });
		a.undo.stopCapturing();
		b.editor.view.dispatch(b.editor.state.tr.insertText('XX', 4));
		const table = lines(b).match(/<table>.*<\/table>/)![0];
		expect(table).toContain('<p>XX</p>');
		a.press('Mod-z');
		// The next thing typed has the editor clear away what it takes for no table.
		b.type('Y');
		b.press('Backspace');
		expect(lines(b)).toContain('XX');
		expect(lines(b).match(/<tablecell>|<tableheader>/g)).toHaveLength(4);
		expect(lines(a)).toBe(lines(b));
	});

	it('leaves a list whole when the line under what was put in it is a heading now', () => {
		const [a, b] = two(['one', 'two']);
		list('one', 'two')(b);
		// An empty line above "two", in the same item.
		pick(a, 'two');
		const { $from } = a.editor.state.selection;
		a.undo.stopCapturing();
		a.editor.view.dispatch(
			a.editor.state.tr.insert($from.before(), a.editor.schema.nodes.paragraph.create())
		);
		a.undo.stopCapturing();
		heading('two')(b);
		expect(lines(b)).toContain('<li><p></p><h>two</h></li>');
		a.press('Mod-z');
		// The next thing typed has the editor clear away what it takes for no list.
		typed('X', 'one')(b);
		typed('Y', 'one')(a);
		expect(b.text()).toMatch(/two/);
		expect(a.text()).toBe(b.text());
	});
});

it('done again in a note undone to nothing, words are where they were, with no line above', () => {
	const doc = new Y.Doc();
	const h = headless(doc);
	h.type('Milk');
	const was = lines(h);
	h.press('Mod-z');
	expect(doc.getXmlFragment('default').length).toBe(0);
	// A click, and an arrow key.
	h.editor.commands.setTextSelection(1);
	h.editor.commands.toggleBold();
	h.press('Mod-y');
	expect(lines(h)).toBe(was);
});

it('shows the list the note has when undo empties it with all of it picked', () => {
	const doc = new Y.Doc();
	const h = headless(doc);
	h.editor.commands.toggleBulletList();
	h.undo.stopCapturing();
	h.type('rope');
	h.undo.stopCapturing();
	h.editor.commands.setTextSelection({ from: 3, to: h.editor.state.doc.content.size - 1 });
	h.press('Mod-z');
	expect(lines(h)).toBe('<ul><li><p></p></li></ul><p></p>');
	expect(h.editor.getJSON().content!.map((x) => x.type)).toEqual(['bulletList', 'paragraph']);
	// The next letter goes in the list.
	h.editor.commands.setTextSelection(3);
	h.type('oil');
	expect(lines(h)).toBe('<ul><li><p>oil</p></li></ul><p></p>');
});

// Known, until the editor changes the document in another way. A line break or a picture put
// in a line cuts its text in two, for which the editor makes the second half again as a new
// text. When the first person's Undo then brings back words over such a break, it also brings
// back the half that has since been made again elsewhere.
it.skip('brings back words deleted over a line break once, with another put in that line since', () => {
	const [a, b] = two(['Harbor lights']);
	b.editor.commands.setTextSelection(7);
	b.editor.commands.setHardBreak();
	a.editor.view.dispatch(a.editor.state.tr.delete(5, 10));
	a.undo.stopCapturing();
	b.editor.commands.setTextSelection(2);
	b.editor.commands.setHardBreak();
	a.press('Mod-z');
	expect(a.text().match(/ights/g)).toHaveLength(1);
	expect(b.text()).toBe(a.text());
});
