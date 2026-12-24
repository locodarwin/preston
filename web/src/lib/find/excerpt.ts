// The words around what a search found in a note, as its results show them.
import { fold, foldPlaces } from './fold';
import { firstIn } from './match';

/** A stretch of a line, marked or not. */
export interface Part {
	text: string;
	hit: boolean;
}

/** The line that has the most of the words in it, the first of those, or -1 when none has any. */
export function bestLine(folded: string[], words: string[]): number {
	let best = -1;
	let most = 0;
	for (let i = 0; i < folded.length && most < words.length; i++) {
		const n = words.filter((w) => folded[i].includes(w)).length;
		if (n > most) [best, most] = [i, n];
	}
	return best;
}

/** How much stands before the first word found, and how much is shown in all. */
const BEFORE = 24;
const LENGTH = 200;

/** A line cut to what is around the first of the words in it, with each of them marked. */
export function around(line: string, words: string[]): Part[] {
	const { folded, from } = foldPlaces(line);
	const first = firstIn(folded, words);
	return cutAround(line, first ? from[first.at] : 0, (start, end) => mark(line, words, start, end));
}

/** A line cut the same way to what is around one place in it, with only that marked. */
export const aroundPlace = (line: string, from: number, to: number): Part[] =>
	cutAround(line, from, (start, end) =>
		[
			{ text: line.slice(start, from), hit: false },
			{ text: line.slice(from, Math.min(to, end)), hit: true },
			{ text: line.slice(to, end), hit: false }
		].filter((p) => p.text)
	);

function cutAround(
	line: string,
	at: number,
	partsOf: (start: number, end: number) => Part[]
): Part[] {
	let start = at;
	if (start <= BEFORE) start = 0;
	else {
		// From the start of a word, if one begins near there.
		const near = line.indexOf(' ', start - BEFORE);
		start = near >= 0 && near < start ? near + 1 : wholeFrom(line, start - BEFORE);
	}
	const end = wholeFrom(line, Math.min(line.length, start + LENGTH));
	const parts = partsOf(start, end);
	if (start > 0) parts.unshift({ text: '…', hit: false });
	if (end < line.length) parts.push({ text: '…', hit: false });
	return parts;
}

/** A line, or what is between two places in it, with each of the words marked. */
export function mark(line: string, words: string[], start = 0, end = line.length): Part[] {
	const { folded, from } = foldPlaces(line);
	const marks: [number, number][] = [];
	for (const w of words)
		for (let at = folded.indexOf(w); at >= 0; at = folded.indexOf(w, at + w.length)) {
			const mark: [number, number] = [from[at], from[at + w.length]];
			if (mark[0] >= end) break;
			if (mark[1] > start) marks.push(mark);
		}
	marks.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
	const parts: Part[] = [];
	let at = start;
	const add = (to: number, hit: boolean) => {
		if (to <= at) return;
		const last = parts.at(-1);
		const text = line.slice(at, to);
		if (last && last.hit === hit) last.text += text;
		else parts.push({ text, hit });
		at = to;
	};
	for (const [a, b] of marks) {
		add(Math.min(a, end), false);
		add(Math.min(b, end), true);
	}
	add(end, false);
	return parts;
}

/** A place in a text, or the one before it when that would cut a character in half. */
const wholeFrom = (line: string, at: number) =>
	(line.charCodeAt(at) & 0xfc00) === 0xdc00 ? at - 1 : at;

/** Those lines, folded. */
export const foldLines = (lines: string[]): string[] => fold(lines.join('\n')).split('\n');
