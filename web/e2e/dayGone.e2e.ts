// A day that was deleted for good is written in again, on devices that have its old words,
// on one that was offline all along and on one that never heard of it. A real server,
// stopped for the thirty days that the trash keeps things.
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { apiCall, controlled, held, synced } from './helpers';
import { OwnServer } from './ownServer';
import { expect, test, type BrowserContext, type Page } from './test';

test.describe.configure({ timeout: 120_000 });

let server: OwnServer;
test.beforeEach(async () => {
	server = await OwnServer.start(`${test.info().project.name}-${test.info().testId}`);
});
test.afterEach(() => server.end());

const DAY = '2026-03-02';
const text = (page: Page) => page.locator('.notes .doc-body[contenteditable="true"]:visible');
const title = (page: Page) => page.getByRole('textbox', { name: 'Title' });
async function open(page: Page, day = DAY) {
	await page.goto(`/today?day=${day}`);
	await expect(text(page)).toBeVisible();
}
async function writes(page: Page, words: string) {
	await text(page).click();
	await page.keyboard.press('Control+End');
	await page.keyboard.type(words);
}
async function offline(context: BrowserContext, on: boolean) {
	await context.setOffline(on);
	for (const p of context.pages())
		await p.evaluate((on) => window.dispatchEvent(new Event(on ? 'offline' : 'online')), on);
}
/** What the server has of the days. */
async function days(
	page: Page,
	ws: string
): Promise<{ id: string; title: string; body: string }[]> {
	const { body } = await apiCall(page, 'GET', `/notebooks/${ws}/notes`);
	return body.items ?? body;
}
/** The ID of the one day there is, once it is. */
async function onlyDay(page: Page, ws: string) {
	await expect.poll(async () => (await days(page, ws)).length).toBe(1);
	return (await days(page, ws))[0].id;
}
/** Deletes a day, and the server is off until it has gone for good. */
async function goesForGood(page: Page, ws: string, others: Page[]) {
	const id = await onlyDay(page, ws);
	await apiCall(page, 'DELETE', `/notebooks/${ws}/notes/${id}`);
	for (const p of [page, ...others]) await expect(p.getByText('is in the trash')).toBeVisible();
	return async () => {
		await server.stop();
		const db = new DatabaseSync(join(server.dir, 'data/preston.db'));
		for (const t of ['notes', 'note_updates'])
			db.prepare(`UPDATE ${t} SET updated_at = '2026-01-01 00:00:00+00:00'`).run();
		db.close();
		await server.start();
		// Emptied as it starts.
		await expect
			.poll(() => {
				const db = new DatabaseSync(join(server.dir, 'data/preston.db'), { readOnly: true });
				const n = db.prepare('SELECT COUNT(*) AS n FROM notes').get() as { n: number };
				db.close();
				return n.n;
			})
			.toBe(0);
	};
}
const recovered = async (page: Page) => {
	await page.goto('/recovered');
	return page.getByRole('main');
};

test('a day deleted for good is a new one on every device, with only what is written in it then', async ({
	browser
}) => {
	const { page: one } = await server.setUp(browser);
	const ws = (await apiCall(one, 'GET', '/notebooks')).body[0].id as string;
	const { page: two } = await server.secondDevice(browser);
	await open(one);
	await writes(one, 'First words of the day.');
	await title(one).fill('Old title');
	await title(one).blur();
	await synced(one);
	await open(two);
	await expect(text(two)).toHaveText('First words of the day.');
	await (
		await goesForGood(one, ws, [two])
	)();

	// Both have heard that it is no more, and offer no Restore.
	for (const p of [one, two]) {
		await expect(text(p)).toHaveText('');
		await expect(p.getByRole('button', { name: 'Restore' })).toHaveCount(0);
	}
	await writes(one, 'Second words.');
	await expect(text(two)).toHaveText('Second words.');
	await expect(title(two)).toHaveValue('');
	await writes(two, ' On the second.');
	await synced(two);
	await expect
		.poll(async () => (await days(two, ws)).map((n) => [n.title, n.body.trim()]))
		.toEqual([['', 'Second words. On the second.']]);
	await expect(text(one)).toHaveText('Second words. On the second.');
	// The first words may be offered back, as those of any note deleted elsewhere as it was written.
	for (const p of [one, two]) {
		await expect((await recovered(p)).getByRole('heading', { level: 1 })).toBeVisible();
		await synced(p);
		await expect(p.getByRole('main')).not.toContainText('econd');
	}
});

test('one restored offline that has gone for good leaves its new words in Recovered text', async ({
	browser
}) => {
	const { page } = await server.setUp(browser);
	const ws = (await apiCall(page, 'GET', '/notebooks')).body[0].id as string;
	const { page: away, context } = await server.secondDevice(browser);
	await open(page);
	await writes(page, 'First words of the day.');
	await synced(page);
	await open(away);
	await expect(text(away)).toHaveText('First words of the day.');
	await controlled(away);
	const go = await goesForGood(page, ws, [away]);
	await offline(context, true);
	await go();
	await away.getByRole('button', { name: 'Restore' }).click();
	await expect(text(away)).toHaveText('First words of the day.');
	await writes(away, ' Written far away.');
	await expect.poll(async () => (await held(away)).outbox).toBeGreaterThan(1);
	await offline(context, false);

	// The old words go with the note, the new ones are kept, and the day can be written in.
	await expect(text(away)).toHaveText('');
	await writes(away, 'A new page.');
	await synced(away);
	await expect
		.poll(async () => (await days(page, ws)).map((n) => n.body.trim()))
		.toEqual(['A new page.']);
	await away.reload();
	await expect(text(away)).toHaveText('A new page.');
	await expect(await recovered(away)).toContainText('Written far away.');
});

test('a device that never heard of the day goes on writing in the next, without a break', async ({
	browser
}) => {
	const { page } = await server.setUp(browser);
	const ws = (await apiCall(page, 'GET', '/notebooks')).body[0].id as string;
	await open(page);
	await writes(page, 'First words of the day.');
	await synced(page);
	const id = await onlyDay(page, ws);
	await (
		await goesForGood(page, ws, [])
	)();
	const { page: fresh } = await server.secondDevice(browser);
	await open(fresh);
	const words = 'All of this is typed while the server says that the day has another note by now.';
	await text(fresh).click();
	await fresh.keyboard.type(words, { delay: 60 });
	await expect(text(fresh)).toHaveText(words);
	await expect(fresh.getByText('what you wrote is in a new one')).toBeVisible();
	await synced(fresh);
	await expect.poll(async () => (await days(fresh, ws)).map((n) => n.body.trim())).toEqual([words]);
	expect((await days(fresh, ws))[0].id).not.toBe(id);
	await fresh.reload();
	await expect(text(fresh)).toHaveText(words);
	await expect((await recovered(fresh)).getByText('No recovered text')).toBeVisible();
});

test('a title typed for a day that has another note by now is that note’s', async ({ browser }) => {
	const { page } = await server.setUp(browser);
	const ws = (await apiCall(page, 'GET', '/notebooks')).body[0].id as string;
	await open(page);
	await writes(page, 'First words of the day.');
	await synced(page);
	await onlyDay(page, ws);
	await (
		await goesForGood(page, ws, [])
	)();
	const { page: fresh } = await server.secondDevice(browser);
	await open(fresh);
	const words = 'A title typed while the server says that the day has another note';
	await title(fresh).click();
	await fresh.keyboard.type(words, { delay: 60 });
	await expect(title(fresh)).toHaveValue(words);
	await title(fresh).blur();
	await expect.poll(async () => (await days(fresh, ws)).map((n) => n.title)).toEqual([words]);
});
