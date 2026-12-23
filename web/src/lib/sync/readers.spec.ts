// The rows of a document are read in more places than the editor: to find words
// that were lost, and to say what was typed when a row is refused. Each has to read what the editor shows, whatever the
// order of the rows.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { undoOf } from '../docs/undo';
import { typedText } from '../recovered/read';
import { fromBase64, merged, toBase64, type DocRow } from './docRows';
import { FROM_ROWS, LiveDoc } from './docs';
import { FRAGMENT } from './liveBody';
import { receive, wordsAdded } from './lost';
import { ADA, BEN, crossedRows, cutShort, history, SAID, SAYS } from './testRows';
import { noteRows, OpenNote } from './testNote';
import { lostSince, recordOf, wordsUnheard } from './written';

beforeEach(() => void vi.spyOn(console, 'warn').mockImplementation(() => {}));
afterEach(() => vi.restoreAllMocks());

const open = (rows: DocRow[]) => new OpenNote(rows, [ADA, BEN]);
const shown = (doc: Y.Doc) => doc.getXmlFragment(FRAGMENT).toString();
const line = (words: string) => `<paragraph>${words}</paragraph>`;
const textIn = (doc: Y.Doc) =>
	(doc.getXmlFragment(FRAGMENT).get(0) as Y.XmlElement).get(0) as Y.XmlText;

/** A document as an app from before this kept it: rows gone in one by one, with words left waiting. */
function stuck(rows: DocRow[]): Y.Doc {
	const doc = new Y.Doc();
	doc.transact(() => {
		for (const r of rows) Y.applyUpdate(doc, fromBase64(r.data), FROM_ROWS);
	}, FROM_ROWS);
	expect(shown(doc)).toBe(line(SAID));
	return doc;
}
/** What someone who has all of it does to it, as a row. */
function change(id: string, change: (doc: Y.Doc) => void): DocRow {
	const { ydoc } = open(crossedRows());
	const had = Y.encodeStateVector(ydoc);
	change(ydoc);
	return { id, data: Buffer.from(Y.encodeStateAsUpdate(ydoc, had)).toString('base64') };
}
const without = () => change('gone', (doc) => doc.getXmlFragment(FRAGMENT).delete(0, 1));

describe('what reads the rows of a document', () => {
	it('counts as had what the editor shows, for words in a note that went to the trash', () => {
		for (let seed = 1; seed <= 400; seed++) {
			const { rows, ours, about } = history(seed);
			const mine = merged(rows.filter((r) => ours.has(r.id)));
			const doc = open(rows.filter((r) => !ours.has(r.id))).ydoc;
			const added = mine ? wordsAdded(doc, mine) : [];
			expect(wordsUnheard(rows, ours), `${seed}: ${about}`).toEqual(added);
		}
	}, 60_000);

	it('has what can be read of a row that is cut short', () => {
		const { rows, says } = cutShort();
		expect(shown(open(rows).ydoc)).toBe(line(says));
		// Someone typed on after it, and has not been heard.
		const { ydoc } = open(rows);
		const had = Y.encodeStateVector(ydoc);
		textIn(ydoc).insert(says.length, ' Dusk.');
		const data = toBase64(Y.encodeStateAsUpdate(ydoc, had));
		const [first, ...rest] = wordsUnheard([...rows, { id: 'mine', data }], new Set(['mine']));
		expect([first.text, rest]).toEqual([' Dusk.', []]);
	});

	it('has all that a row brings into sight, its own words and those that waited for it', () => {
		const rows = crossedRows();
		for (const r of rows) {
			const doc = open(rows.filter((x) => x !== r)).ydoc;
			const seen = doc.getXmlFragment(FRAGMENT).length ? textIn(doc).length : 0;
			const added = wordsAdded(doc, fromBase64(r.data)).map((d) => d.text.replaceAll('\n', ''));
			expect(added.join('').length, r.id).toBe(SAYS.length - seen);
		}
	});

	it('says what was typed, for Recovered text, in a document whose rows are in any order', () => {
		const rows = crossedRows().map((r) => r.data);
		const typed = change('t', (doc) => textIn(doc).insert(SAYS.length, ' Nobody saw it.'));
		expect(typedText(rows, [typed.data])).toBe(`${SAYS} Nobody saw it.`);
		// And when it was every row but one that was refused.
		for (let i = 0; i < rows.length; i++) {
			const rest = rows.filter((_, k) => k !== i);
			expect(typedText([rows[i]], rest)).toBe(SAYS);
			expect(typedText(rest, [rows[i]])).toBe(SAYS);
		}
		expect(typedText(rows, [rows[0]])).toBe('');
	});

	it('adds an update to a document that has something waiting', () => {
		const rows = crossedRows();
		const doc = stuck(rows);
		const more = change('m', (d) => textIn(d).insert(SAYS.length, ' Nobody saw it.'));
		// What waited is in the document already, and is not what this adds.
		expect(wordsAdded(doc, fromBase64(more.data)).map((d) => d.text)).toEqual([' Nobody saw it.']);
	});
});

describe('words that were left out of sight', () => {
	const rows = crossedRows();
	const ours = [ADA, BEN];

	it('are ordinary text in their place, and nobody’s typing', () => {
		// Opened, where they had been hidden.
		const opened = new OpenNote(rows);
		// And come while it is open.
		const late = open(rows.slice(0, 2));
		for (const r of rows.slice(2)) expect(late.receive([r])).toEqual([]);
		late.clients.clear();
		for (const doc of [opened, late]) {
			const undo = undoOf(doc.ydoc.getXmlFragment(FRAGMENT), {});
			expect(shown(doc.ydoc)).toBe(line(SAYS));
			expect(textIn(doc.ydoc).toDelta()).toEqual([{ insert: SAYS }]);
			expect([doc.waiting, [...doc.clients], doc.take('x')]).toEqual([false, [], null]);
			expect(undo.undoStack).toEqual([]);
			// The next typing goes out alone, and undo takes back that and nothing else.
			textIn(doc.ydoc).insert(3, ' not');
			expect(doc.waiting).toBe(true);
			undo.undo();
			expect(shown(doc.ydoc)).toBe(line(SAYS));
			void doc.close();
		}
	});

	it('are no typing when the document they were hidden in shows them', () => {
		const saved = vi.fn(async () => {});
		const note = new LiveDoc('w', 'p', saved);
		// As an open note had them before: hidden, and every row counted as in it.
		let origin: unknown;
		note.ydoc.once('beforeTransaction', (tr: Y.Transaction) => void (origin = tr.origin));
		note.sync(noteRows(rows.slice(0, 1)));
		note.ydoc.transact(() => {
			for (const r of rows.slice(1)) Y.applyUpdate(note.ydoc, fromBase64(r.data), origin);
		}, origin);
		for (const r of rows) note.applied.add(r.id);
		expect(shown(note.ydoc)).toBe(line(SAID));
		const undo = undoOf(note.fragment, { captureTimeout: 0 });
		const lost = vi.fn();
		note.onlost = lost;
		const more = change('m', (d) => textIn(d).insert(SAYS.length, ' Nobody saw it.'));
		note.sync(noteRows([...rows, more]));
		expect(shown(note.ydoc)).toBe(line(`${SAYS} Nobody saw it.`));
		expect(undo.undoStack).toEqual([]);
		expect(lost).not.toHaveBeenCalled();
		void note.close();
		expect(saved).not.toHaveBeenCalled();
	});

	it('are not said to be lost, when they show or later', () => {
		// The record that the app from before made, with them hidden, and one made now.
		const hidden = stuck(rows);
		const applied = new Set(rows.map((r) => r.id));
		const old = recordOf('w', { id: 's', ydoc: hidden, applied, clients: new Set(ours) });
		const now = recordOf('w', { id: 's', ydoc: open(rows).ydoc, applied, clients: new Set(ours) });
		const more = change('m', (d) => textIn(d).insert(SAYS.length, ' Nobody saw it.'));
		for (const record of [old, now]) {
			expect(lostSince(record, rows)).toEqual([]);
			expect(lostSince(record, [...rows, more])).toEqual([]);
		}
		// Nor by a record made when a row had not come.
		for (const r of rows) {
			const some = rows.filter((x) => x !== r);
			const then = recordOf('w', {
				id: 's',
				ydoc: open(some).ydoc,
				applied: new Set(some.map((x) => x.id)),
				clients: new Set(ours)
			});
			expect(lostSince(then, rows)).toEqual([]);
		}
		expect(wordsUnheard(rows, new Set())).toEqual([]);
	});

	it('are said to be lost, once and whole, when their paragraph is then deleted', () => {
		const gone = without();
		const applied = new Set(rows.map((r) => r.id));
		const record = (ydoc: Y.Doc, of = applied) =>
			recordOf('w', { id: 's', ydoc, applied: of, clients: new Set(ours) });
		// What they deleted they had seen, so their row names it, and it is not lost.
		expect(lostSince(record(stuck(rows)), [...rows, gone])).toEqual([]);
		// Someone deleted the paragraph as an app from before showed it to them.
		const seen = stuck(rows);
		const had = Y.encodeStateVector(seen);
		seen.getXmlFragment(FRAGMENT).delete(0, 1);
		const cut = Buffer.from(Y.diffUpdate(Y.encodeStateAsUpdate(seen), had)).toString('base64');
		const blind: DocRow = { id: 'blind', data: cut };
		const lost = lostSince(record(stuck(rows)), [...rows, blind]);
		const words = lost.map((d) => d.text).join('');
		for (const word of ['very', 'grey', 'fishing']) expect(words, words).toContain(word);
		expect(words.match(/grey/g)).toHaveLength(1);
		// The document open meanwhile says the same words, under the same names, so they are kept once.
		const live = open(rows);
		expect(live.receive([blind]).map((d) => d.key)).toEqual(lost.map((d) => d.key));
		// And with that seen, there is nothing more to say.
		const after = record(live.ydoc, new Set([...applied, 'blind']));
		expect(lostSince(after, [...rows, blind])).toEqual([]);
		expect(receive(live.ydoc, fromBase64(cut), null)).toEqual([]);
	});
});
