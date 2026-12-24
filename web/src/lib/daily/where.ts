// Where someone's daily notes are on this device: the note of a day and the subnotebook
// they are kept in, by their IDs, whatever either is called and wherever it was moved.
import { session } from '../session.svelte';
import { engine } from '../sync/engine.svelte';
import type { Note, Subnotebook } from '../sync/entities';
import type { Row } from '../sync/replica.svelte';
import { canOrganize } from '../roles';
import { under } from '../tree';
import { dailySubnotebookId, dayNoteId, TRIES } from './ids';
import { isUsedUp } from './usedUp.svelte';

const me = () => engine.user ?? session.user?.id ?? '';

const roots = new Map<string, string[]>();
/** The IDs their subnotebook can have. */
function homes(ws: string): string[] {
	const key = `${ws} ${me()}`;
	let ids = roots.get(key);
	if (!ids) {
		ids = Array.from({ length: TRIES }, (_, i) => dailySubnotebookId(ws, me(), i + 1));
		roots.set(key, ids);
	}
	return ids;
}

/** Whether a subnotebook is the one this person's daily notes are in, which has a row of its own at the left. */
export const isDailyHome = (ws: string, subnotebookId: string | null): boolean =>
	subnotebookId !== null && homes(ws).includes(subnotebookId);

/** Whether another notebook on this device has the row now. */
const isElsewhere = (ws: string, entity: 'note' | 'subnotebook', id: string): boolean =>
	session.notebooks.some((n) => n.id !== ws && !!engine.replica(n.id)?.get(entity, id));

/**
 * Whether the server emptied a row for good and keeps it for a picture that is shown
 * elsewhere (keptpictures.go). It has no place in any list, and doesn't come back.
 */
const isEmptied = (row: Row | undefined): boolean =>
	!!row && row.values.deleted_at != null && row.values.sort_key === '';

/** The first of some IDs that is there and not in the trash, else the first that can be had. */
function which(
	ws: string,
	entity: 'note' | 'subnotebook',
	ids: Iterable<string>
): { id: string; there: boolean } {
	const replica = engine.replica(ws);
	let free: string | undefined;
	let last = '';
	for (const id of ids) {
		last = id;
		const row = replica?.get(entity, id);
		if (row && row.values.deleted_at == null) return { id, there: true };
		if (free !== undefined || isEmptied(row) || isUsedUp(id)) continue;
		if (!isElsewhere(ws, entity, id)) free = id;
	}
	return { id: free ?? last, there: false };
}

/** The subnotebook for them: its ID, and it itself once it is there, in the trash too. */
export function dailyHome(ws: string): { id: string; home: Subnotebook | undefined } {
	const { id } = which(ws, 'subnotebook', homes(ws));
	return { id, home: engine.replica(ws)?.anySubnotebook(id) };
}

/** Whether this person's days are in a subnotebook: a guest makes none, and has them in Unfiled. */
export const hasHome = (): boolean => !session.notebook || canOrganize(session.notebook.role);

/** The note of a day: its ID, and it itself once there is one, in the trash too. */
export function noteOfDay(ws: string, day: string): { id: string; note: Note | undefined } {
	const ids = function* () {
		for (let i = 1; i <= TRIES; i++) yield dayNoteId(ws, me(), day, i);
	};
	const { id } = which(ws, 'note', ids());
	return { id, note: engine.replica(ws)?.note(id) };
}

/** This person's daily notes, the newest day first, wherever they are. */
export function dailyNotes(ws: string): Note[] {
	const user = me();
	const replica = engine.replica(ws);
	return (replica?.dayNotes() ?? [])
		.filter((n) => n.createdBy === user)
		.sort((a, b) => (a.day! < b.day! ? 1 : a.day! > b.day! ? -1 : 0));
}

/**
 * What the page of daily notes lists: the days, each with the notes under it, and then
 * what else is in their subnotebook. `under` are the IDs of those under another note.
 */
export function keptDaily(ws: string): { list: Note[]; under: Set<string> } {
	const replica = engine.replica(ws);
	const { home } = dailyHome(ws);
	const list = new Map<string, Note>();
	const add = (n: Note) => !list.has(n.id) && list.set(n.id, n);
	const places = new Map<string | null, { notes: Note[]; over: Set<string | null> }>();
	const inPlace = (id: string | null) => {
		let place = places.get(id);
		if (!place) {
			const notes = replica?.notes(id) ?? [];
			places.set(id, (place = { notes, over: new Set(notes.map((n) => n.parentId)) }));
		}
		return place;
	};
	for (const day of dailyNotes(ws)) {
		add(day);
		const { notes, over } = inPlace(day.subnotebookId);
		if (over.has(day.id)) for (const n of under(notes, day.id)) if (!n.day) add(n);
	}
	if (home && !home.deletedAt) for (const n of inPlace(home.id).notes) add(n);
	const notes = [...list.values()];
	return { list: notes, under: new Set(notes.filter((n) => n.parentId).map((n) => n.id)) };
}
