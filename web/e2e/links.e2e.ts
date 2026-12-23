import { expect, test, type Page } from '@playwright/test';
import { axe } from './axe';
import { apiCall, openNote, OWNER } from './helpers';

test.use({ storageState: OWNER });

/** A notebook of its own with a subnotebook and a scene, and a page of its bible open. */
async function seed(page: Page) {
	await page.goto('/');
	const ws: string = (await apiCall(page, 'POST', '/notebooks', { name: `Links ${Date.now()}` }))
		.body.id;
	const make = async (entity: string, body: unknown) => {
		const res = await apiCall(page, 'POST', `/notebooks/${ws}/${entity}`, body);
		expect(res.status, JSON.stringify(res.body)).toBe(201);
		return res.body.id as string;
	};
	const subnotebook = await make('subnotebooks', { type: 'novel', name: 'House' });
	const scene = await make('sections', {
		subnotebook_id: subnotebook,
		kind: 'scene',
		title: 'Buying paint'
	});
	const id = await openNote(page, ws, { title: 'House rules', subnotebook_id: subnotebook });
	return { ws, subnotebook, scene, id };
}

const body = (page: Page) => page.getByLabel('Note', { exact: true });
const menu = (page: Page) => page.getByRole('listbox', { name: 'Link to a page or section' });
const notesOf = async (page: Page, ws: string) =>
	(await apiCall(page, 'GET', `/notebooks/${ws}/pages`)).body.items as {
		id: string;
		title: string;
		body: string;
	}[];

test.describe('links', () => {
	test.skip(({ isMobile }) => isMobile, 'the phone has its own checks');

	test('[[ links pages and sections, which keep their names and say where they link from', async ({
		page
	}) => {
		const { ws, subnotebook, scene, id } = await seed(page);
		await body(page).click();

		// [[ makes a new note under it and links to it, and typing goes on after the link.
		await page.keyboard.type('Plan: [[Paint plan');
		await expect(menu(page).getByRole('option', { name: /New page “Paint plan”/ })).toBeVisible();
		await page.keyboard.press('ArrowUp');
		await expect(menu(page).getByRole('option', { selected: true })).toContainText('New note');
		await page.keyboard.press('Enter');
		await expect(body(page).getByRole('link', { name: 'Paint plan' })).toBeVisible();

		// [[ finds a section; its link shows its title.
		await page.keyboard.type('then [[buy');
		await expect(menu(page).getByRole('option').first()).toContainText('Buying paint');
		await page.keyboard.press('Enter');
		await expect(body(page).getByRole('link', { name: 'Buying paint' })).toBeVisible();

		await expect
			.poll(async () => (await notesOf(page, ws)).some((p) => p.title === 'Paint plan'))
			.toBe(true);
		const plan = (await notesOf(page, ws)).find((p) => p.title === 'Paint plan')!;
		const href = `/pages?note=${plan.id}`;
		await expect
			.poll(async () => (await notesOf(page, ws)).find((p) => p.id === id)?.body)
			.toBe(
				`Plan: [Paint plan](${href}) then [Buying paint](/subnotebooks/${subnotebook}?section=${scene}) `
			);

		// A section link opens the section, and Back returns to the page.
		await body(page).getByRole('link', { name: 'Buying paint' }).click();
		await expect(
			page.getByRole('treeitem', { name: /^Buying paint, /, selected: true })
		).toBeVisible();
		await page.goBack();

		// A page link opens the page, which ends with what links to it.
		await body(page).getByRole('link', { name: 'Paint plan' }).click();
		await expect(page.getByLabel('Note title')).toHaveValue('Paint plan');
		await expect(page.getByRole('heading', { name: 'Linked from' })).toBeVisible();
		await axe(page);

		// Renamed, the note's links take its new name.
		await page.getByLabel('Note title').fill('Paint and colors');
		await page.getByLabel('Note title').press('Enter');
		await expect
			.poll(async () => (await notesOf(page, ws)).find((p) => p.id === id)?.body)
			.toBe(
				`Plan: [Paint and colors](${href}) then [Buying paint](/subnotebooks/${subnotebook}?section=${scene}) `
			);
		await page.getByRole('treeitem', { name: 'House rules' }).click();
		await expect(body(page).getByRole('link', { name: 'Paint and colors' })).toBeVisible();
	});

	test("a note's history shows what each version changed, and restores one", async ({ page }) => {
		const { ws, id } = await seed(page);
		await body(page).click();
		await page.keyboard.type('Paint the hall white.');
		await expect.poll(async () => (await notesOf(page, ws))[0]?.body).toBe('Paint the hall white.');
		// A body written whole is a version of its own.
		const put = await apiCall(page, 'PATCH', `/notebooks/${ws}/pages/${id}`, {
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
		await expect(history.getByText('This is how the page reads now.')).toBeVisible();
		await axe(page);

		// The older version goes back; the page as it was stays in the history.
		await versions.nth(1).click();
		await history.getByRole('button', { name: 'Restore this version' }).click();
		await expect(history).toBeHidden();
		await expect(body(page)).toContainText('Paint the hall white.');
		await expect
			.poll(
				async () =>
					(await apiCall(page, 'GET', `/notebooks/${ws}/pages/${id}/versions`)).body.length
			)
			.toBe(3);
	});
});

test('on a phone, [[ says which page it offers, and one tap follows a link', async ({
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
		.getByRole('option', { name: /New page “Paint plan”/ })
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
	await expect(page.getByLabel('Note title')).toHaveValue('Paint plan');
	// Following it is not writing in the page.
	await expect(done).toBeHidden();
});
