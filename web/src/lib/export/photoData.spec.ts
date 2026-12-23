import { crc32 } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { BookFile } from '../book/types';
import { exportBook, type ExportFormat } from './index';
import { withoutPhotoData, type PhotoKind } from './photoData';
import { body, bookOf, DATE, image, p, png, section, unzip } from './testBook';

type Bytes = (string | number[] | Uint8Array)[];
const bytes = (...parts: Bytes) =>
	new Uint8Array(
		parts.flatMap((x) => (typeof x === 'string' ? [...Buffer.from(x, 'latin1')] : [...x]))
	);
const u16 = (n: number) => [n >> 8, n & 255];
const u32 = (n: number) => [...u16(n >>> 16), ...u16(n & 0xffff)];
const le32 = (n: number) => u32(n).reverse();
const say = (b: Uint8Array) => Buffer.from(b).toString('latin1');

/** EXIF data as a phone writes it: the camera, the way up, a place and a thumbnail. */
function exif(turn: number, order: 'II' | 'MM' = 'MM'): Uint8Array {
	const n2 = (n: number) => (order === 'II' ? u16(n).reverse() : u16(n));
	const n4 = (n: number) => (order === 'II' ? le32(n) : u32(n));
	const entry = (tag: number, type: number, count: number, value: number[]) =>
		bytes(n2(tag), n2(type), n4(count), value);
	const place = 8 + 2 + 3 * 12 + 4;
	return bytes(
		order,
		n2(42),
		n4(8),
		n2(3),
		entry(0x0110, 2, 12, n4(place + 30)),
		entry(0x0112, 3, 1, [...n2(turn), 0, 0]),
		entry(0x8825, 4, 1, n4(place)),
		n4(0),
		// One entry: the latitude, 51 30 12.
		n2(1),
		entry(2, 5, 3, n4(place + 42)),
		n4(0),
		new Array<number>(12).fill(0),
		'SECRETPHONE\0',
		...[51, 1, 30, 1, 12, 1].map(n4),
		'SECRETTHUMBNAIL'
	);
}
/** What is left of it: which way up, and nothing else. */
const only = (turn: number) =>
	bytes('MM', u16(42), u32(8), u16(1), u16(0x112), u16(3), u32(1), u16(turn), [0, 0], u32(0));
const XMP = '<x:xmpmeta exif:GPSLatitude="SECRET51,30N"/>';

const segment = (marker: number, ...data: Bytes) => {
	const b = bytes(...data);
	return bytes([0xff, marker], u16(b.length + 2), b);
};
const JFIF = segment(0xe0, 'JFIF\0', [1, 1, 0, 0, 1, 0, 1, 0, 0]);
const ICC = segment(0xe2, 'ICC_PROFILE\0', [1, 1], 'colors');
const ADOBE = segment(0xee, 'Adobe', [0, 100, 0, 0, 0, 0, 1]);
const FRAME = [
	segment(0xdb, new Array<number>(65).fill(1)),
	segment(0xc2, [8, 0, 30, 0, 40, 1, 1, 0x11, 0])
];
const SCAN = bytes(segment(0xda, [1, 1, 0, 0, 63, 0]), [7, 0xff, 0, 7, 0xff, 0xd0, 7]);
const END = [0xff, 0xd9];
const jpeg = (tiff: Uint8Array) =>
	bytes(
		[0xff, 0xd8],
		segment(0xe0, 'JFIF\0', [1, 1, 0, 0, 1, 0, 1, 1, 1], 'SECRET'),
		segment(0xe0, 'JFXX\0', 'SECRET'),
		segment(0xe1, 'Exif\0\0', tiff),
		segment(0xe1, 'http://ns.adobe.com/xap/1.0/\0', XMP),
		ICC,
		segment(0xe2, 'MPF\0', 'SECRET'),
		segment(0xed, 'Photoshop 3.0\0', 'SECRET CAPTION'),
		ADOBE,
		segment(0xfe, 'SECRET COMMENT'),
		...FRAME,
		SCAN,
		// Between two scans, and after the end, where phones keep films.
		segment(0xfe, 'SECRET COMMENT'),
		SCAN,
		END,
		'SECRETFILM',
		[0xff, 0xd8, 0xff, 0xd9]
	);

const chunk = (name: string, ...data: Bytes) => {
	const b = bytes(name, ...data);
	return bytes(u32(b.length - 4), b, u32(crc32(b)));
};
const PIXELS = png(4, 6);
/** A PNG with these chunks after its header. */
const pngWith = (...chunks: Uint8Array[]) =>
	bytes(PIXELS.slice(0, 33), ...chunks, PIXELS.slice(33));
const COLORS = [chunk('gAMA', u32(45455)), chunk('iCCP', 'x\0\0colors')];

const riff = (name: string, ...data: Bytes) => {
	const b = bytes(...data);
	return bytes(name, le32(b.length), b, b.length % 2 ? [0] : []);
};
const webp = (...chunks: Uint8Array[]) => riff('RIFF', 'WEBP', ...chunks);
const vp8x = (flags: number) => riff('VP8X', [flags, 0, 0, 0, 9, 0, 0, 19, 0, 0]);
const VP8 = riff('VP8 ', new Array<number>(21).fill(3));

const NETSCAPE = bytes([0x21, 0xff, 11], 'NETSCAPE2.0', [3, 1, 0, 0, 0]);
const TIMING = [0x21, 0xf9, 4, 0, 10, 0, 0, 0];
const DRAWN = [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0];
const GIF = bytes('GIF89a', [5, 0, 6, 0, 0x80, 0, 0], [0, 0, 0, 255, 255, 255]);
const gif = bytes(
	GIF,
	NETSCAPE,
	[0x21, 0xfe, 6],
	'SECRET',
	[3],
	'SEC',
	[0],
	TIMING,
	DRAWN,
	[0x21, 0xff, 11],
	'XMP DataXMP',
	[XMP.length],
	XMP,
	[0],
	TIMING,
	DRAWN,
	[0x3b],
	'SECRET'
);

const box = (name: string, ...data: Bytes) => {
	const b = bytes(...data);
	return bytes(u32(b.length + 8), name, b);
};
const EXIF_ITEM = bytes(u32(0), exif(6));
/** An AVIF whose picture, EXIF and XMP are in its last box but one, and more XMP inside its first. */
function avif(method = 0): Uint8Array {
	const item = (id: number, type: string, more = '') =>
		box('infe', [2, 0, 0, 0], u16(id), u16(0), type, '\0', more);
	const at = (id: number, how: number, from: number, length: number) =>
		bytes(u16(id), u16(how), u16(0), u16(1), u32(from), u32(length));
	const make = (start: number) => {
		const all = [
			at(1, 0, start, 7),
			at(2, 0, start + 7, EXIF_ITEM.length),
			at(3, 0, start + 7 + EXIF_ITEM.length, XMP.length),
			at(4, method, 0, XMP.length)
		];
		return bytes(
			box('ftyp', 'avif', u32(0), 'avif'),
			box(
				'meta',
				u32(0),
				box('pitm', u32(0), u16(1)),
				box('iloc', [1, 0, 0, 0], [0x44, 0], u16(4), ...all),
				box(
					'iinf',
					u32(0),
					u16(4),
					item(1, 'av01'),
					item(2, 'Exif'),
					item(3, 'mime', 'application/rdf+xml\0'),
					item(4, 'mime', 'application/rdf+xml\0')
				),
				box('idat', XMP)
			),
			box('mdat', 'picture', EXIF_ITEM, XMP),
			box('uuid', 'SECRET'),
			box('moov', box('mvhd', u32(0), 'TIMETIME', 'rest'), box('udta', 'SECRET'))
		);
	};
	return make(say(make(0)).indexOf('picture'));
}

const clean = (b: Uint8Array, kind: PhotoKind) => withoutPhotoData(b, kind)!;

describe('what a camera writes beside a picture', () => {
	it('is really in the files these tests are made with', () => {
		for (const b of [jpeg(exif(6)), exif(6), gif, avif(1)]) expect(say(b)).toContain('SECRET');
		expect(say(exif(6))).toContain(String.fromCharCode(...u32(51), ...u32(1), ...u32(30)));
	});

	it('goes from a JPEG, all but its colors and which way up it is', () => {
		for (const order of ['II', 'MM'] as const) {
			const { bytes: out, turn } = clean(jpeg(exif(6, order)), 'jpeg');
			expect(turn).toBe(6);
			expect(out).toEqual(
				bytes(
					[0xff, 0xd8],
					JFIF,
					segment(0xe1, 'Exif\0\0', only(6)),
					ICC,
					ADOBE,
					...FRAME,
					SCAN,
					SCAN,
					END
				)
			);
		}
		// The right way up already: nothing to say.
		const upright = clean(jpeg(exif(1)), 'jpeg');
		expect(upright.turn).toBe(1);
		expect(say(upright.bytes)).not.toContain('Exif');
	});

	it('goes from a PNG', () => {
		const { bytes: out, turn } = clean(
			bytes(
				pngWith(
					chunk('tEXt', 'Comment\0SECRET'),
					...COLORS,
					chunk('zTXt', 'Comment\0\0SECRET'),
					chunk('iTXt', 'XML:com.adobe.xmp\0', XMP),
					chunk('tIME', [7, 233, 5, 5, 5, 5, 5]),
					chunk('eXIf', exif(8)),
					chunk('prVt', 'SECRET')
				),
				'SECRET'
			),
			'png'
		);
		expect(turn).toBe(8);
		expect(out).toEqual(pngWith(...COLORS, chunk('eXIf', only(8))));
	});

	it('goes from a WebP, which then no longer says it has any', () => {
		const more = [riff('EXIF', exif(3)), riff('XMP ', XMP), riff('SECR', 'ET')];
		const profile = riff('ICCP', 'colors!');
		expect(clean(webp(vp8x(0x3c), profile, VP8, ...more), 'webp')).toEqual({
			bytes: webp(vp8x(0x30), profile, VP8),
			turn: 1
		});
		const upright = webp(vp8x(0x0c), VP8, riff('EXIF', 'Exif\0\0', exif(1)), riff('XMP ', XMP));
		expect(clean(upright, 'webp')).toEqual({ bytes: webp(vp8x(0), VP8), turn: 1 });
	});

	it('goes from a GIF, which moves as before', () => {
		expect(clean(gif, 'gif').bytes).toEqual(
			bytes(GIF, NETSCAPE, TIMING, DRAWN, TIMING, DRAWN, [0x3b])
		);
	});

	it('is written over in an AVIF, where nothing may move', () => {
		const given = avif(1);
		const out = clean(given, 'avif').bytes;
		expect(out).toHaveLength(given.length);
		expect(say(out)).not.toMatch(/SECRET|TIME/);
		expect(say(out)).not.toContain(say(exif(6).slice(-60)));
		expect(say(out).indexOf('picture')).toBe(say(given).indexOf('picture'));
		expect(say(out).match(/rest/g)).toHaveLength(1);
	});

	it('leaves alone a file that has none, and never changes the one given', () => {
		const plain: [PhotoKind, Uint8Array][] = [
			['jpeg', bytes([0xff, 0xd8], JFIF, ...FRAME, SCAN, END)],
			['png', PIXELS],
			['webp', webp(VP8)],
			['gif', bytes(GIF, DRAWN, [0x3b])]
		];
		for (const [kind, b] of plain) expect(clean(b, kind).bytes).toBe(b);
		for (const [kind, b] of [
			['jpeg', jpeg(exif(6))],
			['gif', gif],
			['avif', avif(1)]
		] as const) {
			const before = b.slice();
			clean(b, kind);
			expect(b).toEqual(before);
		}
	});
});

describe('a damaged picture', () => {
	const all: [PhotoKind, Uint8Array][] = [
		['jpeg', jpeg(exif(6))],
		['png', pngWith(chunk('eXIf', exif(6)), chunk('tEXt', 'a\0SECRET'))],
		['webp', webp(vp8x(0x0c), VP8, riff('EXIF', exif(6)), riff('XMP ', XMP))],
		['gif', gif],
		['avif', avif(1)]
	];

	it('cut short anywhere is read safely, and still loses it', () => {
		for (const [kind, whole] of all)
			for (let n = 14; n < whole.length; n++) {
				const got = withoutPhotoData(whole.slice(0, n), kind);
				// An AVIF cut short may be one this cannot follow, which is then not used.
				if (got) expect(say(got.bytes), `${kind} ${n}`).not.toContain('SECRET');
				else expect(kind).toBe('avif');
			}
	});

	it('with any of its bytes changed neither throws nor goes on for ever', () => {
		const started = performance.now();
		for (const [kind, whole] of all)
			for (let n = 0; n < whole.length; n++)
				for (const wrong of [0, 1, 0x7f, 0xff]) {
					const b = whole.slice();
					b[n] = wrong;
					expect(() => withoutPhotoData(b, kind)).not.toThrow();
				}
		expect(performance.now() - started).toBeLessThan(20_000);
	});

	it('made to waste time or memory is given up on', () => {
		const many = (part: number[], times: number, ...first: Bytes) =>
			bytes(...first, Buffer.alloc(part.length * times, Buffer.from(part)));
		const started = performance.now();
		expect(
			withoutPhotoData(many([0xff, 0xfe, 0, 2, 0xff, 1], 400_000, [0xff, 0xd8]), 'jpeg')
		).toBeNull();
		expect(withoutPhotoData(many([0, 0, 0, 8, 1, 1, 1, 1], 400_000), 'avif')).toBeNull();
		// Items that say they are in 65,535 places each.
		const items = many([0, 1, 0, 0, 0xff, 0xff], 50_000);
		const meta = box('iinf', u32(0), u16(0));
		const places = bytes([0, 0, 0, 0, 0, 0], u16(50_000), items);
		const file = Buffer.concat([
			Buffer.from([
				...u32(12 + meta.length + 8 + places.length),
				...Buffer.from('meta'),
				0,
				0,
				0,
				0
			]),
			meta,
			Buffer.from([...u32(8 + places.length), ...Buffer.from('iloc')]),
			places
		]);
		expect(withoutPhotoData(new Uint8Array(file), 'avif')).toBeNull();
		expect(performance.now() - started).toBeLessThan(5000);
	});
});

describe('every export', () => {
	const file = (b: Uint8Array): BookFile => ({ name: 'x', mime: '', bytes: b });
	const files: Record<string, BookFile> = {
		jpeg: file(jpeg(exif(6))),
		png: file(pngWith(chunk('eXIf', exif(6)), chunk('iTXt', XMP))),
		gif: file(gif),
		webp: file(webp(vp8x(0x0c), VP8, riff('EXIF', exif(1)), riff('XMP ', XMP))),
		avif: file(avif(1))
	};
	const book = bookOf(
		[section('chapter', 'A', { body: body(...Object.keys(files).map((k) => p(image(k)))) })],
		{ cover: files.jpeg, image: async (src) => files[src] ?? null }
	);
	/** Everything in an export, whatever it is packed in. */
	async function inside(format: ExportFormat, options: object): Promise<[string, number]> {
		const { bytes: out } = await exportBook(book, format, { date: DATE, ...options } as never);
		if (format === 'html') {
			const page = new TextDecoder().decode(out);
			const pictures = [...page.matchAll(/data:image\/[a-z]+;base64,([^"')]+)/g)].map((m) =>
				Buffer.from(m[1], 'base64').toString('latin1')
			);
			return [page + pictures.join(), pictures.length];
		}
		const parts = [...(await unzip(out))].filter(([, b]) => b.length);
		const pictures = parts.filter(([name]) => /\.(?:jpg|png|gif|webp|avif)$/.test(name));
		return [parts.map(([, b]) => say(b)).join(), pictures.length];
	}

	it('has the pictures, the cover too, without it', async () => {
		for (const [format, options, count] of [
			['epub', {}, 5],
			['docx', { cover: true }, 4],
			['markdown', { layout: 'folder', cover: true }, 6],
			['html', {}, 5]
		] as [ExportFormat, object, number][]) {
			const [all, pictures] = await inside(format, options);
			expect(pictures, format).toBeGreaterThanOrEqual(count);
			expect(all, format).not.toContain('SECRET');
			expect(all, format).toContain(say(only(6)));
		}
	});

	it('says the size a picture is seen at, and Word is told how to turn it', async () => {
		const { bytes: page } = await exportBook(book, 'html', { date: DATE });
		expect(new TextDecoder().decode(page)).toContain('width="30" height="40"');
		const { bytes: word } = await exportBook(book, 'docx', { date: DATE });
		const xml = new TextDecoder().decode((await unzip(word)).get('word/document.xml'));
		const [wide, tall] = [40 * 9525, 30 * 9525];
		const spare = Math.round((wide - tall) / 2);
		expect(xml).toContain(
			`<wp:extent cx="${wide}" cy="${tall}"/><wp:effectExtent l="0" t="${spare}" r="0" b="${spare}"/>`
		);
		expect(xml).toContain(
			`<a:xfrm rot="5400000"><a:off x="0" y="0"/><a:ext cx="${wide}" cy="${tall}"/></a:xfrm>`
		);
	});

	it('leaves out a picture it cannot be taken out of, and says so', async () => {
		const files2 = bookOf([section('chapter', 'A', { body: body(p(image('x'))) })], {
			image: async () => file(avif(2))
		});
		const { bytes: page, notices } = await exportBook(files2, 'html', { date: DATE });
		expect(new TextDecoder().decode(page)).not.toContain('data:image');
		expect(notices.map((n) => n.message).join()).toContain('its photo details');
	});
});
