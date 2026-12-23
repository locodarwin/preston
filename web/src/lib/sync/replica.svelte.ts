// One library's copy on this device. Every field carries the HLC that
// last set it; a field from elsewhere replaces the local one only if it is
// newer. The same rules are modeled in server/internal/syncer/syncer_test.go,
// whose convergence test is the proof they work.
import { SECTION_KINDS, SECTION_ROLES, type SectionKind, type SectionRole } from '../book/types';
import { uuid } from '../uuid';
import { untrack } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import type { Clock } from './hlc';
import type { Draft } from '../drafts/types';
import { linksIn } from '../links';
import { bySortKey } from './sortkey';
import {
	DEFAULTS,
	FIELD_KINDS,
	PROJECT_STATUSES,
	PROJECT_TYPES,
	type Attachment,
	type Entity,
	type FieldKind,
	type FileVersion,
	type Folder,
	type Jot,
	type LibraryTheme,
	type Page,
	type PageComment,
	type PageField,
	type PageTemplate,
	type PageThread,
	type Project,
	type ProjectStatus,
	type ProjectType,
	type Section,
	type Series,
	type Space,
	type SpaceLink,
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
		subtitle: text(v.subtitle),
		authorName: text(v.author_name),
		type: oneOf<ProjectType>(PROJECT_TYPES, v.type, 'other'),
		status: oneOf<ProjectStatus>(PROJECT_STATUSES, v.status, 'drafting'),
		language: text(v.language, 'en-US'),
		description: text(v.description),
		color: text(v.color, 'blue'),
		seriesId: textOrNull(v.series_id),
		seriesNumber: text(v.series_number),
		sortKey: text(v.sort_key),
		archivedAt: textOrNull(v.archived_at),
		deletedAt: textOrNull(v.deleted_at)
	};
}

function toSeries(r: Row): Series {
	const v = r.values;
	return {
		id: r.id,
		name: text(v.name),
		description: text(v.description),
		sortKey: text(v.sort_key),
		deletedAt: textOrNull(v.deleted_at)
	};
}

function toSection(r: Row): Section {
	const v = r.values;
	return {
		id: r.id,
		projectId: text(v.project_id),
		parentId: textOrNull(v.parent_id),
		kind: oneOf<SectionKind>(SECTION_KINDS, v.kind, 'scene'),
		role: oneOf<SectionRole>(SECTION_ROLES, v.role, v.kind === 'matter' ? 'other' : ''),
		title: text(v.title),
		synopsis: text(v.synopsis),
		body: text(v.body),
		numbered: v.numbered !== false,
		included: v.included !== false,
		sortKey: text(v.sort_key),
		deletedAt: textOrNull(v.deleted_at)
	};
}

function toPage(r: Row): Page {
	const v = r.values;
	return {
		id: r.id,
		spaceId: text(v.space_id),
		parentId: textOrNull(v.parent_id),
		templateId: textOrNull(v.template_id),
		title: text(v.title),
		body: text(v.body),
		aliases: texts(v.aliases),
		recognized: typeof v.recognized === 'boolean' ? v.recognized : null,
		pictureId: textOrNull(v.picture_id),
		sortKey: text(v.sort_key),
		deletedAt: textOrNull(v.deleted_at),
		lockedBy: textOrNull(v.locked_by),
		lockedAt: textOrNull(v.locked_at)
	};
}

function toSpace(r: Row): Space {
	const v = r.values;
	return {
		id: r.id,
		kind: v.kind === 'notes' ? 'notes' : 'bible',
		projectId: textOrNull(v.project_id),
		seriesId: textOrNull(v.series_id),
		name: text(v.name),
		movedToId: textOrNull(v.moved_to_id),
		deletedAt: textOrNull(v.deleted_at)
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
		recognized: v.recognized === true,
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

function toDraft(r: Row): Draft {
	const v = r.values;
	const book = (v.book && typeof v.book === 'object' ? v.book : {}) as Values;
	return {
		id: r.id,
		projectId: text(v.project_id),
		name: text(v.name),
		note: text(v.note),
		createdBy: text(v.created_by),
		madeAt: text(v.made_at),
		words: typeof v.words === 'number' ? v.words : 0,
		sections: typeof v.sections === 'number' ? v.sections : 0,
		book: { title: text(book.title), subtitle: text(book.subtitle), author: text(book.author) },
		automatic: v.automatic === true,
		deletedAt: textOrNull(v.deleted_at),
		state: 'saved',
		problem: ''
	};
}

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

/** Counts the changes to sections' rows in every library, so no two marks are ever alike. */
let marks = 0;

export class Replica {
	/** Every row; change it only through #set, #delete and replaceAll. */
	rows = new SvelteMap<string, Row>();
	/** The server's sync epoch these came with: another once it was restored from a backup. */
	epoch = '';

	// Indexes over the rows, so a query reads only the rows it is about
	// rather than the whole library: by entity, sections by project and their
	// updates by section, pages by their space, and the rows that hang off a page by entity and page.
	// They are plain maps kept in step with every change; #version, bumped by
	// every change, is what makes the queries reactive.
	#version = $state(0);
	/* eslint-disable svelte/prefer-svelte-reactivity -- plain on purpose, as above */
	#byEntity: Index = new Map();
	#bySection: Index = new Map();
	#byProject: Index = new Map();
	#byPage: Index = new Map();
	#bySpace: Index = new Map();
	// Sections and pages by what their text links to (links.ts).
	#linksTo: Index = new Map();
	// Files: folders by the folder they are in and files by theirs (the
	// top of a project's or the library's files is top:<project or ''>),
	// and a file's versions and links by the file.
	#inFolder: Index = new Map();
	#byFile: Index = new Map();
	// When each section's rows last changed, and when all of them were replaced.
	#sectionMarks = new Map<string, number>();
	#allMark = ++marks;
	/* eslint-enable svelte/prefer-svelte-reactivity */

	#index(row: Row, add: boolean) {
		const v = row.values;
		index(this.#byEntity, row.entity, row, add);
		if (typeof v.section_id === 'string') {
			index(this.#bySection, v.section_id, row, add);
			this.#sectionMarks.set(v.section_id, ++marks);
		}
		if (typeof v.page_id === 'string') index(this.#byPage, `${row.entity}/${v.page_id}`, row, add);
		if (row.entity === 'section' && typeof v.project_id === 'string')
			index(this.#byProject, v.project_id, row, add);
		if (row.entity === 'page' && typeof v.space_id === 'string')
			index(this.#bySpace, v.space_id, row, add);
		if (row.entity === 'folder' || row.entity === 'file') {
			const up = (row.entity === 'folder' ? v.parent_id : v.folder_id) as string | null | undefined;
			const key = up ? up : `top:${(v.project_id as string | null | undefined) ?? ''}`;
			index(this.#inFolder, `${row.entity}/${key}`, row, add);
		}
		if (typeof v.file_id === 'string') index(this.#byFile, `${row.entity}/${v.file_id}`, row, add);
		const body = row.entity === 'section' || row.entity === 'page' ? v.body : null;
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

	/** Replaces everything, as after a bootstrap. */
	replaceAll(rows: Row[]) {
		this.rows.clear();
		for (const map of [
			this.#byEntity,
			this.#bySection,
			this.#byProject,
			this.#byPage,
			this.#bySpace,
			this.#linksTo,
			this.#inFolder,
			this.#byFile
		])
			map.clear();
		this.#sectionMarks.clear();
		this.#allMark = ++marks;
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

	/** The library's series, in order. Always empty for a guest. */
	allSeries(): Series[] {
		return this.#live('series').map(toSeries).sort(bySortKey);
	}

	/**
	 * A series that is not in the trash. Undefined too for one a guest has
	 * not been given: a project naming it shows without one.
	 */
	series(id: string | null): Series | undefined {
		const r = id ? this.get('series', id) : undefined;
		return r && r.values.deleted_at == null ? toSeries(r) : undefined;
	}

	/** A series, in the trash or not. */
	anySeries(id: string): Series | undefined {
		const r = this.get('series', id);
		return r && toSeries(r);
	}

	/**
	 * The projects of a series in use, by their number in it ("2" before
	 * "2.5" before "10"), ones without a number last in the library's order.
	 */
	seriesProjects(seriesId: string): Project[] {
		return this.projects()
			.filter((p) => p.seriesId === seriesId)
			.sort((a, b) => {
				if (!a.seriesNumber || !b.seriesNumber)
					return Number(!a.seriesNumber) - Number(!b.seriesNumber) || bySortKey(a, b);
				return (
					a.seriesNumber.localeCompare(b.seriesNumber, undefined, { numeric: true }) ||
					bySortKey(a, b)
				);
			});
	}

	/** Every live section of a project, in order; book/tree.ts makes the tree of them. */
	sections(projectId: string): Section[] {
		return this.#liveIn(this.#byProject, projectId).map(toSection).sort(bySortKey);
	}

	/** Every section of a project, deleted ones too: for bringing one back. */
	everySection(projectId: string): Section[] {
		void this.#version;
		return [...(this.#byProject.get(projectId)?.values() ?? [])].map(toSection).sort(bySortKey);
	}

	/** A section, deleted or not. */
	section(id: string): Section | undefined {
		const r = this.get('section', id);
		return r && toSection(r);
	}

	/** Every live section the device holds, in every project: for search. */
	allSections(): Section[] {
		return this.#live('section').map(toSection);
	}

	/** Every draft the server has, those in the trash too, in no order. */
	drafts(): Draft[] {
		void this.#version;
		return [...(this.#byEntity.get('draft')?.values() ?? [])].map(toDraft);
	}

	/** The rows of a section's live document (docs.ts), in the order of their IDs, which is no order of time. */
	sectionUpdates(sectionId: string): Row[] {
		return this.#liveIn(this.#bySection, sectionId).sort(byId);
	}

	/**
	 * A number that is another one after any change to a section's rows: one
	 * added, changed, deleted, taken out, moved to or from it, or all replaced.
	 */
	sectionMark(sectionId: string): number {
		void this.#version;
		return this.#sectionMarks.get(sectionId) ?? this.#allMark;
	}

	/**
	 * When a project was last changed, as an ISO time: its own fields, or its
	 * sections' and what was typed in them.
	 */
	projectEdited(projectId: string): string {
		let newest = '';
		const take = (r: Row | undefined) => {
			for (const c of Object.values(r?.clocks ?? {})) if (c > newest) newest = c;
		};
		take(this.get('project', projectId));
		for (const r of this.#liveIn(this.#byProject, projectId)) {
			take(r);
			for (const u of this.#bySection.get(r.id)?.values() ?? []) take(u);
		}
		return hlcTime(newest);
	}

	/** The rows of a page's live document, oldest first. */
	pageUpdates(pageId: string): Row[] {
		return this.#liveIn(this.#byPage, `page_update/${pageId}`).sort(byId);
	}

	// Spaces (sync/spaces.ts): the bible and the notes of a project or a series.

	/** A space, in the trash or not. Undefined for one nobody has written in yet. */
	space(id: string): Space | undefined {
		const r = this.get('space', id);
		return r && toSpace(r);
	}

	/** Every space that is not in the trash. */
	allSpaces(): Space[] {
		return this.#live('space').map(toSpace);
	}

	/**
	 * The space a space's pages are in: itself, or the one they moved to. That
	 * one in the trash, or not known here, leaves them where they are.
	 */
	homeOf(spaceId: string): string {
		const to = this.get('space', spaceId)?.values.moved_to_id;
		if (typeof to !== 'string') return spaceId;
		const target = this.get('space', to);
		return target && target.values.deleted_at == null ? to : spaceId;
	}

	/** A space and those whose pages come to it: the server moves them once it hears. */
	#withMoved(spaceId: string): string[] {
		const out = [spaceId];
		for (const r of this.#live('space'))
			if (r.values.moved_to_id === spaceId && this.homeOf(r.id) === spaceId) out.push(r.id);
		return out;
	}

	/** A space's live pages, in order. */
	pages(spaceId: string): Page[] {
		return this.#withMoved(spaceId)
			.flatMap((id) => this.#liveIn(this.#bySpace, id))
			.map(toPage)
			.sort(bySortKey);
	}

	/** Every page of a space, deleted ones too: for bringing one back. */
	everyPage(spaceId: string): Page[] {
		void this.#version;
		return this.#withMoved(spaceId)
			.flatMap((id) => [...(this.#bySpace.get(id)?.values() ?? [])])
			.map(toPage)
			.sort(bySortKey);
	}

	/** Whether live pages wait in a space for the server to move them to the one it names. */
	hasWaiting(spaceId: string): boolean {
		return this.homeOf(spaceId) !== spaceId && this.#liveIn(this.#bySpace, spaceId).length > 0;
	}

	/** How many live pages a space has. */
	pageCount(spaceId: string): number {
		return this.#withMoved(spaceId).reduce(
			(n, id) => n + this.#liveIn(this.#bySpace, id).length,
			0
		);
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

	/** The links by which projects and series use bibles of others. Always empty for a guest. */
	spaceLinks(): SpaceLink[] {
		return this.#live('space_link').map((r) => ({
			id: r.id,
			spaceId: text(r.values.space_id),
			projectId: textOrNull(r.values.project_id),
			seriesId: textOrNull(r.values.series_id)
		}));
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

	/** This person's quick notes, the newest first. */
	jots(): Jot[] {
		return this.#live('jot')
			.map((r) => ({
				id: r.id,
				projectId: textOrNull(r.values.project_id),
				createdBy: text(r.values.created_by),
				body: text(r.values.body),
				sortKey: text(r.values.sort_key),
				deletedAt: null
			}))
			.sort((a, b) => bySortKey(b, a));
	}

	/** A page, deleted or not. */
	page(id: string): Page | undefined {
		const r = this.get('page', id);
		return r ? toPage(r) : undefined;
	}

	/** The live pages and sections whose text links to a page or section. */
	linkedFrom(id: string): { pages: Page[]; sections: Section[] } {
		const rows = this.#liveIn(this.#linksTo, id).filter((r) => r.id !== id);
		return {
			pages: rows.filter((r) => r.entity === 'page').map(toPage),
			sections: rows.filter((r) => r.entity === 'section').map(toSection)
		};
	}

	/** Every live page the device holds, in every space: for search. */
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
