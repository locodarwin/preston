// Imports files without holding the page up:
//
//   const run = runImport();
//   const kind = await run.open(files); // each a path and its File
//   const about = await run.readBook({ signal, onProgress });
//   const book = await run.split(about.suggested); // again for each change of choices
//   run.close(); // always, when the dialog closes
//
// or `run.readPages(options)` for a wiki. What was read stays in a worker
// until then, or in the page where no worker can start. Every error but a
// signal's own reason is an ImportError with a message for people.
import type { BookFile, ImportedBook } from '../book/types';
import { Helper, type HelperOptions } from '../export/helper';
import type { PickedFile } from './answer';
import { ImportError, type ImportOptions } from './common';
import type { DetailedPages } from './details';
import type { DokuWikiOptions } from './dokuwiki';
import type { ImportKind } from './index';
import type { Manuscript, SplitChoices } from './manuscript';
import { usedFiles } from './used';

export type { PickedFile } from './answer';

/** What there is to know of a manuscript to choose how to cut it. */
export type AboutManuscript = Omit<Manuscript, 'blocks' | 'files' | 'sections'>;

export interface ImportRun {
	/** Takes what was picked and says what it is. */
	open(files: PickedFile[]): Promise<ImportKind>;
	/** Reads a Word file, or Markdown and text files: the slow half. */
	readBook(options?: ImportOptions): Promise<AboutManuscript>;
	/** The book it makes when cut by these choices, or by those that suit it best. */
	split(choices?: SplitChoices): Promise<ImportedBook>;
	/** Reads a wiki, or Markdown and text files, as pages of a bible. */
	readPages(options?: DokuWikiOptions): Promise<DetailedPages>;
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
	let pictures: BookFile[] = [];
	return {
		open: (files) => helper.ask('open', files),
		async readBook(options) {
			const read = await helper.ask<{ about: AboutManuscript; files: BookFile[] }>(
				'book',
				null,
				options
			);
			pictures = read.files;
			return read.about;
		},
		async split(choices) {
			const book = await helper.ask<ImportedBook>('split', choices);
			return { ...book, files: usedFiles(book.sections, pictures) };
		},
		readPages: ({ signal, onProgress, ...options } = {}) =>
			helper.ask('pages', options, { signal, onProgress }),
		close: () => helper.close()
	};
}
