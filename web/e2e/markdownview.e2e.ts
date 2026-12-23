// A note's Markdown view writes the whole note, so it must not write out what
// came in while it was open: a picture on its way in, which it waits for, and
// what someone else, or this person elsewhere, wrote meanwhile.
import { expect, routed, test, type Browser, type Page } from './test';
import { axe } from './axe';
import { apiCall, makeNote, OWNER, noteAt, pngBuffer } from './helpers';
import { holdFiles } from './pictures';

test.use({ storageState: OWNER });

const body = (page: Page) => page.getByLabel('Note', { exact: true });
const markdown = (page: Page) => page.getByLabel('Note as Markdown');
const waiting = (page: Page) => page.getByText('Waiting for a picture to go in the note.');

async function seed(page: Page) {
	await page.goto('/');
	const ws: string = (await apiCall(page, 'POST', '/notebooks', { name: `Uploads ${Date.now()}` }))
		.body.id;
	const id = await makeNote(page, ws, { title: 'The harbor' });
	await page.goto(noteAt(ws, id));
	await expect(body(page)).toBeVisible();
	const saved = async () =>
		(await apiCall(page, 'GET', `/notebooks/${ws}/notes/${id}`)).body.body as string;
	return { ws, id, saved };
}

/** Holds a drawing's picture on its way to the server until let go, and says when that has begun. */
async function holdUploads(page: Page) {
	let letGo = () => {};
	const held = new Promise<void>((done) => (letGo = done));
	let begun = () => {};
	const started = new Promise<void>((done) => (begun = done));
	await page.route('**/notes/*/attachments', async (route) => {
		begun();
		await held;
		await route.continue();
	});
	return { started, letGo };
}

/** Pastes a picture into the note, as a screenshot pasted is. */
async function paste(page: Page) {
	await body(page).evaluate((el, data) => {
		const dt = new DataTransfer();
		const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
		dt.items.add(new File([bytes], 'shot.png', { type: 'image/png' }));
		el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }));
	}, pngBuffer(40, 30).toString('base64'));
}

/** Turns the Markdown view on or off, from the bar or, on a phone, the note's menu. */
async function toggle(page: Page, isMobile: boolean) {
	if (!isMobile) return page.getByRole('button', { name: 'Markdown', exact: true }).click();
	const done = page.getByRole('button', { name: 'Done', exact: true });
	if (await done.isVisible()) await done.click();
	await page.getByRole('button', { name: 'More for this note' }).click();
	await page.getByRole('menuitem', { name: /^(Edit as Markdown|Show formatted)$/ }).click();
}

/** Writes at the end of the Markdown view, once it can be written in. */
async function add(page: Page, words: string) {
	await markdown(page).focus();
	await page.keyboard.press('ControlOrMeta+End');
	await page.keyboard.type(words);
	await markdown(page).blur();
}

test('a pasted picture still being read is kept when the note is edited as Markdown', async ({
	page,
	isMobile
}) => {
	const { ws, saved } = await seed(page);
	await body(page).click();
	await page.keyboard.type('Before the picture.');
	await expect.poll(saved).toContain('Before the picture.');
	const { begun, letGo } = await holdFiles(page);
	await paste(page);
	await begun(1);

	await toggle(page, isMobile);
	await expect(markdown(page)).toHaveValue('Before the picture.');
	if (process.env.LOOK) await page.screenshot({ path: `${process.env.LOOK}/waiting.png` });
	await add(page, ' Written too soon.');
	await letGo(0);
	await expect.poll(async () => (await attachments(page, ws)).length).toBe(1);
	await expect(markdown(page)).toHaveValue(/!\[shot\]\(/);
	await add(page, '\n\nAfter the picture.');
	await expect.poll(saved).toContain('After the picture.');
	expect(await saved()).toMatch(/Before the picture\.[^]*!\[shot\]\([^]*After the picture\./);

	await toggle(page, isMobile);
	await expect(body(page).getByRole('img', { name: 'shot' })).toBeVisible();
});

routed(
	"a drawing's picture still uploading is kept when the note is edited as Markdown",
	async ({ page, isMobile }) => {
		const { saved } = await seed(page);
		await body(page).click();
		await page.keyboard.type('/draw');
		await page.getByRole('option', { name: 'Drawing' }).click();
		await page
			.getByRole('dialog', { name: 'Insert a drawing' })
			.getByRole('button', { name: /Flowchart/ })
			.click();
		const editor = page.getByRole('dialog', { name: 'Edit Flowchart' });
		await expect(
			editor.getByRole('application').getByRole('button', { name: 'Diamond: Approved?' })
		).toBeVisible();
		const { started, letGo } = await holdUploads(page);
		await editor.getByRole('button', { name: 'Done' }).click();
		await expect(editor).toBeHidden();
		await started;

		await toggle(page, isMobile);
		await expect(markdown(page)).toHaveValue(/preston:drawing/);
		await add(page, '\n\nWritten too soon.');
		letGo();
		await expect(markdown(page)).toHaveValue(/preston:drawing [^]*!\[Flowchart\]\(/);
		await add(page, '\n\nAfter the drawing.');
		await expect.poll(saved).toContain('After the drawing.');
		expect(await saved()).toMatch(/preston:drawing [^]*!\[Flowchart\]\([^]*After the drawing\./);
	}
);

test('while a picture is read, the Markdown view says so and takes no typing', async ({
	page,
	isMobile
}) => {
	const { saved } = await seed(page);
	await body(page).click();
	await page.keyboard.type('/ima');
	await page.keyboard.press('Enter');
	const picker = page.getByRole('dialog', { name: 'Insert an image' });
	const { begun, letGo } = await holdFiles(page);
	await picker.getByLabel('Upload an image').setInputFiles({
		name: 'north-bed.png',
		mimeType: 'image/png',
		buffer: pngBuffer(120, 80)
	});
	await begun(1);
	// Closed before it is up: the picture still goes in.
	await picker.getByRole('button', { name: 'Cancel' }).click();
	await toggle(page, isMobile);
	await expect(waiting(page)).toBeVisible();
	await expect(markdown(page)).not.toBeEditable();
	await axe(page);
	await letGo(0);
	await expect(waiting(page)).toBeHidden();
	await expect(markdown(page)).toBeEditable();
	await expect(markdown(page)).toHaveValue(/!\[north-bed\]\(/);
	await expect.poll(saved).toContain('![north-bed](');
});

test('a picture that never arrives holds nothing up', async ({ page, isMobile }) => {
	const { saved } = await seed(page);
	await body(page).click();
	await page.keyboard.type('Before.');
	await expect.poll(saved).toBe('Before.');
	const { begun, letGo } = await holdFiles(page);
	await paste(page);
	await begun(1);
	await toggle(page, isMobile);
	await expect(waiting(page)).toBeVisible();

	// Meanwhile the note itself can be gone back to and written in.
	await toggle(page, isMobile);
	await expect(markdown(page)).toBeHidden();
	await body(page).click();
	await page.keyboard.press('ControlOrMeta+End');
	await page.keyboard.type(' Still writing.');
	await expect.poll(saved).toBe('Before. Still writing.');

	// It can't be read after all, while the view is open: it is written in again.
	await toggle(page, isMobile);
	await expect(waiting(page)).toBeVisible();
	await letGo(0, false);
	await expect(waiting(page)).toBeHidden();
	await expect(page.getByText('shot.png could not be read.')).toBeVisible();
	await add(page, ' And on.');
	await expect.poll(saved).toBe('Before. Still writing. And on.');
});

test('without a connection, a picture does not hold the Markdown view', async ({
	page,
	context,
	isMobile
}) => {
	const { ws, saved } = await seed(page);
	await body(page).click();
	await page.keyboard.type('Before.');
	await expect.poll(saved).toBe('Before.');
	const { begun, letGo } = await holdFiles(page);
	await paste(page);
	await begun(1);
	await toggle(page, isMobile);
	await expect(waiting(page)).toBeVisible();
	await context.setOffline(true);
	await toggle(page, isMobile);
	await body(page).click();
	await page.keyboard.press('ControlOrMeta+End');
	await page.keyboard.type(' Offline.');
	await expect(body(page)).toContainText('Before. Offline.');
	await letGo(0);
	await expect(body(page).getByRole('img', { name: 'shot' })).toBeVisible();
	// It is in the text, and still to be sent: the view shows its address, to write around.
	await toggle(page, isMobile);
	await expect(waiting(page)).toBeHidden();
	await expect(markdown(page)).toHaveValue(/!\[shot\]\(\/api\/v1\/notebooks\/[^)]+\/file\)/);
	await add(page, '\n\nAnd Markdown.');
	await toggle(page, isMobile);
	await expect(body(page).getByRole('img', { name: 'shot' })).toBeVisible();
	await context.setOffline(false);
	// The first question can go out before the connection is back.
	await expect
		.poll(() => saved().catch(() => ''))
		.toMatch(/^Before\.\s*!\[shot\]\([^)]+\)\s*(&#32;)?Offline\.\s*And Markdown\.$/);
	await expect.poll(async () => (await attachments(page, ws)).length).toBe(1);
});

/** The same note in another window, or on another device, of the same person. */
async function elsewhere(browser: Browser, ws: string, id: string) {
	const context = await browser.newContext({ storageState: OWNER });
	const page = await context.newPage();
	await page.goto(noteAt(ws, id));
	await expect(body(page)).toBeVisible();
	return { context, page };
}
async function writeAtEnd(page: Page, words: string, delay = 0) {
	await body(page).click();
	await page.keyboard.press('ControlOrMeta+End');
	// The editor hears of the cursor's move a moment after it, sooner than anyone presses Enter.
	await page.waitForTimeout(100);
	await page.keyboard.press('Enter');
	await page.keyboard.type(words, { delay });
}

test('what is written elsewhere while the Markdown view is open stays, and shows in it', async ({
	page,
	browser,
	isMobile
}) => {
	const { ws, id, saved } = await seed(page);
	await body(page).click();
	await page.keyboard.type('Before.');
	await expect.poll(saved).toBe('Before.');
	const other = await elsewhere(browser, ws, id);
	await expect(body(other.page)).toContainText('Before.');

	await toggle(page, isMobile);
	await expect(markdown(page)).toHaveValue('Before.');
	await markdown(page).focus();
	await page.keyboard.press('ControlOrMeta+End');
	await writeAtEnd(other.page, 'From another window.');
	await expect(markdown(page)).toHaveValue('Before.\n\nFrom another window.');
	// The cursor is still where it was.
	await page.keyboard.type(' More.');
	await expect.poll(saved).toBe('Before. More.\n\nFrom another window.');
	await expect(body(other.page)).toContainText('Before. More.');

	// Back in the note, Undo takes back what was written here, and only that.
	await toggle(page, isMobile);
	await expect(body(page)).toContainText('From another window.');
	await body(page).click();
	await page.keyboard.press('ControlOrMeta+z');
	await expect.poll(saved).toBe('Before.\n\nFrom another window.');
	await other.context.close();
});

test('two windows written in at once, one as Markdown, lose no word', async ({
	page,
	browser,
	isMobile
}) => {
	const { ws, id, saved } = await seed(page);
	await body(page).click();
	await page.keyboard.type('Before.');
	await expect.poll(saved).toBe('Before.');
	const other = await elsewhere(browser, ws, id);
	await expect(body(other.page)).toContainText('Before.');
	await toggle(page, isMobile);
	await markdown(page).focus();
	await page.keyboard.press('ControlOrMeta+End');

	const words = (who: string) => Array.from({ length: 40 }, (_, i) => `${who}${i}.`);
	// One pauses now and then, so its text is read again between what it types.
	const here = async () => {
		for (const [i, w] of words('mine').entries()) {
			await page.keyboard.type(` ${w}`, { delay: 15 });
			if (i % 9 === 8) await page.waitForTimeout(1000);
		}
	};
	await Promise.all([here(), writeAtEnd(other.page, words('other').join(' '), 20)]);
	const all = [...words('mine'), ...words('other')];
	const missing = async () => {
		const md = await saved();
		return all.filter((w) => md.split(w).length !== 2);
	};
	await expect.poll(missing).toEqual([]);
	await expect(markdown(page)).toHaveValue(await saved());
	await other.context.close();
});

test('a device that was offline comes back while the Markdown view is open', async ({
	page,
	context,
	browser,
	isMobile
}) => {
	const { ws, id, saved } = await seed(page);
	await body(page).click();
	await page.keyboard.type('Before.');
	await expect.poll(saved).toBe('Before.');
	const other = await elsewhere(browser, ws, id);
	await expect(body(other.page)).toContainText('Before.');

	await other.context.setOffline(true);
	await writeAtEnd(other.page, 'Written on the train.');
	await toggle(page, isMobile);
	await add(page, ' More.');
	await expect.poll(saved).toBe('Before. More.');
	await other.context.setOffline(false);
	await expect(markdown(page)).toHaveValue('Before. More.\n\nWritten on the train.', {
		timeout: 15_000
	});
	await add(page, ' And after.');
	await expect.poll(saved).toBe('Before. More.\n\nWritten on the train. And after.');

	// The other way round: the one with the view open is offline.
	await expect(body(other.page)).toContainText('And after.');
	await context.setOffline(true);
	await add(page, ' Offline as Markdown.');
	await writeAtEnd(other.page, 'Meanwhile.');
	await expect.poll(async () => await savedBy(other.page, ws, id)).toContain('Meanwhile.');
	await context.setOffline(false);
	const both = /And after\. Offline as Markdown\.\n\nMeanwhile\.$/;
	await expect.poll(saved, { timeout: 15_000 }).toMatch(both);
	await expect(markdown(page)).toHaveValue(both);
	await other.context.close();
});

test('what was typed as Markdown survives a reload straight after it', async ({
	page,
	isMobile
}) => {
	const { saved } = await seed(page);
	await body(page).click();
	await page.keyboard.type('Before.');
	await expect.poll(saved).toBe('Before.');
	await toggle(page, isMobile);
	await markdown(page).focus();
	await page.keyboard.press('ControlOrMeta+End');
	await page.keyboard.type(' Typed just now.');
	await page.reload();
	await expect(body(page)).toContainText('Before. Typed just now.');
	await expect.poll(saved).toBe('Before. Typed just now.');
});

async function savedBy(page: Page, ws: string, id: string) {
	return (await apiCall(page, 'GET', `/notebooks/${ws}/notes/${id}`)).body.body as string;
}
async function attachments(page: Page, ws: string) {
	return (await apiCall(page, 'GET', `/notebooks/${ws}/note-attachments`)).body.items as unknown[];
}
