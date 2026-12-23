// The IDs of rows that are worked out from what the rows are, so that two
// devices making the same one offline make one: a file a page links to, a
// template's field on a page, a word in a list. The server works them out the
// same way (server/internal/syncer/workedids.go) and refuses a row given
// another; shared/id-vectors.json holds both to the same answers.

import { hashId } from '../hashid';
import { pairId, type Entity, type Values } from './entities';

/** The ID of a page's row for a template's field. A field of the page's own has one that is drawn. */
export function pageFieldId(pageId: string, fieldId: string): string {
	return pairId(pageId, fieldId);
}

/**
 * The ID of a word in a list: a person's (their user ID), a project's, or the
 * library's own (null). "Mara" and "mara" are two words. The library is part
 * of it, since a person has a list in each.
 */
export function wordId(libraryId: string, listId: string | null, word: string): string {
	return word ? hashId(`word\n${libraryId}\n${listId || libraryId}\n${word}`) : '';
}

/** The ID of a template that came with the library. */
export function builtInTemplateId(libraryId: string, key: string): string {
	return hashId(`page template\n${libraryId}\n${key}`);
}

type Text = (field: string) => string;

const WORKED_OUT: Partial<Record<Entity, (libraryId: string, v: Text) => string>> = {
	page_file: (_, v) => pairId(v('page_id'), v('file_id')),
	page_field: (_, v) => pageFieldId(v('page_id'), v('field_id')),
	dictionary_word: (libraryId, v) => wordId(libraryId, v('user_id') + v('project_id'), v('word'))
};

/** The entities with rows whose ID is worked out. */
export const WORKED_OUT_ENTITIES = Object.keys(WORKED_OUT) as Entity[];

/** The ID a new row's fields make, or empty for one whose ID is drawn. */
export function workedOutId(entity: Entity, libraryId: string, fields: Values): string {
	const text: Text = (field) => {
		const value = fields[field];
		return typeof value === 'string' ? value : '';
	};
	return WORKED_OUT[entity]?.(libraryId, text) ?? '';
}
