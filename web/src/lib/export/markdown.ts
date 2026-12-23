// A book as Markdown, written by the editor's own code (as docs/docMarkdown.ts
// does), so that what the app reads back is what was there. As a folder, each
// section is a file holding exactly its own words; as one file, the parts and
// chapters are headings and the scenes have a rule between them.
import type { JSONContent } from '@tiptap/core';
import { MarkdownManager } from '@tiptap/markdown';
import type { Book, BookSection } from '../book/types';
import { docExtensions } from '../docs/extensions';
import { asDocument, cleanBody, type Block, type Inline } from './body';
import { Job, Notices, type ExportResult, type JobOptions } from './job';
import { sectionPaths } from './layout';
import { safeName } from './names';
import {
	chooseSections,
	joined,
	readingOrder,
	readPieces,
	sectionName,
	type ChosenSection,
	type OrderOptions,
	type ReadingOrder
} from './order';
import { altOf, Pictures } from './pictures';
import { cleanLine } from './text';
import { writeZip, type ZipPart } from './zipfile';

export interface MarkdownOptions extends OrderOptions, JobOptions {
	/** One `.md` file, or a zip of a folder with a file to each section and its pictures. */
	layout?: 'file' | 'folder';
	/** The book's cover, in a folder. */
	cover?: boolean;
}

export const MARKDOWN_MIME = 'text/markdown;charset=utf-8';

/**
 * A paragraph's Markdown without the tab or spaces it is set in with. The
 * editor's writer keeps them, as a character reference, which other programs
 * that show the file as plain text would show as it is.
 */
export const asParagraph = (markdown: string): string =>
	markdown.replace(/^(?:&#(?:9|32);|[ \t])+/, '');

let writer: MarkdownManager | undefined;
/** Blocks as the Markdown the editor would write. */
export function writeBlocks(blocks: Block[]): string {
	writer ??= new MarkdownManager({
		extensions: docExtensions().map((extension) =>
			extension.name === 'paragraph'
				? extension.extend({
						renderMarkdown(node: JSONContent, helpers: never, context: never) {
							return asParagraph(this.parent!(node, helpers, context));
						}
					})
				: extension
		)
	});
	return writer.serialize(asDocument(blocks)).replace(/\n+$/, '');
}

/** Lines of YAML between rules. Each value is quoted, so none of it can be read as YAML. */
export function frontMatter(values: Record<string, string | boolean | undefined>): string {
	const lines = Object.entries(values)
		.filter(([, v]) => v !== undefined && v !== '')
		.map(([key, v]) => {
			// JSON's strings are YAML's, once the few line ends JSON leaves bare are written out.
			const text = JSON.stringify(v).replace(
				/[\u007f-\u009f\u2028\u2029\ufeff]/g,
				(c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`
			);
			return `${key}: ${text}`;
		});
	return `---\n${lines.join('\n')}\n---\n`;
}

const bookMatter = (order: ReadingOrder, cover?: string) =>
	frontMatter({
		title: order.title,
		subtitle: order.subtitle,
		author: order.author,
		language: order.language.tag,
		series: order.series?.name,
		series_number: order.series?.number,
		description: order.description,
		cover
	});

/**
 * The same blocks with each image given a new address, or its words where there
 * is none, after what `address` has to say of it if it gives that.
 */
export async function placeImages(
	blocks: Block[],
	address: (src: string) => Promise<string | null | { said: string }>
): Promise<Block[]> {
	const visit = async (node: JSONContent): Promise<JSONContent> => {
		if (node.type === 'image') {
			const image = node as Inline & { type: 'image' };
			const src = await address(image.attrs.src);
			if (typeof src === 'string' && src) return { ...node, attrs: { ...image.attrs, src } };
			const own = altOf(image) || image.attrs.caption;
			const said = [typeof src === 'object' ? src?.said : '', own].filter(Boolean).join('. ');
			return { type: 'text', text: said ? `[${said}]` : '' };
		}
		if (!node.content) return node;
		const content: JSONContent[] = [];
		for (const child of node.content) {
			const placed = await visit(child);
			if (placed.type !== 'text' || placed.text) content.push(placed);
		}
		return { ...node, content };
	};
	return (await visit({ type: 'doc', content: blocks as JSONContent[] })).content as Block[];
}

export async function exportMarkdown(
	book: Book,
	options: MarkdownOptions = {}
): Promise<ExportResult> {
	const job = new Job(options);
	return options.layout === 'folder' ? folder(book, options, job) : oneFile(book, options, job);
}

async function oneFile(book: Book, options: MarkdownOptions, job: Job): Promise<ExportResult> {
	// The lines at the top stand for a title page, and headings for a table of contents.
	const order = readingOrder(book, { titlePage: false, contents: false, ...options }, job.notices);
	const out: string[] = [];
	const heading = (level: number, text: string) =>
		out.push(
			writeBlocks([
				{ type: 'heading', attrs: { level: Math.min(6, level) }, content: [{ type: 'text', text }] }
			])
		);
	for (const [i, item] of order.items.entries()) {
		await job.step(i / order.items.length);
		if (item.kind === 'contents') continue;
		const level = item.depth + 1;
		const name = item.kind === 'scenes' ? '' : joined(item.label, item.title) || item.name;
		const from = out.length;
		if (name) heading(level, name);
		else if (out.length) out.push('---');
		for (const piece of readPieces(item, job.notices, true)) {
			if (piece.separated) out.push('---');
			if (piece.title) heading(level + 1, piece.title);
			const placed = await placeImages(piece.blocks, async () => {
				job.notices.add(
					'left-out',
					piece.where,
					'A picture was left out: one Markdown file holds none. Export a folder to keep it.'
				);
				return null;
			});
			// A chapter's own headings go under the chapter's.
			const under = level + (piece.title ? 1 : 0);
			const blocks = placed.map((block): Block => {
				if (block.type !== 'heading') return block;
				job.notices.add('changed', piece.where, 'A heading was moved down a level or more.');
				return { ...block, attrs: { level: Math.min(6, under + block.attrs.level) } };
			});
			const text = writeBlocks(blocks);
			if (text) out.push(text);
		}
		// The lines at the top say what an empty title page would.
		if (item.kind === 'title-page' && out.length === from + 1) out.pop();
	}
	await job.step(1);
	const bytes = new TextEncoder().encode(`${bookMatter(order)}\n${out.join('\n\n')}\n`);
	return {
		name: `${safeName(order.title)}.md`,
		mime: MARKDOWN_MIME,
		bytes,
		notices: job.notices.list()
	};
}

async function folder(book: Book, options: MarkdownOptions, job: Job): Promise<ExportResult> {
	// Its details only: the files follow the tree, not the reading order.
	const order = readingOrder(book, options, new Notices());
	const tree = chooseSections(book, options, job.notices);
	const pictures = new Pictures(book, job, ['png', 'jpeg', 'gif', 'webp', 'avif']);
	const parts: ZipPart[] = [];
	const total = count(tree);

	for (const { node, path, depth } of sectionPaths(tree, (c) => sectionName(c.section))) {
		const { section, whole } = node;
		await job.step((0.6 * parts.length) / total);
		const where = sectionName(section);
		let text = '';
		if (whole) {
			const blocks = cleanBody(section.body, { notices: job.notices, where, appLinks: true });
			const placed = await placeImages(blocks, async (src) => {
				const picture = await pictures.get(src, where);
				return picture && `${'../'.repeat(depth)}images/${picture.name}`;
			});
			text = writeBlocks(placed);
		}
		parts.push({ path, data: `${sectionMatter(section)}${text ? `\n${text}\n` : ''}` });
	}
	const cover =
		book.cover && options.cover !== false
			? await pictures.add(book.cover, order.title, 'cover')
			: null;
	parts.unshift({
		path: 'book.md',
		data: bookMatter(order, cover ? `images/${cover.name}` : undefined)
	});
	for (const picture of pictures.used)
		parts.push({ path: `images/${picture.name}`, data: picture.bytes, stored: true });
	const bytes = await writeZip(parts, job, 0.6);
	return {
		name: `${safeName(order.title)}.zip`,
		mime: 'application/zip',
		bytes,
		notices: job.notices.list()
	};
}

const count = (tree: ChosenSection[]): number =>
	tree.reduce((sum, c) => sum + 1 + count(c.children), 0);

/** What a section's file says of it, above its text. */
export const sectionMatter = (section: Omit<BookSection, 'id' | 'body' | 'children'>) =>
	frontMatter({
		title: cleanLine(section.title),
		kind: section.kind,
		role: section.role,
		numbered: takesNumber(section) && !section.numbered ? false : undefined,
		included: section.included ? undefined : false
	});

const takesNumber = ({ kind, role }: Pick<BookSection, 'kind' | 'role'>) =>
	(kind === 'chapter' || kind === 'part') && !role;
