import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { axe } from '../../../../../e2e/axe';
import { file, open, pick, press, zip } from './helpers';

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Import into Kitchen remodel' });
const notes = (page: Page) => dialog(page).getByRole('group', { name: 'Notes' });
const summary = (page: Page) => dialog(page).locator('.summary');
const PAINT = file('Paint.md', '# Paint colors\n\nThe [[Hall]] is blue.\n');

test('a wiki is looked over, imported and taken back', async ({ page }) => {
	const wrong = await open(page);
	const wiki = await zip({
		'data/pages/start.txt': '====== House wiki ======\n\nSee [[people:anna]] and [[people:ben]].',
		'data/pages/people/anna.txt': '====== Anna ======\n\nPaints.',
		'data/pages/wiki/syntax.txt': '====== Formatting Syntax ======\n\nHelp.'
	});
	await press(page, 'Import');
	await axe(page, { structure: false });
	await pick(page, file('wiki.zip', wiki));
	await expect(summary(page)).toContainText('1 planned note');
	await expect(notes(page)).toContainText('Anna');
	await expect(notes(page)).not.toContainText('Formatting');
	await dialog(page).getByText('Planned notes (1)').click();
	await expect(dialog(page).getByRole('listitem').filter({ hasText: 'ben' })).toBeVisible();
	await axe(page, { structure: false });
	await dialog(page).getByRole('button', { name: 'Import' }).click();
	await dialog(page).getByRole('button', { name: 'Cancel' }).click();
	await expect(dialog(page).getByRole('button', { name: 'Import' })).toBeEnabled();
	await expect(page.locator('output')).toHaveText('');
	await dialog(page).getByRole('button', { name: 'Import' }).click();
	await expect(page.locator('output')).toContainText('kept: ');
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect(page.locator('output')).toHaveText('undone');
	expect(wrong).toEqual([]);
});

test('a folder, a zip and dropped files are read', async ({ page }, info) => {
	await open(page);
	const files = {
		'House/01 Rooms/01 Hall.md': 'Blue.',
		'House/01 Rooms/02 Kitchen.md': 'White.',
		'House/02 Garden/01 Beds.md': 'Beans.'
	};
	const dir = info.outputPath('House');
	for (const [path, text] of Object.entries(files)) {
		const at = info.outputPath(path);
		mkdirSync(at.replace(/\/[^/]*$/, ''), { recursive: true });
		writeFileSync(at, text);
	}
	await press(page, 'Import');
	await dialog(page).locator('input[webkitdirectory]').setInputFiles(dir);
	await expect(notes(page)).toContainText('Hall');
	await expect(summary(page)).toHaveText('5 notes');

	await press(page, 'Back');
	await pick(page, file('House.zip', await zip(files)));
	await expect(summary(page)).toHaveText('5 notes');

	await press(page, 'Back');
	const data = await page.evaluateHandle(() => {
		const d = new DataTransfer();
		d.items.add(new File(['# One\n\nDropped here.'], 'Dropped.md'));
		return d;
	});
	await dialog(page)
		.getByRole('group', { name: 'Files to import' })
		.dispatchEvent('drop', { dataTransfer: data });
	await expect(summary(page)).toHaveText('1 note');
});

test('files that are broken or hostile are refused, and others can be chosen', async ({ page }) => {
	const wrong = await open(page);
	await press(page, 'Import');
	const alert = dialog(page).locator('p[role=alert]');
	const bad = [
		file('Letter.docx', await zip({ 'word/document.xml': '<a/>' })),
		file('Outside.zip', await zip({ '../../etc/one.md': '# One' })),
		file('Picture.png', 'x')
	];
	for (const f of bad) {
		await pick(page, f);
		await expect(alert, f.name).toHaveText(/\S/);
		await expect(dialog(page).getByRole('button', { name: 'Choose files' })).toBeVisible();
	}
	await axe(page, { structure: false });
	await pick(page, PAINT);
	await expect(summary(page)).toHaveText('1 note, 1 planned note');
	await expect(alert).toHaveCount(0);
	expect(wrong).toEqual([]);
});

test('200,000 words are read while the page answers', async ({ page }) => {
	const wrong = await open(page);
	await press(page, 'Import');
	const line = 'The tide had gone out in the night and left the harbor to the gulls. ';
	const long = Array.from({ length: 50 }, (_, i) =>
		file(`Long ${i + 1}.md`, `${line.repeat(10)}\n\n`.repeat(29))
	);
	await page.evaluate(() => void window.exchange.stalled());
	await pick(page, ...long);
	await expect(summary(page)).toHaveText('50 notes', { timeout: 20_000 });
	expect(await page.evaluate(() => window.exchange.stalled())).toBeLessThan(500);

	// Escape while the files are read closes the dialog, and nothing is made.
	await press(page, 'Back');
	await pick(page, ...long);
	await page.keyboard.press('Escape');
	await expect(dialog(page)).toBeHidden();
	await expect(page.locator('output')).toHaveText('');
	expect(wrong).toEqual([]);
});

test('on a phone the choices and the notes scroll as one, over the buttons', async ({ page }) => {
	await page.setViewportSize({ width: 375, height: 667 });
	await open(page);
	await press(page, 'Import');
	await axe(page, { structure: false });
	await pick(page, PAINT);
	await expect(summary(page)).toBeVisible();
	await axe(page, { structure: false });
	await expect(dialog(page).getByRole('button', { name: 'Import' })).toBeInViewport();
	const wide = await page.evaluate(() => document.querySelector('dialog form')!.scrollWidth);
	expect(wide).toBeLessThanOrEqual(375);
});
