// What an import dialog calls. It tells what somebody picked, and loads the
// reader for it only then: the Markdown one brings the editor's code along.
//
//   const picked = await openPicked(files);
//   const { pages } = await readPages(picked, { signal, onProgress });
//
// Everything here runs without a page, so it can run in a worker, and what it
// returns can be posted from one. run.ts does that: a page calls it instead.
import { bytesOf, given, isZip, openZip, type SourceFile } from './archive';
import { ImportError } from './common';
import type { DetailedPages } from './details';
import type { DokuWikiOptions } from './dokuwiki';

export { ImportError, type ImportOptions } from './common';
export type { DetailedPage, DetailedPages, ImportedTemplate, PageDetails } from './details';
export type { DokuWikiMedia, DokuWikiOptions, DokuWikiPage, DokuWikiSource } from './dokuwiki';

export type ImportKind = 'dokuwiki' | 'markdown';

export interface Picked {
	kind: ImportKind;
	files: SourceFile[];
}

/** What word processors and browsers save text as. */
const OTHER_WORDS = /\.(?:docx?|rtf|odt|fodt|sxw|pages|wps|wpd|html?)$/i;
const SAVE_AS_TEXT =
	'That kind of file can’t be imported. Save it as Markdown or plain text, and import that.';

/** What was picked: a file, several, a folder (each with its path in it) or a zip of one. */
export async function openPicked(
	files: { path: string; bytes: Uint8Array | Blob }[]
): Promise<Picked> {
	if (!files.length) throw new ImportError('No files were chosen.');
	let list = given(files);
	const alone = files.length === 1 ? await bytesOf(files[0].bytes) : null;
	if (alone && isZip(alone)) {
		list = openZip(alone);
		// Word processors' own files are zips too, whatever this one is called.
		if (list.some((f) => f.path === 'word/document.xml' || f.path === 'content.xml'))
			throw new ImportError(SAVE_AS_TEXT);
	}
	const texts = list.some((f) => /\.(?:md|markdown|mdown|mkd|mdx|txt|text)$/i.test(f.path));
	// A wiki's pages are .txt files in a folder of this name, beside its media.
	const wiki =
		list.some((f) => /(?:^|\/)pages\/.+\.txt$/i.test(f.path)) &&
		!list.some((f) => /\.(?:md|markdown)$/i.test(f.path));
	if (!wiki && !texts && [...files, ...list].some((f) => OTHER_WORDS.test(f.path)))
		throw new ImportError(SAVE_AS_TEXT);
	if (!wiki && !texts)
		throw new ImportError('Choose Markdown or text files, or a zip of a DokuWiki.');
	return { kind: wiki ? 'dokuwiki' : 'markdown', files: list };
}

/** A wiki, or Markdown and text files, as pages. */
export async function readPages(
	picked: Picked,
	options: DokuWikiOptions = {}
): Promise<DetailedPages> {
	if (picked.kind === 'markdown') {
		const { importMarkdownPages } = await import('./markdown');
		return importMarkdownPages(picked.files, options);
	}
	const { importDokuWiki, readDokuWikiFiles } = await import('./dokuwiki');
	const { onProgress } = options;
	const at = (from: number, to: number) => ({
		...options,
		onProgress: onProgress && ((f: number) => onProgress(from + (to - from) * f))
	});
	return importDokuWiki(await readDokuWikiFiles(picked.files, at(0, 0.2)), at(0.2, 1));
}
