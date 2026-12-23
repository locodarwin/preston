// Exporting and importing a book from the places that offer it: the notebook,
// the menus of a subnotebook, a section and a series, and the command palette. The
// files themselves are tested in src/lib/export and src/lib/import.
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { axe } from './axe';
import { apiCall, makeSubnotebook, newMember, OWNER, SIGNED_OUT } from './helpers';

test.use({ storageState: OWNER });
test.skip(({ isMobile }) => isMobile, 'phone.e2e.ts measures the dialogs of a phone');

/** A notebook of its own with a book of two scenes. */
async function book(page: Page) {
	await page.goto('/');
	const ws = (await apiCall(page, 'POST', '/notebooks', { name: `Export ${Date.now()}` })).body
		.id as string;
	const { id } = await makeSubnotebook(page, ws, { name: 'Low Water' }, [
		{ title: 'The harbor', body: 'The tide was out.' },
		{ title: 'The boat', body: 'The boat had a name.' }
	]);
	return { ws, id };
}

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Export Low Water' });

const imports = (page: Page) => page.getByRole('dialog', { name: 'Import a book' });
/** Gives the import dialog a book of two chapters. */
const giveFile = (page: Page) =>
	imports(page)
		.locator('input[type="file"]')
		.first()
		.setInputFiles({
			name: 'High Ground.md',
			mimeType: 'text/markdown',
			buffer: Buffer.from('# Chapter One\n\nIt rained.\n\n# Chapter Two\n\nIt stopped.\n')
		});

/** Chooses plain text, and gives what the file says. */
async function saveText(page: Page) {
	await dialog(page)
		.getByRole('radio', { name: /^Plain text/ })
		.check({ force: true });
	const saved = page.waitForEvent('download');
	await dialog(page)
		.getByRole('button', { name: /^Export / })
		.click();
	const file = await saved;
	expect(file.suggestedFilename()).toMatch(/^Low Water.*\.txt$/);
	return readFileSync(await file.path(), 'utf8');
}

test("a subnotebook's menu exports it, with no connection", async ({ page, context }) => {
	const { ws, id } = await book(page);
	await page.goto(`/subnotebooks/${id}?ws=${ws}`);
	await page.getByRole('button', { name: 'More for this subnotebook' }).click();
	await page.getByRole('menuitem', { name: 'Export…' }).click();
	await expect(dialog(page)).toBeVisible();
	await axe(page);
	await context.setOffline(true);
	const text = await saveText(page);
	expect(text).toContain('The tide was out.');
	expect(text).toContain('The boat had a name.');
	await context.setOffline(false);
	await page.keyboard.press('Escape');
	await expect(dialog(page)).toBeHidden();
	await expect(page.getByRole('button', { name: 'More for this subnotebook' })).toBeFocused();
});

test("a section's menu exports that section alone", async ({ page }) => {
	const { ws, id } = await book(page);
	await page.goto(`/subnotebooks/${id}?ws=${ws}`);
	await page.getByRole('treeitem', { name: /^The boat, / }).click({ button: 'right' });
	await page.getByRole('menuitem', { name: 'Export this scene…' }).click();
	const text = await saveText(page);
	expect(text).toContain('The boat had a name.');
	expect(text).not.toContain('The tide was out.');
});

test('the palette exports the open subnotebook, for a guest too', async ({ page, browser }) => {
	const {
		page: gus,
		notebook,
		context
	} = await newMember(page, () => browser.newContext(SIGNED_OUT), 'Gus', 'guest');
	const { id } = await makeSubnotebook(page, notebook.id, { name: 'Low Water' }, [
		{ title: 'The harbor', body: 'The tide was out.' }
	]);
	const me = (await apiCall(gus, 'GET', '/me')).body.id as string;
	const put = await apiCall(
		page,
		'PUT',
		`/notebooks/${notebook.id}/subnotebooks/${id}/guests/${me}`
	);
	expect(put.status).toBeLessThan(300);

	await gus.goto(`/?ws=${notebook.id}`);
	await expect(gus.getByRole('heading', { level: 1, name: 'Notebook' })).toBeVisible();
	const search = gus.getByLabel('Search for a subnotebook, section or command');
	await gus.keyboard.press('Control+k');
	await search.fill('export');
	// With no subnotebook open there is nothing to export.
	await expect(gus.getByRole('option', { name: /^Export this subnotebook/ })).toHaveCount(0);
	await search.fill('import');
	await expect(gus.getByRole('option', { name: /^Import a book/ })).toHaveCount(0);
	await gus.keyboard.press('Escape');
	await expect(gus.getByRole('button', { name: 'Import…' })).toHaveCount(0);

	await gus.goto(`/subnotebooks/${id}?ws=${notebook.id}`);
	await expect(gus.getByRole('treeitem', { name: /^The harbor, / })).toBeVisible();
	await gus.keyboard.press('Control+k');
	await search.fill('export');
	await gus.getByRole('option', { name: /^Export this subnotebook/ }).click();
	expect(await saveText(gus)).toContain('The tide was out.');
	await context.close();
});

test('the notebook imports a book as a new subnotebook and opens it, and Undo takes it away', async ({
	page
}) => {
	const { ws } = await book(page);
	await page.goto(`/?ws=${ws}`);
	await page.getByRole('button', { name: 'Import…' }).click();
	await expect(imports(page)).toBeVisible();
	await axe(page);
	await giveFile(page);
	await expect(imports(page).getByRole('group', { name: 'Sections' })).toContainText('Chapter');
	await imports(page).getByLabel('Title', { exact: true }).fill('High Ground');
	await imports(page).getByRole('button', { name: 'Import', exact: true }).click();
	await expect(page).toHaveURL(/\/subnotebooks\/[0-9a-f-]{36}/);
	await expect(page.getByRole('heading', { level: 1, name: 'High Ground' })).toBeVisible();
	await expect(page.getByRole('textbox', { name: 'High Ground' })).toContainText('It rained.');
	await page
		.locator('.toast')
		.filter({ hasText: 'Imported High Ground' })
		.getByRole('button', { name: 'Undo' })
		.click();
	await expect(
		page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'High Ground' })
	).toHaveCount(0);
});

test("a subnotebook's menu imports into it, and a series' menu makes a book of it", async ({
	page
}) => {
	const { ws, id } = await book(page);
	await page.goto(`/subnotebooks/${id}?ws=${ws}`);
	await page.getByRole('button', { name: 'More for this subnotebook' }).click();
	await page.getByRole('menuitem', { name: 'Import into this subnotebook…' }).click();
	await giveFile(page);
	await expect(imports(page).getByLabel('Import into')).toHaveValue(id);
	await imports(page).getByRole('button', { name: 'Import', exact: true }).click();
	await expect(imports(page)).toBeHidden();
	await expect(page.getByRole('treeitem', { name: /^The harbor, / })).toBeVisible();
	await expect(page.getByRole('treeitem', { name: /^Chapter Two, / })).toBeVisible();

	const series = (await apiCall(page, 'POST', `/notebooks/${ws}/series`, { name: 'Tideland' })).body
		.id as string;
	await page.goto(`/series/${series}`);
	await page.getByRole('button', { name: 'More for this series' }).click();
	await page.getByRole('menuitem', { name: 'Import a book into it…' }).click();
	await giveFile(page);
	await imports(page).getByLabel('Title', { exact: true }).fill('High Ground');
	await imports(page).getByRole('button', { name: 'Import', exact: true }).click();
	await expect(page).toHaveURL(/\/subnotebooks\//);
	await expect(page.getByRole('link', { name: 'Tideland' }).first()).toBeVisible();
	await expect
		.poll(async () => {
			const { body } = await apiCall(page, 'GET', `/notebooks/${ws}/subnotebooks`);
			return body.items.find((p: { name: string }) => p.name === 'High Ground')?.series_id;
		})
		.toBe(series);
});
