// The pictures a book holds, read once each as an export meets them. What a
// file says it is does not count: its first bytes do. A kind the format cannot
// hold is made a PNG or JPEG where the browser can do that, and left out with
// a notice where it cannot. None of them keeps what a camera wrote beside it.
import type { Book, BookFile } from '../book/types';
import type { ImageNode } from './body';
import type { Job } from './job';
import { withoutPhotoData } from './photoData';

export type PictureKind = 'png' | 'jpeg' | 'gif' | 'webp' | 'avif' | 'svg';

export interface PictureFacts {
	kind: PictureKind;
	/** In pixels; 0 where the file does not say. */
	width: number;
	height: number;
	/** Whether it may move, and so may flash. */
	moves: boolean;
}

export interface Picture extends PictureFacts {
	/**
	 * How its pixels are to be turned, as EXIF counts it, 1 for not at all. Its
	 * width and height are as it is seen, once turned.
	 */
	turn: number;
	/** A safe name for its file: "picture-001.png". */
	name: string;
	mime: string;
	bytes: Uint8Array;
}

export const MIMES: Record<PictureKind, string> = {
	png: 'image/png',
	jpeg: 'image/jpeg',
	gif: 'image/gif',
	webp: 'image/webp',
	avif: 'image/avif',
	svg: 'image/svg+xml'
};

const ascii = (b: Uint8Array, at: number, length: number) =>
	String.fromCharCode(...b.subarray(at, at + length));

function readPng(b: Uint8Array, view: DataView): PictureFacts | null {
	if (b.length < 33 || ascii(b, 12, 4) !== 'IHDR') return null;
	let moves = false;
	// acTL, which an animated PNG has, comes before the picture's data.
	for (let at = 8; at + 12 <= b.length; at += 12 + view.getUint32(at)) {
		const name = ascii(b, at + 4, 4);
		if (name === 'acTL') moves = true;
		if (name === 'IDAT') break;
	}
	return { kind: 'png', width: view.getUint32(16), height: view.getUint32(20), moves };
}

function readJpeg(b: Uint8Array, view: DataView): PictureFacts | null {
	let at = 2;
	while (at + 9 < b.length) {
		if (b[at] !== 0xff) return null;
		const marker = b[at + 1];
		if (marker === 0xff) {
			at++;
			continue;
		}
		// The frame's header, in any of its kinds, holds the size.
		if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
			return {
				kind: 'jpeg',
				height: view.getUint16(at + 5),
				width: view.getUint16(at + 7),
				moves: false
			};
		at += 2 + view.getUint16(at + 2);
	}
	return null;
}

function readGif(b: Uint8Array, view: DataView): PictureFacts | null {
	if (b.length < 14) return null;
	let frames = 0;
	let at = 13 + (b[10] & 0x80 ? 3 << ((b[10] & 7) + 1) : 0);
	const skipBlocks = () => {
		while (at < b.length && b[at]) at += b[at] + 1;
		at++;
	};
	while (at < b.length && frames < 2) {
		if (b[at] === 0x21) {
			at += 2;
			skipBlocks();
		} else if (b[at] === 0x2c) {
			frames++;
			at += 10 + (b[at + 9] & 0x80 ? 3 << ((b[at + 9] & 7) + 1) : 0) + 1;
			skipBlocks();
		} else break;
	}
	return {
		kind: 'gif',
		width: view.getUint16(6, true),
		height: view.getUint16(8, true),
		moves: frames > 1
	};
}

function readWebp(b: Uint8Array, view: DataView): PictureFacts | null {
	if (b.length < 30) return null;
	const u24 = (at: number) => b[at] | (b[at + 1] << 8) | (b[at + 2] << 16);
	const kind = 'webp';
	switch (ascii(b, 12, 4)) {
		case 'VP8X':
			return { kind, width: u24(24) + 1, height: u24(27) + 1, moves: (b[20] & 2) !== 0 };
		case 'VP8 ':
			return {
				kind,
				width: view.getUint16(26, true) & 0x3fff,
				height: view.getUint16(28, true) & 0x3fff,
				moves: false
			};
		case 'VP8L': {
			const bits = view.getUint32(21, true);
			return {
				kind,
				width: (bits & 0x3fff) + 1,
				height: ((bits >>> 14) & 0x3fff) + 1,
				moves: false
			};
		}
	}
	return null;
}

/** What a file's own bytes say it is, or null for anything but a picture. */
export function pictureFacts(b: Uint8Array): PictureFacts | null {
	if (b.length < 12) return null;
	const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
	if (view.getUint32(0) === 0x89504e47) return readPng(b, view);
	if (b[0] === 0xff && b[1] === 0xd8) return readJpeg(b, view);
	if (/^GIF8[79]a$/.test(ascii(b, 0, 6))) return readGif(b, view);
	if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return readWebp(b, view);
	if (ascii(b, 4, 4) === 'ftyp' && /^avi[fs]$/.test(ascii(b, 8, 4)))
		return { kind: 'avif', width: 0, height: 0, moves: ascii(b, 8, 4) === 'avis' };
	const start = new TextDecoder().decode(b.subarray(0, 1024));
	if (/<svg[\s>]/i.test(start)) return { kind: 'svg', width: 0, height: 0, moves: false };
	return null;
}

// A picture of more than this is not drawn to change its kind.
const MOST_PIXELS = 50_000_000;

/**
 * A picture redrawn as a JPEG, or a PNG where it has see-through parts. Null
 * where there is no canvas (outside a browser) or the browser cannot read it.
 */
export async function redraw(bytes: Uint8Array, mime: string): Promise<BookFile | null> {
	if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') return null;
	try {
		const bitmap = await createImageBitmap(new Blob([bytes as BlobPart], { type: mime }));
		const { width, height } = bitmap;
		if (width * height > MOST_PIXELS) return null;
		const canvas = new OffscreenCanvas(width, height);
		const context = canvas.getContext('2d');
		if (!context) return null;
		context.drawImage(bitmap, 0, 0);
		bitmap.close();
		const pixels = context.getImageData(0, 0, width, height).data;
		let clear = false;
		for (let i = 3; i < pixels.length && !clear; i += 4) clear = pixels[i] < 255;
		const type = clear ? 'image/png' : 'image/jpeg';
		const blob = await canvas.convertToBlob({ type, quality: 0.92 });
		return { name: '', mime: type, bytes: new Uint8Array(await blob.arrayBuffer()) };
	} catch {
		return null;
	}
}

// Alt text that is only the file's name says nothing about the picture.
const FILE_NAME = /^\S+\.(png|jpe?g|gif|webp|avif|svg|bmp|tiff?|heic)$/i;

/** What a picture shows, in words, or '' where nobody has said. */
export const altOf = (image: ImageNode): string =>
	FILE_NAME.test(image.attrs.alt) ? '' : image.attrs.alt;

export class Pictures {
	/** In the order they were met. */
	readonly used: Picture[] = [];
	private bySrc = new Map<string, Promise<Picture | null>>();

	/** `takes` are the kinds the format holds; `redrawn` those better redrawn even so. */
	constructor(
		private book: Book,
		private job: Job,
		private takes: PictureKind[],
		private redrawn: PictureKind[] = []
	) {}

	/** The picture an address names, or null once a notice has said why not. */
	get(src: string, where: string): Promise<Picture | null> {
		let got = this.bySrc.get(src);
		if (!got) {
			got = this.read(src, where);
			this.bySrc.set(src, got);
		}
		return got;
	}

	private async read(src: string, where: string): Promise<Picture | null> {
		let file: BookFile | null = null;
		try {
			file = await this.book.image(src);
		} catch {
			// Said below, as for one that is not there.
		}
		this.job.check();
		if (!file) {
			this.job.notices.add('missing', where, 'A picture could not be read, so it was left out.');
			return null;
		}
		return this.add(file, where);
	}

	/**
	 * A picture's bytes as they may leave: redrawn where the format needs that,
	 * otherwise without what was written beside them. `bytes` is null where
	 * neither could be done.
	 */
	private async clean(given: Uint8Array): Promise<{
		bytes: Uint8Array | null;
		facts: PictureFacts | null;
		turn: number;
	}> {
		const facts = pictureFacts(given);
		if (!facts || facts.kind === 'svg') return { bytes: given, facts, turn: 1 };
		const redrawn = async () => {
			const again = await redraw(given, MIMES[facts.kind]);
			this.job.check();
			return again && { bytes: again.bytes, facts: pictureFacts(again.bytes), turn: 1 };
		};
		if (!this.takes.includes(facts.kind) || this.redrawn.includes(facts.kind)) {
			const again = await redrawn();
			if (again) return again;
		}
		const cleaned = withoutPhotoData(given, facts.kind);
		if (cleaned) return { ...cleaned, facts };
		return (await redrawn()) ?? { bytes: null, facts, turn: 1 };
	}

	/** Takes a file in as one of the export's pictures: the cover, or one just read. */
	async add(file: BookFile, where: string, name?: string): Promise<Picture | null> {
		const { bytes, facts, turn } = await this.clean(file.bytes);
		const refused = !facts
			? 'A file that is not a picture was left out.'
			: !this.takes.includes(facts.kind)
				? `A picture was left out: this format cannot hold ${facts.kind.toUpperCase()} files. Use a PNG or JPEG.`
				: !bytes
					? 'A picture was left out: its photo details, such as where it was taken, could not be removed. Save it as a PNG or JPEG and add it again.'
					: facts.kind !== 'avif' && !(facts.width && facts.height)
						? 'A damaged picture was left out.'
						: '';
		if (!facts || !bytes || refused) {
			this.job.notices.add('left-out', where, refused);
			return null;
		}
		const extension = facts.kind === 'jpeg' ? 'jpg' : facts.kind;
		const number = String(this.used.length + 1).padStart(3, '0');
		const picture: Picture = {
			...facts,
			...(turn > 4 ? { width: facts.height, height: facts.width } : {}),
			turn,
			bytes,
			mime: MIMES[facts.kind],
			name: `${name ?? `picture-${number}`}.${extension}`
		};
		this.used.push(picture);
		return picture;
	}
}
