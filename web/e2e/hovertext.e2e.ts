import { expect, test, type Page } from '@playwright/test';
import {
	apiCall,
	newPerson,
	OWNER,
	pngBuffer,
	SIGNED_OUT,
	LIBRARY_SETTINGS,
	makePage,
	makeProject
} from './helpers';

test.use({ storageState: OWNER });
test.skip(({ isMobile }) => isMobile, 'a phone has nothing to hover with');

/** What on the page can be clicked and says nothing when the pointer reaches it. */
function silent(page: Page) {
	return page.evaluate(() => {
		const clickable =
			'a[href], button, summary, select, [role="button"], [role="tab"], [role="menuitem"], ' +
			'[role="menuitemradio"], [role="option"], [role="treeitem"], ' +
			'input[type="checkbox"], input[type="radio"], input[type="file"], input[type="date"], ' +
			'input[type="time"], input[type="range"], input[type="color"]';
		return [...document.querySelectorAll<HTMLElement>(clickable)]
			.filter((el) => el.checkVisibility() && !el.closest('[inert]'))
			.filter((el) => {
				// A box drawn over its input is hovered at the label that holds it.
				const at = (el.closest('label') as HTMLElement | null) ?? el;
				at.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
				return !el.title && !at.title;
			})
			.map((el) => el.outerHTML.slice(0, 160));
	});
}

test('everything that can be clicked says what it is', async ({ page }) => {
	test.slow();
	await page.goto('/');
	const name = `Hover ${Date.now()}`;
	const ws: string = (await apiCall(page, 'POST', '/libraries', { name })).body.id;
	const series = (await apiCall(page, 'POST', `/libraries/${ws}/series`, { name: 'Tides' })).body
		.id as string;
	const { id: project, sections } = await makeProject(
		page,
		ws,
		{ name: 'Porch', series_id: series },
		[{ title: 'Repaint', kind: 'chapter' }, { title: 'The door' }]
	);
	const colors = await makePage(page, ws, { title: 'Paint colors', project_id: project });
	const bible = `/projects/${project}?tab=bible&page=${colors}`;
	await page.goto(`/?ws=${ws}`);
	await expect(page.locator('#main').getByRole('link', { name: /Porch/ }).first()).toBeVisible();

	const screens = [
		'/',
		`/projects/${project}?section=${sections[0]}`,
		// The project's pages and files are reached by links to them.
		bible,
		`/projects/${project}?tab=notes`,
		`/projects/${project}?tab=files`,
		`/series/${series}`,
		'/files',
		'/archive',
		'/trash',
		'/recovered',
		'/help',
		'/help/contents',
		'/help/shortcuts',
		'/settings',
		'/settings/profile',
		'/settings/appearance',
		'/settings/themes',
		'/settings/preferences',
		'/settings/keyboard',
		'/settings/notifications',
		'/settings/security',
		'/settings/tokens',
		'/settings/admin',
		'/settings/admin/sign-in',
		...LIBRARY_SETTINGS.map((p) => `/settings/w/${ws}/${p}`)
	];
	const found: Record<string, string[]> = {};
	for (const screen of screens) {
		await page.goto(screen);
		await expect(page.getByRole('heading', { level: 1 }).first()).toBeAttached();
		await page.waitForLoadState('networkidle').catch(() => {});
		const quiet = await silent(page);
		if (quiet.length) found[screen] = quiet;
	}

	// The library as a list, then with its New writing project dialog open.
	await page.goto('/');
	await page.getByRole('button', { name: 'List', exact: true }).click();
	await expect(page.getByRole('table').first()).toBeVisible();
	let quiet = await silent(page);
	if (quiet.length) found['the library as a list'] = quiet;
	await page
		.locator('#main')
		.getByRole('button', { name: 'New writing project', exact: true })
		.click();
	await expect(
		page.getByRole('dialog', { name: 'New writing project', exact: true })
	).toBeVisible();
	quiet = await silent(page);
	if (quiet.length) found['a new project'] = quiet;

	// A page's comments, with a thread on the whole page begun, and Insert
	// an image with its Files.
	await page.goto(bible);
	await page.getByRole('button', { name: /^Comments on this page/ }).click();
	await page.getByRole('button', { name: 'Comment on the page' }).first().click();
	await expect(page.getByLabel('Your comment on the page')).toBeVisible();
	quiet = await silent(page);
	if (quiet.length) found['page comments'] = quiet;
	await page.getByLabel('Page', { exact: true }).click();
	await page.keyboard.type('/ima');
	await page.keyboard.press('Enter');
	const picker = page.getByRole('dialog', { name: 'Insert an image' });
	await picker.getByRole('button', { name: 'Files', exact: true }).click();
	await expect(picker.getByLabel('Find an image in Files')).toBeVisible();
	quiet = await silent(page);
	if (quiet.length) found['insert an image'] = quiet;
	await page.keyboard.press('Escape');
	// An image put in and selected, with its handles, and its sizes with the Size field.
	await page.getByLabel('Page', { exact: true }).click();
	await page.keyboard.type('/ima');
	await page.keyboard.press('Enter');
	await picker
		.getByLabel('Upload an image')
		.setInputFiles({ name: 'porch.png', mimeType: 'image/png', buffer: pngBuffer(60, 40) });
	const image = page.getByLabel('Page', { exact: true }).getByRole('img', { name: 'porch' });
	await image.click();
	const formatting = page.getByRole('toolbar', { name: 'Formatting' });
	await formatting.getByRole('button', { name: 'Image size' }).click();
	await expect(formatting.getByLabel('Size in percent')).toBeVisible();
	quiet = await silent(page);
	if (quiet.length) found['image sizes'] = quiet;
	const handles = await page
		.locator('.doc-image-handle')
		.evaluateAll((all) => all.filter((h) => !(h as HTMLElement).title).length);
	if (handles) found['image handles'] = [`${handles} without a title`];
	await page.keyboard.press('Escape');

	// A locked page, with its comments and its tree's lock.
	await page.goto(bible);
	await page.getByRole('button', { name: 'Lock this page' }).click();
	await expect(page.getByText(/^Locked by /)).toBeVisible();
	quiet = await silent(page);
	if (quiet.length) found['a locked page'] = quiet;
	await page.getByRole('button', { name: 'Lock this page' }).click();
	await expect(page.getByText(/^Locked by /)).toHaveCount(0);

	// A file checked out, open, then its Check in dialog.
	const file = await page.evaluate(
		async ({ ws, project }) => {
			const form = new FormData();
			form.append('project_id', project);
			form.append('file', new Blob(['PK']), 'Porch plan.docx');
			const res = await fetch(`/api/v1/libraries/${ws}/file-uploads`, {
				method: 'POST',
				body: form
			});
			return (await res.json()).file.id as string;
		},
		{ ws, project }
	);
	expect((await apiCall(page, 'POST', `/libraries/${ws}/files/${file}/check-out`)).status).toBe(
		200
	);
	await page.goto(`/projects/${project}?tab=files`);
	await expect(page.getByTitle(/^You have this checked out since /)).toBeVisible();
	await page.goto(`/projects/${project}?tab=files&file=${file}`);
	await expect(page.getByText('You have this checked out')).toBeVisible();
	quiet = await silent(page);
	if (quiet.length) found['a file checked out'] = quiet;
	await page.getByRole('button', { name: 'Check in' }).first().click();
	await expect(page.getByRole('dialog', { name: 'Check in Porch plan.docx' })).toBeVisible();
	quiet = await silent(page);
	if (quiet.length) found['check in'] = quiet;
	await page.keyboard.press('Escape');
	expect(found).toEqual({});
});

test('everything in the theme editor says what it is', async ({ browser }) => {
	// A theme is a person's own: someone new, so the owner keeps none of it.
	const { page: own, context } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Hova');
	const found: Record<string, string[]> = {};
	const look = async (name: string) => {
		await own.waitForLoadState('networkidle').catch(() => {});
		const quiet = await silent(own);
		if (quiet.length) found[name] = quiet;
	};
	await own.goto('/settings/themes');
	await expect(own.getByRole('heading', { name: 'Your themes' })).toBeVisible();
	await look('manager');
	await own.getByRole('button', { name: 'New theme', exact: true }).click();
	await expect(own.getByLabel('Theme name')).toBeVisible();
	await look('editor');
	// A row open in place, with its color's controls.
	await own.getByRole('button', { name: /^Page:/ }).click();
	await expect(own.getByLabel('Hex', { exact: true })).toBeVisible();
	await look('a color open');
	await own.keyboard.press('Escape');
	// A search across the parts, and the whole app in the preview.
	await own.getByLabel('Find a setting').fill('heading');
	await expect(own.getByRole('button', { name: /^Heading 1:/ })).toBeVisible();
	await look('search');
	await own.getByLabel('Find a setting').fill('');
	await own.getByText('Whole app', { exact: true }).click();
	await look('whole app');
	// The contrast button's problems and goal.
	await own.getByRole('button', { name: /at AA/ }).click();
	await expect(own.getByRole('heading', { name: 'Contrast', exact: true })).toBeVisible();
	await look('contrast');
	expect(found).toEqual({});
	await context.close();
});

test('a name shows on hover, and a title of its own stays', async ({ page }) => {
	await page.goto('/');
	const palette = page.getByRole('button', { name: 'Collapse sidebar' });
	// Nothing until hovered, so a screen reader does not hear it twice.
	await expect(palette).not.toHaveAttribute('title');
	await palette.hover();
	await expect(palette).toHaveAttribute('title', /^Collapse sidebar/);

	await page.goto('/settings');
	const picker = page.getByLabel('Library', { exact: true });
	await picker.hover();
	await expect(picker).toHaveAttribute('title', 'The library whose settings show under it');
});
