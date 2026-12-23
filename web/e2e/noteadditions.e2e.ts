import { expect, test, type Locator, type Page } from '@playwright/test';
import { axe } from './axe';
import { apiCall, newMember, openNote, OWNER, pageAt, SIGNED_OUT } from './helpers';

test.use({ storageState: OWNER });

async function seed(page: Page, width = 1600) {
	await page.setViewportSize({ width, height: 900 });
	await page.goto('/');
	const ws: string = (await apiCall(page, 'POST', '/notebooks', { name: `Notes ${Date.now()}` }))
		.body.id;
	await openNote(page, ws);
	const body = page.getByLabel('Note', { exact: true });
	await body.click();
	await page.keyboard.type('We roast on Tuesdays and Fridays for wholesale.');
	await expect(body).toContainText('Fridays');
	return { ws, body };
}

/** Selects some words of the page by searching for them, as a drag would. */
async function select(page: Page, words: string) {
	await page.evaluate((w) => {
		const root = document.querySelector('.notes .doc-body')!;
		const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		for (let n = walk.nextNode(); n; n = walk.nextNode()) {
			const at = (n.textContent ?? '').indexOf(w);
			if (at < 0) continue;
			const range = document.createRange();
			range.setStart(n, at);
			range.setEnd(n, at + w.length);
			const s = getSelection()!;
			s.removeAllRanges();
			s.addRange(range);
			return;
		}
		throw new Error(`no such words: ${w}`);
	}, words);
}

const mark = (page: Page) => page.locator('.notes .doc-body .comment-mark');
const card = (page: Page, words: string) =>
	page.getByRole('article', { name: `Comments on: ${words}` });

async function comment(page: Page, words: string, text: string) {
	const button = page
		.getByRole('toolbar', { name: 'Formatting' })
		.getByRole('button', { name: 'Comment' });
	// Right after typing the editor may not have taken a selection made from outside it.
	await expect(async () => {
		await select(page, words);
		await expect(button).toBeVisible({ timeout: 1000 });
	}).toPass();
	await button.click();
	const box = page.getByLabel('Your comment on the selected words');
	await expect(box).toBeFocused();
	await box.fill(text);
	await page
		.getByRole('form', { name: 'New comment' })
		.getByRole('button', { name: 'Comment' })
		.click();
	await expect(card(page, words)).toContainText(text);
}

test.describe('comments pinned to text', () => {
	test.skip(({ isMobile }) => isMobile, 'phones have their own test below');

	test('a thread is pinned, follows the text, resolves and reopens', async ({ page }) => {
		const { body } = await seed(page);
		await comment(page, 'Tuesdays and Fridays', 'Thursdays over the holidays?');

		await expect(mark(page)).toHaveText('Tuesdays and Fridays');
		// The highlight is only drawn: the Markdown has none of it.
		await page.getByRole('button', { name: 'Markdown', exact: true }).click();
		await expect(page.getByLabel('Note as Markdown')).toHaveValue(
			'We roast on Tuesdays and Fridays for wholesale.'
		);
		await page.getByRole('button', { name: 'Markdown', exact: true }).click();

		// Typing before the words moves the highlight with them. Leaving the
		// Markdown view draws the editor again: wait until it has the caret.
		await body.click();
		await expect(body).toBeFocused();
		await page.keyboard.press('ControlOrMeta+Home');
		await page.keyboard.type('Note: ');
		await expect(body).toContainText('Note: We roast');
		// At once, not only once the edit has been sent.
		await expect(mark(page)).toHaveText('Tuesdays and Fridays', { timeout: 300 });

		// It is still there after a reload, from the device's copy.
		await page.reload();
		await expect(mark(page)).toHaveText('Tuesdays and Fridays');

		await mark(page).click();
		const thread = card(page, 'Tuesdays and Fridays');
		await expect(mark(page)).toHaveClass(/active/);
		const reply = thread.getByRole('textbox');
		await reply.fill('Yes, until New Year.');
		await thread.getByRole('button', { name: 'Reply' }).click();
		await expect(thread).toContainText('Yes, until New Year.');

		await thread.getByRole('button', { name: 'Resolve' }).click();
		await expect(mark(page)).toHaveCount(0);
		await expect(page.getByRole('heading', { name: 'Resolved' })).toBeVisible();
		await thread.getByRole('button', { name: 'Reopen' }).click();
		await expect(mark(page)).toHaveText('Tuesdays and Fridays');
	});

	test('deleted words leave the thread, saying so', async ({ page }) => {
		const { body } = await seed(page);
		await comment(page, 'for wholesale', 'Retail too?');
		await body.click();
		await page.keyboard.press('ControlOrMeta+a');
		await page.keyboard.press('Delete');
		await expect(mark(page)).toHaveCount(0, { timeout: 300 });
		await page.keyboard.type('Nothing about it now.');
		await expect(card(page, 'for wholesale')).toContainText('The text this was on was removed.');
	});

	test('an address of this Preston in a comment opens in the app', async ({ page }) => {
		await seed(page);
		const origin = new URL(page.url()).origin;
		await comment(page, 'Tuesdays and Fridays', `Listed at ${origin}/archive`);
		const link = card(page, 'Tuesdays and Fridays').getByRole('link', {
			name: `${origin}/archive`
		});
		await expect(link).not.toHaveAttribute('target');
		await link.click();
		await expect(page).toHaveURL(`${origin}/archive`);
		await expect(page.getByRole('heading', { level: 1, name: 'Archive' })).toBeVisible();
		expect(page.context().pages()).toHaveLength(1);
	});

	test('with no room beside the page, comments open over its edge', async ({ page }) => {
		await seed(page, 1100);
		await page.getByRole('button', { name: /^Comments on this page/ }).click();
		await expect(page.getByRole('group', { name: 'Comments' })).toBeVisible();
		await page.getByRole('button', { name: 'Close comments' }).click();
		await expect(page.getByRole('group', { name: 'Comments' })).toHaveCount(0);
	});

	test('the panel passes the accessibility checks', async ({ page }) => {
		await seed(page);
		await comment(page, 'Tuesdays and Fridays', 'Thursdays?');
		await axe(page);
	});

	test("the panel's contents fill it however wide it is dragged", async ({ page }) => {
		const { body } = await seed(page, 1900);
		await body.click();
		await page.keyboard.press('ControlOrMeta+End');
		await page.keyboard.type('\n## Roasting days\nSee above.');
		await comment(page, 'Tuesdays and Fridays', 'Thursdays over the holidays?');
		const side = page.getByRole('group', { name: 'Beside the note' });
		const edge = page.getByRole('separator', { name: 'Resize the note' });

		// How far the body's edges are from the panel's, and what is in it from
		// the body's inside edge, scroll bar and padding aside.
		const gaps = (what: Locator) =>
			what.evaluate((el) => {
				// The panel inside its border.
				const side = el.closest('.side')!;
				const box = side.getBoundingClientRect();
				const panel = {
					left: box.left + side.clientLeft,
					right: box.left + side.clientLeft + side.clientWidth,
					width: side.clientWidth
				};
				const body = el.closest('.sidebody')!;
				const b = body.getBoundingClientRect();
				const inside =
					b.left +
					body.clientLeft +
					body.clientWidth -
					parseFloat(getComputedStyle(body).paddingRight);
				const r = el.getBoundingClientRect();
				return {
					body: Math.round(Math.abs(panel.right - b.right) + Math.abs(panel.left - b.left)),
					content: Math.round(Math.abs(inside - r.right)),
					width: Math.round(panel.width)
				};
			});
		const contents = side.getByRole('navigation', { name: 'Contents' });
		const pages = side.getByRole('tree', { name: 'Notes' });
		const thread = card(page, 'Tuesdays and Fridays');

		let narrow = 0;
		for (const widen of [false, true]) {
			if (widen) {
				// The page as narrow as it goes gives the panel the most room.
				await edge.focus();
				await page.keyboard.press('Home');
			}
			await side.getByRole('button', { name: /^Comments/ }).click();
			await expect(thread).toBeVisible();
			const c = await gaps(thread);
			expect(c.body, 'the body meets the panel').toBe(0);
			expect(c.content, 'the thread fills the body').toBeLessThanOrEqual(1);
			if (widen) expect(c.width).toBeGreaterThan(narrow + 300);
			narrow = c.width;
			await side.getByRole('button', { name: 'Contents', exact: true }).click();
			expect(await gaps(contents)).toMatchObject({ body: 0, content: 0 });
			await side.getByRole('button', { name: 'Notes', exact: true }).click();
			expect(await gaps(pages)).toMatchObject({ body: 0, content: 0 });
		}
		await axe(page);

		// Over the note's edge, with no room beside it, the same.
		await page.setViewportSize({ width: 1100, height: 900 });
		await page.getByRole('button', { name: /^Comments on this page/ }).click();
		const over = page.getByRole('group', { name: 'Comments' });
		await expect(over).toBeVisible();
		const o = await gaps(over.getByRole('article', { name: 'Comments on: Tuesdays and Fridays' }));
		expect(o.body).toBe(0);
		expect(o.content).toBeLessThanOrEqual(1);
	});

	test('the person in the thread is told, and the link opens it', async ({ browser, page }) => {
		const other = await newMember(page, () => browser.newContext(SIGNED_OUT), 'Kit');
		const ws = other.notebook.id;
		const id = await openNote(page, ws);
		const body = page.getByLabel('Note', { exact: true });
		await body.click();
		await page.keyboard.type('We roast on Tuesdays and Fridays for wholesale.');

		await other.page.goto(pageAt(ws, id));
		await expect(other.page.getByLabel('Note', { exact: true })).toContainText('Fridays');
		await comment(other.page, 'Tuesdays and Fridays', 'Thursdays?');

		const thread = card(page, 'Tuesdays and Fridays');
		await page.getByRole('button', { name: /^Comments on this page/ }).click();
		await thread.click();
		await thread.getByRole('textbox').fill('Yes.');
		await thread.getByRole('button', { name: 'Reply' }).click();

		const kinds = async () =>
			(await apiCall(other.page, 'GET', '/me/notifications')).body.items as {
				kind: string;
				url: string;
			}[];
		await expect.poll(async () => (await kinds()).map((n) => n.kind)).toContain('note_comment');
		const told = (await kinds()).find((n) => n.kind === 'note_comment')!;
		expect(told.url).toContain('thread=');
		await other.page.goto(told.url);
		await expect(card(other.page, 'Tuesdays and Fridays').getByRole('textbox')).toBeVisible();
	});

	test('a comment takes Markdown, a mention and a checklist', async ({ browser, page }) => {
		const other = await newMember(page, () => browser.newContext(SIGNED_OUT), 'Wren');
		const ws = other.notebook.id;
		const id = await openNote(page, ws);
		const body = page.getByLabel('Note', { exact: true });
		await body.click();
		await page.keyboard.type('We roast on Tuesdays and Fridays for wholesale.');
		await expect(body).toContainText('Fridays');

		const button = page
			.getByRole('toolbar', { name: 'Formatting' })
			.getByRole('button', { name: 'Comment' });
		await expect(async () => {
			await select(page, 'Tuesdays and Fridays');
			await expect(button).toBeVisible({ timeout: 1000 });
		}).toPass();
		await button.click();
		const box = page.getByLabel('Your comment on the selected words');
		await expect(box).toBeFocused();
		// Typed as Markdown, it turns into what it makes, as on a page.
		await page.keyboard.type('**Soon** please, @Wr');
		await expect(page.getByRole('listbox', { name: 'People to mention' })).toBeVisible();
		await page.keyboard.press('Enter');
		await page.keyboard.press('Enter');
		await page.keyboard.type('[ ] Order beans');
		await page.keyboard.press('ControlOrMeta+Enter');

		const thread = card(page, 'Tuesdays and Fridays');
		await expect(thread.locator('strong', { hasText: 'Soon' })).toBeVisible();
		await expect(thread.locator('.mention')).toHaveText('@Wren');
		// The author ticks their own box, right where it shows.
		const tick = thread.getByRole('checkbox', { name: 'Order beans' });
		await expect(tick).toBeEnabled();
		await tick.check();
		await expect(tick).toBeChecked();

		// Wren is told, the words without their marks.
		const told = async () =>
			(await apiCall(other.page, 'GET', '/me/notifications')).body.items as {
				kind: string;
				body: string;
			}[];
		await expect.poll(async () => (await told()).map((n) => n.kind)).toContain('mention');
		const n = (await told()).find((n) => n.kind === 'mention')!;
		expect(n.body).toContain('Soon please, @Wren');
		expect(n.body).not.toContain('**');

		// Wren sees the box, and may not tick it.
		await other.page.goto(pageAt(ws, id));
		await other.page.getByRole('button', { name: /^Comments on this page/ }).click();
		await expect(
			card(other.page, 'Tuesdays and Fridays').getByRole('checkbox', { name: 'Order beans' })
		).toBeDisabled();
	});

	test('a comment on the whole page, from its button and from the key', async ({ page }) => {
		const { body } = await seed(page);
		const panel = page.getByRole('group', { name: 'Beside the note' });
		await page.getByRole('button', { name: /^Comments on this page/ }).click();
		const start = panel.getByRole('button', { name: 'Comment on the note' });
		await expect(start).toHaveAttribute('title', /whole page/);
		await start.click();
		const box = page.getByLabel('Your comment on the note');
		await expect(box).toBeFocused();
		// Cancel goes back to the button that opened the box.
		await panel.getByRole('button', { name: 'Cancel' }).click();
		await expect(box).toHaveCount(0);
		await expect(start).toBeFocused();
		await start.press('Enter');
		await expect(box).toBeFocused();
		await page.keyboard.type('Is this still how we work?');
		await page.keyboard.press('ControlOrMeta+Enter');
		const whole = page.getByRole('article', { name: 'Comments on the note' });
		await expect(whole).toContainText('Is this still how we work?');
		// Sent, focus goes to the new thread.
		await expect(whole.getByRole('button', { name: 'On the whole note' })).toBeFocused();
		await expect(mark(page)).toHaveCount(0);

		// The key, with nothing selected, does the same from the text, and Escape goes back there.
		await body.click();
		await page.keyboard.press('ControlOrMeta+End');
		await page.keyboard.press('ControlOrMeta+Shift+m');
		await expect(box).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(box).toHaveCount(0);
		await expect(body).toBeFocused();

		// With words selected, it comments on them, with either key.
		for (const key of ['ControlOrMeta+Shift+m', 'Control+Alt+m']) {
			await expect(async () => {
				await body.click();
				await select(page, 'Tuesdays and Fridays');
				await page.keyboard.press(key);
				await expect(page.getByLabel('Your comment on the selected words')).toBeFocused({
					timeout: 1000
				});
			}).toPass();
			await page.keyboard.press('Escape');
		}
		await expect(async () => {
			await body.click();
			await select(page, 'Tuesdays and Fridays');
			await page.keyboard.press('ControlOrMeta+Shift+m');
			await expect(page.getByLabel('Your comment on the selected words')).toBeFocused({
				timeout: 1000
			});
		}).toPass();
		await page.keyboard.type('Thursdays?');
		await page.keyboard.press('ControlOrMeta+Enter');
		await expect(card(page, 'Tuesdays and Fridays')).toContainText('Thursdays?');
		await expect(
			card(page, 'Tuesdays and Fridays').getByRole('button', { name: 'Tuesdays and Fridays' })
		).toBeFocused();
		// The thread on the whole page stays first.
		await expect(panel.getByRole('article').first()).toHaveAccessibleName('Comments on the note');

		// It resolves like any other, and the note's menu offers one too.
		await whole.getByRole('button', { name: 'On the whole note' }).click();
		await whole.getByRole('button', { name: 'Resolve' }).click();
		await expect(page.getByRole('heading', { name: 'Resolved' })).toBeVisible();
		await page.getByRole('button', { name: 'More for this note' }).click();
		await page
			.locator('.menu:popover-open')
			.getByRole('button', { name: 'Comment on the note' })
			.click();
		await expect(box).toBeFocused();
		await axe(page);
	});
});

test('on a phone, comments open in a sheet', async ({ page, isMobile }) => {
	test.skip(!isMobile, 'for phones');
	await page.goto('/');
	const ws: string = (await apiCall(page, 'POST', '/notebooks', { name: `Phone ${Date.now()}` }))
		.body.id;
	await openNote(page, ws);
	await page.getByRole('button', { name: /^Comments on this page/ }).click();
	const sheet = page.getByRole('dialog', { name: 'Comments' });
	await expect(sheet).toContainText('Nothing to discuss yet');
	await sheet.getByRole('button', { name: 'Close' }).click();
	await expect(sheet).toHaveCount(0);
});

test('what was typed survives a reload straight after it', async ({ page }) => {
	const { body } = await seed(page);
	await body.click();
	await page.keyboard.press('ControlOrMeta+End');
	await page.keyboard.type(' Typed just now.');
	await page.reload();
	await expect(page.getByLabel('Note', { exact: true })).toContainText('Typed just now.');
});
