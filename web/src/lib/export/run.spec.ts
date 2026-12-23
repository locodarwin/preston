import { describe, expect, it, vi } from 'vitest';
import type { BookFile } from '../book/types';
import { answerExports } from './answer';
import { serve } from './helper';
import { brokenWorker, fakeWorker, type FakeWorker } from './helperFixture';
import { exportBook, ExportError } from './index';
import { runExport } from './run';
import { body, bookOf, DATE, fullBook, image, p, png, section } from './testBook';

/** Runs in a fake worker, which is kept to look at. */
function inWorker() {
	const made: FakeWorker[] = [];
	const start = () => {
		made.push(fakeWorker(answerExports));
		return made[made.length - 1];
	};
	return { made, start };
}
const never = async () => {
	throw new Error('It ran in the page.');
};
const long = () =>
	bookOf([
		section('chapter', 'A', {
			body: body(...Array.from({ length: 30_000 }, () => p('word '.repeat(9))))
		})
	]);

describe('an export run apart from the page', () => {
	it('gives the same file and notices, and ends its worker', async () => {
		for (const format of ['epub', 'docx', 'markdown', 'html'] as const) {
			const { made, start } = inWorker();
			const seen: number[] = [];
			const options = { date: DATE, onProgress: (n: number) => seen.push(n) };
			const got = await runExport(fullBook(), format, options, { start, inPage: never });
			expect(got).toEqual(await exportBook(fullBook(), format, { date: DATE }));
			expect(seen.length).toBeGreaterThan(0);
			expect(seen).toEqual([...seen].sort((a, b) => a - b));
			expect(made.map((w) => w.ended)).toEqual([true]);
		}
	});

	it('works in the page where no worker can start', async () => {
		const want = await exportBook(fullBook(), 'epub', { date: DATE });
		const cannot = [
			brokenWorker,
			() => {
				throw new Error('Blocked.');
			}
		];
		for (const start of cannot)
			expect(await runExport(fullBook(), 'epub', { date: DATE }, { start })).toEqual(want);
		// As here, where there are none at all.
		expect(await runExport(fullBook(), 'epub', { date: DATE })).toEqual(want);
	});

	it('asks the page for each picture, once, and copies no more than it', async () => {
		const file = png(4, 4);
		const shared = new Uint8Array(1_000_000);
		shared.set(file, 500);
		const files: Record<string, BookFile> = {
			a: { name: 'a', mime: '', bytes: shared.subarray(500, 500 + file.length) }
		};
		const asked: string[] = [];
		const book = bookOf(
			[
				section('chapter', 'A', {
					body: body(...['a', 'a', 'gone', 'throws'].map((s) => p(image(s))))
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
		const { made, start } = inWorker();
		const { notices } = await runExport(book, 'html', { date: DATE }, { start, inPage: never });
		expect(asked).toEqual(['a', 'gone', 'throws']);
		expect(notices).toContainEqual(expect.objectContaining({ kind: 'missing', count: 2 }));
		const sent = made[0].heard.filter((m) => m.say === 'answer') as unknown as {
			value: BookFile;
		}[];
		expect(sent[0].value.bytes.buffer.byteLength).toBe(file.length);
		// The page still has its own.
		expect(files.a.bytes).toHaveLength(file.length);
	});

	it('stops at once when called off, wherever it runs', async () => {
		const { made, start } = inWorker();
		for (const parts of [{ start, inPage: never }, { start: brokenWorker }]) {
			const stop = new AbortController();
			const running = runExport(
				long(),
				'epub',
				{ signal: stop.signal, onProgress: () => stop.abort(new Error('called off')) },
				parts
			);
			await expect(running).rejects.toThrow('called off');
		}
		expect(made[0].ended).toBe(true);
		await expect(
			runExport(long(), 'epub', { signal: AbortSignal.abort(new Error('before')) }, { start })
		).rejects.toThrow('before');
		expect(made).toHaveLength(1);
	});

	it('says what went wrong in words for people', async () => {
		const { start } = inWorker();
		const empty = runExport(bookOf([]), 'epub', {}, { start });
		await expect(empty).rejects.toThrow(new ExportError('There is nothing to export.'));
		await expect(empty).rejects.toBeInstanceOf(ExportError);

		const broken = () =>
			fakeWorker((port) =>
				serve(
					port,
					{
						export() {
							throw new TypeError('x is undefined');
						}
					},
					(err): err is Error => err instanceof ExportError
				)
			);
		const failed = await runExport(fullBook(), 'epub', {}, { start: broken }).catch((e) => e);
		expect(failed).toBeInstanceOf(ExportError);
		expect(failed.message).toBe('The export could not be finished. Try again.');
		expect(failed.cause.message).toBe('TypeError: x is undefined');

		// A worker that dies halfway, as one out of memory does.
		const dying = () => {
			const worker = fakeWorker((port) => port.postMessage({ say: 'ready' }));
			setTimeout(() => worker.onerror?.({ message: 'out of memory' } as ErrorEvent), 20);
			return worker;
		};
		await expect(runExport(fullBook(), 'epub', {}, { start: dying })).rejects.toThrow(
			'The export could not be finished. Try again.'
		);
	});

	it('takes a book wrapped by what watches it, and chosen sections as a set', async () => {
		const watched = <T>(value: T): T =>
			typeof value !== 'object' || value === null || ArrayBuffer.isView(value)
				? value
				: (new Proxy(value, {
						get: (o, k) =>
							typeof o[k as never] === 'function' ? o[k as never] : watched(o[k as never])
					}) as T);
		expect(() => structuredClone(watched({ a: 1 }))).toThrow();
		const book = fullBook();
		const sections = new Set([book.sections[3].id]);
		const { start } = inWorker();
		const got = await runExport(
			{ ...book, sections: watched(book.sections) },
			'epub',
			{ date: DATE, sections },
			{ start, inPage: never }
		);
		expect(got.bytes).toEqual((await exportBook(book, 'epub', { date: DATE, sections })).bytes);
	});

	it('leaves nothing listening on a signal that lives on', async () => {
		const stop = new AbortController();
		const on = vi.spyOn(stop.signal, 'addEventListener');
		const off = vi.spyOn(stop.signal, 'removeEventListener');
		const { start } = inWorker();
		await runExport(fullBook(), 'text', { signal: stop.signal }, { start });
		expect(on).toHaveBeenCalledTimes(1);
		expect(off).toHaveBeenCalledTimes(1);
	});
});
