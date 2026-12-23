// One DokuWiki page as a body: its blocks by lines, the words inside them,
// and the tags of its plugins as columns, boxes and folds. Whatever has no
// form here keeps its words.
import type { JSONContent } from '@tiptap/core';
import type { ImportedFile } from './types';
import { cleanText, isRemote, safeHref, type Notices } from './common';
import { sectionId } from './dokuwikiNames';
import {
	isKnown,
	isText,
	opens,
	tagAt,
	tagTree,
	tagWords,
	type Tag,
	type TagNode
} from './dokuwikiTags';
import {
	br,
	callout,
	codeBlock,
	docOf,
	flowToBlocks,
	fold,
	heading,
	isInline,
	itemContent,
	LARGE,
	linkMark,
	orEmpty,
	paragraph,
	plain,
	rule,
	script,
	SMALL,
	table,
	text,
	tidy,
	trimInline,
	withMark,
	type Cell,
	type Mark
} from './nodes';
import { logicalLines, Scanner } from './scanner';

export interface PageContext {
	path: string;
	notices: Notices;
	/** Where a link to a page leads: its address, or null for a name that is none. */
	link: (raw: string) => string | null;
	/** A picture or file of the wiki, by what the page calls it. */
	media: (raw: string) => { file: ImportedFile; image: boolean } | { problem: string } | null;
}

export interface PageRead {
	/** The first heading's words, or null when the page has none. */
	title: string | null;
	body: JSONContent;
}

/** Shortcuts to other sites that every DokuWiki has (conf/interwiki.conf). */
const INTERWIKI: Record<string, string> = {
	wp: 'https://en.wikipedia.org/wiki/{NAME}',
	wpde: 'https://de.wikipedia.org/wiki/{NAME}',
	wpes: 'https://es.wikipedia.org/wiki/{NAME}',
	wpfr: 'https://fr.wikipedia.org/wiki/{NAME}',
	wpjp: 'https://ja.wikipedia.org/wiki/{NAME}',
	wpmeta: 'https://meta.wikipedia.org/wiki/{NAME}',
	wppl: 'https://pl.wikipedia.org/wiki/{NAME}',
	doku: 'https://www.dokuwiki.org/{NAME}',
	rfc: 'https://tools.ietf.org/html/rfc{NAME}',
	amazon: 'https://www.amazon.com/dp/{NAME}',
	'amazon.de': 'https://www.amazon.de/dp/{NAME}',
	'amazon.uk': 'https://www.amazon.co.uk/dp/{NAME}',
	google: 'https://www.google.com/search?q={NAME}',
	'google.de': 'https://www.google.de/search?q={NAME}',
	tel: 'tel:{NAME}'
};

const CALLOUTS: Record<string, string> = {
	info: 'note',
	notice: 'note',
	note: 'note',
	help: 'note',
	question: 'note',
	todo: 'note',
	download: 'note',
	primary: 'note',
	tip: 'tip',
	success: 'tip',
	important: 'important',
	warning: 'warning',
	alert: 'warning',
	danger: 'caution',
	error: 'caution',
	caution: 'caution'
};
const THIRDS: Record<string, number> = {
	half: 6,
	third: 4,
	twothirds: 8,
	quarter: 3,
	threequarters: 9
};

/** A page's own width in pixels, near enough, to turn a picture's width into a share of it. */
const PAGE_WIDTH = 720;
/** The deepest that lists, quotes and marks go. */
const MAX_LIST = 12;
const MAX_QUOTE = 8;
const MAX_NEST = 20;

const HEADING = /^[ \t]*(={2,})(?!=)(.*?[^=\s].*?)={2,}[ \t]*$/;
const LIST = /^(?: {2}|\t)([ \t]*)([*-])(.*)$/s;
const MACRO = /~~[A-Z][A-Z0-9_]*(?:[:|][^~\n]{0,500})?~~/y;
const URL_AT =
	/(?:(?:https?|ftps?|telnet|gopher|wais|irc|ldap):\/\/|www\.(?=[\w-]+\.))[\p{L}\w/~:.?+=&%@!\-\\#;,*$()'[\]]{0,2000}[\p{L}\w/~+=&%@#$*-]/uy;
const EMAIL =
	/<([\w.!#$%&'*+/=?^`{|}~-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,8})(\?[^<>\s]{0,200})?>/y;
/** Where something other than plain words may begin. */
const SPECIAL =
	/\*\*|\/\/|__|''|<|%%|\\\\|\[\[|\{\{|\(\(|~~|(?:https?|ftps?|telnet|gopher|wais|irc|ldap):\/\/|www\./gi;
const PAIRS: Record<string, Mark> = {
	'**': { type: 'bold' },
	'//': { type: 'italic' },
	__: { type: 'underline' },
	"''": { type: 'code' }
};
const TAG_MARKS: Record<string, Mark> = {
	del: { type: 'strike' },
	s: { type: 'strike' },
	strike: { type: 'strike' },
	u: { type: 'underline' },
	ins: { type: 'underline' },
	b: { type: 'bold' },
	strong: { type: 'bold' },
	i: { type: 'italic' },
	em: { type: 'italic' },
	big: LARGE,
	small: SMALL,
	kbd: { type: 'code' },
	heading: { type: 'bold' },
	'card-title': { type: 'bold' },
	'card-header': { type: 'bold' },
	mark: { type: 'highlight', attrs: { color: 'yellow' } },
	hi: { type: 'highlight', attrs: { color: 'yellow' } },
	hl: { type: 'highlight', attrs: { color: 'yellow' } },
	highlight: { type: 'highlight', attrs: { color: 'yellow' } }
};
/** Tags drawn as boxes, which stand apart from the words beside them. */
const BOXED = new Set(['button', 'btn', 'label', 'badge', 'tag', 'kbd', 'key']);
const COLUMN_KINDS = new Set(['column', ...Object.keys(THIRDS)]);

export function readDokuWikiPage(source: string, ctx: PageContext): PageRead {
	return new Page(ctx).read(source);
}

class Page {
	private title: string | null = null;
	private readonly notes: JSONContent[][] = [];
	private readonly tags = new Map<string, number>();
	private readonly macros = new Map<string, number>();
	/** Which parts of the page fold, and the words on the button that opens each. */
	private readonly folds = new Set<string>();
	private readonly foldLabels = new Map<string, string>();
	private readonly tabLabels = new Map<string, string>();
	/** The buttons whose words moved to the title of what they open. */
	private readonly moved = new Set<string>();
	private nest = 0;

	constructor(private readonly ctx: PageContext) {}

	read(source: string): PageRead {
		const src = cleanText(source.replace(/\r\n?/g, '\n'));
		const { nodes, unknown } = tagTree(src);
		this.findFolds(nodes);
		let blocks = this.convert(nodes, 0);
		const first = blocks[0];
		// The page's title shows above it: its heading is not said twice.
		if (this.title !== null && first?.type === 'heading' && plain(first).trim() === this.title)
			blocks = blocks.slice(1);
		if (this.notes.length) {
			blocks.push(rule());
			this.notes.forEach((note, i) => blocks.push(...numbered(i + 1, note)));
			this.note('changed', 'Footnotes were moved to the end of the note.', this.notes.length);
		}
		this.count('left-out', 'DokuWiki settings were left out', this.macros);
		this.count(
			'changed',
			'Tags from wiki plugins were turned into plain layout or text',
			this.tags
		);
		this.count('changed', 'Tags that are not known here were kept as text', unknown);
		return { title: this.title, body: docOf(blocks) };
	}

	private note(kind: 'left-out' | 'changed' | 'missing', message: string, count = 1) {
		this.ctx.notices.add(kind, this.ctx.path, message, count);
	}

	private count(kind: 'left-out' | 'changed', message: string, counts: Map<string, number>) {
		let all = 0;
		for (const n of counts.values()) all += n;
		const names = [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
		const shown = names.slice(0, 30).map(([name, n]) => `${name} (${n})`);
		if (names.length > shown.length) shown.push('and others');
		if (all) this.note(kind, `${message}: ${shown.join(', ')}.`, all);
	}

	private tally(name: string) {
		this.tags.set(name, (this.tags.get(name) ?? 0) + 1);
	}

	// Tags that hold blocks.

	/** Finds the parts that fold and the buttons and tabs that name them. */
	private findFolds(nodes: TagNode[]) {
		const texts: string[] = [];
		const walk = (list: TagNode[]) => {
			for (const n of list) {
				if (isText(n)) texts.push(n.text);
				else {
					if (n.tag.name === 'collapse' && n.tag.attrs.id && !n.tag.alone)
						this.folds.add(n.tag.attrs.id);
					walk(n.kids);
				}
			}
		};
		walk(nodes);
		for (const s of texts) {
			for (const m of s.matchAll(/<(button|btn)(?=\s)[^<>]{0,1000}>/gi)) {
				const t = tagAt(s, m.index);
				const id = t ? opens(t) : '';
				if (!t || !this.folds.has(id) || this.foldLabels.has(id)) continue;
				const end = s.toLowerCase().indexOf(`</${t.name}>`, t.end);
				const inside = end < 0 ? '' : s.slice(t.end, end);
				// Only words can move to the fold's title: a picture or a link stays where it is.
				if (!inside || /\[\[|\{\{|\(\(|%%|\n/.test(inside)) continue;
				const words = plain(paragraph(this.quiet(inside))).trim();
				if (words) this.foldLabels.set(id, words);
			}
			for (const m of s.matchAll(/\[\[#([\w-]{1,100})\|([^\]\n{}]{1,300})\]\]/g))
				if (!this.tabLabels.has(m[1])) this.tabLabels.set(m[1], m[2].trim());
		}
	}

	/** Words read without counting their tags, for a label read twice. */
	private quiet(s: string): JSONContent[] {
		const tags = new Map(this.tags);
		const out = this.inline(s);
		this.tags.clear();
		for (const [k, v] of tags) this.tags.set(k, v);
		return out.filter(isInline);
	}

	private convert(nodes: TagNode[], depth: number): JSONContent[] {
		const out: JSONContent[] = [];
		for (let i = 0; i < nodes.length; i++) {
			const n = nodes[i];
			if (isText(n)) {
				if (n.text.trim()) out.push(...this.blocks(n.text));
				continue;
			}
			if (!isColumn(n.tag)) {
				out.push(...this.tagged(n.tag, n.kids, depth));
				continue;
			}
			// Columns side by side, with only space between them.
			const cols: { width: number | null; blocks: JSONContent[] }[] = [];
			let j = i;
			for (; j < nodes.length; j++) {
				const c = nodes[j];
				if (isText(c)) {
					if (c.text.trim()) break;
				} else if (isColumn(c.tag)) {
					this.tally(c.tag.name);
					const blocks = this.withWords(c.tag, this.convert(c.kids, depth + 1));
					if (blocks.length) cols.push({ width: columnWidth(c.tag), blocks });
				} else break;
			}
			out.push(...columns(cols, depth));
			i = j - 1;
		}
		return out;
	}

	/** Blocks with what their tag says in its attributes: a title in bold, a footer after. */
	private withWords(tag: Tag, blocks: JSONContent[], skip: string[] = []): JSONContent[] {
		const { before, after } = tagWords(tag);
		const line = (s: string, marks: Mark[] = []) => paragraph([text(cleanText(s), marks)]);
		if (tag.attrs.url) {
			const href = this.address(tag.attrs.url);
			const url = line(tag.attrs.url);
			if (!href) blocks = [...blocks, url];
			else blocks = withMark(blocks.length ? blocks : [url], linkMark(href));
		}
		const image = tag.attrs.image ?? tag.attrs.img;
		if (image) blocks = [...flowToBlocks(this.media(image, image)), ...blocks];
		return [
			...before.filter((s) => !skip.includes(s)).map((s) => line(s, [{ type: 'bold' }])),
			...blocks,
			...after.filter((s) => !skip.includes(s)).map((s) => line(s))
		];
	}

	private tagged(tag: Tag, kids: TagNode[], depth: number): JSONContent[] {
		this.tally(tag.name);
		const { name, attrs } = tag;
		const kinds = tag.rest.toLowerCase().split(' ');
		const inner = () => this.convert(kids, depth + 1);
		switch (name) {
			case 'br':
				return [];
			case 'hr':
			case 'divider':
				return [rule()];
			case 'alert':
			case 'callout':
			case 'note': {
				const kind = [(attrs.type ?? '').toLowerCase(), ...kinds].find((k) => CALLOUTS[k]);
				return [callout(CALLOUTS[kind ?? 'note'], this.withWords(tag, inner()))];
			}
			case 'wrap': {
				const kind = kinds.find((k) => CALLOUTS[k]);
				const blocks = this.withWords(tag, inner());
				return kind && blocks.length ? [callout(CALLOUTS[kind], blocks)] : blocks;
			}
			case 'collapse': {
				const label = this.foldLabels.get(attrs.id ?? '');
				const title = label ?? attrs.title ?? 'Details';
				const blocks = this.withWords(tag, inner(), label ? [] : [attrs.title ?? '']);
				return [fold(title, blocks, attrs.collapsed === 'false')];
			}
			case 'hidden':
			case 'spoiler':
			case 'folded': {
				const title = attrs.title ?? tag.rest;
				return [fold(title || 'Details', this.withWords(tag, inner(), [title]))];
			}
			case 'accordion':
				return kids.flatMap((k): JSONContent[] => {
					const title = isText(k) ? undefined : k.tag.attrs.title;
					if (isText(k) || !title) return this.convert([k], depth + 1);
					this.tally(k.tag.name);
					const blocks = this.convert(k.kids, depth + 1);
					return [fold(title, this.withWords(k.tag, blocks, [title]))];
				});
			case 'tab':
			case 'pane': {
				const title = attrs.title ?? this.tabLabels.get(attrs.id ?? '');
				const blocks = inner();
				return title ? [fold(title, this.withWords(tag, blocks, [title]), true)] : blocks;
			}
			case 'listgroup': {
				const items = kids.filter((k) => !isText(k) || k.text.trim());
				if (!items.length || items.some((k) => isText(k) || k.tag.name !== 'listgroup-item'))
					return this.withWords(tag, inner());
				const content = items.map((k) => ({
					type: 'listItem',
					content: itemContent(orEmpty(this.convert([k], depth + 1)))
				}));
				return this.withWords(tag, [{ type: 'bulletList', content }]);
			}
			case 'blockquote':
			case 'quote': {
				const blocks = this.withWords(tag, inner());
				return blocks.length ? [{ type: 'blockquote', content: blocks }] : [];
			}
			case 'columns': {
				// The Columns plugin: one tag around them all, and one between each two.
				const parts: TagNode[][] = [[]];
				for (const k of kids) {
					if (!isText(k) && k.tag.name === 'newcolumn') {
						this.tally('newcolumn');
						parts.push([]);
					} else parts.at(-1)!.push(k);
				}
				const cols = parts.map((p) => ({ width: null, blocks: this.convert(p, depth + 1) }));
				return columns(
					cols.filter((c) => c.blocks.length),
					depth
				);
			}
			case 'bar':
			case 'progressbar':
			case 'progress': {
				const blocks = this.withWords(tag, inner());
				const value = (attrs.value ?? attrs.width ?? '').replace(/%$/, '');
				return blocks.length || !/^\d+(?:\.\d+)?$/.test(value)
					? blocks
					: [paragraph([text(`${value}%`)])];
			}
			default: {
				const mark = tagMark(tag);
				const blocks = this.withWords(tag, inner());
				return mark ? withMark(blocks, mark) : blocks;
			}
		}
	}

	// Blocks by lines.

	private blocks(src: string): JSONContent[] {
		if (++this.nest > MAX_NEST) {
			this.nest--;
			return flowToBlocks([text(src.replace(/\s+/g, ' '))]);
		}
		const lines = logicalLines(src);
		const out: JSONContent[] = [];
		let words: string[] = [];
		const flush = () => {
			if (words.length) out.push(...captioned(flowToBlocks(this.inline(words.join('\n')))));
			words = [];
		};
		for (let i = 0; i < lines.length;) {
			const line = lines[i];
			const take = (test: (l: string) => boolean) => {
				const from = i;
				while (i < lines.length && test(lines[i])) i++;
				return lines.slice(from, i);
			};
			const head = line.length < 2000 ? HEADING.exec(line) : null;
			if (!line.trim()) {
				flush();
				i++;
			} else if (head && !line.includes('\n')) {
				flush();
				i++;
				const title = head[2].trim();
				this.title ??= title.replace(/\s+/g, ' ');
				out.push(heading(Math.max(1, 7 - head[1].length), [text(title.replace(/\s+/g, ' '))]));
			} else if (/^[ \t]*-{4,}[ \t]*$/.test(line)) {
				flush();
				i++;
				out.push(rule());
			} else if (LIST.test(line)) {
				flush();
				out.push(...this.lists(take((l) => LIST.test(l) && !/^[ \t]*-{4,}[ \t]*$/.test(l))));
				// The line after a list is words, however far in it begins.
				if (lines[i]?.trim() && /^(?: {2}|\t)/.test(lines[i])) words.push(lines[i++]);
			} else if (/^[|^]/.test(line)) {
				flush();
				out.push(...this.table(take((l) => /^[|^]/.test(l))));
			} else if (line.startsWith('>')) {
				flush();
				out.push(this.quote(take((l) => l.startsWith('>'))));
			} else if (/^(?: {2}|\t)(?![ \t]*<\/?[A-Za-z])/.test(line)) {
				flush();
				const typed = take((l) => /^(?: {2}|\t)/.test(l) && !LIST.test(l));
				out.push(
					codeBlock(
						typed
							.map((l) => l.replace(/^(?: {2}|\t)/, ''))
							.join('\n')
							.trimEnd()
					)
				);
			} else {
				words.push(line);
				i++;
			}
		}
		flush();
		this.nest--;
		return out;
	}

	private lists(lines: string[]): JSONContent[] {
		const items = lines.map((l) => {
			const [, more, mark, words] = LIST.exec(l)!;
			const deep = 1 + Math.floor(more.replace(/\t/g, '  ').length / 2);
			return { depth: Math.min(deep, MAX_LIST), ordered: mark === '-', words };
		});
		let i = 0;
		const read = (depth: number): JSONContent[] => {
			const out: JSONContent[] = [];
			while (i < items.length && items[i].depth >= depth) {
				const { ordered, depth: here } = items[i];
				const content: JSONContent[] = [];
				while (i < items.length && items[i].depth === here && items[i].ordered === ordered) {
					const blocks = itemContent(captioned(flowToBlocks(this.inline(items[i++].words))));
					if (i < items.length && items[i].depth > here) blocks.push(...read(here + 1));
					content.push({ type: 'listItem', content: blocks });
				}
				out.push(
					ordered
						? { type: 'orderedList', attrs: { start: 1, type: null }, content }
						: { type: 'bulletList', content }
				);
			}
			return out;
		};
		return read(1);
	}

	private quote(lines: string[]): JSONContent {
		const all = lines.map((l) => {
			const marks = /^>+/.exec(l)![0].length;
			return { depth: Math.min(marks, MAX_QUOTE), words: l.slice(marks).trimStart() };
		});
		let i = 0;
		const read = (depth: number): JSONContent => {
			const content: JSONContent[] = [];
			let flow: JSONContent[] = [];
			const flush = () => {
				content.push(...flowToBlocks(flow));
				flow = [];
			};
			while (i < all.length && all[i].depth >= depth) {
				if (all[i].depth > depth) {
					flush();
					content.push(read(depth + 1));
				} else {
					if (flow.length) flow.push(br());
					flow.push(...this.inline(all[i++].words));
				}
			}
			flush();
			return { type: 'blockquote', content: orEmpty(content) };
		};
		return read(1);
	}

	private table(lines: string[]): JSONContent[] {
		const rows = lines.map((l) => this.row(l));
		const made = table(rows);
		return made ? [made] : rows.flatMap((r) => r.flatMap((c) => c.blocks));
	}

	private row(line: string): Cell[] {
		const scanner = new Scanner(line);
		const parts: { mark: string; words: string }[] = [];
		let at = 0;
		for (let i = 1; i <= line.length; i++) {
			if (i < line.length && !/[|^]/.test(line[i])) {
				const span = /[<%[{(]/.test(line[i]) ? scanner.at(i) : null;
				if (span) i = span.end - 1;
				continue;
			}
			parts.push({ mark: line[at], words: line.slice(at + 1, i) });
			at = i;
		}
		// After the last mark there is only the end of the line, unless it was forgotten.
		if (!parts.at(-1)!.words.trim()) parts.pop();
		const cells: Cell[] = [];
		for (const { mark, words } of parts) {
			const last = cells.at(-1);
			if (words === '' && last) {
				last.colspan = (last.colspan ?? 1) + 1;
				continue;
			}
			const joined = words.trim() === ':::';
			const right = /^\s{2,}/.test(words);
			const left = /\s{2,}$/.test(words);
			cells.push({
				header: mark === '^',
				align: !words.trim()
					? null
					: left && right
						? 'center'
						: right
							? 'right'
							: left
								? 'left'
								: null,
				joined,
				blocks: joined ? [] : captioned(flowToBlocks(this.inline(words)))
			});
		}
		return cells;
	}

	// The words inside a block.

	/**
	 * Words with their marks. Code and the like come out as blocks among them
	 * (flowToBlocks). `open` holds the marks this is already inside of.
	 */
	private inline(src: string, open: ReadonlySet<string> = new Set(), mono = false): JSONContent[] {
		const out: JSONContent[] = [];
		if (++this.nest > MAX_NEST) {
			this.nest--;
			return [text(src.replace(/\s+/g, ' '))];
		}
		const scanner = new Scanner(src);
		const say = (s: string, asTyped = false) => {
			let t = s.replace(/[ \t\n]+/g, ' ');
			// DokuWiki shows these as dashes.
			if (!asTyped && !mono)
				t = t.replace(/(?<!-)-{2,3}(?!-)/g, (d) => (d.length === 3 ? '\u2014' : '\u2013'));
			if (t) out.push(text(t));
		};
		const re = new RegExp(SPECIAL);
		let at = 0;
		for (let m = re.exec(src); m; m = re.exec(src)) {
			const i = m.index;
			const found = this.special(src, i, m[0], scanner, open, mono);
			if (!found) {
				// Not what it looked like: words, and what follows may still be something.
				re.lastIndex = i + (m[0].length > 2 ? m[0].length : 1);
				if (/^(?:\*\*|__|''|~~)$/.test(m[0])) re.lastIndex = i + 2;
				continue;
			}
			say(src.slice(at, i));
			if (found.apart) {
				const last = out.at(-1);
				if (last?.type === 'text' && !/\s$/.test(last.text!) && found.nodes.length)
					out.push(text(' '));
			}
			if (found.typed !== undefined) say(found.typed, true);
			else out.push(...found.nodes);
			at = re.lastIndex = found.end;
			if (found.apart && found.nodes.length && /[\p{L}\p{N}<]/u.test(src[at] ?? ''))
				out.push(text(' '));
		}
		say(src.slice(at));
		this.nest--;
		return oneSpace(out);
	}

	private special(
		src: string,
		i: number,
		what: string,
		scanner: Scanner,
		open: ReadonlySet<string>,
		mono: boolean
	): { nodes: JSONContent[]; end: number; typed?: string; apart?: boolean } | null {
		const inside = (name: string, body: string, code = mono) =>
			this.inline(body, new Set([...open, name]), code);
		if (what in PAIRS) {
			if (open.has(what) || (what === '//' && src[i - 1] === ':')) return null;
			const close = closing(scanner, what, i + 2);
			if (close <= i + 2) return null;
			const nodes = withMark(
				inside(what, src.slice(i + 2, close), mono || what === "''"),
				PAIRS[what]
			);
			return { nodes, end: close + 2 };
		}
		if (what === '\\\\') {
			const next = src[i + 2];
			if (next !== undefined && !/[ \t\n]/.test(next)) return null;
			return { nodes: [br()], end: i + 2 + (next === undefined ? 0 : 1) };
		}
		if (what === '~~') {
			MACRO.lastIndex = i;
			const m = MACRO.exec(src);
			if (!m) return null;
			const name = m[0].slice(2, -2);
			this.macros.set(name, (this.macros.get(name) ?? 0) + 1);
			return { nodes: [], end: i + m[0].length };
		}
		if (/^(?:\w+:|www)/i.test(what)) {
			URL_AT.lastIndex = i;
			const m = URL_AT.exec(src);
			if (!m || open.has('link') || (i > 0 && /[\p{L}\p{N}]/u.test(src[i - 1]))) return null;
			let url = m[0];
			// An address in Wikipedia's style may end in a bracket of its own.
			if (src[i + url.length] === ')' && url.split('(').length > url.split(')').length) url += ')';
			// Marks around an address are not part of it.
			const mark = /(?:\*\*|__|''|\/\/)/.exec(url.slice(8));
			if (mark && open.has(mark[0])) url = url.slice(0, 8 + mark.index);
			const href = safeHref(/^www/i.test(url) ? `http://${url}` : url);
			return href ? { nodes: [text(url, [linkMark(href)])], end: i + url.length } : null;
		}
		const span = scanner.at(i);
		if (span) {
			if (span.kind === 'plain') return { nodes: [], typed: span.body, end: span.end };
			if (span.kind === 'note') return { nodes: this.footnote(span.body), end: span.end };
			if (span.kind === 'media')
				return { nodes: this.media(span.body, src.slice(i, span.end)), end: span.end };
			if (span.kind === 'link') {
				if (open.has('link')) return null;
				const nodes = this.link(span.body, src.slice(i, span.end), open, mono);
				return { nodes, end: span.end };
			}
			if (span.tag === 'nowiki') return { nodes: [], typed: span.body, end: span.end };
			const code = span.body.replace(/^[ \t]*\n/, '').trimEnd();
			if (span.tag === 'html' || span.tag === 'php') {
				this.note('changed', 'HTML and PHP code was kept as code, not run.');
				return { nodes: [codeBlock(code, span.tag)], end: span.end };
			}
			// <code php settings.php>: a language, or - for none, then the file's name.
			const [language, ...name] = span.attrs
				.replace(/\[[^\]]*\]/g, '')
				.trim()
				.split(/\s+/);
			const nodes = [
				codeBlock(code, /^[A-Za-z0-9_+#.][A-Za-z0-9_+#.-]{0,29}$/.test(language) ? language : null)
			];
			if (name.length)
				nodes.unshift(paragraph([text(cleanText(name.join(' ')), [{ type: 'code' }])]));
			return { nodes, end: span.end };
		}
		if (what !== '<') return null;
		EMAIL.lastIndex = i;
		const mail = EMAIL.exec(src);
		if (mail) {
			const nodes = [text(mail[1], open.has('link') ? [] : [linkMark(`mailto:${mail[1]}`)])];
			return { nodes, end: i + mail[0].length };
		}
		return this.tagInWords(src, i, scanner, open, inside);
	}

	private tagInWords(
		src: string,
		i: number,
		scanner: Scanner,
		open: ReadonlySet<string>,
		inside: (name: string, body: string) => JSONContent[]
	): { nodes: JSONContent[]; end: number; apart?: boolean } | null {
		const tag = tagAt(src, i);
		if (!tag) return null;
		const { name, attrs } = tag;
		const own = name === 'del' || name === 'sub' || name === 'sup';
		if (!own && !isKnown(name)) return null;
		if (tag.closes) return own ? null : { nodes: [], end: tag.end };
		// Its end, unless it is inside another of its kind, where only the outer counts.
		const written = src.slice(i + 1, i + 1 + name.length);
		const close =
			tag.alone || open.has(`<${name}`) ? -1 : closing(scanner, `</${written}>`, tag.end);
		if (own) {
			if (close < 0) return null;
			const nodes = inside(`<${name}`, src.slice(tag.end, close));
			const end = close + name.length + 3;
			if (name === 'del') return { nodes: withMark(nodes, TAG_MARKS.del), end };
			this.note(
				'changed',
				'Raised and lowered text became small text, or the characters made for it.'
			);
			return { nodes: script(nodes, name === 'sup'), end };
		}
		this.tally(name);
		if (name === 'br') return { nodes: [br()], end: tag.end };
		const boxed = BOXED.has(name);
		const words = tagWords(tag);
		const bold: Mark[] = [{ type: 'bold' }];
		const before = words.before.flatMap((s) => [text(cleanText(s), bold), text(' ')]);
		const after = words.after.map((s) => text(` (${cleanText(s)})`));
		const end = close < 0 ? tag.end : close + name.length + 3;
		let nodes = close < 0 ? [] : inside(`<${name}`, src.slice(tag.end, close));
		const id = opens(tag);
		const label = this.foldLabels.get(id);
		// The words on a button are the title of what it opens. A second one's stay.
		if (label && !this.moved.has(id) && plain(paragraph(nodes)).trim() === label) {
			this.moved.add(id);
			nodes = [];
		}
		const mark = tagMark(tag);
		if (mark) nodes = withMark(nodes, mark);
		const image = attrs.image ?? attrs.img;
		if (image) nodes = [...this.media(image, image), ...nodes];
		const url = attrs.url ?? attrs.href;
		if (url && !open.has('link')) {
			const href = this.address(url);
			if (href) nodes = withMark(nodes.length ? nodes : [text(url)], linkMark(href));
			else nodes.push(text(` (${cleanText(url)})`));
		}
		return { nodes: [...before, ...nodes, ...after], end, apart: boxed };
	}

	private footnote(body: string): JSONContent[] {
		const n = this.notes.length + 1;
		// Its place is held first: a note may have notes of its own.
		const note: JSONContent[] = [];
		this.notes.push(note);
		note.push(...(body.includes('\n') ? this.blocks(body) : flowToBlocks(this.inline(body))));
		return [text(`[${n}]`)];
	}

	/** Where a link's target leads, or null for one that no link here can hold. */
	private address(target: string): string | null {
		const t = target.trim();
		const wiki = /^([a-z0-9.]+)>(.*)$/is.exec(t);
		if (wiki) {
			const to = INTERWIKI[wiki[1].toLowerCase()];
			if (!to) return null;
			const [name, hash] = wiki[2].trim().split('#', 2);
			const path = encodeURI(name.replace(/ /g, '_')).replace(/[?#]/g, encodeURIComponent);
			return safeHref(
				to.replace('{NAME}', () => path) + (hash ? `#${encodeURIComponent(hash)}` : '')
			);
		}
		if (/^\\\\/.test(t)) return null;
		if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t) || /^(?:mailto|tel):/i.test(t)) return safeHref(t);
		if (/^(?:javascript|data|vbscript|file|blob|about):/i.test(t)) return null;
		if (/^www\./i.test(t)) return safeHref(`http://${t}`);
		if (/^[\w.+-]+@[\w-]+(?:\.[\w-]+)+(?:\?|$)/.test(t)) return safeHref(`mailto:${t}`);
		const hash = t.indexOf('#');
		const name = (hash < 0 ? t : t.slice(0, hash)).replace(/\?.*$/s, '');
		const page = this.ctx.link(name);
		const anchor = hash < 0 ? '' : sectionId(t.slice(hash + 1));
		return page && page + (anchor ? `#${anchor}` : '');
	}

	private link(
		body: string,
		typed: string,
		open: ReadonlySet<string>,
		mono: boolean
	): JSONContent[] {
		const bar = body.indexOf('|');
		const target = (bar < 0 ? body : body.slice(0, bar)).replace(/\s+/g, ' ').trim();
		const title = bar < 0 ? '' : body.slice(bar + 1).trim();
		let nodes = title ? this.inline(title, new Set([...open, 'link']), mono) : [];
		// A title holds words and pictures; any block in it is no part of a link.
		if (!nodes.every(isInline)) nodes = nodes.map((n) => (isInline(n) ? n : text(plain(n) || ' ')));
		if (!target) return nodes.length ? nodes : [text(typed)];
		const href = this.address(target);
		if (!nodes.length) {
			// As DokuWiki shows a link without a title: the heading it goes to, or the page's name.
			const outside = /:\/\/|^\\\\|^www\.|@/.test(target);
			const name = target.replace(/^[a-z0-9.]+>/i, '');
			const [page, section] = name.split('#', 2);
			const last = page
				.replace(/[:;]+\s*$/, '')
				.split(/[:;]/)
				.pop();
			nodes = [text(cleanText(outside ? target : section?.trim() || last?.trim() || target))];
		}
		if (href) return withMark(nodes, linkMark(href));
		this.note('changed', 'Links with an address that cannot be kept are now text.');
		return plain(paragraph(nodes)).includes(target)
			? nodes
			: [...nodes, text(` (${cleanText(target)})`)];
	}

	private media(body: string, typed: string): JSONContent[] {
		const bar = body.indexOf('|');
		const place = bar < 0 ? body : body.slice(0, bar);
		const title = (bar < 0 ? '' : body.slice(bar + 1)).replace(/\s+/g, ' ').trim();
		const plugin = /^\s*([a-z][a-z0-9_-]*)>(.*)$/is.exec(place);
		if (plugin) return this.pluginMedia(plugin[1].toLowerCase(), plugin[2].trim(), title, typed);
		const right = /^\s/.test(place);
		const left = /\s$/.test(place);
		const side = left && right ? 'center' : right ? 'right' : left ? 'left' : null;
		const [, src, asked = ''] = /^([\s\S]*?)(?:\?([^?]*))?$/.exec(place.trim())!;
		if (!src) return [text(typed)];
		const name = cleanText(title || src.split(/[:/]/).pop() || src);
		if (isRemote(src)) {
			const href = safeHref(place.trim());
			this.note('changed', 'Pictures and files on other sites are now links to them.');
			return href ? [text(title || href, [linkMark(href)])] : [text(typed)];
		}
		const found = this.ctx.media(src);
		if (!found || 'problem' in found) {
			const about = cleanText(src).slice(0, 200);
			if (found) this.note('left-out', `The file ${about} ${found.problem}.`);
			else this.note('missing', `The file ${about} was not in the wiki's files.`);
			const missing = src.split(/[:/]/).pop() ?? src;
			return [text(title && title !== missing ? `${title} (${cleanText(missing)})` : name)];
		}
		const { file, image } = found;
		if (!image || /\blinkonly\b/.test(asked))
			return [text(name, [linkMark(`import:${file.name}`)])];
		const width = Number(/(?:^|&)(\d{1,5})(?:x\d{1,5})?(?:&|$)/.exec(asked)?.[1] ?? 0);
		const share = Math.round((width / PAGE_WIDTH) * 100);
		return [
			{
				type: 'image',
				attrs: {
					src: `import:${file.name}`,
					alt: title || null,
					title: null,
					size: width && share < 100 ? Math.max(10, share) : null,
					side,
					caption: null
				}
			}
		];
	}

	/** {{page>...}}, {{youtube>...}} and the others that plugins add. */
	private pluginMedia(name: string, what: string, title: string, typed: string): JSONContent[] {
		this.tally(`{{${name}>}}`);
		if (name === 'page' || name === 'section') {
			const [page] = what.split('&', 1);
			const href = this.address(page);
			if (href) return [text(cleanText(title || page), [linkMark(href)])];
		}
		if ((name === 'youtube' || name === 'vimeo') && /^[\w-]{4,20}(?:[?&]|$)/.test(what)) {
			const id = /^[\w-]+/.exec(what)![0];
			const url =
				name === 'youtube' ? `https://www.youtube.com/watch?v=${id}` : `https://vimeo.com/${id}`;
			return [text(cleanText(title) || url, [linkMark(url)])];
		}
		if (name === 'tag' || name === 'rss')
			return [text(cleanText([what, title].filter(Boolean).join(' ')))];
		return [text(cleanText(typed))];
	}
}

/** Words with one space where taking something out left two, and none after a break. */
function oneSpace(nodes: JSONContent[]): JSONContent[] {
	let spaced = false;
	const out = nodes.map((n) => {
		if (n.type !== 'text') {
			spaced = n.type === 'hardBreak';
			return n;
		}
		const s = spaced ? n.text!.replace(/^ +/, '') : n.text!;
		if (s) spaced = s.endsWith(' ');
		return { ...n, text: s };
	});
	return tidy(out).map((n) =>
		n.type === 'text' ? { ...n, text: n.text!.replace(/ {2,}/g, ' ') } : n
	);
}

/** Where a mark closes, passing over whatever is taken whole; -1 when it does not. */
function closing(scanner: Scanner, mark: string, from: number): number {
	const { src } = scanner;
	for (let i = from; ;) {
		const at = scanner.seek(mark, i);
		if (at < 0) return -1;
		// Is there something between that takes this one in?
		const re = /<(?=code|file|nowiki|html|php)|%%|\[\[|\{\{|\(\(|:\/\//gi;
		re.lastIndex = i;
		let next = -1;
		for (let m = re.exec(src); m && m.index <= at; m = re.exec(src)) {
			if (m[0] === '://') {
				// The // of an address closes nothing.
				if (mark === '//' && m.index + 1 === at) next = at + 2;
				if (next > 0) break;
				continue;
			}
			const span = scanner.at(m.index);
			if (span && span.end > at) {
				next = span.end;
				break;
			}
			if (span) re.lastIndex = span.end;
		}
		if (next < 0) return at;
		i = next;
	}
}

const isColumn = (t: Tag) =>
	t.name === 'col' ||
	(t.name === 'wrap' &&
		!t.alone &&
		t.rest
			.toLowerCase()
			.split(' ')
			.some((k) => COLUMN_KINDS.has(k)));

/** A column's width in twelfths of the page, when it says. */
function columnWidth(t: Tag): number | null {
	if (t.name === 'wrap') {
		const kinds = t.rest.toLowerCase().split(' ');
		const named = kinds.find((k) => THIRDS[k]);
		if (named) return THIRDS[named];
		const share = /(?:^| )(\d{1,3})%/.exec(t.rest);
		return share ? (Number(share[1]) / 100) * 12 : null;
	}
	for (const at of ['md', 'lg', 'sm', 'xs']) {
		const n = Number(t.attrs[at]);
		if (n >= 1 && n <= 12) return n;
	}
	return null;
}

/**
 * Columns in rows, as their widths fill a row's twelve. A row of two or three
 * is columns here, one of four is two rows of two, and any other stacks.
 */
function columns(
	cols: { width: number | null; blocks: JSONContent[] }[],
	depth: number
): JSONContent[] {
	const rows: (typeof cols)[] = [];
	let used = Infinity;
	for (const c of cols) {
		const w = c.width ?? 0.001;
		if (used + w > 12.5) {
			rows.push([]);
			used = 0;
		}
		rows.at(-1)!.push(c);
		used += w;
	}
	const pairs = rows.flatMap((r) => (r.length === 4 ? [r.slice(0, 2), r.slice(2)] : [r]));
	return pairs.flatMap((r) => {
		if (r.length < 2 || r.length > 3 || depth > 3) return r.flatMap((c) => c.blocks);
		const [a, b] = r.map((c) => c.width ?? 1);
		const layout = r.length === 3 ? '1:1:1' : a / b >= 1.5 ? '2:1' : b / a >= 1.5 ? '1:2' : '1:1';
		return [
			{
				type: 'columns',
				attrs: { layout },
				content: r.map((c) => ({ type: 'column', content: orEmpty(c.blocks) }))
			}
		];
	});
}

/** The look a tag gives its words, where the editor has it. */
function tagMark(t: Tag): Mark | null {
	const a = t.attrs;
	if (t.name === 'text') {
		if (/^(?:bold|bolder|strong|[6-9]00)$/i.test(a.weight ?? '')) return { type: 'bold' };
		if (/^(?:x?-?large|lg|huge|h[1-3])$/i.test(a.size ?? '')) return LARGE;
		if (/^(?:x?-?small|sm|xs)$/i.test(a.size ?? '')) return SMALL;
		return null;
	}
	return TAG_MARKS[t.name] ?? null;
}

/** A note's blocks with its number before its first words. */
export function numbered(n: number, blocks: JSONContent[]): JSONContent[] {
	const [first, ...rest] = blocks;
	const mark = text(`[${n}] `);
	if (first?.type !== 'paragraph') return [paragraph([text(`[${n}]`)]), ...blocks];
	return [paragraph(tidy([mark, ...(first.content ?? [])])), ...rest];
}

/** A picture alone in its paragraph shows its title under it. */
function captioned(blocks: JSONContent[]): JSONContent[] {
	return blocks.map((b) => {
		const [img, ...more] = b.type === 'paragraph' ? trimInline(b.content ?? []) : [];
		if (img?.type !== 'image' || more.length || !img.attrs?.alt) return b;
		return { ...b, content: [{ ...img, attrs: { ...img.attrs, caption: img.attrs.alt } }] };
	});
}
