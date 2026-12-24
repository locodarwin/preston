import { expect, test } from './test';
import { axe } from './axe';
import { apiCall, newPerson, SIGNED_OUT } from './helpers';

test('a rule moves a note that gets its tag, and what it did is undone', async ({ browser }) => {
	const {
		page: own,
		context,
		notebook
	} = await newPerson(() => browser.newContext(SIGNED_OUT), 'Rue');
	const at = `/notebooks/${notebook.id}`;
	const make = async (collection: string, body: object) =>
		(await apiCall(own, 'POST', `${at}/${collection}`, body)).body as { id: string };
	const place = async (id: string) =>
		(await apiCall(own, 'GET', `${at}/notes/${id}`)).body.subnotebook_id as string | null;
	const recipes = await make('subnotebooks', { name: 'Recipes' });
	const old = await make('notes', { title: 'Old soup', tags: ['recipe/soup'] });

	await own.goto('/settings/rules');
	await own.getByLabel('The tag').fill('#recipe');
	await own.getByRole('combobox', { name: 'To', exact: true }).selectOption({ label: 'Recipes' });
	await own.getByRole('button', { name: 'See which notes' }).click();
	await expect(own.getByRole('link', { name: 'Old soup' })).toBeVisible();
	await axe(own);
	await own.getByRole('button', { name: 'Make the rule' }).click();
	const rule = own.getByRole('list', { name: 'Rules' });
	await expect(rule).toContainText('When a note gets the tag recipe, move it to Recipes');
	expect(await place(old.id)).toBeNull();

	const note = await make('notes', { title: 'Bread' });
	await apiCall(own, 'PATCH', `${at}/notes/${note.id}`, { tags: ['recipe'] });
	expect(await place(note.id)).toBe(recipes.id);

	await own.reload();
	const done = own.getByRole('list', { name: 'What was done' });
	await expect(done).toContainText('Tagged recipe: move to Recipes');
	await done.getByRole('button', { name: /^Undo what/ }).click();
	await expect(done).toContainText('Undone');
	expect(await place(note.id)).toBeNull();

	await own.getByRole('button', { name: /^Switch off: / }).click();
	await expect(rule).toContainText('Off');
	await context.close();
});
