// The Markdown folder's dialog, with a stand-in for the desktop app; and that
// nothing shown in a frame can reach the app.
import { expect, test, type Page } from '@playwright/test';
import { axe } from '../../../../../e2e/axe';
import { file, open, pick, press } from './helpers';

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Markdown folder' });
const box = (page: Page) =>
	dialog(page).getByRole('checkbox', { name: 'Keep a copy of The Tide Clerk on this computer' });
const files = (page: Page) => page.evaluate(() => Object.keys(window.exchange.folder()));

test('in a place on this computer it is on, follows the book, and can be turned off', async ({
	page
}) => {
	const wrong = await open(page, 'desktop=local');
	await expect.poll(() => files(page)).toContain('Manuscript/02 The Missing Line/01 Morning 1.md');
	await press(page, 'Markdown folder');
	await expect(box(page)).toBeChecked();
	await expect(dialog(page)).toContainText('/home/wren/Documents/Preston/The Tide Clerk');
	await expect(dialog(page)).not.toContainText('If your access');
	await axe(page, { structure: false });
	await press(page, 'Show folder');
	await expect
		.poll(() => page.evaluate(() => window.exchange.asked()))
		.toContain('desktop_folder_show');
	await page.evaluate(() => window.exchange.change('The Found Line'));
	await expect.poll(() => files(page)).toContain('Manuscript/02 The Found Line/01 Morning 1.md');
	expect((await files(page)).join()).not.toContain('Missing');

	await box(page).press('Space');
	await expect(box(page)).not.toBeChecked();
	await page.evaluate(() => window.exchange.change('Never written'));
	await page.waitForTimeout(600);
	expect((await files(page)).join()).toContain('The Found Line');
	await press(page, 'Done');
	await expect(dialog(page)).toBeHidden();
	await expect(page.getByRole('button', { name: 'Markdown folder' })).toBeFocused();
	expect(wrong).toEqual([]);
});

test('for a server it starts off, and says that the copy stays', async ({ page }) => {
	await open(page, 'desktop=server');
	await press(page, 'Markdown folder');
	await expect(box(page)).not.toBeChecked();
	await expect(dialog(page)).toContainText(
		'If your access to this project ends, the copy stays on this computer.'
	);
	await page.waitForTimeout(400);
	expect(await files(page)).toEqual([]);
	await box(page).check();
	await expect.poll(async () => (await files(page)).length).toBeGreaterThan(5);
});

test('a server the person said no to can’t be turned on from its pages', async ({ page }) => {
	await open(page, 'desktop=refused');
	await press(page, 'Markdown folder');
	await box(page).click();
	await expect(box(page)).not.toBeChecked();
	await expect(box(page)).toBeDisabled();
	await expect(dialog(page)).toContainText('You chose not to keep copies from this server.');
	expect(await files(page)).toEqual([]);
});

test('a folder somebody deleted is said once, and written again when asked', async ({ page }) => {
	await open(page, 'desktop=local');
	await expect.poll(async () => (await files(page)).length).toBeGreaterThan(5);
	await page.evaluate(() => {
		window.exchange.remove();
		return window.exchange.change('Another');
	});
	await expect(page.getByText('was deleted, so Preston no longer writes it.')).toBeVisible();
	await press(page, 'Markdown folder');
	await expect(dialog(page)).toContainText('The folder was deleted, so nothing is written.');
	await dialog(page).getByRole('button', { name: 'Write it again' }).click();
	await expect.poll(async () => (await files(page)).join()).toContain('02 Another/');
});

// The desktop app on Linux can't tell a frame from the window, so what a book
// says must run no script in one, whatever is in it (docs/markdown-folder.md).
test('nothing in the preview’s frame can ask the desktop app for anything', async ({ page }) => {
	await open(page, 'desktop=local');
	const call = "top.__TAURI_INTERNALS__.invoke('from-a-frame')";
	await press(page, 'Import');
	await pick(
		page,
		file(
			'Bad.md',
			`# One <script>${call}</script>\n\n<img src=x onerror="${call}"> [go](javascript:${call})\n\n<svg onload="${call}"></svg>`
		)
	);
	await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
	await expect(page.locator('output')).toHaveText('imported');
	await press(page, 'Export');
	const frame = page.frameLocator('dialog iframe');
	await expect(frame.locator('body')).toContainText('Bad');
	// And were something hostile to get past all that writes the preview, it still runs nothing.
	const sandbox = await page.evaluate((call) => {
		const f = document.querySelector<HTMLIFrameElement>('dialog iframe')!;
		const d = f.contentDocument!;
		const script = d.createElement('script');
		script.textContent = call;
		const picture = d.createElement('img');
		picture.setAttribute('onerror', call);
		picture.src = 'data:,';
		const inner = d.createElement('iframe');
		inner.srcdoc = `<script>${call}</script>`;
		d.body.append(script, picture, inner);
		return f.getAttribute('sandbox');
	}, call);
	await page.waitForTimeout(500);
	expect(sandbox).toBe('allow-same-origin');
	const asked = await page.evaluate(() => window.exchange.asked());
	expect(asked).toContain('desktop_folder_list');
	expect(asked).not.toContain('from-a-frame');
});
