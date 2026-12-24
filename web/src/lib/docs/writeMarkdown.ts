// A document as Markdown, as the server writes it (server/internal/ydoc/markdown.go, step
// for step): what the Markdown view shows, and what the server keeps, searches and puts
// back, is one text, and it reads back as the document it was. shared/doc-vectors.json and shared/doc-random.json hold the two together.
import type { JSONContent } from '@tiptap/core';
import {
	captionOf,
	COLUMN_LAYOUTS,
	encodeHtml,
	HIGHLIGHT_COLORS,
	IMAGE_SIDES,
	IMAGE_SIZES,
	imageExtras,
	isDrawingId,
	MARKERS,
	NOTE_FONTS,
	NOTE_SIZES,
	WORD_SIZES
} from './formatting';

type Mark = NonNullable<JSONContent['marks']>[number];
type Line = 'paragraph' | 'heading' | 'cell';
type Place = 'mid' | 'first' | 'next';

const kids = (n: JSONContent): JSONContent[] => n.content ?? [];
const text = (v: unknown) => (typeof v === 'string' ? v : '');
const oneOf = (list: readonly unknown[], v: unknown) => list.includes(v);

/** As the server writes it, but for an empty line between two lines, which is one here too. */
export function writeMarkdown(doc: JSONContent): string {
	return write(doc, (n) => n?.type === 'paragraph' || n?.type === 'heading');
}

/** The server's own words. */
export const serverMarkdown = (doc: JSONContent): string => write(doc, () => false);

function write(doc: JSONContent, besideBlank: (n: JSONContent | undefined) => boolean): string {
	const content = [...kids(doc)];
	// The editor keeps an empty paragraph after a last block that is not one (a list, a
	// table), for the cursor to go to; it is not written.
	while (content.at(-1)?.type === 'paragraph' && !kids(content.at(-1)!).length) content.pop();
	const isBlank = (i: number) =>
		isEmptyLine(content[i]) &&
		[content[i - 1], content[i + 1]].every((n) => besideBlank(n) && !isEmptyLine(n));
	let md = '';
	for (const { node, md: words } of written(content)) {
		md += (md && '\n\n') + (isBlank(content.indexOf(node)) ? '' : words);
	}
	return md.replaceAll('\0', '');
}

/** The blocks in another one. */
const blocks = (nodes: JSONContent[]): string[] => within(nodes, true).map((p) => p.md);

const isList = (n: JSONContent) => n.type!.endsWith('List');

/** Whether a list right after another would be more of it, as a checklist after bullets is too. */
const readsOn = (a: JSONContent, b: JSONContent) =>
	isList(a) && isList(b) && (a.type === 'orderedList') === (b.type === 'orderedList');

/**
 * Blocks that stand after one another. One that writes nothing (a note style with nothing
 * set, a drawing with no ID) takes no place, or it would read as empty paragraphs.
 */
function written(nodes: JSONContent[]): { node: JSONContent; md: string }[] {
	let alt = false;
	return nodes
		.map((node, i) => {
			// Two lists of a kind in a row would read as one: the second takes the other marker.
			alt = i > 0 && readsOn(nodes[i - 1], node) && !alt;
			return { node, md: alt ? list(node, true) : block(node) };
		})
		.filter((p) => p.md);
}

function block(n: JSONContent): string {
	switch (n.type) {
		case 'paragraph':
			// Markdown has no empty paragraph; the editor reads this as one.
			if (!withoutEndBreaks(kids(n)).length) return '&nbsp;';
			return inline(kids(n), 'paragraph') + caption(kids(n));
		case 'heading': {
			const l = n.attrs?.level;
			const level = Number.isInteger(l) && l >= 1 && l <= 6 ? l : 1;
			// Hash marks at a heading's end would close it.
			return `${'#'.repeat(level)} ${inline(kids(n), 'heading').replace(/(^|[\t\n\f\r ])(#+[\t\n\f\r ]*)$/, '$1\\$2')}`;
		}
		case 'codeBlock': {
			const body = plain(n);
			let fence = '```';
			while (body.includes(fence)) fence += '`';
			return `${fence}${text(n.attrs?.language)}\n${body}\n${fence}`;
		}
		case 'horizontalRule':
			return '---';
		case 'blockquote':
			return quote(blocks(kids(n)).join('\n\n'));
		case 'callout': {
			const kind = text(n.attrs?.kind);
			const known = ['note', 'tip', 'important', 'warning', 'caution'].includes(kind);
			const head = `> [!${(known ? kind : 'note').toUpperCase()}]`;
			const [first, ...rest] = kids(n);
			if (first?.type === 'paragraph' && !kids(first).length && !rest.length) return head;
			const md = quote(blocks(kids(n)).join('\n\n'));
			return `${head}\n${first && underWords(first) ? '>\n' : ''}${md}`;
		}
		case 'bulletList':
		case 'orderedList':
		case 'taskList':
			return list(n, false);
		case 'table':
			return table(n);
		case 'columns': {
			const cols = kids(n);
			const layouts = COLUMN_LAYOUTS[cols.length as 2 | 3] ?? [];
			const layout = text(n.attrs?.layout);
			const named = layouts.includes(layout) && layout !== layouts[0] ? ` ${layout}` : '';
			const parts = cols.map((c) => blocks(kids(c)).join('\n\n'));
			return `<!-- preston:columns${named} -->\n\n${parts.join(`\n\n${MARKERS.column}\n\n`)}\n\n${MARKERS.columnsEnd}`;
		}
		case 'fold': {
			const title = kids(n)
				.filter((c) => c.type === 'foldTitle')
				.map(plain)
				.at(-1);
			const inner = blocks(kids(n).filter((c) => c.type !== 'foldTitle')).join('\n\n');
			return `<details${n.attrs?.open === true ? ' open' : ''}>\n<summary>${encodeHtml((title ?? '').replaceAll('\n', ' '))}</summary>\n\n${inner || '&nbsp;'}\n\n${MARKERS.foldEnd}`;
		}
		case 'drawingEmbed': {
			const id = text(n.attrs?.id).toLowerCase();
			if (!isDrawingId(id)) return '';
			const size = n.attrs?.size;
			const share = oneOf(IMAGE_SIZES, size) && size !== 100 ? ` ${size}` : '';
			const marker = `<!-- preston:drawing ${id}${share} -->`;
			const src = text(n.attrs?.src);
			if (!src) return marker;
			return `${marker}\n${image({ src, alt: text(n.attrs?.name).trim() })}`;
		}
		case 'noteStyle': {
			const font = oneOf(NOTE_FONTS, n.attrs?.font) ? ` font=${n.attrs?.font}` : '';
			const size = oneOf(NOTE_SIZES, n.attrs?.size) ? ` size=${n.attrs?.size}` : '';
			return font || size ? `<!-- preston:note${font}${size} -->` : '';
		}
	}
	return inline(kids(n), 'paragraph');
}

/**
 * Whether a block right under a line of words would be read as more of them, or would make
 * them something else: a divider makes a heading of them, and only a list that begins with
 * 1 can begin there.
 */
const underWords = (n: JSONContent): boolean =>
	n.type === 'horizontalRule' ||
	n.type === 'table' ||
	(n.type === 'orderedList' && startOf(n) !== 1) ||
	beginsEmpty(n);

const startOf = (n: JSONContent): number => (Number.isInteger(n.attrs?.start) ? n.attrs!.start : 1);

const isEmptyLine = (n: JSONContent | undefined) => n?.type === 'paragraph' && !kids(n).length;

/**
 * Blocks in another one. In a list, some take what comes after an empty last item out of it,
 * so that item says it is empty. The last block says so where a marker may come after it.
 */
const within = (nodes: JSONContent[], last: boolean) =>
	written(nodes).map(({ node, md }, i, all) => {
		const bare =
			(last || i < all.length - 1) && isList(node) && /(?:^|\n) *(?:[-*+]|\d+\.)$/.test(md);
		return { node, md: bare ? `${md} &nbsp;` : md };
	});

/** Whether a block is lines of words. */
const isLines = (n: JSONContent) => n.type === 'paragraph' || n.type === 'heading';

/** Whether an item holds nothing but an empty line. */
const isEmptyItem = (n: JSONContent) => kids(n).length === 1 && isEmptyLine(kids(n)[0]);

/** Whether a list's first item is written as its marker alone, with what else it holds below. */
function beginsEmpty(n: JSONContent): boolean {
	if ((n.type !== 'bulletList' && n.type !== 'orderedList') || !kids(n).length) return false;
	const item = kids(kids(n)[0]);
	if (!isEmptyLine(item[0])) return !item.length;
	return item.length === 1 || isList(item[1]);
}

const quote = (md: string) =>
	md
		.split('\n')
		.map((l) => (l ? `> ${l}` : '>'))
		.join('\n');

function list(n: JSONContent, alt: boolean): string {
	const start = startOf(n);
	return kids(n)
		.map((item, i) => {
			let marker = alt ? '* ' : '- ';
			if (n.type === 'orderedList') marker = `${start + i}${alt ? ') ' : '. '}`;
			const box = n.type === 'taskList' ? (item.attrs?.checked === true ? '[x] ' : '[ ] ') : '';
			let content = kids(item);
			let first = '';
			if (!box && content.length > 1 && isEmptyLine(content[0])) {
				// An empty line and then a blank one would end the item. A quote, a box, code
				// or a table can stand by the marker, and is read as under an empty line;
				// before anything else the line is written out.
				const next = content[1];
				if (
					['blockquote', 'callout', 'codeBlock'].includes(next.type!) ||
					(next.type === 'table' && !needsMarkers(next))
				)
					content = content.slice(1);
				else if (!isList(next)) first = '&nbsp;';
			}
			let out = '';
			const under = within(content, false);
			for (const [j, p] of under.entries()) {
				let md = j === 0 && isEmptyLine(p.node) ? first : p.md;
				if (j > 0) {
					// A nested list follows its text directly; anything else after a blank line,
					// which also ends a drawing, a fold and the like.
					const close = isList(p.node) && (startOf(p.node) === 1 || (!out && !box));
					out += close && isLines(under[j - 1].node) ? '\n' : '\n\n';
					// Right under words, a marker with nothing after it is one more word of
					// theirs, or a dash that makes them a heading.
					if (beginsEmpty(p.node)) md = md.replace(/^(\S+)(?: &nbsp;)?(?=\n|$)/, '$1 &nbsp;');
				}
				out += md;
			}
			// With nothing after it, some take the marker or the box for words.
			if (
				!out &&
				i === kids(n).length - 1 &&
				(box || kids(n).every((it) => !kids(it)[0] || isEmptyItem(it)))
			)
				out = '&nbsp;';
			const indent = ' '.repeat(marker.length);
			return out
				.split('\n')
				.map((l, k) => {
					if (k) return l && indent + l;
					// An empty item keeps its box, with the space after it.
					return box && !l ? marker + box : (marker + box + l).replace(/ +$/, '');
				})
				.join('\n');
		})
		.join('\n');
}

/**
 * A table whose cells each hold lines of text is written as Markdown has it: its first row
 * is the header, and each column takes the alignment its first cell has. Any other is
 * written with markers.
 */
function table(n: JSONContent): string {
	if (needsMarkers(n)) return richTable(n);
	const rows = kids(n);
	const cols = Math.max(0, ...rows.map((r) => kids(r).length));
	if (!cols) return '';
	const line = (cells: string[]) => `| ${cells.join(' | ')} |`;
	const each = (of: (i: number) => string) => line(Array.from({ length: cols }, (_, i) => of(i)));
	const lines = rows.map((r) => each((i) => (kids(r)[i] && cellLine(kids(r)[i])) || ''));
	const rules: Record<string, string> = { left: ':--', center: ':-:', right: '--:' };
	const rule = each((i) => rules[text(kids(rows[0])[i]?.attrs?.align)] ?? '---');
	return [lines[0], rule, ...lines.slice(1)].join('\n');
}

/**
 * What a cell holds on one line, where that can be read back: paragraphs of text, with <br>
 * for a line break and two for the next paragraph. Null where it can't be.
 */
function cellLine(cell: JSONContent): string | null {
	const parts: string[] = [];
	for (const [i, p] of kids(cell).entries()) {
		if (p.type !== 'paragraph' || caption(kids(p))) return null;
		const content = withoutEndBreaks(kids(p));
		if (!content.length) {
			if (kids(cell).length > 1) parts.push('&nbsp;');
			continue;
		}
		const breaks = (n: JSONContent | undefined, at: 0 | -1) =>
			n?.type === 'hardBreak' || n?.text?.at(at) === '\n';
		if (content.at(-1)!.text?.endsWith('\n')) return null;
		for (const [j, n] of content.entries()) {
			if (breaks(n, 0) && (j ? breaks(content[j - 1], -1) : i > 0)) return null;
			if (n.text?.includes('\n\n')) return null;
			if (hasCode(n) && n.text!.includes('\\|')) return null;
		}
		parts.push(inline(content, 'cell'));
	}
	return parts.join('<br><br>').replaceAll('|', '\\|');
}

/** How many columns and rows a cell takes. */
function spanOf(cell: JSONContent): [number, number] {
	const size = (v: unknown) => (Number.isInteger(v) && Number(v) > 1 && Number(v) < 1000 ? +v! : 1);
	return [size(cell.attrs?.colspan), size(cell.attrs?.rowspan)];
}

/**
 * Whether a table holds what Markdown's own cannot: more in a cell than lines of text, or a
 * cell that takes several columns or rows.
 */
export const needsMarkers = (n: JSONContent): boolean =>
	kids(n).some((r) => kids(r).some((c) => spanOf(c).some((s) => s > 1) || cellLine(c) === null));

/** A table with a marker before each row and each cell, and what a cell holds as blocks. */
function richTable(n: JSONContent): string {
	const out = [MARKERS.table];
	for (const row of kids(n)) {
		out.push(MARKERS.row);
		for (const cell of kids(row)) {
			const align = cell.attrs?.align;
			const [cols, rows] = spanOf(cell);
			out.push(
				`<!-- preston:cell${cell.type === 'tableHeader' ? ' header' : ''}${oneOf(IMAGE_SIDES, align) ? ` ${align}` : ''}${cols > 1 || rows > 1 ? ` ${cols}x${rows}` : ''} -->`
			);
			if (kids(cell).length !== 1 || !isEmptyLine(kids(cell)[0])) out.push(...blocks(kids(cell)));
		}
	}
	return [...out, MARKERS.tableEnd].join('\n\n');
}

const plain = (n: JSONContent) =>
	kids(n)
		.map((t) => t.text ?? '')
		.join('');

/** Markdown has no break at the end of a block, and reads the backslash of one as a backslash. */
const withoutEndBreaks = (content: JSONContent[]) =>
	content.slice(0, content.findLastIndex((n) => n.type !== 'hardBreak') + 1);

function image(attrs: Record<string, unknown>): string {
	return `![${escape(text(attrs.alt).replaceAll('\n', ' '), 'mid')}${linkEnd(attrs.src, attrs.title)}`;
}

function linkEnd(href: unknown, title: unknown): string {
	// A backslash is one only before a letter.
	let to = text(href).replace(/\\(?=[!-/:-@[-`{-~]|$)/g, '\\\\');
	if (!to || /[ ()<>]/.test(to)) to = `<${to.replaceAll('<', '%3C').replaceAll('>', '%3E')}>`;
	return `](${to}${text(title) ? ` "${text(title).replace(/["\\]/g, '\\$&').replaceAll('&', '&amp;').replaceAll('\n', ' ')}"` : ''})`;
}

/** The line under an image alone in its paragraph. */
function caption(content: JSONContent[]): string {
	if (content.length !== 1 || content[0].type !== 'image') return '';
	const c = captionOf(content[0].attrs);
	const italic = { type: 'text', text: c, marks: [{ type: 'italic' }] };
	return c && `\n${inline([italic], 'paragraph')}`;
}

// Text and its marks.

/** The order marks open in, outermost first: nothing nests inside code. */
const ORDER = ['link', 'bold', 'italic', 'strike', 'underline', 'highlight', 'textStyle', 'code'];

function openMark(m: Mark): string {
	if (m.type === 'underline') return '<u>';
	if (m.type === 'link') return '[';
	if (m.type === 'highlight') {
		const color = oneOf(HIGHLIGHT_COLORS, m.attrs?.color) ? m.attrs?.color : HIGHLIGHT_COLORS[0];
		return `<mark data-color="${color}">`;
	}
	if (m.type !== 'textStyle') return '';
	const font = oneOf(NOTE_FONTS, m.attrs?.font) ? ` data-font="${m.attrs?.font}"` : '';
	const size = oneOf(WORD_SIZES, m.attrs?.size) ? ` data-size="${m.attrs?.size}"` : '';
	return font || size ? `<span${font}${size}>` : '';
}

function closeMark(m: Mark): string {
	if (m.type === 'underline') return '</u>';
	if (m.type === 'link') return linkEnd(m.attrs?.href, m.attrs?.title);
	if (m.type === 'highlight') return '</mark>';
	return openMark(m) && '</span>';
}

const sameMark = (a: Mark, b: Mark) =>
	a.type === b.type &&
	Object.keys({ ...a.attrs, ...b.attrs }).every(
		(k) => (a.attrs?.[k] ?? null) === (b.attrs?.[k] ?? null)
	);
/** Whether a mark is written with Markdown's delimiters, which can't have spaces just inside them. */
const delimited = (m: Mark) => m.type !== 'highlight' && m.type !== 'textStyle';
const hasCode = (n: JSONContent) => !!n.marks?.some((m) => m.type === 'code');

/** A text's marks in the order they open. */
const marksOf = (n: JSONContent) =>
	(n.marks ?? [])
		.filter((m) => m.type !== 'code')
		.sort((a, b) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type));

type Kind = 'raw' | 'text' | 'open' | 'close';
interface Span {
	md: string;
	kind: Kind;
}

function inline(given: JSONContent[], line: Line): string {
	const nodes = marksOffSpaces(withoutEndBreaks(given));
	const out: Span[] = [];
	const add = (kind: Kind, md: string) => {
		if (md) out.push({ md, kind });
	};
	const open: { mark: Mark; delim: string }[] = [];
	const closeTo = (keep: number) => {
		while (open.length > keep) {
			const { mark, delim } = open.pop()!;
			if (delim) add('close', delim);
			else add('raw', closeMark(mark));
		}
	};
	/** How many of the open marks the marks given go on with. */
	const prefix = (marks: Mark[]) => {
		let k = 0;
		while (k < open.length && k < marks.length && sameMark(open[k].mark, marks[k])) k++;
		return k;
	};
	let at: Place = 'first';
	for (const [i, n] of nodes.entries()) {
		if (n.type === 'hardBreak') {
			closeTo(0);
			add('raw', line === 'heading' ? ' ' : line === 'cell' ? '<br>' : '\\\n');
			if (line === 'paragraph') at = 'next';
			continue;
		}
		if (n.type === 'image') {
			// An image carries no marks: those around it close first.
			closeTo(0);
			const alone = line === 'paragraph' && nodes.length === 1;
			add('raw', image(n.attrs ?? {}) + imageExtras(n.attrs, alone));
			at = 'mid';
			continue;
		}
		if (n.type !== 'text') continue;
		const marks = marksOf(n);
		const code = hasCode(n);
		const keep = prefix(marks);
		closeTo(keep);
		let body = n.text ?? '';
		if (line === 'heading') body = body.replaceAll('\n', ' ');
		if (line === 'cell' && !i && body.startsWith('\n')) at = 'mid';
		// Spaces at the edges of marked text go outside the marks that open or close there,
		// where Markdown expects them.
		if (!code && marks.slice(keep).some(delimited)) {
			const lead = /^[ \t]*/.exec(body)![0];
			add('text', escape(lead, at));
			if (lead) at = 'mid';
			body = body.slice(lead.length);
		}
		for (const mark of marks.slice(keep)) {
			let delim = '';
			if (mark.type === 'strike') delim = '~~';
			else if (mark.type === 'bold' || mark.type === 'italic') {
				// After an asterisk, another would run into it: underscores say the same and
				// stay apart.
				const c = out.at(-1)?.md.endsWith('*') ? '_' : '*';
				delim = mark.type === 'bold' ? c + c : c;
			}
			if (delim) add('open', delim);
			else add('raw', openMark(mark));
			open.push({ mark, delim });
		}
		const after = nodes[i + 1];
		const next = after?.type === 'text' ? prefix(marksOf(after)) : 0;
		let trail = '';
		if (!code && open.slice(next).some((o) => delimited(o.mark))) {
			trail = /[ \t]*$/.exec(body)![0];
			body = body.slice(0, body.length - trail.length);
		}
		if (code) add('raw', codeSpan(line === 'cell' ? body.replaceAll('\n', ' ') : body));
		else if (line === 'cell')
			for (const [k, l] of body.split('\n').entries()) {
				if (k) add('raw', '<br>');
				add('text', escape(l, at));
				at = 'mid';
			}
		else add('text', escape(body, at));
		at = 'mid';
		if (trail) {
			closeTo(next);
			add('text', trail);
		}
	}
	closeTo(0);
	return joinSpans(out);
}

/**
 * Bold and the like off text that is only spaces, unless they stay open from before it to after
 * it: Markdown has none around nothing.
 */
function marksOffSpaces(given: JSONContent[]): JSONContent[] {
	const nodes = joined(given);
	for (let i = 0; i < nodes.length; i++) {
		const n = nodes[i];
		if (n.type !== 'text' || hasCode(n) || /[^ \t]/.test(n.text ?? '')) continue;
		const beside = [nodes[i - 1], nodes[i + 1]].map((b) => (b ? marksOf(b) : []));
		let open = true;
		const marks = marksOf(n).filter((m, k) => {
			// One closes with those outside of it.
			open &&= beside.every((b) => b[k] && sameMark(b[k], m));
			return open || !delimited(m);
		});
		if (marks.length === (n.marks?.length ?? 0)) continue;
		nodes[i] = { ...n, marks };
		// The one before may have kept a mark for the sake of this one.
		i = Math.max(i - 2, -1);
	}
	return joined(nodes);
}

/** Text with the same marks side by side, as one. */
function joined(nodes: JSONContent[]): JSONContent[] {
	const out: JSONContent[] = [];
	for (const n of nodes) {
		const last = out.at(-1);
		const [a, b] = [last?.marks ?? [], n.marks ?? []];
		if (n.type === 'text' && !n.text) continue;
		const same =
			n.type === 'text' &&
			last?.type === 'text' &&
			a.length === b.length &&
			b.every((m) => a.some((o) => sameMark(o, m)));
		if (same) out[out.length - 1] = { ...last, text: last.text! + n.text };
		else out.push(n);
	}
	return out;
}

// What every reader takes for part of a word, and for none. They do not agree on emoji and
// the like, which are neither.
const isWord = (c: string) => /^[\p{L}\p{Nd}]$/u.test(c);
const isSpace = (c: string) => /^\p{White_Space}$/u.test(c);
const isApart = (c: string) => !c || isSpace(c) || /^[!-/:-@[-`{-~]$/.test(c);

/**
 * Inline Markdown put together. Asterisks open or close a mark only where a word meets them,
 * or no word is on the other side: after "**so.**" a letter would leave them as asterisks.
 * The character in the way is written as a reference, which is no letter to whoever looks
 * for one.
 */
function joinSpans(spans: Span[]): string {
	const near = (i: number, step: 1 | -1): string => {
		const s = spans[i + step]?.md;
		return s ? (step > 0 ? [...s.slice(0, 2)][0] : [...s.slice(-2)].at(-1)!) : '';
	};
	const reference = (i: number, step: 1 | -1) => {
		const s = spans[i + step];
		if (s?.kind !== 'text') return;
		const c = near(i, step);
		const ref = `&#${c.codePointAt(0)};`;
		s.md = step > 0 ? ref + s.md.slice(c.length) : s.md.slice(0, -c.length) + ref;
	};
	spans.forEach((s, i) => {
		if (s.kind !== 'open' && s.kind !== 'close') return;
		const [inside, outside] = s.kind === 'open' ? ([1, -1] as const) : ([-1, 1] as const);
		// A tilde before the two of a strikethrough is kept apart from them.
		if (s.md === '~~' && spans[i - 1]?.kind === 'text')
			spans[i - 1].md = spans[i - 1].md.replace(/\\~$/, '&#126;');
		if (isSpace(near(i, inside))) reference(i, inside);
		const needs = !isWord(near(i, inside)) || (s.kind === 'close' && s.md[0] === '_');
		if (needs && !isApart(near(i, outside))) reference(i, outside);
	});
	return spans
		.map(({ md, kind }, i) =>
			// Right before a link an exclamation mark would make a picture of it.
			kind === 'text' && spans[i + 1]?.md === '[' ? md.replace(/!$/, '\\!') : md
		)
		.join('');
}

/** Code between enough backticks that none inside ends it. */
function codeSpan(s: string): string {
	const longest = Math.max(0, ...(s.match(/`+/g) ?? []).map((r) => r.length));
	const ticks = '`'.repeat(longest + 1);
	const edge = /^`|`$/.test(s) || (/^ [^]* $/.test(s) && /\S/.test(s));
	return ticks + (edge ? ` ${s} ` : s) + ticks;
}

/** What starts a block when it starts a line: a heading, a list item, a quote, a fence, or the line under a heading. */
const BLOCK_START = /^(?:(?:#{1,6}|[-+*]|\d+[.)])(?:[\t\n\f\r ]|$)|>|=+[\t\n\f\r ]*$|```|~~~)/;
/** A line of dashes alone, or with what a table's second row holds: a rule, or a table. */
const RULE = /^[:|\t\n\f\r ]*-[-:|\t\n\f\r ]*$/;
const ESCAPED: Record<string, string> = { '&': '&amp;', '<': '&lt;' };

/**
 * Text as Markdown that reads as text. The white space a line starts with would be dropped,
 * or make the line code: its first character is written as a reference, which holds the
 * rest in place.
 */
const escape = (s: string, at: Place): string =>
	s
		.split('\n')
		.map((given, i) => {
			const l = given.replace(/[\\*_`[\]~&<]/g, (c) => ESCAPED[c] ?? `\\${c}`);
			const place = i ? 'next' : at;
			if (place === 'mid') return l;
			if (l.startsWith('\t')) return `&#9;${l.slice(1)}`;
			if (l.startsWith(' ')) return `&#32;${l.slice(1)}`;
			if (BLOCK_START.test(l)) return l.replace(/^\d*/, '$&\\');
			// Under a list item's first line the editor's reader takes any hash mark for a heading.
			if (place === 'next' && l.startsWith('#')) return `\\${l}`;
			return RULE.test(l) ? l.replace('-', '\\-') : l;
		})
		.join('\n');
