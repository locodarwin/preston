import { expect, test, type Page } from './test';
import { axe } from './axe';
import {
	apiCall,
	makeNote,
	newOwner,
	noteAt,
	noteText,
	noteTitle,
	openNote,
	OWNER,
	serverNote
} from './helpers';

test.use({ storageState: OWNER });

/** A notebook of its own with a subnotebook of two notes, one of them open. */
async function seed(page: Page) {
	await page.goto('/');
	const ws: string = (await apiCall(page, 'POST', '/notebooks', { name: `Links ${Date.now()}` }))
		.body.id;
	const make = async (entity: string, body: unknown) => {
		const res = await apiCall(page, 'POST', `/notebooks/${ws}/${entity}`, body);
		expect(res.status, JSON.stringify(res.body)).toBe(201);
		return res.body.id as string;
	};
	const subnotebook = await make('subnotebooks', { name: 'House' });
	const buying = await make('notes', { subnotebook_id: subnotebook, title: 'Buying paint' });
	const id = await openNote(page, ws, { title: 'House rules', subnotebook_id: subnotebook });
	return { ws, buying, id };
}

const body = (page: Page) => page.getByLabel('Note', { exact: true });
const menu = (page: Page) => page.getByRole('listbox', { name: 'Link to a note' });
const notesOf = async (page: Page, ws: string) =>
	(await apiCall(page, 'GET', `/notebooks/${ws}/notes`)).body.items as {
		id: string;
		title: string;
		body: string;
	}[];

test.describe('links', () => {
	test.skip(({ isMobile }) => isMobile, 'the phone has its own checks');

	test('[[ links notes, new ones and old, which keep their names and say where they link from', async ({
		page
	}) => {
		const { ws, buying, id } = await seed(page);
		await body(page).click();

		// [[ makes a new note under it and links to it, and typing goes on after the link.
		await page.keyboard.type('Plan: [[Paint plan');
		await expect(menu(page).getByRole('option', { name: /New note “Paint plan”/ })).toBeVisible();
		await page.keyboard.press('ArrowUp');
		await expect(menu(page).getByRole('option', { selected: true })).toContainText('New note');
		await page.keyboard.press('Enter');
		await expect(body(page).getByRole('link', { name: 'Paint plan' })).toBeVisible();

		// [[ finds a note there is; its link shows its title.
		await page.keyboard.type('then [[buy');
		await expect(menu(page).getByRole('option').first()).toContainText('Buying paint');
		await page.keyboard.press('Enter');
		await expect(body(page).getByRole('link', { name: 'Buying paint' })).toBeVisible();

		await expect
			.poll(async () => (await notesOf(page, ws)).some((p) => p.title === 'Paint plan'))
			.toBe(true);
		const plan = (await notesOf(page, ws)).find((p) => p.title === 'Paint plan')!;
		const href = `/notes?note=${plan.id}`;
		await expect
			.poll(async () => (await notesOf(page, ws)).find((p) => p.id === id)?.body)
			.toBe(`Plan: [Paint plan](${href}) then [Buying paint](/notes?note=${buying}) `);

		// A link opens its note, and Back returns to this one.
		await body(page).getByRole('link', { name: 'Buying paint' }).click();
		await expect(noteTitle(page)).toHaveValue('Buying paint');
		await page.goBack();

		// A note link opens the note, which ends with what links to it.
		await body(page).getByRole('link', { name: 'Paint plan' }).click();
		await expect(noteTitle(page)).toHaveValue('Paint plan');
		await expect(page.getByRole('heading', { name: 'Linked from' })).toBeVisible();
		await axe(page);

		// Renamed, the note's links take its new name.
		await noteTitle(page).fill('Paint and colors');
		await noteTitle(page).press('Enter');
		await expect
			.poll(async () => (await notesOf(page, ws)).find((p) => p.id === id)?.body)
			.toBe(`Plan: [Paint and colors](${href}) then [Buying paint](/notes?note=${buying}) `);
		await page.getByRole('treeitem', { name: 'House rules' }).click();
		await expect(body(page).getByRole('link', { name: 'Paint and colors' })).toBeVisible();
	});

	test("a note's history shows what each version changed, and restores one", async ({ page }) => {
		const { ws, id } = await seed(page);
		await body(page).click();
		await page.keyboard.type('Paint the hall white.');
		await expect
			.poll(async () => (await notesOf(page, ws)).find((p) => p.id === id)?.body)
			.toBe('Paint the hall white.');
		// A body written whole is a version of its own.
		const put = await apiCall(page, 'PATCH', `/notebooks/${ws}/notes/${id}`, {
			body: 'Paint the hall sage green.'
		});
		expect(put.status).toBe(200);
		await expect(body(page)).toContainText('sage green');

		await page.getByRole('button', { name: 'More for this note' }).click();
		await page.getByRole('button', { name: 'History' }).click();
		const history = page.getByRole('dialog', { name: 'History of House rules' });
		const versions = history.getByRole('list', { name: 'Versions' }).getByRole('button');
		await expect(versions).toHaveCount(2);
		await expect(history.locator('ins')).toContainText('sage green');
		await expect(history.locator('del')).toContainText('white');
		await axe(page);
		await history.getByRole('button', { name: 'Compared with now' }).click();
		await expect(history.getByText('This is how the note reads now.')).toBeVisible();

		// The older version goes back; the note as it was stays in the history.
		await versions.nth(1).click();
		await history.getByRole('button', { name: 'Restore this version' }).click();
		await expect(history).toBeHidden();
		await expect(body(page)).toContainText('Paint the hall white.');
		await expect
			.poll(
				async () =>
					(await apiCall(page, 'GET', `/notebooks/${ws}/notes/${id}/versions`)).body.length
			)
			.toBe(3);
	});
});

test('on a phone, [[ says which note it offers, and one tap follows a link', async ({
	page,
	isMobile
}) => {
	test.skip(!isMobile, 'what only a phone does');
	const { ws, id } = await seed(page);
	await body(page).tap();
	const done = page.getByRole('button', { name: 'Done', exact: true });
	await expect(done).toBeVisible();
	await page.keyboard.type('Plan: [[Paint plan');
	await menu(page)
		.getByRole('option', { name: /New note “Paint plan”/ })
		.tap();
	await expect(body(page).getByRole('link', { name: 'Paint plan' })).toBeVisible();

	// With the caret well along its line, the note's name still shows in full.
	await page.keyboard.type('and then again [[Paint');
	const offered = menu(page).getByRole('option').filter({ hasNotText: 'New note' }).first();
	const name = offered.getByText('Paint plan', { exact: true });
	await expect(name).toBeVisible();
	expect(await name.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
	const edge = await menu(page).evaluate((el) => el.getBoundingClientRect().right);
	expect(edge).toBeLessThanOrEqual(page.viewportSize()!.width);
	await page.keyboard.press('Escape');

	await expect
		.poll(async () => (await notesOf(page, ws)).find((p) => p.id === id)?.body)
		.toContain('and then again');
	await done.tap();
	await expect(done).toBeHidden();
	await body(page).getByRole('link', { name: 'Paint plan' }).tap();
	await expect(noteTitle(page)).toHaveValue('Paint plan');
	// Following it is not writing in the note.
	await expect(done).toBeHidden();
});

test('a title emptied and typed anew takes the links along, and leaves those with words of their own', async ({
	browser
}) => {
	const { page, notebook } = await newOwner(browser, 'Tess');
	const ws = notebook.id;
	const id = await makeNote(page, ws, { title: 'Boats', body: 'Low water\n\nAt dawn.' });
	const at = `/unfiled?note=${id}`;
	const blank = await makeNote(page, ws, { title: 'Nets', body: '' });
	const links = await makeNote(page, ws, {
		title: 'Links',
		body: `[Boats](${at}) and [Low water](${at}) and [Nets](/unfiled?note=${blank}) and [Untitled](/unfiled?note=${blank})`
	});
	const read = async () => (await serverNote(page, ws, links)).body.replace(/\(.*?\)/g, '');
	const retitle = async (note: string, title: string) => {
		await page.goto(noteAt(ws, note));
		await noteTitle(page).click();
		await page.keyboard.press('End');
		for (let i = 0; i < 5; i++) await page.keyboard.press('Backspace', { delay: 100 });
		await expect(noteTitle(page)).toHaveValue('');
		await page.waitForTimeout(1500);
		await page.keyboard.type(title, { delay: 300 });
		await page.keyboard.press('Enter');
	};
	await retitle(id, 'Ships');
	await expect.poll(read).toBe('[Ships] and [Low water] and [Nets] and [Untitled]');
	await retitle(blank, 'Hooks');
	await expect.poll(read).toBe('[Ships] and [Low water] and [Hooks] and [Untitled]');

	// Left empty, it goes by its first line, or by nothing.
	await noteTitle(page).fill('');
	await noteText(page).click();
	await expect.poll(async () => (await serverNote(page, ws, blank)).title).toBe('');
	await expect.poll(read).toBe('[Ships] and [Low water] and [Untitled note] and [Untitled]');
});

test('a new title from elsewhere stays when the cursor was only in the field', async ({
	browser,
	isMobile
}) => {
	const { page, notebook } = await newOwner(browser, 'Tess');
	const id = await makeNote(page, notebook.id, { title: 'Boats', body: 'Low water' });
	await page.goto(noteAt(notebook.id, id));
	test.skip(isMobile, 'the list that shows the new title is beside the note only on a wide screen');
	const shown = page.getByRole('treeitem', { name: 'Ships', exact: true });
	await noteTitle(page).click();
	await apiCall(page, 'PATCH', `/notebooks/${notebook.id}/notes/${id}`, { title: 'Ships' });
	await expect(shown).toBeVisible();
	await noteText(page).click();
	await expect(noteTitle(page)).toHaveValue('Ships');
	await page.waitForTimeout(1500);
	expect((await serverNote(page, notebook.id, id)).title).toBe('Ships');
});
