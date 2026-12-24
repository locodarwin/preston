// Saved searches: one's own, on each of one's devices, and each a list of notes that
// keeps itself current.
import { expect, test, type Page } from './test';
import { axe } from './axe';
import {
	anotherDevice,
	apiCall,
	commandPalette,
	controlled,
	make,
	makeSubnotebook,
	newMember,
	newOwner,
	newPerson,
	noteText,
	SIGNED_OUT,
	synced
} from './helpers';

const box = (page: Page) => page.getByRole('dialog', { name: 'Search', exact: true });
/** The list of them: in the left pane, or on a phone's notebook page. */
const list = (page: Page, phone: boolean) =>
	phone
		? page.getByRole('navigation', { name: 'Saved searches' })
		: page.getByRole('region', { name: 'Saved searches' });
const found = (page: Page) => page.getByRole('list', { name: 'Notes it finds' }).locator('.title');
const heading = (page: Page) => page.locator('#main').getByRole('heading', { level: 1 });

async function ask(page: Page, words: string) {
	const tab = page.locator('nav.tabs').getByRole('button', { name: 'Search' });
	const row = page
		.getByRole('navigation', { name: 'Main' })
		.getByRole('button', { name: 'Search' });
	await expect(heading(page)).toBeAttached();
	await expect(async () => {
		if (!(await box(page).isVisible()))
			await ((await tab.isVisible()) ? tab : row).click({ timeout: 1000 });
		await expect(box(page)).toBeVisible({ timeout: 1000 });
	}).toPass();
	await box(page).getByRole('combobox').fill(words);
}
async function save(page: Page, name: string) {
	await box(page).getByRole('button', { name: 'Save this search' }).click();
	const dialog = page.getByRole('dialog', { name: 'Save this search' });
	await dialog.getByLabel('Name').fill(name);
	await dialog.getByRole('button', { name: 'Save' }).click();
	await expect(dialog).toBeHidden();
	await expect(heading(page)).toHaveText(name);
}
const saved = (page: Page, ws: string) =>
	apiCall(page, 'GET', `/notebooks/${ws}/saved-searches`).then((r) => r.body.items);

test('a search is saved, stands in the left pane and follows the notes', async ({
	browser,
	isMobile
}) => {
	const { page, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Tess');
	const ws = notebook.id;
	const garden = (await makeSubnotebook(page, ws, { name: 'Garden' })).id;
	const shed = (await makeSubnotebook(page, ws, { name: 'Shed' })).id;
	const note = (place: string, title: string, body: string) =>
		make(page, ws, 'notes', { subnotebook_id: place, sort_key: 'a0', title, body });
	await note(garden, 'Order', 'Glass for the cold frame.');
	await note(shed, 'Frames', 'Rusty frames.');
	await page.goto('/');
	await synced(page);
	await expect(page.getByText('Saved searches')).toHaveCount(0);

	await ask(page, 'frame -rusty');
	await box(page)
		.getByRole('group', { name: 'Filters' })
		.getByRole('button', { name: /subnotebook/ })
		.click();
	await page
		.getByRole('dialog', { name: 'Subnotebook' })
		.getByRole('option', { name: 'Garden' })
		.click();
	await save(page, 'Frames to buy');
	await expect(found(page)).toHaveText(['Order']);
	await expect(page.getByText('frame -rusty · Garden')).toBeVisible();
	await axe(page);

	// A note that fits comes by itself, and one that doesn't any more goes.
	const more = await note(garden, 'Second frame', 'Later.');
	await expect(found(page)).toHaveText(['Second frame', 'Order']);
	// Its subnotebook called something else changes nothing.
	await apiCall(page, 'PATCH', `/notebooks/${ws}/subnotebooks/${garden}`, { name: 'Yard' });
	await expect(page.getByText('frame -rusty · Yard')).toBeVisible();
	await apiCall(page, 'PATCH', `/notebooks/${ws}/notes/${more}`, { body: 'A rusty one.' });
	await expect(found(page)).toHaveText(['Order']);

	// Opened, it is at what was found.
	await found(page).first().click();
	await expect(noteText(page)).toContainText('Glass');
	await page.goto('/');
	const row = list(page, isMobile).getByRole('link', { name: 'Frames to buy' });
	await row.click();
	await expect(found(page)).toHaveText(['Order']);
	// On another device too, and as the server has it.
	const { page: other } = await anotherDevice(page.context());
	await other.goto('/');
	await list(other, isMobile).getByRole('link', { name: 'Frames to buy' }).click();
	await expect(found(other)).toHaveText(['Order']);
	const [there] = await saved(page, ws);
	expect(there).toMatchObject({
		name: 'Frames to buy',
		query: 'frame -rusty',
		filters: [{ kind: 'in', id: garden }]
	});

	// The subnotebook gone, it finds nothing, and says that it is gone.
	await apiCall(page, 'DELETE', `/notebooks/${ws}/subnotebooks/${garden}`);
	await expect(page.getByText('frame -rusty · A subnotebook that is gone')).toBeVisible();
	await expect(found(page)).toHaveCount(0);
});

test('a long name is cut where it stands, and the page is no wider for it', async ({
	browser,
	isMobile
}) => {
	const { page, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Tess');
	const name = 'All that is left to do in the garden and in the shed before the first frost';
	const values = { name, query: 'frost', sort_key: 'a0' };
	await make(page, notebook.id, 'saved-searches', values);
	await page.goto('/');
	const row = list(page, isMobile).getByRole('link', { name });
	await expect(row).toBeVisible();
	const words = (await row.locator('.name').boundingBox())!;
	const around = (await list(page, isMobile).boundingBox())!;
	expect(words.x + words.width).toBeLessThanOrEqual(around.x + around.width);
	expect(around.x + around.width).toBeLessThanOrEqual(page.viewportSize()!.width);
});

test('one is renamed, moved, changed and removed, and each can be undone or is kept', async ({
	browser,
	isMobile
}) => {
	const { page, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Tess');
	const ws = notebook.id;
	await makeSubnotebook(page, ws, { name: 'Garden' }, [{ title: 'Order', body: 'Glass.' }]);
	for (const [i, name] of ['One', 'Two', 'Three'].entries())
		await make(page, ws, 'saved-searches', { name, query: name, sort_key: `a${i}` });
	await page.goto('/');
	const rows = list(page, isMobile).getByRole('link');
	await expect(rows).toHaveText(['One', 'Two', 'Three']);
	if (!isMobile) {
		await rows.nth(1).focus();
		await page.keyboard.press('Alt+ArrowUp');
		await expect(rows).toHaveText(['Two', 'One', 'Three']);
		await expect(rows.first()).toBeFocused();
		await rows.first().click({ button: 'right' });
		await page.getByRole('menuitem', { name: 'Move down' }).click();
		await expect(rows).toHaveText(['One', 'Two', 'Three']);
	}
	await rows.first().click();
	await page.getByRole('button', { name: 'Rename…' }).click();
	const naming = page.getByRole('dialog', { name: 'Rename the saved search' });
	await axe(page);
	await naming.getByLabel('Name').fill('two');
	await expect(naming.getByText('There is a "Two" already.')).toBeVisible();
	await naming.getByLabel('Name').fill('First');
	await page.keyboard.press('Enter');
	await expect(heading(page)).toHaveText('First');

	// Changed: opened in search, and saved by the same name.
	await expect(page.getByText('No notes found')).toBeVisible();
	await page.getByRole('button', { name: 'Change…' }).click();
	await expect(box(page).getByRole('combobox')).toHaveValue('One');
	await box(page).getByRole('combobox').fill('glass');
	await save(page, 'First');
	await expect(found(page)).toHaveText(['Order']);
	expect(await saved(page, ws)).toHaveLength(3);

	// Removed, with a way back.
	await page.getByRole('button', { name: 'Remove' }).click();
	await expect(page.getByText('This saved search is gone')).toBeVisible();
	await page
		.locator('.toast', { hasText: 'Removed' })
		.getByRole('button', { name: 'Undo' })
		.click();
	await expect(found(page)).toHaveText(['Order']);

	// It is one of the palette's places.
	await page.goto('/');
	const palette = await commandPalette(page, isMobile);
	await palette.getByRole('combobox').fill('first');
	await palette.getByRole('option', { name: /^First/ }).click();
	await expect(heading(page)).toHaveText('First');
});

test('works offline, and is sent later', async ({ browser }) => {
	const { page, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Tess');
	await makeSubnotebook(page, notebook.id, { name: 'Garden' }, [
		{ title: 'Order', body: 'Glass.' }
	]);
	await page.goto('/');
	await synced(page);
	await controlled(page);
	await page.context().setOffline(true);
	await ask(page, 'glass');
	await save(page, 'Glass');
	await expect(found(page)).toHaveText(['Order']);
	await page.context().setOffline(false);
	await expect
		.poll(() => saved(page, notebook.id).then((all) => all.map((s: { name: string }) => s.name)))
		.toEqual(['Glass']);
});

test('nobody else sees one, and a note moved out of sight leaves it at once', async ({
	browser,
	isMobile
}) => {
	const { page: ada } = await newOwner(browser, 'Ada');
	const { page: ben, notebook } = await newMember(ada, () => browser.newContext(SIGNED_OUT), 'Ben');
	const ws = notebook.id;
	const place = (await makeSubnotebook(ada, ws, { name: 'Shared' })).id;
	const note = (title: string) =>
		make(ada, ws, 'notes', { subnotebook_id: place, sort_key: 'a0', title, body: 'The wren.' });
	const moved = await note('Moved');
	await note('Stays');
	const hers = await make(ada, ws, 'saved-searches', { name: 'Birds of Ada', query: 'wren' });
	const his = await make(ben, ws, 'saved-searches', { name: 'Birds of Ben', query: 'wren' });
	await ben.goto(`/searches/${his}?ws=${ws}`);
	await expect(found(ben)).toHaveCount(2);
	await expect(ben.getByRole('heading', { level: 2, name: '2 notes' })).toBeVisible();
	expect(
		(await apiCall(ada, 'PATCH', `/notebooks/${ws}/notes/${moved}`, { subnotebook_id: null }))
			.status
	).toBe(200);
	await expect(found(ben)).toHaveText(['Stays']);
	await expect(ben.getByRole('heading', { level: 2, name: '1 note' })).toBeVisible();
	// Hers is as one that never was.
	await ben.goto(`/searches/${hers}?ws=${ws}`);
	await expect(ben.getByText('This saved search is gone')).toBeVisible();
	await ben.goto('/');
	await expect(list(ben, isMobile).getByRole('link')).toHaveText(['Birds of Ben']);
	expect(await saved(ben, ws)).toHaveLength(1);
});
