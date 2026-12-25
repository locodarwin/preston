// Undo for a live document: Yjs's own, with its faults put right. Every
// undo in the app is made here: the notes' editor's, through noteUndo.
//
// Bringing back a word that was deleted, Yjs looks for what stood on each side
// of it, following whatever has been brought back since. When the word before
// it was itself deleted and brought back, that can be found on the wrong side:
// the item then says it goes after something that is after, or is, the very
// thing it goes before (yjs 13.6.33, redoItem). The device's own note has it in
// one place and every other device in another, and from then on their copies
// differ. undo.spec.ts has the smallest case, one person on one device.
//
// And taking away what an earlier step brought back, Yjs finds the piece it is
// in now and deletes that piece whole. Two steps that brought back words side
// by side leave one piece of both, so a word could go that nobody took away;
// and where someone typed inside it, there are two, and half would stay.
//
// Bringing back a paragraph, Yjs brings back its words as new ones, and notes of
// each piece only where its first letter went. Where that has been cut in two
// since, by a word typed inside it or part of it deleted, a letter brought back
// later could be put before one it was after ("LMN" as "LNM"), and the second
// half of a piece could be left out, and lost. So the pieces are cut alike first
// (cutAlike), and a letter goes beside the nearest one it stood by (mend).
//
// And Yjs knows nothing of what others have done since. Undoing a list somebody else has
// written in, it would put the lines there twice, or take the other's words with the
// list; a word deleted from a line since made a heading would come back in no line at
// all. So where others have changed the lines of a step since it was made (undoLines.ts),
// it is looked at first (undoLook.ts): what it brings back goes where its neighbors are now,
// and one that can not be taken back without harm to what others wrote is passed over. With
// its lines as they were, whatever became of the rest, a step goes back just as Yjs takes it.
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import { movesOf, noteUndone } from '../livetext/moves';
import { isHalved, textOf } from './letters';
import { copyOf, isAfter, isEmptied, look, nearest, without, type Places } from './undoLook';
import { Lines } from './undoLines';
import {
	holderOf,
	isShown,
	noteBrought,
	noteMoves,
	stoodBefore,
	type Ranges,
	type Step,
	type Stood
} from './undoMoves';

type Integrate = (this: Y.Item, tr: Y.Transaction, offset: number) => void;

/** What the step being taken brings back, in the order Yjs does. */
let returning: Y.Item[] = [];
let next = 0;
/** And what the last step taken has brought back. */
let came: Y.Item[] = [];

/** What an item just made is a copy of. */
function originalOf(item: Y.Item): Y.Item | null {
	const { client, clock } = item.id;
	while (next < returning.length && returning[next].redone && !is(returning[next])) next++;
	// A line comes before its words, which may be further on.
	for (let i = next; i < returning.length; i++) if (is(returning[i])) return returning[i];
	return null;
	function is({ redone }: Y.Item) {
		return !!redone && redone.client === client && redone.clock === clock;
	}
}

const managers = new WeakSet<Y.UndoManager>();
let mended = false;

/** Has the undo made here put what it brings back where it was among what is there now. */
function mend() {
	if (mended) return;
	mended = true;
	// Nothing nearer is open to us: Yjs makes these items inside itself.
	const proto = Y.Item.prototype as unknown as { integrate: Integrate };
	const { integrate } = proto;
	proto.integrate = function (tr, offset) {
		if (managers.has(tr.origin) && this.parentSub === null) {
			const { doc } = tr;
			const original = originalOf(this);
			let { left, right } = this;
			const place = original && places.get(original);
			if (place) {
				const { letter, side, pieces } = place;
				const before = pieces.slice(0, pieces.indexOf(original)).findLast((x) => x.redone);
				const after = pieces.slice(pieces.indexOf(original) + 1).find((x) => x.redone);
				if (before) left = copyOf(doc, before);
				else if (side === 'after') {
					if (letter.clock + 1 < Y.getState(doc.store, letter.client))
						Y.getItemCleanStart(tr, Y.createID(letter.client, letter.clock + 1));
					left = Y.getItem(doc.store, letter as Y.ID) as Y.Item;
				} else {
					right = after ? copyOf(doc, after) : Y.getItemCleanStart(tr, letter as Y.ID);
					left = right!.left;
				}
				if (before || side === 'after') right = left!.right;
				this.parent = (left ?? right)!.parent;
			}
			// In the text it was in, its place is beside what it is a copy of.
			else if (original && original.parent !== this.parent) {
				[left, right] = nearest(doc, this.parent, original);
				if (left) right = left.right;
				else if (right) left = right.left;
			} else if (left && right && left.right !== right && !isAfter(right, left)) right = left.right;
			if (left !== this.left || right !== this.right) {
				this.left = left;
				this.origin = left?.lastId ?? null;
				this.right = right;
				this.rightOrigin = right?.id ?? null;
			}
		}
		integrate.call(this, tr, offset);
	};
}

/**
 * Cuts what was brought back and its copies into the same pieces. Yjs notes
 * where a piece went by its first letter alone. With a word typed inside the copy
 * since, the letters after it would be taken to be before it; and Yjs, on finding
 * that it has to cut a piece it is bringing back, brings back the first half.
 */
function cutAlike(doc: Y.Doc, tr: Y.Transaction) {
	const cut = (client: number, clock: number): boolean => {
		const structs = doc.store.clients.get(client);
		if (!structs || clock >= Y.getState(doc.store, client)) return false;
		const at = structs[Y.findIndexSS(structs, clock)];
		// What is no longer kept is one piece, and stays one.
		if (at.id.clock === clock || !(at instanceof Y.Item)) return false;
		// The editor may have cut between emoji that are joined, and that is followed.
		if (isHalved(textOf(at) ?? '', clock - at.id.clock)) return false;
		Y.getItemCleanStart(tr, Y.createID(client, clock));
		return true;
	};
	for (let again = true; again;) {
		again = false;
		for (const [client, structs] of doc.store.clients)
			// The last first: a copy is made after what it is of, and may have copies.
			for (let i = structs.length - 1; i >= 0; i--) {
				const item = structs[i];
				if (!(item instanceof Y.Item) || !item.redone) continue;
				const { redone, length } = item;
				const copies = doc.store.clients.get(redone.client)!;
				const end = redone.clock + length;
				const cuts: number[] = [];
				let c = Y.findIndexSS(copies, redone.clock);
				const before = copies[c].id.clock < redone.clock;
				for (c++; c < copies.length && copies[c].id.clock < end; c++)
					cuts.push(copies[c].id.clock - redone.clock);
				const past = copies[c - 1].id.clock + copies[c - 1].length > end;
				for (const at of cuts) again = cut(client, item.id.clock + at) || again;
				if (before) again = cut(redone.client, redone.clock) || again;
				if (past) again = cut(redone.client, end) || again;
			}
	}
}

/** Where everything in these ranges is now, letter by letter, beside where it was. */
function whereNow(doc: Y.Doc, ds: Step['insertions']): typeof ds {
	const now = Y.createDeleteSet();
	const follow = (client: number, clock: number, len: number) => {
		const structs = doc.store.clients.get(client);
		const end = Math.min(clock + len, Y.getState(doc.store, client));
		if (!structs || clock >= end) return;
		for (let i = Y.findIndexSS(structs, clock); i < structs.length; i++) {
			const item = structs[i];
			if (item.id.clock >= end) return;
			if (!(item instanceof Y.Item) || !item.redone) continue;
			const from = Math.max(clock, item.id.clock);
			const size = Math.min(end, item.id.clock + item.length) - from;
			const to = { client: item.redone.client, clock: item.redone.clock + from - item.id.clock };
			const all = (now.clients as unknown as Ranges).get(to.client) ?? [];
			all.push({ clock: to.clock, len: size });
			(now.clients as unknown as Ranges).set(to.client, all);
			follow(to.client, to.clock, size);
		}
	};
	for (const [client, ranges] of ds.clients as unknown as Ranges)
		for (const r of ranges) follow(client, r.clock, r.len);
	return now.clients.size ? Y.mergeDeleteSets([ds, now]) : ds;
}

/** The last copy there is of an item. */
function latest(doc: Y.Doc, item: Y.Item): Y.Item {
	while (item.redone) item = Y.getItem(doc.store, item.redone) as Y.Item;
	return item;
}
/** Whether what a step would bring back has no place left to come back to. */
function isHomeless(doc: Y.Doc, step: Step, item: Y.Item): boolean {
	if (places.has(item)) return false;
	if (!item.deleted || Y.isDeleted(step.insertions, item.id)) return false;
	// Brought back once already, it is not again, though that is deleted or about to be.
	if (item.redone) {
		const now = latest(doc, item);
		return now.deleted || Y.isDeleted(step.insertions, now.id);
	}
	for (let up = holderOf(item); up; up = holderOf(up)) {
		up = latest(doc, up);
		const comesBack = Y.isDeleted(step.deletions, up.id) && !Y.isDeleted(step.insertions, up.id);
		if (up.deleted && !comesBack) return true;
	}
	return false;
}

/**
 * Whether a step would take text away and could not put back what it stood for,
 * since that was in a line someone else has deleted. A line cut in two is such a
 * step: its second half is there once, and undone would be nowhere.
 */
function wouldLose(doc: Y.Doc, step: Step): boolean {
	const some = (ds: Step['insertions'], is: (item: Y.Item) => boolean, cleared = false) => {
		for (const [client, ranges] of ds.clients as unknown as Ranges) {
			const structs = doc.store.clients.get(client);
			if (!structs) continue;
			for (const { clock, len } of ranges) {
				const end = Math.min(clock + len, Y.getState(doc.store, client));
				if (clock >= end) continue;
				for (let i = Y.findIndexSS(structs, clock); structs[i]?.id.clock < end; i++) {
					const item = structs[i];
					// Deleted for good, with the line it was in: nothing says what it was.
					if (cleared && item instanceof Y.GC) return true;
					if (item instanceof Y.Item && item.content instanceof Y.ContentString && is(item))
						return true;
				}
			}
		}
		return false;
	};
	return (
		some(step.deletions, (item) => isHomeless(doc, step, item), true) &&
		some(step.insertions, (item) => !item.deleted)
	);
}

/**
 * Whether a step would bring a line back and take its words for that out of one that somebody
 * has made of it since: they were put there by another undo, and the line would be torn.
 */
function wouldTear(tr: Y.Transaction, was: Step['insertions'], step: Step): boolean {
	const { doc } = tr;
	const lines = new Set<Y.Item | null>();
	Y.iterateDeletedStructs(tr, was, (item) => {
		if (!(item instanceof Y.Item) || !isShown(item)) return;
		const line = holderOf(item);
		lines.add(line && latest(doc, line));
	});
	let isElsewhere = false;
	Y.iterateDeletedStructs(tr, step.insertions, (item) => {
		if (!(item instanceof Y.Item) || !isShown(item) || item.deleted) return;
		const line = holderOf(item);
		isElsewhere ||= !!line && !Y.isDeleted(step.insertions, line.id) && !lines.has(line);
	});
	if (!isElsewhere) return false;
	let brings = false;
	Y.iterateDeletedStructs(tr, step.deletions, (item) => {
		brings ||=
			item instanceof Y.Item &&
			item.deleted &&
			item.content instanceof Y.ContentType &&
			!isShown(item);
	});
	return brings;
}

/** Where the pieces of the step being taken go that do not go where they were. */
let places: Places = new Map();
/** Lines that are gone, and stand for the texts their words come back in while a step is taken. */
let lent: Y.Item[] = [];
/** Has Yjs bring words back whose own line is gone, for `mend` to put beside their letters. */
function lend(doc: Y.Doc, step: Step) {
	const other = Y.createDeleteSet();
	for (const [piece, { letter }] of places) {
		const holder = holderOf(piece);
		if (!holder?.deleted || holder.redone) continue;
		holder.redone = holderOf(Y.getItem(doc.store, letter as Y.ID) as Y.Item)!.id;
		lent.push(holder);
		// Its words alone: bold that began in the old line would not end in the new one.
		for (let at = (holder.content as Y.ContentType).type._start; at; at = at.right)
			if (!places.has(at)) {
				const all = (other.clients as unknown as Ranges).get(at.id.client) ?? [];
				all.push({ clock: at.id.clock, len: at.length });
				(other.clients as unknown as Ranges).set(at.id.client, all);
			}
	}
	if (other.clients.size) step.deletions = without(doc.store, step.deletions, other);
}
/**
 * What was brought back, and then deleted by somebody else and not kept. Yjs follows it to
 * where it is no more, and stumbles, with the step half taken.
 */
let lost = new Map<Y.Item, Y.ID>();
function lose(doc: Y.Doc) {
	for (const structs of doc.store.clients.values())
		for (const item of structs)
			if (item instanceof Y.Item && item.redone) {
				const copy = Y.getItem(doc.store, item.redone);
				// Of a line only its place can be kept, and not that there was anything in it.
				const isLine = item.content instanceof Y.ContentType;
				if (copy instanceof Y.Item && (!isLine || copy.content instanceof Y.ContentType)) continue;
				lost.set(item, item.redone);
				item.redone = null;
			}
}
function takeBack() {
	for (const [item, redone] of lost) item.redone = redone;
	lost = new Map();
	for (const holder of lent) holder.redone = null;
	lent = [];
	places = new Map();
	returning = [];
}

/** How many lines a step remembers: those it took letters from last, and before that. */
const LINES = 40;
type Way = 'undo' | 'redo';
/** The undo of one live text. Use this and never Y.UndoManager itself. */
export function undoOf(
	frag: Y.XmlFragment,
	options: ConstructorParameters<typeof Y.UndoManager>[1]
): Y.UndoManager {
	mend();
	const um = new Y.UndoManager(frag, options);
	managers.add(um);
	const lines = new Lines(frag);
	/** How often others had changed anything when a step was made. */
	const counts = new WeakMap<Step, number>();
	/** How far each client had come when a step was made, or last added to. */
	const states = new WeakMap<Step, Map<number, number>>();
	/** The lines a step took letters from, as they were. */
	const stood = new WeakMap<Step, Stood[]>();
	let last: Step | null = null;
	/** And those of the step that is being taken back, or done again, as another. */
	let from: Stood[] = [];
	const made = ({ stackItem }: { stackItem: Step }) => {
		last = stackItem;
		const { store } = um.doc;
		const state = new Map<number, number>();
		for (const client of store.clients.keys()) state.set(client, Y.getState(store, client));
		states.set(stackItem, state);
	};
	um.on('stack-item-added', (e) => {
		counts.set(e.stackItem, lines.count);
		made(e);
	});
	um.on('stack-item-updated', made);
	const heard = (tr: Y.Transaction) => {
		if (last) {
			// Yjs has just made a step of this, or added it to one.
			const lines = [...stoodBefore(tr), ...(stood.get(last) ?? []), ...from];
			if (lines.length) stood.set(last, lines.slice(0, LINES));
			last = null;
		}
		if (tr.origin === um || !tr.changedParentTypes.has(frag as never)) return;
		noteMoves(frag, tr, um.trackedOrigins.has(tr.origin));
		if (um.trackedOrigins.has(tr.origin) && um.captureTransaction(tr)) return;
		// What is mended (fitting.ts) counts too: the steps under it do not know of it.
		lines.heard(tr);
	};
	/** With nothing of anyone else's in its lines since, a step goes back just as it was made. */
	const sinceThen = (tr: Y.Transaction, step: Step, way: Way) =>
		lines.since(tr, step, counts.get(step), way);
	um.doc.on('afterTransaction', heard);
	const destroy = um.destroy.bind(um);
	um.destroy = () => {
		um.doc.off('afterTransaction', heard);
		destroy();
	};
	const transaction = () => (um.doc as unknown as { _transaction: Y.Transaction })._transaction;
	/** Where what a step brings back goes, once it is known where its letters are; null when it may not. */
	const weigh = (tr: Y.Transaction, step: Step, way: Way): Places | null => {
		cutAlike(um.doc, tr);
		lose(um.doc);
		const was = step.insertions;
		step.insertions = whereNow(um.doc, was);
		const since = sinceThen(tr, step, way);
		if (since === 'nothing') return (places = new Map());
		if (since === 'changed' && wouldTear(tr, was, step)) return null;
		lines.stays(tr, step, since === 'around', way);
		const fits = look(
			frag,
			tr,
			step,
			since === 'around',
			[...um.undoStack, ...um.redoStack],
			lost,
			states.get(step),
			stood.get(step) ?? []
		);
		places = fits ?? new Map();
		// Yjs lists what it takes away before it brings anything back. Cut only then, by a word
		// that goes back into the middle of it, the second half would stay.
		for (const { letter, side } of places.values()) {
			const clock = letter.clock + (side === 'after' ? 1 : 0);
			if (clock < Y.getState(um.doc.store, letter.client))
				Y.getItemCleanStart(tr, Y.createID(letter.client, clock));
		}
		return fits && !wouldLose(um.doc, step) ? fits : null;
	};
	for (const way of ['undo', 'redo'] as const) {
		const go = um[way].bind(um);
		um[way] = () => {
			// Yjs takes the last step, and the one before when that comes to nothing, and so
			// on. Each is told where its letters are as it is taken: then Yjs cuts the pieces
			// to fit before it deletes any.
			const stack = um[`${way}Stack`];
			stack.pop = () => {
				takeBack();
				const step = Array.prototype.pop.call(stack) as Step | undefined;
				from = (step && stood.get(step)) ?? [];
				if (!step) return step;
				const tr = transaction();
				if (weigh(tr, step, way)) lend(um.doc, step);
				else {
					lines.stays(tr, step, false, way);
					// One that does nothing, in its place.
					step.insertions = step.deletions = Y.createDeleteSet();
					places = new Map();
				}
				returning = [];
				next = 0;
				Y.iterateDeletedStructs(tr, step.deletions, (item) => {
					if (item instanceof Y.Item && !item.redone) returning.push(item);
				});
				return step;
			};
			try {
				return go();
			} catch (err) {
				// Another fault of Yjs's: what a step brought back was deleted by someone
				// else since and is no longer kept, and it stumbles on that. The step is
				// off the list, and there is nothing of it to take back.
				console.warn(`Preston: nothing to ${way}:`, err);
				um.currStackItem = null;
				return null;
			} finally {
				noteBrought(frag, returning);
				came = returning;
				takeBack();
				from = [];
				// The array's own again.
				delete (stack as { pop?: unknown }).pop;
			}
		};
	}
	return um;
}

/** The undo of the editor that is writing, where two have the same text. */
let active: Y.UndoManager | undefined;

/**
 * Has one editor write in the live text. Another editor of the same text, side by side with
 * it, has an undo of its own, which leaves this be as it does what somebody else writes.
 */
export function writingBy<T>(undo: Y.UndoManager | undefined, write: () => T): T {
	const before = active;
	active = undo;
	try {
		return write();
	} finally {
		active = before;
	}
}

/**
 * The undo of a note's or a note's editor, for Tiptap's Collaboration to use in
 * place of the one it makes, with the same settings:
 * `yUndoOptions: { undoManager: noteUndo(fragment) }`.
 */
export function noteUndo(frag: Y.XmlFragment): Y.UndoManager {
	const undo: Y.UndoManager = undoOf(frag, {
		trackedOrigins: new Set([ySyncPluginKey]),
		deleteFilter: isEmptied,
		captureTransaction: (tr) =>
			tr.meta.get('addToHistory') !== false && (!active || active === undo)
	});
	for (const way of ['undo', 'redo'] as const) {
		const go = undo[way].bind(undo);
		// What went where is noted with it, in the one change, once anything is noted at all.
		undo[way] = () => {
			if (!movesOf(frag).size) return go();
			const flag = way === 'undo' ? 'undoing' : 'redoing';
			let step: Step | null = null;
			try {
				undo.doc.transact((tr) => {
					came = [];
					step = go();
					undo[flag] = true;
					undo.currStackItem = step;
					noteUndone(
						frag,
						tr,
						came.flatMap(({ id, length, redone }) =>
							redone ? [{ client: id.client, clock: id.clock, length, redone }] : []
						)
					);
				}, undo);
			} finally {
				undo[flag] = false;
				undo.currStackItem = null;
				came = [];
			}
			return step;
		};
	}
	return undo;
}
