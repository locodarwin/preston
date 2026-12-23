import { expect, test, type Page } from '@playwright/test';
import { SERVER } from '../playwright.config';
import {
	addProject,
	apiCall,
	controlled,
	freshSignIn,
	linkFromEmail,
	make,
	makeProject,
	newMember,
	newOwner,
	newPerson,
	openPage,
	OWNER,
	pageAt,
	showDetails,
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
	// A novel, its first chapter and scene: three changes.
	await addProject(own, 'Written offline');

	await own.getByRole('button', { name: 'Sign out', exact: true }).click();
	await expect(own.getByRole('alert').filter({ hasText: '3 changes not sent yet' })).toBeVisible();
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
	await addProject(own, 'Kept through signing in');

	// The session ends elsewhere while this page cannot hear of it.
	const ended = await context.request.post('/api/v1/auth/sign-out', {
		headers: { Origin: SERVER }
	});
	expect(ended.ok()).toBe(true);
	await context.setOffline(false);
	await expect(own).toHaveURL(/login/);
	await expect(
		own.getByRole('alert').filter({ hasText: 'Sign in again to send 3 changes' })
	).toBeVisible();

	await signInAs(own, email);
	await expect(
		own.locator('#main').getByRole('link', { name: 'Kept through signing in' })
	).toBeVisible();
	await expect
		.poll(async () => {
			const libraries = await context.request.get('/api/v1/libraries');
			const list = (await libraries.json()) as { id: string; isPersonal: boolean }[];
			let found = 0;
			for (const w of list) {
				const projects = await context.request.get(`/api/v1/libraries/${w.id}/projects`);
				if ((await projects.text()).includes('Kept through signing in')) found++;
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
	await addProject(own, 'Not for Ned');
	const ended = await context.request.post('/api/v1/auth/sign-out', {
		headers: { Origin: SERVER }
	});
	expect(ended.ok()).toBe(true);
	await context.setOffline(false);
	await expect(own).toHaveURL(/login/);

	await signInAs(own, other);
	await expect(own.getByRole('heading', { name: 'Library', exact: true })).toBeVisible();
	await expect(own.getByText('Not for Ned')).toHaveCount(0);
	expect(await own.evaluate(() => localStorage.getItem('preston.unsent'))).toBeNull();
});

/** A place to write in a new book, and where its words are kept. */
async function writeIn(page: Page, library: string, what: 'page' | 'scene') {
	const { id } = await makeProject(page, library, { name: 'Low Water' });
	if (what === 'page') {
		const at = await openPage(page, library, { project_id: id });
		await page.getByRole('textbox', { name: 'Page', exact: true }).click();
		return `/libraries/${library}/pages/${at}`;
	}
	const scene = { project_id: id, kind: 'scene', sort_key: 'aA' };
	const at = await make(page, library, 'sections', scene);
	await page.goto(`/projects/${id}?ws=${library}&section=${at}`);
	await page.locator(`.ms-section[data-id="${at}"] .ms-text`).click();
	return `/libraries/${library}/sections/${at}`;
}

for (const what of ['page', 'scene'] as const)
	test(`signing out right after typing in a ${what} sends the last words, or warns`, async ({
		browser,
		isMobile
	}) => {
		test.skip(isMobile, 'a phone signs out from Settings, which closes the text first');
		const { page: owner } = await newOwner(browser, 'Owen');
		await owner.goto('/');
		const ada = await newMember(owner, () => browser.newContext(SIGNED_OUT), 'Ada');
		const { page, context, library } = ada;
		const out = page.getByRole('button', { name: 'Sign out', exact: true });
		const at = await writeIn(page, library.id, what);
		await expect(out).toBeVisible();
		await page.keyboard.type('Earlier words.');
		await synced(page);

		await context.setOffline(true);
		await page.keyboard.type(' Offline.');
		await out.click();
		await expect(page.getByRole('alert').filter({ hasText: 'not sent yet' })).toBeVisible();
		await context.setOffline(false);
		await synced(page);

		const text = what === 'page' ? '.doc-body' : '.ms-text';
		await page.locator(text).first().click();
		await page.keyboard.press('End');
		await page.keyboard.type(' The last sentence.');
		await out.click();
		await expect(page).toHaveURL(/login/);
		const now = await apiCall(owner, 'GET', at);
		expect(now.body.body).toContain('Earlier words. Offline. The last sentence.');
	});

test('a session that ends while someone types keeps the last words', async ({ browser }) => {
	const ada = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ada');
	const { page, context, library, email } = ada;
	const at = await writeIn(page, library.id, 'page');
	const address = page.url();
	await page.keyboard.type('Earlier words.');
	// A phone shows no sync status here.
	await expect
		.poll(async () => (await apiCall(page, 'GET', at)).body.body)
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
	await expect(back.getByRole('textbox', { name: 'Page', exact: true })).toContainText(
		'Earlier words. The last sentence.'
	);
});

test('closing the tab right after typing keeps the last words', async ({ browser, isMobile }) => {
	test.skip(isMobile, 'the same pages on a phone');
	const ada = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ada');
	const { context, library } = ada;
	await showDetails(context);
	const { id, sections } = await makeProject(ada.page, library.id, { name: 'Low Water' }, [
		{ title: 'The harbor' }
	]);
	const other = await makeProject(ada.page, library.id, { name: 'High Water' }, [
		{ title: 'The gate', kind: 'chapter' }
	]);
	const at = await openPage(ada.page, library.id, { project_id: id, title: 'Ines' });
	await synced(ada.page);
	const book = `/projects/${id}?ws=${library.id}&section=${sections[0]}`;
	const chapter = `/projects/${other.id}?ws=${library.id}&section=${other.sections[0]}`;
	const fields: [string, (p: Page) => ReturnType<Page['getByLabel']>][] = [
		[pageAt(library.id, at), (p) => p.getByRole('textbox', { name: 'Page', exact: true })],
		[pageAt(library.id, at), (p) => p.getByLabel('Page title')],
		[book, (p) => p.locator('.ms-text').first()],
		// A title on its heading in the text, which is a field once it is clicked.
		[chapter, (p) => p.locator('.ms-title, .ms-title-input').first()],
		[book, (p) => p.getByLabel('Synopsis')]
	];
	for (const [address, field] of fields) {
		const page = await context.newPage();
		await page.goto(address);
		await field(page).click();
		await page.keyboard.press('ControlOrMeta+End');
		await page.keyboard.type(' Last words');
		const closed = page.waitForEvent('close');
		await page.close({ runBeforeUnload: true });
		await closed;
		const again = await context.newPage();
		await again.goto(address);
		const said = field(again);
		await expect
			.poll(() => said.evaluate((el) => (el as HTMLInputElement).value ?? el.textContent))
			.toContain('Last words');
		await again.close();
	}
});
