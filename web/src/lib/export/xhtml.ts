// Checked blocks as XHTML, for the pages of an EPUB and for the one web page.
// What it writes is well-formed XML that an HTML reader takes the same way, so
// both formats share it. It holds no scripts, no styles of its own and no
// address that loads by itself.
import {
	byLink,
	CALLOUT_NAMES,
	inlineText,
	isBlank,
	loneImage,
	type Block,
	type ImageNode,
	type Inline,
	type Mark
} from './body';
import { FONT_KIND } from './editorNames';
import type { Notices } from './job';
import { readPieces, type ReadingItem, type ReadingOrder } from './order';
import { altOf, type Picture, type Pictures } from './pictures';
import { directionOf, escapeAttr, escapeXml } from './text';

export interface XhtmlOptions {
	/** An EPUB's page, or one web page, which can fold a section. */
	mode: 'epub' | 'html';
	pictures: Pictures;
	/** Where a picture is, as an address that needs no escaping. */
	address: (picture: Picture) => string;
	notices: Notices;
	order: ReadingOrder;
}

/** What each page is to a reading system: its epub:type, and its role where it has one. */
const SEMANTICS: Record<string, [type: string, role?: string]> = {
	part: ['part', 'doc-part'],
	chapter: ['chapter', 'doc-chapter'],
	'title-page': ['titlepage'],
	copyright: ['copyright-page'],
	dedication: ['dedication', 'doc-dedication'],
	epigraph: ['epigraph'],
	foreword: ['foreword', 'doc-foreword'],
	preface: ['preface', 'doc-preface'],
	introduction: ['introduction', 'doc-introduction'],
	prologue: ['prologue', 'doc-prologue'],
	epilogue: ['epilogue', 'doc-epilogue'],
	afterword: ['afterword', 'doc-afterword'],
	acknowledgments: ['acknowledgments', 'doc-acknowledgments']
};

const CHECKED = '\u2611\u00a0';
const UNCHECKED = '\u2610\u00a0';

export class XhtmlWriter {
	/** Pictures nobody has described, counted: what an e-book may claim rests on it. */
	undescribed = 0;
	private where = '';
	// The heading above, so that levels never skip one on the way down.
	private level = 1;
	private base = 1;

	constructor(private o: XhtmlOptions) {}

	/** One item of the reading order as a section, its heading at the level given. */
	async item(item: ReadingItem, id: string, level: number): Promise<string> {
		const [type, role] = SEMANTICS[item.role] ?? SEMANTICS[item.kind] ?? [];
		const heading = this.heading(item, id, level);
		const attrs = [
			this.o.mode === 'epub' && type ? ` epub:type="${type}"` : '',
			// The role of a landmark needs a name, which only a heading gives.
			role && (heading || role === 'doc-dedication') ? ` role="${role}"` : '',
			heading ? ` aria-labelledby="${id}-heading"` : '',
			` class="${item.kind}${item.role ? ` ${item.role}` : ''}"`
		].join('');
		const out = [`<section id="${id}"${attrs}>\n`, heading];
		this.level = this.base = heading ? level : level - 1;
		const start = out.length;
		for (const piece of readPieces(item, this.o.notices)) {
			this.where = piece.where;
			if (piece.separated) out.push(this.sceneBreak());
			if (piece.title) {
				const at = Math.min(6, this.base + 1);
				this.level = at;
				out.push(
					`<h${at} class="scene-title"${this.dir(piece.title)}>${escapeXml(piece.title)}</h${at}>\n`
				);
			}
			out.push(await this.blocks(piece.blocks));
		}
		// A title page nobody wrote is made from what is known of the book.
		if (item.kind === 'title-page' && out.length === start) return this.titlePage(id);
		out.push('</section>\n');
		return out.join('');
	}

	private titlePage(id: string): string {
		const { title, subtitle, author, series } = this.o.order;
		const line = (name: string, text: string) =>
			text && `<p class="${name}"${this.dir(text)}>${escapeXml(text)}</p>\n`;
		return [
			`<section id="${id}"${this.o.mode === 'epub' ? ' epub:type="titlepage"' : ''} class="title-page">\n`,
			`<h1 id="${id}-heading"${this.dir(title)}>${escapeXml(title)}</h1>\n`,
			line('subtitle', subtitle),
			line('author', author),
			line('series', series ? [series.name, series.number].filter(Boolean).join(', ') : ''),
			'</section>\n'
		].join('');
	}

	private heading(item: ReadingItem, id: string, level: number): string {
		if (!item.label && !item.title) return '';
		const label = item.label && `<span class="number">${escapeXml(item.label)}</span>`;
		const title = item.title && `<span class="title">${escapeXml(item.title)}</span>`;
		return `<h${level} id="${id}-heading" class="heading"${this.dir(item.title || item.label)}>${[label, title].filter(Boolean).join(' ')}</h${level}>\n`;
	}

	/** Says which way words run, where they do not run as the book does. */
	private dir(text: string): string {
		const direction = directionOf(text);
		return direction && direction !== this.o.order.language.direction ? ` dir="${direction}"` : '';
	}

	sceneBreak(): string {
		return this.o.order.separator
			? `<div class="break" role="separator">${escapeXml(this.o.order.separator)}</div>\n`
			: '<hr class="break"/>\n';
	}

	async blocks(blocks: Block[]): Promise<string> {
		const out: string[] = [];
		// A paragraph after anything but another paragraph starts flush.
		let first = true;
		for (const block of blocks) {
			out.push(await this.block(block, first));
			first = block.type !== 'paragraph' || isBlank(block);
		}
		return out.join('');
	}

	private async block(block: Block, first: boolean): Promise<string> {
		switch (block.type) {
			case 'paragraph': {
				if (isBlank(block)) return '<p class="blank">&#160;</p>\n';
				const alone = loneImage(block.content);
				if (alone) return this.figure(alone);
				const dir = this.dir(inlineText(block.content));
				return `<p${first ? ' class="first"' : ''}${dir}>${await this.inlines(block.content)}</p>\n`;
			}
			case 'heading': {
				const text = inlineText(block.content);
				// A heading with no words would be an empty stop for a screen reader.
				if (!text.trim()) return this.block({ type: 'paragraph', content: block.content }, true);
				const level = Math.min(6, this.base + block.attrs.level, this.level + 1);
				this.level = level;
				return `<h${level}${this.dir(text)}>${await this.inlines(block.content)}</h${level}>\n`;
			}
			case 'codeBlock': {
				const text = block.content.map((t) => t.text).join('');
				// HTML drops a line end right after <pre>; XML does not.
				const start = this.o.mode === 'html' && text.startsWith('\n') ? '\n' : '';
				return `<pre dir="ltr"><code>${start}${escapeXml(text)}</code></pre>\n`;
			}
			case 'blockquote':
				return `<blockquote>\n${await this.blocks(block.content)}</blockquote>\n`;
			case 'callout':
				return `<aside class="callout">\n<p class="first"><strong>${CALLOUT_NAMES[block.attrs.kind]}</strong></p>\n${await this.blocks(block.content)}</aside>\n`;
			case 'bulletList':
				return `<ul>\n${await this.items(block.content)}</ul>\n`;
			case 'orderedList': {
				const { start, type } = block.attrs;
				const attrs = `${start === 1 ? '' : ` start="${start}"`}${type ? ` type="${type}"` : ''}`;
				return `<ol${attrs}>\n${await this.items(block.content)}</ol>\n`;
			}
			case 'taskList': {
				const items: string[] = [];
				for (const { attrs, content } of block.content)
					items.push(
						`<li>${await this.itemBlocks(content, attrs.checked ? CHECKED : UNCHECKED)}</li>\n`
					);
				return `<ul class="tasks">\n${items.join('')}</ul>\n`;
			}
			case 'horizontalRule':
				return this.sceneBreak();
			case 'table': {
				const rows: string[] = [];
				for (const [r, row] of block.content.entries()) {
					const cells: string[] = [];
					for (const cell of row.content) {
						const { colspan, rowspan, align } = cell.attrs;
						const head = cell.type === 'tableHeader';
						const attrs = [
							head ? ` scope="${r === 0 ? 'col' : 'row'}"` : '',
							colspan > 1 ? ` colspan="${colspan}"` : '',
							rowspan > 1 ? ` rowspan="${rowspan}"` : '',
							align ? ` class="align-${align}"` : ''
						].join('');
						const tag = head ? 'th' : 'td';
						cells.push(`<${tag}${attrs}>${await this.itemBlocks(cell.content)}</${tag}>`);
					}
					rows.push(`<tr>${cells.join('')}</tr>\n`);
				}
				return `<table>\n<tbody>\n${rows.join('')}</tbody>\n</table>\n`;
			}
			case 'columns': {
				if (this.o.mode === 'epub') {
					this.o.notices.add('changed', this.where, 'Columns were put one under another.');
					return this.blocks(block.content.flatMap((c) => c.content));
				}
				const columns: string[] = [];
				for (const c of block.content)
					columns.push(`<div>\n${await this.blocks(c.content)}</div>\n`);
				return `<div class="columns columns-${block.attrs.layout.replace(/:/g, '-')}">\n${columns.join('')}</div>\n`;
			}
			case 'fold': {
				const [title, ...body] = block.content;
				const words = title.type === 'foldTitle' ? title.content.map((t) => t.text).join('') : '';
				const inside = await this.blocks(body);
				if (this.o.mode === 'html')
					return `<details${block.attrs.open ? ' open="open"' : ''}>\n<summary>${escapeXml(words) || '&#160;'}</summary>\n${inside}</details>\n`;
				const head = words ? `<p class="first"><strong>${escapeXml(words)}</strong></p>\n` : '';
				return `<div class="fold">\n${head}${inside}</div>\n`;
			}
			case 'foldTitle':
			case 'pageStyle':
				return '';
		}
	}

	private async items(items: { content: Block[] }[]): Promise<string> {
		const out: string[] = [];
		for (const item of items) out.push(`<li>${await this.itemBlocks(item.content)}</li>\n`);
		return out.join('');
	}

	/** The inside of a list item or a cell: its first words bare, as a short one reads best. */
	private async itemBlocks(blocks: Block[], before = ''): Promise<string> {
		const [head, ...rest] = blocks;
		if (head?.type !== 'paragraph' || loneImage(head.content))
			return before + (await this.blocks(blocks));
		const words = await this.inlines(head.content);
		const direction = this.dir(inlineText(head.content));
		const line = direction ? `<span${direction}>${words}</span>` : words;
		return before + line + (rest.length ? `\n${await this.blocks(rest)}` : '');
	}

	private async inlines(content: Inline[]): Promise<string> {
		const out: string[] = [];
		for (const { href, nodes } of byLink(content)) {
			const inside: string[] = [];
			for (const node of nodes) {
				const words =
					node.type === 'text'
						? escapeXml(node.text).replace(/\n/g, '<br/>\n')
						: node.type === 'hardBreak'
							? '<br/>\n'
							: await this.image(node);
				inside.push(node.type === 'text' ? withMarks(words, node.marks) : words);
			}
			const rel = this.o.mode === 'html' ? ' rel="noopener noreferrer nofollow"' : '';
			out.push(
				href === null
					? inside.join('')
					: `<a href="${escapeAttr(href)}"${rel}>${inside.join('')}</a>`
			);
		}
		return out.join('');
	}

	/** An image among words, or on its own: its words where the picture itself can't be had. */
	private async image(node: ImageNode): Promise<string> {
		const picture = await this.o.pictures.get(node.attrs.src, this.where);
		const alt = altOf(node);
		if (!picture) return alt ? `[${escapeXml(alt)}]` : '';
		if (!alt) {
			this.undescribed++;
			this.o.notices.add('missing', this.where, 'A picture has no alt text.');
		}
		const { size } = node.attrs;
		const shape =
			picture.width && picture.height ? ` width="${picture.width}" height="${picture.height}"` : '';
		const wide = size ? ` style="width: ${size}%"` : '';
		return `<img src="${this.o.address(picture)}" alt="${escapeAttr(alt)}"${shape}${wide}/>`;
	}

	private async figure(node: ImageNode): Promise<string> {
		const link = node.marks?.find((m) => m.type === 'link');
		const image = await this.image(node);
		const { caption, side } = node.attrs;
		if (!image) return caption ? `<p class="first">${escapeXml(caption)}</p>\n` : '';
		const inside = link ? `<a href="${escapeAttr(link.attrs.href)}">${image}</a>` : image;
		const words = caption
			? `\n<figcaption${this.dir(caption)}>${escapeXml(caption)}</figcaption>`
			: '';
		return `<figure class="align-${side ?? 'center'}">${inside}${words}</figure>\n`;
	}
}

function withMarks(words: string, marks: Mark[] = []): string {
	let out = words;
	// Written from the inside out, always in the same order.
	const has = (type: Mark['type']) => marks.some((m) => m.type === type);
	if (has('code')) out = `<code>${out}</code>`;
	if (has('strike')) out = `<s>${out}</s>`;
	if (has('underline')) out = `<u>${out}</u>`;
	if (has('italic')) out = `<em>${out}</em>`;
	if (has('bold')) out = `<strong>${out}</strong>`;
	for (const mark of marks) {
		if (mark.type === 'textStyle') {
			const { font, size } = mark.attrs;
			const names = [font ? `font-${FONT_KIND[font]}` : '', size ? `size-${size}` : ''];
			out = `<span class="${names.filter(Boolean).join(' ')}">${out}</span>`;
		}
		if (mark.type === 'highlight') out = `<mark class="${mark.attrs.color}">${out}</mark>`;
	}
	return out;
}
