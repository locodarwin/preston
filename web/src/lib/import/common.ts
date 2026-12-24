// What every import shares: its errors, how it reports progress and stops,
// the notices it leaves for the person, the names its files go by and which
// addresses it lets a link keep. Everything here runs in a page or a worker.
import { cleanSvg } from '../drawing/svg/clean';
import { SvgError } from '../drawing/svg/xml';
import type { ImportedFile, Notice } from './types';

/** An import that could not be done, with a message for people. */
export class ImportError extends Error {}

export interface ImportOptions {
	signal?: AbortSignal;
	/** How far along the import is, from 0 to 1. */
	onProgress?: (fraction: number) => void;
}

/** The longest title a note takes (syncer/entities.go). */
export const MAX_TITLE = 200;
/** The largest file the server takes (httpapi.MaxUpload). */
export const MAX_FILE = 25 * 1024 * 1024;

/**
 * Lets the page breathe during a long import: `step` gives the browser a turn
 * every few hundredths of a second, reports progress, and throws when the
 * import was stopped.
 */
export class Pace {
	private last = performance.now();
	constructor(private readonly options: ImportOptions = {}) {}

	/** A pace for a share of this one's progress. */
	part(from: number, to: number): Pace {
		const { signal, onProgress } = this.options;
		return new Pace({ signal, onProgress: (f) => onProgress?.(from + (to - from) * f) });
	}

	async step(fraction?: number): Promise<void> {
		this.options.signal?.throwIfAborted();
		if (performance.now() - this.last < 30) return;
		if (fraction !== undefined) this.options.onProgress?.(Math.min(1, Math.max(0, fraction)));
		await new Promise((r) => setTimeout(r));
		this.last = performance.now();
		this.options.signal?.throwIfAborted();
	}

	done() {
		this.options.signal?.throwIfAborted();
		this.options.onProgress?.(1);
	}
}

/** The notices of one import; the same one twice is one with a count. */
export class Notices {
	private readonly all = new Map<string, Notice>();

	add(kind: Notice['kind'], where: string, message: string, count = 1) {
		if (count <= 0) return;
		const key = `${kind}\n${where}\n${message}`;
		const n = this.all.get(key);
		if (n) n.count += count;
		else this.all.set(key, { kind, where, message, count });
	}

	list(): Notice[] {
		return [...this.all.values()];
	}
}

// Characters no text holds: controls (but tab and line breaks) and halves of
// a pair, which would not survive being stored.
// eslint-disable-next-line no-control-regex
const CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufffe\uffff]/g;
export const cleanText = (s: string) => s.replace(CONTROLS, '').replace(/\p{Cs}/gu, '\ufffd');

const SAFE = /^(?:https?|ftps?|mailto|tel):/i;

/** An outside address a link may keep, or null: never javascript:, data:, file: and the like. */
export function safeHref(href: string): string | null {
	const s = href.trim();
	// Browsers skip tabs and line breaks inside an address, so one may hide its scheme.
	// eslint-disable-next-line no-control-regex
	if (/[\u0000-\u001f\u007f]/.test(s) || s.length > 4000) return null;
	return SAFE.test(s) ? s : null;
}

/** Whether an address is of a picture or file somewhere else on the web. */
export const isRemote = (src: string) => /^(?:https?:|ftps?:)?\/\//i.test(src.trim());

const ascii = (b: Uint8Array, at: number, s: string) =>
	b.length >= at + s.length && [...s].every((c, i) => b[at + i] === c.charCodeAt(0));

/** What a file is by its first bytes, for pictures; '' when it is not one known here. */
export function sniffImage(b: Uint8Array): string {
	if (ascii(b, 0, '\x89PNG\r\n')) return 'image/png';
	if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
	if (ascii(b, 0, 'GIF87a') || ascii(b, 0, 'GIF89a')) return 'image/gif';
	if (ascii(b, 0, 'RIFF') && ascii(b, 8, 'WEBP')) return 'image/webp';
	const head = new TextDecoder().decode(b.subarray(0, 1000));
	if (/^\ufeff?\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(head))
		return 'image/svg+xml';
	return '';
}

/** An SVG with only what draws in it, or null for one that can't be read. */
function cleaned(b: Uint8Array): Uint8Array | null {
	try {
		return new TextEncoder().encode(cleanSvg(new TextDecoder().decode(b)));
	} catch (err) {
		if (err instanceof SvgError || err instanceof RangeError) return null;
		throw err;
	}
}

const TYPES: Record<string, string> = {
	pdf: 'application/pdf',
	txt: 'text/plain',
	md: 'text/markdown',
	csv: 'text/csv',
	zip: 'application/zip',
	doc: 'application/msword',
	docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
	xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
	pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
	odt: 'application/vnd.oasis.opendocument.text',
	mp3: 'audio/mpeg',
	ogg: 'audio/ogg',
	wav: 'audio/wav',
	mp4: 'video/mp4',
	webm: 'video/webm'
};

/** The pictures and files an import brings, each under a name of its own. */
export class Files {
	readonly list: ImportedFile[] = [];
	private readonly taken = new Set<string>();
	/** The last number each name was given, so that many of one name take no longer. */
	private readonly called = new Map<string, number>();
	private readonly bySource = new Map<string, ImportedFile>();

	/** The file already brought from this place in the source, if it was. */
	from(source: string): ImportedFile | undefined {
		return this.bySource.get(source);
	}

	has(name: string): boolean {
		return this.taken.has(name.toLowerCase());
	}

	/**
	 * Takes a file under a plain name: its last part, without characters that
	 * mean something in an address or in Markdown.
	 */
	add(source: string, name: string, bytes: Uint8Array, mime: string): ImportedFile {
		const had = this.bySource.get(source);
		if (had) return had;
		const plain =
			cleanText(name.split(/[\\/:]/).pop() ?? '')
				.normalize('NFC')
				.replace(/[\s()<>[\]{}"'`\\%#?&|*]+/g, '-')
				.replace(/^[.-]+/, '')
				.slice(-120) || 'file';
		const dot = plain.lastIndexOf('.');
		const [stem, ext] = dot > 0 ? [plain.slice(0, dot), plain.slice(dot)] : [plain, ''];
		let unique = plain;
		let n = this.called.get(plain.toLowerCase()) ?? 1;
		while (this.taken.has(unique.toLowerCase())) unique = `${stem}-${++n}${ext}`;
		this.called.set(plain.toLowerCase(), n);
		this.taken.add(unique.toLowerCase());
		const file = { name: unique, mime, bytes };
		this.list.push(file);
		this.bySource.set(source, file);
		return file;
	}
}

/** A file as it can come along, or why it cannot. */
export type Judged =
	{ bytes: Uint8Array; mime: string; image: boolean; problem?: undefined } | { problem: string };

export function judgeFile(bytes: Uint8Array, name: string): Judged {
	if (bytes.length > MAX_FILE) return { problem: 'is larger than 25 MB, so it was left out' };
	const mime = sniffImage(bytes);
	if (mime === 'image/svg+xml') {
		const svg = cleaned(bytes);
		return svg
			? { bytes: svg, mime, image: true }
			: { problem: 'is an SVG that could not be read, so it was left out' };
	}
	return { bytes, mime: mime || typeOf(name), image: !!mime };
}

/** What a file is by its name. */
export const typeOf = (name: string) =>
	TYPES[/\.(\w+)$/.exec(name)?.[1].toLowerCase() ?? ''] ?? 'application/octet-stream';
