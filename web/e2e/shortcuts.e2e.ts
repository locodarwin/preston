// Changing keyboard shortcuts in Settings, Keyboard: the recorder, the
// conflicts it finds, and the changed keys working everywhere a key is
// shown or pressed. Shortcuts are a preference, so each test signs up
// someone new. Desktop only: shortcuts need a keyboard.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { apiCall, makeSubnotebook, newPerson, OWNER, saved, SIGNED_OUT } from './helpers';

test.use({ storageState: OWNER });
test.skip(({ isMobile }) => isMobile, 'shortcuts need a keyboard');

async function person(browser: Browser, name: string) {
	return newPerson(() => browser.newContext(SIGNED_OUT), name);
}

const maker = (page: Page) => page.getByRole('dialog', { name: 'New writing subnotebook' });
/** Records keys for a command, from the button of the key it replaces or from Add a key. */
async function record(page: Page, button: string, ...keys: string[]) {
	await page.getByRole('button', { name: button }).click();
	await expect(page.getByLabel(/^Press the keys for /)).toBeFocused();
	for (const k of keys) await page.keyboard.press(k);
}

test('a changed key works, and every hint shows it', async ({ browser }) => {
	const { page: own } = await person(browser, 'Juniper');
	await own.goto('/settings/keyboard');
	// A plain key for a command that works anywhere waits for Enter, or a second key.
	await record(own, 'N, shortcut for New writing subnotebook, change', 'b');
	// The live region says the same words 50 ms later, so name the first.
	await expect(own.getByText('Press Enter to use B alone').first()).toBeVisible();
	await own.keyboard.press('Enter');
	await saved(own, 'shortcuts', { 'subnotebook.new': ['b'] });
	await expect(
		own.getByRole('button', { name: 'B, shortcut for New writing subnotebook, change' })
	).toBeFocused();

	await own.goto('/');
	await expect(own.getByRole('heading', { name: 'Notebook', exact: true })).toBeVisible();
	await own.locator('body').press('n');
	await expect(maker(own)).toBeHidden();
	await own.locator('body').press('b');
	await expect(maker(own)).toBeVisible();
	await own.keyboard.press('Escape');
	await expect(maker(own)).toBeHidden();

	const button = own
		.getByRole('navigation', { name: 'Main' })
		.getByRole('button', { name: 'New writing subnotebook' })
		.first();
	await expect(button).toContainText('B');
	await expect(button).toHaveAttribute('aria-keyshortcuts', 'B');

	// From the page itself, not wherever focus went back to after the dialog.
	await own.locator('#main').focus();
	await own.keyboard.press('?');
	const sheet = own.getByRole('dialog', { name: 'Keyboard shortcuts' });
	await expect(sheet).toBeVisible();
	await expect(sheet.getByRole('row', { name: /^New writing subnotebook/ })).toContainText('B');
	await expect(sheet.getByRole('row', { name: /^New writing subnotebook/ })).toContainText(
		'Changed'
	);
	await own.keyboard.press('Escape');

	await own.keyboard.press('Control+k');
	await expect(own.getByRole('option', { name: /^New writing subnotebook/ })).toContainText('B');
	await own.keyboard.press('Escape');

	// The reference in Help, with the default beside it.
	await own.goto('/help/shortcuts');
	const reference = own.getByRole('row', { name: /^New writing subnotebook/ });
	await expect(reference).toContainText('Changed');
	await expect(reference.locator('td kbd').first()).toHaveText('B');
	await expect(reference.locator('.default')).toContainText('default:');
	await expect(reference.locator('.default kbd')).toHaveText('N');
});

test('a key another command has can be swapped', async ({ browser }) => {
	const { page: own, notebook } = await person(browser, 'Linden');
	await own.goto('/settings/keyboard');
	await record(own, 'X, shortcut for Include in exports, or leave out, change', 'a');
	// The live region says the same words 50 ms later, so name the element.
	await expect(own.locator('#key-problem')).toContainText('A already does “Add another after it”');
	await expect(own.getByRole('button', { name: 'Swap' })).toBeFocused();
	await own.keyboard.press('Enter');
	await saved(own, 'shortcuts', { 'section.include': ['a'], 'section.new': ['x'] });

	// A command's own fixed key is one it has already: nothing is added,
	// and the app keeps working.
	await record(own, 'Add a key for Next section', 'ArrowDown');
	await expect(own.getByLabel(/^Press the keys for /)).toBeHidden();
	await expect(own.locator('[data-row="section.next"] [data-key]')).toHaveCount(1);

	const { id, sections } = await makeSubnotebook(own, notebook.id, { name: 'Low Water' }, [
		{ title: 'The harbor' }
	]);
	await own.goto(`/subnotebooks/${id}`);
	const row = own.getByRole('treeitem', { name: /^The harbor/ });
	await row.focus();
	await own.keyboard.press('a');
	await expect
		.poll(
			async () =>
				(await apiCall(own, 'GET', `/notebooks/${notebook.id}/sections/${sections[0]}`)).body
					.included
		)
		.toBe(false);
	await row.focus();
	await own.keyboard.press('x');
	await expect(own.getByLabel('Title of the scene')).toBeFocused();
	await own.keyboard.press('Escape');

	// Resetting the first takes X back from Add, which is reset too.
	await own.goto('/settings/keyboard');
	await own.getByRole('button', { name: 'Reset Include in exports, or leave out' }).click();
	// The live region repeats these words too, so name the element.
	await expect(own.locator('#reset-problem')).toContainText('Add another after it” now.');
	await expect(own.getByRole('button', { name: 'Reset both' })).toBeFocused();
	await own.keyboard.press('Enter');
	await saved(own, 'shortcuts', {});
	await expect(
		own.getByRole('button', { name: 'X, shortcut for Include in exports, or leave out, change' })
	).toBeVisible();
});

test('reserved keys are refused, and the recorder keeps keys to itself', async ({ browser }) => {
	const { page: own } = await person(browser, 'Rowan');
	await own.goto('/settings/keyboard');
	await record(own, 'N, shortcut for New writing subnotebook, change', 'Control+l');
	// The live region repeats a problem's words too, so name the element.
	await expect(own.locator('#key-problem')).toContainText(
		"Ctrl+L is kept for the browser; Preston can't use it."
	);
	await own.getByRole('button', { name: 'Try another key' }).click();
	await own.keyboard.press('Escape');
	await expect(own.getByLabel(/^Press the keys for /)).toBeHidden();
	await expect(
		own.getByRole('button', { name: 'N, shortcut for New writing subnotebook, change' })
	).toBeFocused();

	// Ctrl+K is a key to record, not the palette.
	await record(own, 'N, shortcut for New writing subnotebook, change', 'Control+k');
	await expect(own.getByRole('dialog', { name: 'Command palette' })).toBeHidden();
	await expect(own.locator('#key-problem')).toContainText(
		'Ctrl+K already does “Command palette” anywhere.'
	);
	await own.getByRole('button', { name: 'Cancel' }).click();
	expect((await apiCall(own, 'GET', '/me')).body.preferences.shortcuts).toEqual({});
});

test('keys with a modifier work with single keys off, and plain ones are marked off', async ({
	browser
}) => {
	const { page: own } = await person(browser, 'Hazel');
	await own.goto('/settings/keyboard');
	await record(own, 'N, shortcut for New writing subnotebook, change', 'Alt+b');
	await saved(own, 'shortcuts', { 'subnotebook.new': ['Alt+b'] });
	await own.getByRole('checkbox', { name: 'Single-key shortcuts' }).uncheck({ force: true });
	await saved(own, 'singleKeyShortcuts', false);

	await record(own, 'Add a key for New writing subnotebook', 'b', 'Enter');
	await saved(own, 'shortcuts', { 'subnotebook.new': ['Alt+b', 'b'] });
	await expect(own.getByText('This works once single-key shortcuts are on')).toBeVisible();
	await expect(own.locator('[data-row="subnotebook.new"]')).toContainText(
		'off while single-key shortcuts are off'
	);

	await own.goto('/');
	await expect(own.getByRole('heading', { name: 'Notebook', exact: true })).toBeVisible();
	await own.locator('body').press('b');
	await expect(maker(own)).toBeHidden();
	await own.locator('body').press('Alt+b');
	await expect(maker(own)).toBeVisible();
});

test('a sequence can be recorded and used', async ({ browser }) => {
	const { page: own } = await person(browser, 'Alder');
	await own.goto('/settings/keyboard');
	await record(own, 'G then A, shortcut for Go to the archive, change', 'g', 'b');
	await saved(own, 'shortcuts', { 'go.archive': ['g b'] });
	await own.goto('/trash');
	await expect(own.getByRole('heading', { level: 1, name: 'Trash' })).toBeVisible();
	await own.locator('body').press('g');
	await own.locator('body').press('a');
	await expect(own).toHaveURL(/\/trash$/);
	await own.locator('body').press('g');
	await own.locator('body').press('b');
	await expect(own.getByRole('heading', { level: 1, name: 'Archive' })).toBeVisible();
});

test('reset all brings the defaults back, and undo takes them away again', async ({ browser }) => {
	const { page: own } = await person(browser, 'Willow');
	await own.goto('/settings/keyboard');
	await record(own, 'N, shortcut for New writing subnotebook, change', 'b', 'Enter');
	await saved(own, 'shortcuts', { 'subnotebook.new': ['b'] });
	await own.getByRole('button', { name: 'Reset all shortcuts' }).click();
	await saved(own, 'shortcuts', {});
	await expect(
		own.getByRole('button', { name: 'N, shortcut for New writing subnotebook, change' })
	).toBeVisible();
	await own
		.locator('.toast')
		.filter({ hasText: 'Reset every shortcut' })
		.getByRole('button', { name: 'Undo' })
		.click();
	await saved(own, 'shortcuts', { 'subnotebook.new': ['b'] });
	await expect(
		own.getByRole('button', { name: 'B, shortcut for New writing subnotebook, change' })
	).toBeVisible();
});

test('changed keys work offline, from what the device kept', async ({ browser }) => {
	const { page: own, context } = await person(browser, 'Cedar');
	await own.goto('/settings/keyboard');
	await record(own, 'N, shortcut for New writing subnotebook, change', 'b', 'Enter');
	await saved(own, 'shortcuts', { 'subnotebook.new': ['b'] });
	await own.goto('/');
	await own.evaluate(() => navigator.serviceWorker.ready);
	await own.reload(); // let the service worker take control
	await expect(own.getByRole('heading', { name: 'Notebook', exact: true })).toBeVisible();

	await context.setOffline(true);
	await own.reload();
	await expect(own.getByRole('heading', { name: 'Notebook', exact: true })).toBeVisible();
	await own.locator('body').press('b');
	await expect(maker(own)).toBeVisible();
	await context.setOffline(false);
});
