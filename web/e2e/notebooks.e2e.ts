import { expect, test, type Page } from '@playwright/test';
import { apiCall, newPerson, OWNER, SIGNED_OUT } from './helpers';

// Switching notebooks goes somewhere in the new one: the last place there,
// else its Notebook page. A link to another notebook's subnotebook or section
// switches to that notebook.
test.use({ storageState: OWNER });

const switcher = (page: Page) => page.getByRole('button', { name: /^Switch notebook/ });

const title = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });

async function switchTo(page: Page, name: string) {
	await switcher(page).click();
	await page.getByRole('button', { name, exact: true }).click();
	await expect(switcher(page)).toContainText(name);
}

/** Someone in a team's notebook and their own, with subnotebooks made through the API. */
async function twoNotebooks(browser: import('@playwright/test').Browser, name: string) {
	const { page, notebook: team } = await newPerson(() => browser.newContext(SIGNED_OUT), name);
	const all = (await apiCall(page, 'GET', '/notebooks')).body as {
		id: string;
		name: string;
		isPersonal: boolean;
	}[];
	const own = all.find((w) => w.isPersonal)!;
	const make = async (ws: string, entity: string, body: unknown) => {
		const made = await apiCall(page, 'POST', `/notebooks/${ws}/${entity}`, body);
		expect(made.status, JSON.stringify(made.body)).toBe(201);
		return made.body.id as string;
	};
	return { page, team, own, make };
}

test('switching goes to the last place in a notebook, else its Notebook note', async ({
	browser
}) => {
	const { page, team, own, make } = await twoNotebooks(browser, 'Wren');
	await make(team.id, 'subnotebooks', { type: 'novel', name: 'Alpha' });
	const beta = await make(team.id, 'subnotebooks', { type: 'novel', name: 'Beta' });
	const gamma = await make(own.id, 'subnotebooks', { type: 'novel', name: 'Gamma' });
	await make(own.id, 'subnotebooks', { type: 'novel', name: 'Delta' });

	// The team's second subnotebook, then a notebook never visited: its Notebook page.
	await page.goto(`/subnotebooks/${beta}`);
	await expect(title(page, 'Beta')).toBeVisible();
	await switchTo(page, own.name);
	await expect(page).toHaveURL(/\/$/);
	await expect(page.getByRole('link', { name: 'Gamma' }).first()).toBeVisible();
	await expect(page.getByText('Subnotebook not found')).toHaveCount(0);

	// Back and forth, each time to where it was left.
	await page.goto('/archive');
	await switchTo(page, team.name);
	await expect(page).toHaveURL(new RegExp(`/subnotebooks/${beta}`));
	await expect(title(page, 'Beta')).toBeVisible();
	await switchTo(page, own.name);
	await expect(page).toHaveURL(/\/archive$/);

	// A new notebook has nothing in it yet.
	await page.goto(`/subnotebooks/${gamma}`);
	await expect(title(page, 'Gamma')).toBeVisible();
	await switcher(page).click();
	await page.getByRole('button', { name: 'New notebook' }).click();
	await page.getByLabel('New notebook name').fill('Fresh start');
	await page.getByLabel('New notebook name').press('Enter');
	await expect(switcher(page)).toContainText('Fresh start');
	await expect(
		page.getByRole('heading', { level: 1, name: 'Notebook', exact: true })
	).toBeVisible();
	await expect(page).toHaveURL(/\/$/);
});

test("an address of another notebook's subnotebook or section switches to it", async ({
	browser,
	isMobile
}) => {
	const { page, team, own, make } = await twoNotebooks(browser, 'Ivo');
	const alpha = await make(team.id, 'subnotebooks', { type: 'novel', name: 'Orchard' });
	const scene = await make(team.id, 'sections', {
		subnotebook_id: alpha,
		kind: 'scene',
		title: 'Grafting the pears'
	});
	await make(own.id, 'subnotebooks', { type: 'novel', name: 'Garden' });

	await switchTo(page, own.name);
	await page.goto(`/subnotebooks/${alpha}`);
	await expect(switcher(page)).toContainText(team.name);
	await expect(
		page.getByRole('status').filter({ hasText: `Switched to ${team.name}` })
	).toBeVisible();
	await expect(title(page, 'Orchard')).toBeVisible();
	await expect(page.getByText('Subnotebook not found')).toHaveCount(0);

	// A section, the same.
	await switchTo(page, own.name);
	await page.goto(`/subnotebooks/${alpha}?section=${scene}`);
	await expect(switcher(page)).toContainText(team.name);
	if (isMobile) await expect(page.getByRole('textbox', { name: 'Orchard' })).toBeVisible();
	else
		await expect(
			page.getByRole('treeitem', { name: /^Grafting the pears, /, selected: true })
		).toBeVisible();

	// What is in none of them still says so.
	await page.goto(`/subnotebooks/0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b`);
	await expect(page.getByText('Subnotebook not found')).toBeVisible();
	await expect(switcher(page)).toContainText(team.name);
});
