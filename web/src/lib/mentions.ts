// Mentions in comments. The body stores each one as @[Name](user:<id>),
// which the server reads to notify people (internal/notify, the same
// pattern). While typing, the comment box shows plain "@Name" and turns
// it into that form on sending.

/** Matches one stored mention: the name in group 1, the user ID in group 2. */
const MENTION = /@\[([^\]\n]{1,100})\]\(user:([A-Za-z0-9-]{1,64})\)/g;

export interface Person {
	userId: string;
	name: string;
	/** Their picture's path, where the list knows it. */
	avatar?: string | null;
}

export type Segment = { text: string } | { userId: string; name: string };

/** Splits a comment into text and mentions, in order. */
export function segments(body: string): Segment[] {
	const out: Segment[] = [];
	let at = 0;
	for (const m of body.matchAll(MENTION)) {
		if (m.index > at) out.push({ text: body.slice(at, m.index) });
		out.push({ name: m[1]!, userId: m[2]! });
		at = m.index + m[0].length;
	}
	if (at < body.length) out.push({ text: body.slice(at) });
	return out;
}

/** The users a comment mentions, each once. */
export function mentioned(body: string): string[] {
	const ids: string[] = [];
	for (const m of body.matchAll(MENTION)) if (!ids.includes(m[2]!)) ids.push(m[2]!);
	return ids;
}

/** A name as a mention can hold it: one line, no brackets, 100 characters. */
function clean(name: string): string {
	return (
		name
			.replace(/[[\]\n]/g, ' ')
			.trim()
			.slice(0, 100) || 'Someone'
	);
}

/** The stored form of a mention. */
export function token(p: Person): string {
	return `@[${clean(p.name)}](user:${p.userId})`;
}

/** A mention being typed: where its "@" is and what follows it. */
export interface Query {
	start: number;
	query: string;
}

/**
 * The mention being typed just before the caret, if any: an "@" at the
 * start or after a space or bracket, followed by up to 30 characters on
 * the same line.
 */
export function activeQuery(text: string, caret: number): Query | null {
	const line = text.slice(0, caret).split('\n').pop()!;
	const at = line.lastIndexOf('@');
	if (at < 0) return null;
	const before = line[at - 1];
	if (before !== undefined && !/[\s(]/.test(before)) return null;
	const query = line.slice(at + 1);
	if (query.length > 30 || /[@[\]]/.test(query) || /^\s/.test(query) || /\s{2}/.test(query))
		return null;
	return { start: caret - line.length + at, query };
}

/** The people whose name, or a word of it, starts with the query. */
export function matching<T extends Person>(people: T[], query: string, limit = 8): T[] {
	const q = query.trim().toLowerCase();
	const starts = (p: T) => p.name.toLowerCase().startsWith(q);
	const words = (p: T) =>
		p.name
			.toLowerCase()
			.split(/\s+/)
			.some((w) => w.startsWith(q));
	return [...people.filter(starts), ...people.filter((p) => !starts(p) && words(p))].slice(
		0,
		limit
	);
}

/** Puts a picked person in place of the query; returns the text and caret. */
export function insert(
	text: string,
	q: Query,
	caret: number,
	p: Person
): { text: string; caret: number } {
	const shown = '@' + clean(p.name) + ' ';
	const rest = text.slice(caret).replace(/^ /, '');
	return { text: text.slice(0, q.start) + shown + rest, caret: q.start + shown.length };
}

// References in comments: `/section` and `/page` in the comment box pick a
// section or a page, stored as an ordinary Markdown link to its address (links.ts)
// and shown as [[Title]] while typing.

/** What separates a page's title from a section of it, in a reference's label. */
export const SECTION_MARK = ' › ';

export interface Reference {
	label: string;
	href: string;
}

const refLabel = (label: string) =>
	label
		.replace(/[[\]\n]/g, ' ')
		.trim()
		.slice(0, 200) || 'Untitled';

/** The text shown for a reference while typing. */
export const shownReference = (label: string) => `[[${refLabel(label)}]]`;

/** A slash command being typed just before the caret, if any. */
export interface SlashQuery {
	start: number;
	/** The command as typed so far. */
	word: string;
	/** What follows a whole command and a space: what to search for. */
	query: string | null;
}

export const SLASH_COMMANDS = [
	{ word: 'section', label: 'Refer to a section' },
	{ word: 'page', label: 'Refer to a page' }
] as const;

/**
 * The slash command before the caret: a "/" at the start or after a space, so
 * an address or "and/or" is no command, then a command or the start of one.
 */
export function activeSlash(text: string, caret: number): SlashQuery | null {
	const line = text.slice(0, caret).split('\n').pop()!;
	const m = /(^|\s)\/([a-z]*)(?: ([^\n]{0,60}))?$/i.exec(line);
	if (!m) return null;
	const word = m[2]!.toLowerCase();
	const known = SLASH_COMMANDS.some((c) => c.word === word);
	if (m[3] !== undefined ? !known : !SLASH_COMMANDS.some((c) => c.word.startsWith(word)))
		return null;
	const at = m.index + m[1]!.length;
	return { start: caret - line.length + at, word, query: m[3] ?? null };
}

/** The headings of a page's Markdown, in order, leaving out code blocks. */
export function headingsIn(markdown: string | null | undefined): string[] {
	const out: string[] = [];
	let fenced = false;
	for (const line of (markdown ?? '').split('\n')) {
		if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
		const m = !fenced && /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
		if (m) {
			const text = m[1]!.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`~]/g, '');
			if (text) out.push(text);
		}
	}
	return out;
}

/** A heading as it goes in an address, after the "#". */
export function slugOf(heading: string): string {
	return heading
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, '-')
		.replace(/^-+|-+$/g, '');
}
