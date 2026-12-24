// What an import dialog calls, through a worker (run.ts). It tells what somebody picked, and
// reads it with the reader for that, which loads only then. What it makes is a file as this
// app's own export is (pack.ts), so that everything from elsewhere is looked at, imported and
// undone the one way there is (server/internal/syncer/exchange.go).
import {
	bytesOf,
	given,
	isZip,
	MAX_ENTRIES,
	openZip,
	withoutRoot,
	type SourceFile
} from './archive';
import { ImportError, Pace, type ImportOptions } from './common';
import type { DetailedNotes } from './details';
import type { DokuWikiOptions } from './dokuwiki';
import type { Source } from './folder';
import type { ImportKind } from './kinds';

export { ImportError, type ImportOptions } from './common';
export type { DetailedNote, DetailedNotes, ImportedTemplate, NoteDetails } from './details';
export type { DokuWikiMedia, DokuWikiOptions, DokuWikiPage, DokuWikiSource } from './dokuwiki';

export type { ImportKind } from './kinds';

export interface Picked {
	kind: ImportKind;
	files: SourceFile[];
	/** What it is called: the file's name, or the folder's. */
	name: string;
	/** Files that were picked one by one. */
	single: boolean;
	/** It has Obsidian's own folder, so its notes' names are as they were given. */
	vault: boolean;
}

const TEXTS = /\.(?:md|markdown|mdown|mkd|mdx|txt|text|html?|xhtml|docx)$/i;
const NOTHING =
	'There is nothing in that this can read. Choose Markdown, text, HTML or Word files, a folder or .zip of them, or an export from Evernote, Google Keep, Notion, Joplin, DokuWiki or another Preston.';

/** What is in the archives among the files, in their place, as far as there are any. */
async function unpacked(list: SourceFile[], deep = 0): Promise<SourceFile[]> {
	const isPacked = (f: SourceFile) => /\.(?:zip|jex|tar)$/i.test(f.path);
	const packed = list.filter(isPacked);
	// Archives beside notes are files on them. Exports come as archives alone, or in one more.
	if (!packed.length || deep > 1 || list.some((f) => TEXTS.test(f.path))) return list;
	const out = list.filter((f) => !isPacked(f));
	for (const f of packed) {
		const bytes = await f.read();
		const inside = isZip(bytes)
			? openZip(bytes)
			: /\.zip$/i.test(f.path)
				? []
				: (await import('./joplin')).openTar(bytes);
		for (const x of await unpacked(inside, deep + 1)) out.push(x);
		if (out.length > MAX_ENTRIES) throw new ImportError('That is more files than an import takes.');
	}
	return out;
}

/** What was picked: a file, several, a folder (each with its path in it) or a zip of one. */
export async function openPicked(
	files: { path: string; bytes: Uint8Array | Blob }[]
): Promise<Picked> {
	if (!files.length) throw new ImportError('No files were chosen.');
	let list = given(files);
	const alone = files.length === 1 ? files[0] : null;
	let isPacked = false;
	if (alone && !/\.(?:docx|enex)$/i.test(alone.path)) {
		const bytes = await bytesOf(alone.bytes);
		if (isZip(bytes)) {
			// A Word file is a zip too, whatever this one is called.
			const inside = openZip(bytes);
			if (inside.some((f) => f.path === 'word/document.xml'))
				list = [{ ...list[0], path: `${alone.path.replace(/\.\w+$/, '')}.docx` }];
			else if (!/\.(?:odt|ods|xlsx|pptx|epub)$/i.test(alone.path)) {
				list = await unpacked(inside);
				isPacked = true;
			}
		}
	}
	if (!isPacked) {
		const before = list;
		list = await unpacked(list);
		isPacked = list !== before;
	}
	const vault =
		files.some((f) => /(?:^|\/)\.obsidian\//.test(f.path.replace(/\\/g, '/'))) ||
		list.some((f) => /(?:^|\/)[^/]+\.(?:canvas|base)$/.test(f.path));
	const { files: rooted, root } = withoutRoot(list);
	const name =
		root ||
		(alone
			? alone.path
					.split('/')
					.pop()!
					.replace(/(?:\.\w{2,7})+$/, '')
			: '') ||
		'Imported';
	const single = !isPacked && files.every((f) => !f.path.includes('/'));
	const as = (kind: ImportKind, files = rooted): Picked => ({ kind, files, name, single, vault });

	const has = (test: RegExp, of = list) => of.some((f) => test.test(f.path));
	if (has(/^preston\.json$/, rooted) || has(/^preston\.json$/)) return as('preston');
	if (has(/\.enex$/i)) return as('evernote');
	if (has(/^manifest\.json$/) && has(/^workspace\.json$/)) return as('mila', list);
	if (has(/^daphne\.json$/, rooted)) return as('daphne');
	const notes = list.filter((f) => TEXTS.test(f.path));
	if (
		has(/(?:^|\/)Keep\/[^/]+\.json$/i) ||
		(has(/\.json$/i) && notes.every((f) => /\.html$/i.test(f.path)))
	)
		if (await isFromKeep(list)) return as('keep', list);
	const { isJoplin } = await import('./joplin');
	if (isJoplin(list)) return as('joplin', list);
	const { isNotion } = await import('./notion');
	if (isNotion(list)) return as('notion', rooted);
	// A wiki's pages are .txt files in a folder of this name, beside its media.
	if (has(/(?:^|\/)pages\/.+\.txt$/i) && !has(/\.(?:md|markdown|html?|docx)$/i))
		return as('dokuwiki', list);
	if (!notes.length) throw new ImportError(NOTHING);
	return as('markdown', single ? list : rooted);
}

async function isFromKeep(files: SourceFile[]): Promise<boolean> {
	const { isKeep } = await import('./keep');
	for (const f of files.filter((f) => /\.json$/i.test(f.path)).slice(0, 5))
		try {
			if (isKeep(JSON.parse(new TextDecoder().decode(await f.read(20 << 20))))) return true;
		} catch (err) {
			if (!(err instanceof SyntaxError)) throw err;
		}
	return false;
}

async function sourceOf({ kind, files, name, single, vault }: Picked, pace: Pace): Promise<Source> {
	switch (kind) {
		case 'evernote':
			return (await import('./evernote')).readEvernote(files, pace);
		case 'keep':
			return (await import('./keep')).readKeep(files, pace);
		case 'joplin':
			return (await import('./joplin')).readJoplin(files, name, pace);
		case 'notion':
			return (await import('./notion')).readNotion(files, name, pace);
		case 'mila':
			return (await import('./mila')).readMila(files, pace);
		case 'daphne':
			return (await import('./daphne')).readDaphne(files, name, pace);
		default:
			return { name, files, single, named: vault };
	}
}

export interface Foreign extends DetailedNotes {
	name: string;
	/** Its notes go into no subnotebook of their own. */
	single: boolean;
}

/** Whatever was picked, as notes. */
export async function readNotes(picked: Picked, options: DokuWikiOptions = {}): Promise<Foreign> {
	const pace = new Pace(options);
	const part = (from: number, to: number): ImportOptions => ({
		signal: options.signal,
		onProgress: options.onProgress && ((f) => options.onProgress!(from + (to - from) * f))
	});
	if (picked.kind === 'dokuwiki') {
		const { importDokuWiki, readDokuWikiFiles } = await import('./dokuwiki');
		const wiki = await readDokuWikiFiles(picked.files, { ...options, ...part(0, 0.2) });
		const made = await importDokuWiki(wiki, { ...options, ...part(0.2, 1) });
		return { ...made, name: picked.name, single: false };
	}
	const { importMarkdownNotes } = await import('./markdown');
	const source = await sourceOf(picked, pace.part(0, 0.3));
	const made = await importMarkdownNotes(source.files, {
		...part(0.3, 1),
		about: source.about,
		places: source.places,
		named: source.named,
		index: source.index,
		drawings: source.drawings,
		loose: !source.single
	});
	return {
		...made,
		name: source.name,
		single: !!source.single,
		notices: [...(source.notices?.list() ?? []), ...made.notices]
	};
}

export interface Made {
	zip: Blob;
	kind: ImportKind;
	name: string;
	notices: Foreign['notices'];
}

/** Whatever was picked, as a file this app's server imports. */
export async function convert(picked: Picked, options: ImportOptions = {}): Promise<Made> {
	const { pack, packFiles } = await import('./pack');
	const pace = new Pace(options);
	if (picked.kind === 'preston')
		return {
			zip: await packFiles(picked.files, pace),
			kind: picked.kind,
			name: picked.name,
			notices: []
		};
	const notes = await readNotes(picked, {
		signal: options.signal,
		onProgress: (f) => options.onProgress?.(0.8 * f)
	});
	const { zip, notices } = await pack(notes, pace.part(0.8, 1));
	pace.done();
	return { zip, kind: picked.kind, name: notes.name, notices };
}
