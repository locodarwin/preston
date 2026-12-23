import { expect, test, type Page } from '@playwright/test';
import { apiCall, newPerson, OWNER, SIGNED_OUT } from './helpers';

// Switching libraries goes somewhere in the new one: the last place there,
// else its Library page. A link to another library's project or section
// switches to that library.
test.use({ storageState: OWNER });

const switcher = (page: Page) => page.getByRole('button', { name: /^Switch library/ });

const title = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });

async function switchTo(page: Page, name: string) {
	await switcher(page).click();
	await page.getByRole('button', { name, exact: true }).click();
	await expect(switcher(page)).toContainText(name);
}

/** Someone in a team's library and their own, with projects made through the API. */
async function twoLibraries(browser: import('@playwright/test').Browser, name: string) {
	const { page, library: team } = await newPerson(() => browser.newContext(SIGNED_OUT), name);
	const all = (await apiCall(page, 'GET', '/libraries')).body as {
		id: string;
		name: string;
		isPersonal: boolean;
	}[];
	const own = all.find((w) => w.isPersonal)!;
	const make = async (ws: string, entity: string, body: unknown) => {
		const made = await apiCall(page, 'POST', `/libraries/${ws}/${entity}`, body);
		expect(made.status, JSON.stringify(made.body)).toBe(201);
		return made.body.id as string;
	};
	return { page, team, own, make };
}

test('switching goes to the last place in a library, else its Library page', async ({
	browser
}) => {
	const { page, team, own, make } = await twoLibraries(browser, 'Wren');
	await make(team.id, 'projects', { type: 'novel', name: 'Alpha' });
	const beta = await make(team.id, 'projects', { type: 'novel', name: 'Beta' });
	const gamma = await make(own.id, 'projects', { type: 'novel', name: 'Gamma' });
	await make(own.id, 'projects', { type: 'novel', name: 'Delta' });

	// The team's second project, then a library never visited: its Library page.
	await page.goto(`/projects/${beta}`);
	await expect(title(page, 'Beta')).toBeVisible();
	await switchTo(page, own.name);
	await expect(page).toHaveURL(/\/$/);
	await expect(page.getByRole('link', { name: 'Gamma' }).first()).toBeVisible();
	await expect(page.getByText('Project not found')).toHaveCount(0);

	// Back and forth, each time to where it was left.
	await page.goto('/archive');
	await switchTo(page, team.name);
	await expect(page).toHaveURL(new RegExp(`/projects/${beta}`));
	await expect(title(page, 'Beta')).toBeVisible();
	await switchTo(page, own.name);
	await expect(page).toHaveURL(/\/archive$/);

	// A new library has nothing in it yet.
	await page.goto(`/projects/${gamma}`);
	await expect(title(page, 'Gamma')).toBeVisible();
	await switcher(page).click();
	await page.getByRole('button', { name: 'New library' }).click();
	await page.getByLabel('New library name').fill('Fresh start');
	await page.getByLabel('New library name').press('Enter');
	await expect(switcher(page)).toContainText('Fresh start');
	await expect(page.getByRole('heading', { level: 1, name: 'Library', exact: true })).toBeVisible();
	await expect(page).toHaveURL(/\/$/);
});

test("an address of another library's project or section switches to it", async ({
	browser,
	isMobile
}) => {
	const { page, team, own, make } = await twoLibraries(browser, 'Ivo');
	const alpha = await make(team.id, 'projects', { type: 'novel', name: 'Orchard' });
	const scene = await make(team.id, 'sections', {
		project_id: alpha,
		kind: 'scene',
		title: 'Grafting the pears'
	});
	await make(own.id, 'projects', { type: 'novel', name: 'Garden' });

	await switchTo(page, own.name);
	await page.goto(`/projects/${alpha}`);
	await expect(switcher(page)).toContainText(team.name);
	await expect(
		page.getByRole('status').filter({ hasText: `Switched to ${team.name}` })
	).toBeVisible();
	await expect(title(page, 'Orchard')).toBeVisible();
	await expect(page.getByText('Project not found')).toHaveCount(0);

	// A section, the same.
	await switchTo(page, own.name);
	await page.goto(`/projects/${alpha}?section=${scene}`);
	await expect(switcher(page)).toContainText(team.name);
	if (isMobile) await expect(page.getByRole('textbox', { name: 'Orchard' })).toBeVisible();
	else
		await expect(
			page.getByRole('treeitem', { name: /^Grafting the pears, /, selected: true })
		).toBeVisible();

	// What is in none of them still says so.
	await page.goto(`/projects/0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b`);
	await expect(page.getByText('Project not found')).toBeVisible();
	await expect(switcher(page)).toContainText(team.name);
});
