// A long time offline: more writing than one push to the server may hold, all
// there once the connection is back.
import { expect, test, type Page } from '@playwright/test';
import { makeSubnotebook, newPerson, noteText, noteTitle, serverNote, SIGNED_OUT } from './helpers';

test.skip(({ isMobile }) => isMobile, 'the same engine on a phone');

/** Pastes words into the note. */
const paste = (page: Page, words: string) =>
	page.evaluate((words) => {
		const data = new DataTransfer();
		data.setData('text/plain', words);
		document.activeElement!.dispatchEvent(
			new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
		);
	}, words);

/** The size of what waits to be sent, as JSON. */
const waiting = (page: Page) =>
	page.evaluate(
		() =>
			new Promise<{ edits: number; bytes: number }>((done, fail) => {
				const open = indexedDB.open('preston');
				open.onerror = () => fail(open.error);
				open.onsuccess = () => {
					const all = open.result.transaction('outbox').objectStore('outbox').getAll();
					all.onsuccess = () => {
						open.result.close();
						const sizes = all.result.map((p) => JSON.stringify(p.op).length);
						done({ edits: sizes.length, bytes: sizes.reduce((a, b) => a + b, 0) });
					};
				};
			})
	);

test('a long time offline, with much text, all reaches the server', async ({ browser }) => {
	test.setTimeout(120_000);
	const { page, context, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ines');
	const names = Array.from({ length: 13 }, (_, i) => `Note ${i + 1}`);
	const { id, notes } = await makeSubnotebook(
		page,
		notebook.id,
		{ name: 'Low Water' },
		names.map((title) => ({ title }))
	);
	await page.goto(`/subnotebooks/${id}?ws=${notebook.id}`);
	const list = page.getByRole('navigation', { name: 'Notes in Low Water' });
	await expect(list.getByRole('treeitem', { name: names[0], exact: true })).toBeVisible();
	await expect(page.locator('.sync.synced')).toBeVisible();

	await context.setOffline(true);
	await page.evaluate(() => window.dispatchEvent(new Event('offline')));
	// Paragraphs of 2,000 letters: 600,000 or so to a note, near the most one takes.
	const words = Array.from({ length: 300 }, (_, i) => `P${i} ` + 'tide '.repeat(400)).join('\n\n');
	for (const [i, name] of names.entries()) {
		await list.getByRole('treeitem', { name, exact: true }).click();
		await expect(noteTitle(page)).toHaveValue(name);
		await noteText(page).click();
		await expect(noteText(page)).toBeFocused();
		await expect(page).toHaveURL(new RegExp(notes[i]!));
		await page.keyboard.type(`Begin ${i}. `);
		await paste(page, words);
	}
	// More than the server takes at once.
	await expect.poll(async () => (await waiting(page)).bytes).toBeGreaterThan(8 * 1024 * 1024);

	const pushes: number[] = [];
	page.on('response', (r) => {
		if (r.url().endsWith('/sync/push')) pushes.push(r.status());
	});
	await context.setOffline(false);
	await page.evaluate(() => window.dispatchEvent(new Event('online')));
	await expect.poll(async () => (await waiting(page)).edits, { timeout: 60_000 }).toBe(0);
	expect(pushes.length).toBeGreaterThan(2);
	expect(pushes.filter((s) => s !== 200)).toEqual([]);

	const body = async (i: number) => (await serverNote(page, notebook.id, notes[i]!)).body;
	for (const i of names.keys()) {
		const has = await body(i);
		expect(has, `note ${i}`).toContain(`Begin ${i}. `);
		expect(has.length, `note ${i}`).toBeGreaterThan(600_000);
	}
	await expect(page.locator('.sync.synced')).toBeVisible();
	await expect(page.getByRole('link', { name: /^Recovered text/ })).toHaveCount(0);
	await context.close();
});
