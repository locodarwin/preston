// Writing in a subnotebook's book on more than one device: live, offline and
// after, through reloads and closed tabs, with nothing typed lost.
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import {
	addSubnotebook,
	apiCall,
	controlled,
	makeSubnotebook,
	newMember,
	newPerson,
	pngBuffer,
	seeDetails,
	SIGNED_OUT,
	synced
} from './helpers';

test.skip(({ isMobile }) => isMobile, 'the same manuscript on a phone; its layout is tested apart');

// Each test opens browsers of its own, and one left open goes on syncing beside the rest.
test.afterEach(({ browser }) => Promise.all(browser.contexts().map((c) => c.close())));

const text = (page: Page) => page.getByRole('textbox', { name: 'Low Water' });
/** A section's text, in the page. */
const part = (page: Page, id: string) => page.locator(`.ms-section[data-id="${id}"] .ms-text`);
const lines = (page: Page, id: string) =>
	part(page, id).evaluate((el) => [...el.children].map((p) => p.textContent));

/** Someone with a book of two chapters, each of two scenes, open at the first scene. */
async function aBook(newContext: () => Promise<BrowserContext>) {
	const made = await newPerson(newContext, 'Ines');
	const { page, notebook } = made;
	const { id, sections } = await makeSubnotebook(page, notebook.id, { name: 'Low Water' });
	expect(sections).toEqual([]);
	const add = async (kind: string, sort_key: string, parent_id?: string, title = '') => {
		const res = await apiCall(page, 'POST', `/notebooks/${notebook.id}/sections`, {
			subnotebook_id: id,
			kind,
			sort_key,
			title,
			...(parent_id ? { parent_id } : {})
		});
		expect(res.status, JSON.stringify(res.body)).toBe(201);
		return res.body.id as string;
	};
	const one = await add('chapter', 'aA', undefined, 'The gate');
	const s1 = await add('scene', 'aA', one);
	const s2 = await add('scene', 'aB', one);
	const two = await add('chapter', 'aB', undefined, 'The coast');
	const s3 = await add('scene', 'aA', two);
	const at = (section = s1) => `/subnotebooks/${id}?ws=${notebook.id}&section=${section}`;
	return { ...made, id, one, two, s1, s2, s3, at };
}
/** Clicks in a section's text, or in one of its lines. */
async function click(page: Page, at: Locator) {
	await at.click();
	await expect(text(page)).toBeFocused();
}
/** Opens the book there with the cursor in the text. */
async function write(page: Page, address: string, section: string) {
	await page.goto(address);
	await expect(part(page, section)).toBeVisible();
	await click(page, part(page, section));
}
/** Another device of the same person. */
async function another(context: BrowserContext) {
	const other = await context.browser()!.newContext({
		storageState: await context.storageState(),
		baseURL: test.info().project.use.baseURL
	});
	return { other, page: await other.newPage() };
}
async function offline(context: BrowserContext, on: boolean) {
	await context.setOffline(on);
	for (const p of context.pages())
		await p.evaluate((on) => window.dispatchEvent(new Event(on ? 'offline' : 'online')), on);
}
const inBook = (page: Page, id: string, want: string[]) =>
	expect.poll(() => lines(page, id), { timeout: 15_000 }).toEqual(want);

test('the first words of a new novel are typed into its first scene', async ({ browser }) => {
	const { page } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ines');
	await page.goto('/');
	await addSubnotebook(page, 'Low Water');
	// The cursor is there without a click.
	await expect(text(page)).toBeFocused();
	await page.keyboard.type('Nothing was open yet.');
	const first = page.locator('.ms-section .ms-text').first();
	await expect(first).toHaveText('Nothing was open yet.');
	await expect(page.getByText('Scene 4 words')).toBeVisible();
	// Written in, it opens to be read: a key is still the app's.
	await synced(page);
	await page.reload();
	await expect(first).toHaveText('Nothing was open yet.');
	await page.waitForTimeout(500);
	expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
});

test('a new scene is named in the contents, and written in once it is chosen there', async ({
	browser
}) => {
	const { page, at, s1 } = await aBook(() => browser.newContext(SIGNED_OUT));
	await write(page, at(), s1);
	const row = page.getByRole('treeitem', { name: /^Noon, / });
	await page.getByRole('treeitem').nth(1).focus();
	await page.keyboard.press('a');
	await page.keyboard.type('Noon');
	await page.keyboard.press('Enter');
	await expect(row).toBeFocused();
	// The book goes to it a moment later, and leaves the focus where it is.
	await page.waitForTimeout(1000);
	await expect(row).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(text(page)).toBeFocused();
	await page.keyboard.type('The sun was high.');
	const id = new URL(page.url()).searchParams.get('section')!;
	expect(id).not.toBe(s1);
	await inBook(page, id, ['The sun was high.']);
	await inBook(page, s1, ['']);
});

test('a split is undone and done again without leaving the text', async ({ browser }) => {
	const { page, at, s1 } = await aBook(() => browser.newContext(SIGNED_OUT));
	await write(page, at(), s1);
	const k = page.keyboard;
	await k.type('The tide was out.');
	await k.press('Enter');
	await k.type('Nobody came.');
	await k.press('Home');
	const rows = page.getByRole('treeitem');
	await expect(rows).toHaveCount(5);
	// The same book stays on the page, with its undo and its cursor.
	const book = await page.locator('.ProseMirror').elementHandle();
	const same = () => book!.evaluate((el) => el.isConnected && el === document.activeElement);
	for (let round = 0; round < 3; round++) {
		await k.press(round ? 'Control+Shift+z' : 'Control+Shift+Enter');
		await expect(rows).toHaveCount(6);
		await expect.poll(() => new URL(page.url()).searchParams.get('section')).not.toBe(s1);
		await inBook(page, s1, ['The tide was out.']);
		await k.press('Control+z');
		await expect(rows).toHaveCount(5);
		await expect.poll(() => new URL(page.url()).searchParams.get('section')).toBe(s1);
		await inBook(page, s1, ['The tide was out.', 'Nobody came.']);
		expect(await same()).toBe(true);
	}
	await k.type('Still ');
	await inBook(page, s1, ['The tide was out.', 'Still Nobody came.']);
});

test('a scene split right after *** has one scene break there', async ({ browser }) => {
	const { page, at, s1 } = await aBook(() => browser.newContext(SIGNED_OUT));
	await write(page, at(), s1);
	const k = page.keyboard;
	await k.type('The tide was out.');
	await k.press('Enter');
	await k.type('*** ');
	const rules = page.locator('.ms-text hr');
	await expect(rules).toHaveCount(1);
	await k.press('Control+Shift+Enter');
	await expect(page.getByRole('treeitem')).toHaveCount(6);
	await expect(rules).toHaveCount(0);
	await inBook(page, s1, ['The tide was out.']);
	await k.type('Nobody came.');
	const made = page.locator('.ms-section', { hasText: 'Nobody came.' });
	await expect(made.locator('.ms-separator')).toBeVisible();
	await k.press('Control+z');
	await k.press('Control+z');
	await expect(page.getByRole('treeitem')).toHaveCount(5);
	await expect(rules).toHaveCount(1);
});

test('Backspace in a scene just split off goes on in the one before', async ({ browser }) => {
	const { page, at, s1 } = await aBook(() => browser.newContext(SIGNED_OUT));
	await write(page, at(), s1);
	const k = page.keyboard;
	await k.type('The tide was out.');
	const rows = page.getByRole('treeitem');
	await k.press('Control+Shift+Enter');
	await expect(rows).toHaveCount(6);
	await expect.poll(() => new URL(page.url()).searchParams.get('section')).not.toBe(s1);
	const made = new URL(page.url()).searchParams.get('section')!;
	await k.press('Backspace');
	await k.type(' Nobody came.');
	await inBook(page, s1, ['The tide was out. Nobody came.']);
	await expect(rows).toHaveCount(5);
	await expect(text(page)).toBeFocused();
	await expect.poll(() => new URL(page.url()).searchParams.get('section')).toBe(s1);
	// Asked for, a section in the trash still opens there, and the way back out of it.
	await synced(page);
	await page.goto(at(made));
	await expect(page.getByText('This section is in the trash.')).toBeVisible();
	await rows.nth(1).click();
	await expect(page.getByText('This section is in the trash.')).toHaveCount(0);
	await inBook(page, s1, ['The tide was out. Nobody came.']);
});

test('into the next scene and straight back, and then it is opened', async ({ browser }) => {
	const { page, at, s1, s2 } = await aBook(() => browser.newContext(SIGNED_OUT));
	await write(page, at(), s1);
	const k = page.keyboard;
	await k.type('One');
	// Both before the address has followed the first.
	await page.evaluate(() => {
		const el = document.querySelector('.ProseMirror')!;
		const range = (section: number) => {
			const p = el.querySelectorAll('.ms-section .ms-text')[section].querySelector('p')!;
			getSelection()!.collapse(p, 0);
			document.dispatchEvent(new Event('selectionchange'));
		};
		const all = [...el.querySelectorAll('.ms-section')].map((s) => s.getAttribute('data-id'));
		const first = all.indexOf(new URL(location.href).searchParams.get('section'));
		range(first + 1);
		range(first);
	});
	await page.waitForTimeout(500);
	expect(new URL(page.url()).searchParams.get('section')).toBe(s1);
	await page.getByRole('treeitem').nth(2).click();
	await expect(text(page)).toBeFocused();
	await expect.poll(() => new URL(page.url()).searchParams.get('section')).toBe(s2);
	await k.type('Two');
	await inBook(page, s1, ['One']);
	await inBook(page, s2, ['Two']);
});

test('Undo on a message takes back what it says, and nothing done before it', async ({
	browser
}) => {
	const { page, at, s1, s2, s3 } = await aBook(() => browser.newContext(SIGNED_OUT));
	await write(page, at(), s1);
	const k = page.keyboard;
	const rows = page.getByRole('treeitem');
	const row = (id: string) => page.locator(`[data-section-row="${id}"]`);
	const order = () =>
		rows.evaluateAll((all) => all.map((r) => (r as HTMLElement).dataset.sectionRow));
	await k.type('The tide was out. Nobody came.');
	await k.press('Home');
	// A section brought back, as by the redo of a split: a step that ends there.
	await k.press('Control+Shift+Enter');
	await expect(rows).toHaveCount(6);
	await k.press('Control+z');
	await expect(rows).toHaveCount(5);
	await k.press('Control+Shift+z');
	await expect(rows).toHaveCount(6);
	await page.waitForTimeout(500);
	await row(s3).focus();
	await k.press('ArrowUp');
	await k.press('a');
	await k.type('The crossing');
	await k.press('Enter');
	const crossing = page.getByRole('treeitem', { name: /The crossing/ });
	await expect(crossing).toBeFocused();
	await k.press('Enter');
	await expect(text(page)).toBeFocused();
	await k.type('Written since.');
	const made = new URL(page.url()).searchParams.get('section')!;
	await inBook(page, made, ['Written since.']);
	await row(s2).focus();
	await k.press('Alt+ArrowUp');
	await expect.poll(async () => (await order()).indexOf(s2)).toBeLessThan(3);
	const moved = await order();
	await row(s2).focus();
	await k.press('Delete');
	await expect(row(s2)).toHaveCount(0);
	await page.getByRole('button', { name: 'Undo', exact: true }).click();
	await expect(row(s2)).toBeVisible();
	const there = async () => {
		expect(await order()).toEqual(moved);
		await inBook(page, made, ['Written since.']);
	};
	await there();
	await synced(page);
	await page.reload();
	await expect(rows).toHaveCount(moved.length);
	await there();
});

for (const finding of [false, true])
	test(`the open scene goes to the trash from the contents${finding ? ', with Find open' : ''}`, async ({
		browser
	}) => {
		const { page, notebook, at, s1, s2, s3 } = await aBook(() => browser.newContext(SIGNED_OUT));
		for (const id of [s1, s2, s3])
			expect(
				(
					await apiCall(page, 'PATCH', `/notebooks/${notebook.id}/sections/${id}`, {
						body: 'The tide was out.'
					})
				).status
			).toBe(200);
		await write(page, at(s2), s2);
		await expect(part(page, s3)).toContainText('The tide was out.');
		const k = page.keyboard;
		if (finding) {
			await k.press('Control+f');
			await k.type('tide');
			await expect(page.locator('.ms-match')).toHaveCount(3);
		}
		const rows = page.getByRole('treeitem');
		const row = (id: string) => page.locator(`[data-section-row="${id}"]`);
		const notice = page.getByText('This section is in the trash.');
		const address = () => new URL(page.url()).searchParams.get('section');
		const scenes = [s1, s2, s3];
		/** What shows, read at one moment: the address may still be on its way. */
		const shows = () =>
			page.evaluate((scenes) => {
				const open = new URL(location.href).searchParams.get('section') ?? '';
				const words = document.querySelector(`.ms-section[data-id="${open}"] .ms-text`);
				const box = words?.getBoundingClientRect();
				const seen = !!box && box.bottom > 0 && box.top < innerHeight;
				const { dataset } = document.activeElement as HTMLElement;
				return {
					broken: !document.querySelector('.ProseMirror'),
					rows: document.querySelectorAll('[data-section-row]').length,
					trash: document.body.innerText.includes('This section is in the trash.'),
					words: scenes.includes(open) && seen ? words.textContent : '',
					// The focus is on a row that is still here.
					focus: !!dataset.sectionRow
				};
			}, scenes);
		const right = {
			broken: false,
			rows: 5,
			trash: false,
			words: 'The tide was out.',
			focus: true
		};
		const goesOn = () => expect.poll(shows).toEqual(right);
		let made = '';
		// Straight after it was made the address may not name it yet.
		for (const key of ['Control+z', 'Delete', 'Control+z', 'Delete'])
			for (const wait of [false, true]) {
				await row(s2).focus();
				await k.press('a');
				await expect(rows).toHaveCount(6);
				await expect(page.getByRole('tree').getByRole('textbox')).toBeFocused();
				if (wait) await expect.poll(() => scenes.includes(address()!)).toBe(false);
				await k.press('Escape');
				await expect(rows.and(page.locator(':focus'))).toHaveCount(1);
				made = await page.evaluate(
					() => (document.activeElement as HTMLElement).dataset.sectionRow ?? ''
				);
				await k.press(key);
				await goesOn();
			}
		// And stays there once everything asked for has been done.
		await page.waitForTimeout(500);
		expect(await shows()).toEqual(right);
		// One opened by its address is shown, with the way back.
		await page.goto(at(made));
		await expect(notice).toBeVisible();
		await page.getByRole('button', { name: 'Restore', exact: true }).click();
		await expect(notice).toHaveCount(0);
		await expect(row(made)).toBeVisible();
	});

test('a book opens at the line where the writing was left', async ({ browser }) => {
	const { page, notebook, at, s1, s2, s3 } = await aBook(() => browser.newContext(SIGNED_OUT));
	const long = (n: number) =>
		Array.from({ length: n }, (_, i) => `Line ${i}: the tide was out, and nobody came.`).join(
			'\n\n'
		);
	for (const [id, n] of [
		[s1, 30],
		[s2, 2],
		[s3, 30]
	] as const)
		expect(
			(await apiCall(page, 'PATCH', `/notebooks/${notebook.id}/sections/${id}`, { body: long(n) }))
				.status
		).toBe(200);
	for (const [id, n] of [
		[s3, 20],
		[s2, 1],
		[s1, 29]
	] as const) {
		await page.goto(at(id));
		const line = part(page, id).locator('p').nth(n);
		await click(page, line);
		await page.keyboard.press('End');
		await page.keyboard.type(' Left here.');
		await synced(page);
		await page.reload();
		await expect(line).toContainText('Left here.');
		await expect(line).toBeInViewport({ ratio: 1 });
		// And stays there as the rest of the book comes in, still without the cursor.
		await expect(page.locator('.foot.bar')).toContainText('Book');
		await page.waitForTimeout(700);
		await expect(line).toBeInViewport({ ratio: 1 });
		expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
	}
});

test('Ctrl+Z on the Notebook page leaves a book that has been written in', async ({ browser }) => {
	const { page } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ines');
	await page.goto('/');
	await addSubnotebook(page, 'Low Water');
	await expect(text(page)).toBeFocused();
	await page.keyboard.type('Nothing was open yet.');
	await synced(page);
	await page.getByRole('link', { name: 'Notebook', exact: true }).first().click();
	const book = page.getByRole('main').getByRole('link', { name: /Low Water/ });
	await expect(book).toBeVisible();
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
	for (let i = 0; i < 3; i++) await page.keyboard.press('Control+z');
	await page.waitForTimeout(500);
	await expect(book).toBeVisible();
	await book.click();
	await expect(page.locator('.ms-section .ms-text').first()).toHaveText('Nothing was open yet.');
});

test('a third scene is asked for before the address has followed the second', async ({
	browser
}) => {
	const { page, at, s1, s2, s3 } = await aBook(() => browser.newContext(SIGNED_OUT));
	await write(page, at(), s1);
	const k = page.keyboard;
	await k.type('One');
	const named = () => new URL(page.url()).searchParams.get('section');
	await page.evaluate(
		([second, third]) => {
			const p = document.querySelector(`.ms-section[data-id="${second}"] .ms-text p`)!;
			getSelection()!.collapse(p, 0);
			document.dispatchEvent(new Event('selectionchange'));
			document.querySelector<HTMLElement>(`[data-section-row="${third}"]`)!.click();
		},
		[s2, s3]
	);
	await expect.poll(named).toBe(s3);
	await expect(text(page)).toBeFocused();
	await k.type('Three');
	await inBook(page, s3, ['Three']);
	// And the first is opened again when it is asked for.
	await page.locator(`[data-section-row="${s1}"]`).click();
	await expect.poll(named).toBe(s1);
	await expect(text(page)).toBeFocused();
	await k.press('End');
	await k.type(' more');
	await inBook(page, s1, ['One more']);
	await inBook(page, s3, ['Three']);
});

test('two devices write in one scene at once, and each sees the other', async ({ browser }) => {
	const { page, context, at, s1 } = await aBook(() => browser.newContext(SIGNED_OUT));
	await write(page, at(), s1);
	await page.keyboard.type('The tide was out.');
	await page.keyboard.press('Enter');
	await page.keyboard.type('Nobody came.');
	const { page: laptop, other } = await another(context);
	await write(laptop, at(), s1);
	await inBook(laptop, s1, ['The tide was out.', 'Nobody came.']);
	// One at each end, at the same time.
	await laptop.keyboard.press('Control+Home');
	await Promise.all([
		page.keyboard.type(' She waited by the gate until dark.', { delay: 25 }),
		laptop.keyboard.type('That morning, early: ', { delay: 40 })
	]);
	const want = [
		'That morning, early: The tide was out.',
		'Nobody came. She waited by the gate until dark.'
	];
	for (const p of [page, laptop]) await inBook(p, s1, want);
	await other.close();
});

test('two people in one book see each other’s cursors', async ({ browser }) => {
	const owner = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ines');
	const mate = await newMember(owner.page, () => browser.newContext(SIGNED_OUT), 'Bo');
	const { id } = await makeSubnotebook(owner.page, mate.notebook.id, { name: 'Low Water' }, [
		{ title: 'The gate', body: 'The tide was out.' }
	]);
	const address = `/subnotebooks/${id}?ws=${mate.notebook.id}`;
	for (const p of [owner.page, mate.page]) {
		await p.goto(address);
		await expect(text(p)).toContainText('The tide was out.');
		await text(p).locator('p').first().click();
	}
	await expect(owner.page.locator('.peer-caret')).toHaveCount(1);
	const name = (p: Page) => p.locator('.peer-caret .peer-name');
	await expect(name(owner.page)).toHaveAttribute('data-name', /Bo/);
	await expect(name(mate.page)).toHaveAttribute('data-name', /Ines/);
	await mate.context.close();
	await expect(owner.page.locator('.peer-caret')).toHaveCount(0, { timeout: 15_000 });
});

test('both offline and then not: everything both wrote is there', async ({ browser }) => {
	const { page, context, at, s1, s2 } = await aBook(() => browser.newContext(SIGNED_OUT));
	await write(page, at(), s1);
	await page.keyboard.type('The tide was out.');
	const { page: laptop, other } = await another(context);
	await write(laptop, at(), s1);
	await inBook(laptop, s1, ['The tide was out.']);
	for (const c of [context, other]) await offline(c, true);
	await page.keyboard.press('End');
	await page.keyboard.type(' A boat lay over.');
	await laptop.keyboard.press('Home');
	await laptop.keyboard.type('At dawn. ');
	await click(laptop, part(laptop, s2));
	await laptop.keyboard.type('Second scene, from the laptop.');
	for (const c of [context, other]) await offline(c, false);
	for (const p of [page, laptop]) {
		await inBook(p, s1, ['At dawn. The tide was out. A boat lay over.']);
		await inBook(p, s2, ['Second scene, from the laptop.']);
	}
	await other.close();
});

test('a scene is split on one device while the other types in it', async ({ browser }) => {
	const { page, context, at, s1 } = await aBook(() => browser.newContext(SIGNED_OUT));
	await write(page, at(), s1);
	await page.keyboard.type('First half. ');
	await page.keyboard.press('Enter');
	await page.keyboard.type('Second half.');
	const { page: laptop, other } = await another(context);
	await write(laptop, at(), s1);
	await inBook(laptop, s1, ['First half. ', 'Second half.']);
	await laptop.keyboard.press('Control+Home');
	const typing = laptop.keyboard.type('Typed on and on while it was split. ', { delay: 30 });
	await page.keyboard.press('Home');
	await page.keyboard.press('Control+Shift+Enter');
	await typing;
	for (const p of [page, laptop]) {
		await inBook(p, s1, ['Typed on and on while it was split. First half. ']);
		await expect(p.locator('.ms-section')).toHaveCount(4);
	}
	const made = await page.evaluate(
		(id) =>
			document
				.querySelector(`.ms-section[data-id="${id}"]`)!
				.nextElementSibling!.getAttribute('data-id')!,
		s1
	);
	for (const p of [page, laptop]) await inBook(p, made, ['Second half.']);
	// Taken back, with what was typed meanwhile where it is.
	await page.keyboard.press('Control+z');
	for (const p of [page, laptop]) {
		await inBook(p, s1, ['Typed on and on while it was split. First half. ', 'Second half.']);
		await expect(p.locator('.ms-section')).toHaveCount(3);
	}
	await other.close();
});

test('a reload in the middle of typing loses no letter', async ({ browser }) => {
	const { page, at, s1 } = await aBook(() => browser.newContext(SIGNED_OUT));
	await write(page, at(), s1);
	let typed = '';
	for (const words of ['The tide was out ', 'and the boats ', 'lay over in the ', 'mud.']) {
		await page.keyboard.type(words);
		typed += words;
		// At once: before the half second in which typing is saved.
		await page.reload();
		await inBook(page, s1, [typed]);
		await click(page, part(page, s1));
		await page.keyboard.press('End');
	}
});

test('a tab closed right after a key press has it when it opens again', async ({ browser }) => {
	const { page, context, at, s1 } = await aBook(() => browser.newContext(SIGNED_OUT));
	await write(page, at(), s1);
	await page.keyboard.type('Kept to the last lette');
	await page.keyboard.press('r');
	await page.close({ runBeforeUnload: false });
	const again = await context.newPage();
	await again.goto(at());
	await inBook(again, s1, ['Kept to the last letter']);
	// And on the server, for the next device.
	await synced(again);
	const { page: laptop, other } = await another(context);
	await laptop.goto(at());
	await inBook(laptop, s1, ['Kept to the last letter']);
	await other.close();
});

test('a week offline, reloaded meanwhile, and a co-author who wrote all along', async ({
	browser
}) => {
	const { page, context, at, s1, s2, s3 } = await aBook(() => browser.newContext(SIGNED_OUT));
	await write(page, at(), s1);
	await page.keyboard.type('Monday.');
	await synced(page);
	const { page: laptop, other } = await another(context);
	await write(laptop, at(), s1);
	await inBook(laptop, s1, ['Monday.']);
	await controlled(laptop);
	await offline(other, true);
	for (const day of ['Tuesday.', 'Wednesday.', 'Thursday.']) {
		await click(laptop, part(laptop, s3));
		await laptop.keyboard.press('End');
		await laptop.keyboard.type(`${day} `);
		await laptop.reload();
		await expect(part(laptop, s3)).toContainText(day);
	}
	await click(laptop, part(laptop, s1));
	await laptop.keyboard.press('End');
	await laptop.keyboard.type(' From the train.');
	// Meanwhile, at home.
	await click(page, part(page, s1));
	await page.keyboard.press('Home');
	await page.keyboard.type('It was ');
	await click(page, part(page, s2));
	await page.keyboard.type('All week here.');
	await synced(page);
	await offline(other, false);
	for (const p of [page, laptop]) {
		await inBook(p, s1, ['It was Monday. From the train.']);
		await inBook(p, s2, ['All week here.']);
		await inBook(p, s3, ['Tuesday. Wednesday. Thursday. ']);
	}
	await other.close();
});

test('undo after a sync takes back my typing and not theirs', async ({ browser }) => {
	const { page, context, at, s1 } = await aBook(() => browser.newContext(SIGNED_OUT));
	await write(page, at(), s1);
	await page.keyboard.type('Mine first. ');
	await page.waitForTimeout(600);
	await page.keyboard.type('Mine second.');
	await synced(page);
	const { page: laptop, other } = await another(context);
	await write(laptop, at(), s1);
	await inBook(laptop, s1, ['Mine first. Mine second.']);
	await laptop.keyboard.press('Home');
	await laptop.keyboard.type('Theirs. ');
	await inBook(page, s1, ['Theirs. Mine first. Mine second.']);
	await page.keyboard.press('Control+z');
	for (const p of [page, laptop]) await inBook(p, s1, ['Theirs. Mine first. ']);
	await page.keyboard.press('Control+Shift+z');
	for (const p of [page, laptop]) await inBook(p, s1, ['Theirs. Mine first. Mine second.']);
	await other.close();
});

test('words typed offline in a paragraph deleted meanwhile are in Recovered text', async ({
	browser
}) => {
	const { page, context, at, s1 } = await aBook(() => browser.newContext(SIGNED_OUT));
	await write(page, at(), s1);
	await page.keyboard.type('Stays.');
	await page.keyboard.press('Enter');
	await page.keyboard.type('Goes.');
	const { page: laptop, other } = await another(context);
	await write(laptop, at(), s1);
	await inBook(laptop, s1, ['Stays.', 'Goes.']);
	await offline(other, true);
	await click(laptop, part(laptop, s1).locator('p').last());
	await laptop.keyboard.press('End');
	await laptop.keyboard.type(' Written on the train.');
	await laptop.waitForTimeout(700);
	await page.keyboard.press('Shift+Home');
	await page.keyboard.press('Backspace');
	await page.keyboard.press('Backspace');
	await inBook(page, s1, ['Stays.']);
	await synced(page);
	await offline(other, false);
	for (const p of [page, laptop]) await inBook(p, s1, ['Stays.']);
	const toast = laptop
		.getByRole('alert')
		.filter({ hasText: 'Some of your words lost their place' });
	await expect(toast).toBeVisible();
	await laptop.getByRole('button', { name: 'Show', exact: true }).click();
	await expect(laptop.getByRole('article')).toContainText('Written on the train.');
	// Said where it was written, and nowhere else.
	await expect(page.getByRole('link', { name: /^Recovered text/ })).toHaveCount(0);
	await other.close();
});

test('a pasted picture shows, offline too, and reaches the other device', async ({ browser }) => {
	const { page, context, at, s1 } = await aBook(() => browser.newContext(SIGNED_OUT));
	await write(page, at(), s1);
	await controlled(page);
	const paste = (w: number) =>
		page.evaluate((png) => {
			const data = new DataTransfer();
			const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
			data.items.add(new File([bytes], 'boat.png', { type: 'image/png' }));
			const e = new ClipboardEvent('paste', {
				clipboardData: data,
				bubbles: true,
				cancelable: true
			});
			// Firefox leaves the files out of one made by a script.
			if (!e.clipboardData?.files.length)
				Object.defineProperty(e, 'clipboardData', { value: data });
			document.activeElement!.dispatchEvent(e);
		}, pngBuffer(w, 40).toString('base64'));
	const shown = (p: Page) =>
		part(p, s1)
			.locator('img[alt="boat"]')
			.evaluateAll((all) => all.map((i) => (i as HTMLImageElement).naturalWidth));
	await paste(60);
	await expect.poll(() => shown(page)).toEqual([60]);
	const { page: laptop, other } = await another(context);
	await laptop.goto(at());
	await expect.poll(() => shown(laptop), { timeout: 15_000 }).toEqual([60]);
	await offline(context, true);
	await paste(90);
	await expect.poll(() => shown(page)).toEqual([60, 90]);
	await page.reload();
	await expect.poll(() => shown(page)).toEqual([60, 90]);
	expect(await shown(laptop)).toEqual([60]);
	await offline(context, false);
	// Sent a little after the book opens, or at once when the connection is back.
	await expect.poll(() => shown(laptop), { timeout: 20_000 }).toEqual([60, 90]);
	await other.close();
});

test('a section in the trash and an archived subnotebook can be read and not written in', async ({
	browser
}) => {
	const { page, notebook, at, id, s1 } = await aBook(() => browser.newContext(SIGNED_OUT));
	await write(page, at(), s1);
	await page.keyboard.type('Read me.');
	await synced(page);
	const api = (path: string, body: unknown) =>
		apiCall(page, 'PATCH', `/notebooks/${notebook.id}/${path}`, body);
	expect((await api(`subnotebooks/${id}`, { archived_at: new Date().toISOString() })).status).toBe(
		200
	);
	await expect(text(page)).toHaveAttribute('contenteditable', 'false');
	await expect(part(page, s1)).toHaveText('Read me.');
	// Its title and synopsis too.
	await seeDetails(page);
	const details = page.getByRole('complementary', { name: 'Details' });
	const fields = [details.getByLabel('Title'), details.getByLabel('Synopsis')];
	for (const f of fields) await expect(f).not.toBeEditable();
	expect((await api(`subnotebooks/${id}`, { archived_at: null })).status).toBe(200);
	for (const f of fields) await expect(f).toBeEditable();
	await expect(text(page)).toHaveAttribute('contenteditable', 'true');

	expect(
		(await apiCall(page, 'DELETE', `/notebooks/${notebook.id}/sections/${s1}`)).status
	).toBeLessThan(300);
	await page.goto(at());
	await expect(page.getByText('This section is in the trash.')).toBeVisible();
	await expect(text(page)).toHaveAttribute('contenteditable', 'false');
	await expect(part(page, s1)).toHaveText('Read me.');
	await page.getByRole('button', { name: 'Restore', exact: true }).click();
	await expect(text(page)).toHaveAttribute('contenteditable', 'true');
	await click(page, part(page, s1));
	await page.keyboard.press('End');
	await page.keyboard.type(' And write.');
	await inBook(page, s1, ['Read me. And write.']);
});

test('focus mode has the book, the chapter and the count, and Escape leaves it', async ({
	browser
}) => {
	const { page, at, s1, s3 } = await aBook(() => browser.newContext(SIGNED_OUT));
	await write(page, at(), s1);
	await page.keyboard.type('Four words are here.');
	await click(page, part(page, s3));
	await page.keyboard.type('And three more.');
	await expect(page.getByText('Scene 3 words')).toBeVisible();
	await expect(page.getByText('Book 7')).toBeVisible();
	await page.getByRole('button', { name: 'Focus mode', exact: true }).last().click();
	await expect(page.getByText('Low Water, 2. The coast')).toBeVisible();
	const count = page.locator('.foot .end');
	await expect(count).toHaveText('7 words');
	await expect(text(page)).toBeFocused();
	await page.keyboard.type(' Typed on.');
	await expect(count).toHaveText('9 words');
	await page.keyboard.press('Escape');
	await expect(page.getByText('Low Water, 2. The coast')).toHaveCount(0);
	await inBook(page, s3, ['And three more. Typed on.']);
});

test('a misspelled word has its menu, by mouse and by F7', async ({ browser }) => {
	const { page, at, s1 } = await aBook(() => browser.newContext(SIGNED_OUT));
	await write(page, at(), s1);
	await page.keyboard.type('She recieved it. A Wendelbo came. ');
	const wrong = part(page, s1).locator('.misspelled');
	await expect(wrong).toHaveCount(2, { timeout: 15_000 });
	await wrong.first().click({ button: 'right' });
	await page.getByRole('menuitem', { name: 'received', exact: true }).click();
	await inBook(page, s1, ['She received it. A Wendelbo came. ']);
	await page.keyboard.press('F7');
	await page.keyboard.press('Shift+F10');
	await page.getByRole('menuitem', { name: "Add to this book's words" }).click();
	await expect(wrong).toHaveCount(0);
	await page.reload();
	await expect(part(page, s1)).toContainText('Wendelbo');
	await page.waitForTimeout(1500);
	await expect(wrong).toHaveCount(0);
	await click(page, part(page, s1));
	await page.keyboard.press('Control+z');
});
