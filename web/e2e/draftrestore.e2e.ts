// The whole book put back to a draft while another device is offline with
// typing it has not sent: nothing typed there is lost.
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { apiCall, make, makeProject, newPerson, SIGNED_OUT, sortKey, synced } from './helpers';

test.skip(({ isMobile }) => isMobile, 'the same manuscript on a phone');
test.afterEach(({ browser }) => Promise.all(browser.contexts().map((c) => c.close())));

const part = (page: Page, id: string) => page.locator(`.ms-section[data-id="${id}"] .ms-text`);
const lines = (page: Page, id: string) =>
	part(page, id).evaluate((el) => [...el.children].map((p) => p.textContent));
const inBook = (page: Page, id: string, want: string[]) =>
	expect.poll(() => lines(page, id), { timeout: 15_000 }).toEqual(want);
async function offline(context: BrowserContext, on: boolean) {
	await context.setOffline(on);
	for (const p of context.pages())
		await p.evaluate((on) => window.dispatchEvent(new Event(on ? 'offline' : 'online')), on);
}
async function typeAtEnd(page: Page, id: string, line: number, words: string) {
	await part(page, id).locator('p').nth(line).click();
	await page.keyboard.press('End');
	await page.keyboard.type(words);
	// Until it is kept on the device.
	await page.waitForTimeout(700);
}

for (const open of [true, false]) {
	test(`a restore while another device is offline with typing, its book ${open ? 'open' : 'closed when it is back'}`, async ({
		browser
	}) => {
		const { page, context, library } = await newPerson(
			() => browser.newContext(SIGNED_OUT),
			'Ines'
		);
		const { id } = await makeProject(page, library.id, { name: 'Low Water' });
		const scene = (n: number, title: string, body: string, parent_id: string) =>
			make(page, library.id, 'sections', {
				project_id: id,
				kind: 'scene',
				title,
				body,
				parent_id,
				sort_key: sortKey(n)
			});
		const chapter = await make(page, library.id, 'sections', {
			project_id: id,
			kind: 'chapter',
			title: 'The gate',
			sort_key: sortKey(0)
		});
		const kept = await scene(0, 'Arrival', 'It was six.\n\nNobody came.', chapter);
		const api = `/libraries/${library.id}`;
		const draft = await apiCall(page, 'POST', `${api}/projects/${id}/drafts`, { name: 'Draft 1' });
		expect(draft.status, JSON.stringify(draft.body)).toBe(201);
		const changed = await apiCall(page, 'PATCH', `${api}/sections/${kept}`, {
			body: 'It was nine.\n\nNobody came.'
		});
		expect(changed.status).toBeLessThan(300);
		const added = await scene(1, 'Evening', 'The lamps were lit.', chapter);
		const at = `/projects/${id}?ws=${library.id}&section=${kept}`;

		const other = await browser.newContext({
			storageState: await context.storageState(),
			baseURL: test.info().project.use.baseURL
		});
		const laptop = await other.newPage();
		await laptop.goto(at);
		await inBook(laptop, kept, ['It was nine.', 'Nobody came.']);
		await inBook(laptop, added, ['The lamps were lit.']);
		await synced(laptop);
		await offline(other, true);
		await typeAtEnd(laptop, kept, 0, ' Written on the train.');
		await typeAtEnd(laptop, kept, 1, ' Not even Tam.');
		await typeAtEnd(laptop, added, 0, ' Then the rain.');
		if (!open) {
			await laptop.getByRole('link', { name: 'Library', exact: true }).first().click();
			await expect(part(laptop, kept)).toHaveCount(0);
		}

		const restored = await apiCall(page, 'POST', `${api}/drafts/${draft.body.id}/restore`, {});
		expect(restored.status, JSON.stringify(restored.body)).toBeLessThan(300);
		await offline(other, false);
		await synced(laptop);
		if (!open) await laptop.goto(at);

		// In a paragraph the restore left alone, the words are in the book.
		await inBook(laptop, kept, ['It was six.', 'Nobody came. Not even Tam.']);
		await expect(part(laptop, added)).toHaveCount(0);
		// In one it replaced, they are in Recovered text.
		await expect(
			laptop.getByRole('alert').filter({ hasText: 'Some of your words lost their place' })
		).toBeVisible({ timeout: 15_000 });
		await laptop.getByRole('button', { name: 'Show', exact: true }).click();
		await expect(laptop.getByRole('main')).toContainText('Written on the train.');
		// In a scene that went to the trash, they are in it there.
		await expect
			.poll(async () => (await apiCall(page, 'GET', `${api}/sections/${added}`)).body.body)
			.toBe('The lamps were lit. Then the rain.');
	});
}
