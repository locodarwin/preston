import { describe, expect, it } from 'vitest';
import { exportBook, ExportError, type ExportFormat, type ExportOptions } from './index';
import { body, bookOf, DATE, fullBook, p, section } from './testBook';

const EVERY: [ExportFormat, object][] = [
	['epub', {}],
	['docx', {}],
	['manuscript', { form: 'novel' }],
	['html', {}],
	['text', { wrap: 72 }],
	['markdown', {}],
	['markdown', { layout: 'folder' }]
];
const run = (format: ExportFormat, options: object, book = fullBook()) =>
	exportBook(book, format, { date: DATE, ...options } as ExportOptions[typeof format]);

it('dates the files in a zip as told, not by the clock', async () => {
	const { bytes } = await run('epub', {});
	const { default: JSZip } = await import('jszip');
	const zip = await JSZip.loadAsync(bytes);
	// A zip counts in steps of two seconds.
	for (const file of Object.values(zip.files))
		expect(file.date.toISOString()).toBe('2027-03-04T05:06:06.000Z');
});

describe.each(EVERY)('%s %j', (format, options) => {
	it('gives the same bytes for the same book and date', async () => {
		const [a, b] = [await run(format, options), await run(format, options)];
		expect(a.bytes.length).toBeGreaterThan(500);
		expect(Buffer.compare(a.bytes, b.bytes)).toBe(0);
		expect(a.notices).toEqual(b.notices);
	});

	it('tells how far along it is, forward only, up to the end', async () => {
		const seen: number[] = [];
		await run(format, { ...options, onProgress: (n: number) => seen.push(n) });
		expect(seen).toEqual([...seen].sort((a, b) => a - b));
		expect(seen[seen.length - 1]).toBe(1);
	});

	it('stops when called off, before and during', async () => {
		await expect(run(format, { ...options, signal: AbortSignal.abort() })).rejects.toThrow(
			/abort/i
		);
		const stop = new AbortController();
		const late = run(format, { ...options, signal: stop.signal, onProgress: () => stop.abort() });
		await expect(late).rejects.toThrow(/abort/i);
	});

	it('refuses an empty book', async () => {
		await expect(run(format, options, bookOf([]))).rejects.toThrow(ExportError);
	});

	it('writes a 200,000 word book in good time', async () => {
		const text = 'The harbor had gone quiet before the bell and nobody had counted the masts yet. ';
		const scene = () =>
			section('scene', 'S', { body: body(...Array.from({ length: 27 }, () => p(text.repeat(5)))) });
		const chapters = Array.from({ length: 50 }, (_, i) =>
			section('chapter', `C${i}`, { children: [scene(), scene()] })
		);
		const start = performance.now();
		await run(format, options, bookOf(chapters));
		expect(performance.now() - start).toBeLessThan(5000);
	});
});
