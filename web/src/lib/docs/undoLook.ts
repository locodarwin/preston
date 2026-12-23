// What an undo or redo does where somebody else has written since: whether it may, and
// where what it brings back goes.
import * as Y from 'yjs';
import {
	Copies,
	holderOf,
	isShown,
	isText,
	type Letter,
	type Ranges,
	type Step
} from './undoMoves';

/** Whether one item comes somewhere after another. */
export function isAfter(item: Y.Item, other: Y.Item): boolean {
	for (let at = other.right; at; at = at.right) if (at === item) return true;
	return false;
}

export const copyOf = (doc: Y.Doc, item: Y.Item): Y.Item | null =>
	item.redone && (Y.getItem(doc.store, item.redone) as Y.Item);

/** Whether an item was brought back in the text it was in: its copy has its place now. */
const hasMoved = (doc: Y.Doc, item: Y.Item) => copyOf(doc, item)?.parent === item.parent;

/** The last copy of an item in one text, or the item itself if it is there. */
function lastIn(doc: Y.Doc, parent: Y.Item['parent'], item: Y.Item): Y.Item | null {
	let found: Y.Item | null = null;
	for (let at: Y.Item | null = item; at; at = copyOf(doc, at)) if (at.parent === parent) found = at;
	return found;
}

/** What an item stood by, of all that is in another text now: before it, or else after it. */
export function nearest(
	doc: Y.Doc,
	parent: Y.Item['parent'],
	item: Y.Item
): [left: Y.Item | null, right: Y.Item | null] {
	for (let at = item.left; at; at = at.left) {
		const left = hasMoved(doc, at) ? null : lastIn(doc, parent, at);
		if (left) return [left, null];
	}
	for (let at = item.right; at; at = at.right) {
		const right = hasMoved(doc, at) ? null : lastIn(doc, parent, at);
		if (right) return [null, right];
	}
	return [null, null];
}

/** Pieces that come back beside a letter that is in another text now. */
export interface Beside {
	letter: Letter;
	side: 'before' | 'after';
	/** In the order they stood. */
	pieces: Y.Item[];
}

/** Where the pieces of a step go that do not go where they were. */
export type Places = Map<Y.Item, Beside>;

interface Seen extends Letter {
	name: number;
	item: Y.Item;
}

/**
 * Looks at what a step would do to the text as others have made it since, and has it do
 * that well. What it only moved and somebody then deleted stays deleted. A word whose
 * line has been cut in two, or made a heading, comes back beside the letters it stood by,
 * in the text they are in now. And a step that would put a letter there a second time,
 * lose one it only moved, or change the order of those that stay does nothing: somebody
 * has built on it, as by writing in the list it made.
 */
export function look(
	frag: Y.XmlFragment,
	tr: Y.Transaction,
	step: Step,
	/** The steps that can still be undone and done again. */
	others: Step[],
	/** What was brought back and is no longer kept. */
	lost: Map<Y.Item, Y.ID>
): Places | null {
	const { store } = frag.doc!;
	const taken = (id: Y.ID) => Y.isDeleted(step.insertions, id);
	const texts = new Set<Y.AbstractType<unknown>>();
	const boxes = new Set<Y.AbstractType<unknown>>();
	let returns = false;
	// Cuts the pieces to the step's edges too.
	Y.iterateDeletedStructs(tr, step.insertions, () => {});
	Y.iterateDeletedStructs(tr, step.deletions, (item) => {
		if (!(item instanceof Y.Item) || !item.deleted) return;
		if (item.content instanceof Y.ContentType) boxes.add(item.parent as Y.AbstractType<unknown>);
		if (!isShown(item)) return;
		returns = true;
		if (isText(item)) texts.add(item.parent as Y.AbstractType<unknown>);
	});
	if (holdsOthers(tr, step) || leavesBare(tr, step)) return null;
	// Only what comes back can be there twice or in the wrong place.
	if (!returns) return new Map();
	const copies = new Copies(frag, lost);
	const now: Seen[] = [];
	/** Letters the step put there and left, though they may be deleted since and no longer kept. */
	const put = new Set<number>();
	for (const [client, ranges] of step.insertions.clients as unknown as Ranges)
		for (const { clock, len } of ranges)
			for (let i = 0; i < len; i++)
				if (!Y.isDeleted(step.deletions, Y.createID(client, clock + i)))
					put.add(copies.of(client, clock + i));
	const walk = (first: Y.Item | null) => {
		for (let item = first; item; item = item.right) {
			if (isShown(item)) {
				const { client, clock } = item.id;
				if (item.deleted) continue;
				for (let i = 0; i < item.length; i++)
					now.push({ client, clock: clock + i, name: copies.of(client, clock + i), item });
			} else if (item.content instanceof Y.ContentType) walk(item.content.type._start);
		}
	};
	walk(frag._start);
	const order = new Map(now.map((x, i) => [x.name, i]));
	const name = (item: Y.Item, i: number) => copies.of(item.id.client, item.id.clock + i);

	// What the step moved, and somebody has deleted since.
	const gone = Y.createDeleteSet();
	const stays = (client: number, clock: number, len: number) => {
		const all = (gone.clients as unknown as Ranges).get(client) ?? [];
		const last = all.at(-1);
		if (last && last.clock + last.len === clock) last.len += len;
		else all.push({ clock, len });
		(gone.clients as unknown as Ranges).set(client, all);
	};
	Y.iterateDeletedStructs(tr, step.deletions, (item) => {
		if (!(item instanceof Y.Item)) return;
		if (lost.has(item)) stays(item.id.client, item.id.clock, item.length);
		else if (!isShown(item)) return;
		else
			for (let i = 0; i < item.length; i++)
				if (put.has(name(item, i)) && !order.has(name(item, i)))
					stays(item.id.client, item.id.clock + i, 1);
	});
	if (gone.clients.size) {
		step.deletions = without(step.deletions, gone);
		Y.iterateDeletedStructs(tr, step.deletions, () => {});
	}
	const comes = (item: Y.Item) =>
		item.deleted &&
		!item.redone &&
		Y.isDeleted(step.deletions, item.id) &&
		!Y.isDeleted(step.insertions, item.id);

	/** Whether a letter was gone from where it had been when this was made there. */
	const wentBefore = (typed: Y.ID) => {
		const along = others.filter((x) => Y.isDeleted(x.insertions, typed));
		return (client: number, clock: number) =>
			copies.leftBefore({ client, clock }, typed) ||
			along.some((x) => Y.isDeleted(x.deletions, Y.createID(client, clock)));
	};
	const homes: Beside[] = [];
	const settle = (letter: Letter, side: Beside['side'], pieces: Y.Item[]) => {
		const same = homes.find((x) => x.letter === letter && x.side === side);
		if (same) same.pieces.push(...pieces);
		else homes.push({ letter, side, pieces });
	};
	for (const text of texts) {
		const holder = text._item;
		if (!holder || comes(holder) || (holder.deleted && taken(holder.id))) continue;
		let to = holder;
		while (to.redone) to = Y.getItem(store, to.redone) as Y.Item;
		const items: Y.Item[] = [];
		for (let item = text._start; item; item = item.right)
			if (isText(item) || item.content instanceof Y.ContentDeleted) items.push(item);
		for (let i = 0; i < items.length; i++) {
			if (!isText(items[i]) || !comes(items[i])) continue;
			const run = [items[i]];
			const start = i;
			const typed = items[i].id;
			/** Those that had gone from here when this one was typed, though they may have been back since. */
			const gone = new Set<number>();
			const leftBefore = wentBefore(typed);
			for (const item of items)
				for (let k = 0; k < item.length; k++)
					if (leftBefore(item.id.client, item.id.clock + k)) gone.add(name(item, k));
			/** Where the letters of an item are that this one was among. */
			const among = (item: Y.Item): Near[] => {
				if (isText(item) && comes(item)) return [];
				const out: Near[] = [];
				for (let k = 0; k < item.length; k++) {
					const at = order.get(name(item, k));
					if (at === undefined || taken(now[at] as unknown as Y.ID)) continue;
					const older = item.id.client === typed.client && item.id.clock + k < typed.clock;
					if (
						!item.deleted ||
						!gone.has(name(item, k)) ||
						(older && !leftBefore(item.id.client, item.id.clock + k))
					)
						out.push({
							name: name(item, k),
							age: copies.age({ client: item.id.client, clock: item.id.clock + k }),
							at
						});
				}
				return out;
			};
			// After the last of those that stood before it; or before the first of the others.
			const [last, next] = between(
				items.slice(0, start).flatMap(among),
				items.slice(start + 1).flatMap(among)
			);
			let at = last;
			const side = at >= 0 ? 'after' : 'before';
			// Those of its own line say better where that is, when they do not agree.
			if (at > next) at = -1;
			else if (at < 0 && to.deleted) at = next;
			while (items[i + 1] && isText(items[i + 1]) && comes(items[i + 1])) run.push(items[++i]);
			const by = now[at];
			if (!by || holderOf(by.item) === to) continue;
			settle(by, side, run);
		}
	}
	// A whole line or list goes among the ones there now as it stood among those there were.
	for (const box of boxes) {
		if (box._item && (box._item.deleted || taken(box._item.id))) continue;
		const all: Y.Item[] = [];
		for (let item = box._start; item; item = item.right) all.push(item);
		const place = new Map(all.map((x, i) => [x, i]));
		/** Where in this box the words of a line are now that is no longer in it. */
		const near = (item: Y.Item, leftBefore: ReturnType<typeof wentBefore>): Near[] => {
			if (comes(item) || (!item.deleted && taken(item.id))) return [];
			const out: Near[] = [];
			// An empty line is where it is, and like no other.
			if (!item.deleted && isEmptied(item))
				out.push({ name: -1 - place.get(item)!, age: 0, at: place.get(item)! });
			for (const letter of wordsOf(store, item)) {
				const name = copies.of(letter.client, letter.clock);
				const at = order.get(name);
				if (at === undefined || taken(now[at] as unknown as Y.ID)) continue;
				const here = now[at].client === letter.client && now[at].clock === letter.clock;
				if (!here && leftBefore(letter.client, letter.clock)) continue;
				let up: Y.Item | null = now[at].item;
				while (up && up.parent !== box) up = holderOf(up);
				if (up) out.push({ name, age: copies.age(letter), at: place.get(up)! });
			}
			return out;
		};
		for (let i = 0; i < all.length; i++) {
			if (!comes(all[i]) || !(all[i].content instanceof Y.ContentType)) continue;
			const first = i;
			const run = [all[i]];
			while (all[i + 1] && comes(all[i + 1])) run.push(all[++i]);
			const before = wentBefore(run[0].id);
			const stood = all.slice(0, first).flatMap((x) => near(x, before));
			const followed = all.slice(i + 1).flatMap((x) => near(x, before));
			let [left, right] = between(stood, followed);
			// An empty line says less of the place than words do.
			const hasWords = (x: Near) => x.name >= 0;
			if (left > right) [left, right] = between(stood.filter(hasWords), followed.filter(hasWords));
			if (left > right || (left < first && right > first)) continue;
			const by = all[left >= 0 ? left : right];
			settle(by.id, left >= 0 ? 'after' : 'before', run);
		}
	}
	const places: Places = new Map(homes.flatMap((x) => x.pieces.map((piece) => [piece, x])));

	const beside = new Map(homes.map((x) => [`${x.letter.client}:${x.letter.clock}`, x]));
	const then: number[] = [];
	const add = (item: Y.Item) => {
		if (!isShown(item)) {
			if (item.content instanceof Y.ContentType) walkOn(item.content.type._start);
			return;
		}
		for (let i = 0; i < item.length; i++) then.push(name(item, i));
	};
	const copied = new Set<Y.Item>();
	/** What comes back into a line or list that was itself brought back, by what it comes beside. */
	const inCopy = {
		before: new Map<Y.Item, Y.Item[]>(),
		after: new Map<Y.Item, Y.Item[]>(),
		inside: new Map<Y.Item, Y.Item[]>()
	};
	Y.iterateDeletedStructs(tr, step.deletions, (item) => {
		if (!(item instanceof Y.Item) || item.parentSub !== null) return;
		if (!comes(item) || places.has(item)) return;
		let to = holderOf(item);
		if (!to?.redone || comes(to)) return;
		while (to.redone) to = Y.getItem(store, to.redone) as Y.Item;
		if (to.deleted) return;
		const [left, right] = nearest(frag.doc!, (to.content as Y.ContentType).type, item);
		const all = inCopy[left ? 'after' : right ? 'before' : 'inside'];
		const by = left ?? right ?? to;
		all.set(by, [...(all.get(by) ?? []), item]);
		copied.add(item);
	});
	const isBefore = (a: Y.Item, b: Y.Item) => (isAfter(b, a) ? -1 : 1);
	const walkOn = (first: Y.Item | null) => {
		for (let item = first; item; item = item.right) {
			inCopy.before.get(item)?.sort(isBefore).forEach(add);
			if (!isShown(item)) {
				const by = beside.get(`${item.id.client}:${item.id.clock}`);
				if (by?.side === 'before') by.pieces.forEach(add);
				if (item.content instanceof Y.ContentType && !places.has(item) && !copied.has(item)) {
					inCopy.inside.get(item)?.sort(isBefore).forEach(add);
					walkOn(item.content.type._start);
				}
				if (by?.side === 'after') by.pieces.forEach(add);
			} else if (comes(item)) {
				if (!places.has(item) && !copied.has(item)) add(item);
			} else if (!item.deleted && !taken(item.id))
				for (let i = 0; i < item.length; i++) {
					const by = beside.get(`${item.id.client}:${item.id.clock + i}`);
					if (by?.side === 'before') by.pieces.forEach(add);
					then.push(name(item, i));
					if (by?.side === 'after') by.pieces.forEach(add);
				}
			inCopy.after.get(item)?.sort(isBefore).forEach(add);
		}
	};
	walkOn(frag._start);

	const seen = new Set<number>();
	let last = -1;
	for (const letter of then) {
		if (seen.has(letter)) {
			return null;
		}
		seen.add(letter);
		const at = order.get(letter);
		if (at === undefined) continue;
		if (at < last) {
			return null;
		}
		last = at;
	}
	const moved = new Set<number>();
	Y.iterateDeletedStructs(tr, step.deletions, (item) => {
		if (!(item instanceof Y.Item) || !isShown(item) || taken(item.id)) return;
		for (let i = 0; i < item.length; i++) moved.add(name(item, i));
	});
	return now.some((x) => moved.has(x.name) && !seen.has(x.name)) ? null : places;
}

/**
 * Whether a step would leave a list item without a paragraph at its start, as when somebody
 * has made the line under it a heading, or a table cell or another box without a line in it.
 * The editor knows none such, and would clear it, or the whole table, words and all.
 */
function leavesBare(tr: Y.Transaction, step: Step): boolean {
	const boxes = new Set<Y.Item>();
	Y.iterateDeletedStructs(tr, step.insertions, (item) => {
		if (!(item instanceof Y.Item) || item.deleted) return;
		const holder = holderOf(item);
		if (!holder || holder.deleted || Y.isDeleted(step.insertions, holder.id)) return;
		if (item.content instanceof Y.ContentType && isBlock(item.content.type)) boxes.add(holder);
	});
	for (const holder of boxes) {
		let at = (holder.content as Y.ContentType).type._start;
		while (
			at &&
			// One somebody else has written in stays, and may be the first then.
			((Y.isDeleted(step.insertions, at.id) && !hasOthers(at, step)) ||
				(at.deleted && (at.redone || !Y.isDeleted(step.deletions, at.id))))
		)
			at = at.right;
		if (!at || (isItem(holder) && nameOf(at) !== 'paragraph')) return true;
	}
	return false;
}
/** Whether there is something in a line, list or other box that is not of a step. */
function hasOthers({ content }: Y.Item, step: Step): boolean {
	if (!(content instanceof Y.ContentType)) return false;
	for (let at = content.type._start; at; at = at.right) {
		if (at.deleted) continue;
		if (isShown(at) && !Y.isDeleted(step.insertions, at.id)) return true;
		if (hasOthers(at, step)) return true;
	}
	return false;
}
const nameOf = ({ content }: Y.Item) =>
	content instanceof Y.ContentType && content.type instanceof Y.XmlElement
		? content.type.nodeName
		: '';
const isItem = (item: Y.Item) => /^(list|task)Item$/.test(nameOf(item));
/** Whether a step takes letters away and brings some back, as when it writes a line again. */
export function moves(tr: Y.Transaction, step: Step): boolean {
	let [comes, goes] = [false, false];
	Y.iterateDeletedStructs(tr, step.deletions, (item) => {
		comes ||= item instanceof Y.Item && item.deleted && isShown(item);
	});
	Y.iterateDeletedStructs(tr, step.insertions, (item) => {
		goes ||= item instanceof Y.Item && !item.deleted && isShown(item);
	});
	return comes && goes;
}
/**
 * Whether somebody else has written in the list, table or other box a step made. What is
 * left of such a box is no box the editor knows, and it would clear it away, words and all.
 */
export function holdsOthers(tr: Y.Transaction, step: Step, inAny = false): boolean {
	let found = false;
	Y.iterateDeletedStructs(tr, step.insertions, (item) => {
		if (found || !(item instanceof Y.Item) || item.deleted) return;
		if (!(item.content instanceof Y.ContentType)) return;
		const { _start: first } = item.content.type;
		let at = first;
		while (at && !(at.content instanceof Y.ContentType && isBlock(at.content.type))) at = at.right;
		if (at || inAny) found = hasOthers(item, step);
	});
	return found;
}
/** A letter that was or is on one side of a piece, how old that copy of it is, and where it is now. */
interface Near {
	name: number;
	age: number;
	at: number;
}
/**
 * The last place of what stood before a piece, and the first of what stood after it, or -1
 * and Infinity. A line made anew may be on the other side of the piece than the line it was
 * made of, for want of anything to go by while the piece was gone: the older one counts.
 */
function between(before: Near[], after: Near[]): [last: number, first: number] {
	const oldest = (all: Near[]) => {
		const out = new Map<number, number>();
		for (const x of all) out.set(x.name, Math.min(x.age, out.get(x.name) ?? Infinity));
		return out;
	};
	const [ages, others] = [oldest(before), oldest(after)];
	let last = -1;
	let first = Infinity;
	for (const x of before)
		if (ages.get(x.name)! <= (others.get(x.name) ?? Infinity)) last = Math.max(last, x.at);
	for (const x of after)
		if (others.get(x.name)! <= (ages.get(x.name) ?? Infinity)) first = Math.min(first, x.at);
	return [last, first];
}
/** The letters of a line or list, there or not, as far as it is known what they were. */
function wordsOf(store: Y.Doc['store'], item: Y.Item): Letter[] {
	const out: Letter[] = [];
	const add = (client: number, clock: number, len: number) => {
		for (let i = 0; i < len; i++) out.push({ client, clock: clock + i });
	};
	const walk = (at: Y.Item | null) => {
		for (; at; at = at.right)
			if (at.content instanceof Y.ContentType && !isShown(at)) walk(at.content.type._start);
			else add(at.id.client, at.id.clock, at.length);
	};
	if (item.content instanceof Y.ContentType) walk(item.content.type._start);
	else {
		// No longer kept: what it was made with was written right after it.
		const { client, clock } = item.id;
		const end = clock + item.length;
		if (end >= Y.getState(store, client)) return out;
		const structs = store.clients.get(client)!;
		const next = structs[Y.findIndexSS(structs, end)];
		if (next instanceof Y.GC) add(client, end, next.id.clock + next.length - end);
	}
	return out;
}
const isBlock = (type: Y.AbstractType<unknown>) =>
	type instanceof Y.XmlElement && type.nodeName !== 'hardBreak';

/** One set of ranges less another. */
export function without(ds: Step['deletions'], less: typeof ds): typeof ds {
	const out = Y.createDeleteSet();
	for (const [client, ranges] of ds.clients as unknown as Ranges) {
		const kept: { clock: number; len: number }[] = [];
		const cuts = [...((less.clients as unknown as Ranges).get(client) ?? [])];
		cuts.sort((a, b) => a.clock - b.clock);
		for (const { clock, len } of ranges) {
			let from = clock;
			for (const cut of cuts) {
				if (cut.clock + cut.len <= from || cut.clock >= clock + len) continue;
				if (cut.clock > from) kept.push({ clock: from, len: cut.clock - from });
				from = cut.clock + cut.len;
			}
			if (from < clock + len) kept.push({ clock: from, len: clock + len - from });
		}
		if (kept.length) (out.clients as unknown as Ranges).set(client, kept);
	}
	return Y.mergeDeleteSets([out]);
}

/** Whether taking a piece away takes no words with it: what somebody else has in it since stays. */
export function isEmptied(item: Y.Item): boolean {
	if (!(item.content instanceof Y.ContentType)) return true;
	for (let at = item.content.type._start; at; at = at.right)
		if (!at.deleted && (isShown(at) || !isEmptied(at))) return false;
	return true;
}
