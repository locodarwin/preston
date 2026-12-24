// A subnotebook goes out as a file and comes back in: from the menus, with a look at what will
// be made, and one undo for all of it.
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from './test';
import { axe } from './axe';
import { apiCall, hold, makeSubnotebook, OWNER } from './helpers';

test.use({ storageState: OWNER });

const names = async (page: Page, ws: string) =>
	(await apiCall(page, 'GET', `/notebooks/${ws}/subnotebooks`)).body.items
		.map((s: { name: string }) => s.name)
		.sort();

test('a subnotebook is exported and imported again, and the import is undone', async ({
	page,
	isMobile
}) => {
	await page.goto('/');
	const ws: string = (await apiCall(page, 'POST', '/notebooks', { name: `Moving ${Date.now()}` }))
		.body.id;
	const { id: from } = await makeSubnotebook(page, ws, { name: 'Garden' }, [
		{ title: 'Beds', body: 'Beans and **peas**.' },
		{ title: 'Tools' }
	]);
	await page.goto(`/?ws=${ws}`);
	const link = page.locator('#main').getByRole('link', { name: /Garden/ });
	if (isMobile) await hold(link);
	else await link.click({ button: 'right' });
	await page.getByRole('menuitem', { name: 'Export…' }).click();
	const out = page.getByRole('dialog', { name: 'Export Garden' });
	await axe(page);
	const saving = page.waitForEvent('download');
	await out.getByRole('button', { name: 'Export' }).click();
	const file = await saving;
	expect(file.suggestedFilename()).toMatch(/^Garden .*\.zip$/);
	const path = test.info().outputPath('garden.zip');
	await file.saveAs(path);

	await page.goto(`/settings/w/${ws}/general`);
	await page.getByRole('button', { name: 'Import' }).click();
	const dialog = page.getByRole('dialog', { name: /^Import into/ });
	const choosing = page.waitForEvent('filechooser');
	await dialog.getByRole('button', { name: 'Choose files' }).click();
	await (await choosing).setFiles(path);
	const made = dialog.getByRole('region', { name: 'What will be made' });
	await expect(made).toContainText('1 subnotebook, 2 notes new');
	await axe(page);

	// What is there already would only be updated.
	const update = dialog.getByText('Update what is there', { exact: true });
	await update.click();
	await expect(made).toContainText('Nothing new');
	await expect(dialog.getByRole('button', { name: 'Import' })).toBeDisabled();
	await update.click();
	await dialog.getByRole('button', { name: 'Import' }).click();
	await expect(dialog).toBeHidden();
	await expect(page.getByText('Imported Garden: 2 notes').first()).toBeVisible();
	expect(await names(page, ws)).toEqual(['Garden', 'Garden']);
	const list = (await apiCall(page, 'GET', `/notebooks/${ws}/notes`)).body.items;
	const copy = list.find(
		(n: { title: string; subnotebook_id: string }) =>
			n.title === 'Beds' && n.subnotebook_id !== from
	);
	expect(copy.body).toBe('Beans and **peas**.');

	await page.getByRole('button', { name: 'Undo' }).click();
	await expect(page.getByText('The import is undone').first()).toBeVisible();
	expect(await names(page, ws)).toEqual(['Garden']);
});

test('a note is exported as a page, as a Word file and to print', async ({ page }) => {
	await page.goto('/');
	const ws: string = (await apiCall(page, 'POST', '/notebooks', { name: `Files ${Date.now()}` }))
		.body.id;
	const { id: sub } = await makeSubnotebook(page, ws, { name: 'Garden' }, [
		{ title: 'Beds', body: 'Beans and **peas**.\n\n```mermaid\ngraph TD; A-->B\n```' }
	]);
	await page.goto(`/?ws=${ws}`);
	const made = async (kind: string) => {
		const link = page.locator('#main').getByRole('link', { name: /Garden/ });
		await link.focus();
		await page.keyboard.press('Shift+F10');
		await page.getByRole('menuitem', { name: 'Export…' }).click();
		const dialog = page.getByRole('dialog', { name: 'Export Garden' });
		await dialog.getByRole('radio', { name: kind }).check();
		if (kind === 'Web pages') await axe(page);
		await dialog.getByRole('button', { name: 'Export' }).click();
	};
	expect(sub).toBeTruthy();
	let saving = page.waitForEvent('download');
	await made('Web pages');
	expect((await saving).suggestedFilename()).toBe('Beds.html');
	const path = test.info().outputPath('beds.html');
	await (await saving).saveAs(path);
	const text = await readFile(path, 'utf8');
	expect(text).toContain('<strong>peas</strong>');
	expect(text).toContain('data:image/svg+xml');

	saving = page.waitForEvent('download');
	await made('Word document');
	expect((await saving).suggestedFilename()).toBe('Beds.docx');
	await (await saving).saveAs(test.info().outputPath('beds.docx'));

	await made('PDF or print');
	const printed = page.frameLocator('iframe[title="What is printed"]').locator('body');
	await expect(printed).toContainText('Beans and peas');
	await expect(printed.getByRole('heading', { name: 'Beds' })).toBeAttached();
});
