import { describe, expect, it } from 'vitest';
import type { BookFile } from '../book/types';
import { exportDocx } from './docx';
import { exportEpub } from './epub';
import { pictureFacts } from './pictures';
import { body, bookOf, DATE, image, p, png, section, unzip } from './testBook';

const bytes = (...parts: (string | number[])[]) =>
	new Uint8Array(parts.flatMap((x) => (typeof x === 'string' ? [...Buffer.from(x, 'latin1')] : x)));

const jpeg = bytes([
	0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc2, 0, 11, 8, 0, 30, 0, 40, 1, 1, 0x11, 0, 0xff, 0xd9
]);
const frame = [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 1, 0, 0];
const gif = (frames: number) =>
	bytes('GIF89a', [5, 0, 6, 0, 0, 0, 0], ...Array.from({ length: frames }, () => frame), [0x3b]);
const webp = bytes('RIFF', [0, 0, 0, 0], 'WEBPVP8X', [10, 0, 0, 0, 2, 0, 0, 0, 9, 0, 0, 19, 0, 0]);
const svg = bytes('<?xml version="1.0"?><svg onload="alert(1)"><script>1</script></svg>');

describe('what a picture is', () => {
	it('comes from its bytes', () => {
		expect(pictureFacts(png(7, 9))).toEqual({ kind: 'png', width: 7, height: 9, moves: false });
		expect(pictureFacts(jpeg)).toEqual({ kind: 'jpeg', width: 40, height: 30, moves: false });
		expect(pictureFacts(gif(1))).toEqual({ kind: 'gif', width: 5, height: 6, moves: false });
		expect(pictureFacts(gif(2))!.moves).toBe(true);
		expect(pictureFacts(webp)).toEqual({ kind: 'webp', width: 10, height: 20, moves: true });
		expect(pictureFacts(svg)!.kind).toBe('svg');
		expect(pictureFacts(bytes('<html><script>alert(1)</script></html>'))).toBeNull();
		expect(pictureFacts(new Uint8Array())).toBeNull();
	});

	it('is read safely from a file cut short anywhere', () => {
		for (const whole of [png(7, 9), jpeg, gif(2), webp])
			for (let n = 0; n < whole.length; n++)
				expect(() => pictureFacts(whole.slice(0, n))).not.toThrow();
	});
});

describe('pictures in an export', () => {
	const files: Record<string, BookFile> = Object.fromEntries(
		// Every one of them says it is a PNG.
		Object.entries({ png: png(4, 4), svg, webp, junk: bytes('not a picture at all') }).map(
			([k, b]) => [k, { name: '../../x.png', mime: 'image/png', bytes: b }]
		)
	);
	const asked: string[] = [];
	const book = bookOf(
		[
			section('chapter', 'A', {
				body: body(
					...[
						'png',
						'png',
						'svg',
						'webp',
						'junk',
						'gone',
						'throws',
						'https://evil.example/x.png'
					].map((src) => p(image(src, { alt: 'Seen' })))
				)
			})
		],
		{
			image: async (src) => {
				asked.push(src);
				if (src === 'throws') throw new Error('offline');
				return files[src] ?? null;
			}
		}
	);

	it('are asked for once, and those it cannot hold are said', async () => {
		const { bytes: out, notices } = await exportDocx(book, { date: DATE });
		expect([...(await unzip(out)).keys()].filter((n) => n.startsWith('word/media/'))).toEqual([
			'word/media/picture-001.png'
		]);
		expect(asked.filter((s) => s === 'png')).toHaveLength(1);
		// Outside a browser, WebP cannot be redrawn as something Word reads.
		expect(notices.map((n) => [n.kind, n.message.split('.')[0], n.count])).toEqual([
			['left-out', 'A picture was left out: this format cannot hold SVG files', 1],
			['left-out', 'A picture was left out: this format cannot hold WEBP files', 1],
			['left-out', 'A file that is not a picture was left out', 1],
			['missing', 'A picture could not be read, so it was left out', 3]
		]);
	});

	it('that move are not claimed to be free of hazards', async () => {
		const { bytes: out } = await exportEpub(book, { date: DATE });
		const opf = new TextDecoder().decode((await unzip(out)).get('EPUB/package.opf'));
		expect(opf).toContain('<meta property="schema:accessibilityHazard">unknown</meta>');
	});
});
