// What a note without a title is called: the first line of its text that has
// words, as they read without their Markdown. Nothing stores the name, so it is
// never out of date and never merges. The server works it out the same way
// (server/internal/notename), step for step, and shared/name-vectors.json holds
// the two to the same answers.

/** What a note with neither a title nor words is shown as. It is not its name. */
export const UNTITLED = 'Untitled note';

/** The longest name made from text, in characters. */
const MAX_NAME = 80;
/** The shortest a name is cut to for the sake of ending at a word. */
const MIN_CUT = 40;
/** How much of a line is read. */
const MAX_LINE = 4000;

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
const HEADING_END = /[ \t]+#+[ \t]*$/;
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
 * What a note is called: its title, or without one the first line of its text
 * with words in it, 80 characters of it at most. It is empty for a note with
 * neither, which is shown as UNTITLED.
 */
export function noteName(title: string, body: string): string {
	const given = squeeze(title);
	if (given) return given;
	let inFence = '';
	let inComment = false;
	let at = 0;
	while (at < body.length) {
		LINE_BREAK.lastIndex = at;
		const end = LINE_BREAK.exec(body);
		let line = first(body.slice(at, end ? end.index : body.length), MAX_LINE);
		at = end ? end.index + end[0].length : body.length;
		if (inFence) {
			const m = FENCE_END.exec(line);
			if (m && m[1][0] === inFence[0] && m[1].length >= inFence.length) inFence = '';
			continue;
		}
		if (inComment) {
			const ended = line.indexOf('-->');
			if (ended < 0) continue;
			line = line.slice(ended + 3);
			inComment = false;
		}
		for (;;) {
			if (RULE.test(line)) {
				line = '';
				break;
			}
			const m = CONTAINER.exec(line);
			if (!m) break;
			line = line.slice(m[0].length);
		}
		const fenced = FENCE.exec(line);
		if (fenced) {
			inFence = /^(?:`+|~+)/.exec(fenced[1])![0];
			continue;
		}
		line = line.replace(CHECKBOX, '').replace(CALLOUT, '');
		if (HEADING.test(line)) line = line.replace(HEADING, '').replace(HEADING_END, '');
		if (TABLE_RULE.test(line) && line.includes('|')) continue;
		const read = plain(line, /^[ \t]*\|/.test(line));
		inComment = read.open;
		const name = squeeze(read.words);
		if (name) return cut(name);
	}
	return '';
}

/** What a note is shown as: its name, or UNTITLED when there is nothing to call it by. */
export function shownName(note: { title: string; body: string }): string {
	return noteName(note.title, note.body) || UNTITLED;
}

/**
 * A line of Markdown as it reads: no marks, links as their words, no images,
 * and in a row of a table a space between cells. open is true when a comment
 * starts in it that does not end in it.
 */
function plain(line: string, row: boolean): { words: string; open: boolean } {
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
			words += end < 0 ? line.slice(i, run) : line.slice(run, end);
			i = end < 0 ? run : end + length;
		} else if (line.startsWith('<!--', i)) {
			const end = line.indexOf('-->', i + 4);
			if (end < 0) return { words, open: true };
			i = end + 3;
		} else if (c === '<') {
			const rest = line.slice(i);
			const address = AUTOLINK.exec(rest);
			const tag = address ? null : TAG.exec(rest);
			if (address) words += address[1];
			else if (!tag) words += '<';
			else if (tag[1].toLowerCase() === 'br') words += ' ';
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
			words += found ? plain(found.label, false).words : '[';
			i = found ? found.end : i + 1;
		} else if (c === '*' || c === '_') {
			i++;
		} else if (line.startsWith('~~', i)) {
			i += 2;
		} else {
			words += c === '|' && row ? ' ' : c;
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

/** Where the bracket at a place is closed, or -1. */
function balanced(line: string, at: number, open: string, shut: string): number {
	let depth = 0;
	for (let i = at; i < line.length; i++) {
		if (line[i] === '\\') i++;
		else if (line[i] === open) depth++;
		else if (line[i] === shut && --depth === 0) return i;
	}
	return -1;
}

/** Where a run of just as many backticks is, or -1. */
function closing(line: string, from: number, length: number): number {
	for (let i = from; i < line.length;) {
		if (line[i] !== '`') {
			i++;
			continue;
		}
		const start = i;
		while (line[i] === '`') i++;
		if (i - start === length) return start;
	}
	return -1;
}

function character(code: number): string {
	const real = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
	return String.fromCodePoint(real ? code : 0xfffd);
}

/** Every stretch of white space one space, and none at the ends. */
const squeeze = (s: string) => s.replace(BLANKS, ' ').replace(/^ | $/g, '');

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
