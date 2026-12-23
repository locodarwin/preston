// Markdown and text files read together: each one's text, and the pictures and
// files it names, found by their paths beside it. markdown.ts makes a
// manuscript or pages of them.
import type { JSONContent } from '@tiptap/core';
import { resolvePath, type SourceFile } from './archive';
import {
	cleanText,
	Files,
	ImportError,
	isRemote,
	judgeFile,
	MAX_FILE,
	Notices,
	safeHref,
	type Pace
} from './common';
import { decodeText, isBinary } from './encoding';
import { readFrontMatter, type FrontMatter } from './frontMatter';
import type { Block } from './manuscript';
import { readMarkdown, WIKI_LINK, type MarkdownRead } from './markdownText';
import { linkMark, text, tidy } from './nodes';
import { readText } from './plainText';

/** The most one text may hold, and all of them together. */
const MAX_TEXT = 30 << 20;
const MAX_TEXTS = 200 << 20;
const MAX_FILES = 10_000;
const MAX_PICTURES = 1 << 30;

export const MARKDOWN = /\.(?:md|markdown|mdown|mkd|mdx)$/i;
export const TEXT = /\.(?:txt|text)$/i;
export const isTextPath = (path: string) => MARKDOWN.test(path) || TEXT.test(path);

export interface Doc {
	path: string;
	front: FrontMatter;
	/** Markdown, read; null for plain text. */
	read: MarkdownRead | null;
	/** Plain text's blocks. */
	lines: Block[];
}

/** Where a link to a page or file of the import leads; null when nothing here can hold it. */
export type LinkTo = (href: string) => string | null;

/** Finds files by the names a text calls them. */
class Folder {
	private readonly byName = new Map<string, SourceFile>();
	private readonly byPath = new Map<string, SourceFile>();
	constructor(files: SourceFile[]) {
		for (const f of files) {
			const path = f.path.normalize('NFC').toLowerCase();
			this.byPath.set(path, f);
			const name = path.split('/').pop()!;
			if (!this.byName.has(name)) this.byName.set(name, f);
		}
	}

	/** The file at this address from another, or, for a [[link]], of this name anywhere. */
	find(from: string, address: string, extensions = ['']): SourceFile | null {
		const wiki = address.startsWith(WIKI_LINK);
		let to = (wiki ? address.slice(WIKI_LINK.length) : address).replace(/#.*$/s, '');
		if (!wiki) to = to.replace(/\?.*$/s, '');
		if (!to.trim()) return null;
		const tries = [to];
		try {
			tries.push(decodeURIComponent(to));
		} catch {
			// Not written as an address: its name is as typed.
		}
		for (const t of tries)
			for (const extension of extensions) {
				const name = `${t.trim()}${extension}`.normalize('NFC').toLowerCase();
				const beside = resolvePath(from.normalize('NFC').toLowerCase(), name);
				const found =
					(beside === null ? undefined : this.byPath.get(beside)) ??
					(wiki ? (this.byPath.get(name) ?? this.byName.get(name.split('/').pop()!)) : undefined);
				if (found) return found;
			}
		return null;
	}
}

type Kept = { path: string; bytes: Uint8Array; mime: string; image: boolean };
type Picture = Kept | { problem: string };

export class Texts {
	readonly notices = new Notices();
	readonly files = new Files();
	readonly folder: Folder;
	private readonly pictures = new Map<string, Picture>();
	private written = 0;

	constructor(all: SourceFile[]) {
		this.folder = new Folder(all);
	}

	/** Reads the texts. Footnotes are counted through them all, or afresh in each. */
	async read(list: SourceFile[], pace: Pace, afresh = false): Promise<Doc[]> {
		if (list.length > MAX_FILES) throw new ImportError('That is more files than an import takes.');
		const docs: Doc[] = [];
		let size = 0;
		let note = 1;
		for (const [i, f] of list.entries()) {
			await pace.step(i / list.length);
			const bytes = await f.read(MAX_TEXT);
			size += bytes.length;
			if (size > MAX_TEXTS) throw new ImportError('That is more text than an import takes.');
			if (isBinary(bytes)) {
				this.notices.add('left-out', f.path, 'A file that is not text was left out.');
				continue;
			}
			const source = decodeText(bytes);
			if (TEXT.test(f.path)) {
				docs.push({
					path: f.path,
					front: { fields: [], body: '' },
					read: null,
					lines: readText(source)
				});
				continue;
			}
			const front = readFrontMatter(source);
			const own = pace.part(i / list.length, (i + 1) / list.length);
			const read = await readMarkdown(front.body, f.path, this.notices, own, note);
			if (!afresh) note += read.notes.size;
			docs.push({ path: f.path, front, read, lines: [] });
		}
		return docs;
	}

	/** Reads the pictures the texts use, and the other files they link to when `linked`. */
	async readPictures(docs: Doc[], pace: Pace, linked = false) {
		let total = 0;
		for (const [i, d] of docs.entries()) {
			const want = new Set<string>();
			const see = (n: JSONContent) => {
				if (n.type === 'image') want.add(String(n.attrs?.src ?? ''));
				if (linked)
					for (const m of n.marks ?? [])
						if (m.type === 'link') want.add(String(m.attrs?.href ?? ''));
				n.content?.forEach(see);
			};
			d.read?.blocks.forEach((b) => see(b.node));
			d.read?.notes.forEach((list) => list.forEach(see));
			for (const src of want) {
				if (isRemote(src) || /^data:/i.test(src)) continue;
				const file = this.folder.find(d.path, src);
				if (!file || this.pictures.has(file.path) || isTextPath(file.path)) continue;
				await pace.step(i / docs.length);
				const bytes = await file.read(MAX_FILE + 1).catch((err: unknown) => {
					if (err instanceof ImportError) return null;
					throw err;
				});
				if (!bytes) {
					this.pictures.set(file.path, { problem: 'is too large, so it was left out' });
					continue;
				}
				total += bytes.length;
				if (total > MAX_PICTURES)
					throw new ImportError('Those files are larger than an import takes.');
				const judged = judgeFile(bytes, file.path);
				this.pictures.set(
					file.path,
					judged.problem !== undefined
						? { problem: judged.problem }
						: { path: file.path, bytes, mime: judged.mime, image: judged.image }
				);
			}
		}
	}

	/** A body with its pictures and links pointed at what the import brings. */
	settle(n: JSONContent, from: string, page: LinkTo | null): JSONContent {
		if (n.type === 'image') return this.picture(n, from);
		if (n.type === 'text') {
			const link = n.marks?.find((m) => m.type === 'link');
			if (!link) return n;
			const to = this.address(String(link.attrs?.href ?? ''), from, page);
			const marks = n.marks!.filter((m) => m !== link);
			if (link.attrs?.title)
				this.notices.add('left-out', from, 'Words shown when pointing at a link were left out.');
			if (to) return { ...n, marks: [...marks, linkMark(to)] };
			this.notices.add('changed', from, 'Links with an address that cannot be kept are now text.');
			return text(n.text!, marks);
		}
		if (!n.content) return n;
		const content = n.content.map((c) => this.settle(c, from, page));
		return {
			...n,
			content: n.type === 'paragraph' || n.type === 'heading' ? tidy(content) : content
		};
	}

	private address(href: string, from: string, page: LinkTo | null): string | null {
		const safe = safeHref(href);
		if (safe) return safe;
		if (!href.startsWith(WIKI_LINK) && /^[a-z][a-z0-9+.-]*:/i.test(href)) return null;
		if (isRemote(href)) return safeHref(`https:${href}`);
		if (!page) return null;
		const file = this.folder.find(from, href);
		const found = file && this.pictures.get(file.path);
		return found && !('problem' in found) ? `import:${this.bring(found)}` : page(href);
	}

	private bring(p: Kept): string {
		return this.files.add(p.path, p.path, p.bytes, p.mime).name;
	}

	private picture(n: JSONContent, from: string): JSONContent {
		const src = String(n.attrs?.src ?? '');
		const alt = cleanText(String(n.attrs?.alt ?? '')).trim();
		const caption = cleanText(String(n.attrs?.caption ?? '')).trim();
		const about = caption && caption !== alt ? [alt, caption].filter(Boolean).join(': ') : alt;
		// A picture that is a link keeps it only when it leads to another site.
		const marks = n.marks?.filter(
			(m) => m.type !== 'link' || safeHref(String(m.attrs?.href ?? ''))
		);
		const made = (name: string): JSONContent => ({
			...n,
			attrs: { ...n.attrs, src: `import:${name}`, alt: alt || null },
			...(marks ? { marks } : {})
		});
		if (isRemote(src)) {
			const href = safeHref(src.startsWith('//') ? `https:${src}` : src);
			this.notices.add('changed', from, 'Pictures on other sites are now links to them.');
			return href ? text(about || href, [linkMark(href)]) : text(about || src, marks);
		}
		if (/^data:/i.test(src)) {
			const bytes = dataUrl(src);
			const judged = bytes && judgeFile(bytes, '');
			if (bytes && judged && judged.problem === undefined && judged.image) {
				const kind = judged.mime.split('/')[1].replace('svg+xml', 'svg').replace('jpeg', 'jpg');
				return made(
					this.files.add(src, `image-${++this.written}.${kind}`, bytes, judged.mime).name
				);
			}
			this.notices.add('left-out', from, 'A picture written into the text could not be read.');
			return text(about || ' ', marks);
		}
		const file = this.folder.find(from, src);
		const found = file ? this.pictures.get(file.path) : undefined;
		if (found && !('problem' in found) && found.image) return made(this.bring(found));
		const name = cleanText(src.replace(WIKI_LINK, '')).slice(0, 200) || 'picture';
		if (found && 'problem' in found)
			this.notices.add('left-out', from, `The picture ${name} ${found.problem}.`);
		else if (found)
			this.notices.add('left-out', from, `The file ${name} is not a picture that can be shown.`);
		else this.notices.add('missing', from, `The picture ${name} was not among the files.`);
		return text(about ? `${about} (${name})` : name, marks);
	}
}

function dataUrl(src: string): Uint8Array | null {
	const comma = src.indexOf(',');
	if (comma < 0 || comma > 100 || !/;base64$/i.test(src.slice(0, comma))) return null;
	if (src.length > MAX_FILE * 1.4) return null;
	try {
		const s = atob(decodeURIComponent(src.slice(comma + 1)).replace(/\s/g, ''));
		return Uint8Array.from(s, (c) => c.charCodeAt(0));
	} catch {
		return null;
	}
}
