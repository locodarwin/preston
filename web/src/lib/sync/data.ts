// What the UI can do to a library's data. Each call is a local edit that
// syncs in the background; calls that make several edits undo as one.
import { nextColor } from '../projectColor';
import { keyToPlace } from '../reorder';
import { uuid } from '../uuid';
import { engine } from './engine.svelte';
import type { Entity, Values } from './entities';
import { keyBetween } from './sortkey';

const now = () => new Date().toISOString();

/** The library's copy here, which has to be loaded. */
export function replicaOf(ws: string) {
	const r = engine.replica(ws);
	if (!r) throw new Error('This notebook has not loaded yet.');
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

/** A project's own fields, as the app names them, which are what the columns are called too. */
export interface ProjectFields {
	name?: string;
	description?: string;
	color?: string;
	language?: string;
}

/** The fields given, with text trimmed. */
function columns(fields: object): Values {
	const out: Values = {};
	for (const [k, v] of Object.entries(fields))
		if (v !== undefined) out[k] = typeof v === 'string' ? v.trim() : v;
	return out;
}

/** Makes a project, last in the library. One without a color takes the least used. */
export async function createProject(
	ws: string,
	fields: ProjectFields & { name: string }
): Promise<string> {
	const id = uuid();
	await engine.mutate(ws, 'project', id, (r) => {
		const values = columns(fields);
		values.color ??= nextColor([...r.projects(), ...r.archivedProjects()].map((p) => p.color));
		return { ...values, sort_key: keyAfter(r.projects()) };
	});
	return id;
}

export function updateProject(ws: string, projectId: string, fields: ProjectFields) {
	return engine.mutate(ws, 'project', projectId, columns(fields));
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
export function moveProject(ws: string, projectId: string, by: -1 | 1): Promise<void> {
	const list = replicaOf(ws).projects();
	const at = list.findIndex((p) => p.id === projectId);
	const to = at + by;
	const key = at < 0 || to < 0 || to >= list.length ? null : keyToPlace(list, projectId, to);
	return key === null
		? Promise.resolve()
		: engine.mutate(ws, 'project', projectId, { sort_key: key });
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
