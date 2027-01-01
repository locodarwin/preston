import { expect, test, unstarted, type Browser, type Page } from './test';
import { axe } from './axe';
import {
	atHome,
	makeSubnotebook,
	newPerson,
	noteText,
	noteTitle,
	OWNER,
	saved,
	SIGNED_OUT
} from './helpers';

// Preferences belong to a person, and every test here changes them, so
// each test signs up someone new rather than touching the owner other
// tests share.
test.use({ storageState: OWNER });

/** Someone new, signed in, on a page of their own. */
async function person(browser: Browser, name: string) {
	const { page: own, context } = await newPerson(() => browser.newContext(SIGNED_OUT), name);
	return { page: own, context };
}

/** The same person on another device: their session, nothing else of the first browser's. */
async function secondDevice(browser: Browser, first: Page) {
	const { cookies } = await first.context().storageState();
	const context = await browser.newContext({ storageState: { cookies, origins: [] } });
	return context.newPage();
}

test('preferences follow the person to another device', async ({ browser }) => {
	const { page: laptop } = await person(browser, 'Rowan');
	await laptop.goto('/settings/appearance');
	await expect(laptop.getByRole('heading', { name: 'Appearance' })).toBeVisible();
	// The picker's choice, not the theme manager's Start from, which names it too.
	const picker = laptop.getByRole('group', { name: 'Theme', exact: true });
	await picker.getByText('Calm', { exact: true }).click();
	await saved(laptop, 'theme', 'calm');
	await laptop.goto('/settings/preferences');
	await laptop.getByLabel('Dates', { exact: true }).selectOption('day-month');
	await laptop.getByLabel('Times', { exact: true }).selectOption('12');
	await saved(laptop, 'clock', '12');
	await saved(laptop, 'dateFormat', 'day-month');
	await saved(laptop, 'theme', 'calm');

	// A new device opens in Calm, with the dates chosen, before anyone touches a setting.
	const phone = await secondDevice(browser, laptop);
	await phone.goto('/settings/preferences');
	await expect(phone.locator('html')).toHaveAttribute('data-theme', 'calm');
	await expect(phone.getByLabel('Dates', { exact: true })).toHaveValue('day-month');
	await expect(phone.getByLabel('Times', { exact: true })).toHaveValue('12');

	// A change on one device reaches the other while it is open.
	await laptop.goto('/settings/appearance');
	await picker.getByText('High contrast', { exact: true }).click();
	await expect(phone.locator('html')).toHaveAttribute('data-theme', 'contrast');
	await phone.context().close();
});

test('a setting changed just before the page closes reaches the other devices', async ({
	browser
}) => {
	const { page } = await person(browser, 'Rowan');
	const other = await secondDevice(browser, page);
	await other.goto('/settings/preferences');
	await page.goto('/settings/preferences');
	await expect(other.getByLabel('Times', { exact: true })).toHaveValue('auto');
	await page.getByLabel('Times', { exact: true }).selectOption('24');
	await page.close();
	await expect(other.getByLabel('Times', { exact: true })).toHaveValue('24');
	await other.context().close();
});

test('with the spell check off nothing is marked, and no dictionary loads', async ({ browser }) => {
	const { page, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ines');
	const sub = { name: 'Low Water' };
	const { id, notes } = await makeSubnotebook(page, notebook.id, sub, [{ title: 'Arrival' }]);
	await page.goto(`/subnotebooks/${id}?ws=${notebook.id}&note=${notes[0]}`);
	await noteText(page).click();
	await page.keyboard.type('She recieved it. ');
	const wrong = noteText(page).locator('.misspelled');
	await expect(wrong).toHaveCount(1, { timeout: 15_000 });
	const html = page.locator('html');
	await expect(html).not.toHaveAttribute('spellcheck');

	// Turned off in another window, in the note that is open too.
	const settings = await page.context().newPage();
	await settings.goto('/settings/preferences');
	const box = settings.getByRole('checkbox', { name: 'Check spelling' });
	const label = settings.getByText('Check spelling', { exact: true });
	await expect(box).toBeChecked();
	await label.click();
	await saved(settings, 'spellCheck', false);
	await expect(wrong).toHaveCount(0);
	const checks = () => noteTitle(page).evaluate((el) => (el as HTMLElement).spellcheck);
	expect(await checks()).toBe(false);

	const asked: string[] = [];
	page.on('request', (r) => r.url().includes('/dictionaries/') && asked.push(r.url()));
	await page.reload();
	await noteText(page).click();
	await page.keyboard.press('End');
	await page.keyboard.type('And beleived it. ');
	await page.keyboard.press('F7');
	await page.waitForTimeout(1500);
	await expect(wrong).toHaveCount(0);
	expect(asked).toEqual([]);

	// On again: both words, without opening the note anew.
	await label.click();
	await expect(wrong).toHaveCount(2, { timeout: 15_000 });
	expect(asked).not.toEqual([]);
	expect(await checks()).toBe(true);
	await page.context().close();
});

unstarted('XL and XXL make text and rows larger, and paint first', async ({ browser }) => {
	const { page: own } = await person(browser, 'Xavier');
	await own.goto('/settings/appearance');
	const heading = own.getByRole('heading', { name: 'Appearance' });
	await expect(heading).toBeVisible();
	const size = () => heading.evaluate((h) => parseFloat(getComputedStyle(h).fontSize));
	const atM = await size();
	const fontSize = own.getByRole('group', { name: 'Font size' });
	await fontSize.getByText('XL', { exact: true }).click();
	await expect(own.locator('html')).toHaveAttribute('data-font-size', 'xl');
	await saved(own, 'fontSize', 'xl');
	await expect.poll(size).toBeCloseTo(atM * 1.25, 0);
	await fontSize.getByText('XXL', { exact: true }).click();
	await saved(own, 'fontSize', 'xxl');
	await expect.poll(size).toBeCloseTo(atM * 1.4, 0);
	// Only the pre-paint script can set it with the app's code blocked.
	await own.route('**/_app/**', (route) => route.abort());
	await own.reload();
	await expect(own.locator('html')).toHaveAttribute('data-font-size', 'xxl');
	await own.context().close();
});

unstarted('the accent is painted before the app starts', async ({ browser }) => {
	const { page: own } = await person(browser, 'Indigo');
	await own.goto('/settings/appearance');
	await own.getByRole('slider', { name: 'Accent hue' }).fill('140');
	await saved(own, 'accentHue', 140);
	const painted = await own.evaluate(() =>
		document.documentElement.style.getPropertyValue('--accent-l')
	);
	// Only the pre-paint script can set it with the app's code blocked.
	await own.route('**/_app/**', (route) => route.abort());
	await own.reload();
	const html = own.locator('html');
	await expect(html).toHaveAttribute('style', /--accent-hue: ?140/);
	expect(
		await own.evaluate(() => document.documentElement.style.getPropertyValue('--accent-l'))
	).toBe(painted);
});

test('one-key shortcuts can be turned off, and nothing offers them then', async ({ browser }) => {
	const { page: own } = await person(browser, 'Ash');
	await own.goto('/settings/keyboard');
	await own.getByRole('checkbox', { name: 'Single-key shortcuts' }).uncheck({ force: true });
	await saved(own, 'singleKeyShortcuts', false);
	await own.goto('/');
	await atHome(own);
	await own.locator('body').press('n');
	await own.keyboard.press('Control+k');
	await expect(own.getByLabel('Search for a note, subnotebook or command')).toBeFocused();
	// No quick note was opened, there or behind it.
	await atHome(own);
	await expect(own.getByRole('dialog', { name: 'Quick note' })).toHaveCount(0);
	await expect(own.getByRole('option', { name: /^Quick note/ })).not.toContainText(/N$/);
	await own.keyboard.press('Escape');

	// Help shows those keys as off, and offers none of them.
	await own.goto('/help/shortcuts');
	await expect(own.getByText('Single-key shortcuts are off, so the keys marked Off')).toBeVisible();
	const make = own.getByRole('row', { name: /^Quick note/ });
	await expect(make).toContainText('Off');
	await expect(make.locator('kbd')).toHaveCount(0);
	// Where the defaults come from offers none that is off either.
	const origin = own.getByRole('listitem').filter({ hasText: 'Gmail and GitHub' });
	await expect(origin).toContainText('Off');
	await expect(origin.locator('kbd')).toHaveCount(0);
	// A sentence about a key that is off reads without it.
	await own.goto('/help/unfiled');
	await expect(own.locator('article')).toContainText(
		'Choose Quick note at the top of the left pane. A small'
	);
	await own.goto('/help/shortcuts');
	// Ctrl+/ still opens the list, and says so.
	await own.locator('#main').focus();
	await own.keyboard.press('Control+/');
	const sheet = own.getByRole('dialog', { name: 'Keyboard shortcuts' });
	await expect(sheet).toContainText('Ctrl+/ still opens this list.');
	await own.keyboard.press('Escape');
	await own.context().close();
});

test('the palette changes the theme', async ({ browser }) => {
	const { page: own } = await person(browser, 'Wren');
	await atHome(own);
	await own.keyboard.press('Control+k');
	await own.getByLabel('Search for a note, subnotebook or command').fill('high contrast');
	await own.keyboard.press('Enter');
	await expect(own.locator('html')).toHaveAttribute('data-theme', 'contrast');
	await saved(own, 'theme', 'contrast');
	await axe(own);
	await own.context().close();
});
