import { expect, test, type Browser, type BrowserContext, type Page } from './test';
import {
	addSubnotebook,
	apiCall,
	linkFromEmail,
	newPerson,
	OWNER,
	serverSignIn,
	SIGNED_OUT
} from './helpers';

// A session that ends while the app is closed (signed out from another
// device, by an admin, or by age) takes the device's copy with it the next
// time the app or the sign-in page opens and the server says so; never
// while the server can't be asked.

test.use({ storageState: OWNER });

const PUSH = '**/api/v1/notebooks/*/sync/push';

/**
 * Someone new, with a copy on the device: rows, a file kept offline, and
 * edits not sent yet, which stay so until the caller unroutes `PUSH`.
 */
async function withCopy(newContext: () => Promise<BrowserContext>, name: string) {
	const person = await newPerson(newContext, name);
	const { page, context, notebook } = person;
	await page.evaluate(() => navigator.serviceWorker.ready);
	await page.reload(); // let the service worker take control
	await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
	await page.evaluate(
		async (url) => {
			const cache = await caches.open('preston-files');
			await cache.put(url, new Response('kept on this device'));
		},
		new URL(`/api/v1/notebooks/${notebook.id}/attachments/held/file`, page.url()).href
	);
	await expect.poll(() => copyOf(page, notebook.id)).toMatchObject({ synced: true });
	// Edits that cannot go before the page closes: a subnotebook made.
	await context.route(PUSH, (route) => route.abort());
	await addSubnotebook(page, `${name} wrote this`);
	await expect.poll(() => copyOf(page, notebook.id)).toMatchObject({ outbox: 1 });
	const me = (await apiCall(page, 'GET', '/me')).body as { id: string };
	return { ...person, origin: new URL(page.url()).origin, me };
}

/** What the device holds: of a notebook in IndexedDB, in the files cache, and Preston's keys. */
function copyOf(page: Page, ws: string) {
	return page.evaluate(async (ws) => {
		const db = await new Promise<IDBDatabase>((ok, fail) => {
			const req = indexedDB.open('preston');
			req.onsuccess = () => ok(req.result);
			req.onerror = () => fail(req.error);
		});
		const count = (store: string) =>
			new Promise<number>((ok) => {
				if (!db.objectStoreNames.contains(store)) return ok(0);
				const req = db.transaction(store).objectStore(store).count();
				req.onsuccess = () => ok(req.result);
			});
		const synced = db.objectStoreNames.contains('meta')
			? await new Promise<boolean>((ok) => {
					const req = db.transaction('meta').objectStore('meta').count(ws);
					req.onsuccess = () => ok(req.result > 0);
				})
			: false;
		const held = { synced, rows: await count('rows'), outbox: await count('outbox') };
		db.close();
		return {
			...held,
			files: await caches.has('preston-files'),
			keys: Object.keys(localStorage)
				.filter((k) => k.startsWith('preston.'))
				.sort()
		};
	}, ws);
}

/**
 * Ends every session of the person, as an admin does, from outside their
 * browser. That needs a recent sign-in, so the owner signs in afresh rather
 * than using the run's saved session, which may be older than that by now.
 */
async function endSessions(browser: Browser, origin: string, user: string) {
	const admin = await browser.newContext(SIGNED_OUT);
	const page = await serverSignIn(admin, 'owner@example.com');
	const res = await page.request.post(`${origin}/api/v1/admin/users/${user}/sign-out`, {
		headers: { Origin: origin }
	});
	expect(res.status()).toBe(200);
	await admin.close();
}

for (const opening of ['/archive', '/login']) {
	test(`a session that ended while the app was closed takes its copy, at ${opening}`, async ({
		browser
	}) => {
		const { page, context, notebook, origin, me, email } = await withCopy(
			() => browser.newContext(SIGNED_OUT),
			'Pia'
		);
		// Every page closed, so nothing can hear of it.
		await page.close();
		await context.unroute(PUSH);
		await endSessions(browser, origin, me.id);

		const back = await context.newPage();
		await back.goto(origin + opening);
		await expect(back).toHaveURL(/\/login/);
		await expect(
			back.getByRole('alert').filter({ hasText: 'Sign in again to send 1 change' })
		).toBeVisible();
		await expect
			.poll(() => copyOf(back, notebook.id))
			.toEqual({
				synced: false,
				rows: 0,
				outbox: 0,
				files: false,
				// The edits not sent wait for Pia, and the notebook she was in.
				keys: expect.arrayContaining(['preston.unsent'])
			});
		// Besides those, only the look the sign-in page draws with.
		const kept = (await copyOf(back, notebook.id)).keys;
		const others = ['preston.unsent', 'preston.notebook', 'preston.appearance'];
		expect(kept.filter((k) => !others.includes(k))).toEqual([]);
		expect(
			await back.evaluate(() => JSON.parse(localStorage.getItem('preston.unsent')!).user)
		).toBe(me.id);
		if (opening !== '/archive') return context.close();

		// Pia signs in again, back to where she was going, and her edits go.
		await expect(back).toHaveURL(/next=%2Farchive/);
		const invited = await linkFromEmail(email);
		await back.getByLabel(/email/i).fill(email);
		await back.getByRole('button', { name: 'Email me a sign-in link' }).click();
		await expect(back.getByRole('heading', { name: 'Check your email' })).toBeVisible();
		await expect.poll(() => linkFromEmail(email)).not.toBe(invited);
		await back.goto(await linkFromEmail(email));
		await expect(back).toHaveURL(/\/archive/);
		await expect(back.getByRole('heading', { name: 'Archive', exact: true })).toBeVisible();
		await expect
			.poll(async () => {
				const subnotebooks = await apiCall(back, 'GET', `/notebooks/${notebook.id}/subnotebooks`);
				return JSON.stringify(subnotebooks.body).includes('Pia wrote this');
			})
			.toBe(true);
		await expect.poll(() => copyOf(back, notebook.id)).toMatchObject({ synced: true });
		expect(await back.evaluate(() => localStorage.getItem('preston.owner'))).toBe(me.id);
		await context.close();
	});
}

test('a session that ended keeps its copy while the server cannot be asked', async ({
	browser
}) => {
	const { page, context, notebook, origin, me } = await withCopy(
		() => browser.newContext(SIGNED_OUT),
		'Quin'
	);
	await page.close();
	await context.unroute(PUSH);
	await endSessions(browser, origin, me.id);
	const before = await (async () => {
		const peek = await context.newPage();
		await context.setOffline(true);
		await peek.goto(origin + '/archive');
		return peek;
	})();

	// Offline, the app opens from its copy as it always has.
	await expect(before.getByRole('heading', { name: 'Archive', exact: true })).toBeVisible();
	await expect(before).not.toHaveURL(/\/login/);
	const offline = await copyOf(before, notebook.id);
	expect(offline).toMatchObject({ synced: true, outbox: 1, files: true });
	expect(offline.rows).toBeGreaterThan(0);
	expect(offline.keys).toContain('preston.owner');
	await before.close();

	// The server out of reach behind its proxy: nothing is wiped either.
	await context.setOffline(false);
	// The service worker has the page already (withCopy), and is needed offline.
	// eslint-disable-next-line no-restricted-syntax
	await context.route('**/api/v1/**', (route) =>
		route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>Bad gateway</h1>' })
	);
	const down = await context.newPage();
	await down.goto(origin + '/archive');
	await expect(down).not.toHaveURL(/\/login/);
	await expect.poll(() => copyOf(down, notebook.id)).toMatchObject({ synced: true, outbox: 1 });
	expect((await copyOf(down, notebook.id)).files).toBe(true);
	await down.close();

	// Once the server answers, the copy goes.
	await context.unroute('**/api/v1/**');
	const back = await context.newPage();
	await back.goto(origin + '/archive');
	await expect(back).toHaveURL(/\/login/);
	await expect
		.poll(() => copyOf(back, notebook.id))
		.toMatchObject({ synced: false, rows: 0, outbox: 0, files: false });
	await context.close();
});

test("a proxy's refusal leaves the open app's copy, and it syncs once let through", async ({
	browser
}) => {
	const { page, context, notebook } = await withCopy(() => browser.newContext(SIGNED_OUT), 'Pia');
	// A proxy in front of Preston asks for its own sign-in: every call, the
	// check of the session included, is refused with its page, not Preston's.
	let asked = 0;
	// The service worker has the page already (withCopy), and is needed offline.
	// eslint-disable-next-line no-restricted-syntax
	await context.route('**/api/v1/**', (route) => {
		if (new URL(route.request().url()).pathname === '/api/v1/auth/state') asked++;
		return route.fulfill({
			status: 401,
			contentType: 'text/html',
			body: '<h1>Sign in to the proxy</h1>'
		});
	});
	// Only now, or a try in between would send them.
	await context.unroute(PUSH);
	// The edits kept go again, are refused, and the app asks twice.
	await expect.poll(() => asked, { timeout: 20_000 }).toBeGreaterThanOrEqual(2);
	await expect(page).not.toHaveURL(/\/login/);
	expect(await copyOf(page, notebook.id)).toMatchObject({ synced: true, outbox: 1, files: true });

	// Let through, the app sends what it kept.
	await context.unroute('**/api/v1/**');
	await expect
		.poll(() => copyOf(page, notebook.id), { timeout: 40_000 })
		.toMatchObject({ synced: true, outbox: 0 });
	await expect(page.getByRole('heading', { level: 1, name: 'Pia wrote this' })).toBeVisible();
	await context.close();
});

test('a sign-in page opened while signed in, or never signed in, forgets nothing', async ({
	browser
}) => {
	const { page, context, notebook } = await withCopy(() => browser.newContext(SIGNED_OUT), 'Rae');
	await page.goto('/login?again=1');
	await expect(page.getByLabel(/email/i)).toHaveValue(/rae-/);
	expect(await copyOf(page, notebook.id)).toMatchObject({ synced: true, outbox: 1, files: true });
	await context.close();

	const fresh = await browser.newContext(SIGNED_OUT);
	const login = await fresh.newPage();
	const errors: string[] = [];
	login.on('pageerror', (e) => errors.push(e.message));
	await login.goto('/login');
	await expect(login.getByRole('button', { name: 'Email me a sign-in link' })).toBeVisible();
	await login.goto('/archive');
	await expect(login).toHaveURL(/\/login/);
	await expect(login.getByRole('alert').filter({ hasText: /./ })).toHaveCount(0);
	expect(errors).toEqual([]);
	await fresh.close();
});
