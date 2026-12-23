import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import { noteUndo, undoOf } from './undo';

// The smallest cases, found by shrinking random ones, in yjs 13.6.33:
//
// One person, one device, client 2. Another device takes each change as it is made.
//   1. a paragraph "ab"
//   2. "dd" typed after the a             addb
//   3. the first three letters deleted    b
//   4. undo                               addb
//   5. "g" typed after the first d        adgdb
//   6. the paragraph deleted
//   7. undo
// By Yjs alone the device that typed now has "adgdb" and the other device "addgb", for
// good. Mended, both have "adgdb".
//
// Two people, clients 1 and 2, from "ab": the second types "e" between them;
// the first, not having heard, deletes the b, undoes that, hears of the e,
// deletes the paragraph and undoes. By Yjs alone "abe" and "aeb". Mended, both
// have "abe", which is what the one who undid saw in either case.
//
// shared/undo-vectors.json has what the mended undo sends for these, and
// server/internal/ydoc reads the same text from it. After a change here:
//   UPDATE_VECTORS=1 npx vitest run src/lib/docs/undo.spec.ts

type Make = (frag: Y.XmlFragment) => Y.UndoManager;
type Step =
	| ['paragraph']
	| ['type', at: number, text: string]
	| ['delete', at: number, letters: number]
	| ['delete paragraph']
	| ['undo']
	| ['hear'];
interface Case {
	name: string;
	/** The Yjs client of each device. */
	clients: [number, number];
	/** Which device, and what it does. */
	steps: [0 | 1, ...Step][];
	alone: [string, string];
	mended: string;
}

const CASES: Case[] = [
	{
		name: 'one person on one device',
		clients: [2, 1],
		steps: [
			[0, 'paragraph'],
			[0, 'type', 1, 'dd'],
			[0, 'delete', 0, 3],
			[0, 'undo'],
			[0, 'type', 2, 'g'],
			[0, 'delete paragraph'],
			[0, 'undo']
		],
		alone: ['adgdb', 'addgb'],
		mended: 'adgdb'
	},
	{
		name: 'two people',
		clients: [1, 2],
		steps: [
			[0, 'paragraph'],
			[1, 'hear'],
			[1, 'type', 1, 'e'],
			[0, 'delete', 1, 1],
			[0, 'undo'],
			[0, 'hear'],
			[0, 'delete paragraph'],
			[0, 'undo']
		],
		alone: ['abe', 'aeb'],
		mended: 'abe'
	}
];

/** Runs a case on two devices. Returns their texts, and what each took, in its own order. */
function run(c: Case, make: Make) {
	const docs = c.clients.map((id) => {
		const doc = new Y.Doc();
		doc.clientID = id;
		return doc;
	});
	const frags = docs.map((d) => d.getXmlFragment('default'));
	const undo = frags.map(make);
	const waiting: Uint8Array[][] = [[], []];
	const took: Uint8Array[][] = [[], []];
	docs.forEach((d, i) =>
		d.on('update', (u: Uint8Array, origin: unknown) => {
			took[i].push(u);
			if (origin !== 'heard') waiting[1 - i].push(u);
		})
	);
	const hear = (i: number) => {
		for (const u of waiting[i].splice(0)) Y.applyUpdate(docs[i], u, 'heard');
	};
	for (const [who, what, at, more] of c.steps) {
		const frag = frags[who];
		undo[who].stopCapturing();
		const text = () => (frag.get(0) as Y.XmlElement).get(0) as Y.XmlText;
		if (what === 'paragraph') {
			const p = new Y.XmlElement('paragraph');
			p.push([new Y.XmlText('ab')]);
			frag.push([p]);
		} else if (what === 'type') text().insert(at, more);
		else if (what === 'delete') text().delete(at, more);
		else if (what === 'delete paragraph') frag.delete(0, 1);
		else if (what === 'undo') undo[who].undo();
		else hear(who);
	}
	hear(0);
	hear(1);
	const texts = frags.map((f) => f.toString().replace(/<[^>]+>/g, ''));
	return { texts, took };
}

/** One's paragraph, brought back once, that the other deletes before one more undo. */
const GONE: Case['steps'] = [
	[0, 'paragraph'],
	[0, 'delete', 0, 1],
	[0, 'delete paragraph'],
	[0, 'undo'],
	[1, 'hear'],
	[0, 'type', 0, 'c'],
	[0, 'undo'],
	[1, 'delete paragraph'],
	[0, 'type', 0, 'd'],
	[0, 'hear'],
	[0, 'undo']
];

/** Steps of one person's, each its own, in one text: what it says after all are undone and done again. */
function again(make: Make, steps: ((frag: Y.XmlFragment, text: () => Y.XmlText) => void)[]) {
	const frag = new Y.Doc().getXmlFragment('default');
	const um = make(frag);
	const says = () => frag.toString().replace(/<[^>]+>/g, '');
	for (const step of steps) {
		um.stopCapturing();
		frag.doc!.transact(() => step(frag, () => (frag.get(0) as Y.XmlElement).get(0) as Y.XmlText));
	}
	const before = says();
	for (let round = 0; round < 3; round++) {
		while (um.undo());
		expect(says()).toBe('');
		while (um.redo());
	}
	return { before, after: says() };
}
const newLine =
	(words: string, at = 0) =>
	(frag: Y.XmlFragment) => {
		const p = new Y.XmlElement('paragraph');
		p.push([new Y.XmlText(words)]);
		frag.insert(at, [p]);
	};
/** A line, a word after it, and the line's first words deleted: the word after them stays. */
const BESIDE = [
	newLine('Low water. '),
	(_: Y.XmlFragment, text: () => Y.XmlText) => text().insert(11, 'Nobody came.'),
	(_: Y.XmlFragment, text: () => Y.XmlText) => text().delete(0, 11)
];

describe('undo', () => {
	it('done again deletes what was deleted, and not the word brought back beside it', () => {
		// By Yjs alone the word goes too. When this fails, that has been mended.
		expect(again((frag) => new Y.UndoManager(frag), BESIDE).after).toBe('');
		expect(again((frag) => undoOf(frag, {}), BESIDE)).toEqual({
			before: 'Nobody came.',
			after: 'Nobody came.'
		});
	});

	it('leaves the second half of a line cut in two, once someone else has deleted the first', () => {
		const says = (make: Make) => {
			const doc = new Y.Doc();
			const frag = doc.getXmlFragment('default');
			const other = new Y.Doc();
			const both = () => {
				Y.applyUpdate(other, Y.encodeStateAsUpdate(doc), 'heard');
				Y.applyUpdate(doc, Y.encodeStateAsUpdate(other), 'heard');
			};
			newLine('Low tide. Nobody came.')(other.getXmlFragment('default'));
			both();
			const um = make(frag);
			const step = (change: () => void) => {
				um.stopCapturing();
				doc.transact(change, ySyncPluginKey);
			};
			step(() => newLine('Mine.', 1)(frag));
			step(() => {
				((frag.get(0) as Y.XmlElement).get(0) as Y.XmlText).delete(10, 12);
				newLine('Nobody came.', 1)(frag);
			});
			both();
			other.getXmlFragment('default').delete(0, 1);
			both();
			const words = () => frag.toString().replace(/<[^>]+>/g, '|');
			const seen = [words()];
			um.undo();
			seen.push(words());
			while (um.undo());
			while (um.redo());
			both();
			expect(other.getXmlFragment('default').toString()).toBe(frag.toString());
			return [...seen, words()].map((x) => x.replace(/\|+/g, '|'));
		};
		const plain = says(
			(frag) => new Y.UndoManager(frag, { trackedOrigins: new Set([ySyncPluginKey]) })
		);
		expect(plain.slice(0, 2)).toEqual(['|Nobody came.|Mine.|', '|Mine.|']);
		// Passed over: the same key takes back the step before, and redo brings that again.
		expect(says(noteUndo)).toEqual([
			'|Nobody came.|Mine.|',
			'|Nobody came.|',
			'|Nobody came.|Mine.|'
		]);
	});

	it('is as careful with a step it goes on to when the one before comes to nothing', () => {
		const says = (make: Make) => {
			const doc = new Y.Doc();
			const frag = doc.getXmlFragment('default');
			const other = new Y.Doc();
			const both = () => {
				Y.applyUpdate(other, Y.encodeStateAsUpdate(doc), 'heard');
				Y.applyUpdate(doc, Y.encodeStateAsUpdate(other), 'heard');
			};
			newLine('A line of theirs.')(other.getXmlFragment('default'));
			both();
			const um = make(frag);
			const text = (i: number) => (frag.get(i) as Y.XmlElement).get(0) as Y.XmlText;
			const steps = [
				() => newLine('Low water. ')(frag),
				() => text(0).insert(11, 'Nobody came.'),
				() => text(1).insert(17, ' Mine.'),
				() => text(0).delete(0, 11)
			];
			for (const step of steps) {
				um.stopCapturing();
				doc.transact(step);
			}
			both();
			while (um.undo());
			both();
			// Their line goes, and with it the only place the third step had.
			other.getXmlFragment('default').delete(0, 1);
			both();
			um.redo();
			um.redo();
			expect(um.redoStack).toHaveLength(2);
			um.redo();
			expect(um.redoStack).toHaveLength(0);
			return frag.toString().replace(/<[^>]+>/g, '');
		};
		expect(says((frag) => new Y.UndoManager(frag))).toBe('');
		expect(says((frag) => undoOf(frag, {}))).toBe('Nobody came.');
	});

	type Alone = Exclude<Step, ['hear']>;
	/** One person's steps: the text at each as they are all undone, and then all done again. */
	const thereAndBack = (steps: Alone[], make: Make) => {
		const doc = new Y.Doc();
		doc.clientID = 1;
		const frag = doc.getXmlFragment('default');
		const um = make(frag);
		const says = () => frag.toString().replace(/<[^>]+>/g, '|');
		for (const step of steps) {
			um.stopCapturing();
			if (step[0] === 'undo') um.undo();
			else if (step[0] === 'paragraph') newLine('')(frag);
			else if (step[0] === 'delete paragraph') frag.delete(0, 1);
			else {
				const text = (frag.get(0) as Y.XmlElement).get(0) as Y.XmlText;
				if (step[0] === 'type') text.insert(step[1], step[2]);
				else text.delete(step[1], step[2]);
			}
		}
		const back = [says()];
		while (um.undo()) back.push(says());
		const forth = [says()];
		while (um.redo()) forth.push(says());
		return { back: back.reverse(), forth };
	};

	it.each<{ name: string; steps: Alone[] }>([
		{
			// The N came back before the M.
			name: 'in their order, where a word was typed inside what was brought back',
			steps: [
				['paragraph'],
				['type', 0, 'LMN'],
				['delete', 2, 1],
				['delete', 0, 2],
				['undo'],
				['type', 1, 'S']
			]
		},
		{
			name: 'in their order, where part of what was brought back was deleted',
			steps: [
				['paragraph'],
				['type', 0, 'xy'],
				['delete', 0, 2],
				['undo'],
				['delete', 0, 1],
				['type', 1, 'B']
			]
		},
		{
			// The c did not come back at all.
			name: 'and all of them, where they were in a paragraph brought back',
			steps: [
				['paragraph'],
				['type', 0, 'abc'],
				['delete', 1, 1],
				['delete paragraph'],
				['undo'],
				['delete', 0, 2]
			]
		}
	])('undone and done again, puts letters back $name', ({ steps }) => {
		const { back, forth } = thereAndBack(steps, (frag) => undoOf(frag, {}));
		expect(back.length).toBeGreaterThan(4);
		expect(forth).toEqual(back);
	});

	it('undone and done again, is the same text at every step of a long history', () => {
		for (let seed = 1; seed <= 300; seed++) {
			let state = seed;
			const upTo = (n: number) => {
				state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
				return (state >> 8) % n;
			};
			const doc = new Y.Doc();
			doc.clientID = 1;
			const frag = doc.getXmlFragment('default');
			const um = undoOf(frag, {});
			const says = () => frag.toString().replace(/<[^>]+>/g, '|');
			let letter = 0x4e00;
			for (let i = 0; i < 60; i++) {
				const what = upTo(100);
				um.stopCapturing();
				if (what < 15) um.undo();
				else if (what < 22) um.redo();
				else if (!frag.length || what < 28) newLine('')(frag);
				else if (what < 34) frag.delete(upTo(frag.length), 1);
				else {
					const text = (frag.get(upTo(frag.length)) as Y.XmlElement).get(0) as Y.XmlText;
					const at = upTo(text.length + 1);
					// No letter twice, so that a lost one or one out of place shows.
					if (what < 70 || at === text.length)
						text.insert(at, String.fromCharCode(letter++, letter++, letter++));
					else text.delete(at, Math.min(1 + upTo(5), text.length - at));
				}
			}
			while (um.redo());
			const back = [says()];
			while (um.undo()) back.push(says());
			const forth = [says()];
			while (um.redo()) forth.push(says());
			expect(forth, `history ${seed}`).toEqual(back.reverse());
		}
	});

	it('takes all of what it brought back, where someone has typed inside it since', () => {
		const words = (make: Make) => {
			const doc = new Y.Doc();
			const frag = doc.getXmlFragment('default');
			const um = make(frag);
			newLine('')(frag);
			const text = (frag.get(0) as Y.XmlElement).get(0) as Y.XmlText;
			um.stopCapturing();
			text.insert(0, 'The tide');
			um.stopCapturing();
			text.delete(0, 8);
			um.undo();
			// From elsewhere, so no step of undo has it.
			doc.transact(() => text.insert(3, ' low'), 'elsewhere');
			um.undo();
			return text.toString();
		};
		expect(words((frag) => new Y.UndoManager(frag))).toBe(' low tide');
		expect(words((frag) => undoOf(frag, {}))).toBe(' low');
	});

	it('of something deleted elsewhere and no longer kept does nothing, where Yjs throws', () => {
		const c: Case = { ...CASES[0], clients: [1, 2], steps: GONE };
		expect(() => run(c, (frag) => new Y.UndoManager(frag))).toThrow(TypeError);
		const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(run(c, (frag) => undoOf(frag, {})).texts).toEqual(['', '']);
		expect(warned).toHaveBeenCalled();
		warned.mockRestore();
	});

	it.each(CASES)('is needed: Yjs alone leaves two copies that differ ($name)', (c) => {
		// When this fails, Yjs has been mended and undo.ts can go.
		expect(run(c, (frag) => new Y.UndoManager(frag)).texts).toEqual(c.alone);
	});

	it.each(CASES)('leaves every device with the same text ($name)', (c) => {
		expect(run(c, (frag) => undoOf(frag, {})).texts).toEqual([c.mended, c.mended]);
	});

	it('leaves an undo made elsewhere as Yjs has it, whether or not one was made here', () => {
		undoOf(new Y.Doc().getXmlFragment('default'), {});
		expect(run(CASES[0], (frag) => new Y.UndoManager(frag)).texts).toEqual(CASES[0].alone);
	});

	it('sends what the server is held to', () => {
		const made = CASES.map((c) => ({
			name: c.name,
			text: c.mended,
			// The same changes, as each device had them.
			orders: run(c, (frag) => undoOf(frag, {})).took.map((all) =>
				all.map((u) => Buffer.from(u).toString('base64'))
			)
		}));
		const file = new URL('../../../../shared/undo-vectors.json', import.meta.url);
		if (process.env.UPDATE_VECTORS) writeFileSync(file, `${JSON.stringify(made, null, '\t')}\n`);
		expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(made);
	});
});
