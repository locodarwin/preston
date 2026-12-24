// A place in an editor's text, kept while a picture for it is on its way and people go
// on writing, whoever they are. ProseMirror can say where a place is after a change made
// here, unless that wrote whole lines anew. It can not for a change that comes from
// somebody else, or from undo: the live document hands the editor its lines anew then,
// and a place in one would become the line's start. So a place is kept in the live
// document too, by the letter before it, and read back from there after such a change.
import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Selection, type Transaction } from '@tiptap/pm/state';
import {
	absolutePositionToRelativePosition,
	relativePositionToAbsolutePosition,
	ySyncPluginKey
} from '@tiptap/y-tiptap';
import { getItem } from 'yjs';
import type * as Y from 'yjs';

/** What is right before a place in its line: a letter, or which picture. */
function before(doc: PMNode, at: number): string {
	const { nodeBefore } = doc.resolve(at);
	if (!nodeBefore?.isInline) return '';
	return nodeBefore.text?.at(-1) ?? `${nodeBefore.type.name} ${nodeBefore.attrs.src ?? ''}`;
}

/** What a note says, in order: the starts of its lines, its letters and its pictures. */
function said(doc: PMNode): { what: string[]; ends: number[] } {
	const what: string[] = [];
	const ends: number[] = [];
	doc.descendants((node, pos) => {
		if (node.isText)
			for (let i = 0; i < node.nodeSize; i++) {
				what.push(node.text![i]);
				ends.push(pos + i + 1);
			}
		else if (node.isTextblock || node.isInline) {
			what.push(node.isInline ? node.type.name : '\n');
			ends.push(pos + (node.isTextblock ? 1 : node.nodeSize));
		}
	});
	return { what, ends };
}
/**
 * Where a place is after lines were handed over anew, by what is the same before and
 * after. For when the letter before it is gone, or was written again and nobody noted
 * where: a line in a list says what it said outside of it. Not sure when the change is
 * on both sides of the place, or can not be told from what is the same.
 */
function across(tr: Transaction, at: number): { at: number; sure: boolean } {
	const [was, now] = [said(tr.before), said(tr.doc)];
	const [n, m] = [was.what.length, now.what.length];
	let i = 0;
	while (i < n && was.ends[i] <= at) i++;
	let same = 0;
	while (same < i && same < m && was.what[same] === now.what[same]) same++;
	let left = 0;
	while (left < n - i && left < m && was.what[n - 1 - left] === now.what[m - 1 - left]) left++;
	// All before it is the same, or all after it is, or it is in what went.
	const to = same === i ? i : left === n - i ? m - left : same;
	// Of words said twice and now once, there is no telling which are gone, unless they were
	// all on one side: of "small shell" and now "shell" at its end, "small " went and not "mall s".
	const sure =
		same + left < m
			? same === i || left === n - i
			: same + left === m || (same === i) !== (left === n - i);
	return { at: to ? now.ends[to - 1] : 0, sure };
}

type Binding = NonNullable<ReturnType<typeof ySyncPluginKey.getState>>['binding'];
/** A place in the live document, and what is right before it. */
type Live = { place: Y.RelativePosition; letter: string } | null;

/** A position that stays after the letter it was after, and before what is typed at it. */
class Spot {
	/** By the letter before it. */
	#live: Live = null;
	/** At the start of a line, by the letter after it. */
	#next: Live = null;
	constructor(
		readonly editor: Editor,
		public at: number
	) {
		this.#remember();
	}
	move(at: number) {
		this.at = at;
		this.#remember();
	}
	follow(trs: readonly Transaction[]) {
		const heard = trs.some((tr) => tr.getMeta(ySyncPluginKey));
		const held = heard ? this.#held() : null;
		this.at = held !== null && !this.#isGone() ? held : this.#carried(trs, heard, held);
		// In an empty line, and not before it; and in the cell beside it when its own is
		// gone, as a row holds nothing else.
		const $at = this.editor.state.doc.resolve(this.at);
		const { paragraph } = this.editor.schema.nodes;
		if (!$at.parent.isTextblock) {
			const i = $at.index();
			if ($at.nodeAfter?.isTextblock) this.at++;
			else if (!$at.parent.canReplaceWith(i, i, paragraph))
				this.at = Selection.near($at, $at.nodeBefore ? -1 : 1).from;
		}
		this.#remember();
	}
	/** Where the live document has the letter it is at. */
	#held(): number | null {
		const next = this.#read(this.#next);
		return this.#read(this.#live) ?? (next === null ? null : next - 1);
	}
	/** Whether the letter it was after has been deleted: another like it may be there. */
	#isGone(): boolean {
		const id = this.#live?.place.item;
		const doc = this.#binding?.doc;
		return !!id && !!doc && getItem(doc.store, id).deleted;
	}
	/** Where the changes take it, one after another. `held` is where the live document has it. */
	#carried(trs: readonly Transaction[], heard: boolean, held: number | null): number {
		let at = this.at;
		let sure = true;
		for (const tr of trs) {
			const theirs = !!tr.getMeta(ySyncPluginKey);
			const { pos, deleted } = tr.mapping.mapResult(at, -1);
			// Lines joined, or a list made another kind of list, are written anew here too.
			// Only then is the whole note looked through: it can be long.
			const to = theirs || deleted ? across(tr, at) : null;
			if (theirs) sure &&= to!.sure;
			at = to && (theirs || to.sure) ? to.at : pos;
		}
		// The letter is gone: then where the live document says it was, if need be.
		return (heard && !sure ? (held ?? this.#read(this.#live, true)) : null) ?? at;
	}
	/** The live document, when there is one: a comment has none, nor a template. */
	get #binding(): Binding | null {
		return ySyncPluginKey.getState(this.editor.state)?.binding ?? null;
	}
	#remember() {
		this.#live = this.#next = null;
		const binding = this.#binding;
		if (!binding) return;
		const { parent, parentOffset } = this.editor.state.doc.resolve(this.at);
		if (!parent.isTextblock) return;
		if (parentOffset) this.#live = this.#find(binding, this.at);
		else if (parent.content.size) this.#next = this.#find(binding, this.at + 1);
	}
	#find({ type, mapping }: Binding, at: number): Live {
		try {
			const live = {
				place: absolutePositionToRelativePosition(at, type, mapping),
				letter: before(this.editor.state.doc, at)
			};
			// One that reads back as another place is of no use.
			return this.#read(live) === at ? live : null;
		} catch {
			// The note as shown and as written are not in step, as when it is empty.
			return null;
		}
	}
	/** Null when what was right before it is not there, as when it is deleted. */
	#read(live: Live, gone = false): number | null {
		const binding = this.#binding;
		if (!binding || !live) return null;
		const { doc, type, mapping } = binding;
		const at = relativePositionToAbsolutePosition(doc, type, live.place, mapping);
		const note = this.editor.state.doc;
		if (at === null || at > note.content.size) return null;
		return gone || before(note, at) === live.letter ? at : null;
	}
}

/** The places kept in each editor, the first asked for first. */
const kept = new WeakMap<Editor, Place[]>();

/** Where something is to go, and the selection as it was then. Stop it when it is done with. */
export class Place {
	#spot: Spot;
	#anchor: Spot;
	#head: Spot;
	#follow: (e: { transaction: Transaction; appendedTransactions?: Transaction[] }) => void;
	constructor(
		readonly editor: Editor,
		at = editor.state.selection.from,
		/** Whether what goes in takes the place of the selection, when that is untouched. */
		readonly replaces = false
	) {
		const { anchor, head } = editor.state.selection;
		this.#spot = new Spot(editor, at);
		this.#anchor = new Spot(editor, anchor);
		this.#head = new Spot(editor, head);
		this.#follow = ({ transaction, appendedTransactions = [] }) => {
			const trs = [transaction, ...appendedTransactions].filter((tr) => tr.docChanged);
			if (trs.length) for (const x of [this.#spot, this.#anchor, this.#head]) x.follow(trs);
		};
		editor.on('transaction', this.#follow);
		kept.set(editor, [...(kept.get(editor) ?? []), this]);
	}
	get at(): number {
		return Math.max(0, Math.min(this.#spot.at, this.editor.state.doc.content.size));
	}
	/** Whether the selection is where it was: nothing typed there or clicked since. */
	get untouched(): boolean {
		const { anchor, head } = this.editor.state.selection;
		return anchor === this.#anchor.at && head === this.#head.at;
	}
	/**
	 * Those asked for later at this very place, which go after what goes in here: call
	 * what this returns with where that is, once it is in.
	 */
	next(): (at: number) => void {
		const all = kept.get(this.editor) ?? [];
		const later = all.slice(all.indexOf(this) + 1).filter((x) => x.at === this.at);
		const waiting = later.map((x) => ({ x, untouched: x.untouched }));
		return (at) => {
			for (const { x, untouched } of waiting) {
				x.#spot.move(at);
				if (!untouched) continue;
				x.#anchor.move(at);
				x.#head.move(at);
			}
		};
	}
	stop() {
		this.editor.off('transaction', this.#follow);
		kept.set(
			this.editor,
			(kept.get(this.editor) ?? []).filter((x) => x !== this)
		);
	}
}
