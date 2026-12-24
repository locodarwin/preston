// What the server does with whole notes: copying them, and merging and splitting them. It
// works on what it has, so what was written here goes there first, and what came of it is
// here before the app goes on. None of it can be done without a connection.
import { api, call } from '../api/client';
import { NEEDS_CONNECTION } from '../part';
import { replicaOf } from './data';
import { engine } from './engine.svelte';
import type { Note } from './entities';
import { bySortKey, keyBetween } from './sortkey';

export async function onServer<T>(ws: string, run: () => Promise<T>): Promise<T> {
	await engine.lastWords();
	await engine.flush();
	if ((await engine.unsent()).some((p) => p.ws === ws)) throw new Error(NEEDS_CONNECTION);
	const made = await run();
	await engine.pull(ws);
	return made;
}

/** A key right after a note, among those beside it. */
function keyRightAfter(ws: string, note: Note): string {
	const beside = replicaOf(ws)
		.withArchived(note.subnotebookId)
		.filter((n) => n.parentId === note.parentId && n.sortKey > note.sortKey)
		.sort(bySortKey);
	return keyBetween(note.sortKey, beside[0]?.sortKey ?? null);
}

/** Copies a note, with what is under it, right after it. Returns the copy's ID. */
export async function duplicateNote(ws: string, note: Note): Promise<string> {
	const made = await onServer(ws, () =>
		call(
			api.POST('/notebooks/{notebookId}/notes/{noteId}/duplicate', {
				params: { path: { notebookId: ws, noteId: note.id } },
				body: { sort_key: keyRightAfter(ws, note) }
			})
		)
	);
	return made.id;
}

/** Puts the text of other notes at the end of one, with what is on them; they go to the trash. */
export const mergeNotes = (ws: string, into: string, others: string[]): Promise<void> =>
	onServer(ws, async () => {
		await call(
			api.POST('/notebooks/{notebookId}/notes/{noteId}/merge', {
				params: { path: { notebookId: ws, noteId: into } },
				body: { note_ids: others }
			})
		);
	});

/** Makes a note of each part that a note's highest headings begin, under it. Returns their IDs. */
export async function splitNote(ws: string, id: string): Promise<string[]> {
	const made = await onServer(ws, () =>
		call(
			api.POST('/notebooks/{notebookId}/notes/{noteId}/split', {
				params: { path: { notebookId: ws, noteId: id } }
			})
		)
	);
	return made.ids;
}
