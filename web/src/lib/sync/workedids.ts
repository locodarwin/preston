// The IDs of rows that are worked out from what the rows are, so that two
// devices making the same one offline make one: a file a note links to, a
// template's field on a note, a word in a list, a day's note. The server works them out the
// same way (server/internal/syncer/workedids.go) and refuses a row given
// another; shared/id-vectors.json holds both to the same answers.

import { dayNoteId } from '../daily/ids';
import { hashId } from '../hashid';
import { pairId, type Entity, type Values } from './entities';

/** The ID of a note's row for a template's field. A field of the note's own has one that is drawn. */
export function noteFieldId(noteId: string, fieldId: string): string {
	return pairId(noteId, fieldId);
}

/**
 * The ID of a word in a list: a person's (their user ID), a subnotebook's, or the
 * notebook's own (null). "Mara" and "mara" are two words. The notebook is part
 * of it, since a person has a list in each.
 */
export function wordId(notebookId: string, listId: string | null, word: string): string {
	return word ? hashId(`word\n${notebookId}\n${listId || notebookId}\n${word}`) : '';
}

/** The ID of a template that came with the notebook. */
export function builtInTemplateId(notebookId: string, key: string): string {
	return hashId(`note template\n${notebookId}\n${key}`);
}

/** The ID of one of someone's favorites: a note or a subnotebook. */
export function favoriteId(notebookId: string, userId: string, of: string): string {
	return userId && of ? hashId(`favorite\n${notebookId}\n${userId}\n${of}`) : '';
}

type Text = (field: string) => string;

const WORKED_OUT: Partial<Record<Entity, (notebookId: string, v: Text) => string>> = {
	note: (notebookId, v) => (v('day') ? dayNoteId(notebookId, v('created_by'), v('day')) : ''),
	note_file: (_, v) => pairId(v('note_id'), v('file_id')),
	note_field: (_, v) => noteFieldId(v('note_id'), v('field_id')),
	dictionary_word: (notebookId, v) =>
		wordId(notebookId, v('user_id') + v('subnotebook_id'), v('word')),
	favorite: (notebookId, v) =>
		favoriteId(notebookId, v('user_id'), v('note_id') + v('subnotebook_id'))
};

/** The entities with rows whose ID is worked out. */
export const WORKED_OUT_ENTITIES = Object.keys(WORKED_OUT) as Entity[];

/** The ID a new row's fields make, or empty for one whose ID is drawn. */
export function workedOutId(entity: Entity, notebookId: string, fields: Values): string {
	const text: Text = (field) => {
		const value = fields[field];
		return typeof value === 'string' ? value : '';
	};
	return WORKED_OUT[entity]?.(notebookId, text) ?? '';
}
