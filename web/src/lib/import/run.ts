// Reads what somebody picked without holding the page up, and hands back a file the server
// imports (index.ts). It happens in a worker, or in the page where none can start. Every error
// but a signal's own reason is an ImportError with a message for people.
import type { PickedFile } from './answer';
import { ImportError } from './common';
import { Helper, type HelperOptions } from './helper';
import type { Made } from './index';

export type { PickedFile } from './answer';

const start = () =>
	new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'import' });

export async function convertPicked(
	files: PickedFile[],
	options: { signal: AbortSignal; onProgress: (done: number) => void },
	parts: Partial<Pick<HelperOptions, 'start' | 'inPage'>> = {}
): Promise<Made> {
	const helper = new Helper({
		start,
		inPage: async () => (await import('./answer')).answerImports,
		error: ImportError,
		sorry: 'The import could not be finished. Try again.',
		...parts
	});
	try {
		return await helper.ask<Made>('convert', files, options);
	} finally {
		helper.close();
	}
}
