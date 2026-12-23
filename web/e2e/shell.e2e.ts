import { expect, test, type Page } from '@playwright/test';
import { controlled, makeSubnotebook, newPerson, OWNER, SIGNED_OUT } from './helpers';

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
	await expect(page.getByRole('heading', { name: 'Notebook', exact: true })).toBeVisible();
	expect(errors).toEqual([]);
});

test('a first visit asks for each of the app’s files once, and uses what it asks for early', async ({
	browser
}) => {
	const {
		context: hers,
		page: at,
		notebook
	} = await newPerson(() => browser.newContext(SIGNED_OUT), 'Wren');
	const { id } = await makeSubnotebook(at, notebook.id, { name: 'Low Water' }, [
		{ title: 'The gate' }
	]);
	const signedIn = { storageState: await hers.storageState() };
	await hers.close();
	const visits = await Promise.all(
		(
			[
				[SIGNED_OUT, '/login', 'Sign in'],
				[signedIn, `/?ws=${notebook.id}`, 'Notebook'],
				[signedIn, `/subnotebooks/${id}?ws=${notebook.id}`, 'Low Water']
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
	await expect(page.getByRole('heading', { name: 'Notebook', exact: true })).toBeVisible();
	const loaded = () =>
		page.evaluate(() =>
			[...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family)
		);
	await expect.poll(loaded).toContain('Inter Variable');
	// Only the server could not be reached, not a file of the app's.
	expect(errors.filter((e) => /_app\/immutable|Content Security/.test(e))).toEqual([]);
	await context.setOffline(false);
});

test('a tab whose part went with an update of the server opens in the new build', async ({
	browser,
	isMobile
}) => {
	const { context, page, notebook } = await newPerson(
		// As over plain HTTP on a home network, where no service worker holds the old build.
		() => browser.newContext({ ...SIGNED_OUT, serviceWorkers: 'block' }),
		'Yara'
	);
	const { id, sections } = await makeSubnotebook(page, notebook.id, { name: 'Low Water' }, [
		{ title: 'The gate' }
	]);
	await page.goto(`/subnotebooks/${id}?ws=${notebook.id}&section=${sections[0]}`);
	const text = page.getByRole('textbox', { name: 'Low Water' });
	await text.locator('.ms-text').first().click();
	await page.keyboard.type('Before the update.');
	if (isMobile) await page.getByRole('button', { name: 'Contents' }).click();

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
	await tab('Compendium').click();
	await expect(page.getByText('No pages yet').filter({ visible: true }).first()).toBeVisible();
	expect(started).toBe(true);
	await expect(page).toHaveURL(/tab=bible/);
	// What was typed just before is there.
	await tab('Write').click();
	if (isMobile) await page.getByRole('treeitem', { name: /^The gate/ }).click();
	await expect(text).toContainText('Before the update.');
	await context.close();
});

test('navigation moves between the notebook, the archive and the trash', async ({ page }) => {
	await page.goto('/');
	const nav = page.getByRole('navigation', { name: 'Main' }).filter({ visible: true });
	for (const name of ['Archive', 'Trash', 'Notebook']) {
		await nav.getByRole('link', { name, exact: true }).click();
		await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
		await expect(nav.getByRole('link', { name, exact: true })).toHaveAttribute(
			'aria-current',
			'note'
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
	await page.getByRole('link', { name: 'Go to the notebook' }).click();
	await expect(page.getByRole('heading', { name: 'Notebook', exact: true })).toBeVisible();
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

test('undo right after Replace gives the words back, and keeps the new book', async ({
	browser,
	isMobile
}) => {
	test.skip(isMobile, 'a phone has no undo key');
	const { context, page } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Vera');
	await page.locator('#main').getByRole('button', { name: 'New writing subnotebook' }).click();
	const dialog = page.getByRole('dialog', { name: 'New writing subnotebook' });
	await dialog.getByLabel('Title').fill('Low Water');
	await dialog.getByRole('button', { name: 'Create subnotebook' }).click();
	const text = page.getByRole('textbox', { name: 'Low Water' });
	await expect(text).toBeVisible();
	await text.locator('.ms-text').first().click();
	await page.keyboard.type('A harbor and a harbor.');
	// A pause, as a person makes: what is typed at once is one step of undo.
	await page.waitForTimeout(1000);
	await page.keyboard.press('Control+f');
	const find = page.getByRole('search', { name: 'Find and replace' });
	await find.getByLabel('Find', { exact: true }).fill('harbor');
	await find.getByLabel('Replace with').fill('quay');
	await find.getByRole('button', { name: 'Replace 2' }).click();
	await expect(text).toContainText('A quay and a quay.');
	// The button is gone, and the panel has the focus: Tab goes on from its start.
	await expect(find.getByRole('button', { name: /^Replace \d/ })).toHaveCount(0);
	await expect(find).toBeFocused();
	await page.keyboard.press('Tab');
	await expect(find.getByLabel('Find', { exact: true })).toBeFocused();
	// The last match replaced by itself leaves its button off, and the focus the same.
	await page.waitForTimeout(1000);
	await find.getByLabel('Find', { exact: true }).fill('A quay');
	await find.getByLabel('Replace with').fill('The quay');
	const one = find.getByRole('button', { name: 'Replace', exact: true });
	await expect(find.getByRole('button', { name: 'Replace 2' })).toBeVisible();
	await one.focus();
	await page.keyboard.press('Enter');
	await expect(text).toContainText('The quay and a quay.');
	await expect(one).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(text).toContainText('The quay and The quay.');
	await expect(one).toBeDisabled();
	await expect(find).toBeFocused();
	// Both done at once, they are one step.
	await page.keyboard.press('Control+z');
	await expect(text).toContainText('A quay and a quay.');
	await page.keyboard.press('Control+z');
	await expect(text).toContainText('A harbor and a harbor.');
	await expect(text).toBeFocused();
	// And from there on it goes on in the text.
	await page.keyboard.press('Control+z');
	await expect(text).not.toContainText('harbor');
	await page.keyboard.press('Control+Shift+z');
	await expect(text).toContainText('A harbor and a harbor.');
	await page.keyboard.press('Control+Shift+z');
	await expect(text).toContainText('A quay and a quay.');

	// On a row in the contents it is the app's, for what was done there.
	await find.getByLabel('Find', { exact: true }).press('Escape');
	await expect(find).toHaveCount(0);
	const row = page.getByRole('treeitem', { name: /^Untitled scene/ });
	await row.first().focus();
	await expect(row.first()).toBeFocused();
	await page.keyboard.press('a');
	await expect(page.getByRole('tree').getByRole('textbox')).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(row).toHaveCount(2);
	await row.last().focus();
	await page.keyboard.press('Control+z');
	await expect(row).toHaveCount(1);
	await expect(page.getByText('This subnotebook is in the trash')).toHaveCount(0);
	await context.close();
});

test('the saved theme is applied before the app starts', async ({ page }) => {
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

test('a book taken back after its import comes out of the trash with its chapters', async ({
	browser,
	isMobile
}) => {
	const { context, page } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ines');
	await page.goto('/');
	await page.getByRole('button', { name: 'Import…' }).click();
	const imports = page.getByRole('dialog', { name: 'Import a book' });
	await imports
		.locator('input[type="file"]')
		.first()
		.setInputFiles({
			name: 'High Ground.md',
			mimeType: 'text/markdown',
			buffer: Buffer.from('# Chapter One\n\nIt rained.\n\n# Chapter Two\n\nIt stopped.\n')
		});
	await imports.getByLabel('Title', { exact: true }).fill('High Ground');
	await imports.getByRole('button', { name: 'Import', exact: true }).click();
	const text = page.getByRole('textbox', { name: 'High Ground' });
	const chapter = page.getByRole('treeitem', { name: /^Chapter One,/ });
	await expect(chapter).toBeVisible();
	const book = page.url();
	await page
		.locator('.toast')
		.filter({ hasText: 'Imported High Ground' })
		.getByRole('button', { name: 'Undo' })
		.click();
	await expect(
		page.getByRole('heading', { name: 'This subnotebook is in the trash' })
	).toBeVisible();

	// The trash shows the book alone: its chapters come and go with it.
	await page.goto('/trash');
	const restore = page.getByRole('main').getByRole('button', { name: /^Restore/ });
	await expect(restore).toHaveCount(1);
	await restore.click();
	await expect(restore).toHaveCount(0);
	await page.goto(book);
	// A phone opens a subnotebook on its contents.
	if (isMobile) await chapter.click();
	await expect(text).toContainText('It rained.');
	await expect(text).toContainText('It stopped.');
	await context.close();
});
