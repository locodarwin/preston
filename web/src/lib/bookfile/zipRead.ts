// Reads a zip out of a file a part at a time, so that a library larger than
// memory can be read. Whoever made it is a stranger: how many parts it has,
// how much they inflate to, and where their paths point are all limited, as
// for any import (../import/archive.ts).
import { cleanPath } from '../import/archive';
import { ImportError } from '../import/common';
import { inflate, ZipError, type Entry } from '../import/zip';

export const LIMITS = {
	/** Parts in one file: a section takes two. */
	parts: 200_000,
	/** The list of them, in bytes. */
	list: 64 << 20,
	/** One text once inflated. */
	text: 64 << 20,
	/** One picture or file. */
	file: 1 << 30,
	/** All that is inflated: so many times the file, within these. */
	times: 30,
	least: 256 << 20,
	most: 16 * 2 ** 30,
	/** One part, once past a size that does no harm. */
	ratio: 200,
	harmless: 8 << 20
};
type Limits = typeof LIMITS;

const BROKEN = 'That file is damaged, so it could not be read.';
const TOO_LARGE = 'That file holds more than Preston takes from one file.';

export interface ZipFile {
	paths: ReadonlySet<string>;
	/** A part's text, or null when there is no such part. */
	text(path: string): Promise<string | null>;
	/** A part as it is, or null when there is no such part. */
	file(path: string): Promise<Blob | null>;
}

const at = async (file: Blob, from: number, to: number) => {
	if (from < 0 || to > file.size || to < from) throw new ImportError(BROKEN);
	try {
		return new Uint8Array(await file.slice(from, to).arrayBuffer());
	} catch {
		// It was moved, changed or deleted after it was picked.
		throw new ImportError('The file could not be read. Choose it again.');
	}
};
const viewOf = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

/** Where the list of parts is, and how many there are. */
async function findList(file: Blob): Promise<{ from: number; size: number; count: number }> {
	const start = Math.max(0, file.size - 65_557);
	const tail = await at(file, start, file.size);
	const view = viewOf(tail);
	let end = tail.length - 22;
	while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
	if (end < 0) throw new ImportError(BROKEN);
	const short = {
		count: view.getUint16(end + 10, true),
		size: view.getUint32(end + 12, true),
		from: view.getUint32(end + 16, true)
	};
	if (short.count !== 0xffff && short.size !== 0xffffffff && short.from !== 0xffffffff)
		return short;
	// The longer form, for a file past 4 GB or 65,535 parts.
	const pointer = await at(file, start + end - 20, start + end);
	if (viewOf(pointer).getUint32(0, true) !== 0x07064b50) throw new ImportError(BROKEN);
	const place = Number(viewOf(pointer).getBigUint64(8, true));
	const long = viewOf(await at(file, place, place + 56));
	if (long.getUint32(0, true) !== 0x06064b50) throw new ImportError(BROKEN);
	return {
		count: Number(long.getBigUint64(32, true)),
		size: Number(long.getBigUint64(40, true)),
		from: Number(long.getBigUint64(48, true))
	};
}

/** A part's place, from the extra field that holds what does not fit in four bytes. */
function farPlace(extra: DataView, skip: number): number | null {
	for (let p = 0; p + 4 <= extra.byteLength;) {
		const size = extra.getUint16(p + 2, true);
		if (extra.getUint16(p, true) === 1 && p + 4 + skip + 8 <= extra.byteLength)
			return Number(extra.getBigUint64(p + 4 + skip, true));
		p += 4 + size;
	}
	return null;
}

export async function readZipFile(file: Blob, limits: Limits = LIMITS): Promise<ZipFile> {
	const list = await findList(file);
	if (list.count > limits.parts || list.size > limits.list) throw new ImportError(TOO_LARGE);
	const b = await at(file, list.from, list.from + list.size);
	const view = viewOf(b);
	const names = new TextDecoder();
	const entries = new Map<string, Entry>();
	const lower = new Set<string>();
	let p = 0;
	for (let n = 0; n < list.count; n++) {
		if (p + 46 > b.length || view.getUint32(p, true) !== 0x02014b50) throw new ImportError(BROKEN);
		if (view.getUint16(p + 8, true) & 1)
			throw new ImportError('That file has a password, so it cannot be read.');
		const nameEnd = p + 46 + view.getUint16(p + 28, true);
		const extraEnd = nameEnd + view.getUint16(p + 30, true);
		const next = extraEnd + view.getUint16(p + 32, true);
		if (next > b.length) throw new ImportError(BROKEN);
		const name = names.decode(b.subarray(p + 46, nameEnd));
		const size = view.getUint32(p + 20, true);
		const unpacked = view.getUint32(p + 24, true);
		let offset = view.getUint32(p + 42, true);
		if (size === 0xffffffff || unpacked === 0xffffffff) throw new ImportError(TOO_LARGE);
		if (offset === 0xffffffff)
			offset =
				farPlace(new DataView(b.buffer, b.byteOffset + nameEnd, extraEnd - nameEnd), 0) ?? -1;
		const method = view.getUint16(p + 10, true);
		p = next;
		if (/[\\/]$/.test(name)) continue;
		const path = cleanPath(name);
		if (path === null)
			throw new ImportError('That file has paths that lead outside it, so it was not opened.');
		// Two parts under one name: which one a program shows is up to it.
		if (lower.has(path.toLowerCase())) throw new ImportError(BROKEN);
		lower.add(path.toLowerCase());
		if (offset < 0 || offset + 30 + size > list.from) throw new ImportError(BROKEN);
		entries.set(path, { method, size, unpacked, offset });
	}
	// Parts that share their bytes are never in a real zip: one small stream
	// under many names would inflate to any size.
	const spans = [...entries.values()].sort((x, y) => x.offset - y.offset);
	for (let i = 1; i < spans.length; i++)
		if (spans[i].offset < spans[i - 1].offset + 30 + spans[i - 1].size)
			throw new ImportError(BROKEN);

	const budget = Math.min(limits.most, Math.max(limits.least, file.size * limits.times));
	let inflated = 0;
	const raw = async (e: Entry): Promise<Blob> => {
		const head = viewOf(await at(file, e.offset, e.offset + 30));
		if (head.getUint32(0, true) !== 0x04034b50) throw new ImportError(BROKEN);
		const from = e.offset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
		if (from + e.size > file.size) throw new ImportError(BROKEN);
		return file.slice(from, from + e.size);
	};
	const read = async (path: string, limit: number): Promise<Blob | null> => {
		const e = entries.get(path);
		if (!e) return null;
		const packed = await raw(e);
		if (e.method === 0) {
			if (packed.size > limit) throw new ImportError(TOO_LARGE);
			return packed;
		}
		const most = Math.min(
			limit,
			budget - inflated,
			Math.max(limits.harmless, e.size * limits.ratio)
		);
		try {
			const bytes = await at(packed, 0, packed.size);
			const out = await inflate(bytes, { ...e, offset: 0 }, most);
			inflated += out.length;
			return new Blob([out as Uint8Array<ArrayBuffer>]);
		} catch (err) {
			if (!(err instanceof ZipError)) throw err;
			throw new ImportError(err.reason === 'large' ? TOO_LARGE : BROKEN);
		}
	};
	return {
		paths: new Set(entries.keys()),
		async text(path) {
			const part = await read(path, limits.text);
			return part && new TextDecoder().decode(await at(part, 0, part.size));
		},
		file: (path) => read(path, limits.file)
	};
}
