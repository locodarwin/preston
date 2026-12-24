// A Word file as a note. A .docx is a zip of XML: this reads the text's parts by hand
// (xml.ts), a paragraph at a time, so it runs in a worker and nothing in the file is ever
// run, fetched or drawn. Tracked changes are taken as accepted.
import type { JSONContent } from '@tiptap/core';
import { HIGHLIGHT_HEX } from '../export/look';
import { isZip, openZip, resolvePath, type SourceFile } from './archive';
import {
	cleanText,
	ImportError,
	judgeFile,
	MAX_FILE,
	Pace,
	safeHref,
	type Files,
	type Notices
} from './common';
import {
	br,
	flowToBlocks,
	heading,
	itemContent,
	linkMark,
	orEmpty,
	paragraph,
	plain,
	rule,
	script,
	table,
	text,
	tidy,
	trimInline,
	type Cell,
	type Mark
} from './nodes';
import type { Notice } from './types';
import type { MarkdownBlock } from './markdownText';
import { child, descendants, elementsIn, kids, parseXml, textIn, type XmlElement } from './xml';

export interface WordRead {
	/** What the document calls itself on its first page, or ''. */
	title: string;
	blocks: MarkdownBlock[];
	/** Each footnote's blocks, by its number. */
	notes: Map<number, JSONContent[]>;
}

/** What a paragraph, a table or a break became. */
interface Block {
	type: 'text' | 'heading' | 'title' | 'break';
	node: JSONContent;
	notes: Note[];
}
interface Note {
	n: number;
	blocks: JSONContent[];
}
const block = (type: Block['type'], node: JSONContent, notes: Note[] = []): Block => ({
	type,
	node,
	notes
});

const SAVE_AS_WORD =
	'is not a .docx file, whatever its name. Open it in Word or LibreOffice, save it as .docx, and import that.';

/** The most one part of the file may hold once inflated. */
const MAX_PART = 200 << 20;
const MAX_IMAGES = 1 << 30;
/** The width of a page's text in Word's units, near enough: six and a half inches. */
const TEXT_WIDTH = 5_943_600;
/** Tables in tables go no deeper than this. */
const MAX_NEST = 4;

interface Relation {
	type: string;
	target: string;
	external: boolean;
}

interface Look {
	bold?: boolean;
	italic?: boolean;
	underline?: boolean;
	strike?: boolean;
	hidden?: boolean;
	raised?: boolean | null;
	highlight?: string | null;
}

interface Style {
	name: string;
	basedOn: string | null;
	look: Look;
	outline: number | null;
	numbering: { id: string; level: number } | null;
	align: string | null;
}

interface Resolved extends Style {
	heading: number | null;
	kind: 'title' | 'toc' | 'quote' | null;
}

interface ListLevel {
	ordered: boolean;
	none: boolean;
	start: number;
}

const on = (e: XmlElement | undefined): boolean | undefined =>
	e ? !/^(?:0|false|off|none)$/i.test(e.attrs.val ?? '1') : undefined;

/** What a run's or a style's properties say of how its words look. */
function lookOf(rPr: XmlElement | undefined): Look {
	const out: Look = {};
	for (const p of kids(rPr)) {
		if (p.name === 'b') out.bold = on(p);
		else if (p.name === 'i') out.italic = on(p);
		else if (p.name === 'u') out.underline = on(p);
		else if (p.name === 'strike' || p.name === 'dstrike') out.strike = on(p) || out.strike;
		else if (p.name === 'vanish') out.hidden = on(p);
		else if (p.name === 'vertAlign')
			out.raised =
				p.attrs.val === 'superscript' ? true : p.attrs.val === 'subscript' ? false : null;
		else if (p.name === 'highlight') out.highlight = HIGHLIGHT[p.attrs.val ?? ''] ?? null;
		// As an export of our own has them.
		else if (p.name === 'shd') out.highlight ??= SHADES.get(p.attrs.fill ?? '');
	}
	return out;
}

/** Word's highlighter colors as the editor's. */
const HIGHLIGHT: Record<string, string> = {
	yellow: 'yellow',
	darkYellow: 'orange',
	green: 'green',
	darkGreen: 'green',
	cyan: 'blue',
	blue: 'blue',
	darkBlue: 'blue',
	darkCyan: 'blue',
	magenta: 'pink',
	darkMagenta: 'purple',
	red: 'red',
	darkRed: 'red',
	lightGray: 'gray',
	darkGray: 'gray'
};

const SHADES = new Map<string, string>(
	Object.entries(HIGHLIGHT_HEX).map(([name, hex]) => [hex, name])
);

const levelOf = (s: string | undefined) => Math.min(8, Math.max(0, Number(s) || 0));

/** Every style there is, each with what the ones it is based on say. */
class Styles {
	private readonly all = new Map<string, Style>();
	private readonly done = new Map<string, Resolved>();
	private normal: string | null = null;
	readonly base: Look = {};

	constructor(root: XmlElement | null) {
		if (!root) return;
		this.base = lookOf(child(root, 'docDefaults', 'rPrDefault', 'rPr'));
		for (const s of kids(root, 'style')) {
			const id = s.attrs.styleId;
			if (!id) continue;
			const pPr = child(s, 'pPr');
			const numPr = child(pPr, 'numPr');
			const outline = child(pPr, 'outlineLvl')?.attrs.val;
			this.all.set(id, {
				name: (child(s, 'name')?.attrs.val ?? id).toLowerCase(),
				basedOn: child(s, 'basedOn')?.attrs.val ?? null,
				look: lookOf(child(s, 'rPr')),
				outline: outline === undefined ? null : Number(outline),
				numbering: numPr
					? {
							id: child(numPr, 'numId')?.attrs.val ?? '',
							level: levelOf(child(numPr, 'ilvl')?.attrs.val)
						}
					: null,
				align: child(pPr, 'jc')?.attrs.val ?? null
			});
			if (
				s.attrs.type === 'paragraph' &&
				on(child(s, 'default')) !== false &&
				s.attrs.default === '1'
			)
				this.normal = id;
		}
	}

	get(id: string | undefined): Resolved {
		const key = id ?? this.normal ?? '';
		const had = this.done.get(key);
		if (had) return had;
		const chain: Style[] = [];
		for (let at: string | null = key; at !== null && chain.length < 20;) {
			const s: Style | undefined = this.all.get(at);
			if (!s || chain.includes(s)) break;
			chain.push(s);
			at = s.basedOn;
		}
		const first = <T>(pick: (s: Style) => T | null | undefined): T | null => {
			for (const s of chain) {
				const v = pick(s);
				if (v !== null && v !== undefined) return v;
			}
			return null;
		};
		const look: Look = {};
		for (const s of [...chain].reverse()) Object.assign(look, s.look);
		const names = chain.map((s) => s.name);
		const level = names.map((n) => /^heading (\d)$/.exec(n)?.[1]).find(Boolean);
		const outline = first((s) => s.outline);
		const is = (test: RegExp) => names.some((n) => test.test(n));
		const out: Resolved = {
			name: names[0] ?? '',
			basedOn: null,
			look,
			outline,
			numbering: first((s) => s.numbering),
			align: first((s) => s.align),
			heading: level ? Number(level) : outline !== null && outline < 9 ? outline + 1 : null,
			kind: is(/^title$/)
				? 'title'
				: is(
							/^(?:toc|contents|index|table of (?:contents|figures|authorities))(?: ?\d+| ?heading)?$/
					  )
					? 'toc'
					: is(/^(?:(?:intense |block )?quot(?:e|ation)s?|block text|epigraph|extract)$/)
						? 'quote'
						: null
		};
		this.done.set(key, out);
		return out;
	}
}

/** Which lists there are, and whether each level counts or has bullets. */
class Lists {
	private readonly lists = new Map<string, Map<number, ListLevel>>();
	private readonly counts = new Map<string, number[]>();

	constructor(root: XmlElement | null) {
		if (!root) return;
		const read = (lvl: XmlElement): [number, ListLevel] => {
			const format = child(lvl, 'numFmt')?.attrs.val ?? 'decimal';
			return [
				levelOf(lvl.attrs.ilvl),
				{
					ordered: format !== 'bullet' && format !== 'none',
					none: format === 'none' && !child(lvl, 'lvlText')?.attrs.val,
					start: Number(child(lvl, 'start')?.attrs.val ?? 1) || 0
				}
			];
		};
		const abstract = new Map(
			kids(root, 'abstractNum').map((a) => [
				a.attrs.abstractNumId,
				new Map(kids(a, 'lvl').map(read))
			])
		);
		for (const num of kids(root, 'num')) {
			const levels = new Map(abstract.get(child(num, 'abstractNumId')?.attrs.val ?? '') ?? []);
			for (const o of kids(num, 'lvlOverride')) {
				const lvl = child(o, 'lvl');
				const at = levelOf(o.attrs.ilvl);
				if (lvl) levels.set(...read(lvl));
				const start = child(o, 'startOverride')?.attrs.val;
				const had = levels.get(at);
				if (start !== undefined && had) levels.set(at, { ...had, start: Number(start) || 0 });
			}
			this.lists.set(num.attrs.numId ?? '', levels);
		}
	}

	level(id: string, level: number): ListLevel | null {
		const found = this.lists.get(id)?.get(level);
		return found && !found.none ? found : null;
	}

	/** The number the next item of this list has at this level. */
	next(id: string, level: number): number {
		const counts = this.counts.get(id) ?? [];
		counts.length = level + 1;
		counts[level] = (counts[level] ?? (this.level(id, level)?.start ?? 1) - 1) + 1;
		this.counts.set(id, counts);
		return counts[level];
	}
}

/** A paragraph in a list, before the lists are put together. */
interface Item {
	id: string;
	level: number;
	ordered: boolean;
	number: number;
	blocks: JSONContent[];
	notes: Note[];
}

/** One thing in the text, in order: a finished block, or one still to be joined with its neighbors. */
type Piece = Block | { item: Item } | { quote: JSONContent[]; notes: Note[] };

type Flow = (JSONContent | { page: true })[];

interface Field {
	instruction: string;
	/** Past its instruction, in what it shows. */
	shown: boolean;
	href: string | null;
}

/** One part of the file with its own list of what it refers to. */
interface Part {
	path: string;
	relations: Map<string, Relation>;
}

type Picture = { bytes: Uint8Array; mime: string; path: string } | { problem: string };

const UNREADABLE = 'could not be read as a Word document. It may be damaged, or not all there.';

/** A Word file read whole. Its pictures go among an import's files. */
const withoutWord = (path: string) =>
	path
		.split('/')
		.pop()!
		.replace(/\.docx$/i, '');

export async function readDocx(
	bytes: Uint8Array,
	where: string,
	to: { files: Files; notices: Notices; pace: Pace }
): Promise<WordRead> {
	if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0)
		throw new ImportError(
			'is an older Word file, or one with a password. Open it in Word, save it as .docx without a password, and import that.'
		);
	if (!isZip(bytes)) throw new ImportError(SAVE_AS_WORD);
	const files = new Map(openZip(bytes, UNREADABLE).map((f) => [f.path, f]));
	return new Reader(files, where, to).read();
}

class Reader {
	private readonly notices: { add: (kind: Notice['kind'], message: string, n?: number) => void };
	private readonly files: Files;
	private readonly pace: Pace;
	private styles = new Styles(null);
	private lists = new Lists(null);
	private readonly pictures = new Map<string, Picture>();
	private readonly noteElements = new Map<string, { element: XmlElement; part: Part }>();
	/** The footnotes of the block being read. */
	private notes: Note[] = [];
	private noteCount = 0;
	private inNote = false;
	private fields: Field[] = [];
	/** The words of a paragraph whose end was deleted, which go on in the next. */
	private carried: Flow = [];
	private nest = 0;
	private readonly counts = { changes: 0, aligned: 0, boxes: 0, script: 0, math: 0, symbols: 0 };

	constructor(
		private readonly zip: Map<string, SourceFile>,
		private readonly where: string,
		{ files, notices, pace }: { files: Files; notices: Notices; pace: Pace }
	) {
		this.files = files;
		this.pace = pace;
		this.notices = { add: (kind, message, n) => notices.add(kind, where, message, n) };
	}

	private async part(path: string | null): Promise<string | null> {
		const file = path === null ? undefined : this.zip.get(path);
		if (!file) return null;
		const b = await file.read(MAX_PART);
		// XML in UTF-16 is allowed, though nobody writes it.
		const encoding = b[0] === 0xff && b[1] === 0xfe ? 'utf-16le' : 'utf-8';
		return new TextDecoder(encoding).decode(b);
	}

	private async relations(path: string): Promise<Map<string, Relation>> {
		const at = path.lastIndexOf('/') + 1;
		const xml = await this.part(`${path.slice(0, at)}_rels/${path.slice(at)}.rels`);
		const out = new Map<string, Relation>();
		if (!xml) return out;
		for (const r of kids(parseXml(xml), 'Relationship')) {
			const external = r.attrs.TargetMode === 'External';
			const target = r.attrs.Target ?? '';
			out.set(r.attrs.Id ?? '', {
				type: (r.attrs.Type ?? '').split('/').pop() ?? '',
				target: external ? target : (resolvePath(path, target) ?? ''),
				external
			});
		}
		return out;
	}

	async read(): Promise<WordRead> {
		const top = [...(await this.relations('')).values()];
		const path = top.find((r) => r.type === 'officeDocument')?.target ?? 'word/document.xml';
		const xml = await this.part(path);
		if (xml === null) {
			// An OpenDocument file is a zip too, and says what it is in a file of its own.
			const kind = await this.part('mimetype');
			throw new ImportError(kind?.includes('opendocument') ? SAVE_AS_WORD : UNREADABLE);
		}
		const part: Part = { path, relations: await this.relations(path) };
		const of = (type: string) =>
			[...part.relations.values()].find((r) => r.type === type && !r.external)?.target ?? null;
		const tree = async (type: string) => {
			const found = await this.part(of(type));
			await this.pace.step(0.02);
			return found === null ? null : parseXml(found);
		};
		this.styles = new Styles(await tree('styles'));
		this.lists = new Lists(await tree('numbering'));

		const parts = [part];
		for (const [type, name] of [
			['footnotes', 'footnote'],
			['endnotes', 'endnote']
		]) {
			const root = await tree(type);
			if (!root) continue;
			const own: Part = { path: of(type)!, relations: await this.relations(of(type)!) };
			parts.push(own);
			for (const element of kids(root, name))
				if (!element.attrs.type || element.attrs.type === 'normal')
					this.noteElements.set(`${name} ${element.attrs.id}`, { element, part: own });
		}
		await this.readPictures(parts);

		const comments = await tree('comments');
		if (comments)
			this.notices.add('left-out', 'Comments were left out.', kids(comments, 'comment').length);
		let running = 0;
		for (const r of part.relations.values())
			if (r.type === 'header' || r.type === 'footer') {
				const found = await this.part(r.target);
				if (found && textIn(parseXml(found)).trim()) running++;
			}
		this.notices.add('left-out', 'Headers and footers were left out.', running);

		const pieces: Piece[] = [];
		const reading = this.pace.part(0.1, 0.95);
		for (const { element, at } of elementsIn(xml, 'body')) {
			await reading.step(at / xml.length);
			this.element(element, part, pieces);
		}
		// Words left waiting for a next paragraph that never came.
		if (this.carried.length) this.flow(this.carried, null, pieces);
		const blocks = joined(pieces);
		this.say();
		// One title is the note's. Where there are more, the file is of several things: each
		// is a heading, and the note is called what the file is.
		const isOne = blocks.filter((b) => b.type === 'title').length === 1;
		let title = isOne || !blocks.some((b) => b.type === 'title') ? '' : withoutWord(this.where);
		const notes = new Map<number, JSONContent[]>();
		const out: MarkdownBlock[] = [];
		for (const b of blocks) {
			for (const n of b.notes) notes.set(n.n, n.blocks);
			if (b.type === 'title' && isOne && !out.length) {
				title = plain(b.node).replace(/\s+/g, ' ').trim();
				continue;
			}
			const node = b.type === 'title' ? heading(1, b.node.content ?? []) : b.node;
			out.push({ node, notes: b.notes.map((n) => n.n) });
		}
		return { title, blocks: out, notes };
	}

	private say() {
		const { changes, aligned, boxes, script: raised, math, symbols } = this.counts;
		const say = (message: string, n: number) => this.notices.add('changed', message, n);
		say('Tracked changes were taken as accepted.', changes);
		say('Centered and right-aligned paragraphs are now aligned like the rest.', aligned);
		say('Text boxes were moved into the text.', boxes);
		say('Raised and lowered text became small text, or the characters made for it.', raised);
		say('Equations became plain text.', math);
		say('Symbols from a symbol font became a plain mark.', symbols);
	}

	/** Reads the pictures the text refers to, since the rest reads nothing. */
	private async readPictures(parts: Part[]) {
		let total = 0;
		for (const { relations } of parts)
			for (const r of relations.values()) {
				if (r.type !== 'image' || r.external || this.pictures.has(r.target)) continue;
				const file = this.zip.get(r.target);
				if (!file) continue;
				await this.pace.step(0.05);
				const bytes = await file.read(MAX_FILE + 1).catch((err: unknown) => {
					if (err instanceof ImportError) return null;
					throw err;
				});
				if (!bytes) {
					this.pictures.set(r.target, { problem: 'is too large, so it was left out' });
					continue;
				}
				total += bytes.length;
				if (total > MAX_IMAGES) throw new ImportError('That file is larger than an import takes.');
				const judged = judgeFile(bytes, r.target);
				this.pictures.set(
					r.target,
					judged.problem !== undefined
						? { problem: judged.problem }
						: judged.image
							? { bytes: judged.bytes, mime: judged.mime, path: r.target }
							: { problem: 'is of a kind that cannot be shown here, so it was left out' }
				);
			}
	}

	// Blocks.

	private element(e: XmlElement, part: Part, out: Piece[]) {
		switch (e.name) {
			case 'p':
				this.paragraph(e, part, out);
				break;
			case 'tbl':
				this.table(e, part, out);
				break;
			case 'sdt':
				for (const c of kids(child(e, 'sdtContent'))) this.element(c, part, out);
				break;
			case 'ins':
			case 'moveTo':
				this.counts.changes++;
				for (const c of kids(e)) this.element(c, part, out);
				break;
			case 'del':
			case 'moveFrom':
				this.counts.changes++;
				break;
			case 'customXml':
			case 'smartTag':
			case 'AlternateContent':
				for (const c of kids(e.name === 'AlternateContent' ? chosen(e) : e))
					this.element(c, part, out);
				break;
			case 'altChunk':
				this.notices.add('left-out', 'A document inside the document was left out.');
				break;
			case 'oMathPara':
				this.counts.math++;
				out.push(block('text', paragraph([text(cleanText(textIn(e)) || ' ')])));
		}
	}

	private paragraph(p: XmlElement, part: Part, out: Piece[]) {
		const pPr = child(p, 'pPr');
		const style = this.styles.get(child(pPr, 'pStyle')?.attrs.val);
		if (style.kind === 'toc') {
			this.notices.add('left-out', 'The table of contents was left out.');
			return;
		}
		const base: Look = { ...this.styles.base, ...style.look };
		const outline = child(pPr, 'outlineLvl')?.attrs.val;
		const level =
			outline !== undefined ? (Number(outline) < 9 ? Number(outline) + 1 : null) : style.heading;
		// A heading, a title or a quotation looks as it does because of what it is.
		if (level !== null || style.kind) {
			base.bold = base.underline = false;
			base.italic = false;
		}
		const flow: Flow = [...this.carried];
		this.carried = [];
		const outer = this.notes;
		this.notes = [];
		const boxes: Piece[] = [];
		this.runs(p, part, base, flow, boxes);
		const deleted = child(pPr, 'rPr', 'del') ?? child(pPr, 'rPr', 'moveFrom');
		const cap = /^(?:drop|margin)$/.test(child(pPr, 'framePr')?.attrs.dropCap ?? '');
		if (deleted || cap) {
			// Its end was deleted, or it is only a large first letter: it goes on in the next paragraph.
			if (deleted) this.counts.changes++;
			this.carried = flow;
			this.notes = [...outer, ...this.notes];
			out.push(...boxes);
			return;
		}
		const numPr = child(pPr, 'numPr');
		const numbering = numPr
			? {
					id: child(numPr, 'numId')?.attrs.val ?? '',
					level: levelOf(child(numPr, 'ilvl')?.attrs.val)
				}
			: style.numbering;
		const align = child(pPr, 'jc')?.attrs.val ?? style.align ?? '';
		const ind = child(pPr, 'ind')?.attrs;
		const inset = Number(ind?.left ?? ind?.start) >= 500 && Number(ind?.right ?? ind?.end) >= 500;
		this.flow(
			flow,
			{
				style,
				level,
				list: numbering && numbering.id !== '0' ? numbering : null,
				aligned: /^(?:center|right|end)$/.test(align),
				quote: style.kind === 'quote' || inset,
				ruled: !!child(pPr, 'pBdr', 'bottom') || !!child(pPr, 'pBdr', 'top')
			},
			out
		);
		this.notes = outer;
		out.push(...boxes);
	}

	/** Turns a paragraph's words into what they are: a heading, an item, a quotation, a line or text. */
	private flow(
		flow: Flow,
		as: {
			style: Resolved;
			level: number | null;
			list: { id: string; level: number } | null;
			aligned: boolean;
			quote: boolean;
			ruled: boolean;
		} | null,
		out: Piece[]
	) {
		// A new page in the middle of a paragraph parts it in two.
		const parts: JSONContent[][] = [[]];
		for (const n of flow) {
			if ('page' in n) parts.push([]);
			else parts.at(-1)!.push(n);
		}
		const notes = this.notes;
		this.notes = [];
		let first = true;
		for (const nodes of parts) {
			const content = trimInline(nodes);
			if (!content.length) {
				if (as?.ruled && parts.length === 1) out.push(block('break', rule()));
				continue;
			}
			const own = first ? notes : [];
			first = false;
			const node = paragraph(content);
			const words = plain(node);
			const bold = content.every((n) => n.type !== 'text' || !n.text!.trim() || has(n, 'bold'));
			if (as && as.level !== null) {
				const { list, level } = as;
				if (list && this.lists.level(list.id, list.level)) this.lists.next(list.id, list.level);
				if (words.trim())
					out.push(
						block('heading', heading(level, bold ? without(content, 'bold') : content), own)
					);
				else out.push(block('text', node, own));
				continue;
			}
			if (as?.style.kind === 'title' && words.trim()) {
				out.push(block('title', node, own));
				continue;
			}
			const list = as?.list ? this.lists.level(as.list.id, as.list.level) : null;
			if (as?.list && list) {
				const number = this.lists.next(as.list.id, as.list.level);
				const { id, level } = as.list;
				out.push({
					item: {
						id,
						level,
						ordered: list.ordered,
						number,
						blocks: flowToBlocks(content),
						notes: own
					}
				});
				continue;
			}
			if (as?.quote && words.trim() && !/^\W{1,9}$/u.test(words.trim())) {
				out.push({ quote: [node], notes: own });
				continue;
			}
			if (as?.aligned) this.counts.aligned++;
			out.push(block('text', node, own));
		}
	}

	private table(tbl: XmlElement, part: Part, out: Piece[]) {
		const outer = this.notes;
		this.notes = [];
		const notes: Note[] = [];
		this.nest++;
		const rows: Cell[][] = [];
		const rowsIn = (e: XmlElement) => {
			for (const tr of kids(e)) {
				if (tr.name === 'tr') rows.push(this.row(tr, part, notes));
				else if (tr.name === 'sdt') rowsIn(child(tr, 'sdtContent') ?? tr);
				else if (tr.name === 'ins' || tr.name === 'customXml') rowsIn(tr);
			}
		};
		rowsIn(tbl);
		this.nest--;
		this.notes = outer;
		const kept = rows.filter((r) => r.length);
		const node = this.nest < MAX_NEST ? table(kept) : null;
		if (node) out.push(block('text', node, notes));
		else {
			const blocks = kept.flatMap((r) => r.flatMap((c) => c.blocks));
			blocks.forEach((b, i) => out.push(block('text', b, i ? [] : notes)));
		}
	}

	private row(tr: XmlElement, part: Part, notes: Note[]): Cell[] {
		const trPr = child(tr, 'trPr');
		if (child(trPr, 'del')) {
			this.counts.changes++;
			return [];
		}
		const header = on(child(trPr, 'tblHeader')) ?? false;
		const cells: Cell[] = [];
		const before = Number(child(trPr, 'gridBefore')?.attrs.val) || 0;
		for (let i = 0; i < Math.min(before, 50); i++) cells.push({ header: false, blocks: [] });
		const cellsIn = (e: XmlElement) => {
			for (const tc of kids(e)) {
				if (tc.name === 'sdt') cellsIn(child(tc, 'sdtContent') ?? tc);
				if (tc.name === 'customXml') cellsIn(tc);
				if (tc.name !== 'tc') continue;
				const tcPr = child(tc, 'tcPr');
				const merge = child(tcPr, 'vMerge');
				const inside = this.inside(kids(tc), part);
				notes.push(...inside.notes);
				const joinedOn = !!merge && merge.attrs.val !== 'restart';
				cells.push({
					header,
					colspan: Math.max(1, Number(child(tcPr, 'gridSpan')?.attrs.val) || 1),
					joined: joinedOn,
					blocks: inside.blocks
				});
			}
		};
		cellsIn(tr);
		return cells;
	}

	/** What a cell or a note holds, as blocks alone. */
	private inside(elements: XmlElement[], part: Part): { blocks: JSONContent[]; notes: Note[] } {
		const pieces: Piece[] = [];
		const carried = this.carried;
		this.carried = [];
		for (const e of elements) this.element(e, part, pieces);
		if (this.carried.length) this.flow(this.carried, null, pieces);
		this.carried = carried;
		const all = joined(pieces);
		return {
			blocks: all.map((b) => b.node),
			notes: all.flatMap((b) => b.notes)
		};
	}

	// Words.

	private runs(e: XmlElement, part: Part, base: Look, out: Flow, boxes: Piece[], href?: string) {
		for (const c of e.children) {
			if (typeof c === 'string') continue;
			switch (c.name) {
				case 'r':
					this.run(c, part, base, out, boxes, href);
					break;
				case 'hyperlink': {
					const to = part.relations.get(c.attrs.id ?? '');
					const link = to?.external
						? safeHref(to.target + (c.attrs.anchor ? `#${c.attrs.anchor}` : ''))
						: null;
					if (to?.external && !link) this.unsafe(to.target);
					this.runs(c, part, base, out, boxes, link ?? href);
					break;
				}
				case 'ins':
				case 'moveTo':
					this.counts.changes++;
					this.runs(c, part, base, out, boxes, href);
					break;
				case 'del':
				case 'moveFrom':
					this.counts.changes++;
					break;
				case 'fldSimple': {
					const link = fieldLink(c.attrs.instr ?? '');
					this.runs(c, part, base, out, boxes, link ?? href);
					break;
				}
				case 'sdt':
					this.runs(child(c, 'sdtContent') ?? c, part, base, out, boxes, href);
					break;
				case 'smartTag':
				case 'customXml':
				case 'dir':
				case 'bdo':
					this.runs(c, part, base, out, boxes, href);
					break;
				case 'AlternateContent':
					this.runs(chosen(c), part, base, out, boxes, href);
					break;
				case 'oMath':
				case 'oMathPara': {
					this.counts.math++;
					const words = cleanText(textIn(c));
					if (words) out.push(text(words));
				}
			}
		}
	}

	private unsafe(target: string) {
		if (/^(?:javascript|data|vbscript):/i.test(target.trim()))
			this.notices.add('changed', 'Links that are not safe are now text.');
		else this.notices.add('changed', 'Links to files on a computer are now text.');
	}

	private run(r: XmlElement, part: Part, base: Look, out: Flow, boxes: Piece[], href?: string) {
		const rPr = child(r, 'rPr');
		const own = lookOf(rPr);
		const named = child(rPr, 'rStyle')?.attrs.val;
		const style = named ? this.styles.get(named).look : {};
		// Italic in an italic paragraph is upright: a style turns the other around.
		const flip = (a?: boolean, b?: boolean, c?: boolean) => c ?? (a ? !b : !!b);
		const look: Look = {
			bold: flip(base.bold, style.bold, own.bold),
			italic: flip(base.italic, style.italic, own.italic),
			strike: flip(base.strike, style.strike, own.strike),
			underline: own.underline ?? style.underline ?? base.underline,
			hidden: own.hidden ?? style.hidden ?? base.hidden,
			raised: own.raised !== undefined ? own.raised : (style.raised ?? base.raised),
			highlight: own.highlight !== undefined ? own.highlight : style.highlight
		};
		const link = this.fields.findLast((f) => f.href !== null)?.href ?? href;
		const marks: Mark[] = [];
		if (look.bold) marks.push({ type: 'bold' });
		if (look.italic) marks.push({ type: 'italic' });
		// A link's own underline is only how a link looks.
		if (look.underline && !link) marks.push({ type: 'underline' });
		if (look.strike) marks.push({ type: 'strike' });
		if (look.highlight) marks.push({ type: 'highlight', attrs: { color: look.highlight } });
		if (link) marks.push(linkMark(link));
		const say = (s: string) => {
			const words = cleanText(s);
			if (!words) return;
			// Hidden words, and those of a field's instruction, are not in the text.
			if (this.fields.some((f) => !f.shown)) return;
			if (look.hidden) {
				if (words.trim()) this.notices.add('left-out', 'Hidden text was left out.');
				return;
			}
			if (look.raised !== undefined && look.raised !== null && words.trim()) {
				this.counts.script++;
				out.push(...script([text(words, marks)], look.raised));
			} else out.push(text(words, marks));
		};
		for (const c of r.children) {
			if (typeof c === 'string') continue;
			switch (c.name) {
				case 't':
					say(textIn(c).replace(/[\n\t]+/g, ' '));
					break;
				case 'tab':
				case 'ptab':
					// At a paragraph's start it is only the indent.
					if (out.some((n) => !('page' in n))) say(' ');
					break;
				case 'br':
					if (c.attrs.type === 'page') out.push({ page: true });
					else if (c.attrs.type !== 'column') out.push(br());
					break;
				case 'cr':
					out.push(br());
					break;
				case 'noBreakHyphen':
					say('\u2011');
					break;
				case 'softHyphen':
					break;
				case 'sym': {
					const code = parseInt(c.attrs.char ?? '', 16);
					// A symbol font's characters are its own, and mean nothing in another.
					if (code >= 0xe000 && code <= 0xf8ff) {
						this.counts.symbols++;
						say('\u25c6');
					} else if (code >= 32 && code <= 0xffff) say(String.fromCharCode(code));
					break;
				}
				case 'fldChar':
					this.field(c.attrs.fldCharType);
					break;
				case 'instrText': {
					const field = this.fields.at(-1);
					if (field && !field.shown && field.instruction.length < 5000)
						field.instruction += textIn(c);
					break;
				}
				case 'footnoteReference':
				case 'endnoteReference':
					if (!look.hidden) this.note(c, out);
					break;
				case 'drawing':
				case 'pict':
				case 'object':
					this.drawing(c, part, out, boxes, link);
					break;
				case 'AlternateContent':
					for (const d of kids(chosen(c))) this.drawing(d, part, out, boxes, link);
					break;
				case 'ruby': {
					// The word, then how it is read.
					for (const x of kids(child(c, 'rubyBase'), 'r'))
						this.run(x, part, base, out, boxes, href);
					const read = child(c, 'rt');
					if (read && textIn(read).trim()) say(` (${textIn(read).trim()})`);
				}
			}
		}
	}

	private field(type: string | undefined) {
		if (type === 'begin') {
			if (this.fields.length < 50) this.fields.push({ instruction: '', shown: false, href: null });
		} else if (type === 'separate') {
			const field = this.fields.at(-1);
			if (!field) return;
			field.shown = true;
			field.href = fieldLink(field.instruction);
		} else if (type === 'end') this.fields.pop();
	}

	private note(reference: XmlElement, out: Flow) {
		const kind = reference.name.replace('Reference', '');
		const found = this.noteElements.get(`${kind} ${reference.attrs.id}`);
		if (!found || this.inNote) return;
		const n = ++this.noteCount;
		const notes = this.notes;
		const fields = this.fields;
		this.inNote = true;
		this.fields = [];
		const { blocks } = this.inside(kids(found.element), found.part);
		this.fields = fields;
		this.inNote = false;
		this.notes = [...notes, { n, blocks: orEmpty(blocks) }];
		out.push(text(`[${n}]`));
	}

	/** The pictures in a drawing, and the words of its text boxes. */
	private drawing(e: XmlElement, part: Part, out: Flow, boxes: Piece[], href?: string) {
		const about = [...descendants(e, 'docPr')][0]?.attrs;
		const words = cleanText(about?.descr || about?.title || '')
			.replace(/\s+/g, ' ')
			.trim();
		const extent = [...descendants(e, 'extent')][0]?.attrs.cx;
		const share = Math.round((Number(extent) / TEXT_WIDTH) * 100);
		const walk = (x: XmlElement) => {
			for (const c of kids(x)) {
				if (c.name === 'txbxContent') {
					this.counts.boxes++;
					if (this.nest < MAX_NEST) {
						this.nest++;
						const { blocks, notes } = this.inside(kids(c), part);
						blocks.forEach((node, i) => boxes.push(block('text', node, i ? [] : notes)));
						this.nest--;
					} else boxes.push(block('text', paragraph([text(cleanText(textIn(c)) || ' ')])));
				} else if (c.name === 'AlternateContent') walk(chosen(c));
				else if (c.name === 'blip' || c.name === 'imagedata') {
					const image = this.picture(
						c.attrs.embed ?? c.attrs.id ?? c.attrs.link,
						part,
						words,
						share,
						href
					);
					if (image) out.push(image);
				} else walk(c);
			}
		};
		walk(e);
	}

	private picture(
		id: string | undefined,
		part: Part,
		words: string,
		share: number,
		href?: string
	): JSONContent | null {
		const to = part.relations.get(id ?? '');
		if (!to) return null;
		if (to.external) {
			const link = safeHref(to.target);
			this.notices.add('changed', 'Pictures kept on other sites are now links to them.');
			return link ? text(words || link, [linkMark(link)]) : words ? text(words) : null;
		}
		const found = this.pictures.get(to.target);
		const name = to.target.split('/').pop() ?? '';
		if (!found || 'problem' in found) {
			if (found) this.notices.add('left-out', `The picture ${cleanText(name)} ${found.problem}.`);
			else this.notices.add('missing', `The picture ${cleanText(name)} was not in the file.`);
			return words ? text(`(${words})`) : null;
		}
		const file = this.files.add(`${this.where}\n${found.path}`, name, found.bytes, found.mime);
		return {
			type: 'image',
			attrs: {
				src: `import:${file.name}`,
				alt: words || null,
				title: null,
				size: share > 0 && share < 97 ? Math.max(10, share) : null,
				side: null,
				caption: null
			},
			...(href ? { marks: [linkMark(href)] } : {})
		};
	}
}

const has = (n: JSONContent, mark: string) => !!n.marks?.some((m) => m.type === mark);
const without = (nodes: JSONContent[], mark: string): JSONContent[] =>
	tidy(nodes.map((n) => (n.marks ? { ...n, marks: n.marks.filter((m) => m.type !== mark) } : n)));

/** Of the ways a newer Word gives something, the first that says anything, once. */
function chosen(e: XmlElement): XmlElement {
	const known = (x: XmlElement | undefined) =>
		!!x && [...descendants(x, 'blip', 'imagedata', 'txbxContent', 't')].length > 0;
	const choice = kids(e, 'Choice').find(known);
	return choice ?? child(e, 'Fallback') ?? { name: '', attrs: {}, children: [] };
}

/** Where a HYPERLINK field leads. */
function fieldLink(instruction: string): string | null {
	const m = /^\s*HYPERLINK\s+(?:"([^"]*)"|(\S+))/i.exec(instruction);
	return m ? safeHref(m[1] ?? m[2]) : null;
}

/** The text's pieces with list items next to each other as lists, and quotations as one. */
function joined(pieces: Piece[]): Block[] {
	const out: Block[] = [];
	for (let i = 0; i < pieces.length;) {
		const p = pieces[i];
		if ('quote' in p) {
			const content: JSONContent[] = [];
			const notes: Note[] = [];
			for (; i < pieces.length; i++) {
				const q = pieces[i];
				if (!('quote' in q)) break;
				content.push(...q.quote);
				notes.push(...q.notes);
			}
			out.push(block('text', { type: 'blockquote', content }, notes));
		} else if ('item' in p) {
			const items: Item[] = [];
			for (; i < pieces.length; i++) {
				const q = pieces[i];
				if (!('item' in q)) break;
				items.push(q.item);
			}
			const notes = items.flatMap((x) => x.notes);
			listsOf(items).forEach((node, k) => out.push(block('text', node, k ? [] : notes)));
		} else {
			out.push(p);
			i++;
		}
	}
	return out;
}

/** Items as lists in lists, by their levels. */
function listsOf(items: Item[]): JSONContent[] {
	let i = 0;
	const read = (level: number): JSONContent[] => {
		const out: JSONContent[] = [];
		while (i < items.length && items[i].level >= level) {
			const { level: here, ordered, id, number } = items[i];
			const content: JSONContent[] = [];
			while (
				i < items.length &&
				items[i].level === here &&
				items[i].ordered === ordered &&
				items[i].id === id
			) {
				const blocks = [...itemContent(items[i++].blocks)];
				if (i < items.length && items[i].level > here) blocks.push(...read(here + 1));
				content.push({ type: 'listItem', content: blocks });
			}
			out.push(
				ordered
					? { type: 'orderedList', attrs: { start: number, type: null }, content }
					: { type: 'bulletList', content }
			);
		}
		return out;
	};
	return read(0);
}
