// What comes from elsewhere: a link pasted on its own, which gets the title of its page,
// and what a phone shares to Preston.
import { expect, routed, test, type Page } from './test';
import { controlled, newPerson, SIGNED_OUT } from './helpers';

const PAGE = 'https://example.org/bread';
const quick = (page: Page) => page.getByRole('dialog', { name: 'Quick note' });
const editor = (page: Page) => quick(page).locator('.doc-body[contenteditable="true"]:visible');

async function paste(page: Page, words: string) {
	await editor(page).evaluate((el, words) => {
		const clipboardData = new DataTransfer();
		clipboardData.setData('text/plain', words);
		el.dispatchEvent(
			new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })
		);
	}, words);
}

routed('a link pasted on its own gets its title, once that is on', async ({ browser }) => {
	const { page, context } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ida');
	const asked: unknown[] = [];
	await page.route('**/api/v1/link-titles', (route) => {
		asked.push(route.request().postDataJSON());
		return route.fulfill({ json: { title: 'Bread for beginners' } });
	});
	await page.goto('/share?text=One');
	await editor(page).click();
	await page.keyboard.press('End');
	await page.keyboard.type(' ');
	await paste(page, PAGE);
	const link = editor(page).locator(`a[href="${PAGE}"]`);
	await expect(link).toHaveText(PAGE);
	expect(asked).toEqual([]);

	await page.goto('/settings/preferences');
	await page.getByText('Give a pasted link the title of its page').click();
	await page.goto('/share?text=Two');
	await editor(page).click();
	await page.keyboard.press('End');
	await page.keyboard.type(' ');
	await paste(page, PAGE);
	await expect(link).toHaveText('Bread for beginners');
	expect(asked).toEqual([{ url: PAGE }]);
	await page.keyboard.press('ControlOrMeta+z');
	await expect(link).toHaveText(PAGE);
	await context.close();
});

test('what a phone shares opens as a quick note in Unfiled, and is sent nowhere else', async ({
	browser
}) => {
	const { page, context } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Jan');
	const sent: string[] = [];
	await controlled(page);
	context.on('request', (r) => {
		if (r.serviceWorker() && r.url().includes('/share')) sent.push(r.url());
	});
	await page.goto(`/share?title=Bread&text=A+good+one&url=${encodeURIComponent(PAGE)}`);
	await expect(quick(page).getByLabel('Title')).toHaveValue('Bread');
	await expect(editor(page)).toContainText('A good one');
	await expect(editor(page)).toContainText(PAGE);
	await expect(page).toHaveURL(/\/unfiled$/);
	await quick(page).getByRole('button', { name: 'Done' }).click();
	await page.reload();
	await expect(page.locator('#main').getByText('Bread', { exact: true }).first()).toBeVisible();
	await expect(quick(page)).toHaveCount(0);
	// Loading again has not made it twice.
	const list = await (await context.request.get('/api/v1/notebooks')).json();
	const made = async () => {
		const all = list.map(async ({ id }: { id: string }) => {
			const { items } = await (await context.request.get(`/api/v1/notebooks/${id}/notes`)).json();
			return items.map((n: { title: string; subnotebook_id: string | null }) => [
				n.title,
				n.subnotebook_id
			]);
		});
		return (await Promise.all(all)).flat();
	};
	await expect.poll(made).toEqual([['Bread', null]]);
	expect(sent).toEqual([]);
	await context.close();
});
