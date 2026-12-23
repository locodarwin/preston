import { expect, test, type Browser, type Page } from '@playwright/test';
import {
	addSubnotebook,
	apiCall,
	makeSubnotebook,
	newMember,
	newOwner,
	OWNER,
	seeDetails,
	showDetails,
	SIGNED_OUT
} from './helpers';

test.use({ storageState: OWNER });

/** A guest given one subnotebook of a shared notebook, on their own page. */
async function guestOf(page: Page, browser: Browser) {
	const { page: guest, notebook } = await newMember(
		page,
		() => browser.newContext(SIGNED_OUT),
		'Gwen',
		'guest'
	);
	const ws = notebook.id;
	const { id: subnotebook, sections } = await makeSubnotebook(page, ws, { name: 'Shared novel' }, [
		{ title: 'The harbor' }
	]);
	await makeSubnotebook(page, ws, { name: 'Private novel', sort_key: 'a1' });
	const me = (await apiCall(guest, 'GET', '/me')).body.id as string;
	const shared = await apiCall(
		page,
		'PUT',
		`/notebooks/${ws}/subnotebooks/${subnotebook}/guests/${me}`
	);
	expect(shared.status).toBeLessThan(300);
	await guest.reload();
	return { guest, ws, subnotebook, scene: sections[0]! };
}

test('a guest sees the subnotebooks given to them, and is not offered what the server would refuse', async ({
	page,
	browser
}) => {
	const { guest, ws, subnotebook } = await guestOf(page, browser);

	await guest.goto(`/?ws=${ws}`);
	const main = guest.locator('#main');
	await expect(main.getByRole('link', { name: 'Shared novel' })).toBeVisible();
	await expect(guest.getByText('Private novel')).toHaveCount(0);
	await expect(guest.getByRole('button', { name: 'New writing subnotebook' })).toHaveCount(0);
	await expect(guest.getByRole('button', { name: 'New series' })).toHaveCount(0);
	// The key does nothing either.
	await guest.keyboard.press('n');
	await expect(guest.getByRole('dialog')).toHaveCount(0);

	await guest.goto(`/subnotebooks/${subnotebook}?ws=${ws}`);
	await expect(guest.getByRole('heading', { level: 1, name: 'Shared novel' })).toBeVisible();
	const more = guest.getByRole('button', { name: 'More for this subnotebook' });
	if (await more.count()) {
		await more.click();
		for (const name of ['Edit…', 'Archive', 'Move to trash'])
			await expect(guest.getByRole('menuitem', { name, exact: true })).toHaveCount(0);
	}

	await guest.goto(`/settings?ws=${ws}`);
	const tabs = guest.getByRole('navigation', { name: 'Settings' });
	await expect(tabs.getByRole('link', { name: 'Profile' })).toBeVisible();
	await expect(tabs.getByRole('link', { name: 'General' })).toBeVisible();
	await expect(tabs.getByRole('link', { name: 'People' })).toHaveCount(0);
});

test('a guest writes in a subnotebook given to them', async ({ page, browser }) => {
	const { guest, ws, subnotebook, scene } = await guestOf(page, browser);
	await showDetails(guest);
	await guest.goto(`/subnotebooks/${subnotebook}?ws=${ws}&section=${scene}`);
	await seeDetails(guest);
	const synopsis = guest.getByLabel('Synopsis');
	await synopsis.fill('The boats come in early.');
	await synopsis.blur();
	await expect
		.poll(
			async () => (await apiCall(page, 'GET', `/notebooks/${ws}/sections/${scene}`)).body.synopsis
		)
		.toBe('The boats come in early.');
});

test('an edit the server refuses is taken back, and says so', async ({ browser }) => {
	// Made a guest while working offline, as someone who could make subnotebooks.
	const { page: owner, context: ownerContext } = await newOwner(browser);
	const { page, context, notebook } = await newMember(
		owner,
		() => browser.newContext(SIGNED_OUT),
		'Mona'
	);
	const me = (await apiCall(page, 'GET', '/me')).body.id as string;
	await page.goto(`/?ws=${notebook.id}`);
	await expect(page.locator('.sync.synced').first()).toBeAttached();
	await context.setOffline(true);
	await addSubnotebook(page, 'Not mine to make');
	const changed = await apiCall(owner, 'PATCH', `/notebooks/${notebook.id}/members/${me}`, {
		role: 'guest'
	});
	expect(changed.status).toBeLessThan(300);
	await context.setOffline(false);
	await expect(page.getByRole('alert').filter({ hasText: 'could not be saved' })).toBeVisible();
	await expect(page.getByRole('heading', { level: 1, name: 'Not mine to make' })).toHaveCount(0);
	await context.close();
	await ownerContext.close();
});
