// What notes and the places they are in are called, and their addresses. A link
// in text is /notes?note=<id>, wherever the note is: it moves from Unfiled to a
// subnotebook, or from one subnotebook to another, and the link goes on working. That
// address (routes/(app)/notes) finds the note and goes where it is.
import { resolve } from '$app/paths';
import { shownName } from './noteName';
import type { Note } from './sync/entities';
import type { Replica } from './sync/replica.svelte';

/** What the place of a note in no subnotebook is called. */
export const UNFILED = 'Unfiled';

/** A note's address for a link: it finds the note wherever that is. */
export const noteHref = (note: { id: string }): string =>
	`${resolve('/(app)/notes')}?note=${note.id}`;

/** The notes of a subnotebook, or of Unfiled when it is null, at one of them if one is given. */
export function placeHref(subnotebookId: string | null, noteId?: string | null): string {
	const base =
		subnotebookId === null
			? resolve('/(app)/unfiled')
			: resolve('/(app)/subnotebooks/[id]', { id: subnotebookId });
	return noteId ? `${base}?note=${noteId}` : base;
}

/** A subnotebook's own page. */
export const subnotebookHref = (id: string): string => resolve('/(app)/subnotebooks/[id]', { id });

/** A day's note, or another one among the daily notes. */
export function dayHref(day: string | null, noteId?: string | null): string {
	const base = resolve('/(app)/today');
	return day ? `${base}?day=${day}` : noteId ? `${base}?note=${noteId}` : base;
}

/** Where a note is shown now, or null for a note this device does not have. */
export function noteAddress(replica: Replica, noteId: string): string | null {
	const note = replica.note(noteId);
	return note ? placeHref(note.subnotebookId, noteId) : null;
}

/** The address of a tag's page, or without one of the page for all of them. */
export const tagHref = (tag = ''): string => resolve('/(app)/tags/[...tag]', { tag });

/** The address of a saved search. */
export const searchHref = (id: string): string => resolve('/(app)/searches/[id]', { id });

/** What a note is called: its title, a daily note's day, or the first line of its text. */
export const noteTitle = (
	note: Pick<Note, 'title' | 'body'> & Partial<Pick<Note, 'day'>>
): string => shownName(note);

/** What a note's place is called: a subnotebook's name, one in the trash too, or Unfiled. */
export function placeName(replica: Replica, subnotebookId: string | null): string {
	if (subnotebookId === null) return UNFILED;
	return replica.anySubnotebook(subnotebookId)?.name || 'A subnotebook';
}

/** Where a note is, beside its name in a list. */
export const whereIs = (replica: Replica, note: Pick<Note, 'subnotebookId'>): string =>
	placeName(replica, note.subnotebookId);
