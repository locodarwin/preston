// For tests: the rows of documents that several people wrote. A document's rows
// come in the order of their IDs, which is any order.
import * as Y from 'yjs';
import { undoOf } from '../docs/undo';
import { random } from '../random';
import { fromBase64, toBase64, type DocRow } from './docRows';
import { LiveDoc } from './docs';
import { FRAGMENT } from './liveBody';
import type { Dropped } from './lost';
import type { Row } from './replica.svelte';

/** The rows of a document as the replica has them. */
export const pageRows = (rows: DocRow[]): Row[] =>
	rows.map(({ id, data }) => ({ entity: 'page_update', id, values: { data }, clocks: {} }));

/** A page's document whose typing is taken by hand rather than sent. `ours` typed here before. */
export class OpenPage extends LiveDoc {
	waiting = false;
	#sent: { data: string | null };

	constructor(rows: DocRow[], ours: Iterable<number> = []) {
		const sent: { data: string | null } = { data: null };
		super('w', 'p', async (_, data) => void (sent.data = data));
		this.#sent = sent;
		this.onchange = (typed) => (this.waiting ||= typed);
		this.sync(pageRows(rows));
		for (const client of ours) this.clients.add(client);
	}

	/** Takes rows from elsewhere. Returns the words of ours that were lost by them. */
	receive(rows: DocRow[]): Dropped[] {
		const lost: Dropped[] = [];
		this.onlost = (dropped) => lost.push(...dropped);
		this.sync(pageRows(rows));
		return lost;
	}

	/** What waits to be sent, as the data of one row, which counts as applied. Null when nothing does. */
	take(rowId: string): string | null {
		const had = new Set(this.applied);
		this.#sent.data = null;
		void this.flush();
		this.waiting = false;
		if (!this.#sent.data) return null;
		for (const id of [...this.applied]) if (!had.has(id)) this.applied.delete(id);
		this.applied.add(rowId);
		return this.#sent.data;
	}

	/** Lets it go. Returns what was typed and not sent, if anything was. */
	leave(): string | null {
		const left = this.take('left');
		void this.close();
		return left;
	}
}

export const ADA = 101;
export const BEN = 102;
export const SAYS = 'The very old grey fishing boat left.';
/** What was seen of it before, one by one: the rest waited, with all that it waited for there. */
export const SAID = 'The old boat left.';

/**
 * A page that two people wrote, in an order that Yjs trips over when its rows go
 * in one by one, though they are all there: the order of their IDs. In the order
 * they were written, they are 3, 4, 1, 5, 2.
 */
export function crossedRows(): DocRow[] {
	const [ada, ben] = [new Y.Doc(), new Y.Doc()];
	[ada.clientID, ben.clientID] = [ADA, BEN];
	const text = (doc: Y.Doc) =>
		(doc.getXmlFragment(FRAGMENT).get(0) as Y.XmlElement).get(0) as Y.XmlText;
	const row = (id: string, doc: Y.Doc, change: () => void): DocRow => {
		const had = Y.encodeStateVector(doc);
		doc.transact(change);
		const update = Y.encodeStateAsUpdate(doc, had);
		for (const other of [ada, ben]) if (other !== doc) Y.applyUpdate(other, update);
		return { id: `00000000-0000-4000-8000-00000000000${id}`, data: toBase64(update) };
	};
	const rows = [
		row('3', ada, () => {
			const p = new Y.XmlElement('paragraph');
			p.push([new Y.XmlText('The boat left.')]);
			ada.getXmlFragment(FRAGMENT).push([p]);
		}),
		row('4', ada, () => text(ada).insert(3, ' old')),
		row('1', ben, () => text(ben).insert(7, ' grey')),
		row('5', ada, () => text(ada).insert(12, ' fishing')),
		row('2', ada, () => text(ada).insert(3, ' very'))
	];
	return rows.sort((a, b) => (a.id < b.id ? -1 : 1));
}

/**
 * A line, and a row that wrote on in it and took a word out, whose last byte is
 * gone: what it wrote can be read, and what it took out cannot.
 */
export function cutShort(): { rows: DocRow[]; says: string } {
	const doc = new Y.Doc();
	const updates: Uint8Array[] = [];
	doc.on('update', (u: Uint8Array) => updates.push(u));
	const p = new Y.XmlElement('paragraph');
	const text = new Y.XmlText('Low tide.');
	p.push([text]);
	doc.getXmlFragment(FRAGMENT).push([p]);
	doc.transact(() => {
		text.insert(9, ' Two piers.');
		text.delete(0, 4);
	});
	const [line, cut] = updates;
	return {
		rows: [
			{ id: 'line', data: toBase64(line) },
			{ id: 'cut', data: toBase64(cut.slice(0, -1)) }
		],
		says: 'Low tide. Two piers.'
	};
}

export interface Made {
	rows: DocRow[];
	/** Those that are there when the document is opened; the rest come after. */
	first: DocRow[];
	/** Those of one of the people, on whose device this is. */
	ours: Set<string>;
	client: number;
	damaged: boolean;
	/** What was done to them, for a case that fails. */
	about: string[];
}

const PEOPLE = 3;
const WORDS = ['harbor', 'the', 'boat', 'é', '👩‍🚀', 'rain,', 'and', '“so”', 'Maren', '𝒳y'];

/** Something one person does to their copy. */
export function edit(doc: Y.Doc, um: Y.UndoManager, r: () => number) {
	const frag = doc.getXmlFragment(FRAGMENT);
	const n = (max: number) => Math.floor(r() * max);
	const word = () => WORDS[n(WORDS.length)] + ' ';
	const block = (words: string, name = 'paragraph') => {
		const el = new Y.XmlElement(name);
		if (name === 'image') el.setAttribute('src', `/p${n(9)}.png`);
		else el.push([new Y.XmlText(words)]);
		return el;
	};
	const texts: Y.XmlText[] = [];
	const walk = (t: Y.XmlFragment | Y.XmlElement) => {
		for (const c of t.toArray())
			if (c instanceof Y.XmlText) texts.push(c);
			else if (c instanceof Y.XmlElement) walk(c);
	};
	walk(frag);
	const text = texts[n(texts.length)];
	const what = r();
	if (what > 0.95) return um.redo();
	if (what > 0.88) return um.undo();
	doc.transact(() => {
		if (!text || what < 0.12)
			return frag.insert(n(frag.length + 1), [block(word(), r() < 0.2 ? 'image' : 'paragraph')]);
		if (what < 0.45) return text.insert(n(text.length + 1), word());
		if (what < 0.6) {
			const at = n(text.length);
			return text.delete(at, Math.min(text.length - at, 1 + n(8)));
		}
		if (what < 0.68) {
			const at = n(text.length);
			return text.format(at, Math.min(text.length - at, 1 + n(9)), {
				[r() < 0.5 ? 'bold' : 'italic']: r() < 0.7 ? {} : null
			});
		}
		if (what < 0.75) return frag.delete(n(frag.length), 1);
		if (what < 0.8) {
			// A list with a line in it, and then into the line.
			const list = new Y.XmlElement('bulletList');
			const item = new Y.XmlElement('listItem');
			item.push([block(word())]);
			list.push([item]);
			return frag.insert(n(frag.length + 1), [list]);
		}
		if (what < 0.84 && text.parent instanceof Y.XmlElement)
			return text.parent.setAttribute('textAlign', r() < 0.5 ? 'center' : 'right');
		// A paragraph split: words taken out here and written anew after it.
		const at = n(text.length + 1);
		const rest = text
			.toString()
			.replace(/<[^>]*>/g, '')
			.slice(at);
		if (at < text.length) text.delete(at, text.length - at);
		frag.insert(n(frag.length + 1), [block(rest)]);
	}, 'typed');
}

const shuffled = <T>(list: T[], r: () => number): T[] => {
	const out = [...list];
	for (let i = out.length - 1; i > 0; i--) {
		const j = Math.floor(r() * (i + 1));
		[out[i], out[j]] = [out[j], out[i]];
	}
	return out;
};

/** What people wrote, as its rows. */
export function history(seed: number): Made {
	const r = random(seed);
	const about: string[] = [];
	let damaged = false;
	const id = () =>
		Array.from({ length: 8 }, () => Math.floor(r() * 16).toString(16)).join('') + `-${n++}`;
	let n = 0;
	const people = Array.from({ length: PEOPLE }, (_, i) => {
		const doc = new Y.Doc({ gc: r() < 0.8 });
		doc.clientID = 100 + Math.floor(r() * 1000) * PEOPLE + i;
		const um = undoOf(doc.getXmlFragment(FRAGMENT), {
			trackedOrigins: new Set(['typed']),
			captureTimeout: 0
		});
		const waiting: Uint8Array[] = [];
		doc.on('update', (u: Uint8Array, origin: unknown) => origin !== 'pull' && waiting.push(u));
		return { doc, um, waiting, has: new Set<string>() };
	});
	let rows: (DocRow & { who: number })[] = [];
	const steps = 4 + Math.floor(r() * 60);
	for (let i = 0; i < steps; i++) {
		const who = Math.floor(r() * PEOPLE);
		const p = people[who];
		for (let k = 1 + Math.floor(r() * 5); k > 0; k--) edit(p.doc, p.um, r);
		if (r() < 0.7 && p.waiting.length) {
			const row = { id: id(), data: toBase64(Y.mergeUpdates(p.waiting.splice(0))), who };
			rows.push(row);
			p.has.add(row.id);
		}
		// Others hear of it, or stay offline.
		if (r() < 0.35)
			for (const q of people) {
				if (r() < 0.4) continue;
				for (const row of rows)
					if (!q.has.has(row.id)) {
						q.has.add(row.id);
						Y.applyUpdate(q.doc, fromBase64(row.data), 'pull');
					}
			}
		// The server makes one row of all there are, with or without what was deleted.
		if (r() < 0.05 && rows.length > 3) {
			const kept = r() < 0.5;
			about.push(`server merged ${rows.length} rows, ${kept ? 'whole' : 'compacted'}`);
			const all = rows.map((x) => fromBase64(x.data));
			let one = Y.mergeUpdates(all);
			if (!kept) {
				const doc = new Y.Doc();
				Y.applyUpdate(doc, one);
				one = Y.encodeStateAsUpdate(doc);
			}
			const row = { id: id(), data: toBase64(one), who: -1 };
			const old = rows;
			// A device may still hold some of those it was made of.
			rows = [row, ...old.filter(() => r() < 0.1)];
			for (const p of people) if (old.every((x) => p.has.has(x.id))) p.has.add(row.id);
		}
	}
	const client = people[0].doc.clientID;
	const ours = new Set(rows.filter((x) => x.who === 0).map((x) => x.id));
	let out: DocRow[] = rows.map(({ id, data }) => ({ id, data }));
	if (r() < 0.25 && out.length) {
		const twice = out[Math.floor(r() * out.length)];
		about.push(`${twice.id} twice`);
		out.push({ id: id(), data: twice.data });
	}
	if (r() < 0.25)
		for (let k = 1 + Math.floor(r() * 2); k > 0 && out.length; k--) {
			const at = Math.floor(r() * out.length);
			const data = out[at].data;
			if (about.some((a) => a.startsWith(out[at].id + ' damaged'))) continue;
			const bytes = fromBase64(data);
			const cut = Math.floor(r() * bytes.length);
			const bad = [
				() => '',
				() => 'not base64!',
				() => toBase64(bytes.slice(0, cut)),
				() =>
					toBase64(
						Uint8Array.from(bytes, (b, i) => (i === cut ? b ^ (1 << Math.floor(r() * 8)) : b))
					),
				() => toBase64(Uint8Array.from([...bytes, 1, 2, 3]))
			][Math.floor(r() * 5)]();
			about.push(`${out[at].id} damaged: ${bad.length} of ${data.length}`);
			out[at] = { id: out[at].id, data: bad };
			damaged = true;
		}
	out = r() < 0.2 ? out : shuffled(out, r);
	const late = r() < 0.5 ? r() * 0.6 : 0;
	const first = out.filter(() => r() >= late);
	if (first.length < out.length) about.push(`${out.length - first.length} of ${out.length} late`);
	return { rows: out, first, ours, client, damaged, about };
}
