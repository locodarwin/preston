// The files an export is made into here: a web page (or a .zip of them), a page to print, and
// a Word file. The server's own export (source.ts) is what they are made from.
import JSZip from 'jszip';
import { sniffImage } from '../import/common';
import { contents, pageOf, svgAddress, writeNote, type Places } from './html';
import { ExportError, type Job, type Made } from './job';
import { fileName } from './names';
import { readExport, type Exported, type ExportedNote } from './source';
import { DOCX_MIME, writeWord } from './word';

export type Format = 'html' | 'print' | 'word';

const PICTURE = /\.(?:png|jpe?g|gif|webp|avif|bmp|svg)$/i;
/** More than this in pictures is no page to open. */
const INSIDE = 60 << 20;

/** A picture's bytes, if they are of one, and what kind. */
async function pictureIn(from: Exported, path: string) {
	const bytes = await from.bytes(path);
	if (!bytes) return null;
	const mime = sniffImage(bytes) || (/\.avif$/i.test(path) ? 'image/avif' : '');
	return mime ? { bytes, mime } : null;
}

function base64(b: Uint8Array): string {
	let s = '';
	for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
	return btoa(s);
}

/** Pictures as addresses that hold them, for a page that is one file. */
function inside(from: Exported) {
	let room = INSIDE;
	const held = new Map<string, string | null>();
	return async (path: string) => {
		if (!held.has(path)) {
			const p = await pictureIn(from, path);
			const fits = p && p.bytes.length <= room;
			if (fits) room -= p.bytes.length;
			held.set(
				path,
				!fits
					? null
					: p.mime === 'image/svg+xml'
						? svgAddress(new TextDecoder().decode(p.bytes))
						: `data:${p.mime};base64,${base64(p.bytes)}`
			);
		}
		return held.get(path)!;
	};
}

const encoded = (path: string) => path.split('/').map(encodeURIComponent).join('/');
/** The address of a path in the export from a page in it. */
function relative(page: string, to: string): string {
	const a = page.split('/').slice(0, -1);
	const b = to.split('/');
	let same = 0;
	while (same < a.length && same < b.length - 1 && a[same] === b[same]) same++;
	return '../'.repeat(a.length - same) + encoded(b.slice(same).join('/'));
}
const pagePath = (n: ExportedNote) => n.path.replace(/\.md$/, '.html');

async function asPages(from: Exported, others: string[], job: Job): Promise<Made> {
	const zip = new JSZip();
	const { notes } = from;
	for (const [i, note] of notes.entries()) {
		job.step((0.8 * i) / notes.length);
		const page = pagePath(note);
		const file = async (path: string) => (from.has(path) ? relative(page, path) : null);
		const at: Places = { note: (to) => relative(page, pagePath(to)), file, picture: file };
		zip.file(page, pageOf(note.title, await writeNote(from, note, at, job)));
	}
	const list = contents(notes, (n) => relative('', pagePath(n)));
	// A note may be called index itself.
	const front = notes.some((n) => pagePath(n).toLowerCase() === 'index.html') ? '_index' : 'index';
	zip.file(`${front}.html`, pageOf(from.name, `<h1>${escapeName(from.name)}</h1>${list}`));
	for (const path of others)
		zip.file(path, (await from.bytes(path))!, {
			compression: PICTURE.test(path) && !/\.svg$/i.test(path) ? 'STORE' : 'DEFLATE'
		});
	const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }, (m) =>
		job.step(0.8 + m.percent / 500)
	);
	return { name: `${fileName(from.name)}, web pages.zip`, mime: 'application/zip', bytes };
}
const escapeName = (s: string) => s.replace(/[&<>]/g, (c) => `&#${c.charCodeAt(0)};`);

/** All the notes on one page, one after another. */
async function asPage(from: Exported, job: Job): Promise<string> {
	const { notes } = from;
	const picture = inside(from);
	const at: Places = { note: (to) => `#n-${to.id}`, file: async () => null, picture };
	let body = '';
	if (notes.length > 1)
		body += `<h1>${escapeName(from.name)}</h1>${contents(notes, (n) => `#n-${n.id}`)}\n`;
	for (const [i, note] of notes.entries()) {
		job.step(i / notes.length);
		body += await writeNote(from, note, at, job, `n-${note.id}`);
	}
	return pageOf(notes.length === 1 ? notes[0].title : from.name, body);
}

export async function makeFile(zip: Uint8Array, format: Format, job: Job): Promise<Made> {
	const from = await readExport(zip);
	if (!from.notes.length) throw new ExportError('There are no notes in it.');
	const name = fileName(from.notes.length === 1 ? from.notes[0].title : from.name);
	if (format === 'word')
		return {
			name: `${name}.docx`,
			mime: DOCX_MIME,
			bytes: await writeWord(from, job)
		};
	const others = from.otherFiles();
	if (format === 'html' && (from.notes.length > 1 || !others.every((p) => PICTURE.test(p))))
		return asPages(from, others, job);
	return {
		name: `${name}.html`,
		mime: 'text/html',
		bytes: new TextEncoder().encode(await asPage(from, job))
	};
}
