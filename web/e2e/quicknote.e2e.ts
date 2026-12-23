// The Quick note: written in at once, wherever it is opened, with nothing typed lost
// and nothing left behind when there is nothing in it.
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { axe } from './axe';
import {
	anotherDevice,
	apiCall,
	atHome,
	controlled,
	freshSignIn,
	held,
	makeSubnotebook,
	newMember,
	newPerson,
	noteAt,
	noteText,
	noteTitle,
	pngBuffer,
	SIGNED_OUT,
	synced
} from './helpers';

// Each test opens browsers of its own, and one left open goes on syncing beside the rest.
test.afterEach(({ browser }) => Promise.all(browser.contexts().map((c) => c.close())));

const onPhone = (page: Page) => (page.viewportSize()?.width ?? 1280) <= 720;
const quick = (page: Page) => page.getByRole('dialog', { name: 'Quick note' });
const text = (page: Page) => quick(page).getByRole('textbox', { name: 'Note', exact: true });
const title = (page: Page) => quick(page).getByLabel('Title');
const place = (page: Page) => quick(page).getByLabel('Subnotebook');
const done = (page: Page) => quick(page).getByRole('button', { name: 'Done' });
/** What the text says, a line for each paragraph, in the plain field or in the editor. */
const says = (page: Page) =>
	text(page).evaluate((el) =>
		el instanceof HTMLTextAreaElement
			? el.value
			: [...el.children].map((p) => p.textContent).join('\n')
	);
const editor = (page: Page) => quick(page).locator('.doc-body[contenteditable="true"]:visible');

/** Opens it as people do: with N, or with the phone's tab. It is there when this returns. */
async function open(page: Page) {
	if (onPhone(page))
		await page.locator('nav.tabs').getByRole('button', { name: 'Quick note' }).tap();
	else await page.keyboard.press('n');
	await expect(quick(page)).toBeVisible();
}
interface ServerNote {
	id: string;
	title: string;
	body: string;
	subnotebook_id: string | null;
}
/** What the server answers this person, whether or not the page can reach it. */
async function asks(page: Page, path: string) {
	const res = await page.context().request.get(`/api/v1${path}`);
	expect(res.status(), path).toBe(200);
	return res.json();
}
/** Every note the server has for this person. */
const notes = async (page: Page, notebook: string): Promise<ServerNote[]> =>
	(await asks(page, `/notebooks/${notebook}/notes`)).items;
async function trash(page: Page, notebook: string): Promise<string[]> {
	const body = await asks(page, `/notebooks/${notebook}/trash`);
	return (body.items ?? body).map((r: { id: string }) => r.id);
}
const bodies = async (page: Page, notebook: string) =>
	(await notes(page, notebook)).map((n) => n.body);
async function offline(context: BrowserContext, on: boolean) {
	await context.setOffline(on);
	for (const p of context.pages())
		await p.evaluate((on) => window.dispatchEvent(new Event(on ? 'offline' : 'online')), on);
}

/** Someone at the notebook's own page. */
async function someone(browser: Browser, options: Parameters<Browser['newContext']>[0] = {}) {
	const made = await newPerson(() => browser.newContext({ ...SIGNED_OUT, ...options }), 'Ines');
	await made.page.goto(`/?ws=${made.notebook.id}`);
	await atHome(made.page);
	await synced(made.page);
	return made;
}
/** The same, on a device so slow that no more of the app loads until it is let go. */
async function slowly(browser: Browser) {
	const made = await someone(browser, { serviceWorkers: 'block' });
	const waiting: (() => void)[] = [];
	let slow = true;
	await made.context.route('**/_app/immutable/**/*.js', async (route) => {
		if (slow) await new Promise<void>((go) => waiting.push(go));
		await route.continue().catch(() => {});
	});
	return {
		...made,
		/** Whether the editor has been asked for and is waiting. */
		asked: () => expect.poll(() => waiting.length).toBeGreaterThan(0),
		slow: () => (slow = true),
		go: () => {
			slow = false;
			for (const go of waiting.splice(0)) go();
		}
	};
}

test('it opens with the cursor in the text, and closing it empty leaves nothing', async ({
	browser
}) => {
	const { page, notebook } = await someone(browser);
	const { rows } = await held(page);
	const opener = page.locator('nav').getByRole('link', { name: /^Unfiled/ });
	if (!onPhone(page)) await opener.focus();
	await open(page);
	await expect(text(page)).toBeFocused();
	await expect(place(page)).toHaveValue('');
	await expect(place(page).locator('option:checked')).toHaveText('Unfiled');
	await axe(page);
	await expect(editor(page)).toBeFocused();
	await axe(page);
	// Spaces and blank lines are nothing either.
	await page.keyboard.type('  ');
	await page.keyboard.press('Enter');
	await page.keyboard.press('Escape');
	await expect(quick(page)).toHaveCount(0);
	if (!onPhone(page)) await expect(opener).toBeFocused();
	await open(page);
	await done(page).click();
	await expect(quick(page)).toHaveCount(0);
	// Time for whatever would have been saved.
	await page.waitForTimeout(1200);
	expect(await held(page)).toEqual({ rows, outbox: 0 });
	expect(await notes(page, notebook.id)).toEqual([]);
	expect(await trash(page, notebook.id)).toEqual([]);
	await atHome(page);
});

test('a note is written in it, and is in Unfiled', async ({ browser }) => {
	const { page, notebook } = await someone(browser);
	await open(page);
	await page.keyboard.type('Call the roofer');
	await page.keyboard.press('Enter');
	await page.keyboard.type('Before nine.');
	await title(page).fill('Gutter');
	// From the title to the text, at the end of which it goes on.
	await title(page).press('Enter');
	await expect(text(page)).toBeFocused();
	await done(page).click();
	await expect(quick(page)).toHaveCount(0);
	await atHome(page);
	await expect
		.poll(() => notes(page, notebook.id))
		.toMatchObject([
			{ title: 'Gutter', body: 'Call the roofer\n\nBefore nine.', subnotebook_id: null }
		]);
	await page.reload();
	await page.goto(`/unfiled?ws=${notebook.id}`);
	await page.getByRole('navigation', { name: 'Notes in Unfiled' }).getByText('Gutter').click();
	await expect(noteText(page)).toContainText('Call the roofer');
	// Not something Undo takes back.
	expect(await trash(page, notebook.id)).toEqual([]);
});

test('what is typed before the editor has loaded is kept, and goes on in it', async ({
	browser
}) => {
	const { page, notebook, asked, go } = await slowly(browser);
	await open(page);
	await page.keyboard.type('Tide times\nHigh at noon\nLow at six');
	await asked();
	await expect(editor(page)).toHaveCount(0);
	// Not only here: the note is on the server before its editor has come.
	await expect
		.poll(() => bodies(page, notebook.id))
		.toEqual(['Tide times\n\nHigh at noon\n\nLow at six']);
	// Rewritten in the middle, with the cursor left there.
	for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowLeft');
	await page.keyboard.press('Backspace');
	await page.keyboard.type('er tide ');
	go();
	await expect(editor(page)).toBeFocused();
	await page.keyboard.type('is ');
	expect(await says(page)).toBe('Tide times\nHigh at noon\nLower tide is at six');
	await done(page).click();
	await expect
		.poll(() => bodies(page, notebook.id))
		.toEqual(['Tide times\n\nHigh at noon\n\nLower tide is at six']);
});

test('not a letter is lost as the editor takes over from the field', async ({ browser }) => {
	const { page, notebook, asked, go, slow, context } = await slowly(browser);
	const words = 'The boats lay over in the mud and nobody came down to look at them at all. ';
	const want: string[] = [];
	for (const wait of [0, 15, 40, 90]) {
		slow();
		await page.goto(`/?ws=${notebook.id}`).catch(() => {});
		void context;
		go();
		await atHome(page);
		await synced(page);
		slow();
		await open(page);
		await asked();
		const typing = page.keyboard.type(words.repeat(2), { delay: 6 });
		await page.waitForTimeout(wait);
		go();
		await typing;
		await expect(editor(page)).toBeFocused();
		expect(await says(page)).toBe(words.repeat(2));
		want.push(words.repeat(2).trim());
		await done(page).click();
		await expect.poll(() => bodies(page, notebook.id)).toHaveLength(want.length);
		await expect
			.poll(async () => (await bodies(page, notebook.id)).map((b) => b.trim()))
			.toEqual(want);
	}
});

test('words that begin with a dot after them stay words, from the plain field to the list', async ({
	browser
}) => {
	const { page, notebook, asked, go } = await slowly(browser);
	await open(page);
	await asked();
	// In the plain field, then on from there in the editor.
	const before = ['Mr. Vale waited.', '1984. It was a hard year.'];
	const after = ['No. She would not.', '2024. It rained.'];
	await page.keyboard.type(before.join('\n'));
	go();
	await expect(editor(page)).toBeFocused();
	for (const words of after) {
		await page.keyboard.press('Enter');
		await page.keyboard.type(words);
	}
	expect(await says(page)).toBe([...before, ...after].join('\n'));
	await expect(editor(page).locator('ol')).toHaveCount(0);
	await done(page).click();
	await expect
		.poll(async () => (await bodies(page, notebook.id)).map((b) => b.trim()))
		.toEqual([[...before, ...after].join('\n\n').replace(/^(\d+)\./gm, '$1\\.')]);
	// The note is called by its first line, all of it.
	await page.goto(`/unfiled?ws=${notebook.id}`);
	await expect(page.getByText('Mr. Vale waited.').first()).toBeVisible();
});

test('a reload right after a letter keeps it, with the editor there or still coming', async ({
	browser
}) => {
	const { page, notebook, asked, go } = await slowly(browser);
	await open(page);
	await asked();
	await page.keyboard.press('q');
	go();
	await page.reload();
	await atHome(page);
	await expect.poll(() => bodies(page, notebook.id)).toEqual(['q']);
	await open(page);
	await expect(editor(page)).toBeFocused();
	await page.keyboard.press('z');
	await page.reload();
	await atHome(page);
	await expect.poll(async () => (await bodies(page, notebook.id)).sort()).toEqual(['q', 'z']);
});

test('a tab closed right after a letter keeps it', async ({ browser }) => {
	const { page, context, notebook } = await someone(browser);
	for (const [i, letter] of ['a', 'b'].entries()) {
		const tab = await context.newPage();
		await tab.goto(`/?ws=${notebook.id}`);
		await atHome(tab);
		await open(tab);
		// The first time at once, and then in the editor.
		if (i) await expect(editor(tab)).toBeFocused();
		await tab.keyboard.press(letter);
		await tab.close({ runBeforeUnload: false });
		await page.reload();
		await synced(page);
		await expect.poll(() => bodies(page, notebook.id)).toHaveLength(i + 1);
	}
	expect((await bodies(page, notebook.id)).sort()).toEqual(['a', 'b']);
});

test('signing out right after a letter sends it', async ({ browser, isMobile }) => {
	test.skip(isMobile, 'the sidebar has this button; a phone signs out from Settings');
	const { page, context, notebook, email, asked, go } = await slowly(browser);
	await open(page);
	await asked();
	await page.keyboard.press('q');
	await page.keyboard.press('Escape');
	await page.getByRole('button', { name: 'Sign out', exact: true }).click();
	// The page to sign in on has to load too.
	go();
	await expect(page).toHaveURL(/login/);
	const back = await freshSignIn(context, email);
	await atHome(back);
	expect(await bodies(back, notebook.id)).toEqual(['q']);
});

test('a session that ends under it keeps the last words', async ({ browser }) => {
	const { page, context, notebook, email } = await someone(browser);
	await open(page);
	await page.keyboard.type('Earlier words.');
	await expect.poll(() => bodies(page, notebook.id)).toEqual(['Earlier words.']);
	const ended = await context.request.post('/api/v1/auth/sign-out', {
		headers: { Origin: new URL(page.url()).origin }
	});
	expect(ended.ok()).toBe(true);
	await page.keyboard.type(' The last sentence.');
	await expect(page).toHaveURL(/login/);
	await expect(page.getByRole('alert').filter({ hasText: 'Sign in again to send' })).toBeVisible();
	const back = await freshSignIn(context, email);
	await atHome(back);
	await expect.poll(() => bodies(back, notebook.id)).toEqual(['Earlier words. The last sentence.']);
});

test('it works with no connection, and is sent once there is one', async ({ browser }) => {
	const { page, context, notebook } = await someone(browser);
	const { id } = await makeSubnotebook(page, notebook.id, { name: 'Garden' });
	await controlled(page);
	await synced(page);
	await offline(context, true);
	await open(page);
	await page.keyboard.type('Buy beans');
	await place(page).selectOption('Garden');
	await text(page).click();
	await page.keyboard.press('ControlOrMeta+End');
	await page.keyboard.type(' and peas.');
	await page.keyboard.press('Escape');
	await expect(quick(page)).toHaveCount(0);
	// Through a reload, and one more that is emptied again.
	await page.reload();
	await atHome(page);
	await open(page);
	await page.keyboard.type('No');
	await page.keyboard.press('Backspace');
	await page.keyboard.press('Backspace');
	await page.keyboard.press('Escape');
	await offline(context, false);
	await synced(page);
	await expect
		.poll(() => notes(page, notebook.id))
		.toMatchObject([{ body: 'Buy beans and peas.', subnotebook_id: id }]);
	expect(await trash(page, notebook.id)).toEqual([]);
});

test('emptied again it leaves nothing, here, in the trash or on another device', async ({
	browser
}) => {
	const { page, context, notebook } = await someone(browser);
	const { page: laptop } = await anotherDevice(context);
	await laptop.goto(`/unfiled?ws=${notebook.id}`);
	const there = laptop.getByRole('navigation', { name: 'Notes in Unfiled' });
	await open(page);
	await title(page).fill('Tides');
	await text(page).click();
	await page.keyboard.type('- Low at six');
	await expect(there).toContainText('Tides');
	await page.keyboard.press('ControlOrMeta+a');
	await page.keyboard.press('Backspace');
	await title(page).fill('');
	await page.keyboard.press('Escape');
	await expect(there).not.toContainText('Untitled');
	await expect(there).not.toContainText('Tides');
	await synced(page);
	await expect.poll(() => notes(page, notebook.id)).toEqual([]);
	expect(await trash(page, notebook.id)).toEqual([]);
	// The same when the page goes while it is open.
	await open(page);
	await page.keyboard.type('x');
	await synced(page);
	await page.keyboard.press('Backspace');
	// On Android the editor reads what Backspace took 20 ms after the key.
	await page.waitForTimeout(100);
	await page.reload();
	await atHome(page);
	await synced(page);
	await expect.poll(() => notes(page, notebook.id)).toEqual([]);
	expect(await trash(page, notebook.id)).toEqual([]);
});

test('one with a title or a picture and no words is kept', async ({ browser }) => {
	const { page, notebook } = await someone(browser);
	await open(page);
	await title(page).fill('Only a name');
	await page.keyboard.press('Escape');
	await expect.poll(() => notes(page, notebook.id)).toMatchObject([{ title: 'Only a name' }]);

	await open(page);
	await expect(editor(page)).toBeFocused();
	// The dialog is closed while the picture is still being read.
	await page.evaluate(() => {
		const read = File.prototype.arrayBuffer;
		const held = new Promise<void>((go) => Object.assign(window, { go }));
		File.prototype.arrayBuffer = async function () {
			await held;
			return read.call(this);
		};
	});
	await page.evaluate((png) => {
		const data = new DataTransfer();
		const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
		data.items.add(new File([bytes], 'boat.png', { type: 'image/png' }));
		document.activeElement!.dispatchEvent(
			new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
		);
	}, pngBuffer(60, 40).toString('base64'));
	await page.waitForTimeout(300);
	await page.keyboard.press('Escape');
	await expect(quick(page)).toHaveCount(0);
	await page.evaluate(() => (window as unknown as { go: () => void }).go());
	await expect
		.poll(async () => (await bodies(page, notebook.id)).filter((b) => /^!\[boat\]/.test(b)))
		.toHaveLength(1);
});

for (const late of [false, true])
	test(`words another device put in it are never thrown away${late ? ', those that come after it is gone too' : ''}`, async ({
		browser
	}) => {
		const { page, context, notebook } = await someone(browser);
		await controlled(page);
		await open(page);
		await page.keyboard.type('Mine');
		await expect.poll(() => bodies(page, notebook.id)).toEqual(['Mine']);
		const [{ id }] = await notes(page, notebook.id);
		const { page: laptop, other } = await anotherDevice(context);
		await laptop.goto(noteAt(notebook.id, id));
		await expect(noteText(laptop)).toHaveText('Mine');
		await controlled(laptop);
		// Neither can know what the other writes.
		await offline(context, true);
		if (late) await offline(other, true);
		await noteText(laptop).click();
		await laptop.keyboard.press('ControlOrMeta+End');
		await laptop.keyboard.press('Enter');
		await laptop.keyboard.type('Theirs');
		if (!late) await expect.poll(() => bodies(laptop, notebook.id)).toEqual(['Mine\n\nTheirs']);
		await page.keyboard.press('ControlOrMeta+a');
		await page.keyboard.press('Backspace');
		await page.keyboard.press('Escape');
		await expect(quick(page)).toHaveCount(0);
		await offline(context, false);
		if (late) {
			await expect.poll(() => bodies(page, notebook.id)).toEqual([]);
			await offline(other, false);
		}
		await expect
			.poll(async () =>
				(await bodies(page, notebook.id)).map((b) => b.replace('&nbsp;', '').trim())
			)
			.toEqual(['Theirs']);
		expect(await trash(page, notebook.id)).toEqual([]);
		await page.goto(noteAt(notebook.id, id));
		await expect(noteText(page)).toContainText('Theirs');
		await expect(noteText(laptop)).toContainText('Theirs');
	});

test('in two tabs, both write in it at once', async ({ browser }) => {
	const { page, context, notebook } = await someone(browser);
	await open(page);
	await page.keyboard.type('One. ');
	await expect.poll(() => notes(page, notebook.id)).toHaveLength(1);
	const [{ id }] = await notes(page, notebook.id);
	const tab = await context.newPage();
	await tab.goto(noteAt(notebook.id, id));
	await expect(noteText(tab)).toHaveText('One. ');
	await noteText(tab).click();
	await tab.keyboard.press('Home');
	await Promise.all([
		page.keyboard.type('Two, from the dialog.', { delay: 25 }),
		tab.keyboard.type('Zero, from the tab. ', { delay: 30 })
	]);
	const want = 'Zero, from the tab. One. Two, from the dialog.';
	await expect.poll(() => says(page)).toBe(want);
	await expect(noteText(tab)).toHaveText(want);
	// Closed here, it stays open there.
	await page.keyboard.press('Escape');
	await tab.keyboard.press('End');
	await tab.keyboard.type(' Three.');
	await expect.poll(() => bodies(page, notebook.id)).toEqual([`${want} Three.`]);
});

test('its subnotebook is changed while it is written, and no word is lost', async ({ browser }) => {
	const { page, notebook } = await someone(browser);
	const { id: garden } = await makeSubnotebook(page, notebook.id, { name: 'Garden' });
	const { id: house } = await makeSubnotebook(page, notebook.id, { name: 'House', sort_key: 'a1' });
	await expect(page.getByRole('main').getByRole('link', { name: /House/ })).toBeVisible();
	await open(page);
	await expect(place(page).locator('option')).toHaveText(['Unfiled', 'Garden', 'House']);
	// Chosen before there is anything: there still is nothing.
	await place(page).selectOption('Garden');
	await page.waitForTimeout(700);
	expect(await notes(page, notebook.id)).toEqual([]);
	await text(page).click();
	await page.keyboard.type('Sow the beans');
	await place(page).selectOption('House');
	await text(page).click();
	await page.keyboard.press('ControlOrMeta+End');
	await page.keyboard.type(' and the peas');
	expect(await says(page)).toBe('Sow the beans and the peas');
	await done(page).click();
	await expect
		.poll(() => notes(page, notebook.id))
		.toMatchObject([{ body: 'Sow the beans and the peas', subnotebook_id: house }]);
	expect(garden).not.toBe(house);
});

test('another person’s words arrive in it as it moves, and leaving them is asked about', async ({
	browser
}) => {
	const owner = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ines');
	const mate = await newMember(owner.page, () => browser.newContext(SIGNED_OUT), 'Bo');
	const ws = mate.notebook.id;
	const page = owner.page;
	await makeSubnotebook(page, ws, { name: 'Garden' });
	const { id: house } = await makeSubnotebook(page, ws, { name: 'House', sort_key: 'a1' });
	await page.goto(`/?ws=${ws}`);
	await expect(page.getByRole('main').getByRole('link', { name: /House/ })).toBeVisible();
	await open(page);
	await place(page).selectOption('Garden');
	await text(page).click();
	await page.keyboard.type('Beans.');
	await expect.poll(() => notes(page, ws)).toHaveLength(1);
	const [{ id }] = await notes(page, ws);
	await mate.page.goto(noteAt(ws, id));
	await expect(noteText(mate.page)).toHaveText('Beans.');
	await noteText(mate.page).click();
	await mate.page.keyboard.press('Home');
	const typing = mate.page.keyboard.type('Peas, says Bo. ', { delay: 40 });
	await place(page).selectOption('House');
	await text(page).click();
	await page.keyboard.press('ControlOrMeta+End');
	await page.keyboard.type(' Leeks.', { delay: 30 });
	await typing;
	const want = 'Peas, says Bo. Beans. Leeks.';
	await expect.poll(() => says(page)).toBe(want);
	await expect.poll(() => notes(page, ws)).toMatchObject([{ body: want, subnotebook_id: house }]);
	// Bo, in the middle of a sentence as it went, was left to write on, and told.
	await expect(mate.page.getByText('was moved to House')).toBeVisible();
	await expect(noteText(mate.page)).toBeFocused();

	// Out of what Bo sees: first the question, and Escape answers only that.
	await place(page).selectOption('Unfiled');
	const ask = page.getByRole('dialog', { name: /to your Unfiled\?$/ });
	await expect(ask).toContainText('Everyone else in House loses this note');
	await axe(page);
	await page.keyboard.press('Escape');
	await expect(ask).toHaveCount(0);
	await expect(quick(page)).toBeVisible();
	await expect(place(page).locator('option:checked')).toHaveText('House');
	await place(page).selectOption('Unfiled');
	await ask.getByRole('button', { name: 'Move it' }).click();
	await expect(place(page).locator('option:checked')).toHaveText('Unfiled');
	await done(page).click();
	await expect.poll(() => notes(page, ws)).toMatchObject([{ body: want, subnotebook_id: null }]);
	expect(await notes(mate.page, ws)).toEqual([]);
});

test('someone who may write nowhere has their own Unfiled', async ({ browser }) => {
	const owner = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ines');
	const guest = await newMember(owner.page, () => browser.newContext(SIGNED_OUT), 'Gwen', 'guest');
	const ws = guest.notebook.id;
	const me = (await apiCall(guest.page, 'GET', '/me')).body.id as string;
	for (const [name, role] of [
		['To read', 'reader'],
		['To comment', 'commenter']
	]) {
		const { id } = await makeSubnotebook(owner.page, ws, { name });
		const shared = await apiCall(
			owner.page,
			'PUT',
			`/notebooks/${ws}/subnotebooks/${id}/people/${me}`,
			{ role }
		);
		expect(shared.status, JSON.stringify(shared.body)).toBeLessThan(300);
	}
	const { page } = guest;
	await page.goto(`/?ws=${ws}`);
	await expect(page.getByRole('main').getByRole('link', { name: /To read/ })).toBeVisible();
	await open(page);
	await expect(place(page).locator('option')).toHaveText(['Unfiled']);
	await page.keyboard.type('Mine alone.');
	await done(page).click();
	await expect
		.poll(() => notes(page, ws))
		.toMatchObject([{ body: 'Mine alone.', subnotebook_id: null }]);
	expect(await notes(owner.page, ws)).toEqual([]);
});

test('opened in full, it goes on where it was', async ({ browser }) => {
	const { page, notebook } = await someone(browser);
	const { id } = await makeSubnotebook(page, notebook.id, { name: 'Garden' });
	await expect(page.getByRole('main').getByRole('link', { name: /Garden/ })).toBeVisible();
	await open(page);
	await place(page).selectOption('Garden');
	await text(page).click();
	await expect(editor(page)).toBeFocused();
	await page.keyboard.type('Sow beans');
	await page.keyboard.press('Enter');
	await page.keyboard.type('In May');
	for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft');
	await quick(page).getByRole('button', { name: 'Open in full' }).click();
	await expect(page).toHaveURL(new RegExp(`/subnotebooks/${id}\\?note=`));
	await expect(quick(page)).toHaveCount(0);
	await expect(noteText(page)).toBeFocused();
	await page.keyboard.type(' or');
	await expect(noteText(page).locator('p')).toHaveText(['Sow beans', 'In or May']);
	await expect.poll(() => bodies(page, notebook.id)).toEqual(['Sow beans\n\nIn or May']);

	// With nothing in it yet it opens all the same, to be named.
	await page.goto(`/unfiled?ws=${notebook.id}`);
	await expect(page.getByRole('navigation', { name: 'Notes in Unfiled' })).toBeVisible();
	await open(page);
	await quick(page).getByRole('button', { name: 'Open in full' }).click();
	await expect(page).toHaveURL(/\/unfiled\?note=/);
	await expect(noteTitle(page)).toBeFocused();
});

test('Escape in a menu closes only that, and the palette takes its place', async ({ browser }) => {
	const { page, notebook } = await someone(browser);
	test.skip(onPhone(page), 'a phone has no Escape');
	const opener = page.locator('nav').getByRole('link', { name: /^Unfiled/ });
	await opener.focus();
	await open(page);
	await expect(editor(page)).toBeFocused();
	await page.keyboard.type('She recieved it. ');
	// A misspelled word's menu opens in reach of the keyboard.
	const wrong = quick(page).locator('.misspelled');
	await expect(wrong).toHaveCount(1, { timeout: 15_000 });
	await wrong.click({ button: 'right' });
	const menu = page.getByRole('menu');
	await expect(menu).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(menu).toHaveCount(0);
	await expect(editor(page)).toBeFocused();
	await wrong.click({ button: 'right' });
	await page.getByRole('menuitem', { name: 'received', exact: true }).click();
	await expect.poll(() => says(page)).toBe('She received it. ');

	await page.keyboard.press('ControlOrMeta+End');
	await page.keyboard.press('Enter');
	await page.keyboard.type('/');
	const blocks = quick(page).getByRole('listbox');
	await expect(blocks).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(blocks).toHaveCount(0);
	await expect(quick(page)).toBeVisible();
	await page.keyboard.press('Backspace');

	await page.keyboard.press('ControlOrMeta+k');
	const palette = page.getByRole('dialog', { name: 'Command palette' });
	await expect(palette).toBeVisible();
	await expect(quick(page)).toHaveCount(0);
	await page.keyboard.type('quick');
	await expect(palette.getByRole('option').first()).toContainText('Quick note');
	await page.keyboard.press('Enter');
	await expect(palette).toBeHidden();
	await expect(text(page)).toBeFocused();
	await page.keyboard.type('Another');
	await page.keyboard.press('Escape');
	await expect(opener).toBeFocused();
	await expect
		.poll(async () => (await bodies(page, notebook.id)).map((b) => b.trim()).sort())
		.toEqual(['Another', 'She received it.']);
});
