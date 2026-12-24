// Notes as a Word document: real heading styles, lists, tables, pictures and links, so that it
// can be worked on in Word. What is written is only words and shapes of our own making.
import type { JSONContent } from '@tiptap/core';
import JSZip from 'jszip';
import { FONT_NAMES, NOTE_SCALE, SIZE_SCALE, type NoteFont } from '../docs/formatting';
import type { Job, Picture } from './job';
import { HIGHLIGHT_HEX, inInk } from './look';
import { CALLOUT_NAMES, type CalloutKind } from './names';
import type { Exported, ExportedNote } from './source';

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** Lengths are in twentieths of a point. The page is A4 or letter, with an inch around the words. */
const INCH = 1440;
const EMU = 635;
const WIDTH = 9360;
const BODY = 22;
const LIST_STEP = 360;
const NS =
	'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const esc = (s: string) =>
	s
		// What XML can't hold.
		// eslint-disable-next-line no-control-regex
		.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
		.replace(/\p{Cs}/gu, '\ufffd')
		.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

const FONTS: Record<NoteFont, string> = {
	...FONT_NAMES,
	'source-serif': 'Georgia',
	'jetbrains-mono': 'Consolas',
	'system-sans': 'Calibri',
	'system-serif': 'Georgia',
	'system-mono': 'Consolas'
};
const BOX: Record<CalloutKind, [line: string, fill: string]> = {
	note: ['2563EB', 'F3F7FF'],
	tip: ['16A34A', 'F2FBF4'],
	important: ['7C3AED', 'F7F4FF'],
	warning: ['D97706', 'FFFAF0'],
	caution: ['DC2626', 'FFF5F5']
};

type Attrs = Record<string, unknown>;
/** What a paragraph is in: how far in, and what it takes from the blocks around it. */
interface In {
	left: number;
	width: number;
	/** The list its first paragraph is the item of. */
	item?: { num: number; level: number };
	/** Put before its first words, for what Word has no list for. */
	before?: string;
	/** Paragraph properties: a box's border and color. */
	box?: string;
	style?: string;
	lists: number;
	align?: Align;
	/** What all its words are. */
	isBold?: boolean;
	size?: number;
}
type Align = 'center' | 'right';
const alignOf = (v: unknown): Align | undefined =>
	v === 'center' || v === 'right' ? v : undefined;
interface More {
	keep?: boolean;
	isNewPage?: boolean;
	after?: number;
	align?: Align;
}

const styles = () => {
	const style = (id: string, name: string, p: string, r = '', more = '') =>
		`<w:style w:type="paragraph"${id === 'Normal' ? ' w:default="1"' : ''} w:styleId="${id}"><w:name w:val="${name}"/>${id === 'Normal' ? '' : '<w:basedOn w:val="Normal"/>'}${more}<w:qFormat/>${p && `<w:pPr>${p}</w:pPr>`}${r && `<w:rPr>${r}</w:rPr>`}</w:style>`;
	const size = (n: number) => `<w:sz w:val="${n}"/><w:szCs w:val="${n}"/>`;
	const headings = [34, 28, 25, 23, 22, 22].map((n, i) =>
		style(
			`Heading${i + 1}`,
			`heading ${i + 1}`,
			`<w:keepNext/><w:keepLines/><w:spacing w:before="280" w:after="100"/><w:outlineLvl w:val="${i}"/>`,
			`<w:b/><w:bCs/>${size(n)}`,
			'<w:next w:val="Normal"/>'
		)
	);
	return `${HEAD}<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/>${size(BODY)}<w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>${[
		style('Normal', 'Normal', ''),
		style(
			'Title',
			'Title',
			'<w:keepNext/><w:spacing w:after="160"/>',
			`<w:b/><w:bCs/>${size(44)}`,
			'<w:next w:val="Normal"/>'
		),
		style(
			'Subtitle',
			'Subtitle',
			'<w:spacing w:after="80"/>',
			`<w:color w:val="57606A"/>${size(20)}`
		),
		...headings,
		style(
			'Quote',
			'Quote',
			'<w:pBdr><w:left w:val="single" w:sz="18" w:space="10" w:color="D0D7DE"/></w:pBdr>',
			'<w:color w:val="444C56"/>'
		),
		style(
			'Code',
			'Code',
			'<w:shd w:val="clear" w:color="auto" w:fill="F6F8FA"/><w:spacing w:after="0" w:line="252" w:lineRule="auto"/>',
			`<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>${size(19)}`
		),
		style(
			'Caption',
			'caption',
			'<w:spacing w:after="200"/>',
			`<w:color w:val="57606A"/>${size(19)}`
		),
		style('ListParagraph', 'List Paragraph', '<w:spacing w:after="60"/>')
	].join(
		''
	)}<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0B57D0"/><w:u w:val="single"/></w:rPr></w:style><w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style></w:styles>`;
};

const LEVELS = 9;

class Writer {
	body = '';
	rels = '';
	media: [name: string, bytes: Uint8Array][] = [];
	/** Each numbered list, so that each begins where it says. */
	lists: { start: number; type: string }[] = [];
	#links = new Map<string, string>();
	#pictures = new Map<string, Promise<{ rel: string; of: Picture } | null>>();
	#count = 0;
	note!: ExportedNote;

	constructor(
		private from: Exported,
		private job: Job
	) {}

	#rel(type: string, target: string, isOutside = false) {
		const id = `rId${++this.#count + 10}`;
		this.rels += `<Relationship Id="${id}" Type="${REL}/${type}" Target="${esc(target)}"${isOutside ? ' TargetMode="External"' : ''}/>`;
		return id;
	}

	/** A paragraph, with what it has in the order that Word's own rules ask for. */
	paragraph(content: string, at: In, style = at.style ?? '', more: More = {}): string {
		const { item } = at;
		const align = more.align ?? at.align;
		const p = [
			style && `<w:pStyle w:val="${style}"/>`,
			more.keep && '<w:keepNext/>',
			more.isNewPage && '<w:pageBreakBefore/>',
			item && `<w:numPr><w:ilvl w:val="${item.level}"/><w:numId w:val="${item.num}"/></w:numPr>`,
			at.box,
			more.after !== undefined && `<w:spacing w:after="${more.after}"/>`,
			at.left && `<w:ind w:left="${at.left}"${item || at.before ? ' w:hanging="360"' : ''}/>`,
			align && `<w:jc w:val="${align}"/>`
		]
			.filter(Boolean)
			.join('');
		const before = at.before ? `<w:r><w:t>${at.before}</w:t></w:r><w:r><w:tab/></w:r>` : '';
		// They are the first paragraph's alone.
		delete at.item;
		delete at.before;
		return `<w:p>${p && `<w:pPr>${p}</w:pPr>`}${before}${content}</w:p>`;
	}

	run(text: string, props = ''): string {
		const parts = esc(text)
			.split(/(\n|\t)/)
			.map((s) =>
				s === '\n'
					? '<w:br/>'
					: s === '\t'
						? '<w:tab/>'
						: s && `<w:t xml:space="preserve">${s}</w:t>`
			)
			.join('');
		return parts && `<w:r>${props && `<w:rPr>${props}</w:rPr>`}${parts}</w:r>`;
	}

	async inline(nodes: JSONContent[] | undefined, at: In): Promise<string> {
		let out = '';
		for (const n of nodes ?? []) {
			if (n.type === 'hardBreak') out += '<w:r><w:br/></w:r>';
			else if (n.type === 'image') out += await this.image(n.attrs, at);
			else if (n.type === 'text') out += this.words(n, at);
		}
		return out;
	}

	words(n: JSONContent, within: Pick<In, 'isBold' | 'size'> = {}): string {
		const has = (type: string) => n.marks?.find((m) => m.type === type);
		const link = String(has('link')?.attrs?.href ?? '');
		const to = link ? this.from.target(this.note, link) : null;
		const at = to && 'href' in to ? to.href : to && 'note' in to ? `#${to.note.id}` : '';
		const look = has('textStyle')?.attrs;
		const font = has('code')
			? 'Consolas'
			: Object.hasOwn(FONTS, String(look?.font))
				? FONTS[look!.font as NoteFont]
				: '';
		const size = Object.hasOwn(SIZE_SCALE, String(look?.size))
			? Math.round((within.size ?? BODY) * SIZE_SCALE[look!.size as 'small'])
			: within.size;
		const color = has('highlight')?.attrs?.color;
		// In the order that Word's own rules have them.
		const props =
			(at ? '<w:rStyle w:val="Hyperlink"/>' : '') +
			(font ? `<w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}"/>` : '') +
			(has('bold') || within.isBold ? '<w:b/><w:bCs/>' : '') +
			(has('italic') ? '<w:i/><w:iCs/>' : '') +
			(has('strike') ? '<w:strike/>' : '') +
			(size ? `<w:sz w:val="${size}"/><w:szCs w:val="${size}"/>` : '') +
			(has('underline') && !at ? '<w:u w:val="single"/>' : '') +
			(has('highlight')
				? `<w:shd w:val="clear" w:color="auto" w:fill="${HIGHLIGHT_HEX[color as never] ?? HIGHLIGHT_HEX.yellow}"/>`
				: '');
		const run = this.run(n.text ?? '', props);
		if (!at) return run;
		if (at.startsWith('#'))
			return `<w:hyperlink w:anchor="${mark(at.slice(1))}">${run}</w:hyperlink>`;
		if (!this.#links.has(at)) this.#links.set(at, this.#rel('hyperlink', at, true));
		return `<w:hyperlink r:id="${this.#links.get(at)}">${run}</w:hyperlink>`;
	}

	async picture(key: string, read: () => Promise<Uint8Array | null>) {
		if (!this.#pictures.has(key))
			this.#pictures.set(
				key,
				(async () => {
					const bytes = await read();
					const of = bytes && (await this.job.ask({ ask: 'picture', bytes }));
					if (!of) return null;
					const name = `image${this.media.length + 1}.${of.mime.slice(6)}`;
					this.media.push([name, of.bytes]);
					return { rel: this.#rel('image', `media/${name}`), of };
				})()
			);
		return this.#pictures.get(key)!;
	}

	shape({ rel, of }: { rel: string; of: Picture }, alt: string, share: number, at: In): string {
		// Ninety-six to the inch, as a browser has them, and no wider or higher than there is room.
		let w = share ? (at.width * share) / 100 : Math.min(at.width, of.width * 15);
		let h = (w * of.height) / Math.max(1, of.width);
		if (h > 8 * INCH) [w, h] = [(w * 8 * INCH) / h, 8 * INCH];
		const [cx, cy] = [Math.max(1, Math.round(w * EMU)), Math.max(1, Math.round(h * EMU))];
		const id = ++this.#count;
		const name = `<wp:docPr id="${id}" name="Picture ${id}" descr="${esc(alt)}"/>`;
		return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/>${name}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="Picture ${id}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rel}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
	}

	async image(attrs: Attrs | undefined, at: In): Promise<string> {
		const alt = String(attrs?.alt ?? '');
		const to = this.from.target(this.note, String(attrs?.src ?? ''));
		if (to && 'file' in to) {
			const p = await this.picture(to.file, () => this.from.bytes(to.file));
			const size = Number(attrs?.size);
			if (p) return this.shape(p, alt, size >= 10 && size <= 100 ? size : 0, at);
		}
		if (to && 'href' in to)
			return this.words({
				text: alt || to.href,
				marks: [{ type: 'link', attrs: { href: to.href } }]
			});
		return alt ? this.run(alt, '<w:i/>') : '';
	}

	async blocks(nodes: JSONContent[] | undefined, at: In): Promise<string> {
		let out = '';
		for (const n of nodes ?? []) out += await this.block(n, at);
		return out;
	}

	async block(n: JSONContent, at: In): Promise<string> {
		const attrs: Attrs = n.attrs ?? {};
		switch (n.type) {
			case 'paragraph': {
				const lone = n.content?.filter((c) => c.type !== 'text' || c.text?.trim());
				const image = lone?.length === 1 && lone[0].type === 'image' ? lone[0].attrs : null;
				if (!image) return this.paragraph(await this.inline(n.content, at), at);
				const caption = String(image.caption ?? '').trim();
				const align = alignOf(image.side);
				return (
					this.paragraph(await this.image(image, at), at, undefined, { keep: !!caption, align }) +
					(caption ? this.paragraph(this.run(caption), at, 'Caption', { align }) : '')
				);
			}
			case 'heading': {
				const level = Math.min(6, Math.max(1, Math.round(Number(attrs.level)) || 1));
				return this.paragraph(await this.inline(n.content, at), at, `Heading${level}`);
			}
			case 'horizontalRule':
				return `<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="D0D7DE"/></w:pBdr></w:pPr></w:p>`;
			case 'blockquote':
				return this.blocks(n.content, {
					...at,
					left: at.left + 240,
					width: at.width - 240,
					style: 'Quote'
				});
			case 'callout': {
				const kind = (attrs.kind as string) in CALLOUT_NAMES ? (attrs.kind as CalloutKind) : 'note';
				const [line, fill] = BOX[kind];
				const inner: In = {
					...at,
					left: at.left + 240,
					width: at.width - 240,
					box: `<w:pBdr><w:left w:val="single" w:sz="24" w:space="8" w:color="${line}"/></w:pBdr><w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>`
				};
				return (
					this.paragraph(this.run(CALLOUT_NAMES[kind], '<w:b/>'), inner, '', { keep: true }) +
					(await this.blocks(n.content, inner))
				);
			}
			case 'bulletList':
			case 'orderedList': {
				let num = 1;
				if (n.type === 'orderedList') {
					const start = Math.round(Number(attrs.start));
					this.lists.push({
						start: start >= 0 && start < 32_000 ? start : 1,
						type: String(attrs.type ?? '1')
					});
					num = this.lists.length + 1;
				}
				const level = Math.min(at.lists, 8);
				let out = '';
				for (const item of n.content ?? []) {
					const inner = this.#deeper(at);
					inner.item = { num, level };
					out += await this.item(item, inner);
				}
				return out;
			}
			case 'taskList': {
				let out = '';
				for (const item of n.content ?? []) {
					const inner = this.#deeper(at);
					inner.before = item.attrs?.checked === true ? '\u2612' : '\u2610';
					out += await this.item(item, inner);
				}
				return out;
			}
			case 'codeBlock':
				return this.code(n, at);
			case 'table':
				return this.table(n, at);
			case 'columns': {
				const cells = (n.content ?? []).map((c) => ({ type: 'tableCell', content: c.content }));
				const shares = String(attrs.layout ?? '')
					.split(':')
					.map(Number);
				return this.grid(
					[cells],
					cells.map((_, i) => (shares[i] > 0 ? shares[i] : 1)),
					at,
					false
				);
			}
			case 'fold': {
				const [title, ...rest] = n.content ?? [];
				const head = await this.inline(title?.content, { ...at, isBold: true });
				return (
					this.paragraph(head, at, undefined, { keep: true }) +
					(await this.blocks(rest, { ...at, left: at.left + 240, width: at.width - 240 }))
				);
			}
			case 'drawingEmbed':
				return this.paragraph(await this.image({ ...attrs, alt: attrs.name }, at), at);
			case 'noteStyle':
				return '';
			default:
				return n.content ? this.blocks(n.content, at) : '';
		}
	}

	#deeper = (at: In): In => ({
		...at,
		left: at.left + LIST_STEP,
		width: Math.max(INCH, at.width - LIST_STEP),
		lists: at.lists + 1,
		style: at.style ?? 'ListParagraph'
	});

	/** An item, whose first paragraph has the bullet, even one that begins with something else. */
	async item(item: JSONContent, at: In): Promise<string> {
		const first = item.content?.[0]?.type;
		const lead = first === 'paragraph' || first === 'heading' ? '' : this.paragraph('', at);
		return lead + (await this.blocks(item.content, at));
	}

	async code(n: JSONContent, at: In): Promise<string> {
		const source = (n.content ?? []).map((c) => c.text ?? '').join('');
		if (String(n.attrs?.language).toLowerCase() === 'mermaid') {
			const p = await this.picture(`diagram:${source}`, async () => {
				const svg = await this.job.ask({ ask: 'diagram', source });
				return svg ? new TextEncoder().encode(inInk(svg)) : null;
			});
			if (p) return this.paragraph(this.shape(p, 'Diagram', 0, at), at);
		}
		const lines = source.split('\n');
		return lines
			.map((line, i) =>
				this.paragraph(this.run(line), at, 'Code', i === lines.length - 1 ? { after: 160 } : {})
			)
			.join('');
	}

	table(n: JSONContent, at: In): Promise<string> {
		const rows = (n.content ?? []).map((r) => r.content ?? []);
		const columns = Math.min(
			63,
			Math.max(1, ...rows.map((r) => r.reduce((sum, c) => sum + span(c, 'colspan', 63), 0)))
		);
		const given = (rows[0] ?? []).flatMap((c) => {
			const w = c.attrs?.colwidth;
			return Array.isArray(w) ? w.map(Number) : Array(span(c, 'colspan', 63)).fill(0);
		});
		const known = given.filter((w) => w > 0);
		const usual = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 1;
		const shares = Array.from({ length: columns }, (_, i) => (given[i] > 0 ? given[i] : usual));
		return this.grid(rows, shares, at, true);
	}

	async grid(rows: JSONContent[][], shares: number[], at: In, isRuled: boolean): Promise<string> {
		const columns = shares.length;
		const all = shares.reduce((a, b) => a + b, 0);
		const widths = shares.map((s) => Math.max(200, Math.floor((at.width * s) / all)));
		/** The rows each column is still held by a cell above, and how many columns that cell has. */
		const held: { rows: number; span: number }[] = widths.map(() => ({ rows: 0, span: 1 }));
		const wide = (from: number, n: number) =>
			widths.slice(from, from + n).reduce((a, b) => a + b, 0);
		let out = '';
		for (const row of rows) {
			let tr = '';
			let c = 0;
			const above = () => {
				while (c < columns && held[c].rows > 0) {
					const { span: n } = held[c];
					for (let i = c; i < c + n; i++) held[i].rows--;
					tr += `<w:tc><w:tcPr><w:tcW w:w="${wide(c, n)}" w:type="dxa"/>${n > 1 ? `<w:gridSpan w:val="${n}"/>` : ''}<w:vMerge/></w:tcPr><w:p/></w:tc>`;
					c += n;
				}
			};
			for (const cell of row) {
				above();
				if (c >= columns) break;
				let n = 0;
				const most = span(cell, 'colspan', columns);
				while (n < most && c + n < columns && !held[c + n].rows) n++;
				const down = span(cell, 'rowspan', rows.length);
				if (down > 1) for (let i = c; i < c + n; i++) held[i] = { rows: down - 1, span: n };
				const isHead = cell.type === 'tableHeader';
				const inner: In = {
					left: 0,
					width: Math.max(300, wide(c, n) - 216),
					lists: 0,
					align: alignOf(cell.attrs?.align),
					isBold: isHead,
					size: at.size
				};
				let text = await this.blocks(cell.content, inner);
				// A cell ends with a paragraph, or Word says that the file is broken.
				if (!text || text.endsWith('</w:tbl>')) text += '<w:p/>';
				tr += `<w:tc><w:tcPr><w:tcW w:w="${wide(c, n)}" w:type="dxa"/>${n > 1 ? `<w:gridSpan w:val="${n}"/>` : ''}${down > 1 ? '<w:vMerge w:val="restart"/>' : ''}${isHead ? '<w:shd w:val="clear" w:color="auto" w:fill="F6F8FA"/>' : ''}</w:tcPr>${text}</w:tc>`;
				c += n;
			}
			above();
			if (c < columns)
				tr += `<w:tc><w:tcPr><w:tcW w:w="${wide(c, columns - c)}" w:type="dxa"/>${columns - c > 1 ? `<w:gridSpan w:val="${columns - c}"/>` : ''}</w:tcPr><w:p/></w:tc>`;
			out += `<w:tr>${tr}</w:tr>`;
		}
		const line = (side: string) =>
			`<w:${side} w:val="single" w:sz="4" w:space="0" w:color="D0D7DE"/>`;
		const borders = isRuled
			? `<w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(line).join('')}</w:tblBorders>`
			: '';
		return `<w:tbl><w:tblPr><w:tblW w:w="${wide(0, columns)}" w:type="dxa"/>${at.left ? `<w:tblInd w:w="${at.left}" w:type="dxa"/>` : ''}${borders}<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>${out}</w:tbl><w:p><w:pPr><w:spacing w:after="60"/></w:pPr></w:p>`;
	}

	async whole(note: ExportedNote, isFirst: boolean) {
		this.note = note;
		const doc = await this.from.text(note, (md) => this.job.markdown(md));
		const at = (): In => ({ left: 0, width: WIDTH, lists: 0 });
		const id = mark(note.id);
		const n = ++this.#count;
		this.body += this.paragraph(
			`<w:bookmarkStart w:id="${n}" w:name="${id}"/>${this.run(note.title)}<w:bookmarkEnd w:id="${n}"/>`,
			at(),
			'Title',
			{ isNewPage: !isFirst }
		);
		for (const line of [
			note.place,
			note.aliases.length ? `Also called ${note.aliases.join(', ')}` : '',
			note.tags.map((t) => `#${t}`).join(' ')
		])
			if (line) this.body += this.paragraph(this.run(line), at(), 'Subtitle');
		if (note.fields.length) {
			const cell = (type: string, text: string) => ({
				type,
				content: [{ type: 'paragraph', content: [{ type: 'text', text }] }]
			});
			const rows = note.fields.map((f) => [
				cell('tableHeader', f.name),
				cell('tableCell', f.value)
			]);
			this.body += await this.grid(rows, [1, 3], at(), true);
		}
		const scale =
			NOTE_SCALE[doc.content?.find((c) => c.type === 'noteStyle')?.attrs?.size as 'small'];
		this.body += await this.blocks(doc.content, {
			...at(),
			size: scale ? Math.round(BODY * scale) : undefined
		});
	}
}

const span = (c: JSONContent, name: string, most: number) => {
	const n = Math.round(Number(c.attrs?.[name]));
	return n > 1 ? Math.min(n, most) : 1;
};
/** A place's name in Word: letters and digits, forty at most. */
const mark = (id: string) => `n${id.replace(/[^\w]/g, '').slice(0, 32)}`;

function numbering(lists: Writer['lists']): string {
	const level = (i: number, format: string, text: string, font = '') =>
		`<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${LIST_STEP * (i + 1)}" w:hanging="360"/></w:pPr>${font}</w:lvl>`;
	const levels = Array.from({ length: LEVELS }, (_, i) => i);
	const FORMATS: Record<string, string> = {
		a: 'lowerLetter',
		A: 'upperLetter',
		i: 'lowerRoman',
		I: 'upperRoman'
	};
	const kinds = ['1', 'a', 'A', 'i', 'I'];
	const abstract = [
		`<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${levels.map((i) => level(i, 'bullet', ['\u2022', '\u25e6', '\u25aa'][i % 3])).join('')}</w:abstractNum>`,
		...kinds.map(
			(k, n) =>
				`<w:abstractNum w:abstractNumId="${n + 1}"><w:multiLevelType w:val="hybridMultilevel"/>${levels.map((i) => level(i, FORMATS[k] ?? 'decimal', `%${i + 1}.`)).join('')}</w:abstractNum>`
		)
	];
	const nums = lists.map(({ start, type }, n) => {
		const kind = Math.max(0, kinds.indexOf(type)) + 1;
		const again = levels
			.map(
				(i) => `<w:lvlOverride w:ilvl="${i}"><w:startOverride w:val="${start}"/></w:lvlOverride>`
			)
			.join('');
		return `<w:num w:numId="${n + 2}"><w:abstractNumId w:val="${kind}"/>${again}</w:num>`;
	});
	return `${HEAD}<w:numbering ${NS}>${abstract.join('')}<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>${nums.join('')}</w:numbering>`;
}

export async function writeWord(from: Exported, job: Job): Promise<Uint8Array> {
	const w = new Writer(from, job);
	for (const [i, note] of from.notes.entries()) {
		job.step((0.9 * i) / from.notes.length);
		await w.whole(note, !i);
	}
	const title = from.notes.length === 1 ? from.notes[0].title : from.name;
	const zip = new JSZip();
	const type = (part: string, kind: string) =>
		`<Override PartName="/word/${part}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}+xml"/>`;
	zip.file(
		'[Content_Types].xml',
		`${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${['png', 'jpeg', 'gif'].map((e) => `<Default Extension="${e}" ContentType="image/${e}"/>`).join('')}${type('document', 'document.main')}${type('styles', 'styles')}${type('numbering', 'numbering')}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`
	);
	zip.file(
		'_rels/.rels',
		`${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`
	);
	zip.file(
		'docProps/core.xml',
		`${HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${esc(title)}</dc:title></cp:coreProperties>`
	);
	zip.file('word/styles.xml', styles());
	zip.file('word/numbering.xml', numbering(w.lists));
	zip.file(
		'word/_rels/document.xml.rels',
		`${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${REL}/numbering" Target="numbering.xml"/>${w.rels}</Relationships>`
	);
	zip.file(
		'word/document.xml',
		`${HEAD}<w:document ${NS}><w:body>${w.body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="${INCH}" w:right="${INCH}" w:bottom="${INCH}" w:left="${INCH}" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`
	);
	for (const [name, bytes] of w.media)
		zip.file(`word/media/${name}`, bytes, { compression: 'STORE' });
	job.step(0.95);
	return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}
