// What an undo or redo does where somebody else has written since: whether it may, and
// where what it brings back goes.
import * as Y from 'yjs';
import { cutIn } from './letters';
import {
	Copies,
	holderOf,
	isShown,
	isText,
	type Letter,
	type Ranges,
	type Stood,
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

const letterAt = ({ item, clock }: Seen): string =>
	isText(item) ? (item.content as Y.ContentString).str[clock - item.id.clock] : '\ufffc';

/** Two letters with no space between, but where words are written without any. */
const ONE_WORD =
	/^(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}])\S(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}])\S$/u;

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
	/** Its own lines are as they were: only where whole ones go is looked for. */
	isAround: boolean,
	/** The steps that can still be undone and done again. */
	others: Step[],
	/** What was brought back and is no longer kept. */
	lost: Map<Y.Item, Y.ID>,
	/** How far each client had come when the step was made. */
	then: ReadonlyMap<number, number> | undefined,
	/** The lines it took letters from, as they were. */
	stood: readonly Stood[]
): Places | null {
	const { store } = frag.doc!;
	const taken = (id: Y.ID) => Y.isDeleted(step.insertions, id);
	const texts = new Set<Y.AbstractType<unknown>>();
	const boxes = new Set<Y.AbstractType<unknown>>();
	const isSince = ({ id }: Y.Item) => id.clock >= (then?.get(id.client) ?? 0);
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
	if (!returns) {
		if (isAround) return new Map();
		leaveSpaces(frag, tr, step, isSince, lost);
		return leavesTwo(tr, step, new Map()) ? null : new Map();
	}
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
	// The lines the step is about: those it touched, and those their letters are in now. What
	// is wrong in others is no reason for it to stay.
	const own = new Set<number>();
	const itsLines = new Set<Y.Item['parent']>();
	const touched = new Set<Y.AbstractType<unknown>>();
	for (const ds of [step.insertions, step.deletions])
		Y.iterateDeletedStructs(tr, ds, (item) => {
			if (!(item instanceof Y.Item) || item.parentSub !== null) return;
			if (item.parent instanceof Y.XmlText) touched.add(item.parent as never);
			else if (isShown(item)) own.add(name(item, 0));
		});
	for (const text of touched)
		for (let item = text._start; item; item = item.right)
			if (!(item.content instanceof Y.ContentFormat))
				for (let i = 0; i < item.length; i++) own.add(name(item, i));
	for (const line of stood)
		for (const x of line)
			for (let i = 0; i < x.length; i++) own.add(copies.of(x.client, x.clock + i));
	for (const x of now) if (own.has(x.name) && isText(x.item)) itsLines.add(x.item.parent);
	const isOwn = (at: number) => itsLines.has(now[at].item.parent) || own.has(now[at].name);

	if (isAround) texts.clear();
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
				if (!isAround && put.has(name(item, i)) && !order.has(name(item, i)))
					stays(item.id.client, item.id.clock + i, 1);
	});
	// A word stays away, and the one put in its place stays, when that is in a line made
	// anew since, or somebody has put another there: back beside it, both would be there.
	const isThere = (name: number) => {
		const at = order.get(name);
		return at !== undefined && !taken(now[at] as unknown as Y.ID);
	};
	/**
	 * Whether what was put there seems to be there again, taken out and put back by somebody
	 * else: like it, and between the same letters, in the line of either. Wrong, that only leaves a word away.
	 */
	const isBack = (run: Y.Item[]): boolean => {
		const beside = (first: Y.Item, way: 'left' | 'right') => {
			for (let at = first[way]; at; at = at[way]) {
				// Deleted and no longer kept, it has its name still.
				const isKept = isText(at);
				if (!isKept && !(at.content instanceof Y.ContentDeleted)) continue;
				if (isKept && !(at.content as Y.ContentString).str.trim()) continue;
				const letter = name(at, way === 'left' ? at.length - 1 : 0);
				const found = [letter, ...copies.alike(letter)].find(isThere);
				if (found !== undefined) return order.get(found);
			}
		};
		const like = run
			.filter((item) => taken(item.id))
			.flatMap((item) => Array.from({ length: item.length }, (_, i) => name(item, i)))
			.flatMap((letter) => copies.alike(letter).filter(isThere))
			.map((letter) => order.get(letter)!);
		if (!like.length) return false;
		const [left, right] = [beside(run[0], 'left'), beside(run.at(-1)!, 'right')];
		if (left === undefined && right === undefined) return false;
		return like.some(
			(at) =>
				// The line may have been cut in two there.
				[left, right].some((x) => x !== undefined && now[x].item.parent === now[at].item.parent) &&
				(left ?? -1) < at &&
				at < (right ?? Infinity)
		);
	};
	const kept = Y.createDeleteSet();
	const away = new Set<number>();
	/** And what others have put in the place of what the step put there. */
	const instead = new Set([...put].flatMap(copies.instead));
	for (const text of texts) {
		let run: Y.Item[] = [];
		let stands = false;
		const end = () => {
			for (const item of stands || isBack(run) ? run : []) {
				const { client, clock } = item.id;
				if (Y.isDeleted(step.deletions, item.id)) {
					stays(client, clock, item.length);
					for (let i = 0; i < item.length; i++) away.add(name(item, i));
				} else {
					const all = (kept.clients as unknown as Ranges).get(client) ?? [];
					all.push({ clock, len: item.length });
					(kept.clients as unknown as Ranges).set(client, all);
				}
			}
			[run, stands] = [[], false];
		};
		// What went from here and seems to be here again.
		const again = new Set<number>();
		for (let item = copies.someAlike ? text._start : null; item; item = item.right)
			for (let i = 0; item.deleted && i < item.length; i++)
				for (const letter of copies.alike(name(item, i))) again.add(letter);
		for (let item = text._start; item; item = item.right) {
			if (item.content instanceof Y.ContentFormat) continue;
			const isPut = taken(item.id);
			if (!isPut && !Y.isDeleted(step.deletions, item.id)) {
				// What has been put here and is gone again is not between them, nor what stood
				// here and was put back elsewhere in the line, nor what is there as a copy, or
				// in its place.
				const letter = name(item, 0);
				if (![again, put, instead].some((x) => x.has(letter)) && !item.deleted) end();
				continue;
			}
			run.push(item);
			for (let i = 0; isPut && !stands && i < item.length; i++)
				stands = isThere(name(item, i)) || copies.instead(name(item, i)).some(isThere);
		}
		end();
	}
	if (kept.clients.size) {
		step.insertions = without(store, step.insertions, kept);
		if (holdsOthers(tr, step) || leavesBare(tr, step)) return null;
	}
	if (gone.clients.size) {
		step.deletions = without(store, step.deletions, gone);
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
	const homes = new Map<string, Beside>();
	const settled = new Set<Y.Item>();
	const settle = (at: Letter, side: Beside['side'], pieces: Y.Item[]) => {
		// Never into an emoji: after the last of its halves, or before the first.
		const { client, clock } = at;
		const letter =
			side === 'before'
				? cutIn(store, Y.createID(client, clock), -1)
				: { client, clock: cutIn(store, Y.createID(client, clock + 1), 1).clock - 1 };
		const key = `${side}:${letter.client}:${letter.clock}`;
		const same = homes.get(key);
		if (same) same.pieces.push(...pieces);
		else homes.set(key, { letter, side, pieces });
		for (const piece of pieces) settled.add(piece);
	};
	// Where somebody has typed between a word and the one put in its place, it comes back
	// where that one is: in "a dog", put for "a cat" and since made "a big dog", after "big".
	for (const text of then ? texts : []) {
		if (text._item && comes(text._item)) continue;
		const isAway = (item: Y.Item) => isText(item) && comes(item);
		/** The nearest piece put there, with something typed since on the way to it. */
		const toward = (first: Y.Item, way: 'left' | 'right'): Y.Item | null => {
			let typed = false;
			for (let at = first[way]; at; at = at[way]) {
				if (at.deleted) continue;
				if (taken(at.id)) {
					if (isText(at)) return typed ? at : null;
				} else if (!isSince(at)) return null;
				else typed ||= isShown(at);
			}
			return null;
		};
		for (let item = text._start; item; item = item.right) {
			if (!isAway(item) || settled.has(item)) continue;
			const run = [item];
			while (item.right && (item.right.deleted || !isShown(item.right))) {
				item = item.right;
				if (isAway(item)) run.push(item);
			}
			const right = toward(run.at(-1)!, 'right');
			const left = right ? null : toward(run[0], 'left');
			if (right) settle(right.id, 'before', run);
			else if (left) settle(left.lastId, 'after', run);
		}
	}
	const lines = stood.map((line) =>
		line.flatMap((x) =>
			Array.from({ length: x.length }, (_, i) => copies.of(x.client, x.clock + i))
		)
	);
	/** In which of them a letter is, and how far along. */
	const inLines = new Map<number, Map<number, number>>();
	for (const [k, line] of lines.entries())
		for (const [i, letter] of line.entries()) {
			const all = inLines.get(letter);
			if (!all) inLines.set(letter, new Map([[k, i]]));
			else if (!all.has(k)) all.set(k, i);
		}
	const isGap = (at: number) => !letterAt(now[at]).trim();
	/** Beside which of those that were before a piece, or after it, it goes now. */
	const stoodBy = (run: Y.Item[]): [before: number, after: number] => {
		const [first, last] = [name(run[0], 0), name(run.at(-1)!, run.at(-1)!.length - 1)];
		/**
		 * The nearest word that way. A space is like any other, and a line written again may
		 * have kept one that is elsewhere now: those between them are counted, and gone over.
		 */
		const find = (line: number[], from: number, by: 1 | -1) => {
			let gaps = 0;
			let space = by < 0 ? -1 : Infinity;
			for (let i = from + by; i >= 0 && i < line.length; i += by) {
				const letter = [line[i], ...copies.alike(line[i])].find(isThere);
				if (letter === undefined) continue;
				let at = order.get(letter)!;
				if (isGap(at)) {
					if (!gaps++) space = at;
					continue;
				}
				for (; gaps; gaps--) {
					// What is about to go is not in the way.
					let k = at - by;
					const isIn = () => now[k]?.item.parent === now[at].item.parent;
					while (isIn() && taken(now[k] as unknown as Y.ID)) k -= by;
					if (!isIn() || !isGap(k)) break;
					at = k;
				}
				return at;
			}
			return space;
		};
		let [before, after] = [-1, Infinity];
		// As it last stood there, and then as it did before that, with others that may be back since.
		for (const [k, i] of inLines.get(first) ?? []) {
			const line = lines[k];
			const j = inLines.get(last)?.get(k);
			if (j === undefined || j < i) continue;
			const [l, r] = [Math.max(before, find(line, i, -1)), Math.min(after, find(line, j, 1))];
			if (l < r) [before, after] = [l, r];
		}
		return [before, after];
	};
	/** What a piece comes back beside if left alone, in its own line or the copy of that. */
	const nextTo = (piece: Y.Item, way: 'left' | 'right', line: Y.Item): number => {
		for (let at = piece[way]; at; at = at[way]) {
			if (line === holderOf(piece) ? at.deleted : at.content instanceof Y.ContentFormat) continue;
			if (!isShown(at) && !at.deleted) continue;
			const there = order.get(name(at, way === 'left' ? at.length - 1 : 0));
			if (there === undefined || taken(now[there] as unknown as Y.ID)) continue;
			if (holderOf(now[there].item) === line) return there;
		}
		return way === 'left' ? -1 : Infinity;
	};
	/** Whether a letter and the one after it are of one word. */
	const isInWord = (at: number): boolean => {
		const [x, y] = [now[at], now[at + 1]];
		return (
			!!x && !!y && x.item.parent === y.item.parent && ONE_WORD.test(letterAt(x) + letterAt(y))
		);
	};
	const isGoing = (at: number) => !!now[at] && taken(now[at] as unknown as Y.ID);
	/** Whether a piece would run into the word on either side, once what is going has gone. */
	const runsInto = (run: Y.Item[], at: number, next: number): boolean => {
		// A space among those can stay, and keeps them apart.
		let [hasLeft, hasRight] = [false, false];
		for (; isGoing(at); at--) hasLeft ||= isGap(at);
		for (; isGoing(next); next++) hasRight ||= isGap(next);
		const end = run.at(-1)!;
		const [first, last] = [
			letterAt({ ...run[0].id, item: run[0] } as Seen),
			letterAt({ client: end.id.client, clock: end.id.clock + end.length - 1, item: end } as Seen)
		];
		const isOne = now[at]?.item.parent === now[next]?.item.parent;
		const isLeft =
			!hasLeft && !!now[at] && (isOne || !now[next]) && ONE_WORD.test(letterAt(now[at]) + first);
		const isRight =
			!hasRight && !!now[next] && (isOne || !now[at]) && ONE_WORD.test(last + letterAt(now[next]));
		return (isLeft || isRight) && !cameFrom(run, at) && !cameFrom(run, next - 1);
	};
	/** Whether a piece stood right after a letter, or right before the next. */
	const cameFrom = (run: Y.Item[], at: number): boolean => {
		const [first, last] = [name(run[0], 0), name(run.at(-1)!, run.at(-1)!.length - 1)];
		const is = (letter: number | undefined, there: number) =>
			letter !== undefined && [letter, ...copies.alike(letter)].includes(now[there]?.name);
		return [...(inLines.get(first) ?? [])].some(([k, i]) => {
			const j = inLines.get(last)?.get(k);
			return is(lines[k][i - 1], at) || (j !== undefined && is(lines[k][j + 1], at + 1));
		});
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
					// In a line that is there still, one that had left it before says nothing.
					const letter = { client: item.id.client, clock: item.id.clock + k };
					if (then && item.deleted && !to.deleted && copies.leftBy(letter, then)) continue;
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
			if (settled.has(run[0])) continue;
			const [before, after] = stoodBy(run);
			const left = nextTo(run[0], 'left', to);
			const right = nextTo(run.at(-1)!, 'right', to);
			/** Beside which letter it goes; none when it goes back by itself. */
			let by: number | undefined;
			let where: Beside['side'] = side;
			if (before >= 0 || after < Infinity) {
				// Between those it stood by, it goes back by itself, as bold as it was.
				let isRight = left >= before && right <= after;
				// What it stood after may be in the line above by now, and its own line begin here.
				const isCut = left < 0 && !!now[before] && holderOf(now[before].item) !== to;
				if (before < 0 || isCut) isRight = right === after;
				else if (after === Infinity) isRight = left === before;
				if (!isRight || to.deleted) {
					by = before >= 0 ? before : after;
					where = before >= 0 ? 'after' : 'before';
				}
			} else if (now[at] && holderOf(now[at].item) !== to) by = at;
			// Never into a word that it did not come out of.
			const first = by === undefined ? left : where === 'after' ? by : by - 1;
			if ((by !== undefined || !to.deleted) && isInWord(first) && !cameFrom(run, first)) {
				by = first;
				where = after < Infinity && before < 0 ? 'before' : 'after';
				const [step, edge] = where === 'after' ? [1, 0] : [-1, -1];
				while (isInWord(by + edge)) by += step;
			}
			// Beside a letter with no space between, where the word that is going now was is better.
			const edge = by === undefined ? left : where === 'after' ? by : by - 1;
			if (runsInto(run, edge, by === undefined ? right : edge + 1)) {
				const line = (to.content as Y.ContentType).type;
				const start = now.findIndex(
					(x, at) =>
						at > before &&
						at < after &&
						x.item.parent === line &&
						isGoing(at) &&
						!isGoing(at - 1) &&
						!runsInto(run, at - 1, at)
				);
				if (start >= 0) [by, where] = [start, 'before'];
			}
			if (by !== undefined) settle(now[by], where, run);
		}
	}
	let isTorn = false;
	// A whole line or list goes among the ones there now as it stood among those there were.
	for (const box of boxes) {
		if (box._item && (box._item.deleted || taken(box._item.id))) continue;
		const all: Y.Item[] = [];
		for (let item = box._start; item; item = item.right) all.push(item);
		const place = new Map(all.map((x, i) => [x, i]));
		const isHere = ({ client, clock }: Letter) => {
			const at = order.get(copies.of(client, clock));
			return at !== undefined && now[at].client === client && now[at].clock === clock;
		};
		const words = new Map<Y.Item, Letter[]>();
		const elsewhere = new Set<number>();
		if (all.some((x) => comes(x) && x.content instanceof Y.ContentType))
			for (const item of all) {
				const letters = wordsOf(store, item);
				words.set(item, letters);
				for (const x of letters) if (!isHere(x)) elsewhere.add(copies.of(x.client, x.clock));
			}
		// Of those that have only ever been where they are, one says as much as all of a line.
		for (const [item, letters] of words) {
			let some = false;
			const isMore = (x: Letter) => {
				if (elsewhere.has(copies.of(x.client, x.clock)) || taken(x as Y.ID)) return true;
				return !some && (some = true);
			};
			words.set(item, letters.filter(isMore));
		}
		/** Where in this box the words of a line are now that is no longer in it. */
		const near = (item: Y.Item, leftBefore: ReturnType<typeof wentBefore>): Near[] => {
			if (comes(item) || (!item.deleted && taken(item.id))) return [];
			const out: Near[] = [];
			// An empty line is where it is, and like no other.
			if (!item.deleted && isEmptied(item))
				out.push({ name: -1 - place.get(item)!, age: 0, at: place.get(item)! });
			/** Those that had gone from it before, though they may have been back in it since. */
			const gone = new Set<number>();
			for (const { client, clock } of words.get(item)!)
				if (leftBefore(client, clock)) gone.add(copies.of(client, clock));
			for (const letter of words.get(item)!) {
				const name = copies.of(letter.client, letter.clock);
				const at = order.get(name);
				if (at === undefined || taken(now[at] as unknown as Y.ID)) continue;
				const here = now[at].client === letter.client && now[at].clock === letter.clock;
				if (!here && gone.has(name)) continue;
				let up: Y.Item | null = now[at].item;
				while (up && up.parent !== box) up = holderOf(up);
				if (up) out.push({ name, age: copies.age(letter), at: place.get(up)! });
			}
			return out;
		};
		const staysThere = (x: Y.Item) => !x.deleted && (!taken(x.id) || hasOthers(x, step));
		/** Where what the step put in the place of some is, which goes as they come back. */
		const replacedBy = (run: Y.Item[]): [Y.Item, Beside['side']] | undefined => {
			for (const x of run.flatMap((x) => words.get(x)!)) {
				const at = order.get(copies.of(x.client, x.clock));
				if (at === undefined || !taken(now[at] as unknown as Y.ID)) continue;
				let up: Y.Item | null = now[at].item;
				while (up && up.parent !== box) up = holderOf(up);
				if (!up) continue;
				// In a list that was there, as a new item of it: after those that stay.
				const isIn = (k: number): boolean => {
					let holder: Y.Item | null = now[k]?.item ?? null;
					while (holder && holder !== up) holder = holderOf(holder);
					return !!holder;
				};
				const isTaken = (k: number) => taken(now[k] as unknown as Y.ID);
				let [k, j] = [at - 1, at + 1];
				while (isIn(k) && isTaken(k)) k--;
				while (isIn(j) && isTaken(j)) j++;
				// Somebody has put what followed in the same list: it would have to be cut in two.
				if (isIn(k) && isIn(j) && now[j].item.parent !== now[at].item.parent) isTorn = true;
				return [up, isIn(k) ? 'after' : 'before'];
			}
		};
		// Back where they were is well, unless someone has put a line between.
		const puts: (() => void)[] = [];
		let isBetween = false;
		for (let i = 0; i < all.length; i++) {
			if (!comes(all[i]) || !(all[i].content instanceof Y.ContentType)) continue;
			const first = i;
			const run = [all[i]];
			while (all[i + 1] && comes(all[i + 1])) run.push(all[++i]);
			const put = replacedBy(run);
			if (put) {
				const [by, side] = put;
				const [from, to] = [Math.min(place.get(by)!, first), Math.max(place.get(by)!, i)];
				isBetween ||= all.slice(from, to).some((x) => x !== by && staysThere(x));
				puts.push(() => settle(by.id, side, run));
				continue;
			}
			const before = wentBefore(run[0].id);
			const stood = all.slice(0, first).flatMap((x) => near(x, before));
			const followed = all.slice(i + 1).flatMap((x) => near(x, before));
			let [left, right] = between(stood, followed);
			// An empty line says less of the place than words do.
			const hasWords = (x: Near) => x.name >= 0;
			if (left >= right) [left, right] = between(stood.filter(hasWords), followed.filter(hasWords));
			// With both in one list now, it is right under that.
			if (left > right || (left < first && right > first)) continue;
			const by = all[left >= 0 ? left : right];
			settle(by.id, left >= 0 ? 'after' : 'before', run);
		}
		if (isBetween) for (const put of puts) put();
	}
	const places: Places = new Map(
		[...homes.values()].flatMap((x) => x.pieces.map((piece) => [piece, x]))
	);

	if (isTorn) return null;

	const beside = (side: Beside['side'], client: number, clock: number) =>
		homes.get(`${side}:${client}:${clock}`)?.pieces.forEach(add);
	// Those that stay stay in order, and each is looked at only when some are there twice now.
	const isTwice = order.size < now.length;
	const seen = new Set<number>();
	let fits = true;
	/** The last letter so far, and the last that is in no line of the step. */
	let [last, other] = [-1, -1];
	const stand = (at: number, isIn: boolean) => {
		// In lines nobody has been in, words that are alike may be taken for each other. That
		// says nothing against what goes back just as it was.
		if (at < (isAround && isIn && !places.size ? other : last)) fits = false;
		last = isAround ? Math.max(last, at) : at;
		if (!isIn) other = at;
	};
	const stayed = (at: number) => {
		// Those that stay are in order as they are: only what moves can pass one of them.
		const isIn = isOwn(at);
		if (!isIn || !isTwice || isAround) return stand(at, isIn);
		const { name } = now[at];
		if (seen.has(name)) fits = false;
		seen.add(name);
		stand(order.get(name)!, true);
	};
	const wereOne = (a: number, b: number) =>
		[...(inLines.get(a) ?? [])].some(([k, i]) => inLines.get(b)?.get(k) === i + 1);
	const spaces = new Spaces(wereOne);
	const comesBack = (name: number, letter: string) => {
		spaces.is(name, letter, true);
		const at = order.get(name);
		if (!isAround && (seen.has(name) || isThere(name))) fits = false;
		seen.add(name);
		if (at !== undefined) stand(at, true);
	};
	const add = (item: Y.Item) => {
		if (!isShown(item)) {
			if (item.content instanceof Y.ContentType) walkOn(item.content.type._start);
			return;
		}
		for (let i = 0; i < item.length; i++)
			comesBack(name(item, i), letterAt({ ...item.id, clock: item.id.clock + i, item } as Seen));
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
	/** How far along those there now. */
	let along = 0;
	const isBefore = (a: Y.Item, b: Y.Item) => (isAfter(b, a) ? -1 : 1);
	const walkOn = (first: Y.Item | null) => {
		for (let item = first; item; item = item.right) {
			inCopy.before.get(item)?.sort(isBefore).forEach(add);
			if (!isShown(item)) {
				if (item.content instanceof Y.ContentType) spaces.cut();
				beside('before', item.id.client, item.id.clock);
				if (item.content instanceof Y.ContentType && !places.has(item) && !copied.has(item)) {
					inCopy.inside.get(item)?.sort(isBefore).forEach(add);
					walkOn(item.content.type._start);
				}
				beside('after', item.id.client, item.id.clock);
			} else if (comes(item)) {
				if (!places.has(item) && !copied.has(item)) add(item);
			} else if (!item.deleted) {
				const isTaken = taken(item.id);
				for (let i = 0; i < item.length; i++) {
					beside('before', item.id.client, item.id.clock + i);
					if (isTaken) spaces.goes(now[along], letterAt(now[along]));
					else {
						spaces.is(now[along].name, letterAt(now[along]), isSince(item));
						stayed(along);
					}
					along++;
					beside('after', item.id.client, item.id.clock + i);
				}
			}
			inCopy.after.get(item)?.sort(isBefore).forEach(add);
		}
	};
	walkOn(frag._start);

	if (!fits) return null;
	// Nobody has been in its lines: nothing of it could be lost, or run together.
	if (isAround) return places;
	spaces.keep(store, step);
	if (leavesTwo(tr, step, places)) return null;
	const moved = away;
	Y.iterateDeletedStructs(tr, step.deletions, (item) => {
		if (!(item instanceof Y.Item) || !isShown(item) || taken(item.id)) return;
		for (let i = 0; i < item.length; i++) moved.add(name(item, i));
	});
	const isLost = (name: number) => order.has(name) && !seen.has(name) && !isThere(name);
	return [...moved].some(isLost) ? null : places;
}

/** The same for a step that brings nothing back, in the texts it takes from alone. */
function leaveSpaces(
	frag: Y.XmlFragment,
	tr: Y.Transaction,
	step: Step,
	isSince: (item: Y.Item) => boolean,
	lost: Map<Y.Item, Y.ID>
) {
	const texts = new Set<Y.XmlText>();
	Y.iterateDeletedStructs(tr, step.insertions, (item) => {
		if (item instanceof Y.Item && !item.deleted && isText(item))
			texts.add(item.parent as Y.XmlText);
	});
	if (!texts.size) return;
	const copies = new Copies(frag, lost);
	const spaces = new Spaces(() => false);
	for (const text of texts) {
		spaces.cut();
		for (let item = text._start; item; item = item.right) {
			if (item.deleted || !isShown(item)) continue;
			const { client, clock } = item.id;
			const isTaken = Y.isDeleted(step.insertions, item.id);
			for (let i = 0; i < item.length; i++) {
				const at = { client, clock: clock + i, item } as Seen;
				if (isTaken) spaces.goes(at, letterAt(at));
				else spaces.is(copies.of(client, clock + i), letterAt(at), isSince(item));
			}
		}
	}
	spaces.keep(frag.doc!.store, step);
}

/**
 * The spaces a step is to leave, going over the letters as they will stand: the only one
 * between two words that stay. Somebody has written beside what the step put there, and
 * theirs would run together.
 */
class Spaces {
	readonly left = Y.createDeleteSet();
	#last: { name: number; letter: string; isNew: boolean } | null = null;
	#space: Letter | null = null;
	/** Whether two letters have ever stood side by side, as those of a word a space was typed in. */
	#wereOne: (a: number, b: number) => boolean;
	constructor(wereOne: (a: number, b: number) => boolean) {
		this.#wereOne = wereOne;
	}
	/** Another text begins, or something other than a letter comes between. */
	cut() {
		this.#last = this.#space = null;
	}
	goes(at: Letter, letter: string) {
		if (this.#last && !letter.trim()) this.#space ??= { client: at.client, clock: at.clock };
	}
	/** A letter that is there then; new when it was not there as the step was made. */
	is(name: number, letter: string, isNew: boolean) {
		const [last, space] = [this.#last, this.#space];
		if (last && space && (last.isNew || isNew) && ONE_WORD.test(last.letter + letter))
			if (last.name + 1 !== name && !this.#wereOne(last.name, name))
				addTo(this.left, space.client, space.clock, 1);
		this.#last = { name, letter, isNew };
		this.#space = null;
	}
	/** Has the step leave them. */
	keep(store: Y.Doc['store'], step: Step) {
		if (this.left.clients.size) step.insertions = without(store, step.insertions, this.left);
	}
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
		// A line with a picture in it may be empty.
		if (/^(paragraph|heading|codeBlock)$/.test(nameOf(holder))) return;
		if (item.content instanceof Y.ContentType && isBlock(item.content.type)) boxes.add(holder);
	});
	/** The first line that comes back into a box which was itself brought back since. */
	const back = new Map<Y.Item, Y.Item>();
	Y.iterateDeletedStructs(tr, boxes.size ? step.deletions : Y.createDeleteSet(), (item) => {
		if (!(item instanceof Y.Item) || !item.deleted || item.redone) return;
		if (Y.isDeleted(step.insertions, item.id)) return;
		if (!(item.content instanceof Y.ContentType && isBlock(item.content.type))) return;
		const old = holderOf(item);
		let holder = old;
		while (holder?.redone) holder = Y.getItem(tr.doc.store, holder.redone) as Y.Item;
		if (!holder || holder === old || !boxes.has(holder)) return;
		const first = back.get(holder);
		if (!first || (first.parent === item.parent && isAfter(first, item))) back.set(holder, item);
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
		at ??= back.get(holder) ?? null;
		if (!at || (isItem(holder) && nameOf(at) !== 'paragraph')) return true;
	}
	return false;
}
/**
 * Whether a step would take a picture or a line break from between two texts that both stay,
 * somebody else having written in them. The editor makes such two one by copying, and does so
 * for each who has the note open: the words would be there twice.
 */
function leavesTwo(tr: Y.Transaction, step: Step, places: Places): boolean {
	const taken = (item: Y.Item) => Y.isDeleted(step.insertions, item.id);
	const filled = new Set(
		[...places.values()].map((x) => (Y.getItem(tr.doc.store, x.letter as Y.ID) as Y.Item).parent)
	);
	const hasWords = ({ type }: Y.ContentType): boolean => {
		if (filled.has(type)) return true;
		for (let at = type._start; at; at = at.right)
			if (!isText(at) || at.redone) continue;
			else if (at.deleted ? Y.isDeleted(step.deletions, at.id) : !taken(at)) return true;
		return false;
	};
	/** The text that will be right beside it, that way. */
	const beside = (item: Y.Item, way: 'left' | 'right') => {
		for (let at = item[way]; at; at = at[way]) {
			if (!(at.content instanceof Y.ContentType)) continue;
			// One that goes stays when there is something in it that does.
			const stays = at.deleted
				? !at.redone && Y.isDeleted(step.deletions, at.id)
				: !taken(at) || hasWords(at.content);
			if (!stays) continue;
			return at.content.type instanceof Y.XmlText ? at.content : null;
		}
		return null;
	};
	let found = false;
	Y.iterateDeletedStructs(tr, step.insertions, (item) => {
		if (found || !(item instanceof Y.Item) || item.deleted) return;
		if (!isShown(item) || isText(item) || !beside(item, 'left')) return;
		const right = beside(item, 'right');
		found = !!right && hasWords(right);
	});
	return found;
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
/**
 * Whether somebody else has written in the list, table or other box a step made. What is
 * left of such a box is no box the editor knows, and it would clear it away, words and all.
 */
function holdsOthers(tr: Y.Transaction, step: Step): boolean {
	let found = false;
	Y.iterateDeletedStructs(tr, step.insertions, (item) => {
		if (found || !(item instanceof Y.Item) || item.deleted) return;
		if (!(item.content instanceof Y.ContentType)) return;
		const { _start: first } = item.content.type;
		let at = first;
		while (at && !(at.content instanceof Y.ContentType && isBlock(at.content.type))) at = at.right;
		if (at) found = hasOthers(item, step);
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
		for (const x of all) out.set(x.at, Math.min(x.age, out.get(x.at) ?? Infinity));
		return out;
	};
	const [ages, others] = [oldest(before), oldest(after)];
	let last = -1;
	let first = Infinity;
	for (const [at, age] of ages) if (age <= (others.get(at) ?? Infinity)) last = Math.max(last, at);
	for (const [at, age] of others)
		if (age <= (ages.get(at) ?? Infinity)) first = Math.min(first, at);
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

const addTo = (ds: Step['deletions'], client: number, clock: number, len: number) => {
	const all = (ds.clients as unknown as Ranges).get(client) ?? [];
	all.push({ clock, len });
	(ds.clients as unknown as Ranges).set(client, all);
};
/** One set of ranges less another, and less the rest of any letter that one has a part of. */
export function without(store: Y.Doc['store'], ds: Step['deletions'], less: typeof ds): typeof ds {
	const out = Y.createDeleteSet();
	for (const [client, ranges] of ds.clients as unknown as Ranges) {
		const kept: { clock: number; len: number }[] = [];
		const cuts = ((less.clients as unknown as Ranges).get(client) ?? []).map(({ clock, len }) => {
			const from = cutIn(store, Y.createID(client, clock), -1).clock;
			return { clock: from, len: cutIn(store, Y.createID(client, clock + len), 1).clock - from };
		});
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
