import { expect, test, type Page } from '@playwright/test';
import { axe } from './axe';
import { apiCall, newPerson, OWNER, SIGNED_OUT } from './helpers';

test.use({ storageState: OWNER });

// Settings in three sections, with a notebook picker in the Notebook
// heading that chooses what the notebook pages are about. On a phone
// the rail, and so the picker, is the list's alone.

const rail = (page: Page) => page.getByRole('navigation', { name: 'Settings' });
const switcher = (page: Page) => page.getByRole('button', { name: /^Switch notebook/ });

test('the picker chooses the notebook Settings is about, and leaves the app where it was', async ({
	browser,
	isMobile
}) => {
	const { page, notebook: team } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Pat');
	const all = (await apiCall(page, 'GET', '/notebooks')).body as {
		id: string;
		name: string;
		isPersonal: boolean;
	}[];
	const personal = all.find((w) => w.isPersonal)!;

	// An old address, naming its notebook, goes to that notebook's page.
	await page.goto(`/settings/notebook?ws=${team.id}`);
	await expect(page).toHaveURL(new RegExp(`/settings/w/${team.id}/general$`));
	await expect(page.getByRole('heading', { level: 2, name: team.name })).toBeVisible();
	const picker = page.getByLabel('Notebook', { exact: true });
	if (isMobile) {
		// The page names its notebook under the heading; the list has the picker.
		await expect(page.getByText(`General, ${team.name}`)).toBeVisible();
		await page.getByRole('link', { name: 'Back to Settings' }).click();
	}
	await expect(picker).toHaveValue(team.id);
	await expect(rail(page).getByRole('list', { name: team.name, exact: true })).toBeVisible();
	await expect(rail(page).getByRole('link', { name: 'People' })).toBeVisible();

	// Picking another keeps to the same page, there (on a phone, the list's
	// pages are the new notebook's).
	await picker.selectOption(personal.id);
	if (isMobile) await rail(page).getByRole('link', { name: 'General' }).click();
	await expect(page).toHaveURL(new RegExp(`/settings/w/${personal.id}/general$`));
	await expect(page.getByRole('heading', { level: 2, name: personal.name })).toBeVisible();
	if (!isMobile) {
		// A personal notebook has nobody to list.
		await expect(rail(page).getByRole('link', { name: 'People' })).toHaveCount(0);
		await expect(rail(page).getByRole('link', { name: 'Profile' })).toBeVisible();
	}

	// The app is still in the notebook it was in.
	await page.goto('/');
	if (!isMobile) await expect(switcher(page)).toContainText(team.name);

	// A notebook this person is not in says so.
	await page.goto('/settings/w/00000000-0000-4000-8000-000000000000/general');
	await expect(page.getByRole('heading', { name: 'Not one of your notebooks' })).toBeVisible();
	await page.context().close();
});

test('Settings starts on the notebook open in the app, and says when a page is about another', async ({
	browser,
	isMobile
}) => {
	const { page, notebook: team } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Robin');
	const all = (await apiCall(page, 'GET', '/notebooks')).body as {
		id: string;
		name: string;
		isPersonal: boolean;
	}[];
	const personal = all.find((w) => w.isPersonal)!;
	// Robin works in the team.
	await page.goto(`/?ws=${team.id}`);
	await expect(page).not.toHaveURL(/ws=/);
	const picker = page.getByLabel('Notebook', { exact: true });
	// Settings from the sidebar: the account name, or a phone's gear.
	const enter = async () => {
		if (isMobile) await page.getByRole('link', { name: 'Settings', exact: true }).first().click();
		else await page.getByRole('link', { name: 'Robin', exact: true }).click();
		if (!isMobile) await expect(page).toHaveURL(/\/settings\/profile$/);
	};

	// Robin picks the personal notebook in Settings, then leaves.
	await enter();
	await expect(picker).toHaveValue(team.id);
	await picker.selectOption(personal.id);
	await expect(picker).toHaveValue(personal.id);
	// While in Settings, the pick holds from page to page.
	if (!isMobile) {
		await rail(page).getByRole('link', { name: 'Preferences' }).click();
		await expect(page).toHaveURL(/\/settings\/preferences$/);
		await expect(picker).toHaveValue(personal.id);
	}
	await page.goto('/');
	await expect(page.getByRole('heading', { level: 1, name: 'Notebook' })).toBeVisible();

	// Back again, Settings is about the notebook open in the app.
	await enter();
	await expect(picker).toHaveValue(team.id);
	await expect(rail(page).getByRole('list', { name: team.name, exact: true })).toBeVisible();

	// A notebook page names its notebook, and says nothing more when it is the one open.
	await page.goto(`/settings/w/${team.id}/general`);
	await expect(page.getByText(`General, ${team.name}`)).toBeVisible();
	await expect(page.getByText(/^This is /)).toHaveCount(0);

	// Another notebook's page says so, and its button shows the same page for the one open.
	await page.goto(`/settings/w/${personal.id}/general`);
	await expect(page.getByText(`General, ${personal.name}`)).toBeVisible();
	await expect(
		page.getByText(`This is ${personal.name}. You're working in ${team.name}.`)
	).toBeVisible();
	await axe(page);
	await page.getByRole('button', { name: `Go to ${team.name}` }).click();
	await expect(page).toHaveURL(new RegExp(`/settings/w/${team.id}/general$`));
	await expect(page.getByRole('heading', { level: 2, name: team.name })).toBeVisible();
	await expect(page.getByText(/^This is /)).toHaveCount(0);
	// The app stays where it was all along.
	await page.goto('/');
	if (!isMobile)
		await expect(page.getByRole('button', { name: /^Switch notebook/ })).toContainText(team.name);
	await page.context().close();
});

test('on a phone Settings opens on its list, and each page goes back to it', async ({
	page,
	isMobile
}) => {
	test.skip(!isMobile, 'a phone layout');
	await page.goto('/settings');
	const list = rail(page);
	await expect(list.getByRole('link', { name: 'Profile' })).toBeVisible();
	await expect(page.getByLabel('Name', { exact: true })).toHaveCount(0);
	await list.getByRole('link', { name: 'Profile' }).click();
	await expect(page).toHaveURL(/\/settings\/profile$/);
	await expect(page.getByLabel('Name', { exact: true })).toBeVisible();
	await expect(rail(page)).toHaveCount(0);
	await page.getByRole('link', { name: 'Back to Settings' }).click();
	await expect(page).toHaveURL(/\/settings$/);
	await expect(rail(page).getByRole('link', { name: 'Notifications' })).toBeVisible();
});

test('on a wide screen Settings opens on Profile', async ({ page, isMobile }) => {
	test.skip(isMobile, 'a wide layout');
	await page.goto('/settings');
	await expect(page).toHaveURL(/\/settings\/profile$/);
	await expect(rail(page).getByRole('link', { name: 'Profile' })).toHaveAttribute(
		'aria-current',
		'note'
	);
});

test('on a big screen there is more room beside the list', async ({ page, isMobile }) => {
	test.skip(isMobile, 'a phone shows the list and a page apart');
	const heading = page.getByRole('heading', { name: 'Dates and times', exact: true });
	const gap = async () => {
		const list = (await rail(page).boundingBox())!;
		return (await heading.boundingBox())!.x - (list.x + list.width);
	};
	await page.setViewportSize({ width: 1920, height: 1080 });
	await page.goto('/settings/preferences');
	await expect(heading).toBeVisible();
	const wide = await gap();
	await page.setViewportSize({ width: 1280, height: 800 });
	await expect.poll(gap).toBeLessThan(wide);
	expect(await gap()).toBeGreaterThanOrEqual(40);
});
