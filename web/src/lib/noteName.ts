// What a note without a title is called: the first line of its text that has
// words, as they read without their Markdown. Nothing stores the name, so it is
// never out of date and never merges. The server works it out the same way
// (server/internal/notename), step for step, and shared/name-vectors.json holds
// the two to the same answers.

import { formatDate } from './dates';

/** What a note with neither a title nor words is shown as. It is not its name. */
export const UNTITLED = 'Untitled note';

/** What a note's name is made of: its title and text, and the day it is the daily note of. */
export interface Named {
	title: string;
	body: string;
	day?: string | null;
}

/** A day as a daily note is called by it. With its year if it isn't this one, or always. */
export const dayName = (day: string, always = false): string =>
	formatDate(day, { weekday: 'long', month: 'long', ...(always ? { year: true } : {}) });

/** A note's title, or for a daily note without one its day. */
export const titled = (note: Named, always = false): string =>
	note.day && !squeeze(note.title) ? dayName(note.day, always) : note.title;

/** The ways of writing a day that the server knows (notename.OfDay). */
const KNOWN = (['month-day', 'day-month', 'iso'] as const).map((dateFormat) => ({
	...{ dateFormat, weekStart: 'auto', clock: 'auto' }
})) as Parameters<typeof formatDate>[2][];

/**
 * What a new link to a note says: its full name, which the server changes as the note gets
 * another. It knows a day in English only: shown any other way, the day is written as
 * 2026-12-22, which reads the same everywhere.
 */
export function linkWords(note: Named): string {
	const name = fullName(note);
	if (!note.day || squeeze(note.title)) return name;
	const day = note.day;
	const isKnown = KNOWN.some(
		(style) => formatDate(day, { weekday: 'long', month: 'long', year: true }, style) === name
	);
	return isKnown ? name : day;
}

/** The longest name made from text, in characters. */
const MAX_NAME = 80;
/** The shortest a name is cut to for the sake of ending at a word. */
const MIN_CUT = 40;
/** How much of a line is read for a name, and how far off a bracket or a run of backticks is closed. */
const MAX_LINE = 4000;
/** How many brackets inside one another are looked through. */
const MAX_DEEP = 32;

const LINE_BREAK = /\r\n|\r|\n/g;
const BLANKS =
	// eslint-disable-next-line no-control-regex
	/[\u0000-\u0020\u007f\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+/g;
const RULE = /^[ \t]*(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const CONTAINER = /^[ \t]*(?:>|(?:[-*+]|[0-9]{1,9}[.)])(?:[ \t]+|$))/;
const FENCE = /^[ \t]*(`{3,}[^`]*|~{3,}.*)$/;
const FENCE_END = /^[ \t>]*(`{3,}|~{3,})[ \t]*$/;
const CHECKBOX = /^[ \t]*\[[ xX]\](?:[ \t]+|$)/;
const CALLOUT = /^[ \t]*\[![A-Za-z]+\][+-]?/;
const HEADING = /^[ \t]*#{1,6}(?:[ \t]+|$)/;
const TABLE_RULE = /^[ \t|:-]*$/;
const TAG = /^<\/?([A-Za-z][A-Za-z0-9-]*)(?:[ \t/][^<>]*)?>/;
const AUTOLINK = /^<([A-Za-z][A-Za-z0-9+.-]*:[^ \t<>]*)>/;
const ENTITY = /^&(amp|lt|gt|quot|apos|nbsp|#[0-9]{1,7});/;
const ENTITIES: Record<string, string> = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
	nbsp: ' '
};
const PUNCTUATION = /[!-/:-@[-`{-~]/;
/**
 * Around what `apart` asks to be told of in a line, links and code, and between two
 * cells or two paragraphs in one. No text has these: they are for private use.
 */
export const APART = { from: '\ue0f0', to: '\ue0f1', edge: '\ue0f2' };
const apartIf = (yes: boolean, words: string) => (yes ? APART.from + words + APART.to : words);

/** What a line has to hold to read otherwise than it is written. */
const MARK = /[\\`<&![*_~|]/;

/**
 * What a note is called: its title, or without one the first line of its text
 * with words in it, 80 characters of it at most. It is empty for a note with
 * neither, which is shown as UNTITLED.
 */
export function noteName(title: string, body: string): string {
	const given = squeeze(title);
	if (given) return given;
	let name = '';
	eachLine(body, { most: MAX_LINE }, (words) => {
		name = squeeze(words);
		return name !== '';
	});
	return cut(name);
}

/** What a note is shown as: its name, or UNTITLED when there is nothing to call it by. */
export function shownName(note: Named): string {
	return noteName(titled(note), note.body) || UNTITLED;
}

/** The same where it is kept or looked for: a day has its year, as on the server. */
export function fullName(note: Named): string {
	return noteName(titled(note, true), note.body) || UNTITLED;
}

/**
 * Hands over the lines of a Markdown text one by one as they read (plain), until
 * it is told to stop. Those of a block of code only for `code`, as they are, and
 * the first `most` characters of each, where that is given. With `apart` the words of
 * links and code are between APART's two characters. A line that a backslash breaks is
 * one with the next, with a space between, for `whole`.
 */
export function eachLine(
	body: string,
	{
		most = Infinity,
		code = false,
		apart = false,
		whole = false
	}: { most?: number; code?: boolean; apart?: boolean; whole?: boolean },
	see: (words: string) => boolean | void
): void {
	let inFence = '';
	let inComment = false;
	/** The broken line so far. */
	let held = '';
	const tell = (words: string) => {
		const all = held + words;
		held = '';
		return see(all);
	};
	let at = 0;
	while (at < body.length) {
		LINE_BREAK.lastIndex = at;
		const end = LINE_BREAK.exec(body);
		let line = first(body.slice(at, end ? end.index : body.length), most);
		at = end ? end.index + end[0].length : body.length;
		if (inFence) {
			const m = FENCE_END.exec(line);
			if (m && m[1][0] === inFence[0] && m[1].length >= inFence.length) inFence = '';
			else if (code && see(line)) return;
			continue;
		}
		if (inComment) {
			const ended = line.indexOf('-->');
			if (ended < 0) continue;
			line = line.slice(ended + 3);
			inComment = false;
		}
		// The marks a line begins with are looked for in the start of a long one only.
		let start = first(line, MAX_LINE);
		const rest = line.slice(start.length);
		for (;;) {
			if (RULE.test(start)) {
				start = '';
				break;
			}
			const m = CONTAINER.exec(start);
			if (!m) break;
			start = start.slice(m[0].length);
		}
		const fenced = FENCE.exec(start);
		if (fenced) {
			inFence = /^(?:`+|~+)/.exec(fenced[1])![0];
			if (held && tell('')) return;
			continue;
		}
		start = start.replace(CHECKBOX, '').replace(CALLOUT, '');
		const heading = HEADING.exec(start);
		line = heading ? withoutEnd(start.slice(heading[0].length) + rest) : start + rest;
		if (TABLE_RULE.test(line) && line.includes('|')) continue;
		const isBroken = endsBroken(line);
		if (isBroken) line = line.slice(0, -1);
		// A fold's title holds no links.
		const inTitle = apart && /^[ \t]*<summary>/i.test(line);
		const read = plain(line, /^[ \t]*\|/.test(line), apart && !inTitle);
		read.words = apartIf(inTitle, read.words);
		inComment = read.open;
		if (isBroken && whole && !inComment) held += `${read.words} `;
		else if (tell(read.words)) return;
	}
	if (held) tell('');
}

/** Whether a line ends in a backslash that breaks it, which is not one of the text's own. */
function endsBroken(line: string): boolean {
	let at = line.length;
	while (at > 0 && line[at - 1] === '\\') at--;
	return (line.length - at) % 2 === 1;
}

/** A heading without the signs it may end with. */
function withoutEnd(line: string): string {
	let end = line.length;
	const blank = (i: number) => line[i] === ' ' || line[i] === '\t';
	while (end > 0 && blank(end - 1)) end--;
	const signs = end;
	while (end > 0 && line[end - 1] === '#') end--;
	if (end === signs || !end || !blank(end - 1)) return line;
	while (end > 0 && blank(end - 1)) end--;
	return line.slice(0, end);
}

/**
 * A line of Markdown as it reads: no marks, links as their words, no images,
 * and in a row of a table a space between cells. open is true when a comment
 * starts in it that does not end in it.
 */
function plain(line: string, row: boolean, apart = false): { words: string; open: boolean } {
	if (!MARK.test(line)) return { words: line, open: false };
	let words = '';
	let i = 0;
	while (i < line.length) {
		const c = line[i];
		if (c === '\\' && i + 1 < line.length && PUNCTUATION.test(line[i + 1])) {
			words += line[i + 1];
			i += 2;
		} else if (c === '`') {
			let run = i;
			while (line[run] === '`') run++;
			const length = run - i;
			const end = closing(line, run, length);
			// In a table that is how the line between two cells is told from one in the code.
			const code = row ? line.slice(run, end).replaceAll('\\|', '|') : line.slice(run, end);
			words += end < 0 ? line.slice(i, run) : apartIf(apart, code);
			i = end < 0 ? run : end + length;
		} else if (line.startsWith('<!--', i)) {
			const end = line.indexOf('-->', i + 4);
			if (end < 0) return { words, open: true };
			i = end + 3;
		} else if (c === '<') {
			const rest = line.slice(i);
			const address = AUTOLINK.exec(rest);
			const tag = address ? null : TAG.exec(rest);
			if (address) words += apartIf(apart, address[1]);
			else if (!tag) words += '<';
			// Two are between paragraphs.
			else if (tag[1].toLowerCase() === 'br')
				words += apart && row && /^<br><br>/i.test(rest) ? APART.edge : ' ';
			i += (address ?? tag)?.[0].length ?? 1;
		} else if (c === '&') {
			const m = ENTITY.exec(line.slice(i, i + 12));
			if (!m) words += '&';
			else if (m[1][0] === '#') words += character(Number(m[1].slice(1)));
			else words += ENTITIES[m[1]];
			i += m ? m[0].length : 1;
		} else if (line.startsWith('![', i)) {
			const image = link(line, i + 1);
			if (!image) words += '!';
			i = image ? image.end : i + 1;
		} else if (c === '[') {
			const found = link(line, i);
			words += found ? apartIf(apart, plain(found.label, false).words) : '[';
			i = found ? found.end : i + 1;
		} else if (c === '*' || c === '_') {
			i++;
		} else if (line.startsWith('~~', i)) {
			i += 2;
		} else {
			words += c === '|' && row ? (apart ? APART.edge : ' ') : c;
			i++;
		}
	}
	return { words, open: false };
}

/** The link that starts at a [, if one does: its words, and where it ends. */
function link(line: string, at: number): { label: string; end: number } | null {
	const end = balanced(line, at, '[', ']');
	if (end < 0 || line[end + 1] !== '(') return null;
	const shut = balanced(line, end + 1, '(', ')');
	return shut < 0 ? null : { label: line.slice(at + 1, end), end: shut + 1 };
}

/** Whether a place holds the second half of a character. */
const isHalf = (line: string, i: number) => (line.charCodeAt(i) & 0xfc00) === 0xdc00;

/** Where the bracket at a place is closed, or -1. */
function balanced(line: string, at: number, open: string, shut: string): number {
	let depth = 0;
	for (let i = at, left = MAX_LINE; i < line.length && left > 0; i++) {
		if (!isHalf(line, i)) left--;
		if (line[i] === '\\') i++;
		else if (line[i] === open) {
			if (++depth > MAX_DEEP) return -1;
		} else if (line[i] === shut && --depth === 0) return i;
	}
	return -1;
}

/** Where a run of just as many backticks is, or -1. */
function closing(line: string, from: number, length: number): number {
	for (let i = from, left = MAX_LINE; i < line.length && left > 0;) {
		if (line[i] !== '`') {
			if (!isHalf(line, i)) left--;
			i++;
			continue;
		}
		const start = i;
		while (line[i] === '`') i++;
		left -= i - start;
		if (i - start === length) return start;
	}
	return -1;
}

function character(code: number): string {
	const real = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
	return String.fromCodePoint(real ? code : 0xfffd);
}

/** Every stretch of white space one space, and none at the ends. */
export const squeeze = (s: string) => s.replace(BLANKS, ' ').replace(/^ | $/g, '');

/** A string's first n characters, whole ones. */
function first(s: string, n: number): string {
	if (s.length <= n) return s;
	return Array.from(s.slice(0, 2 * n))
		.slice(0, n)
		.join('');
}

/** A name of MAX_NAME characters at most with its "…", ending at a word if it can. */
function cut(name: string): string {
	const chars = Array.from(name);
	if (chars.length <= MAX_NAME) return name;
	let end = MAX_NAME - 1;
	for (let i = end; i >= MIN_CUT; i--) {
		if (chars[i] === ' ') {
			end = i;
			break;
		}
	}
	return chars.slice(0, end).join('').replace(/ +$/, '') + '…';
}
