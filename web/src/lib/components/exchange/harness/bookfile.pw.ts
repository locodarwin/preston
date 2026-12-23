// Preston book files in real browsers: made, saved, and brought back.
import JSZip from 'jszip';
import { expect, test, type Page } from '@playwright/test';
import { axe } from '../../../../../e2e/axe';
import { file, open, pick, press, saved, zip } from './helpers';

const projects = (page: Page) => page.getByRole('list', { name: 'Projects' }).getByRole('listitem');
const shape = (page: Page, name: string) =>
	page.evaluate(async (n) => {
		type S = Awaited<ReturnType<typeof window.exchange.read>>;
		const plain = (list: S): unknown =>
			list.map((s) => [s.kind, s.title, s.included, s.body, plain(s.children)]);
		return JSON.stringify(plain(await window.exchange.read(n)));
	}, name);

test('a project saved as one file comes back the same, and one undo takes it away', async ({
	page
}) => {
	const wrong = await open(page);
	await press(page, 'Export');
	const exporting = page.getByRole('dialog', { name: 'Export The Tide Clerk' });
	await exporting.getByRole('radio', { name: /Preston book file/ }).check();
	await expect(exporting.getByLabel('Include')).toHaveCount(0);
	await axe(page, { structure: false });
	const made = await saved(page, () =>
		exporting.getByRole('button', { name: 'Export Preston book file' }).click()
	);
	expect(made.name).toBe('The Tide Clerk.preston.zip');
	const parts = Object.keys((await JSZip.loadAsync(made.bytes, { checkCRC32: true })).files);
	expect(parts).toContain('preston.json');
	expect(parts.filter((p) => p.endsWith('.md')).length).toBeGreaterThan(4);
	await exporting.getByRole('button', { name: 'Close' }).click();

	await press(page, 'Import');
	await pick(page, file(made.name, made.bytes));
	const restoring = page.getByRole('dialog', { name: 'Restore from The Tide Clerk' });
	await expect(restoring).toContainText('Nothing you have is replaced.');
	await axe(page, { structure: false });
	await restoring.getByRole('button', { name: 'Restore' }).click();
	await expect(projects(page)).toHaveCount(2);
	await expect(projects(page).nth(1)).toContainText('The Tide Clerk (restored)');
	// Texts are only read of what is in the book, so what was left out is compared by its heading.
	expect(await shape(page, 'The Tide Clerk (restored)')).toBe(await shape(page, 'The Tide Clerk'));
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect(projects(page)).toHaveCount(1);
	expect(wrong).toEqual([]);
});

test('a library is made in pieces, and some of its books can be brought back', async ({ page }) => {
	const wrong = await open(page, 'words=60000');
	// A second book, out of the first.
	await press(page, 'Export');
	await page.getByRole('radio', { name: /Preston book file/ }).check();
	const one = await saved(page, () => press(page, 'Export Preston book file'));
	await press(page, 'Close');
	await press(page, 'Import');
	await pick(page, file(one.name, one.bytes));
	await press(page, 'Restore');
	await expect(projects(page)).toHaveCount(2);

	await press(page, 'Export the library');
	const dialog = page.getByRole('dialog', { name: 'Export My books' });
	await expect(dialog).toContainText('2 writing projects and 0 files');
	await axe(page, { structure: false });
	await page.evaluate(() => window.exchange.stalled());
	const all = await saved(page, () => press(page, 'Export library'));
	// The page goes on answering meanwhile.
	expect(await page.evaluate(() => window.exchange.stalled())).toBeLessThan(1000);
	expect(all.name).toBe('My books.preston.zip');
	await press(page, 'Close');

	await press(page, 'Import');
	await pick(page, file(all.name, all.bytes));
	const restoring = page.getByRole('dialog', { name: 'Restore from My books' });
	await restoring.getByText('The Tide Clerk (restored)').click();
	await expect(
		restoring.getByRole('checkbox', { name: 'The Tide Clerk (restored)' })
	).not.toBeChecked();
	await axe(page, { structure: false });
	await restoring.getByRole('button', { name: 'Restore' }).click();
	await expect(projects(page)).toHaveCount(3);
	expect(wrong).toEqual([]);
});

test('a damaged book file says so, and any other zip is imported as before', async ({ page }) => {
	await open(page);
	await press(page, 'Import');
	const about = { format: 'preston-book', version: 9, books: [] };
	await pick(page, file('new.preston.zip', await zip({ 'preston.json': JSON.stringify(about) })));
	const dialog = page.getByRole('dialog');
	await expect(dialog.getByText('newer version of Preston')).toBeVisible();
	await expect(dialog.getByRole('button', { name: 'Restore' })).toBeDisabled();
	await dialog.getByRole('button', { name: 'Cancel' }).click();
	await press(page, 'Import');
	await pick(page, file('scenes.zip', await zip({ '01 One.md': 'One.', '02 Two.md': 'Two.' })));
	await expect(page.getByRole('dialog', { name: 'Import a book' })).toContainText(
		'What will be made'
	);
});
