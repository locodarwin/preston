import { expect, test, type Page } from '@playwright/test';
import { axe } from './axe';
import {
	addSubnotebook,
	apiCall,
	makeSubnotebook,
	newPerson,
	noSubnotebooks,
	SIGNED_OUT,
	synced
} from './helpers';

// The notebook's own page: making subnotebooks, putting them in order, putting
// them away and bringing them back. Each test is someone new, in a notebook of
// their own. They run on a phone too, except where a test says otherwise.

const main = (page: Page) => page.locator('#main');
const title = (page: Page, name: string) =>
	page.getByRole('heading', { level: 1, name, exact: true });
const toast = (page: Page, text: string) => page.getByRole('status').filter({ hasText: text });
const inList = (page: Page, name: string) =>
	main(page)
		.getByRole('list', { name: 'Subnotebooks' })
		.getByRole('link', { name: new RegExp(name) });

/** Opens the menu on a subnotebook's own page and chooses from it. */
async function choose(page: Page, name: string) {
	await page.getByRole('button', { name: 'More for this subnotebook' }).click();
	await page.getByRole('menuitem', { name, exact: true }).click();
}

test('the first subnotebook: a name and a color, and then its empty page', async ({ browser }) => {
	const { page, context, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Nora');
	await noSubnotebooks(page);
	await axe(page);
	await main(page).getByRole('button', { name: 'New subnotebook' }).click();

	const dialog = page.getByRole('dialog', { name: 'New subnotebook' });
	await expect(dialog.getByLabel('Name')).toBeFocused();
	const create = dialog.getByRole('button', { name: 'Create subnotebook' });
	await expect(create).toBeDisabled();
	await dialog.getByLabel('Name').fill('Garden');
	await dialog.getByRole('radio', { name: 'green' }).check({ force: true });
	await axe(page);
	await create.click();
	await expect(title(page, 'Garden')).toBeVisible();
	await expect(page).toHaveURL(/\/subnotebooks\//);
	await expect(page.getByText('No notes yet').first()).toBeVisible();
	await axe(page);

	await synced(page);
	const { body } = await apiCall(page, 'GET', `/notebooks/${notebook.id}/subnotebooks`);
	expect(body.items).toMatchObject([{ name: 'Garden', color: 'green', archived_at: null }]);
	await page.goto('/');
	await expect(inList(page, 'Garden')).toBeVisible();
	await context.close();
});

test('the list says how many notes each has, and the keys put it in order', async ({
	browser,
	isMobile
}) => {
	test.skip(isMobile, 'a phone has no keys to try');
	const { page, context, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Lena');
	await makeSubnotebook(page, notebook.id, { name: 'Bread' }, [
		{ title: 'Starter' },
		{ title: 'Rye' }
	]);
	await makeSubnotebook(page, notebook.id, { name: 'Fences', sort_key: 'a1' }, [{ title: 'Gate' }]);
	const rows = main(page).getByRole('list', { name: 'Subnotebooks' }).getByRole('listitem');
	await expect(rows).toHaveText([/Bread\s*2 notes/, /Fences\s*1 note$/]);
	await axe(page);
	await inList(page, 'Fences').focus();
	await page.keyboard.press('Alt+ArrowUp');
	await expect(rows).toHaveText([/Fences/, /Bread/]);
	await expect(inList(page, 'Fences')).toBeFocused();
	await synced(page);
	await page.reload();
	await expect(rows).toHaveText([/Fences/, /Bread/]);
	await context.close();
});

test("a subnotebook's details change", async ({ browser }) => {
	const { page, context, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Dora');
	await addSubnotebook(page, 'Working title');
	await choose(page, 'Edit details');
	const dialog = page.getByRole('dialog', { name: 'Subnotebook details' });
	await dialog.getByLabel('Name', { exact: true }).fill('Windfall');
	await dialog.getByLabel('Description').fill('What fell in the storm.');
	await dialog.getByLabel(/^Language/).fill('not a language!');
	await dialog.getByRole('button', { name: 'Save' }).click();
	// The code is wrong, so nothing is saved yet.
	await expect(dialog).toBeVisible();
	await dialog.getByLabel(/^Language/).fill('fr');
	await axe(page);
	await dialog.getByRole('button', { name: 'Save' }).click();
	await expect(title(page, 'Windfall')).toBeVisible();
	await synced(page);
	const { body } = await apiCall(page, 'GET', `/notebooks/${notebook.id}/subnotebooks`);
	expect(body.items[0]).toMatchObject({
		name: 'Windfall',
		description: 'What fell in the storm.',
		language: 'fr'
	});
	await context.close();
});

test('a subnotebook goes to the archive and back', async ({ browser }) => {
	const { page, context } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Arlo');
	await addSubnotebook(page, 'Windfall');
	await choose(page, 'Archive');
	await expect(toast(page, 'Archived "Windfall"')).toBeVisible();
	await expect(main(page).getByText('This subnotebook is archived.')).toBeVisible();
	await page.goto('/');
	await noSubnotebooks(page);

	await page.goto('/archive');
	await expect(page.getByRole('list', { name: 'Archived subnotebooks' })).toContainText('Windfall');
	await axe(page);
	await page.getByRole('button', { name: /^Take it out.*Windfall/ }).click();
	await expect(page.getByRole('heading', { name: 'Nothing is archived' })).toBeVisible();
	await page.goto('/');
	await expect(inList(page, 'Windfall')).toBeVisible();
	await context.close();
});

test('a subnotebook goes to the trash and back, from the message, its page and the trash', async ({
	browser
}) => {
	const { page, context, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Tove');
	const { id } = await makeSubnotebook(page, notebook.id, { name: 'Low Water' }, [
		{ title: 'The harbor' }
	]);
	await page.goto(`/subnotebooks/${id}`);
	const gone = page.getByRole('heading', { name: 'This subnotebook is in the trash' });

	await choose(page, 'Move to the trash');
	await toast(page, 'Moved "Low Water" to the trash').getByRole('button', { name: 'Undo' }).click();
	await expect(title(page, 'Low Water')).toBeVisible();

	await choose(page, 'Move to the trash');
	await expect(gone).toBeVisible();
	await main(page).getByRole('button', { name: 'Restore' }).click();
	await expect(title(page, 'Low Water')).toBeVisible();

	await choose(page, 'Move to the trash');
	await expect(gone).toBeVisible();
	await page.goto('/');
	await noSubnotebooks(page);
	await page.goto('/trash');
	// Only the subnotebook is listed, not each note in it.
	const items = page.getByRole('list', { name: 'Deleted items' }).getByRole('listitem');
	await expect(items).toHaveCount(1);
	await axe(page);
	await page.getByRole('button', { name: /^Restore.*Low Water/ }).click();
	await expect(page.getByRole('heading', { name: 'The trash is empty' })).toBeVisible();
	await page.goto('/');
	await inList(page, 'Low Water').click();
	await expect(page.getByRole('treeitem', { name: 'The harbor' })).toBeVisible();
	await context.close();
});

test('an address with nothing at it says so', async ({ browser }) => {
	const { page, context } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ida');
	const nothing = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
	await page.goto(`/subnotebooks/${nothing}`);
	await expect(page.getByRole('heading', { name: 'Subnotebook not found' })).toBeVisible();
	await page.goto(`/notes?note=${nothing}`);
	await expect(page.getByRole('heading', { name: 'Note not found' })).toBeVisible();
	await page.goto('/');
	await addSubnotebook(page, 'Here');
	await page.goto(`${new URL(page.url()).pathname}?note=${nothing}`);
	await expect(page.getByRole('heading', { name: 'Note not found' })).toBeVisible();
	await context.close();
});
