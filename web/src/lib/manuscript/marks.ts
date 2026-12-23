// What is drawn over the text and is not in it: the section the cursor is in,
// what Find found, other people's cursors, and the paragraph or sentence that
// stays bright while the rest is dimmed. Each follows the text as it changes
// and is worked out again only where it did, and nothing is redrawn in a line
// someone is composing in (an accent, a Japanese word), which would break it off.
import type { Node as PNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import type { Range } from './search';

/** The part of the document a transaction changed, as it is after it; null for none. */
export function changedIn(tr: Transaction): [number, number] | null {
	let from = Infinity;
	let to = -1;
	for (const map of tr.mapping.maps) {
		if (to >= 0) {
			from = map.map(from, -1);
			to = map.map(to, 1);
		}
		map.forEach((_a, _b, start, end) => {
			from = Math.min(from, start);
			to = Math.max(to, end);
		});
	}
	return to < 0 ? null : [from, Math.min(to, tr.doc.content.size)];
}

/**
 * The sections the cursor and the selection's other end are in are always
 * drawn (manuscript.css skips the others while they are off the screen):
 * WebKit loses what is typed into one it is skipping.
 */
export function herePlugin() {
	const draw = (s: EditorState) => {
		const at = new Set<number>();
		for (const p of [s.selection.$anchor, s.selection.$head]) if (p.depth) at.add(p.before(1));
		return DecorationSet.create(
			s.doc,
			[...at].map((p) => Decoration.node(p, p + s.doc.nodeAt(p)!.nodeSize, { class: 'here' }))
		);
	};
	return new Plugin({ props: { decorations: draw } });
}

/** Marks in the text: matches, misspellings, names. Asked of each line near the screen. */
export interface Layer {
	class: string;
	/** Where in a line (a paragraph or heading) to mark. Must be quick: remember the answer by node. */
	ranges(line: PNode, sectionId: string): readonly (Range & { class?: string })[];
}

interface LayerState {
	layers: ReadonlyMap<string, Layer>;
	/** The sections near the screen, by position. */
	near: [number, number];
	set: DecorationSet;
	/** Lines changed while composing wait here to be looked at again. */
	stale: boolean;
}

export type LayerMeta = { layers?: ReadonlyMap<string, Layer>; near?: [number, number] };
export const layerKey = new PluginKey<LayerState>('manuscriptLayers');

function markLines(doc: PNode, layers: ReadonlyMap<string, Layer>, from: number, to: number) {
	const out: Decoration[] = [];
	if (!layers.size) return out;
	doc.nodesBetween(from, Math.min(to, doc.content.size), (n, pos) => {
		if (!n.isTextblock) return true;
		const id = String(doc.resolve(pos).node(1)?.attrs.id ?? '');
		for (const layer of layers.values())
			for (const r of layer.ranges(n, id))
				out.push(
					Decoration.inline(pos + 1 + r.from, pos + 1 + r.to, { class: r.class ?? layer.class })
				);
		return false;
	});
	return out;
}

export function layersPlugin(isComposing: () => boolean) {
	const whole = (doc: PNode, v: Omit<LayerState, 'set' | 'stale'>): LayerState => ({
		...v,
		set: DecorationSet.create(doc, markLines(doc, v.layers, ...v.near)),
		stale: false
	});
	return new Plugin<LayerState>({
		key: layerKey,
		state: {
			init: () => ({ layers: new Map(), near: [0, 0], set: DecorationSet.empty, stale: false }),
			apply(tr, v) {
				const meta = tr.getMeta(layerKey) as LayerMeta | undefined;
				if (meta) return whole(tr.doc, { ...v, ...meta });
				if (!v.layers.size) {
					if (!tr.docChanged) return v;
					return { ...v, near: [tr.mapping.map(v.near[0], -1), tr.mapping.map(v.near[1])] };
				}
				const composing = isComposing();
				if (!tr.docChanged) return v.stale && !composing ? whole(tr.doc, v) : v;
				const near: [number, number] = [
					tr.mapping.map(v.near[0], -1),
					tr.mapping.map(v.near[1], 1)
				];
				let set = v.set.map(tr.mapping, tr.doc);
				if (composing) return { ...v, near, set, stale: true };
				if (v.stale) return whole(tr.doc, { ...v, near });
				const changed = changedIn(tr);
				if (changed && changed[1] >= near[0] && changed[0] <= near[1]) {
					const $from = tr.doc.resolve(changed[0]);
					const $to = tr.doc.resolve(changed[1]);
					const from = Math.max(near[0], $from.depth > 1 ? $from.before(2) : changed[0]);
					const to = Math.min(near[1], $to.depth > 1 ? $to.after(2) : changed[1]);
					if (to > from)
						set = set.remove(set.find(from, to)).add(tr.doc, markLines(tr.doc, v.layers, from, to));
				}
				return { ...v, near, set };
			}
		},
		props: { decorations: (s) => layerKey.getState(s)?.set }
	});
}

/** Someone else's cursor, where it is now. */
export interface Caret {
	id: string;
	name: string;
	color: string;
	anchor: number;
	head: number;
}

export const caretKey = new PluginKey<DecorationSet>('manuscriptCarets');

function drawCaret(c: Caret): HTMLElement {
	const el = document.createElement('span');
	el.className = 'peer-caret';
	// A name in the middle of the text would be read as if typed.
	el.setAttribute('aria-hidden', 'true');
	el.style.setProperty('--peer', `var(--palette-${c.color}, var(--accent))`);
	const name = document.createElement('span');
	name.className = 'peer-name';
	// Drawn by the style sheet: a click beside a name that is text can put the
	// browser's cursor in it, and what is typed then goes nowhere.
	name.dataset.name = c.name;
	el.append(name);
	return el;
}

export function caretsPlugin() {
	return new Plugin<DecorationSet>({
		key: caretKey,
		state: {
			init: () => DecorationSet.empty,
			apply(tr, set) {
				const carets = tr.getMeta(caretKey) as Caret[] | undefined;
				if (!carets) return tr.docChanged ? set.map(tr.mapping, tr.doc) : set;
				const size = tr.doc.content.size;
				return DecorationSet.create(
					tr.doc,
					carets.flatMap((c) => {
						if (c.head > size || c.anchor > size) return [];
						const widget = Decoration.widget(c.head, () => drawCaret(c), {
							key: `${c.id} ${c.color} ${c.name}`,
							side: 10,
							ignoreSelection: true
						});
						if (c.anchor === c.head) return [widget];
						return [
							widget,
							Decoration.inline(Math.min(c.anchor, c.head), Math.max(c.anchor, c.head), {
								class: 'peer-selection',
								style: `--peer: var(--palette-${c.color}-soft, var(--accent-soft))`
							})
						];
					})
				);
			}
		},
		props: { decorations: (s) => caretKey.getState(s) }
	});
}

export type Dim = 'off' | 'paragraph' | 'sentence';
export const dimKey = new PluginKey<{ dim: Dim; set: DecorationSet }>('manuscriptDim');

let segmenter: { language: string; of: Intl.Segmenter } | null = null;

/** The sentence a place in a line is in. */
export function sentenceAt(line: string, at: number, language: string): Range {
	if (typeof Intl === 'undefined' || !('Segmenter' in Intl)) return { from: 0, to: line.length };
	if (segmenter?.language !== language) {
		let of: Intl.Segmenter;
		try {
			of = new Intl.Segmenter(language, { granularity: 'sentence' });
		} catch {
			of = new Intl.Segmenter('en', { granularity: 'sentence' });
		}
		segmenter = { language, of };
	}
	let last: Range = { from: 0, to: line.length };
	for (const s of segmenter.of.segment(line)) {
		last = { from: s.index, to: s.index + s.segment.length };
		// Between two sentences, the one before: it is what was just written.
		if (at <= last.to) {
			const rest = s.segment.length - s.segment.trimEnd().length;
			if (at < last.to || !rest || last.to === line.length) return last;
		}
	}
	return last;
}

/** Whether what was just typed is inside a sentence, nowhere near where one ends. */
function goesOn(s: EditorState): boolean {
	const { $head, empty } = s.selection;
	if (!empty || $head.parentOffset < 5) return false;
	const typed = $head.parent.textBetween($head.parentOffset - 5, $head.parentOffset, ' ', '.');
	return /^[\p{L}\p{N} ,;-]*$/u.test(typed);
}

export function dimPlugin(language: () => string, isComposing: () => boolean) {
	const draw = (s: EditorState, dim: Dim): DecorationSet => {
		const { $head } = s.selection;
		if (dim === 'off' || !$head.parent.isTextblock) return DecorationSet.empty;
		const at = $head.before();
		if (dim === 'paragraph')
			return DecorationSet.create(s.doc, [
				Decoration.node(at, $head.after(), { class: 'ms-bright' })
			]);
		const line = $head.parent.textBetween(0, $head.parent.content.size, undefined, '\ufffc');
		if (!line)
			return DecorationSet.create(s.doc, [
				Decoration.node(at, $head.after(), { class: 'ms-bright' })
			]);
		const r = sentenceAt(line, $head.parentOffset, language());
		return DecorationSet.create(s.doc, [
			Decoration.inline(
				at + 1 + r.from,
				at + 1 + r.to,
				{ class: 'ms-bright' },
				{ inclusiveEnd: true }
			)
		]);
	};
	return new Plugin<{ dim: Dim; set: DecorationSet }>({
		key: dimKey,
		state: {
			init: () => ({ dim: 'off' as Dim, set: DecorationSet.empty }),
			apply(tr, v, _old, state) {
				const dim = (tr.getMeta(dimKey) as Dim | undefined) ?? v.dim;
				if (dim === 'off') return v.dim === 'off' ? v : { dim, set: DecorationSet.empty };
				if (isComposing() && dim === v.dim) return { dim, set: v.set.map(tr.mapping, tr.doc) };
				if (dim === v.dim && !tr.docChanged && !tr.selectionSet) return v;
				if (dim === v.dim && dim === 'sentence' && tr.docChanged && goesOn(state)) {
					const set = v.set.map(tr.mapping, tr.doc);
					const { head } = state.selection;
					if (set.find(head, head).length) return { dim, set };
				}
				return { dim, set: draw(state, dim) };
			}
		},
		props: { decorations: (s) => dimKey.getState(s)?.set }
	});
}

/** The positions of the sections from a screen above the window to one below it. */
export function nearScreen(view: EditorView, scroller: HTMLElement): [number, number] {
	const sections = view.dom.children;
	const n = Math.min(sections.length, view.state.doc.childCount);
	if (!n) return [0, 0];
	const box = scroller.getBoundingClientRect();
	const top = box.top - box.height;
	const bottom = box.bottom + box.height;
	let a = 0;
	let b = n - 1;
	while (a < b) {
		const m = (a + b) >> 1;
		if (sections[m].getBoundingClientRect().bottom < top) a = m + 1;
		else b = m;
	}
	let last = a;
	while (last < n - 1 && sections[last].getBoundingClientRect().bottom < bottom) last++;
	let from = 0;
	let to = 0;
	view.state.doc.forEach((node, pos, i) => {
		if (i === a) from = pos;
		if (i === last) to = pos + node.nodeSize;
	});
	return [from, to];
}
