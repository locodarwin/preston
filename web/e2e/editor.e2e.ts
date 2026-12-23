import { expect, test, type Page } from '@playwright/test';
import { axe } from './axe';
import { apiCall, openNote, OWNER, pngBuffer } from './helpers';

test.use({ storageState: OWNER });

/** A notebook of its own with a subnotebook, and a note open. */
async function seed(page: Page) {
	await page.goto('/');
	const ws: string = (await apiCall(page, 'POST', '/notebooks', { name: `Editor ${Date.now()}` }))
		.body.id;
	const make = async (entity: string, body: unknown) =>
		(await apiCall(page, 'POST', `/notebooks/${ws}/${entity}`, body)).body.id as string;
	const subnotebook = await make('subnotebooks', { name: 'Garden' });
	const id = await openNote(page, ws, { subnotebook_id: subnotebook });
	return { ws, subnotebook, id };
}

const body = (page: Page) => page.getByLabel('Note', { exact: true });
const blocks = (page: Page) => page.getByRole('listbox', { name: 'Insert a block' });
const markdown = async (page: Page, ws: string) =>
	(await apiCall(page, 'GET', `/notebooks/${ws}/notes`)).body.items[0]?.body as string;

test.describe('the editor', () => {
	test('draws each heading level a step smaller than the one before', async ({ page }) => {
		const { ws, id } = await seed(page);
		await apiCall(page, 'PATCH', `/notebooks/${ws}/notes/${id}`, {
			body: ['# One', '', '## Two', '', '### Three', '', '#### Four', '', 'Text'].join('\n')
		});
		const size = (tag: string) =>
			body(page)
				.locator(tag)
				.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
		await expect(body(page).locator('h4')).toHaveText('Four');
		const [one, two, three, four] = [
			await size('h1'),
			await size('h2'),
			await size('h3'),
			await size('h4')
		];
		expect(one).toBeGreaterThan(two);
		expect(two).toBeGreaterThan(three);
		expect(three).toBeGreaterThan(four);
	});
	test.skip(({ isMobile }) => isMobile, 'the phone has its own checks');

	test('/ inserts checklists and tables, and the bar formats', async ({ page }) => {
		const { ws } = await seed(page);
		await body(page).click();

		// / at the start of a line opens the menu, which narrows as you type.
		await page.keyboard.type('/');
		await expect(blocks(page)).toBeVisible();
		await page.keyboard.type('check');
		await expect(blocks(page).getByRole('option')).toHaveText(['Checklist']);
		await page.keyboard.press('Enter');
		await expect(blocks(page)).toHaveCount(0);
		await page.keyboard.type('Buy seeds');
		const box = body(page).getByRole('checkbox', { name: 'Buy seeds' });
		await expect(box).not.toBeChecked();
		await box.check();

		// Escape closes the menu and leaves the / as typed.
		await page.keyboard.press('Control+End');
		await page.keyboard.press('Enter');
		await page.keyboard.press('Enter');
		await page.keyboard.type('/');
		await expect(blocks(page)).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(blocks(page)).toHaveCount(0);
		await page.keyboard.press('Backspace');

		// A table, its header row first.
		await page.keyboard.type('/table');
		await page.keyboard.press('Enter');
		await page.keyboard.type('Bed');
		await page.keyboard.press('Tab');
		await page.keyboard.type('Size');
		await expect(body(page).getByRole('columnheader', { name: 'Size' })).toBeVisible();

		// Selecting text brings the bar; Bold says it is on.
		await page.keyboard.press('Shift+Home');
		const bar = page.getByRole('toolbar', { name: 'Formatting' });
		await expect(bar).toBeVisible();
		await expect(bar.getByRole('button', { name: 'Add a row' })).toBeVisible();
		await bar.getByRole('button', { name: 'Bold' }).click();
		await expect(bar.getByRole('button', { name: 'Bold' })).toHaveAttribute('aria-pressed', 'true');
		await expect(body(page).locator('th strong')).toHaveText('Size');

		// Alt+F10 reaches the bar from the text, and Escape goes back.
		await page.keyboard.press('Alt+F10');
		await expect(bar.getByRole('button', { name: 'Bold' })).toBeFocused();
		await page.keyboard.press('ArrowRight');
		await expect(bar.getByRole('button', { name: 'Italic' })).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(body(page)).toBeFocused();
		// Escape put the bar away, words still selected; other words bring it back.
		await expect(bar).toBeHidden();
		const header = (name: string) => body(page).getByRole('columnheader', { name });
		await header('Bed').dblclick();
		await expect(bar).toBeVisible();
		// Escape in the text puts it away too, and leaves the caret.
		await page.keyboard.press('Escape');
		await expect(bar).toBeHidden();
		// A short list goes with the bar when nothing is selected, even in a table.
		await header('Size').dblclick();
		await bar.getByRole('button', { name: 'Size' }).click();
		await expect(bar.getByRole('button', { name: 'Small' })).toBeVisible();
		await header('Bed').click();
		await expect(bar).toBeHidden();
		await header('Bed').dblclick();
		await expect(bar.getByRole('button', { name: 'Bold' })).toBeVisible();
		await expect(bar.getByRole('button', { name: 'Small' })).toHaveCount(0);

		// The server keeps it all as Markdown.
		await expect.poll(() => markdown(page, ws)).toContain('- [x] Buy seeds');
		await expect.poll(() => markdown(page, ws)).toContain('| Bed | **Size** |');
		// Away from the text, the bar goes.
		await page.getByRole('heading', { level: 1 }).click();
		await expect(bar).toBeHidden();
		await axe(page);
	});

	test('a note shows as Markdown, and holds boxes', async ({ page }) => {
		const { ws } = await seed(page);
		await body(page).click();
		await page.keyboard.type('/tip');
		await page.keyboard.press('Enter');
		await page.keyboard.type('Water in the morning.');
		await expect(body(page).getByRole('note', { name: 'Tip' })).toContainText(
			'Water in the morning.'
		);

		// The Markdown view edits the note as text.
		await page.getByRole('button', { name: 'Markdown' }).click();
		const source = page.getByLabel('Note as Markdown');
		await expect(source).toHaveValue('> [!TIP]\n> Water in the morning.');
		await source.fill('> [!WARNING]\n> Frost tonight.');
		await page.getByRole('button', { name: 'Markdown' }).click();
		await expect(body(page).getByRole('note', { name: 'Warning' })).toContainText('Frost tonight.');
		await expect.poll(() => markdown(page, ws)).toBe('> [!WARNING]\n> Frost tonight.');
	});

	test('a note takes an image uploaded to it', async ({ page }) => {
		const { ws, subnotebook } = await seed(page);
		await page.goto(`/subnotebooks/${subnotebook}?ws=${ws}`);
		await body(page).click();
		await page.keyboard.type('Plan:');
		await page.keyboard.press('Enter');
		await page.keyboard.type('/ima');
		await page.keyboard.press('Enter');
		const picker = page.getByRole('dialog', { name: 'Insert an image' });
		await expect(picker).toBeVisible();
		await expect(picker).toContainText('This note has no images yet');
		await axe(page);
		await picker.getByLabel('Upload an image').setInputFiles({
			name: 'north-bed.png',
			mimeType: 'image/png',
			buffer: pngBuffer(120, 80)
		});
		await expect(picker).toBeHidden();
		const img = body(page).getByRole('img', { name: 'north-bed' });
		await expect(img).toBeVisible();
		await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(120);

		// The file is the note's, and the note's Markdown points at it.
		// It shows before it is there.
		const list = async (): Promise<{ id: string; filename: string }[]> =>
			(await apiCall(page, 'GET', `/notebooks/${ws}/note-attachments`)).body.items;
		await expect.poll(async () => (await list()).map((f) => f.filename)).toEqual(['north-bed.png']);
		const files = await list();
		await expect
			.poll(async () => (await apiCall(page, 'GET', `/notebooks/${ws}/notes`)).body.items[0].body)
			.toContain(`![north-bed](/api/v1/notebooks/${ws}/attachments/${files[0].id}/file)`);
	});

	test('the image dialog takes images dropped on it', async ({ page }) => {
		const { ws, subnotebook } = await seed(page);
		await page.goto(`/subnotebooks/${subnotebook}?ws=${ws}`);
		await body(page).click();
		await page.keyboard.type('/ima');
		await page.keyboard.press('Enter');
		const picker = page.getByRole('dialog', { name: 'Insert an image' });
		await expect(picker).toContainText('Upload one or drop it here');

		const dropped = (files: { name: string; type: string; data: string }[]) =>
			page.evaluateHandle((list) => {
				const dt = new DataTransfer();
				for (const f of list) {
					const bytes = Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0));
					dt.items.add(new File([bytes], f.name, { type: f.type }));
				}
				return dt;
			}, files);

		// Something that isn't an image is refused, and the dialog stays.
		const text = await dropped([
			{ name: 'notes.txt', type: 'text/plain', data: Buffer.from('hello').toString('base64') }
		]);
		await picker.dispatchEvent('dragenter', { dataTransfer: text });
		await expect(picker.getByText('Drop to put it in the note')).toBeVisible();
		await picker.dispatchEvent('drop', { dataTransfer: text });
		await expect(
			page.getByText('Images can be PNG, JPEG, GIF, WebP or SVG.').first()
		).toBeVisible();
		await expect(picker).toBeVisible();
		await expect(picker.getByText('Drop to put it in the note')).toBeHidden();

		// Two images dropped at once both go in, in order.
		const two = await dropped([
			{ name: 'east-bed.png', type: 'image/png', data: pngBuffer(90, 60).toString('base64') },
			{ name: 'west-bed.png', type: 'image/png', data: pngBuffer(60, 90).toString('base64') }
		]);
		await picker.dispatchEvent('dragenter', { dataTransfer: two });
		await picker.dispatchEvent('drop', { dataTransfer: two });
		await expect(picker).toBeHidden();
		await expect(body(page).getByRole('img', { name: 'east-bed' })).toBeVisible();
		await expect(body(page).getByRole('img', { name: 'west-bed' })).toBeVisible();
		await expect
			.poll(async () => {
				const md: string = (await apiCall(page, 'GET', `/notebooks/${ws}/notes`)).body.items[0]
					.body;
				return (
					md.indexOf('![east-bed]') >= 0 && md.indexOf('![east-bed]') < md.indexOf('![west-bed]')
				);
			})
			.toBe(true);
	});
});

test('on a phone, a note takes an image from the row above the keyboard', async ({
	page,
	isMobile
}) => {
	test.skip(!isMobile, 'the image from the / menu is tried at the desktop width');
	const { ws } = await seed(page);
	await body(page).tap();
	await page.keyboard.type('Plan:');
	await page
		.getByRole('toolbar', { name: 'Format and insert' })
		.getByRole('button', { name: 'Image or SVG file' })
		.tap();
	const picker = page.getByRole('dialog', { name: 'Insert an image' });
	await picker.getByLabel('Upload an image').setInputFiles({
		name: 'north-bed.png',
		mimeType: 'image/png',
		buffer: pngBuffer(120, 80)
	});
	await expect(picker).toBeHidden();
	const img = body(page).getByRole('img', { name: 'north-bed' });
	await expect(img).toBeVisible();
	await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(120);
	await expect.poll(() => markdown(page, ws)).toMatch(/^Plan:[^]*!\[north-bed\]\(/);
	await page.reload();
	await expect(body(page)).toContainText('Plan:');
	await expect(img).toBeVisible();
});
