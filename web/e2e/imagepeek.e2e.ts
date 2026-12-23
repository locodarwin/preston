import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { axe } from './axe';
import { apiCall, makeNote, newPerson, noteAt, SIGNED_OUT } from './helpers';

test.skip(({ isMobile }) => isMobile, 'the viewer works the same on a phone');

// A 1 by 1 PNG.
const PNG = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
	'base64'
);

/** Someone new with a note that has a picture and a text file attached, open. */
async function noteWithFiles(context: () => Promise<BrowserContext>, name: string) {
	const person = await newPerson(context, name);
	const ws = person.notebook.id;
	const { page } = person;
	const id = await makeNote(page, ws, { title: 'With pictures' });
	/** Uploads a file to the note, and gives a link to it. */
	const attach = (name: string, type: string, data: Buffer) =>
		page.evaluate(
			async ({ to, ws, name, type, data }) => {
				const form = new FormData();
				const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
				form.append('file', new Blob([bytes], { type }), name);
				const res = await fetch(to, { method: 'POST', body: form });
				return `[${name}](/api/v1/notebooks/${ws}/attachments/${(await res.json()).id}/file)`;
			},
			{
				to: `/api/v1/notebooks/${ws}/notes/${id}/attachments`,
				ws,
				name,
				type,
				data: data.toString('base64')
			}
		);
	const links = [
		await attach('photo.png', 'image/png', PNG),
		await attach('notes.txt', 'text/plain', Buffer.from('hi'))
	];
	await apiCall(page, 'PATCH', `/notebooks/${ws}/notes/${id}`, { body: links.join('\n\n') });
	await page.goto(noteAt(ws, id));
	await expect(page.getByRole('link', { name: 'notes.txt' })).toBeVisible();
	return person;
}

async function seesPicture(page: Page) {
	const peek = page.getByRole('dialog', { name: 'photo.png' });
	await expect(peek).toBeVisible();
	await expect
		.poll(() =>
			peek.getByRole('img', { name: 'photo.png' }).evaluate((i: HTMLImageElement) => i.naturalWidth)
		)
		.toBe(1);
	return peek;
}

/** The desktop app's one window, as the page sees it. */
async function appWindow(browser: Browser) {
	const context = await browser.newContext(SIGNED_OUT);
	await context.addInitScript(() => {
		(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
			invoke: async () => undefined
		};
	});
	return context;
}

test("in the app's window, a picture linked from a note opens over it, and Escape goes back", async ({
	browser
}) => {
	const { page, context } = await noteWithFiles(() => appWindow(browser), 'Pia');
	const at = page.url();
	const tabs = context.pages().length;
	const link = page.getByRole('link', { name: 'photo.png' });
	// How often the app asks what the link leads to: once for a click.
	let asked = 0;
	page.on('request', (r) => {
		if (r.headers().range === 'bytes=0-0') asked++;
	});
	await link.click();
	const peek = await seesPicture(page);
	expect(page.url()).toBe(at);
	expect(asked).toBe(1);
	await axe(page);
	expect(context.pages()).toHaveLength(tabs);
	await page.keyboard.press('Escape');
	await expect(peek).toBeHidden();

	// Two clicks within half a second are a double-click, which picks the words.
	await page.waitForTimeout(600);
	await link.click();
	await seesPicture(page);
	const saved = page.waitForEvent('download');
	await peek.getByRole('button', { name: 'Download' }).click();
	expect((await saved).suggestedFilename()).toBe('photo.png');
	await peek.getByRole('button', { name: 'Close' }).click();
	await expect(peek).toBeHidden();
	await context.close();
});

test("in the app's window, any other stored file downloads, and the window stays on Preston", async ({
	browser
}) => {
	const { page, context } = await noteWithFiles(() => appWindow(browser), 'Rhea');
	const at = page.url();
	const saved = page.waitForEvent('download');
	await page.getByRole('link', { name: 'notes.txt' }).click();
	expect((await saved).suggestedFilename()).toBe('notes.txt');
	await expect(page.getByRole('dialog')).toBeHidden();
	expect(page.url()).toBe(at);
	await context.close();
});

test('in a browser, a click on a link opens one tab, in text that is locked too', async ({
	browser
}) => {
	const { page, context } = await noteWithFiles(() => browser.newContext(SIGNED_OUT), 'Mina');
	const link = page.getByRole('link', { name: 'photo.png' });
	const opens = async () => {
		const before = context.pages().length;
		const tab = context.waitForEvent('page');
		await link.click();
		await tab;
		// A second would come with the click, right after the first.
		await page.evaluate(() => new Promise((done) => setTimeout(done, 300)));
		return context.pages().length - before;
	};
	expect(await opens()).toBe(1);
	await page.getByRole('button', { name: 'Lock this note' }).click();
	await expect(page.getByText('Locked by Mina')).toBeVisible();
	await expect(page.locator('[contenteditable="true"]').filter({ has: link })).toHaveCount(0);
	expect(await opens()).toBe(1);
	await context.close();
});
