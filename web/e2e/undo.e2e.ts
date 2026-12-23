// Undo and redo in a note, in the real editor: all the way back and all the way forth, with
// somebody else writing in between, across a move of the note and a reload. The long
// random runs of the same are in src/lib/docs/undoRuns.spec.ts.
import { expect, test, type Page } from '@playwright/test';
import {
	apiCall,
	makeNote,
	makeSubnotebook,
	noteAt,
	noteText,
	OWNER,
	serverNote,
	synced
} from './helpers';

test.use({ storageState: OWNER });

async function open(page: Page, body?: string) {
	await page.goto('/');
	const ws: string = (await apiCall(page, 'POST', '/notebooks', { name: `Undo ${Date.now()}` }))
		.body.id;
	const home = await makeSubnotebook(page, ws, { name: 'Low Water' });
	const id = await makeNote(page, ws, { title: 'Tides', body, subnotebook_id: home.id });
	await page.goto(noteAt(ws, id));
	await expect(noteText(page)).toBeVisible();
	if (body) await expect(noteText(page)).toContainText(body.slice(0, 3));
	return { ws, id };
}
/** Each block of the text: what kind it is, and its words. */
const blocks = (page: Page) =>
	noteText(page).evaluate((el) =>
		[...el.children].map((c) => `${c.tagName} ${(c as HTMLElement).textContent}`)
	);
/** What is typed or done quickly is one step: this begins another. */
const pause = (page: Page) => page.waitForTimeout(600);
const undo = (page: Page) => page.keyboard.press('ControlOrMeta+z');
const redo = (page: Page) => page.keyboard.press('ControlOrMeta+Shift+z');

test('words undone to nothing and done again are where they were, with no line above', async ({
	page
}) => {
	const { ws, id } = await open(page);
	await noteText(page).click();
	await page.keyboard.type('Milk and eggs');
	const was = await blocks(page);
	await undo(page);
	await expect(noteText(page)).toHaveText('');
	// A click in the empty note, and an arrow key.
	await noteText(page).click();
	await page.keyboard.press('ArrowRight');
	await redo(page);
	await expect(noteText(page)).toHaveText('Milk and eggs');
	expect(await blocks(page)).toEqual(was);
	await synced(page);
	await expect.poll(async () => (await serverNote(page, ws, id)).body.trim()).toBe('Milk and eggs');
});

test('everything undone and everything done again gives the same note', async ({ page }) => {
	test.slow();
	await open(page);
	await noteText(page).click();
	const seen = [await blocks(page)];
	const step = async (run: () => Promise<unknown>) => {
		await pause(page);
		await run();
		seen.push(await blocks(page));
	};
	const { keyboard } = page;
	await step(() => keyboard.type('High water at nine'));
	await step(() => keyboard.press('Enter'));
	await step(() => keyboard.type('- rope'));
	await step(() => keyboard.press('Enter'));
	await step(() => keyboard.type('lamp oil'));
	await step(async () => {
		for (let i = 0; i < 4; i++) await keyboard.press('Backspace');
	});
	await step(() => keyboard.press('Enter'));
	await step(() => keyboard.press('Enter'));
	await step(() => keyboard.type('## Boats'));
	await step(() => keyboard.press('Home'));
	await step(() => keyboard.type('Two '));
	await step(() => keyboard.press('ControlOrMeta+b'));
	const whole = seen.at(-1)!;
	expect(whole.join('\n')).toContain('H2 Two Boats');

	const first = seen[0];
	for (let turn = 0; turn < 2; turn++) {
		for (let i = 0; i < 40; i++) await undo(page);
		await expect.poll(() => blocks(page)).toEqual(first);
		for (let i = 0; i < 40; i++) await redo(page);
		await expect.poll(() => blocks(page)).toEqual(whole);
	}
});

test('a word taken out comes back in its line, though somebody made that a heading meanwhile', async ({
	page,
	browser
}) => {
	const { ws, id } = await open(page, 'hello cruel world\n\nThe end.');
	const other = await browser.newContext({ storageState: OWNER });
	const dana = await other.newPage();
	await dana.goto(noteAt(ws, id));
	await expect(noteText(dana)).toContainText('The end.');

	await noteText(page).locator('p').first().click();
	// The editor reads a selection made by keys a moment after them.
	const key = async (name: string, times = 1) => {
		for (let i = 0; i < times; i++) await page.keyboard.press(name);
		await page.waitForTimeout(80);
	};
	await key('Home');
	await key('ArrowRight', 6);
	await key('Shift+ArrowRight', 6);
	await key('Backspace');
	await expect(noteText(dana).locator('p').first()).toHaveText('hello world');

	await noteText(dana).locator('p').first().click();
	await dana.keyboard.press('Home');
	await dana.keyboard.type('## ');
	await expect(noteText(page).locator('h2')).toHaveText('hello world');

	await undo(page);
	for (const p of [page, dana])
		await expect.poll(() => blocks(p)).toEqual(['H2 hello cruel world', 'P The end.']);
	await redo(page);
	for (const p of [page, dana])
		await expect.poll(() => blocks(p)).toEqual(['H2 hello world', 'P The end.']);

	// What the other writes in a list stays, though the one who made the list undoes that.
	await noteText(page).locator('p').last().click();
	await page.keyboard.press('Home');
	await pause(page);
	await page.keyboard.type('- ');
	await expect(noteText(dana).locator('li')).toHaveText('The end.');
	await noteText(dana).locator('li').click();
	await dana.keyboard.press('End');
	await dana.keyboard.type(' Not yet.');
	await expect(noteText(page).locator('li')).toHaveText('The end. Not yet.');
	await undo(page);
	await undo(page);
	await expect
		.poll(async () => (await blocks(page)).join() === (await blocks(dana)).join())
		.toBe(true);
	for (const p of [page, dana]) {
		const text = (await blocks(p)).join('\n');
		expect(text.match(/Not yet\./g)).toHaveLength(1);
		expect(text.match(/The end/g)).toHaveLength(1);
	}
	await other.close();
});

test('a step is undone after the note has been moved, and after a reload nothing is', async ({
	page
}) => {
	const { ws, id } = await open(page, 'First.');
	const to = await makeSubnotebook(page, ws, { name: 'High Water', sort_key: 'a1' });
	await noteText(page).click();
	await page.keyboard.press('ControlOrMeta+End');
	await page.keyboard.type(' Second.');
	await expect(noteText(page)).toHaveText('First. Second.');
	await synced(page);

	const moved = await apiCall(page, 'PATCH', `/notebooks/${ws}/notes/${id}`, {
		subnotebook_id: to.id
	});
	expect(moved.status).toBeLessThan(300);
	await expect(page.getByText('"Tides" was moved to High Water').first()).toBeAttached();
	await pause(page);
	await page.keyboard.type(' Third.');
	await undo(page);
	await expect(noteText(page)).toHaveText('First. Second.');
	await undo(page);
	await expect(noteText(page)).toHaveText('First.');
	await redo(page);
	await redo(page);
	await expect(noteText(page)).toHaveText('First. Second. Third.');
	await synced(page);
	expect((await serverNote(page, ws, id)).subnotebook_id).toBe(to.id);

	await page.reload();
	await page.getByRole('link', { name: 'Go to it' }).click();
	await expect(noteText(page)).toHaveText('First. Second. Third.');
	await noteText(page).click();
	await undo(page);
	await page.waitForTimeout(300);
	await expect(noteText(page)).toHaveText('First. Second. Third.');
});
