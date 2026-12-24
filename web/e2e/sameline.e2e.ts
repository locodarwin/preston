// Two people in the same line of a note at the same moment, in a browser: every letter is
// there for both, and every key goes on working. More of it, with letters on their way for
// longer, is in src/lib/docs/liveText.spec.ts, which says what is allowed for when two
// begin in a line that has had no words yet: letters of that line there twice or in another
// order, and nothing else.
import { expect, test, type Browser, type Page } from './test';
import {
	make,
	makeNote,
	newOwner,
	noteAt,
	noteText,
	serverNote,
	SIGNED_OUT,
	synced
} from './helpers';

test.use(SIGNED_OUT);

const lines = (page: Page) =>
	noteText(page).evaluate((el) =>
		[...el.querySelectorAll('p')].map((p) => {
			const copy = p.cloneNode(true) as HTMLElement;
			for (const x of copy.querySelectorAll('.peer-caret')) x.remove();
			return copy.textContent!.replaceAll('\u2060', '');
		})
	);
/** Each letter once, however often it is there. */
const each = (letters: string) => [...new Set(letters)].sort().join('');

/** Has all that a page sends and hears on its way for a while, as over a distance. */
const slowly = (page: Page, ms: number) =>
	page.routeWebSocket(/.*/, (socket) => {
		const server = socket.connectToServer();
		socket.onMessage((m) => void setTimeout(() => server.send(m), ms));
		server.onMessage((m) => void setTimeout(() => socket.send(m), ms));
	});

/** A note open in two browsers, and whatever goes wrong in either. */
async function two(browser: Browser, body: string, ms = 0) {
	const { page, context, notebook } = await newOwner(browser, 'Ines');
	const ws = notebook.id;
	const id = await makeNote(page, ws, { title: 'Shells', body });
	const other = await browser.newContext({ storageState: await context.storageState() });
	const there = await other.newPage();
	const errors: string[] = [];
	for (const p of [page, there]) {
		p.on('pageerror', (err) => errors.push(String(err)));
		if (ms) await slowly(p, ms);
		await p.goto(noteAt(ws, id));
		await expect(noteText(p)).toContainText('Shells');
	}
	const stored = async () => (await serverNote(there, ws, id)).body;
	return { page, there, context, other, ws, id, errors, stored };
}
/** Puts the cursor in a line, counted from the first. */
async function goTo(page: Page, line: number) {
	await noteText(page).locator('p').nth(line).click();
	await page.waitForTimeout(150);
}
test('two people begin the same new line at once', async ({ browser }) => {
	const { page, there, errors, stored } = await two(browser, 'Shells', 300);
	await goTo(page, 0);
	await page.keyboard.press('End');
	await page.keyboard.press('Enter');
	await expect(noteText(there).locator('p')).toHaveCount(2);
	await goTo(there, 1);
	// A few letters at a time: a window sends them once the typing rests, and they reach
	// the other in the middle of its next few.
	const write = async (p: Page, letters: string) => {
		for (let i = 0; i < letters.length; i += 4) {
			await p.keyboard.type(letters.slice(i, i + 4), { delay: 80 });
			await p.waitForTimeout(700);
		}
	};
	await Promise.all([write(page, 'abcdefghijkl'), write(there, 'ABCDEFGHIJKL')]);
	await page.keyboard.press('ControlOrMeta+Home');
	await page.keyboard.press('Enter');
	const all = each('abcdefghijklABCDEFGHIJKL');
	for (const p of [page, there]) {
		await expect.poll(async () => (await lines(p)).slice(0, 2)).toEqual(['', 'Shells']);
		await expect.poll(async () => (await lines(p)).slice(2).map(each)).toEqual([all]);
	}
	await expect.poll(async () => (await lines(there))[2]).toBe((await lines(page))[2]);
	await expect.poll(stored).toContain((await lines(page))[2]);
	expect(errors).toEqual([]);
});

/**
 * Enter after the first line, and a word: a line of its own, for both. On Android the word
 * comes at the start of the line below the new one, whoever else is there: that is known,
 * and comes of docs/readCursor.ts. So there it is only asked that the line is new, the word is in
 * the note, nothing else changed, and both see the same.
 */
async function enter(page: Page, there: Page, word: string) {
	const android = await page.evaluate(() => navigator.userAgent.includes('Android'));
	const before = await lines(page);
	await goTo(page, 0);
	await page.keyboard.press('End');
	await page.keyboard.press('Enter');
	await page.keyboard.type(word);
	if (android) {
		await expect.poll(async () => (await lines(page)).join('')).toContain(word);
		const now = await lines(page);
		expect(now).toHaveLength(before.length + 1);
		expect(now.join('').replace(word, '')).toBe(before.join(''));
	} else await expect.poll(() => lines(page)).toEqual([before[0], word, ...before.slice(1)]);
	await expect.poll(() => lines(there)).toEqual(await lines(page));
}

/** One types in an empty line, and the other puts a line break and a word in it meanwhile. */
async function breakMeanwhile(page: Page, there: Page, line: number, elsewhere = 'Kelp') {
	await goTo(page, line);
	await goTo(there, line);
	const typing = there.keyboard.type('Harbor lights at dusk', { delay: 30 });
	await there.waitForTimeout(100);
	await page.keyboard.press('Shift+Enter');
	await page.keyboard.type('Nets.');
	await typing;
	for (const p of [page, there]) {
		await expect.poll(async () => (await lines(p))[line].length).toBe(26);
		expect(each((await lines(p))[line])).toBe(each('Harbor lights at duskNets.'));
	}
	// And an Enter somewhere else.
	await enter(page, there, elsewhere);
}

test('a line break in the new line someone else is typing in keeps their words', async ({
	browser
}) => {
	const { page, there, errors, stored } = await two(browser, 'Shells', 300);
	await goTo(page, 0);
	await page.keyboard.press('End');
	await page.keyboard.press('Enter');
	await expect(noteText(there).locator('p')).toHaveCount(2);
	await breakMeanwhile(page, there, 1);
	await expect.poll(stored).toContain('Kelp');
	expect(errors).toEqual([]);
});

test('and so in lines that came through the API, in and out of a table', async ({ browser }) => {
	const body = 'Shells\n\n&nbsp;\n\n| Kind |\n| --- |\n|  |\n\nEnd';
	const { page, there, errors } = await two(browser, body, 300);
	await breakMeanwhile(page, there, 1);
	// One line further down now: the line of the cell under Kind.
	expect((await lines(page))[4]).toBe('');
	await breakMeanwhile(page, there, 4, 'Sand');
	expect(errors).toEqual([]);
});

test('and so in the lines a new note has from its template', async ({ browser, isMobile }) => {
	const { page, there, ws, errors } = await two(browser, 'Shells', 300);
	const body = 'Crew\n\n&nbsp;\n\nCargo';
	await make(page, ws, 'note-templates', { name: 'Voyage', sort_key: 'a0', body });
	if (isMobile) await page.getByRole('button', { name: 'Show the list of notes' }).click();
	await page.getByRole('button', { name: 'New note', exact: true }).first().click();
	const dialog = page.getByRole('dialog', { name: 'New note' });
	await dialog.getByLabel('Title').fill('The Maren');
	await dialog.getByText('Voyage', { exact: true }).click();
	await dialog.getByRole('button', { name: 'Create note' }).click();
	await expect(noteText(page)).toContainText('Cargo');
	await there.goto(page.url());
	await expect(noteText(there)).toContainText('Cargo');
	expect(await lines(there)).toEqual(['Crew', '', 'Cargo']);
	await breakMeanwhile(page, there, 1);
	expect(errors).toEqual([]);
});

test('Enter goes on working after one empties a line and another puts a break in it', async ({
	browser
}) => {
	const { page, there, context, errors, stored } = await two(browser, 'Shells\n\nHarbor\n\nEnd');
	await context.setOffline(true);
	await goTo(page, 1);
	await page.keyboard.press('End');
	for (let i = 0; i < 6; i++) await page.keyboard.press('Backspace');
	await goTo(there, 1);
	await there.keyboard.press('End');
	await there.keyboard.press('Shift+Enter');
	await synced(there);
	await context.setOffline(false);
	for (const p of [page, there]) {
		await expect(noteText(p)).not.toContainText('Harbor');
		await expect(noteText(p).locator('p').nth(1).locator('br')).not.toHaveCount(0);
	}
	for (const [p, word] of [
		[page, 'Kelp'],
		[there, 'Sand']
	] as const) {
		await enter(p, p === page ? there : page, word);
	}
	await expect.poll(stored).toMatch(/Shells\n[^]*Sand[^]*Kelp/);
	expect(errors).toEqual([]);
});
