// What a live document may hold: the editor's
// nodes and marks, with how each
// reads and writes Markdown. The editor, its read-only view and the test
// vectors (vectors.ts) all build from this list, so the schema the server
// holds documents to (server/internal/ydoc/schema.json) is this one.
// Loaded only with the editor.
import {
	mergeAttributes,
	Node,
	type AnyExtension,
	type JSONContent,
	type MarkdownToken,
	type NodeViewRenderer
} from '@tiptap/core';
import Blockquote from '@tiptap/extension-blockquote';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import Heading from '@tiptap/extension-heading';
import Image from '@tiptap/extension-image';
import { TaskItem } from '@tiptap/extension-list';
import BaseParagraph, { type ParagraphOptions } from '@tiptap/extension-paragraph';
import { Link } from '@tiptap/extension-link';
import { Fragment, type Node as PMNode } from '@tiptap/pm/model';
import { Table, TableCell, TableHeader, TableKit } from '@tiptap/extension-table';
import StarterKit from '@tiptap/starter-kit';
import { formattingExtensions, IMAGE_SIDES, imageSize, imageMarkers } from './formatting';
import { common, createLowlight } from 'lowlight';
import { withinLimits } from './colored';
import { safeLanguage } from './diagrams';
import { asBlocks, ListItem } from './listItem';
import { ListJoin } from './listJoin';
import { TaskList } from './listTabs';
import { OrderedList } from './orderedList';
import { plainLines } from './plainLines';

/** GitHub's boxes, `> [!NOTE]` and the rest, in the order the menu offers them. */
export const CALLOUT_KINDS = ['note', 'tip', 'important', 'warning', 'caution'] as const;
export type CalloutKind = (typeof CALLOUT_KINDS)[number];

/** What each box is called, as it shows at the top of the box and to screen readers. */
export const CALLOUT_NAMES: Record<CalloutKind, string> = {
	note: 'Note',
	tip: 'Tip',
	important: 'Important',
	warning: 'Warning',
	caution: 'Caution'
};

const CALLOUT =
	/^ {0,3}> ?\[!(note|tip|important|warning|caution)\][ \t]*(?:\n|$)((?: {0,3}>[^\n]*(?:\n|$))*)/i;

/** A note, tip, important, warning or caution box: GitHub's `> [!NOTE]`. */
export const Callout = Node.create({
	name: 'callout',
	group: 'block',
	content: 'block+',
	defining: true,
	addAttributes() {
		return {
			kind: {
				default: 'note',
				parseHTML: (el) => el.getAttribute('data-kind') ?? 'note',
				renderHTML: (attrs) => ({ 'data-kind': attrs.kind })
			}
		};
	},
	parseHTML() {
		return [{ tag: 'aside[data-callout]' }];
	},
	renderHTML({ node, HTMLAttributes }) {
		const name = CALLOUT_NAMES[node.attrs.kind as CalloutKind] ?? CALLOUT_NAMES.note;
		return [
			'aside',
			mergeAttributes(
				{ 'data-callout': '', class: 'callout', role: 'note', 'aria-label': name },
				HTMLAttributes
			),
			0
		];
	},
	markdownTokenName: 'callout',
	markdownTokenizer: {
		name: 'callout',
		level: 'block',
		start: (src) => src.search(/^ {0,3}> ?\[!/m),
		tokenize(src, _tokens, lexer) {
			const m = CALLOUT.exec(src);
			if (!m) return undefined;
			const inner = m[2]
				.replace(/\n$/, '')
				.split('\n')
				.map((l) => l.replace(/^ {0,3}> ?/, ''))
				.join('\n');
			return {
				type: 'callout',
				raw: m[0],
				kind: m[1].toLowerCase(),
				tokens: inner.trim() ? asBlocks(lexer.blockTokens(inner)) : []
			};
		}
	},
	parseMarkdown(token, h) {
		const read = h.parseBlockChildren ?? h.parseChildren;
		const content = read(token.tokens ?? []);
		return h.createNode(
			'callout',
			{ kind: token.kind },
			content.length ? content : [h.createNode('paragraph', undefined, [])]
		);
	}
});

/**
 * What a block holds without the hard breaks it ends with: Markdown has no
 * break at the end of a block, and reads the backslash of one as a
 * backslash. The server leaves them out too.
 */
function withoutEndBreaks(content: JSONContent[] = []): JSONContent[] {
	return content.slice(0, content.findLastIndex((n) => n.type !== 'hardBreak') + 1);
}

/**
 * Paragraphs as the starter kit has them, except that a paragraph holding
 * only an image stays a paragraph: images here are inline, and the
 * default reading lifts a lone one out, where an inline node cannot be.
 */
export const Paragraph = BaseParagraph.extend<ParagraphOptions & { captions: boolean }>({
	addOptions() {
		// A comment's images take a size alone, never the line under them as a caption.
		return { ...this.parent!(), captions: true };
	},
	parseMarkdown(token, helpers) {
		const tokens = token.tokens ?? [];
		const node: JSONContent =
			tokens.length === 1 && tokens[0].type === 'image'
				? helpers.createNode('paragraph', undefined, helpers.parseInline(tokens))
				: this.parent!(token, helpers);
		// An image's size, side and caption (formatting.ts).
		if (node?.type === 'paragraph' && node.content?.some((n) => n.type === 'image'))
			node.content = imageMarkers(node.content, this.options.captions);
		return node;
	},
	// A comment's: a note is written by writeMarkdown.ts.
	renderMarkdown(given, helpers, context) {
		const node = { ...given, content: withoutEndBreaks(given.content) };
		return plainLines(this.parent!(node, helpers, context));
	}
});

/** Images, with the size, side and caption a note can give them. */
const SizedImage = Image.extend({
	addAttributes() {
		return {
			...this.parent?.(),
			size: {
				default: null,
				parseHTML: (el) => imageSize(Number(el.getAttribute('data-size'))),
				// The width as a style too, for wherever the HTML goes (a copy pasted elsewhere).
				renderHTML: (a) =>
					imageSize(a.size) ? { 'data-size': a.size, style: `width: ${a.size}%` } : {}
			},
			side: {
				default: null,
				parseHTML: (el) => {
					const s = el.getAttribute('data-side');
					return IMAGE_SIDES.includes(s as never) ? s : null;
				},
				renderHTML: (a) => (a.side ? { 'data-side': a.side } : {})
			},
			caption: {
				default: null,
				parseHTML: (el) => el.getAttribute('data-caption'),
				renderHTML: (a) => (a.caption ? { 'data-caption': a.caption } : {})
			}
		};
	}
});

/** Code blocks highlighted in the languages highlight.js counts as common. */
export const lowlight = withinLimits(createLowlight(common));

/**
 * Code blocks whose language is only ever a plain name (safeLanguage): read so
 * from a fence, as the server reads it, and drawn so, whatever a document holds.
 */
export const SafeCodeBlock = CodeBlockLowlight.extend({
	parseMarkdown(token, helpers) {
		// The package reads nothing from one whose first line is set in by a space or
		// three, and its words would go with it.
		// The reader takes the same spaces from the lines below only for a fence of backticks.
		const set = /^( {1,3})~~~/.exec(token.raw ?? '')?.[1].length ?? 0;
		const text = (token.text ?? '').replace(new RegExp(`^ {0,${set}}`, 'gm'), '');
		return helpers.createNode(
			'codeBlock',
			{ language: safeLanguage(token.lang) },
			text ? [helpers.createTextNode(text)] : []
		);
	},
	renderHTML(props) {
		const { node } = props;
		const language = safeLanguage(node.attrs.language);
		if (language === node.attrs.language) return this.parent!(props);
		const safe = node.type.create({ ...node.attrs, language }, node.content, node.marks);
		return this.parent!({ ...props, node: safe });
	}
}).configure({ lowlight });

// Pictures in a heading with their size and side, as in a paragraph.
const NoteHeading = Heading.extend({
	parseMarkdown(token, helpers) {
		return withPictures(this.parent!(token, helpers) as JSONContent);
	}
});

/** A block with the markers after its pictures taken up. */
function withPictures(node: JSONContent): JSONContent {
	if (!node?.content?.some((n) => n.type === 'image')) return node;
	return { ...node, content: imageMarkers(node.content) };
}

/** Checklist items, whose first line the package reads by itself. */
const NoteTask = TaskItem.extend({
	parseMarkdown(token, helpers) {
		const nestedTokens = asBlocks((token.nestedTokens as MarkdownToken[] | undefined) ?? []);
		const item = this.parent!({ ...token, nestedTokens }, helpers) as JSONContent;
		const [line, ...rest] = item.content ?? [];
		return {
			...item,
			content: [withPictures(isEmptyLine(token.tokens) ? { type: 'paragraph' } : line), ...rest]
		};
	}
});

// The editor deletes a quote with nothing in it, and what holds it.
const NoteQuote = Blockquote.extend({
	parseMarkdown(token, helpers) {
		const node = this.parent!(token, helpers) as JSONContent;
		return node.content?.length ? node : { ...node, content: [{ type: 'paragraph' }] };
	}
});

// A link's class, target and rel are the app's alone. A hand-made update could
// set them to anything, and a class of the app's own styles could make a link
// cover the note; the document keeps whatever it holds, and it is drawn so.
const LINK_REL = 'noopener noreferrer nofollow';
export const SafeLink = Link.extend({
	addAttributes() {
		return {
			...this.parent?.(),
			class: { default: null, parseHTML: () => null, renderHTML: () => ({}) },
			target: {
				default: '_blank',
				parseHTML: () => '_blank',
				renderHTML: () => ({ target: '_blank' })
			},
			rel: { default: LINK_REL, parseHTML: () => LINK_REL, renderHTML: () => ({ rel: LINK_REL }) },
			// An address that is not words (`href: 123` in a hand-made update) goes
			// nowhere, as one the link rules refuse does: Link reads it as a string.
			href: {
				default: null,
				parseHTML: (el) => el.getAttribute('href'),
				renderHTML: (a) => ({ href: typeof a.href === 'string' ? a.href : '' })
			}
		};
	}
});

/** Whether these words are an empty line, which is written as a no-break space, and not words that spell it. */
const isEmptyLine = (tokens: MarkdownToken[] = []) =>
	!tokens.length ||
	(tokens.length === 1 && tokens[0].type === 'text' && /^(?:\u00a0|&nbsp;)$/.test(tokens[0].raw!));

type Cell = { tokens?: MarkdownToken[] };
/** Stands for an empty line in a cell until its lines are told apart; no text has this character. */
const EMPTY = '\uffff';
/** A cell with its empty lines marked. */
const withEmpty = (cell: Cell): Cell => ({
	...cell,
	tokens: cell.tokens?.map((t, i, all) =>
		[all[i - 1], all[i + 1]].every((next) => !next || next.type === 'br') && isEmptyLine([t])
			? { ...t, text: EMPTY }
			: t
	)
});
/** Cells with each <br> in them as the line break it is, which the reader leaves to the page's HTML. */
const withBreaks = (cells: Cell[]): Cell[] =>
	cells.map((c) => ({
		...c,
		tokens: c.tokens?.map((t) =>
			t.type === 'html' && /^<br\s*\/?>$/i.test(t.raw ?? '')
				? { type: 'br', raw: t.raw }
				: t.tokens
					? (withBreaks([t])[0] as MarkdownToken)
					: t
		)
	}));

/** What a cell of Markdown's own table holds: two line breaks begin a new paragraph. */
function cellLines(content: JSONContent[]): JSONContent[] {
	const lines: JSONContent[][] = [[]];
	for (let i = 0; i < content.length; i++) {
		if (content[i].type === 'hardBreak' && content[i + 1]?.type === 'hardBreak') {
			lines.push([]);
			i++;
		} else lines.at(-1)!.push(content[i]);
	}
	return lines.map((line) => {
		if (!line.length || (line.length === 1 && line[0].text === EMPTY)) return { type: 'paragraph' };
		const words = line.map((n) => (n.text === EMPTY ? { ...n, text: '\u00a0' } : n));
		return withPictures({ type: 'paragraph', content: words });
	});
}

/** A column width as a whole number of pixels, or none. */
function width(w: unknown): number {
	const n = Math.round(Number(w));
	return Number.isFinite(n) && n > 0 && n < 100_000 ? n : 0;
}

/** The most cells a pasted table is filled up to, as on the server (ydoc's maxCells). */
const MOST_CELLS = 50_000;

/**
 * How many columns or rows a cell on a pasted page takes. The editor makes a cell for each
 * column that the other rows lack, so a page could ask for millions with one.
 */
function pastedSpan(cell: HTMLElement, name: 'colspan' | 'rowspan'): number {
	const n = Number(cell.getAttribute(name));
	if (!Number.isInteger(n) || n < 1) return 1;
	const rows = cell.closest('table')?.querySelectorAll('tr').length ?? 1;
	return Math.min(n, name === 'rowspan' ? rows : Math.max(1, Math.floor(MOST_CELLS / rows)), 1000);
}
const spans = () => ({
	colspan: { default: 1, parseHTML: (el: HTMLElement) => pastedSpan(el, 'colspan') },
	rowspan: { default: 1, parseHTML: (el: HTMLElement) => pastedSpan(el, 'rowspan') }
});
const SafeCell = TableCell.extend({
	addAttributes() {
		return { ...this.parent?.(), ...spans() };
	}
});
const SafeHeader = TableHeader.extend({
	addAttributes() {
		return { ...this.parent?.(), ...spans() };
	}
});

// A table is drawn from its cells' widths, which a hand-made update could make
// style text instead of numbers (`1px;position:fixed`); they are numbers here.
const SafeTable = Table.extend({
	parseMarkdown(token, helpers) {
		const header = withBreaks((token.header ?? []) as Cell[]).map(withEmpty);
		const rows = ((token.rows ?? []) as Cell[][]).map((r) => withBreaks(r).map(withEmpty));
		const table = this.parent!({ ...token, header, rows } as MarkdownToken, helpers) as JSONContent;
		for (const cell of (table.content ?? []).flatMap((row) => row.content ?? []))
			cell.content = cellLines(cell.content?.[0]?.content ?? []);
		return table;
	},
	renderHTML(props) {
		const clean = (n: PMNode): PMNode => {
			if (n.type.name === 'tableCell' || n.type.name === 'tableHeader') {
				const w = n.attrs.colwidth;
				const colwidth = Array.isArray(w) ? w.map(width) : null;
				return n.type.create({ ...n.attrs, colwidth }, n.content, n.marks);
			}
			const kids: PMNode[] = [];
			n.forEach((child) => kids.push(clean(child)));
			return n.copy(Fragment.fromArray(kids));
		};
		return this.parent!({ ...props, node: clean(props.node) });
	}
});

/** The document's nodes and marks. The editor adds its own behavior on top. */
export function docExtensions(
	options: { undo?: boolean; nodeViews?: Record<string, NodeViewRenderer> } = {}
): AnyExtension[] {
	const list: AnyExtension[] = [
		StarterKit.configure({
			codeBlock: false,
			paragraph: false,
			// In a live document Yjs keeps the undo history, one person's typing at a time.
			undoRedo: options.undo ? undefined : false,
			link: false,
			heading: false,
			orderedList: false,
			listItem: false,
			blockquote: false
		}),
		OrderedList,
		ListItem,
		NoteQuote,
		ListJoin,
		NoteHeading,
		SafeLink.configure({ openOnClick: false }),
		Paragraph,
		SafeCodeBlock,
		TaskList,
		NoteTask.configure({
			nested: true,
			a11y: { checkboxLabel: (node) => node.textContent.trim() || 'Checklist item' }
		}),
		TableKit.configure({ table: false, tableCell: false, tableHeader: false }),
		SafeCell,
		SafeHeader,
		// In a box of its own (doctext.css's .tableWrapper), which scrolls a wide one sideways.
		SafeTable.configure({ resizable: false, renderWrapper: true }),
		SizedImage.configure({ inline: true }),
		Callout,
		...formattingExtensions
	];
	// How the editor draws some of them (nodeviews.svelte.ts); the vectors need none.
	const views = options.nodeViews ?? {};
	return list.map((ext) =>
		views[ext.name] ? ext.extend({ addNodeView: () => views[ext.name] }) : ext
	);
}
