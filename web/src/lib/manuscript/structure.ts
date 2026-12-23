// Changes to which sections the book has: splitting one, merging two, moving,
// renaming, making and trashing them. Each is one step of undo, among the
// typing (manuscript.ts keeps the list).
//
// Going back over a change may find that someone else has written in the
// sections meanwhile. Nothing they wrote is dropped: taking back a split puts
// the second part, as it is now, back at the end of the first, and taking back
// a merge takes the second part out again as it is now.
import { Fragment, type Node as PNode } from '@tiptap/pm/model';
import { Selection } from '@tiptap/pm/state';
import * as Y from 'yjs';
import { mayHold, MAX_DEPTH } from '../book/tree';
import { announce } from '../announce.svelte';
import { bySortKey } from '../sync/sortkey';
import type { Bound, Manuscript } from './manuscript';
import type { Placed } from './outline';
import { REDRAWN, WRITTEN } from './origins';
import { isBlank } from './schema';
import type { NewSection, SectionPlace } from './source';
import { blocksOf, fromRelative, readSection, toRelative } from './ytext';

/** A section's place by who is beside it, which holds when their keys change. */
interface Spot {
	/** Its own key there. A section beside it that is in the trash comes back by the keys. */
	key: string;
	parentId: string | null;
	prev: string | null;
	next: string | null;
}

/** Blocks a cursor can cut in two; any other (a table) goes whole to the second part. */
const CUTS = new Set([
	'paragraph',
	'heading',
	'blockquote',
	'bulletList',
	'orderedList',
	'taskList',
	'codeBlock'
]);

const blankLine = (n: PNode) => n.type.name === 'paragraph' && !n.content.size;

/** Two runs of blocks as one, joined this many levels deep where they meet. */
export function join(a: Fragment, b: Fragment, depth: number): Fragment {
	const last = a.lastChild;
	const first = b.firstChild;
	if (!depth || !last || !first || last.type !== first.type) return a.append(b);
	if (last.isText) return a.append(b);
	// A line that only filled the cut (filled, below) goes again.
	const end = last.lastChild?.type;
	const line = first.firstChild;
	const isFiller =
		line && blankLine(line) && end !== line.type && first.maybeChild(1)?.type === end;
	const inside = isFiller ? first.content.cut(line.nodeSize) : first.content;
	const one = last.copy(join(last.content, inside, depth - 1));
	return a
		.cut(0, a.size - last.nodeSize)
		.append(Fragment.from(one))
		.append(b.cut(first.nodeSize));
}

/**
 * Blocks cut off the end of others, with a first line where one is needed: a
 * list's item cut in a quotation inside it would start with no line of its own.
 */
function filled(blocks: Fragment): Fragment {
	const first = blocks.firstChild;
	if (!first || first.inlineContent || first.isLeaf) return blocks;
	const { type, attrs, marks } = first;
	const whole = type.createAndFill(attrs, filled(first.content), marks);
	return whole ? blocks.replaceChild(0, whole) : blocks;
}

/** Where a section's text is cut at a place in it, and how deep the cut goes into its blocks. */
export function cut(
	section: PNode,
	offset: number
): { head: Fragment; tail: Fragment; depth: number } {
	const { content } = section;
	const $at = section.resolve(offset);
	const i = $at.index(0);
	const block = $at.depth ? section.child(i) : null;
	const blank = Fragment.from(section.type.schema.nodes.paragraph.create());
	const or = (f: Fragment) => (f.childCount ? f : blank);
	const whole = (at: number) => ({
		head: or(content.cut(0, at)),
		tail: or(content.cut(at)),
		depth: 0
	});
	if (!block) return whole(offset);
	if (!CUTS.has(block.type.name)) return whole($at.before(1));
	if (block.isTextblock && !$at.parentOffset) return whole($at.before(1));
	if (block.isTextblock && $at.parentOffset === block.content.size) return whole($at.after(1));
	return { head: content.cut(0, offset), tail: filled(content.cut(offset)), depth: $at.depth };
}

/** A scene break in the text, or a line of asterisks that has not become one. */
const isBreak = (n: PNode) =>
	n.type.name === 'horizontalRule' ||
	(n.type.name === 'paragraph' &&
		/^\s*(?:\*\s*){3,}$/.test(n.textBetween(0, n.content.size, undefined, '\ufffc')));
/** Blocks without the marks on what is not text, a picture made bold: no document keeps those. */
function kept(blocks: Fragment): Fragment {
	const out: PNode[] = [];
	let changed = false;
	blocks.forEach((n) => {
		const now = n.isText
			? n
			: n.isInline && n.marks.length
				? n.mark([])
				: n.inlineContent || n.isBlock
					? n.copy(kept(n.content))
					: n;
		changed ||= now !== n && !now.eq(n);
		out.push(now);
	});
	return changed ? Fragment.fromArray(out) : blocks;
}
/** Whether two texts are the same, as their documents would have them. */
const same = (a: Fragment, b: Fragment) => a.eq(b) || kept(a).eq(kept(b));

/**
 * Two parts of a scene without a scene break where they part, or the empty
 * lines beside it: the page marks the place between two scenes itself, and
 * would show two. `between` is what was there.
 */
export function withoutBreak(head: Fragment, tail: Fragment) {
	const blocks = (f: Fragment) => Array.from({ length: f.childCount }, (_, i) => f.child(i));
	/** How many of these, from the first, are a break or lines beside it. */
	const reach = (list: PNode[]): number => {
		let found = 0;
		for (let i = 0; i < list.length && (blankLine(list[i]) || isBreak(list[i])); i++)
			if (isBreak(list[i])) found = i + 1;
		return found;
	};
	const above = blocks(head);
	const below = blocks(tail);
	const up = above.length - reach([...above].reverse());
	const down = reach(below);
	return {
		head: Fragment.fromArray(above.slice(0, up)),
		between: Fragment.fromArray([...above.slice(up), ...below.slice(0, down)]),
		tail: Fragment.fromArray(below.slice(down))
	};
}

export class Structure {
	/** The outline is being changed here, and the page follows when it is done. */
	busy = false;

	constructor(readonly book: Manuscript) {}

	#change(run: () => void, isUndo = false) {
		if (this.busy) return run();
		this.busy = true;
		try {
			this.book.batch(() => this.book.source.together(run), isUndo);
		} finally {
			this.busy = false;
		}
		this.book.layOut();
	}

	#placed(id: string): Placed | undefined {
		return this.book.placed().find((p) => p.row.id === id);
	}
	#siblings(parentId: string | null): Placed[] {
		return this.book.placed().filter((p) => p.parentId === parentId);
	}
	#spot(id: string): Spot | null {
		const p = this.#placed(id);
		if (!p) return null;
		const all = this.#siblings(p.parentId);
		const i = all.indexOf(p);
		return {
			key: p.row.sortKey,
			parentId: p.parentId,
			prev: all[i - 1]?.row.id ?? null,
			next: all[i + 1]?.row.id ?? null
		};
	}
	/** The place a spot is now, or null when what it was in is gone. */
	#placeAt(spot: Spot, moving: string): SectionPlace | null {
		const rows = this.book.source.sections();
		if (spot.parentId && !rows.some((r) => r.id === spot.parentId)) return null;
		const all = rows.filter((r) => r.parentId === spot.parentId && r.id !== moving);
		let i = all.findIndex((r) => r.id === spot.prev) + 1;
		if (!i) {
			const next = all.findIndex((r) => r.id === spot.next);
			i = next >= 0 ? next : spot.prev ? all.length : 0;
		}
		const before = all[i - 1];
		const after = all[i];
		const it = { id: moving, sortKey: spot.key };
		const fits = (!before || bySortKey(before, it) < 0) && (!after || bySortKey(it, after) < 0);
		return {
			parentId: spot.parentId,
			before: before?.sortKey ?? null,
			after: after?.sortKey ?? null,
			...(fits ? { key: spot.key } : {})
		};
	}

	/** A section's text as it is now: the page's, or its document's when it is not on the page. */
	#text(b: Bound): PNode {
		return (
			this.book.find(b.id)?.node ??
			this.book.state.schema.nodes.section.create(
				{ id: b.id },
				readSection(b.frag, this.book.state.schema)
			)
		);
	}
	#with(b: Bound, content: Fragment): PNode {
		return this.book.state.schema.nodes.section.create({ id: b.id }, content);
	}

	/** Shows a section's text on the page, then writes it, as one step of its own undo. */
	#type(b: Bound, content: Fragment) {
		const at = this.book.find(b.id);
		if (at) {
			const from = at.node.content.findDiffStart(content);
			if (from !== null) {
				const i = at.node.resolve(from).index(0);
				let start = at.pos + 1;
				for (let k = 0; k < i; k++) start += at.node.child(k).nodeSize;
				const rest: PNode[] = [];
				for (let k = i; k < content.childCount; k++) rest.push(content.child(k));
				this.book.quietly(
					this.book.state.tr.replaceWith(start, at.pos + 1 + at.node.content.size, rest)
				);
			}
		}
		return this.book.writeStep(b, this.#with(b, content));
	}

	#cursor(id: string, offset: number) {
		const at = this.book.find(id);
		if (!at) return;
		const { tr } = this.book.state;
		const pos = at.pos + 1 + Math.min(offset, at.node.content.size);
		this.book.view.dispatch(
			tr
				.setSelection(
					Selection.near(tr.doc.resolve(pos), offset >= at.node.content.size && offset ? -1 : 1)
				)
				.scrollIntoView()
		);
	}

	// Splitting

	/** Whether the section the cursor is in can be split there. */
	canSplit(): boolean {
		const { $head } = this.book.state.selection;
		if (this.book.readOnly || !$head.depth || this.book.locked($head.node(1).attrs.id))
			return false;
		const p = this.#placed($head.node(1).attrs.id);
		return !!p && (p.row.kind === 'scene' || p.row.kind === 'matter' || p.depth < MAX_DEPTH);
	}

	/**
	 * Splits the scene at the cursor: what is after it becomes a scene of its
	 * own, right after. A chapter's own text keeps its first part, and the rest
	 * becomes the chapter's first scene. Returns the new section, or null.
	 */
	split(): string | null {
		const { $head } = this.book.state.selection;
		if (!this.canSplit()) return null;
		return this.#split($head.node(1).attrs.id, $head.pos - $head.start(1));
	}

	#split(id: string, offset: number): string | null {
		const { book } = this;
		const placed = this.#placed(id);
		const at = book.find(id);
		const b = book.bind(id);
		if (!placed || !at || !b) return null;
		book.settle();
		const { row } = placed;
		const cutAt = (text: PNode, at: number) => {
			const parts = cut(text, at);
			// Front and back matter has a heading there, and keeps its breaks.
			const { between, head, tail } =
				row.kind === 'matter'
					? { ...parts, between: Fragment.empty }
					: withoutBreak(parts.head, parts.tail);
			const blank = Fragment.from(book.state.schema.nodes.paragraph.create());
			return {
				whole: text.content,
				head: head.childCount ? head : blank,
				tail: tail.childCount ? tail : blank,
				between,
				depth: parts.depth
			};
		};
		let is = cutAt(this.#text(b), offset);
		/** What the second part said when it was last taken back. */
		let left = is.tail;
		/** Nothing was taken back: the first part was not there to have the text. */
		let stayed = false;
		const mark = toRelative(at.node, b.frag, offset);
		const beside = row.kind === 'scene' || row.kind === 'matter';
		const all = this.#siblings(beside ? placed.parentId : id);
		const i = beside ? all.indexOf(placed) + 1 : 0;
		const place: SectionPlace = {
			parentId: beside ? placed.parentId : id,
			before: all[i - 1]?.row.sortKey ?? null,
			after: all[i]?.row.sortKey ?? null
		};
		let made = '';
		let stepped = false;
		this.#change(() => {
			made = book.source.create(
				row.kind === 'matter'
					? { kind: 'matter', role: 'other', included: row.included }
					: { kind: 'scene', included: beside ? row.included : true },
				place
			);
			const n = book.bind(made);
			// In its new place before it leaves the old one.
			if (n) book.write(n, this.#with(n, is.tail), WRITTEN);
			stepped = this.#type(b, is.head);
		});
		this.#cursor(made, 0);
		announce('Scene split.');

		const undo = () => {
			const n = book.bind(made);
			// With the first part in the trash there is nowhere to put the second's
			// text: it stays where it is, where it can be read.
			stayed = !this.#placed(id);
			if (!n || stayed) return;
			const first = this.#text(b).content;
			const second = this.#text(n).content;
			const { whole, head, tail, between, depth } = is;
			left = second;
			const alone = isBlank(this.#with(b, first));
			const empty = isBlank(this.#with(n, second));
			let want: Fragment;
			if (same(first, head) && same(second, tail)) want = whole;
			else if (between.childCount) {
				// The break goes back between them, with a line to write on after it.
				want = (alone ? Fragment.empty : first).append(between);
				if (!empty || isBreak(want.lastChild!)) want = want.append(second);
			} else if (empty) want = first;
			else want = alone ? second : join(first, second, depth);
			const seam = first.size - depth;
			this.#change(() => {
				if (stepped) book.step(b, 'undo');
				book.write(b, this.#with(b, want), REDRAWN);
				if (this.#placed(made)) book.source.trash(made);
			}, true);
			this.#cursor(id, same(head, first) ? offset : seam);
		};
		const redo = (): boolean => {
			const n = book.bind(made);
			const now = this.#text(b);
			if (stayed || !this.#placed(id) || !book.find(id)) return false;
			const to = (mark && fromRelative(now, b.frag, mark)) ?? now.content.size;
			const again = same(now.content, is.whole) && same(left, is.tail);
			if (!n || (!again && !same(this.#text(n).content, left))) {
				// Someone wrote in both parts, and in the second when it was gone. It
				// stays in the trash with what they wrote, and this makes another.
				this.#split(id, to);
				return false;
			}
			// Someone wrote here since: split what is there now. The second part is the
			// same section all the same, for what was typed in it later comes back there.
			if (!again) is = cutAt(now, to);
			this.#change(() => {
				if (!again) book.write(n, this.#with(n, is.tail), REDRAWN);
				book.source.restore(made);
				if (stepped) book.step(b, 'redo');
				if (!again) book.write(b, this.#with(b, is.head), REDRAWN);
			}, true);
			this.#cursor(made, 0);
			return true;
		};
		book.remember({ kind: 'sections', undo, redo });
		return made;
	}

	// Merging

	/**
	 * What a section would merge with: the one before it of its own kind, or
	 * the chapter's own text above a first scene. Null when there is none, or
	 * one holds sections and the other words.
	 */
	mergesInto(id: string): string | null {
		const p = this.#placed(id);
		if (!p) return null;
		const all = this.#siblings(p.parentId);
		const prev = all[all.indexOf(p) - 1];
		if (!prev) {
			const over = p.parentId ? this.#placed(p.parentId) : undefined;
			return over && !p.holds && p.row.kind === 'scene' && this.book.hasText(over.row.id)
				? over.row.id
				: null;
		}
		if (prev.row.kind !== p.row.kind) return null;
		if (!prev.holds && !p.holds) return prev.row.id;
		if (this.book.hasText(p.row.id)) return null;
		return prev.holds || !this.book.hasText(prev.row.id) ? prev.row.id : null;
	}

	/** Merges a section, or the one the cursor is in, with the one before it. */
	mergeBack(id = this.book.here): boolean {
		// What is before it may not have been read yet.
		if (!id || this.book.readOnly || !this.book.complete) return false;
		const into = this.mergesInto(id);
		if (!into || this.book.locked(into) || this.book.locked(id)) return false;
		this.book.settle();
		const p = this.#placed(id)!;
		if (p.holds) this.#mergeInside(into, id);
		else this.#mergeText(into, id);
		announce('Merged with the one before.');
		return true;
	}

	#mergeText(into: string, id: string) {
		const { book } = this;
		const a = book.bind(into);
		const b = book.bind(id);
		if (!a || !b) return;
		const read = () => {
			const first = this.#text(a);
			const second = this.#text(b);
			const wasBlank = isBlank(first);
			return {
				first: first.content,
				second: second.content,
				both: isBlank(second)
					? first.content
					: wasBlank
						? second.content
						: first.content.append(second.content),
				count: wasBlank ? 0 : first.childCount,
				seam: wasBlank ? 0 : first.content.size
			};
		};
		let is = read();
		let stepped = false;
		let added: Y.XmlElement[] = [];
		this.#change(() => {
			stepped = this.#type(a, is.both);
			added = blocksOf(a.frag).slice(is.count);
			book.source.trash(id);
		});
		this.#cursor(into, is.seam);

		const undo = () => {
			const now = this.#text(a).content;
			const els = blocksOf(a.frag);
			const { first, second, both } = is;
			const as = same(now, both);
			// The first of what was added that is still there is where to part them.
			let i = els.findIndex((el) => added.includes(el));
			if (i < 0) i = els.length;
			const blocks: PNode[] = [];
			now.forEach((n) => blocks.push(n));
			const fits = blocks.length === els.length;
			const blank = Fragment.from(book.state.schema.nodes.paragraph.create());
			const or = (list: PNode[]) => (list.length ? Fragment.fromArray(list) : blank);
			const head = as || !fits ? first : or(blocks.slice(0, i));
			const tail = as ? second : fits ? or(blocks.slice(i)) : now;
			this.#change(() => {
				book.source.restore(id);
				// What is here now goes to its place before it leaves this one.
				book.write(b, this.#with(b, tail), REDRAWN);
				if (stepped) book.step(a, 'undo');
				book.write(a, this.#with(a, head), REDRAWN);
			}, true);
			this.#cursor(id, 0);
		};
		const redo = (): boolean => {
			const now = read();
			const again = same(now.first, is.first) && same(now.second, is.second);
			if (!again && this.mergesInto(id) !== into) return false;
			is = now;
			this.#change(() => {
				if (stepped) book.step(a, 'redo');
				// Someone wrote in them since: that is merged too.
				if (!again) book.write(a, this.#with(a, is.both), REDRAWN);
				book.source.trash(id);
			}, true);
			added = blocksOf(a.frag).slice(is.count);
			this.#cursor(into, is.seam);
			return true;
		};
		book.remember({ kind: 'sections', undo, redo });
	}

	/** Two chapters of scenes: the second's scenes go last in the first. */
	#mergeInside(into: string, id: string) {
		const { book } = this;
		const inside = this.#siblings(id).map((p) => p.row.id);
		const were = new Map(inside.map((s) => [s, this.#spot(s)!]));
		const move = (ids: string[], to: string) => {
			for (const s of ids) {
				if (!book.source.sections().some((r) => r.id === s)) continue;
				const last = book.source
					.sections()
					.filter((r) => r.parentId === to)
					.at(-1);
				book.source.move(s, { parentId: to, before: last?.sortKey ?? null, after: null });
			}
		};
		const go = () =>
			this.#change(() => {
				move(inside, into);
				book.source.trash(id);
			});
		go();
		book.remember({
			kind: 'sections',
			undo: () =>
				this.#change(() => {
					book.source.restore(id);
					for (const s of inside) {
						const back = this.#placed(s) && this.#placeAt(were.get(s)!, s);
						if (back) book.source.move(s, back);
					}
				}),
			redo: () => {
				if (!this.#placed(id) || !this.#placed(into)) return false;
				go();
				return true;
			}
		});
	}

	// The rest

	/** Moves a section, with what is in it, to a place (book/tree.ts finds them). */
	move(id: string, place: SectionPlace): boolean {
		const from = this.#spot(id);
		const p = this.#placed(id);
		if (!from || !p || this.book.readOnly) return false;
		const parent = place.parentId ? this.#placed(place.parentId) : null;
		if (place.parentId && !parent) return false;
		if (!mayHold(parent?.row.kind ?? null, p.row.kind)) return false;
		for (let at = parent; at; at = at.parentId ? this.#placed(at.parentId) : null)
			if (at.row.id === id) return false;
		this.book.settle();
		this.#change(() => this.book.source.move(id, place));
		const to = this.#spot(id)!;
		const go = (spot: Spot): boolean => {
			const back = this.#placed(id) && this.#placeAt(spot, id);
			if (!back) return false;
			this.#change(() => this.book.source.move(id, back));
			return true;
		};
		this.book.remember({
			kind: 'sections',
			undo: () => void go(from),
			redo: () => go(to)
		});
		return true;
	}

	rename(id: string, title: string): boolean {
		return this.update(id, { title: title.replace(/\s+/g, ' ').trim() });
	}

	/** Changes a section's title, or whether it is numbered or in the book. */
	update(id: string, fields: { title?: string; numbered?: boolean; included?: boolean }): boolean {
		const p = this.#placed(id);
		if (!p || this.book.readOnly) return false;
		const was: typeof fields = {};
		if (fields.title !== undefined) was.title = p.row.title;
		if (fields.numbered !== undefined) was.numbered = p.row.numbered;
		if (fields.included !== undefined) was.included = p.row.included;
		if (JSON.stringify(was) === JSON.stringify(fields)) return false;
		const go = (f: typeof fields): boolean => {
			if (!this.#placed(id)) return false;
			this.#change(() => this.book.source.update(id, f));
			return true;
		};
		go(fields);
		this.book.remember({
			kind: 'sections',
			undo: () => void go(was),
			redo: () => go(fields)
		});
		return true;
	}

	/** Makes a section, and puts the cursor in it. */
	create(section: NewSection, place: SectionPlace): string | null {
		if (this.book.readOnly) return null;
		this.book.settle();
		let id = '';
		this.#change(() => (id = this.book.source.create(section, place)));
		this.#cursor(id, 0);
		this.book.remember({
			kind: 'sections',
			undo: () => {
				if (this.#placed(id)) this.#change(() => this.book.source.trash(id));
			},
			redo: () => {
				this.#change(() => this.book.source.restore(id));
				this.#cursor(id, 0);
				return true;
			}
		});
		return id;
	}

	/** Puts a section and what is in it in the trash. The cursor goes to the end of the one before. */
	trash(id: string): boolean {
		if (!this.#placed(id) || this.book.readOnly) return false;
		this.book.settle();
		const go = () => {
			const rows = this.book.rows();
			const before = rows[rows.findIndex((r) => r.id === id) - 1]?.id;
			const here = this.book.here === id;
			this.#change(() => this.book.source.trash(id));
			if (here && before) this.#cursor(before, Infinity);
		};
		go();
		this.book.remember({
			kind: 'sections',
			undo: () => {
				this.#change(() => this.book.source.restore(id));
				if (this.book.find(id)) this.#cursor(id, 0);
			},
			redo: () => {
				if (!this.#placed(id)) return false;
				go();
				return true;
			}
		});
		return true;
	}
}
