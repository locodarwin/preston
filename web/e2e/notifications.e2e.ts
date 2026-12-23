import { expect, request, test, type APIRequestContext, type Page } from '@playwright/test';
import { axe } from './axe';
import {
	apiCall,
	emailTo,
	INVITER,
	make,
	makeNote,
	newMember,
	newOwner,
	OWNER,
	pageAt,
	SIGNED_OUT,
	newPerson,
	startThread
} from './helpers';

test.use({ storageState: OWNER });

/** A thread, as a comment on it names it. */
interface Thread {
	note_id: string;
	thread_id: string;
}

/** A page of someone's with a thread they began, so they hear of what is said in it. */
async function discussed(page: Page, notebook: string, title: string): Promise<Thread> {
	const id = await makeNote(page, notebook, { title });
	return { note_id: id, thread_id: await startThread(page, notebook, id, 'What do you think?') };
}

/** Someone else's comment in a thread. */
async function answer(who: APIRequestContext, notebook: string, thread: Thread, body: string) {
	const said = await who.post(`/api/v1/notebooks/${notebook}/note-comments`, {
		data: { ...thread, body }
	});
	expect(said.status()).toBe(201);
}

const switcher = (page: Page) => page.getByRole('button', { name: /^Switch notebook/ });

test('a mention reaches the person, live, with a link to the note', async ({ page, browser }) => {
	const {
		context,
		page: dana,
		email,
		notebook
	} = await newMember(page, () => browser.newContext(SIGNED_OUT), 'Dana');
	const ws = notebook.id;
	const title = `Porch notes ${Date.now()}`;
	const id = await makeNote(page, ws, { title });

	// Dana looks at her own notebook, so following a link has to switch her.
	await switcher(dana).click();
	await dana.getByRole('button', { name: 'My Writing Subnotebooks' }).click();
	await expect(switcher(dana)).toContainText('My Writing Subnotebooks');
	await expect(dana.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();

	// A link with the notebook switches the owner to it and drops it from the URL.
	await page.goto(pageAt(ws, id));
	await expect(page.getByLabel('Note title')).toHaveValue(title);
	await expect(page).not.toHaveURL(/ws=/);

	// Mention Dana from the keyboard.
	await page.getByRole('button', { name: /^Comments on this page/ }).click();
	await page.getByRole('button', { name: 'Comment on the note' }).first().click();
	const box = page.getByLabel('Your comment on the note');
	await expect(box).toBeFocused();
	await page.keyboard.type('Hey @da');
	const people = page.getByRole('listbox', { name: 'People to mention' });
	await expect(people.getByRole('option', { name: 'Dana' })).toHaveAttribute(
		'aria-selected',
		'true'
	);
	// Screen readers hear that the list opened and what Enter now does.
	await expect(page.getByRole('status').filter({ hasText: 'to mention' })).toHaveText(
		/^\d+ (person|people) to mention\. Arrow keys to choose, Enter or Tab to pick/
	);
	await page.keyboard.press('Enter');
	await expect(people).toBeHidden();
	await expect(box).toHaveText(/^Hey @Dana\s$/);
	await expect(box.locator('.mention')).toHaveText('@Dana');
	await page.keyboard.type('can you start Monday?');
	// Escape closes the list and leaves the comment as it is.
	await page.keyboard.type(' @');
	await expect(people).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(people).toBeHidden();
	await expect(box).toBeVisible();
	await page.keyboard.press('Backspace');
	await page.keyboard.press('Backspace');
	await page
		.getByRole('form', { name: 'New comment' })
		.getByRole('button', { name: 'Comment', exact: true })
		.click();
	const thread = page.getByRole('article', { name: 'Comments on the note' });
	await expect(thread.locator('.mention')).toHaveText('@Dana');
	await expect(thread).toContainText('Hey @Dana can you start Monday?');

	// Dana's bell counts it without a reload.
	const bell = dana.getByRole('button', { name: 'Notifications, 1 unread' });
	await expect(bell).toBeVisible();
	await bell.click();
	const panel = dana.getByRole('dialog', { name: 'Notifications' });
	const item = panel.getByRole('link', { name: new RegExp(`mentioned you in ${title}`) });
	await expect(item).toContainText('Hey @Dana can you start Monday?');
	await expect(item).toContainText('Unread');
	await axe(dana);

	// Following it switches notebook, opens the page and marks it read.
	await item.click();
	await expect(panel).toBeHidden();
	await expect(dana.getByLabel('Note title')).toHaveValue(title);
	await expect(dana.getByRole('article', { name: 'Comments on the note' })).toBeVisible();
	await expect(dana).not.toHaveURL(/[?&](ws|n)=/);
	await dana.goto('/');
	await expect(switcher(dana)).toContainText(notebook.name);
	await expect(dana.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();

	// The email names who, where, and links back.
	const mail = await emailTo(email, new RegExp(`mentioned you in ${title}`));
	expect(mail).toContain('> Hey @Dana can you start Monday?');
	expect(mail).toMatch(new RegExp(`page=${id}`));
	expect(mail).toContain('/settings/notifications');

	// One opened from its email is marked read, as a click in the panel
	// marks it, and the link leaves the URL as it was.
	const me = (await apiCall(dana, 'GET', '/me')).body.id as string;
	await startThread(page, ws, id, `Also @[Dana](user:${me}) the brushes are in the shed.`);
	await expect(dana.getByRole('button', { name: 'Notifications, 1 unread' })).toBeVisible();
	const again = await emailTo(email, new RegExp(`mentioned you in ${title}`), 'the brushes');
	await dana.goto(again.match(/https?:\/\/\S+page=\S+/)![0]);
	await expect(dana.getByLabel('Note title')).toHaveValue(title);
	await expect(dana).not.toHaveURL(/[?&](ws|n)=/);
	await dana.goto('/');
	await expect(dana.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();

	// With no connection, the last list still shows.
	await context.setOffline(true);
	await dana.getByRole('button', { name: 'Notifications', exact: true }).click();
	await expect(panel.getByRole('link')).toHaveCount(2);
	await context.setOffline(false);
	await context.close();
});

test('notification settings save, and the test email arrives', async ({ browser }) => {
	const {
		context,
		page: lee,
		email
	} = await newPerson(
		() => browser.newContext({ ...SIGNED_OUT, timezoneId: 'America/Chicago' }),
		'Lee'
	);
	await lee.goto('/settings/notifications');
	await expect(lee.getByRole('heading', { name: 'What reaches you' })).toBeVisible();
	await expect(lee.getByText('America/Chicago, detected on this device')).toBeVisible();

	// Mentions always show in the app.
	const inApp = lee.getByRole('checkbox', { name: 'Mentions: in the app' });
	await expect(inApp).toBeDisabled();
	await expect(inApp).toBeChecked();
	await expect(inApp).toHaveAccessibleDescription('Mentions always show in the app.');

	const pageEmail = lee.getByRole('checkbox', { name: 'Comments on pages: email' });
	const inviteEmail = lee.getByRole('checkbox', { name: 'Accepted invites: email' });
	const mentionEmail = lee.getByRole('checkbox', { name: 'Mentions: email' });
	await expect(mentionEmail).toBeChecked();
	const was = await pageEmail.isChecked();
	await pageEmail.focus();
	await lee.keyboard.press('Space');
	await expect(pageEmail).toBeChecked({ checked: !was });
	await expect(lee.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
	await lee.reload();
	await expect(pageEmail).toBeChecked({ checked: !was });
	await axe(lee);

	// One save failing among several queued still ends on "Saved" once the
	// later ones, which carry everything, have gone through.
	let failed = false;
	await lee.route('**/api/v1/me/settings/notifications', async (route) => {
		if (route.request().method() !== 'PUT' || failed) return route.continue();
		failed = true;
		await new Promise((r) => setTimeout(r, 500));
		await route.fulfill({
			status: 503,
			json: { error: 'unavailable', message: 'Preston is restarting.' }
		});
	});
	const invited = await inviteEmail.isChecked();
	await pageEmail.setChecked(was, { force: true });
	await mentionEmail.setChecked(false, { force: true });
	await inviteEmail.setChecked(!invited, { force: true });
	await expect(lee.getByText('Preston is restarting.')).toBeVisible();
	await expect(lee.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
	await lee.unroute('**/api/v1/me/settings/notifications');
	await lee.reload();
	await expect(mentionEmail).not.toBeChecked();
	await expect(pageEmail).toBeChecked({ checked: was });
	await expect(inviteEmail).toBeChecked({ checked: !invited });

	await lee.getByRole('button', { name: 'Send a test email' }).click();
	await expect(lee.getByText('Test email sent')).toBeVisible();
	expect(await emailTo(email, /^Preston test email$/)).toContain(
		'This is the test email you asked for'
	);
	await context.close();
});

test('unread notifications go when what they are about is removed, and come back with it', async ({
	browser,
	isMobile
}) => {
	test.skip(isMobile, 'the bell behaves the same on a phone; this checks the count');
	// An owner signed in just now: deleting the notebook asks for that.
	const { context: ownerContext, page } = await newOwner(browser);
	const { page: dana, notebook } = await newMember(
		page,
		() => browser.newContext(SIGNED_OUT),
		'Dana'
	);
	const ws = notebook.id;
	const me = (await apiCall(dana, 'GET', '/me')).body.id as string;
	const subnotebook = await make(page, ws, 'subnotebooks', { type: 'novel', name: 'Porch' });
	const id = await makeNote(page, ws, { title: 'Repaint', subnotebook_id: subnotebook });
	await startThread(page, ws, id, `@[Dana](user:${me}) which color?`);

	const bell = dana.getByRole('button', { name: /^Notifications/ }).first();
	await expect(bell).toHaveAccessibleName(/1 unread/);

	// The bell follows with nothing reloaded.
	const remove = (value: string | null) =>
		apiCall(page, 'PATCH', `/notebooks/${ws}/subnotebooks/${subnotebook}`, { deleted_at: value });
	await remove(new Date().toISOString());
	await expect(bell).not.toHaveAccessibleName(/unread/);
	await bell.click();
	await expect(dana.getByText('Nothing yet.', { exact: false })).toBeVisible();
	await dana.keyboard.press('Escape');

	await remove(null);
	await expect(bell).toHaveAccessibleName(/1 unread/);

	// As with a notebook, for everyone in it.
	expect((await apiCall(page, 'DELETE', `/notebooks/${ws}`)).status).toBeLessThan(300);
	await expect(bell).not.toHaveAccessibleName(/unread/);
	await ownerContext.close();
});

test('a long list scrolls under the panel heading, never over it', async ({ browser }) => {
	const { page: dana, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Dana');
	const baseURL = test.info().project.use.baseURL!;
	// The notebook's owner, who answers Dana's thread, only ever through the API.
	const owner = await request.newContext({
		baseURL,
		storageState: INVITER,
		extraHTTPHeaders: { Origin: baseURL }
	});
	// A title of one long word, as well as a comment of one.
	const thread = await discussed(dana, notebook.id, `Scroll${'y'.repeat(170)} ${Date.now()}`);
	const long =
		'Ask the joiner whether the oak boards for the stairs arrive before the plaster dries';
	for (let i = 0; i < 14; i++) {
		const body = i === 3 ? 'x'.repeat(400) : `${long}, note ${i}.`;
		await answer(owner, notebook.id, thread, body);
	}
	await owner.dispose();

	await dana.getByRole('button', { name: 'Notifications, 14 unread' }).click();
	const panel = dana.getByRole('dialog', { name: 'Notifications' });
	await expect(panel.getByRole('link')).toHaveCount(14);
	const header = panel.locator('header');
	// Whatever is under the heading's middle and its corners belongs to it.
	const onTop = () =>
		header.evaluate((el) => {
			const r = el.getBoundingClientRect();
			return [
				[r.left + r.width / 2, r.top + r.height / 2],
				[r.left + 8, r.bottom - 4],
				[r.right - 8, r.bottom - 4]
			].every(([x, y]) => el.contains(document.elementFromPoint(x, y)));
		});
	for (const by of [40, 200, 10_000]) {
		await panel.evaluate((el, y) => el.scrollTo(0, y), by);
		expect(await onTop(), `scrolled ${by}px`).toBe(true);
		// A row hovered still keeps under it.
		await panel.getByRole('link').nth(4).hover();
		expect(await onTop(), `scrolled ${by}px, a row hovered`).toBe(true);
	}

	// Nothing in a row runs past the panel's sides, however long its words.
	const sides = await panel.evaluate((el) => {
		const box = el.getBoundingClientRect();
		return [...el.querySelectorAll('li, li *')].every((n) => {
			const r = n.getBoundingClientRect();
			return r.left >= box.left - 0.5 && r.right <= box.right + 0.5;
		});
	});
	expect(sides).toBe(true);
	expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('notifications can be cleared, one at a time or all at once', async ({ page, browser }) => {
	const {
		context,
		page: dana,
		notebook
	} = await newMember(page, () => browser.newContext(SIGNED_OUT), 'Dana');

	// Three, from answers in a thread of Dana's.
	const thread = await discussed(dana, notebook.id, `Clear me ${Date.now()}`);
	for (const body of ['First note', 'Second note', 'Third note']) {
		await make(page, notebook.id, 'note-comments', { ...thread, body });
	}

	await dana.getByRole('button', { name: 'Notifications, 3 unread' }).click();
	const panel = dana.getByRole('dialog', { name: 'Notifications' });
	await expect(panel.getByRole('link')).toHaveCount(3);
	await axe(dana);

	// One goes, the count with it, and focus stays in the list. It stays gone.
	await panel.getByRole('link', { name: /First note/ }).hover();
	const cleared = dana.waitForResponse((r) => r.request().method() === 'DELETE');
	await panel
		.getByRole('button', { name: /^Clear:/ })
		.last()
		.click();
	await cleared;
	await expect(panel.getByRole('link')).toHaveCount(2);
	await expect(panel.getByRole('link', { name: /First note/ })).toHaveCount(0);
	await expect(dana.getByRole('button', { name: 'Notifications, 2 unread' })).toBeVisible();
	await expect(panel.getByRole('button', { name: /^Clear:/ }).last()).toBeFocused();
	await dana.reload();
	await dana.getByRole('button', { name: 'Notifications, 2 unread' }).click();
	await expect(panel.getByRole('link')).toHaveCount(2);

	// Clear all asks first, and Keep keeps them.
	await panel.getByRole('button', { name: 'Clear all' }).click();
	await expect(panel.getByRole('button', { name: 'Keep' })).toBeFocused();
	await panel.getByRole('button', { name: 'Keep' }).click();
	await expect(panel.getByRole('link')).toHaveCount(2);
	await expect(panel.getByRole('button', { name: 'Clear all' })).toBeFocused();

	await panel.getByRole('button', { name: 'Clear all' }).click();
	// The list empties at once; the reload waits for the server to have cleared them.
	const clearedAll = dana.waitForResponse(
		(r) => r.request().method() === 'POST' && r.url().endsWith('/me/notifications/clear')
	);
	await panel.getByRole('button', { name: 'Clear', exact: true }).click();
	await expect(panel.getByRole('link')).toHaveCount(0);
	await expect(panel.getByText('Nothing yet.')).toBeVisible();
	await expect(dana.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();
	expect((await clearedAll).status()).toBe(204);
	await dana.reload();
	await expect(dana.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();
	await context.close();
});

test('a notebook set to Nothing tells nothing, and In the app only keeps to the list', async ({
	browser
}) => {
	const {
		context,
		page: dana,
		notebook
	} = await newPerson(() => browser.newContext(SIGNED_OUT), 'Dana');
	const baseURL = test.info().project.use.baseURL!;
	// The notebook's owner, who mentions Dana, only ever through the API.
	const owner = await request.newContext({
		baseURL,
		storageState: INVITER,
		extraHTTPHeaders: { Origin: baseURL }
	});
	const me = (await apiCall(dana, 'GET', '/me')).body as { id: string };
	const thread = await discussed(dana, notebook.id, `Quiet please ${Date.now()}`);
	const mention = (words: string) =>
		answer(owner, notebook.id, thread, `@[Dana](user:${me.id}) ${words}`);

	await dana.goto('/settings/notifications');
	const section = dana.getByRole('region', { name: 'By notebook' });
	await expect(section).toBeVisible();
	const choice = section.getByRole('combobox', { name: `Notifications from ${notebook.name}` });
	await expect(choice).toHaveValue('everything');
	await expect(
		section.getByRole('combobox', { name: 'Notifications from My Writing Subnotebooks' })
	).toBeVisible();
	await choice.selectOption({ label: 'Nothing' });
	await expect(dana.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
	await axe(dana);

	// The notebook menu marks it with a bell crossed out.
	await dana.getByRole('button', { name: /^Switch notebook/ }).click();
	const quiet = dana.getByRole('button', {
		name: `${notebook.name} Notifications off`,
		exact: true
	});
	await expect(quiet.getByRole('img', { name: 'Notifications off' })).toBeVisible();
	await expect(
		dana
			.getByRole('button', { name: 'My Writing Subnotebooks' })
			.getByRole('img', { name: 'Notifications off' })
	).toHaveCount(0);
	await dana.keyboard.press('Escape');

	// A mention there reaches nobody's list; one after In the app only does.
	await mention('first, while it is set to Nothing.');
	// Changes notify in turn: once the owner hears of Dana's reply, the
	// mention before it has had its say.
	const reply = `Noted ${Date.now()}`;
	await make(dana, notebook.id, 'note-comments', { ...thread, body: reply });
	await expect
		.poll(async () => JSON.stringify(await (await owner.get('/api/v1/me/notifications')).json()))
		.toContain(reply);
	await dana.reload();
	await expect(dana.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();
	await choice.selectOption({ label: 'In the app only' });
	await expect(dana.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
	await mention('second, in the app only.');
	await dana.getByRole('button', { name: 'Notifications, 1 unread' }).click();
	const panel = dana.getByRole('dialog', { name: 'Notifications' });
	await expect(panel.getByRole('link')).toHaveCount(1);
	await expect(panel.getByRole('link')).toContainText('second, in the app only.');
	await dana.keyboard.press('Escape');

	// It holds after a reload, and the bell in the menu goes.
	await dana.reload();
	await expect(choice).toHaveValue('app');
	await dana.getByRole('button', { name: /^Switch notebook/ }).click();
	await expect(dana.getByRole('button', { name: notebook.name, exact: true })).toBeVisible();
	await expect(dana.getByRole('img', { name: 'Notifications off' })).toHaveCount(0);
	await owner.dispose();
	await context.close();
});

test('read notifications can be hidden, each leaving once its page is left', async ({
	browser,
	isMobile
}) => {
	test.skip(isMobile, "a phone's comments cover the bell while a page is open");
	const { page: dana, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Dana');
	const baseURL = test.info().project.use.baseURL!;
	// The notebook's owner answers Dana's threads, only ever through the API.
	const owner = await request.newContext({
		baseURL,
		storageState: INVITER,
		extraHTTPHeaders: { Origin: baseURL }
	});
	const stamp = Date.now();
	const names = ['Alder', 'Birch', 'Cedar', 'Damson', 'Elm'];
	const ids: Record<string, string> = {};
	for (const name of names) {
		const thread = await discussed(dana, notebook.id, `${name} ${stamp}`);
		ids[name] = thread.note_id;
		await answer(owner, notebook.id, thread, `About the ${name.toLowerCase()}`);
	}
	await owner.dispose();

	const bell = dana.getByRole('button', { name: /^Notifications/ }).first();
	const panel = dana.getByRole('dialog', { name: 'Notifications' });
	const link = (name: string) =>
		panel.getByRole('link', { name: new RegExp(`About the ${name.toLowerCase()}`) });
	const open = async () => {
		await bell.click();
		await expect(panel).toBeVisible();
	};
	const close = async () => {
		await dana.keyboard.press('Escape');
		await expect(panel).toBeHidden();
	};
	const choose = async (name: string) => {
		await link(name).click();
		await expect(panel).toBeHidden();
		await expect(dana).toHaveURL(new RegExp(`page=${ids[name]}`));
	};

	// Off by default: read ones show.
	await open();
	await expect(panel.getByRole('link')).toHaveCount(5);
	const toggle = panel.getByRole('checkbox', { name: 'Hide read' });
	await expect(toggle).not.toBeChecked();
	await choose('Alder');
	await open();
	await expect(panel.getByRole('link')).toHaveCount(5);
	await panel.getByText('Hide read', { exact: true }).click();
	await expect(toggle).toBeChecked();
	// Alder is read, but its page is open, so it stays until the list closes.
	await expect(panel.getByRole('link')).toHaveCount(5);
	await axe(dana);
	await close();
	await open();
	await expect(panel.getByRole('link')).toHaveCount(4);
	await expect(link('Alder')).toHaveCount(0);

	// Opened: listed while its page is open, gone once another page opens.
	await choose('Birch');
	await open();
	await expect(link('Birch')).toBeVisible();
	await choose('Cedar');
	await open();
	await expect(link('Birch')).toHaveCount(0);
	await expect(link('Cedar')).toBeVisible();

	// Gone once its page is left.
	await choose('Damson');
	await dana
		.getByRole('navigation', { name: 'Main' })
		.getByRole('link', { name: 'Notebook', exact: true })
		.click();
	await expect(dana).not.toHaveURL(/page=/);
	await open();
	await expect(link('Damson')).toHaveCount(0);
	await expect(link('Cedar')).toHaveCount(0);
	await expect(panel.getByRole('link')).toHaveCount(1);

	// Mark all read keeps the list until it closes.
	await panel.getByRole('button', { name: 'Mark all read' }).click();
	await expect(link('Elm')).toBeVisible();
	await close();
	await open();
	await expect(panel.getByRole('link')).toHaveCount(0);
	await expect(panel.getByText('No unread notifications.')).toBeVisible();

	// Nothing was deleted: turned off, they all show again.
	await panel.getByText('Hide read', { exact: true }).click();
	await expect(toggle).not.toBeChecked();
	await expect(panel.getByRole('link')).toHaveCount(5);
	await close();

	// The same switch in Settings, which follows the person.
	await dana.goto('/settings/notifications');
	const setting = dana.getByRole('checkbox', { name: 'Hide read notifications' });
	await expect(setting).not.toBeChecked();
	await dana.getByText('Hide read notifications', { exact: true }).click();
	await expect(setting).toBeChecked();
	await open();
	await expect(panel.getByRole('checkbox', { name: 'Hide read' })).toBeChecked();
	await expect(panel.getByText('No unread notifications.')).toBeVisible();
	await close();
	await dana.reload();
	await expect(dana.getByRole('checkbox', { name: 'Hide read notifications' })).toBeChecked();
});

test('with read ones hidden, Show older goes back until an unread one shows', async ({
	browser
}) => {
	const { page: dana, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Dana');
	const baseURL = test.info().project.use.baseURL!;
	const owner = await request.newContext({
		baseURL,
		storageState: INVITER,
		extraHTTPHeaders: { Origin: baseURL }
	});
	const thread = await discussed(dana, notebook.id, `Older pages ${Date.now()}`);
	// Two pages and one more (the panel loads 30 at a time): all but the oldest read.
	for (let i = 0; i < 61; i++) {
		await answer(owner, notebook.id, thread, i === 0 ? 'The oldest word' : `Word ${i}`);
	}
	await owner.dispose();
	const all = async () =>
		(await apiCall(dana, 'GET', '/me/notifications?limit=100')).body.items as {
			id: string;
			body: string;
		}[];
	await expect.poll(async () => (await all()).length).toBe(61);
	const listed = await all();
	const oldest = listed.find((n) => n.body.includes('The oldest word'))!;
	const read = (ids: string[]) =>
		dana.evaluate(async (ids) => {
			for (const id of ids) {
				const res = await fetch(`/api/v1/me/notifications/${id}/read`, { method: 'POST' });
				if (!res.ok) throw new Error(`read ${id}: ${res.status}`);
			}
		}, ids);
	await read(listed.filter((n) => n.id !== oldest.id).map((n) => n.id));

	const bell = dana.getByRole('button', { name: /^Notifications/ }).first();
	const panel = dana.getByRole('dialog', { name: 'Notifications' });
	await bell.click();
	await panel.getByText('Hide read', { exact: true }).click();
	await expect(panel.getByText('No unread notifications.')).toBeVisible();
	await expect(panel.getByRole('link')).toHaveCount(0);

	// One press goes past both pages of read ones, busy while it loads.
	let release = () => {};
	const held = new Promise<void>((r) => (release = r));
	await dana.route(/\/api\/v1\/me\/notifications\?.*before=/, async (route) => {
		await held;
		await route.continue();
	});
	const more = panel.getByRole('button', { name: 'Show older' });
	await more.click();
	await expect(more).toBeDisabled();
	await expect(more).toHaveAttribute('aria-busy', 'true');
	release();
	await expect(panel.getByRole('link', { name: /The oldest word/ })).toBeVisible();
	await expect(panel.getByRole('link')).toHaveCount(1);
	// That was the end of the list.
	await expect(more).toHaveCount(0);
	await dana.unrouteAll();
	await dana.keyboard.press('Escape');
	await expect(panel).toBeHidden();

	// With nothing unread further back, it says so rather than seeming to do nothing.
	await read([oldest.id]);
	await bell.click();
	await expect(panel.getByText('No unread notifications.')).toBeVisible();
	await more.click();
	await expect(panel.getByText('No unread notifications further back.')).toBeVisible();
	await expect(panel.getByRole('link')).toHaveCount(0);
	await expect(more).toHaveCount(0);
	await axe(dana);
});
