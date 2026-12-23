import { expect, test, type Page } from '@playwright/test';
import { SERVER } from '../playwright.config';
import {
	addSubnotebook,
	atHome,
	controlled,
	freshSignIn,
	linkFromEmail,
	newMember,
	newOwner,
	newPerson,
	noteAt,
	noteText,
	noteTitle,
	openNote,
	OWNER,
	serverNote,
	SIGNED_OUT,
	synced
} from './helpers';

test.use({ storageState: OWNER });

/** Signs in by email, with the new link and not the invitation before it. */
async function signInAs(page: Page, email: string) {
	const invited = await linkFromEmail(email);
	await page.getByLabel(/email/i).fill(email);
	await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
	await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
	await expect.poll(() => linkFromEmail(email)).not.toBe(invited);
	await page.goto(await linkFromEmail(email));
}

test('signing out warns of edits not sent yet', async ({ browser, isMobile }) => {
	test.skip(isMobile, 'the sidebar has this button; a phone signs out from Settings, Security');
	const { page: own, context } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Una');
	await controlled(own);
	await context.setOffline(true);
	await addSubnotebook(own, 'Written offline');

	await own.getByRole('button', { name: 'Sign out', exact: true }).click();
	await expect(own.getByRole('alert').filter({ hasText: '1 change not sent yet' })).toBeVisible();
	await expect(own.getByRole('button', { name: 'Sign out anyway' })).toBeVisible();
	await expect(own).not.toHaveURL(/login/);

	// Back online it goes, and signing out asks nothing more.
	await context.setOffline(false);
	await own.getByRole('button', { name: 'Sign out', exact: true }).click();
	await expect(own).toHaveURL(/login/);
});

test('edits outlast a session that ends while the app is open', async ({ browser }) => {
	const {
		page: own,
		context,
		email
	} = await newPerson(() => browser.newContext(SIGNED_OUT), 'Otto');
	await controlled(own);
	await context.setOffline(true);
	await addSubnotebook(own, 'Kept through signing in');

	// The session ends elsewhere while this page cannot hear of it.
	const ended = await context.request.post('/api/v1/auth/sign-out', {
		headers: { Origin: SERVER }
	});
	expect(ended.ok()).toBe(true);
	await context.setOffline(false);
	await expect(own).toHaveURL(/login/);
	await expect(
		own.getByRole('alert').filter({ hasText: 'Sign in again to send 1 change' })
	).toBeVisible();

	await signInAs(own, email);
	await expect(
		own.locator('#main').getByRole('link', { name: 'Kept through signing in' })
	).toBeVisible();
	await expect
		.poll(async () => {
			const notebooks = await context.request.get('/api/v1/notebooks');
			const list = (await notebooks.json()) as { id: string; isPersonal: boolean }[];
			let found = 0;
			for (const w of list) {
				const subnotebooks = await context.request.get(`/api/v1/notebooks/${w.id}/subnotebooks`);
				if ((await subnotebooks.text()).includes('Kept through signing in')) found++;
			}
			return found;
		})
		.toBe(1);
});

test('someone else signing in here does not send them', async ({ browser }) => {
	const open = () => browser.newContext(SIGNED_OUT);
	const { page: own, context } = await newPerson(open, 'Ida');
	const { email: other } = await newPerson(open, 'Ned');
	await controlled(own);
	await context.setOffline(true);
	await addSubnotebook(own, 'Not for Ned');
	const ended = await context.request.post('/api/v1/auth/sign-out', {
		headers: { Origin: SERVER }
	});
	expect(ended.ok()).toBe(true);
	await context.setOffline(false);
	await expect(own).toHaveURL(/login/);

	await signInAs(own, other);
	await atHome(own);
	await expect(own.getByText('Not for Ned')).toHaveCount(0);
	expect(await own.evaluate(() => localStorage.getItem('preston.unsent'))).toBeNull();
});

test('signing out right after typing sends the last words, or warns', async ({
	browser,
	isMobile
}) => {
	test.skip(isMobile, 'a phone signs out from Settings, which closes the text first');
	const { page: owner } = await newOwner(browser, 'Owen');
	await owner.goto('/');
	const ada = await newMember(owner, () => browser.newContext(SIGNED_OUT), 'Ada');
	const { page, context, notebook } = ada;
	const out = page.getByRole('button', { name: 'Sign out', exact: true });
	const id = await openNote(page, notebook.id);
	await noteText(page).click();
	await expect(out).toBeVisible();
	await page.keyboard.type('Earlier words.');
	await synced(page);

	await context.setOffline(true);
	await page.keyboard.type(' Offline.');
	await out.click();
	await expect(page.getByRole('alert').filter({ hasText: 'not sent yet' })).toBeVisible();
	await context.setOffline(false);
	await synced(page);

	await noteText(page).click();
	await page.keyboard.press('End');
	await page.keyboard.type(' The last sentence.');
	await out.click();
	await expect(page).toHaveURL(/login/);
	expect((await serverNote(owner, notebook.id, id)).body).toContain(
		'Earlier words. Offline. The last sentence.'
	);
});

test('a session that ends while someone types keeps the last words', async ({ browser }) => {
	const ada = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ada');
	const { page, context, notebook, email } = ada;
	const id = await openNote(page, notebook.id);
	await noteText(page).click();
	const address = page.url();
	await page.keyboard.type('Earlier words.');
	// A phone shows no sync status here.
	await expect
		.poll(async () => (await serverNote(page, notebook.id, id)).body)
		.toContain('Earlier words.');
	const ended = await context.request.post('/api/v1/auth/sign-out', {
		headers: { Origin: SERVER }
	});
	expect(ended.ok()).toBe(true);
	await page.keyboard.type(' The last sentence.');
	await expect(page).toHaveURL(/login/);
	await expect(page.getByRole('alert').filter({ hasText: 'Sign in again to send' })).toBeVisible();
	const back = await freshSignIn(context, email);
	await back.goto(address);
	await expect(noteText(back)).toContainText('Earlier words. The last sentence.');
});

test('closing the tab right after typing keeps the last words', async ({ browser, isMobile }) => {
	test.skip(isMobile, 'the same pages on a phone');
	const ada = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ada');
	const { context, notebook } = ada;
	const at = noteAt(notebook.id, await openNote(ada.page, notebook.id, { title: 'Ines' }));
	await synced(ada.page);
	for (const field of [noteText, noteTitle]) {
		const page = await context.newPage();
		await page.goto(at);
		await field(page).click();
		await page.keyboard.press('ControlOrMeta+End');
		await page.keyboard.type(' Last words');
		const closed = page.waitForEvent('close');
		await page.close({ runBeforeUnload: true });
		await closed;
		const again = await context.newPage();
		await again.goto(at);
		const said = field(again);
		await expect
			.poll(() => said.evaluate((el) => (el as HTMLInputElement).value ?? el.textContent))
			.toContain('Last words');
		await again.close();
	}
});
