// Undo for a live document: Yjs's own, with its faults put right. Every
// undo in the app is made here: the book's sections, and the pages' and notes'
// editor through pageUndo.
//
// Bringing back a word that was deleted, Yjs looks for what stood on each side
// of it, following whatever has been brought back since. When the word before
// it was itself deleted and brought back, that can be found on the wrong side:
// the item then says it goes after something that is after, or is, the very
// thing it goes before (yjs 13.6.33, redoItem). The writer's own page has it in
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
import { defaultDeleteFilter, defaultProtectedNodes, ySyncPluginKey } from '@tiptap/y-tiptap';
import * as Y from 'yjs';

type Integrate = (this: Y.Item, tr: Y.Transaction, offset: number) => void;

/** Whether one item comes somewhere after another. */
function isAfter(item: Y.Item, other: Y.Item): boolean {
	for (let at = other.right; at; at = at.right) if (at === item) return true;
	return false;
}

const copyOf = (doc: Y.Doc, item: Y.Item): Y.Item | null =>
	item.redone && (Y.getItem(doc.store, item.redone) as Y.Item);

/** Whether an item was brought back in the text it was in: its copy has its place now. */
const hasMoved = (doc: Y.Doc, item: Y.Item) => copyOf(doc, item)?.parent === item.parent;

/** The last copy of an item in one text, or the item itself if it is there. */
function lastIn(doc: Y.Doc, parent: Y.Item['parent'], item: Y.Item): Y.Item | null {
	let found: Y.Item | null = null;
	for (let at: Y.Item | null = item; at; at = copyOf(doc, at)) if (at.parent === parent) found = at;
	return found;
}

/** What the step being taken brings back, in the order Yjs does. */
let returning: Y.Item[] = [];
let next = 0;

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
			// In the text it was in, its place is beside what it is a copy of.
			if (original && original.parent !== this.parent) {
				left = right = null;
				for (let at = original.left; at && !left; at = at.left)
					if (!hasMoved(doc, at)) left = lastIn(doc, this.parent, at);
				for (let at = original.right; at && !right; at = at.right)
					if (!hasMoved(doc, at)) right = lastIn(doc, this.parent, at);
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

type Step = Y.UndoManager['undoStack'][number];
type Ranges = Map<number, { clock: number; len: number }[]>;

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
	const latest = (item: Y.Item): Y.Item => {
		while (item.redone) item = Y.getItem(doc.store, item.redone) as Y.Item;
		return item;
	};
	const homeless = (item: Y.Item): boolean => {
		if (!item.deleted || Y.isDeleted(step.insertions, item.id)) return false;
		// Brought back once already, it is not again, though that is deleted or about to be.
		if (item.redone) {
			const now = latest(item);
			return now.deleted || Y.isDeleted(step.insertions, now.id);
		}
		for (let up = holderOf(item); up; up = holderOf(up)) {
			up = latest(up);
			const comesBack = Y.isDeleted(step.deletions, up.id) && !Y.isDeleted(step.insertions, up.id);
			if (up.deleted && !comesBack) return true;
		}
		return false;
	};
	return some(step.deletions, homeless, true) && some(step.insertions, (item) => !item.deleted);
}
const holderOf = (item: Y.Item): Y.Item | null =>
	(item.parent as Y.AbstractType<unknown> | null)?._item ?? null;

/** The undo of one live text. Use this and never Y.UndoManager itself. */
export function undoOf(
	frag: Y.XmlFragment,
	options: ConstructorParameters<typeof Y.UndoManager>[1]
): Y.UndoManager {
	mend();
	const um = new Y.UndoManager(frag, options);
	managers.add(um);
	for (const way of ['undo', 'redo'] as const) {
		const go = um[way].bind(um);
		um[way] = () => {
			// Yjs takes the last step, and the one before when that comes to nothing, and so
			// on. Each is told where its letters are as it is taken: then Yjs cuts the pieces
			// to fit before it deletes any.
			const stack = um[`${way}Stack`];
			stack.pop = () => {
				const step = Array.prototype.pop.call(stack) as Step | undefined;
				if (!step) return step;
				const tr = (um.doc as unknown as { _transaction: Y.Transaction })._transaction;
				cutAlike(um.doc, tr);
				step.insertions = whereNow(um.doc, step.insertions);
				// One that does nothing, in its place.
				if (wouldLose(um.doc, step)) step.insertions = step.deletions = Y.createDeleteSet();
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
				returning = [];
				// The array's own again.
				delete (stack as { pop?: unknown }).pop;
			}
		};
	}
	return um;
}

/**
 * The undo of a page's or a note's editor, for Tiptap's Collaboration to use in
 * place of the one it makes, with the same settings:
 * `yUndoOptions: { undoManager: pageUndo(fragment) }`.
 */
export const pageUndo = (frag: Y.XmlFragment): Y.UndoManager =>
	undoOf(frag, {
		trackedOrigins: new Set([ySyncPluginKey]),
		deleteFilter: (item) => defaultDeleteFilter(item, defaultProtectedNodes),
		captureTransaction: (tr) => tr.meta.get('addToHistory') !== false
	});
