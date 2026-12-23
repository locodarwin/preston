// A device with no room at all: what someone writes stays in the page, the person is told
// at once, and it goes to the server when that can be reached.
import { expect, test } from './test';
import { newPerson, noteText, openNote, serverNote, SIGNED_OUT } from './helpers';

test('what can’t be kept is said to be unsaved, and is sent', async ({ browser, isMobile }) => {
	const { page, context, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Jo');
	const id = await openNote(page, notebook.id, { body: 'Begun.' });
	await expect(noteText(page)).toContainText('Begun.');
	await page.evaluate(() => {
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
