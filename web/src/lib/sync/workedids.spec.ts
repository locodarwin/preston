import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Entity, Values } from './entities';
import {
	builtInTemplateId,
	noteFieldId,
	wordId,
	workedOutId,
	WORKED_OUT_ENTITIES
} from './workedids';

const read = (path: string) =>
	readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8');

const vectors: {
	rows: { entity: Entity; notebook_id: string; fields: Values; id: string }[];
	templates: { notebook_id: string; key: string; id: string }[];
} = JSON.parse(read('shared/id-vectors.json'));

describe('worked out IDs', () => {
	it.each(vectors.rows)(
		"are the server's: $entity $fields",
		({ entity, notebook_id, fields, id }) => {
			expect(workedOutId(entity, notebook_id, fields)).toBe(id);
		}
	);

	it('cover every entity the server works IDs out for', () => {
		const go = read('server/internal/syncer/workedids.go');
		const block = go.slice(go.indexOf('var workedIDs = '));
		const server = [...block.slice(0, block.indexOf('\n}')).matchAll(/\n\t"(\w+)": \{/g)];
		expect([...WORKED_OUT_ENTITIES].sort()).toEqual(server.map((m) => m[1]).sort());
		expect(new Set(vectors.rows.map((r) => r.entity))).toEqual(new Set(WORKED_OUT_ENTITIES));
	});

	it('are the same by the name of what they are for', () => {
		const of = (entity: Entity, has: string) =>
			vectors.rows.find((r) => r.entity === entity && has in r.fields)!;
		const field = of('note_field', 'field_id');
		expect(noteFieldId(field.fields.note_id as string, field.fields.field_id as string)).toBe(
			field.id
		);
		const word = of('dictionary_word', 'user_id');
		expect(
			wordId(word.notebook_id, word.fields.user_id as string, word.fields.word as string)
		).toBe(word.id);
		const notebook = vectors.rows.find(
			(r) => r.entity === 'dictionary_word' && !r.fields.user_id && !r.fields.subnotebook_id
		)!;
		expect(wordId(notebook.notebook_id, null, notebook.fields.word as string)).toBe(notebook.id);
	});

	it.each(vectors.templates)('name the built-in template $key', ({ notebook_id, key, id }) => {
		expect(builtInTemplateId(notebook_id, key)).toBe(id);
	});

	it('are empty for a row whose ID is drawn', () => {
		expect(workedOutId('note_field', 'l', { note_id: 'p', field_id: null })).toBe('');
		expect(workedOutId('dictionary_word', 'l', { user_id: 'u', word: '' })).toBe('');
		expect(workedOutId('note', 'l', { created_by: 'u' })).toBe('');
	});
});
