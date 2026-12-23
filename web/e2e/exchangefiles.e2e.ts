// Exports and imports in the real app: their workers and the EPUB preview under
// the server's security policy, and an imported book reaching the server. The
// dialogs by themselves are tested in src/lib/components/exchange/harness.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import JSZip from 'jszip';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import {
	apiCall,
	controlled,
	makeSubnotebook,
	newPerson,
	OWNER,
	pngBuffer,
	SIGNED_OUT,
	synced
} from './helpers';

test.use({ storageState: OWNER });
test.skip(({ isMobile }) => isMobile, 'the same workers on every screen');

/** What the page was kept from loading or running. */
async function blocked(page: Page): Promise<() => string[]> {
	const out: string[] = [];
	page.on('console', (m) => {
		if (/Content Security Policy|sandboxed/i.test(m.text())) out.push(m.text());
	});
	page.on('pageerror', (e) => out.push(String(e)));
	return () => out;
}
const WORDS = Array.from({ length: 40 }, (_, i) => `The tide went out ${i} times.`);
const BOOK = {
	name: 'High Ground.md',
	mimeType: 'text/markdown',
	buffer: Buffer.from(
		`# High Ground\n\n## The harbor\n\n${WORDS.join('\n\n')}\n\n* * *\n\nThe boat had a name.\n\n## The lamp\n\nIt was **lit**.\n`
	)
};
const imports = (page: Page) => page.getByRole('dialog', { name: 'Import a book' });

async function importBook(
	page: Page,
	ws: string,
	file: { name: string; mimeType: string; buffer: Buffer },
	title: string
) {
	await page.goto(`/?ws=${ws}`);
	await page.getByRole('button', { name: 'Import…' }).click();
	await imports(page).locator('input[type="file"]').first().setInputFiles(file);
	await expect(imports(page).locator('.summary')).toHaveText('2 chapters, 2 scenes, 248 words');
	await imports(page).getByLabel('Title', { exact: true }).fill(title);
	await imports(page).getByRole('button', { name: 'Import', exact: true }).click();
	await expect(page).toHaveURL(/\/subnotebooks\/[0-9a-f-]{36}/);
	return /subnotebooks\/([0-9a-f-]{36})/.exec(page.url())![1];
}

test('a book is imported, previewed as an EPUB, and comes back from its Word file the same', async ({
	page
}) => {
	const wrong = await blocked(page);
	await page.goto('/');
	const ws = (await apiCall(page, 'POST', '/notebooks', { name: `Files ${Date.now()}` })).body
		.id as string;
	const id = await importBook(page, ws, BOOK, 'High Ground');
	/** The words of a subnotebook's sections as the server has them. */
	const words = async (subnotebook: string) => {
		const { body } = await apiCall(
			page,
			'GET',
			`/notebooks/${ws}/sections?subnotebook_id=${subnotebook}`
		);
		return (body.items as { title: string; body?: string }[])
			.map((s) => `${s.title}: ${(s.body ?? '').replace(/\s+/g, ' ').trim()}`)
			.sort();
	};
	await synced(page);
	await expect.poll(async () => (await words(id)).join()).toContain('It was **lit**.');
	const before = await words(id);
	expect(before.join()).toContain('The boat had a name.');
	expect(before.join()).toContain('The tide went out 39 times.');
	expect(before).toHaveLength(4);

	await page.getByRole('button', { name: 'More for this subnotebook' }).click();
	await page.getByRole('menuitem', { name: 'Export…' }).click();
	const dialog = page.getByRole('dialog', { name: 'Export High Ground' });
	const frame = page.frameLocator('dialog iframe');
	await expect(frame.getByText('High Ground')).toBeVisible();
	await dialog.getByLabel('Go to').selectOption({ label: 'The harbor' });
	await expect(frame.getByText('The tide went out 0 times.')).toBeVisible();
	await expect(dialog.getByText(/^1 of [2-9]$/)).toBeVisible();

	await dialog.getByRole('radio', { name: /^Word/ }).check();
	const saved = page.waitForEvent('download');
	await dialog.getByRole('button', { name: 'Export Word' }).click();
	const file = await saved;
	expect(file.suggestedFilename()).toBe('High Ground.docx');
	const again = await importBook(
		page,
		ws,
		{ name: 'High Ground.docx', mimeType: '', buffer: readFileSync(await file.path()) },
		'High Ground again'
	);
	await expect.poll(() => words(again)).toEqual(before);
	expect(wrong()).toEqual([]);
});

/** A picture of so many bytes or more: what follows its end is not drawn. */
const picture = (width: number, more = 0) =>
	Buffer.concat([pngBuffer(width, 40), randomBytes(more)]);

/** A folder of a book with pictures, zipped, as Markdown programs keep one. */
async function pictureBook(pictures: Record<string, Buffer>) {
	const zip = new JSZip();
	const names = Object.keys(pictures);
	zip.file(
		'Low Water/Low Water.md',
		[
			'# The harbor',
			'The tide was out.',
			...names.map((name) => `![The ${name.replace('.png', '')}](images/${name})`),
			'# The lamp',
			'It was lit.'
		].join('\n\n')
	);
	for (const name of names) zip.file(`Low Water/images/${name}`, pictures[name]);
	return {
		name: 'Low Water.zip',
		mimeType: 'application/zip',
		buffer: await zip.generateAsync({ type: 'nodebuffer' })
	};
}

async function offline(page: Page, off: boolean) {
	await page.context().setOffline(off);
	await page.evaluate((e) => window.dispatchEvent(new Event(e)), off ? 'offline' : 'online');
}

/** Imports a file as Low Water with no connection, and gives the subnotebook. */
async function importOffline(
	page: Page,
	ws: string,
	file: Awaited<ReturnType<typeof pictureBook>>
) {
	await page.goto(`/?ws=${ws}`);
	// The app is on the device, to be used with no connection.
	await controlled(page);
	await synced(page);
	await page.getByRole('button', { name: 'Import…' }).click();
	await expect(imports(page)).toBeVisible();
	await offline(page, true);
	await imports(page).locator('input[type="file"]').first().setInputFiles(file);
	await expect(imports(page).locator('.summary')).toContainText('2 chapters');
	await imports(page).getByRole('button', { name: 'Import', exact: true }).click();
	await expect(page).toHaveURL(/\/subnotebooks\/[0-9a-f-]{36}/);
	return /subnotebooks\/([0-9a-f-]{36})/.exec(page.url())![1];
}

/** How wide each picture in the book's text is, once drawn. */
const widths = (page: Page) =>
	page
		.getByRole('textbox', { name: 'Low Water' })
		.locator('img[alt^="The "]')
		.evaluateAll((all) => (all as HTMLImageElement[]).map((i) => i.naturalWidth));

/** Where the pictures in a subnotebook's text are, as the server has it. */
async function sources(page: Page, ws: string, subnotebook: string): Promise<string[]> {
	const { body } = await apiCall(
		page,
		'GET',
		`/notebooks/${ws}/sections?subnotebook_id=${subnotebook}`
	);
	const text = (body.items as { body?: string }[]).map((s) => s.body ?? '').join('\n');
	return [...text.matchAll(/!\[[^\]]*\]\((\/api\/v1\/[^)\s]+)/g)].map((m) => m[1]);
}

/** Another device of the same person. */
async function another(context: BrowserContext) {
	const other = await context.browser()!.newContext({
		storageState: await context.storageState(),
		baseURL: test.info().project.use.baseURL
	});
	return other.newPage();
}

test('pictures imported offline reach a second device, and its EPUB', async ({ browser }) => {
	const {
		page,
		context,
		notebook: { id: ws }
	} = await newPerson(() => browser.newContext(SIGNED_OUT), 'Pia');
	const pictures = { 'boat.png': picture(61), 'map.png': picture(83, 300_000) };
	const id = await importOffline(page, ws, await pictureBook(pictures));
	// Shown before they are sent.
	await expect.poll(() => widths(page)).toEqual([61, 83]);
	await offline(page, false);

	await expect(async () => expect(await sources(page, ws, id)).toHaveLength(2)).toPass({
		timeout: 15_000
	});
	const [boat, map] = await sources(page, ws, id);
	for (const [src, sent] of [
		[boat, pictures['boat.png']],
		[map, pictures['map.png']]
	] as const) {
		await expect.poll(async () => (await context.request.get(src)).status()).toBe(200);
		expect((await (await context.request.get(src)).body()).equals(sent)).toBe(true);
	}

	const other = await another(context);
	await other.goto(`/subnotebooks/${id}?ws=${ws}`);
	await expect.poll(() => widths(other)).toEqual([61, 83]);
	await other.getByRole('button', { name: 'More for this subnotebook' }).click();
	await other.getByRole('menuitem', { name: 'Export…' }).click();
	const dialog = other.getByRole('dialog', { name: 'Export Low Water' });
	await expect(other.frameLocator('dialog iframe').getByText('Low Water')).toBeVisible();
	const saved = other.waitForEvent('download');
	await dialog.getByRole('button', { name: 'Export EPUB' }).click();
	const epub = await JSZip.loadAsync(readFileSync(await (await saved).path()));
	const inside = await Promise.all(
		epub.file(/^EPUB\/images\//).map(async (f) => (await f.async('nodebuffer')).readUInt32BE(16))
	);
	expect(inside.sort()).toEqual([61, 83]);
	await other.context().close();
	await context.close();
});

test('a picture the server refuses stays on its device, and holds nothing else up', async ({
	browser
}) => {
	const {
		page,
		context,
		notebook: { id: ws }
	} = await newPerson(() => browser.newContext(SIGNED_OUT), 'Rolf');
	// What the server answers for a notebook at its limit, which is the same for every
	// notebook here, so it is said for this one alone.
	const FULL =
		"This notebook's files are at their limit. Delete some files, or old versions, first.";
	await page.route('**/file-uploads', async (route) => {
		if (route.request().postDataBuffer()?.includes('filename="boat.png"'))
			await route.fulfill({ status: 413, json: { code: 'too_large', message: FULL } });
		else await route.continue();
	});
	const id = await importOffline(
		page,
		ws,
		await pictureBook({ 'boat.png': picture(61), 'map.png': picture(83) })
	);
	await offline(page, false);
	await expect(page.locator('.toast').filter({ hasText: 'boat.png' })).toContainText(FULL);
	// Still there for the one who has it, after a reload as well.
	await page.reload();
	await expect.poll(() => widths(page)).toEqual([61, 83]);

	const other = await another(context);
	await other.goto(`/subnotebooks/${id}?ws=${ws}`);
	const text = other.getByRole('textbox', { name: 'Low Water' });
	await expect(text).toContainText('The tide was out.');
	await expect(text).toContainText('It was lit.');
	await expect.poll(async () => (await widths(other))[1]).toBe(83);
	await other.context().close();

	// Once there is room, it goes.
	const [boat] = await sources(page, ws, id);
	expect((await context.request.get(boat)).status()).toBe(404);
	await page.unroute('**/file-uploads');
	await page.reload();
	await expect.poll(async () => (await context.request.get(boat)).status()).toBe(200);
	await context.close();
});

for (const way of ['its Undo', 'Ctrl+Z'])
	test(`an import into a subnotebook undone by ${way} takes its pictures to the trash, and back`, async ({
		browser
	}) => {
		const {
			page,
			context,
			notebook: { id: ws }
		} = await newPerson(() => browser.newContext(SIGNED_OUT), 'Una');
		const { id } = await makeSubnotebook(page, ws, { name: 'Low Water' }, [{ title: 'Before' }]);
		await page.goto(`/subnotebooks/${id}?ws=${ws}`);
		await page.getByRole('button', { name: 'More for this subnotebook' }).click();
		await page.getByRole('menuitem', { name: 'Import into this subnotebook…' }).click();
		await imports(page)
			.locator('input[type="file"]')
			.first()
			.setInputFiles(await pictureBook({ 'boat.png': picture(61) }));
		await imports(page).getByRole('button', { name: 'Import', exact: true }).click();
		await expect.poll(() => widths(page)).toEqual([61]);
		const files = async () => {
			const { body } = await apiCall(page, 'GET', `/notebooks/${ws}/trash`);
			return (body as { entity: string; fields: { name: string; deleted_at: string } }[]).filter(
				(r) => r.entity === 'file' || r.entity === 'section'
			);
		};
		const toast = page.locator('.toast').filter({ hasText: 'Imported into Low Water' });
		if (way === 'Ctrl+Z') {
			// Outside the text, whose own undo is of what was typed in it.
			await page.getByRole('button', { name: 'More for this subnotebook' }).focus();
			await page.keyboard.press('Control+z');
		} else await toast.getByRole('button', { name: 'Undo' }).click();
		await expect.poll(async () => (await files()).map((r) => r.fields.name)).toContain('boat.png');
		expect(new Set((await files()).map((r) => r.fields.deleted_at)).size).toBe(1);

		// Another device, which never had them, brings the chapter back with its picture.
		const other = await another(context);
		await other.goto('/trash');
		const deleted = other.getByRole('list', { name: 'Deleted items' });
		await expect(deleted).toContainText('The harbor');
		await expect(deleted).toContainText('The lamp');
		await expect(deleted).not.toContainText('boat.png');
		await deleted.getByRole('button', { name: /^Restore\s*: The harbor$/ }).click();
		await expect(deleted).not.toContainText('The harbor');
		await expect(deleted).not.toContainText('boat.png');
		await synced(other);
		expect((await files()).map((r) => r.entity)).toEqual(['section']);
		await other.goto(`/subnotebooks/${id}?ws=${ws}`);
		await expect.poll(() => widths(other)).toEqual([61]);
		await other.context().close();
		await context.close();
	});
