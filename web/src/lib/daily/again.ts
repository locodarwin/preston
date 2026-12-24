// What was written in a day whose ID turns out to be used up (usedUp.svelte.ts). It was
// never sent, so all of it is in the edits, and it goes into the day under its next ID.
import type { Entity, Values } from '../sync/entities';
import type { Op, Replica } from '../sync/replica.svelte';
import { noteFieldId } from '../sync/workedids';
import { uuid } from '../uuid';
import { dailySubnotebookId, dayNoteId, TRIES } from './ids';
import { isUsedUp } from './usedUp.svelte';

type Rows = Pick<Replica, 'get'>;

/**
 * The ID that takes the place of the one an edit made a row under, as where.ts has it: that
 * of one that is there, else the first that can be had. None if that one is in the trash.
 */
export function nextId(ws: string, user: string, op: Op, rows: Rows): string | null {
	const day = op.fields.day;
	const all = Array.from({ length: TRIES }, (_, i) =>
		op.entity === 'subnotebook'
			? dailySubnotebookId(ws, user, i + 1)
			: dayNoteId(ws, user, typeof day === 'string' ? day : '', i + 1)
	);
	const row = (id: string) => rows.get(op.entity, id);
	const left = all.filter((id) => id !== op.id);
	const there = left.find((id) => row(id) && row(id)!.values.deleted_at == null);
	const free = left.find((id) => !isUsedUp(id) && row(id)?.values.sort_key !== '');
	return there ?? (free && !row(free) ? free : null);
}

/** Whether an edit can go along: the note itself, its text and its fields. `note` is the one it is to or on. */
export const goesAlong = (op: Op, note: string | null, ids: ReadonlyMap<string, string>): boolean =>
	['note', 'note_update', 'note_field'].includes(op.entity) && !!note && ids.has(note);

export interface Again {
	entity: Entity;
	id: string;
	fields: Values;
	starts: boolean;
}

/** Edits as they are under the new IDs, in the order made. */
export function again(edits: Op[], ids: ReadonlyMap<string, string>, rows: Rows): Again[] {
	const fresh = new Map<string, string>();
	const out: Again[] = [];
	const to = (id: unknown) => (typeof id === 'string' && ids.get(id)) || id;
	for (const op of edits) {
		const { entity } = op;
		const starts = op.hlc.startsWith('0000000000000-');
		const fields: Values = { ...op.fields };
		if ('note_id' in fields) fields.note_id = to(fields.note_id);
		if ('subnotebook_id' in fields) fields.subnotebook_id = to(fields.subnotebook_id);
		let id = ids.get(op.id);
		if (id) {
			// One that is there by now has its own start.
			if (starts && rows.get(entity, id)) continue;
		} else {
			const had = rows.get(entity, op.id)?.values;
			const [note, field] = [to(had?.note_id), had?.field_id];
			const isWorkedOut = entity === 'note_field' && typeof field === 'string' && field;
			id = isWorkedOut ? noteFieldId(String(note), field) : (fresh.get(op.id) ?? uuid());
			fresh.set(op.id, id);
		}
		out.push({ entity, id, fields, starts });
	}
	return out;
}
