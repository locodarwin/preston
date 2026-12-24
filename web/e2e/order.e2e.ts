import { expect, test, type Page } from './test';
import { make, makeSubnotebook, newOwner, sortKey } from './helpers';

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
	await page.getByRole('menuitem', { name: choice, exact: true }).click();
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
