// Reads a Word or Excel file for its viewer, in a worker that is ended when it takes too
// long. The file is anyone's, so it is never read in the page: where a browser starts no
// worker, there is no preview.
import { Helper } from '../import/helper';
import { LIMITS, OfficeError, type OfficeReason } from './office';
import type { ViewSheet } from './sheets';

/** How long a file may take, in milliseconds. */
const TIME = 10_000;

async function read<T>(name: 'word' | 'excel', src: string, signal: AbortSignal): Promise<T> {
	const res = await fetch(src, { signal });
	if (!res.ok) throw new Error(String(res.status));
	const blob = await res.blob();
	if (blob.size > LIMITS.file) throw new OfficeError('large');
	const bytes = new Uint8Array(await blob.arrayBuffer());
	const helper = new Helper({
		start: () =>
			new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'preview' }),
		inPage: () => Promise.reject(new Error('There are no workers here.')),
		error: OfficeError as new (message: string) => OfficeError,
		sorry: 'unreadable' satisfies OfficeReason
	});
	const late = new AbortController();
	const timer = setTimeout(() => late.abort(new OfficeError('large')), TIME);
	try {
		return await helper.ask<T>(name, bytes, { signal: AbortSignal.any([signal, late.signal]) });
	} finally {
		clearTimeout(timer);
		helper.close();
	}
}

/** A Word file of only what is drawn (word.ts). */
export const readWord = (src: string, signal: AbortSignal) => read<Uint8Array>('word', src, signal);
/** An Excel workbook's sheets. */
export const readExcel = (src: string, signal: AbortSignal) =>
	read<ViewSheet[]>('excel', src, signal);

/** Why a file isn't shown, for its viewer's page to say. */
export const reasonOf = (err: unknown): OfficeReason | null =>
	err instanceof OfficeError ? err.reason : null;
