// What a DokuWiki says about a page beside its text: the entries of its data
// plugin, pages that only lead to another, and what new pages start from.
import { lastOf } from './dokuwikiNames';
import type { DetailField } from './details';

/** What a data entry may call the kind of value a name holds, after a _. */
const KIND = /_(dt|page|pageid|title|url|img|mail|wiki|tag|nspage|hidden)s?$/i;

export interface DataEntry {
	/** What it is an entry of: "character". */
	kind: string;
	/** Each name with its value; page is set for one that names a page. */
	fields: (DetailField & { page?: boolean })[];
}

/**
 * Takes the data plugin's entries out of a page:
 *
 *   ---- dataentry character ----
 *   home_page : low_harbor
 *   ----
 *
 * Read line by line, and not in code, where one is an example.
 */
export function takeEntries(source: string): { text: string; entries: DataEntry[] } {
	if (!/^-{4,} *dataentry\b/im.test(source)) return { text: source, entries: [] };
	const entries: DataEntry[] = [];
	const out: string[] = [];
	const lines = source.replace(/\r\n?/g, '\n').split('\n');
	// Where the next line that ends an entry is, looked for once for each stretch.
	const ends = lines.flatMap((l, i) => (/^-{4,}[ \t]*$/.test(l) ? [i] : []));
	let nextEnd = 0;
	let code = '';
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const head = code ? null : /^-{4,} *dataentry\b([^\n]*?)-*[ \t]*$/i.exec(line);
		if (head) {
			while (nextEnd < ends.length && ends[nextEnd] <= i) nextEnd++;
			const end = ends[nextEnd];
			if (end !== undefined) {
				entries.push({
					kind: head[1].replace(/_/g, ' ').trim(),
					fields: lines.slice(i + 1, end).flatMap(entryField)
				});
				i = end;
				continue;
			}
		}
		const tag = code
			? line.toLowerCase().lastIndexOf(`</${code}>`)
			: /<(code|file|nowiki)\b[^<>]*>(?!.*<\/\1>)/i.exec(line)?.[1].toLowerCase();
		if (code) {
			if (tag !== -1) code = '';
		} else if (typeof tag === 'string') code = tag;
		out.push(line);
	}
	return { text: out.join('\n'), entries };
}

function entryField(line: string): DataEntry['fields'] {
	const at = line.indexOf(':');
	const key = line.slice(0, at).trim();
	// A # begins a remark, unless it is in a word or written \#.
	const value = line
		.slice(at + 1)
		.replace(/(^|\s)#.*$/, '')
		.replace(/\\#/g, '#')
		.trim();
	if (at < 1 || !key || key.startsWith('#') || !value) return [];
	const kind = KIND.exec(key)?.[1].toLowerCase();
	const words = key.replace(KIND, '').replace(/_/g, ' ').trim() || key;
	return [
		{
			name: words[0].toUpperCase() + words.slice(1),
			value,
			...(kind === 'page' || kind === 'pageid' ? { page: true } : {})
		}
	];
}

/** Where a page leads that says nothing else, or null. */
export function redirectOf(source: string): string | null {
	const s = source.trim();
	if (s.length > 1000) return null;
	const m =
		/^~~REDIRECT>([^~|\n]+)(?:\|[^~\n]*)?~~$/i.exec(s) ??
		/^#REDIRECT[ \t]+(?:\[\[)?([^\]|\n]+)(?:\|[^\]\n]*)?(?:\]\])?$/i.exec(s);
	return m?.[1].replace(/#.*$/, '').trim() || null;
}

/** Whether a page is what new pages of its namespace start from. */
export const isTemplate = (id: string) => /^__?template$/.test(lastOf(id));

/** A template's text without what DokuWiki fills in: the page's name, who makes it and when. */
export const withoutBlanks = (source: string) =>
	source
		.replace(
			/@(?:!{0,2}(?:PAGE|FILE)!{0,2}|ID|NS|CURNS|!CURNS|!!CURNS|!CURNS!|USER|NAME|MAIL|DATE)@/g,
			''
		)
		.replace(/^[ \t]*={2,}[ \t]*={2,}[ \t]*$/gm, '');
