import { SIGNED_OUT } from './helpers';
import { expect, routed, test } from './test';

test.skip(({ isMobile }) => isMobile, 'nothing here is shown');
// One after the other, in one browser.
test.describe.configure({ mode: 'serial' });

test('a test that leaves windows open', async ({ browser, page }) => {
	await page.goto('/login');
	for (let i = 0; i < 2; i++) await (await browser.newContext(SIGNED_OUT)).newPage();
	expect(browser.contexts()).toHaveLength(3);
});

test('leaves none to the next', ({ browser }) => {
	expect(browser.contexts()).toHaveLength(0);
});

routed('one that answers requests itself has no service worker', async ({ browser }) => {
	const page = await (await browser.newContext(SIGNED_OUT)).newPage();
	await page.goto('/login', { waitUntil: 'networkidle' });
	const workers = () =>
		page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length);
	expect(await workers()).toBe(0);
	// And there would be one.
	const other = await browser.newContext({ ...SIGNED_OUT, serviceWorkers: 'allow' });
	const there = await other.newPage();
	await there.goto('/login');
	await there.evaluate(() => navigator.serviceWorker.ready);
});
