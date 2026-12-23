// Help: reaching it from the sidebar, the phone's top bar and the
// palette; searching it; a topic that is not there; and topics offline.
import { expect, test } from '@playwright/test';
import { axe } from './axe';
import { OWNER } from './helpers';

test.use({ storageState: OWNER });

test('the sidebar and the phone bar reach Help', async ({ page, isMobile }) => {
	await page.goto('/');
	await expect(page.getByRole('heading', { name: 'Notebook', exact: true })).toBeVisible();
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
		'note'
	);
	await expect(page.getByRole('link', { name: 'On a phone' })).toBeVisible();
});

test('searching help says how many results, and a result lands on its section', async ({
	page
}) => {
	await page.goto('/help');
	const search = page.getByLabel('Search help');
	await search.fill('number');
	const results = page.getByRole('list', { name: 'Help results' });
	await expect(results.getByRole('link').first()).toHaveText('Putting books in it');
	await expect(page.locator('#announcer')).toHaveText(/^\s*\d+ results?\s*$/);
	// The query is kept, so Back comes back to the results.
	await expect(page).toHaveURL(/\?q=number$/);

	await results.getByRole('link', { name: 'Putting books in it', exact: true }).click();
	await expect(page).toHaveURL(/\/help\/series#books$/);
	await expect(
		page.getByRole('heading', { name: 'Putting books in it', exact: true })
	).toBeFocused();
	await page.goBack();
	await expect(page.getByLabel('Search help')).toHaveValue('number');
});

test('the palette finds help', async ({ page, isMobile }) => {
	await page.goto('/');
	await expect(page.getByRole('heading', { name: 'Notebook', exact: true })).toBeVisible();
	if (isMobile) await page.locator('nav.tabs').getByRole('button', { name: 'Search' }).click();
	else await page.keyboard.press('Control+k');
	const palette = page.getByRole('dialog', { name: 'Command palette' });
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

test('the shortcut reference shows keys, and finds them by name', async ({ page }) => {
	await page.goto('/help/shortcuts');
	await expect(page.getByRole('row', { name: /^New writing subnotebook/ })).toContainText('N');
	await page.getByLabel('Find a shortcut').fill('include in exports');
	await expect(page.getByRole('row', { name: /^Include in exports/ })).toContainText('X');
	await expect(page.getByRole('row', { name: /^New writing subnotebook/ })).toBeHidden();
	await page.getByLabel('Find a shortcut').fill('nothing is called this');
	await expect(page.getByText('No shortcut matches.')).toBeVisible();
});

test('going to Help again starts a new search', async ({ page, isMobile }) => {
	await page.goto('/help');
	await page.getByLabel('Search help').fill('number');
	await expect(page).toHaveURL(/\?q=number$/);
	const nav = isMobile
		? page.locator('.phone-bar')
		: page.getByRole('navigation', { name: 'Main' });
	await nav.getByRole('link', { name: 'Help', exact: true }).click();
	await expect(page).toHaveURL(/\/help$/);
	await expect(page.getByLabel('Search help')).toHaveValue('');
	await expect(page.getByRole('link', { name: 'On a phone' })).toBeVisible();
});

test('a topic reads well with the keys as they are', async ({ page }) => {
	await page.goto('/help/subnotebooks');
	await expect(page.locator('article')).toContainText(
		/Choose New writing subnotebook, or press\s+N\s*N?\. Give it a title/
	);
	await page.goto('/help/shortcuts');
	// The longer sentence about a command is a row of its own, not part of its name.
	await expect(
		page.getByRole('rowheader', { name: 'New writing subnotebook', exact: true })
	).toBeVisible();
	await expect(
		page.getByRole('rowheader', { name: 'Make the selected image bigger', exact: true })
	).toBeVisible();
});

test('help opens with its topics in groups, and a topic leads on to the next', async ({
	page,
	isMobile
}) => {
	await page.goto('/help');
	await expect(page.getByRole('heading', { level: 2, name: 'Your notebook' })).toBeVisible();
	await expect(page.getByRole('heading', { level: 2, name: 'Beyond the browser' })).toBeVisible();
	// A topic about something not in the navigation yet is not offered.
	await expect(page.locator('#main').getByRole('link', { name: 'Files' })).toHaveCount(0);
	await page.getByRole('link', { name: 'Parts, chapters and scenes', exact: true }).click();

	// Its group, its title and what it covers, and a tip.
	await expect(
		page.getByRole('heading', { level: 1, name: 'Parts, chapters and scenes' })
	).toBeVisible();
	await expect(page.locator('#main').getByText('Writing', { exact: true })).toBeVisible();
	await expect(page.getByRole('note').first()).toContainText('Undo takes back any of these.');
	await axe(page);

	// The list of sections follows the reading, beside the topic or folded on a phone.
	if (isMobile) {
		await expect(page.locator('details.toc')).toBeVisible();
	} else {
		const list = page.getByRole('navigation', { name: 'On this note' }).filter({ visible: true });
		await list.getByRole('link', { name: 'Moving and renaming' }).click();
		await expect(list.getByRole('link', { name: 'Moving and renaming' })).toHaveAttribute(
			'aria-current',
			'location'
		);
		await expect(page.getByRole('heading', { name: 'Moving and renaming' })).toBeFocused();
		await page.waitForTimeout(350); // a section just picked holds for a moment
		await page.evaluate(() => document.getElementById('kinds')?.scrollIntoView());
		await expect(list.getByRole('link', { name: 'What a subnotebook holds' })).toHaveAttribute(
			'aria-current',
			'location'
		);
	}

	const pager = page.getByRole('navigation', { name: 'Previous and next topics' });
	await pager.getByRole('link', { name: /Next.*Compendium and notes/ }).click();
	await expect(page).toHaveURL(/\/help\/compendium$/);
	await expect(page.getByRole('heading', { level: 1, name: 'Compendium and notes' })).toBeVisible();
	await axe(page);
	await pager.getByRole('link', { name: /Previous.*Parts, chapters and scenes/ }).click();
	await expect(page).toHaveURL(/\/help\/contents$/);

	// The first topic leads back to Help, and the last has nothing after it.
	await page.goto('/help/subnotebooks');
	await pager.getByRole('link', { name: /Previous.*Help/ }).click();
	await expect(page).toHaveURL(/\/help$/);
	await page.goto('/help/organization-sign-in');
	await expect(pager.getByRole('link', { name: /Previous/ })).toBeVisible();
	await expect(pager.getByRole('link', { name: /Next/ })).toHaveCount(0);
	await expect(page.getByRole('navigation', { name: 'Related topics' })).toBeVisible();
});
