// A device with no room at all: what someone writes stays in the page, the person is told
// at once, and it goes to the server when that can be reached.
import { readFile } from 'node:fs/promises';
import { expect, routed, test, type Browser, type Page } from './test';
import { SERVER } from '../playwright.config';
import {
	freshSignIn,
	newPerson,
	noteText,
	openNote,
	serverNote,
	SIGNED_OUT,
	synced
} from './helpers';

/** Leaves the browser no room for anything more, until `room` is called in the page. */
const fill = (page: Page) =>
	page.evaluate(() => {
		const full = () => {
			throw new DOMException('No room', 'QuotaExceededError');
		};
		const add = IDBObjectStore.prototype.add;
		const put = IDBObjectStore.prototype.put;
		const set = Storage.prototype.setItem;
		IDBObjectStore.prototype.add = full;
		IDBObjectStore.prototype.put = full;
		Storage.prototype.setItem = full;
		Object.assign(window, {
			room: () => {
				IDBObjectStore.prototype.add = add;
				IDBObjectStore.prototype.put = put;
				Storage.prototype.setItem = set;
			}
		});
	});

test('what can’t be kept is said to be unsaved, and is sent', async ({ browser, isMobile }) => {
	const { page, context, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Jo');
	const id = await openNote(page, notebook.id, { body: 'Begun.' });
	await expect(noteText(page)).toContainText('Begun.');
	await fill(page);
	const body = async () => (await serverNote(page, notebook.id, id)).body;
	await noteText(page).click();
	await page.keyboard.press('Control+End');
	await page.keyboard.type(' one');
	await expect(page.getByText('your words go straight to the server')).toBeVisible();
	await expect.poll(body).toBe('Begun. one');
	await context.setOffline(true);
	await page.keyboard.type(' two');
	await expect(page.getByText('What you write is not being saved.')).toBeVisible();
	// On a phone the top bar with the dot is away while a note is open.
	if (!isMobile) await expect(page.getByText('Not saved, only on this page').first()).toBeVisible();
	await context.setOffline(false);
	await expect.poll(body, { timeout: 20_000 }).toBe('Begun. one two');
	await expect(page.getByText('What you write is not being saved.')).toBeHidden();
	await page.evaluate(() => (window as unknown as { room: () => void }).room());
	await page.keyboard.type(' three');
	await expect.poll(body).toBe('Begun. one two three');
	await expect(page.getByText('your words go straight to the server')).toBeHidden();
	await page.reload();
	await expect(noteText(page)).toHaveText('Begun. one two three');
});

/** Someone with " two" typed in a note that this window has no room to keep and can't send. */
async function unkept(browser: Browser) {
	const jo = await newPerson(() => browser.newContext(SIGNED_OUT), 'Jo');
	const { page, context, notebook } = jo;
	await openNote(page, notebook.id, { body: 'Begun.' });
	const address = page.url();
	await expect(noteText(page)).toContainText('Begun.');
	await synced(page);
	const second = await context.newPage();
	await second.goto('/settings');
	await synced(second);
	await context.setOffline(true);
	await fill(page);
	await noteText(page).click();
	await page.keyboard.press('Control+End');
	await page.keyboard.type(' two');
	await expect(page.getByText('What you write is not being saved.')).toBeVisible();
	return { ...jo, address, second };
}
const signOut = (page: Page) =>
	page
		.getByRole('button', { name: 'Sign out', exact: true })
		.filter({ visible: true })
		.first()
		.click();
const left = (page: Page) => page.getByRole('group', { name: 'What you wrote' });

test('words there is no room for stay on the page when the session ends', async ({ browser }) => {
	const { page, context, email, second } = await unkept(browser);
	await second.close();
	const ended = await context.request.post('/api/v1/auth/sign-out', {
		headers: { Origin: SERVER }
	});
	expect(ended.ok()).toBe(true);
	await context.setOffline(false);
	await expect(page).toHaveURL(/login/);
	await expect(left(page)).toContainText('Begun. two');
	const saving = page.waitForEvent('download');
	await page.getByRole('button', { name: 'Save as text' }).click();
	expect(await readFile(await (await saving).path(), 'utf8')).toContain('Begun. two');
	// Signing in again in another window takes nothing from this one.
	const back = await freshSignIn(context, email);
	await synced(back);
	await page.waitForTimeout(500);
	await expect(left(page)).toContainText('Begun. two');
	await page.getByRole('button', { name: 'I have it' }).click();
	await expect(left(page)).toBeHidden();
});

test('signing out in another window warns of words there is no room for', async ({ browser }) => {
	const { page, second } = await unkept(browser);
	await signOut(second);
	await expect(second.getByRole('alert').filter({ hasText: 'not sent yet' })).toBeVisible();
	await expect(noteText(page)).toContainText('Begun. two');
});

routed('words there is no room for that were agreed to go are not shown', async ({ browser }) => {
	const { page, context, second } = await unkept(browser);
	await signOut(second);
	const anyway = second.getByRole('button', { name: 'Sign out anyway' });
	await expect(anyway).toBeVisible();
	// Only the first window is still kept from the server.
	await page.route('**/api/**', (r) => r.abort());
	await context.setOffline(false);
	await anyway.click();
	await expect(second).toHaveURL(/login/);
	await expect(page).toHaveURL(/login/);
	await expect(left(page)).toBeHidden();
});
