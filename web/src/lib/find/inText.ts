// Finding words in a line of text as they are written, for Find and replace: what is asked
// for as a regular expression, and where it is. Search across the notes looks another way
// (match.ts): by the beginnings of words, in any order.

export interface Query {
	text: string;
	matchCase: boolean;
	wholeWord: boolean;
}

/** Where a match is in its line, in characters. */
export interface Range {
	from: number;
	to: number;
}

const WORD = '[\\p{L}\\p{N}\\p{M}_]';

/** What to look for; null when that is nothing. Straight quotes find curly ones, and a space any space in the line. */
export function compile({ text, matchCase, wholeWord }: Query): RegExp | null {
	if (!text) return null;
	const source = text
		.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')
		.replace(/['’‘]/g, "['’‘ʼ]")
		.replace(/["“”]/g, '["“”„«»]')
		.replace(/\s+/g, '[^\\S\\n]+');
	return new RegExp(
		wholeWord ? `(?<!${WORD})(?:${source})(?!${WORD})` : source,
		matchCase ? 'gu' : 'giu'
	);
}

export const matches = (line: string, re: RegExp): Range[] =>
	Array.from(line.matchAll(re), (m) => ({ from: m.index, to: m.index + m[0].length }));

export interface Snippet {
	before: string;
	match: string;
	after: string;
}

/** A match with some of its line on each side, cut between words. */
export function snippet(line: string, at: Range, room = 48): Snippet {
	let from = Math.max(0, at.from - room);
	let to = Math.min(line.length, at.to + room);
	if (from > 0) {
		const space = line.indexOf(' ', from);
		if (space >= 0 && space < at.from) from = space + 1;
	}
	if (to < line.length) {
		const space = line.lastIndexOf(' ', to);
		if (space > at.to) to = space;
	}
	// Not through the middle of a character that takes two.
	if (/[\udc00-\udfff]/.test(line[from] ?? '') && from > 0) from--;
	if (/[\udc00-\udfff]/.test(line[to] ?? '') && to > at.to) to++;
	const clean = (s: string) => s.replace(/\ufffc/g, ' ');
	return {
		before: (from > 0 ? '…' : '') + clean(line.slice(from, at.from)),
		match: clean(line.slice(at.from, at.to)),
		after: clean(line.slice(at.to, to)) + (to < line.length ? '…' : '')
	};
}
