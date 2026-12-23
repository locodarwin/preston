// The app is as tall and as wide as the window and scrolls inside itself, so the page
// itself never overflows: if it did, Windows and other systems with scrollbars that
// take room would draw a second, useless scrollbar at the window's edge.
import { readFileSync } from 'node:fs';
import { expect, request, test, type Page } from '@playwright/test';
import {
	apiCall,
	INVITER,
	makePage,
	makeProject,
	newPerson,
	openPage,
	OWNER,
	SIGNED_OUT,
	sortKey
} from './helpers';

test.use({ storageState: OWNER });

test('no screen makes the page itself scroll', async ({ page, isMobile }) => {
	test.skip(isMobile, 'a phone scrolls the page as it pleases');
	await page.goto('/');
	const ws: string = (await apiCall(page, 'POST', '/libraries', { name: `Edges ${Date.now()}` }))
		.body.id;
	const { id: project } = await makeProject(
		page,
		ws,
		{ name: 'Garden' },
		Array.from({ length: 30 }, (_, i) => ({ title: `Scene ${i}` }))
	);
	const about = await makePage(page, ws, { title: 'The beds', project_id: project });
	for (const [w, h] of [
		[1280, 800],
		[900, 700]
	]) {
		await page.setViewportSize({ width: w, height: h });
		for (const path of [
			`/?ws=${ws}`,
			`/projects/${project}?ws=${ws}`,
			`/projects/${project}?ws=${ws}&tab=bible&page=${about}`,
			`/files?ws=${ws}`,
			'/trash',
			'/settings/preferences'
		]) {
			await page.goto(path);
			await expect(page.locator('main').first()).toBeVisible();
			await expect
				.poll(() =>
					page.evaluate(() => {
						const d = document.documentElement;
						return [d.scrollHeight - d.clientHeight, d.scrollWidth - d.clientWidth];
					})
				)
				.toEqual([0, 0]);
		}
	}
});

// Every frame, not just the last: a page arriving slides in from a little below.
test('moving between pages never makes the page itself scroll', async ({ page, isMobile }) => {
	test.skip(isMobile, 'a phone scrolls the page as it pleases');
	await page.addInitScript(() => {
		const seen: number[] = [];
		(window as unknown as { __overflow: number[] }).__overflow = seen;
		const tick = () => {
			const d = document.documentElement;
			const over = Math.max(d.scrollHeight - d.clientHeight, d.scrollWidth - d.clientWidth);
			if (over > 0) seen.push(over);
			requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
	});
	await page.goto('/');
	const nav = page.getByRole('navigation', { name: 'Main' });
	await expect(nav.getByRole('link', { name: 'Archive', exact: true })).toBeVisible();
	for (const name of ['Archive', 'Trash', 'Library']) {
		await nav.getByRole('link', { name, exact: true }).click();
		await expect(page).toHaveURL(name === 'Library' ? /\/(\?.*)?$/ : /\/(archive|trash)$/);
		// Longer than the page takes to arrive.
		await page.waitForTimeout(600);
	}
	expect(
		await page.evaluate(() => (window as unknown as { __overflow: number[] }).__overflow)
	).toEqual([]);
});

/** Scrolling boxes inside another that scrolls too: two scroll bars side by side. */
function nested(page: Page) {
	return page.evaluate(() => {
		const scrolls = (e: Element) =>
			/(auto|scroll)/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 1;
		const name = (e: Element) => `${e.tagName.toLowerCase()}.${e.classList[0] ?? ''}`;
		const found: string[] = [];
		for (const e of document.querySelectorAll('main *')) {
			if (!scrolls(e)) continue;
			for (let a = e.parentElement; a; a = a.parentElement)
				if (scrolls(a)) {
					found.push(`${name(a)} > ${name(e)}`);
					break;
				}
		}
		return found;
	});
}

// A page one screen tall scrolls inside itself, and the page around it never
// does, whatever sits above it: the phone's bar, a theme the library suggests.
test('a page that scrolls inside itself leaves the rest still', async ({ browser }) => {
	const { page: kim, library } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Kim');
	const ws = library.id;
	const baseURL = test.info().project.use.baseURL!;
	const owner = await request.newContext({
		baseURL,
		storageState: INVITER,
		extraHTTPHeaders: { Origin: baseURL }
	});
	const make = async (entity: string, data: unknown) => {
		const res = await owner.post(`/api/v1/libraries/${ws}/${entity}`, { data });
		expect(res.status(), await res.text()).toBe(201);
		return ((await res.json()) as { id: string }).id;
	};
	const project = await make('projects', { type: 'novel', name: 'Tall' });
	for (let i = 0; i < 40; i++)
		await make('sections', {
			project_id: project,
			kind: 'scene',
			title: `Scene ${i}`,
			sort_key: sortKey(i)
		});
	const theme = JSON.parse(
		readFileSync(new URL('./visual/fixtures/sample.preston-theme.json', import.meta.url), 'utf8')
	);
	const made = await owner.post(`/api/v1/libraries/${ws}/library-themes`, {
		data: { name: 'Suggested', body: theme, suggested_at: new Date().toISOString() }
	});
	expect(made.status(), await made.text()).toBe(201);
	await owner.dispose();

	await kim.goto(`/projects/${project}?ws=${ws}`);
	await expect(kim.getByRole('region', { name: 'Theme suggestion' })).toBeVisible();
	await expect(kim.getByText('Scene 39').first()).toBeAttached();
	await expect.poll(() => nested(kim)).toEqual([]);
	await expect.poll(() => gap(kim)).toBe(0);
	// A page of the bible too reaches the bottom, the tab bar on a phone.
	await openPage(kim, ws, { project_id: project });
	await expect.poll(() => gap(kim), { message: 'the bible' }).toBe(0);
});

/** The room left under a page one screen tall: none, whatever sits above it. */
function gap(page: Page) {
	return page.evaluate(() => {
		const main = document.getElementById('main')!;
		const screen = main.querySelector('[data-screen]')!;
		return Math.round(main.getBoundingClientRect().bottom - screen.getBoundingClientRect().bottom);
	});
}

// The library list grows down to the bottom of the window before it scrolls,
// and never runs past it.
test('the library list takes the room below it', async ({ page }) => {
	await page.goto('/');
	const menu = page.locator('#library-menu');
	for (const height of [1000, 360]) {
		await page.setViewportSize({ width: page.viewportSize()!.width, height });
		await page
			.getByRole('button', { name: /^Switch library/ })
			.first()
			.click();
		await expect(menu).toBeVisible();
		const { max, bottom } = await menu.evaluate((m) => ({
			max: parseFloat(getComputedStyle(m).maxHeight),
			bottom: m.getBoundingClientRect().bottom
		}));
		expect(bottom).toBeLessThanOrEqual(height);
		// More than the 420 pixels every other menu stops at, when there is room.
		if (height === 1000) expect(max).toBeGreaterThan(800);
		await page.keyboard.press('Escape');
		await expect(menu).toBeHidden();
	}
});
