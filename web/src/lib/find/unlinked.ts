// Where a note's name, or another of its names, stands in a text without a link to it.
// The same is asked of the Markdown that a device keeps of each note, to show where, and
// of the live document, to put the link there (linkNames.ts).
import { APART, eachLine, noteName, squeeze, titled, type Named } from '../noteName';
import { aroundPlace } from './excerpt';
import { fold, foldPlaces } from './fold';

/** A line of a text, and where in it links and code are, which are left alone. */
export interface Line {
	text: string;
	apart: [number, number][];
}

/** A name in a line. */
export interface Place {
	line: number;
	from: number;
	to: number;
}

/** A name shorter than this is in every text. One of these signs says as much as a syllable. */
const LEAST = 3;
const NO_SPACES = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}]/u;
const LETTER = /[\p{L}\p{N}\p{M}]/u;

/** The names a note is looked for by, folded, the longest first. */
export function namesToFind(note: Named & { aliases: string[] }): string[] {
	const names = [noteName(titled(note, true), note.body), ...note.aliases.map(squeeze)].map(fold);
	return [...new Set(names)]
		.filter((n) => LETTER.test(n) && [...n].length >= (NO_SPACES.test(n) ? 2 : LEAST))
		.sort((a, b) => b.length - a.length);
}

/** The lines of a Markdown text but for its blocks of code, and each paragraph of a cell as one. */
export function linesApart(body: string): Line[] {
	const out: Line[] = [];
	eachLine(body, { apart: true, whole: true }, (words) => {
		let line: Line = { text: '', apart: [] };
		let from = -1;
		const close = () => {
			line.text = line.text.trimEnd();
			if (line.text) out.push(line);
			line = { text: '', apart: [] };
		};
		for (const c of squeeze(words)) {
			if (c === APART.edge) close();
			else if (c === APART.from) from = line.text.length;
			else if (c === APART.to) {
				if (from >= 0 && from < line.text.length) line.apart.push([from, line.text.length]);
				from = -1;
			} else if (c !== ' ' || (line.text && !line.text.endsWith(' '))) line.text += c;
		}
		close();
	});
	return out;
}

/** Said of a place that is not linked, for its words are not those that were shown. */
export const MOVED_ON = 'This text has changed since. Try again.';

/** One of the places of some names, as it is shown: which of how many, and what it says around it. */
export interface ShownPlace {
	names: string[];
	nth: number;
	count: number;
	said: string;
}

/** What is shown of a place: the words around it. */
export const saidAt = (lines: Line[], { line, from, to }: Place): string =>
	aroundPlace(lines[line].text, from, to)
		.map((p) => p.text)
		.join('');

/** Whether a word can begin or end between two characters. */
const isEdge = (before: string | undefined, after: string | undefined) =>
	!before ||
	!after ||
	!LETTER.test(before) ||
	!LETTER.test(after) ||
	NO_SPACES.test(before) ||
	NO_SPACES.test(after);

/** The names in some lines, as whole words and outside links and code, in their order. */
export function placesIn(lines: Line[], names: string[]): Place[] {
	const out: Place[] = [];
	lines.forEach(({ text, apart }, line) => {
		const plain = fold(text);
		if (!names.some((n) => plain.includes(n))) return;
		const { folded, from } = foldPlaces(text);
		const taken: [number, number][] = [...apart];
		const here: Place[] = [];
		for (const name of names)
			for (let at = folded.indexOf(name); at >= 0; at = folded.indexOf(name, at + 1)) {
				const place = { line, from: from[at], to: from[at + name.length] };
				const end = at + name.length;
				if (taken.some(([a, b]) => a < place.to && b > place.from)) continue;
				// Not a letter that folds to two cut in half.
				if (from[end - 1] === place.to || (at > 0 && from[at - 1] === place.from)) continue;
				if (!isEdge(charBefore(folded, at), charAt(folded, at))) continue;
				if (!isEdge(charBefore(folded, end), charAt(folded, end))) continue;
				taken.push([place.from, place.to]);
				here.push(place);
			}
		out.push(...here.sort((a, b) => a.from - b.from));
	});
	return out;
}

/** The whole character at a place, or before it. */
const charAt = (s: string, i: number): string | undefined =>
	i < s.length ? String.fromCodePoint(s.codePointAt(i)!) : undefined;
const charBefore = (s: string, i: number): string | undefined =>
	i > 0 ? charAt(s, i - ((s.charCodeAt(i - 1) & 0xfc00) === 0xdc00 && i > 1 ? 2 : 1)) : undefined;
