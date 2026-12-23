// Right-click menus: a subnotebook's and a note's, from the pointer and from
// the keyboard, and on a phone from a held finger.
import { expect, test, type Page } from '@playwright/test';
import { axe } from './axe';
import { apiCall, hold, makeSubnotebook, noteTitle, OWNER } from './helpers';

test.use({ storageState: OWNER });

/** A notebook with a subnotebook of two notes, and a second subnotebook after it. */
async function seed(page: Page) {
	await page.goto('/');
	const ws: string = (await apiCall(page, 'POST', '/notebooks', { name: `Menus ${Date.now()}` }))
		.body.id;
	const { id: subnotebook } = await makeSubnotebook(page, ws, { name: 'Garden' }, [
		{ title: 'Beds' },
		{ title: 'Tools' }
	]);
	const { id: other } = await makeSubnotebook(page, ws, { name: 'Kitchen', sort_key: 'a1' });
	return { ws, subnotebook, other };
}

const menu = (page: Page, name: RegExp) => page.getByRole('menu', { name });
const row = (page: Page, name: string) => page.getByRole('treeitem', { name, exact: true });

test.describe('right-click menus', () => {
	test.skip(({ isMobile }) => isMobile, 'phones have their own test below');

	test("a subnotebook's menu moves it and archives it, from the notebook and the sidebar", async ({
		page
	}) => {
		const { ws, other } = await seed(page);
		await page.goto(`/?ws=${ws}`);
		const nav = page.getByRole('navigation', { name: 'Main' });
		const order = () =>
			nav.getByRole('region', { name: 'Subnotebooks' }).getByRole('link').allTextContents();
		await expect
			.poll(async () => (await order()).map((s) => s.trim()))
			.toEqual(['Garden', 'Kitchen']);
		await page
			.locator('#main')
			.getByRole('link', { name: /Kitchen/ })
			.click({ button: 'right' });
		const actions = menu(page, /^Kitchen, subnotebook actions/);
		await expect(actions).toBeVisible();
		await axe(page);
		await actions.getByRole('menuitem', { name: 'Move up' }).click();
		await expect(actions).toBeHidden();
		await expect
			.poll(async () => (await order()).map((s) => s.trim()))
			.toEqual(['Kitchen', 'Garden']);

		const link = nav.getByRole('link', { name: 'Kitchen' });
		// Shift and right-click opens the same menu.
		await link.click({ button: 'right', modifiers: ['Shift'] });
		await actions.getByRole('menuitem', { name: 'Archive' }).click();
		await expect(link).toHaveCount(0);
		await expect
			.poll(
				async () =>
					(await apiCall(page, 'GET', `/notebooks/${ws}/subnotebooks/${other}`)).body.archived_at
			)
			.toBeTruthy();
	});

	test("a subnotebook's menu makes a note in it, ready to be named", async ({ page }) => {
		const { ws, other } = await seed(page);
		await page.goto(`/?ws=${ws}`);
		await page
			.getByRole('navigation', { name: 'Main' })
			.getByRole('link', { name: 'Kitchen' })
			.click({ button: 'right' });
		await menu(page, /^Kitchen/)
			.getByRole('menuitem', { name: 'New note in it' })
			.click();
		await expect(page).toHaveURL(new RegExp(`/subnotebooks/${other}\\?.*note=`));
		await expect(page.getByRole('treeitem')).toHaveCount(1);
	});

	test("a note's menu renames it, adds under it and deletes it", async ({ page }) => {
		const { ws, subnotebook } = await seed(page);
		await page.goto(`/subnotebooks/${subnotebook}?ws=${ws}`);
		await row(page, 'Beds').click({ button: 'right' });
		const actions = menu(page, /^Beds, note actions/);
		await axe(page);
		await actions.getByRole('menuitem', { name: 'Rename' }).click();
		await expect(noteTitle(page)).toBeFocused();
		// What it says is picked up, so typing replaces it.
		await page.keyboard.type('Raised beds');
		await page.keyboard.press('Enter');
		await expect(row(page, 'Raised beds')).toBeVisible();

		await row(page, 'Raised beds').click({ button: 'right' });
		await menu(page, /^Raised beds/)
			.getByRole('menuitem', { name: 'New note under it' })
			.click();
		const making = page.getByRole('dialog', { name: 'New note' });
		await making.getByLabel('Title').fill('Rope');
		await making.getByRole('button', { name: 'Create note' }).click();
		await expect(row(page, 'Rope')).toHaveAttribute('aria-level', '2');

		await row(page, 'Rope').click({ button: 'right' });
		await menu(page, /^Rope/).getByRole('menuitem', { name: 'Move to the trash' }).click();
		await expect(row(page, 'Rope')).toHaveCount(0);
		await expect(page.getByRole('status').getByText('Moved "Rope" to the trash')).toBeVisible();
	});

	test('the keyboard opens a menu with Shift F10, moves in it, and goes back', async ({ page }) => {
		const { ws, subnotebook } = await seed(page);
		await page.goto(`/subnotebooks/${subnotebook}?ws=${ws}`);
		await row(page, 'Tools').focus();
		await page.keyboard.press('Shift+F10');
		const actions = menu(page, /^Tools, note actions/);
		await expect(actions.getByRole('menuitem', { name: /^Open/ }).first()).toBeFocused();
		await page.keyboard.press('End');
		await expect(actions.getByRole('menuitem', { name: 'Move to the trash' })).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(actions).toBeHidden();
		await expect(row(page, 'Tools')).toBeFocused();

		const link = page
			.getByRole('navigation', { name: 'Main' })
			.getByRole('link', { name: 'Kitchen' });
		await link.focus();
		await page.keyboard.press('Shift+F10');
		await expect(menu(page, /^Kitchen, subnotebook actions/)).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(link).toBeFocused();
	});
});

test('on a phone, holding a subnotebook or a note brings its menu up as a sheet', async ({
	page,
	isMobile
}) => {
	test.skip(!isMobile, 'phones only');
	const { ws, subnotebook } = await seed(page);
	await page.goto(`/?ws=${ws}`);
	const list = page.getByRole('list', { name: 'Subnotebooks' });
	await hold(list.getByRole('link', { name: /Garden/ }));
	const sheet = menu(page, /^Garden, subnotebook actions/);
	await expect(sheet).toBeVisible();
	await expect(page.locator('.cmenu.sheet')).toBeVisible();
	await axe(page);
	await sheet.getByRole('menuitem', { name: 'Move down' }).click();
	await expect(sheet).toBeHidden();
	await expect(list.getByRole('link')).toHaveText([/Kitchen/, /Garden/]);

	await page.goto(`/subnotebooks/${subnotebook}?ws=${ws}`);
	await hold(row(page, 'Tools'));
	await menu(page, /^Tools, note actions/)
		.getByRole('menuitem', { name: 'Move to the trash' })
		.click();
	await expect(page.getByRole('treeitem')).toHaveText([/Beds/]);
});
