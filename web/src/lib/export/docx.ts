// A book as a Word document for editors and agents: real heading styles, a
// table of contents Word can bring up to date, pictures, links and lists.
import type { Book } from '../book/types';
import { Job, type ExportResult, type JobOptions } from './job';
import type { Paragraphs } from './look';
import { safeName } from './names';
import { joined, readingOrder, readPieces, type OrderOptions, type ReadingItem } from './order';
import { Pictures } from './pictures';
import {
	coreProperties,
	edge,
	INCH,
	PAGE_NUMBER,
	PAGE_SIZES,
	pageSetup,
	paperFor,
	stylesPart,
	WordWriter,
	type PageSize,
	type Style
} from './word';
import { writeZip } from './zipfile';

export interface DocxOptions extends OrderOptions, JobOptions {
	/** The paper: letter where the book's language is spoken on it, A4 elsewhere. */
	page?: PageSize;
	paragraphs?: Paragraphs;
	/** The cover as the first page. Off unless asked for: a cover is seldom part of a manuscript. */
	cover?: boolean;
}

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const FONT = 'Times New Roman';
const SIZE = 24;

function styles(paragraphs: Paragraphs): Style[] {
	const spaced = paragraphs === 'spaced';
	const heading = (level: number, size: number, more: string): Style => ({
		id: `Heading${level}`,
		name: `heading ${level}`,
		next: 'FirstParagraph',
		paragraph: `<w:keepNext/><w:keepLines/>${more}<w:outlineLvl w:val="${level - 1}"/>`,
		run: `<w:b/><w:bCs/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/>`
	});
	// At the very top of its page: programs differ on whether space above it shows there.
	const chapter = '<w:spacing w:after="480"/><w:jc w:val="center"/>';
	const within = '<w:spacing w:before="360" w:after="120"/>';
	const contents = (level: number): Style => ({
		id: `TOC${level}`,
		name: `toc ${level}`,
		hidden: true,
		paragraph: `<w:spacing w:after="80"/><w:ind w:left="${360 * (level - 1)}"/>`
	});
	return [
		{ id: 'Normal', name: 'Normal' },
		{
			id: 'BodyText',
			name: 'Body Text',
			paragraph: spaced ? '<w:spacing w:after="160"/>' : '<w:ind w:firstLine="432"/>'
		},
		{
			id: 'FirstParagraph',
			name: 'First Paragraph',
			based: 'BodyText',
			next: 'BodyText',
			paragraph: spaced ? '' : '<w:ind w:firstLine="0"/>'
		},
		heading(1, 36, chapter),
		heading(2, 32, chapter),
		...[28, 26, 24, 24].map((size, i) => heading(i + 3, size, within)),
		{
			id: 'Title',
			name: 'Title',
			next: 'Subtitle',
			paragraph: '<w:spacing w:before="3600" w:after="240"/><w:jc w:val="center"/>',
			run: '<w:b/><w:bCs/><w:sz w:val="56"/><w:szCs w:val="56"/>'
		},
		{
			id: 'Subtitle',
			name: 'Subtitle',
			next: 'Author',
			paragraph: '<w:spacing w:after="240"/><w:jc w:val="center"/>',
			run: '<w:sz w:val="32"/><w:szCs w:val="32"/>'
		},
		{
			id: 'Author',
			name: 'Author',
			paragraph: '<w:spacing w:before="480" w:after="240"/><w:jc w:val="center"/>',
			run: '<w:sz w:val="28"/><w:szCs w:val="28"/>'
		},
		{
			id: 'SceneBreak',
			name: 'Scene Break',
			next: 'FirstParagraph',
			paragraph: '<w:spacing w:before="240" w:after="240"/><w:jc w:val="center"/>'
		},
		{ id: 'Quote', name: 'Quote', paragraph: '<w:spacing w:before="120" w:after="120"/>' },
		{ id: 'ListParagraph', name: 'List Paragraph', paragraph: '<w:spacing w:after="60"/>' },
		{
			id: 'Code',
			name: 'Code',
			paragraph: '<w:spacing w:before="120" w:after="120" w:line="240" w:lineRule="auto"/>',
			run: '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New" w:cs="Courier New"/><w:sz w:val="20"/><w:szCs w:val="20"/>'
		},
		{
			id: 'Figure',
			name: 'Figure',
			paragraph: '<w:spacing w:before="240" w:after="120" w:line="240" w:lineRule="auto"/>'
		},
		{
			id: 'Caption',
			name: 'caption',
			paragraph: '<w:spacing w:after="240"/>',
			run: '<w:i/><w:iCs/><w:sz w:val="20"/><w:szCs w:val="20"/>'
		},
		{
			id: 'TableText',
			name: 'Table Text',
			paragraph: '<w:spacing w:before="40" w:after="40" w:line="240" w:lineRule="auto"/>'
		},
		{
			id: 'TOCHeading',
			name: 'TOC Heading',
			paragraph: chapter,
			run: '<w:b/><w:bCs/><w:sz w:val="36"/><w:szCs w:val="36"/>'
		},
		contents(1),
		contents(2),
		contents(3),
		{ id: 'PageTop', name: 'Page Top', hidden: true },
		{ id: 'Header', name: 'header', hidden: true },
		{ id: 'Footer', name: 'footer', hidden: true, paragraph: '<w:jc w:val="center"/>' }
	];
}

const bookmark = (i: number) => `_Toc${String(i + 1).padStart(8, '0')}`;
const hasHeading = (item: ReadingItem) => !!(item.label || item.title) && item.kind !== 'contents';
const levelOf = (item: ReadingItem) => Math.min(3, item.depth + 1);

/**
 * The table of contents as a field, with its entries as they stand. They have
 * no page numbers: only Word can lay the pages out, and it adds them when the
 * table is updated. Numbers made up here would be wrong, and asking Word to
 * update it on opening makes it ask the reader a worrying question.
 */
function writeContents(writer: WordWriter, items: ReadingItem[], page: ReadingItem) {
	const entries = items.map((item, i) => ({ item, i })).filter(({ item }) => hasHeading(item));
	const heading = () => writer.heading(page, page.title, 1, { style: 'TOCHeading' });
	if (!entries.length) return heading();
	const deepest = Math.max(...entries.map(({ item }) => levelOf(item)));
	const begin = `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-${deepest}" \\h \\z \\u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>`;
	writer.out.push(
		'<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>'
	);
	heading();
	for (const [n, { item, i }] of entries.entries())
		writer.entry(
			joined(item.label, item.title),
			`TOC${levelOf(item)}`,
			bookmark(i),
			n === 0 ? begin : ''
		);
	writer.out.push('<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:sdtContent></w:sdt>');
}

export async function exportDocx(book: Book, options: DocxOptions = {}): Promise<ExportResult> {
	const job = new Job(options);
	const order = readingOrder(book, options, job.notices);
	const pictures = new Pictures(book, job, ['png', 'jpeg', 'gif']);
	const page = options.page ?? paperFor(order.language);
	const width = PAGE_SIZES[page].width - 2 * INCH;
	const writer = new WordWriter(
		{
			plain: false,
			width,
			size: SIZE,
			separator: order.separator,
			first: 'FirstParagraph',
			body: 'BodyText'
		},
		order,
		job,
		pictures
	);
	if (book.cover && options.cover) {
		const cover = await pictures.add(book.cover, order.title, 'cover');
		if (cover) {
			writer.made();
			writer.says(order.title, [cover.bytes]);
			writer.picture(cover, order.title);
			writer.breakPage();
		}
	}
	for (const [i, item] of order.items.entries()) {
		await job.step((0.7 * i) / order.items.length);
		if (i > 0) writer.breakPage();
		if (item.kind === 'contents') {
			writeContents(writer, order.items, item);
			continue;
		}
		const level = levelOf(item);
		const heading = joined(item.label, item.title);
		writer.heading(item, heading, level, { style: `Heading${level}`, bookmark: bookmark(i) });
		let any = false;
		for (const piece of readPieces(item, job.notices)) {
			any = true;
			const base = piece.title ? level + 1 : level;
			writer.enter(piece.where, base);
			writer.piece(item, piece, base, `Heading${level + 1}`);
			await writer.blocks(piece.blocks);
		}
		if (item.kind === 'title-page' && !any) {
			if (item.section) writer.made('title-page');
			writer.madeLine(order.title, { style: 'Title', drop: true });
			if (order.subtitle) writer.madeLine(order.subtitle, { style: 'Subtitle' });
			if (order.author) writer.madeLine(order.author, { style: 'Author' });
			if (order.series)
				writer.madeLine([order.series.name, order.series.number].filter(Boolean).join(', '), {
					style: 'Author'
				});
		}
	}
	const parts = writer.parts({
		styles: stylesPart(styles(options.paragraphs ?? 'indented'), {
			font: FONT,
			size: SIZE,
			language: order.language,
			paragraph: '<w:spacing w:line="300" w:lineRule="auto"/>'
		}),
		section: pageSetup({
			page,
			language: order.language,
			edges: '<w:footerReference w:type="default" r:id="footer1"/>',
			plainFirst: true
		}),
		edges: { footer1: edge('ftr', 'Footer', PAGE_NUMBER, order.language.direction) },
		core: coreProperties(order, job.date),
		language: order.language
	});
	const bytes = await writeZip(parts, job, 0.7);
	return {
		name: `${safeName(order.title)}.docx`,
		mime: DOCX_MIME,
		bytes,
		notices: job.notices.list()
	};
}
