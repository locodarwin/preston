import { expect, test, type Page } from '@playwright/test';
import { SYNC_SCHEMA } from '../src/lib/sync/entities';
import { crossedRows, SAYS } from '../src/lib/sync/testRows';
import { axe } from './axe';
import {
	addSubnotebook,
	apiCall,
	controlled,
	makeSubnotebook,
	newPerson,
	OWNER,
	seeDetails,
	showDetails,
	SIGNED_OUT,
	synced
} from './helpers';

test.use({ storageState: OWNER });
test.beforeEach(({ context }) => showDetails(context));

const main = (page: Page) => page.locator('#main');
const heading = (page: Page, name: string) =>
	page.getByRole('heading', { level: 1, name, exact: true });
/** A subnotebook where the notebook shows it: its cover's link. */
const book = (page: Page, name: string) =>
	main(page)
		.locator('.covers')
		.getByRole('link', { name: new RegExp(name) });

/** A notebook of this test's alone, open at its Notebook page. */
async function ownNotebook(page: Page, name: string) {
	await page.goto('/');
	const made = await apiCall(page, 'POST', '/notebooks', { name: `${name} ${Date.now()}` });
	const ws = made.body.id as string;
	await page.goto(`/?ws=${ws}`);
	await expect(
		page.getByRole('heading', { name: 'Start your first writing subnotebook' })
	).toBeVisible();
	return ws;
}

test('a title being typed survives a change to the section arriving', async ({ page }) => {
	const ws = await ownNotebook(page, 'Typing');
	const { id, sections } = await makeSubnotebook(page, ws, { name: 'P' }, [{ title: 'Draft' }]);
	await page.goto(`/subnotebooks/${id}?ws=${ws}&section=${sections[0]}`);
	await seeDetails(page);
	const title = page.getByLabel('Title', { exact: true });
	await expect(title).toHaveValue('Draft');
	await title.fill('Draft, typed');

	const changed = await apiCall(page, 'PATCH', `/notebooks/${ws}/sections/${sections[0]}`, {
		synopsis: 'From somewhere else'
	});
	expect(changed.status).toBe(200);
	await expect(page.getByLabel('Synopsis')).toHaveValue('From somewhere else');
	await expect(title).toHaveValue('Draft, typed');
	await expect(title).toBeFocused();
	await title.press('Enter');
	await expect
		.poll(
			async () =>
				(await apiCall(page, 'GET', `/notebooks/${ws}/sections/${sections[0]}`)).body.title
		)
		.toBe('Draft, typed');
});

test('a scene shows every word, whatever the order its rows come in', async ({ page }) => {
	const ws = await ownNotebook(page, 'Rows');
	const { id, sections } = await makeSubnotebook(page, ws, { name: 'The Boat' }, [
		{ title: 'Leaving' }
	]);
	// The app puts them in by their IDs. They are sent as they were written, or
	// the server would refuse those that build on what it has not had.
	const start = Date.now().toString(16).padStart(12, '0').slice(-12);
	const rows = crossedRows();
	const now = String(Date.now()).padStart(13, '0');
	const ops = [2, 3, 0, 4, 1].map((i, n) => ({
		opId: crypto.randomUUID(),
		entity: 'section_update',
		id: `${start.slice(0, 8)}-${start.slice(8)}-4000-8000-00000000000${i}`,
		hlc: `${now}-${n.toString(16).padStart(4, '0')}-test`,
		fields: { section_id: sections[0], data: rows[i].data, deleted_at: null }
	}));
	const pushed = await apiCall(page, 'POST', `/notebooks/${ws}/sync/push`, {
		schema: SYNC_SCHEMA,
		ops
	});
	expect(pushed.status, JSON.stringify(pushed.body).slice(0, 300)).toBe(200);
	const body = async () =>
		(await apiCall(page, 'GET', `/notebooks/${ws}/sections/${sections[0]}`)).body.body;
	expect(await body()).toBe(SAYS);

	let sent = 0;
	page.on('request', (r) => {
		if (r.url().endsWith('/sync/push') && r.postData()?.includes('section_update')) sent++;
	});
	await page.goto(`/subnotebooks/${id}?ws=${ws}&section=${sections[0]}`);
	const text = page.locator('.ProseMirror').getByText('boat left.');
	await expect(text).toHaveText(SAYS);
	// None of it was typed here: there is nothing to undo, to send or to recover.
	await text.click();
	await page.keyboard.press('ControlOrMeta+z');
	await synced(page);
	await expect(text).toHaveText(SAYS);
	expect(sent).toBe(0);
	await expect(page.getByRole('link', { name: /^Recovered text/ })).toHaveCount(0);

	// Typed in, it goes on from there, and undo takes back that and no more.
	await page.keyboard.press('End');
	await page.keyboard.type(' Nobody saw it.');
	await synced(page);
	await expect.poll(body).toBe(`${SAYS} Nobody saw it.`);
	for (let i = 0; i < 6; i++) await page.keyboard.press('ControlOrMeta+z');
	await synced(page);
	await expect.poll(body).toBe(SAYS);
	await expect(text).toHaveText(SAYS);
});

test('two devices stay in step, and edits made offline on both merge', async ({
	page,
	browser
}) => {
	const ws = await ownNotebook(page, 'Shared');
	const { id, sections } = await makeSubnotebook(page, ws, { name: 'Low Water' }, [
		{ title: 'The harbor' },
		{ title: 'The boat' }
	]);
	const other = await browser.newContext({ storageState: OWNER });
	await showDetails(other);
	const laptop = await other.newPage();
	const at = (section: string) => `/subnotebooks/${id}?ws=${ws}&section=${section}`;
	const title = (p: Page) => p.getByLabel('Title', { exact: true });
	const synopsis = (p: Page) => p.getByLabel('Synopsis');
	await page.goto(at(sections[0]!));
	await laptop.goto(at(sections[0]!));
	for (const p of [page, laptop]) await seeDetails(p);
	await expect(title(laptop)).toHaveValue('The harbor');

	// Live: an edit here appears there without a reload.
	await synopsis(page).fill('Seen everywhere');
	await synopsis(page).blur();
	await expect(synopsis(laptop)).toHaveValue('Seen everywhere');

	// Both go offline and keep working, once their service workers hold the app.
	await controlled(page);
	await controlled(laptop);
	await page.context().setOffline(true);
	await other.setOffline(true);

	// One names the scene; the other rewrites what happens in it, and each adds a subnotebook.
	await title(page).fill('The harbor at dawn');
	await title(page).press('Enter');
	await synopsis(laptop).fill('Written on the laptop');
	await synopsis(laptop).blur();
	await addSubnotebook(page, 'From the desk');
	await addSubnotebook(laptop, 'From the laptop');
	await expect(page.getByText('From the laptop')).toHaveCount(0);

	// Back online, both devices have both.
	await page.context().setOffline(false);
	await other.setOffline(false);
	for (const p of [page, laptop]) {
		await p.goto(at(sections[0]!));
		await seeDetails(p);
		await expect(title(p)).toHaveValue('The harbor at dawn', { timeout: 15_000 });
		await expect(synopsis(p)).toHaveValue('Written on the laptop', { timeout: 15_000 });
		await p.goto(`/?ws=${ws}`);
		for (const name of ['From the desk', 'From the laptop'])
			await expect(book(p, name)).toBeVisible({ timeout: 15_000 });
	}
	const order = (p: Page) => main(p).locator('.covers a').allTextContents();
	expect(await order(laptop)).toEqual(await order(page));
	await other.close();
});

test('the app opens with no network, from this device', async ({ page, context }) => {
	const ws = await ownNotebook(page, 'Offline');
	await addSubnotebook(page, 'Still here offline');
	const url = page.url();
	await synced(page);
	await controlled(page);
	await page.reload();
	await expect(heading(page, 'Still here offline')).toBeVisible();

	await context.setOffline(true);
	await page.goto(url);
	await expect(heading(page, 'Still here offline')).toBeVisible();
	await page.goto(`/?ws=${ws}`);
	await expect(book(page, 'Still here offline')).toBeVisible();
	await context.setOffline(false);
});

test('an edit survives a reload the instant after it is made', async ({ page }) => {
	await ownNotebook(page, 'Quick');
	await addSubnotebook(page, 'Saved before shown');
	await page.reload();
	await expect(heading(page, 'Saved before shown')).toBeVisible();
});

test('an edit the page left before saving comes back from the journal', async ({ page }) => {
	const ws = await ownNotebook(page, 'Journal');
	const { id, sections } = await makeSubnotebook(page, ws, { name: 'P' }, [{ title: 'Before' }]);
	await page.goto(`/subnotebooks/${id}?ws=${ws}&section=${sections[0]}`);
	await seeDetails(page);
	const title = page.getByLabel('Title', { exact: true });
	await expect(title).toHaveValue('Before');
	// This note's writes to IndexedDB fail, as they do when it goes away
	// in the middle of one; the edit still shows.
	await page.evaluate(() => {
		const fail = () => {
			throw new DOMException('Gone', 'AbortError');
		};
		IDBObjectStore.prototype.put = fail;
		IDBObjectStore.prototype.add = fail;
	});
	await title.fill('Kept through a reload');
	await title.press('Enter');
	await page.reload();
	await seeDetails(page);
	await expect(title).toHaveValue('Kept through a reload');
	await expect
		.poll(
			async () =>
				(await apiCall(page, 'GET', `/notebooks/${ws}/sections/${sections[0]}`)).body.title
		)
		.toBe('Kept through a reload');
	expect(await page.evaluate(() => localStorage.getItem('preston.journal'))).toBeNull();
});

test('signing out deletes everything this device held', async ({ browser }) => {
	const { context, page: sam } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Sam');
	await sam.goto('/');
	await addSubnotebook(sam, 'Private to Sam');
	const rows = () =>
		sam.evaluate(
			() =>
				new Promise<number>((done) => {
					const req = indexedDB.open('preston');
					req.onsuccess = () => {
						const db = req.result;
						if (!db.objectStoreNames.contains('rows')) return done(0);
						const count = db.transaction('rows').objectStore('rows').count();
						count.onsuccess = () => {
							db.close();
							done(count.result);
						};
					};
				})
		);
	await expect.poll(rows).toBeGreaterThan(0);
	await synced(sam);
	await sam.goto('/settings/security');
	await sam
		.getByRole('list', { name: 'Signed-in devices' })
		.getByRole('listitem')
		.filter({ hasText: 'This device' })
		.getByRole('button', { name: 'Sign out' })
		.click();
	await expect(sam).toHaveURL(/\/login/);
	expect(await rows()).toBe(0);
	expect(await sam.evaluate(() => localStorage.getItem('preston.session'))).toBeNull();
	await context.close();
});

test('an app the server no longer syncs with keeps its edits and offers a reload', async ({
	page,
	browser
}) => {
	const ws = await ownNotebook(page, 'Gate');
	await addSubnotebook(page, 'Before the update');
	// A second device, which sees what reaches the server.
	const other = await browser.newContext({ storageState: OWNER });
	const laptop = await other.newPage();
	await laptop.goto(`/?ws=${ws}`);
	await expect(book(laptop, 'Before the update')).toBeVisible();

	// A new server is deployed that wants a newer app.
	const push = '**/api/v1/notebooks/*/sync/push';
	await page.route(push, (route) =>
		route.fulfill({
			status: 426,
			json: { error: 'update_required', message: 'A new version of Preston is available.' }
		})
	);
	await addSubnotebook(page, 'Waiting for the update');
	const toast = page.locator('.toaster').filter({ hasText: 'Preston has been updated' });
	await expect(toast).toBeVisible();
	await expect(toast.getByRole('button', { name: 'Reload' })).toBeVisible();
	// Edits are waiting: it cannot be put off.
	await expect(toast.getByRole('button', { name: 'Dismiss' })).toHaveCount(0);
	// The sync indicator does not claim everything is synced.
	await expect(page.locator('.sync.paused')).toContainText(/Update needed · \d+ not sent/);
	await expect(page.locator('.sync.synced')).toHaveCount(0);
	await axe(page);

	// Nothing reached the server.
	await laptop.reload();
	await expect(book(laptop, 'Before the update')).toBeVisible();
	await expect(book(laptop, 'Waiting for the update')).toHaveCount(0);

	// The reload brings the new app, which sends the edits it kept.
	await page.unroute(push);
	await toast.getByRole('button', { name: 'Reload' }).click();
	await expect(heading(page, 'Waiting for the update')).toBeVisible();
	await expect(page.locator('.toaster')).not.toContainText('Preston has been updated');
	await expect(page.locator('.sync.paused')).toHaveCount(0);
	await expect(book(laptop, 'Waiting for the update')).toBeVisible();
	await other.close();
});

test('edits the server puts off wait on the device and go when it said', async ({
	page,
	browser
}) => {
	const ws = await ownNotebook(page, 'Budget');
	await addSubnotebook(page, 'Before the limit');
	const other = await browser.newContext({ storageState: OWNER });
	const laptop = await other.newPage();
	await laptop.goto(`/?ws=${ws}`);
	await expect(book(laptop, 'Before the limit')).toBeVisible();

	// The server has had too much from this person in the last hour.
	const push = '**/api/v1/notebooks/*/sync/push';
	let refused = 0;
	await page.route(push, (route) => {
		refused++;
		return route.fulfill({
			status: 429,
			headers: { 'Retry-After': '5' },
			json: { error: 'rate_limited', message: 'Too much was written in the last hour.' }
		});
	});
	await addSubnotebook(page, 'Over the limit');
	await addSubnotebook(page, 'Over it again');
	const toast = page.locator('.toaster').filter({ hasText: 'saved a great deal' });
	await expect(toast).toHaveCount(1);
	await expect.poll(() => refused).toBeGreaterThan(0);
	await laptop.reload();
	await expect(book(laptop, 'Before the limit')).toBeVisible();
	await expect(book(laptop, 'Over the limit')).toHaveCount(0);

	// Once the wait is over the kept edits go, with no new edit to send them.
	await page.unroute(push);
	await expect(async () => {
		await laptop.reload();
		await expect(book(laptop, 'Over it again')).toBeVisible({ timeout: 1000 });
	}).toPass({ timeout: 15_000 });
	await expect(book(laptop, 'Over the limit')).toBeVisible();
	await other.close();
});

test('a scene made offline in a chapter deleted meanwhile stays in the book, and keeps the chapter', async ({
	page,
	browser,
	isMobile
}) => {
	test.skip(isMobile, 'a phone shows the contents and the text apart');
	const ws = await ownNotebook(page, 'Deleted chapter');
	const { id, sections } = await makeSubnotebook(page, ws, { name: 'Low Water' }, [
		{ title: 'The gate', kind: 'chapter' },
		{ title: 'The coast', kind: 'chapter' }
	]);
	const other = await browser.newContext({ storageState: OWNER });
	const laptop = await other.newPage();
	await laptop.goto(`/subnotebooks/${id}?ws=${ws}`);
	const row = (p: Page, name: RegExp) => p.getByRole('treeitem', { name });
	await expect(row(laptop, /The gate, /)).toBeVisible();
	await controlled(laptop);
	await other.setOffline(true);
	await row(laptop, /The gate, /).click({ button: 'right' });
	await laptop.getByRole('menuitem', { name: 'Add a scene in it' }).click();
	await laptop.getByLabel('Title of the scene').fill('The boat');
	await laptop.keyboard.press('Enter');
	await expect(row(laptop, /^The boat, /)).toHaveAttribute('aria-level', '2');

	// Meanwhile the chapter goes to the trash.
	await page.goto(`/subnotebooks/${id}?ws=${ws}`);
	await row(page, /The gate, /).click({ button: 'right' });
	await page.getByRole('menuitem', { name: 'Move to the trash' }).click();
	await expect(row(page, /The gate, /)).toHaveCount(0);
	await synced(page);

	await other.setOffline(false);
	for (const p of [page, laptop]) {
		await expect(row(p, /The gate, /)).toHaveCount(0);
		await expect(row(p, /^The boat, /)).toHaveAttribute('aria-level', '1');
	}
	// Its text is there to write in, and stays.
	await row(laptop, /^The boat, /).click();
	const text = laptop.getByRole('textbox', { name: 'Low Water' });
	await expect(text).toBeFocused();
	await laptop.keyboard.type('Nobody had seen it.');
	await expect(page.getByRole('textbox', { name: 'Low Water' })).toContainText(
		'Nobody had seen it.'
	);

	await page.goto('/trash');
	const gate = page
		.getByRole('list', { name: 'Deleted items' })
		.getByRole('listitem')
		.filter({ hasText: 'The gate' });
	await expect(gate).toContainText('Kept while "The boat" from it is in the book');
	// Restored, the scene is in it again.
	await gate.getByRole('button', { name: /^Restore\s*: The gate$/ }).click();
	await page.goto(`/subnotebooks/${id}?section=${sections[1]}`);
	await expect(row(page, /^The boat, /)).toHaveAttribute('aria-level', '2');
	await other.close();
});
