// The whole book in one editor, each section bound to a live document of its
// own (a Y.Doc), so that two people's typing merges scene by scene and a scene
// can move without its text being touched.
//
// What is typed goes into its section's document (#write), what comes from
// elsewhere goes from a document to the page (#pull), and only where the two
// differ. Undo is one list over the book: text goes back through its own
// section's history, which knows whose words are whose, and changes to the
// sections (structure.ts) go back in the order they were made among it.
import { Editor, Extension, type AnyExtension, type NodeViewRenderer } from '@tiptap/core';
import { Fragment, type Node as PNode, type ResolvedPos, type Slice } from '@tiptap/pm/model';
import {
	NodeSelection,
	Plugin,
	Selection,
	TextSelection,
	type EditorState,
	type Transaction
} from '@tiptap/pm/state';
import type { Mapping, Step } from '@tiptap/pm/transform';
import type { EditorView } from '@tiptap/pm/view';
import * as Y from 'yjs';
import { copied, copiedText, spans } from './across';
import type { Appearance } from './appearance';
import { DEFAULTS } from './appearance';
import { keysExtension } from './keys';
import {
	caretKey,
	caretsPlugin,
	changedIn,
	dimKey,
	dimPlugin,
	herePlugin,
	layerKey,
	layersPlugin,
	nearScreen,
	type Caret,
	type Layer,
	type LayerMeta
} from './marks';
import { REDRAWN, TYPED, WRITTEN } from './origins';
import { Counts, layOut, place, type HeadingStyle, type Placed, type Row } from './outline';
import { cleanHTML, intoScene } from './paste';
import { FreshCursor, readCursor } from './readCursor';
import { bookExtensions, isBlank, Section } from './schema';
import { Scroll, scrollerOf, windowOf } from './scroll';
import { SectionView, type SectionHost } from './sectionView';
import { FRAGMENT, type BookSource, type LostText } from './source';
import { Structure } from './structure';
import { swapTyped, undoable, unswap, type Undoable } from './typing';
import { ALL_ON, type Typography } from './typography';
import { count } from './words';
import { editSection, fromRelative, readSection, toRelative, blocksOf, type Drawn } from './ytext';
import { undoOf } from '../docs/undo';
import { openBook } from '../sync/openBooks.svelte';
import { knownOf, writeSection } from './write';

/** Marks a transaction that brings the page up to the documents or the outline. */
const FROM_BOOK = 'fromBook';
/** Marks one of the editor's own that changes which sections there are. */
export const SECTIONS = 'sectionsChange';

/** A section, its live document and what the page shows of it. */
export interface Bound {
	id: string;
	doc: Y.Doc;
	frag: Y.XmlFragment;
	/** Made with the first change here: most sections of a book are only read. */
	undo: Y.UndoManager | null;
	drawn: Drawn[];
	/** Blocks changed elsewhere since they were drawn. */
	dirty: Set<Y.XmlElement>;
	stop: () => void;
}

/** A step of undo: text typed in these sections, or a change to the sections. */
export type Entry =
	{ kind: 'text'; ids: string[] } | { kind: 'sections'; undo: () => void; redo: () => boolean };

/** Changes from elsewhere kept back while the line they are in is being composed. */
interface Held {
	ids: Set<string>;
	steps: { step: Step; inverted: Step }[];
	since: number;
	timer: ReturnType<typeof setTimeout>;
}

export interface Events {
	/** Words or the outline changed: counts and rows() have it. */
	outline: void;
	counts: void;
	/** The cursor went into another section. */
	here: string | null;
	/** Undo or redo became possible, or stopped being. */
	history: void;
	/** Words that had nowhere to go (lost.ts). */
	lost: LostText;
	peers: void;
	/** Any change to the editor's state. */
	change: void;
	focus: boolean;
	readonly: boolean;
	/** The whole book is on the page (Manuscript.complete). */
	complete: void;
}

export interface Options {
	/** The section to show first. The rest of a long book follows a little at a time. */
	at?: string | null;
	label?: string;
	appearance?: Appearance;
	typography?: Typography;
	/** Whether a pasted image may stay, by its address: none, unless told. */
	keepImage?: (src: string) => boolean;
	/** How images, folds and drawings are drawn (docs/nodeviews.svelte.ts). */
	nodeViews?: Record<string, NodeViewRenderer>;
	/** More for the editor: ImageInput, LinkView, comments. */
	extensions?: AnyExtension[];
	/** Offered every key press before the editor has it: menus over the text. */
	keydown?: (e: KeyboardEvent) => boolean;
	/** How long typing gathers into one step of undo, in milliseconds. */
	capture?: number;
	/** This person's user ID, whose words are whose when some are lost here. */
	userId?: string;
}

/** How long a change from elsewhere waits, at most, for a line being composed. */
const HOLD = 8000;
/** How many sections before and after the first one shown are read before it shows. */
const BEFORE = 2;
const AFTER = 6;
/** About how long putting more of the book on the page may hold it up, in milliseconds. */
const FILL = 25;
/** How long typing gathers into one step of undo, in milliseconds. */
const CAPTURE = 500;

export class Manuscript implements SectionHost {
	readonly editor: Editor;
	readonly counts = new Counts();
	readonly structure: Structure;
	typography: Typography;
	appearance: Appearance;
	#bound = new Map<string, Bound>();
	#views = new Map<string, SectionView>();
	#placed: Placed[] = [];
	#rows: Row[] = [];
	#seen: PNode;
	/** The page is being brought up to the book, so nothing here was typed. */
	#quiet = false;
	#batch: Set<Bound> | null = null;
	/** The batch between a source's 'arriving' and 'arrived'. */
	#arriving: Set<Bound> | null = null;
	#held: Held | null = null;
	#undo: Entry[] = [];
	#redo: Entry[] = [];
	#swap: Undoable | null = null;
	#here: string | null = null;
	#listeners = new Map<keyof Events, Set<(e: never) => void>>();
	#ends: (() => void)[] = [];
	#layers = new Map<string, Layer>();
	#scroll: Scroll | null = null;
	#closed = false;
	#filling = false;
	/** Sections there was no reading of, not asked for again. */
	#unread = new Set<string>();
	/** Where the rest of the book is read from, outward. */
	#near: string | null = null;
	#cursorTimer: ReturnType<typeof setTimeout> | undefined;
	#composed: { doc: PNode } | null = null;
	#language: string;

	/** Reads what shows first, then makes the editor, which reads the rest once it is on the page. */
	static async open(source: BookSource, options: Options = {}): Promise<Manuscript> {
		const order = place(source.sections()).map((p) => p.row.id);
		const i = Math.max(0, order.indexOf(options.at ?? ''));
		await source.load(order.slice(Math.max(0, i - BEFORE), i + AFTER));
		return new Manuscript(source, options);
	}

	constructor(
		readonly source: BookSource,
		readonly options: Options = {}
	) {
		this.typography = options.typography ?? ALL_ON;
		this.appearance = options.appearance ?? DEFAULTS;
		this.#language = source.language;
		this.#near = options.at ?? null;
		this.structure = new Structure(this);
		// eslint-disable-next-line @typescript-eslint/no-this-alias -- the extensions' own this is theirs
		const book = this;
		this.editor = new Editor({
			element: null,
			injectCSS: true,
			editable: !source.readOnly,
			// Its watch over deletions reads both documents on every key press.
			enableCoreExtensions: { delete: false, clipboardTextSerializer: false },
			extensions: [
				...bookExtensions(options.nodeViews).map((e) =>
					e.name === 'section'
						? Section.extend({
								addNodeView:
									() =>
									({ node }) =>
										new SectionView(node, book, book.rowOf(node.attrs.id))
							})
						: e
				),
				keysExtension(book),
				Extension.create({
					name: 'manuscript',
					priority: 1000,
					addProseMirrorPlugins: () => book.#plugins()
				}),
				FreshCursor,
				...(options.extensions ?? [])
			],
			editorProps: {
				attributes: {
					'aria-label': options.label ?? 'Manuscript',
					'aria-multiline': 'true',
					class: 'doc-body',
					lang: source.language
				},
				handleKeyDown: (_view, e) => options.keydown?.(e) ?? false
			},
			onBeforeCreate: ({ editor }) => {
				this.#outline();
				editor.options.content = this.#build(editor) as never;
			},
			onTransaction: ({ transaction, appendedTransactions }) =>
				this.#changed([transaction, ...appendedTransactions]),
			onFocus: () => {
				this.#say();
				this.#emit('focus', true);
			},
			onBlur: () => {
				this.settle();
				this.#say();
				this.#emit('focus', false);
			}
		});
		this.#seen = this.editor.state.doc;
		this.#adoptAll();
		// Until it is on a page the editor has no plugins, and tests have no page.
		this.editor.view.updateState(
			this.editor.state.reconfigure({ plugins: this.editor.extensionManager.plugins })
		);
		this.#ends.push(source.subscribe((e) => this.#heard(e)));
	}

	get state(): EditorState {
		return this.editor.state;
	}
	get view(): EditorView {
		return this.editor.view;
	}
	get language(): string {
		return this.#language;
	}
	get readOnly(): boolean {
		return this.source.readOnly || this.#closed;
	}
	/** Whether a section's text may only be read for now (source.ts). */
	locked(id: string): boolean {
		return this.source.locked?.(id) ?? false;
	}
	/**
	 * Whether it has been taken off the page. Another book, language or a section
	 * from the trash does that at any moment: what waited for something has to ask.
	 */
	get closed(): boolean {
		return this.#closed;
	}
	/** Whether something is being composed: an accent, or Japanese. */
	get composing(): boolean {
		return this.editor.view.composing;
	}

	/** Takes the browser's cursor as it is now, before anything goes by it (readCursor.ts). */
	#read() {
		if (this.#scroll && !this.#closed && !this.#quiet) readCursor(this.view);
	}

	/** Puts the book on the page. */
	mount(el: HTMLElement) {
		this.editor.mount(el);
		const scroller = scrollerOf(this.view.dom);
		this.#scroll = new Scroll(scroller);
		this.#scroll.holdStill(this.view.dom);
		let waiting = 0;
		const look = () => {
			if (waiting) return;
			waiting = requestAnimationFrame(() => {
				waiting = 0;
				this.#look();
			});
		};
		const target = scroller === document.scrollingElement ? window : scroller;
		target.addEventListener('scroll', look, { passive: true });
		window.addEventListener('resize', look);
		// What was typed is saved before the page goes, a phone puts it aside or the
		// person signs out, with what waits on a word being composed.
		const saved = openBook({
			save: () => {
				this.settle();
				this.source.save();
			}
		});
		this.#ends.push(saved, () => {
			cancelAnimationFrame(waiting);
			target.removeEventListener('scroll', look);
			window.removeEventListener('resize', look);
		});
		this.setAppearance(this.appearance);
		this.#drawPeers();
		this.#countSoon();
		void this.#fill();
	}

	/** Whether the whole book is on the page: until it is, counts and Find have part of it. */
	get complete(): boolean {
		return !this.#missing().length;
	}
	/** Waits for the whole book to be on the page: a change to all of it must not leave some out. */
	async whole(): Promise<void> {
		while (!this.complete && !this.#closed)
			await new Promise<void>((done) => {
				const go = () => {
					off();
					clearTimeout(timer);
					done();
				};
				const off = this.on('complete', go);
				const timer = setTimeout(go, 250);
			});
	}
	#missing(): string[] {
		return this.#placed
			.map((p) => p.row.id)
			.filter((id) => !this.#unread.has(id) && !this.source.doc(id));
	}

	/** Reads the sections not on the page yet, the nearest first, and puts them there. */
	async #fill() {
		if (this.#filling || this.#closed) return;
		this.#filling = true;
		let some = 4;
		try {
			for (;;) {
				const missing = this.#missing();
				if (!missing.length) break;
				const order = this.#placed.map((p) => p.row.id);
				const near = Math.max(0, order.indexOf(this.#near ?? ''));
				// On from there first, and then what is before it, from the nearest.
				const after = missing.filter((id) => order.indexOf(id) >= near);
				const ids = after.length ? after.slice(0, some) : missing.slice(-some);
				await this.source.load(ids);
				if (this.#closed) return;
				for (const id of ids) if (!this.source.doc(id)) this.#unread.add(id);
				// Nothing moves under a word that is being composed.
				while (this.composing) await new Promise((r) => setTimeout(r, 100));
				if (this.#closed) return;
				const began = performance.now();
				const lay = () => this.layOut();
				if (this.#scroll) this.#scroll.keeping(this.view.dom, lay);
				else lay();
				const took = performance.now() - began;
				if (took < FILL) some *= 2;
				else if (took > 2 * FILL) some = Math.max(1, some >> 1);
				await new Promise((r) => setTimeout(r));
				if (this.#closed) return;
			}
		} finally {
			this.#filling = false;
		}
		this.#emit('complete', undefined);
	}

	/** Counts the whole book a little at a time, after it shows. */
	#countSoon() {
		const ids = [...this.#bound.keys()];
		const some = () => {
			if (this.#closed) return;
			const until = performance.now() + 6;
			let changed = false;
			while (ids.length && performance.now() < until) {
				const at = this.find(ids.shift()!);
				if (at) changed = this.counts.set(at.node.attrs.id, count(at.node)) || changed;
			}
			if (changed) this.#emit('counts', undefined);
			if (ids.length) setTimeout(some);
		};
		setTimeout(some);
	}

	/** Counts everything now. */
	countAll() {
		this.state.doc.forEach((n) => this.counts.set(n.attrs.id, count(n)));
	}

	destroy() {
		if (this.#closed) return;
		this.settle();
		this.#closed = true;
		clearTimeout(this.#cursorTimer);
		this.source.setCursor(null);
		for (const end of this.#ends) end();
		this.#scroll?.close();
		this.editor.destroy();
		for (const b of this.#bound.values()) {
			b.stop();
			b.undo?.destroy();
		}
		this.#bound.clear();
	}

	on<K extends keyof Events>(event: K, listener: (e: Events[K]) => void): () => void {
		let set = this.#listeners.get(event);
		if (!set) this.#listeners.set(event, (set = new Set()));
		set.add(listener as never);
		return () => set.delete(listener as never);
	}
	#emit<K extends keyof Events>(event: K, e: Events[K]) {
		for (const l of this.#listeners.get(event) ?? []) (l as (e: Events[K]) => void)(e);
	}

	// Sections and their documents

	/** A section's text on the page, and where it starts. */
	find(id: string, doc = this.state.doc): { node: PNode; pos: number } | null {
		let found: { node: PNode; pos: number } | null = null;
		let pos = 0;
		for (let i = 0; i < doc.childCount; i++) {
			const node = doc.child(i);
			if (node.attrs.id === id) {
				found = { node, pos };
				break;
			}
			pos += node.nodeSize;
		}
		return found;
	}

	rowOf(id: string): Row | undefined {
		return this.#rows.find((r) => r.id === id);
	}
	/** The page's sections, top to bottom. */
	rows(): readonly Row[] {
		return this.#rows;
	}
	/** Every section of the book in reading order, with its number. */
	placed(): readonly Placed[] {
		return this.#placed;
	}

	/** A section's document, made ready to edit; null while it has not been read. */
	bind(id: string): Bound | null {
		const known = this.#bound.get(id);
		if (known) return known;
		const doc = this.source.doc(id);
		if (!doc) return null;
		const frag = doc.getXmlFragment(FRAGMENT);
		const b: Bound = {
			id,
			doc,
			frag,
			undo: null,
			drawn: [],
			dirty: new Set(),
			stop: () => frag.unobserveDeep(heard)
		};
		const heard = (events: Y.YEvent<Y.AbstractType<unknown>>[], tr: Y.Transaction) => {
			if (tr.origin === TYPED || tr.origin === WRITTEN) return;
			for (const e of events) {
				let t = e.target as Y.AbstractType<unknown> | null;
				while (t && t.parent !== frag) t = t.parent as Y.AbstractType<unknown> | null;
				if (t instanceof Y.XmlElement) b.dirty.add(t);
			}
			if (this.#batch) this.#batch.add(b);
			else this.#pull([b], false);
		};
		frag.observeDeep(heard as never);
		this.#bound.set(id, b);
		return b;
	}

	/** Pairs a section's blocks on the page with those of its document. */
	adopt(b: Bound, node: PNode) {
		const els = blocksOf(b.frag);
		b.dirty.clear();
		if (els.length !== node.childCount) {
			b.drawn = [];
			return;
		}
		b.drawn = els.map((el, i) => ({ el, nodes: [node.child(i)] }));
	}
	#adoptAll() {
		this.state.doc.forEach((n) => {
			const b = this.bind(n.attrs.id);
			if (b) this.adopt(b, n);
		});
	}

	#build(editor: Editor): PNode {
		const { schema } = editor;
		const nodes: PNode[] = [];
		for (const r of this.#rows) {
			const b = this.bind(r.id);
			if (b) nodes.push(this.#sectionNode(b, schema));
		}
		return schema.topNodeType.create(null, nodes);
	}
	#sectionNode(b: Bound, schema = this.state.schema): PNode {
		return schema.nodes.section.create({ id: b.id }, readSection(b.frag, schema));
	}

	/** A section's text as it is now, on the page or not; null while it has not been read. */
	textNode(id: string): PNode | null {
		const at = this.find(id);
		if (at) return at.node;
		const b = this.bind(id);
		return b && this.#sectionNode(b);
	}

	/** Whether a section's document has words, or anything else, in it. */
	hasText(id: string): boolean {
		const frag = this.source.doc(id)?.getXmlFragment(FRAGMENT);
		if (!frag?.length) return false;
		return blocksOf(frag).some(
			(el) =>
				el.nodeName !== 'paragraph' ||
				// A line whose words were deleted still has the text they were in.
				el.toArray().some((c) => !(c instanceof Y.XmlText) || c.length > 0)
		);
	}

	#style(): HeadingStyle {
		const { numbers, sceneTitles } = this.appearance;
		return { numbers, sceneTitles, language: this.#language };
	}

	#outline() {
		this.#placed = place(this.source.sections());
		this.counts.setOutline(this.#placed);
		// A chapter's own words, emptied out, keep their line while the cursor is in it.
		this.#rows = layOut(
			this.#placed,
			this.#style(),
			(id) => this.hasText(id) || (id === this.#here && this.#rows.some((r) => r.id === id))
		);
		// One with no words of its own is not on the page, and is when someone writes some.
		for (const p of this.#placed) if (p.holds) this.bind(p.row.id);
	}

	/** Whether a chapter of scenes whose own words are gone still has the line for them, and no cursor in it. */
	#hasLeftover(): boolean {
		const holds = new Set(this.#placed.filter((p) => p.holds).map((p) => p.row.id));
		return this.#rows.some((r) => holds.has(r.id) && r.id !== this.#here && !this.hasText(r.id));
	}

	/** Brings the page's sections up to the outline: which there are, in what order, under what headings. */
	layOut() {
		if (this.#closed) return;
		this.#read();
		this.#outline();
		this.#arrange(this.#rows.filter((r) => this.source.doc(r.id)).map((r) => r.id));
		if (!this.#filling && !this.complete) void this.#fill();
		const live = new Set(this.#placed.map((p) => p.row.id));
		for (const [id, b] of this.#bound)
			if (!live.has(id) && !this.find(id)) {
				// Its history stays with it: undo may bring the section back.
				if (!b.undo) {
					b.stop();
					this.#bound.delete(id);
				}
			}
		for (const v of this.#views.values()) v.draw(this.rowOf(v.id));
		this.#emit('outline', undefined);
		this.#emit('counts', undefined);
		// The cursor was in what went, or its section has moved.
		if (this.#hasLeftover()) this.layOut();
	}

	#arrange(want: string[]) {
		const { doc, selection } = this.state;
		const have: string[] = [];
		doc.forEach((n) => have.push(n.attrs.id));
		if (have.length === want.length && have.every((id, i) => id === want[i])) return;
		const tr = this.state.tr;
		const place = (pos: number) => {
			const $pos = doc.resolve(pos);
			if (!$pos.depth) return null;
			return { id: String($pos.node(1).attrs.id), at: pos - $pos.before(1) };
		};
		const anchor = place(selection.anchor);
		const head = place(selection.head);
		const wanted = new Set(want);
		const stay = inOrder(
			have.filter((id) => wanted.has(id)),
			want
		);
		const taken = new Map<string, PNode>();
		let pos = doc.content.size;
		for (let i = doc.childCount - 1; i >= 0; i--) {
			const node = doc.child(i);
			pos -= node.nodeSize;
			if (stay.has(node.attrs.id)) continue;
			if (wanted.has(node.attrs.id)) taken.set(node.attrs.id, node);
			tr.delete(pos, pos + node.nodeSize);
		}
		const fresh: Bound[] = [];
		pos = tr.doc.content.size;
		let left = tr.doc.childCount;
		for (let i = want.length - 1; i >= 0; i--) {
			const id = want[i];
			if (stay.has(id)) {
				pos -= tr.doc.child(--left).nodeSize;
				continue;
			}
			let node = taken.get(id);
			if (!node) {
				const b = this.bind(id);
				if (!b) continue;
				node = this.#sectionNode(b);
				fresh.push(b);
			}
			tr.insert(pos, node);
		}
		// The cursor goes with its section when that is what moved.
		if (anchor && head && (taken.has(anchor.id) || taken.has(head.id))) {
			const a = this.find(anchor.id, tr.doc);
			const h = this.find(head.id, tr.doc);
			if (a && h)
				tr.setSelection(
					TextSelection.between(tr.doc.resolve(a.pos + anchor.at), tr.doc.resolve(h.pos + head.at))
				);
		} else if (tr.doc.childCount && !tr.selection.$head.depth)
			tr.setSelection(
				Selection.near(tr.doc.resolve(Math.min(tr.selection.head, tr.doc.content.size)))
			);
		this.quietly(tr);
		for (const b of fresh) {
			const at = this.find(b.id);
			if (!at) continue;
			this.adopt(b, at.node);
			this.counts.set(b.id, count(at.node));
		}
	}

	/** Dispatches a change to the page that is in the documents already. */
	quietly(tr: Transaction) {
		// Someone else's address is theirs to link.
		tr.setMeta(FROM_BOOK, true).setMeta('addToHistory', false).setMeta('preventAutolink', true);
		const was = this.#quiet;
		this.#quiet = true;
		try {
			this.view.dispatch(tr);
		} finally {
			this.#quiet = was;
		}
	}

	// From the page to the documents

	#changed(trs: readonly Transaction[]) {
		const { doc } = this.state;
		if (doc !== this.#seen) {
			const before = this.#seen;
			this.#seen = doc;
			if (this.#quiet) {
				// A plugin may add to what came from elsewhere (a table put right).
				if (trs[0].doc !== doc) this.#push(trs[0].doc, doc);
			} else if (this.#held) {
				for (const tr of trs)
					tr.steps.forEach((step, i) =>
						this.#held!.steps.push({ step, inverted: step.invert(tr.docs[i]) })
					);
			} else this.#push(before, doc, trs.length === 1 ? changedIn(trs[0]) : null);
		}
		if (trs.some((tr) => tr.docChanged || tr.selectionSet)) {
			this.#moved();
			if (!this.#quiet && this.#hasLeftover()) this.layOut();
		}
		this.#emit('change', undefined);
	}

	/** where is the place of what was changed, when it is one change. */
	#push(before: PNode, after: PNode, where: [number, number] | null = null) {
		if (this.readOnly) return;
		const changed: PNode[] = [];
		let old: Map<string, PNode> | null = null;
		for (let i = 0; i < after.childCount; i++) {
			const n = after.child(i);
			let was: PNode | undefined = i < before.childCount ? before.child(i) : undefined;
			if (was === n) continue;
			if (was?.attrs.id !== n.attrs.id) {
				if (!old) {
					old = new Map();
					before.forEach((o) => old!.set(o.attrs.id, o));
				}
				was = old.get(n.attrs.id);
			}
			if (was?.content !== n.content) changed.push(n);
		}
		if (!changed.length) return;
		const last = this.#undo.at(-1);
		const goesOn =
			changed.length === 1 &&
			last?.kind === 'text' &&
			last.ids.length === 1 &&
			last.ids[0] === changed[0].attrs.id;
		const ids: string[] = [];
		const write = () => {
			for (const n of changed) if (this.#write(n, goesOn, where)) ids.push(n.attrs.id);
		};
		if (changed.length > 1) this.source.together(write);
		else write();
		if (ids.length) this.#undo.push({ kind: 'text', ids });
		this.clearRedo();
		let counted = false;
		for (const n of changed) counted = this.counts.set(n.attrs.id, count(n)) || counted;
		if (counted) this.#emit('counts', undefined);
		if (this.#atAStop())
			for (const n of changed) this.#bound.get(n.attrs.id)?.undo?.stopCapturing();
		this.#emit('history', undefined);
	}

	/** A sentence or paragraph ends here: what comes next is a step of undo of its own. */
	#atAStop(): boolean {
		const { $head } = this.state.selection;
		if (!$head.parentOffset) return true;
		const last = $head.parent.textBetween(Math.max(0, $head.parentOffset - 3), $head.parentOffset);
		return /[.!?…]["'”’»)]?\s$/.test(last);
	}

	history(b: Bound): Y.UndoManager {
		b.undo ??= undoOf(b.frag, {
			trackedOrigins: new Set([TYPED]),
			captureTimeout: this.options.capture ?? CAPTURE,
			// Taking back a paragraph made here leaves what someone else wrote in it.
			deleteFilter: (item) =>
				!(item.content instanceof Y.ContentType && holdsText(item.content.type))
		});
		return b.undo;
	}

	/** Writes a section's text to its document as typed. True when it began a step of undo. */
	#write(n: PNode, goesOn: boolean, where: [number, number] | null = null): boolean {
		const b = this.bind(n.attrs.id);
		if (!b || (isBlank(n) && !b.frag.length && n.firstChild!.type.name === 'paragraph'))
			return false;
		const um = this.history(b);
		if (!goesOn) um.stopCapturing();
		const depth = um.undoStack.length;
		const start = where && this.find(b.id)!.pos + 1;
		const change = where && { from: where[0] - start!, to: where[1] - start! };
		const known = knownOf(b.drawn, b.dirty);
		b.doc.transact(() => writeSection(b.frag, known, n, change), TYPED);
		this.#pair(b, n);
		return um.undoStack.length > depth;
	}

	/** Writes a section's text whole, outside undo: a new section's, or one put right. */
	write(b: Bound, n: PNode, origin: typeof WRITTEN | typeof REDRAWN) {
		// Undo may have changed blocks whose nodes these still are.
		b.doc.transact(() => writeSection(b.frag, new Map(), n), origin);
		if (origin === WRITTEN) this.#pair(b, n);
	}

	/**
	 * Puts other blocks in the place of some of a section's, from the first to
	 * the last as they are numbered now, as one step of undo. Each run is written
	 * by itself, so every block between two of them stays the very same one in
	 * the document, with whatever someone else is typing in it. It is saved apart
	 * from the typing before it, as what puts back an earlier text. Returns where
	 * the first is in the section's text, or null when nothing could be changed.
	 */
	replaceBlocks(
		id: string,
		edits: readonly { from: number; to: number; blocks: readonly PNode[] }[]
	): number | null {
		if (this.readOnly || this.locked(id) || !edits.length) return null;
		// What is being composed goes in first, and what waited for it.
		this.settle();
		const b = this.bind(id);
		const was = this.textNode(id);
		if (!b || !was) return null;
		this.source.save();
		// An empty scene shows a line that is in no document.
		const start = isBlank(was) && !b.frag.length ? was.copy(Fragment.empty) : was;
		const blocks: PNode[] = [];
		start.forEach((n) => blocks.push(n));
		const steps: PNode[] = [];
		let known = this.#knownBlocks(b, blocks);
		for (let i = edits.length - 1; i >= 0; i--) {
			const { from, to, blocks: now } = edits[i];
			blocks.splice(from, to - from, ...now);
			// A fragment keeps the list it is given, and this one goes on changing.
			steps.push(start.copy(Fragment.fromArray([...blocks])));
		}
		// A section is never without a line to write in.
		const emptied = !blocks.length;
		if (emptied) {
			blocks.push(this.state.schema.nodes.paragraph.create());
			steps[steps.length - 1] = start.copy(Fragment.fromArray(blocks));
		}
		const n = steps.at(-1)!;
		const um = this.history(b);
		um.stopCapturing();
		const depth = um.undoStack.length;
		b.doc.transact(() => {
			for (const step of steps) {
				writeSection(b.frag, known, step);
				known = this.#knownBlocks(b, childrenOf(step));
			}
		}, TYPED);
		um.stopCapturing();
		if (um.undoStack.length === depth) return null;
		this.source.save(id);
		b.dirty.clear();
		this.#pair(b, n);
		let offset = 0;
		for (let i = 0; i < Math.min(edits[0].from, n.childCount); i++) offset += n.child(i).nodeSize;
		const at = this.find(id);
		if (at) {
			const tr = this.state.tr;
			let pos = at.pos + 1 + at.node.content.size;
			if (start !== was || emptied) tr.replaceWith(at.pos + 1, pos, n.content);
			else {
				let k = at.node.childCount;
				const startOf = (block: number) => {
					while (k > block) pos -= at.node.child(--k).nodeSize;
					return pos;
				};
				for (const { from, to, blocks: now } of [...edits].reverse()) {
					const end = startOf(to);
					tr.replaceWith(startOf(from), end, [...now]);
				}
			}
			this.#stayIn(tr);
			this.quietly(tr);
		}
		this.#undo.push({ kind: 'text', ids: [id] });
		this.clearRedo();
		this.#pulled([b]);
		this.#emit('history', undefined);
		return offset;
	}
	/** The blocks of a section's document with what the page has for each, when they are one for one. */
	#knownBlocks(b: Bound, nodes: PNode[]): Map<Y.XmlElement, PNode[]> {
		const els = blocksOf(b.frag);
		return new Map(els.length === nodes.length ? els.map((el, i) => [el, [nodes[i]]]) : []);
	}

	/** Writes a section's text as one step of undo, for a change to the sections to go back through. */
	writeStep(b: Bound, n: PNode): boolean {
		const began = this.#write(n, false);
		b.undo?.stopCapturing();
		return began;
	}

	#pair(b: Bound, n: PNode) {
		const els = blocksOf(b.frag);
		b.drawn = els.length === n.childCount ? els.map((el, i) => ({ el, nodes: [n.child(i)] })) : [];
	}

	// From the documents to the page

	/** Runs changes to several documents, and shows them all at once. */
	batch(change: () => void, isUndo = false) {
		if (this.#batch) return change();
		const all = (this.#batch = new Set<Bound>());
		try {
			change();
		} finally {
			this.#batch = null;
			if (all.size) this.#pull([...all], isUndo);
		}
	}

	#pull(all: Bound[], isUndo: boolean) {
		if (this.#closed) return;
		this.#read();
		if (!isUndo && this.#mustHold(all)) return;
		const tr = this.state.tr;
		const at = this.#edit(tr, all);
		if (isUndo && at !== null) {
			const $at = tr.doc.resolve(Math.min(at, tr.doc.content.size));
			tr.setSelection(Selection.near($at, -1)).scrollIntoView();
		} else if (tr.docChanged) this.#stayIn(tr);
		if (tr.docChanged || tr.selectionSet) this.quietly(tr);
		this.#pulled(all);
	}

	/**
	 * Keeps the cursor in its section when the line it was in is gone. Left to
	 * itself it goes on to the next line, which may be another scene's, and what
	 * is typed next would be written there.
	 */
	#stayIn(tr: Transaction) {
		const was = this.state.selection;
		if (!(was instanceof TextSelection)) return;
		const to = (pos: number): ResolvedPos => {
			const { pos: now, deleted } = tr.mapping.mapResult(pos);
			const $now = tr.doc.resolve(Math.min(now, tr.doc.content.size));
			const $was = this.state.doc.resolve(pos);
			if (!$was.depth) return $now;
			const old = $was.node(1);
			const at = this.find(old.attrs.id, tr.doc);
			const from = at ? at.pos + 1 : 0;
			const end = at ? at.pos + at.node.nodeSize - 1 : 0;
			const inside = (p: number) => p >= from && p <= end;
			if (!at || (!deleted && $now.parent.inlineContent && inside(now))) return $now;
			// The end of the line before, or else the start of the one after. In what
			// was an empty scene the start: the page stays where it is.
			const $near = tr.doc.resolve(isBlank(old) ? from : Math.max(from, Math.min(now, end)));
			for (const way of [-1, 1]) {
				const found = Selection.findFrom($near, way, true);
				if (found && inside(found.head)) return found.$head;
			}
			return $now;
		};
		tr.setSelection(TextSelection.between(to(was.anchor), to(was.head)));
	}

	/** Puts what these sections' documents say into a transaction. Returns the first place that changed. */
	#edit(tr: Transaction, all: Bound[]): number | null {
		const places = all
			.map((b) => ({ b, at: this.find(b.id, tr.doc) }))
			.filter((p): p is { b: Bound; at: { node: PNode; pos: number } } => !!p.at)
			// From the last, so that the places before it stay where they are.
			.sort((x, y) => y.at.pos - x.at.pos);
		let first: number | null = null;
		for (const { b, at } of places) {
			const { drawn, changedAt } = editSection(
				tr,
				at.pos + 1,
				at.node,
				b.drawn,
				b.frag,
				(el) => b.dirty.has(el),
				this.state.schema
			);
			b.drawn = drawn;
			if (changedAt !== null) first = changedAt;
		}
		return first;
	}

	/** After a pull: pairs, counts, others' cursors, and a chapter's own words come or gone. */
	#pulled(all: Bound[]) {
		let again = false;
		for (const b of all) {
			const at = this.find(b.id);
			if (at) {
				this.adopt(b, at.node);
				this.counts.set(b.id, count(at.node));
			} else {
				b.dirty.clear();
				b.drawn = [];
				if (this.#placed.some((p) => p.row.id === b.id) && this.hasText(b.id)) again = true;
			}
		}
		if (again || this.#hasLeftover()) this.layOut();
		else this.#emit('counts', undefined);
		this.#drawPeers();
	}

	/**
	 * Whether these changes have to wait. Drawing in a line while something is
	 * composed in it breaks the word off, so what is for that line waits until
	 * it is done, and so does everything after it, to stay in order.
	 */
	#mustHold(all: Bound[]): boolean {
		if (!this.composing) return false;
		if (!this.#held) {
			const { $head } = this.state.selection;
			if ($head.depth < 2) return false;
			const b = all.find((x) => x.id === $head.node(1).attrs.id);
			if (!b) return false;
			const line = b.drawn[$head.index(1)];
			const still = line && blocksOf(b.frag).includes(line.el);
			if (still && !b.dirty.has(line.el)) return false;
			this.#held = {
				ids: new Set(),
				steps: [],
				since: Date.now(),
				timer: setTimeout(() => this.settle(), HOLD)
			};
		}
		for (const b of all) this.#held.ids.add(b.id);
		return true;
	}

	/**
	 * Brings together what was composed here and what waited meanwhile: the
	 * page goes back to before the first, takes the second, and has the first
	 * again on top, which then goes into its document.
	 */
	settle() {
		const held = this.#held;
		if (!held || this.#closed) return;
		this.#held = null;
		clearTimeout(held.timer);
		const tr = this.state.tr;
		for (let i = held.steps.length - 1; i >= 0; i--) tr.step(held.steps[i].inverted);
		const all = [...held.ids].flatMap((id) => this.#bound.get(id) ?? []);
		this.#edit(tr, all);
		const agreed = tr.doc;
		// Part of the library, though its types leave it out.
		const maps = tr.mapping as Mapping & { setMirror(n: number, m: number): void };
		let from = held.steps.length;
		const homeless: string[] = [];
		for (const { step } of held.steps) {
			const mapped = step.map(maps.slice(from));
			from--;
			if (mapped && !tr.maybeStep(mapped).failed) maps.setMirror(from, tr.steps.length - 1);
			else homeless.push(textOf(step));
		}
		if (tr.docChanged) {
			this.#stayIn(tr);
			this.quietly(tr);
		}
		for (const b of all) {
			const at = this.find(b.id, agreed);
			if (at) this.adopt(b, at.node);
		}
		if (this.state.doc !== agreed) this.#push(agreed, this.state.doc);
		this.#pulled(all);
		const text = homeless.join('');
		if (text.trim())
			this.#emit('lost', {
				key: `here-${held.since.toString(36)}`,
				sectionId: this.#here ?? all[0]?.id ?? '',
				text,
				author: this.options.userId ?? null,
				why: 'text-removed'
			});
	}

	#heard(e: Parameters<Parameters<BookSource['subscribe']>[0]>[0]) {
		switch (e.type) {
			case 'sections':
				if (!this.structure.busy) this.layOut();
				break;
			case 'arriving':
				if (this.#batch) break;
				this.#batch = this.#arriving = new Set();
				break;
			case 'arrived': {
				const all = this.#arriving;
				if (!all) break;
				this.#batch = this.#arriving = null;
				if (all.size) this.#pull([...all], false);
				break;
			}
			case 'replaced': {
				const b = this.#bound.get(e.sectionId);
				if (!b) break;
				b.stop();
				b.undo?.destroy();
				this.#bound.delete(e.sectionId);
				this.#undo = this.#undo.filter((u) => u.kind !== 'text' || !u.ids.includes(b.id));
				this.#redo = this.#redo.filter((u) => u.kind !== 'text' || !u.ids.includes(b.id));
				const at = this.find(b.id);
				const now = this.bind(b.id);
				if (at && now) {
					const node = this.#sectionNode(now);
					if (!node.eq(at.node))
						this.quietly(
							this.state.tr.replaceWith(at.pos + 1, at.pos + 1 + at.node.content.size, node.content)
						);
					this.#pulled([now]);
				}
				break;
			}
			case 'lost':
				this.#emit('lost', e.lost);
				break;
			case 'peers':
				this.#drawPeers();
				this.#emit('peers', undefined);
				break;
			case 'readonly':
				if (this.source.readOnly) this.settle();
				this.editor.setEditable(!this.source.readOnly, false);
				for (const v of this.#views.values()) v.draw(this.rowOf(v.id));
				this.#emit('readonly', this.source.readOnly);
				break;
		}
	}

	// Undo

	canUndo(): boolean {
		return this.#undo.length > 0;
	}
	canRedo(): boolean {
		return this.#redo.length > 0;
	}

	/** Remembers a change to the sections, to go back over. */
	remember(entry: Entry) {
		this.#undo.push(entry);
		this.clearRedo();
		this.#emit('history', undefined);
	}

	/** What comes next is a step of undo of its own: a word put right, a picture put in. */
	boundary() {
		for (const b of this.#bound.values()) b.undo?.stopCapturing();
	}

	clearRedo() {
		if (!this.#redo.length) return;
		this.#redo = [];
		for (const b of this.#bound.values()) b.undo?.clear(false, true);
	}

	/** Takes one step of a section's own history back, or again. True when it changed anything. */
	step(b: Bound, way: 'undo' | 'redo'): boolean {
		const um = b.undo;
		if (!um) return false;
		const [from, to] = way === 'undo' ? [um.undoStack, um.redoStack] : [um.redoStack, um.undoStack];
		if (!from.length) return false;
		// Yjs goes on to the step before when one comes to nothing, which here
		// may be older than something in another section.
		const older = from.splice(0, from.length - 1);
		const had = to.length;
		um[way]();
		from.unshift(...older);
		return to.length > had;
	}

	/** only: that step and no other, so nothing when another comes first. */
	#go(way: 'undo' | 'redo', only?: object): boolean {
		if (this.readOnly) return false;
		const [from, to] = way === 'undo' ? [this.#undo, this.#redo] : [this.#redo, this.#undo];
		this.settle();
		for (;;) {
			if (only && from.at(-1) !== only) break;
			const entry = from.pop();
			if (!entry) break;
			if (entry.kind === 'sections') {
				if (way === 'undo') {
					entry.undo();
					to.push(entry);
				} else if (entry.redo()) to.push(entry);
				else this.clearRedo();
				this.#emit('history', undefined);
				return true;
			}
			const ids: string[] = [];
			this.batch(() => {
				const go = () => {
					for (const id of entry.ids) {
						const b = this.#bound.get(id);
						// Not in a section that has gone to the trash, where nobody would see it.
						if (b && this.#placed.some((p) => p.row.id === id) && this.step(b, way)) ids.push(id);
					}
				};
				if (entry.ids.length > 1) this.source.together(go);
				else go();
			}, true);
			if (!ids.length) continue;
			// The same step still, to who took note of it (lastStep).
			entry.ids = ids;
			to.push(entry);
			this.#emit('history', undefined);
			return true;
		}
		this.#emit('history', undefined);
		return false;
	}

	/** The last step of undo there is, to know it by later on. */
	get lastStep(): object | undefined {
		return this.#undo.at(-1);
	}
	/**
	 * Takes back one step, or does it again, if it is the one that comes next: never
	 * anything that was typed before or after it. True when it did.
	 */
	take(step: object, way: 'undo' | 'redo'): boolean {
		return !this.#closed && this.#go(way, step);
	}

	undo(): boolean {
		if (this.unswap()) return true;
		// A Markdown shortcut straight after: the asterisks come back first.
		if (!this.readOnly && this.editor.commands.undoInputRule()) return true;
		return this.#go('undo');
	}
	redo(): boolean {
		return this.#go('redo');
	}

	// Typing

	/** Takes back what smart typography just did. */
	unswap(): boolean {
		const tr = unswap(this.state, this.#swap);
		this.#swap = null;
		if (!tr || this.readOnly) return false;
		this.view.dispatch(tr);
		return true;
	}

	/** A typed character, before it goes in: true when it went in as something else. */
	typed(from: number, to: number, text: string): boolean {
		if (this.composing) return false;
		const swap = swapTyped(this.state, from, to, text, this.#language, this.typography);
		if (!swap) return false;
		this.view.dispatch(swap.tr);
		this.#swap = undoable(swap, this.state);
		return true;
	}

	/** After a phone's keyboard or a dead key put in a character by composing it. */
	#finishComposed() {
		const began = this.#composed;
		this.#composed = null;
		if (!began || this.composing || this.readOnly || began.doc === this.state.doc) return;
		const { selection, doc } = this.state;
		if (!selection.empty || !selection.$head.parentOffset) return;
		const at = selection.head;
		const typed = doc.textBetween(at - 1, at);
		if (!/["'\-.]/.test(typed)) return;
		// Only a character that was not there before.
		const start = began.doc.content.findDiffStart(doc.content);
		if (start === null || start >= at) return;
		const tr = this.state.tr.delete(at - 1, at);
		const swap = swapTyped(this.state, at - 1, at - 1, typed, this.#language, this.typography, tr);
		if (!swap) return;
		this.view.dispatch(swap.tr);
		this.#swap = undoable(swap, this.state);
	}

	#plugins(): Plugin[] {
		const composing = () => this.composing;
		return [
			new Plugin({
				// Only the outline says which sections there are and in what order.
				filterTransaction: (tr, state) => {
					if (!tr.docChanged || tr.getMeta(SECTIONS) || tr.getMeta(FROM_BOOK)) return true;
					if (this.readOnly) return false;
					if (tr.doc.childCount !== state.doc.childCount) return false;
					for (let i = 0; i < tr.doc.childCount; i++) {
						const now = tr.doc.child(i);
						const was = state.doc.child(i);
						if (now === was) continue;
						if (now.attrs.id !== was.attrs.id || this.locked(now.attrs.id)) return false;
					}
					return true;
				},
				props: {
					transformCopied: copied,
					transformPasted: (slice) => intoScene(slice, this.state.schema),
					transformPastedHTML: (html) =>
						cleanHTML(html, { keepImage: this.options.keepImage ?? (() => false) }),
					clipboardTextSerializer: copiedText,
					handleScrollToSelection: () => this.#follow(),
					handleDOMEvents: {
						compositionstart: () => {
							this.#composed = { doc: this.state.doc };
							return false;
						},
						compositionend: () => {
							// The editor reads the last of it a moment later (20 ms).
							setTimeout(() => {
								if (this.#closed || this.composing) return;
								this.settle();
								this.#finishComposed();
							}, 50);
							return false;
						}
					}
				}
			}),
			herePlugin(),
			layersPlugin(composing),
			caretsPlugin(),
			dimPlugin(() => this.#language, composing)
		];
	}

	// Where the cursor is

	/** The section the cursor is in. */
	get here(): string | null {
		return this.#here;
	}

	/** The cursor as a place to come back to. */
	place(): { sectionId: string; offset: number } | null {
		const { $head } = this.state.selection;
		if (!$head.depth) return null;
		return { sectionId: $head.node(1).attrs.id, offset: $head.pos - $head.start(1) };
	}

	#moved() {
		const { $head } = this.state.selection;
		const here = $head.depth ? String($head.node(1).attrs.id) : null;
		this.#sayLater();
		if (here === this.#here) return;
		this.#here = here;
		this.#emit('here', here);
	}

	#sayLater() {
		if (this.#cursorTimer !== undefined) return;
		this.#cursorTimer = setTimeout(() => {
			this.#cursorTimer = undefined;
			this.#say();
		}, 80);
	}
	/** Tells the others where the cursor is. */
	#say() {
		if (this.#closed || this.#held) return;
		if (!this.editor.isFocused) return this.source.setCursor(null);
		const { $anchor, $head } = this.state.selection;
		if (!$head.depth) return this.source.setCursor(null);
		const section = $head.node(1);
		const b = this.#bound.get(section.attrs.id);
		if (!b) return;
		const start = $head.start(1);
		const size = section.content.size;
		// A selection over several sections shows as far as this one goes.
		const from = Math.max(0, Math.min(size, $anchor.pos - start));
		const anchor = toRelative(section, b.frag, from);
		const head = toRelative(section, b.frag, $head.pos - start);
		if (!anchor || !head) return;
		this.source.setCursor({
			sectionId: b.id,
			anchor: Y.relativePositionToJSON(anchor),
			head: Y.relativePositionToJSON(head)
		});
	}

	/** Where everyone else's cursors are on the page. */
	carets(): Caret[] {
		const out: Caret[] = [];
		for (const p of this.source.peers()) {
			if (!p.cursor) continue;
			const at = this.find(p.cursor.sectionId);
			const b = this.#bound.get(p.cursor.sectionId);
			if (!at || !b) continue;
			let anchor: number | null;
			let head: number | null;
			try {
				// From another device, so it may be anything.
				head = fromRelative(at.node, b.frag, Y.createRelativePositionFromJSON(p.cursor.head));
				anchor = fromRelative(at.node, b.frag, Y.createRelativePositionFromJSON(p.cursor.anchor));
			} catch {
				continue;
			}
			if (head === null) continue;
			const start = at.pos + 1;
			out.push({
				id: p.id,
				name: p.name,
				color: p.color,
				anchor: start + (anchor ?? head),
				head: start + head
			});
		}
		return out;
	}
	#shownPeers = '';
	#drawPeers() {
		if (this.#closed || this.composing || this.#held) return;
		const carets = this.carets();
		const key = JSON.stringify([carets, this.state.doc.content.size]);
		if (key === this.#shownPeers) return;
		this.#shownPeers = key;
		this.view.dispatch(this.state.tr.setMeta(caretKey, carets).setMeta('addToHistory', false));
	}

	// The page

	/** Marks lines of the text: what Find found, misspellings. Null takes a layer away. */
	setLayer(name: string, layer: Layer | null) {
		// Find puts its marks away as it closes, which may be after the editor.
		if (this.#closed) return;
		if (layer) this.#layers.set(name, layer);
		else if (!this.#layers.delete(name)) return;
		const meta: LayerMeta = { layers: new Map(this.#layers) };
		if (this.#scroll) meta.near = nearScreen(this.view, this.#scroll.scroller);
		this.view.dispatch(this.state.tr.setMeta(layerKey, meta).setMeta('addToHistory', false));
	}
	/** Asks a layer about the lines on the screen again: its answers changed. */
	refreshLayers() {
		if (this.#closed || !this.#layers.size) return;
		this.view.dispatch(
			this.state.tr
				.setMeta(layerKey, { layers: new Map(this.#layers) } satisfies LayerMeta)
				.setMeta('addToHistory', false)
		);
	}
	#look() {
		if (this.#closed || !this.#layers.size || !this.#scroll || this.composing) return;
		const near = nearScreen(this.view, this.#scroll.scroller);
		const was = layerKey.getState(this.state)?.near;
		if (was && was[0] === near[0] && was[1] === near[1]) return;
		this.view.dispatch(
			this.state.tr.setMeta(layerKey, { near } satisfies LayerMeta).setMeta('addToHistory', false)
		);
	}

	/** Changes how the page looks. The variables themselves are the component's to set. */
	setAppearance(a: Appearance) {
		if (this.#closed) return;
		const was = this.appearance;
		this.appearance = a;
		if (dimKey.getState(this.state)?.dim !== a.dim)
			this.view.dispatch(this.state.tr.setMeta(dimKey, a.dim).setMeta('addToHistory', false));
		if (was.numbers !== a.numbers || was.sceneTitles !== a.sceneTitles) this.layOut();
	}

	/** Keeps the line being written at one height, when asked to. True when it did. */
	#follow(): boolean {
		if (!this.appearance.typewriter || !this.#scroll) return false;
		const { selection } = this.state;
		if (selection instanceof NodeSelection || !selection.empty) return false;
		const line = this.view.coordsAtPos(selection.head);
		const { top, bottom } = windowOf(this.#scroll.scroller);
		const want = top + (bottom - top) * 0.42;
		const delta = (line.top + line.bottom) / 2 - want;
		this.#scroll.by(delta, true);
		return true;
	}

	/** Reads a section and those around it, so it can be gone to. */
	async bring(id: string) {
		if (this.source.doc(id)) return;
		const order = this.#placed.map((p) => p.row.id);
		const i = order.indexOf(id);
		if (i < 0) return;
		this.#near = id;
		await this.source.load(order.slice(Math.max(0, i - BEFORE), i + AFTER));
		this.layOut();
	}

	/** Goes to a section: its heading at the top of the window and the cursor in its text. */
	goTo(id: string, options: { focus?: boolean; offset?: number } = {}): boolean {
		if (this.#closed) return false;
		const row = this.rowOf(id) ?? this.#rows.find((r) => r.headings.some((h) => h.id === id));
		const at = row && this.find(row.id);
		if (!at) return false;
		const start = at.pos + 1;
		const pos = Math.min(start + (options.offset ?? 0), start + at.node.content.size);
		const tr = this.state.tr.setSelection(Selection.near(this.state.doc.resolve(pos)));
		this.view.dispatch(tr);
		if (!this.#scroll) return true;
		if (options.focus !== false) this.view.focus();
		if (options.offset) {
			if (this.view.hasFocus()) this.reveal();
			// Without the focus ProseMirror leaves the page where it is.
			else
				void this.#scroll.toLine(() =>
					this.#closed ? null : this.view.coordsAtPos(this.view.state.selection.head).top
				);
		} else {
			const view = this.#views.get(row.id);
			const heading = view?.dom.querySelector<HTMLElement>(`[data-heading="${CSS.escape(id)}"]`);
			if (view) void this.#scroll.to(heading ?? view.dom);
		}
		return true;
	}

	/** Brings the cursor into the window. */
	reveal() {
		if (this.#closed) return;
		this.view.dispatch(this.state.tr.scrollIntoView());
	}

	// What a section's headings ask for (sectionView.ts)

	canRename(): boolean {
		return !this.readOnly;
	}
	rename(id: string, title: string) {
		this.structure.rename(id, title);
	}
	enter(sectionId: string) {
		const at = this.find(sectionId);
		if (!at || this.#closed) return;
		this.view.dispatch(
			this.state.tr.setSelection(Selection.near(this.state.doc.resolve(at.pos + 1)))
		);
		this.view.focus();
	}
	guess(section: PNode, row: Row | undefined): number {
		const { size, lineHeight, width, paragraphs } = this.appearance;
		const line = size * lineHeight;
		let lines = 0;
		section.forEach((b) => {
			lines += Math.max(1, Math.ceil(b.content.size / width));
			if (paragraphs === 'space') lines += 0.5;
		});
		return lines * line + (row?.headings.length ?? 0) * 110 + (row?.separator ? line * 2 : 0);
	}
	made(view: SectionView) {
		this.#views.set(view.id, view);
	}
	gone(view: SectionView) {
		if (this.#views.get(view.id) === view) this.#views.delete(view.id);
	}

	/** Whether every document says what the page says: the sections where it does not. */
	disagreements(): string[] {
		const bad: string[] = [];
		this.state.doc.forEach((n) => {
			const b = this.#bound.get(n.attrs.id);
			if (!b || !readSection(b.frag, this.state.schema).eq(n.content)) bad.push(n.attrs.id);
		});
		return bad;
	}

	/** Whether the selection goes over more than one section. */
	spans(): boolean {
		return spans(this.state);
	}
}

function holdsText(type: Y.AbstractType<unknown>): boolean {
	for (let item = type._start; item; item = item.right) {
		if (item.deleted) continue;
		if (item.content instanceof Y.ContentString) return true;
		if (item.content instanceof Y.ContentType && holdsText(item.content.type)) return true;
	}
	return false;
}

function childrenOf(node: PNode): PNode[] {
	const out: PNode[] = [];
	node.forEach((n) => out.push(n));
	return out;
}

/** The words a step put in. */
function textOf(step: Step): string {
	const slice = (step as unknown as { slice?: Slice }).slice;
	return slice ? slice.content.textBetween(0, slice.content.size, '\n') : '';
}

/** Of what is there, the most that can stay where it is: the longest run already in order. */
export function inOrder(have: string[], want: string[]): Set<string> {
	const index = new Map(want.map((id, i) => [id, i]));
	const at = have.map((id) => index.get(id)!);
	const ends: number[] = [];
	const before: number[] = [];
	at.forEach((v, i) => {
		let low = 0;
		let high = ends.length;
		while (low < high) {
			const mid = (low + high) >> 1;
			if (at[ends[mid]] < v) low = mid + 1;
			else high = mid;
		}
		before[i] = low ? ends[low - 1] : -1;
		ends[low] = i;
	});
	const out = new Set<string>();
	for (let i = ends.at(-1) ?? -1; i >= 0; i = before[i]) out.add(have[i]);
	return out;
}
