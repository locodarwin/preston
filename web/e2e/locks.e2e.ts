import { expect, test, type Page } from '@playwright/test';
import { axe } from './axe';
import { noteTitle, apiCall, openNote, OWNER, noteAt, synced } from './helpers';

test.use({ storageState: OWNER });
test.skip(({ isMobile }) => isMobile, 'phone.e2e.ts measures a locked note on a phone');

/** A notebook of its own, with a note open and some words typed on it. */
async function seed(page: Page, title: string, words: string) {
	await page.setViewportSize({ width: 1600, height: 900 });
	await page.goto('/');
	const ws: string = (await apiCall(page, 'POST', '/notebooks', { name: `Locks ${Date.now()}` }))
		.body.id;
	const id = await openNote(page, ws, { title });
	await body(page).click();
	await page.keyboard.type(words);
	await expect(body(page)).toContainText(words);
	// On the server before another device opens it.
	await expect
		.poll(async () => (await apiCall(page, 'GET', `/notebooks/${ws}/notes/${id}`)).body.body)
		.toBe(words);
	return { ws, id };
}

const body = (page: Page) => page.getByLabel('Note', { exact: true });
const tree = (page: Page) => page.getByRole('tree', { name: 'Notes' }).first();
const lockButton = (page: Page) => page.getByRole('button', { name: 'Lock this note' });
const lockedLine = (page: Page) => page.getByText(/^Locked by .+, /);

test('a note locks from its toolbar and its menu, and nothing changes it until unlocked', async ({
	page
}) => {
	const { ws, id } = await seed(page, 'Opening hours', 'Monday to Friday, 8 to 4.');

	// The toolbar's button, right after Markdown, says what it does.
	await expect(lockButton(page)).toHaveAttribute('aria-pressed', 'false');
	await expect(lockButton(page)).toHaveAttribute('title', 'Lock this note');
	await lockButton(page).click();
	await expect(lockButton(page)).toHaveAttribute('aria-pressed', 'true');
	await expect(lockButton(page)).toHaveAttribute('title', 'Unlock this note');
	await expect(lockedLine(page)).toBeVisible();

	// The note reads as it is, and nothing on it can be changed.
	await expect(body(page)).toHaveAttribute('aria-readonly', 'true');
	await expect(body(page)).toContainText('Monday to Friday');
	await expect(noteTitle(page)).toHaveJSProperty('readOnly', true);
	await page.getByRole('button', { name: 'Markdown' }).click();
	await expect(page.getByLabel('Note as Markdown')).toHaveJSProperty('readOnly', true);
	await page.getByRole('button', { name: 'Markdown' }).click();
	await page.getByRole('button', { name: /^Comments on this note/ }).click();
	await expect(
		page.getByText('This note is locked, so it takes no comments until it is unlocked.')
	).toBeVisible();
	await expect(page.getByRole('button', { name: 'Comment on the note' })).toHaveCount(0);
	await page.getByRole('button', { name: 'More for this note' }).click();
	await expect(page.getByRole('button', { name: 'Move to the trash' })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Font and size' })).toHaveCount(0);
	await expect(page.getByText('This note is locked. Unlock it to delete it.')).toBeVisible();
	await page.keyboard.press('Escape');
	await axe(page);

	// The tree marks it, and moving it with the keys says why it stays.
	const locked = tree(page).getByRole('treeitem', { name: 'Opening hours, locked' });
	await locked.focus();
	await page.keyboard.press('Alt+ArrowRight');
	await expect(
		page.getByText('This note is locked. Unlock it to move it.').filter({ visible: true })
	).toBeVisible();

	// The server refuses it too, in the same words.
	const rename = await apiCall(page, 'PATCH', `/notebooks/${ws}/notes/${id}`, { title: 'Hours' });
	expect(rename.status).toBe(409);
	expect(rename.body.message).toBe('This note is locked. Unlock it to change it.');
	expect((await apiCall(page, 'DELETE', `/notebooks/${ws}/notes/${id}`)).status).toBe(409);

	// Its right-click menu: Rename and Move to the trash say why, and Unlock unlocks it.
	await locked.click({ button: 'right' });
	const menu = page.getByRole('menu', { name: 'Opening hours, note actions' });
	await expect(menu.getByRole('menuitem', { name: 'Rename' })).toHaveAttribute(
		'aria-disabled',
		'true'
	);
	await expect(menu.getByRole('menuitem', { name: 'Rename' })).toHaveAccessibleDescription(
		'This note is locked. Unlock it to rename it.'
	);
	await expect(menu.getByRole('menuitem', { name: 'Move to the trash' })).toHaveAttribute(
		'aria-disabled',
		'true'
	);
	await menu.getByRole('menuitem', { name: 'Unlock' }).click();
	await expect(lockButton(page)).toHaveAttribute('aria-pressed', 'false');
	await expect(lockedLine(page)).toHaveCount(0);
	await expect(body(page)).toHaveAttribute('contenteditable', 'true');
	await expect(page.getByRole('button', { name: 'Comment on the note' })).toBeVisible();

	// And Lock there locks it again.
	const open = tree(page).getByRole('treeitem', { name: 'Opening hours', exact: true });
	await open.click({ button: 'right' });
	await page
		.getByRole('menu', { name: 'Opening hours, note actions' })
		.getByRole('menuitem', { name: 'Lock' })
		.click();
	await expect(lockButton(page)).toHaveAttribute('aria-pressed', 'true');

	// The history says who locked and unlocked it.
	await synced(page);
	await page.getByRole('button', { name: 'More for this note' }).click();
	await page.getByRole('button', { name: 'History' }).click();
	const history = page.getByRole('dialog', { name: 'History of Opening hours' });
	await expect(history.getByText(/^Locked by /)).toHaveCount(2);
	await expect(history.getByText(/^Unlocked by /)).toHaveCount(1);
	await history.getByRole('button', { name: 'Close' }).click();

	// A note under it may still be added under it.
	await page.getByRole('button', { name: 'More for this note' }).click();
	await page.getByRole('button', { name: 'New note under this one' }).click();
	const making = page.getByRole('dialog', { name: 'New note' });
	await making.getByLabel('Title').fill('Holidays');
	await making.getByRole('button', { name: 'Create note' }).click();
	await expect(tree(page).getByRole('treeitem', { name: 'Holidays', exact: true })).toBeVisible();

	// Locked in turn, it keeps its parent where it is, unlocked or not.
	await lockButton(page).click();
	await expect(lockedLine(page)).toBeVisible();
	await locked.click();
	await lockButton(page).click();
	await expect(lockButton(page)).toHaveAttribute('aria-pressed', 'false');
	await page.getByRole('button', { name: 'More for this note' }).click();
	await expect(
		page.getByText('The note "Holidays" under this one is locked. Unlock it to delete this one.')
	).toBeVisible();
	await page.keyboard.press('Escape');
});

test('another device sees a lock at once, and typing that crossed it is kept', async ({
	page,
	browser
}) => {
	const { ws, id } = await seed(page, 'Roast log', 'Batch one.');
	const other = await browser.newContext({ storageState: OWNER });
	const laptop = await other.newPage();
	await laptop.setViewportSize({ width: 1600, height: 900 });
	await laptop.goto(noteAt(ws, id));
	await expect(body(laptop)).toContainText('Batch one.');

	// Live: the lock reaches the other device without a reload, and so does unlocking.
	await lockButton(page).click();
	await expect(lockedLine(laptop)).toBeVisible();
	await expect(body(laptop)).toHaveAttribute('aria-readonly', 'true');
	await lockButton(page).click();
	await expect(lockedLine(laptop)).toHaveCount(0);
	await expect(body(laptop)).toHaveAttribute('contenteditable', 'true');

	// The laptop types offline while the note is locked elsewhere.
	await other.setOffline(true);
	await laptop.evaluate(() => window.dispatchEvent(new Event('offline')));
	await body(laptop).click();
	await laptop.keyboard.press('Control+End');
	await laptop.keyboard.type(' Batch two, offline.');
	await expect(body(laptop)).toContainText('Batch two, offline.');
	await lockButton(page).click();
	await expect(lockedLine(page)).toBeVisible();

	// Back online, its typing is refused and taken back, and kept in Recovered text.
	await other.setOffline(false);
	await laptop.evaluate(() => window.dispatchEvent(new Event('online')));
	await expect(
		laptop.getByText(/^A change could not be saved\. This note is locked\./)
	).toBeVisible({ timeout: 15_000 });
	await expect(lockedLine(laptop)).toBeVisible();
	await expect(body(laptop)).not.toContainText('Batch two');
	await expect(body(page)).not.toContainText('Batch two');
	await laptop.getByRole('button', { name: 'Show', exact: true }).click();
	await expect(laptop.getByRole('article', { name: 'Roast log' })).toContainText(
		'Batch two, offline.'
	);
	await other.close();
});

test('typing in two windows that crossed a lock is taken back in both, and kept once', async ({
	page,
	browser
}) => {
	const { ws, id } = await seed(page, 'Tide table', 'High at six.');
	const other = await browser.newContext({ storageState: OWNER });
	const [left, right] = [await other.newPage(), await other.newPage()];
	const online = async (on: boolean) => {
		await other.setOffline(!on);
		for (const w of [left, right])
			await w.evaluate((on) => window.dispatchEvent(new Event(on ? 'online' : 'offline')), on);
	};
	const type = async (w: Page, words: string) => {
		await body(w).click();
		await w.keyboard.press('Control+End');
		await w.keyboard.type(words);
		// Until it is kept on the device.
		await w.waitForTimeout(700);
	};
	for (const w of [left, right]) {
		await w.setViewportSize({ width: 1600, height: 900 });
		await w.goto(noteAt(ws, id));
		await expect(body(w)).toHaveText('High at six.');
		await synced(w);
	}
	await online(false);
	await type(right, ' Low at noon.');
	await type(left, ' Wind from the west.');
	await lockButton(page).click();
	await expect(lockedLine(page)).toBeVisible();
	await synced(page);
	await online(true);
	for (const w of [left, right]) {
		await expect(lockedLine(w)).toBeVisible({ timeout: 15_000 });
		await expect(body(w)).toHaveText('High at six.');
		await synced(w);
	}
	await right.reload();
	await expect(body(right)).toHaveText('High at six.');

	// Unlocked, both can write in it again, and nothing of theirs is refused.
	await lockButton(page).click();
	for (const w of [right, left]) await expect(lockedLine(w)).toHaveCount(0);
	await type(right, ' Slack at three.');
	await expect(body(left)).toHaveText('High at six. Slack at three.');
	await type(left, ' Calm.');
	await expect
		.poll(async () => (await apiCall(page, 'GET', `/notebooks/${ws}/notes/${id}`)).body.body, {
			timeout: 15_000
		})
		.toBe('High at six. Slack at three. Calm.');

	await right.goto('/recovered');
	const kept = right.getByRole('article', { name: 'Tide table' });
	await expect(kept).toHaveCount(1);
	const words = await kept.innerText();
	for (const w of ['Low at noon.', 'Wind from the west.']) expect(words.split(w)).toHaveLength(2);
	for (const w of ['Slack at three.', 'Calm.']) expect(words).not.toContain(w);
	await other.close();
});

/** Selects some words of the note by searching for them, as a drag would. */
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

test('a locked note shows its comments on their words, and a thread goes to them', async ({
	page
}) => {
	const { ws, id } = await seed(page, 'Cupping notes', 'First cup.');
	// A long note, so the words commented on start out of view.
	await page.getByRole('button', { name: 'Markdown' }).click();
	const filler = Array.from({ length: 60 }, (_, i) => `Cup ${i + 1} was even.`).join('\n\n');
	await page.getByLabel('Note as Markdown').fill(`${filler}\n\nThe washed lot tasted of jasmine.`);
	await page.getByRole('button', { name: 'Markdown' }).click();
	await expect(body(page)).toContainText('tasted of jasmine');

	const words = 'tasted of jasmine';
	const formatting = page.getByRole('toolbar', { name: 'Formatting' });
	await expect(async () => {
		await select(page, words);
		await expect(formatting.getByRole('button', { name: 'Comment' })).toBeVisible({
			timeout: 1000
		});
	}).toPass();
	await formatting.getByRole('button', { name: 'Comment' }).click();
	await page.getByLabel('Your comment on the selected words').fill('Brew it again?');
	await page
		.getByRole('form', { name: 'New comment' })
		.getByRole('button', { name: 'Comment' })
		.click();
	const thread = page.getByRole('article', { name: `Comments on: ${words}` });
	await expect(thread).toContainText('Brew it again?');
	await expect
		.poll(async () => (await apiCall(page, 'GET', `/notebooks/${ws}/notes/${id}`)).body.body)
		.toContain(words);

	await lockButton(page).click();
	await expect(lockedLine(page)).toBeVisible();
	// The lock on the server, as it stands from here on.
	const server = async () => (await apiCall(page, 'GET', `/notebooks/${ws}/notes/${id}`)).body;
	await expect.poll(async () => (await server()).locked_by).not.toBeNull();
	const before = (await server()).updated_at;

	// Drawn on the locked note, from the device's copy after a reload too.
	await page.reload();
	await expect(body(page)).toHaveAttribute('aria-readonly', 'true');
	const mark = page.locator('.notes .doc-body .comment-mark');
	await expect(mark).toHaveText(words);
	await expect(formatting).toHaveCount(0);
	await noteTitle(page).scrollIntoViewIfNeeded();
	await expect(mark).not.toBeInViewport();

	// The thread in the panel goes to its words and marks them.
	const panelButton = page.getByRole('button', { name: /^Comments on this note/ });
	if (!(await thread.isVisible())) await panelButton.click();
	await thread.getByRole('button', { name: words }).click();
	await expect(mark).toBeInViewport();
	await expect(mark).toHaveClass(/active/);

	// Clicking the words picks the thread, and still no thread can be begun.
	await noteTitle(page).scrollIntoViewIfNeeded();
	await mark.click();
	await expect(mark).toHaveClass(/active/);
	await select(page, 'Cup 3 was even');
	await expect(formatting).toHaveCount(0);
	await expect(page.getByRole('form', { name: 'New comment' })).toHaveCount(0);

	// Nothing was written to the note while it was shown.
	await page.waitForTimeout(1500);
	expect((await server()).updated_at).toBe(before);
	await expect(page.getByText(/could not be saved\./)).toHaveCount(0);
});
