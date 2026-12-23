import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { axe } from '../../../../../e2e/axe';
import { file, open, pick, press, zip } from './helpers';

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Import a book' });
const sections = (page: Page) => dialog(page).getByRole('group', { name: 'Sections' });
const summary = (page: Page) => dialog(page).locator('.summary');
const LOW_WATER = file(
	'Low Water.md',
	'# Ebb\n\n## The harbor\n\nThe tide was out.\n\n* * *\n\nThe boat had a name.\n\n## The lamp\n\nIt was lit.\n\n# Flow\n\n## Return\n\nBack again.\n'
);

test('a file is looked over, divided another way, imported and taken back', async ({ page }) => {
	const wrong = await open(page);
	await press(page, 'Import');
	await axe(page, { structure: false });
	await pick(page, LOW_WATER);
	await expect(summary(page)).toHaveText('2 parts, 3 chapters, 2 scenes, 14 words');
	await expect(sections(page).getByText('The boat had a name.')).toBeVisible();
	await expect(dialog(page).getByRole('button', { name: 'Import' })).toBeFocused();
	await axe(page, { structure: false });

	await dialog(page)
		.getByText(/^Scenes at breaks/)
		.click();
	await expect(summary(page)).toHaveText(/^2 parts, 3 chapters, 1\d words$/);
	await dialog(page).getByLabel('Parts begin at').selectOption({ label: 'No headings' });
	await expect(summary(page)).not.toContainText('part');
	await dialog(page).getByLabel('Parts begin at').selectOption({ label: 'Heading 1 (2)' });
	await dialog(page)
		.getByText(/^Scenes at breaks/)
		.click();
	await expect(summary(page)).toHaveText('2 parts, 3 chapters, 2 scenes, 14 words');

	await expect(dialog(page).getByLabel('Title')).toHaveValue('Low Water');
	await dialog(page).getByLabel('Title').press('Enter');
	await expect(dialog(page)).toBeHidden();
	const projects = page.getByRole('list', { name: 'Projects' });
	await expect(projects).toContainText('Low Water: 7 sections');
	const read = await page.evaluate(() => window.exchange.read('Low Water'));
	expect(read.map((s) => s.title)).toEqual(['Ebb', 'Flow']);
	expect(JSON.stringify(read)).toContain('The boat had a name.');
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect(projects).not.toContainText('Low Water');
	expect(wrong).toEqual([]);
});

test('a book is added to a project before its last pages', async ({ page }) => {
	const wrong = await open(page);
	await press(page, 'Import into the project');
	await pick(page, LOW_WATER);
	await expect(dialog(page).getByLabel('Import into')).toHaveValue(/.+/);
	await expect(dialog(page).getByLabel('Title')).toHaveCount(0);
	await dialog(page).getByRole('button', { name: 'Import' }).click();
	const projects = page.getByRole('list', { name: 'Projects' });
	await expect(projects).toContainText('The Tide Clerk: 19 sections');
	const titles = await page.evaluate(async () =>
		(await window.exchange.read('The Tide Clerk')).map((s) => s.title || s.role)
	);
	expect(titles.slice(-3)).toEqual(['Ebb', 'Flow', 'acknowledgments']);
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect(projects).toContainText('The Tide Clerk: 12 sections');
	expect(wrong).toEqual([]);
});

test('a folder, a zip and dropped files are read', async ({ page }, info) => {
	await open(page);
	const files = {
		'Low Water/01 Ebb/01 Harbor.md': 'The tide was out.',
		'Low Water/01 Ebb/02 Lamp.md': 'It was lit.',
		'Low Water/02 Flow/01 Return.md': 'Back again.'
	};
	const dir = info.outputPath('Low Water');
	for (const [path, text] of Object.entries(files)) {
		const at = info.outputPath(path);
		mkdirSync(at.replace(/\/[^/]*$/, ''), { recursive: true });
		writeFileSync(at, text);
	}
	await press(page, 'Import');
	await dialog(page).locator('input[webkitdirectory]').setInputFiles(dir);
	await expect(sections(page)).toContainText('Harbor');
	const whole = await summary(page).textContent();
	expect(whole).toContain('9 words');
	await expect(dialog(page).getByLabel('Title')).toHaveValue('Low Water');

	await press(page, 'Back');
	await pick(page, file('Low Water.zip', await zip(files)));
	await expect(summary(page)).toHaveText(whole!);

	await press(page, 'Back');
	const data = await page.evaluateHandle(() => {
		const d = new DataTransfer();
		d.items.add(new File(['# One\n\nDropped here.'], 'Dropped.md'));
		return d;
	});
	await dialog(page)
		.getByRole('group', { name: 'Files to import' })
		.dispatchEvent('drop', { dataTransfer: data });
	await expect(summary(page)).toContainText('1 chapter, 2 words');
});

test('files that are broken or hostile are refused, and others can be chosen', async ({ page }) => {
	const wrong = await open(page);
	await press(page, 'Import');
	const alert = dialog(page).locator('p[role=alert]');
	const bomb = new Uint8Array(60 << 20);
	const bad = [
		file('Broken.docx', 'This is no Word file'),
		file('Outside.zip', await zip({ '../../etc/one.md': '# One' })),
		file('Bomb.docx', await zip({ '[Content_Types].xml': '<a/>', 'word/document.xml': bomb })),
		file(
			'Entities.docx',
			await zip({
				'[Content_Types].xml': '<a/>',
				'word/document.xml':
					'<!DOCTYPE d [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;">]><w:document>&b;</w:document>'
			})
		)
	];
	for (const f of bad) {
		await pick(page, f);
		await expect(alert, f.name).toHaveText(/\S/);
		await expect(dialog(page).getByRole('button', { name: 'Choose files' })).toBeVisible();
	}
	await axe(page, { structure: false });
	await pick(page, LOW_WATER);
	await expect(summary(page)).toContainText('2 parts');
	await expect(alert).toHaveCount(0);
	expect(wrong).toEqual([]);
});

test('a book of 200,000 words is imported while the page answers', async ({
	page,
	browserName
}) => {
	const wrong = await open(page);
	await press(page, 'Import');
	const line = 'The tide had gone out in the night and left the harbor to the gulls. ';
	const text = Array.from(
		{ length: 50 },
		(_, c) => `# Chapter ${c + 1}\n\n${`${line.repeat(10)}\n\n`.repeat(29)}`
	).join('');
	const long = file('Long.md', text);
	await pick(page, long);
	await expect(summary(page)).toHaveText(/^50 chapters, 2\d\d,\d{3} words$/, { timeout: 20_000 });
	await page.evaluate(() => void window.exchange.stalled());
	const began = Date.now();
	await dialog(page).getByRole('button', { name: 'Import' }).click();
	await expect(page.getByRole('list', { name: 'Projects' })).toContainText('Long: 50 sections', {
		timeout: 20_000
	});
	const took = Date.now() - began;
	const stalled = await page.evaluate(() => window.exchange.stalled());
	console.log(
		`${browserName}: 200,000 words saved in ${took} ms, longest stall ${Math.round(stalled)} ms`
	);
	expect(stalled).toBeLessThan(500);

	// Escape while the files are read closes the dialog, and nothing is made.
	await press(page, 'Import');
	await pick(page, long);
	await page.keyboard.press('Escape');
	await expect(dialog(page)).toBeHidden();
	await expect(page.getByRole('list', { name: 'Projects' }).getByRole('listitem')).toHaveCount(2);
	expect(wrong).toEqual([]);
});

test('a wiki goes into the bible, with its planned pages listed', async ({ page }) => {
	const wrong = await open(page);
	const wiki = await zip({
		'data/pages/start.txt': '====== Harbor wiki ======\n\nSee [[people:anna]] and [[people:ben]].',
		'data/pages/people/anna.txt': '====== Anna ======\n\nKeeps the lamp.',
		'data/pages/wiki/syntax.txt': '====== Formatting Syntax ======\n\nHelp.'
	});
	await press(page, 'Import into the compendium');
	const bible = page.getByRole('dialog', { name: 'Import into the compendium' });
	await pick(page, file('wiki.zip', wiki));
	await expect(bible.locator('.summary')).toContainText('1 planned page');
	await expect(bible.getByRole('group', { name: 'Pages' })).toContainText('Anna');
	await expect(bible.getByRole('group', { name: 'Pages' })).not.toContainText('Formatting');
	await bible.getByText('Planned pages (1)').click();
	await expect(bible.getByRole('listitem').filter({ hasText: 'ben' })).toBeVisible();
	await axe(page, { structure: false });
	await bible.getByRole('button', { name: 'Import' }).click();
	await bible.getByRole('button', { name: 'Cancel' }).click();
	await expect(bible.getByRole('button', { name: 'Import' })).toBeEnabled();
	await expect(page.locator('output')).toHaveText('');
	await bible.getByRole('button', { name: 'Import' }).click();
	await expect(page.locator('output')).toContainText('bible: ');
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect(page.locator('output')).toHaveText('bible: undone');
	expect(wrong).toEqual([]);
});

test('on a phone the choices and the outline scroll as one, over the buttons', async ({ page }) => {
	await page.setViewportSize({ width: 375, height: 667 });
	await open(page);
	await press(page, 'Import');
	await axe(page, { structure: false });
	await pick(page, LOW_WATER);
	await expect(summary(page)).toBeVisible();
	await axe(page, { structure: false });
	await sections(page).getByText('Return').scrollIntoViewIfNeeded();
	await expect(sections(page).getByText('Return')).toBeInViewport();
	await expect(dialog(page).getByRole('button', { name: 'Import' })).toBeInViewport();
	const wide = await page.evaluate(() => document.querySelector('dialog form')!.scrollWidth);
	expect(wide).toBeLessThanOrEqual(375);
});
