// Markdown and plain text, one file or many, as pages.
import type { JSONContent } from '@tiptap/core';
import { byPath, resolvePath, withoutRoot, type SourceFile } from './archive';
import {
	cleanText,
	ImportError,
	MAX_TITLE,
	Pace,
	type ImportOptions,
	type Notices
} from './common';
import { numbered } from './dokuwikiPage';
import { detailsOf, type DetailedPage, type DetailedPages } from './details';
import { field } from './frontMatter';
import { WIKI_LINK } from './markdownText';
import { docOf, heading, plain, rule, text } from './nodes';
import { isTextPath, MARKDOWN, TEXT, Texts, type Doc } from './textFiles';

/** A file's or folder's name as words, without the number that keeps it in order: "03-the_oar" is "the oar". */
function nameOf(path: string): string {
	const name = path.split('/').pop()!.replace(MARKDOWN, '').replace(TEXT, '');
	const s = cleanText(name)
		.replace(/_+/g, ' ')
		.replace(/(\S)-(?=\S)/g, '$1 ')
		.replace(/\s+/g, ' ')
		.trim();
	const words = s.replace(/^\d{1,4}\s*[.)-]?\s+(?=\S)/, '') || s || 'Untitled';
	return words[0].toUpperCase() + words.slice(1);
}
const oneLine = (s: string) => cleanText(s).replace(/\s+/g, ' ').trim();
const folderOf = (path: string) => path.split('/').slice(0, -1).join('/');

function textsOf(files: SourceFile[], notices: Notices): SourceFile[] {
	const list = files.filter((f) => isTextPath(f.path)).sort((a, b) => byPath(a.path, b.path));
	if (!list.length) throw new ImportError('There are no Markdown or text files there.');
	const others = files.filter((f) => /\.(?:docx?|odt|rtf|html?|pages|pdf)$/i.test(f.path));
	notices.add('left-out', '', 'Files that are not Markdown or text were left out.', others.length);
	return list;
}

const isIndex = (path: string) => /(?:^|\/)(?:index|readme|_index|start|home)\.\w+$/i.test(path);

/** Markdown and text files as pages, each folder a page with the others under it. */
export async function importMarkdownPages(
	given: SourceFile[],
	options: ImportOptions = {}
): Promise<DetailedPages> {
	const pace = new Pace(options);
	const { files } = withoutRoot(given);
	const t = new Texts(files);
	const docs = await t.read(textsOf(files, t.notices), pace.part(0, 0.7), true);
	if (!docs.length) throw new ImportError('There is no text in those files.');
	await t.readPictures(docs, pace.part(0.7, 0.8), true);

	// Two files whose names differ only in how they end are two pages.
	const paths = new Map<string, string>();
	const byLower = new Map<string, string>();
	for (const d of docs) {
		let path = d.path.replace(/\.\w+$/, '');
		if (byLower.has(path.toLowerCase())) path = d.path;
		byLower.set(path.toLowerCase(), path);
		paths.set(d.path, path);
	}
	// A folder's page is its index, or a file of its name in it or beside it.
	const indexes = new Map<string, string>();
	for (const d of docs)
		if (isIndex(d.path) && !indexes.has(folderOf(d.path)))
			indexes.set(folderOf(d.path), paths.get(d.path)!);
	const folders = new Map<string, string>();
	const made: string[] = [];
	for (const d of docs)
		for (let dir = folderOf(d.path); dir && !folders.has(dir); dir = folderOf(dir)) {
			const name = dir.split('/').pop()!;
			let page =
				indexes.get(dir) ??
				byLower.get(`${dir}/${name}`.toLowerCase()) ??
				byLower.get(dir.toLowerCase());
			if (!page) made.push((page = dir));
			folders.set(dir, page);
		}
	const byFolder = new Map([...folders].map(([dir, page]) => [dir.toLowerCase(), page]));
	const parentOf = (path: string): string | null => {
		for (let dir = folderOf(path); dir; dir = folderOf(dir)) {
			const page = folders.get(dir)!;
			if (page !== path) return page;
		}
		return null;
	};

	const planned = new Set<string>();
	const linkFrom =
		(d: Doc) =>
		(href: string): string | null => {
			const wiki = href.startsWith(WIKI_LINK);
			let to = wiki ? href.slice(WIKI_LINK.length) : href;
			if (!wiki)
				try {
					to = decodeURI(to);
				} catch {
					// As typed, then.
				}
			const [name, section = ''] = to.split('#', 2);
			const anchor = section
				.trim()
				.toLowerCase()
				.replace(/[^\p{L}\p{N}_-]+/gu, '-');
			const at = (path: string) => `import-page:${path}${anchor && `#${anchor}`}`;
			if (!name.trim()) return anchor ? at(paths.get(d.path)!) : null;
			const file = t.folder.find(d.path, href, ['', '.md', '.markdown', '.txt']);
			if (file) return paths.has(file.path) ? at(paths.get(file.path)!) : null;
			// A page nobody has written: a [[name]], or a path to a Markdown file or a folder.
			const clean = oneLine(name.replace(/\?.*$/s, ''));
			const path = wiki ? resolvePath('', clean) : resolvePath(d.path, clean);
			const missing = path?.replace(MARKDOWN, '');
			if (!missing) return null;
			const folder = byFolder.get(missing.toLowerCase());
			if (folder) return at(folder);
			if (!wiki && !MARKDOWN.test(clean)) return null;
			planned.add(missing);
			return at(missing);
		};

	const pages: DetailedPage[] = [];
	const settling = pace.part(0.8, 1);
	for (const [i, d] of docs.entries()) {
		await settling.step(i / docs.length);
		const path = paths.get(d.path)!;
		const link = linkFrom(d);
		let blocks: JSONContent[] = d.read
			? d.read.blocks
					.map((b) => t.settle(b.node, d.path, link))
					// A script or remark that was a paragraph of its own leaves nothing.
					.filter((b) => b.type !== 'paragraph' || b.content?.length)
			: d.lines;
		const first = blocks[0]?.type === 'heading' ? oneLine(plain(blocks[0])) : '';
		const index = isIndex(d.path) && folderOf(d.path);
		let title = oneLine(field(d.front, 'title')) || first || nameOf(index || d.path);
		// The page's title shows above it: its heading is not said twice.
		if (first && first === title) blocks = blocks.slice(1);
		const details = detailsOf(d.front, (name) => {
			const to = link(`${WIKI_LINK}${name}`)?.slice('import-page:'.length).split('#')[0];
			return to && !planned.has(to) ? to : null;
		});
		if (d.read?.notes.size) {
			blocks.push(rule());
			for (const [n, body] of d.read.notes)
				blocks.push(
					...numbered(
						n,
						body.map((b) => t.settle(b, d.path, link))
					)
				);
			t.notices.add(
				'changed',
				d.path,
				'Footnotes were moved to the end of the note.',
				d.read.notes.size
			);
		}
		if (title.length > MAX_TITLE) {
			t.notices.add('changed', d.path, 'A long title was cut short, and is whole in the note.');
			blocks = [heading(1, [text(title)]), ...blocks];
			title = `${title.slice(0, MAX_TITLE - 1).trimEnd()}\u2026`;
		}
		pages.push({
			path,
			parent: parentOf(path),
			title,
			body: docOf(blocks),
			...(details ? { details } : {})
		});
	}
	for (const path of made)
		pages.push({
			path,
			parent: parentOf(path),
			title: nameOf(path).slice(0, MAX_TITLE),
			body: docOf([])
		});
	pace.done();
	return {
		pages: parentsFirst(pages),
		files: t.files.list,
		planned: [...planned].sort(),
		notices: t.notices.list()
	};
}

/** Each page after the one it is under, by the names of their files. */
function parentsFirst(pages: DetailedPage[]): DetailedPage[] {
	const under = new Map<string | null, DetailedPage[]>();
	for (const p of [...pages].sort((a, b) => byPath(a.path, b.path))) {
		const list = under.get(p.parent);
		if (list) list.push(p);
		else under.set(p.parent, [p]);
	}
	const out: DetailedPage[] = [];
	const add = (parent: string | null) => {
		for (const p of under.get(parent) ?? []) {
			out.push(p);
			add(p.path);
		}
	};
	add(null);
	return out;
}
