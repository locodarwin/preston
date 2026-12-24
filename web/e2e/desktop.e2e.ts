import { expect, routed, test, type BrowserContext, type Page } from './test';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { addSubnotebook, newPerson, SIGNED_OUT, held } from './helpers';

/** A window as the app's: its bridge gives the sign-in's code and secret, once. */
async function appWindow(
	context: BrowserContext,
	handoff: { code: string; verifier: string } | null
) {
	await context.addInitScript((given) => {
		let held = given;
		(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
			invoke: async (command: string) => {
				if (command !== 'desktop_take_sign_in') return undefined;
				const taken = held;
				held = null;
				return taken;
			}
		};
	}, handoff);
	return context.newPage();
}

/** Listens as the desktop app does, on a port of this computer, for the code. */
async function fakeApp() {
	let got: URL | null = null;
	const server = createServer((req, res) => {
		got = new URL(req.url ?? '/', 'http://127.0.0.1');
		res.setHeader('Content-Type', 'text/html');
		res.end('<title>Signed in</title>You can close this tab');
	});
	await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
	const verifier = randomBytes(32).toString('base64url');
	const challenge = createHash('sha256').update(verifier).digest('base64url');
	const state = randomBytes(16).toString('base64url');
	const port = (server.address() as AddressInfo).port;
	return {
		verifier,
		state,
		address: `/desktop?port=${port}&state=${state}&challenge=${challenge}`,
		got: () => got,
		close: () => server.close()
	};
}

test.describe('signing in to the desktop app', () => {
	test.skip(({ isMobile }) => isMobile, 'the desktop app is on a desktop');

	test('the browser hands a code to the app, whose window then signs in', async ({
		browser,
		baseURL
	}) => {
		const person = await newPerson(() => browser.newContext(SIGNED_OUT), 'Wren');
		const app = await fakeApp();
		await person.page.goto(app.address);
		// It asks first, and says who: a link alone signs nothing in.
		await expect(
			person.page.getByRole('heading', { name: 'Sign in to the Preston app?' })
		).toBeVisible();
		await expect(person.page.getByText(person.email)).toBeVisible();
		await person.page.getByRole('button', { name: 'Sign in to the app' }).click();
		await expect(person.page).toHaveURL(/127\.0\.0\.1/);
		const got = app.got()!;
		expect(got.searchParams.get('state')).toBe(app.state);
		// It says which server it is, for the app to compare with the one it asked.
		expect(got.searchParams.get('iss')).toBe(new URL(baseURL!).origin);
		const code = got.searchParams.get('code')!;
		expect(code).toBeTruthy();
		app.close();

		// A new window, as the app's, signs in as that person with the code and secret.
		const context = await browser.newContext(SIGNED_OUT);
		const window = await appWindow(context, { code, verifier: app.verifier });
		await window.goto('/desktop/finish');
		await expect(window.getByRole('navigation', { name: 'Main' })).toBeVisible();
		await expect(window).not.toHaveURL(/finish/);
		// It says whom it signed in as, and where, with a way back: someone else on this
		// computer could have handed the app their own code first.
		await expect(window.getByText(`as Wren (${person.email})`, { exact: false })).toBeVisible();
		await window.getByRole('button', { name: 'Not you? Sign out' }).click();
		await expect(window).toHaveURL(/\/login/);
		await context.close();
	});

	test('signed out, it goes through signing in and comes back', async ({ browser }) => {
		const app = await fakeApp();
		const context = await browser.newContext(SIGNED_OUT);
		const page = await context.newPage();
		await page.goto(app.address);
		await expect(page).toHaveURL(/\/login\?next=/);
		expect(decodeURIComponent(page.url())).toContain(app.address);
		app.close();
		await context.close();
	});

	test('cancel leaves the app signed out', async ({ browser }) => {
		const person = await newPerson(() => browser.newContext(SIGNED_OUT), 'Yara');
		const app = await fakeApp();
		await person.page.goto(app.address);
		await person.page.getByRole('button', { name: 'Cancel' }).click();
		await expect(person.page.getByRole('heading', { name: 'Canceled' })).toBeVisible();
		expect(app.got()).toBeNull();
		app.close();
	});

	test('a link that is not complete, or one pointing elsewhere, does nothing', async ({
		browser
	}) => {
		const person = await newPerson(() => browser.newContext(SIGNED_OUT), 'Zane');
		for (const query of [
			'',
			'?port=80&state=abcdefghijklmnop&challenge=' + 'a'.repeat(43),
			'?port=notaport&state=abcdefghijklmnop&challenge=' + 'a'.repeat(43),
			'?port=9000&state=x&challenge=y'
		]) {
			await person.page.goto('/desktop' + query);
			await expect(
				person.page.getByRole('heading', { name: "This link isn't complete" })
			).toBeVisible();
		}
	});

	routed(
		"in the app's window, a link for a new tab goes through the window's address",
		async ({ browser }) => {
			const person = await newPerson(() => browser.newContext(SIGNED_OUT), 'Cleo');
			// Where the app would refuse it and pass it to the browser.
			await person.context.route('https://outside.invalid/**', (route) =>
				route.fulfill({ contentType: 'text/html', body: 'outside' })
			);
			await person.context.addInitScript(() => {
				(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
					invoke: async () => undefined
				};
			});
			await person.page.goto('/');
			await expect(person.page.getByRole('navigation', { name: 'Main' })).toBeVisible();
			// The app has one window, so its menus offer no new tab.
			await person.page.getByRole('button', { name: 'New subnotebook' }).first().click();
			const dialog = person.page.getByRole('dialog', { name: 'New subnotebook' });
			await dialog.getByLabel('Name').fill('Garden');
			await dialog.getByRole('button', { name: 'Create subnotebook' }).click();
			await person.page.getByRole('button', { name: 'More for this subnotebook' }).click();
			await expect(person.page.getByRole('menuitem', { name: 'Edit details' })).toBeVisible();
			await expect(person.page.getByRole('menuitem', { name: 'Open in a new tab' })).toHaveCount(0);
			await person.page.keyboard.press('Escape');
			await person.page.evaluate(() => {
				const link = document.createElement('a');
				link.href = 'https://outside.invalid/from-a-comment';
				link.target = '_blank';
				link.id = 'outside';
				link.textContent = 'outside';
				document.body.append(link);
			});
			const pages = person.context.pages().length;
			await person.page.locator('#outside').dispatchEvent('click');
			await expect(person.page).toHaveURL('https://outside.invalid/from-a-comment');
			expect(person.context.pages()).toHaveLength(pages);
		}
	);

	test('a used code or a wrong secret says so', async ({ browser }) => {
		const context = await browser.newContext(SIGNED_OUT);
		const page = await appWindow(context, { code: 'nothing', verifier: 'nothing' });
		await page.goto('/desktop/finish');
		await expect(page.getByText('expired or was already used')).toBeVisible();
		await context.close();
	});

	test("a link holding someone's code signs nobody in to their account", async ({ browser }) => {
		// The owner of the code, who wants someone else working in their account.
		const sender = await newPerson(() => browser.newContext(SIGNED_OUT), 'Abel');
		const verifier = randomBytes(32).toString('base64url');
		const challenge = createHash('sha256').update(verifier).digest('base64url');
		const { code } = await sender.page.evaluate(
			async (body) =>
				(
					await fetch('/api/v1/auth/desktop/code', {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify(body)
					})
				).json(),
			{ challenge }
		);
		expect(code).toBeTruthy();

		const victim = await newPerson(() => browser.newContext(SIGNED_OUT), 'Beth');
		const link = `/desktop/finish?code=${encodeURIComponent(code)}&verifier=${verifier}`;
		await victim.page.goto(link);
		await expect(victim.page.getByText('only for the Preston app')).toBeVisible();
		const who = await victim.page.evaluate(
			async () => (await (await fetch('/api/v1/auth/state')).json()).user?.email
		);
		expect(who).toBe(victim.email);

		// Nor in the app's window, when the app isn't signing in.
		const context = await browser.newContext(SIGNED_OUT);
		const window = await appWindow(context, null);
		await window.goto(link);
		await expect(window.getByText('only for the Preston app')).toBeVisible();
		await context.close();
	});
});

test("in the app, a right-click opens only Preston's menus, and text's", async ({
	browser,
	isMobile
}) => {
	test.skip(isMobile, 'the desktop app is on a desktop');
	// Whether the page stops the webview's own menu for a right-click on each.
	const stops = (page: import('./test').Page) =>
		page.evaluate(() =>
			['h1', 'input[type="email"]', 'body'].map((selector) => {
				const el = document.querySelector(selector)!;
				const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
				return !el.dispatchEvent(e);
			})
		);
	const app = await browser.newContext(SIGNED_OUT);
	const page = await appWindow(app, null);
	await page.goto('/');
	await expect(page.locator('input[type="email"]')).toBeVisible();
	// The heading and the page: nothing. The field keeps cut, copy and paste.
	expect(await stops(page)).toEqual([true, false, true]);
	// Words selected under the pointer keep it too.
	expect(
		await page.evaluate(() => {
			const h1 = document.querySelector('h1')!;
			document.getSelection()!.selectAllChildren(h1);
			return !h1.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
		})
	).toBe(false);
	await app.close();

	// In a browser, the browser's menu is left alone.
	const plain = await browser.newContext(SIGNED_OUT);
	const tab = await plain.newPage();
	await tab.goto('/');
	await expect(tab.locator('input[type="email"]')).toBeVisible();
	expect(await stops(tab)).toEqual([false, false, false]);
	await plain.close();
});

/**
 * A window as the app's, sent to the forget page: its bridge says, once a page,
 * whether to clear this server (null for not), and keeps what the page answers.
 */
async function forgetWindow(context: BrowserContext, ask: boolean | null) {
	await context.addInitScript((ask) => {
		let held = ask === null ? null : { ask };
		const w = window as unknown as Record<string, unknown>;
		w.prestonAnswers = [];
		w.__TAURI_INTERNALS__ = {
			invoke: async (command: string, args?: Record<string, unknown>) => {
				if (command === 'desktop_take_forget') {
					const taken = held;
					held = null;
					return taken;
				}
				if (command === 'desktop_forgot') (w.prestonAnswers as unknown[]).push(args);
				return undefined;
			}
		};
	}, ask);
}

/** What the page answered the app. */
const answers = (page: Page) =>
	page.evaluate(() => (window as unknown as { prestonAnswers: unknown[] }).prestonAnswers);

/** A subnotebook of the person's, sent, so the copy holds something and nothing waits. */
async function copied(page: Page) {
	await addSubnotebook(page, 'Kept on this device');
	await expect
		.poll(async () => {
			const { rows, outbox } = await held(page);
			return rows > 0 && outbox === 0;
		})
		.toBe(true);
}

/** Whether the browser's session still works. */
const signedIn = async (page: Page) =>
	(await page.evaluate(() => fetch('/api/v1/me').then((r) => r.status))) === 200;

test.describe("clearing the app's copy of a server", () => {
	test.skip(({ isMobile }) => isMobile, 'the desktop app is on a desktop');

	test('the page the app sends its window to signs out and clears the copy', async ({
		browser
	}) => {
		const { page, context } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Hal');
		await copied(page);
		await forgetWindow(context, true);
		await page.goto('/desktop/forget');
		await expect(page.getByRole('heading', { name: 'Signed out' })).toBeVisible();
		expect(await answers(page)).toEqual([{ outcome: 'done', ended: true }]);
		expect(await held(page)).toEqual({ rows: 0, outbox: 0 });
		expect(await signedIn(page)).toBe(false);
		await context.close();
	});

	routed('it asks about changes not sent yet, and Cancel changes nothing', async ({ browser }) => {
		const { page, context } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ivo');
		await context.route('**/api/v1/notebooks/*/sync/push', (route) => route.abort());
		await addSubnotebook(page, 'Ivo wrote this');
		await expect.poll(async () => (await held(page)).outbox).toBeGreaterThan(0);
		const { outbox } = await held(page);
		await forgetWindow(context, true);

		await page.goto('/desktop/forget');
		await expect(page.getByRole('heading', { name: 'Changes not sent yet' })).toBeVisible();
		await expect(
			page.getByText(
				outbox === 1
					? '1 change not sent yet. Signing out here deletes it.'
					: `${outbox} changes not sent yet. Signing out here deletes them.`
			)
		).toBeVisible();
		await page.getByRole('button', { name: 'Cancel' }).click();
		expect(await answers(page)).toEqual([{ outcome: 'canceled', ended: false }]);
		expect((await held(page)).outbox).toBe(outbox);
		expect(await signedIn(page)).toBe(true);

		// Asked again, Sign out anyway deletes them with the rest.
		await page.goto('/desktop/forget');
		await page.getByRole('button', { name: 'Sign out anyway' }).click();
		await expect(page.getByRole('heading', { name: 'Signed out' })).toBeVisible();
		expect(await answers(page)).toEqual([{ outcome: 'done', ended: true }]);
		expect(await held(page)).toEqual({ rows: 0, outbox: 0 });
		expect(await signedIn(page)).toBe(false);
		await context.close();
	});

	test("in the app's window, unasked, it does nothing", async ({ browser }) => {
		const { page, context } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Jo');
		await copied(page);
		await forgetWindow(context, null);
		await page.goto('/desktop/forget');
		await expect(page.getByRole('heading', { name: 'Nothing to do here' })).toBeVisible();
		expect(await answers(page)).toEqual([]);
		expect((await held(page)).rows).toBeGreaterThan(0);
		expect(await signedIn(page)).toBe(true);
		await context.close();
	});
});

test('in a browser, the forget page does nothing', async ({ browser }) => {
	const { page, context } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Kit');
	await copied(page);
	await page.goto('/desktop/forget');
	await expect(page.getByRole('heading', { name: 'Nothing to do here' })).toBeVisible();
	expect((await held(page)).rows).toBeGreaterThan(0);
	expect(await signedIn(page)).toBe(true);
	await context.close();
});

test("the app's settings change the keys for a quick note from any program", async ({
	browser,
	isMobile
}) => {
	test.skip(isMobile, 'the desktop app is on a desktop');
	const { context, page } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ida');
	await context.addInitScript(() => {
		const w = window as unknown as Record<string, unknown>;
		let keys = 'Mod+Alt+n';
		let keeps = false;
		w.keeps = () => keeps;
		w.asked = false;
		w.__TAURI_INTERNALS__ = {
			invoke: async (command: string, args?: { keys: string; on: boolean; what: string }) => {
				if (command === 'desktop_settings')
					return {
						keys,
						problem: null,
						takes_keys: true,
						command: 'preston --quick-note',
						keep_running: keeps
					};
				if (command === 'desktop_set_quick_keys') {
					if (args!.keys === 'Mod+Shift+v') throw 'Other programs use those keys. Choose others.';
					keys = args!.keys;
				}
				if (command === 'desktop_set_keep_running') keeps = args!.on;
				if (command === 'desktop_take_quick') return w.asked;
				if (command === 'desktop_copy') {
					// The person says no in the system's dialog, once.
					if (args!.what === 'on' && !w.refused) {
						w.refused = true;
						throw 'You said no, so nothing is copied.';
					}
					if (args!.what === 'on') w.copies = true;
					return {
						on: !!w.copies,
						folder: '/home/ida/Documents/Preston/notes',
						running: false,
						at: w.copies ? Date.now() / 1000 : null,
						problem: null
					};
				}
				return undefined;
			}
		};
	});
	await page.goto('/settings/app');
	const main = page.getByRole('main');
	await expect(main.getByText('N', { exact: true })).toBeVisible();
	await main.getByRole('button', { name: 'Change' }).click();
	await page.keyboard.press('Control+Shift+v');
	await expect(main.getByRole('alert')).toContainText('Other programs use those keys');
	await main.getByRole('button', { name: 'Change' }).click();
	await page.keyboard.press('Control+Alt+j');
	await expect(main.getByText('J', { exact: true })).toBeVisible();
	await expect(main.getByRole('alert')).toHaveCount(0);

	// The keys pressed in another program: the note is there to type in.
	await page.evaluate(() => {
		(window as unknown as { asked: boolean }).asked = true;
		window.dispatchEvent(new Event('preston-quick-note'));
	});
	const quick = page.getByRole('dialog', { name: 'Quick note' });
	await expect(quick).toBeVisible();

	// Closed with the window, while Preston keeps running.
	await page.evaluate(() => window.dispatchEvent(new Event('preston-window-closed')));
	await expect(quick).toBeHidden();
	const running = main.getByRole('checkbox', { name: 'Keep Preston running' });
	await expect(running).not.toBeChecked();
	await main.getByText('Keep Preston running').click();
	await expect
		.poll(() => page.evaluate(() => (window as unknown as { keeps(): boolean }).keeps()))
		.toBe(true);

	// A copy in a folder, which the person refuses at first.
	const copy = main.getByRole('checkbox', { name: 'Keep a copy of these notes' });
	await main.getByText('Keep a copy of these notes').click();
	await expect(page.getByText('You said no')).toBeVisible();
	await expect(copy).not.toBeChecked();
	await main.getByText('Keep a copy of these notes').click();
	await expect(main.getByText('Last brought up to date')).toBeVisible();
	await expect(copy).toBeChecked();
	await context.close();
});

test("a note opens in a window of the app's own, which can stay on top", async ({
	browser,
	isMobile
}) => {
	test.skip(isMobile, 'the desktop app is on a desktop');
	const { context, page } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ola');
	/** A window of the app: the main one, or one for a note, by its label. */
	const bridge = (label: string) => {
		const w = window as unknown as Record<string, unknown>;
		const asked: unknown[] = [];
		let onTop = false;
		w.asked = asked;
		w.__TAURI_INTERNALS__ = {
			metadata: { currentWindow: { label } },
			invoke: async (command: string, args?: { on: boolean | null }) => {
				if (command === 'desktop_open_note') asked.push(args);
				if (command === 'desktop_on_top') return (onTop = args!.on ?? onTop);
				return undefined;
			}
		};
	};
	await page.addInitScript(bridge, 'main');
	await page.goto('/unfiled');
	await page.getByRole('button', { name: 'New note' }).first().click();
	await page.keyboard.type('Kept in sight');
	await expect(page).toHaveURL(/note=/);
	const id = new URL(page.url()).searchParams.get('note');
	await page.getByRole('button', { name: 'More for this note' }).click();
	await page.getByRole('button', { name: 'Open in its own window' }).click();
	await expect
		.poll(() => page.evaluate(() => (window as unknown as { asked: unknown[] }).asked))
		.toEqual([{ id }]);

	const own = await context.newPage();
	await own.setViewportSize({ width: 560, height: 640 });
	await own.addInitScript(bridge, 'note-1');
	await own.goto(`/notes?note=${id}`);
	await expect(own.getByRole('heading', { name: 'Kept in sight' })).toBeVisible();
	await expect(own).toHaveTitle('Kept in sight');
	await expect(own.getByRole('navigation', { name: 'Main' })).toBeHidden();
	await expect(own.getByRole('button', { name: 'Show the list of notes' })).toHaveCount(0);
	const pin = own.getByRole('button', { name: 'Keep this window on top' });
	await expect(pin).toHaveAttribute('aria-pressed', 'false');
	await pin.click();
	await expect(pin).toHaveAttribute('aria-pressed', 'true');
	await context.close();
});
