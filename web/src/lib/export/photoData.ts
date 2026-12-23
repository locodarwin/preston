// Takes out of a picture what a camera or an editor wrote beside it: where and
// when it was taken, on what device, thumbnails, notes and comments. A book
// goes to strangers, and few people know their pictures say where they live.
//
// The picture itself is never decoded, so it loses nothing. Its color profile
// stays, and so does which way up it is. What stays is listed, not what goes:
// a kind of data nobody here has heard of goes too.

export type PhotoKind = 'jpeg' | 'png' | 'webp' | 'gif' | 'avif';

export interface Cleaned {
	bytes: Uint8Array;
	/**
	 * How it is to be turned to be the right way up, as EXIF counts it: 1 is
	 * as it is stored, 5 to 8 have its sides swapped.
	 */
	turn: number;
}

class Unreadable extends Error {}
/** The most pieces a file may be cut into, or boxes it may be made of. A real one has a few hundred. */
const MOST_PIECES = 50_000;

const ascii = (b: Uint8Array, at: number, length: number) =>
	String.fromCharCode(...b.subarray(at, at + length));
const letters = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const viewOf = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

function join(parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.length;
	}
	return out;
}

/** A file with stretches of it left out, or others in their place. */
class Cut {
	private parts: Uint8Array[] = [];
	private from = 0;
	constructor(private b: Uint8Array) {}

	drop(from: number, to: number, put?: Uint8Array) {
		if (from > this.from) this.parts.push(this.b.subarray(this.from, from));
		if (put) this.parts.push(put);
		if (this.parts.length > MOST_PIECES) throw new Unreadable();
		this.from = to;
	}

	/** The file as it is now, ending at `end`. */
	end(end: number): Uint8Array {
		if (!this.parts.length && !this.from && end >= this.b.length) return this.b;
		this.drop(end, end);
		return join(this.parts);
	}
}

/** The orientation some EXIF data gives, 1 where it gives none. */
function turnIn(tiff: Uint8Array): number {
	if (tiff.length < 14) return 1;
	const order = ascii(tiff, 0, 2);
	if (order !== 'II' && order !== 'MM') return 1;
	const little = order === 'II';
	const view = viewOf(tiff);
	const first = view.getUint32(4, little);
	if (view.getUint16(2, little) !== 42 || first + 2 > tiff.length) return 1;
	const count = view.getUint16(first, little);
	for (let i = 0; i < count; i++) {
		const at = first + 2 + 12 * i;
		if (at + 12 > tiff.length) break;
		if (view.getUint16(at, little) !== 0x0112) continue;
		const turn = view.getUint16(at + 8, little);
		return view.getUint16(at + 2, little) === 3 && turn >= 1 && turn <= 8 ? turn : 1;
	}
	return 1;
}

/** EXIF data that holds an orientation and nothing else. */
const tiffOf = (turn: number) =>
	// prettier-ignore
	Uint8Array.of(
		0x4d, 0x4d, 0, 42, 0, 0, 0, 8,
		0, 1,
		0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, turn, 0, 0,
		0, 0, 0, 0
	);

function cleanJpeg(b: Uint8Array): Cleaned {
	const cut = new Cut(b);
	let turn = 0;
	let at = 2;
	while (at + 1 < b.length) {
		const marker = b[at + 1];
		if (b[at] !== 0xff || marker === 0) {
			// Between segments there should be nothing. A browser skips what there is.
			const next = b.indexOf(0xff, at + 1);
			const to = next < 0 ? b.length : next;
			cut.drop(at, to);
			at = to;
			continue;
		}
		if (marker === 0xff) {
			at++;
			continue;
		}
		// The end. Phones put more after it: other pictures, films, their own notes.
		if (marker === 0xd9) return { bytes: cut.end(at + 2), turn: turn || 1 };
		// Those that stand alone.
		if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
			at += 2;
			continue;
		}
		const length = at + 4 <= b.length ? (b[at + 2] << 8) | b[at + 3] : 0;
		const end = at + 2 + length;
		if (length < 2 || end > b.length) {
			cut.drop(at, b.length);
			at = b.length;
			break;
		}
		const says = (name: string) => ascii(b, at + 4, name.length) === name;
		if (marker === 0xe0 && says('JFIF\0') && length >= 16) {
			// It may hold a thumbnail after its first 14 bytes.
			if (length > 16) {
				const plain = b.slice(at, at + 18);
				plain.set([0, 16], 2);
				plain.set([0, 0], 16);
				cut.drop(at, end, plain);
			}
		} else if (marker === 0xe1 && says('Exif\0') && !turn) {
			turn = turnIn(b.subarray(at + 10, end));
			const tiff = tiffOf(turn);
			cut.drop(
				at,
				end,
				turn > 1
					? join([Uint8Array.of(0xff, 0xe1, 0, tiff.length + 8), letters('Exif\0\0'), tiff])
					: undefined
			);
		} else if (
			// The tables, the frame and its scans.
			!(marker >= 0xc0 && marker <= 0xcf) &&
			!(marker >= 0xda && marker <= 0xdf) &&
			!(marker === 0xe2 && says('ICC_PROFILE\0')) &&
			// Adobe's says how its colors are kept: without it they come out wrong.
			!(marker === 0xee && says('Adobe'))
		)
			cut.drop(at, end);
		at = end;
		if (marker !== 0xda) continue;
		// A scan's data goes on to the next marker that is not part of it.
		for (;;) {
			at = b.indexOf(0xff, at);
			if (at < 0 || at + 1 >= b.length) {
				at = b.length;
				break;
			}
			const next = b[at + 1];
			if (next === 0 || (next >= 0xd0 && next <= 0xd7)) at += 2;
			else if (next === 0xff) at++;
			else break;
		}
	}
	return { bytes: cut.end(b.length), turn: turn || 1 };
}

function crc32(b: Uint8Array): number {
	let c = ~0;
	for (const x of b) {
		c ^= x;
		for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
	}
	return ~c >>> 0;
}

/** What a PNG's own look needs: its pixels, its colors, its size and its movement. */
const PNG_KEPT =
	/^(?:IHDR|PLTE|IDAT|tRNS|cHRM|gAMA|iCCP|sBIT|sRGB|cICP|mDCV|cLLI|bKGD|pHYs|acTL|fcTL|fdAT)$/i;

function cleanPng(b: Uint8Array): Cleaned {
	const view = viewOf(b);
	const cut = new Cut(b);
	let turn = 0;
	let at = 8;
	while (at + 12 <= b.length) {
		const name = ascii(b, at + 4, 4);
		const end = Math.min(b.length, at + 12 + view.getUint32(at));
		if (name === 'IEND') return { bytes: cut.end(end), turn: turn || 1 };
		if (name === 'eXIf' && !turn) {
			turn = turnIn(b.subarray(at + 8, end - 4));
			let put: Uint8Array | undefined;
			if (turn > 1) {
				const body = join([letters('eXIf'), tiffOf(turn)]);
				put = new Uint8Array(body.length + 8);
				put.set(body, 4);
				viewOf(put).setUint32(0, body.length - 4);
				viewOf(put).setUint32(4 + body.length, crc32(body));
			}
			cut.drop(at, end, put);
		} else if (!PNG_KEPT.test(name)) cut.drop(at, end);
		at = end;
	}
	return { bytes: cut.end(at), turn: turn || 1 };
}

/**
 * No browser turns a WebP by its EXIF data, so it is seen in the app as it is
 * stored, and stays that way everywhere once that data is gone.
 */
function cleanWebp(b: Uint8Array): Cleaned {
	const view = viewOf(b);
	const cut = new Cut(b);
	const said = 8 + view.getUint32(4, true);
	const stop = said >= 20 && said <= b.length ? said : b.length;
	let at = 12;
	while (at + 8 <= stop) {
		const size = view.getUint32(at + 4, true);
		const end = Math.min(stop, at + 8 + size + (size & 1));
		if (!/^(?:VP8X|VP8 |VP8L|ALPH|ANIM|ANMF|ICCP)$/.test(ascii(b, at, 4))) cut.drop(at, end);
		at = end;
	}
	const kept = cut.end(at);
	if (kept === b) return { bytes: b, turn: 1 };
	// What it says it holds, and how long it is, have changed.
	const bytes = kept.slice();
	if (bytes.length > 20 && ascii(bytes, 12, 4) === 'VP8X') bytes[20] &= ~0x0c;
	viewOf(bytes).setUint32(4, bytes.length - 8, true);
	return { bytes, turn: 1 };
}

function cleanGif(b: Uint8Array): Cleaned {
	const cut = new Cut(b);
	const table = (flags: number) => (flags & 0x80 ? 3 << ((flags & 7) + 1) : 0);
	const past = (at: number) => {
		while (at < b.length && b[at]) at += b[at] + 1;
		return Math.min(b.length, at + 1);
	};
	let at = 13 + table(b[10]);
	while (at < b.length) {
		const start = at;
		if (b[at] === 0x21) {
			at = past(at + 2);
			// A graphic's timing stays, and the two that say how often it
			// repeats, and a color profile.
			const label = b[start + 1];
			const app = /^(?:NETSCAPE2\.0|ANIMEXTS1\.0|ICCRGBG1012)$/;
			if (label !== 0xf9 && !(label === 0xff && app.test(ascii(b, start + 3, 11))))
				cut.drop(start, at);
		} else if (b[at] === 0x2c) at = past(at + 11 + table(b[at + 9] ?? 0));
		else return { bytes: cut.end(b[at] === 0x3b ? at + 1 : at), turn: 1 };
	}
	return { bytes: cut.end(b.length), turn: 1 };
}

interface Box {
	name: string;
	start: number;
	body: number;
	end: number;
}

/** The boxes one after another in a stretch of an AVIF file. */
function* boxesIn(b: Uint8Array, from: number, to: number): Generator<Box> {
	const view = viewOf(b);
	let count = 0;
	for (let at = from; at + 8 <= to;) {
		if (++count > MOST_PIECES) throw new Unreadable();
		let size = view.getUint32(at);
		let body = at + 8;
		if (size === 1) {
			size = Number(view.getBigUint64(at + 8));
			body += 8;
		} else if (size === 0) size = to - at;
		if (size < body - at) throw new Unreadable();
		const end = Math.min(to, at + size);
		yield { name: ascii(b, at + 4, 4), start: at, body, end };
		at = end;
	}
}

/**
 * An AVIF says where in it each thing is, so nothing in it may move: its EXIF
 * and other data are written over where they are. Which way up it is, it says
 * elsewhere, and browsers go by that alone.
 */
function cleanAvif(b: Uint8Array): Cleaned {
	const out = b.slice();
	const view = viewOf(out);
	const wipe = (box: Box) => {
		out.set(letters('free'), box.start + 4);
		out.fill(0, box.body, box.end);
	};
	const meta = (from: number, to: number) => {
		const boxes = [...boxesIn(out, from, to)];
		const find = (name: string) => boxes.find((x) => x.name === name);
		for (const x of boxes) if (/^(?:uuid|udta|free|skip)$/.test(x.name)) wipe(x);
		const items = find('iinf');
		const places = find('iloc');
		if (!items || !places) return;

		const kinds = new Map<number, string>();
		const long = out[items.body] > 0;
		for (const x of boxesIn(out, items.body + (long ? 8 : 6), items.end)) {
			if (x.name !== 'infe') continue;
			const version = out[x.body];
			const id = version > 2 ? view.getUint32(x.body + 4) : view.getUint16(x.body + 4);
			const at = x.body + (version > 2 ? 10 : 8);
			kinds.set(id, version < 2 ? 'mime' : ascii(out, at, 4));
		}

		const version = out[places.body];
		const sizes = view.getUint16(places.body + 4);
		const [offsetSize, lengthSize, baseSize] = [12, 8, 4].map((n) => (sizes >> n) & 15);
		const indexSize = version ? sizes & 15 : 0;
		let at = places.body + 6;
		const read = (size: number): number => {
			if (at + size > places.end) throw new Unreadable();
			let n = 0;
			for (let i = 0; i < size; i++) n = n * 256 + out[at++];
			return n;
		};
		let extents = 0;
		for (let left = read(version < 2 ? 2 : 4); left > 0; left--) {
			const id = read(version < 2 ? 2 : 4);
			const method = version ? read(2) & 15 : 0;
			read(2);
			const base = read(baseSize);
			const count = read(2);
			extents += count;
			// Few enough that writing over them all takes no time, whatever they say.
			if (extents > 1000) throw new Unreadable();
			const kind = kinds.get(id) ?? '';
			const goes = /^(?:Exif|mime|uri )$/.test(kind);
			for (let i = 0; i < count; i++) {
				read(indexSize);
				const offset = read(offsetSize);
				const length = read(lengthSize);
				if (!goes) continue;
				const store = method === 1 ? find('idat') : undefined;
				if (method > 1 || !length || (method === 1 && !store)) throw new Unreadable();
				const from = (store?.body ?? 0) + base + offset;
				out.fill(kind === 'Exif' ? 0 : 0x20, from, from + length);
				// EXIF data that holds nothing, for a reader that wants some there.
				if (kind === 'Exif' && !i && length >= 18 && from + 18 <= out.length)
					out.set([0x4d, 0x4d, 0, 42, 0, 0, 0, 8], from + 4);
			}
		}
	};
	// What moves is kept as films are, with the times it was made and changed.
	const film = (from: number, to: number, deep: number) => {
		if (deep > 4) throw new Unreadable();
		for (const x of boxesIn(out, from, to)) {
			if (/^(?:udta|meta|uuid|free|skip)$/.test(x.name)) wipe(x);
			else if (/^(?:trak|mdia)$/.test(x.name)) film(x.body, x.end, deep + 1);
			else if (/^(?:mvhd|tkhd|mdhd)$/.test(x.name))
				out.fill(0, x.body + 4, Math.min(x.end, x.body + (out[x.body] ? 20 : 12)));
		}
	};
	for (const x of boxesIn(out, 0, out.length)) {
		if (x.name === 'meta') meta(x.body + 4, x.end);
		else if (x.name === 'moov') film(x.body, x.end, 0);
		else if (/^(?:uuid|udta|free|skip)$/.test(x.name)) wipe(x);
	}
	return { bytes: out, turn: 1 };
}

const CLEANERS: Record<PhotoKind, (b: Uint8Array) => Cleaned> = {
	jpeg: cleanJpeg,
	png: cleanPng,
	webp: cleanWebp,
	gif: cleanGif,
	avif: cleanAvif
};

/**
 * A picture without what was written beside it. Null for one put together in a
 * way this cannot follow, which may still hold it. The bytes given are never
 * changed, and are given back as they are when there was nothing to take out.
 */
export function withoutPhotoData(bytes: Uint8Array, kind: PhotoKind): Cleaned | null {
	try {
		return CLEANERS[kind](bytes);
	} catch (err) {
		// A RangeError is a read past the end of a file cut short.
		if (err instanceof Unreadable || err instanceof RangeError) return null;
		throw err;
	}
}
