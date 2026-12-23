// Finding the parts of DokuWiki's text that are taken whole, where nothing
// inside means anything else: code, text to leave alone, links, pictures and
// footnotes. A closing mark that is not there is looked for once, so that a
// file made of opening marks takes no longer than any other.

type Raw = 'code' | 'file' | 'nowiki' | 'html' | 'php';
const RAW_OPEN = /<(code|file|nowiki|html|HTML|php|PHP)(?=[\s>])([^<>]{0,500})>/y;

export type Span =
	| { kind: 'raw'; tag: Raw; attrs: string; body: string; end: number }
	| { kind: 'plain'; body: string; end: number }
	| { kind: 'link'; body: string; end: number }
	| { kind: 'media'; body: string; end: number }
	| { kind: 'note'; body: string; end: number };

/** The longest a link or a picture may be, so that a stray [[ swallows no more. */
const MAX_LINK = 4000;

export class Scanner {
	/** From where on each closing mark is known to be missing. */
	private readonly missing = new Map<string, number>();
	constructor(readonly src: string) {}

	/** Where a mark next is, from here on; -1 when it is not. */
	seek(mark: string, from: number): number {
		const none = this.missing.get(mark);
		if (none !== undefined && from >= none) return -1;
		const at = this.src.indexOf(mark, from);
		if (at < 0) this.missing.set(mark, Math.min(from, none ?? Infinity));
		return at;
	}

	/** The span taken whole that begins here, if one does. */
	at(i: number): Span | null {
		const { src } = this;
		const two = src.slice(i, i + 2);
		if (src[i] === '<') {
			RAW_OPEN.lastIndex = i;
			const m = RAW_OPEN.exec(src);
			if (!m) return null;
			const open = i + m[0].length;
			const close = this.seek(`</${m[1]}>`, open);
			if (close < 0) return null;
			return {
				kind: 'raw',
				tag: m[1].toLowerCase() as Raw,
				attrs: m[2].trim(),
				body: src.slice(open, close),
				end: close + m[1].length + 3
			};
		}
		if (two === '%%') {
			const close = this.seek('%%', i + 2);
			return close < 0 ? null : { kind: 'plain', body: src.slice(i + 2, close), end: close + 2 };
		}
		if (two === '[[' || two === '{{') {
			const shut = two === '[[' ? ']]' : '}}';
			let close = this.seek(shut, i + 2);
			if (close < 0 || close - i > MAX_LINK) return null;
			// "[[page|a [b]]]" ends with its last bracket.
			while (src[close + 2] === shut[0]) close++;
			const body = src.slice(i + 2, close);
			// Another one begins before this one ends, or a paragraph does: not a link.
			if (/\n[ \t]*\n/.test(body) || (two === '[[' && body.includes('[['))) return null;
			return { kind: two === '[[' ? 'link' : 'media', body, end: close + 2 };
		}
		if (two === '((') {
			let close = this.seek('))', i + 2);
			if (close < 0) return null;
			while (src[close + 2] === ')') close++;
			return { kind: 'note', body: src.slice(i + 2, close), end: close + 2 };
		}
		return null;
	}
}

/** Where a line's own marks end and what it says begins, for the lines that are taken as typed. */
const TYPED = /^(?: {2}|\t)(?![ \t]*(?:[*-]|<\/?[A-Za-z]))/;
const OPENERS = /<|%%|\[\[|\{\{|\(\(|\n/g;

/**
 * The text's lines, where a line break inside a span taken whole is no end of
 * a line: a list item can hold code of many lines.
 */
export function logicalLines(src: string): string[] {
	const scanner = new Scanner(src);
	const out: string[] = [];
	let start = 0;
	let i = 0;
	const re = new RegExp(OPENERS);
	while (start <= src.length) {
		if (i === start && TYPED.test(src.slice(start, start + 200))) {
			const nl = src.indexOf('\n', start);
			const end = nl < 0 ? src.length : nl;
			out.push(src.slice(start, end));
			start = i = end + 1;
			continue;
		}
		re.lastIndex = i;
		const m = re.exec(src);
		if (!m) {
			out.push(src.slice(start));
			break;
		}
		if (m[0] === '\n') {
			out.push(src.slice(start, m.index));
			start = i = m.index + 1;
			continue;
		}
		const span = scanner.at(m.index);
		i = span ? span.end : m.index + m[0].length;
	}
	return out;
}
