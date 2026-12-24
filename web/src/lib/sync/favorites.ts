// Favorites: the few notes and subnotebooks someone keeps at hand, from anywhere in the
// notebook. Rows of theirs like saved searches, on each of their devices and nobody
// else's. One whose note is in the trash stays, and shows again when that comes back.
import { noteTitle } from '../notes';
import { keyToPlace } from '../reorder';
import { keyAfter, replicaOf } from './data';
import { rightNow } from './deviceClock';
import { engine } from './engine.svelte';
import type { Note, Subnotebook } from './entities';
import { favoriteId } from './workedids';

/** One in the list: the note or the subnotebook that it is. */
export interface AtHand {
	id: string;
	name: string;
	note?: Note;
	subnotebook?: Subnotebook;
}

/** Someone's favorites that are there to open, in their order. */
export function atHand(ws: string): AtHand[] {
	const replica = engine.replica(ws);
	return (replica?.favorites() ?? []).flatMap((f): AtHand[] => {
		const note = f.noteId && replica?.isLive(f.noteId) ? replica.note(f.noteId) : undefined;
		if (note) return [{ id: note.id, name: noteTitle(note), note }];
		const subnotebook = f.subnotebookId ? replica?.subnotebook(f.subnotebookId) : undefined;
		return subnotebook ? [{ id: subnotebook.id, name: subnotebook.name, subnotebook }] : [];
	});
}

const idOf = (ws: string, of: string) => favoriteId(ws, engine.user ?? '', of);

export const isFavorite = (ws: string, of: string): boolean => {
	const row = engine.replica(ws)?.get('favorite', idOf(ws, of));
	return !!row && row.values.deleted_at == null;
};

/** Adds a note or a subnotebook, last in the list. */
export const addFavorite = (ws: string, kind: 'note' | 'subnotebook', of: string): Promise<void> =>
	engine.mutate(ws, 'favorite', idOf(ws, of), (r) => ({
		user_id: engine.user,
		note_id: kind === 'note' ? of : null,
		subnotebook_id: kind === 'subnotebook' ? of : null,
		sort_key: keyAfter(r.favorites()),
		deleted_at: null
	}));

export const removeFavorite = (ws: string, of: string): Promise<void> =>
	engine.mutate(ws, 'favorite', idOf(ws, of), { deleted_at: rightNow() });

/** Moves one up or down a place among those that show. */
export function moveFavorite(ws: string, of: string, by: -1 | 1): Promise<void> {
	const shown = atHand(ws);
	const at = shown.findIndex((f) => f.id === of);
	const past = shown[at + by];
	if (at < 0 || !past) return Promise.resolve();
	const all = replicaOf(ws).favorites();
	const key = keyToPlace(
		all,
		idOf(ws, of),
		all.findIndex((f) => f.id === idOf(ws, past.id))
	);
	return key === null
		? Promise.resolve()
		: engine.mutate(ws, 'favorite', idOf(ws, of), { sort_key: key });
}
