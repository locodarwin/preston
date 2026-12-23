// What an import dialog calls. It tells what somebody picked, and loads the
// reader for it only then: the Markdown one brings the editor's code along.
//
//   const picked = await openPicked(files);
//   const m = await readBook(picked, { signal, onProgress });
//   const book = splitManuscript(m, choices); // again for each change of choices
//
// Everything here runs without a page, so it can run in a worker, and what it
// returns can be posted from one. run.ts does that: a page calls it instead.
import { bytesOf, given, isZip, openZip, type SourceFile } from './archive';
import { ImportError, SAVE_AS_WORD, type ImportOptions } from './common';
import type { DetailedPages } from './details';
import type { DokuWikiOptions } from './dokuwiki';
import type { Manuscript } from './manuscript';

export { ImportError, type ImportOptions } from './common';
export type { DetailedPage, DetailedPages, ImportedTemplate, PageDetails } from './details';
export type { DokuWikiMedia, DokuWikiOptions, DokuWikiPage, DokuWikiSource } from './dokuwiki';
export { splitManuscript, type Found, type Manuscript, type SplitChoices } from './manuscript';

export type ImportKind = 'word' | 'dokuwiki' | 'markdown';

export interface Picked {
	kind: ImportKind;
	files: SourceFile[];
}

const WORD = /\.docx$/i;
const OLD_WORD = /\.doc$/i;
/** What other programs save writing as. */
const OTHER_WORDS = /\.(?:rtf|odt|fodt|sxw|pages|wps|wpd|html?)$/i;

/** What was picked: a file, several, a folder (each with its path in it) or a zip of one. */
export async function openPicked(
	files: { path: string; bytes: Uint8Array | Blob }[]
): Promise<Picked> {
	if (!files.length) throw new ImportError('No files were chosen.');
	const alone = files.length === 1 ? files[0] : null;
	let list = given(files);
	const bytes = alone && !WORD.test(alone.path) ? await bytesOf(alone.bytes) : null;
	if (alone && bytes && isZip(bytes)) {
		list = openZip(bytes);
		// Word's own files are zips too, whatever this one is called.
		if (list.some((f) => f.path === 'word/document.xml'))
			return { kind: 'word', files: given([alone]) };
	}
	const texts = list.some((f) => /\.(?:md|markdown|mdown|mkd|mdx|txt|text)$/i.test(f.path));
	const words = list.filter((f) => WORD.test(f.path) || OLD_WORD.test(f.path));
	if (words.length && !texts) {
		if (words.length > 1) throw new ImportError('Import one Word file at a time.');
		return { kind: 'word', files: words };
	}
	// A wiki's pages are .txt files in a folder of this name, beside its media.
	const wiki =
		list.some((f) => /(?:^|\/)pages\/.+\.txt$/i.test(f.path)) &&
		!list.some((f) => /\.(?:md|markdown)$/i.test(f.path));
	if (!wiki && !texts && [...files, ...list].some((f) => OTHER_WORDS.test(f.path)))
		throw new ImportError(SAVE_AS_WORD);
	if (!wiki && !texts)
		throw new ImportError('Choose a Word file, Markdown or text files, or a zip of a DokuWiki.');
	return { kind: wiki ? 'dokuwiki' : 'markdown', files: list };
}

/** A Word file, or Markdown and text files, as a manuscript to split into a book. */
export async function readBook(picked: Picked, options: ImportOptions = {}): Promise<Manuscript> {
	if (picked.kind === 'word') {
		const { readDocx } = await import('./docx');
		return readDocx(await picked.files[0].read(), options);
	}
	const { readManuscript } = await import('./markdown');
	return readManuscript(picked.files, options);
}

/** A wiki, or Markdown and text files, as pages of a bible. */
export async function readPages(
	picked: Picked,
	options: DokuWikiOptions = {}
): Promise<DetailedPages> {
	if (picked.kind === 'word')
		throw new ImportError('A Word file can be imported as a book, not as pages.');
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
