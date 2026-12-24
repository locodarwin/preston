// A table sorted by a column and added up, and math in a line and on its own.
import { expect, test, type Page } from './test';
import { apiCall, makeNote, noteAt, OWNER } from './helpers';

test.use({ storageState: OWNER });
const body = (page: Page) => page.getByLabel('Note', { exact: true });
async function opened(page: Page, text: string) {
	await page.goto('/');
	const name = `Tables ${Date.now()}`;
	const ws: string = (await apiCall(page, 'POST', '/notebooks', { name })).body.id;
	const id = await makeNote(page, ws, { title: 'Harbor', body: text });
	await page.goto(noteAt(ws, id));
	await expect(body(page)).toContainText('End');
	return async () =>
		(await apiCall(page, 'GET', `/notebooks/${ws}/notes/${id}`)).body.body as string;
}

test('a table is sorted by a column and added up, and undone', async ({ page }) => {
	const saved = await opened(
		page,
		'| Boat | Cost |\n| --- | --- |\n| Gull | $20 |\n| Tern | $9.50 |\n\nEnd'
	);
	const before = await saved();
	const bar = page.getByRole('toolbar', { name: 'Formatting', exact: true });
	// Some words picked in the cell bring the bar.
	const pick = async () => {
		await body(page).getByText('$20').click();
		await page.keyboard.press('End');
		await page.keyboard.press('Shift+ArrowLeft');
	};
	await pick();
	await bar.getByRole('button', { name: 'Sort by this column', exact: true }).click();
	await expect.poll(async () => (await saved()).match(/Tern[^]*Gull/)).toBeTruthy();
	await pick();
	await bar.getByRole('button', { name: 'Add up this column' }).click();
	await expect(body(page).getByRole('row').last()).toHaveText(/Total\s*\$29\.50/);
	await expect.poll(saved).toContain('$29.50');
	await page.keyboard.press('ControlOrMeta+z');
	await page.keyboard.press('ControlOrMeta+z');
	await expect.poll(saved).toBe(before);
});

test('math is drawn in a line and on its own, and is changed as text', async ({ page }) => {
	const asked: string[] = [];
	page.on('request', (r) => asked.push(r.url()));
	const saved = await opened(
		page,
		'End\n\n```math\n\\frac{a}{b}\n```\n\n$`\\includegraphics{https://pictures.example/a.png}`$ and $`\\frac{`$ last'
	);
	await expect(body(page).locator('.math-card .mfrac')).toBeVisible();
	await expect(body(page).locator('.math.wrong')).toHaveText('\\frac{');
	await expect(body(page).locator('.math img')).toHaveCount(0);
	await body(page).getByText('End').click();
	await page.keyboard.press('End');
	await page.keyboard.type(' is $x^2$ here');
	const math = body(page).locator('p').first().locator('.math .katex');
	await expect.poll(saved).toContain('End is $`x^2`$ here');
	await expect(math).toBeHidden();
	await body(page).getByText('last').click();
	await expect(math).toBeVisible();
	await body(page).locator('p').first().locator('.math').click();
	await expect(math).toBeHidden();
	await page.keyboard.press('Backspace');
	await expect(body(page).locator('p').first()).toHaveText('End is $x^$ here');
	expect(asked.filter((u) => u.includes('pictures.example'))).toEqual([]);
});
