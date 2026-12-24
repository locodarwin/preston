// The files an import is given: a zip, or files and folders picked by hand,
// as one list of paths to read from. A zip is untrusted: how many files it
// has, how much they inflate to and where their paths point are all limited.
import { inflate, readZip, ZipError, type Entry } from './zip';
import { ImportError } from './common';

export interface SourceFile {
	/** Its place, with / between folders and nothing before the first. */
	path: string;
	size: number;
	read: (limit?: number) => Promise<Uint8Array>;
}

export const MAX_ARCHIVE = 500 << 20;
export const MAX_ENTRIES = 20_000;
/** All a zip's files may inflate to: sixteen times the zip, within these. */
const INFLATION = 16;
const MIN_INFLATED = 128 << 20;
const MAX_INFLATED = 1 << 30;
/** One file may inflate this many times over, once past a size that does no harm. */
const RATIO = 200;
const HARMLESS = 8 << 20;

const TOO_LARGE = 'That file is larger than an import takes.';

function why(err: unknown, unreadable: string): never {
	if (!(err instanceof ZipError)) throw err;
	if (err.reason === 'password')
		throw new ImportError('That file has a password, so it cannot be read.');
	if (err.reason === 'large') throw new ImportError(TOO_LARGE);
	throw new ImportError(unreadable);
}

/**
 * A path as this app writes them, or null for one that points outside the
 * folder it came in: absolute, on a drive, or with a step up.
 */
export function cleanPath(path: string): string | null {
	const p = path.replace(/\\/g, '/');
	if (p.startsWith('/') || /^[a-z]:/i.test(p) || p.includes('\0')) return null;
	const parts = p.split('/').filter((s) => s !== '' && s !== '.');
	return parts.includes('..') || !parts.length ? null : parts.join('/');
}

/** What systems leave in folders and zips, which nobody wrote. */
const JUNK =
	/(?:^|\/)(?:__MACOSX|\.git|\.svn|\.obsidian|\.trash)\/|(?:^|\/)(?:\._[^/]*|\.DS_Store|Thumbs\.db|desktop\.ini)$/i;

export function openZip(
	bytes: Uint8Array,
	unreadable = 'That file could not be read as a zip.'
): SourceFile[] {
	if (bytes.length > MAX_ARCHIVE) throw new ImportError(TOO_LARGE);
	let zip: Map<string, Entry>;
	try {
		zip = readZip(bytes);
	} catch (err) {
		if (err instanceof RangeError) throw new ImportError(unreadable);
		why(err, unreadable);
	}
	if (zip.size > MAX_ENTRIES)
		throw new ImportError('That file holds more files than an import takes.');
	const budget = Math.min(MAX_INFLATED, Math.max(MIN_INFLATED, INFLATION * bytes.length));
	let inflated = 0;
	const out: SourceFile[] = [];
	const seen = new Set<string>();
	for (const [name, e] of zip) {
		if (/[\\/]$/.test(name)) continue;
		const path = cleanPath(name);
		if (path === null)
			throw new ImportError('That file has paths that lead outside it, so it was not opened.');
		if (JUNK.test(path) || seen.has(path)) continue;
		seen.add(path);
		out.push({
			path,
			size: e.unpacked,
			read: async (limit = MAX_ARCHIVE) => {
				const most = Math.min(limit, budget - inflated, Math.max(HARMLESS, e.size * RATIO));
				try {
					const b = await inflate(bytes, e, most);
					inflated += b.length;
					return b;
				} catch (err) {
					why(err, unreadable);
				}
			}
		});
	}
	return out;
}

/** What a picked file holds, already read or still to be. */
export async function bytesOf(b: Uint8Array | Blob, limit = MAX_ARCHIVE): Promise<Uint8Array> {
	if ((b instanceof Blob ? b.size : b.length) > limit) throw new ImportError(TOO_LARGE);
	if (!(b instanceof Blob)) return b;
	try {
		return new Uint8Array(await b.arrayBuffer());
	} catch {
		// It was moved, changed or deleted after it was picked.
		throw new ImportError('A file could not be read. Choose it again.');
	}
}

/** Files already read, or picked one by one. */
export function given(files: { path: string; bytes: Uint8Array | Blob }[]): SourceFile[] {
	if (files.length > MAX_ENTRIES) throw new ImportError('That is more files than an import takes.');
	const out: SourceFile[] = [];
	for (const f of files) {
		const path = cleanPath(f.path);
		if (path === null) throw new ImportError('A file has a path that leads outside its folder.');
		if (JUNK.test(path)) continue;
		out.push({
			path,
			size: f.bytes instanceof Blob ? f.bytes.size : f.bytes.length,
			read: (limit) => bytesOf(f.bytes, limit)
		});
	}
	return out;
}

export const isZip = (b: Uint8Array) =>
	b[0] === 0x50 && b[1] === 0x4b && (b[2] === 3 || b[2] === 5) && (b[3] === 4 || b[3] === 6);

/** The files without a folder that holds them all. */
export function withoutRoot(files: SourceFile[]): { files: SourceFile[]; root: string } {
	const first = files[0]?.path.split('/')[0];
	if (!first || !files.every((f) => f.path.startsWith(`${first}/`))) return { files, root: '' };
	return {
		files: files.map((f) => ({ ...f, path: f.path.slice(first.length + 1) })),
		root: first
	};
}

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** Paths in the order people expect: 2 before 10, files with their folder. */
export function byPath(a: string, b: string): number {
	const x = a.split('/');
	const y = b.split('/');
	for (let i = 0; i < Math.min(x.length, y.length); i++) {
		const d = collator.compare(x[i], y[i]);
		if (d) return d;
	}
	return x.length - y.length;
}

/** A path in a file, taken from the folder the file is in; null when it leads outside. */
export function resolvePath(from: string, to: string): string | null {
	const parts = to.startsWith('/') ? [] : from.split('/').slice(0, -1);
	for (const s of to.replace(/\\/g, '/').split('/')) {
		if (s === '' || s === '.') continue;
		if (s === '..') {
			if (!parts.length) return null;
			parts.pop();
		} else parts.push(s);
	}
	return parts.join('/');
}
