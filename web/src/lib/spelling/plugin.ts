// Marks misspellings in an editor. The marks are decorations, so they are
// never part of the document, of what is copied, or of what others receive.
// Only paragraphs that changed are looked at, those on screen first, in the
// browser's idle time and never while a key press is being handled.

import { closeHistory } from '@tiptap/pm/history';
import type { Node } from '@tiptap/pm/model';
import {
	Plugin,
	PluginKey,
	TextSelection,
	type EditorState,
	type Transaction
} from '@tiptap/pm/state';
import { Mapping, StepMap } from '@tiptap/pm/transform';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import { eachBlock, Findings, type Block, type Mistake, type Range, type Skips } from './blocks.js';
import type { Spelling } from './service.js';

export interface SpellingPluginOptions {
	service: Spelling;
	enabled?: boolean;
	skips?: Skips;
	// Says something to people who use a screen reader (announce.svelte.ts).
	announce?: (message: string) => void;
	// Called just before a word is replaced, for an editor whose undo history
	// is not ProseMirror's own to begin a new step.
	beforeReplace?: (view: EditorView) => void;
}

/** A misspelling in a document. */
export interface Misspelling extends Mistake {
	// The word as it is written there.
	word: string;
}

interface SpellingState {
	enabled: boolean;
	marks: DecorationSet;
	// Parts of the document still to be looked at.
	dirty: readonly Range[];
	// The word being typed, left alone until the cursor leaves it.
	held: Range | null;
	// Words ignored where they stand. Never drawn: they only follow the text.
	ignored: DecorationSet;
	options: SpellingPluginOptions;
	findings: Findings;
}

type Note =
	| { kind: 'checked'; ranges: Range[]; marks: Decoration[]; stale: Decoration[] }
	| { kind: 'again' }
	// The language has no dictionary: nothing can be said about its words.
	| { kind: 'clear' }
	| { kind: 'enable'; enabled: boolean }
	| { kind: 'ignore'; range: Range }
	| { kind: 'release' };

export const spellingKey = new PluginKey<SpellingState>('spelling');

// A wait after the last key press, and the longest that typing puts it off.
const PAUSE = 200;
const LONGEST_PAUSE = 1000;
// How long reading paragraphs may take at a time, in milliseconds.
const SLICE = 4;
// A change this wide is a document put in place of itself, or a very long note
// pasted: what really differs is found by comparing.
const WIDE = 2000;
// Ranges beyond this many are looked at as one.
const MOST_RANGES = 40;
// How many known paragraphs are marked at once, as part of a change.
const MOST_AT_ONCE = 300;

export function spellingPlugin(options: SpellingPluginOptions): Plugin<SpellingState> {
	const { service, skips = {}, enabled = true } = options;
	return new Plugin<SpellingState>({
		key: spellingKey,
		state: {
			init: (_, { doc }) => ({
				enabled,
				marks: DecorationSet.empty,
				dirty: [{ from: 0, to: doc.content.size }],
				held: null,
				ignored: DecorationSet.empty,
				options,
				findings: new Findings(service, skips)
			}),
			apply
		},
		props: {
			// The browser's own checker would mark words this one knows, and some
			// browsers send what they check to a server.
			attributes: { spellcheck: 'false' },
			decorations: (state) => spellingKey.getState(state)!.marks,
			handleDOMEvents: {
				blur(view) {
					if (spellingKey.getState(view.state)?.held) note(view, { kind: 'release' });
					return false;
				}
			}
		},
		view: (view) => new Runner(view)
	});
}

function note(view: EditorView, content: Note) {
	view.dispatch(view.state.tr.setMeta(spellingKey, content).setMeta('addToHistory', false));
}

const markOf = (start: number, { from, to, key }: Mistake) =>
	Decoration.inline(
		start + from,
		start + to,
		{ class: 'misspelled', 'aria-invalid': 'spelling' },
		{ key }
	);

const overlaps = (a: Range, b: Range) => a.from < b.to && a.to > b.from;

function apply(tr: Transaction, before: SpellingState): SpellingState {
	const content = tr.getMeta(spellingKey) as Note | undefined;
	if (!tr.docChanged && !content && !tr.selectionSet) return before;
	const state = { ...before };
	const { doc } = tr;
	if (tr.docChanged) {
		const { mapping, changed } = whatChanged(tr);
		state.marks = state.marks.map(mapping, doc);
		state.ignored = state.ignored.map(mapping, doc);
		state.dirty = state.dirty.map(({ from, to }) => ({
			from: mapping.map(from, -1),
			to: mapping.map(to, 1)
		}));
		if (state.held)
			state.held = { from: mapping.map(state.held.from, -1), to: mapping.map(state.held.to, 1) };
		const { empty, head } = tr.selection;
		if (empty && changed.some(({ from, to }) => from <= head && head <= to)) {
			// Typing went on in another word: the one before is ready to be marked.
			if (state.held) state.dirty = merge([...state.dirty, state.held]);
			state.held = wordAt(doc, head);
		}
		if (state.enabled) state.dirty = merge([...state.dirty, ...restore(state, doc, changed)]);
	}
	if (state.held) {
		const { head } = tr.selection;
		const left = head < state.held.from || head > state.held.to;
		if (left || content?.kind === 'release') {
			state.dirty = merge([...state.dirty, state.held]);
			state.held = null;
		} else if (tr.docChanged) {
			const { held } = state;
			const under = state.marks.find(held.from, held.to).filter((mark) => overlaps(mark, held));
			if (under.length > 0) state.marks = state.marks.remove(under);
		}
	}
	const all = [{ from: 0, to: doc.content.size }];
	switch (content?.kind) {
		case 'checked':
			state.marks = state.marks.remove(content.stale).add(doc, content.marks);
			state.dirty = cut(state.dirty, content.ranges);
			break;
		case 'again':
			// The marks stay until each paragraph has been looked at again.
			state.dirty = all;
			break;
		case 'clear':
			state.marks = DecorationSet.empty;
			break;
		case 'enable':
			state.enabled = content.enabled;
			state.dirty = all;
			if (!content.enabled) state.marks = DecorationSet.empty;
			break;
		case 'ignore': {
			const { range } = content;
			state.marks = state.marks.remove(
				state.marks.find(range.from, range.to).filter((mark) => overlaps(mark, range))
			);
			state.ignored = state.ignored.add(doc, [Decoration.inline(range.from, range.to, {})]);
		}
	}
	return state;
}

/** Where a transaction changed the document, and how to follow places through it. */
function whatChanged(tr: Transaction): { mapping: Mapping; changed: Range[] } {
	const changed: Range[] = [];
	let wide = false;
	tr.mapping.maps.forEach((map, i) => {
		const after = tr.mapping.slice(i + 1);
		map.forEach((oldFrom, oldTo, from, to) => {
			wide ||= oldTo - oldFrom > WIDE;
			changed.push({ from: after.map(from, -1), to: after.map(to, 1) });
		});
	});
	if (!wide) return { mapping: tr.mapping, changed };
	// Live documents write a remote edit by replacing everything with itself.
	const start = tr.before.content.findDiffStart(tr.doc.content);
	const end = tr.before.content.findDiffEnd(tr.doc.content);
	if (start === null || !end) return { mapping: new Mapping(), changed: [] };
	// Text that repeats can make the two ends pass each other.
	const over = Math.max(0, start - Math.min(end.a, end.b));
	const map = new StepMap([start, end.a + over - start, end.b + over - start]);
	return { mapping: new Mapping([map]), changed: [{ from: start, to: end.b + over }] };
}

/**
 * Marks the paragraphs of a change that are known already, as after an undo
 * or a move, and gives back what is left to look at.
 */
function restore(state: SpellingState, doc: Node, changed: Range[]): Range[] {
	const left: Range[] = [];
	const marks: Decoration[] = [];
	const stale: Decoration[] = [];
	let count = 0;
	for (const range of merge(changed)) {
		let unknown: Range | null = null;
		eachBlock(doc, range, state.options.skips ?? {}, (block) => {
			const { start, node } = block;
			if (++count > MOST_AT_ONCE) {
				unknown = { from: unknown ? (unknown as Range).from : start, to: range.to };
				return false;
			}
			if (state.findings.of(node)) {
				const wanted = compare(state, block);
				marks.push(...wanted.marks);
				stale.push(...wanted.stale);
			} else {
				const end = start + node.content.size;
				unknown = { from: unknown ? (unknown as Range).from : start, to: end };
			}
		});
		if (unknown) left.push(unknown);
	}
	if (stale.length > 0) state.marks = state.marks.remove(stale);
	if (marks.length > 0) state.marks = state.marks.add(doc, marks);
	return left;
}

/** The marks a known paragraph lacks, and those it should not have. */
function compare(state: SpellingState, { node, start }: Block) {
	const end = start + node.content.size;
	const present = state.marks.find(start, end);
	const wanted = (state.findings.of(node) ?? [])
		.map((mistake) => markOf(start, mistake))
		.filter(
			(mark) =>
				!(state.held && overlaps(mark, state.held)) &&
				!state.ignored.find(mark.from, mark.to).some((one) => overlaps(one, mark))
		);
	const same = (a: Decoration, b: Decoration) =>
		a.from === b.from && a.to === b.to && a.spec.key === b.spec.key;
	return {
		marks: wanted.filter((mark) => !present.some((other) => same(mark, other))),
		stale: present.filter((mark) => !wanted.some((other) => same(mark, other)))
	};
}

const PART_OF_WORD = /[\p{L}\p{M}\p{N}'’‘ʼ‐‑-]/u;

/** The word around a place, so far as it has been typed. */
function wordAt(doc: Node, pos: number): Range | null {
	const $pos = doc.resolve(pos);
	if (!$pos.parent.isTextblock) return null;
	const text = $pos.parent.textBetween(0, $pos.parent.content.size, undefined, '\uFFFC');
	const start = $pos.start();
	let from = $pos.parentOffset;
	let to = from;
	while (from > 0 && PART_OF_WORD.test(text[from - 1])) from--;
	while (to < text.length && PART_OF_WORD.test(text[to])) to++;
	return from < to ? { from: start + from, to: start + to } : null;
}

/** Ranges in order, with those that meet made one. */
function merge(ranges: readonly Range[]): Range[] {
	const out: Range[] = [];
	for (const range of [...ranges].sort((a, b) => a.from - b.from)) {
		const last = out.at(-1);
		if (last && range.from <= last.to) last.to = Math.max(last.to, range.to);
		else out.push({ ...range });
	}
	return out.length > MOST_RANGES ? [{ from: out[0].from, to: out.at(-1)!.to }] : out;
}

function cut(ranges: readonly Range[], away: readonly Range[]): Range[] {
	let left = [...ranges];
	for (const hole of away)
		left = left.flatMap((range) => {
			if (hole.to < range.from || hole.from > range.to) return [range];
			const parts: Range[] = [];
			if (range.from < hole.from) parts.push({ from: range.from, to: hole.from });
			if (range.to > hole.to) parts.push({ from: hole.to, to: range.to });
			return parts;
		});
	return left;
}

/** Looks at what is left to look at, a little at a time. */
class Runner {
	#view: EditorView;
	#timer: ReturnType<typeof setTimeout> | undefined;
	#idle: number | undefined;
	#lastEdit = 0;
	#firstEdit = 0;
	#busy = false;
	#closed = false;
	// Paragraphs marked at a time: fewer when drawing them takes long.
	#batch = 40;
	#onScreen: Range | null = null;
	#moved = true;
	#unsubscribe: () => void;
	#service: Spelling;
	#version: number;

	constructor(view: EditorView) {
		this.#view = view;
		this.#service = spellingKey.getState(view.state)!.options.service;
		this.#version = this.#service.version;
		this.#unsubscribe = this.#service.subscribe(() => this.#changed());
		window.addEventListener('scroll', this.#scrolled, { capture: true, passive: true });
		window.addEventListener('resize', this.#scrolled, { passive: true });
		this.#later();
	}

	update(view: EditorView, before: EditorState) {
		if (view.state.doc !== before.doc) {
			this.#lastEdit = performance.now();
			this.#firstEdit ||= this.#lastEdit;
		}
		if (spellingKey.getState(view.state)!.dirty !== spellingKey.getState(before)?.dirty)
			this.#later();
	}

	destroy() {
		this.#closed = true;
		this.#unsubscribe();
		clearTimeout(this.#timer);
		if (this.#idle !== undefined) cancelIdleCallback(this.#idle);
		window.removeEventListener('scroll', this.#scrolled, { capture: true });
		window.removeEventListener('resize', this.#scrolled);
	}

	#scrolled = () => {
		this.#moved = true;
	};

	/** The language or a list changed, or the dictionary is ready. */
	#changed() {
		if (this.#closed || this.#version === this.#service.version) return;
		this.#version = this.#service.version;
		this.#moved = true;
		// Not from inside whatever changed it, which may be an editor's update.
		queueMicrotask(() => {
			if (!this.#closed) note(this.#view, { kind: 'again' });
		});
	}

	/** Goes on when the browser has nothing better to do and nobody is typing. */
	#later() {
		if (this.#closed || this.#busy || this.#timer !== undefined || this.#idle !== undefined) return;
		const now = performance.now();
		const wait = this.#lastEdit
			? Math.min(this.#lastEdit + PAUSE, this.#firstEdit + LONGEST_PAUSE) - now
			: 0;
		if (wait > 0) {
			this.#timer = setTimeout(() => {
				this.#timer = undefined;
				this.#later();
			}, wait);
		} else if (typeof requestIdleCallback === 'function') {
			this.#idle = requestIdleCallback(
				() => {
					this.#idle = undefined;
					this.#go();
				},
				{ timeout: LONGEST_PAUSE }
			);
		} else {
			// Safari, and the desktop app on Linux.
			this.#timer = setTimeout(() => {
				this.#timer = undefined;
				this.#go();
			}, 16);
		}
	}

	#go() {
		const view = this.#view;
		if (this.#closed || view.isDestroyed) return;
		const state = spellingKey.getState(view.state);
		if (!state?.enabled) return;
		if (this.#service.status !== 'ready') {
			const loading = this.#service.status === 'loading';
			if (!loading && state.marks !== DecorationSet.empty) note(view, { kind: 'clear' });
			return;
		}
		if (state.dirty.length === 0) return;
		// Changing the note under an input method would end what it is composing.
		if (view.composing) {
			this.#lastEdit = this.#firstEdit = performance.now();
			this.#later();
			return;
		}
		this.#firstEdit = 0;

		const { doc } = view.state;
		const size = state.dirty.reduce((sum, { from, to }) => sum + to - from, 0);
		const wanted = this.#target(state, size);
		const known: Block[] = [];
		const unread: ReturnType<Findings['read']>[] = [];
		const seen: Range[] = [];
		const began = performance.now();
		let stopped = false;
		for (const range of wanted) {
			if (stopped) break;
			let end = range.from;
			eachBlock(doc, range, state.options.skips ?? {}, (block) => {
				if (performance.now() - began > SLICE || known.length >= this.#batch) {
					stopped = true;
					return false;
				}
				if (state.findings.of(block.node)) known.push(block);
				else unread.push(state.findings.read(block.node));
				end = block.start + block.node.content.size;
			});
			seen.push({ from: range.from, to: stopped ? end : range.to });
		}
		if (unread.length > 0) {
			this.#busy = true;
			void state.findings.find(unread).then(() => {
				this.#busy = false;
				this.#later();
			});
			return;
		}
		const marks: Decoration[] = [];
		const stale: Decoration[] = [];
		for (const block of known) {
			const found = compare(state, block);
			marks.push(...found.marks);
			stale.push(...found.stale);
		}
		// A paragraph with nothing new to show is not worth drawing the note for.
		if (marks.length + stale.length > 0 || stopped || size > WIDE) {
			const from = performance.now();
			note(view, { kind: 'checked', ranges: seen, marks, stale });
			const took = performance.now() - from;
			if (took > 8) this.#batch = Math.max(5, Math.floor(this.#batch / 2));
			else if (took < 4) this.#batch = Math.min(400, Math.ceil(this.#batch * 1.5));
		}
	}

	/** What to look at next: what is on screen, and then the rest in order. */
	#target(state: SpellingState, size: number): readonly Range[] {
		if (size <= WIDE) return state.dirty;
		if (this.#moved) {
			this.#moved = false;
			this.#onScreen = this.#visible();
		}
		const screen = this.#onScreen;
		if (!screen) return state.dirty;
		const near = state.dirty
			.map(({ from, to }) => ({
				from: Math.max(from, screen.from),
				to: Math.min(to, screen.to)
			}))
			.filter(({ from, to }) => from < to);
		if (near.length > 0) return near;
		this.#onScreen = null;
		return state.dirty;
	}

	#visible(): Range | null {
		const view = this.#view;
		const box = view.dom.getBoundingClientRect();
		const top = Math.max(0, box.top);
		const bottom = Math.min(window.innerHeight, box.bottom);
		if (bottom <= top) return null;
		const left = Math.min(Math.max(box.left + box.width / 2, 1), window.innerWidth - 1);
		let range: Range | null = null;
		// The edges may be under a toolbar, so several heights are asked about.
		for (const part of [0.01, 0.2, 0.4, 0.6, 0.8, 0.99]) {
			const pos = view.posAtCoords({ left, top: top + (bottom - top) * part })?.pos;
			if (pos === undefined) continue;
			range = range
				? { from: Math.min(range.from, pos), to: Math.max(range.to, pos) }
				: { from: pos, to: pos + 1 };
		}
		if (!range) return null;
		// Whole paragraphs, so the same ones are not looked at twice.
		const { doc } = view.state;
		const $from = doc.resolve(range.from);
		const $to = doc.resolve(Math.min(range.to, doc.content.size));
		return {
			from: $from.parent.isTextblock ? $from.before() : range.from,
			to: $to.parent.isTextblock ? $to.after() : range.to
		};
	}
}

/** Turns checking on or off for one editor. */
export function setSpellingEnabled(view: EditorView, enabled: boolean) {
	if (spellingKey.getState(view.state)?.enabled !== enabled)
		note(view, { kind: 'enable', enabled });
}

/** The misspelling at a place in the document, for a context menu. */
export function misspellingAt(state: EditorState, pos: number): Misspelling | null {
	const mark = spellingKey.getState(state)?.marks.find(pos, pos)[0];
	if (!mark) return null;
	const { from, to } = mark;
	return { from, to, key: mark.spec.key, word: state.doc.textBetween(from, to) };
}

/** Better spellings for a misspelling, the best first. */
export function suggestionsFor(
	view: EditorView,
	{ key }: Pick<Misspelling, 'key'>,
	limits?: { most?: number; milliseconds?: number }
): Promise<string[]> {
	const service = spellingKey.getState(view.state)?.options.service;
	return service ? service.suggest(key, limits) : Promise.resolve([]);
}

/** Puts a word in a misspelling's place, as one step to undo. False when the text has changed. */
export function replaceMisspelling(view: EditorView, wrong: Misspelling, word: string): boolean {
	const { state } = view;
	if (!isStill(state, wrong)) return false;
	const { parent } = state.doc.resolve(wrong.from);
	const text = straight(parent, wrong) ? word : word.replaceAll("'", '’');
	spellingKey.getState(state)?.options.beforeReplace?.(view);
	const tr = closeHistory(state.tr.insertText(text, wrong.from, wrong.to));
	tr.setSelection(TextSelection.create(tr.doc, wrong.from + text.length));
	view.dispatch(tr.scrollIntoView());
	// What is typed next is a step of its own.
	view.dispatch(closeHistory(view.state.tr));
	return true;
}

/** Leaves a word alone where it stands, until the document is closed. */
export function ignoreHere(view: EditorView, wrong: Misspelling): boolean {
	if (!isStill(view.state, wrong)) return false;
	note(view, { kind: 'ignore', range: { from: wrong.from, to: wrong.to } });
	return true;
}

const isStill = ({ doc }: EditorState, { from, to, word }: Misspelling) =>
	to <= doc.content.size && doc.textBetween(from, to) === word;

/** Whether apostrophes are typed straight here: as in the word, or else its paragraph. */
function straight(parent: Node, { word }: Misspelling): boolean {
	const near = /['’]/.exec(word) ?? /\p{L}(['’])\p{L}/u.exec(parent.textContent);
	return near !== null && near[0].includes("'");
}

/**
 * Selects the next misspelling after the selection, or the one before it, and
 * says what it is. It goes on from the other end of the document when it has
 * to, and looks at paragraphs nobody has looked at yet.
 */
export async function goToMisspelling(
	view: EditorView,
	direction: 'next' | 'previous' = 'next'
): Promise<Misspelling | null> {
	const state = spellingKey.getState(view.state);
	if (!state) return null;
	const { announce, service } = state.options;
	if (!state.enabled) {
		announce?.('Spell check is off');
		return null;
	}
	if (service.status !== 'ready') {
		announce?.(
			service.status === 'no-dictionary'
				? 'No spelling dictionary for this language'
				: 'Spell check is not ready'
		);
		return null;
	}
	const wasIn = view.hasFocus();
	// Someone may type, or an edit arrive, while paragraphs are looked at.
	for (let tries = 0; tries < 5; tries++) {
		const { doc } = view.state;
		const found = await search(view, direction);
		if (view.isDestroyed) return null;
		// They have gone on to something else, and are not to be fetched back.
		if (wasIn && !view.hasFocus()) return null;
		if (view.state.doc !== doc) continue;
		if (!found) {
			announce?.('No misspellings');
			return null;
		}
		const { wrong, wrapped } = found;
		const selection = TextSelection.create(doc, wrong.from, wrong.to);
		view.dispatch(view.state.tr.setSelection(selection).scrollIntoView());
		view.focus();
		const from = direction === 'next' ? 'the beginning' : 'the end';
		announce?.(`Misspelled: ${wrong.word}` + (wrapped ? `. Continued from ${from}` : ''));
		return wrong;
	}
	return null;
}

async function search(
	view: EditorView,
	direction: 'next' | 'previous'
): Promise<{ wrong: Misspelling; wrapped: boolean } | null> {
	const { doc, selection } = view.state;
	const state = spellingKey.getState(view.state)!;
	const forward = direction === 'next';
	const place = forward ? selection.to : selection.from;
	const blocks: Block[] = [];
	eachBlock(doc, { from: 0, to: doc.content.size }, state.options.skips ?? {}, (block) => {
		blocks.push(block);
	});
	if (!forward) blocks.reverse();
	const isPast = ({ from, to }: Range) => (forward ? from >= place : to <= place);
	// The paragraph with the cursor comes twice: what is past the cursor in it
	// first, and the rest of it at the very end.
	const at = blocks.findIndex(({ node, start }) =>
		forward ? start + node.content.size >= place : start <= place
	);
	const first = at < 0 ? blocks.length : at;
	const order = [...blocks.slice(first), ...blocks.slice(0, first + 1)];
	for (let i = 0; i < order.length; i++) {
		if (!state.findings.of(order[i].node)) {
			const unread = order.slice(i, i + 60).filter(({ node }) => !state.findings.of(node));
			if (!(await state.findings.find(unread.map(({ node }) => state.findings.read(node)))))
				return null;
			if (view.isDestroyed || view.state.doc !== doc) return null;
		}
		const wrapped = i >= blocks.length - first;
		const { ignored } = spellingKey.getState(view.state)!;
		const { start, node } = order[i];
		const mistakes = state.findings
			.of(node)!
			.map(({ from, to, key }) => ({ from: start + from, to: start + to, key }))
			.filter((one) => wrapped || isPast(one))
			.filter((one) => !ignored.find(one.from, one.to).some((other) => overlaps(one, other)));
		const wrong = forward ? mistakes[0] : mistakes.at(-1);
		if (wrong) return { wrong: { ...wrong, word: doc.textBetween(wrong.from, wrong.to) }, wrapped };
	}
	return null;
}
