import { describe, expect, it } from 'vitest';
import { answerImports } from './answer';
import { checkPages } from './checking';
import { brokenWorker, fakeWorker, type FakeWorker } from './helperFixture';
import { ImportError, openPicked, readPages } from './index';
import { runImport } from './run';
import { png, zip } from './zipFixture';

const enc = new TextEncoder();
const notes = [
	{ path: 'trip/a.md', bytes: enc.encode('# One\n\nx ![Lamp](lamp.png) and [[b]]\n') },
	{ path: 'trip/b.md', bytes: enc.encode('# Two\n\nz\n') },
	{ path: 'trip/lamp.png', bytes: png(3, 3) }
];
const never = async () => {
	throw new Error('It ran in the page.');
};

describe('an import run apart from the page', () => {
	for (const [where, begin] of [
		['a worker', () => fakeWorker(answerImports)],
		['the page, where no worker can start', brokenWorker]
	] as const)
		it(`reads in ${where}, as often as it is asked`, async () => {
			const workers: Worker[] = [];
			const run = runImport({
				start: () => (workers.push(begin()), workers[workers.length - 1])
			});
			expect(await run.open(notes)).toBe('markdown');
			const here = await readPages(await openPicked(notes));
			for (let i = 0; i < 2; i++) {
				const seen: number[] = [];
				const made = await run.readPages({ onProgress: (f) => seen.push(f) });
				checkPages(made);
				expect(made).toEqual(here);
				expect(seen.at(-1)).toBe(1);
			}
			run.close();
			expect(workers).toHaveLength(1);
		});

	it('brings the pictures over whole', async () => {
		let worker: FakeWorker | null = null;
		const run = runImport({ start: () => (worker = fakeWorker(answerImports)), inPage: never });
		await run.open(notes);
		const { files } = await run.readPages();
		expect(files.map((f) => f.name)).toEqual(['lamp.png']);
		expect(files[0].bytes).toEqual(png(3, 3));
		run.close();
		expect(worker!.ended).toBe(true);
		await expect(run.readPages()).rejects.toThrow();
	});

	it('reads files only as it needs them, and says when one is gone', async () => {
		const run = runImport({ start: () => fakeWorker(answerImports), inPage: never });
		const wiki = zip({ 'data/pages/a/b.txt': '====== Bell ======\nx' });
		expect(await run.open([{ path: 'a.zip', bytes: new Blob([wiki as BlobPart]) }])).toBe(
			'dokuwiki'
		);
		const pages = await run.readPages();
		checkPages(pages);
		expect(pages.pages.map((p) => p.title)).toContain('Bell');
		run.close();

		const gone = new Blob(['x']);
		gone.arrayBuffer = () => Promise.reject(new DOMException('', 'NotFoundError'));
		await expect(openPicked([{ path: 'a.zip', bytes: gone }])).rejects.toThrow(
			'A file could not be read. Choose it again.'
		);
		const huge = new Blob(['x']);
		Object.defineProperty(huge, 'size', { value: 501 << 20 });
		await expect(openPicked([{ path: 'a.zip', bytes: huge }])).rejects.toThrow(/larger than/);
	});

	it('says what is wrong in words for people, and goes on after', async () => {
		const run = runImport({ start: () => fakeWorker(answerImports), inPage: never });
		const wrong = run.open([{ path: 'a.png', bytes: new Uint8Array(3) }]);
		await expect(wrong).rejects.toBeInstanceOf(ImportError);
		await expect(wrong).rejects.toThrow(/Choose Markdown or text files/);
		await expect(run.readPages()).rejects.toThrow('No files were chosen.');
		await run.open([{ path: 'a.md', bytes: new Uint8Array(100) }]);
		await expect(run.readPages()).rejects.toThrow('There is no text in those files.');
		await run.open(notes);
		expect((await run.readPages()).pages).toHaveLength(2);
		run.close();
	});

	it('stops when told to, and can be asked again', async () => {
		for (const start of [() => fakeWorker(answerImports), brokenWorker]) {
			const run = runImport({ start });
			await run.open([{ path: 'a.md', bytes: enc.encode('word *more*\n\n'.repeat(20_000)) }]);
			const stop = new AbortController();
			const reading = run.readPages({
				signal: stop.signal,
				onProgress: () => stop.abort(new Error('stopped'))
			});
			await expect(reading).rejects.toThrow('stopped');
			await run.open(notes);
			checkPages(await run.readPages());
			run.close();
		}
	});
});
