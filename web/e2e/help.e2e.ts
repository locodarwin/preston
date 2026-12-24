// Help: reaching it from the sidebar, the phone's top bar and the
// palette; searching it; a topic that is not there; and topics offline.
import { expect, test } from './test';
import { axe } from './axe';
import { atHome, commandPalette, OWNER } from './helpers';

test.use({ storageState: OWNER });

test('the sidebar and the phone bar reach Help', async ({ page, isMobile }) => {
	await page.goto('/');
	await atHome(page);
	if (isMobile) await page.getByRole('link', { name: 'Help', exact: true }).click();
	else
		await page
			.getByRole('navigation', { name: 'Main' })
			.getByRole('link', { name: 'Help', exact: true })
			.click();
	await expect(page).toHaveURL(/\/help$/);
	await expect(page.getByRole('heading', { level: 1, name: 'Help' })).toBeVisible();
	await expect(page.getByRole('link', { name: 'Help', exact: true }).first()).toHaveAttribute(
		'aria-current',
		'page'
	);
	await expect(page.getByRole('link', { name: 'On a phone' })).toBeVisible();
});

test('searching help says how many results, and a result lands on its section', async ({
	page
}) => {
	await page.goto('/help');
	const search = page.getByLabel('Search help');
	await search.fill('inbox');
	const results = page.getByRole('list', { name: 'Help results' });
	await expect(results.getByRole('link').first()).toHaveText('Unfiled');
	await expect(page.locator('#announcer')).toHaveText(/^\s*\d+ results?\s*$/);
	// The query is kept, so Back comes back to the results.
	await expect(page).toHaveURL(/\?q=inbox$/);

	await results.getByRole('link', { name: 'What Unfiled is', exact: true }).click();
	await expect(page).toHaveURL(/\/help\/unfiled#what$/);
	await expect(page.getByRole('heading', { name: 'What Unfiled is', exact: true })).toBeFocused();
	await page.goBack();
	await expect(page.getByLabel('Search help')).toHaveValue('inbox');
});

test('the palette finds help', async ({ page, isMobile }) => {
	await page.goto('/');
	await atHome(page);
	const palette = await commandPalette(page, isMobile);
	await palette.getByRole('combobox').fill('sync dot');
	await expect(palette.getByRole('option').first()).toContainText('Offline and sync');
	await palette.getByRole('option').first().click();
	await expect(page).toHaveURL(/\/help\/offline-and-sync/);
	await expect(page.getByRole('heading', { level: 1, name: 'Offline and sync' })).toBeVisible();
});

test('a topic that is not there says so inside the app', async ({ page }) => {
	await page.goto('/help/no-such-topic');
	await expect(page.getByRole('heading', { name: "This help topic isn't here" })).toBeVisible();
	await expect(page.getByRole('link', { name: 'Go to Help' })).toBeVisible();
	// The app shell is still there around it.
	await expect(page.locator('#main')).toBeVisible();
});

test('topics open offline once the app has loaded', async ({ page, context }) => {
	await page.goto('/help');
	await page.waitForFunction(() => navigator.serviceWorker?.controller !== null);
	await expect(page.getByRole('heading', { level: 1, name: 'Help' })).toBeVisible();
	await context.setOffline(true);
	await page.goto('/help/trash');
	await expect(page.getByRole('heading', { level: 1, name: 'The trash' })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Restoring something' })).toBeVisible();
	await context.setOffline(false);
});

test('pages whose parts load after them open offline as well', async ({ page, context }) => {
	await page.goto('/help');
	await page.waitForFunction(() => navigator.serviceWorker?.controller !== null);
	await context.setOffline(true);
	await page.goto('/files');
	await expect(page.getByRole('heading', { level: 1, name: 'Files' })).toBeVisible();
	await expect(
		page
			.locator('#main')
			.getByRole('button', { name: /^Subnotebooks/ })
			.first()
	).toBeVisible();
	await page.goto('/today');
	await expect(page.locator('.doc-body[contenteditable="true"]:visible')).toBeVisible();
	await page.goto('/settings/security');
	await expect(page.getByRole('heading', { name: 'Second step' })).toBeVisible();
	await page.goto('/settings/keyboard');
	await expect(page.getByLabel(/Find a (command|shortcut)/).first()).toBeVisible();
	await page.goto('/settings/tokens');
	await expect(page.getByRole('heading', { name: 'API tokens' }).first()).toBeVisible();
	await context.setOffline(false);
});

test('the shortcut reference shows keys, and finds them by name', async ({ page }) => {
	await page.goto('/help/shortcuts');
	await expect(page.getByRole('row', { name: /^Quick note/ })).toContainText('N');
	await page.getByLabel('Find a shortcut').fill('lock or unlock');
	await expect(page.getByRole('row', { name: /^Lock or unlock/ })).toContainText('X');
	await expect(page.getByRole('row', { name: /^Quick note/ })).toBeHidden();
	await page.getByLabel('Find a shortcut').fill('nothing is called this');
	await expect(page.getByText('No shortcut matches.')).toBeVisible();
});

test('going to Help again starts a new search', async ({ page, isMobile }) => {
	await page.goto('/help');
	await page.getByLabel('Search help').fill('inbox');
	await expect(page).toHaveURL(/\?q=inbox$/);
	const nav = isMobile
		? page.locator('.phone-bar')
		: page.getByRole('navigation', { name: 'Main' });
	await nav.getByRole('link', { name: 'Help', exact: true }).click();
	await expect(page).toHaveURL(/\/help$/);
	await expect(page.getByLabel('Search help')).toHaveValue('');
	await expect(page.getByRole('link', { name: 'On a phone' })).toBeVisible();
});

test('a topic reads well with the keys as they are', async ({ page }) => {
	await page.goto('/help/unfiled');
	await expect(page.locator('article')).toContainText(
		/at the top of the left pane, or press\s+N\s*N?\. A small\s+window opens/
	);
	await page.goto('/help/shortcuts');
	// The longer sentence about a command is a row of its own, not part of its name.
	await expect(page.getByRole('rowheader', { name: 'New subnotebook', exact: true })).toBeVisible();
	await expect(
		page.getByRole('rowheader', { name: 'Make the selected image bigger', exact: true })
	).toBeVisible();
});

test('help opens with its topics in groups, and a topic leads on to the next', async ({
	page,
	isMobile
}) => {
	await page.goto('/help');
	await expect(page.getByRole('heading', { level: 2, name: 'Your notes' })).toBeVisible();
	await expect(page.getByRole('heading', { level: 2, name: 'Beyond the browser' })).toBeVisible();
	await page.locator('#main').getByRole('link', { name: 'Unfiled', exact: true }).click();

	// Its group, its title and what it covers, and a tip.
	await expect(page.getByRole('heading', { level: 1, name: 'Unfiled' })).toBeVisible();
	await expect(page.locator('#main').getByText('Your notes', { exact: true })).toBeVisible();
	await expect(page.getByRole('note').first()).toContainText('Unfiled is a good place to start.');
	await axe(page);

	const pager = page.getByRole('navigation', { name: 'Previous and next topics' });
	await pager.getByRole('link', { name: /Previous.*Notes/ }).click();
	await expect(page).toHaveURL(/\/help\/notes$/);

	// The list of sections follows the reading, beside the topic or folded on a phone.
	if (isMobile) {
		await expect(page.locator('details.toc')).toBeVisible();
	} else {
		const list = page.getByRole('navigation', { name: 'On this page' }).filter({ visible: true });
		await list.getByRole('link', { name: 'Arranging and moving notes' }).click();
		await expect(list.getByRole('link', { name: 'Arranging and moving notes' })).toHaveAttribute(
			'aria-current',
			'location'
		);
		await expect(page.getByRole('heading', { name: 'Arranging and moving notes' })).toBeFocused();
		await page.waitForTimeout(350); // a section just picked holds for a moment
		await page.evaluate(() => document.getElementById('making')?.scrollIntoView());
		await expect(list.getByRole('link', { name: 'Making a note' })).toHaveAttribute(
			'aria-current',
			'location'
		);
	}

	await pager.getByRole('link', { name: /Next.*Unfiled/ }).click();
	await expect(page).toHaveURL(/\/help\/unfiled$/);
	await expect(page.getByRole('heading', { level: 1, name: 'Unfiled' })).toBeVisible();
	await axe(page);

	// The first topic leads back to Help, and the last has nothing after it.
	await page.goto('/help/notes');
	await pager.getByRole('link', { name: /Previous.*Help/ }).click();
	await expect(page).toHaveURL(/\/help$/);
	await page.goto('/help/organization-sign-in');
	await expect(pager.getByRole('link', { name: /Previous/ })).toBeVisible();
	await expect(pager.getByRole('link', { name: /Next/ })).toHaveCount(0);
	await expect(page.getByRole('navigation', { name: 'Related topics' })).toBeVisible();
});
