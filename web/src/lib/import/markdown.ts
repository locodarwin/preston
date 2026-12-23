// Markdown and plain text, one file or many, as a manuscript (readManuscript)
// or as pages of a bible (importMarkdownPages). A folder this app exported
// says what each of its files is, and comes back as the book it was.
import type { JSONContent } from '@tiptap/core';
import {
	SECTION_KINDS,
	SECTION_ROLES,
	type BookSection,
	type SectionKind,
	type SectionRole
} from '../book/types';
import { uuid } from '../uuid';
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
import {
	block,
	lineBlock,
	markTitle,
	openingTitle,
	study,
	type Block,
	type Manuscript,
	type Note
} from './manuscript';
import { WIKI_LINK } from './markdownText';
import { docOf, heading, paragraph, plain, rule, text } from './nodes';
import { isTextPath, MARKDOWN, TEXT, Texts, type Doc } from './textFiles';

export { isTextPath } from './textFiles';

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

/** A text's blocks, as a manuscript has them. */
function blocksOf(t: Texts, d: Doc): Block[] {
	const out: Block[] = [];
	for (const b of d.read?.blocks ?? []) {
		const n = t.settle(b.node, d.path, null);
		const notes = notesOf(t, d, b.notes);
		if (n.type === 'horizontalRule') out.push(block('break', { node: n }));
		else if (n.type === 'heading') {
			const words = notes.reduce((s, x) => s.replace(`[${x.n}]`, ''), plain(n)).trim();
			// A # alone on a line is a scene break, and Markdown's empty heading.
			if (!words && !notes.length) out.push(block('break', { node: rule() }));
			else {
				const level = Number(n.attrs?.level) || 1;
				out.push(block('heading', { node: n, text: words, level, apart: true, notes }));
			}
		} else {
			const bold =
				!!n.content?.length && n.content.every((c) => c.marks?.some((m) => m.type === 'bold'));
			out.push(lineBlock(n, bold, notes));
		}
	}
	return [...out, ...d.lines];
}

function notesOf(t: Texts, d: Doc, numbers: number[]): Note[] {
	return numbers.map((n) => ({
		n,
		blocks: (d.read!.notes.get(n) ?? []).map((x) => t.settle(x, d.path, null))
	}));
}

const kindOf = (d: Doc): SectionKind | null => {
	const kind = field(d.front, 'kind');
	return SECTION_KINDS.find((k) => k === kind) ?? null;
};

const MANUSCRIPT = 'Manuscript/';
/** What this app says about its own folder, beside the text. */
const isReadme = (d: Doc) => d.path === 'README.txt';

/**
 * The sections of a folder this app exported (export/markdown.ts), where each
 * file says its kind and a folder's own words are its first file, numbered 0.
 * Null for any other folder.
 */
function writtenSections(t: Texts, docs: Doc[]): BookSection[] | null {
	const files = docs.filter((d) => d.path !== 'book.md' && !isReadme(d));
	if (!files.length || !files.every((d) => kindOf(d))) return null;
	// A book file and the desktop app's folder have the text in a folder of its own.
	const inside = files.every((d) => d.path.startsWith(MANUSCRIPT)) ? MANUSCRIPT.length : 0;
	const root: BookSection[] = [];
	const folders = new Map<string, BookSection>();
	for (const d of files) {
		const role = field(d.front, 'role') as SectionRole;
		const kind = kindOf(d)!;
		const title = oneLine(field(d.front, 'title'));
		const long = title.length > MAX_TITLE;
		const blocks = (d.read?.blocks ?? []).flatMap((b) => t.settle(b.node, d.path, null));
		const notes = (d.read?.blocks ?? []).flatMap((b) => notesOf(t, d, b.notes));
		const section: BookSection = {
			id: uuid(),
			kind,
			role: SECTION_ROLES.includes(role) ? role : '',
			title: long ? `${title.slice(0, MAX_TITLE - 1).trimEnd()}\u2026` : title,
			numbered:
				(kind === 'part' || kind === 'chapter') && !role && field(d.front, 'numbered') !== 'false',
			included: field(d.front, 'included') !== 'false',
			body: docOf([
				...(long ? [paragraph([text(title)])] : []),
				...blocks,
				...notes.flatMap((n) => numbered(n.n, n.blocks))
			]),
			children: []
		};
		const path = d.path.slice(inside);
		const folder = folderOf(path);
		const heads =
			folder !== '' && !folders.has(folder) && /^0+(?:\D|$)/.test(path.slice(folder.length + 1));
		if (heads) folders.set(folder, section);
		const into = folders.get(heads ? folderOf(folder) : folder);
		if (!into && (heads ? folderOf(folder) : folder)) return null;
		(into?.children ?? root).push(section);
	}
	return root;
}

/** Markdown and text files, in the order of their names, as one manuscript. */
export async function readManuscript(
	given: SourceFile[],
	options: ImportOptions = {}
): Promise<Manuscript> {
	const pace = new Pace(options);
	const { files, root } = withoutRoot(given);
	const t = new Texts(files);
	let docs = await t.read(textsOf(files, t.notices), pace.part(0, 0.8));
	await t.readPictures(docs, pace.part(0.8, 1));

	// This app's own folder keeps the book's details in a file with no text.
	const book =
		docs.length > 1 ? docs.find((d) => d.path === 'book.md' && !d.read?.blocks.length) : undefined;
	const sections = writtenSections(t, docs);
	if (sections) docs = docs.filter((d) => !isReadme(d));
	if (book) {
		docs = docs.filter((d) => d !== book);
		const more = book.front.fields
			.map(([k]) => k.replace(/_/g, ' '))
			.filter((k) => !/^(?:title|author)$/.test(k));
		if (more.length)
			t.notices.add(
				'left-out',
				'book.md',
				`Details of the book were left out: ${cleanText(more.join(', '))}.`
			);
	}

	const blocks: Block[] = [];
	const single = docs.length === 1;
	let folders: string[] = [];
	let details = 0;
	for (const d of docs) {
		if (!single) {
			const dirs = d.path.split('/').slice(0, -1);
			const same = dirs.findIndex((x, i) => x !== folders[i]);
			dirs.forEach((x, i) => {
				if (same >= 0 && i >= same) blocks.push(block('folder', { text: nameOf(x), level: i + 1 }));
			});
			folders = dirs;
			const title = oneLine(field(d.front, 'title')) || nameOf(d.path);
			blocks.push(block('file', { text: title, level: dirs.length + 1 }));
		}
		if (!sections)
			details += d.front.fields.filter(([k]) => !/^(?:title|authors?)$/i.test(k)).length;
		for (const b of blocksOf(t, d)) blocks.push(b);
	}
	if (!sections && !blocks.some((b) => b.node))
		throw new ImportError('There is no text in those files.');
	t.notices.add(
		'left-out',
		'',
		"Details above a file's text were left out, except its title and author.",
		details
	);
	if (single) markTitle(blocks);
	const opening = single ? openingTitle(blocks) : { title: '', author: '' };
	const about = book ?? (single ? docs[0] : null);
	const { found, suggested } = study(blocks);
	pace.done();
	return {
		title:
			oneLine((about && field(about.front, 'title')) ?? '') ||
			oneLine(blocks.find((b) => b.type === 'title')?.text ?? '') ||
			opening.title ||
			(root ? nameOf(root) : single ? nameOf(docs[0].path) : ''),
		author:
			oneLine(
				[...(book ? [book] : []), ...docs]
					.map((d) => field(d.front, 'author', 'authors'))
					.find(Boolean) ?? ''
			) || opening.author,
		blocks,
		files: t.files.list,
		sections,
		notices: t.notices.list(),
		found,
		suggested: { ...suggested, asWritten: sections !== null }
	};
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
			? d.read.blocks.map((b) => t.settle(b.node, d.path, link))
			: d.lines.flatMap((b) => b.node ?? []);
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
			for (const [n, note] of d.read.notes)
				blocks.push(
					...numbered(
						n,
						note.map((b) => t.settle(b, d.path, link))
					)
				);
			t.notices.add(
				'changed',
				d.path,
				'Footnotes were moved to the end of the page.',
				d.read.notes.size
			);
		}
		if (title.length > MAX_TITLE) {
			t.notices.add('changed', d.path, 'A long title was cut short, and is whole in the page.');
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
