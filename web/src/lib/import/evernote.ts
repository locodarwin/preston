// Evernote's export, an .enex file for a notebook: XML with each note as a page of its own and
// its files as text. One may be larger than a string can be, so each note is read by itself.
import type { SourceFile } from './archive';
import { ImportError, type Pace } from './common';
import { addressOf, escapeHtml, Folder, type Source } from './folder';
import { unescapeHtml } from './html';
import { md5 } from './md5';

const LARGEST = 500 << 20;
const EXTENSIONS: Record<string, string> = {
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/gif': 'gif',
	'image/webp': 'webp',
	'image/svg+xml': 'svg',
	'application/pdf': 'pdf',
	'audio/wav': 'wav',
	'audio/mpeg': 'mp3',
	'audio/amr': 'amr',
	'text/plain': 'txt'
};

/** Where some letters are in bytes. */
function find(bytes: Uint8Array, letters: string, from: number): number {
	const codes = Array.from(letters, (c) => c.charCodeAt(0));
	for (let i = bytes.indexOf(codes[0], from); i >= 0; i = bytes.indexOf(codes[0], i + 1))
		if (codes.every((c, k) => bytes[i + k] === c)) return i;
	return -1;
}

/** What is between a tag and its end, for each there is. */
function* all(xml: string, tag: string): Generator<string> {
	const open = new RegExp(`<${tag}(?:\\s[^>]{0,500})?(/?)>`, 'g');
	for (let m = open.exec(xml); m; m = open.exec(xml)) {
		if (m[1]) continue;
		const end = xml.indexOf(`</${tag}>`, open.lastIndex);
		if (end < 0) return;
		yield xml.slice(open.lastIndex, end);
		open.lastIndex = end;
	}
}
/** A text without the elements of one kind. */
function without(xml: string, tag: string): string {
	const open = new RegExp(`<${tag}(?=[\\s>])`, 'gi');
	const close = new RegExp(`</${tag}>`, 'gi');
	let out = '';
	let at = 0;
	for (let m = open.exec(xml); m; m = open.exec(xml)) {
		out += xml.slice(at, m.index);
		close.lastIndex = m.index;
		at = close.exec(xml) ? close.lastIndex : xml.length;
		open.lastIndex = at;
	}
	return out + xml.slice(at);
}
const first = (xml: string, tag: string) => {
	for (const s of all(xml, tag)) return unescapeHtml(s).trim();
	return '';
};

function decode(base64: string): Uint8Array {
	try {
		const s = atob(base64.replace(/\s+/g, ''));
		const out = new Uint8Array(s.length);
		for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
		return out;
	} catch {
		return new Uint8Array();
	}
}

/** 20260131T093000Z, as Evernote writes it. */
const time = (s: string) =>
	/^\d{8}T\d{6}Z$/.test(s)
		? s.replace(/(....)(..)(..)T(..)(..)(..)Z/, '$1-$2-$3T$4:$5:$6Z')
		: undefined;

export async function readEvernote(files: SourceFile[], pace: Pace): Promise<Source> {
	const out = new Folder();
	const exports = files.filter((f) => /\.enex$/i.test(f.path));
	out.notices.add(
		'left-out',
		'',
		'Files beside the Evernote export were left out.',
		files.length - exports.length
	);
	for (const [k, f] of exports.entries()) {
		const place = out.free(
			'',
			f.path
				.split('/')
				.pop()!
				.replace(/\.enex$/i, ''),
			''
		);
		const bytes = await f.read(LARGEST);
		if (find(bytes.subarray(0, 4000), '<en-export', 0) < 0)
			throw new ImportError(`${f.path.split('/').pop()} is no export from Evernote.`);
		let at = 0;
		let order = 0;
		for (;;) {
			await pace.step((k + at / bytes.length) / exports.length);
			const from = find(bytes, '<note>', at);
			if (from < 0) break;
			const end = find(bytes, '</note>', from);
			if (end < 0) {
				out.notices.add('missing', place, 'The file ends in the middle of a note.');
				break;
			}
			at = end + 7;
			note(out, place, new TextDecoder().decode(bytes.subarray(from + 6, end)), ++order);
		}
	}
	return {
		name:
			exports.length === 1
				? exports[0].path
						.split('/')
						.pop()!
						.replace(/\.enex$/i, '')
				: 'Evernote',
		files: out.files,
		about: out.about,
		places: true,
		named: true,
		notices: out.notices
	};
}

function note(out: Folder, place: string, xml: string, order: number) {
	const begin = xml.indexOf('<content>');
	const end = xml.indexOf('</content>', begin);
	let content = begin < 0 || end < 0 ? '' : xml.slice(begin + 9, end).trim();
	// The rest without the text, which may have anything in it.
	const rest = begin < 0 || end < 0 ? xml : xml.slice(0, begin) + xml.slice(end);
	content = content.startsWith('<![CDATA[')
		? content
				.slice(9)
				.replace(/\]\]>$/, '')
				.replace(/\]\]\]\]><!\[CDATA\[>/g, ']]>')
		: unescapeHtml(content);
	const head = without(rest, 'resource');
	const title = first(head, 'title');
	const path = out.free(place, `${String(order).padStart(5, '0')} ${title}`, '.html');
	const dir = path.replace(/\.html$/, '.files');

	const held = new Map<string, { path: string; name: string; isPicture: boolean }>();
	for (const r of all(rest, 'resource')) {
		const bytes = decode([...all(r, 'data')][0] ?? '');
		if (!bytes.length) {
			out.notices.add('missing', title, 'A file in it is empty or damaged.');
			continue;
		}
		const mime = first(r, 'mime');
		const kind = EXTENSIONS[mime] ?? (/\/([a-z0-9]{2,5})$/.exec(mime)?.[1] || 'bin');
		const name = first(r, 'file-name') || `${mime.startsWith('image/') ? 'image' : 'file'}.${kind}`;
		const [, stem, ending] = /^(.*?)(\.\w{1,8})?$/s.exec(name)!;
		const at = out.free(dir, stem, ending ?? `.${kind}`);
		out.add(at, bytes);
		held.set(md5(bytes), { path: at, name, isPicture: mime.startsWith('image/') });
	}
	const shown = new Set<string>();
	const body = content.replace(/<en-media\b[^>]{0,2000}>/gi, (tag) => {
		const hash = /\bhash\s*=\s*["']([0-9a-f]{32})["']/i.exec(tag)?.[1].toLowerCase() ?? '';
		const file = held.get(hash);
		if (!file) {
			out.notices.add('missing', title, 'A picture or file in it was not in the export.');
			return '';
		}
		shown.add(file.path);
		const to = addressOf(file.path);
		return file.isPicture ? `<img src="${to}">` : `<a href="${to}">${escapeHtml(file.name)}</a>`;
	});
	if (/<en-crypt\b/i.test(body))
		out.notices.add(
			'left-out',
			title,
			'Text that Evernote encrypted can’t be read. Decrypt it there first.'
		);
	let tasks = '';
	for (const t of all(head, 'task'))
		tasks += `<li><input type="checkbox"${first(t, 'taskStatus') === 'completed' ? ' checked' : ''}>${escapeHtml(first(t, 'title'))}</li>`;
	const source = first(head, 'source-url');
	out.add(
		path,
		without(body, 'en-crypt') +
			(tasks && `<ul>${tasks}</ul>`) +
			(/^https?:/i.test(source)
				? `<p><a href="${escapeHtml(source)}">${escapeHtml(source)}</a></p>`
				: '')
	);
	out.about.set(path, {
		title,
		tags: [...all(head, 'tag')].map(unescapeHtml),
		made: time(first(head, 'created')),
		changed: time(first(head, 'updated')) ?? time(first(head, 'created')),
		attached: [...held.values()].filter((f) => !shown.has(f.path)).map((f) => f.path)
	});
}
