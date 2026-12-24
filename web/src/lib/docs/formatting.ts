// The formatting beyond Markdown: highlights, fonts
// and sizes, columns, foldable sections, an image's size, side and caption, and
// a note's own font and size. What Markdown can't
// say is written as an HTML comment marker or a little HTML that other
// Markdown apps show as plain words. server/internal/ydoc/formatting.go reads
// and writes the same, and shared/doc-vectors.json holds the two together.
// Loaded only with the editor.
import {
	Extension,
	Mark,
	mergeAttributes,
	Node,
	type JSONContent,
	type MarkdownToken,
	type MarkdownTokenizer
} from '@tiptap/core';
import { HIGHLIGHTS } from '../theme/palette';
import { asBlocks } from './listItem';

export const HIGHLIGHT_COLORS = HIGHLIGHTS;
export type HighlightColor = (typeof HIGHLIGHT_COLORS)[number];
/** The fonts a note or words may take: the ones themes pick from (theme/document.ts FONTS). */
export const NOTE_FONTS = [
	'inter',
	'nunito',
	'source-serif',
	'jetbrains-mono',
	'system-sans',
	'system-serif',
	'system-mono'
] as const;
export type NoteFont = (typeof NOTE_FONTS)[number];
/** What each font is, as theme/document.ts FONTS has it (formatting.spec.ts holds the two together). */
export const FONT_STACKS: Record<NoteFont, string> = {
	inter: "'Inter Variable', system-ui, sans-serif",
	nunito: "'Nunito Variable', system-ui, sans-serif",
	'source-serif': "'Source Serif 4 Variable', Georgia, serif",
	'jetbrains-mono': "'JetBrains Mono Variable', ui-monospace, monospace",
	'system-sans': 'system-ui, sans-serif',
	'system-serif': 'ui-serif, Georgia, serif',
	'system-mono': 'ui-monospace, monospace'
};
/** What each font is called where it's picked. */
export const FONT_NAMES: Record<NoteFont, string> = {
	inter: 'Inter',
	nunito: 'Nunito',
	'source-serif': 'Source Serif',
	'jetbrains-mono': 'JetBrains Mono',
	'system-sans': "This device's sans",
	'system-serif': "This device's serif",
	'system-mono': "This device's mono"
};
/** How much bigger or smaller each size is than the text around it, or than the note's. */
export const SIZE_SCALE: Record<WordSize | 'normal', number> = {
	small: 0.85,
	normal: 1,
	large: 1.3,
	huge: 1.7
};
export const NOTE_SCALE: Record<NoteSize | 'normal', number> = {
	small: 0.9,
	normal: 1,
	large: 1.15
};
export const WORD_SIZES = ['small', 'large', 'huge'] as const;
export type WordSize = (typeof WORD_SIZES)[number];
export const NOTE_SIZES = ['small', 'large'] as const;
export type NoteSize = (typeof NOTE_SIZES)[number];
export const COLUMN_LAYOUTS: Record<number, string[]> = { 2: ['1:1', '2:1', '1:2'], 3: ['1:1:1'] };
/** The widths there are for so many columns, the usual first. More than three go two by two. */
export const layoutsOf = (count: number) => COLUMN_LAYOUTS[count] ?? ['1:1'];
/** The quick sizes an image is given from its tools, and a drawing's only sizes. */
export const IMAGE_SIZES = [25, 50, 75, 100] as const;
/** The narrowest an image may be, as a percent of the column it sits in. */
export const IMAGE_MIN = 10;
/** An image's size: a whole percent from IMAGE_MIN to 100 of its column, or null for none. */
export function imageSize(v: unknown): number | null {
	return typeof v === 'number' && Number.isInteger(v) && v >= IMAGE_MIN && v <= 100 ? v : null;
}
export const IMAGE_SIDES = ['left', 'center', 'right'] as const;
export type ImageSide = (typeof IMAGE_SIDES)[number];

const FONT = NOTE_FONTS.join('|');
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const COLUMNS = /^<!-- preston:columns(?: (1:1|2:1|1:2|1:1:1))? -->$/;
const FOLD = /^<details( open)?>$/;
const SUMMARY = /^<summary>(.*)<\/summary>[ \t]*$/;
/** The lines between the parts of blocks written as markers, and at their ends. */
export const MARKERS = {
	column: '<!-- preston:column -->',
	columnsEnd: '<!-- preston:end -->',
	table: '<!-- preston:table -->',
	row: '<!-- preston:row -->',
	tableEnd: '<!-- preston:table-end -->',
	foldEnd: '</details>'
};
/** A cell of a table written with markers: a header or not, its alignment, and how many columns and rows it takes. */
const CELL =
	/^<!-- preston:cell( header)?(?: (left|center|right))?(?: ([1-9]\d{0,2})x([1-9]\d{0,2}))? -->$/;
const NOTE = new RegExp(
	`^<!-- preston:note(?: font=(${FONT}))?(?: size=(small|large))? -->[ \\t]*(?:\\n|$)`
);
/**
 * The marker after an image: its size (`auto` for "As it is"), its side, if it has one, and
 * its caption, when it is not alone in a paragraph.
 */
export const IMAGE_MARKER =
	/^<!-- preston:image (100|[1-9][0-9]|auto)(?: (left|center|right))?(?: "([^"<>\n]*)")? -->/;

const blank = (line: string | undefined) => line === undefined || line.trim() === '';
const trimBlankLines = (s: string) => s.replace(/^(?:[ \t]*\n)+/, '').replace(/(?:\n[ \t]*)+$/, '');

/** Text in HTML, as it's written: the few characters HTML needs, and numbers. */
export function decodeHtml(s: string): string {
	return s
		.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
		.replace(/&#[xX]([0-9a-fA-F]+);/g, (_, n) => String.fromCodePoint(parseInt(n, 16)))
		.replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, e: string) =>
			e === 'amp'
				? '&'
				: e === 'lt'
					? '<'
					: e === 'gt'
						? '>'
						: e === 'quot'
							? '"'
							: e === 'apos'
								? "'"
								: ' '
		);
}
export const encodeHtml = (s: string) =>
	s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const FENCE = /^( {0,3}| *(?:(?:[-*+]|\d{1,9}[.)]) {1,4}(?:\[[ xX]\] )?)+)(`{3,}(?=[^`]*$)|~{3,})/;

/** A text's lines, and whether each is inside a fenced code block, where markers aren't markers. */
function linesOf(src: string) {
	let fence: { mark: string; at: number } | null = null;
	return src.split('\n').map((line) => {
		const indent = /^ */.exec(line)![0].length;
		// One in a list ends with its item.
		if (fence?.at && line.trim() && indent < fence.at) fence = null;
		if (fence) {
			const end = /^ *(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
			if (end?.startsWith(fence.mark) && indent <= fence.at + 3) fence = null;
			return { line, inFence: true };
		}
		const m = FENCE.exec(line);
		if (!m) return { line, inFence: false };
		// What follows a list's marker is under its words, a checklist's under its box.
		const at = m[1].trim() ? m[1].replace(/\[.\] /, '').length : 0;
		fence = { mark: m[2], at };
		return { line, inFence: true };
	});
}

/** An inline HTML tag and the text up to its closing tag, as underline reads `<u>`. */
function tagTokenizer(name: string, open: RegExp, close: string): MarkdownTokenizer {
	return {
		name,
		level: 'inline',
		start: (src: string) => src.indexOf(close === '</mark>' ? '<mark ' : '<span '),
		tokenize(src, _tokens, lexer) {
			const m = open.exec(src);
			if (!m) return undefined;
			const delimiters = new RegExp(`\\\\[\\s\\S]|\`+|${close.replace('/', '\\/')}`, 'gi');
			delimiters.lastIndex = m[0].length;
			let d = delimiters.exec(src);
			while (d) {
				if (d[0].startsWith('`')) {
					const span = /^(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/.exec(src.slice(d.index));
					if (span) delimiters.lastIndex = d.index + span[0].length;
				} else if (!d[0].startsWith('\\')) {
					const text = src.slice(m[0].length, d.index);
					if (!text) return undefined;
					return {
						type: name,
						raw: src.slice(0, delimiters.lastIndex),
						text,
						match: m,
						tokens: lexer.inlineTokens(text)
					};
				}
				d = delimiters.exec(src);
			}
			return undefined;
		}
	};
}

/** Words picked out in one of the highlight colors, fixed in every theme (theme/palette.ts). */
export const Highlight = Mark.create({
	name: 'highlight',
	addAttributes() {
		return {
			color: {
				default: 'yellow',
				parseHTML: (el) => el.getAttribute('data-color') ?? 'yellow',
				// Its color by name, a fixed color the same in every theme.
				renderHTML: (attrs) => {
					const color = HIGHLIGHTS.includes(attrs.color) ? attrs.color : 'yellow';
					return { 'data-color': color, style: `background-color: var(--highlight-${color})` };
				}
			}
		};
	},
	parseHTML() {
		return [{ tag: 'mark' }];
	},
	renderHTML({ HTMLAttributes }) {
		return ['mark', mergeAttributes({ class: 'highlight' }, HTMLAttributes), 0];
	},
	markdownTokenName: 'highlight',
	markdownTokenizer: tagTokenizer(
		'highlight',
		new RegExp(`^<mark data-color="(${HIGHLIGHTS.join('|')})">`),
		'</mark>'
	),
	parseMarkdown(token, h) {
		return h.applyMark('highlight', h.parseInline(token.tokens ?? []), { color: token.match[1] });
	}
});

/** Words in another of Preston's fonts, or another size. */
export const TextStyle = Mark.create({
	name: 'textStyle',
	addAttributes() {
		return {
			font: {
				default: null,
				parseHTML: (el) => el.getAttribute('data-font'),
				renderHTML: (attrs) =>
					attrs.font && Object.hasOwn(FONT_STACKS, attrs.font)
						? {
								'data-font': attrs.font,
								style: `font-family: ${FONT_STACKS[attrs.font as NoteFont]}`
							}
						: {}
			},
			size: {
				default: null,
				parseHTML: (el) => el.getAttribute('data-size'),
				renderHTML: (attrs) => (attrs.size ? { 'data-size': attrs.size } : {})
			}
		};
	},
	parseHTML() {
		return [{ tag: 'span[data-font]' }, { tag: 'span[data-size]' }];
	},
	renderHTML({ HTMLAttributes }) {
		return ['span', mergeAttributes({ class: 'text-style' }, HTMLAttributes), 0];
	},
	markdownTokenName: 'textStyle',
	markdownTokenizer: tagTokenizer(
		'textStyle',
		new RegExp(`^<span(?: data-font="(${FONT})")?(?: data-size="(small|large|huge)")?>`),
		'</span>'
	),
	parseMarkdown(token, h) {
		const [, font, size] = token.match as string[];
		if (!font && !size) return h.parseInline(token.tokens ?? []);
		return h.applyMark('textStyle', h.parseInline(token.tokens ?? []), {
			font: font ?? null,
			size: size ?? null
		});
	}
});

/** Blocks between a start line and its end, by lines, with nested starts counted, and the lines that split them. */
function scan(
	src: string,
	from: number,
	opens: (lines: string[], i: number) => boolean,
	ends: (lines: string[], i: number) => boolean,
	splits?: (line: string) => boolean
): { parts: string[]; marks: string[]; end: number } | null {
	const all = linesOf(src);
	const lines = all.map((l) => l.line);
	let depth = 0;
	let start = from;
	const parts: string[] = [];
	const marks: string[] = [];
	for (let i = from; i < lines.length; i++) {
		if (all[i].inFence) continue;
		const line = lines[i].replace(/[ \t]+$/, '');
		if (opens(lines, i)) depth++;
		else if (ends(lines, i) && depth > 0) depth--;
		else if (splits?.(line) && depth === 0) {
			parts.push(lines.slice(start, i).join('\n'));
			marks.push(line);
			start = i + 1;
		} else if (ends(lines, i)) {
			parts.push(lines.slice(start, i).join('\n'));
			return { parts: parts.map(trimBlankLines), marks, end: i };
		}
	}
	return null;
}

const rawUpTo = (src: string, line: number) => {
	const lines = src.split('\n');
	const raw = lines.slice(0, line + 1).join('\n');
	return line + 1 < lines.length ? raw + '\n' : raw;
};

/** What stands in a part of a block. In a list, the reader gives its lines as loose words. */
const blocksIn = (lexer: unknown, part: string) =>
	asBlocks((lexer as { blockTokens: (s: string) => MarkdownToken[] }).blockTokens(part));
type Helpers = {
	parseBlockChildren?: (t: unknown[]) => JSONContent[];
	parseChildren: (t: unknown[]) => JSONContent[];
	createNode: (type: string, attrs?: object, content?: JSONContent[]) => JSONContent;
};
const children = (h: Helpers, tokens: unknown[]) => {
	const content = (h.parseBlockChildren ?? h.parseChildren)(tokens);
	return content.length ? content : [h.createNode('paragraph', undefined, [])];
};
/** A column of blocks, in columns. */
export const Column = Node.create({
	name: 'column',
	content: 'block+',
	isolating: true,
	parseHTML() {
		return [{ tag: 'div[data-column]' }];
	},
	renderHTML({ HTMLAttributes }) {
		return ['div', mergeAttributes({ 'data-column': '', class: 'column' }, HTMLAttributes), 0];
	}
});

/**
 * Two or three columns side by side, which stack where there's no room. Nobody can make
 * more here, but a text that has them keeps them: the editor deletes what it has no place for.
 */
export const Columns = Node.create({
	name: 'columns',
	group: 'block',
	content: 'column column+',
	defining: true,
	isolating: true,
	addAttributes() {
		return {
			layout: {
				default: '1:1',
				parseHTML: (el) => el.getAttribute('data-layout') ?? '1:1',
				renderHTML: (attrs) => ({ 'data-layout': attrs.layout })
			}
		};
	},
	parseHTML() {
		return [{ tag: 'div[data-columns]' }];
	},
	renderHTML({ HTMLAttributes }) {
		return ['div', mergeAttributes({ 'data-columns': '', class: 'columns' }, HTMLAttributes), 0];
	},
	markdownTokenName: 'columns',
	markdownTokenizer: {
		name: 'columns',
		level: 'block',
		start: (src) => src.search(/^<!-- preston:columns/m),
		tokenize(src, _tokens, lexer) {
			const first = src.split('\n', 1)[0].replace(/[ \t]+$/, '');
			const m = COLUMNS.exec(first);
			if (!m) return undefined;
			const found = scan(
				src,
				1,
				(lines, i) => COLUMNS.test(lines[i].replace(/[ \t]+$/, '')),
				(lines, i) => lines[i].replace(/[ \t]+$/, '') === MARKERS.columnsEnd,
				(line) => line === MARKERS.column
			);
			if (!found || found.parts.length < 2) return undefined;
			const layouts = layoutsOf(found.parts.length);
			const layout = layouts.includes(m[1] ?? '') ? m[1] : layouts[0];
			return {
				type: 'columns',
				raw: rawUpTo(src, found.end),
				layout,
				parts: found.parts.map((p) => blocksIn(lexer, p))
			};
		}
	},
	parseMarkdown(token, h) {
		return h.createNode(
			'columns',
			{ layout: token.layout },
			(token.parts as unknown[][]).map((part) =>
				h.createNode('column', undefined, children(h as Helpers, part))
			)
		);
	}
});

/** A table written with markers, which holds in its cells what Markdown's own can't. */
const RichTable = Extension.create({
	name: 'richTable',
	markdownTokenName: 'richTable',
	markdownTokenizer: {
		name: 'richTable',
		level: 'block',
		start: (src) => src.search(/^<!-- preston:table -->/m),
		tokenize(src, _tokens, lexer) {
			const is = (marker: string) => (line: string) => line.replace(/[ \t]+$/, '') === marker;
			if (!is(MARKERS.table)(src.split('\n', 1)[0])) return undefined;
			const found = scan(
				src,
				1,
				(lines, i) => is(MARKERS.table)(lines[i]),
				(lines, i) => is(MARKERS.tableEnd)(lines[i]),
				(line) => line === MARKERS.row || CELL.test(line)
			);
			// Nothing may stand outside the cells, or it would be lost.
			const [before, ...parts] = found?.parts ?? [];
			if (!found || before || found.marks[0] !== MARKERS.row) return undefined;
			if (parts.some((p, i) => p && found.marks[i] === MARKERS.row)) return undefined;
			return {
				type: 'richTable',
				raw: rawUpTo(src, found.end),
				marks: found.marks,
				parts: parts.map((p) => blocksIn(lexer, p))
			};
		}
	},
	parseMarkdown(token, h) {
		const rows: JSONContent[] = [];
		(token.marks as string[]).forEach((mark, i) => {
			const m = CELL.exec(mark);
			if (!m) return void rows.push(h.createNode('tableRow', undefined, []));
			const attrs = {
				...(m[2] ? { align: m[2] } : {}),
				...(m[3] ? { colspan: Number(m[3]), rowspan: Number(m[4]) } : {})
			};
			rows
				.at(-1)!
				.content!.push(
					h.createNode(
						m[1] ? 'tableHeader' : 'tableCell',
						attrs,
						children(h as Helpers, (token.parts as unknown[][])[i])
					)
				);
		});
		return h.createNode('table', undefined, rows);
	}
});

/** A foldable section's title: plain words, which every Markdown app shows. */
export const FoldTitle = Node.create({
	name: 'foldTitle',
	content: 'text*',
	marks: '',
	defining: true,
	parseHTML() {
		return [{ tag: 'summary' }];
	},
	renderHTML({ HTMLAttributes }) {
		return ['div', mergeAttributes({ class: 'fold-title' }, HTMLAttributes), 0];
	}
});

/** A title and what's under it, which a reader opens and closes for themselves. */
export const Fold = Node.create({
	name: 'fold',
	group: 'block',
	content: 'foldTitle block+',
	defining: true,
	addAttributes() {
		return {
			open: {
				default: false,
				parseHTML: (el) => el.hasAttribute('open'),
				renderHTML: (attrs) => (attrs.open ? { 'data-open': '' } : {})
			}
		};
	},
	parseHTML() {
		return [{ tag: 'details' }];
	},
	renderHTML({ HTMLAttributes }) {
		return ['div', mergeAttributes({ 'data-fold': '', class: 'fold' }, HTMLAttributes), 0];
	},
	addKeyboardShortcuts() {
		return {
			// From the title, Enter goes to what's under it.
			Enter: ({ editor }) => {
				const from = editor.state.selection.$from;
				if (from.parent.type.name !== 'foldTitle') return false;
				return editor.commands.setTextSelection(from.after() + 1);
			}
		};
	},
	markdownTokenName: 'fold',
	markdownTokenizer: {
		name: 'fold',
		level: 'block',
		start: (src) => src.search(/^<details/m),
		tokenize(src, _tokens, lexer) {
			const lines = src.split('\n');
			const head = FOLD.exec(lines[0] ?? '');
			const title = SUMMARY.exec(lines[1] ?? '');
			if (!head || !title || !blank(lines[2])) return undefined;
			const found = scan(
				src,
				2,
				(ls, i) => FOLD.test(ls[i]) && SUMMARY.test(ls[i + 1] ?? ''),
				(ls, i) => ls[i].replace(/[ \t]+$/, '') === MARKERS.foldEnd && blank(ls[i + 1])
			);
			if (!found) return undefined;
			return {
				type: 'fold',
				raw: rawUpTo(src, found.end),
				open: head[1] !== undefined,
				title: decodeHtml(title[1]),
				body: blocksIn(lexer, found.parts[0])
			};
		}
	},
	parseMarkdown(token, h) {
		const title = token.title ? [{ type: 'text', text: token.title }] : undefined;
		return h.createNode('fold', { open: token.open }, [
			h.createNode('foldTitle', undefined, title),
			...children(h as Helpers, token.body as unknown[])
		]);
	}
});

const DRAWING = new RegExp(`^<!-- preston:drawing (${UUID})(?: (25|50|75|100))? -->[ \t]*(?:\n|$)`);
export const isDrawingId = (id: string) => new RegExp(`^${UUID}$`).test(id);
// The picture after a drawing's marker: an image alone on the next line.
const DRAWING_PICTURE = /^!\[((?:\\.|[^\]\\\n])*)\]\(([^()\s]+)\)[ \t]*(?:\n(?=[ \t]*(?:\n|$))|$)/;

/**
 * A drawing (drawing.ts), drawn where it sits from the note's rows: a
 * marker naming it, at a share of the note's width, then a picture of it
 * for every other app.
 */
export const DrawingEmbed = Node.create({
	name: 'drawingEmbed',
	group: 'block',
	atom: true,
	selectable: true,
	draggable: true,
	addAttributes() {
		return {
			id: {
				default: null,
				parseHTML: (el) => el.getAttribute('data-drawing'),
				renderHTML: (a) => ({ 'data-drawing': a.id })
			},
			name: {
				default: '',
				parseHTML: (el) => el.getAttribute('data-name') ?? '',
				renderHTML: (a) => ({ 'data-name': a.name })
			},
			src: {
				default: '',
				parseHTML: (el) => el.getAttribute('data-src') ?? '',
				renderHTML: (a) => (a.src ? { 'data-src': a.src } : {})
			},
			size: {
				default: null,
				parseHTML: (el) => {
					const n = Number(el.getAttribute('data-size'));
					return IMAGE_SIZES.includes(n as never) ? n : null;
				},
				renderHTML: (a) => (a.size ? { 'data-size': a.size } : {})
			}
		};
	},
	parseHTML() {
		return [{ tag: 'div[data-drawing]' }];
	},
	renderHTML({ HTMLAttributes }) {
		return ['div', mergeAttributes({ class: 'drawing-embed' }, HTMLAttributes)];
	},
	markdownTokenName: 'drawingEmbed',
	markdownTokenizer: {
		name: 'drawingEmbed',
		level: 'block',
		start: (src) => src.search(/^<!-- preston:drawing /m),
		tokenize(src) {
			const m = DRAWING.exec(src);
			if (!m) return undefined;
			const size = m[2] ? Number(m[2]) : null;
			const picture = m[0].endsWith('\n') ? DRAWING_PICTURE.exec(src.slice(m[0].length)) : null;
			if (!picture) return { type: 'drawingEmbed', raw: m[0], id: m[1], name: '', src: '', size };
			const name = decodeHtml(picture[1].replace(/\\([!-/:-@[-`{-~])/g, '$1'));
			return {
				type: 'drawingEmbed',
				raw: m[0] + picture[0],
				id: m[1],
				name,
				src: picture[2],
				size
			};
		}
	},
	parseMarkdown(token, h) {
		return h.createNode('drawingEmbed', {
			id: token.id,
			name: token.name,
			src: token.src,
			size: token.size
		});
	}
});

/** A note's own font and size, for everyone: a block that shows nothing, kept first. */
export const NoteStyle = Node.create({
	name: 'noteStyle',
	group: 'block',
	atom: true,
	selectable: false,
	addAttributes() {
		return {
			font: {
				default: null,
				parseHTML: (el) => el.getAttribute('data-font'),
				renderHTML: (a) => (a.font ? { 'data-font': a.font } : {})
			},
			size: {
				default: null,
				parseHTML: (el) => el.getAttribute('data-size'),
				renderHTML: (a) => (a.size ? { 'data-size': a.size } : {})
			}
		};
	},
	parseHTML() {
		return [{ tag: 'div[data-note-style]' }];
	},
	renderHTML({ HTMLAttributes }) {
		return ['div', mergeAttributes({ 'data-note-style': '', hidden: '' }, HTMLAttributes)];
	},
	markdownTokenName: 'noteStyle',
	markdownTokenizer: {
		name: 'noteStyle',
		level: 'block',
		start: (src) => src.search(/^<!-- preston:note/m),
		tokenize(src) {
			const m = NOTE.exec(src);
			if (!m) return undefined;
			return { type: 'noteStyle', raw: m[0], font: m[1] ?? null, size: m[2] ?? null };
		}
	},
	parseMarkdown(token, h) {
		return h.createNode('noteStyle', { font: token.font, size: token.size });
	}
});

/** The marker after an image, read as text for the paragraph to take up (imageMarkers). */
export const ImageMarker = Extension.create({
	name: 'imageMarker',
	markdownTokenName: 'imageMarker',
	markdownTokenizer: {
		name: 'imageMarker',
		level: 'inline',
		start: (src) => src.indexOf('<!-- preston:image '),
		tokenize(src) {
			const m = IMAGE_MARKER.exec(src);
			return m ? { type: 'imageMarker', raw: m[0] } : undefined;
		}
	},
	parseMarkdown(token) {
		return { type: 'text', text: token.raw };
	}
});

/** An image's caption as it is written, on one line. */
export const captionOf = (attrs: Record<string, unknown> | undefined): string =>
	String(attrs?.caption ?? '')
		.replace(/\n/g, ' ')
		.trim();

/**
 * An image's marker: the size and side it gives, either left out where the image has none
 * (`auto` for no size, when it has a side or a caption). Nothing at all for an image with
 * neither and no caption. A size or side an image can't have is written as the whole width
 * or the middle. The caption of one alone in its paragraph is the line under it, and any
 * other's is in the marker, where neither its quotes nor its dashes can end it, nor its bars the cell it is in.
 */
export function imageExtras(attrs: Record<string, unknown> | undefined, alone = true): string {
	const size = attrs?.size;
	const side = attrs?.side;
	const caption = captionOf(attrs);
	if (size == null && side == null && !caption) return '';
	const s = size == null ? 'auto' : (imageSize(size) ?? 100);
	const d = side == null ? '' : ` ${IMAGE_SIDES.includes(side as never) ? side : 'center'}`;
	const inside = encodeHtml(caption)
		.replace(/"/g, '&quot;')
		.replace(/-/g, '&#45;')
		.replace(/\|/g, '&#124;');
	return `<!-- preston:image ${s}${d}${caption && !alone ? ` "${inside}"` : ''} -->`;
}

/**
 * Takes up the marker after an image, its size and side, and the italic line
 * under an image alone in its paragraph that has a marker, its caption, as
 * the server does.
 */
export function imageMarkers(content: JSONContent[], captions = true): JSONContent[] {
	const out = content.map((n) => ({ ...n }));
	const marked = new Set<JSONContent>();
	for (let i = 0; i + 1 < out.length; i++) {
		const img = out[i];
		const next = out[i + 1];
		if (img.type !== 'image' || next.type !== 'text' || next.marks?.length) continue;
		const m = IMAGE_MARKER.exec(next.text ?? '');
		if (!m) continue;
		img.attrs = { ...img.attrs, size: m[1] === 'auto' ? null : Number(m[1]), side: m[2] ?? null };
		if (m[3] && captions) img.attrs.caption = decodeHtml(m[3]);
		marked.add(img);
		next.text = next.text!.slice(m[0].length);
		if (!next.text) out.splice(i + 1, 1);
	}
	// The caption is one text, or more where a character in it was escaped.
	const [img, br, ...cap] = out;
	if (
		captions &&
		cap.length &&
		marked.has(img) &&
		br.type === 'text' &&
		br.text === '\n' &&
		!br.marks?.length &&
		cap.every(isItalic)
	) {
		img.attrs = { ...img.attrs, caption: cap.map((n) => n.text).join('') };
		return [img];
	}
	return out;
}

/** Whether these are words in italics and no more. An address in them has become a link by itself. */
function isItalic({ type, text = '', marks = [] }: JSONContent): boolean {
	const ownLink = (m: NonNullable<JSONContent['marks']>[number]) =>
		m.type === 'link' && [text, `mailto:${text}`, `http://${text}`].includes(m.attrs?.href);
	return (
		type === 'text' &&
		marks.some((m) => m.type === 'italic') &&
		marks.every((m) => m.type === 'italic' || ownLink(m))
	);
}

export const formattingExtensions = [
	Highlight,
	TextStyle,
	Column,
	Columns,
	RichTable,
	FoldTitle,
	Fold,
	DrawingEmbed,
	NoteStyle,
	ImageMarker
];
