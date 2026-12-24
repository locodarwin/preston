// A window that is closed, or crashes, before its edits are sent, while another one of
// Preston stays open: that one sends them within seconds, and shows them. On HTTPS, and at
// an address on plain HTTP, where the browser has no locks and no service worker.
import { HOST } from '../playwright.config';
import { overPlainHttp } from './ownServer';
import {
	apiCall,
	held,
	inJournal,
	makeSubnotebook,
	newPerson,
	noteAt,
	noteText,
	serverNote,
	SIGNED_OUT
} from './helpers';
import { expect, routed, test, type Browser, type BrowserContext, type Page } from './test';

interface Place {
	page: Page;
	context: BrowserContext;
	ws: string;
	id: string;
}
/** A note of a new person's, open in one window. */
async function openNote(page: Page, context: BrowserContext, ws: string): Promise<Place> {
	const place = (await makeSubnotebook(page, ws, { name: 'Garden' })).id;
	const values = { subnotebook_id: place, sort_key: 'a0', title: 'Order', body: 'Glass.' };
	const id = (await apiCall(page, 'POST', `/notebooks/${ws}/notes`, values)).body.id as string;
	await page.goto(noteAt(ws, id));
	await expect(noteText(page)).toContainText('Glass.');
	return { page, context, ws, id };
}
async function onHttps(browser: Browser): Promise<Place> {
	const made = await newPerson(() => browser.newContext(SIGNED_OUT), 'Tess');
	return openNote(made.page, made.context, made.notebook.id);
}

/** Another window on the note, whose edits don't reach the server. With `full`, not IndexedDB either. */
async function another({ context, ws, id }: Place, full = false) {
	const page = await context.newPage();
	await page.goto(noteAt(ws, id));
	await expect(noteText(page)).toContainText('Glass.');
	await page.route('**/sync/push', (route) => route.abort());
	if (full)
		await page.evaluate(() => {
			const { add } = IDBObjectStore.prototype;
			IDBObjectStore.prototype.add = function (...args) {
				if (this.name === 'outbox') throw new DOMException('No room.', 'QuotaExceededError');
				return add.apply(this, args);
			};
		});
	return page;
}
async function type(page: Page, words: string) {
	await noteText(page).click();
	await page.keyboard.press('Control+End');
	await page.keyboard.type(words);
}

/** The words are on the server, once, and in the window that is left. */
async function arrived({ page, ws, id }: Place, words: string, timeout: number) {
	const body = async () => (await serverNote(page, ws, id)).body as string;
	await expect.poll(body, { timeout }).toBe(`Glass.${words}`);
	await expect(noteText(page)).toHaveText(`Glass.${words}`);
	await expect.poll(async () => (await held(page)).outbox).toBe(0);
	await expect.poll(() => inJournal(page)).toBe(0);
	expect(await body()).toBe(`Glass.${words}`);
}

/** What a window leaves as it closes: in the outbox, or in the journal alone. */
async function closes(place: Place) {
	const first = await another(place);
	await type(first, ' And putty.');
	await expect.poll(async () => (await held(first)).outbox).toBeGreaterThan(0);
	await first.close();
	await arrived(place, ' And putty.', 5000);

	const second = await another(place, true);
	await expect(noteText(second)).toContainText('And putty.');
	// The first letter tries to send, and waits for a connection.
	await type(second, ' And nails.');
	await expect.poll(() => inJournal(second)).toBeGreaterThan(0);
	expect((await held(second)).outbox).toBe(0);
	// Closed with a letter in it that is saved nowhere yet.
	await second.keyboard.type('!');
	await second.close();
	await arrived(place, ' And putty. And nails.!', 5000);
}

routed('what a window had not sent as it closed is sent by the one left', async ({ browser }) => {
	await closes(await onHttps(browser));
});

routed('the same at an address on plain HTTP, with two windows left', () =>
	overPlainHttp(async ({ page, context }) => {
		expect(await page.evaluate(() => [isSecureContext, 'locks' in navigator])).toEqual([
			false,
			false
		]);
		const made = await apiCall(page, 'POST', '/notebooks', { name: 'Yard' });
		const place = await openNote(page, context, made.body.id as string);
		const third = await context.newPage();
		await third.goto(noteAt(place.ws, place.id));
		await closes(place);
		await expect(noteText(third)).toHaveText('Glass. And putty. And nails.!');
	})
);

// Windows are processes of their own, and hear of what another one keeps a moment late.
async function together(place: Place) {
	const { page, ws, id } = place;
	const words = ['putty', 'nails', 'glue', 'felt', 'tacks', 'wire'];
	for (let round = 0; round < words.length; round += 3) {
		const those = words.slice(round, round + 3);
		const all: Page[] = [];
		while (all.length < those.length) all.push(await another(place, true));
		for (const one of all) {
			await noteText(one).click();
			await one.keyboard.press('Control+End');
		}
		const type = (one: Page, i: number) => one.keyboard.type(` ${those[i]}`, { delay: 20 });
		await Promise.all(all.map(type));
		await Promise.all(all.map((one) => one.close()));
		const missing = async () => {
			const { body } = await serverNote(page, ws, id);
			return those.filter((word) => !body.includes(word));
		};
		await expect.poll(missing, { timeout: 20_000 }).toEqual([]);
	}
	await expect.poll(() => inJournal(page)).toBe(0);
}

routed('windows that type and close at the same time lose none of it', async ({ browser }) => {
	await together(await onHttps(browser));
});

routed('nor at an address on plain HTTP', () =>
	overPlainHttp(async ({ page, context }) => {
		const made = await apiCall(page, 'POST', '/notebooks', { name: 'Yard' });
		await together(await openNote(page, context, made.body.id as string));
	})
);

routed('what a window had not sent as it crashed is sent by the one left', async ({ browser }) => {
	test.skip(HOST !== 'localhost', 'without locks a crashed window looks like a slow one (left.ts)');
	const place = await onHttps(browser);
	const crashing = await another(place, true);
	await type(crashing, ' And putty.');
	await expect.poll(() => inJournal(crashing)).toBeGreaterThan(0);
	const cdp = await place.context.newCDPSession(crashing);
	void cdp.send('Page.crash').catch(() => {});
	await crashing.waitForEvent('crash');
	await arrived(place, ' And putty.', 15_000);
});

routed(
	'signing out right after another window closed warns of what that had not sent',
	async ({ browser }) => {
		const place = await onHttps(browser);
		const { page } = place;
		await page.goto('/settings/security');
		const out = page.locator('#main').getByRole('button', { name: 'Sign out', exact: true });
		await expect(out).toBeVisible();
		await place.context.route('**/sync/push', (route) => route.abort());
		const closing = await another(place, true);
		await type(closing, ' And putty.');
		await expect.poll(() => inJournal(closing)).toBeGreaterThan(0);
		await closing.close();
		await out.click();
		await expect(page.getByText(/changes? not sent yet/).first()).toBeVisible();
		await expect(page.getByRole('button', { name: 'Sign out anyway' })).toBeVisible();
	}
);
