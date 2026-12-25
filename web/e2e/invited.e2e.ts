// Asking someone in where the server sends no email: a link to hand over, an account made
// with it, a passkey, and the notebook that was shared.
import { expect, test, type Page } from './test';
import { apiCall, atHome, makeSubnotebook, noteAt, noteText, SIGNED_OUT } from './helpers';
import { OwnServer } from './ownServer';

/** A Chromium virtual authenticator stands in for the fingerprint or face. */
async function withFingerprint(page: Page) {
	const cdp = await page.context().newCDPSession(page);
	await cdp.send('WebAuthn.enable');
	await cdp.send('WebAuthn.addVirtualAuthenticator', {
		options: {
			protocol: 'ctap2',
			transport: 'internal',
			hasResidentKey: true,
			hasUserVerification: true,
			isUserVerified: true,
			automaticPresenceSimulation: true
		}
	});
}

test('someone is asked in with a link, on a server that sends no email', async ({
	browser
}, info) => {
	test.slow();
	const server = await OwnServer.start(`${info.project.name}-${info.testId}`, 'localhost', false);
	try {
		const { page: ada, context } = await server.setUp(browser);
		const made = await apiCall(ada, 'POST', '/notebooks', { name: 'House' });
		const ws = made.body.id as string;
		const { notes } = await makeSubnotebook(ada, ws, { name: 'Repairs' }, [{ title: 'The roof' }]);

		await ada.goto(`/settings/w/${ws}/people`);
		const main = ada.locator('#main');
		await expect(main.getByText('This Preston sends no email.')).toBeVisible();
		await expect(
			main.getByText(/They see every subnotebook in House that isn’t private/)
		).toBeVisible();
		await main.getByLabel('Email').fill('ben@example.com');
		await main.getByRole('button', { name: 'Make an invitation' }).click();
		const field = main.getByLabel('Link for ben@example.com', { exact: true });
		await expect(field).toHaveValue(/\/invite\?token=/);
		const link = await field.inputValue();
		await info.attach('invited', { body: await ada.screenshot(), contentType: 'image/png' });

		// Without one, nobody makes an account.
		const other = await browser.newContext({ ...SIGNED_OUT, baseURL: server.url });
		const ben = await other.newPage();
		await withFingerprint(ben);
		await ben.goto(`${server.url}/invite?token=guess`);
		await expect(ben.getByRole('heading', { name: "This invitation can't be used" })).toBeVisible();

		await ben.goto(link);
		await expect(ben.getByRole('heading', { name: 'Join House' })).toBeVisible();
		await ben.getByLabel('Your name').fill('Ben');
		await ben.getByRole('button', { name: 'Join House' }).click();
		await expect(ben.getByRole('heading', { name: "You're in" })).toBeVisible();
		await info.attach('joined', { body: await ben.screenshot(), contentType: 'image/png' });
		await ben.getByRole('button', { name: 'Add a passkey' }).click();
		await atHome(ben);
		await expect(ben.locator('#main').getByRole('link', { name: 'Repairs' })).toBeVisible();
		await info.attach('landed', { body: await ben.screenshot(), contentType: 'image/png' });
		await ben.goto(noteAt(ws, notes[0]!));
		await expect(noteText(ben)).toBeVisible();

		// Signed out, the passkey brings Ben back, and the link nobody.
		await apiCall(ben, 'POST', '/auth/sign-out');
		await ben.goto('/login');
		await ben.getByRole('button', { name: 'Sign in with a passkey' }).click();
		await atHome(ben);
		await ben.goto(link);
		await expect(ben.getByRole('heading', { name: "This invitation can't be used" })).toBeVisible();
		await other.close();
		await context.close();
	} finally {
		await server.end();
	}
});
