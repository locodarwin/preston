import 'fake-indexeddb/auto';
import { expect, it } from 'vitest';
import type { Values } from '../sync/entities';
import { keep, WRITTEN, type Refused } from './keep';
import { readFresh } from './read';
import { recoveredFor, textOf } from './store';

/** Edits that were refused together, each with what the list held before it. */
const refused = (entity: 'note' | 'note_template', edits: [Values, Values?][]): Refused[] =>
	edits.map(([fields, was], i) => ({
		op: {
			opId: crypto.randomUUID(),
			entity,
			id: 'n1',
			hlc: `${1798080000000 + i}-0000-dev`,
			fields,
			was
		},
		why: 'It is gone.'
	}));
const kept = async (user: string) => {
	await readFresh(user);
	return (await recoveredFor(user)).map(textOf);
};

it('names that two windows each added are both kept', async () => {
	const some = refused('note', [
		[{ aliases: ['Quay', 'Granny'] }, { aliases: ['Quay'] }],
		[{ aliases: ['Quay', 'Oma'] }, { aliases: ['Quay'] }]
	]);
	await keep('names', 'ws', some);
	expect(await kept('names')).toEqual(['Quay, Granny, Oma']);
});

it('tags that could not be put on are kept, by their name', async () => {
	await keep(
		'tagged',
		'ws',
		refused('note', [
			[{ tags: ['plan', 'house'] }, { tags: ['plan'] }],
			[{ tags: ['house', 'roof'] }, { tags: ['plan', 'house'] }]
		])
	);
	expect(await kept('tagged')).toEqual(['house, roof']);
	expect(WRITTEN.note!.fields.tags).toBe('Tags');
	expect(WRITTEN.note_template!.fields.tags).toBe('Tags');
});

it('a tag that could not be renamed is not kept, for its old name still stands', async () => {
	await keep(
		'renamed-tag',
		'ws',
		refused('note', [[{ tags: ['plan', 'home/roof'] }, { tags: ['plan', 'house/roof'] }]])
	);
	expect(await kept('renamed-tag')).toEqual([]);
	// One put on in the same go is, by the name it was given last.
	await keep(
		'put-on',
		'ws',
		refused('note', [
			[{ tags: ['plan', 'house'] }, { tags: ['plan'] }],
			[{ tags: ['plan', 'home'] }, { tags: ['plan', 'house'] }]
		])
	);
	expect(await kept('put-on')).toEqual(['plan, home']);
});

it('fields that two windows each added to a template are both kept', async () => {
	const field = (name: string) => ({ id: name, name, kind: 'number' });
	const some = refused('note_template', [
		[{ fields: [field('Budget')] }, { fields: [] }],
		[{ fields: [field('Owner')] }, { fields: [] }]
	]);
	await keep('fields', 'ws', some);
	expect(await kept('fields')).toEqual(['Budget, Owner']);
});

it('a name typed on, and one taken out again, are not kept as they were on the way', async () => {
	const some = refused('note', [
		[{ aliases: ['Quay', 'Gran'] }, { aliases: ['Quay'] }],
		[{ aliases: ['Quay', 'Granny'] }, { aliases: ['Quay', 'Gran'] }],
		[{ aliases: ['Granny'] }, { aliases: ['Quay', 'Granny'] }]
	]);
	await keep('one', 'ws', some);
	expect(await kept('one')).toEqual(['Granny']);
});

it('a field that was given another name is kept by its last', async () => {
	const some = refused('note_template', [
		[{ fields: [{ id: 'f', name: 'Budget' }] }, { fields: [] }],
		[{ fields: [{ id: 'f', name: 'Cost' }] }, { fields: [{ id: 'f', name: 'Budget' }] }]
	]);
	await keep('renamed', 'ws', some);
	expect(await kept('renamed')).toEqual(['Cost']);
});

it('a field that one window gave another name keeps it, whatever the other did', async () => {
	const field = (id: string, name: string) => ({ id, name });
	const was = { fields: [field('f', 'Budget')] };
	const some = refused('note_template', [
		[{ fields: [field('f', 'Cost')] }, was],
		[{ fields: [field('f', 'Budget'), field('g', 'Owner')] }, was]
	]);
	await keep('both', 'ws', some);
	expect(await kept('both')).toEqual(['Cost, Owner']);
});
