import { describe, expect, it } from 'vitest';
import { answerImports } from './answer';
import { ImportError } from './common';
import { brokenWorker, fakeWorker, type FakeWorker } from './helperFixture';
import { convertPicked } from './run';

const enc = new TextEncoder();
const notes = [
	{ path: 'trip/a.md', bytes: enc.encode('# One\n\nand [[b]]\n') },
	{ path: 'trip/b.md', bytes: enc.encode('# Two\n\nz\n') }
];
const quiet = () => ({ signal: new AbortController().signal, onProgress: () => {} });
const never = async () => {
	throw new Error('It ran in the page.');
};

describe('an import run apart from the page', () => {
	it('is read in a worker, which ends with it', async () => {
		let worker: FakeWorker | null = null;
		const start = () => (worker = fakeWorker(answerImports));
		const seen: number[] = [];
		const options = { ...quiet(), onProgress: (f: number) => seen.push(f) };
		const made = await convertPicked(notes, options, { start, inPage: never });
		expect([made.kind, made.name]).toEqual(['markdown', 'trip']);
		expect(made.zip.size).toBeGreaterThan(500);
		expect(seen.at(-1)).toBe(1);
		expect(worker!.ended).toBe(true);
	});

	it('is read in the page where no worker can start', async () => {
		expect((await convertPicked(notes, quiet(), { start: brokenWorker })).kind).toBe('markdown');
	});

	it('says what is wrong in words for people', async () => {
		const start = () => fakeWorker(answerImports);
		const read = (path: string, bytes: Uint8Array | Blob) =>
			convertPicked([{ path, bytes }], quiet(), { start, inPage: never });
		await expect(read('a.png', new Uint8Array(3))).rejects.toBeInstanceOf(ImportError);
		await expect(read('a.md', new Uint8Array(100))).rejects.toThrow(
			'There is no text in those files.'
		);
	});

	it('stops when told to', async () => {
		const long = [{ path: 'a.md', bytes: enc.encode('word *more*\n\n'.repeat(20_000)) }];
		for (const start of [() => fakeWorker(answerImports), brokenWorker]) {
			const stop = new AbortController();
			const onProgress = () => stop.abort(new Error('stopped'));
			await expect(
				convertPicked(long, { signal: stop.signal, onProgress }, { start })
			).rejects.toThrow('stopped');
		}
	});
});
