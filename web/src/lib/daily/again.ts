// What was written in a day whose ID turns out to be used up (usedUp.svelte.ts). It was
// never sent, so all of it is in the edits, and it goes into the day under its next ID.
// The engine loads this when that happens, which is seldom. Two windows may each have some of
// it, and both do this: the new IDs are worked out from the old, so that nothing is there twice.
import { hashId } from '../hashid';
import type { Entity, Values } from '../sync/entities';
import { dayName } from '../noteName';
import { noteOf } from '../recovered/keep';
import { local, once } from '../sync/db';
import { SYNC_SCHEMA } from '../sync/entities';
import { engine } from '../sync/engine.svelte';
import type { Op, Replica, Row } from '../sync/replica.svelte';
import { noteFieldId } from '../sync/workedids';
import { dailySubnotebookId, dayNoteId, TRIES } from './ids';
import { DaySession } from './session.svelte';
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

const ALONG = ['note', 'note_update', 'note_field', 'note_thread', 'note_comment'];
/** Whether an edit can go along: the note itself, its text, its fields and its comments. `note` is the one it is to or on. */
export const goesAlong = (op: Op, note: string | null, ids: ReadonlyMap<string, string>): boolean =>
	ALONG.includes(op.entity) && !!note && ids.has(note);

export interface Again {
	entity: Entity;
	id: string;
	fields: Values;
	starts: boolean;
}

/**
 * The ID that something on such a day has on the note it goes on in. It is of version 5, as
 * names give: the server takes one of version 8 only for a row whose ID it works out as well.
 */
const idOn = (note: unknown, id: unknown): string =>
	hashId(`again\n${note}\n${id}`).replace(/^(.{14})8/, '$15');

/** Edits as they are under the new IDs, in the order made. */
export function again(edits: Op[], ids: ReadonlyMap<string, string>, rows: Rows): Again[] {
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
			const note = to(had?.note_id ?? op.fields.note_id);
			const field = had?.field_id ?? op.fields.field_id;
			const isWorkedOut = entity === 'note_field' && typeof field === 'string' && field;
			id = isWorkedOut ? noteFieldId(String(note), field) : idOn(note, op.id);
			if (fields.thread_id) fields.thread_id = idOn(note, fields.thread_id);
		}
		out.push({ entity, id, fields, starts });
	}
	return out;
}

/** How the days, and the subnotebook, that some refused edits would have made go on. */
export function goingOn(ws: string, user: string, usedUp: Op[], replica: Replica) {
	const ids = new Map<string, string>();
	for (const op of usedUp) {
		const next = nextId(ws, user, op, replica);
		if (next) ids.set(op.id, next);
	}
	const has = (id: unknown) => typeof id === 'string' && ids.has(id);
	return {
		isAlong: (op: Op) =>
			op.entity === 'subnotebook' ? has(op.id) : goesAlong(op, noteOf(op, replica), ids),
		/** Whether a row is of a day that goes on. */
		isOf: (r: Row) => has(r.id) || has(r.values.note_id),
		/** What to say of it, if a day that goes on is among the rows that were let go. */
		says(left: Row[]): string | null {
			const day = left.find((r) => r.entity === 'note' && has(r.id))?.values.day;
			return typeof day === 'string'
				? `The note there was for ${dayName(day, true)} was moved or deleted for good, so what you wrote is in a new one.`
				: null;
		},
		/**
		 * Makes them again under their next ID, with what was written in them, and puts the
		 * notes made in a subnotebook that is gone in the one that takes its place, and those
		 * made under such a day under the new one.
		 */
		goOn(edits: Op[]) {
			if (!ids.size) return;
			const those = once(edits.map((op) => ({ ws, op, schema: SYNC_SCHEMA }))).map((p) => p.op);
			void engine.together(
				ws,
				() => {
					// Where another window makes it, it may not be here yet: two makings are one.
					for (const [was, id] of ids) {
						const { day } = usedUp.find((op) => op.id === was)!.fields;
						const its = those.filter((op) => op.id === was || op.fields.note_id === was);
						if (typeof day !== 'string' || !its.length || replica.get('note', id)) continue;
						if (its.some((op) => op.id === was && 'day' in op.fields)) continue;
						const session = new DaySession(ws, day, id);
						session.follow();
						session.make();
						session.leaveBe();
					}
					for (const { entity, id, fields, starts } of again(those, ids, replica))
						void engine.mutate(ws, entity, id, fields, { starts });
					for (const r of [...replica.rows.values()]) {
						if (r.entity !== 'note' || ids.has(r.id)) continue;
						const to = ids.get(String(r.values.subnotebook_id));
						const over = ids.get(String(r.values.parent_id));
						if (to || over)
							void engine.mutate(ws, 'note', r.id, {
								...(to ? { subnotebook_id: to, unfiled_by: null } : {}),
								...(over ? { parent_id: over } : {})
							});
					}
				},
				{ undoable: false }
			);
			// Those that wait to be sent are looked at after this, whoever asks.
			void local
				.transaction('rw', local.pictures, async () => {
					for (const [was, id] of ids)
						await local.pictures
							.where('[user+ws+note]')
							.equals([user, ws, was])
							.modify({ note: id });
				})
				.catch((err) => console.warn('Preston: a picture of a day stays behind:', err));
		}
	};
}
