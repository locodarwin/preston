// A long time offline: more writing than one push to the server may hold, and
// pictures put in it, all there once the connection is back.
import { expect, test, type Page } from '@playwright/test';
import { apiCall, makeSubnotebook, newPerson, pngBuffer, SIGNED_OUT } from './helpers';

test.skip(({ isMobile }) => isMobile, 'the same engine on a phone');

/** Pastes into the manuscript: words, or a picture. */
const paste = (page: Page, what: { words?: string; png?: string }) =>
	page.evaluate(({ words, png }) => {
		const data = new DataTransfer();
		if (words) data.setData('text/plain', words);
		if (png) {
			const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
			data.items.add(new File([bytes], 'boat.png', { type: 'image/png' }));
		}
		document.activeElement!.dispatchEvent(
			new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
		);
	}, what);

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

test('a long time offline, with much text and pictures, all reaches the server', async ({
	browser
}) => {
	test.setTimeout(120_000);
	const { page, context, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ines');
	const names = Array.from({ length: 13 }, (_, i) => `Scene ${i + 1}`);
	const { id, sections } = await makeSubnotebook(
		page,
		notebook.id,
		{ name: 'Low Water' },
		names.map((title) => ({ title }))
	);
	await page.goto(`/subnotebooks/${id}?ws=${notebook.id}`);
	const text = page.getByRole('textbox', { name: 'Low Water' });
	await expect(text).toBeVisible();
	await expect(page.locator('.sync.synced')).toBeVisible();

	await context.setOffline(true);
	await page.evaluate(() => window.dispatchEvent(new Event('offline')));
	// Paragraphs of 2,000 letters: 600,000 or so to a scene, near the most one takes.
	const words = Array.from({ length: 300 }, (_, i) => `P${i} ` + 'tide '.repeat(400)).join('\n\n');
	for (const [i, name] of names.entries()) {
		await page.getByRole('treeitem', { name: new RegExp(`^${name}, `) }).click();
		await expect(text).toBeFocused();
		await expect(page).toHaveURL(new RegExp(sections[i]!));
		await page.keyboard.type(`Begin ${i}. `);
		await paste(page, { words });
	}
	await paste(page, { png: pngBuffer(60, 40).toString('base64') });
	await expect(text.locator('img[alt]:not(.ProseMirror-separator)')).toHaveCount(1);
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

	const body = async (i: number) =>
		(await apiCall(page, 'GET', `/notebooks/${notebook.id}/sections/${sections[i]}`)).body
			.body as string;
	for (const i of names.keys()) {
		const has = await body(i);
		expect(has, `scene ${i}`).toContain(`Begin ${i}. `);
		expect(has.length, `scene ${i}`).toBeGreaterThan(600_000);
	}
	// The picture is uploaded, and the text says where it is.
	await expect
		.poll(() => body(names.length - 1), { timeout: 20_000 })
		.toMatch(/!\[[^\]]*\]\(\/api\/v1\/notebooks\/[^)]+\/file\)/);
	await expect(page.locator('.sync.synced')).toBeVisible();
	await expect(page.getByRole('link', { name: /^Recovered text/ })).toHaveCount(0);
	await context.close();
});
