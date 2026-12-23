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
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { deflateSync } from 'node:zlib';
import { settle } from './axe';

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

/**
 * Opens the panel with the open section's title and synopsis, on every page
 * loaded from now on. On a phone the header's Details button shows it.
 */
export async function showDetails(target: Page | BrowserContext) {
	await target.addInitScript(() => localStorage.setItem('preston.details.open', 'open'));
}

/** The open section's title and synopsis, which a phone shows when asked. */
export async function seeDetails(page: Page) {
	const button = page.getByRole('button', { name: 'Details', exact: true });
	await expect(button).toBeVisible();
	if ((await button.getAttribute('aria-expanded')) === 'false') await button.click();
}

/** A fresh address for each test, so parallel tests never share a mailbox. */
export function uniqueEmail(prefix: string): string {
	return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
}

/** The emails sent so far, newest first. */
function emails(): string[] {
	const dir = join(DATA, 'mail');
	try {
		return readdirSync(dir)
			.filter((f) => f.endsWith('.eml'))
			.sort()
			.reverse()
			.map((f) => readFileSync(join(dir, f), 'utf8'));
	} catch {
		return [];
	}
}

/**
 * Waits for the newest email to an address that carries a sign-in or
 * invite link and returns the link. Notification emails, which have no
 * token, are passed over.
 */
export async function linkFromEmail(to: string): Promise<string> {
	let link = '';
	await expect
		.poll(
			() => {
				for (const text of emails()) {
					const found = text.match(/https?:\/\/\S+token=[\w-]+/)?.[0];
					if (text.includes(`To: ${to}\r\n`) && found) return (link = found);
				}
				return '';
			},
			{ message: `email to ${to}`, timeout: 10_000 }
		)
		.not.toBe('');
	return link;
}

/** The newest sign-in or invite link sent to an address, or '' if none. */
function newestLink(to: string): string {
	for (const text of emails()) {
		const found = text.match(/https?:\/\/\S+token=[\w-]+/)?.[0];
		if (text.includes(`To: ${to}\r\n`) && found) return found;
	}
	return '';
}

/**
 * Signs an existing account in afresh, in a context of its own, by an
 * emailed link: for what needs a sign-in from the last ten minutes, which
 * the session made when the run began may no longer be on a slow machine.
 */
export async function freshSignIn(context: BrowserContext, email: string): Promise<Page> {
	const page = await context.newPage();
	const before = newestLink(email);
	await page.goto('/login');
	await page.getByLabel(/email/i).fill(email);
	await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
	await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
	await expect
		.poll(() => newestLink(email), { message: `a new link to ${email}` })
		.not.toBe(before);
	await page.goto(newestLink(email));
	await expect(page.getByRole('heading', { name: 'Notebook', exact: true })).toBeVisible();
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
	await expect(page.getByRole('heading', { name: 'Notebook', exact: true })).toBeVisible();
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
					emails().find(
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
async function accept(newContext: () => Promise<BrowserContext>, email: string, name: string) {
	const context = await newContext();
	const page = await context.newPage();
	await page.goto(await linkFromEmail(email));
	await page.getByLabel('Your name').fill(name);
	await page.getByRole('button', { name: /^Join/ }).click();
	await expect(
		page.getByRole('heading', { level: 1, name: 'Notebook', exact: true })
	).toBeVisible();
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

/** Whether the page is a phone's: one row to a header, and More for the rest. */
const onPhone = (page: Page) => (page.viewportSize()?.width ?? 1280) <= 720;

/**
 * A tool in a note's header: its button, or on a
 * phone, where the header keeps it in More, the item there.
 */
export async function headerTool(
	page: Page,
	name: string,
	/** The control on a wider screen, where it is named otherwise or is a link. */
	wide: { name?: string; role?: 'button' | 'link' } = {}
) {
	const plain = page.getByRole(wide.role ?? 'button', { name: wide.name ?? name, exact: true });
	const more = page.locator('main header.note').getByRole('button', { name: /^More for / });
	if (onPhone(page)) await plain.or(more).first().waitFor();
	if (!onPhone(page) || (await plain.isVisible())) return plain.click();
	await more.click();
	await page.getByRole('menuitem', { name, exact: true }).click();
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

/** A subnotebook with the sections given, made through the API: their IDs, in order. */
export async function makeSubnotebook(
	page: Page,
	notebook: string,
	fields: { name: string } & Record<string, unknown>,
	sections: ({ title: string } & Record<string, unknown>)[] = []
) {
	const id = await make(page, notebook, 'subnotebooks', {
		type: 'novel',
		sort_key: 'a0',
		...fields
	});
	const made: string[] = [];
	for (const [i, s] of sections.entries())
		made.push(
			await make(page, notebook, 'sections', {
				subnotebook_id: id,
				kind: 'scene',
				sort_key: sortKey(i),
				...s
			})
		);
	return { id, sections: made };
}

/** Makes a subnotebook as a person does, with N and its title, which opens it. */
export async function addSubnotebook(page: Page, name: string, type = '') {
	// The app has to be there to hear the key.
	await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
	const dialog = page.getByRole('dialog', { name: 'New writing subnotebook' });
	await expect(async () => {
		// A new book has the cursor in its first scene, where N is a letter.
		await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
		await page.keyboard.press('n');
		await expect(dialog).toBeVisible({ timeout: 1000 });
	}).toPass();
	await dialog.getByLabel('Title').fill(name);
	if (type) await dialog.getByText(type, { exact: true }).click();
	await dialog.getByRole('button', { name: 'Create subnotebook' }).click();
	await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
}

/** Waits for the service worker to hold the app: parts loaded later come from it offline. */
export async function controlled(page: Page) {
	await page.evaluate(async () => {
		await navigator.serviceWorker.ready;
		if (!navigator.serviceWorker.controller)
			await new Promise((ok) => navigator.serviceWorker.addEventListener('controllerchange', ok));
	});
}

/** Waits until the server has every edit made on this device. */
export async function synced(page: Page) {
	// An edit counts as waiting once it is on the device, a moment after it shows.
	await page.waitForTimeout(150);
	await expect(page.locator('.sync.synced').first()).toBeAttached();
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

/** The bible of a subnotebook, or of a book made here when none is given: made if it has none yet. */
export async function bibleOf(page: Page, notebook: string, subnotebook?: string) {
	const list = async (kind: string) =>
		(await apiCall(page, 'GET', `/notebooks/${notebook}/${kind}`)).body.items as {
			id: string;
			kind?: string;
			subnotebook_id?: string;
		}[];
	subnotebook ??=
		(await list('subnotebooks'))[0]?.id ??
		(await makeSubnotebook(page, notebook, { name: 'The book' })).id;
	const had = (await list('spaces')).find(
		(s) => s.subnotebook_id === subnotebook && s.kind === 'bible'
	);
	const space =
		had?.id ??
		(await make(page, notebook, 'spaces', { kind: 'bible', subnotebook_id: subnotebook }));
	return { subnotebook, space };
}

/** Makes a page in the bible of a subnotebook (bibleOf), through the API, and gives its ID. */
export async function makeNote(
	page: Page,
	notebook: string,
	fields: { title: string; body?: string; subnotebook_id?: string; parent_id?: string }
): Promise<string> {
	const { subnotebook_id, ...rest } = fields;
	const { space } = await bibleOf(page, notebook, subnotebook_id);
	return make(page, notebook, 'notes', { sort_key: 'a0', ...rest, space_id: space });
}

/** Where a page opens, whichever bible or notes it is in. */
export const pageAt = (notebook: string, id: string) => `/pages?ws=${notebook}&note=${id}`;

/** Makes a page and opens it, ready to write on: its ID. Its text has the label "Note". */
export async function openNote(
	page: Page,
	notebook: string,
	fields: Partial<Parameters<typeof makeNote>[2]> = {}
): Promise<string> {
	if (page.url() === 'about:blank') await page.goto('/');
	const id = await makeNote(page, notebook, { title: 'Kitchen', ...fields });
	await page.goto(pageAt(notebook, id));
	await expect(page.getByLabel('Note', { exact: true })).toBeVisible();
	return id;
}

/** Starts a thread on a page as a whole, through the API, and gives its ID. */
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
