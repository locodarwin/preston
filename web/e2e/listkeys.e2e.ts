// Backspace after a list and Delete before one, in a browser, as a computer sends them and
// as a phone's keyboard does: that one changes the page itself, and says nothing of a key.
// What the lines become in every kind of list is in src/lib/docs/listJoin.spec.ts.
import { expect, test, type Page } from './test';
import { makeNote, newOwner, noteAt, noteText, serverNote, SIGNED_OUT } from './helpers';

test.use(SIGNED_OUT);

const LIST = '- Harbor\n  - Boats\n\n  Nets';
/** The lines there are, those of an item with a dash for each list they are in. */
const lines = (page: Page) =>
	noteText(page).evaluate((el) =>
		[...el.querySelectorAll('p')].map((p) => {
			let deep = '';
			for (let up = p.closest('li'); up && el.contains(up); up = up.parentElement!.closest('li'))
				deep += '-';
			return deep + p.textContent!.replaceAll('\u2060', '');
		})
	);
/** Puts the cursor at an edge of a line with a click there, and waits for the editor to have it. */
async function edge(page: Page, line: string, end: boolean) {
	const p = noteText(page).getByText(line, { exact: true });
	const box = await p.evaluate((el) => {
		el.scrollIntoView({ block: 'center' });
		const range = document.createRange();
		range.selectNodeContents(el);
		const { left, right, top, height } = range.getBoundingClientRect();
		return { left, right, y: top + height / 2 };
	});
	await page.mouse.click(end ? box.right - 1 : box.left + 1, box.y);
	await page.waitForTimeout(200);
}

for (const how of ['a key', 'no key said'] as const) {
	const back = (page: Page) =>
		how === 'a key'
			? page.keyboard.press('Backspace')
			: page.evaluate(() => void document.execCommand('delete'));

	test(`the line after a list joins its last line: ${how}`, async ({ browser }) => {
		const { page, notebook } = await newOwner(browser, 'Lena');
		const body = `Tide\n\n${LIST}\n\nFish\n\nEnd`;
		const id = await makeNote(page, notebook.id, { title: 'Shells', body });
		await page.goto(noteAt(notebook.id, id));
		await expect(noteText(page)).toContainText('End');
		const was = ['Tide', '-Harbor', '--Boats', '-Nets', 'Fish', 'End'];
		expect(await lines(page)).toEqual(was);
		await edge(page, 'Fish', false);
		await back(page);
		await expect
			.poll(() => lines(page))
			.toEqual(['Tide', '-Harbor', '--Boats', '-NetsFish', 'End']);
		await expect
			.poll(async () => (await serverNote(page, notebook.id, id)).body)
			.toBe('Tide\n\n- Harbor\n  - Boats\n\n  NetsFish\n\nEnd');
		await page.keyboard.press('ControlOrMeta+z');
		await expect.poll(() => lines(page)).toEqual(was);
	});

	test(`the first item of a list after a checklist comes out of it: ${how}`, async ({
		browser
	}) => {
		const { page, notebook } = await newOwner(browser, 'Lena');
		// With an item after it and no key said, the browser's own change is kept: the words
		// join the line above, in their order.
		const more = how === 'a key';
		const body = `- [ ] Harbor\n\n- Nets\n${more ? '- Fish\n' : ''}\nEnd`;
		const [fish, end] = [more ? ['-Fish'] : [], 'End'];
		const id = await makeNote(page, notebook.id, { title: 'Shells', body });
		await page.goto(noteAt(notebook.id, id));
		await expect(noteText(page)).toContainText('End');
		expect(await lines(page)).toEqual(['-Harbor', '-Nets', ...fish, end]);
		await edge(page, 'Nets', false);
		await back(page);
		await expect.poll(() => lines(page)).toEqual(['-Harbor', 'Nets', ...fish, end]);
		await page.keyboard.press('ControlOrMeta+z');
		await expect.poll(() => lines(page)).toEqual(['-Harbor', '-Nets', ...fish, end]);
	});
}

test('Delete before a list joins its first line', async ({ browser }) => {
	const { page, notebook } = await newOwner(browser, 'Lena');
	const body = `Tide\n\n${LIST}\n\nFish`;
	const id = await makeNote(page, notebook.id, { title: 'Shells', body });
	await page.goto(noteAt(notebook.id, id));
	await expect(noteText(page)).toContainText('Fish');
	await edge(page, 'Tide', true);
	await page.keyboard.press('Delete');
	await expect.poll(() => lines(page)).toEqual(['TideHarbor', '-Boats', 'Nets', 'Fish']);
	await page.keyboard.press('ControlOrMeta+z');
	await expect.poll(() => lines(page)).toEqual(['Tide', '-Harbor', '--Boats', '-Nets', 'Fish']);
});
