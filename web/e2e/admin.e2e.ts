import { expect, routed, test, type Page } from './test';
import { axe } from './axe';
import {
	atHome,
	apiCall,
	emailTo,
	serverSignIn,
	linkFromEmail,
	makeSubnotebook,
	newMember,
	OWNER,
	SIGNED_OUT,
	uniqueEmail,
	newPerson
} from './helpers';

// The admin page, the security log and sharing subnotebooks with guests. The
// owner set up the instance, so they are its admin; anyone else is
// someone new, so changes to them reach no other test.
test.use({ storageState: OWNER });

const accounts = (page: Page) => page.getByRole('list', { name: 'Accounts' });

test('the admin page shows the instance and backs it up', async ({ page }) => {
	await page.goto('/settings');
	await page
		.getByRole('navigation', { name: 'Settings' })
		.getByRole('link', { name: 'Admin' })
		.click();
	await expect(page.getByRole('heading', { name: 'This Preston' })).toBeVisible();
	await expect(page.getByText('Written to a folder (for tests)')).toBeVisible();
	await expect(page.getByText(/^SQLite, schema \d+/)).toBeVisible();

	await page.getByRole('button', { name: 'Back up now' }).click();
	await expect(page.getByText('Backed up', { exact: true })).toBeVisible({ timeout: 20_000 });
	await expect(
		page.getByRole('list', { name: 'Backups kept' }).getByRole('listitem').first()
	).toBeVisible();
	await expect(page.getByText(/^Last backed up/)).toBeVisible();
	await page.getByRole('button', { name: 'Export now' }).click();
	await expect(page.getByText('Exported', { exact: true })).toBeVisible({ timeout: 20_000 });
	await expect(page.getByText(/^Last exported/)).toBeVisible();
	await page.waitForLoadState('networkidle');
	await axe(page);
});

test('someone else has no admin page, and the API refuses them', async ({ browser }) => {
	const { page: dana, context } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Nadmin');
	await dana.goto('/settings');
	await expect(
		dana.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: 'API tokens' })
	).toBeVisible();
	await expect(
		dana.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: 'Admin' })
	).toHaveCount(0);
	for (const path of ['/admin/status', '/admin/users', '/admin/invites']) {
		expect((await apiCall(dana, 'GET', path)).status).toBe(403);
	}
	expect((await apiCall(dana, 'POST', '/admin/backups')).status).toBe(403);
	await dana.goto('/settings/admin');
	await expect(dana.getByText('Only an admin of this Preston can see this page.')).toBeVisible();
	await context.close();
});

test('an admin makes someone an admin, and signs them out everywhere', async ({
	page,
	browser
}) => {
	const {
		page: dana,
		context,
		email
	} = await newMember(page, () => browser.newContext(SIGNED_OUT), 'Ada');
	// Giving or taking admin rights and signing someone out everywhere need
	// a sign-in from the last ten minutes, which the owner's session, made
	// when the run began, may not be.
	const ownerContext = await browser.newContext(SIGNED_OUT);
	const owner = await serverSignIn(ownerContext, 'owner@example.com');
	await owner.goto('/settings/admin');
	const row = accounts(owner).getByRole('listitem').filter({ hasText: email });
	await row.getByRole('checkbox', { name: 'Admin: Ada' }).check();
	await expect(owner.getByText('Ada is now an admin')).toBeVisible();
	await expect(row.locator('.badge', { hasText: 'Admin' })).toBeVisible();

	await dana.goto('/settings');
	await expect(
		dana.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: 'Admin' })
	).toBeVisible();
	await row.getByRole('checkbox', { name: 'Admin: Ada' }).uncheck();
	await expect(owner.getByText('Ada is no longer an admin')).toBeVisible();

	// Signing out everywhere asks twice; her app leaves at its next request.
	await row.getByRole('button', { name: 'Sign out everywhere: Ada' }).click();
	await row.getByRole('button', { name: 'Confirm sign out: Ada' }).click();
	await expect(owner.getByText('Signed Ada out of 1 device')).toBeVisible();
	await dana.goto('/archive');
	await expect(dana).toHaveURL(/\/login/);

	// Her log says so.
	const again = await (await browser.newContext(SIGNED_OUT)).newPage();
	await again.goto('/login');
	await again.getByLabel('Email').fill(email);
	await again.getByRole('button', { name: 'Email me a sign-in link' }).click();
	await expect(again.getByRole('heading', { name: 'Check your email' })).toBeVisible();
	await again.goto(await linkFromEmail(email));
	await atHome(again);
	await again.goto('/settings/security');
	const log = again.getByRole('list', { name: 'Recent activity' });
	await expect(log.getByText(/^Signed out on every device by .+, an admin/)).toBeVisible();
	await expect(log.getByText(/^No longer an admin, by/)).toBeVisible();
	await context.close();
	await again.context().close();
	await ownerContext.close();
});

routed(
	'changing who is an admin, or signing someone out everywhere, offers to sign in again when it asks for that',
	async ({ page, browser }) => {
		// A name of its own: the desktop and phone runs of this test share the list.
		const name = `Rue${Math.floor(Math.random() * 1e6)}`;
		const { context, email } = await newPerson(() => browser.newContext(SIGNED_OUT), name);
		const refuse = (message: string) => ({
			status: 403,
			contentType: 'application/json',
			body: JSON.stringify({ error: 'sign_in_again', message })
		});
		await page.route(/\/api\/v1\/admin\/users\/[^/]+$/, (route) =>
			route.request().method() === 'PATCH'
				? route.fulfill(refuse('Sign in again to change admins.'))
				: route.continue()
		);
		await page.route(/\/api\/v1\/admin\/users\/[^/]+\/sign-out$/, (route) =>
			route.fulfill(refuse('Sign in again to sign them out.'))
		);
		await page.goto('/settings/admin');
		const row = accounts(page).getByRole('listitem').filter({ hasText: email });
		const toast = (text: string) => page.locator('.toast').filter({ hasText: text });

		// The switch goes back, since nothing changed.
		const box = row.getByRole('checkbox', { name: `Admin: ${name}` });
		await box.click();
		await expect(
			toast('Sign in again to change admins.').getByRole('button', { name: 'Sign in again' })
		).toBeVisible();
		await expect(box).not.toBeChecked();
		await expect(row.locator('.badge', { hasText: 'Admin' })).toHaveCount(0);

		await row.getByRole('button', { name: `Sign out everywhere: ${name}` }).click();
		await row.getByRole('button', { name: `Confirm sign out: ${name}` }).click();
		const signOut = toast('Sign in again to sign them out.');
		await signOut.getByRole('button', { name: 'Sign in again' }).click();
		await expect(page.getByRole('heading', { name: 'Sign in again' })).toBeVisible();
		await expect(page).toHaveURL(/[?&]next=%2Fsettings%2Fadmin/);
		await context.close();
	}
);

routed(
	'an admin gives an account the address it had back as they sign it out',
	async ({ page }) => {
		const email = uniqueEmail('taken');
		const former = uniqueEmail('hers');
		let asked: unknown;
		// Asked for once: the page reads the list again as the test ends.
		await page.goto('/');
		const [first] = (await apiCall(page, 'GET', '/admin/users')).body;
		const taken = { ...first, id: 'x', name: 'Mara Vell', email, formerEmails: [former] };
		await page.route('**/api/v1/admin/users', (route) =>
			route.fulfill({ json: [{ ...first, formerEmails: [] }, taken] })
		);
		await page.route('**/api/v1/admin/users/x/sign-out', (route) => {
			asked = route.request().postDataJSON();
			return route.fulfill({ json: { sessions: 2 } });
		});
		await page.goto('/settings/admin');
		const row = accounts(page).getByRole('listitem').filter({ hasText: email });
		await row.getByRole('button', { name: 'Sign out everywhere: Mara Vell' }).click();
		await row.getByRole('combobox', { name: 'Sign-in links go to' }).selectOption(former);
		await axe(page);
		await row.getByRole('button', { name: 'Confirm sign out: Mara Vell' }).click();
		await expect(page.getByText('Signed Mara Vell out of 2 devices')).toBeVisible();
		expect(asked).toEqual({ email: former });
	}
);

test('an admin cancels any open invitation', async ({ page }) => {
	await page.goto('/');
	const ws = await apiCall(page, 'POST', '/notebooks', { name: `Invites ${Date.now()}` });
	const email = uniqueEmail('pending');
	expect(
		(await apiCall(page, 'POST', `/notebooks/${ws.body.id}/invites`, { email, role: 'guest' }))
			.status
	).toBe(201);
	await page.goto('/settings/admin');
	const open = page.getByRole('list', { name: 'Open invitations' });
	await open.getByRole('button', { name: `Cancel: the invitation to ${email}` }).click();
	await open.getByRole('button', { name: `Confirm cancel: the invitation to ${email}` }).click();
	await expect(page.getByText(`Canceled the invitation to ${email}`)).toBeVisible();
	await expect(open.getByText(email)).toHaveCount(0);
});

test('a sign-in from a new browser is in the log and emailed', async ({ browser }) => {
	const { page: bo, context, email } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Bo');
	const phone = await (await browser.newContext(SIGNED_OUT)).newPage();
	await phone.goto('/login');
	await phone.getByLabel('Email').fill(email);
	await phone.getByRole('button', { name: 'Email me a sign-in link' }).click();
	await expect(phone.getByRole('heading', { name: 'Check your email' })).toBeVisible();
	await phone.goto(await linkFromEmail(email));
	await atHome(phone);
	const mail = await emailTo(email, /^Preston: new sign-in on /);
	expect(mail).toContain('/settings/security');

	await bo.goto('/settings/security');
	const log = bo.getByRole('list', { name: 'Recent activity' });
	const signIn = log.getByRole('listitem').filter({ hasText: 'Signed in with an email link' });
	await expect(signIn).toContainText('New device');
	await expect(log.getByText('Signed in by accepting an invitation')).toBeVisible();
	await expect(log.getByText(/^Joined /)).toBeVisible();
	// The devices list says where each was last used.
	await expect(
		bo
			.getByRole('list', { name: 'Signed-in devices' })
			.getByText(/127\.0\.0\.1/)
			.first()
	).toBeVisible();
	await bo.waitForLoadState('networkidle');
	await axe(bo);
	await context.close();
	await phone.context().close();
});

test('a guest is given a subnotebook and loses it again', async ({ page, browser, isMobile }) => {
	const {
		page: gus,
		context,
		notebook
	} = await newMember(page, () => browser.newContext(SIGNED_OUT), 'Gus', 'guest');
	const name = `Garden ${Date.now()}`;
	const { id } = await makeSubnotebook(page, notebook.id, { name }, [{ title: 'Plant beans' }]);
	const garden = (p: Page) => p.locator('#main').getByRole('link', { name: new RegExp(name) });

	await gus.goto(`/?ws=${notebook.id}`);
	await atHome(gus);
	await expect(garden(gus)).toHaveCount(0);

	await page.goto(`/subnotebooks/${id}?ws=${notebook.id}`);
	await page.getByRole('button', { name: 'More for this subnotebook' }).click();
	await page.getByRole('menuitem', { name: 'Share with guests' }).click();
	const dialog = page.getByRole('dialog', { name: `Share ${name}` });
	const box = dialog.getByRole('checkbox', { name: `Gus can see ${name}` });
	await box.check();
	await expect(page.getByText(`Shared ${name} with Gus`).last()).toBeVisible();
	await expect(box).toBeChecked();
	if (!isMobile) await axe(page);

	// His open app loads the notebook afresh, and the subnotebook is there.
	await expect(garden(gus).first()).toBeVisible({ timeout: 15_000 });
	await garden(gus).first().click();
	await expect(gus.getByRole('treeitem', { name: 'Plant beans' })).toBeVisible();

	await box.uncheck();
	await expect(page.getByText(`${name} is no longer shared with Gus`).last()).toBeVisible();
	await dialog.getByRole('button', { name: 'Done' }).click();
	await expect(dialog).toBeHidden();
	await gus.goto('/');
	await expect(garden(gus)).toHaveCount(0, { timeout: 15_000 });
	await context.close();
});
