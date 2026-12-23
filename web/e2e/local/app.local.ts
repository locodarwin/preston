import { expect, test, type Page } from '@playwright/test';
import { axe } from '../axe';

const KEY = 'a-key-for-the-browser-tests-0123456789';

// One browser state for the file: the key works once, as it does for the app's window.
test.describe.configure({ mode: 'serial' });
let page: Page;

test.beforeAll(async ({ browser }) => {
	const context = await browser.newContext();
	page = await context.newPage();
	await page.goto(`/api/v1/auth/local?key=${KEY}`);
	await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
});

test('the key has signed the window in, and works only once', async ({ browser }) => {
	const context = await browser.newContext();
	const other = await context.newPage();
	const res = await other.goto(`/api/v1/auth/local?key=${KEY}`);
	expect(res?.status()).toBe(403);
	await other.goto('/');
	await expect(other).toHaveURL(/login/);
	await context.close();
});

test('there is no signing out, inviting or sharing', async () => {
	await page.goto('/');
	await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
	await page.goto('/settings/notebook');
	await expect(page.getByRole('heading', { name: 'Invite people' })).toHaveCount(0);
});

test('Settings leaves out what needs other people or email', async () => {
	await page.goto('/settings');
	const tabs = page.getByRole('navigation', { name: 'Settings' });
	for (const name of ['Preferences', 'Keyboard', 'Security', 'API tokens', 'General'])
		await expect(tabs.getByRole('link', { name, exact: true })).toBeVisible();
	for (const name of ['People', 'Admin'])
		await expect(tabs.getByRole('link', { name, exact: true })).toHaveCount(0);
	await expect(page).toHaveURL(/\/settings\/profile$/);
	await expect(page.getByRole('heading', { name: 'Email address' })).toHaveCount(0);
	await expect(page.getByRole('heading', { name: 'Delete your account' })).toHaveCount(0);
	await page.goto('/settings/notifications');
	await expect(page.getByRole('heading', { name: 'What reaches you' })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Email', exact: true })).toHaveCount(0);
	await expect(page.getByRole('columnheader', { name: 'Email' })).toHaveCount(0);
	await expect(page.getByRole('heading', { name: 'Time zone' })).toHaveCount(0);
	// Nor another device, or anyone to share a notebook with.
	await page.goto('/settings/preferences');
	await expect(page.getByRole('heading', { name: 'Dates and times' })).toBeVisible();
	await expect(page.getByText('every device you sign in on')).toHaveCount(0);
	await page.goto('/settings/notebook');
	await expect(
		page.getByText('Everything in this notebook is kept on this computer.')
	).toBeVisible();
	// There are no passkeys or devices here.
	await page.goto('/settings/security');
	await expect(page.getByRole('heading', { name: 'Recent activity' })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Passkeys' })).toHaveCount(0);
	await expect(page.getByRole('heading', { name: 'Signed-in devices' })).toHaveCount(0);
});

test('a subnotebook is made, a note in it written, and still there when the app is opened again', async () => {
	await page.goto('/');
	await expect(page.getByRole('heading', { name: 'Make your first subnotebook' })).toBeVisible();
	await page.locator('#main').getByRole('button', { name: 'New subnotebook' }).click();
	const dialog = page.getByRole('dialog', { name: 'New subnotebook' });
	await dialog.getByLabel('Name').fill('Garden');
	await dialog.getByRole('button', { name: 'Create subnotebook' }).click();
	await page.getByRole('button', { name: 'New note', exact: true }).click();
	const making = page.getByRole('dialog', { name: 'New note' });
	await making.getByLabel('Title').fill('Beds');
	await making.getByRole('button', { name: 'Create note' }).click();
	const text = page.getByRole('textbox', { name: 'Note', exact: true });
	await expect(text).toBeVisible();
	await text.click();
	await page.keyboard.type('Beans by the wall.');
	await expect
		.poll(async () => {
			const notebooks = await api('GET', '/notebooks');
			const { body } = await api('GET', `/notebooks/${notebooks.body[0].id}/notes`);
			return (body.items as { body?: string }[]).map((s) => s.body ?? '').join('');
		})
		.toContain('Beans by the wall.');
	await page.goto('/');
	await page
		.locator('#main')
		.getByRole('link', { name: /Garden/ })
		.first()
		.click();
	await expect(text).toContainText('Beans by the wall.');
});

/** Calls the API from inside the window, with its cookie and Origin. */
async function api(method: string, path: string, body?: unknown) {
	return page.evaluate(
		async ([method, path, body]) => {
			const res = await fetch('/api/v1' + path, {
				method,
				headers: { 'Content-Type': 'application/json' },
				body: body === undefined ? undefined : JSON.stringify(body)
			});
			return { status: res.status, body: await res.json() };
		},
		[method, path, body] as const
	);
}

test('a program on this computer works through a token made here', async ({
	playwright,
	baseURL
}) => {
	// The address to give it, and a token made with no sign-in to ask for.
	await page.goto('/settings/tokens');
	await expect(page.getByRole('heading', { name: 'Programs on this computer' })).toBeVisible();
	const address = await page.getByLabel('Address', { exact: true }).inputValue();
	expect(address.startsWith(baseURL!)).toBe(true);
	await page.getByRole('textbox', { name: 'Name' }).fill('Script');
	await page.getByRole('button', { name: 'Make a token' }).click();
	const mine = page.getByRole('textbox', { name: 'Your new token, Script' });
	await expect(mine).toBeFocused();
	const secret = await mine.inputValue();
	expect(secret).toMatch(/^preston_/);
	await expect(page.getByText(/sign in again|recent sign-in/i)).toHaveCount(0);

	const script = await playwright.request.newContext({
		extraHTTPHeaders: { Authorization: `Bearer ${secret}` }
	});
	const notebooks = await script.get(`${baseURL}/api/v1/notebooks`);
	expect(notebooks.status()).toBe(200);
	expect(await notebooks.json()).toHaveLength(1);
	await script.dispose();

	await page.goto('/settings/security');
	await expect(page.getByText(/Script/).first()).toBeVisible();
});

test('its pages pass the accessibility checks', async () => {
	for (const [path, lands] of [
		['/', /\/$/],
		['/settings/profile', /\/settings\/profile$/],
		['/settings/notifications', /\/settings\/notifications$/],
		['/settings/security', /\/settings\/security$/],
		['/settings/tokens', /\/settings\/tokens$/],
		// An address from before Settings was grouped goes on to the notebook's page.
		['/settings/notebook', /\/settings\/w\/[^/]+\/general$/]
	] as const) {
		await page.goto(path);
		await expect(page).toHaveURL(lands);
		await axe(page);
	}
});
