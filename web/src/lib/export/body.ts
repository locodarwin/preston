// A section's body made safe to write. What comes in is JSON that may be from
// an import or a device that made it by hand, so nothing about it is taken on
// trust. What comes out is the editor's own shape (docs/extensions.ts), only
// with known nodes in places they may be, attributes held to what they can
// say, links that go to the web, and no more depth than a reader can follow.
// Every format writes from this, and none of them checks again.
import type { JSONContent } from '@tiptap/core';
import {
	CALLOUT_KINDS,
	CALLOUT_NAMES,
	HIGHLIGHT_COLORS,
	IMAGE_SIDES,
	imageSize,
	PAGE_FONTS,
	WORD_SIZES,
	type CalloutKind,
	type HighlightColor,
	type ImageSide,
	type PageFont,
	type WordSize
} from './editorNames';
import type { Notices } from './job';
import { cleanLine, cleanText } from './text';

export type Mark =
	| { type: 'bold' | 'italic' | 'underline' | 'strike' | 'code' }
	| { type: 'highlight'; attrs: { color: HighlightColor } }
	| { type: 'textStyle'; attrs: { font: PageFont | null; size: WordSize | null } }
	| { type: 'link'; attrs: { href: string; title?: string } };

export interface TextNode {
	type: 'text';
	text: string;
	marks?: Mark[];
}
export interface ImageNode {
	type: 'image';
	attrs: {
		src: string;
		alt: string;
		title: string | null;
		size: number | null;
		side: ImageSide | null;
		caption: string | null;
	};
	marks?: Mark[];
}
export type Inline = TextNode | ImageNode | { type: 'hardBreak'; marks?: Mark[] };

export type Align = 'left' | 'center' | 'right' | null;
export interface Cell {
	type: 'tableCell' | 'tableHeader';
	attrs: { colspan: number; rowspan: number; colwidth: number[] | null; align: Align };
	content: Block[];
}
export interface ListItem {
	type: 'listItem';
	content: Block[];
}
export interface TaskItem {
	type: 'taskItem';
	attrs: { checked: boolean };
	content: Block[];
}
export type ListType = 'a' | 'A' | 'i' | 'I' | null;
export type Block =
	| { type: 'paragraph'; content: Inline[] }
	| { type: 'heading'; attrs: { level: number }; content: Inline[] }
	| { type: 'codeBlock'; attrs: { language: string | null }; content: TextNode[] }
	| { type: 'blockquote'; content: Block[] }
	| { type: 'bulletList'; content: ListItem[] }
	| { type: 'orderedList'; attrs: { start: number; type: ListType }; content: ListItem[] }
	| { type: 'taskList'; content: TaskItem[] }
	| { type: 'horizontalRule' }
	| { type: 'table'; content: { type: 'tableRow'; content: Cell[] }[] }
	| { type: 'callout'; attrs: { kind: CalloutKind }; content: Block[] }
	| {
			type: 'columns';
			attrs: { layout: string };
			content: { type: 'column'; content: Block[] }[];
	  }
	| { type: 'fold'; attrs: { open: boolean }; content: Block[] }
	| { type: 'foldTitle'; content: TextNode[] }
	| { type: 'pageStyle'; attrs: { font: PageFont | null; size: 'small' | 'large' | null } };

export interface CleanOptions {
	notices: Notices;
	/** Whose body it is, for the notices. */
	where: string;
	/** Keeps links to places in the app, for a file that will be read back into it. */
	appLinks?: boolean;
}

/** Nodes inside nodes past this are read as plain text. */
const DEEPEST = 24;
const MOST_SPAN = 60;
const LONGEST_LINK = 2000;

type Loose = { [key: string]: unknown };
const isObject = (v: unknown): v is Loose =>
	typeof v === 'object' && v !== null && !Array.isArray(v);
const childrenOf = (node: Loose): Loose[] =>
	Array.isArray(node.content) ? node.content.filter(isObject) : [];
const attrsOf = (node: Loose): Loose => (isObject(node.attrs) ? node.attrs : {});
const oneOf = <T extends string>(list: readonly T[], v: unknown): T | null =>
	list.includes(v as T) ? (v as T) : null;
const wholeNumber = (v: unknown, low: number, high: number, otherwise: number): number =>
	typeof v === 'number' && Number.isInteger(v) && v >= low && v <= high ? v : otherwise;

/** All the text in a node, however deep, a line to each block. */
function textIn(node: Loose): string {
	const out: string[] = [];
	const left: Loose[] = [node];
	while (left.length) {
		const n = left.pop()!;
		if (n.type === 'text') out.push(cleanText(n.text));
		else if (n.type === 'hardBreak') out.push('\n');
		else {
			if (out.length && !/\n$/.test(out[out.length - 1])) out.push('\n');
			const kids = childrenOf(n);
			for (let i = kids.length - 1; i >= 0; i--) left.push(kids[i]);
		}
	}
	return out.join('').trim();
}

/**
 * A link's address when it is safe to write: the web, mail or a phone number,
 * spelled so that no format can misread it. 'app' is a place in the app, which
 * means nothing in a file; null is an address to drop.
 */
export function safeAddress(value: unknown): { href: string } | { app: string } | null {
	if (typeof value !== 'string' || value.length > LONGEST_LINK) return null;
	// As a browser reads it: no space around it, no tabs or line ends inside.
	const href = cleanText(value)
		.trim()
		.replace(/[\t\n]/g, '');
	if (/^\/(?![/\\])/.test(href)) return { app: href.replace(/[\s()<>"'\\`]/g, encodeURIComponent) };
	const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(href)?.[1].toLowerCase();
	if (!scheme || !['http', 'https', 'mailto', 'tel'].includes(scheme)) return null;
	let url: URL;
	try {
		url = new URL(href);
	} catch {
		return null;
	}
	if (/^https?$/.test(scheme) ? !url.hostname : !url.pathname) return null;
	// What a URL may carry as it is, but Markdown, XML or Word trips over.
	const spelled = url.href
		.replace(/[^\x21-\x7e]|[<>"'()\\^`{|}]/gu, (c) => PERCENT[c] ?? encodeURIComponent(c))
		.replace(/%(?![0-9a-f]{2})/gi, '%25')
		// Brackets belong in an address only around an IPv6 host.
		.replace(/(?<=^[a-z]+:\/\/[^/]*\/.*|^(?:mailto|tel):.*)[[\]]/gi, encodeURIComponent);
	return spelled.length > LONGEST_LINK ? null : { href: spelled };
}
// encodeURIComponent leaves these as they are.
const PERCENT: Record<string, string> = { "'": '%27', '(': '%28', ')': '%29' };

class Cleaner {
	constructor(private o: CleanOptions) {}

	private say(kind: 'left-out' | 'changed', message: string) {
		this.o.notices.add(kind, this.o.where, message);
	}

	marks(node: Loose): Mark[] {
		const out: Mark[] = [];
		if (!Array.isArray(node.marks)) return out;
		for (const mark of node.marks) {
			if (!isObject(mark) || out.some((m) => m.type === mark.type)) continue;
			const attrs = attrsOf(mark);
			switch (mark.type) {
				case 'bold':
				case 'italic':
				case 'underline':
				case 'strike':
				case 'code':
					out.push({ type: mark.type });
					break;
				case 'highlight':
					out.push({
						type: 'highlight',
						attrs: { color: oneOf(HIGHLIGHT_COLORS, attrs.color) ?? 'yellow' }
					});
					break;
				case 'textStyle': {
					const font = oneOf(PAGE_FONTS, attrs.font);
					const size = oneOf(WORD_SIZES, attrs.size);
					if (font || size) out.push({ type: 'textStyle', attrs: { font, size } });
					break;
				}
				case 'link': {
					const to = safeAddress(attrs.href);
					if (to && ('href' in to || this.o.appLinks)) {
						const title = cleanLine(attrs.title);
						out.push({
							type: 'link',
							attrs: { href: 'href' in to ? to.href : to.app, ...(title ? { title } : {}) }
						});
					} else if (to) this.say('changed', 'A link to a place in Preston became plain text.');
					else this.say('changed', 'A link with an unsafe or broken address became plain text.');
					break;
				}
				default:
					this.say('changed', 'Formatting this export does not know was left off.');
			}
		}
		return out;
	}

	private image(node: Loose): ImageNode | null {
		const a = attrsOf(node);
		if (typeof a.src !== 'string' || !a.src) {
			this.say('left-out', 'A picture with no file was left out.');
			return null;
		}
		return {
			type: 'image',
			attrs: {
				// Only ever a key to ask the book for, or, in Markdown, replaced.
				src: a.src,
				alt: cleanLine(a.alt),
				title: cleanLine(a.title) || null,
				size: imageSize(a.size),
				side: oneOf(IMAGE_SIDES, a.side),
				caption: cleanLine(a.caption) || null
			}
		};
	}

	/** Text, breaks and images, or null for a node that is a block. */
	private inline(node: Loose, depth: number): Inline[] | null {
		switch (node.type) {
			case 'text': {
				const text = cleanText(node.text);
				if (!text) return [];
				const marks = this.marks(node);
				return [marks.length ? { type: 'text', text, marks } : { type: 'text', text }];
			}
			case 'hardBreak': {
				const marks = this.marks(node);
				return [marks.length ? { type: 'hardBreak', marks } : { type: 'hardBreak' }];
			}
			case 'image': {
				const image = this.image(node);
				if (!image) return [];
				const marks = this.marks(node);
				if (marks.length) image.marks = marks;
				return [image];
			}
		}
		if (typeof node.type === 'string' && node.type in BLOCKS) return null;
		// Something unknown among words is taken for more words.
		const kids = childrenOf(node);
		if (!kids.length || depth > DEEPEST) return null;
		const words: Inline[] = [];
		for (const kid of kids) {
			const got = this.inline(kid, depth + 1);
			if (!got) return null;
			words.push(...got);
		}
		return words;
	}

	/** The inside of a block of words. A block that got in there gives its text. */
	private words(node: Loose, depth: number): Inline[] {
		const out: Inline[] = [];
		for (const kid of childrenOf(node)) {
			if (!isInline(kid)) this.unknown(kid);
			const got = this.inline(kid, depth + 1);
			if (got) out.push(...got);
			else {
				const text = textIn(kid);
				if (text) out.push({ type: 'text', text });
			}
		}
		return out;
	}

	private unknown(node: Loose) {
		if (node.type === 'drawingEmbed') {
			const name = cleanLine(attrsOf(node).name);
			this.say(
				'left-out',
				name ? `The drawing "${name}" was left out.` : 'A drawing was left out.'
			);
		} else if (textIn(node))
			this.say('changed', 'Something this export does not know was kept as plain text.');
		else this.say('left-out', 'Something this export does not know was left out.');
	}

	/** Text alone, as code and a fold's title hold it. */
	private plain(node: Loose): TextNode[] {
		const text = textIn(node);
		return text ? [{ type: 'text', text }] : [];
	}

	private code(node: Loose): TextNode[] {
		// Its own spaces and lines count, so nothing is trimmed.
		const text = childrenOf(node)
			.map((n) => (n.type === 'text' ? cleanText(n.text) : textIn(n)))
			.join('');
		return text ? [{ type: 'text', text }] : [];
	}

	private filled(node: Loose, depth: number): Block[] {
		const content = this.blocks(childrenOf(node), depth + 1);
		return content.length ? content : [{ type: 'paragraph', content: [] }];
	}

	private table(node: Loose, depth: number): Block[] {
		const rows: { type: 'tableRow'; content: Cell[] }[] = [];
		const all = childrenOf(node).filter((r) => r.type === 'tableRow');
		for (const [r, row] of all.entries()) {
			const cells: Cell[] = [];
			for (const cell of childrenOf(row)) {
				if (cell.type !== 'tableCell' && cell.type !== 'tableHeader') continue;
				const a = attrsOf(cell);
				const colspan = wholeNumber(a.colspan, 1, MOST_SPAN, 1);
				const widths = Array.isArray(a.colwidth)
					? a.colwidth.map((w) => wholeNumber(w, 1, 10_000, 0))
					: null;
				cells.push({
					type: cell.type,
					attrs: {
						colspan,
						rowspan: Math.min(wholeNumber(a.rowspan, 1, 1000, 1), all.length - r),
						colwidth: widths?.length === colspan && widths.every(Boolean) ? widths : null,
						align: oneOf(['left', 'center', 'right'] as const, a.align)
					},
					content: this.filled(cell, depth + 1)
				});
			}
			if (cells.length) rows.push({ type: 'tableRow', content: cells });
		}
		return rows.length ? [{ type: 'table', content: rows }] : [];
	}

	private block(node: Loose, depth: number): Block[] {
		const a = attrsOf(node);
		if (depth > DEEPEST) {
			this.say('changed', 'Text nested too deep to lay out was kept as plain paragraphs.');
			return textIn(node)
				.split('\n')
				.filter((line) => line.trim())
				.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] }));
		}
		switch (node.type) {
			case 'paragraph':
				return [{ type: 'paragraph', content: this.words(node, depth) }];
			case 'heading':
				return [
					{
						type: 'heading',
						attrs: { level: wholeNumber(a.level, 1, 6, 1) },
						content: this.words(node, depth)
					}
				];
			case 'codeBlock': {
				const language =
					typeof a.language === 'string' && /^[A-Za-z0-9_+#.-]{1,30}$/.test(a.language)
						? a.language
						: null;
				return [{ type: 'codeBlock', attrs: { language }, content: this.code(node) }];
			}
			case 'blockquote':
				return [{ type: 'blockquote', content: this.filled(node, depth) }];
			case 'callout': {
				const kind = oneOf(CALLOUT_KINDS, a.kind) ?? 'note';
				return [{ type: 'callout', attrs: { kind }, content: this.filled(node, depth) }];
			}
			case 'bulletList':
			case 'orderedList': {
				const content = childrenOf(node).map((item): ListItem => ({
					type: 'listItem',
					content: ITEMS.has(item.type)
						? this.filled(item, depth + 1)
						: this.filled({ content: [item] }, depth + 1)
				}));
				if (!content.length) return [];
				if (node.type === 'bulletList') return [{ type: 'bulletList', content }];
				const start = wholeNumber(a.start, 0, 1_000_000, 1);
				const type = oneOf(['a', 'A', 'i', 'I'] as const, a.type);
				return [{ type: 'orderedList', attrs: { start, type }, content }];
			}
			case 'taskList': {
				const content = childrenOf(node).map((item): TaskItem => ({
					type: 'taskItem',
					attrs: { checked: attrsOf(item).checked === true },
					content: ITEMS.has(item.type)
						? this.filled(item, depth + 1)
						: this.filled({ content: [item] }, depth + 1)
				}));
				return content.length ? [{ type: 'taskList', content }] : [];
			}
			case 'horizontalRule':
				return [{ type: 'horizontalRule' }];
			case 'table':
				return this.table(node, depth);
			case 'columns': {
				const content = childrenOf(node).map((column) => ({
					type: 'column' as const,
					content: this.filled(column.type === 'column' ? column : { content: [column] }, depth + 1)
				}));
				// The editor's columns come in twos and threes.
				if (content.length < 2 || content.length > 3) return content.flatMap((c) => c.content);
				const layout = oneOf(['1:1', '2:1', '1:2', '1:1:1'] as const, a.layout) ?? '1:1';
				return [{ type: 'columns', attrs: { layout }, content }];
			}
			case 'fold': {
				const kids = childrenOf(node);
				const titled = kids[0]?.type === 'foldTitle';
				const title: Block = {
					type: 'foldTitle',
					content: titled ? this.plain(kids[0]).map((t) => ({ ...t, text: cleanLine(t.text) })) : []
				};
				const body = this.filled({ content: titled ? kids.slice(1) : kids }, depth);
				return [{ type: 'fold', attrs: { open: a.open === true }, content: [title, ...body] }];
			}
			case 'pageStyle':
				return [
					{
						type: 'pageStyle',
						attrs: {
							font: oneOf(PAGE_FONTS, a.font),
							size: oneOf(['small', 'large'] as const, a.size)
						}
					}
				];
			// A piece of something else, on its own: what is in it is kept.
			case 'listItem':
			case 'taskItem':
			case 'column':
			case 'tableRow':
			case 'tableCell':
			case 'tableHeader':
			case 'foldTitle':
			case 'doc':
				return this.blocks(childrenOf(node), depth + 1);
			default:
				this.unknown(node);
				return this.blocks(childrenOf(node), depth + 1);
		}
	}

	blocks(nodes: Loose[], depth: number): Block[] {
		const out: Block[] = [];
		let loose: Inline[] = [];
		const wrap = () => {
			if (loose.length) out.push({ type: 'paragraph', content: loose });
			loose = [];
		};
		for (const node of nodes) {
			if (isInline(node)) loose.push(...(this.inline(node, depth) ?? []));
			else {
				wrap();
				for (const block of this.block(node, depth)) out.push(block);
			}
		}
		wrap();
		return out;
	}
}

const isInline = (node: Loose) =>
	node.type === 'text' || node.type === 'hardBreak' || node.type === 'image';
const ITEMS = new Set<unknown>(['listItem', 'taskItem']);
const BLOCKS: Record<string, true> = Object.assign(Object.create(null), {
	paragraph: true,
	heading: true,
	codeBlock: true,
	blockquote: true,
	callout: true,
	bulletList: true,
	orderedList: true,
	taskList: true,
	horizontalRule: true,
	table: true,
	columns: true,
	fold: true
});

/** Every block of a body, checked, in the editor's own shape. */
export function cleanBody(body: unknown, options: CleanOptions): Block[] {
	if (!isObject(body)) return [];
	const nodes = body.type === 'doc' || body.type === undefined ? childrenOf(body) : [body];
	return new Cleaner(options).blocks(nodes, 0);
}

/** Checked blocks as the editor takes them. */
export const asDocument = (blocks: Block[]): JSONContent => ({
	type: 'doc',
	content: blocks as JSONContent[]
});

/** The words of some blocks, a line to each block, with nothing for pictures. */
export const plainText = (blocks: Block[]): string => textIn({ content: blocks });

/** The words of a paragraph or heading. */
export const inlineText = (content: Inline[]): string =>
	content.map((n) => (n.type === 'text' ? n.text : n.type === 'hardBreak' ? '\n' : '')).join('');

/** A paragraph with nothing to see in it. */
export const isBlank = (block: Block): boolean =>
	block.type === 'paragraph' &&
	block.content.every((n) => n.type === 'hardBreak' || (n.type === 'text' && !n.text.trim()));

/**
 * Blocks as a book prints them: no page style, no empty paragraphs or scene
 * breaks at either end, one break where there were several, and no empty
 * paragraphs beside one.
 */
export function tidy(blocks: Block[]): Block[] {
	const out: Block[] = [];
	for (const block of blocks) {
		if (block.type === 'pageStyle') continue;
		const last = out[out.length - 1];
		if (isBlank(block) && (!last || last.type === 'horizontalRule')) continue;
		if (block.type === 'horizontalRule') {
			while (out.length && isBlank(out[out.length - 1])) out.pop();
			if (!out.length || out[out.length - 1].type === 'horizontalRule') continue;
		}
		out.push(block);
	}
	while (
		out.length &&
		(isBlank(out[out.length - 1]) || out[out.length - 1].type === 'horizontalRule')
	)
		out.pop();
	return out;
}

/** Runs of words that go to the same place, so a link is written once around all of its words. */
export function byLink(content: Inline[]): { href: string | null; nodes: Inline[] }[] {
	const out: { href: string | null; nodes: Inline[] }[] = [];
	for (const node of content) {
		const link = node.marks?.find((m) => m.type === 'link');
		const href = link ? link.attrs.href : null;
		const last = out[out.length - 1];
		if (last && last.href === href) last.nodes.push(node);
		else out.push({ href, nodes: [node] });
	}
	return out;
}

/** The image of a paragraph that holds nothing else, which stands on its own with its caption. */
export function loneImage(content: Inline[]): ImageNode | null {
	const seen = content.filter((n) => n.type !== 'text' || n.text.trim());
	return seen.length === 1 && seen[0].type === 'image' ? seen[0] : null;
}

export { CALLOUT_NAMES };
