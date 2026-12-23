// What the UI can do to a library's data. Each call is a local edit that
// syncs in the background; calls that make several edits undo as one.
import type { SectionKind, SectionRole } from '../book/types';
import { starterSections } from '../book/names';
import { nextColor } from '../book/shelf';
import { under } from '../book/tree';
import { madeHere } from '../markdownFolder/made.svelte';
import { keyToPlace } from '../reorder';
import { uuid } from '../uuid';
import { engine } from './engine.svelte';
import type { Entity, ProjectStatus, ProjectType, Section, Values } from './entities';
import { keyBetween } from './sortkey';

const now = () => new Date().toISOString();

/** The library's copy here, which has to be loaded. */
export function replicaOf(ws: string) {
	const r = engine.replica(ws);
	if (!r) throw new Error('That library is not loaded yet.');
	return r;
}

/** A key after the last of a list. */
export function keyAfter(items: { sortKey: string }[]): string {
	return keyBetween(items.at(-1)?.sortKey ?? null, null);
}

/** A key between two siblings' (null for an end); two devices can have given both the same. */
export function keyIn(before: string | null, after: string | null): string {
	return before !== null && after !== null && before >= after
		? keyBetween(before, null)
		: keyBetween(before, after);
}

// Projects

/** A project's own fields, as the app names them. */
export interface ProjectFields {
	name?: string;
	subtitle?: string;
	authorName?: string;
	type?: ProjectType;
	status?: ProjectStatus;
	language?: string;
	description?: string;
	color?: string;
	seriesId?: string | null;
	seriesNumber?: string;
}

const PROJECT_COLUMNS: Record<keyof ProjectFields, string> = {
	name: 'name',
	subtitle: 'subtitle',
	authorName: 'author_name',
	type: 'type',
	status: 'status',
	language: 'language',
	description: 'description',
	color: 'color',
	seriesId: 'series_id',
	seriesNumber: 'series_number'
};

/** The fields given, under their columns' names, with text trimmed. */
function columns(fields: object, names: Record<string, string>): Values {
	const out: Values = {};
	for (const [k, v] of Object.entries(fields))
		if (v !== undefined) out[names[k]] = typeof v === 'string' ? v.trim() : v;
	return out;
}

/**
 * Makes a project, last in the library, with the sections its type starts
 * with (a novel has a chapter with a scene in it), so there is somewhere to
 * write. A project put in a series without a number takes the next one, and
 * one without a color the least used.
 * With `empty`, it starts with no sections: an import brings its own.
 */
export function createProject(
	ws: string,
	fields: ProjectFields & { name: string; type: ProjectType },
	opts: { empty?: boolean } = {}
): Promise<string> {
	const replica = replicaOf(ws);
	const id = uuid();
	madeHere(id);
	return engine.group(async () => {
		const here = [...replica.projects(), ...replica.archivedProjects()];
		const values = columns(fields, PROJECT_COLUMNS);
		values.color ??= nextColor(here.map((p) => p.color));
		if (fields.seriesId && !fields.seriesNumber?.trim())
			values.series_number = nextSeriesNumber(
				here.filter((p) => p.seriesId === fields.seriesId).map((p) => p.seriesNumber)
			);
		await engine.mutate(ws, 'project', id, (r) => ({
			...values,
			sort_key: keyAfter(r.projects())
		}));
		if (!opts.empty) {
			let parent: string | null = null;
			for (const kind of starterSections(fields.type))
				parent = await createSection(ws, id, { kind, parentId: parent });
		}
		return id;
	});
}

/** The number after the highest whole number in a series: "1" in an empty one. */
export function nextSeriesNumber(numbers: string[]): string {
	const highest = numbers
		.map((n) => Math.floor(Number.parseFloat(n)))
		.filter((n) => Number.isFinite(n))
		.reduce((a, b) => Math.max(a, b), 0);
	return String(highest + 1);
}

export function updateProject(ws: string, projectId: string, fields: ProjectFields) {
	return engine.mutate(ws, 'project', projectId, columns(fields, PROJECT_COLUMNS));
}

export function renameProject(ws: string, projectId: string, name: string) {
	return updateProject(ws, projectId, { name });
}

export function setProjectDeleted(ws: string, projectId: string, deleted: boolean) {
	return engine.mutate(ws, 'project', projectId, { deleted_at: deleted ? now() : null });
}

/** Archiving takes a project out of the library's lists, keeping everything in it. */
export function setProjectArchived(ws: string, projectId: string, archived: boolean) {
	return engine.mutate(ws, 'project', projectId, { archived_at: archived ? now() : null });
}

/**
 * Moves a project up or down one place among those in use. The order is
 * the library's, the same for everyone in it.
 */
export function moveProject(ws: string, projectId: string, by: -1 | 1) {
	return step(ws, 'project', projectId, by, replicaOf(ws).projects());
}

/** Moves a row one place in its list, by its sort key alone. */
function step(
	ws: string,
	entity: Entity,
	id: string,
	by: -1 | 1,
	list: { id: string; sortKey: string }[]
): Promise<void> {
	const at = list.findIndex((x) => x.id === id);
	const to = at + by;
	const key = at < 0 || to < 0 || to >= list.length ? null : keyToPlace(list, id, to);
	return key === null ? Promise.resolve() : engine.mutate(ws, entity, id, { sort_key: key });
}

// Series

export async function createSeries(ws: string, name: string, description = ''): Promise<string> {
	const id = uuid();
	await engine.mutate(ws, 'series', id, (replica) => ({
		name: name.trim(),
		description: description.trim(),
		sort_key: keyAfter(replica.allSeries())
	}));
	return id;
}

export function updateSeries(
	ws: string,
	seriesId: string,
	fields: { name?: string; description?: string }
) {
	return engine.mutate(
		ws,
		'series',
		seriesId,
		columns(fields, { name: 'name', description: 'description' })
	);
}

export function moveSeries(ws: string, seriesId: string, by: -1 | 1) {
	return step(ws, 'series', seriesId, by, replicaOf(ws).allSeries());
}

/**
 * Sends a series to the trash or brings it back. Its projects stay, shown
 * outside any series, and are in it again when it comes back.
 */
export function setSeriesDeleted(ws: string, seriesId: string, deleted: boolean) {
	return engine.mutate(ws, 'series', seriesId, { deleted_at: deleted ? now() : null });
}

// Sections: a project's parts, chapters, scenes, and front and back matter.

/** A section's own fields, as the app names them. Its body is its live document's (docs.ts). */
export interface SectionFields {
	kind?: SectionKind;
	role?: SectionRole;
	title?: string;
	synopsis?: string;
	numbered?: boolean;
	included?: boolean;
}

const SECTION_COLUMNS: Record<keyof SectionFields, string> = {
	kind: 'kind',
	role: 'role',
	title: 'title',
	synopsis: 'synopsis',
	numbered: 'numbered',
	included: 'included'
};

/** A place among a project's sections: a parent (null for the top) and the siblings' keys around it. */
export interface SectionPlace {
	parentId: string | null;
	before: string | null;
	after: string | null;
	/** The key itself, when it is known. */
	key?: string;
}

/** Makes a section at a place, or last in its parent when no place is given. */
export async function createSection(
	ws: string,
	projectId: string,
	fields: SectionFields & { kind: SectionKind; parentId?: string | null },
	place?: SectionPlace
): Promise<string> {
	const id = uuid();
	const { parentId = null, ...own } = fields;
	const parent = place ? place.parentId : parentId;
	await engine.mutate(ws, 'section', id, (replica) => ({
		project_id: projectId,
		parent_id: parent,
		...columns(own, SECTION_COLUMNS),
		sort_key: place
			? keyIn(place.before, place.after)
			: keyAfter(replica.sections(projectId).filter((s) => s.parentId === parent))
	}));
	return id;
}

export function updateSection(ws: string, sectionId: string, fields: SectionFields) {
	return engine.mutate(ws, 'section', sectionId, columns(fields, SECTION_COLUMNS));
}

export function renameSection(ws: string, sectionId: string, title: string) {
	return updateSection(ws, sectionId, { title });
}

/**
 * Puts a section, with everything in it, at a place in its project. The
 * server refuses a place inside itself, and one that nests too deep
 * (book/tree.ts says which places there are).
 */
export function moveSection(ws: string, sectionId: string, place: SectionPlace) {
	return engine.mutate(ws, 'section', sectionId, {
		parent_id: place.parentId,
		sort_key: place.key ?? keyIn(place.before, place.after)
	});
}

/** Sends a section and everything in it to the trash, as one edit to undo. */
export function deleteSection(ws: string, sectionId: string) {
	const replica = replicaOf(ws);
	const section = replica.section(sectionId);
	if (!section) return Promise.resolve();
	const gone = [section, ...under(replica.sections(section.projectId), sectionId)];
	return setDeleted(ws, 'section', gone, now());
}

/**
 * Brings a section back from the trash: with what was deleted with it, and
 * the sections above it, so it has somewhere to be. Pictures that went to the
 * trash with any of them come back too: the server shows none from the trash.
 */
export async function restoreSection(ws: string, sectionId: string): Promise<void> {
	const replica = replicaOf(ws);
	const section = replica.section(sectionId);
	if (!section?.deletedAt) return;
	const back = comeBack(replica.everySection(section.projectId), section);
	const times = new Set(back.map((s) => s.deletedAt!));
	// The server writes the same time its own way.
	const then = new Set([...times].map((at) => Date.parse(at)));
	const pictures = [...replica.rows.values()].filter(
		({ entity, values }) =>
			entity === 'file' &&
			values.project_id === section.projectId &&
			typeof values.deleted_at === 'string' &&
			then.has(Date.parse(values.deleted_at))
	);
	// All of it before this first waits: the manuscript counts on it, and what is
	// done meanwhile is a step of its own.
	await engine.together(ws, () => {
		void setDeleted(ws, 'section', back, null);
		void setDeleted(ws, 'file', pictures, null);
	});
	try {
		// And those that are still only on this device.
		const { restorePictures } = await import('./book/pictures');
		for (const at of times) await restorePictures(ws, section.projectId, at);
	} catch (err) {
		// The text is back without them.
		console.warn('Preston: pictures were not restored:', err);
	}
}

/**
 * What comes back with a row of a tree: the deleted ones above it, then it,
 * then what was deleted with it, each after the one it is in.
 */
export function comeBack<T extends Pick<Section, 'id' | 'parentId' | 'deletedAt'>>(
	all: T[],
	row: T
): T[] {
	const above: T[] = [];
	for (
		let up = all.find((x) => x.id === row.parentId);
		up?.deletedAt && !above.includes(up);
		up = all.find((x) => x.id === up!.parentId)
	)
		above.unshift(up);
	return [...above, row, ...under(all, row.id).filter((x) => x.deletedAt === row.deletedAt)];
}

/** One write and one undo, however many rows. */
export function setDeleted(ws: string, entity: Entity, rows: { id: string }[], at: string | null) {
	return engine.together(ws, () => {
		for (const r of rows) void engine.mutate(ws, entity, r.id, { deleted_at: at });
	});
}

/** Restores something from the trash, given the server's copy of it. */
export function restore(
	ws: string,
	row: {
		entity: string;
		id: string;
		fields: Record<string, unknown>;
		clocks: Record<string, string>;
	}
) {
	const replica = replicaOf(ws);
	replica.remote(row.entity as Entity, row.id, row.fields, row.clocks);
	return engine.mutate(ws, row.entity as Entity, row.id, { deleted_at: null });
}
