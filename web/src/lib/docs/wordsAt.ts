// Goes to where some words are in a note's text, for one opened from search, and
// marks them until the next key or press. The mark is only drawn over the page: the
// document never holds it. Loaded only when a note is opened so.
import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { bestLine } from '../find/excerpt';
import { foldPlaces } from '../find/fold';
import { firstIn } from '../find/match';
import { placesIn, saidAt, type Place, type ShownPlace } from '../find/unlinked';
import { revealInFolds } from './folds';

interface Line {
	text: string;
	/** The place in the document of each character, and after the last. */
	at: number[];
	/** Where in it links and code are. */
	apart: [number, number][];
}

interface Span {
	from: number;
	to: number;
}

/** A document's paragraphs, headings, cells and code, with white space as one space, and so
 * is where a line is broken. */
export function linesOf(doc: PMNode): Line[] {
	const out: Line[] = [];
	const { link } = doc.type.schema.marks;
	doc.descendants((node, start, parent) => {
		if (!node.isTextblock) return true;
		// Where the Markdown has a line break in the text as one line.
		const isWhole =
			(node.type.name !== 'paragraph' && !node.type.spec.code) ||
			/^table/.test(parent?.type.name ?? '');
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
			line.text = line.text.trimEnd();
			line.at.length = line.text.length;
			line.at.push(end);
			if (line.text) out.push(line);
			line = { text: '', at: [], apart: [] };
		};
		node.forEach((child, offset) => {
			const pos = start + 1 + offset;
			if (child.isText) {
				// A link cannot be in all of them, such as a fold's title.
				const isApart =
					(link && !node.type.allowsMarkType(link)) ||
					child.marks.some((m) => m.type.name === 'link' || m.type.name === 'code');
				let from = line.text.length;
				const part = () => {
					if (isApart && line.text.length > from) line.apart.push([from, line.text.length]);
					from = 0;
				};
				for (let i = 0; i < child.text!.length; i++) {
					if (child.text![i] === '\n' && !isWhole) {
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
export function findWords(doc: PMNode, words: string[]): Span | null {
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

/** One of the places where some names are, as near as can be told when the text has changed. */
function findPlace(doc: PMNode, { names, nth, count, said }: ShownPlace): Span | null {
	const lines = linesOf(doc);
	const places = placesIn(lines, names);
	const isIt = (p: Place | undefined) => !!p && saidAt(lines, p) === said;
	const same = places.length === count || isIt(places[nth]) ? places[nth] : undefined;
	const place = same ?? places.find(isIt);
	if (!place) return null;
	const { at } = lines[place.line];
	return { from: at[place.from], to: at[place.to - 1] + 1 };
}

/** Where a stretch of a text is after an edit, or null when the edit was in it. */
export function moved(old: PMNode, now: PMNode, { from, to }: Span): Span | null {
	const start = old.content.findDiffStart(now.content);
	const end = start === null ? null : old.content.findDiffEnd(now.content);
	if (start === null || !end || to <= start) return { from, to };
	const over = Math.max(0, start - Math.min(end.a, end.b));
	const by = end.b - end.a;
	return from >= end.a + over ? { from: from + by, to: to + by } : null;
}

const NAME = 'found-words';

/**
 * Goes to the first of the words, or to the one place given of those where they are, and
 * marks it until a key is pressed or something is clicked. False when they are not in the
 * text, or not yet.
 */
export function showWords(editor: Editor, words: string[], place?: ShownPlace): boolean {
	const { doc } = editor.view.state;
	const found = (place && findPlace(doc, place)) || findWords(doc, words);
	if (found) showSpan(editor, found);
	return !!found;
}

/** Goes to a stretch of the text, and marks it until a key is pressed or something is clicked. */
export function showSpan(editor: Editor, span: Span) {
	const { view } = editor;
	let { doc } = view.state;
	let found: Span | null = span;
	const range = document.createRange();
	/** Around the words, in what is drawn of them now. */
	const draw = ({ from, to }: Span) => {
		const [start, end] = [view.domAtPos(from, 1), view.domAtPos(to, -1)];
		range.setStart(start.node, start.offset);
		range.setEnd(end.node, end.offset);
		return start.node instanceof Element ? start.node : start.node.parentElement;
	};
	revealInFolds(draw(found));
	let isLeft = false;
	const go = () => !isLeft && center(range);
	go();
	// Once a fold that it is in has opened.
	requestAnimationFrame(() => requestAnimationFrame(go));

	const marks = typeof CSS !== 'undefined' && 'highlights' in CSS ? CSS.highlights : undefined;
	marks?.set(NAME, new Highlight(range));
	const listening = new AbortController();
	const off = () => {
		isLeft = true;
		marks?.delete(NAME);
		listening.abort();
		editor.off('transaction', follow);
		editor.off('destroy', off);
	};
	// The spell checker, and what someone else writes, draw the words anew.
	const follow = () => {
		const now = view.state.doc;
		if (now !== doc) found = found && moved(doc, now, found);
		doc = now;
		if (found) draw(found);
		else off();
	};
	editor.on('transaction', follow);
	editor.on('destroy', off);
	// Not the key that opened it.
	setTimeout(() => {
		for (const on of ['keydown', 'pointerdown'])
			addEventListener(on, off, { capture: true, signal: listening.signal });
	});
	addEventListener('wheel', () => (isLeft = true), { passive: true, signal: listening.signal });
}

/** Scrolls until a stretch of the text is in the middle, in a fold that opens for it. */
export function goTo(editor: Editor, { from, to }: Span) {
	const { view } = editor;
	const range = document.createRange();
	const draw = () => {
		const [start, end] = [view.domAtPos(from, 1), view.domAtPos(to, -1)];
		range.setStart(start.node, start.offset);
		range.setEnd(end.node, end.offset);
		return start.node instanceof Element ? start.node : start.node.parentElement;
	};
	revealInFolds(draw());
	center(range);
}

/** Scrolls until some words are in the middle: the page, and what they are in that scrolls itself. */
function center(range: Range) {
	const page = document.scrollingElement;
	const at = range.startContainer;
	const inside = at instanceof Element ? at : at.parentElement;
	for (let box = inside; box && box !== document.body; box = box.parentElement) {
		const { overflowX, overflowY } = getComputedStyle(box);
		const words = range.getBoundingClientRect();
		if (!words.height) return;
		const { top, left } = box.getBoundingClientRect();
		if (/auto|scroll/.test(overflowY) && box.scrollHeight > box.clientHeight)
			box.scrollTop += words.top + words.height / 2 - top - box.clientHeight / 2;
		// A long line of code, or a wide table: only when they are not to be seen.
		const [from, to] = [words.left - left, words.right - left];
		if (/auto|scroll/.test(overflowX) && (from < 0 || to > box.clientWidth))
			box.scrollLeft += (from + to) / 2 - box.clientWidth / 2;
	}
	const words = range.getBoundingClientRect();
	if (page && words.height) page.scrollTop += words.top + words.height / 2 - page.clientHeight / 2;
}
