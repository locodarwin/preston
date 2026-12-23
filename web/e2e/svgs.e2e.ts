// An SVG can carry scripts, and ask for other files. Wherever the app shows one that is
// here, nothing in it runs and nothing is asked for: not of another site, nor of this
// Preston, in the image or opened by itself.
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { SERVER } from '../playwright.config';
import { apiCall, newOwner, noteText, SIGNED_OUT } from './helpers';
import { files, paste, pasteFiles, picture, shows, two } from './pictures';

test.use(SIGNED_OUT);
test.afterEach(({ browser }) => Promise.all(browser.contexts().map((c) => c.close())));

/** One that tries everything, with `own` a picture of this Preston's, by its address. */
const evil = (own: string, more = '') =>
	`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="40" height="30" onload="top.ran=1;localStorage.ran=1">
	<script>top.ran=1;localStorage.ran=1;fetch('${SERVER}/api/v1/me?evil')</script><script href="${SERVER}/api/v1/me?evil"/>
	<image href="${SERVER}${own}?evil" width="9" height="9"/><image xlink:href="https://evil.example/a.png" width="9" height="9"/>
	<style>@import url(https://evil.example/b.css);rect{fill:url(https://evil.example/c.svg#a)}</style>
	<foreignObject width="9" height="9"><iframe xmlns="http://www.w3.org/1999/xhtml" src="https://evil.example/d"/><img xmlns="http://www.w3.org/1999/xhtml" src="${SERVER}${own}?evil"/></foreignObject>
	<rect width="40" height="30" fill="green"/>${more}</svg>`;

/** What such a picture gets to ask for, from any page of a context. */
function asked(context: BrowserContext) {
	const seen: string[] = [];
	const note = (url: string, how = 'loaded') => {
		// Stopped by the rules it is held to, a request goes nowhere, and says so.
		if (/evil/.test(url) && how !== 'csp') seen.push(`${url.slice(0, 200)} ${how}`);
	};
	context.on('requestfinished', (r) => note(r.url()));
	context.on('requestfailed', (r) => note(r.url(), r.failure()?.errorText));
	return seen;
}
const ran = (page: Page) =>
	page.evaluate(() => [(window as { ran?: 1 }).ran ?? null, localStorage.getItem('ran')]);

/** Opens an image's address by itself, as a link to it in a new tab would. Says if there was a page. */
async function alone(context: BrowserContext, page: Page, src: string) {
	const opened = context.waitForEvent('page', { timeout: 1500 }).catch(() => null);
	await page.evaluate((src) => void window.open(src), src);
	const tab = await opened;
	await tab?.waitForTimeout(700);
	await tab?.close();
	return !!tab;
}

test('in a note, while it waits and once it is sent', async ({ browser }) => {
	const { ada, context, owen, ws } = await two(browser);
	const seen = asked(context);
	await noteText(ada).click();
	await paste(ada, 'boat.png');
	await shows(ada, 'boat');
	await expect.poll(() => files(owen, ws)).toEqual(['boat.png']);
	const own = `/api/v1/notebooks/${ws}/attachments/${
		(await apiCall(ada, 'GET', `/notebooks/${ws}/note-attachments`)).body.items[0].id
	}/file`;
	await context.setOffline(true);
	await noteText(ada).click();
	await pasteFiles(ada, [{ name: 'map.svg', type: 'image/svg+xml', text: evil(own) }]);
	await shows(ada, 'map');
	const waits = (await picture(ada, 'map').getAttribute('src'))!;
	expect.soft(waits).toMatch(/^data:image\/svg\+xml/);
	await context.setOffline(false);
	await expect.poll(() => files(owen, ws)).toEqual(['boat.png', 'map.svg']);
	expect.soft(await alone(context, ada, waits)).toBe(false);

	// Its address is the server's from here on. This device answers for it with no connection.
	await expect(picture(ada, 'map')).toHaveAttribute('src', /^\/api\/v1\//);
	const sent = (await picture(ada, 'map').getAttribute('src'))!;
	await context.setOffline(true);
	expect(await alone(context, ada, sent)).toBe(true);
	expect.soft(await ran(ada)).toEqual([null, null]);
	expect(seen).toEqual([]);
});

test('in Recovered text', async ({ browser }) => {
	const { ada, context, id, owen, ws } = await two(browser);
	const seen = asked(context);
	await context.setOffline(true);
	await noteText(ada).click();
	await pasteFiles(ada, [{ name: 'map.svg', type: 'image/svg+xml', text: evil('/icon.png') }]);
	await shows(ada, 'map');
	const me = (await apiCall(owen, 'GET', '/me')).body.id;
	await apiCall(owen, 'PATCH', `/notebooks/${ws}/notes/${id}`, {
		subnotebook_id: null,
		unfiled_by: me
	});
	await context.setOffline(false);
	await expect(ada.getByText(/map\.svg could not be uploaded\./)).toBeVisible();
	await ada.goto('/recovered');
	const img = ada.getByRole('article', { name: 'map.svg' }).locator('img');
	await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(40);
	const src = (await img.getAttribute('src'))!;
	expect.soft(src).toMatch(/^data:image\/svg\+xml/);
	expect.soft(await alone(context, ada, src)).toBe(false);
	expect.soft(await ran(ada)).toEqual([null, null]);
	expect(seen).toEqual([]);
});

test('in Files, a large one too', async ({ browser }) => {
	const { page, context, notebook } = await newOwner(browser, 'Lena');
	const seen = asked(context);
	await page.goto(`/files?ws=${notebook.id}`);
	// 12 MB of a drawing.
	const text = evil('/icon.png', `<path d="M0 0${' L1 1'.repeat(2_400_000)}" stroke="red"/>`);
	await page.locator('input[type="file"][multiple]').setInputFiles([
		{ name: 'map.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(evil('/icon.png')) },
		{ name: 'plan.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(text) }
	]);
	for (const name of ['map.svg', 'plan.svg']) {
		await page
			.getByRole('button', { name: new RegExp(`^${name}( |$)`) })
			.click({ timeout: 15_000 });
		const img = page.locator('.image .room img');
		await expect(img).toHaveAttribute('alt', name);
		await expect(page.getByText('40 × 30')).toBeVisible({ timeout: 15_000 });
		const src = (await img.getAttribute('src'))!;
		expect.soft(src.slice(0, 40)).toMatch(/^data:image\/svg\+xml/);
		if (name === 'map.svg') expect.soft(await alone(context, page, src)).toBe(false);
		await page.goto(`/files?ws=${notebook.id}`);
	}
	expect.soft(await ran(page)).toEqual([null, null]);
	expect(seen).toEqual([]);
});
