// Brings projects back out of a Preston book file, each as a new project beside
// what is there. Everything is read and checked before anything is written, and
// is then written at once, so a library has all of it or none, and one undo
// takes it back.
import type { JSONContent } from '@tiptap/core';
import { nextColor } from '../book/shelf';
import { MAX_DEPTH, mayHold } from '../book/tree';
import type { Notice } from '../book/types';
import { keysBetween } from '../components/exchange/saveBook';
import { rowsOfText } from '../components/exchange/sectionDocs';
import { resolvePath } from '../import/archive';
import { ImportError, Notices, Pace, safeHref, type ImportOptions } from '../import/common';
import { numbered } from '../import/dokuwikiPage';
import { field, readFrontMatter } from '../import/frontMatter';
import { readMarkdown, WIKI_LINK } from '../import/markdownText';
import { linkTarget, sectionHref } from '../links';
import { session } from '../session.svelte';
import {
	dropPictures,
	keepFile,
	sendPictures,
	trashPictures,
	versionOf
} from '../sync/book/pictures';
import { engine } from '../sync/engine.svelte';
import type { Entity, Values } from '../sync/entities';
import { ROWS } from '../sync/liveBody';
import type { Replica } from '../sync/replica.svelte';
import { uuid } from '../uuid';
import {
	ABOUT_FILE,
	BOOK_FILE,
	readAbout,
	readBook,
	type About,
	type BookEntry,
	type FileEntry,
	type FolderEntry,
	type SectionEntry
} from './format';
import { safeDoc, type Places } from './safeDoc';
import { hashOf } from './writeBook';
import { readZipFile, type ZipFile } from './zipRead';

export interface OpenBookFile {
	about: About;
	zip: ZipFile;
	/** The folder in the zip that holds it all, with a slash, or ''. */
	root: string;
}

/** Whether a zip's name or list says it is a book file, without reading more of it. */
export async function isBookFile(file: Blob): Promise<boolean> {
	try {
		return rootOf(await readZipFile(file)) !== null;
	} catch {
		return false;
	}
}

/** One made by unpacking a book file and packing it again has a folder around everything. */
function rootOf(zip: ZipFile): string | null {
	if (zip.paths.has(ABOUT_FILE)) return '';
	const found = [...zip.paths].filter(
		(p) => p.split('/').length === 2 && p.endsWith(`/${ABOUT_FILE}`)
	);
	return found.length === 1 ? found[0].slice(0, -ABOUT_FILE.length) : null;
}

/** Opens a book file and says what is in it. Every error has a message for people. */
export async function openBookFile(file: Blob): Promise<OpenBookFile> {
	const zip = await readZipFile(file);
	const root = rootOf(zip);
	const text = root === null ? null : await zip.text(root + ABOUT_FILE);
	if (root === null || text === null) throw new ImportError('That is not a Preston book file.');
	const about = readAbout(text);
	if (!about.books.length && !about.files.length)
		throw new ImportError('There are no books in that file.');
	return { about, zip, root };
}

export interface Restored {
	projectIds: string[];
	notices: Notice[];
	undo: () => Promise<void>;
}

interface NewRow {
	entity: Entity;
	id: string;
	values: Values;
	/** Undone with the restore. What is in a project goes with its project. */
	undoable?: boolean;
}

/** Sections in the order and places they may have: a bad file can say anything. */
function placed(list: SectionEntry[]): { entry: SectionEntry; parent: SectionEntry | null }[] {
	const seen = new Map<string, { entry: SectionEntry; depth: number }>();
	const out: { entry: SectionEntry; parent: SectionEntry | null }[] = [];
	for (const entry of list) {
		if (seen.has(entry.id)) continue;
		// Parents come first, so one named later, or never, puts it at the top.
		const above = entry.parent ? seen.get(entry.parent) : undefined;
		const fits = above && above.depth < MAX_DEPTH && mayHold(above.entry.kind, entry.kind);
		seen.set(entry.id, { entry, depth: fits ? above.depth + 1 : 1 });
		out.push({ entry, parent: fits ? above.entry : null });
	}
	return out;
}

class Restorer {
	readonly rows: NewRow[] = [];
	readonly kept: string[] = [];
	/** Those of them that are the library's own, which no project takes to the trash. */
	readonly loose: string[] = [];
	readonly notices = new Notices();
	readonly projectIds: string[] = [];
	private readonly now = new Date().toISOString();
	/** The new ID and project of each section, by its ID in the file. */
	private readonly sections = new Map<string, { id: string; projectId: string }>();

	constructor(
		private ws: string,
		private replica: Replica,
		private open: OpenBookFile
	) {}

	/** Puts a place's folders in Files, and answers with their new IDs. */
	private folders(list: FolderEntry[], projectId: string | null, top: string | null) {
		const ids = new Map<string, string>();
		for (const f of list) {
			if (ids.has(f.id) || !f.name) continue;
			const id = uuid();
			this.rows.push({
				entity: 'folder',
				id,
				values: {
					project_id: projectId,
					parent_id: (f.parent && ids.get(f.parent)) || top,
					name: f.name.replace(/[/\\]/g, '-'),
					made_by: session.user?.id ?? '',
					deleted_at: null
				}
			});
			ids.set(f.id, id);
		}
		return ids;
	}

	private async file(f: Omit<FileEntry, 'id'>, root: string, project: string, where: string) {
		const bytes = await this.open.zip.file(`${root}${f.path}`);
		if (!bytes) {
			this.notices.add('missing', where, 'A file is not in the book file.');
			return null;
		}
		const { src } = await keepFile(this.ws, { ...f, bytes, project });
		this.kept.push(src);
		if (!project) this.loose.push(src);
		return src;
	}

	/** Gives every section of the chosen books its new ID, so that links between them hold. */
	plan(books: BookEntry[]) {
		return books.map((book) => {
			const id = uuid();
			this.projectIds.push(id);
			const sections = placed(book.sections);
			for (const { entry } of sections)
				if (!this.sections.has(entry.id))
					this.sections.set(entry.id, { id: uuid(), projectId: id });
			return { book, id, sections };
		});
	}

	/** Series found again by their ID or name, or made. */
	series(books: BookEntry[]): Map<string, string> {
		const out = new Map<string, string>();
		const wanted = new Set(books.map((b) => b.project.series));
		const live = this.replica.allSeries();
		const made = this.open.about.series.filter((s) => {
			if (!wanted.has(s.id) && this.open.about.kind === 'book') return false;
			const same =
				live.find((x) => x.id === s.id) ??
				live.find((x) => x.name.toLowerCase() === s.name.toLowerCase());
			if (same) out.set(s.id, same.id);
			return !same && !out.has(s.id);
		});
		const keys = keysBetween(live.at(-1)?.sortKey ?? null, null, made.length);
		made.forEach((s, i) => {
			const id = uuid();
			out.set(s.id, id);
			this.rows.push({
				entity: 'series',
				id,
				values: { name: s.name, description: s.description, sort_key: keys[i] },
				undoable: true
			});
		});
		return out;
	}

	async book(
		{ book, id, sections }: ReturnType<Restorer['plan']>[number],
		root: string,
		more: { name: string; key: string; series: string | null; color: string },
		pace: Pace
	) {
		const p = book.project;
		this.rows.push({
			entity: 'project',
			id,
			undoable: true,
			values: {
				name: more.name,
				subtitle: p.subtitle,
				author_name: p.author,
				type: p.type,
				status: p.status,
				language: p.language,
				description: p.description,
				color: p.color ?? more.color,
				series_id: more.series,
				series_number: more.series ? p.seriesNumber : '',
				sort_key: more.key,
				archived_at: p.archived ? this.now : null,
				deleted_at: null
			}
		});
		const folders = this.folders(book.folders, id, null);
		const byPath = new Map<string, string>();
		const steps = book.files.length + sections.length;
		let step = 0;
		for (const f of book.files) {
			await pace.step(step++ / steps);
			const folder = (f.folder && folders.get(f.folder)) || null;
			const src = await this.file({ ...f, folder }, root, id, `${p.name}: ${f.name}`);
			if (src) byPath.set(f.path, src);
		}
		// Pictures the text has that are no file in Files, such as an older version.
		const pictures = new Map<string, string>();
		for (const [address, path] of Object.entries(book.pictures)) {
			let src = byPath.get(path);
			if (!src) {
				const name = path.split('/').pop()!;
				const file = { name, folder: null, mime: 'application/octet-stream', path };
				src = (await this.file(file, root, id, p.name)) ?? undefined;
				if (src) byPath.set(path, src);
			}
			if (src) pictures.set(address, src);
		}
		const markdown = new Map(sections.map(({ entry }) => [entry.markdown, entry.id]));

		const siblings = new Map<string | null, number>();
		for (const { parent } of sections)
			siblings.set(parent?.id ?? null, (siblings.get(parent?.id ?? null) ?? 0) + 1);
		const keys = new Map([...siblings].map(([at, n]) => [at, keysBetween(null, null, n)]));
		for (const { entry, parent } of sections) {
			await pace.step(step++ / steps);
			const { title, body } = await this.text(entry, root, pictures, byPath, markdown, p.name);
			const at = this.sections.get(entry.id)!;
			// Two books of one file can't have one section: the first has it.
			const own = at.projectId === id ? at.id : uuid();
			this.rows.push({
				entity: 'section',
				id: own,
				values: {
					project_id: id,
					parent_id: parent ? (this.sections.get(parent.id)?.id ?? null) : null,
					kind: entry.kind,
					role: entry.role,
					title,
					synopsis: entry.synopsis,
					numbered: entry.numbered,
					included: entry.included,
					sort_key: keys.get(parent?.id ?? null)!.shift()!
				}
			});
			for (const data of rowsOfText(body))
				this.rows.push({
					entity: ROWS.section.entity,
					id: uuid(),
					values: { [ROWS.section.field]: own, data, deleted_at: null }
				});
		}
	}

	/** A picture that could not be put in the file, but is still in this library. */
	private hereAlready(src: string): string | null {
		const at = versionOf(src);
		const version = at?.ws === this.ws ? this.replica.get('file_version', at.id) : undefined;
		return version && version.values.deleted_at == null ? src : null;
	}

	private link(id: string): string | null {
		const to = this.sections.get(id);
		if (to) return sectionHref(to);
		// Not in the file: it holds where the section is in this library already.
		const here = this.replica.section(id);
		return here && !here.deletedAt ? sectionHref(here) : null;
	}

	/** A section's text: out of the JSON, or out of the Markdown when somebody has edited that. */
	private async text(
		entry: SectionEntry,
		root: string,
		pictures: ReadonlyMap<string, string>,
		byPath: ReadonlyMap<string, string>,
		markdown: ReadonlyMap<string, string>,
		book: string
	): Promise<{ title: string; body: JSONContent }> {
		const empty: JSONContent = { type: 'doc', content: [] };
		const where = `${book}: ${entry.title || entry.markdown}`;
		const file = entry.markdown ? await this.open.zip.text(root + entry.markdown) : null;
		// As it was written, whatever a program has done to its line ends since.
		const source = file?.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
		const edited = source !== undefined && hashOf(source) !== entry.sha256;
		if (!edited) {
			if (!entry.text) return { title: entry.title, body: empty };
			const doc = safeDoc(await this.json(root + entry.text), {
				picture: (src) => pictures.get(src) ?? this.hereAlready(src),
				link: (href) => {
					if (!href.startsWith('/')) return safeHref(href);
					const to = linkTarget(href, 'http://preston.invalid');
					return to?.kind === 'section' ? this.link(to.id) : null;
				}
			});
			if (doc) return { title: entry.title, body: doc };
		}
		if (source === undefined) {
			this.notices.add('missing', where, 'The text of a section could not be read.');
			return { title: entry.title, body: empty };
		}
		if (edited)
			this.notices.add(
				'changed',
				where,
				'It was edited outside Preston, so its Markdown was read.'
			);
		const front = readFrontMatter(source);
		const read = await readMarkdown(front.body, where, this.notices, new Pace());
		const from = (address: string): string | null => {
			const plain = address.replace(/[?#].*$/s, '');
			try {
				return resolvePath(entry.markdown, decodeURIComponent(plain));
			} catch {
				return resolvePath(entry.markdown, plain);
			}
		};
		const places: Places = {
			picture: (src) => byPath.get(from(src) ?? '') ?? null,
			link: (href) => {
				const safe = safeHref(href);
				if (safe || href.startsWith(WIKI_LINK) || /^[a-z][\w+.-]*:|^\/\//i.test(href)) return safe;
				const to = markdown.get(from(href) ?? '');
				return to ? this.link(to) : null;
			}
		};
		const notes = [...read.notes].flatMap(([n, blocks]) => numbered(n, blocks));
		const doc = safeDoc(
			{ type: 'doc', content: [...read.blocks.map((b) => b.node), ...notes] },
			places
		);
		if (!doc) this.notices.add('missing', where, 'The text of a section could not be read.');
		const title = edited ? field(front, 'title').replace(/\s+/g, ' ').slice(0, 300) : '';
		return { title: title || entry.title, body: doc ?? empty };
	}

	private async json(path: string): Promise<unknown> {
		try {
			return JSON.parse((await this.open.zip.text(path)) ?? 'null');
		} catch (err) {
			if (err instanceof ImportError) throw err;
			return null;
		}
	}

	/** The library's own files, in a folder of their own beside those there are. */
	async libraryFiles(pace: Pace) {
		const { about, root } = this.open;
		if (!about.files.length && !about.folders.length) return;
		const top = uuid();
		this.rows.push({
			entity: 'folder',
			id: top,
			undoable: true,
			values: {
				project_id: null,
				parent_id: null,
				name: about.name.replace(/[/\\]/g, '-') || 'Library files',
				made_by: session.user?.id ?? '',
				deleted_at: null
			}
		});
		const folders = this.folders(about.folders, null, top);
		for (const [i, f] of about.files.entries()) {
			await pace.step(i / about.files.length);
			const folder = (f.folder && folders.get(f.folder)) || top;
			await this.file({ ...f, folder }, root, '', f.name);
		}
	}
}

/** Restores the books with these IDs, and the library's own files when `files` is set. */
export async function restoreBookFile(
	ws: string,
	open: OpenBookFile,
	chosen: { books: string[]; files?: boolean },
	options: ImportOptions = {}
): Promise<Restored> {
	const replica = engine.replica(ws);
	if (!replica) throw new ImportError('That library is not loaded yet.');
	const pace = new Pace(options);
	const work = new Restorer(ws, replica, open);
	try {
		const entries: { book: BookEntry; root: string }[] = [];
		for (const b of open.about.books) {
			if (!chosen.books.includes(b.id)) continue;
			await pace.step();
			const root = `${open.root}${b.folder}/`;
			const text = await open.zip.text(root + BOOK_FILE);
			if (text === null) throw new ImportError(`${b.name} is damaged in that file.`);
			entries.push({ book: readBook(text), root });
		}
		const books = entries.map((e) => e.book);
		const series = work.series(books);
		const plans = work.plan(books);
		const here = [...replica.projects(), ...replica.archivedProjects()];
		const colors = here.map((p) => p.color);
		const last = here.reduce((max, p) => (p.sortKey > max ? p.sortKey : max), '');
		const keys = keysBetween(last || null, null, plans.length);
		const all = plans.length + (chosen.files ? 1 : 0);
		for (const [i, plan] of plans.entries()) {
			const p = plan.book.project;
			const color = p.color ?? nextColor(colors);
			colors.push(color);
			await work.book(
				plan,
				entries[i].root,
				{
					// Beside one of the same name, it has to be told apart.
					name: here.some((x) => x.name === p.name)
						? `${[...p.name].slice(0, 180).join('')} (restored)`
						: p.name,
					key: keys[i],
					series: (p.series && series.get(p.series)) || null,
					color
				},
				pace.part(i / all, (i + 1) / all)
			);
		}
		if (chosen.files) await work.libraryFiles(pace.part(plans.length / all, 1));
		options.signal?.throwIfAborted();
		const edit = engine.track(
			() =>
				engine.together(ws, () => {
					for (const r of work.rows)
						void engine.mutate(ws, r.entity, r.id, r.values, { undoable: !!r.undoable });
				}),
			work.loose.length ? (at) => trashPictures(work.loose, at) : undefined
		);
		await edit.done;
		void sendPictures();
		pace.done();
		return {
			projectIds: work.projectIds,
			notices: work.notices.list(),
			undo: async () => void (await edit.undo())
		};
	} catch (err) {
		await dropPictures(work.kept).catch((e) =>
			console.warn('Preston: files of a stopped restore were not taken back:', e)
		);
		throw err;
	}
}
