import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { axe } from './axe';
import { apiCall, newPerson, openNote, OWNER, pngBuffer, SIGNED_OUT, startThread } from './helpers';
import { IMAGE_SITE } from '../playwright.config';

// Images put in other than by uploading in Insert an image: pasted or dropped
// in a note or a comment, picked from Files, or from another site's
// address, which Preston's server fetches once.

test.use({ storageState: OWNER });
test.skip(({ isMobile }) => isMobile, 'pasting and dropping are a computer’s');

/**
 * Someone of their own for each test: uploads and fetches are limited for
 * each person, and the shared owner's are everyone's.
 */
async function person(browser: Browser, name: string) {
	return newPerson(() => browser.newContext(SIGNED_OUT), name);
}

async function seed(page: Page) {
	await page.goto('/');
	const ws: string = (await apiCall(page, 'POST', '/notebooks', { name: `Images ${Date.now()}` }))
		.body.id;
	const make = async (entity: string, body: unknown) =>
		(await apiCall(page, 'POST', `/notebooks/${ws}/${entity}`, body)).body.id as string;
	const subnotebook = await make('subnotebooks', { name: 'Marsh' });
	return { ws, subnotebook };
}

const body = (page: Page) => page.getByLabel('Note', { exact: true });
/** The note's own files, by name. */
const ownFiles = async (page: Page, ws: string) =>
	(await apiCall(page, 'GET', `/notebooks/${ws}/note-attachments`)).body.items as {
		filename: string;
		id: string;
	}[];
// An attachment's address, whole (as pictures in the text draw it) or from the path.
const ATTACHMENT = /^(https?:\/\/[^/]+)?\/api\/v1\/notebooks\/[^/]+\/attachments\/[^/]+\/file$/;

/** Pastes an image file into what has focus, as a screenshot pasted does. */
async function pasteImage(target: Locator, name = 'shot.png') {
	const data = pngBuffer(40, 30).toString('base64');
	await target.evaluate(
		(el, { data, name }) => {
			const dt = new DataTransfer();
			const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
			dt.items.add(new File([bytes], name, { type: 'image/png' }));
			el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }));
		},
		{ data, name }
	);
}

/** Pastes words, as copying an address and pasting it does. */
async function pasteText(target: Locator, text: string) {
	await target.evaluate((el, text) => {
		const dt = new DataTransfer();
		dt.setData('text/plain', text);
		el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }));
	}, text);
}

/** The images in an element, as their addresses. */
const sources = (where: Locator) =>
	pictures(where).evaluateAll((all) => all.map((i) => i.getAttribute('src') ?? ''));

/** The pictures in an element, leaving out the editor's own spacers. */
const pictures = (where: Locator) => where.locator('img:not(.ProseMirror-separator)');

test('a pasted or dropped image goes into a note as its own file', async ({ browser }) => {
	const { page } = await person(browser, 'Pip');
	const { ws, subnotebook } = await seed(page);
	await openNote(page, ws, { subnotebook_id: subnotebook });
	await body(page).click();
	await page.keyboard.type('Before ');
	await pasteImage(body(page));
	await expect(body(page).getByRole('img', { name: 'shot' })).toBeVisible();
	// From this device at first, and from the server once it is there.
	await expect.poll(async () => (await sources(body(page)))[0]).toMatch(ATTACHMENT);
	const files = await ownFiles(page, ws);
	expect(files.map((f) => f.filename)).toEqual(['shot.png']);
	await expect
		.poll(async () => (await apiCall(page, 'GET', `/notebooks/${ws}/notes`)).body.items[0]?.body)
		.toContain(`Before ![shot](/api/v1/notebooks/${ws}/attachments/${files[0].id}/file)`);

	// Dropped files: the images go in, and anything else is said to be left out.
	const dropped = await page.evaluateHandle((data) => {
		const dt = new DataTransfer();
		const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
		dt.items.add(new File([bytes], 'nest.png', { type: 'image/png' }));
		dt.items.add(new File(['hello'], 'notes.txt', { type: 'text/plain' }));
		return dt;
	}, pngBuffer(20, 20).toString('base64'));
	// Where it is dropped: on the text.
	const box = (await body(page).boundingBox())!;
	await body(page).dispatchEvent('drop', {
		dataTransfer: dropped,
		clientX: box.x + 20,
		clientY: box.y + 10
	});
	await expect(body(page).getByRole('img', { name: 'nest' })).toBeVisible();
	await expect(page.getByText('Only the images went in')).toBeVisible();
});

test('offline, a pasted image goes in beside what was typed', async ({ browser }) => {
	// One that is refused so is sent again after half a minute.
	test.setTimeout(75_000);
	const { page, context } = await person(browser, 'Tern');
	const { ws, subnotebook } = await seed(page);
	await openNote(page, ws, { subnotebook_id: subnotebook });
	await body(page).click();
	await page.keyboard.type('Kept as typed');
	await context.setOffline(true);
	await pasteImage(body(page));
	await expect(body(page).getByRole('img', { name: 'shot' })).toBeVisible();
	await expect(body(page)).toHaveText('Kept as typed');
	await context.setOffline(false);
	// The browser can go on refusing requests for some milliseconds, this one among them.
	await expect(async () => {
		expect((await ownFiles(page, ws)).map((f) => f.filename)).toEqual(['shot.png']);
	}).toPass({ timeout: 45_000 });
});

test('a note’s comment shows an image pasted in', async ({ browser }) => {
	const { page } = await person(browser, 'Wren');
	const { ws, subnotebook } = await seed(page);
	const about = await openNote(page, ws, { subnotebook_id: subnotebook });
	await page.getByRole('button', { name: /^Comments on this note/ }).click();
	await page.getByRole('button', { name: 'Comment on the note' }).first().click();
	const pageBox = page.getByLabel('Your comment on the note');
	await expect(pageBox).toBeFocused();
	await pasteImage(pageBox, 'reeds.png');
	await expect(pageBox.getByRole('img', { name: 'reeds' })).toBeVisible();
	await page.keyboard.press('ControlOrMeta+Enter');
	const thread = page.getByRole('article', { name: 'Comments on the note' });
	await expect(thread.getByRole('img', { name: 'reeds' })).toBeVisible();
	await expect.poll(async () => (await sources(thread))[0]).toMatch(ATTACHMENT);
	expect((await ownFiles(page, ws)).map((f) => f.filename)).toEqual(['reeds.png']);

	// An image that is not the note's own shows as the words written.
	await startThread(
		page,
		ws,
		about,
		`Elsewhere ![a bird](${IMAGE_SITE}/heron.png) and ![ours](/api/v1/notebooks/${ws}/attachments/0192f0a0-0000-7000-8000-000000000001/file)`
	);
	const other = page.getByRole('article').filter({ hasText: 'Elsewhere' });
	await expect(other).toContainText(`![a bird](${IMAGE_SITE}/heron.png)`);
	await expect(pictures(other)).toHaveCount(0);
});

test('Insert an image picks from Files, copying the file as it is now', async ({ browser }) => {
	const { page } = await person(browser, 'Egret');
	const { ws, subnotebook } = await seed(page);
	// One image in the subnotebook's Files, in a folder; one in Notebook Files; and a text file.
	const upload = (name: string, data: string, type: string, fields: Record<string, string>) =>
		page.evaluate(
			async ({ ws, name, data, type, fields }) => {
				const form = new FormData();
				for (const [k, v] of Object.entries(fields)) form.append(k, v);
				const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
				form.append('file', new Blob([bytes], { type }), name);
				const res = await fetch(`/api/v1/notebooks/${ws}/file-uploads`, {
					method: 'POST',
					body: form
				});
				return (await res.json()).file.id as string;
			},
			{ ws, name, data, type, fields }
		);
	const png = pngBuffer(50, 30).toString('base64');
	const file = await upload('egret.png', png, 'image/png', {
		subnotebook_id: subnotebook,
		path: 'Birds/egret.png'
	});
	await upload('logo.png', png, 'image/png', {});
	await upload('notes.txt', btoa('words'), 'text/plain', { subnotebook_id: subnotebook });

	await openNote(page, ws, { subnotebook_id: subnotebook });
	await body(page).click();
	await page.keyboard.type('/ima');
	await page.keyboard.press('Enter');
	const picker = page.getByRole('dialog', { name: 'Insert an image' });
	await picker.getByRole('button', { name: 'Files', exact: true }).click();
	const grid = picker.getByRole('list', { name: 'Folders and images' });
	// The subnotebook's Files first, with only folders and images.
	await expect(grid.getByRole('button')).toHaveText(['Birds']);
	await picker.getByRole('button', { name: 'Notebook Files' }).click();
	await expect(grid.getByRole('button')).toHaveText(['logo.png']);
	await picker.getByRole('button', { name: 'Marsh' }).click();
	await grid.getByRole('button', { name: 'Birds' }).click();
	await expect(grid.getByRole('button')).toHaveText(['egret.png']);
	// A search looks through both.
	await picker.getByLabel('Find an image in Files').fill('o');
	await expect(
		picker.getByRole('list', { name: 'Images found in Files' }).getByRole('button')
	).toHaveText(['logo.png']);
	await picker.getByLabel('Find an image in Files').fill('');
	await axe(page);

	await grid.getByRole('button', { name: 'egret.png' }).click();
	await expect(picker).toBeHidden();
	await expect(body(page).getByRole('img', { name: 'egret' })).toBeVisible();
	// A copy, the note's own: a later version of the file leaves it as it was.
	await expect.poll(async () => (await sources(body(page)))[0]).toMatch(ATTACHMENT);
	const files = await ownFiles(page, ws);
	expect(files.map((f) => f.filename)).toEqual(['egret.png']);
	expect((await sources(body(page)))[0]).toMatch(
		new RegExp(`/api/v1/notebooks/${ws}/attachments/${files[0].id}/file$`)
	);
	expect(file).toBeTruthy();
});

test('an image from another site is fetched once by Preston, or stays a link', async ({
	browser
}) => {
	const { page } = await person(browser, 'Lark');
	const { ws, subnotebook } = await seed(page);
	await openNote(page, ws, { subnotebook_id: subnotebook });
	await body(page).click();
	await page.keyboard.type('/ima');
	await page.keyboard.press('Enter');
	const picker = page.getByRole('dialog', { name: 'Insert an image' });
	const link = picker.getByLabel('From a link');

	// An address inside the server's network is refused, and said why.
	await link.fill('http://127.0.0.1:1/heron.png');
	await picker.getByRole('button', { name: 'Put in' }).click();
	await expect(picker.locator('p[role="alert"]')).toHaveText(
		"Preston can't fetch images from that address. It fetches them from web sites on the internet."
	);
	// So is a note dressed as a picture.
	await link.fill(`${IMAGE_SITE}/page.png`);
	await picker.getByRole('button', { name: 'Put in' }).click();
	await expect(picker.locator('p[role="alert"]')).toContainText("isn't an image");
	await axe(page);

	// The site inside the network the server is allowed to reach is reached only
	// by its own address, never by a redirect, even its own.
	await link.fill(`${IMAGE_SITE}/moved.png`);
	await picker.getByRole('button', { name: 'Put in' }).click();
	await expect(picker.locator('p[role="alert"]')).toHaveText(
		"Preston couldn't fetch an image from that address."
	);
	await link.fill(`${IMAGE_SITE}/heron.png`);
	await picker.getByRole('button', { name: 'Put in' }).click();
	await expect(picker).toBeHidden();
	const img = body(page).getByRole('img', { name: 'heron' });
	await expect(img).toBeVisible();
	await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(60);
	expect((await sources(body(page)))[0]).toMatch(ATTACHMENT);

	// An image's address pasted goes in the same way.
	await page.keyboard.press('End');
	await pasteText(body(page), `${IMAGE_SITE}/heron.png`);
	await expect(pictures(body(page))).toHaveCount(2);
	for (const src of await sources(body(page))) expect(src).toMatch(ATTACHMENT);

	// Written as Markdown, in the Markdown view, it is fetched too; one that
	// can't be stays a link with its words.
	await page.getByRole('button', { name: 'Markdown', exact: true }).click();
	const source = page.getByLabel('Note as Markdown');
	await source.fill(
		`Birds.\n\n![marsh](${IMAGE_SITE}/photos/marsh) and ![gone](http://10.9.9.9/a.png)`
	);
	await page.getByRole('button', { name: 'Markdown', exact: true }).click();
	await expect(body(page).getByRole('img', { name: 'marsh' })).toBeVisible();
	expect((await sources(body(page)))[0]).toMatch(ATTACHMENT);
	await expect(body(page).getByRole('link', { name: 'gone' })).toHaveAttribute(
		'href',
		'http://10.9.9.9/a.png'
	);
	await expect(page.getByText(/The image stays a link\./)).toBeVisible();
	expect((await ownFiles(page, ws)).map((f) => f.filename)).toContain('marsh.png');
});

test('an image from another site already in a note shows as a link, never loaded', async ({
	page
}) => {
	const { ws, subnotebook } = await seed(page);
	const loads: string[] = [];
	page.on('request', (r) => {
		if (r.url().startsWith(IMAGE_SITE)) loads.push(r.url());
	});
	const id = await openNote(page, ws, { subnotebook_id: subnotebook });
	await apiCall(page, 'PATCH', `/notebooks/${ws}/notes/${id}`, {
		body: `Imported.\n\n![the old logo](${IMAGE_SITE}/heron.png)`
	});
	const link = body(page).getByRole('link', { name: 'the old logo' });
	await expect(link).toBeVisible();
	await expect(link).toHaveAttribute('href', `${IMAGE_SITE}/heron.png`);
	await expect(pictures(body(page))).toHaveCount(0);
	expect(loads).toEqual([]);
	// Nothing was fetched for it either.
	expect((await apiCall(page, 'GET', `/notebooks/${ws}/note-attachments`)).body.items).toEqual([]);
});
