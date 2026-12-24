// What Word and Excel files have in common: a zip of parts, from anyone. How much is read
// of one is limited by what it really unpacks to, whatever the file says of itself.
import { inflate, readZip, ZipError, type Entry } from '../import/zip';

/** The largest file that is read, and the most that a part of it, and all it reads, unpacks to. */
export const LIMITS = { file: 25 << 20, part: 50 << 20, all: 100 << 20 };
export type Limits = typeof LIMITS;

/** Why a file is not shown. */
export type OfficeReason = 'large' | 'unreadable' | 'password';
export class OfficeError extends Error {
	constructor(readonly reason: OfficeReason) {
		super(reason);
	}
}

export interface Parts {
	/** A part's bytes, or null where there is no such part. */
	read(path: string): Promise<Uint8Array | null>;
	/** An XML part as text. */
	text(path: string): Promise<string | null>;
}

/** What a file begins with that Word or Excel locked with a password, or that is of their old kind. */
const OLD = [0xd0, 0xcf, 0x11, 0xe0];

export function openParts(bytes: Uint8Array, limits: Limits = LIMITS): Parts {
	if (bytes.length > limits.file) throw new OfficeError('large');
	if (OLD.every((b, i) => bytes[i] === b)) throw new OfficeError('password');
	let zip: Map<string, Entry>;
	try {
		zip = readZip(bytes);
	} catch (err) {
		throw why(err);
	}
	let left = limits.all;
	const read = async (path: string) => {
		const entry = zip.get(path.replace(/^\/+/, ''));
		if (!entry) return null;
		try {
			const out = await inflate(bytes, entry, Math.min(limits.part, left));
			left -= out.length;
			return out;
		} catch (err) {
			throw why(err);
		}
	};
	return {
		read,
		async text(path) {
			const b = await read(path);
			if (!b) return null;
			const wide = b[0] === 0xff && b[1] === 0xfe ? 'utf-16le' : b[0] === 0xfe && b[1] === 0xff;
			return new TextDecoder(wide === true ? 'utf-16be' : wide || 'utf-8').decode(b);
		}
	};
}

function why(err: unknown): unknown {
	if (err instanceof RangeError) return new OfficeError('unreadable');
	return err instanceof ZipError ? new OfficeError(err.reason) : err;
}
