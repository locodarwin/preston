// A keyboard-only walk through the app: the skip link, focus order and
// visible focus, dialogs that give focus back, and Escape closing only the
// innermost thing. The contents' own keys are in contents.e2e.ts. Desktop
// only; phones have their own focus test in phone.e2e.ts.
import { expect, test, type Page } from '@playwright/test';
import {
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
test.skip(({ isMobile }) => isMobile, 'a keyboard walk is a desktop thing');

const announcer = (page: Page) => page.locator('#announcer');
const section = (page: Page, name: string) =>
	page.getByRole('treeitem', { name: new RegExp(`^${name}, `) });

/** A notebook with a series, two books and an essay; its first book has two scenes. */
async function seed(page: Page) {
	await page.goto('/');
	const ws: string = (await apiCall(page, 'POST', '/notebooks', { name: `Keys ${Date.now()}` }))
		.body.id;
	const series = await make(page, ws, 'series', { name: 'Tideland' });
	const { id } = await makeSubnotebook(page, ws, { name: 'Low Water', series_id: series }, [
		{ title: 'The harbor' },
		{ title: 'The boat' }
	]);
	await makeSubnotebook(page, ws, { name: 'Windfall', sort_key: 'a1' });
	await makeSubnotebook(page, ws, { name: 'On Fences', type: 'essay', sort_key: 'a2' });
	return { ws, series, subnotebook: id };
}

/**
 * What the focused element looks like: whether something marks it (an
 * outline, a ring or an inset bar, on it or on the box it stands for),
 * whether it is on screen, and whether anything covers its middle.
 */
async function focusState(page: Page) {
	return page.evaluate(() => {
		const el = document.activeElement as HTMLElement | null;
		if (!el || el === document.body) return null;
		// A hidden checkbox draws its focus on the box beside it.
		const shown =
			el.matches('input.visually-hidden') && el.nextElementSibling
				? (el.nextElementSibling as HTMLElement)
				: el;
		const marked = (e: Element) => {
			// A resize edge lights up a line of its own.
			const after = getComputedStyle(e, '::after');
			if (after.content !== 'none' && after.backgroundColor !== 'rgba(0, 0, 0, 0)') return true;
			const s = getComputedStyle(e);
			const outline =
				s.outlineStyle !== 'none' &&
				parseFloat(s.outlineWidth) > 0 &&
				s.outlineColor !== 'rgba(0, 0, 0, 0)';
			return outline || s.boxShadow !== 'none';
		};
		const r = shown.getBoundingClientRect();
		const x = r.left + r.width / 2;
		const y = r.top + Math.min(r.height / 2, 10);
		const top = document.elementFromPoint(x, y);
		return {
			name: `${el.tagName.toLowerCase()} ${el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 40)}`,
			// In a text as long as a book, the caret is what shows it.
			marked: marked(shown) || marked(el) || el.matches('.ProseMirror[contenteditable="true"]'),
			onScreen: r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth,
			covered: !!top && !shown.contains(top) && !top.contains(shown) && top !== el
		};
	});
}

/** Presses Tab some times, failing on any stop that is unmarked, off screen or covered. */
async function walk(page: Page, presses: number, key = 'Tab') {
	const problems: string[] = [];
	for (let i = 0; i < presses; i++) {
		await page.keyboard.press(key);
		const s = await focusState(page);
		if (!s) continue;
		if (!s.marked) problems.push(`no focus indicator: ${s.name}`);
		if (!s.onScreen) problems.push(`off screen: ${s.name}`);
		if (s.covered) problems.push(`covered: ${s.name}`);
	}
	return problems;
}

async function settled(page: Page) {
	await page.waitForFunction(() =>
		document.getAnimations().every((a) => a.playState !== 'running')
	);
}

test('the skip link goes past the sidebar to the note', async ({ page }) => {
	const { ws } = await seed(page);
	await page.goto(`/?ws=${ws}`);
	await expect(page.getByRole('heading', { name: 'Notebook', exact: true })).toBeVisible();
	await page.keyboard.press('Tab');
	const skip = page.getByRole('link', { name: 'Skip to content' });
	await expect(skip).toBeFocused();
	await expect(skip).toBeInViewport();
	await page.keyboard.press('Enter');
	await expect(page.locator('#main')).toBeFocused();
	// The note's first stop: its header's controls.
	await page.keyboard.press('Tab');
	await expect(page.getByRole('button', { name: 'Covers', exact: true })).toBeFocused();
});

test('every stop on the main screens shows where focus is', async ({ page }) => {
	test.slow();
	const { ws, series, subnotebook } = await seed(page);
	await page.goto(`/?ws=${ws}`);
	for (const path of [
		'/',
		`/subnotebooks/${subnotebook}`,
		`/series/${series}`,
		'/archive',
		'/trash',
		'/help',
		'/settings'
	]) {
		await page.goto(path);
		await expect(page.getByRole('heading', { level: 1 }).first()).toBeAttached();
		await settled(page);
		expect(await walk(page, 30), path).toEqual([]);
	}
	// Settings two sections to a row.
	await page.setViewportSize({ width: 1920, height: 1080 });
	for (const path of ['/settings/preferences', '/settings/notifications']) {
		await page.goto(path);
		await expect(page.getByRole('heading', { level: 1 }).first()).toBeAttached();
		await settled(page);
		expect(await walk(page, 40), path).toEqual([]);
	}
});

test('the contents are one tab stop, which remembers its row', async ({ page }) => {
	const { ws, subnotebook } = await seed(page);
	await page.goto(`/subnotebooks/${subnotebook}?ws=${ws}`);
	const add = page.getByRole('button', { name: 'Add to the contents' });
	await add.focus();
	await page.keyboard.press('Tab');
	await expect(section(page, 'The harbor')).toBeFocused();
	await page.keyboard.press('ArrowDown');
	await expect(section(page, 'The boat')).toBeFocused();
	await page.keyboard.press('Shift+Tab');
	await expect(add).toBeFocused();
	await page.keyboard.press('Tab');
	await expect(section(page, 'The boat')).toBeFocused();
	await page.keyboard.press('Enter');
	// Enter opens it, and the typing goes into its text.
	await expect(page.getByLabel('Title', { exact: true })).toHaveValue('The boat');
	await expect(page.getByRole('textbox', { name: 'Low Water' })).toBeFocused();
	await section(page, 'The boat').focus();
	await page.keyboard.press('Tab');
	await expect(page.getByRole('separator', { name: 'Resize contents' })).toBeFocused();
});

test('a dialog holds focus, gives it back, and Escape closes only the innermost thing', async ({
	page
}) => {
	const { ws, subnotebook } = await seed(page);
	await page.goto(`/subnotebooks/${subnotebook}?ws=${ws}`);
	const title = page.getByLabel('Title', { exact: true });
	await title.focus();
	await page.keyboard.press('Control+k');
	const palette = page.getByRole('dialog', { name: 'Command palette' });
	await expect(palette).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(palette).toBeHidden();
	await expect(title).toBeFocused();

	// Typed in a field, N is only a letter.
	await page.keyboard.press('End');
	await page.keyboard.press('n');
	await expect(title).toHaveValue('The harborn');
	await page.keyboard.press('Backspace');

	const opener = page
		.getByRole('navigation', { name: 'Main' })
		.getByRole('region', { name: 'Writing subnotebooks' })
		.getByRole('button', { name: 'New writing subnotebook' });
	await opener.focus();
	await page.keyboard.press('Enter');
	const dialog = page.getByRole('dialog', { name: 'New writing subnotebook' });
	await expect(dialog.getByLabel('Title')).toBeFocused();
	for (let i = 0; i < 25; i++) {
		await page.keyboard.press('Tab');
		const inside = await page.evaluate(
			() => document.activeElement === document.body || !!document.activeElement?.closest('dialog')
		);
		expect(inside, `stop ${i}`).toBe(true);
	}
	await page.keyboard.press('Escape');
	await expect(dialog).toBeHidden();
	await expect(opener).toBeFocused();
});

test('a subnotebook made with only the keyboard', async ({ page }) => {
	const { ws } = await seed(page);
	await page.goto(`/?ws=${ws}`);
	await expect(page.getByRole('heading', { name: 'Notebook', exact: true })).toBeVisible();
	await page.keyboard.press('n');
	const dialog = page.getByRole('dialog', { name: 'New writing subnotebook' });
	await expect(dialog.getByLabel('Title')).toBeFocused();
	await page.keyboard.type('Typed title');
	// The type is one stop, chosen with the arrows.
	await page.keyboard.press('Tab');
	await expect(dialog.getByRole('radio', { name: 'Novel', exact: true })).toBeFocused();
	expect(await focusState(page)).toMatchObject({ marked: true });
	await page.keyboard.press('ArrowRight');
	await expect(dialog.getByRole('radio', { name: 'Novella' })).toBeChecked();
	await page.keyboard.press('Enter');
	await expect(page.getByRole('heading', { level: 1, name: 'Typed title' })).toBeVisible();
	await expect(page.locator('#main').getByText('Novella', { exact: true })).toBeVisible();
});

test('a new notebook is named where its button was', async ({ page }) => {
	await page.goto('/');
	await page.getByRole('button', { name: /^Switch notebook/ }).click();
	await page.getByRole('button', { name: 'New notebook' }).click();
	await expect(page.getByLabel('New notebook name')).toBeFocused();
});

test('a toast undone from the keyboard gives focus back and lets later toasts go', async ({
	page
}) => {
	const { ws, subnotebook } = await seed(page);
	await page.goto(`/subnotebooks/${subnotebook}?ws=${ws}`);
	await section(page, 'The harbor').focus();
	await page.keyboard.press('Delete');
	await expect(section(page, 'The boat')).toBeFocused();
	const toast = page.locator('.toaster .item').filter({ hasText: 'Moved "The harbor"' });
	await toast.getByRole('button', { name: 'Undo' }).focus();
	await page.keyboard.press('Enter');
	await expect(section(page, 'The harbor')).toBeVisible();
	await expect(toast).toBeHidden();
	// Back where the keyboard was before it went to the toast.
	await expect(section(page, 'The boat')).toBeFocused();
	// The toasts are not left paused: the next one still goes on its own.
	await page.keyboard.press('Delete');
	const next = page.locator('.toaster .item').filter({ hasText: 'Moved "The boat"' });
	await expect(next).toBeVisible();
	await expect(next).toBeHidden({ timeout: 10_000 });
});

test('moving a subnotebook or a series in the sidebar is announced', async ({ page }) => {
	const { ws } = await seed(page);
	await make(page, ws, 'series', { name: 'Upland', sort_key: 'a5' });
	await page.goto(`/?ws=${ws}`);
	const nav = page.getByRole('navigation', { name: 'Main' });
	const windfall = nav.getByRole('link', { name: 'Windfall' });
	await windfall.focus();
	await page.keyboard.press('Alt+ArrowUp');
	await expect(announcer(page)).toHaveText('Moved Windfall to 1 of 3');
	await expect(windfall).toBeFocused();
	const upland = nav.getByRole('link', { name: /^Upland/ });
	await upland.focus();
	await page.keyboard.press('Alt+ArrowUp');
	await expect(announcer(page)).toHaveText('Moved Upland to 1 of 2');
	await expect(upland).toBeFocused();
});

test('the palette finds subnotebooks and sections, and says how many inside the dialog', async ({
	page
}) => {
	const { ws, subnotebook } = await seed(page);
	await page.goto(`/?ws=${ws}`);
	await expect(page.getByRole('heading', { name: 'Notebook', exact: true })).toBeVisible();
	await page.keyboard.press('Control+k');
	const palette = page.getByRole('dialog', { name: 'Command palette' });
	await expect(palette).toBeVisible();
	const status = palette.getByRole('status');
	// Nothing said before opening is read again.
	await expect(status).toHaveText('');
	await page.keyboard.type('the boat');
	await expect(status).toHaveText(/^\s*\d+ results?\s*$/);
	// A modal dialog makes the rest of the page inert, its live regions too.
	expect(await status.evaluate((el) => !!el.closest('dialog:modal'))).toBe(true);
	await expect(palette.getByRole('option').first()).toContainText('The boat');
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(new RegExp(`/subnotebooks/${subnotebook}\\?.*section=`));
	await expect(page.getByLabel('Title', { exact: true })).toHaveValue('The boat');
});

test('? on a section shows its keys with focus on the heading, and Escape goes back to it', async ({
	page
}) => {
	const { ws, subnotebook } = await seed(page);
	await page.goto(`/subnotebooks/${subnotebook}?ws=${ws}`);
	await section(page, 'The boat').focus();
	await page.keyboard.press('?');
	const sheet = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
	await expect(sheet.getByRole('heading', { name: 'Keyboard shortcuts' })).toBeFocused();
	await expect(sheet.getByRole('table', { name: 'Anywhere' })).toBeVisible();
	const contents = "On a section in a subnotebook's contents";
	await expect(sheet.getByRole('table', { name: contents })).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(sheet).toBeHidden();
	await expect(section(page, 'The boat')).toBeFocused();

	// All shortcuts closes it on the way to the full list.
	await page.keyboard.press('?');
	await sheet.getByRole('link', { name: 'All shortcuts' }).click();
	await expect(sheet).toBeHidden();
	await expect(page).toHaveURL(/\/help\/shortcuts$/);
	await expect(page.getByRole('table', { name: contents })).toBeVisible();
});

// A dialog's close event comes a frame after it closes. A key that opens it
// again within that frame must not be undone by the late event.
test('a dialog opened again straight after Escape stays open', async ({ page }) => {
	await page.goto('/');
	await expect(page.getByRole('heading', { name: 'Notebook', exact: true })).toBeVisible();
	await page.locator('#main').focus();
	for (const [key, name] of [
		['?', 'Keyboard shortcuts'],
		['n', 'New writing subnotebook'],
		['Control+k', 'Command palette']
	]) {
		const dialog = page.getByRole('dialog', { name });
		await page.keyboard.press(key);
		await expect(dialog).toBeVisible();
		await page.keyboard.press('Escape');
		await page.keyboard.press(key);
		// Long enough for any late close event to arrive.
		await page.waitForTimeout(300);
		await expect(dialog).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(dialog).toBeHidden();
		await page.locator('#main').focus();
	}
});

test('G then H goes to Help, and Ctrl+/ opens the shortcuts', async ({ page }) => {
	await page.goto('/');
	await expect(page.getByRole('heading', { name: 'Notebook', exact: true })).toBeVisible();
	await page.keyboard.press('g');
	await page.keyboard.press('h');
	await expect(page).toHaveURL(/\/help$/);
	await page.locator('#main').focus();
	await page.keyboard.press('Control+/');
	await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
	await page.keyboard.press('Escape');
	// Inside a field, the key belongs to the field.
	await page.getByLabel('Search help').focus();
	await page.keyboard.press('Control+/');
	await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeHidden();
});

test('G goes to the notebook, the archive and the trash', async ({ page }) => {
	await page.goto('/help');
	await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
	for (const [key, name] of [
		['a', 'Archive'],
		['t', 'Trash'],
		['l', 'Notebook']
	]) {
		await page.keyboard.press('g');
		await page.keyboard.press(key);
		await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
	}
});

test('the theme editor works from the keyboard', async ({ browser }) => {
	// A theme is a person's own: someone new.
	const { page: own, context } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Kit');
	await own.emulateMedia({ colorScheme: 'light' });
	await own.goto('/settings/themes');
	await own.getByLabel('Start from').selectOption({ label: 'Calm' });
	await own.getByLabel('Start from').focus();
	await own.keyboard.press('Tab');
	await expect(own.getByRole('button', { name: 'New theme', exact: true })).toBeFocused();
	await own.keyboard.press('Enter');
	await expect(own.getByLabel('Theme name')).toBeVisible();

	// The parts of the theme are buttons in turn; Enter shows one.
	const nav = own.getByRole('navigation', { name: 'Parts of the theme' });
	await nav.getByRole('button', { name: /^Surfaces/ }).focus();
	await own.keyboard.press('Tab');
	await expect(nav.getByRole('button', { name: /^Text/ })).toBeFocused();
	await own.keyboard.press('Enter');
	await expect(nav.getByRole('button', { name: /^Text/ })).toHaveAttribute('aria-current', 'true');
	await expect(own.getByRole('heading', { name: 'Text', exact: true })).toBeVisible();

	// A color: its row opens in place with Enter, takes a hex, and Escape closes it, back on the row.
	const swatch = own.getByRole('button', { name: /^Muted text:/ });
	await swatch.focus();
	await own.keyboard.press('Enter');
	const hex = own.getByLabel('Hex', { exact: true });
	await expect(hex).toBeVisible();
	await hex.focus();
	await own.keyboard.press('Control+a');
	await own.keyboard.type('#d0d0d0');
	await own.keyboard.press('Enter');
	await own.keyboard.press('Escape');
	await expect(hex).toBeHidden();
	await expect(swatch).toBeFocused();
	// The closed row marks the shortfall.
	await expect(swatch).toContainText('contrast problem');

	// Undo and redo, from where focus is.
	await own.keyboard.press('Control+z');
	await expect(swatch).not.toContainText('contrast problem');
	await own.keyboard.press('Control+Shift+z');
	await expect(swatch).toContainText('contrast problem');

	// A search across the parts: the count is said, Tab goes on to what it
	// found, a row opens in place, and Escape in the field clears it.
	const find = own.getByLabel('Find a setting');
	await find.focus();
	await own.keyboard.type('heading 1');
	await expect(own.getByRole('heading', { name: 'Settings matching heading 1' })).toBeVisible();
	await expect(own.locator('#announcer')).toContainText(/\d+ settings?/);
	const found = own.getByRole('button', { name: /^Heading 1:/ });
	for (let i = 0; i < 30 && !(await found.evaluate((el) => el === document.activeElement)); i++)
		await own.keyboard.press('Tab');
	await expect(found).toBeFocused();
	await own.keyboard.press('Enter');
	await expect(found).toHaveAttribute('aria-expanded', 'true');
	await own.keyboard.press('Escape');
	await expect(found).toHaveAttribute('aria-expanded', 'false');
	await expect(found).toBeFocused();
	await find.focus();
	await own.keyboard.press('Escape');
	await expect(find).toHaveValue('');
	await expect(own.getByRole('heading', { name: 'Text', exact: true })).toBeVisible();

	// The problems, behind the contrast button, then the goal: each problem
	// takes focus to its token.
	await own.getByRole('button', { name: /problems? at AA/ }).focus();
	await own.keyboard.press('Enter');
	await expect(own.getByRole('heading', { name: 'Contrast', exact: true })).toBeFocused();
	await own.keyboard.press('Tab');
	await expect(own.getByLabel('Contrast goal')).toBeFocused();
	await own.keyboard.press('Tab');
	await own.keyboard.press('Enter');
	await expect
		.poll(() => own.evaluate(() => !!document.activeElement?.closest('[id^="token-"]')))
		.toBe(true);
	await context.close();
});
