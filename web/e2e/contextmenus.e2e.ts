// Right-click menus: a project's, a series' and a section's, from the
// pointer and from the keyboard, and on a phone from a held finger.
import { expect, test, type Page } from '@playwright/test';
import { axe } from './axe';
import { apiCall, hold, make, makeProject, OWNER } from './helpers';

test.use({ storageState: OWNER });

/** A library with a series, a book in it with two scenes, and one outside it. */
async function seed(page: Page) {
	await page.goto('/');
	const ws: string = (await apiCall(page, 'POST', '/libraries', { name: `Menus ${Date.now()}` }))
		.body.id;
	const series = await make(page, ws, 'series', { name: 'Tideland' });
	const { id: project } = await makeProject(
		page,
		ws,
		{ name: 'Low Water', series_id: series, series_number: '1' },
		[{ title: 'The harbor' }, { title: 'The boat' }]
	);
	const { id: other } = await makeProject(page, ws, { name: 'Windfall', sort_key: 'a1' });
	const saved = async (id: string) =>
		(await apiCall(page, 'GET', `/libraries/${ws}/projects/${id}`)).body;
	return { ws, series, project, other, saved };
}

const menu = (page: Page, name: RegExp) => page.getByRole('menu', { name });
const row = (page: Page, name: string) =>
	page.getByRole('treeitem', { name: new RegExp(`^${name}, `) });

test.describe('right-click menus', () => {
	test.skip(({ isMobile }) => isMobile, 'phones have their own test below');

	test("a project's menu sets its status and series, from the library and the sidebar", async ({
		page
	}) => {
		const { ws, series, other, saved } = await seed(page);
		await page.goto(`/?ws=${ws}`);
		await page
			.locator('#main')
			.getByRole('link', { name: /Windfall/ })
			.first()
			.click({ button: 'right' });
		const actions = menu(page, /^Windfall, project actions/);
		await expect(actions).toBeVisible();
		await axe(page);
		await actions.getByRole('menuitem', { name: 'Status' }).click();
		await expect(actions.getByRole('menuitemcheckbox', { name: 'Drafting' })).toBeChecked();
		await actions.getByRole('menuitemcheckbox', { name: 'Revising' }).click();
		await expect(actions).toBeHidden();
		await expect.poll(async () => (await saved(other)).status).toBe('revising');

		const link = page
			.getByRole('navigation', { name: 'Main' })
			.getByRole('link', { name: 'Windfall' });
		await link.click({ button: 'right' });
		await actions.getByRole('menuitem', { name: 'Series' }).click();
		await actions.getByRole('menuitemcheckbox', { name: 'Tideland' }).click();
		await expect.poll(async () => (await saved(other)).series_id).toBe(series);
		// Shift and right-click opens the same menu.
		await link.click({ button: 'right', modifiers: ['Shift'] });
		await expect(actions).toBeVisible();
	});

	test("a series' menu starts a project in it, and a project moves in the library", async ({
		page
	}) => {
		const { ws } = await seed(page);
		await page.goto(`/?ws=${ws}`);
		const nav = page.getByRole('navigation', { name: 'Main' });
		await nav.getByRole('link', { name: /Tideland/ }).click({ button: 'right' });
		await menu(page, /^Tideland, series actions/)
			.getByRole('menuitem', { name: 'New writing project in it' })
			.click();
		const dialog = page.getByRole('dialog', { name: 'New writing project' });
		await expect(dialog.getByLabel('Number in the series')).toHaveValue('2');
		await page.keyboard.press('Escape');

		const order = () =>
			nav.getByRole('region', { name: 'Writing projects' }).getByRole('link').allTextContents();
		expect((await order()).map((s) => s.trim())).toEqual(['Low Water', 'Windfall']);
		await nav.getByRole('link', { name: 'Windfall' }).click({ button: 'right' });
		await menu(page, /^Windfall/)
			.getByRole('menuitem', { name: 'Move earlier in the library' })
			.click();
		await expect
			.poll(async () => (await order()).map((s) => s.trim()))
			.toEqual(['Windfall', 'Low Water']);
	});

	test("a section's menu renames it, adds after it and deletes it", async ({ page }) => {
		const { ws, project } = await seed(page);
		await page.goto(`/projects/${project}?ws=${ws}`);
		await row(page, 'The harbor').click({ button: 'right' });
		const actions = menu(page, /^The harbor, section actions/);
		await axe(page);
		await actions.getByRole('menuitem', { name: 'Rename' }).click();
		await page.getByLabel('Title of the scene').fill('The pier');
		await page.keyboard.press('Enter');
		await expect(row(page, 'The pier')).toBeFocused();

		await row(page, 'The pier').click({ button: 'right' });
		await menu(page, /^The pier/)
			.getByRole('menuitem', { name: 'Add a scene after it' })
			.click();
		await page.getByLabel('Title of the scene').fill('The rope');
		await page.keyboard.press('Enter');
		await expect(page.getByRole('treeitem')).toHaveText([/The pier/, /The rope/, /The boat/]);

		await row(page, 'The rope').click({ button: 'right' });
		await menu(page, /^The rope/)
			.getByRole('menuitem', { name: 'Move to the trash' })
			.click();
		await expect(row(page, 'The rope')).toHaveCount(0);
		await expect(page.getByRole('status').getByText('Moved "The rope" to the trash')).toBeVisible();
	});

	test('the keyboard opens a menu with Shift F10, moves in it, and goes back', async ({ page }) => {
		const { ws, project } = await seed(page);
		await page.goto(`/projects/${project}?ws=${ws}`);
		await row(page, 'The boat').focus();
		await page.keyboard.press('Shift+F10');
		const actions = menu(page, /^The boat, section actions/);
		await expect(actions.getByRole('menuitem', { name: /^Open/ })).toBeFocused();
		await page.keyboard.press('ArrowDown');
		await expect(actions.getByRole('menuitem', { name: /^Rename/ })).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(actions).toBeHidden();
		await expect(row(page, 'The boat')).toBeFocused();

		// Status opens a list of its own, and Left comes back from it.
		const link = page
			.getByRole('navigation', { name: 'Main' })
			.getByRole('link', { name: 'Windfall' });
		await link.focus();
		await page.keyboard.press('Shift+F10');
		const project2 = menu(page, /^Windfall, project actions/);
		const status = project2.getByRole('menuitem', { name: 'Status', exact: true });
		await status.focus();
		await page.keyboard.press('ArrowRight');
		await expect(project2.getByRole('menuitemcheckbox', { name: 'Drafting' })).toBeVisible();
		await page.keyboard.press('ArrowLeft');
		await expect(status).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(link).toBeFocused();
	});
});

test('on a phone, holding a project or a section brings its menu up as a sheet', async ({
	page,
	isMobile
}) => {
	test.skip(!isMobile, 'phones only');
	const { ws, project, saved } = await seed(page);
	await page.goto(`/?ws=${ws}`);
	await hold(page.locator('#main .covers').getByRole('link', { name: /Low Water/ }));
	const sheet = menu(page, /^Low Water, project actions/);
	await expect(sheet).toBeVisible();
	await expect(page.locator('.cmenu.sheet')).toBeVisible();
	await axe(page);
	await sheet.getByRole('menuitem', { name: 'Status' }).click();
	await sheet.getByRole('menuitemcheckbox', { name: 'Finished' }).click();
	await expect(sheet).toBeHidden();
	await expect.poll(async () => (await saved(project)).status).toBe('finished');

	await page.goto(`/projects/${project}?ws=${ws}`);
	await hold(row(page, 'The boat'));
	await menu(page, /^The boat, section actions/)
		.getByRole('menuitem', { name: 'Move up' })
		.click();
	await expect(page.getByRole('treeitem')).toHaveText([/The boat/, /The harbor/]);
});
