// Undo and redo in the notes' own editor, with no page: long random runs, and the
// everyday cases by name. To run many more by hand, printing how it goes:
//   UNDO_SEEDS=2000 UNDO_STEPS=60 UNDO_FROM=1 npx vitest --run src/lib/docs/undoRuns.spec.ts
// A run that fails names its seed; UNDO_FROM=<seed> UNDO_SEEDS=1 is that run again.
import { Fragment, Slice } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';
import { writeSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { headless, type Headless } from './headless';
import { alone, apart, together } from './undoRuns';
import { halves, mixed } from './undoWords';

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
// Where letters of both have gone and come back by turns, a word can come back on the other
// side of one that has. So in the runs below the order of what comes back is not looked at;
// that no letter goes, comes or is there twice that should not is, and so are both in the end.
const LONG = UNDO_SEEDS ? 3_600_000 : 60_000;

describe('long random runs with everyday words', () => {
	it(
		'each in their own half of a note, every step goes back exactly and none is passed over',
		() => every('halves', from(6, 6), (s) => halves(s)),
		LONG
	);

	it(
		'and so when they hear of each other late',
		() => every('halves, late', from(3, 4), (s) => halves(s, { late: true })),
		LONG
	);

	it(
		'in the same lines, takes and brings back only one’s own, and breaks no emoji',
		() => every('mixed', [7, 32, 41, 123, 1, 2], (s) => mixed(s)),
		LONG
	);
});

describe('long random runs where every letter is typed once', () => {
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
			every('together', [33, 63, 135, 148, 1027, 1040, 1302, 20233, 20697, 40032, 1, 2, 3], (s) =>
				together(s, STEPS, new Set(), 2, false)
			),
		LONG
	);

	it(
		'and so with two others writing',
		() => every('three', from(1, 8), (s) => together(s, STEPS, new Set(), 3, false)),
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

	it(
		'and so with somebody else writing',
		() => every('together, more', from(1, 8), (s) => together(s, STEPS, undefined, 2, false, true)),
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
const quote = (words: string) => (h: Headless) => {
	pick(h, words);
	h.editor.commands.toggleBlockquote();
};
const join = (words: string) => (h: Headless) => {
	before(h, words);
	h.editor.commands.joinBackward();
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
			'a line made a heading, and cut in two there, stays a heading',
			['hello world'],
			heading('hello'),
			cut('world'),
			'<h>hello </h><h>world</h><p></p>'
		],
		[
			'a line made a quote, and cut in two there, stays a quote',
			['hello world'],
			quote('hello'),
			cut('world'),
			'<blockquote><p>hello </p><p>world</p></blockquote><p></p>'
		],
		[
			'a line made a list, and cut in two there, stays a list',
			['hello world'],
			list('hello'),
			cut('world'),
			'<ul><li><p>hello </p></li><li><p>world</p></li></ul><p></p>'
		],
		[
			'a word goes back where the one put in its place is, after what was typed before that',
			['a cat sat'],
			(h) => {
				pick(h, 'cat');
				h.type('dog');
			},
			typed('big ', 'dog'),
			'<p>a big cat sat</p>'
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

	it('takes lines joined apart that somebody has cut in two elsewhere since', () => {
		const [a, b] = two(['hello', 'cruel world']);
		a.undo.clear();
		join('cruel')(a);
		a.undo.stopCapturing();
		cut('world')(b);
		const was = lines(a);
		expect(was).toBe('<p>hellocruel </p><p>world</p>');
		a.press('Mod-z');
		const undone = '<p>hello</p><p>cruel </p><p>world</p>';
		expect([lines(a), lines(b)]).toEqual([undone, undone]);
		a.press('Mod-y');
		expect([lines(a), lines(b)]).toEqual([was, was]);
	});

	it('leaves a line whole that somebody made of the one it made', () => {
		const [a, b] = two(['one two three']);
		heading('one')(a);
		a.undo.stopCapturing();
		cut('two')(a);
		a.undo.stopCapturing();
		pick(b, 'three');
		b.editor.commands.toggleCodeBlock();
		a.press('Mod-z');
		const was = lines(a);
		expect(was).toContain('one two three');
		a.press('Mod-z');
		expect([lines(a), lines(b)]).toEqual([was, was]);
	});

	it('puts a word back between those it was between, though they have been away', () => {
		const [a, b] = two(['one two three four five']);
		drop('two ')(a);
		drop('three four ')(b);
		b.press('Mod-z');
		expect(lines(a)).toBe('<p>one three four five</p>');
		a.press('Mod-z');
		expect([lines(a), lines(b)]).toEqual(Array(2).fill('<p>one two three four five</p>'));
	});

	it('never takes a word somebody typed that is like one that went', () => {
		const [a, b] = two(['one two']);
		a.undo.clear();
		typed('the ', 'one')(a);
		a.undo.stopCapturing();
		drop('the ')(b);
		// As the keyboard of a phone does, a whole word at once.
		b.undo.stopCapturing();
		before(b, 'two');
		b.editor.view.dispatch(b.editor.state.tr.insertText('the '));
		for (let i = 0; i < 2; i++) {
			a.press('Mod-z');
			expect([lines(a), lines(b)]).toEqual(Array(2).fill('<p>one the two</p>'));
		}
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

const PAGE = [
	'The boat was late again, and she knew it.',
	'She waited by the harbor for an hour.',
	'Nobody came down the road that night.'
];
const over = (words: string, by: string) => (h: Headless) => {
	pick(h, words);
	h.type(by);
};
const told = (h: Headless) => h.text().trim().split(/\n+/);
/** Types or does something, as a step of its own. */
const step = (h: Headless, run: (h: Headless) => void) => {
	h.undo.stopCapturing();
	run(h);
	h.undo.stopCapturing();
};

describe('undone after somebody else has changed other lines', () => {
	it('gives back just the word that was typed over', () => {
		const [a, b] = two(PAGE);
		step(a, over('The', 'Her old'));
		step(b, drop('down '));
		a.press('Mod-z');
		const now = [PAGE[0], PAGE[1], PAGE[2].replace('down ', '')];
		expect([told(a), told(b)]).toEqual([now, now]);
		a.press('Mod-y');
		expect(told(b)[0]).toBe(PAGE[0].replace('The', 'Her old'));
	});

	it('has every step, though the same words were pasted, undone and done again above', () => {
		const [a, b] = two(PAGE);
		step(a, (h) => {
			const { state, view } = h.editor;
			const p = (text: string) =>
				state.schema.nodes.paragraph.create(null, state.schema.text(text));
			before(h, 'and she');
			const lines = Fragment.from([p('and she'), p('was by the ')]);
			view.dispatch(h.editor.state.tr.replaceSelection(new Slice(lines, 1, 1)));
		});
		a.press('Mod-z');
		a.press('Mod-y');
		for (const words of ['down ', 'that ', 'Nobody ']) step(b, drop(words));
		step(a, drop('knew '));
		expect(told(b).at(-1)).toBe('came the road night.');
		while (b.undo.undoStack.length) b.press('Mod-z');
		expect(told(b).at(-1)).toBe(PAGE[2]);
		expect(told(a)).toEqual(told(b));
	});
});

it('never parts the halves of an emoji, nor emoji that are joined', () => {
	const [a, b] = two(['Tea🐀 ran🐁 home🐃 late👩‍👧', 'The end.']);
	step(a, over('Tea🐀 ran🐁', 'He sat🐂'));
	step(b, typed(' now🐅', ' late👩‍👧'));
	const was = told(a);
	for (let i = 0; i < 2; i++) {
		a.press('Mod-z');
		expect(told(b)[0]).toBe('Tea🐀 ran🐁 home🐃 now🐅 late👩‍👧');
		a.press('Mod-y');
		expect(told(b)).toEqual(was);
	}
	expect(told(a)).toEqual(told(b));
});

it('leaves the only space there is between the words of two people', () => {
	const [a, b] = two(['one two']);
	step(a, typed(' big', ' two'));
	step(b, typed('red', ' two'));
	expect(told(b)).toEqual(['one bigred two']);
	a.press('Mod-z');
	expect([told(a), told(b)]).toEqual([['one red two'], ['one red two']]);
});

it('leaves a picture that has the words of two people after it, which would be there twice', () => {
	const [a, b] = two(['The start.', 'low tide, the boat, the sea']);
	const picture = (words: string) => (h: Headless) => {
		before(h, words);
		const image = h.editor.schema.nodes.image.create({ src: '/api/v1/files/1' });
		h.editor.view.dispatch(h.editor.state.tr.replaceSelectionWith(image));
	};
	step(a, picture('the sea'));
	step(b, picture('the boat'));
	a.press('Mod-z');
	b.press('Mod-z');
	// Two texts side by side are made one by copying, by each who has the note open.
	const line = a.doc.getXmlFragment('default').get(1) as Y.XmlElement;
	const kinds = line.toArray().map((x) => (x instanceof Y.XmlText ? 'words' : 'picture'));
	expect(kinds.join(' ')).toBe('words picture words');
	step(a, (h) => {
		pick(h, 'start');
		h.editor.commands.toggleBold();
	});
	for (const h of [a, b])
		expect(h.editor.state.doc.textContent).toBe('The start.low tide, the boat, the sea');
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

it('brings back words deleted over a line break once, with another put in that line since', () => {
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
