import {
	expect,
	request,
	test,
	type Browser,
	type BrowserContext,
	type Locator,
	type Page
} from '@playwright/test';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { deflateSync } from 'node:zlib';
import { settle } from './axe';
import { emailsIn, newestLinkIn, newLinkIn } from './mail';

export const DATA = join(import.meta.dirname, '../..', process.env.PRESTON_E2E_DIR || 'tmp/e2e');
export const OWNER = join(
	import.meta.dirname,
	`.auth/${process.env.PRESTON_E2E_PORT || '4273'}-owner.json`
);
export const INVITER = join(
	import.meta.dirname,
	`.auth/${process.env.PRESTON_E2E_PORT || '4273'}-inviter.json`
);

/** Context options for a browser nobody has signed in on. */
export const SIGNED_OUT = { storageState: { cookies: [], origins: [] } };

/** Waits for the notebook's own page, which has the notebook's name over it. */
export async function atHome(page: Page) {
	await expect(page).toHaveURL((url) => url.pathname === '/');
	await expect(page.getByRole('heading', { level: 1 })).toBeAttached();
	// Signed out, "/" leads on to the sign-in page, which has such a heading too.
	await expect(page).toHaveURL((url) => url.pathname === '/');
}

/** Waits for the notebook's own page to say there is no subnotebook in it. */
export async function noSubnotebooks(page: Page) {
	await expect(
		page.locator('#main').getByText(/^(Make your first subnotebook|None yet\.)/)
	).toBeVisible();
}

/** A fresh address for each test, so parallel tests never share a mailbox. */
export function uniqueEmail(prefix: string): string {
	return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
}

const MAIL = join(DATA, 'mail');

/** Waits for an email to an address that carries a sign-in or invite link, and returns the newest one's. */
export const linkFromEmail = (to: string): Promise<string> => newLinkIn(MAIL, to, '', 10_000);

/**
 * Signs an existing account in afresh, in a context of its own, by an
 * emailed link: for what needs a sign-in from the last ten minutes, which
 * the session made when the run began may no longer be on a slow machine.
 */
export async function freshSignIn(context: BrowserContext, email: string): Promise<Page> {
	const page = await context.newPage();
	const before = newestLinkIn(MAIL, email);
	await page.goto('/login');
	await page.getByLabel(/email/i).fill(email);
	await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
	await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
	await page.goto(await newLinkIn(MAIL, email, before));
	await atHome(page);
	return page;
}

/**
 * Signs an existing account in afresh with a link made at the server
 * (`preston user login-link`), for what needs a sign-in from the last ten
 * minutes when the address may have used up its five emailed links this
 * hour, as the shared owner's does in a whole run.
 */
export async function serverSignIn(context: BrowserContext, email: string): Promise<Page> {
	const { stdout } = await promisify(execFile)(join(import.meta.dirname, '../../bin/preston'), [
		'user',
		'login-link',
		email,
		'--data-dir',
		join(DATA, 'data')
	]);
	const token = new URL(stdout.trim()).searchParams.get('token');
	const page = await context.newPage();
	await page.goto(`/auth/link?token=${token}`);
	// This browser didn't ask for it, so the page asks first.
	await page.getByRole('button', { name: `Sign in to ${email}` }).click();
	await atHome(page);
	return page;
}

/**
 * Waits for an email to an address whose subject matches, and whose text
 * holds some words if given, and returns it.
 */
export async function emailTo(to: string, subject: RegExp, holding = ''): Promise<string> {
	let found = '';
	await expect
		.poll(
			() => {
				found =
					emailsIn(MAIL).find(
						(text) =>
							text.includes(`To: ${to}\r\n`) &&
							subject.test(text.match(/^Subject: (.*)\r$/m)?.[1] ?? '') &&
							text.includes(holding)
					) ?? '';
				return found;
			},
			{ message: `email to ${to} about ${subject}`, timeout: 10_000 }
		)
		.not.toBe('');
	return found;
}

/** Calls the API from inside the page, so cookies and Origin are real. */
export async function apiCall(page: Page, method: string, path: string, body?: unknown) {
	return page.evaluate(
		async ([method, path, body]) => {
			const res = await fetch('/api/v1' + path, {
				method,
				headers: { 'Content-Type': 'application/json' },
				body: body === undefined ? undefined : JSON.stringify(body)
			});
			const text = await res.text();
			return { status: res.status, body: text ? JSON.parse(text) : null };
		},
		[method, path, body] as const
	);
}

/**
 * The notebook Settings starts from, the one open in the sidebar: an
 * address from before Settings was grouped leads to its page there.
 */
export async function settingsNotebook(page: Page): Promise<string> {
	await page.goto('/settings/notebook');
	await page.waitForURL(/\/settings\/w\/[^/]+\/general/);
	return page.url().match(/\/settings\/w\/([^/]+)\//)?.[1] ?? '';
}

/** A notebook's pages in Settings, by the last part of their address. */
export const NOTEBOOK_SETTINGS = ['general', 'people', 'themes'];

/** Waits until the server has a preference as given. */
export async function saved(page: Page, key: string, value: unknown) {
	await expect
		.poll(async () => (await apiCall(page, 'GET', '/me')).body.preferences[key])
		.toEqual(value);
}

/**
 * Creates a shared notebook as the owner and invites a new person into it,
 * then accepts in a new browser context. Returns that context, signed in.
 */
export async function newMember(
	owner: Page,
	newContext: () => Promise<BrowserContext>,
	name: string,
	role = 'member'
) {
	if (owner.url() === 'about:blank') await owner.goto('/');
	const ws = await apiCall(owner, 'POST', '/notebooks', { name: `${name}'s team` });
	expect(ws.status).toBe(201);
	const email = uniqueEmail(name.toLowerCase());
	const inv = await apiCall(owner, 'POST', `/notebooks/${ws.body.id}/invites`, { email, role });
	expect(inv.status).toBe(201);
	const joined = await accept(newContext, email, name);
	return { ...joined, email, notebook: ws.body as { id: string; name: string } };
}

/**
 * Someone new, signed in, for a test that never acts as the owner in their
 * notebook. Use newMember when it does. The notebook belongs to an account
 * that is only ever used through the API, so it costs no page any bootstraps:
 * every notebook the shared owner joins is more work for each of its pages.
 */
export async function newPerson(
	newContext: () => Promise<BrowserContext>,
	name: string,
	role = 'member',
	email = uniqueEmail(name.toLowerCase())
) {
	const baseURL = test.info().project.use.baseURL!;
	const api = await request.newContext({
		baseURL,
		storageState: INVITER,
		extraHTTPHeaders: { Origin: baseURL }
	});
	const ws = await api.post('/api/v1/notebooks', { data: { name: `${name}'s team` } });
	expect(ws.status()).toBe(201);
	const notebook = (await ws.json()) as { id: string; name: string };
	const inv = await api.post(`/api/v1/notebooks/${notebook.id}/invites`, {
		data: { email, role }
	});
	expect(inv.status()).toBe(201);
	await api.dispose();
	const joined = await accept(newContext, email, name);
	return { ...joined, email, notebook };
}

/**
 * Someone new, signed in just now, to own a test's notebook (pass their
 * page to newMember): changing a member's role, removing a member and
 * deleting a notebook need a sign-in from the last ten minutes, which the
 * shared owner's session, made when the run began, may no longer be, and
 * signing the shared owner in again would use up its address's links.
 */
export async function newOwner(browser: Browser, name = 'Owen') {
	return newPerson(() => browser.newContext(SIGNED_OUT), name);
}

/** Opens an invitation's link in a new browser context and joins. */
export async function accept(
	newContext: () => Promise<BrowserContext>,
	email: string,
	name: string
) {
	const context = await newContext();
	const page = await context.newPage();
	await page.goto(await linkFromEmail(email));
	await page.getByLabel('Your name').fill(name);
	await page.getByRole('button', { name: /^Join/ }).click();
	await atHome(page);
	return { context, page };
}

/**
 * A w×h PNG of soft color bands, made here so tests can choose a picture
 * without a file of their own.
 */
export function pngBuffer(w = 64, h = 64): Buffer {
	const crcTable = Array.from({ length: 256 }, (_, n) => {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		return c >>> 0;
	});
	const crc = (buf: Buffer) => {
		let c = 0xffffffff;
		for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
		return (c ^ 0xffffffff) >>> 0;
	};
	const chunk = (type: string, data: Buffer) => {
		const len = Buffer.alloc(4);
		len.writeUInt32BE(data.length);
		const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
		const sum = Buffer.alloc(4);
		sum.writeUInt32BE(crc(body));
		return Buffer.concat([len, body, sum]);
	};
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(w, 0);
	ihdr.writeUInt32BE(h, 4);
	ihdr[8] = 8; // bits per channel
	ihdr[9] = 2; // RGB
	const rows = Buffer.alloc((w * 3 + 1) * h);
	for (let y = 0; y < h; y++)
		for (let x = 0; x < w; x++) {
			const at = y * (w * 3 + 1) + 1 + x * 3;
			rows[at] = (80 + (x * 160) / w) | 0;
			rows[at + 1] = (120 + (y * 100) / h) | 0;
			rows[at + 2] = 200;
		}
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk('IHDR', ihdr),
		chunk('IDAT', deflateSync(rows)),
		chunk('IEND', Buffer.alloc(0))
	]);
}

/** A row of any kind, made through the API: its ID. */
export async function make(page: Page, notebook: string, kind: string, body: unknown) {
	const res = await apiCall(page, 'POST', `/notebooks/${notebook}/${kind}`, body);
	expect(res.status, `${kind}: ${JSON.stringify(res.body)}`).toBe(201);
	return res.body.id as string;
}

/** The sort key of the row at a place in a list made here. */
export const sortKey = (i: number) =>
	`a${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}V`;

/** A subnotebook with the notes given, made through the API: their IDs, in order. */
export async function makeSubnotebook(
	page: Page,
	notebook: string,
	fields: { name: string } & Record<string, unknown>,
	notes: ({ title: string } & Record<string, unknown>)[] = []
) {
	const id = await make(page, notebook, 'subnotebooks', { sort_key: 'a0', ...fields });
	const made: string[] = [];
	for (const [i, note] of notes.entries())
		made.push(
			await make(page, notebook, 'notes', { subnotebook_id: id, sort_key: sortKey(i), ...note })
		);
	return { id, notes: made };
}

/** Makes a subnotebook as a person does, from the command palette, which opens it. */
export async function addSubnotebook(page: Page, name: string) {
	// The app has to be there to hear the key.
	await expect(page.getByRole('heading', { level: 1 })).toBeAttached();
	const dialog = page.getByRole('dialog', { name: 'New subnotebook' });
	const commands = page.getByRole('combobox', {
		name: 'Search for a note, subnotebook or command'
	});
	await expect(async () => {
		if (!(await commands.isVisible())) await page.keyboard.press('ControlOrMeta+k');
		await commands.fill('New subnotebook', { timeout: 1000 });
		await page.getByRole('option', { name: 'New subnotebook' }).first().click({ timeout: 1000 });
		await expect(dialog).toBeVisible({ timeout: 1000 });
	}).toPass();
	await dialog.getByLabel('Name').fill(name);
	await dialog.getByRole('button', { name: 'Create subnotebook' }).click();
	await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
}

/** Opens the command palette: by its key, or on a phone from search. */
export async function commandPalette(page: Page, phone: boolean): Promise<Locator> {
	const palette = page.getByRole('dialog', { name: 'Command palette' });
	await expect(page.getByRole('heading', { level: 1 }).first()).toBeAttached();
	const commands = page
		.getByRole('dialog', { name: 'Search', exact: true })
		.getByRole('button', { name: 'Commands' });
	await expect(async () => {
		if (await palette.isVisible()) return;
		if (!phone) await page.keyboard.press('ControlOrMeta+k');
		else {
			if (!(await commands.isVisible()))
				await page
					.locator('nav.tabs')
					.getByRole('button', { name: 'Search' })
					.click({ timeout: 1000 });
			await commands.click({ timeout: 1000 });
		}
		await expect(palette).toBeVisible({ timeout: 1000 });
	}).toPass();
	return palette;
}

/**
 * Waits for the service worker to hold the app: parts loaded later come from it offline.
 * Over plain HTTP there is none (playwright.config.ts), and the page loads them ahead.
 */
export async function controlled(page: Page) {
	if (!(await page.evaluate(() => isSecureContext)))
		return void (await page.waitForFunction(
			() => document.documentElement.dataset.parts === 'here',
			null,
			{ timeout: 25_000 }
		));
	await page.evaluate(async () => {
		await navigator.serviceWorker.ready;
		if (!navigator.serviceWorker.controller)
			await new Promise((ok) => navigator.serviceWorker.addEventListener('controllerchange', ok));
	});
}

/** Another device of the same person. */
export async function anotherDevice(context: BrowserContext) {
	const other = await context.browser()!.newContext({
		storageState: await context.storageState(),
		baseURL: test.info().project.use.baseURL
	});
	return { other, page: await other.newPage() };
}

/** How many edits the journal has in this browser (web/src/lib/sync/journal.ts). */
export const inJournal = (page: Page) =>
	page.evaluate(
		() => Object.keys(localStorage).filter((k) => k.startsWith('preston.journal')).length
	);

/** How much of the copy the device holds: rows and edits not sent yet. */
export const held = (page: Page) =>
	page.evaluate(
		() =>
			new Promise<{ rows: number; outbox: number }>((done, fail) => {
				const open = indexedDB.open('preston');
				open.onerror = () => fail(open.error);
				open.onsuccess = () => {
					const db = open.result;
					if (!db.objectStoreNames.contains('rows')) return done({ rows: 0, outbox: 0 });
					const tx = db.transaction(['rows', 'outbox']);
					const rows = tx.objectStore('rows').count();
					const outbox = tx.objectStore('outbox').count();
					tx.oncomplete = () => {
						db.close();
						done({ rows: rows.result, outbox: outbox.result });
					};
				};
			})
	);

/** Waits until the server has every edit made on this device. */
export async function synced(page: Page) {
	// An edit counts as waiting once it is on the device, a moment after it shows.
	await page.waitForTimeout(150);
	// A phone has no room for the dot while a note is being written.
	if (await page.locator('.sync').count())
		await expect(page.locator('.sync.synced').first()).toBeAttached();
	else await expect.poll(async () => (await held(page)).outbox).toBe(0);
}

/** A finger held still on an element, which brings its menu up as a sheet. */
export async function hold(target: Locator) {
	await settle(target.page());
	await target.evaluate(async (el) => {
		const r = el.getBoundingClientRect();
		const x = r.left + r.width / 2;
		const y = r.top + Math.min(r.height / 2, 24);
		const at = document.elementFromPoint(x, y) ?? el;
		const o = {
			pointerId: 9,
			pointerType: 'touch',
			isPrimary: true,
			bubbles: true,
			clientX: x,
			clientY: y
		};
		at.dispatchEvent(new PointerEvent('pointerdown', o));
		await new Promise((done) => setTimeout(done, 650));
		at.dispatchEvent(new PointerEvent('pointerup', o));
	});
}

/** Drags a finger across an element: from its middle (or near its top) by dx, dy. */
export async function drag(target: Locator, dx: number, dy = 0) {
	// A row still sliding in would put the finger beside it.
	await settle(target.page());
	await target.evaluate(
		(el, { dx, dy }) => {
			const r = el.getBoundingClientRect();
			const x = r.left + r.width / 2;
			const y = r.top + Math.min(r.height / 2, 24);
			// What a finger there would touch.
			const target = document.elementFromPoint(x, y) ?? el;
			const fire = (type: string, i: number) =>
				target.dispatchEvent(
					new PointerEvent(type, {
						pointerId: 7,
						pointerType: 'touch',
						isPrimary: true,
						bubbles: true,
						cancelable: true,
						clientX: x + (dx * i) / 10,
						clientY: y + (dy * i) / 10
					})
				);
			fire('pointerdown', 0);
			for (let i = 1; i <= 10; i++) fire('pointermove', i);
			fire('pointerup', 10);
		},
		{ dx, dy }
	);
}

/** Makes a note through the API, in a subnotebook made here when none is given: its ID. */
export async function makeNote(
	page: Page,
	notebook: string,
	fields: {
		title: string;
		body?: string;
		subnotebook_id?: string;
		parent_id?: string;
		aliases?: string[];
	}
): Promise<string> {
	const list = await apiCall(page, 'GET', `/notebooks/${notebook}/subnotebooks`);
	const subnotebook_id =
		(list.body.items as { id: string }[])[0]?.id ??
		(await makeSubnotebook(page, notebook, { name: 'Home' })).id;
	return make(page, notebook, 'notes', { sort_key: 'a0', subnotebook_id, ...fields });
}

/** Where a note opens, whichever subnotebook it is in. */
export const noteAt = (notebook: string, id: string) => `/notes?ws=${notebook}&note=${id}`;

/** The open note's text, and its title over it. */
export const noteText = (page: Page) => page.getByRole('textbox', { name: 'Note', exact: true });
export const noteTitle = (page: Page) =>
	page.locator('.leaf').getByRole('textbox', { name: 'Title', exact: true });

/** What the server has of a note. */
export async function serverNote(page: Page, notebook: string, id: string) {
	return (await apiCall(page, 'GET', `/notebooks/${notebook}/notes/${id}`)).body as {
		id: string;
		title: string;
		body: string;
		subnotebook_id: string | null;
		parent_id: string | null;
		aliases: string[];
		tags: string[];
		locked_by: string | null;
		picture_id: string | null;
	};
}

/** Makes a note and opens it, ready to write in: its ID. Its text has the label "Note". */
export async function openNote(
	page: Page,
	notebook: string,
	fields: Partial<Parameters<typeof makeNote>[2]> = {}
): Promise<string> {
	if (page.url() === 'about:blank') await page.goto('/');
	const id = await makeNote(page, notebook, { title: 'Kitchen', ...fields });
	await page.goto(noteAt(notebook, id));
	await expect(noteText(page)).toBeVisible();
	return id;
}

/** Starts a thread on a note as a whole, through the API, and gives its ID. */
export async function startThread(page: Page, notebook: string, noteId: string, body: string) {
	const thread = await make(page, notebook, 'note-threads', {
		note_id: noteId,
		quote: '',
		anchor: ''
	});
	await make(page, notebook, 'note-comments', { note_id: noteId, thread_id: thread, body });
	return thread;
}

/** Gives a page a look before it opens, as this device keeps it for someone signed out. */
export async function deviceLook(
	page: Page,
	look: { character: string; scheme: string; customTheme?: string },
	preset?: unknown
) {
	await page.addInitScript(
		({ character: theme, look, preset }) => {
			localStorage.setItem(
				'preston.preferences',
				JSON.stringify({ preferences: { ...look, theme } })
			);
			if (preset) localStorage.setItem('preston.presetTheme', JSON.stringify(preset));
			else localStorage.removeItem('preston.presetTheme');
		},
		{ character: look.character, look, preset }
	);
}
