// Imports files without holding the page up:
//
//   const run = runImport();
//   const kind = await run.open(files); // each a path and its File
//   const { notes } = await run.readNotes({ signal, onProgress });
//   run.close(); // always, when the dialog closes
//
// What was picked stays in a worker until then, or in the page where no worker
// can start. Every error but a signal's own reason is an ImportError with a
// message for people.
import type { PickedFile } from './answer';
import { ImportError } from './common';
import type { DetailedNotes } from './details';
import type { DokuWikiOptions } from './dokuwiki';
import { Helper, type HelperOptions } from './helper';
import type { ImportKind } from './index';

export type { PickedFile } from './answer';

export interface ImportRun {
	/** Takes what was picked and says what it is. */
	open(files: PickedFile[]): Promise<ImportKind>;
	/** Reads it as notes. */
	readNotes(options?: DokuWikiOptions): Promise<DetailedNotes>;
	close(): void;
}

const start = () =>
	new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'import' });

export function runImport(parts: Partial<Pick<HelperOptions, 'start' | 'inPage'>> = {}): ImportRun {
	const helper = new Helper({
		start,
		inPage: async () => (await import('./answer')).answerImports,
		error: ImportError,
		sorry: 'The import could not be finished. Try again.',
		...parts
	});
	return {
		open: (files) => helper.ask('open', files),
		readNotes: ({ signal, onProgress, ...options } = {}) =>
			helper.ask('notes', options, { signal, onProgress }),
		close: () => helper.close()
	};
}
