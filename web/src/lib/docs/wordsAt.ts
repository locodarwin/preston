// Goes to where some words are in a note's text, for one opened from search, and
// marks them until the next key or press. The mark is only drawn over the page: the
// document never holds it. Loaded only when a note is opened so.
import type { Node as PMNode } from '@tiptap/pm/model';
import type { EditorView } from '@tiptap/pm/view';
import { bestLine } from '../find/excerpt';
import { foldPlaces } from '../find/fold';
import { firstIn } from '../find/match';
import { revealInFolds } from './folds';

interface Line {
	text: string;
	/** The place in the document of each character, and after the last. */
	at: number[];
	/** Where in it links and code are. */
	apart: [number, number][];
}

/** A document's paragraphs, headings, cells and code, with white space as one space, and so
 * is where a line is broken. */
export function linesOf(doc: PMNode): Line[] {
	const out: Line[] = [];
	doc.descendants((node, start) => {
		if (!node.isTextblock) return true;
		let line: Line = { text: '', at: [], apart: [] };
		let end = start + 1;
		const add = (c: string, pos: number) => {
			end = pos + c.length;
			if (/\s/.test(c)) {
				if (!line.text || line.text.endsWith(' ')) return;
				c = ' ';
			}
			line.text += c;
			line.at.push(pos);
		};
		const close = () => {
			line.at.push(end);
			if (line.text.trim()) out.push(line);
			line = { text: '', at: [], apart: [] };
		};
		node.forEach((child, offset) => {
			const pos = start + 1 + offset;
			if (child.isText) {
				const isApart =
					node.type.spec.code ||
					child.marks.some((m) => m.type.name === 'link' || m.type.name === 'code');
				let from = line.text.length;
				const part = () => {
					if (isApart && line.text.length > from) line.apart.push([from, line.text.length]);
					from = 0;
				};
				for (let i = 0; i < child.text!.length; i++) {
					if (child.text![i] === '\n') {
						part();
						close();
					} else add(child.text![i], pos + i);
				}
				part();
			} else if (child.type.name === 'hardBreak') add(' ', pos);
		});
		close();
		return false;
	});
	return out;
}

/** Where the first of the words is, in the line that has the most of them, as search shows it. */
export function findWords(doc: PMNode, words: string[]): { from: number; to: number } | null {
	const lines = linesOf(doc);
	const folded = lines.map((l) => foldPlaces(l.text));
	const best = bestLine(
		folded.map((f) => f.folded),
		words
	);
	const first = best < 0 ? null : firstIn(folded[best].folded, words);
	if (!first) return null;
	const { from } = folded[best];
	const { at } = lines[best];
	const last = from[first.at + first.length] - 1;
	return { from: at[from[first.at]], to: at[last] + 1 };
}

const NAME = 'found-words';

/** Goes there and marks them; false when they are not in the text, or not yet. */
export function showWords(view: EditorView, words: string[]): boolean {
	const found = findWords(view.state.doc, words);
	if (!found) return false;
	const range = document.createRange();
	const [start, end] = [view.domAtPos(found.from, 1), view.domAtPos(found.to, -1)];
	range.setStart(start.node, start.offset);
	range.setEnd(end.node, end.offset);
	const near = start.node instanceof Element ? start.node : start.node.parentElement;
	revealInFolds(near);
	let moved = false;
	const go = () => !moved && center(range, near);
	go();
	// Once a fold that it is in has opened.
	requestAnimationFrame(() => requestAnimationFrame(go));

	const marks = typeof CSS !== 'undefined' && 'highlights' in CSS ? CSS.highlights : undefined;
	marks?.set(NAME, new Highlight(range));
	const listening = new AbortController();
	const off = () => {
		moved = true;
		marks?.delete(NAME);
		listening.abort();
	};
	// Not the key that opened it.
	setTimeout(() => {
		for (const on of ['keydown', 'pointerdown'])
			addEventListener(on, off, { capture: true, signal: listening.signal });
	});
	addEventListener('wheel', () => (moved = true), { passive: true, signal: listening.signal });
	return true;
}

/** Scrolls what the words are in until they are in the middle of it. */
function center(range: Range, near: Element | null) {
	let box = near?.parentElement;
	while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
	const scroller = box ?? document.scrollingElement;
	const words = range.getBoundingClientRect();
	if (!scroller || !words.height) return;
	const top = box ? box.getBoundingClientRect().top : 0;
	scroller.scrollTop += words.top + words.height / 2 - top - scroller.clientHeight / 2;
}
