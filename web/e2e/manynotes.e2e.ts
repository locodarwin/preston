// Find and replace in many notes, and notes in tabs.
import { expect, test, type Page } from './test';
import { apiCall, makeNote, noteAt, OWNER } from './helpers';

test.use({ storageState: OWNER });
async function notebook(page: Page, notes: Record<string, string>) {
	await page.goto('/');
	const ws: string = (await apiCall(page, 'POST', '/notebooks', { name: `Many ${Date.now()}` }))
		.body.id;
	const ids: Record<string, string> = {};
	for (const [title, body] of Object.entries(notes))
		ids[title] = await makeNote(page, ws, { title, body });
	const note = async (title: string, more = '') =>
		(await apiCall(page, 'GET', `/notebooks/${ws}/notes/${ids[title]}${more}`)).body;
	return { ws, ids, note };
}

test('words are replaced in many notes, but for one left out, and undone', async ({ page }) => {
	const { ws, ids, note } = await notebook(page, {
		Harbor: 'Low tide and **high tide**.',
		Moon: 'It makes the tide.',
		Shore: 'Sand.'
	});
	await page.goto(noteAt(ws, ids.Shore));
	await expect(page.getByLabel('Note', { exact: true })).toContainText('Sand.');
	await page.goto('/replace');
	await page.getByLabel('Find', { exact: true }).fill('tide');
	await page.getByLabel('Replace with').fill('water');
	const harbor = page.getByRole('region', { name: 'Harbor' });
	await expect(harbor.getByRole('listitem')).toHaveCount(2);
	await expect(page.getByRole('region', { name: 'Shore' })).toBeHidden();
	await harbor.getByRole('listitem').first().locator('.box').click();
	await page.getByRole('button', { name: 'Replace 2 matches in 2 notes' }).click();
	const said = page.getByText('Replaced 2 matches in 2 notes');
	await expect(said).toBeVisible();
	await expect.poll(async () => (await note('Harbor')).body).toBe('Low tide and **high water**.');
	await expect.poll(async () => (await note('Moon')).body).toBe('It makes the water.');
	// The history has the text from before.
	const versions = (await note('Moon', '/versions')) as { body: string }[];
	expect(versions.some((v) => v.body === 'It makes the tide.')).toBe(true);
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect.poll(async () => (await note('Harbor')).body).toBe('Low tide and **high tide**.');
	await page.goto(noteAt(ws, ids.Moon));
	await expect(page.getByLabel('Note', { exact: true })).toContainText('It makes the tide.');
});

test('notes open in tabs once that is turned on, and not after', async ({ page, isMobile }) => {
	test.skip(isMobile, 'a phone has no tabs');
	const { ws, ids } = await notebook(page, { Harbor: 'One', Moon: 'Two' });
	const tabs = page.getByRole('navigation', { name: 'Open notes' });
	await page.goto(noteAt(ws, ids.Harbor));
	await expect(page.getByLabel('Note', { exact: true })).toContainText('One');
	await expect(tabs).toBeHidden();
	const turn = async () => {
		await page.goto('/settings/preferences');
		await page.getByText('Open notes in tabs', { exact: true }).click();
	};
	await turn();
	await page.goto(noteAt(ws, ids.Harbor));
	await expect(tabs.getByRole('link')).toHaveText(['Harbor']);
	await page.goto(noteAt(ws, ids.Moon));
	await expect(tabs.getByRole('link')).toHaveText(['Harbor', 'Moon']);
	await tabs.getByRole('link', { name: 'Harbor' }).click();
	await expect(page.getByLabel('Note', { exact: true })).toContainText('One');
	await page.keyboard.press('Alt+PageDown');
	await expect(page.getByLabel('Note', { exact: true })).toContainText('Two');
	await tabs.getByRole('button', { name: 'Close the tab of Moon' }).click();
	await expect(page.getByLabel('Note', { exact: true })).toContainText('One');
	await expect(tabs.getByRole('link')).toHaveText(['Harbor']);
	await turn();
	await page.goto(noteAt(ws, ids.Harbor));
	await expect(page.getByLabel('Note', { exact: true })).toContainText('One');
	await expect(tabs).toBeHidden();
});
