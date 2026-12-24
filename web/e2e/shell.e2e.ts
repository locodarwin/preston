import { axe } from './axe';
import { expect, routed, test, unstarted, type Page } from './test';
import {
	atHome,
	controlled,
	makeSubnotebook,
	newPerson,
	noteText,
	OWNER,
	SIGNED_OUT
} from './helpers';

test.use({ storageState: OWNER });

/** Fails the test on any console error or CSP violation. */
function watchForErrors(page: Page) {
	const errors: string[] = [];
	page.on('console', (m) => {
		if (m.type() === 'error') errors.push(m.text());
	});
	page.on('pageerror', (e) => errors.push(e.message));
	return errors;
}

test('the shell loads under the strict CSP with no errors', async ({ page }) => {
	const errors = watchForErrors(page);
	const response = await page.goto('/');
	expect(response?.headers()['content-security-policy']).toContain("script-src 'self' 'sha256-");
	await atHome(page);
	expect(errors).toEqual([]);
});

routed('a page whose scripts can not be had says so, and opens once they can', async ({ page }) => {
	await page.route('**/_app/immutable/**', (r) => r.abort());
	await page.goto('/');
	const says = page.getByRole('heading', { name: 'This needs a connection.', exact: true });
	await expect(says).toBeVisible();
	await axe(page);
	// Asked again for nothing, it stays, and the browser's own page does not take its place.
	await page.context().setOffline(true);
	const failed = page.waitForEvent('requestfailed', (r) => new URL(r.url()).pathname === '/');
	const again = page.getByRole('button', { name: 'Try again', exact: true });
	await again.click();
	await failed;
	await expect(says).toBeVisible();
	await page.unroute('**/_app/immutable/**');
	await page.context().setOffline(false);
	await atHome(page);
	await expect(says).toHaveCount(0);
});

routed('and with a press, where the browser can not tell that it is back', async ({ page }) => {
	await page.route('**/_app/immutable/**', (r) => r.abort());
	await page.goto('/');
	const again = page.getByRole('button', { name: 'Try again', exact: true });
	await expect(again).toBeVisible();
	await page.unroute('**/_app/immutable/**');
	await again.click();
	await atHome(page);
});

test('a first visit asks for each of the app’s files once, and uses what it asks for early', async ({
	browser
}) => {
	const {
		context: hers,
		page: at,
		notebook
	} = await newPerson(() => browser.newContext(SIGNED_OUT), 'Wren');
	const { id } = await makeSubnotebook(at, notebook.id, { name: 'Garden' }, [
		{ title: 'The gate' }
	]);
	const signedIn = { storageState: await hers.storageState() };
	await hers.close();
	const visits = await Promise.all(
		(
			[
				[SIGNED_OUT, '/login', 'Sign in'],
				[signedIn, `/?ws=${notebook.id}`, notebook.name],
				[signedIn, `/subnotebooks/${id}?ws=${notebook.id}`, 'Garden']
			] as const
		).map(async ([state, path, name]) => {
			// With no service worker, which asks for everything again to keep it.
			const context = await browser.newContext({ ...state, serviceWorkers: 'block' });
			const page = await context.newPage();
			const asked: string[] = [];
			const unused: string[] = [];
			page.on('request', (r) => {
				if (r.url().includes('/_app/immutable/')) asked.push(r.url());
			});
			page.on('console', (m) => {
				if (/preload/.test(m.text())) unused.push(m.text());
			});
			await page.goto(path);
			await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
			await expect(page.locator('#preston-frame')).toHaveCount(0);
			return { context, page, path, asked, unused };
		})
	);
	// The browser says what was asked for and not used some three seconds after the page has loaded.
	await visits[0].page.waitForTimeout(5000);
	for (const { context, path, asked, unused } of visits) {
		expect(asked.length, path).toBeGreaterThan(5);
		expect(
			asked.filter((url, i) => asked.indexOf(url) !== i),
			path
		).toEqual([]);
		expect(unused, path).toEqual([]);
		await context.close();
	}
});

test('the app opens with no network in its own fonts', async ({ page, context }) => {
	const errors = watchForErrors(page);
	await page.goto('/');
	await controlled(page);
	await context.setOffline(true);
	await page.reload();
	await atHome(page);
	const loaded = () =>
		page.evaluate(() =>
			[...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family)
		);
	await expect.poll(loaded).toContain('Inter Variable');
	// Only the server could not be reached, not a file of the app's.
	expect(errors.filter((e) => /_app\/immutable|Content Security/.test(e))).toEqual([]);
	await context.setOffline(false);
});

routed(
	'a tab whose part went with an update of the server opens in the new build',
	async ({ browser, isMobile }) => {
		const { context, page, notebook } = await newPerson(
			// As over plain HTTP on a home network, where no service worker holds the old build.
			() => browser.newContext(SIGNED_OUT),
			'Yara'
		);
		const { id, notes } = await makeSubnotebook(page, notebook.id, { name: 'Garden' }, [
			{ title: 'The gate' }
		]);
		await page.goto(`/subnotebooks/${id}?ws=${notebook.id}&note=${notes[0]}`);
		const text = noteText(page);
		await text.click();
		await page.keyboard.type('Before the update.');
		// On a phone the tabs are on the list of notes, not over the note.
		if (isMobile) {
			await page.getByRole('button', { name: 'Done' }).click();
			await page.getByRole('button', { name: 'Show the list of notes' }).click();
		}

		// The server is updated: it has another version, and none of this one's files.
		// A page that starts now is of the new build.
		let started = false;
		page.on('request', (r) => (started ||= r.isNavigationRequest()));
		await page.route('**/_app/version.json', (r) =>
			started ? r.continue() : r.fulfill({ json: { version: 'newer' } })
		);
		await page.route('**/_app/immutable/**', (r) =>
			started ? r.continue() : r.fulfill({ status: 404 })
		);
		const tab = (name: string) =>
			page
				.getByRole('navigation', { name: 'Parts of this subnotebook' })
				.getByRole('link', { name, exact: true });
		await tab('Files').click();
		await expect(page.getByRole('button', { name: 'Upload' }).first()).toBeVisible();
		expect(started).toBe(true);
		await expect(page).toHaveURL(/tab=files/);
		// What was typed just before is there.
		await tab('Notes').click();
		if (isMobile) await page.getByRole('treeitem', { name: 'The gate' }).click();
		await expect(text).toContainText('Before the update.');
		await context.close();
	}
);

test('navigation moves between the archive, the trash and Unfiled', async ({ page, isMobile }) => {
	test.skip(isMobile, 'phone.e2e.ts goes through the rows of a phone');
	await page.goto('/');
	const nav = page.getByRole('navigation', { name: 'Main' }).filter({ visible: true });
	for (const name of ['Archive', 'Trash', 'Unfiled']) {
		await nav.getByRole('link', { name, exact: true }).click();
		await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
		await expect(nav.getByRole('link', { name, exact: true })).toHaveAttribute(
			'aria-current',
			'page'
		);
	}
});

test('a deep link loads the app directly', async ({ page }) => {
	await page.goto('/trash');
	await expect(page.getByRole('heading', { name: 'Trash', exact: true })).toBeVisible();
});

test('an address nothing answers to says so, with a way to the notebook', async ({ page }) => {
	await page.goto('/no/such/note');
	await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
	await page.getByRole('link', { name: 'Go to your notebook' }).click();
	await atHome(page);
});

test('signing out is in reach on every screen size', async ({ browser, isMobile }) => {
	const { context, page } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Uma');
	// A phone has no sidebar: it is at the end of Settings.
	if (isMobile) await page.getByRole('link', { name: 'Settings' }).click();
	await page.getByRole('button', { name: 'Sign out', exact: true }).click();
	await expect(page).toHaveURL(/\/login/);
	await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();
	await context.close();
});

unstarted('the saved theme is applied before the app starts', async ({ page }) => {
	await page.addInitScript(() =>
		localStorage.setItem(
			'preston.appearance',
			JSON.stringify({ character: 'calm', scheme: 'dark' })
		)
	);
	// Block the app's JavaScript: only the pre-paint script can set these.
	await page.route('**/_app/**', (route) => route.abort());
	await page.goto('/');
	const html = page.locator('html');
	await expect(html).toHaveAttribute('data-theme', 'calm');
	await expect(html).toHaveAttribute('data-scheme', 'dark');
});

test('the layout fits the screen', async ({ page, isMobile }) => {
	await page.goto('/');
	const tabs = page.locator('nav.tabs');
	const sidebar = page.locator('nav.sidebar');
	if (isMobile) {
		await expect(tabs).toBeVisible();
		await expect(sidebar).toBeHidden();
	} else {
		await expect(sidebar).toBeVisible();
		await expect(tabs).toBeHidden();
	}
	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth > document.documentElement.clientWidth
	);
	expect(overflow).toBe(false);
});
