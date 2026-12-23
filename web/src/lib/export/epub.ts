// An EPUB 3 e-book that readers of the older kind open too: a page to each
// chapter, both tables of contents, landmarks, the cover and the pictures.
// Its accessibility metadata says only what this export knows to be true, and
// never that the book was checked against a standard: that takes a person.
import type { Book } from '../book/types';
import { safeName } from './names';
import { Job, type ExportResult, type JobOptions } from './job';
import { bookStyles, type Paragraphs } from './look';
import { readingOrder, type OrderOptions, type ReadingItem, type ReadingOrder } from './order';
import { Pictures, type Picture } from './pictures';
import { cleanLine, escapeAttr, escapeXml } from './text';
import { XhtmlWriter } from './xhtml';
import { writeZip, type ZipPart } from './zipfile';

export interface EpubOptions extends OrderOptions, JobOptions {
	/** The book's cover, where it has one. */
	cover?: boolean;
	paragraphs?: Paragraphs;
	/** An ISBN or other identifier; the book's own ID otherwise. */
	identifier?: string;
}

export const EPUB_MIME = 'application/epub+zip';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A page of the book as the package lists it. */
interface Page {
	id: string;
	path: string;
	item: ReadingItem | null;
	/** Pages with nothing to read but what is made for them stay out of a table of contents. */
	listed: boolean;
}

/** Pages that a table of contents passes over. */
const UNLISTED = ['title-page', 'contents', 'dedication', 'epigraph'];

export async function exportEpub(book: Book, options: EpubOptions = {}): Promise<ExportResult> {
	const job = new Job(options);
	const order = readingOrder(book, options, job.notices);
	const pictures = new Pictures(book, job, ['png', 'jpeg', 'gif', 'webp'], ['webp']);
	const writer = new XhtmlWriter({
		mode: 'epub',
		pictures,
		address: (picture) => `../images/${picture.name}`,
		notices: job.notices,
		order
	});

	const parts: ZipPart[] = [];
	const pages: Page[] = [];
	const cover =
		book.cover && options.cover !== false
			? await pictures.add(book.cover, order.title, 'cover')
			: null;
	if (cover) {
		pages.push({ id: 'cover', path: 'text/cover.xhtml', item: null, listed: false });
		parts.push({
			path: 'EPUB/text/cover.xhtml',
			data: page(
				order,
				order.coverName,
				`<section epub:type="cover" class="cover">\n<img src="../images/${cover.name}" alt="${escapeAttr(order.author ? `${order.title}, ${order.author}` : order.title)}"/>\n</section>\n`
			)
		});
	}
	for (const [i, item] of order.items.entries()) {
		await job.step((0.6 * i) / order.items.length);
		if (item.kind === 'contents') {
			pages.push({ id: 'nav', path: 'nav.xhtml', item, listed: false });
			continue;
		}
		const id = `page-${String(i + 1).padStart(4, '0')}`;
		const path = `text/${id}.xhtml`;
		pages.push({ id, path, item, listed: !!item.name && !UNLISTED.includes(item.role) });
		parts.push({
			path: `EPUB/${path}`,
			data: page(order, item.name || order.title, await writer.item(item, id, 1))
		});
	}
	if (!pages.some((p) => p.listed))
		for (const p of pages) p.listed = !!p.item?.name && p.id !== 'nav';

	const uid = identifier(book, options.identifier);
	const drawn = pictures.used;
	parts.unshift(
		{ path: 'mimetype', data: EPUB_MIME, stored: true },
		{ path: 'META-INF/container.xml', data: CONTAINER },
		{
			path: 'EPUB/package.opf',
			data: packageFile(order, pages, drawn, cover, uid, job.date, writer.undescribed)
		},
		{ path: 'EPUB/nav.xhtml', data: navigation(order, pages) },
		{ path: 'EPUB/toc.ncx', data: oldContents(order, pages, uid) },
		{ path: 'EPUB/styles.css', data: STYLES_FIRST + bookStyles(options.paragraphs) }
	);
	for (const picture of drawn)
		parts.push({ path: `EPUB/images/${picture.name}`, data: picture.bytes, stored: true });
	const bytes = await writeZip(parts, job, 0.6);
	return {
		name: `${safeName(order.title)}.epub`,
		mime: EPUB_MIME,
		bytes,
		notices: job.notices.list()
	};
}

const CONTAINER = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles>
<rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/>
</rootfiles>
</container>
`;

const STYLES_FIRST = `.cover { text-align: center; margin: 0; }
.cover img { max-width: 100%; max-height: 100vh; }
nav ol { list-style: none; padding-inline-start: 1.2em; }
nav li { margin: 0.4em 0; }
`;

function identifier(book: Book, given?: string): string {
	const own = cleanLine(given);
	const isbn = own.replace(/^(urn:)?isbn:?\s*/i, '').replace(/[-\s]/g, '');
	if (/^(\d{13}|\d{9}[\dX])$/i.test(isbn)) return `urn:isbn:${isbn.toUpperCase()}`;
	if (own) return own;
	const id = cleanLine(book.id);
	return UUID.test(id)
		? `urn:uuid:${id.toLowerCase()}`
		: `preston:${encodeURIComponent(id) || 'book'}`;
}

const rootAttrs = ({ language }: ReadingOrder) =>
	`xml:lang="${language.tag}" lang="${language.tag}"${language.direction === 'rtl' ? ' dir="rtl"' : ''}`;

function page(order: ReadingOrder, title: string, body: string, at = '../'): string {
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" ${rootAttrs(order)}>
<head>
<meta charset="UTF-8"/>
<title>${escapeXml(title)}</title>
<link rel="stylesheet" type="text/css" href="${at}styles.css"/>
</head>
<body>
${body}</body>
</html>
`;
}

interface Entry {
	page: Page;
	inside: Entry[];
}

/** The listed pages as a tree: chapters inside their parts. */
function outline(pages: Page[]): Entry[] {
	const top: Entry[] = [];
	const open: { depth: number; entry: Entry }[] = [];
	for (const p of pages) {
		if (!p.listed || !p.item) continue;
		const entry: Entry = { page: p, inside: [] };
		while (open.length && open[open.length - 1].depth >= p.item.depth) open.pop();
		(open[open.length - 1]?.entry.inside ?? top).push(entry);
		open.push({ depth: p.item.depth, entry });
	}
	return top;
}

function navigation(order: ReadingOrder, pages: Page[]): string {
	const list = (entries: Entry[]): string =>
		`<ol>\n${entries
			.map(
				({ page: p, inside }) =>
					`<li><a href="${p.path}">${escapeXml(p.item!.name)}</a>${inside.length ? `\n${list(inside)}` : ''}</li>\n`
			)
			.join('')}</ol>\n`;
	const at = (type: string, p: Page | undefined, name: string) =>
		p ? `<li><a epub:type="${type}" href="${p.path}">${escapeXml(name)}</a></li>\n` : '';
	const title = pages.find((p) => p.item?.kind === 'title-page');
	const start = pages.find((p) => p.item?.place === 'body');
	const landmarks = [
		at(
			'cover',
			pages.find((p) => p.id === 'cover'),
			order.coverName
		),
		at('titlepage', title, title?.item?.name ?? ''),
		`<li><a epub:type="toc" href="nav.xhtml">${escapeXml(order.contentsName)}</a></li>\n`,
		at('bodymatter', start, start?.item?.name || order.title)
	].join('');
	return page(
		order,
		order.contentsName,
		`<nav epub:type="toc" role="doc-toc" id="toc">
<h1 id="toc-heading" class="heading">${escapeXml(order.contentsName)}</h1>
${list(outline(pages))}</nav>
<nav epub:type="landmarks" id="landmarks" hidden="hidden">
<ol>
${landmarks}</ol>
</nav>
`,
		''
	);
}

/** The table of contents that EPUB 2 readers look for. */
function oldContents(order: ReadingOrder, pages: Page[], uid: string): string {
	let count = 0;
	let deepest = 1;
	const points = (entries: Entry[], depth: number): string => {
		deepest = Math.max(deepest, depth);
		return entries
			.map(({ page: p, inside }) => {
				const n = ++count;
				return `<navPoint id="point-${n}" playOrder="${n}">\n<navLabel><text>${escapeXml(p.item!.name)}</text></navLabel>\n<content src="${p.path}"/>\n${points(inside, depth + 1)}</navPoint>\n`;
			})
			.join('');
	};
	const map = points(outline(pages), 1);
	return `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1" xml:lang="${order.language.tag}">
<head>
<meta name="dtb:uid" content="${escapeAttr(uid)}"/>
<meta name="dtb:depth" content="${deepest}"/>
<meta name="dtb:totalPageCount" content="0"/>
<meta name="dtb:maxPageNumber" content="0"/>
</head>
<docTitle><text>${escapeXml(order.title)}</text></docTitle>
<navMap>
${map}</navMap>
</ncx>
`;
}

/** What can be said of the book for people who read in other ways, and no more. */
function accessibility(drawn: Picture[], cover: Picture | null, undescribed: number): string {
	const inText = drawn.filter((p) => p !== cover);
	const features = [
		'structuralNavigation',
		'tableOfContents',
		'readingOrder',
		'displayTransformability'
	];
	if (inText.length && !undescribed) features.push('alternativeText');
	// Nothing else in the file moves or makes a sound.
	const hazard = drawn.some((p) => p.moves) ? 'unknown' : 'none';
	const summary = [
		'The text can be resized and restyled, and headings and a table of contents lead through it.',
		!inText.length
			? drawn.length
				? 'The cover is the only picture.'
				: 'It has no pictures.'
			: undescribed
				? 'Some pictures have no description.'
				: 'Every picture has a description.'
	].join(' ');
	const say = (name: string, value: string) => `<meta property="schema:${name}">${value}</meta>\n`;
	return [
		say('accessMode', 'textual'),
		drawn.length ? say('accessMode', 'visual') : '',
		say('accessModeSufficient', undescribed ? 'textual,visual' : 'textual'),
		...features.map((f) => say('accessibilityFeature', f)),
		say('accessibilityHazard', hazard),
		// In English, whatever the book is in.
		`<meta property="schema:accessibilitySummary" xml:lang="en">${summary}</meta>\n`
	].join('');
}

function packageFile(
	order: ReadingOrder,
	pages: Page[],
	drawn: Picture[],
	cover: Picture | null,
	uid: string,
	date: Date,
	undescribed: number
): string {
	const { language, title, subtitle, author, description, series } = order;
	const meta: string[] = [
		`<dc:identifier id="book-id">${escapeXml(uid)}</dc:identifier>\n`,
		`<dc:title id="title">${escapeXml(title)}</dc:title>\n`,
		`<meta refines="#title" property="title-type">main</meta>\n`,
		`<meta refines="#title" property="display-seq">1</meta>\n`
	];
	if (subtitle)
		meta.push(
			`<dc:title id="subtitle">${escapeXml(subtitle)}</dc:title>\n`,
			`<meta refines="#subtitle" property="title-type">subtitle</meta>\n`,
			`<meta refines="#subtitle" property="display-seq">2</meta>\n`
		);
	if (author)
		meta.push(
			`<dc:creator id="author">${escapeXml(author)}</dc:creator>\n`,
			`<meta refines="#author" property="role" scheme="marc:relators">aut</meta>\n`
		);
	meta.push(`<dc:language>${language.tag}</dc:language>\n`);
	if (description) meta.push(`<dc:description>${escapeXml(description)}</dc:description>\n`);
	if (series) {
		meta.push(
			`<meta property="belongs-to-collection" id="series">${escapeXml(series.name)}</meta>\n`,
			`<meta refines="#series" property="collection-type">series</meta>\n`
		);
		// Only whole numbers with points between them may stand here.
		if (/^\d+(\.\d+)*$/.test(series.number))
			meta.push(`<meta refines="#series" property="group-position">${series.number}</meta>\n`);
	}
	// To the second, as the standard has it; a year past 9999 has more digits.
	const modified = date.toISOString().replace(/\.\d+Z$/, 'Z');
	meta.push(`<meta property="dcterms:modified">${modified}</meta>\n`);
	meta.push(accessibility(drawn, cover, undescribed));
	if (cover) meta.push(`<meta name="cover" content="cover-image"/>\n`);

	const manifest = [
		'<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>\n',
		'<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>\n',
		'<item id="styles" href="styles.css" media-type="text/css"/>\n',
		...pages
			.filter((p) => p.id !== 'nav')
			.map((p) => `<item id="${p.id}" href="${p.path}" media-type="application/xhtml+xml"/>\n`),
		...drawn.map(
			(p, i) =>
				`<item id="${p === cover ? 'cover-image' : `picture-${i + 1}`}" href="images/${p.name}" media-type="${p.mime}"${p === cover ? ' properties="cover-image"' : ''}/>\n`
		)
	];
	const rtl = language.direction === 'rtl' ? ' page-progression-direction="rtl"' : '';
	const start = pages.find((p) => p.item?.place === 'body');
	const guide = [
		cover &&
			`<reference type="cover" title="${escapeAttr(order.coverName)}" href="text/cover.xhtml"/>\n`,
		`<reference type="toc" title="${escapeAttr(order.contentsName)}" href="nav.xhtml"/>\n`,
		start &&
			`<reference type="text" title="${escapeAttr(start.item!.name || title)}" href="${start.path}"/>\n`
	].filter(Boolean);
	return `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" xml:lang="${language.tag}"${language.direction === 'rtl' ? ' dir="rtl"' : ''}>
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
${meta.join('')}</metadata>
<manifest>
${manifest.join('')}</manifest>
<spine toc="ncx"${rtl}>
${pages.map((p) => `<itemref idref="${p.id}"/>\n`).join('')}</spine>
<guide>
${guide.join('')}</guide>
</package>
`;
}
