// What every import shares: its errors, how it reports progress and stops,
// the notices it leaves for the person, the names its files go by and which
// addresses it lets a link keep. Everything here runs in a page or a worker.
import type { BookFile, Notice } from '../book/types';

/** An import that could not be done, with a message for people. */
export class ImportError extends Error {}

export interface ImportOptions {
	signal?: AbortSignal;
	/** How far along the import is, from 0 to 1. */
	onProgress?: (fraction: number) => void;
}

/** For writing in a file of another kind, which word processors open. */
export const SAVE_AS_WORD =
	'That kind of file can’t be imported. Open it in a word processor, save it as a Word document (.docx), and import that.';

/** The longest title a section or page takes (syncer/entities.go). */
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

/** Whether an SVG holds something that runs, loads or expands: it is left out. */
function unsafeSvg(b: Uint8Array): boolean {
	const s = new TextDecoder().decode(b);
	return (
		/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet|<(?:[\w-]+:)?(?:script|foreignObject|iframe|embed|object)\b/i.test(
			s
		) ||
		/[\s"'/]on[a-z]+\s*=/i.test(s) ||
		/(?:javascript|vbscript)\s*:/i.test(s) ||
		/(?:href|src)\s*=\s*["']?\s*(?:https?:|\/\/)/i.test(s) ||
		/url\(\s*["']?\s*(?:https?:|\/\/)|@import/i.test(s)
	);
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
	readonly list: BookFile[] = [];
	private readonly taken = new Set<string>();
	private readonly bySource = new Map<string, BookFile>();

	/** The file already brought from this place in the source, if it was. */
	from(source: string): BookFile | undefined {
		return this.bySource.get(source);
	}

	/**
	 * Takes a file under a plain name: its last part, without characters that
	 * mean something in an address or in Markdown.
	 */
	add(source: string, name: string, bytes: Uint8Array, mime: string): BookFile {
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
		for (let n = 2; this.taken.has(unique.toLowerCase()); n++) unique = `${stem}-${n}${ext}`;
		this.taken.add(unique.toLowerCase());
		const file = { name: unique, mime, bytes };
		this.list.push(file);
		this.bySource.set(source, file);
		return file;
	}
}

/** Why a file cannot come along, or its type when it can. */
export function judgeFile(
	bytes: Uint8Array,
	name: string
): { mime: string; image: boolean; problem?: undefined } | { problem: string } {
	if (bytes.length > MAX_FILE) return { problem: 'is larger than 25 MB, so it was left out' };
	const image = sniffImage(bytes);
	if (image === 'image/svg+xml' && unsafeSvg(bytes))
		return { problem: 'holds scripts or outside links, so it was left out' };
	if (image) return { mime: image, image: true };
	const ext = /\.(\w+)$/.exec(name)?.[1].toLowerCase() ?? '';
	return { mime: TYPES[ext] ?? 'application/octet-stream', image: false };
}
