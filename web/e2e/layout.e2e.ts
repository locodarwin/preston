// The layout: the resizable sidebar, menus on the screen, names at their
// longest, moving between pages, reduced motion, the installable app, and
// what signing out leaves behind.
import { expect, test, type Page } from '@playwright/test';
import { settle } from './axe';
import {
	addSubnotebook,
	apiCall,
	make,
	makeSubnotebook,
	newPerson,
	OWNER,
	showDetails,
	SIGNED_OUT
} from './helpers';

test.use({ storageState: OWNER });
test.beforeEach(({ context }) => showDetails(context));

const width = (page: Page, selector: string) =>
	page.locator(selector).evaluate((el) => Math.round(el.getBoundingClientRect().width));

/** A notebook of the test's own. */
async function ownNotebook(page: Page, name: string): Promise<string> {
	await page.goto('/');
	return (await apiCall(page, 'POST', '/notebooks', { name: `${name} ${Date.now()}` })).body.id;
}

test.describe('on a wide screen', () => {
	test.skip(({ isMobile }) => isMobile, 'a desktop layout');

	test('the sidebar resizes from the keyboard and pointer, and stays so', async ({ page }) => {
		await page.goto('/');
		const sidebar = page.getByRole('separator', { name: 'Resize sidebar' });
		const start = await width(page, 'nav.sidebar');
		await sidebar.focus();
		await sidebar.press('ArrowRight');
		await sidebar.press('Shift+ArrowRight');
		await expect(sidebar).toHaveAttribute('aria-valuenow', String(start + 80));
		await expect.poll(() => width(page, 'nav.sidebar')).toBe(start + 80);
		await sidebar.press('Home');
		await expect(sidebar).toHaveAttribute('aria-valuenow', '180');
		await expect.poll(() => width(page, 'nav.sidebar')).toBe(180);
		const box = (await sidebar.boundingBox())!;
		await page.mouse.move(box.x + box.width / 2, 200);
		await page.mouse.down();
		await page.mouse.move(box.x + box.width / 2 + 60, 200, { steps: 4 });
		await page.mouse.up();
		await expect.poll(() => width(page, 'nav.sidebar')).toBe(240);
		// Remembered on this device.
		await page.reload();
		await settle(page);
		expect(await width(page, 'nav.sidebar')).toBe(240);
	});

	test('in a narrow window every settings page has its link in view', async ({ page }) => {
		await page.setViewportSize({ width: 880, height: 800 });
		await page.goto('/settings');
		const tabs = page.getByRole('navigation', { name: 'Settings' });
		for (const name of ['Profile', 'Admin'])
			await expect(tabs.getByRole('link', { name, exact: true })).toBeInViewport();
	});

	test('moving between pages animates the page in; opening a section does not', async ({
		page
	}) => {
		await page.addInitScript(() => {
			const w = window as unknown as { arrivals: number };
			w.arrivals = 0;
			const animate = Element.prototype.animate;
			Element.prototype.animate = function (
				this: Element,
				...args: Parameters<Element['animate']>
			) {
				if (this.id === 'main') w.arrivals++;
				return animate.apply(this, args);
			};
		});
		const ws = await ownNotebook(page, 'Arrive');
		const { id } = await makeSubnotebook(page, ws, { name: 'P' }, [
			{ title: 'One' },
			{ title: 'Two' }
		]);
		await page.goto(`/subnotebooks/${id}?ws=${ws}`);
		await expect(page.getByLabel('Title', { exact: true })).toHaveValue('One');
		const count = () => page.evaluate(() => (window as unknown as { arrivals: number }).arrivals);
		const before = await count();
		await page.getByRole('treeitem', { name: /^Two, / }).click();
		await expect(page.getByLabel('Title', { exact: true })).toHaveValue('Two');
		expect(await count()).toBe(before);
		await page
			.getByRole('navigation', { name: 'Main' })
			.getByRole('link', { name: 'Archive' })
			.click();
		await expect(page.getByRole('heading', { name: 'Archive', exact: true })).toBeVisible();
		await expect.poll(count).toBe(before + 1);
	});

	test('a header menu opens under its button and stays on the screen', async ({ page }) => {
		const ws = await ownNotebook(page, 'Menus');
		const { id } = await makeSubnotebook(page, ws, { name: 'P' }, [{ title: 'One' }]);
		await page.goto(`/subnotebooks/${id}?ws=${ws}`);
		const view = page.viewportSize()!;
		for (const name of ['More for this subnotebook', 'Add to the contents']) {
			const trigger = page.getByRole('button', { name });
			await trigger.click();
			const open = page.getByRole('menu');
			await expect(open).toBeVisible();
			await settle(page);
			const t = (await trigger.boundingBox())!;
			const m = (await open.boundingBox())!;
			expect(Math.abs(m.y - (t.y + t.height)), name).toBeLessThanOrEqual(8);
			expect(m.x).toBeGreaterThanOrEqual(0);
			expect(m.x + m.width).toBeLessThanOrEqual(view.width);
			expect(m.y + m.height).toBeLessThanOrEqual(view.height);
			await page.keyboard.press('Escape');
			await expect(open).toHaveCount(0);
		}
	});
});

test.describe('with reduced motion', () => {
	test.use({ reducedMotion: 'reduce' });

	test('dialogs and rows fade in rather than moving', async ({ page }) => {
		// Every animation the page starts, as it starts it: the ones that
		// move something.
		await page.addInitScript(() => {
			const w = window as unknown as { moves: string[] };
			w.moves = [];
			const animate = Element.prototype.animate;
			Element.prototype.animate = function (keyframes, options) {
				const frames = Array.isArray(keyframes) ? keyframes : [];
				for (const k of frames) {
					const t = String((k as Keyframe).transform ?? 'none');
					if (!/^(none|translate\(0(px)?(, ?0(px)?)?\)|)$/.test(t))
						w.moves.push(`${(this as Element).className}: ${t}`);
				}
				return animate.call(this, keyframes, options);
			};
		});
		const ws = await ownNotebook(page, 'Calm');
		await page.goto(`/?ws=${ws}`);
		await addSubnotebook(page, 'Hold still');
		await page.getByRole('button', { name: 'Add to the contents' }).click();
		await page.getByRole('menuitem', { name: 'Scene', exact: true }).click();
		await expect(page.getByLabel('Title of the scene')).toBeFocused();
		await settle(page);
		expect(await page.evaluate(() => (window as unknown as { moves: string[] }).moves)).toEqual([]);
		expect(
			await page.evaluate(() =>
				getComputedStyle(document.documentElement).getPropertyValue('--motion').trim()
			)
		).toBe('0');
		// The columns jump to a new width rather than sliding there.
		expect(
			await page.locator('.shell').evaluate((el) => getComputedStyle(el).transitionProperty)
		).toBe('none');
	});
});

test('Preston can be installed: a manifest with icons, and the page color for the bars', async ({
	page,
	request
}) => {
	await page.goto('/');
	const href = await page.locator('link[rel=manifest]').getAttribute('href');
	const manifest = await (await request.get(href!)).json();
	expect(manifest).toMatchObject({ name: 'Preston', display: 'standalone', start_url: '/' });
	const purposes = manifest.icons.map((i: { purpose: string }) => i.purpose);
	expect(purposes).toContain('maskable');
	expect(purposes).toContain('any');
	for (const icon of manifest.icons) {
		const res = await request.get(icon.src);
		expect(res.status(), icon.src).toBe(200);
		expect(res.headers()['content-type']).toBe('image/png');
	}
	const apple = await page.locator('link[rel=apple-touch-icon]').getAttribute('href');
	expect((await request.get(apple!)).status()).toBe(200);
	// The browser's bars take the note's color, whichever theme is shown.
	const colors = () =>
		page
			.locator('meta[name=theme-color]')
			.evaluateAll((metas) => metas.map((m) => (m as HTMLMetaElement).content));
	await expect.poll(colors).toEqual(['#ffffff', '#ffffff']);
	await page.emulateMedia({ colorScheme: 'dark' });
	await expect.poll(colors).toEqual(['#141917', '#141917']);
});

test('signing out empties Cache Storage but for the app, and an empty panel offers nothing to mark', async ({
	browser
}) => {
	const { context, page: kim } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Kim');
	await kim.getByRole('button', { name: 'Notifications', exact: true }).click();
	await expect(kim.getByRole('dialog', { name: 'Notifications' })).toContainText('Nothing yet');
	await expect(kim.getByRole('button', { name: 'Mark all read' })).toHaveCount(0);
	await kim.keyboard.press('Escape');

	// The service worker's copy of the app, which holds nobody's data.
	const app = await kim.evaluate(async () => {
		await navigator.serviceWorker.ready;
		return (await caches.keys()).filter((k) => k.startsWith('preston-'));
	});
	expect(app).toHaveLength(1);
	await kim.evaluate(async () => {
		const cache = await caches.open('preston-files');
		await cache.put('/private-file', new Response('a file of Kim’s'));
	});
	await kim.goto('/settings/security');
	await kim
		.getByRole('list', { name: 'Signed-in devices' })
		.getByRole('listitem')
		.filter({ hasText: 'This device' })
		.getByRole('button', { name: 'Sign out' })
		.click();
	await expect(kim).toHaveURL(/\/login/);
	// Everything else goes; the app stays, so the sign-in page opens offline
	// even where no service worker controls the page to fetch it again.
	expect(await kim.evaluate(() => caches.keys())).toEqual(app);
	await context.close();
});

test('finishing a subnotebook in Playful throws confetti, unless motion is reduced', async ({
	browser
}) => {
	const { context, page: pat } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Pat');
	const saved = await apiCall(pat, 'PATCH', '/me/settings/preferences', { theme: 'playful' });
	expect(saved.status).toBe(200);
	await pat.reload();
	await expect(pat.locator('html')).toHaveAttribute('data-theme', 'playful');
	await addSubnotebook(pat, 'Party');
	const status = async (name: string) => {
		await pat.getByRole('button', { name: 'More for this subnotebook' }).click();
		await pat.getByRole('menuitem', { name: 'Status', exact: true }).click();
		await pat.getByRole('menuitemcheckbox', { name, exact: true }).click();
		await expect(pat.locator('#main header.note')).toContainText(name);
	};
	await status('Revising');
	await expect(pat.locator('.confetti')).toHaveCount(0);
	await status('Finished');
	await expect(pat.locator('.confetti')).toHaveCount(1);
	await expect(pat.locator('.confetti')).toHaveAttribute('aria-hidden', 'true');
	// It cleans up after itself.
	await expect(pat.locator('.confetti')).toHaveCount(0, { timeout: 4000 });

	await pat.emulateMedia({ reducedMotion: 'reduce' });
	await status('Revising');
	await status('Finished');
	await expect(pat.locator('.confetti')).toHaveCount(0);
	await context.close();
});

test('names at their longest shorten in place and leave the controls beside them alone', async ({
	page,
	isMobile
}) => {
	const ws = await ownNotebook(page, 'Long names');
	const series = await make(page, ws, 'series', { name: 'S'.repeat(200) });
	const { id } = await makeSubnotebook(
		page,
		ws,
		{ name: 'P'.repeat(200), series_id: series, author_name: 'A'.repeat(200) },
		[{ title: 'T'.repeat(300) }]
	);
	const box = async (locator: ReturnType<Page['locator']>) => (await locator.boundingBox())!;
	const sideways = () =>
		page.evaluate(() => {
			const main = document.getElementById('main')!;
			const root = document.documentElement;
			return Math.max(main.scrollWidth - main.clientWidth, root.scrollWidth - root.clientWidth);
		});
	for (const path of [`/?ws=${ws}`, `/series/${series}`, `/subnotebooks/${id}`]) {
		await page.goto(path);
		await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
		await settle(page);
		expect(await sideways(), path).toBeLessThanOrEqual(0);
	}
	// The subnotebook's name stops short of the header's menu.
	const name = await box(page.getByRole('heading', { level: 1 }));
	const more = await box(page.getByRole('button', { name: 'More for this subnotebook' }));
	expect(name.x + name.width).toBeLessThanOrEqual(more.x);
	expect(more.x + more.width).toBeLessThanOrEqual(page.viewportSize()!.width);

	// The sidebar shortens a name rather than running past its edge.
	if (isMobile) return;
	const nav = page.getByRole('navigation', { name: 'Main' });
	const edge = await box(nav);
	for (const link of [
		nav.getByRole('link', { name: 'P'.repeat(200) }),
		nav.getByRole('link', { name: 'S'.repeat(200) })
	]) {
		const at = await box(link);
		expect(at.x + at.width).toBeLessThanOrEqual(edge.x + edge.width);
		const text = link.locator('.name');
		expect(await text.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
	}
});

test('the collapsed sidebar keeps its buttons on one line and at one size', async ({
	page,
	isMobile
}) => {
	test.skip(isMobile, 'phones have no sidebar');
	const ws = await ownNotebook(page, 'Collapsed');
	await makeSubnotebook(page, ws, { name: 'On the line' });
	await page.goto(`/?ws=${ws}`);
	await page.getByRole('button', { name: 'Collapse sidebar' }).click();
	await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
	await settle(page);

	const marks = await page.evaluate(() => {
		const sidebar = document.querySelector('.sidebar-body')!.getBoundingClientRect();
		const middle = (sidebar.left + sidebar.right) / 2;
		const seen = [
			...document.querySelectorAll('.sidebar a svg, .sidebar button svg, .sidebar .sync .dot')
		];
		return seen
			.map((el) => {
				const box = el.getBoundingClientRect();
				const owner = el.closest('a, button, .sync') as HTMLElement;
				return {
					name: owner.getAttribute('aria-label') ?? owner.title ?? owner.textContent,
					off: Math.abs((box.left + box.right) / 2 - middle),
					width: box.width,
					dot: el.matches('.dot')
				};
			})
			.filter((m) => m.width > 0);
	});
	expect(marks.length).toBeGreaterThan(10);
	expect(marks.filter((m) => m.off > 1)).toEqual([]);
	expect(marks.filter((m) => !m.dot && m.width < 16)).toEqual([]);
});

test("a subnotebook's name keeps its room at every width", async ({ page, isMobile }) => {
	test.skip(isMobile, 'a phone has one width');
	const ws = await ownNotebook(page, 'Header');
	const { id } = await makeSubnotebook(page, ws, { name: 'Wholesale accounts' }, [
		{ title: 'One' }
	]);
	await page.goto(`/subnotebooks/${id}?ws=${ws}`);
	const name = page.getByRole('heading', { level: 1 });
	await expect(name).toBeVisible();
	const seen: string[] = [];
	for (const width of [760, 900, 1100, 1400, 1800, 2200]) {
		await page.setViewportSize({ width, height: 800 });
		await settle(page);
		const room = Math.round((await name.boundingBox())!.width);
		if (room < 120) seen.push(`${width}: ${room} px`);
		const over = await page
			.locator('#main header.note')
			.first()
			.evaluate((el) => el.scrollWidth - el.clientWidth);
		if (over > 1) seen.push(`${width}: ${over} px over`);
	}
	expect(seen).toEqual([]);
});

test('the lists of series and subnotebooks fold away, and the device remembers', async ({
	browser,
	isMobile
}) => {
	test.skip(isMobile, 'a phone has no sidebar');
	const { page, context } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Finn');
	await addSubnotebook(page, 'Folded away');
	const nav = page.getByRole('navigation', { name: 'Main' });
	const link = nav.getByRole('link', { name: 'Folded away' });
	const fold = nav.getByRole('button', { name: 'Writing subnotebooks', exact: true });
	await expect(link).toBeVisible();
	await expect(fold).toHaveAttribute('aria-expanded', 'true');

	await fold.click();
	await expect(fold).toHaveAttribute('aria-expanded', 'false');
	await expect(link).toHaveCount(0);
	await page.reload();
	await expect(fold).toHaveAttribute('aria-expanded', 'false');
	await expect(link).toHaveCount(0);

	// A collapsed sidebar still shows its lists.
	await page.getByRole('button', { name: 'Collapse sidebar' }).click();
	await expect(link).toBeVisible();
	await context.close();
});
