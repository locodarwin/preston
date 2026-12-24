import { expect, test, type Browser, type Page } from './test';
import {
	addSubnotebook,
	apiCall,
	controlled,
	makeSubnotebook,
	newMember,
	newOwner,
	OWNER,
	serverNote,
	noteAt,
	noteText,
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
	const { id: subnotebook, notes } = await makeSubnotebook(page, ws, { name: 'Shared notes' }, [
		{ title: 'The harbor' }
	]);
	await makeSubnotebook(page, ws, { name: 'Private notes', sort_key: 'a1' });
	const me = (await apiCall(guest, 'GET', '/me')).body.id as string;
	const shared = await apiCall(
		page,
		'PUT',
		`/notebooks/${ws}/subnotebooks/${subnotebook}/guests/${me}`
	);
	expect(shared.status).toBeLessThan(300);
	await guest.reload();
	return { guest, ws, subnotebook, note: notes[0]! };
}

test('a guest sees the subnotebooks given to them, and is not offered what the server would refuse', async ({
	page,
	browser
}) => {
	const { guest, ws, subnotebook } = await guestOf(page, browser);

	await guest.goto(`/?ws=${ws}`);
	const main = guest.locator('#main');
	await expect(main.getByRole('link', { name: 'Shared notes' })).toBeVisible();
	await expect(guest.getByText('Private notes')).toHaveCount(0);
	await expect(guest.getByRole('button', { name: 'New subnotebook' })).toHaveCount(0);
	// Nor does the command palette offer it.
	await guest.keyboard.press('ControlOrMeta+k');
	await guest.getByRole('combobox').fill('New subnotebook');
	await expect(guest.getByRole('option', { name: 'New subnotebook', exact: true })).toHaveCount(0);
	await guest.keyboard.press('Escape');
	await expect(guest.getByRole('dialog')).toHaveCount(0);

	await guest.goto(`/subnotebooks/${subnotebook}?ws=${ws}`);
	await expect(guest.getByRole('heading', { level: 1, name: 'Shared notes' })).toBeVisible();
	const more = guest.getByRole('button', { name: 'More for this subnotebook' });
	if (await more.count()) {
		await more.click();
		for (const name of ['Move up', 'Share with guests', 'Move to the trash'])
			await expect(guest.getByRole('menuitem', { name, exact: true })).toHaveCount(0);
	}

	await guest.goto(`/settings?ws=${ws}`);
	const tabs = guest.getByRole('navigation', { name: 'Settings' });
	await expect(tabs.getByRole('link', { name: 'Profile' })).toBeVisible();
	await expect(tabs.getByRole('link', { name: 'General' })).toBeVisible();
	await expect(tabs.getByRole('link', { name: 'People' })).toHaveCount(0);
});

test('a guest writes in a subnotebook given to them', async ({ page, browser }) => {
	const { guest, ws, note } = await guestOf(page, browser);
	await guest.goto(noteAt(ws, note));
	await noteText(guest).click();
	await guest.keyboard.type('The boats come in early.');
	await expect
		.poll(async () => (await serverNote(page, ws, note)).body)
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
	await controlled(page);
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
