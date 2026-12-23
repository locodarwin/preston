// The tests' own way of signing in: that a page it gives is signed in.
import { rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { accept, apiCall, atHome, DATA, freshSignIn, SIGNED_OUT, uniqueEmail } from './helpers';
import { two } from './pictures';
import { expect, test } from './test';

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
