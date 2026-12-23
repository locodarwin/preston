import { expect, test } from '@playwright/test';
import { apiCall, makeNote, newOwner, noteAt, SIGNED_OUT } from './helpers';

test.use(SIGNED_OUT);
test.afterEach(({ browser }) => Promise.all(browser.contexts().map((c) => c.close())));

// Chrome on Android hands the editor no Enter key, for the sake of keyboards on the
// screen; one that is plugged in has Ctrl+Enter too. The phone's run is such a Chrome.
test('Ctrl+Enter sends a comment, and Enter alone begins a line in it', async ({ browser }) => {
	const { page, notebook } = await newOwner(browser, 'Ada');
	const id = await makeNote(page, notebook.id, { title: 'The harbor', body: 'Low tide' });
	await page.goto(noteAt(notebook.id, id));
	await page.getByRole('button', { name: /^Comments on this note/ }).click();
	await page.getByRole('button', { name: 'Comment on the note' }).first().click();
	const box = page.getByLabel('Your comment on the note');
	await expect(box).toBeFocused();
	await page.keyboard.type('One line');
	await page.keyboard.press('Enter');
	await page.keyboard.type('and another');
	await expect(box.locator('p')).toHaveText(['One line', 'and another']);
	await page.keyboard.press('Control+Enter');
	const items = async () =>
		(await apiCall(page, 'GET', `/notebooks/${notebook.id}/note-comments`)).body.items as {
			body: string;
		}[];
	await expect
		.poll(async () => (await items()).map((c) => c.body))
		.toEqual(['One line\n\nand another']);
});

// The word last typed is still being composed on Android, even from a keyboard that is
// plugged in, until something ends it.
test('Ctrl+Enter sends a comment whole while its last word is being composed', async ({
	browser,
	isMobile
}) => {
	test.skip(!isMobile, 'elsewhere the key ends the word first');
	const { page, context, notebook } = await newOwner(browser, 'Ada');
	const id = await makeNote(page, notebook.id, { title: 'The harbor', body: 'Low tide' });
	await page.goto(noteAt(notebook.id, id));
	await page.getByRole('button', { name: /^Comments on this note/ }).click();
	await page.getByRole('button', { name: 'Comment on the note' }).first().click();
	await expect(page.getByLabel('Your comment on the note')).toBeFocused();
	const cdp = await context.newCDPSession(page);
	await page.keyboard.type('High ');
	await cdp.send('Input.imeSetComposition', { text: 'tide', selectionStart: 4, selectionEnd: 4 });
	await page.keyboard.press('Control+Enter');
	const said = async () =>
		(await apiCall(page, 'GET', `/notebooks/${notebook.id}/note-comments`)).body.items.map(
			(c: { body: string }) => c.body
		);
	await expect.poll(said).toEqual(['High tide']);
});
