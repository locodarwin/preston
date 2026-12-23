// Putting a document's rows in at once is held against putting them in one by
// one, over many random histories: people who write offline, rows in any order,
// some late, some damaged, some twice, some the server's of several. Whatever can
// be seen of the document afterwards, now or later, has to be the same.
// For longer, by hand:
// About one damaged history in ten thousand then differs in what no one sees: how a
// deleted stretch is cut up, or what waits in a circle for itself.
//   STRESS=60 FROM=0 npx vitest run --silent=false src/lib/sync/docRows.spec.ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { undoOf } from '../docs/undo';
import { receive, wordsAdded } from '../manuscript/lost';
import { random } from '../manuscript/sample';
import { FROM_ROWS, SectionDoc } from './book/sectionDoc';
import { lostSince, noteOf, wordsUnheard } from './book/written';
import { LiveDoc } from './docs';
import { fromBase64, merged, putIn, toBase64, tryWaiting, type DocRow } from './docRows';
import { FRAGMENT } from './liveBody';
import { crossedRows, edit, history, SAID, SAYS } from './testRows';

const HERE = 7777;

/**
 * How rows went in before: one after another. With `again`, what waits is tried
 * again each time, which Yjs doesn't always do (tryWaiting).
 */
function oneByOne(rows: DocRow[], again: boolean): SectionDoc {
	const doc = new SectionDoc('s', [], '', () => {});
	const { ydoc, applied } = doc;
	ydoc.transact(() => {
		for (const r of rows) {
			applied.add(r.id);
			if (!r.data) continue;
			try {
				if (again) tryWaiting(ydoc);
				Y.applyUpdate(ydoc, fromBase64(r.data), FROM_ROWS);
			} catch {
				// A row that can't be read.
			}
		}
	}, FROM_ROWS);
	doc.receive = (late) => {
		const fresh = late.filter((r) => !applied.has(r.id));
		for (const r of fresh) applied.add(r.id);
		const update = merged(fresh);
		return update ? receive(ydoc, update, FROM_ROWS) : [];
	};
	return doc;
}

/** Whether a document keeps something aside that has all it waits for. */
function fallsShort(doc: Y.Doc): boolean {
	const other = new Y.Doc();
	try {
		Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
		tryWaiting(other);
		Y.applyUpdate(other, Y.encodeStateAsUpdate(new Y.Doc()));
	} catch {
		// Damage in what is kept aside: there is no saying, so it is held to it as it is.
		return false;
	}
	const [has, could] = [doc, other].map((d) => Y.decodeStateVector(Y.encodeStateVector(d)));
	return [...could].some(([client, clock]) => clock > (has.get(client) ?? 0));
}

/** Everything of a document that anything later could go by. */
function all(doc: Y.Doc) {
	const { store } = doc;
	const aside = (update: Uint8Array | null | undefined) => {
		if (!update) return null;
		const { structs, ds } = Y.decodeUpdateV2(update);
		// Yjs may keep a second copy aside of what is in already, and that waits for nothing.
		const waits = structs.filter(
			(s) => !(s instanceof Y.Skip) && s.id.clock + s.length > Y.getState(store, s.id.client)
		);
		const toDelete = deleted(ds)
			.map(([client, ranges]) => [client, ranges.filter((x) => !areGone(doc, client, x))] as const)
			.filter(([, ranges]) => ranges.length);
		return waits.length || toDelete.length ? { structs: waits.map(shown), toDelete } : null;
	};
	return {
		text: doc.getXmlFragment(FRAGMENT).toJSON(),
		state: [...Y.decodeStateVector(Y.encodeStateVector(doc))].sort(([a], [b]) => a - b),
		structs: [...store.clients]
			.sort(([a], [b]) => a - b)
			.flatMap(([, list]) => list.map((s) => shown(s))),
		pending: aside(store.pendingStructs?.update),
		pendingDs: aside(store.pendingDs)
	};
}
const at = (id: Y.ID | null | undefined) => (id ? `${id.client}:${id.clock}` : '');
function shown(s: Y.AbstractStruct): string {
	const base = `${s.constructor.name} ${at(s.id)}+${s.length}`;
	if (!(s instanceof Y.Item)) return base;
	const p = s.parent as Y.AbstractType<unknown> | Y.ID | string | null;
	const parent =
		p instanceof Y.AbstractType ? at(p._item?.id) || 'top' : typeof p === 'string' ? p : at(p);
	const content = s.content instanceof Y.ContentType ? s.content.type.constructor.name : s.content;
	return `${base} ${s.deleted ? 'gone' : ''} after ${at(s.origin)} before ${at(s.rightOrigin)} in ${parent} ${s.parentSub ?? ''} ${typeof content === 'string' ? content : JSON.stringify(content)}`;
}
function deleted(ds: ReturnType<typeof Y.decodeUpdate>['ds']) {
	return [...ds.clients]
		.map(([client, all]) => {
			const ranges = all.map((x) => [x.clock, x.len] as const).sort((a, b) => a[0] - b[0]);
			return [client, ranges] as const;
		})
		.sort((a, b) => a[0] - b[0]);
}
/** Whether all of a stretch of what someone typed is here and deleted. */
function areGone(doc: Y.Doc, client: number, [clock, len]: readonly [number, number]): boolean {
	const list = doc.store.clients.get(client);
	if (!list || clock + len > Y.getState(doc.store, client)) return false;
	return list.every(
		(s) => s.deleted || s.id.clock + s.length <= clock || s.id.clock >= clock + len
	);
}

class Short extends Error {}

/**
 * Holds a history to what went before, or, where that left out words it had, to
 * what it is without that fault. Says whether it was the second. Pieces of a
 * damaged row may be left out so too, in ways fallsShort can't tell.
 */
function check(seed: number): boolean {
	try {
		compare(seed);
		return false;
	} catch (err) {
		if (!(err instanceof Short || history(seed).damaged)) throw err;
	}
	compare(seed, true);
	return true;
}

/** Opens a history both ways and goes on in both alike. */
function compare(seed: number, again = false) {
	const { rows, first, ours, client } = history(seed);
	let before: SectionDoc;
	try {
		before = oneByOne(first, again);
	} catch {
		// So damaged that it could not be opened at all.
		return;
	}
	const now = new SectionDoc('s', first, '', () => {});
	const same = (what: string, f: (d: SectionDoc) => unknown) =>
		expect(f(now), what).toEqual(f(before));
	const whole = () => {
		if (!again && fallsShort(before.ydoc)) throw new Short();
	};
	const held = (what: string) => {
		whole();
		for (const part of ['text', 'state', 'structs', 'pending', 'pendingDs'] as const)
			same(`${what}: ${part}`, (d) => all(d.ydoc)[part]);
		same(`${what}: rows in it`, (d) => [...d.applied]);
	};
	held('opened');
	same('waiting to be sent', (d) => [d.waiting, [...d.clients]]);
	const ums = [before, now].map((d) => {
		d.ydoc.clientID = HERE;
		d.clients.add(client);
		return undoOf(d.ydoc.getXmlFragment(FRAGMENT), {
			trackedOrigins: new Set(['typed']),
			captureTimeout: 0
		});
	});
	const both = (what: string, f: (d: SectionDoc, um: Y.UndoManager) => unknown) => {
		const [a, b] = [f(before, ums[0]), f(now, ums[1])];
		expect(b, what).toEqual(a);
	};
	const write = (from: number, times: number) =>
		both('typed', (d, um) => {
			const r = random(seed * 31 + from);
			for (let i = 0; i < times; i++) edit(d.ydoc, um, r);
		});
	write(1, 6);
	held('typed in');
	both('sent', (d) => d.take('a'));
	// Late ones come a few at a time.
	const left = rows.filter((x) => !first.includes(x));
	for (let i = 0; i < left.length; i += 3) {
		both('words lost by late rows', (d) => {
			try {
				return d.receive(left.slice(i, i + 3));
			} catch (err) {
				return String(err);
			} finally {
				// Before what is lost is compared: what waits in vain is not said to be.
				if (d === before) whole();
			}
		});
		held('late rows');
	}
	write(2, 6);
	both('undone and done again', (_, um) => {
		for (let i = 0; i < 9; i++) um.undo();
		for (let i = 0; i < 5; i++) um.redo();
		return [um.undoStack.length, um.redoStack.length];
	});
	held('undone');
	both('sent after', (d) => d.take('b'));
	// What is found lost next time, from the note made of it.
	both('noted and held against its rows', (d) => {
		const note = { ...noteOf('w', d), at: 0 };
		const went = rows.filter((x) => !first.includes(x));
		note.rows = note.rows.filter((id) => !went.some((x) => x.id === id));
		try {
			return [lostSince(note, rows), wordsUnheard(rows, ours)];
		} catch (err) {
			return String(err);
		}
	});
	both('left when it closes', (d) => d.close());
}

/** The same for a page of the compendium, which has a document of its own kind (docs.ts). */
function comparePage(seed: number) {
	const { rows, first, client } = history(seed);
	let before: SectionDoc;
	try {
		before = oneByOne(first, true);
	} catch {
		return;
	}
	const now = new LiveDoc('w', { kind: 'page', id: 'p' }, async () => {});
	const take = (some: DocRow[]) =>
		now.sync(
			some.map(({ id, data }) => ({ entity: 'page_update', id, values: { data }, clocks: {} }))
		);
	const lost: unknown[] = [];
	now.onlost = (dropped) => lost.push(...dropped);
	take(first);
	expect(all(now.ydoc), 'page opened').toEqual(all(before.ydoc));
	expect([...now.applied], 'rows in the page').toEqual([...before.applied]);
	now.clients.add(client);
	const left = rows.filter((x) => !first.includes(x));
	for (let i = 0; i < left.length; i += 3) {
		const some = left.slice(i, i + 3);
		const could = lost.length;
		let dropped;
		try {
			dropped = before.receive(some);
		} catch {
			// Damage that a page takes in another way than a section, as it did before.
			break;
		}
		take(some);
		expect(all(now.ydoc), 'page, late rows').toEqual(all(before.ydoc));
		expect(lost.slice(could), 'page, words lost').toEqual(
			dropped.filter((d) => d.client === client)
		);
	}
	void now.close();
}

const seconds = Number(process.env.STRESS ?? 0);
const from = Number(process.env.FROM ?? 0);

/** Rarer ones, that each of the checks in docRows.ts is there for. */
const NEEDED = [578, 1435, 1915, 1423, 7043, 7494, 1016933, 1012036];

describe('the rows of a document, put in at once', () => {
	beforeEach(() => void vi.spyOn(console, 'warn').mockImplementation(() => {}));
	afterEach(() => vi.restoreAllMocks());

	it('leave what they leave one by one', () => {
		for (const seed of [...Array.from({ length: 300 }, (_, i) => i + 1), ...NEEDED])
			try {
				check(seed);
				comparePage(seed);
			} catch (err) {
				throw new Error(`seed ${seed}: ${history(seed).about.join('; ')}`, { cause: err });
			}
	}, 60_000);

	it('are all seen when all are there, whatever their order', () => {
		const rows = crossedRows();
		const words = (doc: Y.Doc) => doc.getXmlFragment(FRAGMENT).toString();
		// What this is here for: not a row is missing, and most of the words were.
		expect(words(oneByOne(rows, false).ydoc)).toBe(`<paragraph>${SAID}</paragraph>`);
		const orders = (left: DocRow[]): DocRow[][] =>
			left.length < 2
				? [left]
				: left.flatMap((r) => orders(left.filter((x) => x !== r)).map((o) => [r, ...o]));
		for (const order of orders(rows)) {
			const doc = new Y.Doc();
			expect(putIn(doc, order, null)).toBe(5);
			expect(words(doc)).toBe(`<paragraph>${SAYS}</paragraph>`);
			// And when they come one at a time.
			const live = new SectionDoc('s', order.slice(0, 1), '', () => {});
			for (const row of order.slice(1)) expect(live.receive([row])).toEqual([]);
			expect(words(live.ydoc)).toBe(`<paragraph>${SAYS}</paragraph>`);
		}
	});

	it('go on waiting beside damaged ones that wait for each other', () => {
		const { first } = history(3010562);
		const waiting = (d: SectionDoc) => all(d.ydoc).pending?.structs.length ?? 0;
		const before = waiting(oneByOne(first, false));
		expect(before).toBe(12);
		expect(waiting(new SectionDoc('s', first, '', () => {}))).toBeGreaterThanOrEqual(before - 1);
	});

	it('have all their words where Yjs loses track of what waits for what', () => {
		// Ada types three times, and the second has not come. Ben has a line of his own,
		// and then types in what she typed first. His words wait for his line and for
		// hers. When his comes, Yjs looks at all that waits, and since her third is there
		// it notes only that something just before that is missing. Then her first comes,
		// and nobody looks again.
		const [ada, ben] = [new Y.Doc(), new Y.Doc()];
		[ada.clientID, ben.clientID] = [1, 2];
		const sent: DocRow[] = [];
		const row = (doc: Y.Doc, change: () => void) => {
			const had = Y.encodeStateVector(doc);
			doc.transact(change);
			const data = toBase64(Y.encodeStateAsUpdate(doc, had));
			sent.push({ id: `${sent.length}`, data });
			return sent[sent.length - 1];
		};
		const line = (doc: Y.Doc, text: Y.XmlText, words: string) => {
			const p = new Y.XmlElement('paragraph');
			p.push([text]);
			doc.getXmlFragment(FRAGMENT).push([p]);
			text.insert(0, words);
		};
		const text = new Y.XmlText();
		const one = row(ada, () => line(ada, text, 'She came ashore.'));
		row(ada, () => text.insert(0, 'At dawn. '));
		const three = row(ada, () => text.insert(0, 'Later. '));
		const his = row(ben, () => line(ben, new Y.XmlText(), 'The end.'));
		Y.applyUpdate(ben, fromBase64(one.data));
		const hers = ben.getXmlFragment(FRAGMENT).toArray() as Y.XmlElement[];
		const inHers = row(ben, () => {
			const p = hers.find((x) => x.toString().includes('ashore'))!;
			(p.get(0) as Y.XmlText).insert(16, ' It rained.');
		});
		const words = (d: SectionDoc) => d.ydoc.getXmlFragment(FRAGMENT).toString();
		expect(words(oneByOne([three, inHers, his, one], false))).not.toContain('It rained.');
		const all = 'She came ashore. It rained.';
		expect(words(new SectionDoc('s', [three, inHers, his, one], '', () => {}))).toContain(all);
		const late = new SectionDoc('s', [three, inHers, his], '', () => {});
		// What it brings into sight is hers and his.
		const added = wordsAdded(late.ydoc, fromBase64(one.data)).map((d) => d.text);
		expect(added.join('')).toContain('She came ashore.');
		expect(added.join('')).toContain('It rained.');
		late.receive([one]);
		expect(words(late)).toContain(all);
		const page = new LiveDoc('w', { kind: 'page', id: 'p' }, async () => {});
		for (const some of [[three, inHers, his], [one]])
			page.sync(
				some.map(({ id, data }) => ({ entity: 'page_update', id, values: { data }, clocks: {} }))
			);
		expect(page.fragment.toString()).toContain(all);
		void page.close();
	});

	it.runIf(seconds > 0)(
		'leave the same for as long as asked',
		() => {
			const end = Date.now() + seconds * 1000;
			const bad: string[] = [];
			let seed = from;
			let count = 0;
			let short = 0;
			let healthy = 0;
			const kinds: Record<string, number> = {};
			while (Date.now() < end) {
				seed++;
				count++;
				if (!history(seed).damaged) healthy++;
				try {
					if (check(seed)) short++;
					comparePage(seed);
				} catch (err) {
					const what = String((err as Error).stack)
						.split(': expected')[0]
						.slice(0, 160)
						.replaceAll('\n', ' ');
					kinds[what] = (kinds[what] ?? 0) + 1;
					if (bad.length < 25) bad.push(`${seed} ${what} [${history(seed).about.join('; ')}]`);
				}
			}
			console.log(
				`${count} histories, ${healthy} of them healthy; ${short} left words out before`,
				kinds
			);
			expect(bad).toEqual([]);
		},
		seconds * 1000 + 30_000
	);
});
