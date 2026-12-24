// Ways to look at one note and work through it: find and replace, folding under headings, the
// reading view, focus mode, the word count, the start of a linked note, and emoji.
import { expect, test, type Page } from './test';
import { apiCall, makeNote, noteAt, OWNER } from './helpers';

test.use({ storageState: OWNER });
const body = (page: Page) => page.getByLabel('Note', { exact: true });

async function opened(page: Page, text: string) {
	await page.goto('/');
	const ws: string = (await apiCall(page, 'POST', '/notebooks', { name: `Tides ${Date.now()}` }))
		.body.id;
	const other = await makeNote(page, ws, { title: 'Moon', body: 'It pulls the water.' });
	const id = await makeNote(page, ws, {
		title: 'Harbor',
		body: text.replace('MOON', noteAt(ws, other))
	});
	await page.goto(noteAt(ws, id));
	await expect(body(page)).toContainText('End');
	const saved = async () =>
		(await apiCall(page, 'GET', `/notebooks/${ws}/notes/${id}`)).body.body as string;
	return { ws, id, saved };
}
/** Chooses from the note's menu, which is a sheet on a phone. */
async function choose(page: Page, item: string, isMobile: boolean) {
	const done = page.getByRole('button', { name: 'Done', exact: true });
	if (await done.isVisible()) await done.click();
	await page.getByRole('button', { name: 'More for this note' }).click();
	const named = { name: item, exact: true };
	await (
		isMobile
			? page.getByRole('menuitem', named).or(page.getByRole('menuitemcheckbox', named))
			: page.locator('.menu:popover-open').getByText(item, { exact: true })
	).click();
}

test('words are found and replaced, and one undo brings them back', async ({ page, isMobile }) => {
	const text = '# The tide\n\nLow tide, **high tide** and tides.\n\nEnd';
	const { saved } = await opened(page, text);
	if (isMobile) await choose(page, 'Find and replace', isMobile);
	else {
		await body(page).click();
		await page.keyboard.press('ControlOrMeta+f');
	}
	const bar = page.getByRole('search', { name: 'Find in this note' });
	await expect(bar.getByLabel('Find', { exact: true })).toBeFocused();
	await page.keyboard.type('tide');
	await expect(bar.getByRole('status')).toHaveText('1 of 4 matches');
	await expect(page.locator('.found-mark')).toHaveCount(4);
	await bar.getByRole('button', { name: 'Whole words only' }).click();
	await expect(bar.getByRole('status')).toHaveText('1 of 3 matches');
	await bar.getByLabel('Replace with').fill('water');
	await bar.getByRole('button', { name: 'Replace all' }).click();
	await expect.poll(saved).toBe('# The water\n\nLow water, **high water** and tides.\n\nEnd');
	await bar.getByRole('button', { name: 'Close find' }).click();
	await expect(bar).toBeHidden();
	await expect(page.locator('.found-mark')).toHaveCount(0);
	await body(page).focus();
	await page.keyboard.press('ControlOrMeta+z');
	await expect.poll(saved).toBe(text);
});

test('what is under a heading folds away, stays so, and finding opens it', async ({
	page,
	isMobile
}) => {
	const text = '# One\n\nPebbles\n\n# Two\n\nEnd';
	const { saved } = await opened(page, text);
	const pebbles = body(page).getByText('Pebbles');
	await body(page).getByRole('heading', { name: 'One' }).hover();
	await page.getByRole('button', { name: 'Fold the text under this heading' }).first().click();
	await expect(pebbles).toBeHidden();
	await expect(body(page).getByText('End')).toBeVisible();
	await page.reload();
	await expect(body(page)).toContainText('End');
	await expect(pebbles).toBeHidden();
	await choose(page, 'Find and replace', isMobile);
	await expect(page.getByLabel('Find', { exact: true })).toBeFocused();
	await page.keyboard.type('pebb');
	await page.keyboard.press('Enter');
	await expect(pebbles).toBeVisible();
	expect(await saved()).toBe(text);
});

test('the reading view takes no typing until it is left', async ({ page, isMobile }) => {
	const { saved } = await opened(page, '- [ ] Pack\n\nEnd');
	await choose(page, 'Reading view', isMobile);
	const edit = page.getByRole('button', { name: 'Edit', exact: true });
	await expect(edit).toBeVisible();
	await expect(body(page)).toHaveAttribute('contenteditable', 'false');
	await body(page).getByRole('checkbox').click({ force: true });
	await page.reload();
	await expect(body(page)).toContainText('End');
	await expect(body(page)).toHaveAttribute('contenteditable', 'false');
	expect(await saved()).toBe('- [ ] Pack\n\nEnd');
	await edit.click();
	await expect(body(page)).toHaveAttribute('contenteditable', 'true');
});

test('focus mode leaves only the note, and the words are counted', async ({ page, isMobile }) => {
	await opened(page, 'One two three.\n\nEnd');
	await choose(page, 'Show the word count', isMobile);
	await page.keyboard.press('Escape');
	await expect(page.getByText('4 words, 15 letters')).toBeVisible();
	await choose(page, 'Focus mode', isMobile);
	const leave = page.getByRole('button', { name: 'Leave focus mode' });
	await expect(leave).toBeVisible();
	await expect(page.getByRole('button', { name: 'More for this note' })).toBeHidden();
	const box = (await page.locator('.leaf').boundingBox())!;
	expect([box.x, box.y, box.width]).toEqual([0, 0, page.viewportSize()!.width]);
	await page.keyboard.press('Escape');
	await expect(leave).toBeHidden();
	await expect(page.getByRole('button', { name: 'More for this note' })).toBeVisible();
});

test('resting on a link shows the start of its note', async ({ page, isMobile }) => {
	await opened(page, 'The [moon](MOON) does it.\n\nEnd');
	const link = body(page).getByRole('link', { name: 'moon' });
	const card = page.getByRole('group', { name: 'The start of Moon' });
	if (isMobile) {
		await link.tap();
		await expect(body(page)).toContainText('It pulls the water.');
		return expect(card).toBeHidden();
	}
	await link.hover();
	await expect(card).toContainText('It pulls the water.');
	await page.mouse.move(5, 5);
	await expect(card).toBeHidden();
	await link.click();
	await expect(body(page)).toContainText('It pulls the water.');
});

test('a colon and a word give an emoji', async ({ page }) => {
	const { saved } = await opened(page, 'End');
	await body(page).click();
	await page.keyboard.press('ControlOrMeta+End');
	await page.keyboard.type(' at 10:30 :tad');
	await expect(page.getByRole('listbox', { name: 'Emoji' })).toBeVisible();
	await page.keyboard.press('Enter');
	await page.keyboard.type(' :rocket:');
	await expect.poll(saved).toBe('End at 10:30 🎉 🚀');
});
