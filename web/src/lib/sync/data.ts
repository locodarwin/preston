// What the UI can do to a notebook's data. Each call is a local edit that
// syncs in the background; calls that make several edits undo as one.
import { isDailyHome } from '../daily/where';
import { rightNow } from './deviceClock';
import { nextColor } from '../subnotebookColor';
import { keyToPlace } from '../reorder';
import { uuid } from '../uuid';
import { engine } from './engine.svelte';
import type { Entity, SortBy, Values } from './entities';
import { keyBetween } from './sortkey';

/** The notebook's copy here, which has to be loaded. */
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

// Subnotebooks

/** A subnotebook's own fields, as the app names them, which are what the columns are called too. */
export interface SubnotebookFields {
	name?: string;
	description?: string;
	color?: string;
	icon?: string;
	sort_by?: SortBy;
	language?: string;
}

/** The fields given, with text trimmed. */
function columns(fields: object): Values {
	const out: Values = {};
	for (const [k, v] of Object.entries(fields))
		if (v !== undefined) out[k] = typeof v === 'string' ? v.trim() : v;
	return out;
}

/** Makes a subnotebook, last in the notebook. One without a color takes the least used. */
export async function createSubnotebook(
	ws: string,
	fields: SubnotebookFields & { name: string }
): Promise<string> {
	const id = uuid();
	await engine.mutate(ws, 'subnotebook', id, (r) => {
		const values = columns(fields);
		values.color ??= nextColor(
			[...r.subnotebooks(), ...r.archivedSubnotebooks()].map((p) => p.color)
		);
		return { ...values, sort_key: keyAfter(r.subnotebooks()) };
	});
	return id;
}

export function updateSubnotebook(ws: string, subnotebookId: string, fields: SubnotebookFields) {
	return engine.mutate(ws, 'subnotebook', subnotebookId, columns(fields));
}

export function renameSubnotebook(ws: string, subnotebookId: string, name: string) {
	return updateSubnotebook(ws, subnotebookId, { name });
}

export function setSubnotebookDeleted(ws: string, subnotebookId: string, deleted: boolean) {
	return engine.mutate(ws, 'subnotebook', subnotebookId, {
		deleted_at: deleted ? rightNow() : null
	});
}

/** Archiving takes a subnotebook out of the notebook's lists, keeping everything in it. */
export function setSubnotebookArchived(ws: string, subnotebookId: string, archived: boolean) {
	return engine.mutate(ws, 'subnotebook', subnotebookId, {
		archived_at: archived ? rightNow() : null
	});
}

/**
 * Moves a subnotebook up or down one place among those in use. The order is
 * the notebook's, the same for everyone in it.
 */
export function moveSubnotebook(ws: string, subnotebookId: string, by: -1 | 1): Promise<void> {
	// The one that daily notes are in is not among those listed.
	const list = replicaOf(ws)
		.subnotebooks()
		.filter((p) => !isDailyHome(ws, p.id));
	const at = list.findIndex((p) => p.id === subnotebookId);
	const to = at + by;
	const key = at < 0 || to < 0 || to >= list.length ? null : keyToPlace(list, subnotebookId, to);
	return key === null
		? Promise.resolve()
		: engine.mutate(ws, 'subnotebook', subnotebookId, { sort_key: key });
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
