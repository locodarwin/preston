// Exports a book without holding the page up:
//
//   const { name, mime, bytes, notices } = await runExport(book, 'epub', { signal, onProgress });
//
// The work is done in a worker, or in the page where none can start.
import type { Book } from '../book/types';
import type { Order } from './answer';
import { Helper, tight, type HelperOptions } from './helper';
import type { ExportFormat, ExportOptions } from './index';
import { ExportError, type ExportResult } from './job';

const start = () =>
	new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'export' });

/**
 * Makes a file of a book, as exportBook does. `book.image` is called in the
 * page. Every error but the signal's own reason is an ExportError with a
 * message for people.
 */
export async function runExport<F extends ExportFormat>(
	book: Book,
	format: F,
	options: ExportOptions[F],
	parts: Partial<Pick<HelperOptions, 'start' | 'inPage'>> = {}
): Promise<ExportResult> {
	const helper = new Helper({
		start,
		inPage: async () => (await import('./answer')).answerExports,
		error: ExportError,
		sorry: 'The export could not be finished. Try again.',
		...parts
	});
	const { image, ...rest } = book;
	const { signal, onProgress, ...plain } = options;
	const order: Order = {
		book: rest,
		format,
		options: { ...plain, ...(plain.sections ? { sections: [...plain.sections] } : {}) }
	};
	try {
		return await helper.ask<ExportResult>('export', order, {
			signal,
			onProgress,
			answer: async (src) => {
				const file = await image.call(book, src as string);
				return file && { ...file, bytes: tight(file.bytes) };
			}
		});
	} finally {
		helper.close();
	}
}
