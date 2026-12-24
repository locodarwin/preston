// The last words before a session or a page ends: typed a moment ago, or still being
// written, in a note, its title, a field, another name, a comment or a Quick note.
// They are sent, or kept for whoever wrote them, or the person is asked first.
import { expect, routed, test, type Browser, type BrowserContext, type Page } from './test';
import { SERVER } from '../playwright.config';
import {
	apiCall,
	atHome,
	makeNote,
	make,
	newMember,
	newOwner,
	noteAt,
	noteText,
	noteTitle,
	serverNote,
	serverSignIn,
	SIGNED_OUT,
	synced
} from './helpers';

test.use(SIGNED_OUT);
const POSTED = '**/api/v1/auth/sign-out*';

/** Someone in a notebook whose owner can look at what the server has. */
async function person(browser: Browser, name: string) {
	const { page: owner } = await newOwner(browser, 'Owen');
	const made = await newMember(owner, () => browser.newContext(SIGNED_OUT), name);
	const { page, notebook } = made;
	const id = await makeNote(page, notebook.id, { title: 'The harbor', aliases: ['Quay'] });
	const field = await make(page, notebook.id, 'note-fields', {
		note_id: id,
		name: 'Tide',
		kind: 'long_text',
		value: '',
		sort_key: 'a0'
	});
	const at = noteAt(notebook.id, id);
	const body = async () => (await serverNote(owner, notebook.id, id)).body;
	return { ...made, owner, id, field, at, body };
}
type Person = Awaited<ReturnType<typeof person>>;

/** Ends this browser's session, as signing out of it from another device does. */
async function endSession(context: BrowserContext) {
	const ended = await context.request.post('/api/v1/auth/sign-out', {
		headers: { Origin: SERVER }
	});
	expect(ended.ok()).toBe(true);
}
async function openNote(page: Page, at: string) {
	await page.goto(at);
	await expect(noteText(page)).toBeVisible();
}
/** Signs out as the button does where there is one, and on a phone from Settings. */
const signOut = (page: Page) => page.getByRole('button', { name: 'Sign out', exact: true }).click();
const alerts = (page: Page, text: RegExp | string) =>
	page.getByRole('alert').filter({ hasText: text });

const commentBox = (page: Page) => page.getByLabel('Your comment on the note');
/** The comments beside the note, however wide the window is. */
async function showComments(page: Page) {
	await expect(noteText(page)).toBeVisible();
	const button = page.getByRole('button', { name: /^Comments on this note/ });
	if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
}
async function beginComment(page: Page) {
	await showComments(page);
	await page.getByRole('button', { name: 'Comment on the note' }).first().click();
	await expect(commentBox(page)).toBeFocused();
}

/** Where words go in a note: how to write there, and to see what is there. */
const PLACES: Record<
	string,
	{ write: (page: Page) => Promise<void>; says: (p: Person) => Promise<string> }
> = {
	text: {
		write: (page) => noteText(page).click(),
		says: (p) => p.body()
	},
	title: {
		write: async (page) => {
			await noteTitle(page).click();
			await page.keyboard.press('End');
		},
		says: async (p) => (await serverNote(p.owner, p.notebook.id, p.id)).title
	},
	field: {
		write: async (page) => {
			const field = page.getByLabel('Tide', { exact: true });
			await field.click();
			await expect(field).toBeFocused();
		},
		says: async (p) => {
			const res = await p.owner.request.get(
				`/api/v1/notebooks/${p.notebook.id}/note-fields/${p.field}`
			);
			return (await res.json()).value;
		}
	},
	'other name': {
		write: async (page) => {
			const name = page.getByLabel('Another name');
			await name.click();
			await expect(name).toBeFocused();
		},
		says: async (p) => (await serverNote(p.owner, p.notebook.id, p.id)).aliases.join()
	}
};

for (const [place, { write, says }] of Object.entries(PLACES)) {
	test(`in a note's ${place}, they outlast a session ended elsewhere, a closed tab and a reload`, async ({
		browser
	}) => {
		const p = await person(browser, 'Ada');
		await openNote(p.page, p.at);
		await synced(p.page);
		await write(p.page);
		await p.page.keyboard.type(' ended');
		await endSession(p.context);
		await p.page.keyboard.type(' last');
		await expect(p.page).toHaveURL(/login/);
		await expect(alerts(p.page, 'Sign in again to send')).toBeVisible();
		const back = await serverSignIn(p.context, p.email);
		await expect.poll(() => says(p)).toContain('ended last');

		await openNote(back, p.at);
		await write(back);
		await back.keyboard.press('End');
		await back.keyboard.type(' reload');
		await back.reload();
		await expect.poll(() => says(p)).toContain('reload');

		await write(back);
		await back.keyboard.press('End');
		await back.keyboard.type(' closed');
		await back.close();
		const again = await p.context.newPage();
		await openNote(again, p.at);
		await expect.poll(() => says(p)).toContain('closed');
	});
}

routed(
	'what is typed after Sign out is pressed is kept until the person is back',
	async ({ browser, isMobile }) => {
		test.skip(isMobile, 'a phone signs out from Settings, away from the text');
		const p = await person(browser, 'Ada');
		const { page, context } = p;
		await openNote(page, p.at);
		await noteText(page).click();
		await page.keyboard.type('Before.');
		let go = () => {};
		const held = new Promise<void>((done) => (go = done));
		// The server ends the session at once, and its answer is long on its way.
		await context.route(POSTED, async (route) => {
			const answer = await route.fetch();
			await held;
			await route.fulfill({ response: answer });
		});
		const asked = page.waitForRequest(POSTED);
		await signOut(page);
		await asked;
		await noteText(page).click();
		await page.keyboard.press('End');
		await page.keyboard.type(' After.');
		go();
		await expect(page).toHaveURL(/login/);
		await expect(alerts(page, 'Sign in again to send')).toBeVisible();
		await context.unroute(POSTED);
		await serverSignIn(context, p.email);
		await expect.poll(p.body).toContain('Before. After.');
	}
);

test('signing out in one window keeps what was just typed in another, for that person alone', async ({
	browser
}) => {
	const p = await person(browser, 'Ada');
	const { page, context } = p;
	const { email: other } = await newMember(p.owner, () => browser.newContext(SIGNED_OUT), 'Ned');
	await openNote(page, p.at);
	await synced(page);
	const window = await context.newPage();
	// It hears nothing from the other, as when the browser has put that one to sleep.
	await window.addInitScript(() => Reflect.deleteProperty(globalThis, 'BroadcastChannel'));
	await window.goto('/settings/security');
	const out = window.getByRole('button', { name: 'Sign out', exact: true }).first();
	await expect(out).toBeVisible();
	await noteText(page).click();
	await out.click({ trial: true });
	// Pressed within half a second of the last letter, before it is saved.
	await page.keyboard.type('Two windows.');
	await out.click();
	await expect(window).toHaveURL(/login/);
	await expect(page).toHaveURL(/login/);

	// Somebody else signs in: nothing of it is theirs, or sent as theirs.
	const errors: string[] = [];
	const ned = await serverSignIn(context, other);
	ned.on('console', (m) => m.type() === 'warning' && errors.push(m.text()));
	await synced(ned);
	expect(await ned.evaluate(() => JSON.stringify({ ...localStorage }))).not.toContain(
		'note_update'
	);
	expect(errors).toEqual([]);
	expect(await p.body()).toBe('');
	await expect(ned.getByRole('link', { name: /^Recovered text/ })).toHaveCount(0);
	await endSession(context);
	await ned.goto('/login');

	const back = await serverSignIn(context, p.email);
	// Here, and nowhere else.
	await back.goto('/recovered');
	await expect(back.getByRole('article', { name: 'The harbor' })).toContainText('Two windows.');
});

test('signing out in one window first sends what was just typed in another', async ({
	browser
}) => {
	const p = await person(browser, 'Ada');
	const { page, context } = p;
	await openNote(page, p.at);
	await synced(page);
	const window = await context.newPage();
	await window.goto('/settings/security');
	const out = window.getByRole('button', { name: 'Sign out', exact: true }).first();
	await expect(out).toBeVisible();
	await noteText(page).click();
	await out.click({ trial: true });
	await page.keyboard.type('Two windows.');
	await out.click();
	await expect(window).toHaveURL(/login/);
	expect(await p.body()).toBe('Two windows.');
});

test('and if the same person comes back, it is sent', async ({ browser, isMobile }) => {
	test.skip(isMobile, 'the same as at a desk');
	const p = await person(browser, 'Ada');
	const { page, context } = p;
	await openNote(page, p.at);
	await synced(page);
	const window = await context.newPage();
	await window.goto('/');
	await atHome(window);
	await noteText(page).click();
	await page.keyboard.type('Two windows.');
	await signOut(window);
	await expect(window).toHaveURL(/login/);
	await expect(page).toHaveURL(/login/);
	await serverSignIn(context, p.email);
	await expect.poll(p.body).toContain('Two windows.');
});

routed(
	'someone else signing in leaves what was not sent in Recovered text',
	async ({ browser }) => {
		const p = await person(browser, 'Ada');
		const { page, context } = p;
		const { email: other } = await newMember(p.owner, () => browser.newContext(SIGNED_OUT), 'Ned');
		await openNote(page, p.at);
		await synced(page);
		await context.route('**/sync/push', (route) => route.abort());
		await noteText(page).click();
		await page.keyboard.type('Never sent.');
		// The page closes before it hears that the session is over.
		await page.close();
		await endSession(context);
		await context.unroute('**/sync/push');
		const ned = await serverSignIn(context, other);
		await synced(ned);
		expect(await p.body()).toBe('');
		await expect(ned.getByRole('link', { name: /^Recovered text/ })).toHaveCount(0);
		await endSession(context);
		await ned.goto('/login');
		const back = await serverSignIn(context, p.email);
		await back.goto('/recovered');
		const kept = back.getByRole('article', { name: 'The harbor' });
		await expect(kept).toContainText('Never sent.');
		await expect(kept).toContainText('Someone else signed in');
	}
);

routed(
	'Sign out anyway asks again when more was written since it warned',
	async ({ browser, isMobile }) => {
		test.skip(isMobile, 'a phone signs out from Settings, away from the text');
		const p = await person(browser, 'Ada');
		const { page, context } = p;
		await openNote(page, p.at);
		await synced(page);
		await context.route('**/sync/push', (route) => route.abort());
		await noteText(page).click();
		await page.keyboard.type('One.');
		await signOut(page);
		await expect(alerts(page, '1 change not sent yet')).toBeVisible();
		await noteText(page).click();
		await page.keyboard.press('End');
		await page.keyboard.type(' Two.');
		await page.getByRole('button', { name: 'Sign out anyway' }).click();
		await expect(alerts(page, '2 changes not sent yet')).toBeVisible();
		// The first warning fades as the second comes.
		await expect(page.getByRole('button', { name: 'Sign out anyway' })).toHaveCount(1);
		await expect(page).not.toHaveURL(/login/);
		await page.getByRole('button', { name: 'Sign out anyway' }).click();
		await expect(page).toHaveURL(/login/);
		// Those the person let go of are gone.
		await context.unroute('**/sync/push');
		const back = await serverSignIn(context, p.email);
		await synced(back);
		expect(await p.body()).toBe('');
	}
);

test('a comment being written is there after a reload, a closed tab and another note', async ({
	browser
}) => {
	const p = await person(browser, 'Ada');
	const { page, context } = p;
	const other = await makeNote(page, p.notebook.id, { title: 'Elsewhere' });
	await openNote(page, p.at);
	await beginComment(page);
	await page.keyboard.type('Is this');
	await page.reload();
	await showComments(page);
	const box = commentBox(page);
	await expect(box).toHaveText('Is this');
	await box.click();
	await page.keyboard.press('End');
	await page.keyboard.type(' right?');
	await page.close();
	const tab = await context.newPage();
	await openNote(tab, noteAt(p.notebook.id, other));
	await expect(commentBox(tab)).toHaveCount(0);
	await openNote(tab, p.at);
	await showComments(tab);
	await expect(commentBox(tab)).toHaveText('Is this right?');

	// Posted, it is over; so is one that is dropped.
	await tab.getByRole('button', { name: 'Comment', exact: true }).click();
	const thread = tab.getByRole('article', { name: 'Comments on the note' });
	await expect(thread.getByText('Is this right?')).toBeVisible();
	const reply = thread.getByRole('textbox');
	await reply.click();
	await tab.keyboard.type('Half a reply');
	await tab.reload();
	await showComments(tab);
	await thread.getByRole('button', { name: 'On the whole note' }).click();
	await expect(reply).toHaveText('Half a reply');
	await tab.getByRole('button', { name: 'Reply', exact: true }).click();
	await expect(thread.getByRole('listitem').filter({ hasText: 'Half a reply' })).toBeVisible();
	await expect(reply).toHaveText('');

	await thread.getByRole('button', { name: 'Edit', exact: true }).first().click();
	const edit = thread.getByLabel('Edit comment');
	await expect(edit).toBeFocused();
	await tab.keyboard.press('End');
	await tab.keyboard.type(' Surely.');
	await tab.reload();
	await showComments(tab);
	await expect(edit).toHaveText('Is this right? Surely.');
	await thread.getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(edit).toHaveCount(0);
	await tab.reload();
	await showComments(tab);
	await expect(thread.getByText('Is this right?')).toBeVisible();
	await expect(edit).toHaveCount(0);
	expect(
		await tab.evaluate(() =>
			Object.keys(localStorage).filter((k) => k.startsWith('preston.drafts'))
		)
	).toEqual([]);
});

test('a comment being written outlasts a session that ends, and signing out asks about it', async ({
	browser,
	isMobile
}) => {
	const p = await person(browser, 'Ada');
	const { page, context } = p;
	await openNote(page, p.at);
	await beginComment(page);
	await page.keyboard.type('Not posted');
	await endSession(context);
	await page.keyboard.type(' yet');
	// Something asks the server.
	await page.evaluate(() => dispatchEvent(new Event('online')));
	await expect(page).toHaveURL(/login/);
	const back = await serverSignIn(context, p.email);
	await openNote(back, p.at);
	await showComments(back);
	await expect(commentBox(back)).toHaveText('Not posted yet');
	if (isMobile) return;

	await signOut(back);
	await expect(alerts(back, '1 comment not posted yet')).toBeVisible();
	await expect(back).not.toHaveURL(/login/);
	await expect(commentBox(back)).toHaveText('Not posted yet');
	await back.getByRole('button', { name: 'Sign out anyway' }).click();
	await expect(back).toHaveURL(/login/);
	expect(
		await back.evaluate(() =>
			Object.keys(localStorage).filter((k) => k.startsWith('preston.drafts'))
		)
	).toEqual([]);
});

test('a Quick note keeps its last words when the session ends, and as another window signs out', async ({
	browser,
	isMobile
}) => {
	const p = await person(browser, 'Ada');
	const { context } = p;
	let page = p.page;
	const quick = () => page.getByRole('dialog', { name: 'Quick note' });
	const open = async () => {
		await page.goto(`/?ws=${p.notebook.id}`);
		await atHome(page);
		await synced(page);
		if (isMobile) await page.locator('nav.tabs').getByRole('button', { name: 'Quick note' }).tap();
		else await page.keyboard.press('n');
		await expect(quick().locator('.doc-body[contenteditable="true"]')).toBeFocused();
	};
	const unfiled = async () => {
		const res = await context.request.get(`/api/v1/notebooks/${p.notebook.id}/notes`);
		const { items } = (await res.json()) as { items: { title: string; body: string }[] };
		return items.map((n) => `${n.title}|${n.body.trim()}`);
	};
	await open();
	await page.keyboard.type('Ended');
	await endSession(context);
	await page.keyboard.type(' last');
	await quick().getByLabel('Title').click();
	await page.keyboard.type('Boat');
	await expect(page).toHaveURL(/login/);
	page = await serverSignIn(context, p.email);
	await expect.poll(unfiled).toContain('Boat|Ended last');

	// Another window signs out right after a letter in this one.
	await open();
	const window = await context.newPage();
	await window.goto('/settings/security');
	const out = window.getByRole('button', { name: 'Sign out', exact: true }).first();
	await out.click({ trial: true });
	await page.keyboard.type('Second');
	await out.click();
	await expect(page).toHaveURL(/login/);
	page = await serverSignIn(context, p.email);
	await expect.poll(unfiled).toContain('|Second');
});

routed(
	'switching accounts in another window keeps what was just typed, and in Recovered text',
	async ({ browser }) => {
		const p = await person(browser, 'Ada');
		const { page, context } = p;
		const { email: other } = await newMember(p.owner, () => browser.newContext(SIGNED_OUT), 'Ned');
		await openNote(page, p.at);
		await synced(page);
		await page.route('**/sync/push', (route) => route.abort());
		await noteText(page).click();
		await page.keyboard.type('Before Ned.');
		// The browser is Ned's from here on, and Ada's window starts again as Ned.
		const ned = await serverSignIn(context, other);
		await atHome(ned);
		await expect(noteText(page)).toHaveCount(0);
		await expect(ned.getByRole('link', { name: /^Recovered text/ })).toHaveCount(0);
		expect(await p.body()).toBe('');
		await endSession(context);
		await ned.goto('/login');
		const back = await serverSignIn(context, p.email);
		await back.goto('/recovered');
		const kept = back.getByRole('article', { name: 'The harbor' });
		await expect(kept).toContainText('Before Ned.');
		await expect(kept).toContainText('Someone else signed in');
	}
);

test('a comment on some words, and one on what has gone since', async ({ browser, isMobile }) => {
	test.skip(isMobile, 'the same boxes, in a sheet');
	const p = await person(browser, 'Ada');
	const { page } = p;
	await openNote(page, p.at);
	await noteText(page).click();
	await page.keyboard.type('Harbor');
	await noteText(page)
		.getByText('Harbor')
		.dblclick({ position: { x: 12, y: 10 } });
	// The bar over the words comes once the editor knows they are selected.
	await page
		.getByRole('toolbar', { name: 'Formatting' })
		.getByRole('button', { name: 'Comment' })
		.click();
	const box = page.getByLabel('Your comment on the selected words');
	await expect(box).toBeFocused();
	await page.keyboard.type('Which one?');
	await page.reload();
	await showComments(page);
	await expect(box).toHaveText('Which one?');
	await expect(page.getByRole('form', { name: 'New comment' })).toContainText('Harbor');
	// Taking it up again takes nothing from whoever writes in the note.
	await expect(box).not.toBeFocused();
	// One begun by hand does, and dropping it brings the first back.
	await noteText(page).click();
	await page.keyboard.press('End');
	await page.keyboard.press('ControlOrMeta+Shift+m');
	await expect(commentBox(page)).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(box).toHaveText('Which one?');
	await synced(page);

	const gone = await p.owner.request.delete(`/api/v1/notebooks/${p.notebook.id}/notes/${p.id}`, {
		headers: { Origin: SERVER }
	});
	expect(gone.ok()).toBe(true);
	await page.goto('/');
	await synced(page);
	await signOut(page);
	await expect(page).toHaveURL(/login/);
	const back = await serverSignIn(p.context, p.email);
	await back.goto('/recovered');
	await expect(back.getByRole('article')).toContainText('Which one?');
});

test('a title being typed as the note goes to the trash elsewhere goes along with it', async ({
	browser
}) => {
	const p = await person(browser, 'Ada');
	const { page } = p;
	await openNote(page, p.at);
	await noteTitle(page).fill('');
	const words = 'The harbor in winter ';
	await page.keyboard.type(words);
	// Digits: no key of them does anything once the title is not there.
	const digits = '1234567890'.repeat(4);
	const gone = apiCall(p.owner, 'DELETE', `/notebooks/${p.notebook.id}/notes/${p.id}`);
	await page.keyboard.type(digits, { delay: 25 });
	expect((await gone).status).toBe(204);
	await expect(noteTitle(page)).toHaveCount(0);
	await synced(page);
	// All that was typed by the time it went is in the trash with it.
	const title = async () => {
		const { body } = await apiCall(p.owner, 'GET', `/notebooks/${p.notebook.id}/trash`);
		return String(body[0].fields.title);
	};
	await expect.poll(title).toContain(words.trim());
	expect((words + digits).startsWith(await title())).toBe(true);
});

test('a name put aside half typed is one name, not two', async ({ browser }) => {
	const p = await person(browser, 'Ada');
	const { page } = p;
	await openNote(page, p.at);
	await PLACES['other name']!.write(page);
	await page.keyboard.type('The old');
	const names = async () => (await serverNote(p.owner, p.notebook.id, p.id)).aliases;
	// Another window comes in front, or the phone puts Preston aside.
	await page.evaluate(() => {
		Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
		document.dispatchEvent(new Event('visibilitychange'));
		Reflect.deleteProperty(document, 'visibilityState');
	});
	await expect.poll(names).toEqual(['Quay', 'The old']);
	await page.keyboard.type(' quay');
	await page.keyboard.press('Enter');
	await expect.poll(names).toEqual(['Quay', 'The old quay']);
	await expect(page.getByLabel('Another name')).toHaveValue('');
});

test("the names of a template's fields outlast a reload", async ({ browser }) => {
	const p = await person(browser, 'Ada');
	const { page } = p;
	const id = await make(page, p.notebook.id, 'note-templates', {
		name: 'Boat',
		color: 'teal',
		fields: [{ id: crypto.randomUUID(), name: 'Mast', kind: 'short_text' }]
	});
	await page.goto(`/unfiled?ws=${p.notebook.id}&template=${id}`);
	const field = page.getByLabel('Name of field 1');
	await field.fill('Masts');
	await page.reload();
	await expect(field).toHaveValue('Masts');
});
