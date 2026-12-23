// The phone: the tab bar, a subnotebook's contents and sections taking the
// screen in turn, sheets, and touch target sizes.
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { axe, settle } from './axe';
import {
	apiCall,
	hold,
	make,
	makeNote,
	makeSubnotebook,
	newPerson,
	OWNER,
	pngBuffer,
	SIGNED_OUT
} from './helpers';

test.use({ storageState: OWNER });
test.skip(({ isMobile }) => !isMobile, 'phone only');

const row = (page: Page, name: string) =>
	page.getByRole('treeitem', { name: new RegExp(`^${name}, `) });

test('the tab bar has Search, and Settings is behind the gear', async ({ page }) => {
	await page.goto('/');
	const tabs = page.locator('nav.tabs');
	await expect(tabs.getByRole('link')).toHaveText(['Notebook', 'Archive', 'Trash']);
	await tabs.getByRole('button', { name: 'Search' }).click();
	const palette = page.getByRole('dialog', { name: 'Command palette' });
	await expect(palette).toBeVisible();
	// The whole screen, like the other tabs.
	const box = await palette.boundingBox();
	expect(box?.height).toBe(page.viewportSize()?.height);
	await palette.getByRole('combobox').fill('archive');
	await palette
		.getByRole('option', { name: /archive/i })
		.first()
		.click();
	await expect(page).toHaveURL(/\/archive$/);
	// A phone has no Escape key: a button closes it.
	await tabs.getByRole('button', { name: 'Search' }).click();
	await expect(palette).toBeVisible();
	await palette.getByRole('button', { name: 'Close search' }).click();
	await expect(palette).toBeHidden();

	await page.getByRole('link', { name: 'Settings' }).click();
	await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
	await expect(page.getByRole('link', { name: 'Settings' })).toHaveAttribute(
		'aria-current',
		'note'
	);
});

test('a subnotebook opens on its contents, and a section takes the screen until Back', async ({
	browser
}) => {
	const { page, context, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Opal');
	const { id } = await makeSubnotebook(page, notebook.id, { name: 'Low Water' }, [
		{ title: 'The harbor' },
		{ title: 'The boat' }
	]);
	await page.goto(`/subnotebooks/${id}`);
	const header = page.locator('main header.note').first();
	expect((await header.boundingBox())!.height).toBeLessThanOrEqual(60);
	await expect(row(page, 'The boat')).toBeVisible();
	await expect(page.getByLabel('Synopsis')).toHaveCount(0);
	await axe(page);

	await row(page, 'The boat').tap();
	const details = page.getByRole('button', { name: 'Details', exact: true });
	await details.tap();
	await expect(page.getByLabel('Title', { exact: true })).toHaveValue('The boat');
	await expect(row(page, 'The boat')).toHaveCount(0);
	await axe(page);
	// The header's arrow and the phone's own Back both return to the contents.
	await page.getByRole('button', { name: 'Contents', exact: true }).tap();
	await expect(row(page, 'The harbor')).toBeVisible();
	await row(page, 'The harbor').tap();
	await expect(page.getByLabel('Title', { exact: true })).toHaveValue('The harbor');
	await page.goBack();
	await expect(row(page, 'The boat')).toBeVisible();
	await context.close();
});

test('sections are added, moved and deleted from sheets', async ({ browser }) => {
	const { page, context, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Remy');
	const { id } = await makeSubnotebook(page, notebook.id, { name: 'Low Water' }, [
		{ title: 'The harbor' },
		{ title: 'The boat' }
	]);
	await page.goto(`/subnotebooks/${id}`);
	const act = async (name: string, action: string) => {
		await hold(row(page, name));
		await expect(page.locator('.cmenu.sheet')).toBeVisible();
		await page.getByRole('menuitem', { name: action, exact: true }).tap();
	};
	await act('The boat', 'Move up');
	await expect(page.getByRole('treeitem')).toHaveText([/The boat/, /The harbor/]);
	await act('The boat', 'Move to the trash');
	await expect(page.getByRole('treeitem')).toHaveCount(1);
	await page.getByRole('button', { name: 'Undo' }).tap();
	await expect(page.getByRole('treeitem')).toHaveCount(2);

	// A new one is named in the list, and opens with a tap.
	await page.getByRole('button', { name: 'Add to the contents' }).tap();
	await page.getByRole('menuitem', { name: 'Scene', exact: true }).tap();
	const field = page.getByLabel('Title of the scene');
	await expect(field).toBeFocused();
	await field.fill('The storm');
	await field.press('Enter');
	await row(page, 'The storm').tap();
	await expect(page.getByRole('textbox', { name: 'Low Water' })).toBeVisible();
	await page.getByRole('button', { name: 'Contents', exact: true }).tap();
	await expect(row(page, 'The storm')).toBeVisible();
	await context.close();
});

test('search has no keys on a phone', async ({ page }) => {
	await page.goto('/');
	await page.locator('nav.tabs').getByRole('button', { name: 'Search' }).click();
	const palette = page.getByRole('dialog', { name: 'Command palette' });
	await expect(palette.getByRole('option').first()).toBeVisible();
	await expect(palette.locator('kbd').filter({ visible: true })).toHaveCount(0);
});

/**
 * Every control on screen that a finger can hit over less than 44px: its
 * middle, and 20px from it each way, must land on the control (or on the
 * edge of the scrolling area it is in, if it runs past it). Inline links
 * in text are exempt (WCAG 2.5.8), and so is anything a fixed button (the
 * FAB, a toast) happens to cover at this scroll position.
 */
async function smallTargets(page: Page): Promise<string[]> {
	await settle(page);
	return page.evaluate(() => {
		const R = 20;
		const out: string[] = [];
		const selector = [
			'a[href]',
			'button',
			'select',
			'textarea',
			'input:not([type=hidden])',
			'[role=button]',
			'[role=option]',
			'[role=separator][tabindex]',
			'[tabindex="0"]'
		].join(',');
		// A bar that stays put (fixed, or stuck while the page scrolls under it).
		const fixedOver = (hit: Element, el: Element) => {
			for (let n: Element | null = hit; n; n = n.parentElement)
				if (['fixed', 'sticky'].includes(getComputedStyle(n).position)) return !n.contains(el);
			return false;
		};
		for (let el of document.querySelectorAll<HTMLElement>(selector)) {
			// A hidden checkbox or radio is hit through its label, and so is a
			// box drawn small inside one: a tap anywhere on the label ticks it.
			if (el.matches('.visually-hidden')) {
				const label = el.closest('label');
				if (!label) continue;
				el = label;
			} else if (el.matches('input[type=checkbox], input[type=radio]') && el.closest('label')) {
				el = el.closest('label')!;
			}
			// A picture of controls (a theme preview) is no target.
			if (el.closest('[inert]')) continue;
			// Inside a closed disclosure: Chrome still gives it a box, unseen.
			const shut = el.closest('details:not([open])');
			if (shut && !el.closest('summary')) continue;
			const r = el.getBoundingClientRect();
			if (!r.width || !r.height) continue;
			const style = getComputedStyle(el);
			if (style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
			if (el.matches('a') && style.display === 'inline') continue;
			// A row that is focusable for the keyboard is as big as the row.
			if (el.matches('[role=listitem]')) continue;
			// What can be seen of it: the screen, cut by every scrolling box it is in.
			let area = { top: 0, left: 0, bottom: innerHeight, right: innerWidth };
			for (let p = el.parentElement; p; p = p.parentElement) {
				if (getComputedStyle(p).overflow === 'visible') continue;
				// Inside its border, where a tap would land on the box itself.
				const b = p.getBoundingClientRect();
				const [top, left] = [b.top + p.clientTop, b.left + p.clientLeft];
				area = {
					top: Math.max(area.top, top),
					left: Math.max(area.left, left),
					bottom: Math.min(area.bottom, top + p.clientHeight),
					right: Math.min(area.right, left + p.clientWidth)
				};
			}
			const cx = r.left + r.width / 2;
			const cy = r.top + r.height / 2;
			if (cx < area.left || cx >= area.right || cy < area.top || cy >= area.bottom) continue;
			// A finger at the edge of what is visible still lands on it.
			const at = (x: number, y: number) =>
				document.elementFromPoint(
					Math.min(area.right - 1, Math.max(area.left, x)),
					Math.min(area.bottom - 1, Math.max(area.top, y))
				);
			const middle = at(cx, cy);
			if (middle && !el.contains(middle) && fixedOver(middle, el)) continue;
			const misses = [
				[cx, cy],
				[cx - R, cy],
				[cx + R, cy],
				[cx, cy - R],
				[cx, cy + R]
			].filter(([x, y]) => {
				const hit = at(x, y);
				return !hit || (!el.contains(hit) && !fixedOver(hit, el));
			});
			if (misses.length) {
				const name =
					el.getAttribute('aria-label') ||
					el.textContent?.trim().slice(0, 30) ||
					el.getAttribute('placeholder') ||
					el.tagName;
				out.push(
					`${el.tagName.toLowerCase()}.${[...el.classList].join('.')} "${name}" ${Math.round(r.width)}x${Math.round(r.height)}`
				);
			}
		}
		return out;
	});
}

test('controls are big enough to tap', async ({ page }) => {
	// Every main screen in turn, so it takes longer than most.
	test.setTimeout(180_000);
	await page.goto('/');
	const ws: string = (await apiCall(page, 'POST', '/notebooks', { name: `Targets ${Date.now()}` }))
		.body.id;
	const series = await make(page, ws, 'series', { name: 'Tideland' });
	const { id, sections } = await makeSubnotebook(
		page,
		ws,
		{ name: 'Low Water', series_id: series, series_number: '1' },
		[{ title: 'The harbor' }, { title: 'The boat' }]
	);
	await makeSubnotebook(page, ws, { name: 'On Fences', type: 'essay', sort_key: 'a1' });
	const archived_at = new Date().toISOString();
	await makeSubnotebook(page, ws, { name: 'Put away', sort_key: 'a2', archived_at });
	const harbor = await makeNote(page, ws, { title: 'The harbor', subnotebook_id: id });
	// With a file, a note's menu has Attach from Files.
	await page.evaluate(async (ws) => {
		const form = new FormData();
		form.append('file', new Blob(['Tides']), 'tides.txt');
		await fetch(`/api/v1/notebooks/${ws}/file-uploads`, { method: 'POST', body: form });
	}, ws);
	const url = `/subnotebooks/${id}?ws=${ws}`;
	const bible = `${url}&tab=bible&note=${harbor}`;
	const screens: [string, () => Promise<unknown>][] = [
		['notebook', () => page.goto(`/?ws=${ws}`)],
		['notebook as a list', () => page.getByRole('button', { name: 'List', exact: true }).click()],
		[
			'new writing subnotebook',
			async () => {
				await page.goto('/');
				await page
					.locator('#main')
					.getByRole('button', { name: 'New writing subnotebook' })
					.click();
				await expect(page.getByRole('dialog', { name: 'New writing subnotebook' })).toBeVisible();
			}
		],
		['series', () => page.goto(`/series/${series}`)],
		['subnotebook', () => page.goto(url)],
		[
			'subnotebook more',
			async () => {
				await page.getByRole('button', { name: 'More for this subnotebook' }).click();
				await expect(page.getByRole('menu', { name: /subnotebook actions$/ })).toBeVisible();
			}
		],
		[
			'writing subnotebook details',
			async () => {
				await page.getByRole('menuitem', { name: 'Edit details' }).click();
				await expect(
					page.getByRole('dialog', { name: 'Writing subnotebook details' })
				).toBeVisible();
			}
		],
		['section', () => page.goto(`${url}&section=${sections[0]}`)],
		['archive', () => page.goto('/archive')],
		['trash', () => page.goto('/trash')],
		['files', () => page.goto('/files')],
		['subnotebook files', () => page.goto(url + '&tab=files')],
		['story bible', () => page.goto(url + '&tab=bible')],
		['notes', () => page.goto(url + '&tab=notes')],
		['series bible', () => page.goto(`/series/${series}?tab=bible`)],
		['note', () => page.goto(bible)],
		[
			'list of notes',
			async () => {
				await page.getByRole('button', { name: 'Show notes' }).click();
				await expect(page.getByRole('navigation', { name: / pages$/ })).toBeVisible();
			}
		],
		[
			'note comments',
			async () => {
				await page.goto(bible);
				await page.getByRole('button', { name: /^Comments on this page/ }).click();
				await page
					.getByRole('dialog', { name: 'Comments' })
					.getByRole('button', { name: 'Comment on the note' })
					.click();
				await expect(page.getByLabel('Your comment on the note')).toBeVisible();
			}
		],
		[
			'note editing',
			async () => {
				await page.goto(bible);
				await page.getByLabel('Note', { exact: true }).tap();
				await expect(page.getByRole('toolbar', { name: 'Format and insert' })).toBeVisible();
				await expect(page.getByRole('button', { name: 'Done' })).toBeVisible();
			}
		],
		[
			'image picker',
			async () => {
				await page.goto(bible);
				await page.getByLabel('Note', { exact: true }).click();
				await page.keyboard.type('/ima');
				await page.keyboard.press('Enter');
				const picker = page.getByRole('dialog', { name: 'Insert an image' });
				await picker.getByRole('button', { name: 'Files', exact: true }).click();
				await expect(picker.getByLabel('Find an image in Files')).toBeVisible();
			}
		],
		[
			'note more',
			async () => {
				await page.goto(bible);
				await page.getByRole('button', { name: 'More for this note' }).click();
				await expect(page.getByRole('menuitem', { name: 'Lock note' })).toBeVisible();
				// The menu scrolls: each choice in it has its full height, wherever it is cut.
				await expect(page.getByRole('menuitem', { name: 'Attach from Files…' })).toBeVisible();
				const heights = await page
					.getByRole('menuitem')
					.evaluateAll((all) =>
						all.map((el) => [el.textContent?.trim(), el.getBoundingClientRect().height])
					);
				if (process.env.LOOK) console.log('HEIGHTS', JSON.stringify(heights));
				expect(heights.filter(([, h]) => Number(h) < 44)).toEqual([]);
			}
		],
		[
			'locked note',
			async () => {
				await page.getByRole('menuitem', { name: 'Lock note' }).click();
				await expect(page.getByText(/^Locked by /)).toBeVisible();
			}
		],
		['settings', () => page.goto('/settings')],
		['profile', () => page.goto('/settings/profile')],
		[
			'picture crop',
			async () => {
				await page.getByLabel('Upload picture').setInputFiles({
					name: 'me.png',
					mimeType: 'image/png',
					buffer: pngBuffer(300, 200)
				});
				await expect(page.getByRole('dialog', { name: 'Crop your picture' })).toBeVisible();
			}
		],
		['preferences', () => page.goto('/settings/preferences')],
		['notifications', () => page.goto('/settings/notifications')],
		...['general', 'people', 'themes'].map(
			(p) =>
				[`notebook ${p}`, () => page.goto(`/settings/w/${ws}/${p}`)] as [
					string,
					() => Promise<unknown>
				]
		),
		['appearance', () => page.goto('/settings/appearance')],
		[
			'theme editor',
			async () => {
				await page.getByRole('button', { name: 'New theme', exact: true }).click();
				await expect(page.getByLabel('Theme name')).toBeVisible();
			}
		],
		[
			'theme group',
			async () => {
				await page.getByRole('button', { name: /^Surfaces/ }).click();
				await expect(page.getByRole('heading', { name: 'Surfaces' })).toBeVisible();
			}
		],
		[
			'theme color',
			async () => {
				await page.getByRole('button', { name: /^Page:/ }).click();
				await expect(page.getByLabel('Hex', { exact: true })).toBeVisible();
			}
		],
		[
			'theme preview',
			async () => {
				await page.keyboard.press('Escape');
				await expect(page.getByLabel('Hex', { exact: true })).toBeHidden();
				await page.getByText('Whole app', { exact: true }).click();
				await expect(page.locator('.theme-preview .app')).toBeVisible();
			}
		],
		[
			'theme search',
			async () => {
				await page.getByLabel('Find a setting').fill('heading');
				await expect(page.getByRole('button', { name: /^Heading 1:/ })).toBeVisible();
			}
		],
		[
			'theme menu',
			async () => {
				await page.goto('/settings/themes');
				await page
					.getByRole('list', { name: 'Your themes' })
					.getByRole('button', { name: /^More for / })
					.first()
					.click();
				await expect(page.getByRole('button', { name: 'Export file' }).first()).toBeVisible();
			}
		],
		[
			'theme import',
			async () => {
				await page.keyboard.press('Escape');
				await page.locator('#theme-file').setInputFiles({
					name: 'sample.preston-theme.json',
					mimeType: 'application/json',
					buffer: readFileSync(
						new URL('./visual/fixtures/sample.preston-theme.json', import.meta.url)
					)
				});
				await expect(page.getByRole('dialog', { name: /^Import Harbor/ })).toBeVisible();
			}
		],
		['keyboard', () => page.goto('/settings/keyboard')],
		['help', () => page.goto('/help')],
		['help topic', () => page.goto('/help/touch-gestures')],
		['shortcut reference', () => page.goto('/help/shortcuts')],
		[
			'api reference',
			async () => {
				await page.goto('/api/docs');
				const nav = page.getByRole('navigation', { name: 'Endpoints' });
				await nav.locator('summary').click();
				await nav.getByRole('link', { name: /Make a subnotebook$/ }).click();
				await expect(
					page.locator('#op-createSubnotebook').getByRole('button', { name: 'Send POST' })
				).toBeVisible();
			}
		],
		['security', () => page.goto('/settings/security')],
		['tokens', () => page.goto('/settings/tokens')],
		['admin', () => page.goto('/settings/admin')],
		['admin sign-in', () => page.goto('/settings/admin/sign-in')]
	];
	const found: string[] = [];
	for (const [name, show] of screens) {
		await show();
		await page.waitForLoadState('networkidle');
		for (const t of await smallTargets(page)) found.push(`${name}: ${t}`);
	}
	expect(found).toEqual([]);
});

test('a setting found from the preview opens below it, in view', async ({ page }) => {
	await page.goto('/settings/themes');
	await page.getByRole('button', { name: 'New theme', exact: true }).click();
	await page
		.getByRole('navigation', { name: 'Parts of the theme' })
		.getByRole('button', { name: /^Pages/ })
		.click();
	const heading = page.locator('.theme-preview h1').first();
	await expect(heading).toHaveText('Garden plan');
	await settle(page);
	// A tap on the preview's heading opens its color, clear of the preview over it.
	const box = (await heading.boundingBox())!;
	await page.mouse.click(box.x + 10, box.y + box.height / 2);
	await expect(page.getByRole('button', { name: /^Heading 1:/ })).toHaveAttribute(
		'aria-expanded',
		'true'
	);
	await expect(page.getByRole('button', { name: /^Heading 1:/ })).toBeInViewport();
	await expect(page.getByRole('button', { name: /^Heading 1:/ })).toBeFocused();
});
