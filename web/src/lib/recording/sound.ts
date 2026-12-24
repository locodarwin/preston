// What a voice note is recorded as: which of the kinds a browser can make, how large and how
// long one gets, and the length that the browser leaves out of a WebM file.

/** The longest voice note, in minutes. */
export const MOST_MINUTES = 60;
/** Enough for a voice to be clear, and an hour of it is about 14 MB. */
export const BITS_PER_SECOND = 32_000;
/** One ends here if the browser makes it larger than asked: under the 25 MB of a file. */
export const MOST_BYTES = 23 * 1024 * 1024;
/** How much is recorded before it is put on the device, in milliseconds. */
export const PIECE = 2000;

const KINDS = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];

/** The kind to record as: the first that this browser can, or '' to leave it to the browser. */
export const pickKind = (can: (kind: string) => boolean): string => KINDS.find(can) ?? '';

/** A kind without what comes after it: "audio/webm". */
export const plainKind = (mime: string): string => mime.split(';')[0].trim().toLowerCase();

const ENDS: Record<string, string> = {
	'audio/webm': 'webm',
	'audio/mp4': 'm4a',
	'audio/ogg': 'ogg',
	'audio/mpeg': 'mp3',
	'audio/wav': 'wav'
};

/** A file name for a voice note made then. */
export function soundName(mime: string, at: Date): string {
	const two = (n: number) => String(n).padStart(2, '0');
	const day = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
	const time = [at.getHours(), at.getMinutes(), at.getSeconds()].map(two).join('.');
	return `Voice note ${day} ${time}.${ENDS[plainKind(mime)] ?? 'webm'}`;
}

/** Seconds as a player shows them: "1:05", "1:00:00". */
export function clockOf(seconds: number): string {
	const s = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
	const two = (n: number) => String(n).padStart(2, '0');
	const [h, m] = [Math.floor(s / 3600), Math.floor(s / 60) % 60];
	return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}

// The parts of a WebM file (Matroska) that are looked at here, by their IDs.
const [EBML, SEGMENT, INFO, SCALE, DURATION] = [
	0x1a45dfa3, 0x18538067, 0x1549a966, 0x2ad7b1, 0x4489
];

/** A part of a WebM file at a place: what it is, and where what it holds starts and ends. */
function partAt(b: Uint8Array, at: number) {
	const first = b[at];
	if (!first) return null;
	const idLength = Math.clz32(first) - 23;
	let id = 0;
	for (let i = 0; i < idLength; i++) id = id * 256 + b[at + i];
	const sizeAt = at + idLength;
	if (!b[sizeAt]) return null;
	const sizeLength = Math.clz32(b[sizeAt]) - 23;
	let size = b[sizeAt] & (0xff >> sizeLength);
	let isOpen = size === 0xff >> sizeLength;
	for (let i = 1; i < sizeLength; i++) {
		size = size * 256 + b[sizeAt + i];
		isOpen &&= b[sizeAt + i] === 0xff;
	}
	const start = sizeAt + sizeLength;
	return { id, sizeAt, start, end: isOpen ? Infinity : start + size };
}

/**
 * A WebM recording with its length in it, which a browser can't know as it begins one and
 * without which players show none. Anything else comes back as it is.
 */
export function withLength(b: Uint8Array, ms: number): Uint8Array {
	const head = partAt(b, 0);
	const segment = head?.id === EBML ? partAt(b, head.end) : null;
	// One that says how long it is was not made by a recorder.
	if (segment?.id !== SEGMENT || segment.end !== Infinity) return b;
	let info = partAt(b, segment.start);
	for (let i = 0; info && info.id !== INFO; i++) {
		if (i > 8 || info.end >= b.length) return b;
		info = partAt(b, info.end);
	}
	if (!info || info.end > b.length) return b;
	let scale = 1_000_000;
	for (let p = partAt(b, info.start); p && p.start < info.end; p = partAt(b, p.end)) {
		if (p.id === DURATION) return b;
		if (p.id === SCALE)
			scale = b.subarray(p.start, p.end).reduce((n, x) => n * 256 + x, 0) || scale;
		if (p.end >= info.end) break;
	}
	const added = new DataView(new ArrayBuffer(11));
	added.setUint16(0, DURATION);
	added.setUint8(2, 0x88);
	added.setFloat64(3, (ms * 1_000_000) / scale);
	const size = new DataView(new ArrayBuffer(8));
	size.setUint32(0, 0x01000000);
	size.setUint32(4, info.end - info.start + 11);
	const parts = [
		b.subarray(0, info.sizeAt),
		new Uint8Array(size.buffer),
		b.subarray(info.start, info.end),
		new Uint8Array(added.buffer),
		b.subarray(info.end)
	];
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.length;
	}
	return out;
}
