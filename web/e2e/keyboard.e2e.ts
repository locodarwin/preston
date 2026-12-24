// A keyboard-only walk through the app: the skip link, focus order and
// visible focus, dialogs that give focus back, and Escape closing only the
// innermost thing. The list of notes' own keys are in notetree.e2e.ts. Desktop
// only; phones have their own focus test in phone.e2e.ts.
import { expect, test, type Page } from './test';
import {
	atHome,
	apiCall,
	makeSubnotebook,
	newPerson,
	noteTitle,
	OWNER,
	SIGNED_OUT
} from './helpers';

test.use({ storageState: OWNER });
test.skip(({ isMobile }) => isMobile, 'a keyboard walk is a desktop thing');

const announcer = (page: Page) => page.locator('#announcer');
const row = (page: Page, name: string) => page.getByRole('treeitem', { name, exact: true });

/** A notebook with three subnotebooks; the first has two notes. */
async function seed(page: Page) {
	await page.goto('/');
	const ws: string = (await apiCall(page, 'POST', '/notebooks', { name: `Keys ${Date.now()}` }))
		.body.id;
	const { id, notes } = await makeSubnotebook(page, ws, { name: 'Garden' }, [
		{ title: 'Beds' },
		{ title: 'Tools' }
	]);
	await makeSubnotebook(page, ws, { name: 'Kitchen', sort_key: 'a1' });
	await makeSubnotebook(page, ws, { name: 'Trips', sort_key: 'a2' });
	return { ws, subnotebook: id, notes };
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
			// A resize edge lights up a line of its own, and a whole row a ring.
			const after = getComputedStyle(e, '::after');
			if (
				after.content !== 'none' &&
				(after.backgroundColor !== 'rgba(0, 0, 0, 0)' || after.boxShadow !== 'none')
			)
				return true;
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
			// In a long text, the caret is what shows it.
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
	await atHome(page);
	await page.keyboard.press('Tab');
	const skip = page.getByRole('link', { name: 'Skip to content' });
	await expect(skip).toBeFocused();
	await expect(skip).toBeInViewport();
	await page.keyboard.press('Enter');
	await expect(page.locator('#main')).toBeFocused();
	// The note's first stop: its header's controls.
	await page.keyboard.press('Tab');
	await expect(
		page.locator('#main').getByRole('button', { name: 'New subnotebook' })
	).toBeFocused();
});

test('every stop on the main screens shows where focus is', async ({ page }) => {
	test.slow();
	const { ws, subnotebook } = await seed(page);
	await page.goto(`/?ws=${ws}`);
	for (const path of [
		'/',
		`/subnotebooks/${subnotebook}`,
		'/unfiled',
		'/files',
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

test('the list of notes is one tab stop, which remembers its row', async ({ page }) => {
	const { ws, subnotebook } = await seed(page);
	await page.goto(`/subnotebooks/${subnotebook}?ws=${ws}`);
	const find = page.getByRole('searchbox', { name: 'Find a note' });
	await row(page, 'Beds').click();
	await row(page, 'Beds').focus();
	await page.keyboard.press('ArrowDown');
	await expect(row(page, 'Tools')).toBeFocused();
	await page.keyboard.press('Shift+Tab');
	await expect(row(page, 'Tools')).not.toBeFocused();
	await expect(find).toBeFocused();
	await page.keyboard.press('Tab');
	await expect(row(page, 'Tools')).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(noteTitle(page)).toHaveValue('Tools');
});

test('a dialog holds focus, gives it back, and Escape closes only the innermost thing', async ({
	page
}) => {
	const { ws, subnotebook, notes } = await seed(page);
	await page.goto(`/subnotebooks/${subnotebook}?ws=${ws}&note=${notes[0]}`);
	const title = noteTitle(page);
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
	await expect(title).toHaveValue('Bedsn');
	await page.keyboard.press('Backspace');

	const opener = page
		.getByRole('navigation', { name: 'Main' })
		.getByRole('region', { name: 'Subnotebooks' })
		.getByRole('button', { name: 'New subnotebook' });
	await opener.focus();
	await page.keyboard.press('Enter');
	const dialog = page.getByRole('dialog', { name: 'New subnotebook' });
	await expect(dialog.getByLabel('Name')).toBeFocused();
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
	await atHome(page);
	await page.keyboard.press('Control+k');
	await expect(
		page.getByRole('dialog', { name: 'Command palette' }).getByRole('combobox')
	).toBeFocused();
	await page.keyboard.type('new subnotebook');
	await expect(page.getByRole('option').first()).toContainText('New subnotebook');
	await page.keyboard.press('Enter');
	const dialog = page.getByRole('dialog', { name: 'New subnotebook' });
	await expect(dialog.getByLabel('Name')).toBeFocused();
	await page.keyboard.type('Typed name');
	// The color is one stop, chosen with the arrows.
	await page.keyboard.press('Tab');
	const colors = dialog.getByRole('group', { name: 'Color' });
	await expect(colors.getByRole('radio', { checked: true })).toBeFocused();
	expect(await focusState(page)).toMatchObject({ marked: true });
	await page.keyboard.press('ArrowRight');
	await page.keyboard.press('Enter');
	await expect(page.getByRole('heading', { level: 1, name: 'Typed name' })).toBeVisible();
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
	await row(page, 'Beds').focus();
	await page.keyboard.press('Delete');
	await expect(row(page, 'Tools')).toBeFocused();
	const toast = page.locator('.toaster .item').filter({ hasText: 'Moved "Beds"' });
	await toast.getByRole('button', { name: 'Undo' }).focus();
	await page.keyboard.press('Enter');
	await expect(row(page, 'Beds')).toBeVisible();
	await expect(toast).toBeHidden();
	// Back where the keyboard was before it went to the toast.
	await expect(row(page, 'Tools')).toBeFocused();
	// The toasts are not left paused: the next one still goes on its own.
	await page.keyboard.press('Delete');
	const next = page.locator('.toaster .item').filter({ hasText: 'Moved "Tools"' });
	await expect(next).toBeVisible();
	await expect(next).toBeHidden({ timeout: 10_000 });
});

test('moving a subnotebook in the sidebar is announced', async ({ page }) => {
	const { ws } = await seed(page);
	await page.goto(`/?ws=${ws}`);
	const kitchen = page
		.getByRole('navigation', { name: 'Main' })
		.getByRole('link', { name: 'Kitchen' });
	await kitchen.focus();
	await page.keyboard.press('Alt+ArrowUp');
	await expect(announcer(page)).toHaveText('Moved Kitchen to 1 of 3');
	await expect(kitchen).toBeFocused();
});

test('the palette finds notes and subnotebooks, and says how many inside the dialog', async ({
	page
}) => {
	const { ws, notes } = await seed(page);
	await page.goto(`/?ws=${ws}`);
	await atHome(page);
	await page.keyboard.press('Control+k');
	const palette = page.getByRole('dialog', { name: 'Command palette' });
	await expect(palette).toBeVisible();
	const status = palette.getByRole('status');
	// Nothing said before opening is read again.
	await expect(status).toHaveText('');
	await page.keyboard.type('tools');
	await expect(status).toHaveText(/^\s*\d+ results?\s*$/);
	// A modal dialog makes the rest of the page inert, its live regions too.
	expect(await status.evaluate((el) => !!el.closest('dialog:modal'))).toBe(true);
	await expect(palette.getByRole('option').first()).toContainText('Tools');
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(new RegExp(`note=${notes[1]}`));
	await expect(noteTitle(page)).toHaveValue('Tools');
});

test('? on a note in the list shows its keys with focus on the heading, and Escape goes back to it', async ({
	page
}) => {
	const { ws, subnotebook } = await seed(page);
	await page.goto(`/subnotebooks/${subnotebook}?ws=${ws}`);
	await row(page, 'Tools').focus();
	await page.keyboard.press('?');
	const sheet = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
	await expect(sheet.getByRole('heading', { name: 'Keyboard shortcuts' })).toBeFocused();
	await expect(sheet.getByRole('table', { name: 'Anywhere' })).toBeVisible();
	const inList = 'On a note in the list';
	await expect(sheet.getByRole('table', { name: inList })).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(sheet).toBeHidden();
	await expect(row(page, 'Tools')).toBeFocused();

	// All shortcuts closes it on the way to the full list.
	await page.keyboard.press('?');
	await sheet.getByRole('link', { name: 'All shortcuts' }).click();
	await expect(sheet).toBeHidden();
	await expect(page).toHaveURL(/\/help\/shortcuts$/);
	await expect(page.getByRole('table', { name: inList })).toBeVisible();
});

// A dialog's close event comes a frame after it closes. A key that opens it
// again within that frame must not be undone by the late event.
test('a dialog opened again straight after Escape stays open', async ({ page }) => {
	await page.goto('/');
	await atHome(page);
	await page.locator('#main').focus();
	for (const [key, name] of [
		['?', 'Keyboard shortcuts'],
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
	await atHome(page);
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

test('G goes to the archive, the trash, Unfiled and the notebook', async ({ page }) => {
	await page.goto('/help');
	await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
	for (const [key, name] of [
		['a', 'Archive'],
		['t', 'Trash'],
		['u', 'Unfiled']
	]) {
		await page.keyboard.press('g');
		await page.keyboard.press(key!);
		await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
	}
	await page.locator('#main').focus();
	await page.keyboard.press('g');
	await page.keyboard.press('s');
	await atHome(page);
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
