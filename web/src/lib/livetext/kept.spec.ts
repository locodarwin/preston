// A note written in each day for years: what is kept of where its letters went.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { CommentMarks, pinSelection } from '../docs/commentMarks';
import { CommentPins } from '../docs/commentPins.svelte';
import { headless, type Headless } from '../docs/headless';
import { FRAGMENT } from '../sync/liveBody';
import { receive } from '../sync/lost';
import { KEPT } from './kept';
import { isMove, movesOf } from './moves';

const DAY = 86_400_000;
const START = Date.UTC(2026, 0, 5, 9);
const at = (day: number) => vi.setSystemTime(START + day * DAY);
beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => void vi.useRealTimers());

const WORDS = ['First line of it', 'Second line of it', 'Third line of it', 'Last line of it'];
/** Opens a note as it was left, on a device that has comments to show. */
function open(state?: Uint8Array | null, anchors: string[] = []) {
	const doc = new Y.Doc();
	if (state) Y.applyUpdate(doc, state);
	const pins = new CommentPins();
	pins.all = () => anchors;
	pins.pins = anchors.map((anchor, i) => ({ id: `t${i}`, anchor, quote: 'no such words' }));
	const h = headless(doc, [CommentMarks.configure({ pins })]);
	if (!state)
		h.editor.commands.setContent({
			type: 'doc',
			content: WORDS.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] }))
		});
	return { ...h, pins };
}
const leave = (h: Headless) => {
	const state = Y.encodeStateAsUpdate(h.doc);
	h.close();
	h.undo.destroy();
	h.doc.destroy();
	return state;
};
const records = (doc: Y.Doc) => movesOf(doc.getXmlFragment(FRAGMENT));
const said = (doc: Y.Doc) => JSON.stringify(records(doc).toJSON()).length;
const change = (h: Headless, pos = 3) => {
	h.undo.stopCapturing();
	h.editor.commands.setTextSelection(pos);
	h.editor.commands.toggleHeading({ level: 2 });
};
/** The words the first comment is on. */
const wordsOf = ({ editor: { state } }: Headless) => {
	const marks = state.plugins
		.map((p) => p.getState(state) as { ranges?: Map<string, { from: number; to: number }> })
		.find((s) => s?.ranges instanceof Map)!.ranges!;
	const at = marks.get('t0');
	return at && state.doc.textBetween(at.from, at.to);
};
/** Some days of it, each with a few sessions and changes. */
function days(
	state: Uint8Array,
	from: number,
	to: number,
	a: { sessions?: number; anchors?: string[] } = {}
) {
	for (let day = from; day < to; day++) {
		at(day);
		for (let s = 0; s < (a.sessions ?? 2); s++) {
			const h = open(state, a.anchors);
			for (let i = 0; i < 4; i++) change(h);
			state = leave(h);
		}
	}
	return state;
}
/** As it was written before notes had a date: each names every client there ever was. */
function older(state: Uint8Array, many: number, letters = 0) {
	const doc = new Y.Doc();
	Y.applyUpdate(doc, state);
	const all = records(doc);
	for (let i = 0; i < many; i++) {
		const { clientID: client } = doc;
		const clock = Y.getState(doc.store, client);
		all.set(`${client}:${clock}`, {
			version: 1,
			client,
			clock,
			seen: [
				...Y.decodeStateVector(Y.encodeStateVector(doc)),
				...Array.from({ length: 300 }, (_, c): [number, number] => [c + 1, 5])
			],
			transfers: Array.from({ length: letters }, (_, n) => ({
				source: { client: 9, clock: n * 2, length: 1 },
				target: { client: 9, clock: 100_000 + n * 2, type: { client: 9, clock: 1 } }
			}))
		});
	}
	return Y.encodeStateAsUpdate(doc);
}

describe('a note written in each day', () => {
	it('keeps no more of where letters went after months than after weeks', () => {
		const month = days(leave(open()), 0, 40);
		const later = days(month, 40, 120);
		const [a, b] = [open(month), open(later)];
		expect(said(b.doc)).toBeLessThan(said(a.doc) * 1.5);
		expect(said(b.doc)).toBeLessThan(250_000);
		expect(b.text()).toBe(a.text());
	}, 60_000);

	it('is not written to as it is opened, and loses the old ones with the first change', () => {
		at(0);
		const state = older(leave(open()), 200);
		const h = open(state);
		const had = said(h.doc);
		let sent = 0;
		h.doc.on('update', () => sent++);
		h.editor.commands.setTextSelection(4);
		expect(sent).toBe(0);
		change(h);
		expect(sent).toBeLessThan(3);
		expect(said(h.doc)).toBeLessThan(had / 5);
		const now = records(h.doc).size;
		change(h);
		expect(records(h.doc).size).toBe(now + 1);
		h.close();
	});

	it('loses a few that are very large, as an Undo in an older version leaves them', () => {
		at(0);
		const h = open(older(leave(open()), 9, 4000));
		expect(said(h.doc)).toBeGreaterThan(4_000_000);
		change(h);
		expect(said(h.doc)).toBeLessThan(1_500_000);
		h.close();
	});

	it('loses them once when two make a change at once', () => {
		at(0);
		const state = older(leave(open()), 200);
		const [a, b] = [open(state), open(state)];
		change(a);
		change(b, 24);
		const [ofA, ofB] = [a, b].map((h) => Y.encodeStateAsUpdate(h.doc));
		receive(a.doc, ofB, 'heard');
		receive(b.doc, ofA, 'heard');
		expect(records(a.doc).toJSON()).toEqual(records(b.doc).toJSON());
		expect(a.text()).toBe(b.text());
		expect(a.text().split('\n')).toHaveLength(WORDS.length);
		expect(said(a.doc)).toBeLessThan(80_000);
		a.close();
		b.close();
	});

	it('tells of the words typed on a device that was away for longer than they are kept', () => {
		at(0);
		const state = leave(open());
		const away = open(state);
		away.editor.commands.setTextSelection(6);
		away.type(' unheard');
		const typed = Y.encodeStateAsUpdate(away.doc);

		const soon = open(days(state, 0, 3));
		const late = open(days(state, 0, KEPT + 20));
		for (const h of [soon, late]) {
			const mine = away.doc.clientID;
			const told = receive(h.doc, typed, 'heard', { is: (c) => c === mine, send: () => {} });
			const words = h.text() + told.map((x) => x.text).join(' ');
			expect(words).toContain('unheard');
		}
		// And on its own side, as it hears of all the rest.
		const told = receive(away.doc, Y.encodeStateAsUpdate(late.doc), 'heard', {
			is: (c) => c === away.doc.clientID,
			send: () => {}
		});
		expect(away.text() + told.map((x) => x.text).join(' ')).toContain('unheard');
		for (const h of [soon, late, away]) h.close();
	}, 60_000);

	it('keeps a comment on its words, wherever they went since', () => {
		at(0);
		const h = open();
		h.editor.commands.setTextSelection({ from: 7, to: 11 });
		const { anchor, quote } = pinSelection(h.editor.state)!;
		expect(quote).toBe('line');
		const state = days(leave(h), 0, KEPT + 20, { anchors: [anchor] });
		const late = open(state, [anchor]);
		// Its words are others by now, so that it can't go by them.
		change(late);
		late.editor.commands.setTextSelection(9);
		late.type('XY');
		const again = open(leave(late), [anchor]);
		expect(wordsOf(again)).toBe('liXYne');
		again.close();
	}, 60_000);

	it('keeps a comment on its words after two took the same notes away at once', () => {
		at(0);
		const h = open();
		h.editor.commands.setTextSelection({ from: 7, to: 11 });
		const anchors = [pinSelection(h.editor.state)!.anchor];
		let state = days(leave(h), 0, 1, { sessions: 12, anchors });
		at(KEPT + 5);
		const [a, b] = [open(state, anchors), open(state, anchors)];
		change(a, 45);
		change(b, 62);
		for (const x of [a, b]) expect(records(x.doc).size).toBeLessThan(20);
		receive(a.doc, leave(b), 'heard');
		state = days(leave(a), KEPT + 5, KEPT + 6, { sessions: 12, anchors });
		at(3 * KEPT);
		const late = open(state, anchors);
		change(late, 45);
		expect(records(late.doc).size).toBeLessThan(20);
		const again = open(leave(late), anchors);
		expect(wordsOf(again)).toBe('line');
		again.close();
	}, 60_000);

	it('can be read by a version that knows no short notes', () => {
		const h = open(days(leave(open()), 0, 40));
		let short = 0;
		records(h.doc).forEach((move) => {
			expect(isMove(move)).toBe(true);
			if (move.base) short++;
		});
		expect(short).toBeGreaterThan(0);
		h.close();
	}, 60_000);
});
