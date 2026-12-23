// Brings a project's Markdown folder up to the project: what changed since the
// app wrote it is written again, what is gone is asked to be deleted, and the
// rest is left as it is. The desktop app does the writing, by its own rules.
import { addressFrom, shortName } from '../export/layout';
import { frontMatter } from '../export/markdown';
import {
	writeFolder as send,
	type FolderFile,
	type FolderListed,
	type FolderOutcome,
	type FolderPut,
	type FolderStop
} from '../desktop';
import { splitName } from '../files';
import { sectionFile } from '../bookfile/sectionFile';
import { hexOf } from '../bookfile/writeBook';
import { textOf } from '../components/exchange/projectBook';
import { sha256 } from '../hashid';
import { Pace } from '../import/common';
import { kindOfPicture, readFile, versionOf } from '../sync/book/pictures';
import { local } from '../sync/db';
import { toBase64 } from '../sync/docs';
import type { Project } from '../sync/entities';
import { engine } from '../sync/engine.svelte';
import type { Replica } from '../sync/replica.svelte';
import { changedAt, knownAt, planOf, shortHash, type PlannedFile } from './plan';

const BOOK = 'book.md';
/** Stands in a file's list of pictures for one that could not be had yet. */
const MISSING = '';
/** Ends the note of a file with links to others in it, whose names may change. */
const LINKED = ' linked';
/** What the app takes, as desktop/src-tauri/src/folder.rs has it. */
const PICTURE_ENDINGS: Record<string, string> = {
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/gif': 'gif',
	'image/webp': 'webp'
};
const MOST_PICTURE = 25 << 20;
/** How much goes to the app at a time. */
const AT_ONCE = { files: 100, chars: 3_000_000 };

export interface FolderResult {
	stopped: FolderStop | null;
	kept: string[];
	/** Whether something is to be tried again: a file in use, or a picture not here yet. */
	again: boolean;
	/** Files that could not be written now, and those that can't be as they are, and why. */
	failed: string[];
	refused: { path: string; why: string }[];
	/** Whether another computer's later files were left. */
	newer: boolean;
}

/** The project's own file, which also says how the folder was laid out. */
function bookFile(replica: Replica, project: Project): { text: string; at: number } {
	const series = replica.series(project.seriesId);
	const text = frontMatter({
		title: project.name,
		subtitle: project.subtitle,
		author: project.authorName,
		language: project.language,
		series: series?.name,
		series_number: series && project.seriesNumber,
		description: project.description
	});
	const at = Math.max(
		changedAt(replica.get('project', project.id)),
		series ? changedAt(replica.get('series', series.id)) : 0
	);
	return { text, at };
}

/** After how many requests that came to nothing the rest are left for the next time. */
const MOST_TROUBLE = 3;

/** Sends files a few at a time, and gathers how it went. */
class Sender {
	private put: FolderPut[] = [];
	private gone: string[][] = [];
	private chars = 0;
	private trouble = 0;
	/** The sections whose new files are not there, so that their old ones stay. */
	readonly behind = new Set<string>();
	readonly result: FolderResult = {
		stopped: null,
		kept: [],
		again: false,
		failed: [],
		refused: [],
		newer: false
	};

	constructor(
		private project: Project,
		private current: boolean,
		private epoch: string
	) {}

	/** `over` says that what the app has under that name now is no longer wanted there. */
	async add(file: FolderPut, over = false): Promise<void> {
		const size = (file.text ?? file.picture ?? '').length;
		if (this.put.length >= AT_ONCE.files || this.chars + size > AT_ONCE.chars) await this.flush();
		this.put.push(file);
		if (over) this.gone.push(file.path);
		this.chars += size;
	}

	async flush(): Promise<void> {
		const { put, gone } = this;
		this.put = [];
		this.gone = [];
		this.chars = 0;
		if (put.length) await this.send(put, gone);
	}

	async remove(paths: string[]): Promise<void> {
		for (let i = 0; i < paths.length; i += AT_ONCE.files)
			await this.send(
				[],
				paths.slice(i, i + AT_ONCE.files).map((p) => p.split('/'))
			);
	}

	private async send(put: FolderPut[], gone: string[][]): Promise<void> {
		const { result } = this;
		if (result.stopped && result.stopped !== 'unsaved') return;
		const left = (paths: string[]) => {
			for (const f of put) if (f.id && paths.includes(f.path.join('/'))) this.behind.add(f.id);
		};
		const failed = (paths: string[]) => {
			left(paths);
			result.failed.push(...paths);
			if (paths.length) result.again = true;
		};
		const all = put.map((f) => f.path.join('/'));
		// A busy app, or one that had some trouble, is asked again later for all of it. Another
		// request may still go through.
		if (this.trouble >= MOST_TROUBLE) return failed(all);
		let done: FolderOutcome;
		try {
			done = await send(this.project.id, {
				name: this.project.name,
				put,
				gone,
				current: this.current,
				epoch: this.epoch
			});
		} catch (err) {
			console.warn('Preston: files of the Markdown folder were not written', err);
			this.trouble++;
			result.again = true;
			return failed(all);
		}
		result.stopped = done.stopped;
		result.kept.push(...done.kept);
		failed(done.failed);
		left(done.newer);
		if (done.newer.length) result.newer = true;
		if (done.refused?.length) {
			left(done.refused.map((r) => r.path));
			result.refused.push(...done.refused);
		}
	}
}

/** The pictures of one run: each is read once, and sent once. */
class Pictures {
	private known = new Map<string, Promise<string | null | undefined | { said: string }>>();
	private sent: Set<string>;

	constructor(
		private ws: string,
		private replica: Replica,
		listed: FolderListed,
		private sender: Sender
	) {
		this.sent = new Set(Object.keys(listed.files));
	}

	/**
	 * Its path in the folder; what is said in its place when it can't be there, or
	 * null when it is none of the library's; undefined when it isn't here yet.
	 */
	path(src: string): Promise<string | null | undefined | { said: string }> {
		let found = this.known.get(src);
		if (!found) this.known.set(src, (found = this.read(src)));
		return found;
	}

	private async nameOf(id: string): Promise<string | undefined> {
		const waiting = await local.pictures.get(id);
		const file = this.replica.get('file_version', id)?.values.file_id;
		return waiting?.name ?? (typeof file === 'string' ? this.replica.file(file)?.name : undefined);
	}

	private async read(src: string): Promise<string | null | undefined | { said: string }> {
		// An address in the text can name anything: only the library's own are read.
		const at = versionOf(src);
		if (at?.ws !== this.ws) return null;
		const file = await readFile(src).catch(() => null);
		if (!file) return undefined;
		const bytes = new Uint8Array(await file.arrayBuffer());
		const ending = PICTURE_ENDINGS[kindOfPicture(bytes) ?? ''];
		const name = (await this.nameOf(at.id)) ?? 'picture';
		if (!ending || bytes.length > MOST_PICTURE)
			return { said: `Picture not copied: ${name.replace(/\s+/g, ' ')}` };
		const stem = shortName(splitName(name)[0]);
		const path = `images/${stem}-${hexOf(sha256(bytes).slice(0, 4))}.${ending}`;
		if (!this.sent.has(path)) {
			this.sent.add(path);
			await this.sender.add({ path: path.split('/'), picture: toBase64(bytes) });
		}
		return path;
	}
}

export async function writeProject(
	ws: string,
	replica: Replica,
	project: Project,
	listed: FolderListed,
	signal?: AbortSignal,
	/** Whether later files here are no other computer's that is ahead (see folders.svelte.ts). */
	current = false
): Promise<FolderResult> {
	const plan = planOf(replica, project.id);
	// Each file's note has it, so that all are gone over once when the server was put back.
	const epoch = replica.epoch ? shortHash(replica.epoch) : '';
	const noteOf = (f: PlannedFile, linked: boolean) =>
		`${f.mark}${linked ? LINKED : ''}${epoch && ` ${epoch}`}`;
	const places = new Map(plan.files.map((f) => [f.section.id, f.path]));
	const sender = new Sender(project, current, epoch);
	const pictures = new Pictures(ws, replica, listed, sender);
	const book = bookFile(replica, project);
	const bookMark = shortHash(book.text);
	const note = `${plan.layout} ${bookMark}${epoch && ` ${epoch}`}`;
	const had: FolderFile | undefined = listed.files[BOOK];
	const moved = !had?.note.startsWith(plan.layout);
	/** The app's list as it will be, by path. */
	const wanted = new Set([BOOK]);
	const pace = new Pace({ signal });
	/**
	 * Whether the app may delete a file it wrote, or write another section over it: the
	 * section is known, deleted or somewhere else now, with nothing in the file that is
	 * later. A server put back from a backup knows less than the folder does, and then
	 * the file may be the last there is of a chapter.
	 */
	const isSpent = ({ id, at }: FolderFile) => !id || (knownAt(replica, id) ?? -1) >= at;
	/**
	 * Whether the project is as it was planned: the device's copy of a library is replaced
	 * or dropped at once when the person's access changes, and a text read after that is
	 * empty. Nothing is written or deleted from then on.
	 */
	const stands = (f?: PlannedFile) => {
		if (engine.replica(ws) !== replica || !replica.project(project.id)) return false;
		const row = f && replica.get('section', f.section.id);
		return !f || (!!row && row.values.deleted_at == null);
	};
	const stale = () => {
		sender.result.again = true;
		return sender.result;
	};

	const written = async (f: PlannedFile): Promise<string[] | null> => {
		const uses: string[] = [];
		let linked = false;
		const text = await sectionFile(f.section, await textOf(replica, f.section), {
			picture: async (src) => {
				const to = await pictures.path(src);
				if (to === undefined) uses.push(MISSING);
				if (typeof to !== 'string') return to ?? null;
				uses.push(to);
				return addressFrom(f.path, to);
			},
			section: (id) => {
				linked = true;
				const to = places.get(id);
				return to ? addressFrom(f.path, to) : null;
			}
		});
		if (!stands(f)) return null;
		const file = {
			path: f.path.split('/'),
			id: f.section.id,
			at: f.at,
			note: noteOf(f, linked),
			uses,
			text
		};
		const there = listed.files[f.path];
		await sender.add(file, !!there && there.id !== f.section.id && isSpent(there));
		return uses;
	};

	// Its own file marks the folder as this project's, so it is there from the start;
	// it says how the rest is laid out only once the rest is so.
	// And with the first of the rest, as a new name for the folder comes with it. The time
	// alone doesn't tell: it stands still while another device's clock is ahead.
	if (had?.at !== book.at || !had.note.includes(bookMark))
		await sender.add({ path: [BOOK], note: had?.note ?? '', at: book.at, text: book.text });
	for (const f of plan.files) {
		await pace.step();
		if (sender.result.stopped && sender.result.stopped !== 'unsaved') return sender.result;
		if (!stands(f)) return stale();
		wanted.add(f.path);
		const there = listed.files[f.path];
		const same =
			there?.id === f.section.id &&
			(there.note === noteOf(f, false) || (there.note === noteOf(f, true) && !moved)) &&
			!there.uses?.includes(MISSING);
		let uses = there?.uses ?? [];
		if (!same) {
			try {
				const shown = await written(f);
				if (!shown) return stale();
				uses = shown;
			} catch (err) {
				if (signal?.aborted) throw err;
				// One section that can't be read holds up no other, and its last file stays.
				console.warn('Preston: a section was not written to the Markdown folder', f.path, err);
				sender.result.again = true;
				for (const [path, file] of Object.entries(listed.files))
					if (file.id === f.section.id) {
						wanted.add(path);
						file.uses?.forEach((u) => wanted.add(u));
					}
			}
		}
		if (uses.includes(MISSING)) sender.result.again = true;
		for (const u of uses) wanted.add(u);
	}
	await sender.flush();
	if (!stands()) return stale();
	// What stays keeps its pictures too.
	for (const [path, file] of Object.entries(listed.files))
		if (file.id && !wanted.has(path) && (!isSpent(file) || sender.behind.has(file.id))) {
			wanted.add(path);
			file.uses?.forEach((u) => wanted.add(u));
		}
	await sender.remove(Object.keys(listed.files).filter((p) => !wanted.has(p)));
	// Not when some are not laid out so yet: then those with links to others are looked at again.
	if (had?.note !== note && !sender.result.failed.length)
		await sender.add({ path: [BOOK], note, at: book.at, text: book.text });
	await sender.flush();
	return sender.result;
}
