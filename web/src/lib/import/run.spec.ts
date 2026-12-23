import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { brokenWorker, fakeWorker, type FakeWorker } from '../export/helperFixture';
import { png } from '../export/testBook';
import { answerImports } from './answer';
import { checkBook, checkPages, sectionsOf } from './checking';
import { ImportError, openPicked, readBook, splitManuscript } from './index';
import { runImport } from './run';
import { zip } from './zipFixture';

const enc = new TextEncoder();
const word = new Uint8Array(readFileSync(new URL('./fixtures/typed.docx', import.meta.url)));
const story = [
	{
		path: 'a.md',
		bytes: enc.encode('# One\n\nx ![Lamp](lamp.png)\n\n***\n\ny\n\n## Two\n\nz\n')
	},
	{ path: 'lamp.png', bytes: png(3, 3) }
];
const never = async () => {
	throw new Error('It ran in the page.');
};
/** What differs from one run to the next. */
const plain = (value: unknown) =>
	JSON.parse(JSON.stringify(value, (k, v) => (k === 'id' ? undefined : v)));

describe('an import run apart from the page', () => {
	for (const [where, begin] of [
		['a worker', () => fakeWorker(answerImports)],
		['the page, where no worker can start', brokenWorker]
	] as const)
		it(`reads once in ${where}, and cuts as often as it is asked`, async () => {
			const workers: Worker[] = [];
			const run = runImport({
				start: () => (workers.push(begin()), workers[workers.length - 1])
			});
			expect(await run.open([{ path: 'a.docx', bytes: word }])).toBe('word');
			const seen: number[] = [];
			const about = await run.readBook({ onProgress: (f) => seen.push(f) });
			expect(seen.at(-1)).toBe(1);
			const m = await readBook(await openPicked([{ path: 'a.docx', bytes: word }]));
			expect(about).toEqual({
				title: m.title,
				author: m.author,
				notices: m.notices,
				found: m.found,
				suggested: m.suggested
			});
			const none = { ...about.suggested, lines: false, chapter: null, part: null, breaks: false };
			for (const choices of [undefined, none, about.suggested]) {
				const book = await run.split(choices);
				checkBook(book);
				expect(plain(book)).toEqual(plain(splitManuscript(m, choices)));
			}
			run.close();
			expect(workers).toHaveLength(1);
		});

	it('sends the pictures over once, and has them in every book', async () => {
		let worker: FakeWorker | null = null;
		const run = runImport({ start: () => (worker = fakeWorker(answerImports)), inPage: never });
		await run.open(story);
		const { suggested } = await run.readBook();
		const [one, two] = [
			await run.split(suggested),
			await run.split({ ...suggested, breaks: false })
		];
		expect(one.files.map((f) => f.name)).toEqual(['lamp.png']);
		expect(one.files[0].bytes).toEqual(png(3, 3));
		expect(two.files[0]).toBe(one.files[0]);
		expect(sectionsOf(one.sections).length).toBeGreaterThan(sectionsOf(two.sections).length);
		// Read again, it is all there still.
		await run.readBook();
		expect((await run.split()).files[0].bytes).toEqual(png(3, 3));
		run.close();
		expect(worker!.ended).toBe(true);
		await expect(run.split()).rejects.toThrow();
	});

	it('reads files only as it needs them, and says when one is gone', async () => {
		const run = runImport({ start: () => fakeWorker(answerImports), inPage: never });
		expect(await run.open([{ path: 'a.docx', bytes: new Blob([word]) }])).toBe('word');
		checkBook((await run.readBook(), await run.split()));
		const wiki = zip({ 'data/pages/a/b.txt': '====== Bell ======\nx' });
		expect(await run.open([{ path: 'a.zip', bytes: new Blob([wiki as BlobPart]) }])).toBe(
			'dokuwiki'
		);
		const pages = await run.readPages();
		checkPages(pages);
		expect(pages.pages.map((p) => p.title)).toContain('Bell');
		// What was read before is not taken for this.
		await expect(run.split()).rejects.toThrow('The files have not been read yet.');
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
		await expect(wrong).rejects.toThrow(/Choose a Word file/);
		await expect(run.readBook()).rejects.toThrow('No files were chosen.');
		await run.open([{ path: 'a.docx', bytes: enc.encode('not a zip') }]);
		await expect(run.readBook()).rejects.toThrow(/could not be read as a Word document/);
		await run.open(story);
		expect((await run.readBook()).found.headings).toEqual({ 1: 1, 2: 1 });
		run.close();
	});

	it('stops when told to, and can be asked again', async () => {
		for (const start of [() => fakeWorker(answerImports), brokenWorker]) {
			const run = runImport({ start });
			await run.open([{ path: 'a.md', bytes: enc.encode('word *more*\n\n'.repeat(20_000)) }]);
			const stop = new AbortController();
			const reading = run.readBook({
				signal: stop.signal,
				onProgress: () => stop.abort(new Error('stopped'))
			});
			await expect(reading).rejects.toThrow('stopped');
			await expect(run.split()).rejects.toThrow('The files have not been read yet.');
			await run.open(story);
			await run.readBook();
			checkBook(await run.split());
			run.close();
		}
	});
});
