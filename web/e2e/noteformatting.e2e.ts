// A note's formatting beyond Markdown: highlights and
// fonts from the formatting bar, columns and a foldable section from the `/`
// menu, and the note's own font and size from its menu, each kept as the
// Markdown the page is saved in.
import { expect, test, type Page } from '@playwright/test';
import { axe } from './axe';
import { apiCall, openNote, OWNER, pngBuffer } from './helpers';

test.use({ storageState: OWNER });

async function seed(page: Page) {
	await page.goto('/');
	const ws: string = (await apiCall(page, 'POST', '/notebooks', { name: `Format ${Date.now()}` }))
		.body.id;
	const make = async (entity: string, body: unknown) =>
		(await apiCall(page, 'POST', `/notebooks/${ws}/${entity}`, body)).body.id as string;
	const subnotebook = await make('subnotebooks', { type: 'novel', name: 'Garden' });
	return { ws, subnotebook };
}

const body = (page: Page) => page.getByLabel('Note', { exact: true });
const bar = (page: Page) => page.getByRole('toolbar', { name: 'Formatting' });

/**
 * Selects the line the caret is on. A selection made within a few
 * milliseconds of typing on a new page can be missed: the editor's own
 * cursor update lands before the browser reports the selection, and the
 * next redraw puts the caret back. Only a test is that quick; it tries again.
 */
async function selectLine(page: Page) {
	await expect(async () => {
		await page.keyboard.press('End');
		await page.keyboard.press('Shift+Home');
		await expect(bar(page)).toBeVisible({ timeout: 1000 });
	}).toPass();
}

test.describe('formatting beyond Markdown', () => {
	test.skip(({ isMobile }) => isMobile, 'the formatting bar is tried at the desktop width');

	test('highlights, fonts, columns, folds and the page type', async ({ page }) => {
		const { ws } = await seed(page);
		await openNote(page, ws);
		await body(page).click();

		// A highlight and a font, from the formatting bar.
		await page.keyboard.type('After the last frost');
		await selectLine(page);
		await bar(page).getByRole('button', { name: 'Highlight' }).click();
		await bar(page).getByRole('button', { name: 'Green' }).click();
		await expect(body(page).locator('mark[data-color="green"]')).toHaveText('After the last frost');
		await bar(page).getByRole('button', { name: 'Font' }).click();
		await bar(page).getByRole('button', { name: 'Source Serif' }).click();
		await expect(body(page).locator('span[data-font="source-serif"]')).toHaveText(
			'After the last frost'
		);
		// The bar goes once the editor has the caret at the end, and not before.
		await expect(body(page)).toBeFocused();
		await page.keyboard.press('End');
		await expect(bar(page)).toBeHidden();
		await page.keyboard.press('Enter');

		// A foldable section: Enter in its title goes under it.
		await page.keyboard.type('/fold');
		await page.keyboard.press('Enter');
		await page.keyboard.type('Soil mix');
		await page.keyboard.press('Enter');
		await page.keyboard.type('A third compost.');
		const fold = body(page).locator('.fold');
		await expect(fold.locator('.fold-title')).toHaveText('Soil mix');
		const toggle = fold.getByRole('button', { name: 'Close Soil mix' });
		await toggle.click();
		await expect(fold.getByText('A third compost.')).toBeHidden();
		await fold.getByRole('button', { name: 'Open Soil mix' }).click();
		await expect(fold.getByText('A third compost.')).toBeVisible();

		// Columns, side by side, after it.
		await page.keyboard.press('ArrowDown');
		await page.keyboard.press('ArrowDown');
		await page.keyboard.type('/two');
		await page.keyboard.press('Enter');
		await page.keyboard.type('Sun all day');
		await body(page).locator('.column').nth(1).click();
		await page.keyboard.type('Part shade');
		const columns = body(page).locator('.columns');
		await expect(columns.locator('.column')).toHaveCount(2);
		await expect(columns.locator('.column').nth(1)).toHaveText('Part shade');

		// The note's own font and size, from its menu.
		await page.getByRole('button', { name: 'More for this note' }).click();
		await page.getByRole('button', { name: 'Font and size' }).click();
		const type = page.getByRole('dialog', { name: 'Font and size' });
		await type.getByLabel('Font').selectOption('nunito');
		await type.getByRole('radio', { name: 'Large' }).check();
		await type.getByRole('button', { name: 'Done' }).click();
		await expect(page.locator('.notes .doc.paper')).toHaveAttribute('style', /--doc-size: 1.15/);

		await axe(page);
		if (process.env.LOOK)
			await page.screenshot({ path: `${process.env.LOOK}/page.png`, fullPage: true });

		// All of it is the note's Markdown.
		await page.getByRole('button', { name: 'Markdown' }).click();
		const md = page.getByLabel('Note as Markdown');
		await expect(md).toHaveValue(/<!-- preston:page font=nunito size=large -->/);
		await expect(md).toHaveValue(
			/<mark data-color="green"><span data-font="source-serif">After the last frost<\/span><\/mark>|<span data-font="source-serif"><mark data-color="green">After the last frost<\/mark><\/span>/
		);
		await expect(md).toHaveValue(/<details open>\n<summary>Soil mix<\/summary>/);
		await expect(md).toHaveValue(
			/<!-- preston:columns -->[\s\S]*Sun all day[\s\S]*<!-- preston:column -->[\s\S]*Part shade[\s\S]*<!-- preston:end -->/
		);
	});

	test("from the keyboard, Escape goes back to a short list's button, and Select all stays put", async ({
		page
	}) => {
		const { ws } = await seed(page);
		await openNote(page, ws);
		await body(page).click();
		await page.keyboard.type('Plant the beans');
		await selectLine(page);
		const selected = () => page.evaluate(() => document.getSelection()?.toString() ?? '');
		await expect.poll(selected).toBe('Plant the beans');
		await page.keyboard.press('Alt+F10');
		await expect(bar(page).getByRole('button').first()).toBeFocused();

		// Highlight's colors: Escape goes back to Highlight, not to the page.
		const highlight = bar(page).getByRole('button', { name: 'Highlight' });
		await page.keyboard.press('End');
		while (!(await highlight.evaluate((b) => b === document.activeElement)))
			await page.keyboard.press('ArrowLeft');
		await page.keyboard.press('Enter');
		await expect(bar(page).getByRole('button', { name: 'Green' })).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(highlight).toBeFocused();

		// The sizes: Select all keeps to the bar, and Escape goes back to Size.
		const size = bar(page).getByRole('button', { name: 'Size', exact: true });
		await page.keyboard.press('ArrowLeft');
		await expect(size).toBeFocused();
		await page.keyboard.press('Enter');
		const normal = bar(page).getByRole('button', { name: 'Normal' });
		await expect(normal).toBeFocused();
		await page.keyboard.press('ControlOrMeta+a');
		await expect(normal).toBeFocused();
		expect(await selected()).toBe('Plant the beans');
		await page.keyboard.press('Escape');
		await expect(size).toBeFocused();
		// And from the tools, Escape goes back to the words.
		await page.keyboard.press('Escape');
		await expect(body(page)).toBeFocused();
	});

	test('the / menu keeps the chosen block in view as the arrows move', async ({ page }) => {
		const { ws } = await seed(page);
		await openNote(page, ws);
		await body(page).click();
		await page.keyboard.type('Beds');
		await page.keyboard.press('Enter');
		await page.keyboard.type('/');
		const menu = page.getByRole('listbox', { name: 'Insert a block' });
		const options = menu.getByRole('option');
		await expect(options.first()).toBeInViewport();
		// Up from the first goes round to the last, below the menu's edge.
		await page.keyboard.press('ArrowUp');
		await expect(options.last()).toHaveAttribute('aria-selected', 'true');
		await expect(options.last()).toBeInViewport();
		await expect(options.first()).not.toBeInViewport();
		await page.keyboard.press('ArrowDown');
		await expect(options.first()).toBeInViewport();
	});

	test("the / menu's choice stays put while a new note's first words save", async ({ page }) => {
		const { ws } = await seed(page);
		await openNote(page, ws);
		await body(page).click();
		await page.keyboard.type('Beds');
		await page.keyboard.press('Enter');
		await page.keyboard.type('/');
		const options = page.getByRole('listbox', { name: 'Insert a block' }).getByRole('option');
		await page.keyboard.press('ArrowDown');
		await page.keyboard.press('ArrowDown');
		await expect(options.nth(2)).toHaveAttribute('aria-selected', 'true');
		// The saved page coming back redraws the editor, which used to send
		// the choice back to the top.
		await expect
			.poll(async () => (await apiCall(page, 'GET', `/notebooks/${ws}/pages`)).body.items[0]?.body)
			.toMatch(/Beds/);
		await page.waitForTimeout(1000); // for it to reach this page
		await expect(page.locator('.notes .tiptap')).toHaveAttribute(
			'aria-activedescendant',
			(await options.nth(2).getAttribute('id'))!
		);
		await expect(options.nth(2)).toHaveAttribute('aria-selected', 'true');
		await page.keyboard.press('Enter');
		await expect(options.first()).not.toBeAttached();
	});

	test("an image takes a size, a side and a caption, kept in the note's Markdown", async ({
		page
	}) => {
		const { ws } = await seed(page);
		await openNote(page, ws);
		await body(page).click();
		await page.keyboard.type('/ima');
		await page.keyboard.press('Enter');
		await page
			.getByRole('dialog', { name: 'Insert an image' })
			.getByLabel('Upload an image')
			.setInputFiles({ name: 'beds.png', mimeType: 'image/png', buffer: pngBuffer(120, 80) });
		const img = body(page).getByRole('img', { name: 'beds' });
		await expect(img).toBeVisible();
		await img.click();
		const imageSize = bar(page).getByRole('button', { name: 'Image size' });
		await imageSize.click();
		// Escape from its sizes goes back to Image size.
		await expect(
			bar(page).getByRole('group', { name: 'Image size' }).locator(':focus')
		).toHaveCount(1);
		await page.keyboard.press('Escape');
		await expect(imageSize).toBeFocused();
		await page.keyboard.press('Enter');
		await bar(page).getByRole('button', { name: 'Half' }).click();
		await img.click();
		await bar(page).getByRole('button', { name: 'Where it sits' }).click();
		await bar(page).getByRole('button', { name: 'On the right' }).click();
		await img.click();
		await bar(page).getByRole('button', { name: 'Caption' }).click();
		await bar(page).getByLabel('Caption').fill('The three beds');
		await bar(page).getByRole('button', { name: 'Apply' }).click();
		const figure = body(page).locator('.doc-image');
		await expect(figure).toHaveAttribute('data-size', '50');
		await expect(figure).toHaveAttribute('data-side', 'right');
		await expect(figure.locator('.doc-image-caption')).toHaveText('The three beds');
		await expect
			.poll(async () => (await apiCall(page, 'GET', `/notebooks/${ws}/pages`)).body.items[0].body)
			.toMatch(/!\[beds\]\([^)]+\)<!-- preston:image 50 right -->\n\*The three beds\*/);
	});

	test('an image put in a new page waits for the page to reach the server', async ({ page }) => {
		const { ws, subnotebook } = await seed(page);
		// The page is made on this visit, and its bible with it: their rows are slow to send.
		await page.route('**/api/v1/notebooks/*/sync/push', async (route) => {
			await new Promise((done) => setTimeout(done, 1500));
			await route.continue();
		});
		await page.goto(`/subnotebooks/${subnotebook}?ws=${ws}&tab=bible`);
		await page.getByRole('button', { name: 'New note', exact: true }).first().click();
		await page.getByRole('button', { name: 'Create note' }).click();
		await body(page).click();
		await page.keyboard.type('/ima');
		await page.keyboard.press('Enter');
		await page
			.getByRole('dialog', { name: 'Insert an image' })
			.getByLabel('Upload an image')
			.setInputFiles({ name: 'beds.png', mimeType: 'image/png', buffer: pngBuffer(120, 80) });
		await expect(body(page).getByRole('img', { name: 'beds' })).toBeVisible();
		await expect(page.getByText('No such page.')).toHaveCount(0);
	});
});
