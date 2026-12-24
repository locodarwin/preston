// The tests' own way of signing in: that a page it gives is signed in.
// And the pages to sign in when the server can't be reached.
import { rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { accept, apiCall, atHome, DATA, freshSignIn, SIGNED_OUT, uniqueEmail } from './helpers';
import { two } from './pictures';
import { expect, routed, test } from './test';

test('an email the server is still writing is not taken for an empty mailbox', async ({
	browser
}) => {
	const { owen, ws } = await two(browser);
	const email = uniqueEmail('bo');
	await apiCall(owen, 'POST', `/notebooks/${ws}/invites`, { email, role: 'member' });
	await accept(() => browser.newContext(SIGNED_OUT), email, 'Bo');

	// Under the name the server writes an email with first, and gone when it is read.
	const half = join(DATA, 'mail', `.9999999999999999999-${email}.eml`);
	const context = await browser.newContext(SIGNED_OUT);
	context.on('request', (r) => {
		if (r.url().endsWith('/auth/magic-link')) symlinkSync(join(DATA, 'none'), half);
	});
	try {
		const bo = await freshSignIn(context, email);
		expect((await apiCall(bo, 'GET', '/me')).body.email).toBe(email);
	} finally {
		rmSync(half, { force: true });
	}
});

test('the sign-in page that "/" leads to is not taken for home', async ({ browser }) => {
	const page = await (await browser.newContext(SIGNED_OUT)).newPage();
	await page.goto('/');
	await expect(atHome(page)).rejects.toThrow('toHaveURL');
	await expect(page).toHaveURL(/login/);
});

routed('with no answer from the server the pages to sign in say so', async ({ browser }) => {
	const page = await (await browser.newContext(SIGNED_OUT)).newPage();
	await page.route('**/api/**', (r) => r.abort());
	const said = page.getByRole('alert').filter({ hasText: 'could not reach the server' });
	// The desktop app opens this one.
	const [state, challenge] = ['s'.repeat(22), 'c'.repeat(43)];
	await page.goto(`/desktop?port=40000&state=${state}&challenge=${challenge}`);
	await expect(said).toBeVisible();
	await page.goto('/login');
	await page.getByLabel('Email').fill('jo@example.com');
	await page.getByLabel('Email').press('Enter');
	await expect(said).toBeVisible();
});
