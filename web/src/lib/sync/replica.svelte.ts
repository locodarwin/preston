// One library's copy on this device. Every field carries the HLC that
// last set it; a field from elsewhere replaces the local one only if it is
// newer. The same rules are modeled in server/internal/syncer/syncer_test.go,
// whose convergence test is the proof they work.
import { uuid } from '../uuid';
import { untrack } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import type { Clock } from './hlc';
import { linksIn } from '../links';
import { bySortKey } from './sortkey';
import {
	DEFAULTS,
	FIELD_KINDS,
	type Attachment,
	type DictionaryWord,
	type Entity,
	type FieldKind,
	type FileVersion,
	type Folder,
	type LibraryTheme,
	type Page,
	type PageComment,
	type PageField,
	type PageTemplate,
	type PageThread,
	type Project,
	type StoredFile,
	type TemplateField,
	type Values
} from './entities';

// A row first seen in a pull holds only the fields sent, and a value may come
// from a newer app: each converter falls back to the field's default.

const text = (v: unknown, or = ''): string => (typeof v === 'string' ? v : or);
const textOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const texts = (v: unknown): string[] =>
	Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
const oneOf = <T extends string>(all: readonly T[], v: unknown, or: T): T =>
	all.includes(v as T) ? (v as T) : or;

function toProject(r: Row): Project {
	const v = r.values;
	return {
		id: r.id,
		name: text(v.name),
		description: text(v.description),
		color: text(v.color, 'blue'),
		language: text(v.language, 'en-US'),
		sortKey: text(v.sort_key),
		archivedAt: textOrNull(v.archived_at),
		ownerId: textOrNull(v.owner_id),
		private: v.private === true,
		deletedAt: textOrNull(v.deleted_at)
	};
}

function toPage(r: Row): Page {
	const v = r.values;
	return {
		id: r.id,
		projectId: textOrNull(v.project_id),
		unfiledBy: textOrNull(v.unfiled_by),
		parentId: textOrNull(v.parent_id),
		createdBy: text(v.created_by),
		createdAt: hlcTime(r.clocks.created_by),
		templateId: textOrNull(v.template_id),
		title: text(v.title),
		body: text(v.body),
		aliases: texts(v.aliases),
		pictureId: textOrNull(v.picture_id),
		sortKey: text(v.sort_key),
		deletedAt: textOrNull(v.deleted_at),
		lockedBy: textOrNull(v.locked_by),
		lockedAt: textOrNull(v.locked_at)
	};
}

/** A template's fields, without any that lacks what a field needs. */
function templateFields(v: unknown): TemplateField[] {
	if (!Array.isArray(v)) return [];
	const out: TemplateField[] = [];
	for (const f of v as Record<string, unknown>[]) {
		if (!f || typeof f.id !== 'string' || typeof f.name !== 'string') continue;
		const kind = oneOf<FieldKind>(FIELD_KINDS, f.kind, 'short_text');
		out.push({
			id: f.id,
			name: f.name,
			kind,
			...(kind === 'choice' ? { choices: texts(f.choices) } : {})
		});
	}
	return out;
}

function toTemplate(r: Row): PageTemplate {
	const v = r.values;
	return {
		id: r.id,
		name: text(v.name),
		color: text(v.color, 'blue'),
		fields: templateFields(v.fields),
		body: text(v.body),
		sortKey: text(v.sort_key),
		deletedAt: textOrNull(v.deleted_at)
	};
}

function toPageField(r: Row): PageField {
	const v = r.values;
	return {
		id: r.id,
		pageId: text(v.page_id),
		fieldId: textOrNull(v.field_id),
		name: text(v.name),
		kind: oneOf<FieldKind>(FIELD_KINDS, v.kind, 'short_text'),
		value: text(v.value),
		sortKey: text(v.sort_key)
	};
}

function toWord(r: Row): DictionaryWord {
	const v = r.values;
	return {
		id: r.id,
		userId: textOrNull(v.user_id),
		projectId: textOrNull(v.project_id),
		word: text(v.word),
		ignored: v.ignored === true
	};
}

/** Where pages are: in a project, or, null, in this person's Unfiled. */
const placeOf = (v: Values) => (typeof v.project_id === 'string' ? v.project_id : '');

const byId = (a: Row, b: Row) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const byName = (a: { name: string; id: string }, b: { name: string; id: string }) =>
	a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) ||
	(a.id < b.id ? -1 : 1);

/** When an HLC was made, as an ISO time. */
function hlcTime(hlc: string | undefined): string {
	return new Date(Number(hlc?.slice(0, 13) ?? 0)).toISOString();
}

export interface Row {
	entity: Entity;
	id: string;
	values: Values;
	clocks: Record<string, string>;
}

export interface Op {
	opId: string;
	entity: Entity;
	id: string;
	hlc: string;
	fields: Values;
	/** A row of a document that puts back what a text said before, and is no typing. */
	restore?: true;
}

export interface OpResult {
	opId: string;
	status: 'applied' | 'duplicate' | 'rejected';
	message?: string;
	/**
	 * Tells some refusals apart: page_locked for a change to a locked page,
	 * doc_full and doc_refused for a row of a document. The app treats them
	 * alike: what was written goes to Recovered text. Only placed_elsewhere is
	 * apart: what the edit held is saved, in another row that the next pull
	 * brings, so this one goes and nobody is told.
	 */
	code?: string;
	row?: { entity: string; id: string; fields: Values; clocks: Record<string, string> };
}

export const rowKey = (entity: string, id: string) => `${entity}/${id}`;

/** The entities whose rows hang off a page, by their page_id. */
export const PAGE_ROWS = (Object.keys(DEFAULTS) as Entity[]).filter(
	(e) => 'page_id' in DEFAULTS[e]
);

/** Rows grouped under a key, for the indexes below. */
type Index = Map<string, Map<string, Row>>;

function index(map: Index, key: string, row: Row, add: boolean) {
	let rows = map.get(key);
	if (add) {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- plain: Replica's #version is what reacts
		if (!rows) map.set(key, (rows = new Map()));
		rows.set(row.id, row);
	} else if (rows) {
		rows.delete(row.id);
		if (!rows.size) map.delete(key);
	}
}

export class Replica {
	/** Every row; change it only through #set, #delete and replaceAll. */
	rows = new SvelteMap<string, Row>();
	/** The server's sync epoch these came with: another once it was restored from a backup. */
	epoch = '';
	/**
	 * The pages taken off this device since it opened, as they last were: moved
	 * where this person can't see them, or deleted for good. An edit still made to
	 * one goes to Recovered text (engine.svelte.ts).
	 */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- plain: the rows are what is drawn
	readonly gone = new Map<string, Row>();

	// Indexes over the rows, so a query reads only the rows it is about
	// rather than the whole library: by entity, pages by their project (or
	// Unfiled), and the rows that hang off a page by entity and page.
	// They are plain maps kept in step with every change; #version, bumped by
	// every change, is what makes the queries reactive.
	#version = $state(0);
	/* eslint-disable svelte/prefer-svelte-reactivity -- plain on purpose, as above */
	#byEntity: Index = new Map();
	#byPage: Index = new Map();
	#byPlace: Index = new Map();
	// Pages by what their text links to (links.ts).
	#linksTo: Index = new Map();
	// Files: folders by the folder they are in and files by theirs (the
	// top of a project's or the library's files is top:<project or ''>),
	// and a file's versions and links by the file.
	#inFolder: Index = new Map();
	#byFile: Index = new Map();
	/* eslint-enable svelte/prefer-svelte-reactivity */

	#index(row: Row, add: boolean) {
		const v = row.values;
		index(this.#byEntity, row.entity, row, add);
		if (typeof v.page_id === 'string') index(this.#byPage, `${row.entity}/${v.page_id}`, row, add);
		if (row.entity === 'page') index(this.#byPlace, placeOf(v), row, add);
		if (row.entity === 'folder' || row.entity === 'file') {
			const up = (row.entity === 'folder' ? v.parent_id : v.folder_id) as string | null | undefined;
			const key = up ? up : `top:${(v.project_id as string | null | undefined) ?? ''}`;
			index(this.#inFolder, `${row.entity}/${key}`, row, add);
		}
		if (typeof v.file_id === 'string') index(this.#byFile, `${row.entity}/${v.file_id}`, row, add);
		const body = row.entity === 'page' ? v.body : null;
		if (typeof body === 'string' && body.includes(']('))
			for (const target of linksIn(body)) index(this.#linksTo, target, row, add);
	}

	#set(row: Row) {
		const key = rowKey(row.entity, row.id);
		const old = this.rows.get(key);
		if (old) this.#index(old, false);
		this.#index(row, true);
		this.rows.set(key, row);
		this.#bump();
	}

	#delete(entity: Entity, id: string) {
		const key = rowKey(entity, id);
		const old = this.rows.get(key);
		if (old) this.#index(old, false);
		this.rows.delete(key);
		this.#bump();
	}

	// Untracked, so an effect that edits the replica does not come to
	// depend on every change to it.
	#bump() {
		this.#version = untrack(() => this.#version) + 1;
	}

	/** The live rows of an index's bucket. */
	#liveIn(map: Index, key: string): Row[] {
		void this.#version;
		const out: Row[] = [];
		for (const r of map.get(key)?.values() ?? []) if (r.values.deleted_at == null) out.push(r);
		return out;
	}

	constructor(
		readonly libraryId: string,
		readonly clock: Clock
	) {}

	get(entity: Entity, id: string): Row | undefined {
		return this.rows.get(rowKey(entity, id));
	}

	/**
	 * Works out a local edit without applying it: the op that records it and
	 * the row as it will be. The engine saves both, then calls apply.
	 */
	prepare(entity: Entity, id: string, given: Values): { op: Op; row: Row } {
		// A NUL, pasted or imported, is taken out: the server refuses text
		// holding one (Postgres can't store it), and nothing shows it.
		const fields: Values = Object.fromEntries(
			Object.entries(given).map(([k, v]) => [k, typeof v === 'string' ? v.replaceAll('\0', '') : v])
		);
		const hlc = this.clock.tick();
		const old = this.get(entity, id);
		const values = { ...(old?.values ?? DEFAULTS[entity]) };
		const clocks = { ...(old?.clocks ?? {}) };
		for (const [name, value] of Object.entries(fields)) {
			values[name] = value;
			clocks[name] = hlc;
		}
		return {
			op: { opId: uuid(), entity, id, hlc, fields },
			row: { entity, id, values, clocks }
		};
	}

	apply(row: Row) {
		this.#set(row);
	}

	/** Applies a local edit at once and returns its op. */
	local(entity: Entity, id: string, fields: Values): Op {
		const { op, row } = this.prepare(entity, id, fields);
		this.apply(row);
		return op;
	}

	/**
	 * Merges fields from the server, keeping each local field that is newer.
	 * Returns the row if anything changed.
	 */
	remote(
		entity: Entity,
		id: string,
		fields: Values,
		clocks: Record<string, string>
	): Row | undefined {
		const old = this.get(entity, id);
		const values = { ...(old?.values ?? {}) };
		const merged = { ...(old?.clocks ?? {}) };
		let changed = false;
		for (const [name, value] of Object.entries(fields)) {
			const hlc = clocks[name];
			this.clock.observe(hlc);
			if (hlc > (merged[name] ?? '')) {
				values[name] = value;
				merged[name] = hlc;
				changed = true;
			}
		}
		if (!changed) return undefined;
		const row = { entity, id, values, clocks: merged };
		this.#set(row);
		if (entity === 'page') this.gone.delete(id);
		return row;
	}

	/**
	 * Undoes a rejected op: each field it was the last local write to goes
	 * back to the server's copy, or away if the server has none. Returns the
	 * row as it now stands, or null if it is gone.
	 */
	revert(op: Op, server: OpResult['row']): Row | null | undefined {
		const row = this.get(op.entity, op.id);
		if (!row) return undefined;
		const values = { ...row.values };
		const clocks = { ...row.clocks };
		for (const name of Object.keys(op.fields)) {
			if (clocks[name] !== op.hlc) continue;
			if (server) {
				values[name] = server.fields[name];
				clocks[name] = server.clocks[name];
			} else {
				delete values[name];
				delete clocks[name];
			}
		}
		if (!server && Object.keys(clocks).length === 0) {
			this.#delete(op.entity, op.id);
			return null;
		}
		const next = { ...row, values, clocks };
		this.#set(next);
		return next;
	}

	/**
	 * Takes a row out altogether: a row of a document the server merged
	 * into another, which is no use kept.
	 */
	forget(entity: Entity, id: string) {
		this.#delete(entity, id);
	}

	/**
	 * Takes a page and everything on it out, and says which rows went. The pages
	 * under it stay: the server says of each by itself.
	 */
	takeAway(pageId: string): Row[] {
		const page = this.get('page', pageId);
		const rows = [...(page ? [page] : []), ...this.rowsOnPage(pageId)];
		for (const r of rows) this.#delete(r.entity, r.id);
		if (page) this.gone.set(pageId, page);
		return rows;
	}

	/** Replaces everything, as after a bootstrap. */
	replaceAll(rows: Row[]) {
		this.rows.clear();
		for (const map of [
			this.#byEntity,
			this.#byPage,
			this.#byPlace,
			this.#linksTo,
			this.#inFolder,
			this.#byFile
		])
			map.clear();
		for (const r of rows) {
			for (const hlc of Object.values(r.clocks)) this.clock.observe(hlc);
			this.#index(r, true);
			this.rows.set(rowKey(r.entity, r.id), r);
		}
		this.#bump();
	}

	// Typed views of live rows.

	#live(entity: Entity): Row[] {
		return this.#liveIn(this.#byEntity, entity);
	}

	#projects(archived: boolean): Project[] {
		return this.#live('project')
			.filter((r) => (r.values.archived_at != null) === archived)
			.map(toProject)
			.sort(bySortKey);
	}

	/** The projects in use, in order; archived ones are left out. */
	projects(): Project[] {
		return this.#projects(false);
	}

	archivedProjects(): Project[] {
		return this.#projects(true);
	}

	/** A project that is not in the trash, archived or not. */
	project(id: string): Project | undefined {
		const r = this.get('project', id);
		return r && r.values.deleted_at == null ? toProject(r) : undefined;
	}

	/** A project, in the trash or not: its own page still says where it went. */
	anyProject(id: string): Project | undefined {
		const r = this.get('project', id);
		return r && toProject(r);
	}

	/** The rows of a page's live document, oldest first. */
	pageUpdates(pageId: string): Row[] {
		return this.#liveIn(this.#byPage, `page_update/${pageId}`).sort(byId);
	}

	/** The live pages of a project, or, null, of this person's Unfiled, in order. */
	pages(projectId: string | null): Page[] {
		return this.#liveIn(this.#byPlace, projectId ?? '')
			.map(toPage)
			.sort(bySortKey);
	}

	/** Every page of a place, deleted ones too: for bringing one back and for moving. */
	everyPage(projectId: string | null): Page[] {
		void this.#version;
		return [...(this.#byPlace.get(projectId ?? '')?.values() ?? [])].map(toPage).sort(bySortKey);
	}

	/** This person's live unfiled pages, the newest first. */
	unfiled(): Page[] {
		return this.pages(null).sort(
			(a, b) =>
				(a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0) || bySortKey(b, a)
		);
	}

	/** How many live pages a place has. */
	pageCount(projectId: string | null): number {
		return this.#liveIn(this.#byPlace, projectId ?? '').length;
	}

	/** Every row that hangs off a page, deleted ones too. */
	rowsOnPage(pageId: string): Row[] {
		return PAGE_ROWS.flatMap((e) => [...(this.#byPage.get(`${e}/${pageId}`)?.values() ?? [])]);
	}

	/** When a page was last changed, as an ISO time: its own fields, or what was typed in it. */
	pageEdited(pageId: string): string {
		let newest = '';
		const take = (r: Row | undefined) => {
			for (const c of Object.values(r?.clocks ?? {})) if (c > newest) newest = c;
		};
		take(this.get('page', pageId));
		for (const entity of ['page_update', 'page_field'])
			for (const r of this.#liveIn(this.#byPage, `${entity}/${pageId}`)) take(r);
		return hlcTime(newest);
	}

	/** The library's page templates, in order. Always empty for a guest. */
	templates(): PageTemplate[] {
		return this.#live('page_template').map(toTemplate).sort(bySortKey);
	}

	/** A template that is not in the trash. */
	template(id: string | null): PageTemplate | undefined {
		const r = id ? this.get('page_template', id) : undefined;
		return r && r.values.deleted_at == null ? toTemplate(r) : undefined;
	}

	/** A page's fields, in order. */
	pageFields(pageId: string): PageField[] {
		return this.#liveIn(this.#byPage, `page_field/${pageId}`).map(toPageField).sort(bySortKey);
	}

	/** A page, deleted or not. */
	page(id: string): Page | undefined {
		const r = this.get('page', id);
		return r ? toPage(r) : undefined;
	}

	/** The live pages whose text links to a page. */
	linkedFrom(id: string): Page[] {
		return this.#liveIn(this.#linksTo, id)
			.filter((r) => r.id !== id)
			.map(toPage);
	}

	/** Every live page the device holds, wherever it is: for search. */
	allPages(): Page[] {
		return this.#live('page').map(toPage);
	}

	/** A page's files. */
	pageAttachments(pageId: string): Attachment[] {
		return this.#liveIn(this.#byPage, `page_attachment/${pageId}`).map((r): Attachment => ({
			id: r.id,
			pageId,
			filename: r.values.filename as string,
			mime: r.values.mime as string,
			size: Number(r.values.size),
			uploadedBy: r.values.uploaded_by as string
		}));
	}

	// Files (lib/files.ts). A folder or file is in its folder, or at the top
	// of its project's files or Library Files (projectId null).

	#folder(r: Row): Folder {
		const v = r.values;
		return {
			id: r.id,
			projectId: (v.project_id as string | null | undefined) ?? null,
			parentId: (v.parent_id as string | null | undefined) ?? null,
			name: (v.name as string | undefined) ?? '',
			madeBy: (v.made_by as string | undefined) ?? '',
			deletedAt: (v.deleted_at as string | null | undefined) ?? null
		};
	}

	#toVersion(r: Row): FileVersion {
		const v = r.values;
		return {
			id: r.id,
			fileId: v.file_id as string,
			number: Number(v.number ?? 1),
			mime: (v.mime as string | undefined) ?? '',
			size: Number(v.size ?? 0),
			uploadedBy: (v.uploaded_by as string | undefined) ?? '',
			at: hlcTime(r.clocks.storage_key ?? r.clocks.file_id)
		};
	}

	#file(r: Row): StoredFile {
		const v = r.values;
		return {
			id: r.id,
			projectId: (v.project_id as string | null | undefined) ?? null,
			folderId: (v.folder_id as string | null | undefined) ?? null,
			name: (v.name as string | undefined) ?? '',
			uploadedBy: (v.uploaded_by as string | undefined) ?? '',
			deletedAt: (v.deleted_at as string | null | undefined) ?? null,
			current: this.fileVersions(r.id)[0] ?? null,
			checkedOutBy: (v.checked_out_by as string | null | undefined) ?? null,
			checkedOutAt: (v.checked_out_at as string | null | undefined) ?? null
		};
	}

	/** A folder, deleted or not. */
	folder(id: string): Folder | undefined {
		const r = this.get('folder', id);
		return r && this.#folder(r);
	}

	/** The live folders in a folder, or at the top of a project's files (or, null, Library Files). */
	folders(projectId: string | null, folderId: string | null): Folder[] {
		const key = folderId ?? `top:${projectId ?? ''}`;
		return this.#liveIn(this.#inFolder, `folder/${key}`)
			.map((r) => this.#folder(r))
			.sort(byName);
	}

	/** The live files in a folder, or at the top, as folders(). */
	files(projectId: string | null, folderId: string | null): StoredFile[] {
		const key = folderId ?? `top:${projectId ?? ''}`;
		return this.#liveIn(this.#inFolder, `file/${key}`)
			.map((r) => this.#file(r))
			.sort(byName);
	}

	/** A file, deleted or not. */
	file(id: string): StoredFile | undefined {
		const r = this.get('file', id);
		return r && this.#file(r);
	}

	/** Every live folder and file of the library, for search and moving. */
	allFolders(): Folder[] {
		return this.#live('folder').map((r) => this.#folder(r));
	}

	allFiles(): StoredFile[] {
		return this.#live('file').map((r) => this.#file(r));
	}

	/** A file's live versions, newest first: the first is the one it shows. */
	fileVersions(fileId: string): FileVersion[] {
		return this.#liveIn(this.#byFile, `file_version/${fileId}`)
			.map((r) => this.#toVersion(r))
			.sort((a, b) => b.number - a.number || (a.at < b.at ? 1 : -1));
	}

	/** The pages that link to a file and are not deleted. */
	fileLinks(fileId: string): { id: string; linkId: string }[] {
		const out: { id: string; linkId: string }[] = [];
		for (const r of this.#liveIn(this.#byFile, `page_file/${fileId}`)) {
			const id = r.values.page_id as string;
			const page = this.page(id);
			if (page && !page.deletedAt) out.push({ id, linkId: r.id });
		}
		return out;
	}

	/** The files a page links to, by name; a file deleted is left out. */
	linkedFiles(pageId: string): StoredFile[] {
		const out: StoredFile[] = [];
		for (const r of this.#liveIn(this.#byPage, `page_file/${pageId}`)) {
			const f = this.file(r.values.file_id as string);
			if (f && !f.deletedAt) out.push(f);
		}
		return out.sort(byName);
	}

	/** How many live drawings a page has. */
	drawingCount(pageId: string): number {
		return this.#liveIn(this.#byPage, `page_drawing/${pageId}`).length;
	}

	/** A drawing's live shapes as rows (drawing.ts reads them, loaded only with a drawing). */
	drawingRows(pageId: string, drawingId: string): Row[] {
		return this.#liveIn(this.#byPage, `drawing_shape/${pageId}`).filter(
			(r) => r.values.drawing_id === drawingId
		);
	}

	/** A page's comment threads, oldest first. */
	pageThreads(pageId: string): PageThread[] {
		return this.#liveIn(this.#byPage, `page_thread/${pageId}`)
			.map((r): PageThread => ({
				id: r.id,
				pageId,
				createdBy: r.values.created_by as string,
				quote: r.values.quote as string,
				anchor: (r.values.anchor as string | undefined) ?? '',
				resolvedAt: (r.values.resolved_at as string | null) ?? null,
				createdAt: hlcTime(r.clocks.created_by)
			}))
			.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
	}

	/** The comments on a page's threads, oldest first. */
	pageComments(pageId: string): PageComment[] {
		return this.#liveIn(this.#byPage, `page_comment/${pageId}`)
			.map((r): PageComment => ({
				id: r.id,
				threadId: r.values.thread_id as string,
				authorId: r.values.author_id as string,
				body: r.values.body as string,
				editedAt: (r.values.edited_at as string | null) ?? null,
				createdAt: hlcTime(r.clocks.author_id)
			}))
			.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
	}

	/** The words the spell checker accepts, in every list this person has. */
	words(): DictionaryWord[] {
		return this.#live('dictionary_word').map(toWord);
	}

	/** The themes the library offers, in their order. */
	libraryThemes(): LibraryTheme[] {
		return this.#live('library_theme').map(toLibraryTheme).sort(bySortKey);
	}

	/** One theme the library offers, unless it was unpublished. */
	libraryTheme(id: string): LibraryTheme | undefined {
		const r = this.get('library_theme', id);
		return r && !r.values.deleted_at ? toLibraryTheme(r) : undefined;
	}
}

function toLibraryTheme(r: Row): LibraryTheme {
	const v = r.values;
	return {
		id: r.id,
		name: (v.name as string | undefined) ?? '',
		body: v.body,
		sourceId: (v.source_id as string | null | undefined) ?? null,
		suggestedAt: (v.suggested_at as string | null | undefined) ?? null,
		publishedBy: (v.published_by as string | null | undefined) ?? null,
		publishedAt: (v.published_at as string | null | undefined) ?? null,
		sortKey: (v.sort_key as string | undefined) ?? ''
	};
}
