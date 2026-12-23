// Words that have nowhere to go. A co-author offline types into a paragraph;
// meanwhile it is deleted, or moved to another scene by a split (which, to
// Yjs, deletes it here and writes it there). When the two meet, Yjs drops what
// was typed inside the deleted paragraph without a word. receive() applies an
// update and says what was dropped, on whichever device they meet:
//
// - words that arrive for a paragraph already deleted here, and
// - words already here in a paragraph the update deletes, which whoever
//   deleted it had not seen: a deletion names everything it knew of, so what
//   goes with the paragraph and is not named was not known.
//
// A word typed into only in part ("quick" made "quickly") is given whole, as it
// was, wherever the letters around what was typed are still to be had.
import * as Y from 'yjs';
import { tryWaiting } from '../sync/docRows';
import { FRAGMENT } from './source';

export interface Dropped {
	/** Names the words by their first character, the same on every device. */
	key: string;
	text: string;
	/** The Yjs client that typed them, and not the one that brought them back by undo. */
	client: number;
	/** They came with the update; otherwise they were here, and it deleted what held them. */
	arrived: boolean;
}

type Range = { clock: number; len: number };
type Named = Map<number, Range[]>;

const isNamed = (says: Named, client: number, clock: number) =>
	(says.get(client) ?? []).some((r) => clock >= r.clock && clock < r.clock + r.len);

const LETTER = /[\p{L}\p{N}\p{M}'’]/u;

interface Letter {
	client: number;
	clock: number;
	char: string;
}

/** The live texts inside a type, at any depth, in order, a letter at a time. */
function textsIn(type: Y.AbstractType<unknown>, out: Letter[][] = []): Letter[][] {
	const here: Letter[] = [];
	for (let item = type._start; item; item = item.right) {
		if (item.deleted) continue;
		const { client, clock } = item.id;
		if (item.content instanceof Y.ContentString)
			item.content.str
				.split('')
				.forEach((char, i) => here.push({ client, clock: clock + i, char }));
		else if (item.content instanceof Y.ContentType) textsIn(item.content.type, out);
	}
	if (here.length) out.push(here);
	return out;
}

/**
 * Who first typed a letter. Undo brings words back as copies, under the name of
 * whoever undid, and only while this document is open is it known of what.
 */
function writers(doc: Y.Doc): (l: Letter) => number {
	const copies = new Map<number, (Range & { of: Y.ID })[]>();
	for (const list of doc.store.clients.values())
		for (const s of list) {
			if (!(s instanceof Y.Item) || !s.redone) continue;
			const { client, clock } = s.redone;
			const had = copies.get(client);
			const copy = { clock, len: s.length, of: s.id };
			if (had) had.push(copy);
			else copies.set(client, [copy]);
		}
	return ({ client, clock }) => {
		for (;;) {
			const from = copies.get(client)?.find((c) => clock >= c.clock && clock < c.clock + c.len);
			if (!from) return client;
			clock += from.of.clock - from.clock;
			client = from.of.client;
		}
	};
}

/** The passages of a text that are new, one for each person in it, with the words they are part of. */
function passages(
	text: Letter[],
	isNew: (l: Letter) => boolean,
	arrived: boolean,
	writer: (l: Letter) => number = (l) => l.client
): Dropped[] {
	const inWord = (i: number) =>
		i > 0 && i < text.length && LETTER.test(text[i - 1].char) && LETTER.test(text[i].char);
	const out = new Map<number, { key: string; first: number; text: string; end: number }>();
	for (let i = 0; i < text.length;) {
		if (!isNew(text[i])) {
			i++;
			continue;
		}
		const { client } = text[i];
		const by = writer(text[i]);
		let first = text[i].clock;
		let to = i;
		const same = (l: Letter) => l.client === client && isNew(l) && writer(l) === by;
		for (; to < text.length && same(text[to]); to++) first = Math.min(first, text[to].clock);
		let from = i;
		i = to;
		while (inWord(from)) from--;
		while (inWord(to)) to++;
		const had = out.get(by);
		const letters = (a: number, b: number) =>
			text
				.slice(a, b)
				.map((l) => l.char)
				.join('');
		const key = keyOf(client, first);
		if (!had) out.set(by, { key, first, text: letters(from, to), end: to });
		else {
			const next = letters(Math.max(from, had.end), to);
			had.text = from > had.end ? apart(had.text, next) : had.text + next;
			if (first < had.first) Object.assign(had, { key, first });
			had.end = Math.max(had.end, to);
		}
	}
	return [...out].map(([client, p]) => ({
		key: p.key,
		text: p.text,
		client,
		arrived
	}));
}

const keyOf = (client: number, clock: number) => `${client.toString(36)}-${clock.toString(36)}`;

/** Two passages that did not touch, as one. */
const apart = (a: string, b: string) => `${a.trimEnd()} ${b.trimStart()}`;

/** Whether a character of the document is deleted now. */
function gone(doc: Y.Doc, client: number, clock: number): boolean {
	const structs = doc.store.clients.get(client);
	if (!structs || clock >= Y.getState(doc.store, client)) return false;
	return structs[Y.findIndexSS(structs, clock)].deleted;
}

/**
 * Applies an update from elsewhere to a section's document, under the
 * source's own origin, and returns the words that were dropped by it.
 */
export function receive(doc: Y.Doc, update: Uint8Array, origin: unknown): Dropped[] {
	const known = Y.decodeStateVector(Y.encodeStateVector(doc));
	const { structs, ds } = Y.decodeUpdate(update);
	const says = ds.clients as unknown as Named;

	// Already here, inside something the update deletes, and not named by it.
	const here: Dropped[] = [];
	let writer: ReturnType<typeof writers> | undefined;
	const seen = new Set<string>();
	for (const [client, ranges] of says) {
		const list = doc.store.clients.get(client);
		if (!list) continue;
		const end = Y.getState(doc.store, client);
		for (const r of ranges) {
			if (r.clock >= end) continue;
			const stop = Math.min(end, r.clock + r.len);
			for (let i = Y.findIndexSS(list, r.clock); i < list.length && list[i].id.clock < stop; i++) {
				const s = list[i];
				if (!(s instanceof Y.Item) || s.deleted || !(s.content instanceof Y.ContentType)) continue;
				for (const text of textsIn(s.content.type)) {
					// A list and the lines in it may both be named.
					const name = keyOf(text[0].client, text[0].clock);
					if (seen.has(name)) continue;
					seen.add(name);
					writer ??= writers(doc);
					here.push(...passages(text, (l) => !isNamed(says, l.client, l.clock), false, writer));
				}
			}
		}
	}

	tryWaiting(doc);
	Y.applyUpdate(doc, update, origin);

	// New here, and deleted as it landed. Whoever typed it and then deleted it
	// themselves meant to, and the update names it.
	const arrived = new Arrivals(structs);
	for (const s of structs) {
		if (!(s instanceof Y.Item) || !(s.content instanceof Y.ContentString)) continue;
		const { client, clock } = s.id;
		const from = known.get(client) ?? 0;
		for (let i = 0; i < s.content.str.length; i++) {
			const at = clock + i;
			if (at < from || isNamed(says, client, at) || !gone(doc, client, at)) continue;
			arrived.add({ client, clock: at, char: s.content.str[i] });
		}
	}
	return [...here, ...arrived.passages()].filter((d) => d.text.trim());
}

/**
 * Words that landed in something already deleted. What held them may be gone
 * from the document altogether, and then only the letters say what they were
 * typed beside: each names the one it was typed after and the one before.
 */
class Arrivals {
	#runs: { client: number; letters: Letter[] }[] = [];
	#items = new Map<number, Y.Item[]>();

	constructor(structs: (Y.Item | Y.GC | { id: Y.ID })[]) {
		for (const s of structs) {
			if (!(s instanceof Y.Item)) continue;
			const list = this.#items.get(s.id.client);
			if (list) list.push(s);
			else this.#items.set(s.id.client, [s]);
		}
	}

	#item(id: { client: number; clock: number }): Y.Item | undefined {
		return this.#items
			.get(id.client)
			?.find((s) => id.clock >= s.id.clock && id.clock < s.id.clock + s.length);
	}

	/** The nearest letter before one that is in a passage, past any that were deleted since. */
	#before(l: Letter): { run: number; at: number } | null {
		let id: { client: number; clock: number } | null = l;
		for (let steps = 0; id && steps < 2000; steps++) {
			const item = this.#item(id);
			if (!item) return null;
			id =
				id.clock > item.id.clock
					? { client: id.client, clock: id.clock - 1 }
					: (item.origin ?? null);
			if (!id) return null;
			const found = this.#find(id, l.client);
			if (found) return found;
		}
		return null;
	}
	#find(id: { client: number; clock: number }, client: number) {
		// The last passage is nearly always the one.
		for (let run = this.#runs.length - 1; run >= 0; run--) {
			const { letters } = this.#runs[run];
			if (this.#runs[run].client !== client) continue;
			for (let at = letters.length - 1; at >= 0; at--)
				if (letters[at].clock === id.clock && letters[at].client === id.client) return { run, at };
		}
		return null;
	}

	add(l: Letter) {
		const before = this.#before(l);
		if (before) {
			this.#runs[before.run].letters.splice(before.at + 1, 0, l);
			return;
		}
		const item = this.#item(l);
		const right = item && l.clock === item.id.clock ? item.rightOrigin : null;
		const after = right && this.#find(right, l.client);
		if (after) this.#runs[after.run].letters.splice(after.at, 0, l);
		else this.#runs.push({ client: l.client, letters: [l] });
	}

	passages(): Dropped[] {
		return this.#runs.map(({ client, letters }) => ({
			key: keyOf(client, Math.min(...letters.map((l) => l.clock))),
			text: letters.map((l) => l.char).join(''),
			client,
			arrived: true
		}));
	}
}

/**
 * The words an update adds to a document: what was typed in a section after
 * it went to the trash, which nobody would see there. The document stays as
 * it is.
 */
export function wordsAdded(doc: Y.Doc, update: Uint8Array): Dropped[] {
	const both = new Y.Doc();
	Y.applyUpdate(both, Y.encodeStateAsUpdate(doc));
	// Its state goes in at once, so that what only waited in it is there already.
	const known = Y.decodeStateVector(Y.encodeStateVector(both));
	const { structs, ds } = Y.decodeUpdate(update);
	const says = ds.clients as unknown as Named;
	const isNew = (client: number, clock: number) =>
		clock >= (known.get(client) ?? 0) && !isNamed(says, client, clock);
	tryWaiting(both);
	Y.applyUpdate(both, update);
	const all: Dropped[] = [];
	const shown = new Set<string>();
	for (const text of textsIn(both.getXmlFragment(FRAGMENT) as never)) {
		for (const l of text) if (isNew(l.client, l.clock)) shown.add(keyOf(l.client, l.clock));
		all.push(...passages(text, (l) => isNew(l.client, l.clock), true));
	}
	both.destroy();
	// In a paragraph that is deleted, or after something this document has not had.
	const arrived = new Arrivals(structs);
	for (const s of structs) {
		if (!(s instanceof Y.Item) || !(s.content instanceof Y.ContentString)) continue;
		const { client, clock } = s.id;
		for (let i = 0; i < s.content.str.length; i++)
			if (isNew(client, clock + i) && !shown.has(keyOf(client, clock + i)))
				arrived.add({ client, clock: clock + i, char: s.content.str[i] });
	}
	all.push(...arrived.passages());
	// What one person wrote there is one passage.
	const out = new Map<number, Dropped>();
	for (const d of all) {
		const had = out.get(d.client);
		if (had) had.text += `\n${d.text}`;
		else out.set(d.client, d);
	}
	return [...out.values()].filter((d) => d.text.trim());
}
