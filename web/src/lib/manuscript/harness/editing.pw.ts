// Writing in the manuscript with a real keyboard and mouse.
import { expect, test } from '@playwright/test';
import { agree, cursor, ids, open, place, SCENE, text } from './helpers';

test('typing goes where the cursor is, letter for letter', async ({ page }) => {
	const errors = await open(page);
	const was = (await text(page, SCENE))!;
	await cursor(page, SCENE, 3);
	await page.keyboard.type('one two  three, four; FIVE');
	expect(await text(page, SCENE)).toBe(
		`${was.slice(0, 3)}one two  three, four; FIVE${was.slice(3)}`
	);
	await page.keyboard.press('Enter');
	await page.keyboard.press('Enter');
	await page.keyboard.press('Enter');
	await page.keyboard.type('x');
	expect(await text(page, SCENE)).toContain('FIVE|||x');
	await agree(page);
	expect(errors).toEqual([]);
});

test('typing far down the book, off the screen before', async ({ page }) => {
	await open(page, 'words=60000');
	const last = (await page.evaluate(() => window.bench.ids.length)) - 4;
	const was = (await text(page, last))!;
	await page.evaluate((i) => {
		window.bench.a.goTo(window.bench.ids[i]);
	}, last);
	await page.keyboard.type('Begin here. ');
	expect(await text(page, last)).toBe(`Begin here. ${was}`);
	await agree(page);
});

test('Backspace and Delete stop at the edges of a scene', async ({ page }) => {
	await open(page);
	const [one, two] = [await text(page, SCENE), await text(page, SCENE + 1)];
	await cursor(page, SCENE + 1, 0);
	await page.keyboard.press('Backspace');
	await page.keyboard.press('Control+Backspace');
	await cursor(page, SCENE, -1);
	await page.keyboard.press('Delete');
	expect([await text(page, SCENE), await text(page, SCENE + 1)]).toEqual([one, two]);
	await agree(page);
});

test('Backspace in an empty scene takes the scene away', async ({ page }) => {
	await open(page);
	const before = await ids(page);
	await cursor(page, SCENE, -1);
	await page.keyboard.press('Control+Shift+Enter');
	expect((await ids(page)).length).toBe(before.length + 1);
	await page.keyboard.press('Backspace');
	expect(await ids(page)).toEqual(before);
	expect((await place(page))!.sectionId).toBe(before[SCENE]);
	await agree(page);
});

test('the arrows go over the headings between sections', async ({ page }) => {
	await open(page);
	const all = await ids(page);
	await cursor(page, SCENE, -1);
	await page.keyboard.press('ArrowRight');
	expect(await place(page)).toEqual({ sectionId: all[SCENE + 1], offset: 1 });
	await page.keyboard.press('ArrowLeft');
	expect((await place(page))!.sectionId).toBe(all[SCENE]);
	await page.keyboard.press('ArrowDown');
	expect((await place(page))!.sectionId).toBe(all[SCENE + 1]);
	await page.keyboard.press('ArrowUp');
	expect((await place(page))!.sectionId).toBe(all[SCENE]);
	await page.keyboard.press('Shift+ArrowDown');
	expect(await page.evaluate(() => window.bench.a.spans())).toBe(true);
});

test('Up and Down go line by line through the book and miss nothing', async ({ page }) => {
	await open(page, 'words=2500');
	await cursor(page, 0, 0);
	const seen = new Set<string>();
	const all = await ids(page);
	seen.add(all[0]);
	let last = '';
	for (let i = 0; i < 700; i++) {
		await page.keyboard.press('ArrowDown');
		const at = (await place(page))!;
		seen.add(at.sectionId);
		const now = JSON.stringify(at);
		if (now === last) break;
		last = now;
	}
	expect(all.filter((id) => !seen.has(id))).toEqual([]);
});

for (const how of ['Backspace', 'Delete', 'type', 'cut'] as const)
	test(`a selection over three scenes, then ${how}`, async ({ page }) => {
		await open(page);
		const was = [];
		for (let i = SCENE; i < SCENE + 4; i++) was.push((await text(page, i))!);
		await cursor(page, SCENE, 5, [SCENE + 2, 4]);
		if (how === 'type') await page.keyboard.type('Zed');
		else if (how === 'cut') await page.keyboard.press('Control+x');
		else await page.keyboard.press(how);
		const typed = how === 'type' ? 'Zed' : '';
		const now = [];
		for (let i = SCENE; i < SCENE + 4; i++) now.push((await text(page, i))!);
		expect(now).toEqual([was[0].slice(0, 5) + typed, '', was[2].slice(4), was[3]]);
		await agree(page);
		for (let i = 0; i < 4 && (await text(page, SCENE)) !== was[0]; i++)
			await page.keyboard.press('Control+z');
		for (let i = 0; i < 4; i++) expect(await text(page, SCENE + i)).toBe(was[i]);
		await agree(page);
	});

test('Mod+A takes the scene, then the book', async ({ page }) => {
	await open(page);
	await cursor(page, SCENE, 5);
	await page.keyboard.press('Control+a');
	expect(await page.evaluate(() => window.bench.a.spans())).toBe(false);
	const picked = await page.evaluate(() => String(getSelection()).replace(/\s+/g, ' ').trim());
	expect(picked).toBe((await text(page, SCENE))!.replaceAll('|', ' '));
	await page.keyboard.press('Control+a');
	expect(await page.evaluate(() => window.bench.a.spans())).toBe(true);
	const count = (await ids(page)).length;
	await page.keyboard.press('Delete');
	expect((await ids(page)).length).toBe(count);
	await page.keyboard.press('Control+z');
	await agree(page);
});

test('a drag with the mouse over a scene break selects and types', async ({ page }) => {
	await open(page);
	await page.evaluate(() => window.bench.a.goTo(window.bench.ids[3]));
	await page.waitForTimeout(200);
	const at = await page.evaluate(() => {
		const { a, ids } = window.bench;
		const one = a.find(ids[2])!;
		const two = a.find(ids[3])!;
		a.view.dispatch(a.state.tr);
		document.querySelector('.ms-scroller')!.scrollTop -= 200;
		const p = a.view.coordsAtPos(one.pos + one.node.nodeSize - 5);
		const q = a.view.coordsAtPos(two.pos + 8);
		return [p.left, (p.top + p.bottom) / 2, q.left, (q.top + q.bottom) / 2];
	});
	await page.mouse.move(at[0], at[1]);
	await page.mouse.down();
	await page.mouse.move(at[0] + 10, at[1] + 10, { steps: 3 });
	await page.mouse.move(at[2], at[3], { steps: 8 });
	await page.mouse.up();
	expect(await page.evaluate(() => window.bench.a.spans())).toBe(true);
	await page.keyboard.type('Q');
	expect(await text(page, 2)).toMatch(/Q$/);
	await agree(page);
});

test('split, type, merge and undo by keyboard', async ({ page }) => {
	await open(page);
	const was = (await text(page, SCENE))!;
	await cursor(page, SCENE, 10);
	await page.keyboard.press('Control+Shift+Enter');
	await page.keyboard.type('New start. ');
	const all = await ids(page);
	const made = await page.evaluate(
		(id) => {
			const at = window.bench.a.find(id)!;
			return at.node.textContent.slice(0, 11);
		},
		all[SCENE + 1]
	);
	expect(made).toBe('New start. ');
	expect(await text(page, SCENE)).toBe(was.slice(0, 10));
	await page.keyboard.press('Control+z');
	await page.keyboard.press('Control+z');
	expect(await text(page, SCENE)).toBe(was);
	await agree(page);
});

test('smart typography as it is typed, and undone alone', async ({ page }) => {
	await open(page);
	const was = await text(page, SCENE);
	await cursor(page, SCENE, 0);
	await page.keyboard.type('"It\'s here--now..." she said. ');
	expect(await text(page, SCENE)).toMatch(/^“It’s here—now…” she said\. /);
	await page.keyboard.type('"');
	expect(await text(page, SCENE)).toMatch(/said\. “/);
	await page.keyboard.press('Backspace');
	expect(await text(page, SCENE)).toMatch(/said\. "/);
	await page.keyboard.press('Backspace');
	expect(await text(page, SCENE)).toBe(`“It’s here—now…” she said. ${was}`);
	await agree(page);
});

test('Markdown at the start of a line, and taken back', async ({ page }) => {
	await open(page);
	await cursor(page, SCENE, 0);
	await page.keyboard.press('Enter');
	await page.keyboard.press('ArrowUp');
	await place(page);
	const type = () =>
		page.evaluate(() => {
			const { $from } = window.bench.a.state.selection;
			return $from.node(2).type.name;
		});
	await page.keyboard.type('> ');
	expect(await type()).toBe('blockquote');
	await page.keyboard.press('Control+z');
	expect(await type()).toBe('paragraph');
	expect(await text(page, SCENE)).toMatch(/^> \|/);
	await page.keyboard.press('Backspace');
	await page.keyboard.press('Backspace');
	await page.keyboard.type('*** ');
	const first = await page.evaluate(() => {
		const { a, ids } = window.bench;
		return a.find(ids[2])!.node.firstChild!.type.name;
	});
	expect(first).toBe('horizontalRule');
	await agree(page);
});

test("the format bar's buttons, and Alt+F10", async ({ page }) => {
	await open(page);
	await cursor(page, SCENE, 0, [SCENE, 8]);
	const bar = page.getByRole('toolbar', { name: 'Formatting' });
	await expect(bar).toBeVisible();
	await bar.getByRole('button', { name: 'Italic' }).click();
	await expect(bar.getByRole('button', { name: 'Italic' })).toHaveAttribute('aria-pressed', 'true');
	await page.keyboard.press('Alt+F10');
	await expect(bar.getByRole('button', { name: 'Bold' })).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(bar).toBeVisible();
	// The editor looks at its selection again 20 ms after it is focused.
	await page.waitForTimeout(40);
	await page.keyboard.press('ArrowRight');
	await expect(bar).toBeHidden();
	await agree(page);
});

test('the slash menu puts in a scene break, and starts a scene', async ({ page }) => {
	await open(page);
	const count = (await ids(page)).length;
	await cursor(page, SCENE, 0);
	await page.keyboard.press('Enter');
	await page.keyboard.press('ArrowUp');
	await place(page);
	await page.keyboard.type('/');
	const menu = page.getByRole('listbox', { name: 'Insert a block' });
	await expect(menu).toBeVisible();
	await page.keyboard.type('br');
	await expect(menu.getByRole('option')).toHaveCount(0);
	await page.keyboard.press('Backspace');
	await page.keyboard.press('Backspace');
	await expect(menu.getByRole('option').first()).toHaveText('New scene from here');
	await page.keyboard.press('ArrowDown');
	await expect(menu.locator('[aria-selected=true]')).toHaveText('Scene break');
	await page.keyboard.press('Enter');
	await expect(menu).toBeHidden();
	await expect(page.locator('.ms-text hr')).toHaveCount(1);
	await page.keyboard.press('Enter');
	await page.keyboard.type('/new');
	await page.keyboard.press('Enter');
	await expect.poll(async () => (await ids(page)).length).toBe(count + 1);
	await agree(page);
});

test('find and replace, some left out, undone in one', async ({ page }) => {
	await open(page);
	const whole = () => page.evaluate(() => window.bench.a.state.doc.textContent);
	const was = await whole();
	const names = was.match(/Maren/g)!.length;
	await cursor(page, SCENE, 0);
	await page.keyboard.press('Control+f');
	await page.getByRole('textbox', { name: 'Find' }).fill('maren');
	await expect(page.getByRole('status').first()).toContainText(`of ${names} matches`);
	await page.getByLabel('Match case').check();
	await expect(page.getByRole('status').first()).toHaveText('No matches');
	await page.getByRole('textbox', { name: 'Find' }).fill('Maren');
	await expect(page.locator('.ms-match').first()).toBeVisible();
	// And then it rests: finding is not a reason to look again.
	await page.waitForTimeout(400);
	const changes = await page.evaluate(async () => {
		let n = 0;
		const stop = window.bench.a.on('change', () => n++);
		await new Promise((r) => setTimeout(r, 500));
		stop();
		return n;
	});
	expect(changes).toBe(0);
	await page.getByRole('textbox', { name: 'Replace with' }).fill('Mirabel');
	await page.locator('.find li input').first().uncheck();
	await page.getByRole('button', { name: `Replace ${names - 1}` }).click();
	await expect(page.getByRole('status').first()).toContainText('1 match');
	expect((await whole()).match(/Mirabel/g)!.length).toBe(names - 1);
	await agree(page);
	await page.keyboard.press('Escape');
	await page.keyboard.press('Escape');
	await cursor(page, SCENE, 0);
	await page.keyboard.press('Control+z');
	expect(await whole()).toBe(was);
	await agree(page);
});

test('a pattern that never ends is stopped, and typing goes on', async ({ page }) => {
	await open(page);
	await cursor(page, SCENE, 0);
	await page.keyboard.press('Control+f');
	await page.getByLabel('Pattern').check();
	await page.getByRole('textbox', { name: 'Find' }).fill('(\\w+\\s?)+;;$');
	await expect(page.getByRole('status').first()).toHaveText('Searching…');
	await cursor(page, SCENE, 0);
	await page.keyboard.type('Qstill here. ');
	expect(await text(page, SCENE)).toMatch(/^Qstill here\. /);
	await expect(page.getByRole('status').first()).toContainText('takes too long', {
		timeout: 15_000
	});
	await page.getByRole('textbox', { name: 'Find' }).fill('(Qst)ill (h\\w+)');
	await expect(page.getByRole('status').first()).toHaveText('1 of 1 match');
	await page.getByRole('textbox', { name: 'Replace with' }).fill('$2 $1');
	await page.getByRole('button', { name: 'Replace 1' }).click();
	await expect.poll(() => text(page, SCENE)).toMatch(/^here Qst\. /);
	await page.getByRole('textbox', { name: 'Find' }).fill('(unclosed');
	await expect(page.getByRole('status').first()).toContainText("can't be read");
});

test('a chapter is renamed in place, and undone', async ({ page }) => {
	await open(page);
	const title = page.locator('.ms-chapter .ms-title').nth(1);
	const was = await title.textContent();
	await title.click();
	const input = page.getByRole('textbox', { name: 'Title of this chapter' });
	await input.fill('A better name');
	await input.press('Enter');
	await expect(title).toHaveText('A better name');
	await page.keyboard.type('Typed after. ');
	expect(await text(page, SCENE)).toMatch(/^Typed after\. /);
	await page.keyboard.press('Control+z');
	await page.keyboard.press('Control+z');
	await expect(title).toHaveText(was!);
	await agree(page);
});

test('copy over a scene break and paste elsewhere', async ({ page }) => {
	await open(page);
	const [one, two] = [(await text(page, SCENE))!, (await text(page, SCENE + 1))!];
	await cursor(page, SCENE, -6, [SCENE + 1, 5]);
	await page.keyboard.press('Control+c');
	await cursor(page, SCENE + 2, 0);
	await page.keyboard.press('Control+v');
	const now = (await text(page, SCENE + 2))!;
	expect(now.startsWith(`${one.slice(-5)}|`)).toBe(true);
	expect(now).toContain(`|${two.slice(0, 5)}`);
	await expect(page.locator('.ms-text hr')).toHaveCount(1);
	await agree(page);
});

test('read only: no typing, no bar, and it can be turned back', async ({ page }) => {
	await open(page);
	const was = await text(page, SCENE);
	await page.evaluate(() => (window.bench.anna.readOnly = true));
	await cursor(page, SCENE, 0);
	await page.keyboard.type('no');
	expect(await text(page, SCENE)).toBe(was);
	await page.evaluate(() => (window.bench.anna.readOnly = false));
	await cursor(page, SCENE, 0);
	await page.keyboard.type('yes');
	expect(await text(page, SCENE)).toBe(`yes${was}`);
});
