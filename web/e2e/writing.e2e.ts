// Writing in a note on more than one device: live, offline and after, through
// reloads and closed tabs, with nothing typed lost.
import { expect, test, type BrowserContext, type Locator, type Page } from './test';
import {
	anotherDevice,
	apiCall,
	atHome,
	controlled,
	makeNote,
	makeSubnotebook,
	newMember,
	newPerson,
	noteAt,
	noteText,
	noteTitle,
	pngBuffer,
	serverNote,
	SIGNED_OUT,
	synced
} from './helpers';

test.skip(({ isMobile }) => isMobile, 'the same editor on a phone; its layout is tested apart');

// Each test opens browsers of its own, and one left open goes on syncing beside the rest.
/** The paragraphs of the open note. */
const lines = (page: Page) =>
	noteText(page).evaluate((el) => [...el.querySelectorAll(':scope > p')].map((p) => p.textContent));
const reads = (page: Page, want: string[]) =>
	expect.poll(() => lines(page), { timeout: 15_000 }).toEqual(want);
/** A note's row in the list beside the open one. */
const row = (page: Page, name: string) =>
	page
		.getByRole('navigation', { name: 'Notes in Low Water' })
		.getByRole('treeitem', { name, exact: true });

/** Someone with a subnotebook of three empty notes. */
async function aNote(newContext: () => Promise<BrowserContext>) {
	const made = await newPerson(newContext, 'Ines');
	const { page, notebook } = made;
	const { id: subnotebook, notes } = await makeSubnotebook(
		page,
		notebook.id,
		{ name: 'Low Water' },
		[{ title: 'Arrival' }, { title: 'Morning' }, { title: 'Evening' }]
	);
	const [id, second, third] = notes as [string, string, string];
	const at = (note = id) => `/subnotebooks/${subnotebook}?ws=${notebook.id}&note=${note}`;
	return { ...made, subnotebook, id, second, third, at };
}
/** Clicks in the note's text, or in one of its lines. */
async function click(page: Page, at: Locator) {
	await at.click();
	await expect(noteText(page)).toBeFocused();
}
/** Opens the note there with the cursor in its text. */
async function write(page: Page, address: string) {
	await page.goto(address);
	await expect(noteText(page)).toBeVisible();
	await click(page, noteText(page));
}
async function offline(context: BrowserContext, on: boolean) {
	await context.setOffline(on);
	for (const p of context.pages())
		await p.evaluate((on) => window.dispatchEvent(new Event(on ? 'offline' : 'online')), on);
}

test('a quick note opened in full with nothing in it is named and written, and is there after a reload', async ({
	browser
}) => {
	const { page, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ines');
	await page.goto(`/?ws=${notebook.id}`);
	await atHome(page);
	await page.keyboard.press('n');
	await page.getByRole('button', { name: 'Open in full' }).click();
	await expect(page).toHaveURL(/\/unfiled\?note=/);
	// The cursor is there without a click.
	await expect(noteTitle(page)).toBeFocused();
	await page.keyboard.type('Tide times');
	await page.keyboard.press('Enter');
	await expect(noteText(page)).toBeFocused();
	await page.keyboard.type('Low at six.');
	const id = new URL(page.url()).searchParams.get('note')!;
	await synced(page);
	await expect
		.poll(() => serverNote(page, notebook.id, id))
		.toMatchObject({ title: 'Tide times', body: 'Low at six.', subnotebook_id: null });
	await page.reload();
	await reads(page, ['Low at six.']);
	// Opened to be read: a key is still the app's.
	await page.waitForTimeout(500);
	expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
});

test('Ctrl+Z on the notebook’s page leaves a note that has been written in', async ({
	browser
}) => {
	const { page, at } = await aNote(() => browser.newContext(SIGNED_OUT));
	await write(page, at());
	await page.keyboard.type('Nothing was open yet.');
	await synced(page);
	// Within the app, so what undo has to take back is still there.
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
	await page.keyboard.press('g');
	await page.keyboard.press('s');
	await atHome(page);
	const link = page.getByRole('main').getByRole('link', { name: /Low Water/ });
	await expect(link).toBeVisible();
	for (let i = 0; i < 3; i++) await page.keyboard.press('Control+z');
	await page.waitForTimeout(500);
	await link.click();
	await row(page, 'Arrival').click();
	await reads(page, ['Nothing was open yet.']);
});

test('two devices write in one note at once, and each sees the other', async ({ browser }) => {
	const { page, context, at } = await aNote(() => browser.newContext(SIGNED_OUT));
	await write(page, at());
	await page.keyboard.type('The tide was out.');
	await page.keyboard.press('Enter');
	await page.keyboard.type('Nobody came.');
	const { page: laptop, other } = await anotherDevice(context);
	await write(laptop, at());
	await reads(laptop, ['The tide was out.', 'Nobody came.']);
	// One at each end, at the same time.
	await laptop.keyboard.press('Control+Home');
	await Promise.all([
		page.keyboard.type(' She waited by the gate until dark.', { delay: 25 }),
		laptop.keyboard.type('That morning, early: ', { delay: 40 })
	]);
	const want = [
		'That morning, early: The tide was out.',
		'Nobody came. She waited by the gate until dark.'
	];
	for (const p of [page, laptop]) await reads(p, want);
	await other.close();
});

test('two people in one note see each other’s cursors', async ({ browser }) => {
	const owner = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ines');
	const mate = await newMember(owner.page, () => browser.newContext(SIGNED_OUT), 'Bo');
	const id = await makeNote(owner.page, mate.notebook.id, {
		title: 'The gate',
		body: 'The tide was out.'
	});
	for (const p of [owner.page, mate.page]) {
		await p.goto(noteAt(mate.notebook.id, id));
		await expect(noteText(p)).toContainText('The tide was out.');
		await noteText(p).locator('p').first().click();
	}
	await expect(owner.page.locator('.peer-caret')).toHaveCount(1);
	const name = (p: Page) => p.locator('.peer-caret .peer-name');
	await expect(name(owner.page)).toHaveAttribute('data-name', /Bo/);
	await expect(name(mate.page)).toHaveAttribute('data-name', /Ines/);
	await mate.context.close();
	await expect(owner.page.locator('.peer-caret')).toHaveCount(0, { timeout: 15_000 });
});

test('both offline and then not: everything both wrote is there', async ({ browser }) => {
	const { page, context, at, second } = await aNote(() => browser.newContext(SIGNED_OUT));
	await write(page, at());
	await page.keyboard.type('The tide was out.');
	const { page: laptop, other } = await anotherDevice(context);
	await write(laptop, at());
	await reads(laptop, ['The tide was out.']);
	for (const c of [context, other]) await offline(c, true);
	await page.keyboard.press('End');
	await page.keyboard.type(' A boat lay over.');
	await laptop.keyboard.press('Home');
	await laptop.keyboard.type('At dawn. ');
	await row(laptop, 'Morning').click();
	await expect(noteTitle(laptop)).toHaveValue('Morning');
	await click(laptop, noteText(laptop));
	await laptop.keyboard.type('Second note, from the laptop.');
	for (const c of [context, other]) await offline(c, false);
	for (const p of [page, laptop]) {
		await p.goto(at());
		await reads(p, ['At dawn. The tide was out. A boat lay over.']);
		await p.goto(at(second));
		await reads(p, ['Second note, from the laptop.']);
	}
	await other.close();
});

test('a reload in the middle of typing loses no letter', async ({ browser }) => {
	const { page, at } = await aNote(() => browser.newContext(SIGNED_OUT));
	await write(page, at());
	let typed = '';
	for (const words of ['The tide was out ', 'and the boats ', 'lay over in the ', 'mud.']) {
		await page.keyboard.type(words);
		typed += words;
		// At once: before the half second in which typing is saved.
		await page.reload();
		await reads(page, [typed]);
		await click(page, noteText(page));
		await page.keyboard.press('End');
	}
});

test('a tab closed right after a key press has it when it opens again', async ({ browser }) => {
	const { page, context, at } = await aNote(() => browser.newContext(SIGNED_OUT));
	await write(page, at());
	await page.keyboard.type('Kept to the last lette');
	await page.keyboard.press('r');
	await page.close({ runBeforeUnload: false });
	const again = await context.newPage();
	await again.goto(at());
	await reads(again, ['Kept to the last letter']);
	// And on the server, for the next device.
	await synced(again);
	const { page: laptop, other } = await anotherDevice(context);
	await laptop.goto(at());
	await reads(laptop, ['Kept to the last letter']);
	await other.close();
});

test('a week offline, reloaded meanwhile, and someone else who wrote all along', async ({
	browser
}) => {
	const { page, context, at, second, third } = await aNote(() => browser.newContext(SIGNED_OUT));
	await write(page, at());
	await page.keyboard.type('Monday.');
	await synced(page);
	const { page: laptop, other } = await anotherDevice(context);
	await write(laptop, at());
	await reads(laptop, ['Monday.']);
	await controlled(laptop);
	await offline(other, true);
	await laptop.keyboard.press('End');
	await laptop.keyboard.type(' From the train.');
	await row(laptop, 'Evening').click();
	await expect(noteTitle(laptop)).toHaveValue('Evening');
	for (const day of ['Tuesday.', 'Wednesday.', 'Thursday.']) {
		await click(laptop, noteText(laptop));
		await laptop.keyboard.press('End');
		await laptop.keyboard.type(`${day} `);
		await laptop.reload();
		await expect(noteText(laptop)).toContainText(day);
	}
	// Meanwhile, at home.
	await page.keyboard.press('Home');
	await page.keyboard.type('It was ');
	await write(page, at(second));
	await page.keyboard.type('All week here.');
	await synced(page);
	await offline(other, false);
	for (const p of [page, laptop]) {
		await p.goto(at());
		await reads(p, ['It was Monday. From the train.']);
		await p.goto(at(second));
		await reads(p, ['All week here.']);
		await p.goto(at(third));
		await reads(p, ['Tuesday. Wednesday. Thursday. ']);
	}
	await other.close();
});

test('undo after a sync takes back my typing and not theirs', async ({ browser }) => {
	const { page, context, at } = await aNote(() => browser.newContext(SIGNED_OUT));
	await write(page, at());
	await page.keyboard.type('Mine first. ');
	await page.waitForTimeout(600);
	await page.keyboard.type('Mine second.');
	await synced(page);
	const { page: laptop, other } = await anotherDevice(context);
	await write(laptop, at());
	await reads(laptop, ['Mine first. Mine second.']);
	await laptop.keyboard.press('Home');
	await laptop.keyboard.type('Theirs. ');
	await reads(page, ['Theirs. Mine first. Mine second.']);
	await page.keyboard.press('Control+z');
	for (const p of [page, laptop]) await reads(p, ['Theirs. Mine first. ']);
	await page.keyboard.press('Control+Shift+z');
	for (const p of [page, laptop]) await reads(p, ['Theirs. Mine first. Mine second.']);
	await other.close();
});

test('words typed offline in a paragraph deleted meanwhile are in Recovered text', async ({
	browser
}) => {
	const { page, context, at } = await aNote(() => browser.newContext(SIGNED_OUT));
	await write(page, at());
	await page.keyboard.type('Stays.');
	await page.keyboard.press('Enter');
	await page.keyboard.type('Goes.');
	const { page: laptop, other } = await anotherDevice(context);
	await write(laptop, at());
	await reads(laptop, ['Stays.', 'Goes.']);
	await offline(other, true);
	await click(laptop, noteText(laptop).locator('p').last());
	await laptop.keyboard.press('End');
	await laptop.keyboard.type(' Written on the train.');
	await laptop.waitForTimeout(700);
	await page.keyboard.press('Shift+Home');
	await page.keyboard.press('Backspace');
	await page.keyboard.press('Backspace');
	await reads(page, ['Stays.']);
	await synced(page);
	await offline(other, false);
	for (const p of [page, laptop]) await reads(p, ['Stays.']);
	const toast = laptop
		.getByRole('alert')
		.filter({ hasText: 'Some of your words lost their place' });
	await expect(toast).toBeVisible();
	await laptop.getByRole('button', { name: 'Show', exact: true }).click();
	await expect(laptop.getByRole('article')).toContainText('Written on the train.');
	// Said where it was written, and nowhere else.
	await expect(page.getByRole('link', { name: /^Recovered text/ })).toHaveCount(0);
	await other.close();
});

test('a pasted picture reaches the other device, and one pasted offline does once connected', async ({
	browser
}) => {
	const { page, context, at } = await aNote(() => browser.newContext(SIGNED_OUT));
	await write(page, at());
	const paste = (w: number) =>
		page.evaluate((png) => {
			const data = new DataTransfer();
			const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
			data.items.add(new File([bytes], 'boat.png', { type: 'image/png' }));
			const e = new ClipboardEvent('paste', {
				clipboardData: data,
				bubbles: true,
				cancelable: true
			});
			// Firefox leaves the files out of one made by a script.
			if (!e.clipboardData?.files.length)
				Object.defineProperty(e, 'clipboardData', { value: data });
			document.activeElement!.dispatchEvent(e);
		}, pngBuffer(w, 40).toString('base64'));
	const shown = (p: Page) =>
		noteText(p)
			.locator('img[alt="boat"]')
			.evaluateAll((all) => all.map((i) => (i as HTMLImageElement).naturalWidth));
	await paste(60);
	await expect.poll(() => shown(page)).toEqual([60]);
	const { page: laptop, other } = await anotherDevice(context);
	await laptop.goto(at());
	await expect.poll(() => shown(laptop), { timeout: 15_000 }).toEqual([60]);
	await offline(context, true);
	await paste(90);
	await expect.poll(() => shown(page)).toEqual([60, 90]);
	expect(await shown(laptop)).toEqual([60]);
	await offline(context, false);
	await expect.poll(() => shown(laptop), { timeout: 20_000 }).toEqual([60, 90]);
	await other.close();
});

test('a note in the trash waits to be restored, and one in an archived subnotebook is as before', async ({
	browser
}) => {
	const { page, notebook, at, subnotebook, id } = await aNote(() => browser.newContext(SIGNED_OUT));
	await write(page, at());
	await page.keyboard.type('Read me.');
	await synced(page);
	const archived = (archived_at: string | null) =>
		apiCall(page, 'PATCH', `/notebooks/${notebook.id}/subnotebooks/${subnotebook}`, {
			archived_at
		});
	expect((await archived(new Date().toISOString())).status).toBe(200);
	await expect(page.getByText('This subnotebook is archived.')).toBeVisible();
	await reads(page, ['Read me.']);
	expect((await archived(null)).status).toBe(200);
	await expect(page.getByText('This subnotebook is archived.')).toHaveCount(0);

	expect(
		(await apiCall(page, 'DELETE', `/notebooks/${notebook.id}/notes/${id}`)).status
	).toBeLessThan(300);
	await page.goto(at());
	await expect(page.getByRole('heading', { name: 'This note is in the trash' })).toBeVisible();
	await page.getByRole('button', { name: 'Restore', exact: true }).click();
	await expect(noteText(page)).toHaveAttribute('contenteditable', 'true');
	await click(page, noteText(page));
	await page.keyboard.press('End');
	await page.keyboard.type(' And write.');
	await reads(page, ['Read me. And write.']);
});

test("a misspelling's menu opens for the key pressed right after F7", async ({ browser }) => {
	const { page, at } = await aNote(() => browser.newContext(SIGNED_OUT));
	await write(page, at());
	await page.keyboard.type('A Wendelbo came. ');
	await expect(noteText(page).locator('.misspelled')).toHaveCount(1, { timeout: 15_000 });
	// Both before the search F7 starts can have ended.
	await noteText(page).evaluate((el) => {
		for (const key of [{ key: 'F7' }, { key: 'F10', shiftKey: true }])
			el.dispatchEvent(new KeyboardEvent('keydown', { ...key, bubbles: true, cancelable: true }));
	});
	await expect(page.getByRole('menuitem', { name: 'Add to my words' })).toBeVisible();
});

test('and stays shut for someone who has left the text by then', async ({ browser }) => {
	const { page, at } = await aNote(() => browser.newContext(SIGNED_OUT));
	await write(page, at());
	await page.keyboard.type('A Wendelbo came. ');
	await expect(noteText(page).locator('.misspelled')).toHaveCount(1, { timeout: 15_000 });
	await noteTitle(page).evaluate((title) => {
		for (const key of [{ key: 'F7' }, { key: 'F10', shiftKey: true }])
			document.activeElement!.dispatchEvent(
				new KeyboardEvent('keydown', { ...key, bubbles: true, cancelable: true })
			);
		title.focus();
	});
	await page.waitForTimeout(1000);
	await expect(page.getByRole('menu')).toHaveCount(0);
	await expect(noteTitle(page)).toBeFocused();
});

test('a dialog gives back the words that were selected, and the keys', async ({ browser }) => {
	const { page, at } = await aNote(() => browser.newContext(SIGNED_OUT));
	await write(page, at());
	await page.keyboard.type('Boats at low water');
	await page.keyboard.press('Control+Shift+ArrowLeft');
	await page.keyboard.press('Control+k');
	await page.keyboard.type('new subnotebook');
	await page
		.getByRole('option', { name: /^New subnotebook/ })
		.first()
		.click();
	const dialog = page.getByRole('dialog', { name: 'New subnotebook' });
	await expect(dialog).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(dialog).toHaveCount(0);
	await expect(noteText(page)).toBeFocused();
	await page.keyboard.type('tide');
	await reads(page, ['Boats at low tide']);
});

test('a misspelled word has its menu, by mouse and by F7', async ({ browser }) => {
	const { page, at } = await aNote(() => browser.newContext(SIGNED_OUT));
	await write(page, at());
	await page.keyboard.type('She recieved it. A Wendelbo came. ');
	const wrong = noteText(page).locator('.misspelled');
	await expect(wrong).toHaveCount(2, { timeout: 15_000 });
	await wrong.first().click({ button: 'right' });
	await page.getByRole('menuitem', { name: 'received', exact: true }).click();
	await reads(page, ['She received it. A Wendelbo came. ']);
	await page.keyboard.press('F7');
	await page.keyboard.press('Shift+F10');
	await page.getByRole('menuitem', { name: "Add to this subnotebook's words" }).click();
	await expect(wrong).toHaveCount(0);
	await page.reload();
	await expect(noteText(page)).toContainText('Wendelbo');
	await page.waitForTimeout(1500);
	await expect(wrong).toHaveCount(0);
	await click(page, noteText(page));
	await page.keyboard.press('Control+z');
});
