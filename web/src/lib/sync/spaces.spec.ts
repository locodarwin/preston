import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Entity, Values } from './entities';
import {
	builtInTemplateId,
	pageFieldId,
	spaceId,
	spaceLinkId,
	wordId,
	workedOutId,
	WORKED_OUT_ENTITIES
} from './spaces';

const read = (path: string) =>
	readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8');

const vectors: {
	rows: { entity: Entity; library_id: string; fields: Values; id: string }[];
	templates: { library_id: string; key: string; id: string }[];
} = JSON.parse(read('shared/id-vectors.json'));

describe('worked out IDs', () => {
	it.each(vectors.rows)(
		"are the server's: $entity $fields",
		({ entity, library_id, fields, id }) => {
			expect(workedOutId(entity, library_id, fields)).toBe(id);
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
		const space = of('space', 'series_id');
		expect(spaceId(space.fields.series_id as string, 'bible')).toBe(space.id);
		const link = of('space_link', 'project_id');
		expect(spaceLinkId(link.fields.space_id as string, link.fields.project_id as string)).toBe(
			link.id
		);
		const field = of('page_field', 'field_id');
		expect(pageFieldId(field.fields.page_id as string, field.fields.field_id as string)).toBe(
			field.id
		);
		const word = of('dictionary_word', 'user_id');
		expect(wordId(word.library_id, word.fields.user_id as string, word.fields.word as string)).toBe(
			word.id
		);
	});

	it.each(vectors.templates)('name the built-in template $key', ({ library_id, key, id }) => {
		expect(builtInTemplateId(library_id, key)).toBe(id);
	});

	it('are empty for a row whose ID is drawn', () => {
		expect(workedOutId('page_field', 'l', { page_id: 'p', field_id: null })).toBe('');
		expect(workedOutId('dictionary_word', 'l', { user_id: 'u', word: '' })).toBe('');
		expect(workedOutId('jot', 'l', { created_by: 'u' })).toBe('');
	});
});
