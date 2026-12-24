import { expect, routed, test, type Page } from './test';
import { addSubnotebook, linkFromEmail, newPerson, SIGNED_OUT } from './helpers';

/** Sets a PIN in Settings, Security. */
async function setPin(page: Page, pin: string) {
	await page.goto('/settings/security');
	const own = page.locator('#lock');
	await own.getByRole('button', { name: 'Set a PIN' }).click();
	await own.getByLabel('PIN', { exact: true }).fill(pin);
	await own.getByLabel('The same PIN again').fill(pin);
	await own.getByLabel('Minutes without use').fill('3');
	await own.getByRole('button', { name: 'Turn on' }).click();
	await expect(own.getByRole('button', { name: 'Lock now' })).toBeVisible();
}

test('a PIN covers Preston when asked and after the minutes given', async ({ browser }) => {
	const { page, context } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Lea');
	await setPin(page, '2580');
	const heading = page.getByRole('heading', { name: 'Signed-in devices' });
	await expect(heading).toBeVisible();
	await page.getByRole('button', { name: 'Lock now' }).click();
	const shut = page.getByRole('dialog', { name: 'Preston is locked' });
	await expect(shut).toBeVisible();
	await expect(heading).toBeHidden();
	await expect(page).toHaveTitle('Preston');

	// Not past it with a wrong PIN, Escape or another load of the page.
	await shut.getByLabel('PIN').fill('1111');
	await page.keyboard.press('Enter');
	await expect(shut.getByRole('alert')).toHaveText('That is not the PIN.');
	await page.keyboard.press('Escape');
	await page.keyboard.press('Escape');
	await expect(shut).toBeVisible();
	await page.reload();
	await expect(shut).toBeVisible();
	await expect(heading).toBeHidden();
	await shut.getByLabel('PIN').fill('2580');
	await page.keyboard.press('Enter');
	await expect(shut).toHaveCount(0);
	await expect(heading).toBeVisible();

	// Three minutes and nobody there: using it then doesn't open it.
	await page.evaluate(() =>
		localStorage.setItem('preston.lock.used', String(Date.now() - 3 * 60_000))
	);
	await page.mouse.move(40, 40);
	await expect(shut).toBeVisible({ timeout: 10_000 });
	await context.close();
});

routed('a forgotten PIN goes by signing in again, with what was not sent', async ({ browser }) => {
	const { page, context, email } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Finn');
	await setPin(page, '2580');
	await context.route('**/sync/push', (route) => route.abort());
	await page.goto('/');
	await addSubnotebook(page, 'Not sent before the lock');
	await page.evaluate(() => localStorage.setItem('preston.lock.used', '0'));
	await page.reload();
	const shut = page.getByRole('dialog', { name: 'Preston is locked' });
	await shut.getByRole('button', { name: 'Forgot your PIN?' }).click();
	await shut.getByRole('button', { name: 'Sign out' }).click();
	await expect(page).toHaveURL(/login/);
	await context.unroute('**/sync/push');

	const before = await linkFromEmail(email);
	await page.getByLabel(/email/i).fill(email);
	await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
	await expect.poll(() => linkFromEmail(email)).not.toBe(before);
	await page.goto(await linkFromEmail(email));
	// In the notebook it was made in, which need not be the one shown now.
	await expect
		.poll(async () => {
			const said = await context.request.get('/api/v1/notebooks');
			// Not signed in yet.
			if (!said.ok()) return '';
			const list = (await said.json()) as { id: string }[];
			const all = list.map((n) => context.request.get(`/api/v1/notebooks/${n.id}/subnotebooks`));
			return (await Promise.all((await Promise.all(all)).map((r) => r.text()))).join();
		})
		.toContain('Not sent before the lock');
	await expect(shut).toHaveCount(0);
	await page.goto('/settings/security');
	await expect(page.getByRole('button', { name: 'Set a PIN' })).toBeVisible();
	await context.close();
});
