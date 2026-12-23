// Finding words in lines of text: what is asked for as a regular expression,
// and running one over lines. Pure, and shared with the worker that runs the
// patterns people write themselves (search.worker.ts).

export interface Query {
	text: string;
	matchCase: boolean;
	wholeWord: boolean;
	/** The text is a regular expression. */
	pattern: boolean;
}

/** Where a match is in its line, in characters. */
export interface Range {
	from: number;
	to: number;
}

const APOSTROPHES = "['’‘ʼ]";
const QUOTES = '["“”„«»]';

/** Straight quotes find curly ones, and a space finds any space. */
function literal(text: string): string {
	return text
		.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')
		.replace(/['’‘]/g, APOSTROPHES)
		.replace(/["“”]/g, QUOTES)
		.replace(/\s+/g, '\\s+');
}

const WORD = '[\\p{L}\\p{N}\\p{M}_]';

/** The expression for a query; null when there is nothing to find, or why it cannot be read. */
export function compile(q: Query): { re: RegExp } | { error: string } | null {
	if (!q.text) return null;
	const flags = q.matchCase ? 'g' : 'gi';
	let source = q.pattern ? q.text : literal(q.text);
	if (q.wholeWord) source = `(?<!${WORD})(?:${source})(?!${WORD})`;
	try {
		return { re: new RegExp(source, flags + 'u') };
	} catch (err) {
		// Patterns written for other programs escape more than Unicode mode allows.
		if (q.pattern && !q.wholeWord)
			try {
				return { re: new RegExp(source, flags) };
			} catch {
				// The first complaint is the clearer one.
			}
		const why = err instanceof Error ? err.message.replace(/^.*\/[a-z]*: /, '') : '';
		return { error: why ? `This pattern can't be read: ${why}.` : "This pattern can't be read." };
	}
}

/** The matches in one line. One of no length (as `x*` makes) is none. */
export function matches(line: string, re: RegExp): Range[] {
	const out: Range[] = [];
	for (const m of line.matchAll(re))
		if (m[0].length) out.push({ from: m.index, to: m.index + m[0].length });
	return out;
}

/** A replacement for a match of a pattern: $1, $<name>, $& and $$ are filled in. */
export function fill(template: string, m: RegExpMatchArray): string {
	return template.replace(/\$(\$|&|\d{1,2}|<([^>]*)>)/g, (whole, what: string, name?: string) => {
		if (what === '$') return '$';
		if (what === '&') return m[0];
		if (name !== undefined) return m.groups ? (m.groups[name] ?? '') : whole;
		let n = Number(what);
		// $12 is the first group and a 2 when there are not twelve.
		if (n >= m.length && what.length === 2) {
			n = Number(what[0]);
			return n && n < m.length ? (m[n] ?? '') + what[1] : whole;
		}
		return n && n < m.length ? (m[n] ?? '') : whole;
	});
}

/** What each match in a line becomes, for a pattern's replacement. */
export function replacements(line: string, re: RegExp, template: string): string[] {
	const out: string[] = [];
	for (const m of line.matchAll(re)) if (m[0].length) out.push(fill(template, m));
	return out;
}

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
	const clean = (s: string) => s.replace(/\ufffc/g, ' ');
	return {
		before: (from > 0 ? '…' : '') + clean(line.slice(from, at.from)),
		match: clean(line.slice(at.from, at.to)),
		after: clean(line.slice(at.to, to)) + (to < line.length ? '…' : '')
	};
}

export interface Job {
	id: number;
	lines: string[];
	source: string;
	flags: string;
	/** With one, the answer has what each match becomes. */
	template: string | null;
}
export interface Answer {
	id: number;
	found: Range[][];
	filled: string[][] | null;
}

export function run(job: Job): Answer {
	const re = new RegExp(job.source, job.flags);
	return {
		id: job.id,
		found: job.lines.map((l) => matches(l, re)),
		filled: job.template === null ? null : job.lines.map((l) => replacements(l, re, job.template!))
	};
}
