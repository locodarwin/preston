// Checked blocks as the paragraphs of a Word document, and the files around
// them that Word needs: links, lists, pictures. docx.ts and manuscript.ts lay
// a book out with it, each with styles of its own.
import {
	byLink,
	CALLOUT_NAMES,
	inlineText,
	isBlank,
	loneImage,
	type Block,
	type Cell,
	type ImageNode,
	type Inline,
	type ListType,
	type Mark
} from './body';
import { FONT_KIND, HIGHLIGHT_HEX, SIZE_SCALE } from './editorNames';
import type { Job } from './job';
import type { BookSection, SectionRole } from '../book/types';
import type { ReadingItem, ReadingOrder } from './order';
import { altOf, type Picture, type Pictures } from './pictures';
import {
	cleanLine,
	directionOf,
	directionRuns,
	escapeAttr,
	escapeXml,
	type Direction,
	type Language
} from './text';
import { markName, printOf, type MarkKind, type WordMark } from './wordMarks';
import type { ZipPart } from './zipfile';

/** Lengths in Word's own unit, twentieths of a point. */
export const INCH = 1440;
const EMU_PER_TWIP = 635;
const EMU_PER_PIXEL = 9525;
/** How Word turns a picture for each way EXIF has, and whether that lays it on its side. */
const TURNS: Record<number, [string, boolean]> = {
	1: ['', false],
	2: [' flipH="1"', false],
	3: [' rot="10800000"', false],
	4: [' flipV="1"', false],
	5: [' rot="16200000" flipH="1"', true],
	6: [' rot="5400000"', true],
	7: [' rot="5400000" flipH="1"', true],
	8: [' rot="16200000"', true]
};
/** The left edge of a list's words, for each list it is in. */
const LIST_STEP = 360;
const DEEPEST_LIST = 8;
const MOST_COLUMNS = 63;

export interface WordLook {
	/** A submission's plain pages: no pictures, fonts, sizes or highlights. */
	plain: boolean;
	/** The width of the words on the page, in twips. */
	width: number;
	/** The size of the body's words, in half points. */
	size: number;
	/** What stands between scenes; '' leaves a blank line. */
	separator: string;
	/** The styles for the first paragraph of a run and for those after it. */
	first: string;
	body: string;
}

interface Place {
	style?: string;
	/** Both edges, in from the page's words. */
	start: number;
	end: number;
	/** Inside a table, whose cell has a width of its own. */
	width: number;
	/** Words that come first in the next paragraph, and its number, for a list. */
	before?: string;
	number?: { id: number; level: number };
	align?: Cell['attrs']['align'];
	/** A box around it: a callout or a fold. */
	boxed?: boolean;
	bold?: boolean;
	lists: number;
}

export interface ParagraphOptions {
	style?: string;
	align?: 'left' | 'center' | 'right' | null;
	/** A name the table of contents can point to. */
	bookmark?: string;
	/** What it says of its section (wordMarks.ts), around its text from `from` on. */
	mark?: { name: string; from: number };
	/** Space above it, in twips, in place of its style's. */
	above?: number;
	/**
	 * Keeps the space its style has above it at the top of a page. Word and
	 * LibreOffice both close that space up after a page break, so the break goes
	 * on an empty line before it.
	 */
	drop?: boolean;
}

const NAMESPACES = [
	'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"',
	'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"',
	'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"',
	'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"',
	'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"'
].join(' ');
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const other = (kind: MarkKind): WordMark => ({
	kind,
	role: '',
	numbered: false,
	headed: true,
	depth: 0,
	base: 0
});
const RULE = other('rule');

export class WordWriter {
	/** The document's body, piece by piece, for the caller to add to as well. */
	readonly out: string[] = [];
	private direction: Direction;
	private where = '';
	private newPage = false;
	private links = new Map<string, string>();
	private images = new Map<Picture, string>();
	private drawings = 0;
	private lists: { type: ListType | 'bullet'; start: number; level: number }[] = [];
	private bookmarks = 0;
	private marks = 0;
	/** Bookmarks for the start of the next paragraph, where every program keeps them. */
	private waiting = '';
	private level = 0;
	private baseLevel = 0;

	constructor(
		private look: WordLook,
		order: ReadingOrder,
		private job: Job,
		private pictures: Pictures
	) {
		this.direction = order.language.direction;
	}

	/** Puts whatever comes next at the top of a page. */
	breakPage() {
		this.newPage = true;
	}

	/** Where notices are from now on, and the level of the heading above. */
	enter(where: string, level: number) {
		this.where = where;
		this.level = this.baseLevel = level;
	}

	/** A paragraph of plain words in a style: a title, a heading, a line of the title page. */
	line(text: string, options: ParagraphOptions = {}) {
		if (options.drop && this.newPage) this.line('', { style: 'PageTop' });
		const props = this.properties({
			style: options.style,
			align: options.align,
			above: options.above,
			direction: directionOf(text) ?? this.direction
		});
		const words = (s: string) => this.words(s, [], directionOf(text) ?? this.direction);
		const { mark } = options;
		let runs = words(mark ? text.slice(0, mark.from) : text);
		if (mark) {
			const m = ++this.bookmarks;
			runs += `<w:bookmarkStart w:id="${m}" w:name="${mark.name}"/>${words(text.slice(mark.from))}<w:bookmarkEnd w:id="${m}"/>`;
		}
		const n = ++this.bookmarks;
		this.out.push(
			options.bookmark
				? `<w:p>${props}<w:bookmarkStart w:id="${n}" w:name="${options.bookmark}"/>${runs}<w:bookmarkEnd w:id="${n}"/></w:p>`
				: `<w:p>${props}${runs}</w:p>`
		);
	}

	/**
	 * A line of the table of contents, which leads to a bookmark. `before` is
	 * the start of the field, on its first line.
	 */
	entry(text: string, style: string, anchor: string, before: string) {
		const direction = directionOf(text) ?? this.direction;
		this.out.push(
			`<w:p>${this.properties({ style, direction })}${before}<w:hyperlink w:anchor="${anchor}" w:history="1">${this.words(text, [], direction)}</w:hyperlink></w:p>`
		);
	}

	/** The line between two scenes, or one drawn within a scene. */
	sceneBreak(mark: WordMark = RULE) {
		this.line(this.look.separator, {
			style: 'SceneBreak',
			mark: { name: this.name(mark), from: 0 }
		});
	}

	private name(mark: WordMark): string {
		return markName(mark, ++this.marks);
	}

	/** Says what comes next is, where no heading or line does. */
	private mark(mark: WordMark) {
		const n = ++this.bookmarks;
		this.waiting += `<w:bookmarkStart w:id="${n}" w:name="${this.name({ ...mark, headed: false })}"/><w:bookmarkEnd w:id="${n}"/>`;
	}

	/** The bookmarks waiting for the next paragraph, for one written by hand. */
	takeWaiting(): string {
		const { waiting } = this;
		this.waiting = '';
		return waiting;
	}

	/**
	 * An item's heading, which ends with its title, if it has one. What the
	 * item is stands in it, or before its text where it has none. `base` is the
	 * level of heading its text goes under.
	 */
	heading(item: ReadingItem, text: string, base: number, options: ParagraphOptions) {
		const { section, depth } = item;
		if (!section) {
			if (item.kind !== 'scenes') this.made(item.role);
			if (text) this.madeLine(text, options);
			return;
		}
		const { kind, role, numbered } = section;
		const mark: WordMark = { kind, role, numbered, headed: true, depth, base };
		if (!text) return this.mark(mark);
		// A page headed by what it is, such as a foreword, has no title of its own.
		const own = cleanLine(section.title) ? item.title.length : 0;
		this.line(text, { ...options, mark: { name: this.name(mark), from: text.length - own } });
	}

	/** Begins one of an item's pieces: the line that parts it from the last, and its title. */
	piece(
		item: ReadingItem,
		{ section, title, separated }: { section: BookSection; title: string; separated: boolean },
		base: number,
		style: string
	) {
		const scene: WordMark = {
			kind: item.kind === 'scenes' ? 'loose' : 'scene',
			role: section.role,
			numbered: section.numbered,
			headed: true,
			depth: item.depth,
			base
		};
		// A chapter's own text needs nothing said of it.
		const mark = section.kind === 'scene' ? scene : null;
		if (separated) this.sceneBreak(mark ?? RULE);
		else if (title) this.line(title, { style, mark: { name: this.name(scene), from: 0 } });
		else if (mark) this.mark(mark);
	}

	/** Says that what comes next is a page made here, which is no section of the book. */
	made(role: SectionRole = '') {
		this.mark({ ...other('made'), role });
	}

	/** A line of a page made here, or its picture, with what it says kept beside it. */
	madeLine(text: string, options: ParagraphOptions) {
		this.says(text);
		this.line(text, options);
	}

	/** Keeps what the next line says, so an import knows if somebody has changed it. */
	says(text: string, pictures: Uint8Array[] = []) {
		this.mark({ ...other('line'), print: printOf(text, pictures) });
	}

	/** The line that closes a manuscript. */
	end(text: string) {
		const mark = { ...other('end'), print: printOf(text) };
		this.line(text, { style: 'SceneBreak', mark: { name: this.name(mark), from: 0 } });
	}

	async blocks(blocks: Block[]) {
		await this.write(blocks, { start: 0, end: 0, width: this.look.width, lists: 0 });
	}

	private properties(o: {
		style?: string;
		align?: Cell['attrs']['align'];
		direction?: Direction;
		start?: number;
		end?: number;
		number?: Place['number'];
		/** Its first words stand out to the left, as a number does. */
		hanging?: boolean;
		boxed?: boolean;
		keepNext?: boolean;
		above?: number;
	}): string {
		const pageBreak = this.newPage;
		this.newPage = false;
		const rtl = o.direction === 'rtl';
		// Word reads left and right the other way round in a right-to-left paragraph.
		const flipped = { left: 'right', right: 'left', center: 'center' } as const;
		const align = o.align && (rtl ? flipped[o.align] : o.align);
		const box = ['top', 'left', 'bottom', 'right']
			.map((side) => `<w:${side} w:val="single" w:sz="4" w:space="6" w:color="A6A6A6"/>`)
			.join('');
		// The order is the schema's: Word calls a file with another one damaged.
		const inside = [
			o.style ? `<w:pStyle w:val="${o.style}"/>` : '',
			o.keepNext ? '<w:keepNext/>' : '',
			pageBreak ? '<w:pageBreakBefore/>' : '',
			o.number
				? `<w:numPr><w:ilvl w:val="${o.number.level}"/><w:numId w:val="${o.number.id}"/></w:numPr>`
				: '',
			o.boxed ? `<w:pBdr>${box}</w:pBdr>` : '',
			rtl !== (this.direction === 'rtl') || rtl ? `<w:bidi${rtl ? '' : ' w:val="0"'}/>` : '',
			o.above === undefined ? '' : `<w:spacing w:before="${o.above}"/>`,
			o.start || o.end || o.number
				? `<w:ind w:left="${o.start ?? 0}" w:right="${o.end ?? 0}"${o.number || o.hanging ? ` w:hanging="${LIST_STEP}"` : o.start ? ' w:firstLine="0"' : ''}/>`
				: '',
			align ? `<w:jc w:val="${align}"/>` : ''
		].join('');
		return (inside ? `<w:pPr>${inside}</w:pPr>` : '') + this.takeWaiting();
	}

	/** One paragraph in its place, taking up the number or mark a list left for it. */
	private paragraph(
		runs: string,
		place: Place,
		o: {
			style?: string;
			align?: Cell['attrs']['align'];
			direction?: Direction;
			keepNext?: boolean;
		} = {}
	) {
		const before = place.before ? this.words(place.before, [], this.direction) : '';
		const { number } = place;
		place.before = place.number = undefined;
		this.out.push(
			`<w:p>${this.properties({
				style: o.style ?? place.style,
				align: o.align ?? place.align,
				direction: o.direction ?? this.direction,
				start: place.start,
				end: place.end,
				number,
				hanging: !!before,
				boxed: place.boxed,
				keepNext: o.keepNext
			})}${before}${runs}</w:p>`
		);
	}

	private async write(blocks: Block[], place: Place) {
		let first = true;
		for (const block of blocks) {
			await this.block(block, place, first);
			first = block.type !== 'paragraph' || isBlank(block);
		}
	}

	private async block(block: Block, place: Place, first: boolean): Promise<void> {
		switch (block.type) {
			case 'paragraph': {
				const text = inlineText(block.content);
				const direction = directionOf(text) ?? this.direction;
				const alone = loneImage(block.content);
				if (alone) return this.figure(alone, place);
				const body = place.style ?? (first ? this.look.first : this.look.body);
				const runs = await this.inlines(block.content, direction, place);
				// A paragraph that held only a picture left out leaves no gap.
				if (!runs && block.content.length && !place.number && !place.before) return;
				return this.paragraph(runs, place, { style: body, direction });
			}
			case 'heading': {
				const text = inlineText(block.content);
				if (!text.trim())
					return this.block({ type: 'paragraph', content: block.content }, place, true);
				const direction = directionOf(text) ?? this.direction;
				this.level = Math.min(6, this.baseLevel + block.attrs.level, this.level + 1);
				return this.paragraph(await this.inlines(block.content, direction, place), place, {
					style: `Heading${this.level}`,
					direction
				});
			}
			case 'codeBlock': {
				const text = block.content.map((t) => t.text).join('');
				return this.paragraph(this.words(text, [], 'ltr'), place, {
					style: 'Code',
					direction: 'ltr'
				});
			}
			case 'blockquote': {
				const quote = { ...place, style: 'Quote', start: place.start + 540, end: place.end + 540 };
				quote.before = quote.number = undefined;
				this.settle(place);
				return this.write(block.content, quote);
			}
			case 'callout':
			case 'fold': {
				this.settle(place);
				const [title, ...rest] = block.content;
				const inside: Place = {
					...place,
					style: this.look.first,
					boxed: true,
					start: place.start + 180,
					end: place.end + 180
				};
				const name =
					block.type === 'callout'
						? CALLOUT_NAMES[block.attrs.kind]
						: title.type === 'foldTitle'
							? title.content.map((t) => t.text).join('')
							: '';
				if (name)
					this.paragraph(
						this.words(name, [{ type: 'bold' }], directionOf(name) ?? this.direction),
						inside,
						{
							keepNext: true
						}
					);
				return this.write(block.type === 'callout' ? block.content : rest, inside);
			}
			case 'bulletList':
			case 'orderedList':
			case 'taskList': {
				this.settle(place);
				const depth = Math.min(place.lists, DEEPEST_LIST);
				let id = 0;
				if (block.type !== 'taskList') {
					this.lists.push(
						block.type === 'bulletList'
							? { type: 'bullet', start: 1, level: depth }
							: { ...block.attrs, level: depth }
					);
					id = this.lists.length;
				}
				for (const item of block.content) {
					const inside: Place = {
						...place,
						style: 'ListParagraph',
						start: place.start + LIST_STEP,
						lists: place.lists + 1
					};
					if (item.type === 'taskItem')
						inside.before = item.attrs.checked ? '\u2611\t' : '\u2610\t';
					else inside.number = { id, level: depth };
					await this.write(item.content, inside);
					this.settle(inside);
				}
				return;
			}
			case 'horizontalRule':
				return this.sceneBreak();
			case 'columns':
				this.job.notices.add('changed', this.where, 'Columns were put one under another.');
				for (const column of block.content) await this.write(column.content, place);
				return;
			case 'table':
				this.settle(place);
				return this.table(block.content, place);
			case 'foldTitle':
			case 'pageStyle':
				return;
		}
	}

	/** Gives a list's number a line of its own, when no paragraph has taken it up. */
	private settle(place: Place) {
		if (place.number || place.before) this.paragraph('', place);
	}

	private async table(rows: { content: Cell[] }[], place: Place) {
		// Word does not take a page break from words inside a table.
		if (this.newPage) this.paragraph('', { ...place, boxed: false }, { style: this.look.first });
		// Which cells start where, once those that reach down from above are placed.
		type Slot = { cell: Cell; across: number; more: boolean };
		const down: ({ cell: Cell; left: number; across: number } | undefined)[] = [];
		const laid: Slot[][] = [];
		let columns = 0;
		for (const row of rows) {
			const slots: Slot[] = [];
			let at = 0;
			const reach = () => {
				let above = down[at];
				while (above && above.left > 0) {
					above.left--;
					slots.push({ cell: above.cell, across: above.across, more: true });
					at += above.across;
					above = down[at];
				}
			};
			reach();
			for (const cell of row.content) {
				if (at >= MOST_COLUMNS) {
					this.job.notices.add(
						'left-out',
						this.where,
						'A table was too wide, and lost its last columns.'
					);
					break;
				}
				// It may not run into a cell reaching down from above.
				let across = Math.min(cell.attrs.colspan, MOST_COLUMNS - at);
				for (let i = 1; i < across; i++) if (down[at + i]?.left) across = i;
				down[at] = { cell, left: cell.attrs.rowspan - 1, across };
				for (let i = 1; i < across; i++) down[at + i] = undefined;
				slots.push({ cell, across, more: false });
				at += across;
				reach();
			}
			columns = Math.max(columns, at);
			laid.push(slots);
		}
		const width = Math.max(INCH / 2, place.width - place.start - place.end);
		const each = Math.floor(width / columns);
		this.out.push(
			`${this.takeWaiting()}<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/>${this.direction === 'rtl' ? '<w:bidiVisual/>' : ''}<w:tblW w:w="${each * columns}" w:type="dxa"/>${place.start ? `<w:tblInd w:w="${place.start}" w:type="dxa"/>` : ''}<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${`<w:gridCol w:w="${each}"/>`.repeat(columns)}</w:tblGrid>`
		);
		for (const [r, slots] of laid.entries()) {
			const head = r === 0 && slots.every((s) => s.cell.type === 'tableHeader');
			this.out.push(`<w:tr>${head ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}`);
			let filled = 0;
			const open = (across: number, merge: string) => {
				filled += across;
				this.out.push(
					`<w:tc><w:tcPr><w:tcW w:w="${each * across}" w:type="dxa"/>${across > 1 ? `<w:gridSpan w:val="${across}"/>` : ''}${merge}</w:tcPr>`
				);
			};
			for (const { cell, across, more } of slots) {
				open(
					across,
					more ? '<w:vMerge/>' : cell.attrs.rowspan > 1 ? '<w:vMerge w:val="restart"/>' : ''
				);
				if (more) this.out.push('<w:p/>');
				else {
					const from = this.out.length;
					await this.write(cell.content, {
						style: 'TableText',
						start: 0,
						end: 0,
						width: each * across - 216,
						align: cell.attrs.align,
						bold: cell.type === 'tableHeader',
						lists: 0
					});
					// A cell must end in a paragraph.
					if (this.out.length === from || this.out[this.out.length - 1] === '</w:tbl>')
						this.out.push('<w:p/>');
				}
				this.out.push('</w:tc>');
			}
			while (filled < columns) {
				open(1, '');
				this.out.push('<w:p/></w:tc>');
			}
			this.out.push('</w:tr>');
		}
		this.out.push('</w:tbl>');
		// Two tables with nothing between them would become one.
		if (place.style !== 'TableText')
			this.out.push('<w:p><w:pPr><w:pStyle w:val="TableText"/></w:pPr></w:p>');
	}

	private async inlines(content: Inline[], direction: Direction, place: Place): Promise<string> {
		const out: string[] = [];
		for (const { href, nodes } of byLink(content)) {
			const runs: string[] = [];
			for (const node of nodes) {
				if (node.type === 'image') {
					runs.push(await this.image(node, place.width - place.start - place.end));
					continue;
				}
				const marks: Mark[] = place.bold
					? [{ type: 'bold' }, ...(node.marks ?? [])]
					: (node.marks ?? []);
				runs.push(
					this.words(
						node.type === 'text' ? node.text : '\n',
						marks,
						direction,
						href !== null && !this.look.plain
					)
				);
			}
			const inside = runs.join('');
			// A submission is black type only, so a link there is its words.
			if (inside && href !== null && !this.look.plain)
				out.push(`<w:hyperlink r:id="${this.link(href)}" w:history="1">${inside}</w:hyperlink>`);
			else out.push(inside);
		}
		return out.join('');
	}

	/** Words as runs: one for each stretch that reads the same way. */
	words(text: string, marks: Mark[], base: Direction, link = false): string {
		return directionRuns(text, base)
			.map(({ text: piece, direction }) => {
				const inside = piece
					.split(/([\n\t])/)
					.map((t) =>
						t === '\n'
							? '<w:br/>'
							: t === '\t'
								? '<w:tab/>'
								: t && `<w:t xml:space="preserve">${escapeXml(t)}</w:t>`
					)
					.join('');
				return `<w:r>${this.runProperties(marks, direction === 'rtl', link)}${inside}</w:r>`;
			})
			.join('');
	}

	private runProperties(marks: Mark[], rtl: boolean, link: boolean): string {
		const has = (type: Mark['type']) => marks.some((m) => m.type === type);
		const style = this.look.plain ? undefined : marks.find((m) => m.type === 'textStyle');
		const highlight = this.look.plain ? undefined : marks.find((m) => m.type === 'highlight');
		const { font, size } = style?.attrs ?? { font: null, size: null };
		const face = has('code')
			? 'Courier New'
			: font && { serif: 'Georgia', sans: 'Arial', mono: 'Courier New' }[FONT_KIND[font]];
		const points = size && Math.round(this.look.size * SIZE_SCALE[size]);
		// In the schema's order, as a paragraph's are.
		const inside = [
			link ? '<w:rStyle w:val="Hyperlink"/>' : '',
			face ? `<w:rFonts w:ascii="${face}" w:hAnsi="${face}" w:cs="${face}"/>` : '',
			has('bold') ? '<w:b/><w:bCs/>' : '',
			has('italic') ? '<w:i/><w:iCs/>' : '',
			has('strike') ? '<w:strike/>' : '',
			points ? `<w:sz w:val="${points}"/><w:szCs w:val="${points}"/>` : '',
			has('underline') ? '<w:u w:val="single"/>' : '',
			highlight
				? `<w:shd w:val="clear" w:color="auto" w:fill="${HIGHLIGHT_HEX[highlight.attrs.color].slice(1).toUpperCase()}"/>`
				: '',
			rtl ? '<w:rtl/>' : ''
		].join('');
		return inside ? `<w:rPr>${inside}</w:rPr>` : '';
	}

	private link(href: string): string {
		let id = this.links.get(href);
		if (!id) this.links.set(href, (id = `link${this.links.size + 1}`));
		return id;
	}

	private async figure(node: ImageNode, place: Place) {
		const align = node.attrs.side ?? 'center';
		const link = node.marks?.find((m) => m.type === 'link');
		const picture = await this.image(node, place.width - place.start - place.end);
		const { caption } = node.attrs;
		if (picture) {
			const inside = link
				? `<w:hyperlink r:id="${this.link(link.attrs.href)}" w:history="1">${picture}</w:hyperlink>`
				: picture;
			this.paragraph(inside, place, { style: 'Figure', align, keepNext: !!caption });
		} else this.settle(place);
		if (caption && !this.look.plain)
			this.paragraph(this.words(caption, [], directionOf(caption) ?? this.direction), place, {
				style: 'Caption',
				align,
				direction: directionOf(caption) ?? this.direction
			});
	}

	/** A picture already taken in, on a line of its own: the cover. */
	picture(picture: Picture, alt: string) {
		this.out.push(
			`<w:p>${this.properties({ style: 'Figure', align: 'center' })}${this.drawing(picture, alt, this.look.width, 100)}</w:p>`
		);
	}

	/** A picture's run, or its words where the picture can't be had. */
	private async image(node: ImageNode, room: number): Promise<string> {
		if (this.look.plain) {
			this.job.notices.add(
				'left-out',
				this.where,
				'A picture was left out: a manuscript is words only.'
			);
			return '';
		}
		const picture = await this.pictures.get(node.attrs.src, this.where);
		const alt = altOf(node);
		if (!picture) return alt ? this.words(`[${alt}]`, [], this.direction) : '';
		if (!alt) this.job.notices.add('missing', this.where, 'A picture has no alt text.');
		return this.drawing(picture, alt, room, node.attrs.size);
	}

	private drawing(picture: Picture, alt: string, room: number, size: number | null): string {
		let id = this.images.get(picture);
		if (!id) this.images.set(picture, (id = `picture${this.images.size + 1}`));
		// As wide as it was made or as it is, but never past the words' edge or a page's height.
		const most = Math.max(INCH / 4, room) * EMU_PER_TWIP;
		const natural = picture.width * EMU_PER_PIXEL;
		const wide = Math.min(most, size ? (most * size) / 100 : natural);
		const tall = (wide * picture.height) / picture.width;
		// Word goes by what the document says of a picture's turn, not by what the
		// picture's file says. It lays out the frame as the file is and turns it
		// after, so a picture on its side needs room for its longer side.
		const [turned, aside] = TURNS[picture.turn] ?? TURNS[1];
		const tallest = Math.min(8 * INCH * EMU_PER_TWIP, aside ? most : Infinity);
		const scale = Math.min(1, tallest / tall);
		const cx = Math.max(1, Math.round(wide * scale));
		const cy = Math.max(1, Math.round(tall * scale));
		const n = ++this.drawings;
		const [w, h] = aside ? [cy, cx] : [cx, cy];
		// What the turned picture takes past its frame, sideways and up and down.
		const [side, over] = [cx - w, cy - h].map((more) => Math.max(0, Math.round(more / 2)));
		const effect = aside
			? `<wp:effectExtent l="${side}" t="${over}" r="${side}" b="${over}"/>`
			: '';
		return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${w}" cy="${h}"/>${effect}<wp:docPr id="${n}" name="Picture ${n}"${alt ? ` descr="${escapeAttr(alt)}"` : ''}/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${n}" name="${picture.name}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm${turned}><a:off x="0" y="0"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
	}

	/** The list definitions the document came to use. */
	numbering(): string {
		const formats: [ListType | 'bullet', string][] = [
			['bullet', 'bullet'],
			[null, 'decimal'],
			['a', 'lowerLetter'],
			['A', 'upperLetter'],
			['i', 'lowerRoman'],
			['I', 'upperRoman']
		];
		const abstract = formats.map(([, format], i) => {
			const levels = Array.from({ length: DEEPEST_LIST + 1 }, (_, level) => {
				const text =
					format === 'bullet' ? ['\u2022', '\u25e6', '\u25aa'][level % 3] : `%${level + 1}.`;
				return `<w:lvl w:ilvl="${level}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${LIST_STEP * (level + 1)}" w:hanging="${LIST_STEP}"/></w:pPr></w:lvl>`;
			}).join('');
			return `<w:abstractNum w:abstractNumId="${i}"><w:multiLevelType w:val="hybridMultilevel"/>${levels}</w:abstractNum>`;
		});
		const nums = this.lists.map(
			({ type, start, level }, i) =>
				`<w:num w:numId="${i + 1}"><w:abstractNumId w:val="${formats.findIndex(([t]) => t === type)}"/><w:lvlOverride w:ilvl="${level}"><w:startOverride w:val="${start}"/></w:lvlOverride></w:num>`
		);
		return `${HEAD}<w:numbering ${NAMESPACES}>${abstract.join('')}${nums.join('')}</w:numbering>`;
	}

	/** Every file of the document. `after` is its last section's page setup. */
	parts(files: {
		styles: string;
		section: string;
		/** Headers and footers by their name: `header1`, `footer1`. */
		edges: Record<string, string>;
		core: string;
		language: Language;
	}): ZipPart[] {
		const edges = Object.entries(files.edges);
		if (this.waiting) this.out.push(`<w:p>${this.takeWaiting()}</w:p>`);
		const relations = [
			...['styles', 'numbering', 'settings', 'fontTable'].map(
				(name) => `<Relationship Id="${name}" Type="${REL}/${name}" Target="${name}.xml"/>`
			),
			...edges.map(
				([name]) =>
					`<Relationship Id="${name}" Type="${REL}/${name.replace(/\d+$/, '')}" Target="${name}.xml"/>`
			),
			...[...this.links].map(
				([href, id]) =>
					`<Relationship Id="${id}" Type="${REL}/hyperlink" Target="${escapeAttr(href)}" TargetMode="External"/>`
			),
			...[...this.images].map(
				([picture, id]) =>
					`<Relationship Id="${id}" Type="${REL}/image" Target="media/${picture.name}"/>`
			)
		];
		const kinds = new Map([...this.images.keys()].map((p) => [p.name.split('.').pop()!, p.mime]));
		const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
		const overrides = [
			['/word/document.xml', `${type}.document.main+xml`],
			['/word/styles.xml', `${type}.styles+xml`],
			['/word/numbering.xml', `${type}.numbering+xml`],
			['/word/settings.xml', `${type}.settings+xml`],
			['/word/fontTable.xml', `${type}.fontTable+xml`],
			...edges.map(([name]) => [`/word/${name}.xml`, `${type}.${name.replace(/\d+$/, '')}+xml`]),
			['/docProps/core.xml', 'application/vnd.openxmlformats-package.core-properties+xml'],
			['/docProps/app.xml', 'application/vnd.openxmlformats-officedocument.extended-properties+xml']
		];
		const text = (path: string, data: string): ZipPart => ({ path, data });
		return [
			text(
				'[Content_Types].xml',
				`${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${[...kinds].map(([ext, mime]) => `<Default Extension="${ext}" ContentType="${mime}"/>`).join('')}${overrides.map(([name, t]) => `<Override PartName="${name}" ContentType="${t}"/>`).join('')}</Types>`
			),
			text(
				'_rels/.rels',
				`${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="document" Type="${REL}/officeDocument" Target="word/document.xml"/><Relationship Id="core" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="app" Type="${REL}/extended-properties" Target="docProps/app.xml"/></Relationships>`
			),
			text('docProps/core.xml', files.core),
			text(
				'docProps/app.xml',
				`${HEAD}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Preston</Application></Properties>`
			),
			text(
				'word/document.xml',
				`${HEAD}<w:document ${NAMESPACES}><w:body>${this.out.join('')}${files.section}</w:body></w:document>`
			),
			text('word/styles.xml', files.styles),
			text('word/numbering.xml', this.numbering()),
			text(
				'word/settings.xml',
				`${HEAD}<w:settings ${NAMESPACES}><w:zoom w:percent="100"/><w:defaultTabStop w:val="720"/><w:characterSpacingControl w:val="doNotCompress"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat><w:themeFontLang w:val="${files.language.regional}"/></w:settings>`
			),
			text(
				'word/fontTable.xml',
				`${HEAD}<w:fonts ${NAMESPACES}><w:font w:name="Times New Roman"><w:family w:val="roman"/><w:pitch w:val="variable"/></w:font><w:font w:name="Courier New"><w:family w:val="modern"/><w:pitch w:val="fixed"/></w:font></w:fonts>`
			),
			text(
				'word/_rels/document.xml.rels',
				`${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relations.join('')}</Relationships>`
			),
			...edges.map(([name, xml]) => text(`word/${name}.xml`, xml)),
			...[...this.images.keys()].map((p) => ({
				path: `word/media/${p.name}`,
				data: p.bytes,
				stored: true
			}))
		];
	}
}

/** A header or footer holding one paragraph, whose words may hold the page's number. */
export function edge(
	kind: 'hdr' | 'ftr',
	style: string,
	runs: string,
	direction: Direction
): string {
	return `${HEAD}<w:${kind} ${NAMESPACES}><w:p><w:pPr><w:pStyle w:val="${style}"/>${direction === 'rtl' ? '<w:bidi/>' : ''}</w:pPr>${runs}</w:p></w:${kind}>`;
}

export const PAGE_NUMBER =
	'<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>';

export const plainRun = (text: string) =>
	`<w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;

/** The document's own details, as Word shows them under File, Info. */
export function coreProperties(order: ReadingOrder, date: Date): string {
	const at = date.toISOString().replace(/\.\d+Z$/, 'Z');
	const { title, subtitle, author, description, language } = order;
	return `${HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${escapeXml(title)}</dc:title>${subtitle ? `<dc:subject>${escapeXml(subtitle)}</dc:subject>` : ''}<dc:creator>${escapeXml(author)}</dc:creator>${description ? `<dc:description>${escapeXml(description)}</dc:description>` : ''}<cp:lastModifiedBy>${escapeXml(author)}</cp:lastModifiedBy><dcterms:created xsi:type="dcterms:W3CDTF">${at}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${at}</dcterms:modified><dc:language>${language.tag}</dc:language></cp:coreProperties>`;
}

export interface Style {
	id: string;
	name: string;
	/** Paragraph properties, in the schema's order. */
	paragraph?: string;
	run?: string;
	based?: string | null;
	next?: string;
	/** Not in the gallery people pick from. */
	hidden?: boolean;
}

/** The styles part: the defaults, then each style given, on top of Normal. */
export function stylesPart(
	styles: Style[],
	defaults: { font: string; size: number; language: Language; paragraph: string }
): string {
	const { font, size, language } = defaults;
	const eastAsia =
		{ ja: 'MS Mincho', ko: 'Batang', zh: language.script === 'Hant' ? 'PMingLiU' : 'SimSun' }[
			language.base
		] ?? font;
	const rtl = language.direction === 'rtl';
	const east = ['ja', 'ko', 'zh'].includes(language.base);
	const lang = `<w:lang w:val="${rtl || east ? 'en-US' : language.regional}" w:eastAsia="${east ? language.regional : 'en-US'}" w:bidi="${rtl ? language.regional : 'ar-SA'}"/>`;
	const body = styles
		.map(
			(s) =>
				`<w:style w:type="paragraph"${s.id === 'Normal' ? ' w:default="1"' : ''}${/^(Author|FirstParagraph|SceneBreak|Code|Figure|TableText|PageTop|Contact)$/.test(s.id) ? ' w:customStyle="1"' : ''} w:styleId="${s.id}"><w:name w:val="${s.name}"/>${s.id === 'Normal' || s.based === null ? '' : `<w:basedOn w:val="${s.based ?? 'Normal'}"/>`}${s.next ? `<w:next w:val="${s.next}"/>` : ''}${s.hidden ? '<w:uiPriority w:val="99"/>' : '<w:qFormat/>'}${s.paragraph ? `<w:pPr>${s.paragraph}</w:pPr>` : ''}${s.run ? `<w:rPr>${s.run}</w:rPr>` : ''}</w:style>`
		)
		.join('');
	const border = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
		.map((side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="auto"/>`)
		.join('');
	return `${HEAD}<w:styles ${NAMESPACES}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${font}" w:eastAsia="${eastAsia}" w:hAnsi="${font}" w:cs="${font}"/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/>${lang}</w:rPr></w:rPrDefault><w:pPrDefault><w:pPr>${defaults.paragraph}</w:pPr></w:pPrDefault></w:docDefaults>${body}<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/></w:style><w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:uiPriority w:val="99"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style><w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style><w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:basedOn w:val="TableNormal"/><w:uiPriority w:val="39"/><w:tblPr><w:tblBorders>${border}</w:tblBorders></w:tblPr></w:style><w:style w:type="numbering" w:default="1" w:styleId="NoList"><w:name w:val="No List"/><w:uiPriority w:val="99"/><w:semiHidden/></w:style></w:styles>`;
}

export const PAGE_SIZES = {
	letter: { width: 12240, height: 15840 },
	a4: { width: 11906, height: 16838 }
} as const;
export type PageSize = keyof typeof PAGE_SIZES;

/** The paper used where the book's language is spoken. */
export const paperFor = ({ region }: Language): PageSize =>
	['US', 'CA', 'MX', 'PH', 'CL', 'CO', 'VE'].includes(region) ? 'letter' : 'a4';

/** A section's page setup, one inch all round. */
export function pageSetup(o: {
	page: PageSize;
	language: Language;
	/** References to headers and footers. */
	edges?: string;
	/** Its first page has none of them. */
	plainFirst?: boolean;
	startAt?: number;
}): string {
	const { width, height } = PAGE_SIZES[o.page];
	return `<w:sectPr>${o.edges ?? ''}<w:type w:val="nextPage"/><w:pgSz w:w="${width}" w:h="${height}"/><w:pgMar w:top="${INCH}" w:right="${INCH}" w:bottom="${INCH}" w:left="${INCH}" w:header="720" w:footer="720" w:gutter="0"/>${o.startAt === undefined ? '' : `<w:pgNumType w:start="${o.startAt}"/>`}${o.plainFirst ? '<w:titlePg/>' : ''}${o.language.direction === 'rtl' ? '<w:bidi/>' : ''}</w:sectPr>`;
}
