// The layout tags that DokuWiki's plugins add (Bootstrap Wrapper, Mikio, Wrap,
// Note, Hidden and others): <WRAP info>, <col sm="4">, <button url="...">. Which
// there are, what an opening tag says, and a page's text as a tree of them.
import { logicalLines, Scanner } from './scanner';

export interface Tag {
	start: number;
	end: number;
	closes: boolean;
	/** Closes itself: <WRAP clear/>. */
	alone: boolean;
	/** In lower case. */
	name: string;
	attrs: Record<string, string>;
	/** What it says besides its attributes: "info round", or a title. */
	rest: string;
}

export type TagNode = { text: string } | { tag: Tag; kids: TagNode[] };
export const isText = (n: TagNode): n is { text: string } => 'text' in n;

const words = (s: string) => new Set(s.split(/\s+/));

/** Tags that sit among words, and hold blocks only when they go on past their line. */
const AMONG_WORDS = words(
	'text button btn label badge icon small color fs fc ff fw fg bg font hi hl highlight span abbr ' +
		'tooltip popover u b i s em strong ins mark strike big center left right justify br fa wrap ' +
		'image a kbd key tag close typo'
);
/** Tags that hold blocks. */
const HOLDS_BLOCKS = words(
	'row col grid container well card panel callout alert collapse accordion tabs tab pane lead ' +
		'jumbotron listgroup list-group box nav navbar carousel slide caption blockquote thumbnail ' +
		'progress progressbar bar statistic media modal page-header pageheader header footer note ' +
		'hidden spoiler columns newcolumn block section div p timeline steps step figure hero ' +
		'pagination pagenation affix macros sortable searchtable datatables invoice quote folded tile tiles ' +
		'panel-body panel-group card-body cardgroup card-group card-deck item toast stepper ' +
		'subnav offcanvas divider hr pagebreak button-group tab-group accordion-item carousel-item ' +
		'listgroup-item nav-item card-header card-title card-footer card-image left-sidebar ' +
		'right-sidebar heading placeholder betternav'
);
/** Tags that never hold anything. */
const HOLDS_NOTHING = words('icon fa br hr newcolumn pagebreak divider affix macros image close');

/** DokuWiki's own, which only ever mark words. */
const MARKS = words('del sub sup');

export const isKnown = (name: string) => AMONG_WORDS.has(name) || HOLDS_BLOCKS.has(name);

// An opening tag's values may hold a > inside quotes; one with a stray quote is
// read up to its first >.
const QUOTED =
	/<(\/?)([A-Za-z][\w-]{0,40})(?=[\s/>])((?:"[^"<>]{0,1000}"|[^<>"]){0,1000}?)\s*(\/?)>/y;

function attributes(s: string): { attrs: Record<string, string>; rest: string } {
	const attrs: Record<string, string> = Object.create(null);
	const rest = s.replace(
		/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))/g,
		(_, name: string, a?: string, b?: string, c?: string) => {
			attrs[name.toLowerCase()] = a ?? b ?? c ?? '';
			return ' ';
		}
	);
	return { attrs, rest: rest.replace(/\s+/g, ' ').trim() };
}

/** The tag that begins here, known or not. */
export function tagAt(src: string, i: number): Tag | null {
	QUOTED.lastIndex = i;
	const m = QUOTED.exec(src);
	if (!m) return null;
	const name = m[2].toLowerCase();
	return {
		start: i,
		end: i + m[0].length,
		closes: m[1] === '/',
		alone: m[4] === '/' || HOLDS_NOTHING.has(name),
		name,
		...attributes(m[3])
	};
}

const STARTS = /<|%%|\[\[|\{\{|\(\(/g;

/** A line's tags, but for those inside a span taken whole. */
function tagsIn(line: string): Tag[] {
	const out: Tag[] = [];
	if (!line.includes('<')) return out;
	const scanner = new Scanner(line);
	const re = new RegExp(STARTS);
	for (let m = re.exec(line); m; m = re.exec(line)) {
		const span = scanner.at(m.index);
		if (span) re.lastIndex = span.end;
		else if (m[0] === '<') {
			const tag = tagAt(line, m.index);
			if (!tag) continue;
			out.push(tag);
			re.lastIndex = tag.end;
		}
	}
	return out;
}

/** Lines whose own marks matter from their first character to their last. */
const WHOLE = /^(?:[|^]| {2,}[ \t]*[*-]|\t+[ \t]*[*-]|(?: {2}|\t)[ \t]*[^\s<*-])/;
/** The deepest that tags go; those further in only have their words kept. */
const MAX_DEPTH = 12;

export interface Tree {
	nodes: TagNode[];
	/** Tags in pairs that are not known here, by name: they stay as typed. */
	unknown: Map<string, number>;
}

/** A page's text as a tree of the tags that hold blocks. */
export function tagTree(src: string): Tree {
	const lines = logicalLines(src).map((line) => ({ line, tags: tagsIn(line) }));
	// How many of each closing tag are still to come: a tag nobody closes holds nothing.
	const closers = new Map<string, number>();
	for (const { tags } of lines)
		for (const t of tags) if (t.closes) closers.set(t.name, (closers.get(t.name) ?? 0) + 1);
	const unknown = new Map<string, number>();
	const root: TagNode[] = [];
	const stack: { tag: Tag; kids: TagNode[] }[] = [];
	const open = new Map<string, number>();
	const skipped = new Map<string, number>();
	const bump = (m: Map<string, number>, k: string, by: number) => m.set(k, (m.get(k) ?? 0) + by);
	const say = (line: string, from: number, to = line.length, more = '') => {
		// Spaces after a tag are not the start of a line, which would mean something.
		const s = (from ? line.slice(from, to).replace(/^[ \t]+/, ' ') : line.slice(0, to)) + more;
		const kids = stack.at(-1)?.kids ?? root;
		const last = kids.at(-1);
		if (last && isText(last)) last.text += s;
		else if (s) kids.push({ text: s });
	};
	const shut = (name: string) => {
		if (skipped.get(name)) return bump(skipped, name, -1);
		if (!open.get(name)) return;
		// Whatever was left open inside ends with it.
		for (;;) {
			const top = stack.pop()!;
			bump(open, top.tag.name, -1);
			if (top.tag.name === name) return;
		}
	};
	for (const { line, tags } of lines) {
		// In a list or a table, a tag opened there is a matter of that line alone.
		const whole = WHOLE.test(line);
		let at = 0;
		for (let k = 0; k < tags.length; k++) {
			const t = tags[k];
			if (!isKnown(t.name)) {
				if (!t.closes && closers.get(t.name) && !MARKS.has(t.name)) bump(unknown, t.name, 1);
				continue;
			}
			if (t.closes) {
				bump(closers, t.name, -1);
				if (!open.get(t.name) && !skipped.get(t.name)) continue;
				say(line, at, t.start);
				at = t.end;
				shut(t.name);
				continue;
			}
			// Its end on the same line, when it has one.
			let end = -1;
			if (!t.alone)
				for (let j = k + 1, deep = 1; j < tags.length && end < 0; j++) {
					if (tags[j].name !== t.name || tags[j].alone) continue;
					deep += tags[j].closes ? -1 : 1;
					if (!deep) end = j;
				}
			if (whole || AMONG_WORDS.has(t.name)) {
				if (end >= 0) {
					// It stays among the line's words, with everything in it.
					for (let j = k + 1; j <= end; j++) if (tags[j].closes) bump(closers, tags[j].name, -1);
					k = end;
					continue;
				}
				if (whole || t.alone) continue;
			}
			if (t.alone) {
				say(line, at, t.start);
				at = t.end;
				(stack.at(-1)?.kids ?? root).push({ tag: t, kids: [] });
				continue;
			}
			// Nobody closes it: the words of the line keep it, and it holds nothing.
			if ((closers.get(t.name) ?? 0) <= (open.get(t.name) ?? 0) + (skipped.get(t.name) ?? 0))
				continue;
			say(line, at, t.start);
			at = t.end;
			if (stack.length >= MAX_DEPTH) {
				bump(skipped, t.name, 1);
				// Its words still show, as those of a tag that holds nothing.
				(stack.at(-1)?.kids ?? root).push({ tag: { ...t, alone: true }, kids: [] });
				continue;
			}
			const node = { tag: t, kids: [] };
			(stack.at(-1)?.kids ?? root).push(node);
			stack.push(node);
			bump(open, t.name, 1);
		}
		say(line, at, line.length, '\n');
	}
	return { nodes: root, unknown };
}

/** What a button or link opens on its page, by its ID; '' for one that opens nothing. */
export const opens = (t: Tag) =>
	(t.attrs.collapse ?? t.attrs['collapse-id'] ?? t.attrs.target ?? '').replace(/^#/, '');

/** What a tag says of its own that a reader would see, before and after what it holds. */
export function tagWords(t: Tag): { before: string[]; after: string[] } {
	const pick = (names: string[]) =>
		names.map((n) => t.attrs[n]?.trim()).filter((s): s is string => !!s);
	return {
		before: pick(['number', 'title', 'subtitle', 'header', 'heading', 'label']),
		after: pick([
			'text',
			'content',
			'caption',
			'footer',
			'cite',
			'author',
			'tooltip',
			'reveal-text',
			'placeholder'
		])
	};
}
