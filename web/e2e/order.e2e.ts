import { expect, test, type Page } from './test';
import { axe } from './axe';
import {
	apiCall,
	make,
	makeSubnotebook,
	newOwner,
	noteAt,
	noteText,
	noteTitle,
	sortKey
} from './helpers';

// How notes are kept in order: sorted, pinned, copied, put away, marked and found again.

const onPhone = (page: Page) => (page.viewportSize()?.width ?? 1280) <= 720;
const list = (page: Page) => page.getByRole('navigation', { name: /^Notes in / });
const rows = (page: Page) => list(page).getByRole('treeitem');
const row = (page: Page, name: string) => rows(page).filter({ hasText: name });

/** A subnotebook with notes in it, open at its list. */
async function withNotes(page: Page, ws: string, titles: string[], name = 'Garden') {
	const { id } = await makeSubnotebook(page, ws, { name });
	const ids: Record<string, string> = {};
	for (const [i, path] of titles.entries()) {
		const [title, parent] = path.split('/').reverse();
		ids[title!] = await make(page, ws, 'notes', {
			subnotebook_id: id,
			parent_id: parent ? ids[parent] : null,
			title,
			sort_key: sortKey(i)
		});
	}
	return { id, ids };
}
/** Chooses from the menu of a note's row: by its key on a wide screen, by a held finger on a phone. */
async function fromRow(page: Page, name: string, choice: string) {
	if (onPhone(page)) await row(page, name).click({ button: 'right' });
	else {
		await row(page, name).focus();
		await page.keyboard.press('Shift+F10');
	}
	await page.getByRole('menuitem', { name: new RegExp(`^${choice}`) }).click();
}

test('notes are sorted by name and back by hand, with a pinned one first', async ({ browser }) => {
	const { page, notebook } = await newOwner(browser);
	const { id } = await withNotes(page, notebook.id, ['Tools', 'Beds', 'Seeds']);
	await page.goto(`/subnotebooks/${id}?ws=${notebook.id}`);
	await expect(rows(page)).toHaveText(['Tools', 'Beds', 'Seeds']);

	const sort = async (by: string) => {
		await list(page).getByRole('button', { name: 'Sort the notes' }).click();
		await page.getByRole('menuitemcheckbox', { name: by }).click();
	};
	await sort('By name');
	await expect(rows(page)).toHaveText(['Beds', 'Seeds', 'Tools']);
	await fromRow(page, 'Seeds', 'Pin to the top');
	await expect(rows(page)).toHaveText(['Seeds', 'Beds', 'Tools']);
	await page.reload();
	await expect(rows(page)).toHaveText(['Seeds', 'Beds', 'Tools']);
	await sort('By hand');
	await expect(rows(page)).toHaveText(['Seeds', 'Tools', 'Beds']);

	if (!onPhone(page)) {
		// A key moves a note among its own kind only.
		await row(page, 'Tools').focus();
		await page.keyboard.press('Alt+ArrowUp');
		await expect(rows(page)).toHaveText(['Seeds', 'Tools', 'Beds']);
		await page.keyboard.press('Alt+ArrowDown');
		await expect(rows(page)).toHaveText(['Seeds', 'Beds', 'Tools']);
	}
	await fromRow(page, 'Seeds', 'Unpin');
	await expect(rows(page)).toHaveText(
		onPhone(page) ? ['Tools', 'Beds', 'Seeds'] : ['Beds', 'Tools', 'Seeds']
	);
});

test('a note is duplicated with what is under it', async ({ browser }) => {
	const { page, notebook } = await newOwner(browser);
	const { id, ids } = await withNotes(page, notebook.id, ['Trip', 'Trip/Packing', 'Later']);
	await apiCall(page, 'PATCH', `/notebooks/${notebook.id}/notes/${ids.Trip}`, {
		body: `Take the [list](/notes?note=${ids.Packing}).`,
		tags: ['travel']
	});
	await page.goto(`/subnotebooks/${id}?ws=${notebook.id}`);
	await fromRow(page, 'Trip', 'Duplicate');
	await expect(noteTitle(page)).toHaveValue('Trip copy');
	await expect(noteText(page)).toContainText('Take the list.');
	const { body } = await apiCall(page, 'GET', `/notebooks/${notebook.id}/notes`);
	const notes = body.items as { id: string; title: string; parent_id: string; body: string }[];
	const copy = notes.find((n) => n.title === 'Trip copy')!;
	const under = notes.find((n) => n.parent_id === copy.id)!;
	expect(under.title).toBe('Packing');
	expect(copy.body).toContain(under.id);
	if (onPhone(page)) await page.getByRole('button', { name: 'Show the list of notes' }).click();
	await expect(rows(page)).toHaveText([/Trip/, /Trip copy/, 'Later']);
});

test('a note is archived with what is under it, found, and taken out', async ({ browser }) => {
	const { page, notebook } = await newOwner(browser);
	const { id } = await withNotes(page, notebook.id, ['Boiler', 'Boiler/Manual', 'Roof']);
	await page.goto(`/subnotebooks/${id}?ws=${notebook.id}`);
	await fromRow(page, 'Boiler', 'Archive');
	await expect(rows(page)).toHaveText(['Roof']);
	await expect(page.getByText('Archived "Boiler"')).toBeVisible();

	await page.goto(`/archive?ws=${notebook.id}`);
	const put = page.getByRole('list', { name: 'Archived notes' });
	await expect(put.getByRole('listitem')).toHaveCount(1);
	await put.getByRole('link', { name: 'Boiler' }).click();
	await expect(noteTitle(page)).toHaveValue('Boiler');
	await expect(page.getByText('This note is archived.')).toBeVisible();
	await page.getByRole('button', { name: 'Take it out' }).click();
	await expect(page.getByText('This note is archived.')).toHaveCount(0);
	if (onPhone(page)) await page.getByRole('button', { name: 'Show the list of notes' }).click();
	await expect(rows(page)).toHaveText([/Boiler/, 'Roof']);
});

test('a subnotebook has an icon, and a note an emoji', async ({ browser }) => {
	const { page, notebook } = await newOwner(browser);
	const { id } = await withNotes(page, notebook.id, ['Boiler', 'Roof']);
	await page.goto(`/subnotebooks/${id}?ws=${notebook.id}`);
	await fromRow(page, 'Roof', 'Icon…');
	const dialog = page.getByRole('dialog', { name: 'Icon of "Roof"' });
	await dialog.getByLabel('Another emoji').fill('up here 🛖');
	await expect(dialog.getByRole('radio', { name: '🛖' })).toBeChecked();
	await axe(page);
	await dialog.getByRole('button', { name: 'Save' }).click();
	await expect(row(page, 'Roof')).toContainText('🛖');

	await page.getByRole('button', { name: 'More for this subnotebook' }).click();
	await page.getByRole('menuitem', { name: 'Edit details' }).click();
	const details = page.getByRole('dialog', { name: 'Subnotebook details' });
	await details.getByRole('radio', { name: 'house' }).check({ force: true });
	await details.getByRole('button', { name: 'Save' }).click();
	await expect(details).toBeHidden();
	await expect
		.poll(
			async () =>
				(await apiCall(page, 'GET', `/notebooks/${notebook.id}/subnotebooks/${id}`)).body.icon
		)
		.toBe('house');
	await page.goto(`/?ws=${notebook.id}`);
	await expect(page.getByRole('main').locator('.lucide-house')).toBeVisible();
});

test('the palette starts with the notes opened last, and keys go back and forward', async ({
	browser
}) => {
	const { page, notebook } = await newOwner(browser);
	const { ids } = await withNotes(page, notebook.id, ['Boiler', 'Roof']);
	for (const name of ['Boiler', 'Roof']) {
		await page.goto(noteAt(notebook.id, ids[name]!));
		await expect(noteTitle(page)).toHaveValue(name);
	}
	await page.keyboard.press('ControlOrMeta+k');
	const palette = page.getByRole('dialog', { name: 'Command palette' });
	await expect(palette.getByRole('option').first()).toContainText('Boiler');
	await page.keyboard.press('Enter');
	await expect(noteTitle(page)).toHaveValue('Boiler');
	await noteTitle(page).focus();
	await page.keyboard.press('ControlOrMeta+[');
	await expect(noteTitle(page)).toHaveValue('Roof');
	await page.keyboard.press('ControlOrMeta+]');
	await expect(noteTitle(page)).toHaveValue('Boiler');
});

test('favorites are kept at hand, and lead to the note', async ({ browser }) => {
	const { page, notebook } = await newOwner(browser);
	const { id } = await withNotes(page, notebook.id, ['Boiler', 'Roof']);
	await page.goto(`/subnotebooks/${id}?ws=${notebook.id}`);
	await fromRow(page, 'Roof', 'Add to favorites');
	await expect(page.getByText('Added to favorites')).toBeVisible();
	await page.goto(`/?ws=${notebook.id}`);
	const favorites = onPhone(page)
		? page.getByRole('navigation', { name: 'Favorites' })
		: page.getByRole('region', { name: 'Favorites' });
	await favorites.getByRole('link', { name: 'Roof' }).click();
	await expect(noteTitle(page)).toHaveValue('Roof');
});

test('notes are merged into one, and split again at its headings', async ({ browser }) => {
	const { page, notebook } = await newOwner(browser);
	const { id, ids } = await withNotes(page, notebook.id, ['House', 'Boiler', 'Roof']);
	for (const [name, body] of [
		['House', 'Built in 1932.'],
		['Boiler', 'Serviced in May.'],
		['Roof', 'New tiles.']
	])
		await apiCall(page, 'PATCH', `/notebooks/${notebook.id}/notes/${ids[name!]}`, { body });
	await page.goto(`/subnotebooks/${id}?ws=${notebook.id}`);
	for (const name of ['House', 'Boiler', 'Roof']) await fromRow(page, name, 'Select');
	await fromRow(page, 'Boiler', 'Merge');
	const dialog = page.getByRole('dialog', { name: 'Merge 3 notes' });
	await expect(dialog.getByLabel('Into')).toHaveValue(ids.House!);
	await dialog.getByRole('button', { name: 'Merge' }).click();
	await expect(page.getByText('Merged 2 notes into "House"')).toBeVisible();
	await expect(noteText(page)).toContainText('Built in 1932.');
	await expect(noteText(page)).toContainText('Serviced in May.');
	await expect(noteText(page).getByRole('heading')).toHaveText(['Boiler', 'Roof']);

	await page.goto(`/subnotebooks/${id}?ws=${notebook.id}`);
	await expect(rows(page)).toHaveCount(1);
	await fromRow(page, 'House', 'Split at its headings');
	await page.getByRole('button', { name: 'Split', exact: true }).click();
	await expect(page.getByText('Made 2 notes under "House"')).toBeVisible();
	await expect(noteText(page)).toHaveText('Built in 1932.');
	await expect
		.poll(async () => {
			const { body } = await apiCall(
				page,
				'GET',
				`/notebooks/${notebook.id}/notes?parent_id=${ids.House}`
			);
			return body.items.map((n: { title: string; body: string }) => [n.title, n.body]).sort();
		})
		.toEqual([
			['Boiler', 'Serviced in May.'],
			['Roof', 'New tiles.']
		]);
});

test('a table shows the fields of a template, to sort and filter', async ({ browser }) => {
	const { page, notebook } = await newOwner(browser);
	const { id, ids } = await withNotes(page, notebook.id, ['Apple', 'Walnut', 'Plum', 'Shears']);
	const template = await make(page, notebook.id, 'note-templates', {
		name: 'Tree',
		color: 'green',
		sort_key: sortKey(9),
		fields: [
			{ id: 'height', name: 'Height', kind: 'number' },
			{ id: 'kind', name: 'Kind', kind: 'choice', choices: ['Fruit', 'Nut'] }
		]
	});
	for (const [name, height, kind] of [
		['Apple', '9', 'Fruit'],
		['Walnut', '20', 'Nut'],
		['Plum', '4', 'Fruit']
	]) {
		const note_id = ids[name!]!;
		await apiCall(page, 'PATCH', `/notebooks/${notebook.id}/notes/${note_id}`, {
			template_id: template
		});
		for (const [field_id, field, type, value] of [
			['height', 'Height', 'number', height],
			['kind', 'Kind', 'choice', kind]
		])
			await make(page, notebook.id, 'note-fields', {
				note_id,
				field_id,
				name: field,
				kind: type,
				value,
				sort_key: 'a0'
			});
	}
	await page.goto(`/subnotebooks/${id}?ws=${notebook.id}`);
	await page.getByRole('link', { name: 'Table' }).click();
	const names = page.getByRole('region', { name: 'Notes as a table' }).getByRole('rowheader');
	await expect(names).toHaveText(['Apple', 'Plum', 'Walnut']);
	await page.getByRole('button', { name: 'Height' }).click();
	await expect(names).toHaveText(['Plum', 'Apple', 'Walnut']);
	await page.getByRole('button', { name: 'Height' }).click();
	await expect(names).toHaveText(['Walnut', 'Apple', 'Plum']);
	await page.getByLabel('Filter by Kind').selectOption('Fruit');
	await expect(names).toHaveText(['Apple', 'Plum']);
	await axe(page);
	await names.first().getByRole('link').click();
	await expect(noteTitle(page)).toHaveValue('Apple');
});
