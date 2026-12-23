import JSZip from 'jszip';
import { expect, test, type Page } from '@playwright/test';
import { axe } from '../../../../../e2e/axe';
import { file, open, pick, press, saved } from './helpers';

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Export The Tide Clerk' });
const frame = (page: Page) => page.frameLocator('dialog iframe');

test('an EPUB is shown a page at a time and saved', async ({ page }) => {
	const wrong = await open(page);
	await press(page, 'Export');
	await expect(dialog(page).getByRole('radio', { name: /^EPUB/ })).toBeFocused();
	await expect(frame(page).getByText('The Tide Clerk')).toBeVisible();
	await axe(page, { structure: false });

	const goTo = dialog(page).getByLabel('Go to');
	await goTo.selectOption({ label: 'Chapter One: The Missing Line' });
	await expect(frame(page).getByRole('heading', { name: /The Missing Line/ })).toBeVisible();
	await expect(dialog(page).getByText(/^1 of [2-9]$/)).toBeVisible();
	const shift = () =>
		page.evaluate(
			() =>
				document.querySelector<HTMLIFrameElement>('dialog iframe')!.contentDocument!.body.style
					.transform
		);
	expect(await shift()).toBe('translateX(0px)');
	// The arrow keys turn its pages, on into the next chapter and back to the end of this one.
	const next = dialog(page).getByRole('button', { name: 'Next page' });
	await next.focus();
	await page.keyboard.press('ArrowRight');
	await expect(dialog(page).getByText(/^2 of /)).toBeVisible();
	expect(await shift()).toBe('translateX(-480px)');
	await page.keyboard.press('ArrowLeft');
	await page.keyboard.press('ArrowLeft');
	await expect(goTo).not.toHaveValue(/chapter-1/);
	await page.keyboard.press('ArrowRight');
	await expect(dialog(page).getByText(/^1 of [2-9]$/)).toBeVisible();
	// Turned faster than its pages load, none of the turns is lost.
	for (let i = 0; i < 40; i++) await page.keyboard.press('ArrowRight');
	await expect(goTo.locator('option:checked')).toHaveText('Acknowledgments');
	await expect(next).toBeDisabled();
	await goTo.selectOption({ label: 'Chapter One: The Missing Line' });
	await expect(dialog(page).getByText(/^1 of [2-9]$/)).toBeVisible();

	// Each screen has its own size, and a larger one takes fewer pages for the same words.
	const pages = async () =>
		Number((await dialog(page).locator('.count').textContent())!.split(' of ')[1]);
	const reader = await pages();
	await dialog(page).getByText('Phone', { exact: true }).click();
	await expect(page.locator('dialog iframe')).toHaveAttribute('width', '360');
	await dialog(page).getByText('Tablet', { exact: true }).click();
	await expect.poll(pages).toBeLessThan(reader);

	const got = await saved(page, () => press(page, 'Export EPUB'));
	expect(got.name).toBe('The Tide Clerk.epub');
	const zip = await JSZip.loadAsync(got.bytes);
	expect(await zip.file('mimetype')!.async('string')).toBe('application/epub+zip');
	await expect(dialog(page).getByText('The file was downloaded.')).toBeVisible();
	await axe(page, { structure: false });
	await page.keyboard.press('Escape');
	await expect(dialog(page)).toBeHidden();
	await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeFocused();
	expect(wrong).toEqual([]);
});

test('every format downloads from the keyboard', async ({ page }) => {
	const wrong = await open(page);
	const files: [string, string][] = [
		['Word', 'docx'],
		['Standard manuscript', 'docx'],
		['Markdown', 'md'],
		['HTML', 'html'],
		['Plain text', 'txt']
	];
	for (const [name, ending] of files) {
		await press(page, 'Export');
		await dialog(page)
			.getByRole('radio', { name: new RegExp(`^${name}`) })
			.focus();
		await page.keyboard.press('Space');
		await expect(dialog(page).getByRole('button', { name: `Export ${name}` })).toBeEnabled();
		const got = await saved(page, async () => {
			await page.keyboard.press('Enter');
			// It has something to say first: no contact details were given.
			if (name === 'Standard manuscript') {
				await expect(dialog(page).getByText('has no contact details')).toBeVisible();
				await expect(dialog(page).getByRole('button', { name: 'Download' })).toBeFocused();
				await page.keyboard.press('Enter');
			}
		});
		expect(got.name).toMatch(new RegExp(`^The Tide Clerk.*\\.${ending}$`));
		expect(got.bytes.length).toBeGreaterThan(1000);
		if (ending === 'txt' || ending === 'md') {
			expect(got.bytes.toString()).toContain('Thanks to the gulls');
			expect(got.bytes.toString()).not.toContain('Never to be seen');
		}
		await expect(dialog(page).getByRole('button', { name: /^Download/ })).toBeFocused();
		await page.keyboard.press('Escape');
	}
	expect(wrong).toEqual([]);
});

test('chosen sections go alone, and the choices are there the next time', async ({ page }) => {
	await open(page);
	await press(page, 'Export the first chapter');
	const box = (name: string) => dialog(page).getByRole('checkbox', { name });
	await expect(box('1. The Missing Line')).toBeChecked();
	await expect(box('Morning 1')).toBeChecked();
	await expect(box('2. Chapter title 2')).not.toBeChecked();
	await expect(box('Cut chapter')).toHaveCount(0);
	await box('Evening 1').uncheck();
	await expect(box('1. The Missing Line')).toHaveJSProperty('indeterminate', true);
	await dialog(page)
		.getByRole('radio', { name: /^Plain text/ })
		.check();
	await dialog(page).getByText('More options').click();
	await dialog(page).getByLabel('Between scenes').fill('~');
	await axe(page, { structure: false });
	const text = (await saved(page, () => press(page, 'Export Plain text'))).bytes.toString();
	expect(text).toContain('0. The tide had gone out');
	expect(text).not.toContain('Chapter title 2');
	// In the contents, and where it begins.
	expect(text.match(/The Missing Line/g)).toHaveLength(2);
	await press(page, 'Close');

	await press(page, 'Export');
	await expect(dialog(page).getByRole('radio', { name: /^Plain text/ })).toBeChecked();
	await expect(box('Morning 1')).toBeChecked();
	await expect(box('Evening 1')).not.toBeChecked();
	await box('Morning 1').uncheck();
	await expect(dialog(page).getByRole('button', { name: 'Export Plain text' })).toBeDisabled();
});

test('a hostile book does nothing in the preview', async ({ page }) => {
	const wrong = await open(page);
	await press(page, 'Import');
	await pick(
		page,
		file(
			'Bad "onload=alert(1)" <b>.md',
			[
				'# One <script>alert(1)</script>',
				'<img src=x onerror=alert(2)> <iframe src="https://example.com/"></iframe>',
				'![far](https://example.com/track.png) [go](javascript:alert(3)) [out](https://example.com/)',
				'<style>@import url(https://example.com/x.css);</style></body></html><script>top.alert(4)</script>'
			].join('\n\n')
		)
	);
	await expect(page.getByText('What will be made')).toBeVisible();
	await page.getByLabel('Title').fill('</title><script>alert(5)</script>');
	await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
	await expect(page.locator('output')).toHaveText('imported');
	await press(page, 'Export');
	await expect(frame(page).locator('body')).toContainText('alert(5)');
	await page.getByLabel('Go to').selectOption({ index: 1 });
	await expect(frame(page).locator('body')).toContainText('One');
	const made = await page.evaluate(() => {
		const f = document.querySelector<HTMLIFrameElement>('dialog iframe')!;
		const d = f.contentDocument!;
		return {
			sandbox: f.getAttribute('sandbox'),
			bad: d.querySelectorAll('script, iframe, [onerror], [onload], a[href], link').length,
			sources: [...d.images].map((i) => i.src).filter((s) => !s.startsWith('blob:'))
		};
	});
	expect(made).toEqual({ sandbox: 'allow-same-origin', bad: 0, sources: [] });
	expect(wrong).toEqual([]);
});

test('on a phone the options and the preview take turns', async ({ page }) => {
	await page.setViewportSize({ width: 375, height: 667 });
	const wrong = await open(page);
	await press(page, 'Export');
	await expect(page.locator('dialog iframe')).toBeHidden();
	await axe(page, { structure: false });
	await dialog(page).getByText('Preview', { exact: true }).first().click();
	await expect(page.locator('dialog iframe')).toBeVisible();
	await expect(dialog(page).getByRole('radio', { name: /^Word/ })).toBeHidden();
	await axe(page, { structure: false });
	const fits = await page.evaluate(() => {
		const all = [...document.querySelectorAll('dialog button, dialog select, dialog .screen')];
		return all.every((e) => {
			const r = e.getBoundingClientRect();
			return r.left >= 0 && r.right <= innerWidth;
		});
	});
	expect(fits).toBe(true);
	expect(wrong).toEqual([]);
});

test('a book of 200,000 words exports while the page answers, and can be stopped', async ({
	page,
	browserName
}) => {
	const wrong = await open(page, 'words=200000');
	await press(page, 'Export');
	await dialog(page).getByRole('radio', { name: /^Word/ }).check();
	const go = dialog(page).getByRole('button', { name: 'Export Word' });
	await expect(go).toBeEnabled({ timeout: 20_000 });
	await page.evaluate(() => void window.exchange.stalled());
	await go.click();
	await press(page, 'Cancel');
	await expect(go).toBeEnabled();
	await expect(dialog(page).getByRole('radio', { name: /^Word/ })).toBeChecked();
	const began = Date.now();
	const got = await saved(page, () => go.click());
	const took = Date.now() - began;
	const stalled = await page.evaluate(() => window.exchange.stalled());
	console.log(
		`${browserName}: 200,000 words to Word in ${took} ms, longest stall ${Math.round(stalled)} ms`
	);
	expect(got.bytes.length).toBeGreaterThan(10_000);
	expect(took).toBeLessThan(20_000);
	expect(stalled).toBeLessThan(500);
	expect(wrong).toEqual([]);
});
