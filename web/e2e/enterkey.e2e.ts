// Enter where the cursor is. Chrome on Android gives the editor no such key: the browser
// divides the line itself, and the editor makes an Enter of what it finds.
import { expect, test, type Page } from './test';
import { makeNote, newOwner, noteAt, noteText, serverNote, SIGNED_OUT } from './helpers';

test.use(SIGNED_OUT);

/** The lines there are, but for the empty one the editor keeps below a list or a quote. */
const lines = async (page: Page) => {
	const all = await noteText(page).evaluate((el) =>
		[...el.querySelectorAll('p, h2')].map((p) => p.textContent!.replaceAll('\u2060', ''))
	);
	return all.at(-1) ? all : all.slice(0, -1);
};

/** Puts the cursor in a line after so many letters, and waits for the editor to have it. */
async function put(page: Page, line: number, at: number, wait = 150) {
	await noteText(page).focus();
	await noteText(page).evaluate(
		(el, [line, at]) => {
			const p = el.querySelectorAll('p, h2')[line];
			const walk = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
			getSelection()!.collapse(walk.nextNode() ?? p, at);
		},
		[line, at]
	);
	await page.waitForTimeout(wait);
}

const WHERE = [
	{ in: 'a line', body: 'Shells\n\nHarbor lights\n\nEnd', line: 1 },
	{ in: 'a list', body: '- Shells\n- Harbor lights\n- End', line: 1 },
	{ in: 'a list in a list', body: '- Shells\n  - Harbor lights\n- End', line: 1 },
	{ in: 'a checklist', body: '- [ ] Shells\n- [x] Harbor lights\n- [ ] End', line: 1 },
	{ in: 'a quote', body: '> Shells\n>\n> Harbor lights\n>\n> End', line: 1 },
	{ in: 'a heading', body: 'Shells\n\n## Harbor lights\n\nEnd', line: 1 }
];
for (const where of WHERE)
	test(`Enter goes where the cursor is: in ${where.in}`, async ({ browser }) => {
		const { page, notebook } = await newOwner(browser, 'Lena');
		const id = await makeNote(page, notebook.id, { title: 'Tide', body: where.body });
		await page.goto(noteAt(notebook.id, id));
		await expect(noteText(page)).toContainText('End');
		const begun = ['Shells', 'Harbor lights', 'End'];
		expect(await lines(page)).toEqual(begun);

		// At the end, and words in the new line.
		await put(page, where.line, 13);
		await page.keyboard.press('Enter');
		await page.keyboard.type('Kelp', { delay: 20 });
		await expect.poll(() => lines(page)).toEqual(['Shells', 'Harbor lights', 'Kelp', 'End']);

		// In the middle: what is typed next is in front of the rest.
		await put(page, where.line, 6);
		await page.keyboard.press('Enter');
		await page.keyboard.type('Red', { delay: 20 });
		const all = ['Shells', 'Harbor', 'Red lights', 'Kelp', 'End'];
		await expect.poll(() => lines(page)).toEqual(all);
		await expect
			.poll(async () => (await serverNote(page, notebook.id, id)).body)
			.toMatch(/Harbor\n[\s\S]*Red lights\n[\s\S]*Kelp\n[\s\S]*End/);

		// Twice, at the start of a line: an empty one above it.
		if (where.in !== 'a line') return;
		await put(page, 0, 0);
		await page.keyboard.press('Enter');
		await page.keyboard.press('Enter');
		await page.keyboard.type('Low', { delay: 20 });
		await expect.poll(() => lines(page)).toEqual(['', '', 'LowShells', ...all.slice(1)]);
	});

for (const wait of [0, 10])
	test(`the cursor stays where it is put ${wait} ms after Backspace`, async ({ browser }) => {
		const { page, notebook } = await newOwner(browser, 'Lena');
		const body = 'Harbor lights\n\nNets\n\n- Shells and rope\n- End';
		const id = await makeNote(page, notebook.id, { title: 'Tide', body });
		await page.goto(noteAt(notebook.id, id));
		await expect(noteText(page)).toContainText('End');
		await put(page, 0, 6);
		await page.keyboard.press('Backspace');
		await page.waitForTimeout(wait);
		await put(page, 2, 6);
		await page.keyboard.type(' red', { delay: 20 });
		await expect
			.poll(() => lines(page))
			.toEqual(['Harbo lights', 'Nets', 'Shells red and rope', 'End']);
		// Typed at once, before the deletion is read.
		await put(page, 0, 5);
		await page.keyboard.press('Backspace');
		await page.waitForTimeout(wait);
		await put(page, 1, 4, 0);
		await page.keyboard.type('!');
		await page.keyboard.type('?');
		await expect
			.poll(() => lines(page))
			.toEqual(['Harb lights', 'Nets!?', 'Shells red and rope', 'End']);
	});

test('what is typed right after Backspace is all there while someone else writes', async ({
	browser,
	viewport,
	userAgent,
	isMobile
}) => {
	const { page: at, context: hers, notebook } = await newOwner(browser, 'Lena');
	const body = 'Harbor\n\nEnd';
	const id = await makeNote(at, notebook.id, { title: 'Tide', body });
	const storageState = await hers.storageState();
	const same = { viewport, userAgent, isMobile, hasTouch: isMobile, storageState };
	const [page, other] = await Promise.all(
		[0, 1].map(async () => (await browser.newContext(same)).newPage())
	);
	for (const p of [page, other]) {
		await p.goto(noteAt(notebook.id, id));
		await expect(noteText(p)).toContainText('End');
	}
	const keyboard = await page.context().newCDPSession(page);
	await put(page, 0, 6);
	await put(other, 1, 3);
	let over = false;
	const theirs = (async () => {
		while (!over) await other.keyboard.type('.', { delay: 15 });
	})();
	let want = 'Harbor';
	for (let i = 0; i < 25; i++) {
		// A word as a phone's keyboard makes it, begun in the same instant as the space.
		await page.keyboard.press('Backspace');
		await page.keyboard.insertText(' ');
		for (const text of ['r', 're', 'red']) {
			const at = text.length;
			await keyboard.send('Input.imeSetComposition', {
				text,
				selectionStart: at,
				selectionEnd: at
			});
		}
		await keyboard.send('Input.insertText', { text: 'red' });
		want = `${want.slice(0, -1)} red`;
		await page.waitForTimeout(i * 3);
	}
	over = true;
	await theirs;
	for (const p of [page, other])
		await expect.poll(async () => (await lines(p))[0].replaceAll('\u00a0', ' ')).toBe(want);
});
