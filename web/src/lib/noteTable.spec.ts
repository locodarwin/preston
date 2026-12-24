import { afterEach, beforeEach, expect, it } from 'vitest';
import { columnsOf, rowsOf, shownRows, templatesOf } from './noteTable';
import { createSubnotebook } from './sync/data';
import { engine } from './sync/engine.svelte';
import { createNote, createTemplate, setFieldValue, updateTemplate } from './sync/notes';

let ws = '';
beforeEach(() => {
	ws = `table-${Math.random()}`;
	engine.user = 'ada';
	engine.sample(ws, []);
});
afterEach(() => {
	engine.dropSample(ws);
	engine.user = null;
});

it('fields of the template are columns to sort and filter by', async () => {
	const replica = engine.replica(ws)!;
	const trees = await createSubnotebook(ws, { name: 'Trees' });
	const id = await createTemplate(ws, 'Tree');
	await updateTemplate(ws, id, {
		fields: [
			{ id: 'height', name: 'Height', kind: 'number' },
			{ id: 'kind', name: 'Kind', kind: 'choice', choices: ['Fruit', 'Nut'] },
			{ id: 'beside', name: 'Beside', kind: 'link' }
		]
	});
	const template = replica.template(id)!;
	const ids: Record<string, string> = {};
	for (const [title, height, kind] of [
		['Apple', '9', 'Fruit'],
		['Walnut', '20', 'Nut'],
		['Plum', '', 'Fruit']
	]) {
		ids[title] = await createNote(ws, { subnotebookId: trees, title, template });
		for (const f of replica.noteFields(ids[title]))
			await setFieldValue(ws, f.id, { height, kind, beside: ids.Apple }[f.fieldId!]!);
	}
	await createNote(ws, { subnotebookId: trees, title: 'Shears' });

	const notes = replica.notes(trees);
	const used = templatesOf(notes, replica.templates());
	expect(used.map((t) => t.name)).toEqual(['Tree']);
	const columns = columnsOf(used[0], used);
	expect(columns.map((c) => c.name)).toEqual([
		'Name',
		'Height',
		'Kind',
		'Beside',
		'Tags',
		'Changed',
		'Created'
	]);
	const rows = rowsOf(
		replica,
		notes.filter((n) => n.templateId === id),
		columns
	);
	const names = (by: string, down = false, filters = {}) =>
		shownRows(rows, columns, { by, down }, filters).map((r) => r.text.name);
	expect(names('name')).toEqual(['Apple', 'Plum', 'Walnut']);
	// By number, not by its digits, and what says nothing is last either way.
	expect(names('height')).toEqual(['Apple', 'Walnut', 'Plum']);
	expect(names('height', true)).toEqual(['Walnut', 'Apple', 'Plum']);
	expect(names('name', true, { kind: 'Fruit' })).toEqual(['Plum', 'Apple']);
	expect(names('name', false, { beside: 'app', name: 'w' })).toEqual(['Walnut']);

	const all = columnsOf(undefined, used);
	expect(all.map((c) => c.name)).toEqual(['Name', 'Template', 'Tags', 'Changed', 'Created']);
	expect(
		shownRows(rowsOf(replica, notes, all), all, { by: 'template', down: false }, {}).at(-1)!.text
			.name
	).toBe('Shears');
});
