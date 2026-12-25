// Between the editor and a live document, in place of what y-tiptap does there. It writes a
// line letter by letter over the old one, makes one text of two that stand side by side by
// copying the second, takes a text that two people's edits left empty for one that is not
// there, and deletes a block it can't show: with somebody else in that line, words are there
// twice or not at all. So here a line's texts are read as the one line they are, and written
// where they are (ytext.ts, write.ts). Everything else about it stays y-tiptap's: when it
// writes and draws, whose cursors are where, and undo.
import type { Node as PNode } from '@tiptap/pm/model';
import {
	AllSelection,
	NodeSelection,
	Selection,
	TextSelection,
	type Transaction
} from '@tiptap/pm/state';
import { Mapping } from '@tiptap/pm/transform';
import type { EditorView } from '@tiptap/pm/view';
import {
	getRelativeSelection,
	relativePositionToAbsolutePosition,
	ySyncPluginKey,
	type ProsemirrorBinding,
	type RelativeSelection
} from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import { Moves, type Went } from './moves';
import { knownOf, writeText, type Change } from './write';
import { blocksOf, editText, readBlock, type Drawn } from './ytext';

/** What of y-tiptap's binding is put in place of. */
type Binding = Omit<
	ProsemirrorBinding,
	'_observeFunction' | '_prosemirrorChanged' | '_forceRerender' | '_typeChanged'
> & {
	_observeFunction: (events: unknown, tr: Y.Transaction) => void;
	_typeChanged: (events: Y.YEvent<Y.XmlElement>[], tr: Y.Transaction) => void;
	_prosemirrorChanged: (doc: PNode) => void;
	_forceRerender: () => void;
};

export interface Ties {
	/** Hears of each change in the editor. */
	heard: (tr: Transaction) => void;
	/** Gives the cursor a line of its own again, before it is typed in, if somebody took that away. */
	settle: (text?: string) => boolean;
}
/** Takes over from a binding before it has a view. */
export function takeOver(of: ProsemirrorBinding, view: EditorView): Ties {
	const binding = of as unknown as Binding;
	const { type: frag, doc, mapping } = binding;
	const { schema } = view.state;
	/** The blocks the editor shows, and what it shows of each. */
	let drawn: Drawn[] = [];
	/** Where was typed since the document was last written. */
	let change: Change | null = null;
	let went: Went | undefined;

	/**
	 * Where the line was that the cursor stood in, when somebody took it away whole. The cursor
	 * is at the end of what is beside it since, and what is typed next is no part of that.
	 */
	let lost: { at: number; selection: Selection } | null = null;
	/** Whether the line a cursor is in has gone, and nothing says where to. */
	const isGone = (was: RelativeSelection | null): boolean => {
		const id = was?.type === 'text' ? (was.anchor?.item ?? was.anchor?.type) : null;
		if (!id || id.clock >= Y.getState(doc.store, id.client)) return false;
		let item: Y.Item | null = Y.getItem(doc.store, id);
		if (!(item instanceof Y.Item)) return true;
		const moves = Moves.of(frag);
		if (moves.home(id)) return false;
		for (; item; item = (item.parent as Y.AbstractType<unknown>)._item) {
			if (!(item.content instanceof Y.ContentType)) continue;
			if (moves.lineHome(item.id)) return false;
			if (item.content.type instanceof Y.XmlElement) return item.deleted;
		}
		return false;
	};

	/** Tells where each block is, for cursors. */
	const map = (el: Y.XmlElement, node: PNode) => {
		if (mapping.get(el) === node) return;
		mapping.set(el, node);
		let i = 0;
		for (const child of el.toArray()) {
			if (!(child instanceof Y.XmlElement)) continue;
			while (i < node.childCount && node.child(i).type.name !== child.nodeName) i++;
			if (i < node.childCount) map(child, node.child(i++));
		}
	};
	const show = (now: Drawn[]) => {
		const before = new Set(drawn);
		drawn = now;
		for (const d of now) if (!before.has(d) && d.nodes.length) map(d.el, d.nodes[0]);
	};
	const forget = (tr: Y.Transaction) =>
		Y.iterateDeletedStructs(tr, tr.deleteSet, (item) => {
			if (item instanceof Y.Item && item.content instanceof Y.ContentType)
				mapping.delete(item.content.type as Y.XmlElement);
		});

	binding._prosemirrorChanged = (now) => {
		const { snapshot, prevSnapshot } = ySyncPluginKey.getState(view.state)!;
		if (snapshot != null || prevSnapshot != null) return;
		doc.transact((tr) => {
			writeText(frag, now, knownOf(drawn, new Set()), change, went);
			change = null;
			went = undefined;
			forget(tr);
			const had = new Map(drawn.map((d) => [d.el, d]));
			let at = 0;
			show(
				blocksOf(frag).map((el) => {
					const old = had.get(el);
					const n = old?.nodes.length ?? 1;
					const isSame = !!old && old.nodes.every((x, i) => now.maybeChild(at + i) === x);
					if (isSame) {
						at += n;
						return old;
					}
					// What was written is what the editor shows, but for a block it can't hold.
					const node = now.maybeChild(at);
					const nodes = n === 1 && node ? [node] : readBlock(el, schema);
					at += nodes.length;
					return { el, nodes };
				})
			);
			binding.syncedDoc = now;
			binding.beforeTransactionSelection = getRelativeSelection(of, view.state);
		}, ySyncPluginKey);
	};

	const draw = (dirty: (el: Y.XmlElement) => boolean) => {
		const tr = binding._tr;
		// The editor may have changed what was drawn in it: it fills a table's short row, and says
		// so only with the next key. The places are those of what it has now.
		let at = 0;
		const has = drawn.map((d) => ({
			el: d.el,
			nodes: d.nodes.map((n) => tr.doc.maybeChild(at++) ?? n)
		}));
		const next = editText(tr, 0, tr.doc, has, frag, dirty, schema);
		// Of what it did itself, the document knows nothing yet.
		const was = new Map(has.map((d, i) => [d, drawn[i]]));
		show(next.drawn.map((d) => was.get(d) ?? d));
		change = null;
		went = undefined;
		return tr;
	};

	binding._forceRerender = () => {
		mapping.clear();
		drawn = [];
		binding.mux(() => {
			const tr = draw(() => true);
			view.dispatch(tr.setMeta(ySyncPluginKey, { isChangeOrigin: true, binding: of }));
		});
	};

	binding._typeChanged = (events, transaction) => {
		if (!binding.prosemirrorView) return;
		const { snapshot, prevSnapshot } = ySyncPluginKey.getState(view.state)!;
		if (!events.length || snapshot != null || prevSnapshot != null)
			return binding.renderSnapshot(snapshot, prevSnapshot);
		const { selection } = view.state;
		const { origin } = transaction;
		const isUndoRedoOperation = origin instanceof Y.UndoManager;
		const then = isUndoRedoOperation
			? (origin.currStackItem?.meta.get(of) as RelativeSelection | undefined)
			: undefined;
		binding.mux(() => {
			forget(transaction);
			const dirty = new Set<unknown>();
			for (const type of [
				...transaction.changed.keys(),
				...transaction.changedParentTypes.keys()
			]) {
				dirty.add(type);
				mapping.delete(type as unknown as Y.XmlElement);
			}
			const tr = draw((el) => dirty.has(el));
			let at: number | null = null;
			if (lost?.selection.eq(selection)) at = tr.mapping.map(lost.at);
			else if (selection.empty && !then && !isUndoRedoOperation && selection.$from.depth)
				if (isGone(binding.beforeTransactionSelection))
					at = tr.mapping.map(selection.$from.after(1));
			try {
				select(tr, then ?? binding.beforeTransactionSelection);
			} catch (err) {
				// It reads the notes on where letters went, and one of those may be damaged.
				console.warn('Preston: the cursor could not be put where it was:', err);
			}
			tr.setMeta(ySyncPluginKey, { isChangeOrigin: true, isUndoRedoOperation });
			if (binding.beforeTransactionSelection !== null && binding._isLocalCursorInView())
				tr.scrollIntoView();
			view.dispatch(tr);
			lost = at === null ? null : { at, selection: view.state.selection };
		});
	};
	binding._observeFunction = (events, tr) =>
		binding._typeChanged(events as Y.YEvent<Y.XmlElement>[], tr);

	/** Puts the cursor where it was, by the letter it was beside. */
	function select(tr: Transaction, was: RelativeSelection | null) {
		if (!was?.anchor || !was.head) return;
		if (was.type === 'all') return void tr.setSelection(new AllSelection(tr.doc));
		const [anchor, head] = [was.anchor, was.head].map((at) => {
			const pos = relativePositionToAbsolutePosition(doc, frag, at, mapping);
			return pos === null ? null : Math.max(0, Math.min(pos, tr.doc.content.size));
		});
		if (was.type === 'node') {
			if (anchor === null) return;
			const $at = tr.doc.resolve(anchor);
			const is = $at.nodeAfter && NodeSelection.isSelectable($at.nodeAfter);
			return void tr.setSelection(is ? NodeSelection.create(tr.doc, anchor) : Selection.near($at));
		}
		if (was.type === 'nodeRange') {
			if (anchor === null || head === null) return;
			try {
				const json = { type: 'nodeRange', anchor, head, depth: was.depth };
				const range = Selection.fromJSON(tr.doc, json);
				if (range.ranges.length) return void tr.setSelection(range);
			} catch {
				// No blocks to pick there any more: as a cursor, below.
			}
			return void tr.setSelection(Selection.near(tr.doc.resolve(anchor)));
		}
		const [from, to] = [anchor ?? head, head ?? anchor];
		if (from === null || to === null) return;
		tr.setSelection(TextSelection.between(tr.doc.resolve(from), tr.doc.resolve(to)));
	}

	const settle = (text = '') => {
		const { state } = view;
		const at = lost;
		lost = null;
		if (!at || !state.selection.eq(at.selection) || at.at > state.doc.content.size) return false;
		const line = schema.nodes.paragraph.create(null, text ? schema.text(text) : null);
		if (state.doc.resolve(at.at).depth) return false;
		const tr = state.tr.insert(at.at, line);
		tr.setSelection(TextSelection.create(tr.doc, at.at + 1 + text.length));
		view.dispatch(tr.scrollIntoView());
		return true;
	};
	const heard = (tr: Transaction) => {
		went ??= { before: tr.before, mapping: new Mapping() };
		went.mapping.appendMapping(tr.mapping);
		for (const map of tr.mapping.maps) {
			if (change) change = { from: map.map(change.from, -1), to: map.map(change.to, 1) };
			map.forEach((_a, _b, from, to) => {
				change = change
					? { from: Math.min(change.from, from), to: Math.max(change.to, to) }
					: { from, to };
			});
		}
	};
	return { heard, settle };
}
