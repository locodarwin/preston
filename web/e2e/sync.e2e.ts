import * as Y from 'yjs';
import { expect, routed, test, type Page, type Request } from './test';
import { toBase64 } from '../src/lib/sync/base64';
import { FRAGMENT } from '../src/lib/sync/liveBody';
import { SYNC_SCHEMA } from '../src/lib/sync/entities';
import { crossedRows, SAYS } from '../src/lib/sync/testRows';
import { axe } from './axe';
import {
	addSubnotebook,
	apiCall,
	controlled,
	makeSubnotebook,
	newMember,
	newPerson,
	noSubnotebooks,
	noteAt,
	noteText,
	noteTitle,
	openNote,
	OWNER,
	serverNote,
	SIGNED_OUT,
	synced
} from './helpers';

test.use({ storageState: OWNER });

const main = (page: Page) => page.locator('#main');
const heading = (page: Page, name: string) =>
	page.getByRole('heading', { level: 1, name, exact: true });
/** The subnotebooks as the notebook's page lists them. */
const listed = (page: Page) => main(page).getByRole('list', { name: 'Subnotebooks' });
const inList = (page: Page, name: string) =>
	listed(page).getByRole('link', { name: new RegExp(name) });

/** A notebook of this test's alone, open at its own page. */
async function ownNotebook(page: Page, name: string) {
	await page.goto('/');
	const made = await apiCall(page, 'POST', '/notebooks', { name: `${name} ${Date.now()}` });
	const ws = made.body.id as string;
	await page.goto(`/?ws=${ws}`);
	await noSubnotebooks(page);
	return ws;
}

test('a title being typed survives a change to the note arriving', async ({ page }) => {
	const ws = await ownNotebook(page, 'Typing');
	const id = await openNote(page, ws, { title: 'Draft' });
	const title = noteTitle(page);
	await expect(title).toHaveValue('Draft');
	await title.fill('Draft, typed');

	const changed = await apiCall(page, 'PATCH', `/notebooks/${ws}/notes/${id}`, {
		aliases: ['From somewhere else']
	});
	expect(changed.status).toBe(200);
	await expect(page.locator('.leaf').getByText('From somewhere else')).toBeVisible();
	await expect(title).toHaveValue('Draft, typed');
	await expect(title).toBeFocused();
	await title.press('Enter');
	await expect.poll(async () => (await serverNote(page, ws, id)).title).toBe('Draft, typed');
});

test('a note shows every word, whatever the order its rows come in', async ({ page }) => {
	const ws = await ownNotebook(page, 'Rows');
	const { notes } = await makeSubnotebook(page, ws, { name: 'The Boat' }, [{ title: 'Leaving' }]);
	const id = notes[0]!;
	// The app puts them in by their IDs. They are sent as they were written, or
	// the server would refuse those that build on what it has not had.
	const start = Date.now().toString(16).padStart(12, '0').slice(-12);
	const rows = crossedRows();
	const now = String(Date.now()).padStart(13, '0');
	const ops = [2, 3, 0, 4, 1].map((i, n) => ({
		opId: crypto.randomUUID(),
		entity: 'note_update',
		id: `${start.slice(0, 8)}-${start.slice(8)}-4000-8000-00000000000${i}`,
		hlc: `${now}-${n.toString(16).padStart(4, '0')}-test`,
		fields: { note_id: id, data: rows[i].data, deleted_at: null }
	}));
	const pushed = await apiCall(page, 'POST', `/notebooks/${ws}/sync/push`, {
		schema: SYNC_SCHEMA,
		ops
	});
	expect(pushed.status, JSON.stringify(pushed.body).slice(0, 300)).toBe(200);
	const body = async () => (await serverNote(page, ws, id)).body;
	expect(await body()).toBe(SAYS);

	let sent = 0;
	page.on('request', (r) => {
		if (r.url().endsWith('/sync/push') && r.postData()?.includes('note_update')) sent++;
	});
	await page.goto(noteAt(ws, id));
	const text = noteText(page).getByText('boat left.');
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

test("a note that breaks the editor's rules shows every word, and only who may write in it mends it", async ({
	browser
}) => {
	const owner = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ines');
	const guest = await newMember(owner.page, () => browser.newContext(SIGNED_OUT), 'Gwen', 'guest');
	const ws = guest.notebook.id;
	const { id: place, notes } = await makeSubnotebook(owner.page, ws, { name: 'Harbor' }, [
		{ title: 'Boats' }
	]);
	const id = notes[0]!;
	// A list item that begins with a heading, as the server once made of "- # Low tide".
	const doc = new Y.Doc();
	const [list, item, line] = ['bulletList', 'listItem', 'heading'].map((n) => new Y.XmlElement(n));
	doc.getXmlFragment(FRAGMENT).push([list]);
	list.push([item]);
	item.push([line]);
	line.push([new Y.XmlText('Low tide')]);
	const row = {
		opId: crypto.randomUUID(),
		entity: 'note_update',
		id: crypto.randomUUID(),
		hlc: `${String(Date.now()).padStart(13, '0')}-0000-test`,
		fields: { note_id: id, data: toBase64(Y.encodeStateAsUpdate(doc)), deleted_at: null }
	};
	const pushed = await apiCall(owner.page, 'POST', `/notebooks/${ws}/sync/push`, {
		schema: SYNC_SCHEMA,
		ops: [row]
	});
	expect(pushed.body.results?.[0]?.status, JSON.stringify(pushed.body)).toBe('applied');

	/** Opens it, and says how often anything was written into it from there. */
	const opened = async (page: Page) => {
		let sent = 0;
		const count = (r: Request) => {
			if (r.url().endsWith('/sync/push') && r.postData()?.includes('note_update')) sent++;
		};
		page.on('request', count);
		await page.goto(noteAt(ws, id));
		await expect(noteText(page).or(page.locator('.doc-body')).first()).toContainText('Low tide');
		// As long as typing waits to be sent, and some more.
		await page.waitForTimeout(1500);
		await synced(page);
		page.off('request', count);
		return sent;
	};
	const me = (await apiCall(guest.page, 'GET', '/me')).body.id as string;
	for (const role of ['reader', 'commenter']) {
		const at = `/notebooks/${ws}/subnotebooks/${place}/people/${me}`;
		expect((await apiCall(owner.page, 'PUT', at, { role })).status).toBeLessThan(300);
		expect(await opened(guest.page), role).toBe(0);
	}
	const mine = (await apiCall(owner.page, 'GET', '/me')).body.id as string;
	const lock = async (locked_by: string | null) => {
		const done = await apiCall(owner.page, 'PATCH', `/notebooks/${ws}/notes/${id}`, { locked_by });
		expect(done.status, JSON.stringify(done.body)).toBe(200);
	};
	await lock(mine);
	expect(await opened(owner.page), 'locked').toBe(0);
	await lock(null);
	expect(await opened(owner.page), 'to write in').toBe(1);
	expect(await opened(owner.page), 'mended').toBe(0);
	expect((await serverNote(owner.page, ws, id)).body).toContain('Low tide');
});

test('two devices stay in step, and edits made offline on both merge', async ({
	page,
	browser
}) => {
	const ws = await ownNotebook(page, 'Shared');
	const id = await openNote(page, ws, { title: 'The harbor' });
	const other = await browser.newContext({ storageState: OWNER });
	const laptop = await other.newPage();
	await laptop.goto(noteAt(ws, id));
	await expect(noteTitle(laptop)).toHaveValue('The harbor');

	// Live: an edit here appears there without a reload.
	await noteText(page).click();
	await page.keyboard.type('Seen everywhere.');
	await expect(noteText(laptop)).toHaveText('Seen everywhere.');

	// Both go offline and keep working, once their service workers hold the app.
	await controlled(page);
	await controlled(laptop);
	await page.context().setOffline(true);
	await other.setOffline(true);

	// One names the note; the other writes on in it, and each adds a subnotebook.
	await noteTitle(page).fill('The harbor at dawn');
	await noteTitle(page).press('Enter');
	await noteText(laptop).click();
	await laptop.keyboard.press('End');
	await laptop.keyboard.type(' Written on the laptop.');
	await addSubnotebook(page, 'From the desk');
	await addSubnotebook(laptop, 'From the laptop');
	await expect(page.getByText('From the laptop')).toHaveCount(0);

	// Back online, both devices have both.
	await page.context().setOffline(false);
	await other.setOffline(false);
	for (const p of [page, laptop]) {
		await p.goto(noteAt(ws, id));
		await expect(noteTitle(p)).toHaveValue('The harbor at dawn', { timeout: 15_000 });
		await expect(noteText(p)).toHaveText('Seen everywhere. Written on the laptop.', {
			timeout: 15_000
		});
		await p.goto(`/?ws=${ws}`);
		for (const name of ['From the desk', 'From the laptop'])
			await expect(inList(p, name)).toBeVisible({ timeout: 15_000 });
	}
	const order = (p: Page) => listed(p).getByRole('link').allTextContents();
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
	await expect(inList(page, 'Still here offline')).toBeVisible();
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
	const id = await openNote(page, ws, { title: 'Before' });
	const title = noteTitle(page);
	await expect(title).toHaveValue('Before');
	// This page's writes to IndexedDB fail, as they do when it goes away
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
	await expect(title).toHaveValue('Kept through a reload');
	await expect
		.poll(async () => (await serverNote(page, ws, id)).title)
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

routed(
	'an app the server no longer syncs with keeps its edits and offers a reload',
	async ({ page, browser }) => {
		const ws = await ownNotebook(page, 'Gate');
		await addSubnotebook(page, 'Before the update');
		// A second device, which sees what reaches the server.
		const other = await browser.newContext({ storageState: OWNER });
		const laptop = await other.newPage();
		await laptop.goto(`/?ws=${ws}`);
		await expect(inList(laptop, 'Before the update')).toBeVisible();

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
		await expect(inList(laptop, 'Before the update')).toBeVisible();
		await expect(inList(laptop, 'Waiting for the update')).toHaveCount(0);

		// The reload brings the new app, which sends the edits it kept.
		await page.unroute(push);
		await toast.getByRole('button', { name: 'Reload' }).click();
		await expect(heading(page, 'Waiting for the update')).toBeVisible();
		await expect(page.locator('.toaster')).not.toContainText('Preston has been updated');
		await expect(page.locator('.sync.paused')).toHaveCount(0);
		await expect(inList(laptop, 'Waiting for the update')).toBeVisible();
		await other.close();
	}
);

routed(
	'edits the server puts off wait on the device and go when it said',
	async ({ page, browser }) => {
		const ws = await ownNotebook(page, 'Budget');
		await addSubnotebook(page, 'Before the limit');
		const other = await browser.newContext({ storageState: OWNER });
		const laptop = await other.newPage();
		await laptop.goto(`/?ws=${ws}`);
		await expect(inList(laptop, 'Before the limit')).toBeVisible();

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
		await expect(inList(laptop, 'Before the limit')).toBeVisible();
		await expect(inList(laptop, 'Over the limit')).toHaveCount(0);

		// Once the wait is over the kept edits go, with no new edit to send them.
		await page.unroute(push);
		await expect(async () => {
			await laptop.reload();
			await expect(inList(laptop, 'Over it again')).toBeVisible({ timeout: 1000 });
		}).toPass({ timeout: 15_000 });
		await expect(inList(laptop, 'Over the limit')).toBeVisible();
		await other.close();
	}
);

test('a note made offline under one deleted meanwhile stays, at the top', async ({
	page,
	browser,
	isMobile
}) => {
	test.skip(isMobile, 'a phone shows the list and the note apart');
	const ws = await ownNotebook(page, 'Deleted above');
	const { id } = await makeSubnotebook(page, ws, { name: 'Low Water' }, [
		{ title: 'The gate' },
		{ title: 'The coast' }
	]);
	const other = await browser.newContext({ storageState: OWNER });
	const laptop = await other.newPage();
	await laptop.goto(`/subnotebooks/${id}?ws=${ws}`);
	const row = (p: Page, name: string) => p.getByRole('treeitem', { name, exact: true });
	await expect(row(laptop, 'The gate')).toBeVisible();
	await controlled(laptop);
	await other.setOffline(true);
	await row(laptop, 'The gate').click({ button: 'right' });
	await laptop.getByRole('menuitem', { name: 'New note under it' }).click();
	const dialog = laptop.getByRole('dialog', { name: 'New note' });
	await dialog.getByLabel('Title').fill('The boat');
	await dialog.getByRole('button', { name: 'Create note' }).click();
	await expect(row(laptop, 'The boat')).toHaveAttribute('aria-level', '2');

	// Meanwhile the note it is under goes to the trash.
	await page.goto(`/subnotebooks/${id}?ws=${ws}`);
	await row(page, 'The gate').click({ button: 'right' });
	await page.getByRole('menuitem', { name: 'Move to the trash' }).click();
	await expect(row(page, 'The gate')).toHaveCount(0);
	await synced(page);

	await other.setOffline(false);
	for (const p of [page, laptop]) {
		await expect(row(p, 'The gate')).toHaveCount(0);
		await expect(row(p, 'The boat')).toHaveAttribute('aria-level', '1', { timeout: 15_000 });
	}
	// Its text is there to write in, and stays.
	await noteText(laptop).click();
	await laptop.keyboard.type('Nobody had seen it.');
	await row(page, 'The boat').click();
	await expect(noteText(page)).toHaveText('Nobody had seen it.');
	await other.close();
});
