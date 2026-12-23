// The zip a book file is: written a part at a time, read by other programs,
// and, coming from anywhere, held to limits when it is read.
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { LIMITS, readZipFile } from './zipRead';
import { crc32, ZipWriter } from './zipWrite';
import { piecesSink } from './sink';

const words = (s: string) => new TextEncoder().encode(s);
async function made(put: (zip: ZipWriter) => Promise<void>, full?: number) {
	const sink = piecesSink();
	const zip = new ZipWriter(sink, new Date('2026-12-21T20:15:30Z'), full);
	await put(zip);
	await zip.finish();
	return sink.finish('application/zip');
}
const bytes = async (b: Blob) => new Uint8Array(await b.arrayBuffer());

describe('a zip written in pieces', () => {
	it('is read by another program', async () => {
		const photo = new Uint8Array(3_000_000).map((_, i) => (i * 7919) >> 3);
		const file = await made(async (zip) => {
			await zip.text('a/Olé.md', 'word '.repeat(5000));
			await zip.file('b.png', new Blob([photo]));
			await zip.text('empty.txt', '');
		});
		expect(file.size).toBeLessThan(photo.length + 2000);
		const other = await JSZip.loadAsync(await bytes(file), { checkCRC32: true });
		expect(Object.keys(other.files)).toEqual(['a/Olé.md', 'b.png', 'empty.txt']);
		expect(await other.file('a/Olé.md')!.async('string')).toBe('word '.repeat(5000));
		const b = await other.file('b.png')!.async('uint8array');
		expect(Buffer.compare(b, photo)).toBe(0);
		expect(other.file('b.png')!.date.toISOString()).toBe('2026-12-21T20:15:30.000Z');
	});

	it('is read back, in its longer form too', async () => {
		for (const full of [undefined, 10]) {
			const file = await made(async (zip) => {
				await zip.text('one.txt', 'One');
				await zip.text('two.txt', 'Two');
			}, full);
			const zip = await readZipFile(file);
			expect([...zip.paths]).toEqual(['one.txt', 'two.txt']);
			expect(await zip.text('two.txt')).toBe('Two');
			expect(await zip.text('three.txt')).toBeNull();
			const other = await JSZip.loadAsync(await bytes(file));
			expect(await other.file('two.txt')!.async('string')).toBe('Two');
		}
	});

	it('counts a check over pieces as over the whole', () => {
		expect(crc32(words('123456789'))).toBe(0xcbf43926);
		expect(crc32(words('6789'), crc32(words('12345')))).toBe(0xcbf43926);
	});
});

describe('a zip from a stranger', () => {
	const stranger = async (put: (zip: JSZip) => void) => {
		const zip = new JSZip();
		put(zip);
		return new Blob([
			(await zip.generateAsync({
				type: 'uint8array',
				compression: 'DEFLATE'
			})) as Uint8Array<ArrayBuffer>
		]);
	};

	it.each(['../up.md', '/etc/passwd', 'C:\\x.md', 'a/../../b'])('may not hold %s', async (path) => {
		const file = await made((zip) => zip.text(path, 'x'));
		await expect(readZipFile(file)).rejects.toThrow('lead outside it');
	});

	it('may not inflate past what one part may, nor all of them together', async () => {
		const bomb = await stranger((z) => {
			for (const n of ['a', 'b', 'c']) z.file(n, new Uint8Array(3_000_000));
		});
		const small = { ...LIMITS, harmless: 1_000_000 };
		await expect((await readZipFile(bomb, small)).text('a')).rejects.toThrow('more than Preston');
		const zip = await readZipFile(bomb, { ...LIMITS, least: 7_000_000 });
		await zip.file('a');
		await zip.file('b');
		await expect(zip.file('c')).rejects.toThrow('more than Preston');
	});

	it('may not hold more parts than there is room for', async () => {
		const file = await stranger((z) => {
			for (let i = 0; i < 20; i++) z.file(`${i}`, 'x');
		});
		await expect(readZipFile(file, { ...LIMITS, parts: 19 })).rejects.toThrow('more than Preston');
	});

	it('may not read one part under two names, nor two parts under one', async () => {
		const file = await bytes(
			await made(async (z) => {
				await z.text('aa', 'x'.repeat(100));
				await z.text('bb', 'y'.repeat(100));
			})
		);
		const view = new DataView(file.buffer);
		const list = view.getUint32(file.length - 22 + 16, true);
		const twice = file.slice();
		// The second entry's place is made the first's.
		new DataView(twice.buffer).setUint32(list + 48 + 42, 0, true);
		await expect(readZipFile(new Blob([twice]))).rejects.toThrow('damaged');
		const same = file.slice();
		same.set(words('AA'), list + 48 + 46);
		await expect(readZipFile(new Blob([same]))).rejects.toThrow('damaged');
	});

	it('is refused when cut short or not a zip', async () => {
		const file = await made((z) => z.text('a', 'x'));
		await expect(readZipFile(file.slice(0, file.size - 5))).rejects.toThrow('damaged');
		await expect(readZipFile(new Blob(['hello']))).rejects.toThrow('damaged');
	});
});
