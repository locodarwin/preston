// Exports: a book from lib/book/types.ts in, a file's bytes and what could not
// be carried over out. They need no server and no page, so they run offline
// and in a worker, and each format's code loads when it is first asked for.
// A page calls runExport (run.ts), which has a worker do it.
import type { Book } from '../book/types';
import type { DocxOptions } from './docx';
import type { EpubOptions } from './epub';
import type { HtmlOptions } from './html';
import type { ExportResult } from './job';
import type { ManuscriptOptions } from './manuscript';
import type { MarkdownOptions } from './markdown';
import type { TextOptions } from './plain';

export type {
	DocxOptions,
	EpubOptions,
	ExportResult,
	HtmlOptions,
	ManuscriptOptions,
	MarkdownOptions,
	TextOptions
};
export { ExportError, type JobOptions } from './job';
export { NUMBER_STYLES, type NumberStyle } from './labels';
export type { OrderOptions } from './order';

export interface ExportOptions {
	epub: EpubOptions;
	docx: DocxOptions;
	manuscript: ManuscriptOptions;
	markdown: MarkdownOptions;
	html: HtmlOptions;
	text: TextOptions;
}
export type ExportFormat = keyof ExportOptions;

const FORMATS: {
	[F in ExportFormat]: () => Promise<
		(book: Book, options: ExportOptions[F]) => Promise<ExportResult>
	>;
} = {
	epub: async () => (await import('./epub')).exportEpub,
	docx: async () => (await import('./docx')).exportDocx,
	manuscript: async () => (await import('./manuscript')).exportManuscript,
	markdown: async () => (await import('./markdown')).exportMarkdown,
	html: async () => (await import('./html')).exportHtml,
	text: async () => (await import('./plain')).exportText
};

/**
 * Makes a file of a book. Throws an ExportError when there is nothing to
 * export, and the signal's reason when it is called off.
 */
export async function exportBook<F extends ExportFormat>(
	book: Book,
	format: F,
	options: ExportOptions[F]
): Promise<ExportResult> {
	return (await FORMATS[format]())(book, options);
}
