// The whole book as one web page with its pictures inside it. It loads
// nothing: a policy in the page itself holds a browser to that.
import type { Book } from '../book/types';
import { Job, type ExportResult, type JobOptions } from './job';
import { bookStyles, type Paragraphs } from './look';
import { safeName } from './names';
import { readingOrder, type OrderOptions, type ReadingItem } from './order';
import { Pictures } from './pictures';
import { escapeAttr, escapeXml } from './text';
import { XhtmlWriter } from './xhtml';

export interface HtmlOptions extends OrderOptions, JobOptions {
	cover?: boolean;
	paragraphs?: Paragraphs;
}

export const HTML_MIME = 'text/html';

const PAGE_STYLES = `:root { color-scheme: light dark; }
body { max-width: 38rem; margin: 0 auto; padding: 2rem 1.25rem 6rem; font: 1.125rem/1.6 Georgia, serif; }
section { margin-top: 4rem; }
.cover { text-align: center; margin: 0; }
nav ul { list-style: none; padding-inline-start: 1.2em; }
nav li { margin: 0.4em 0; }
.columns { display: grid; gap: 1.5rem; }
@media (min-width: 40rem) {
.columns-1-1 { grid-template-columns: 1fr 1fr; }
.columns-2-1 { grid-template-columns: 2fr 1fr; }
.columns-1-2 { grid-template-columns: 1fr 2fr; }
.columns-1-1-1 { grid-template-columns: 1fr 1fr 1fr; }
}
@media print { section { break-before: page; } }
`;

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const CODES = new TextEncoder().encode(BASE64);

/** Bytes as base64, as bytes, so that a large picture is never one long string. */
export function base64(from: Uint8Array): Uint8Array {
	const out = new Uint8Array(Math.ceil(from.length / 3) * 4);
	let at = 0;
	for (let i = 0; i < from.length; i += 3) {
		const left = from.length - i;
		const n = (from[i] << 16) | ((from[i + 1] ?? 0) << 8) | (from[i + 2] ?? 0);
		out[at++] = CODES[n >> 18];
		out[at++] = CODES[(n >> 12) & 63];
		out[at++] = left > 1 ? CODES[(n >> 6) & 63] : 61;
		out[at++] = left > 2 ? CODES[n & 63] : 61;
	}
	return out;
}

export async function exportHtml(book: Book, options: HtmlOptions = {}): Promise<ExportResult> {
	const job = new Job(options);
	const order = readingOrder(book, options, job.notices);
	const pictures = new Pictures(book, job, ['png', 'jpeg', 'gif', 'webp', 'avif']);
	const encoder = new TextEncoder();
	const chunks: Uint8Array[] = [];
	const write = (text: string) => chunks.push(encoder.encode(text));
	// A picture's place while the words are written; its bytes go in after.
	const mark = '\u0001';
	const writer = new XhtmlWriter({
		mode: 'html',
		pictures,
		address: (picture) => `${mark}${picture.name}${mark}`,
		notices: job.notices,
		order
	});
	const encoded = new Map<string, Uint8Array>();
	const put = (html: string) => {
		// Nothing a book holds can carry the mark: control characters are taken out of its text.
		for (const [i, piece] of html.split(mark).entries()) {
			if (i % 2 === 0) {
				write(piece);
				continue;
			}
			const picture = pictures.used.find((p) => p.name === piece)!;
			let data = encoded.get(piece);
			if (!data) encoded.set(piece, (data = base64(picture.bytes)));
			write(`data:${picture.mime};base64,`);
			chunks.push(data);
		}
	};

	const { language, title, author, description } = order;
	write(`<!DOCTYPE html>
<html lang="${language.tag}"${language.direction === 'rtl' ? ' dir="rtl"' : ''}>
<head>
<meta charset="UTF-8"/>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<meta name="referrer" content="no-referrer"/>
<title>${escapeXml(title)}</title>
${author ? `<meta name="author" content="${escapeAttr(author)}"/>\n` : ''}${description ? `<meta name="description" content="${escapeAttr(description)}"/>\n` : ''}<style>
${bookStyles(options.paragraphs)}${PAGE_STYLES}</style>
</head>
<body>
`);
	if (book.cover && options.cover !== false) {
		const cover = await pictures.add(book.cover, title, 'cover');
		if (cover)
			put(
				`<section class="cover">\n<img src="${mark}${cover.name}${mark}" alt="${escapeAttr(author ? `${title}, ${author}` : title)}"/>\n</section>\n`
			);
	}
	write('<main>\n');
	for (const [i, item] of order.items.entries()) {
		await job.step(i / order.items.length);
		const id = pageId(i);
		if (item.kind === 'contents') {
			write(contents(order.items, item, id));
			continue;
		}
		const level = item.kind === 'title-page' ? 1 : Math.min(6, 2 + item.depth);
		put(await writer.item(item, id, level));
	}
	write('</main>\n</body>\n</html>\n');
	const size = chunks.reduce((sum, c) => sum + c.length, 0);
	const bytes = new Uint8Array(size);
	let at = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, at);
		at += chunk.length;
	}
	await job.step(1);
	return { name: `${safeName(title)}.html`, mime: HTML_MIME, bytes, notices: job.notices.list() };
}

const pageId = (i: number) => `page-${i + 1}`;

function contents(items: ReadingItem[], own: ReadingItem, id: string): string {
	const out = [
		`<nav id="${id}" aria-labelledby="${id}-heading">\n<h2 id="${id}-heading" class="heading">${escapeXml(own.title)}</h2>\n<ul>\n`
	];
	let depth = -1;
	for (const [i, item] of items.entries()) {
		if (!item.name || ['title-page', 'contents', 'dedication', 'epigraph'].includes(item.role))
			continue;
		// An entry goes inside the one before it when it is deeper, by one list at most.
		const to = Math.min(item.depth, depth + 1);
		if (depth >= 0)
			out.push(to > depth ? '\n<ul>\n' : '</li>\n' + '</ul>\n</li>\n'.repeat(depth - to));
		out.push(`<li><a href="#${pageId(i)}">${escapeXml(item.name)}</a>`);
		depth = to;
	}
	if (depth >= 0) out.push('</li>\n' + '</ul>\n</li>\n'.repeat(depth));
	else return '';
	out.push('</ul>\n</nav>\n');
	return out.join('');
}
