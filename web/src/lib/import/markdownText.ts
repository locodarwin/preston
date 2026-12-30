// Markdown read by the app's own reader (docs/extensions.ts), with what a
// stranger's file needs around it: no HTML is read as HTML, a file made to
// take forever to read is kept as plain words, a long one is read in pieces,
// and footnotes and [[wiki links]] are understood.
import { getSchema, type JSONContent } from '@tiptap/core';
import type { Schema } from '@tiptap/pm/model';
import { Marked, Tokenizer, type marked, type Tokens } from 'marked';
import { boundedTable } from '../docs/tableBudget';
import { docExtensions } from '../docs/extensions';
import { markdownReader, type MarkdownManager } from '../docs/ownMarkdown';
import { cleanText, type Notices, type Pace } from './common';
import {
	depthOf,
	flowToBlocks,
	isInline,
	itemContent,
	orEmpty,
	paragraph,
	plain,
	text,
	tidy
} from './nodes';

export interface MarkdownBlock {
	node: JSONContent;
	/** The numbers of the footnotes in it. */
	notes: number[];
}

export interface MarkdownRead {
	blocks: MarkdownBlock[];
	/** Each footnote's blocks, by its number. */
	notes: Map<number, JSONContent[]>;
}

// A footnote's number while the text is read, between two characters no text
// may hold (they are taken out of it first).
const OPEN = '\ufdd0';
const CLOSE = '\ufdd1';
const MARKED = /\ufdd0(\d+)\ufdd1/g;

/** A [[link]] as the reader gives it, for the import to point somewhere. */
export const NAME_LINK = 'import-name:';

const HTML =
	'a abbr address article aside b bdi bdo big blockquote body br caption center cite code col colgroup dd del details dfn div dl dt em figcaption figure font footer h1 h2 h3 h4 h5 h6 head header hr html i img ins kbd li link main mark meta nav ol p picture pre q rp rt ruby s samp section small source span strike strong sub summary sup table tbody td tfoot th thead time title tr tt u ul var video audio wbr';
const KNOWN = new Set(HTML.split(' '));
const TAG = /^<(\/?)([a-z][a-z0-9]*)((?:\s+[^<>"']*(?:(?:"[^"<]*"|'[^'<]*')[^<>"']*)*)?)\s*\/?>/i;
const HIDDEN =
	/^<(script|style|template|iframe|object|embed|svg|noscript)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/i;
const STRONG: Record<string, string> = {
	b: 'strong',
	strong: 'strong',
	i: 'em',
	em: 'em',
	cite: 'em',
	s: 'del',
	del: 'del',
	strike: 'del'
};

/** What was read while the HTML in it was taken out. */
let seen = { tags: 0, hidden: 0 };
/** The definitions of links in the text being read; anything else like one is words. */
let defined = new Set<string>();

const attribute = (attrs: string, name: string) => {
	const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(attrs);
	return m ? unescapeHtml(m[1] ?? m[2] ?? m[3] ?? '') : '';
};
const unescapeHtml = (s: string) =>
	s.replace(
		/&(amp|lt|gt|quot|#39);/g,
		(_, e: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[e]!
	);

/** A reader of its own, which the app's Markdown takes in place of the shared one. */
function reader(): typeof marked {
	const m = new Marked({ gfm: true });
	m.use({
		tokenizer: {
			table: boundedTable(),
			// A block of HTML: its words, a paragraph for each block in it.
			html(src) {
				const hidden = HIDDEN.exec(src.trimStart());
				if (hidden) {
					seen.hidden++;
					const raw = src.slice(0, src.length - src.trimStart().length + hidden[0].length);
					return { type: 'space', raw } as unknown as Tokens.HTML;
				}
				const block = Tokenizer.prototype.html.call(this, src) as Tokens.HTML | undefined;
				if (!block) return undefined;
				const words = block.raw
					.replace(/<!--[\s\S]*?(?:-->|$)/g, () => (seen.hidden++, ''))
					.replace(
						/<\/?(?:p|div|center|section|article|h[1-6]|li|ul|ol|table|tr|blockquote|summary|details|figure|figcaption|header|footer|aside|main|dl|dt|dd|pre|hr)\b[^<>]*>/gi,
						() => (seen.tags++, '\n\n')
					)
					.replace(/<\/?t[dh]\b[^<>]*>/gi, ' ');
				const tokens = words
					.split(/\n[ \t]*\n/)
					.map((s) => s.trim())
					.filter(Boolean)
					.map((s) => ({ type: 'paragraph', raw: s, text: s, tokens: this.lexer.inlineTokens(s) }));
				if (!tokens.length) return { type: 'space', raw: block.raw } as unknown as Tokens.HTML;
				return { type: 'htmlWords', raw: block.raw, tokens } as unknown as Tokens.HTML;
			},
			def(src) {
				const token = Tokenizer.prototype.def.call(this, src);
				return token && defined.has(token.raw.trim()) ? token : undefined;
			},
			// A tag among words: what it means where the editor has it, or nothing.
			tag(src) {
				const say = (raw: string, words: string) =>
					({ type: 'text', raw, text: words }) as unknown as Tokens.Tag;
				if (src.startsWith('<!--')) {
					const end = src.indexOf('-->');
					if (end < 0) return say('<', '<');
					seen.hidden++;
					return say(src.slice(0, end + 3), '');
				}
				const hidden = HIDDEN.exec(src);
				if (hidden) {
					seen.hidden++;
					return say(hidden[0], '');
				}
				const t = TAG.exec(src);
				const name = t?.[2].toLowerCase() ?? '';
				// Not HTML: someone's own <angle brackets>.
				if (!t || !KNOWN.has(name)) return src.startsWith('<') ? say('<', '<') : undefined;
				seen.tags++;
				if (t[1]) return say(t[0], '');
				if (name === 'br') return { type: 'br', raw: t[0] } as unknown as Tokens.Tag;
				if (name === 'img') {
					const href = attribute(t[3], 'src');
					const alt = attribute(t[3], 'alt');
					return {
						type: 'image',
						raw: t[0],
						href,
						title: null,
						text: alt
					} as unknown as Tokens.Tag;
				}
				const small = name === 'sub' || name === 'sup';
				const kind = name === 'a' ? 'link' : small ? 'textStyle' : STRONG[name];
				const end = kind ? src.toLowerCase().indexOf(`</${name}>`, t[0].length) : -1;
				if (!kind || end < 0 || end > 20_000) return say(t[0], '');
				const inside = src.slice(t[0].length, end);
				const token = { type: kind, raw: src.slice(0, end + name.length + 3), text: inside };
				return {
					...token,
					...(kind === 'link' ? { href: attribute(t[3], 'href'), title: null } : {}),
					...(small ? { match: ['', undefined, 'small'] } : {}),
					tokens: this.lexer.inlineTokens(inside)
				} as unknown as Tokens.Tag;
			}
		},
		extensions: [
			{
				// Obsidian's and other wikis' links and pictures.
				name: 'nameLink',
				level: 'inline',
				start: (src: string) => src.search(/!?\[\[/),
				tokenizer(src: string) {
					const w = /^(!?)\[\[([^[\]|\n]{1,300})(?:\|([^[\]\n]{1,300}))?\]\]/.exec(src);
					if (!w) return undefined;
					const [raw, picture, to, words] = w;
					if (picture)
						return { type: 'image', raw, href: NAME_LINK + to, title: null, text: words ?? '' };
					const shown = words ?? to.replace(/^.*\//, '').replace('#', ': ').replace(/^: /, '');
					const tokens = [{ type: 'text', raw: shown, text: shown }];
					return { type: 'link', raw, href: NAME_LINK + to, title: null, text: shown, tokens };
				}
			}
		]
	});
	return m as unknown as typeof marked;
}

let shared: { manager: MarkdownManager; schema: Schema } | null = null;
function parts() {
	if (!shared) {
		const extensions = docExtensions();
		shared = {
			manager: markdownReader(extensions, reader()),
			schema: getSchema(extensions)
		};
	}
	return shared;
}

/** A piece of the text is read once it is this long, at the next place it can be cut. */
const PIECE = 12_000;
/** Longer than this without such a place, it is cut at any empty line. */
const LONG = 200_000;
/** More marks than this in one paragraph take too long to pair up. */
const MAX_MARKS = 2000;
/** Folds and columns open inside each other past this many have their marks taken out. */
const MAX_HELD = 12;
/** Lists and quotes nested deeper than this on one line are words. */
const DEEP = /^[ \t]*(?:(?:[-*+>]|\d{1,9}[.)])[ \t]*){13,}/;

/** The text in pieces that read the same apart as together; `typed` ones are words alone. */
function* pieces(lines: string[]): Generator<{ text: string; typed: boolean; at: number }> {
	let piece: string[] = [];
	let size = 0;
	let fence: string | null = null;
	/** Columns and folds of the app's own, which go on past empty lines. */
	let held = 0;
	/** How many of them were too deep to be read, whose ends are still to come. */
	let over = 0;
	let from = 0;
	let marks = 0;
	let deep = false;
	let block = 0;
	const cut = (at: number) => {
		const out = { text: piece.join('\n'), typed: false, at };
		piece = [];
		size = 0;
		block = 0;
		return out;
	};
	for (let i = 0; i <= lines.length; i++) {
		let line = lines[i] ?? '';
		const blank = !line.trim() || i === lines.length;
		if (blank && fence === null) {
			if (marks > MAX_MARKS || deep) {
				// Only this paragraph is words; what came before it reads as it should.
				const typed = piece.splice(block);
				if (piece.length) yield cut(from);
				yield { text: typed.join('\n'), typed: true, at: i };
				piece = [];
				size = 0;
				held = 0;
			}
			marks = 0;
			deep = false;
		}
		if (i === lines.length) break;
		const safe =
			fence === null &&
			held === 0 &&
			!lines[i - 1]?.trim() &&
			/^(?:#{1,6}[ \t]|[\p{L}\p{N}"'\u201c\u2018(]|\*{1,3}[^\s*]|_{1,3}[^\s_])/u.test(line) &&
			!/^\d+[.)]/.test(line);
		if (piece.length && ((size > PIECE && safe) || (size > LONG && blank && fence === null))) {
			yield cut(i);
			held = 0;
			over = 0;
			from = i;
		}
		const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
		if (f && fence === null) fence = f[1];
		else if (f && fence !== null && f[1][0] === fence[0] && f[1].length >= fence.length)
			fence = null;
		else if (fence === null) {
			if (/^(?:<details|<!-- preston:(?:columns|table -->))/.test(line)) {
				if (held < MAX_HELD) held++;
				else {
					over++;
					line = line.replace(/^<[^>]*>/, '');
				}
			} else if (/^(?:<\/details>|<!-- preston:(?:end|table-end) -->)/.test(line)) {
				if (over) {
					over--;
					line = line.replace(/^<[^>]*>/, '');
				} else if (held) held--;
			}
			for (const c of line)
				if (c === '*' || c === '_' || c === '[' || c === '`' || c === '<') marks++;
			if (DEEP.test(line) && !/^[-*_\s]+$/.test(line)) deep = true;
			if (/^[ \t]{60,}/.test(line)) deep = true;
		}
		if (blank) block = piece.length + 1;
		piece.push(line);
		size += line.length + 1;
	}
	if (piece.length) yield cut(lines.length);
}

const words = (s: string): JSONContent[] =>
	s.split(/\n[ \t]*\n/).flatMap((p) => {
		const t = p.replace(/\s+/g, ' ').trim();
		return t ? [paragraph([text(t)])] : [];
	});

const FOOTNOTE = /^ {0,3}\[\^([^\]\s]{1,100})\]:[ \t]*(.*)$/;
const LABEL = /^ {0,3}\[(\^?(?:[^\]\\\n]|\\.){1,200})\]:/;
/** A link's address kept apart from it: [bell]: https://example.com. One word more is only words. */
const DEFINITION =
	/^ {0,3}\[(?!\^)((?:[^\]\\\n]|\\.){1,200})\]:[ \t]*(<[^<>\n]*>|(?=[/#]|\S*[/:]\S|\S*\.\w)[^<\s]\S*)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?[ \t]*$/;
const REFERENCE = /\[((?:[^[\]\\\n]|\\.){1,200})\]/g;
const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/** The editor's schema, which what an import makes has to fit. */
export const editorSchema = () => parts().schema;

/** Reads Markdown as blocks the editor can hold. */
export async function readMarkdown(
	source: string,
	where: string,
	notices: Notices,
	pace: Pace,
	/** The first footnote's number. */
	number = 1
): Promise<MarkdownRead> {
	const src = cleanText(source).replace(/[\ufdd0-\ufdef]/g, '');
	const taken = { tags: 0, hidden: 0 };

	// Footnotes and link addresses are taken out first: each may be used
	// anywhere in the text, which is read in pieces.
	const body: string[] = [];
	const definitions = new Map<string, { line: string; href: string }>();
	const written = new Map<string, string[]>();
	let fence: string | null = null;
	const all = src.split('\n');
	// One that nothing refers to is words somebody wrote, and stays where it is.
	const wanted = new Set<string>();
	for (const line of all)
		if (line.includes('['))
			for (const m of line.replace(LABEL, '').matchAll(REFERENCE)) wanted.add(norm(m[1]));
	for (let i = 0; i < all.length; i++) {
		const line = all[i];
		const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
		if (f && fence === null) fence = f[1];
		else if (f && fence !== null && f[1][0] === fence[0] && f[1].length >= fence.length)
			fence = null;
		const note = fence === null && !f ? FOOTNOTE.exec(line) : null;
		if (note && wanted.has(`^${norm(note[1])}`) && !written.has(norm(note[1]))) {
			const text = [note[2]];
			// Its further paragraphs are set in.
			for (;;) {
				const next = all[i + 1];
				if (next === undefined) break;
				if (/^(?: {2,}|\t)\S/.test(next)) text.push(next.trim());
				else if (!next.trim() && /^(?: {2,}|\t)\S/.test(all[i + 2] ?? '')) text.push('');
				else if (next.trim() && text.at(-1) && !/^ {0,3}(?:\[\^|#|>|[-*+] |```|~~~)/.test(next))
					text.push(next);
				else break;
				i++;
			}
			written.set(norm(note[1]), text);
			continue;
		}
		const link = fence === null && !f ? DEFINITION.exec(line) : null;
		const key = link ? norm(link[1]) : '';
		if (link && wanted.has(key)) {
			if (!definitions.has(key)) definitions.set(key, { line, href: link[2] });
		} else body.push(line);
	}

	const notes = new Map<number, JSONContent[]>();
	const numbers = new Map<string, number>();
	const names = new Map<number, string>();
	/** One piece of Markdown as blocks, with its footnotes as marks. */
	const read = (md: string): JSONContent[] => {
		const ready = md.replace(/\[\^([^\]\s]{1,100})\]/g, (typed, id: string) => {
			const key = norm(id);
			if (!written.has(key)) return typed;
			let n = numbers.get(key);
			if (n === undefined) {
				n = number + numbers.size;
				numbers.set(key, n);
				names.set(n, typed);
			}
			return `${OPEN}${n}${CLOSE}`;
		});
		const links = (defined = new Set<string>());
		for (const m of ready.matchAll(REFERENCE)) {
			const to = definitions.get(norm(m[1]));
			if (to) links.add(to.line.trim());
		}
		seen = { tags: 0, hidden: 0 };
		const out = parse(links.size ? `${ready}\n\n${[...links].join('\n')}` : ready);
		taken.tags += seen.tags;
		taken.hidden += seen.hidden;
		return out;
	};

	const found: JSONContent[] = [];
	const took = (nodes: JSONContent[]) => {
		for (const n of nodes) found.push(n);
	};
	for (const p of pieces(body)) {
		await pace.step(p.at / (body.length || 1));
		if (p.typed) {
			notices.add(
				'changed',
				where,
				'A part too tangled to read as Markdown was kept as plain text.'
			);
			took(words(p.text));
		} else took(read(p.text));
	}
	// Notes may have notes: the list grows while it is read.
	for (const [key] of numbers)
		notes.set(numbers.get(key)!, read(written.get(key)!.join('\n').trim()));
	// What referred to these was words after all, such as code.
	for (const [key, lines] of written)
		if (!numbers.has(key)) took(words(`[^${key}]: ${lines.join('\n')}`));

	if (definitions.size) {
		const used = new Set<string>();
		const see = (n: JSONContent) => {
			for (const m of n.marks ?? []) if (m.type === 'link') used.add(String(m.attrs?.href));
			if (n.type === 'image') used.add(String(n.attrs?.src));
			n.content?.forEach(see);
		};
		found.forEach(see);
		for (const list of notes.values()) list.forEach(see);
		for (const { line, href } of definitions.values())
			if (!used.has(href.replace(/^<(.*)>$/, '$1'))) took(words(line));
	}

	const blocks = found.map((n) => numbered(n, names));
	const inNotes = new Map<number, number[]>();
	for (const [n, list] of notes) {
		const read = list.map((b) => numbered(b, names));
		notes.set(n, orEmpty(read.map((b) => b.node)));
		inNotes.set(
			n,
			read.flatMap((b) => b.notes)
		);
	}
	// A note's own notes belong where it does.
	const called = new Set<number>();
	for (const b of blocks) {
		const all = new Set(b.notes);
		for (const n of all) for (const k of inNotes.get(n) ?? []) if (!called.has(k)) all.add(k);
		b.notes = [...all].filter((n) => !called.has(n));
		for (const n of b.notes) called.add(n);
	}
	// Called only from code, where it shows as typed: words, then.
	for (const [n, list] of [...notes])
		if (!called.has(n)) {
			for (const node of [paragraph([text(`${names.get(n)}:`)]), ...list])
				blocks.push({ node, notes: [] });
			notes.delete(n);
		}
	notices.add('changed', where, 'HTML tags were taken out and their words kept.', taken.tags);
	notices.add(
		'left-out',
		where,
		'Scripts, styles and comments in HTML were left out.',
		taken.hidden
	);
	return { blocks, notes };
}

/** A block with its footnotes' marks as [1], and which they are. */
function numbered(block: JSONContent, names: Map<number, string>): MarkdownBlock {
	const notes: number[] = [];
	const walk = (n: JSONContent): JSONContent => {
		if (n.type === 'text') {
			const code = n.marks?.some((m) => m.type === 'code');
			// A line's end within a paragraph is a space.
			const typed = n.text!.replace(/[ \t]*\n[ \t]*/g, ' ');
			if (!typed.includes(OPEN)) return typed === n.text ? n : { ...n, text: typed };
			const s = typed.replace(MARKED, (_, d: string) => {
				if (code) return names.get(Number(d)) ?? '';
				notes.push(Number(d));
				return `[${d}]`;
			});
			return { ...n, text: s };
		}
		const attrs = n.attrs && { ...n.attrs };
		for (const [k, v] of Object.entries(attrs ?? {}))
			if (typeof v === 'string')
				attrs![k] = v.replace(MARKED, (_, d: string) => names.get(Number(d)) ?? '');
		const content = n.content?.map((c) =>
			n.type === 'codeBlock' && c.text
				? { ...c, text: c.text.replace(MARKED, (_, d: string) => names.get(Number(d)) ?? '') }
				: walk(c)
		);
		return { ...n, ...(attrs ? { attrs } : {}), ...(content ? { content } : {}) };
	};
	return { node: walk(block), notes };
}

function parse(md: string): JSONContent[] {
	if (!md.trim()) return [];
	const { manager } = parts();
	let nodes: JSONContent[];
	try {
		nodes = manager.parse(md).content ?? [];
	} catch {
		// Nested past what can be read: its words are still there.
		return words(md);
	}
	return asHeld(nodes);
}

/** Nodes as blocks that the editor's schema takes, or as their words where it can't. */
export function asHeld(nodes: JSONContent[]): JSONContent[] {
	const { schema } = parts();
	return flowToBlocks(nodes.flatMap(held)).map((n) => {
		try {
			if (depthOf(n) > 60) throw new Error('deep');
			schema.nodeFromJSON(n).check();
			return n;
		} catch {
			return paragraph([text(plain(n).replace(/\s+/g, ' ').trim() || ' ')]);
		}
	});
}

const HOLDERS = new Set([
	'blockquote',
	'callout',
	'column',
	'fold',
	'tableCell',
	'tableHeader',
	'doc'
]);

/** A node as the schema takes it, or its parts where it cannot be. */
function held(n: JSONContent): JSONContent[] {
	if (n.type === 'text') return n.text ? [n] : [];
	if (n.type === 'viewEmbed' || n.type === 'reportEmbed' || n.type === 'drawingEmbed')
		return n.attrs?.name ? [paragraph([text(String(n.attrs.name))])] : [];
	if (n.type === 'noteStyle') return [];
	if (!n.content) return HOLDERS.has(n.type ?? '') ? [{ ...n, content: [paragraph()] }] : [n];
	const content = n.content.flatMap(held);
	if (n.type === 'paragraph' || n.type === 'heading') {
		// A block among the words stands after them.
		const inline = tidy(content.filter(isInline));
		const line: JSONContent = { ...n, content: inline };
		if (!inline.length) delete line.content;
		return [line, ...content.filter((c) => !isInline(c))];
	}
	if (n.type === 'fold') {
		const title = content[0]?.type === 'foldTitle' ? content[0] : { type: 'foldTitle' };
		const rest = content[0]?.type === 'foldTitle' ? content.slice(1) : content;
		return [{ ...n, content: [title, ...orEmpty(flowToBlocks(rest))] }];
	}
	if (n.type === 'listItem' || n.type === 'taskItem')
		return [{ ...n, content: itemContent(orEmpty(flowToBlocks(content))) }];
	if (HOLDERS.has(n.type ?? '')) return [{ ...n, content: orEmpty(flowToBlocks(content)) }];
	return content.length ? [{ ...n, content }] : [];
}
