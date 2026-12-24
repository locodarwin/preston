// The steps the app's undo goes back over, and which of them it must not take
// back by a key alone. The undo itself is the engine's.
import type { Entity, Values } from './entities';
import type { Made } from './hlc';
import type { Replica, Row } from './replica.svelte';

/** One edit, as undo keeps it. */
export interface Step {
	ws: string;
	entity: Entity;
	id: string;
	/** The values it replaced, or null for a new row, which is undone by deleting it. */
	before: Values | null;
	group: number;
	/** The row as it left it, and when. */
	after: Values;
	hlc: string;
	/** What is known of that clock (deviceClock.ts). */
	made?: Made;
	/** When it was made, for one of a field being typed in: what is typed next belongs to it. */
	typed?: number;
}

/**
 * How soon after a step what is typed in the same field is part of it, in milliseconds. A
 * field is saved each half second while someone types, and their undo takes back all they
 * typed until they paused.
 */
const GOES_ON = 1100;

/** Whether an edit goes on with the typing a step is of. */
export const goesOn = (
	step: Step | undefined,
	next: Pick<Step, 'ws' | 'entity' | 'id'>,
	fields: Values,
	now: number
): step is Step =>
	step?.typed !== undefined &&
	now - step.typed < GOES_ON &&
	step.ws === next.ws &&
	step.entity === next.entity &&
	step.id === next.id &&
	Object.keys(fields).join() === Object.keys(step.before ?? {}).join();
/** What people write in a row itself. The text of notes is in rows of its own. */
const WORDS = [
	'title',
	'name',
	'description',
	'value',
	'text',
	'aliases',
	'tags',
	'fields',
	'picture_id'
];

/**
 * Whether reversing these steps would delete something that has been written in
 * since, here or by anyone else: a subnotebook just made, a note, an import, or a
 * note brought back from the trash.
 */
export function writtenSince(
	steps: Step[],
	replicaOf: (ws: string) => Replica | undefined
): boolean {
	const until = steps.reduce((max, s) => (s.hlc > max ? s.hlc : max), '');
	for (const ws of new Set(steps.map((s) => s.ws))) {
		const replica = replicaOf(ws);
		if (!replica) continue;
		const here = steps.filter((s) => s.ws === ws);
		// The last of several to one row is how the step left it.
		const own = new Map(here.map((s) => [s.id, s]));
		const gone = new Set<string>();
		for (const s of here) {
			if (s.before && !s.before.deleted_at) continue;
			gone.add(s.id);
			const now = replica.get(s.entity, s.id)?.values;
			const { after } = own.get(s.id)!;
			if (WORDS.some((k) => JSON.stringify(now?.[k]) !== JSON.stringify(after[k]))) return true;
		}
		if (!gone.size) continue;
		// What is in each thing, by the IDs its rows name.
		const inside = new Map<string, Row[]>();
		for (const row of replica.rows.values()) {
			if (row.values.deleted_at) continue;
			for (const [key, value] of Object.entries(row.values))
				if (typeof value === 'string' && key.endsWith('_id')) {
					const list = inside.get(value);
					if (list) list.push(row);
					else inside.set(value, [row]);
				}
		}
		// The set grows as it is gone through.
		for (const id of gone)
			for (const row of inside.get(id) ?? []) {
				if (gone.has(row.id)) continue;
				const later = Object.values(row.clocks).some((hlc) => hlc > until);
				if (later && !own.has(row.id)) return true;
				gone.add(row.id);
			}
	}
	return false;
}

/** Whether a step is about a note, or about something on it. */
export const isAbout = (step: Pick<Step, 'entity' | 'id' | 'after'>, noteId: string): boolean =>
	step.entity === 'note' ? step.id === noteId : step.after.note_id === noteId;
