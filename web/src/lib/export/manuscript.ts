// Standard manuscript format, as William Shunn's guides lay it out
// (https://format.ms/story and https://format.ms/novel, the modern version):
// what agents and magazines ask for. Plain on purpose: 12 point serif, double
// spaced, one inch margins, who wrote it and about how long it is.
import type { Book } from '../book/types';
import { plainText } from './body';
import { DOCX_MIME } from './docx';
import { Job, type ExportResult, type JobOptions } from './job';
import { safeName } from './names';
import { readingOrder, readPieces, type OrderOptions } from './order';
import { Pictures } from './pictures';
import { cleanLine, cleanText, countWords } from './text';
import {
	coreProperties,
	edge,
	INCH,
	PAGE_NUMBER,
	PAGE_SIZES,
	pageSetup,
	paperFor,
	plainRun,
	stylesPart,
	WordWriter,
	type PageSize,
	type Style
} from './word';
import { writeZip } from './zipfile';

export interface ManuscriptOptions
	extends
		Pick<
			OrderOptions,
			'sections' | 'matter' | 'numbers' | 'numberWords' | 'titles' | 'sceneTitles'
		>,
		JobOptions {
	/** A novel has a title page and each chapter on a new page; a short story has neither. */
	form: 'novel' | 'story';
	/** The writer's legal name, for the contact details; the book's author otherwise. */
	name?: string;
	/** Address, phone and email, a line each, under the name. */
	contact?: string;
	/** The name the work is published under, for the byline and the running head. */
	penName?: string;
	/** The last name in the running head, where the last word of the byline is not it. */
	surname?: string;
	/** The title in the running head, for a long one; its words before a colon otherwise. */
	shortTitle?: string;
	/** What closes the manuscript, "END" unless said otherwise. '' for nothing. */
	endMark?: string;
	page?: PageSize;
}

const FONT = 'Times New Roman';
const SIZE = 24;
const LINE = 276;
/** A third of the way down the page, below the top margin. */
const THIRD = 3840;

/** About how many words, rounded as an editor expects: to the thousand for a novel, else to the hundred. */
export function roundedWords(count: number, form: 'novel' | 'story'): number {
	const to = count < 1000 ? 100 : form === 'novel' ? 1000 : count >= 17_500 ? 500 : 100;
	return Math.max(Math.round(count / to) * to, count ? to : 0);
}

/** A byline's last name: its last word, passing over "Jr." and the like. */
export function surnameOf(byline: string): string {
	const words = byline.replace(/,/g, ' ').split(/\s+/).filter(Boolean);
	while (
		words.length > 1 &&
		/^(jr|sr|ii|iii|iv|v|phd|ph\.d|md|m\.d)\.?$/i.test(words[words.length - 1])
	)
		words.pop();
	return words[words.length - 1] ?? '';
}

function styles(form: 'novel' | 'story'): Style[] {
	const above = form === 'novel' ? THIRD : 480;
	const heading = (level: number, more: string): Style => ({
		id: `Heading${level}`,
		name: `heading ${level}`,
		next: 'BodyText',
		paragraph: `<w:keepNext/>${more}<w:outlineLvl w:val="${level - 1}"/>`
	});
	const chapter = `<w:spacing w:before="${above}" w:after="480"/><w:jc w:val="center"/>`;
	const single = '<w:spacing w:line="240" w:lineRule="auto"/>';
	return [
		{ id: 'Normal', name: 'Normal' },
		// Every paragraph is indented, the first one too.
		{ id: 'BodyText', name: 'Body Text', paragraph: `<w:ind w:firstLine="${INCH / 2}"/>` },
		heading(1, chapter),
		heading(2, chapter),
		...[3, 4, 5, 6].map((level) => heading(level, '')),
		{ id: 'Title', name: 'Title', paragraph: '<w:jc w:val="center"/>' },
		{ id: 'Author', name: 'Author', paragraph: '<w:jc w:val="center"/>' },
		{ id: 'Contact', name: 'Contact', paragraph: single },
		{
			id: 'SceneBreak',
			name: 'Scene Break',
			next: 'BodyText',
			paragraph: '<w:jc w:val="center"/>'
		},
		{ id: 'Quote', name: 'Quote' },
		{ id: 'ListParagraph', name: 'List Paragraph' },
		{
			id: 'Code',
			name: 'Code',
			run: '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New" w:cs="Courier New"/>'
		},
		{ id: 'PageTop', name: 'Page Top', hidden: true, paragraph: single },
		{ id: 'TableText', name: 'Table Text', paragraph: single },
		{ id: 'Header', name: 'header', hidden: true, paragraph: `${single}<w:jc w:val="right"/>` }
	];
}

export async function exportManuscript(
	book: Book,
	options: ManuscriptOptions
): Promise<ExportResult> {
	const job = new Job(options);
	const { form } = options;
	const novel = form === 'novel';
	const order = readingOrder(
		book,
		{ ...options, matter: options.matter ?? false, titlePage: false, contents: false },
		job.notices
	);
	// Its own first page says who wrote it, and a submission has no use for the rest.
	const items = order.items.filter(
		(i) => !['title-page', 'contents', 'copyright'].includes(i.role)
	);
	const author = order.author;
	const name = cleanLine(options.name) || author;
	const byline = cleanLine(options.penName) || author || name;
	const surname = cleanLine(options.surname) || surnameOf(byline);
	const shortTitle = cleanLine(options.shortTitle) || order.title.split(/\s*:\s/)[0];
	const contact = cleanText(options.contact).split('\n').map(cleanLine).filter(Boolean);
	if (!name) job.notices.add('missing', order.title, "The manuscript has no writer's name.");
	if (!contact.length)
		job.notices.add('missing', order.title, 'The manuscript has no contact details.');

	const page = options.page ?? paperFor(order.language);
	const width = PAGE_SIZES[page].width - 2 * INCH;
	const writer = new WordWriter(
		{ plain: true, width, size: SIZE, separator: '#', first: 'BodyText', body: 'BodyText' },
		order,
		job,
		new Pictures(book, job, [])
	);

	// The word count stands before the words are counted, so its line is filled in after.
	let countAt: number;
	const by = order.language.base === 'en' && byline ? `by ${byline}` : byline;
	writer.made('title-page');
	let mark = '';
	if (novel) {
		for (const line of [name, ...contact]) if (line) writer.madeLine(line, { style: 'Contact' });
		// Halfway down the page, less what the contact details take up.
		const down = PAGE_SIZES[page].height / 2 - INCH - (contact.length + 1) * LINE;
		writer.madeLine(order.title, { style: 'Title', above: Math.max(480, Math.round(down)) });
		if (by) writer.madeLine(by, { style: 'Author' });
		countAt = writer.out.length;
		writer.out.push('');
		// The title page is a section of its own: no running head, no number.
		writer.out.push(
			`<w:p><w:pPr><w:pStyle w:val="Contact"/>${pageSetup({ page, language: order.language })}</w:pPr></w:p>`
		);
	} else {
		countAt = writer.out.length;
		writer.out.push('');
		mark = writer.takeWaiting();
		for (const line of contact) writer.madeLine(line, { style: 'Contact' });
		writer.madeLine(order.title, {
			style: 'Title',
			above: Math.max(480, THIRD + 480 - (contact.length + 1) * LINE)
		});
		if (by) writer.madeLine(by, { style: 'Author' });
		writer.line('', { style: 'SceneBreak' });
	}

	let words = 0;
	let afterPart = false;
	for (const [i, item] of items.entries()) {
		await job.step((0.7 * i) / items.length);
		// A chapter shares the page of a part that has only a heading.
		const shares = afterPart && item.kind === 'chapter';
		if (novel && i > 0 && !shares) writer.breakPage();
		const heading = [item.label, item.title].filter(Boolean).join('\n');
		const headingAt = writer.out.length;
		if (!heading) {
			if (novel && i > 0 && item.kind === 'chapter') writer.line('', { style: 'PageTop' });
			// With no heading between them, two runs of scenes still need a break.
			else if (!novel && i > 0) writer.sceneBreak();
		}
		writer.heading(item, heading, 2, {
			style: `Heading${item.depth ? 2 : 1}`,
			above: shares ? 0 : undefined,
			drop: true
		});
		const from = writer.out.length;
		for (const piece of readPieces(item, job.notices)) {
			const base = piece.title ? 3 : 2;
			writer.enter(piece.where, base);
			writer.piece(item, piece, base, 'Heading3');
			words += countWords(plainText(piece.blocks));
			await writer.blocks(piece.blocks);
		}
		afterPart = item.kind === 'part' && writer.out.length === from && headingAt < from;
	}
	const end = cleanLine(options.endMark ?? 'END');
	if (end) writer.end(end);

	const about = `about ${roundedWords(words, form).toLocaleString('en-US')} words`;
	writer.says(novel ? about : name + about);
	const said = writer.takeWaiting();
	writer.out[countAt] = novel
		? `<w:p><w:pPr><w:pStyle w:val="Author"/></w:pPr>${said}${plainRun(about)}</w:p>`
		: // The name at the left edge and the count at the right, on one line.
			`<w:p><w:pPr><w:pStyle w:val="Contact"/><w:tabs><w:tab w:val="right" w:pos="${width}"/></w:tabs></w:pPr>${mark}${said}${plainRun(name)}<w:r><w:tab/></w:r>${plainRun(about)}</w:p>`;

	const running = `${[surname, shortTitle].filter(Boolean).join(' / ')} / `;
	const head = writer.words(running, [], order.language.direction) + PAGE_NUMBER;
	const parts = writer.parts({
		styles: stylesPart(styles(form), {
			font: FONT,
			size: SIZE,
			language: order.language,
			paragraph: '<w:widowControl w:val="0"/><w:spacing w:line="480" w:lineRule="auto"/>'
		}),
		section: pageSetup({
			page,
			language: order.language,
			edges: '<w:headerReference w:type="default" r:id="header1"/>',
			// A story's first page has none. A novel counts from the first page of its words.
			plainFirst: !novel,
			startAt: novel ? 1 : undefined
		}),
		edges: { header1: edge('hdr', 'Header', head, order.language.direction) },
		core: coreProperties({ ...order, author: byline }, job.date),
		language: order.language
	});
	const bytes = await writeZip(parts, job, 0.7);
	return {
		name: `${safeName(`${order.title} manuscript`)}.docx`,
		mime: DOCX_MIME,
		bytes,
		notices: job.notices.list()
	};
}
