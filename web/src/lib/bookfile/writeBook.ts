// Writes a project, or a whole library, as a Preston book file
// (docs/book-file.md). One section, picture or file is read at a time and goes
// to disk at once, so many books take no more memory than one scene does.
import { version } from '$app/env';
import type { JSONContent } from '@tiptap/core';
import { treeOf, type SectionNode } from '../book/tree';
import { textOf } from '../components/exchange/projectBook';
import { addressFrom, sectionPaths, shortName, type InFolder } from '../export/layout';
import { ExportError, Notices, type JobOptions } from '../export/job';
import { frontMatter } from '../export/markdown';
import { NamesInFolder, safeName } from '../export/names';
import { sectionName } from '../export/order';
import { splitName, versionUrl } from '../files';
import { sha256 } from '../hashid';
import { ImportError, Pace } from '../import/common';
import { readFile, versionOf } from '../sync/book/pictures';
import { engine } from '../sync/engine.svelte';
import type { Project, Section, StoredFile } from '../sync/entities';
import { saveTyping } from '../sync/openBooks.svelte';
import type { Replica } from '../sync/replica.svelte';
import { spacesShown, type Owner } from '../sync/spaces';
import type { Notice } from '../book/types';
import {
	ABOUT_FILE,
	BOOK_FILE,
	EXTENSION,
	FORMAT,
	missingOf,
	VERSION,
	type About,
	type BookEntry,
	type FileEntry,
	type FolderEntry,
	type SectionEntry
} from './format';
import { sectionFile } from './sectionFile';
import { openSink, type Sink } from './sink';
import { ZipWriter } from './zipWrite';

export interface BookFileResult {
	name: string;
	mime: 'application/zip';
	file: Blob;
	notices: Notice[];
	/** Lets go of the file, once it was downloaded. */
	drop: () => Promise<void>;
}

const README = `This is a Preston book file. It is an ordinary zip, and everything in it can be
read without Preston:

- The folders called Manuscript hold the text, a Markdown file for each scene.
- images and Files hold pictures and other files, as they were.
- The .json files hold the same text with all of its formatting, and how the
  book is put together. Preston uses them to bring the book back.

To open it in Preston, choose Import and pick this file. It comes in as a new
project, and nothing you have is replaced.

The format is described in docs/book-file.md, which comes with Preston.
`;

export const hexOf = (bytes: Uint8Array) =>
	Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
export const hashOf = (text: string) => hexOf(sha256(new TextEncoder().encode(text)));

const json = (value: unknown) => `${JSON.stringify(value, null, '\t')}\n`;

/** Says how much is done, of a number of things. */
class Count {
	private done = 0;
	constructor(
		private pace: Pace,
		private all: number
	) {}
	next = () => this.pace.step(this.done++ / Math.max(1, this.all));
}

interface Planned {
	project: Project;
	folder: string;
	sections: InFolder<SectionNode<Section>>[];
}

/** A place's folders and files in Files, each with a path under `Files/`. */
function filesAt(replica: Replica, projectId: string | null) {
	const folders: FolderEntry[] = [];
	const files: { file: StoredFile; path: string }[] = [];
	const seen = new Set<string>();
	const walk = (folderId: string | null, path: string) => {
		const names = new NamesInFolder();
		for (const f of replica.files(projectId, folderId)) {
			const [stem, ending] = splitName(f.name);
			// The ending goes through the same cleaning, on its own.
			const safe = safeName(ending.slice(1), '');
			files.push({ file: f, path: `${path}${names.take(safeName(stem), safe && `.${safe}`)}` });
		}
		for (const f of replica.folders(projectId, folderId)) {
			if (seen.has(f.id)) continue;
			seen.add(f.id);
			folders.push({ id: f.id, parent: folderId, name: f.name });
			walk(f.id, `${path}${names.take(shortName(f.name))}/`);
		}
	};
	walk(null, 'Files/');
	return { folders, files };
}

class BookFileWriter {
	readonly notices = new Notices();
	constructor(
		private ws: string,
		private replica: Replica,
		private zip: ZipWriter,
		private count: Count
	) {}

	/** Puts the files of a place in, and answers with those that could be read. */
	private async files(
		root: string,
		where: string,
		all: { file: StoredFile; path: string }[]
	): Promise<FileEntry[]> {
		const out: FileEntry[] = [];
		for (const { file, path } of all) {
			await this.count.next();
			const bytes =
				file.current && (await readFile(versionUrl(this.ws, file.current.id)).catch(() => null));
			if (!bytes) {
				this.notices.add('missing', `${where}: ${file.name}`, 'This file could not be read.');
				continue;
			}
			await this.zip.file(`${root}${path}`, bytes);
			out.push({
				id: file.id,
				folder: file.folderId,
				name: file.name,
				mime: file.current!.mime,
				path
			});
		}
		return out;
	}

	async library(): Promise<Pick<About, 'folders' | 'files'>> {
		const { folders, files } = filesAt(this.replica, null);
		return { folders, files: await this.files('', 'Library files', files) };
	}

	async book(plan: Planned, sectionAt: (id: string) => string | null): Promise<void> {
		const { project, folder } = plan;
		const root = `${folder}/`;
		const pictures = new Map<string, string>();
		const { folders, files } = filesAt(this.replica, project.id);
		const kept = await this.files(root, project.name, files);
		// A picture in the text is most often one of the project's files: it is
		// put in once, and both lead to it.
		const byId = new Map(kept.map((f) => [f.id, f.path]));
		for (const { file } of files) {
			const path = byId.get(file.id);
			if (path && file.current) pictures.set(versionUrl(this.ws, file.current.id), path);
		}
		const names = new NamesInFolder();
		const tried = new Set<string>();
		const pictureOf = async (src: string, where: string): Promise<string | null> => {
			const had = pictures.get(src);
			if (had || tried.has(src)) return had ?? null;
			tried.add(src);
			const at = versionOf(src);
			// An address in the text can name anything: only the library's own are read.
			const bytes = at?.ws === this.ws ? await readFile(src).catch(() => null) : null;
			if (!bytes) {
				this.notices.add('missing', where, 'A picture could not be read.');
				return null;
			}
			const kind = bytes.type.split('/')[1]?.replace('jpeg', 'jpg') ?? '';
			const name = names.take('picture', /^\w{1,5}$/.test(kind) ? `.${kind}` : '');
			const path = `images/${name}`;
			await this.zip.file(`${root}${path}`, bytes);
			pictures.set(src, path);
			return path;
		};

		const sections: SectionEntry[] = [];
		for (const { node, path } of plan.sections) {
			await this.count.next();
			const { section } = node;
			const markdown = `Manuscript/${path}`;
			const where = `${project.name}: ${nameOf(section)}`;
			const doc = await textOf(this.replica, section);
			const full = `${root}${markdown}`;
			const text = await sectionFile(section, doc, {
				picture: async (src) => {
					const to = await pictureOf(src, where);
					return to && addressFrom(markdown, to);
				},
				section: (id) => {
					const to = sectionAt(id);
					return to && addressFrom(full, to);
				}
			});
			await this.zip.text(full, text);
			// An empty text needs no second file.
			const data = hasWords(doc) ? `data/text/${section.id}.json` : null;
			if (data) await this.zip.text(`${root}${data}`, JSON.stringify(doc));
			sections.push({
				id: section.id,
				parent: section.parentId,
				kind: section.kind,
				role: section.role,
				title: section.title,
				synopsis: section.synopsis,
				numbered: section.numbered,
				included: section.included,
				markdown,
				text: data,
				sha256: hashOf(text)
			});
		}
		const series = this.replica.series(project.seriesId);
		await this.zip.text(
			`${root}book.md`,
			frontMatter({
				title: project.name,
				subtitle: project.subtitle,
				author: project.authorName,
				language: project.language,
				series: series?.name,
				series_number: series && project.seriesNumber,
				description: project.description
			})
		);
		// Not in book files yet, so the person hears of it (docs/book-file.md, Later parts).
		if (hasPages(this.replica, { kind: 'project', id: project.id }))
			this.notices.add(
				'left-out',
				project.name,
				'Its project compendium and notes are not in the file.'
			);
		const entry: BookEntry = {
			project: {
				id: project.id,
				name: project.name,
				subtitle: project.subtitle,
				author: project.authorName,
				type: project.type,
				status: project.status,
				language: project.language,
				description: project.description,
				color: project.color as BookEntry['project']['color'],
				series: series?.id ?? null,
				seriesNumber: project.seriesNumber,
				archived: project.archivedAt !== null
			},
			sections,
			pictures: Object.fromEntries(pictures),
			folders,
			files: kept
		};
		await this.zip.text(`${root}${BOOK_FILE}`, json(entry));
	}
}

const nameOf = (s: Section) => sectionName({ ...s, body: {}, children: [] });
const hasWords = (n: JSONContent): boolean =>
	n.type !== 'doc' && n.type !== 'paragraph' ? true : (n.content ?? []).some(hasWords);

export interface BookFileOptions extends JobOptions {
	/** Where it is written; the device's disk when not given. */
	sink?: Sink;
}

/** Whether a bible or notes shown with a project or a series has anything written in it. */
const hasPages = (replica: Replica, owner: Owner) =>
	(['bible', 'notes'] as const).some((kind) =>
		spacesShown(replica, owner, kind).some((space) =>
			replica.pages(space.id).some((p) => p.title || p.body.trim())
		)
	);

/**
 * Makes a book file of one project, or, with no project, of the whole library.
 * Throws the signal's reason when it was stopped.
 */
export async function writeBookFile(
	ws: string,
	what: { projectId: string } | { library: string },
	options: BookFileOptions = {}
): Promise<BookFileResult> {
	// The last words typed may not be in the rows yet.
	saveTyping();
	const replica = engine.replica(ws);
	if (!replica) throw new ExportError('That library is not on this device yet.');
	const whole = 'library' in what;
	const one = whole ? undefined : replica.project(what.projectId);
	if (!whole && !one) throw new ExportError('This project is not on this device.');
	const projects = one ? [one] : [...replica.projects(), ...replica.archivedProjects()];

	const names = new NamesInFolder();
	// Names the file has for itself, which no project may take.
	for (const taken of ['Files', 'README.txt', ABOUT_FILE]) names.take(taken);
	const plans = projects.map((project): Planned => ({
		project,
		folder: names.take(shortName(project.name)),
		sections: sectionPaths(treeOf(replica.sections(project.id)), (n) => nameOf(n.section))
	}));
	const places = new Map<string, string>();
	for (const p of plans)
		for (const s of p.sections) places.set(s.node.section.id, `${p.folder}/Manuscript/${s.path}`);

	const total =
		places.size + replica.allFiles().filter((f) => (one ? f.projectId === one.id : true)).length;
	const pace = new Pace(options);
	const sink = options.sink ?? (await openSink());
	try {
		const date = options.date ?? new Date();
		const zip = new ZipWriter(sink, date);
		const writer = new BookFileWriter(ws, replica, zip, new Count(pace, total));
		await zip.text('README.txt', README);
		for (const plan of plans) await writer.book(plan, (id) => places.get(id) ?? null);
		const own = whole ? await writer.library() : { folders: [], files: [] };
		for (const s of whole ? replica.allSeries() : [])
			if (hasPages(replica, { kind: 'series', id: s.id }))
				writer.notices.add(
					'left-out',
					s.name,
					'Its series compendium and notes are not in the file.'
				);
		const series = one
			? [replica.series(one.seriesId)].filter((s) => s !== undefined)
			: replica.allSeries();
		const name = one ? one.name : 'library' in what ? what.library : '';
		const about: About = {
			format: FORMAT,
			version: VERSION,
			kind: whole ? 'library' : 'book',
			made: date.toISOString(),
			app: version,
			name,
			books: plans.map((p) => ({ id: p.project.id, name: p.project.name, folder: p.folder })),
			series: series.map((s) => ({ id: s.id, name: s.name, description: s.description })),
			...own,
			missing: missingOf(writer.notices.list())
		};
		await zip.text(ABOUT_FILE, json(about));
		await zip.finish();
		options.signal?.throwIfAborted();
		const file = await sink.finish('application/zip');
		pace.done();
		return {
			name: `${safeName(name)}${EXTENSION}`,
			mime: 'application/zip',
			file,
			notices: writer.notices.list(),
			drop: () => sink.drop()
		};
	} catch (err) {
		await sink.drop();
		if (err instanceof ImportError) throw new ExportError(err.message);
		if (err instanceof DOMException && err.name === 'QuotaExceededError')
			throw new ExportError('This device has no room left for the file.');
		throw err;
	}
}
