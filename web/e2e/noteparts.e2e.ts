// A link to one paragraph of a note, and a note shown inside another.
import { expect, test, type Page } from './test';
import { apiCall, makeNote, noteAt, OWNER } from './helpers';

test.use({ storageState: OWNER });
const body = (page: Page) => page.getByLabel('Note', { exact: true });
async function notebook(page: Page): Promise<string> {
	await page.goto('/');
	return (await apiCall(page, 'POST', '/notebooks', { name: `Parts ${Date.now()}` })).body.id;
}

test('a link to a paragraph goes to it, also once it has changed', async ({ page, isMobile }) => {
	const ws = await notebook(page);
	const lines = Array.from({ length: 60 }, (_, i) => `Line ${i}`);
	const id = await makeNote(page, ws, { title: 'Harbor', body: lines.join('\n\n') });
	await page.goto(noteAt(ws, id));
	// What is copied over plain http is not to be read back: it is caught as it is copied.
	await page.evaluate(() => {
		const kept = window as unknown as { copied: string };
		document.addEventListener('copy', () => (kept.copied = getSelection()!.toString()));
		Object.defineProperty(navigator, 'clipboard', {
			value: { writeText: async (text: string) => void (kept.copied = text) }
		});
	});
	const line = body(page).getByText('Line 50', { exact: true });
	await line.click();
	const done = page.getByRole('button', { name: 'Done', exact: true });
	if (await done.isVisible()) await done.click();
	await page.getByRole('button', { name: 'More for this note' }).click();
	const item = 'Copy link to this paragraph';
	await (
		isMobile ? page.getByRole('menuitem', { name: item }) : page.locator('.menu').getByText(item)
	).click();
	await expect(page.getByText('Link to the paragraph copied')).toBeVisible();
	const link = await page.evaluate(() => (window as unknown as { copied: string }).copied);
	expect(link).toMatch(/\?note=[\w-]+#p=[\w.]+$/);
	await line.click();
	await page.keyboard.press('Home');
	await page.keyboard.type('New ');
	await expect
		.poll(async () => (await apiCall(page, 'GET', `/notebooks/${ws}/notes/${id}`)).body.body)
		.toContain('New Line 50');
	await page.goto('/');
	await page.goto(link);
	await expect(body(page).getByText('New Line 50')).toBeInViewport();
});

test('a note shows inside another as it is, and never inside itself', async ({ page }) => {
	const ws = await notebook(page);
	const moon = await makeNote(page, ws, { title: 'Moon', body: 'It pulls the water.' });
	const id = await makeNote(page, ws, { title: 'Harbor', body: 'End' });
	await page.goto(noteAt(ws, id));
	await body(page).getByText('End').click();
	await page.keyboard.press('End');
	await page.keyboard.press('Enter');
	await page.keyboard.type('![[Moo');
	await expect(page.getByRole('option', { name: /^Moon/ })).toBeVisible();
	await page.keyboard.press('Enter');
	await page.keyboard.type('After');
	// The first: the note it shows may show this one again for a moment.
	const box = page.getByRole('region', { name: 'Moon, shown here' }).first();
	await expect(box).toContainText('It pulls the water.');
	// As high as its text, and not as a note by itself is.
	expect((await box.boundingBox())!.height).toBeLessThan(200);
	const saved = async (of: string) =>
		(await apiCall(page, 'GET', `/notebooks/${ws}/notes/${of}`)).body.body as string;
	await expect
		.poll(() => saved(id))
		.toBe(`End\n\n[Moon](/notes?note=${moon} "Shown here")\n\nAfter`);
	// The other one shows this one, changed meanwhile: it follows, and stops there.
	const href = `/notes?note=${id}`;
	const text = `It pulls all the water.\n\n[Harbor](${href} "Shown here")`;
	const { version } = (await apiCall(page, 'GET', `/notebooks/${ws}/notes/${moon}`)).body;
	await apiCall(page, 'PATCH', `/notebooks/${ws}/notes/${moon}`, { body: text, version });
	await expect(box).toContainText('It pulls all the water.');
	await expect(box).toContainText('A note can’t show itself');
	await box.getByRole('button', { name: 'Show only the link' }).first().click();
	await expect(box).toBeHidden();
	await expect.poll(() => saved(id)).toBe(`End\n\n[Moon](/notes?note=${moon})\n\nAfter`);
});
