// Markdown and plain text, one file or many, as notes.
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
import {
	addTags,
	detailsOf,
	timesOf,
	type About,
	type DetailedNote,
	type DetailedNotes,
	type ImportedDrawing,
	type NoteDetails
} from './details';
import { field } from './frontMatter';
import { NAME_LINK } from './markdownText';
import { docOf, heading, plain, rule, text } from './nodes';
import { HTML, isTextPath, MARKDOWN, Texts, withoutEnding, type Doc } from './textFiles';

export interface TextOptions extends ImportOptions {
	/** What the source says of the notes beside their texts, by path. */
	about?: Map<string, About & { attached?: string[] }>;
	/** The folders at the top are subnotebooks, and not notes. */
	places?: boolean;
	/** Names are as they are to be read, and are left so. */
	named?: boolean;
	/** Which files are what a folder itself says, beside the usual ones. */
	index?: RegExp;
	/** What the notes have drawn in them. Its pictures are named by their paths. */
	drawings?: ImportedDrawing[];
	/** Bring the files that no text has, for Files. */
	loose?: boolean;
}

/** A file's or folder's name as words, without the number that keeps it in order: "03-the_oar" is "the oar". */
function nameOf(path: string, named = false): string {
	const name = cleanText(withoutEnding(path.split('/').pop()!)).trim();
	if (named || /^\d{4}-\d\d(?:-\d\d)?(?!\d)/.test(name)) return name || 'Untitled';
	const s = name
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
	if (!list.length) throw new ImportError('There are no notes there that can be read.');
	const others = files.filter((f) => /\.(?:doc|odt|rtf|pages)$/i.test(f.path));
	notices.add(
		'left-out',
		'',
		'Older Word files, Pages, OpenDocument and rich text can’t be read as notes. Save them as .docx to import them.',
		others.length
	);
	return list;
}

const INDEX = /(?:^|\/)(?:index|readme|_index|start|home)\.\w+$/i;

/** Markdown and text files as notes, each folder a note with the others under it. */
export async function importMarkdownNotes(
	given: SourceFile[],
	options: TextOptions = {}
): Promise<DetailedNotes> {
	const pace = new Pace(options);
	const isIndex = (path: string) => INDEX.test(path) || !!options.index?.test(path);
	const { places = false } = options;
	const about: NonNullable<TextOptions['about']> = options.about ?? new Map();
	const files = places || options.about ? given : withoutRoot(given).files;
	const t = new Texts(files);
	const docs = await t.read(textsOf(files, t.notices), pace.part(0, 0.7), true);
	if (!docs.length) throw new ImportError('There is no text in those files.');
	const attached = new Map(
		docs.map((d) => [d.path, (about.get(d.path)?.attached ?? []).map((p) => `/${p}`)])
	);
	await t.readPictures(docs, pace.part(0.7, 0.8), true, attached);
	const hasNames = docs.some((d) => d.read?.blocks.some((b) => linksByName(b.node)));
	const isNamed = options.named || hasNames;

	// Two files whose names differ only in how they end are two notes.
	const paths = new Map<string, string>();
	const byLower = new Map<string, string>();
	for (const d of docs) {
		let path = withoutEnding(d.path);
		if (byLower.has(path.toLowerCase())) path = d.path;
		byLower.set(path.toLowerCase(), path);
		paths.set(d.path, path);
	}
	// A folder's note is its index, or a file of its name in it or beside it.
	const indexes = new Map<string, string>();
	for (const d of docs)
		if (isIndex(d.path) && !indexes.has(folderOf(d.path)))
			indexes.set(folderOf(d.path), paths.get(d.path)!);
	const folders = new Map<string, string>();
	const made: string[] = [];
	for (const d of docs)
		for (let dir = folderOf(d.path); dir && !folders.has(dir); dir = folderOf(dir)) {
			if (places && !dir.includes('/')) break;
			const name = dir.split('/').pop()!;
			let note =
				indexes.get(dir) ??
				byLower.get(`${dir}/${name}`.toLowerCase()) ??
				byLower.get(dir.toLowerCase());
			if (!note) made.push((note = dir));
			folders.set(dir, note);
		}
	const byFolder = new Map([...folders].map(([dir, note]) => [dir.toLowerCase(), note]));
	const parentOf = (path: string): string | null => {
		for (let dir = folderOf(path); dir; dir = folderOf(dir)) {
			const note = folders.get(dir);
			if (note && note !== path) return note;
		}
		return null;
	};

	const planned = new Set<string>();
	const linkFrom =
		(d: Doc) =>
		(href: string): string | null => {
			const wiki = href.startsWith(NAME_LINK);
			let to = wiki ? href.slice(NAME_LINK.length) : href;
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
			const at = (path: string) => `import-note:${path}${anchor && `#${anchor}`}`;
			if (!name.trim()) return anchor ? at(paths.get(d.path)!) : null;
			const file = t.folder.find(d.path, href, ['', '.md', '.markdown', '.txt', '.html', '.docx']);
			if (file) {
				if (paths.has(file.path)) return at(paths.get(file.path)!);
				t.notices.add('left-out', d.path, `The file ${file.path} could not come along.`);
				return null;
			}
			// A note nobody has written: a [[name]], or a path to a Markdown file or a folder.
			const clean = oneLine(name.replace(/\?.*$/s, ''));
			const path = wiki ? resolvePath('', clean) : resolvePath(d.path, clean);
			const missing = path?.replace(MARKDOWN, '').replace(HTML, '');
			if (!missing) return null;
			const folder = byFolder.get(missing.toLowerCase());
			if (folder) return at(folder);
			if (!wiki && !MARKDOWN.test(clean) && !HTML.test(clean)) return null;
			planned.add(missing);
			return at(missing);
		};

	const notes: DetailedNote[] = [];
	const settling = pace.part(0.8, 0.9);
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
		const said = about.get(d.path);
		let title = oneLine(
			said?.title ??
				(field(d.front, 'title') ||
					d.title ||
					first ||
					nameOf(index || d.path, isNamed && !isIndex(d.path)))
		);
		const times = timesOf(d.front);
		// The note's title shows above it: its heading is not said twice.
		if (first && first === title) blocks = blocks.slice(1);
		let details: NoteDetails | undefined = detailsOf(d.front, (name) => {
			const to = link(`${NAME_LINK}${name}`)?.slice('import-note:'.length).split('#')[0];
			return to && !planned.has(to) ? to : null;
		});
		const tags = [...(said?.tags ?? [])];
		if (hasNames) for (const b of blocks) hashtags(b, tags);
		if (tags.length) {
			details ??= { aliases: [], template: '', fields: [] };
			addTags((details.tags ??= []), tags);
		}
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
		notes.push({
			path,
			parent: parentOf(path),
			title,
			body: docOf(blocks),
			...(details ? { details } : {}),
			...times,
			...(said ? { made: said.made ?? times.made, changed: said.changed ?? times.changed } : {}),
			...(said?.pinned ? { pinned: true } : {}),
			...(said?.archived ? { archived: true } : {}),
			...(places && d.path.includes('/') ? { place: d.path.split('/')[0] } : {}),
			...(said?.attached?.length
				? { attached: said.attached.flatMap((p) => t.attach(p) ?? []) }
				: {})
		});
	}
	for (const path of made)
		notes.push({
			path,
			parent: parentOf(path),
			title: (about.get(path)?.title ?? nameOf(path, isNamed)).slice(0, MAX_TITLE),
			body: docOf([]),
			...(places ? { place: path.split('/')[0] } : {})
		});
	const drawings = options.drawings?.map((d) => ({
		...d,
		pictures: new Map(
			[...d.pictures].flatMap(([id, p]) => {
				const name = t.attach(p);
				return name ? [[id, name] as const] : [];
			})
		)
	}));
	const loose = options.loose ? await t.loose(files, pace.part(0.9, 1)) : [];
	pace.done();
	return {
		...(loose.length ? { loose } : {}),
		...(drawings?.length ? { drawings } : {}),
		notes: parentsFirst(notes),
		files: t.files.list,
		planned: [...planned].sort(),
		notices: t.notices.list()
	};
}

/** Each note after the one it is under, by the names of their files. */
function parentsFirst(notes: DetailedNote[]): DetailedNote[] {
	const under = new Map<string | null, DetailedNote[]>();
	for (const p of [...notes].sort((a, b) => byPath(a.path, b.path))) {
		const list = under.get(p.parent);
		if (list) list.push(p);
		else under.set(p.parent, [p]);
	}
	const out: DetailedNote[] = [];
	const add = (parent: string | null) => {
		for (const p of under.get(parent) ?? []) {
			out.push(p);
			add(p.path);
		}
	};
	add(null);
	return out;
}

const linksByName = (n: JSONContent): boolean =>
	String(n.attrs?.src ?? '').startsWith(NAME_LINK) ||
	!!n.marks?.some((m) => String(m.attrs?.href ?? '').startsWith(NAME_LINK)) ||
	!!n.content?.some(linksByName);

/** The #tags among a text's words, as Obsidian has them. */
function hashtags(n: JSONContent, to: string[]) {
	if (n.type === 'codeBlock') return;
	if (n.type === 'text' && !n.marks?.some((m) => m.type === 'code' || m.type === 'link'))
		for (const m of n.text!.matchAll(/(?<![^\s(,;])#([\p{L}\p{N}_/-]*[\p{L}_][\p{L}\p{N}_/-]*)/gu))
			to.push(m[1]);
	n.content?.forEach((c) => hashtags(c, to));
}
