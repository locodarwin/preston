import { expect, test, type Page } from '@playwright/test';
import { axe } from './axe';
import { apiCall, makeSubnotebook, OWNER, SIGNED_OUT } from './helpers';

const op = (page: Page, id: string) => page.locator(`#op-${id}`);
const answer = (page: Page, id: string) =>
	op(page, id).getByRole('region', { name: /^Response to / });

/** Opens an operation from the list of endpoints, as a reader would. */
async function openOperation(page: Page, id: string, label: RegExp) {
	const nav = page.getByRole('navigation', { name: 'Endpoints' });
	const fold = nav.locator('summary');
	if (await fold.isVisible()) await fold.click();
	await nav.getByRole('link', { name: label }).click();
	await expect(op(page, id).getByRole('heading', { name: 'Try it' })).toBeVisible();
}

/** The notebook the app has open. */
async function openNotebook(page: Page): Promise<string> {
	await page.goto('/');
	const stored = await page.evaluate(() => localStorage.getItem('preston.notebook'));
	return stored ?? (await apiCall(page, 'GET', '/notebooks')).body[0].id;
}

test.describe('signed in', () => {
	test.use({ storageState: OWNER });

	test('lists every tag, tries requests and passes axe', async ({ page }) => {
		const ws = await openNotebook(page);
		const name = `Reference ${Date.now()}`;
		await page.goto('/api/docs');
		await expect(page.getByRole('heading', { level: 1, name: 'Preston API' })).toBeVisible();
		for (const tag of ['subnotebooks', 'sections', 'notes', 'sync'])
			await expect(page.getByRole('heading', { level: 2, name: tag, exact: true })).toBeVisible();

		await openOperation(page, 'getMe', /^GET\s+\/me$/);
		await op(page, 'getMe').getByRole('button', { name: 'Send GET' }).click();
		await expect(answer(page, 'getMe')).toContainText('200');

		await openOperation(page, 'createSubnotebook', /Make a subnotebook$/);
		const form = op(page, 'createSubnotebook');
		await form.getByLabel('notebookId path').selectOption(ws);
		await form.getByLabel('Body', { exact: true }).fill(JSON.stringify({ name, type: 'novel' }));
		await form.getByRole('button', { name: 'Send POST' }).click();
		await expect(answer(page, 'createSubnotebook')).toContainText('201');
		await expect(form.getByLabel('Response body')).toContainText(`"name": "${name}"`);
		await axe(page);
	});

	test('a REST write shows in an open subnotebook at once', async ({ page, baseURL }) => {
		const ws = await openNotebook(page);
		const { id } = await makeSubnotebook(page, ws, { name: `Scripted ${Date.now()}` }, [
			{ title: 'The harbor' }
		]);
		await page.goto(`/subnotebooks/${id}?ws=${ws}`);
		await expect(page.getByRole('treeitem', { name: /^The harbor/ })).toBeVisible();
		const res = await page.request.post(`/api/v1/notebooks/${ws}/sections`, {
			data: { title: 'Written by a script', kind: 'scene', subnotebook_id: id },
			headers: { Origin: baseURL! }
		});
		expect(res.status()).toBe(201);
		await expect(page.getByRole('treeitem', { name: /^Written by a script/ })).toBeVisible();
	});
});

test.describe('signed out', () => {
	test.use(SIGNED_OUT);

	test('the reference can be read, and trying asks to sign in', async ({ page }) => {
		await page.goto('/api/docs');
		await expect(page.getByRole('heading', { level: 1, name: 'Preston API' })).toBeVisible();
		await openOperation(page, 'listSubnotebooks', /List subnotebooks$/);
		await expect(
			op(page, 'listSubnotebooks').getByRole('link', { name: 'Sign in', exact: true })
		).toBeVisible();
		// What needs no session can still be tried.
		await openOperation(page, 'getInstance', /^GET\s+\/instance$/);
		await op(page, 'getInstance').getByRole('button', { name: 'Send GET' }).click();
		await expect(answer(page, 'getInstance')).toContainText('200');
		await axe(page);
	});

	test('offline, the reference says it needs a connection', async ({ page, context }) => {
		await page.goto('/api/docs');
		await expect(page.getByRole('heading', { level: 1, name: 'Preston API' })).toBeVisible();
		await page.evaluate(() => navigator.serviceWorker.ready);
		await page.reload(); // let the service worker take control
		await context.setOffline(true);
		await page.goto('/api/docs');
		await expect(page.getByText(/needs a connection/)).toBeVisible();
		await context.setOffline(false);
	});
});
