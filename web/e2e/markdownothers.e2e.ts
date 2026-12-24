// Someone writes in a note's Markdown view while someone else writes in the same note: each
// letter goes where it was typed, whoever is where, and none of either's is lost.
import { expect, test, type Browser, type Page } from './test';
import { apiCall, makeNote, noteAt, OWNER } from './helpers';

test.use({ storageState: OWNER });
const body = (page: Page) => page.getByLabel('Note', { exact: true });
const markdown = (page: Page) => page.getByLabel('Note as Markdown');

/** A note that is open twice, the first time as Markdown. */
async function opened(page: Page, browser: Browser, isMobile: boolean, text: string) {
	await page.goto('/');
	const name = `Shells ${Date.now()}`;
	const ws: string = (await apiCall(page, 'POST', '/notebooks', { name })).body.id;
	const id = await makeNote(page, ws, { title: 'The harbor', body: text });
	const other = await (await browser.newContext({ storageState: OWNER })).newPage();
	for (const p of [page, other]) {
		await p.goto(noteAt(ws, id));
		await expect(body(p)).toContainText('End');
	}
	const saved = async () =>
		(await apiCall(page, 'GET', `/notebooks/${ws}/notes/${id}`)).body.body as string;
	await toggle(page, isMobile);
	await expect(markdown(page)).toHaveValue(/End/);
	return { other, saved };
}
async function toggle(page: Page, isMobile: boolean) {
	if (!isMobile) return page.getByRole('button', { name: 'Markdown', exact: true }).click();
	const done = page.getByRole('button', { name: 'Done', exact: true });
	if (await done.isVisible()) await done.click();
	await page.getByRole('button', { name: 'More for this note' }).click();
	await page.getByRole('menuitem', { name: /^(Edit as Markdown|Show formatted)$/ }).click();
}

/** Puts the cursor right after some words of the Markdown. */
const after = (page: Page, words: string) =>
	markdown(page).evaluate((el: HTMLTextAreaElement, words) => {
		el.focus();
		const at = el.value.indexOf(words) + words.length;
		el.setSelectionRange(at, at);
	}, words);
/** Puts the cursor right after some words of the note, or right before them. */
async function inNote(page: Page, words: string, isBefore = false) {
	await body(page).focus();
	// Given the focus, the editor puts its own cursor back a moment later.
	await page.waitForTimeout(200);
	await body(page).evaluate(
		(el, { words, isBefore }) => {
			const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
			while (walk.nextNode()) {
				const at = walk.currentNode.textContent!.indexOf(words);
				if (at >= 0)
					return getSelection()!.collapse(walk.currentNode, isBefore ? at : at + words.length);
			}
		},
		{ words, isBefore }
	);
	// The editor hears of the cursor's move a moment after it.
	await page.waitForTimeout(100);
}
const SAID = ' and then we walked along the beach until the tide came in';

test('what is typed as Markdown stays in its line while someone writes above it and below it', async ({
	page,
	browser,
	isMobile
}) => {
	const { other, saved } = await opened(page, browser, isMobile, 'Harbor\n\nMiddle\n\nEnd');
	await after(page, 'Middle');
	const around = async () => {
		for (let k = 0; k < 6; k++) {
			await inNote(other, k % 2 ? 'End' : 'Harbor');
			await other.keyboard.type(` up${k}`, { delay: 60 });
		}
	};
	await Promise.all([page.keyboard.type(SAID, { delay: 90 }), around()]);
	await expect.poll(saved).toContain(`Middle${SAID}`);
	for (let k = 0; k < 6; k++) await expect.poll(saved).toContain(` up${k}`);
});

for (const [name, text] of [
	['a list', 'Harbor\n\n- Nets\n- End'],
	['a line', 'Harbor\n\nEnd']
] as const)
	test(`the empty last line stays for whoever begins in it, after ${name}`, async ({
		page,
		browser,
		isMobile
	}) => {
		const { other, saved } = await opened(page, browser, isMobile, text);
		await after(page, 'Harbor');
		await inNote(other, 'End');
		if (name === 'a line') await other.keyboard.press('Enter');
		else await body(other).locator('p').last().click();
		await other.waitForTimeout(800);
		const theirs = 'A line of my own at the end of it all';
		const later = async () => {
			await other.waitForTimeout(300);
			await other.keyboard.type(theirs, { delay: 120 });
		};
		await Promise.all([page.keyboard.type(SAID, { delay: 80 }), later()]);
		await expect.poll(saved).toContain(`Harbor${SAID}`);
		await expect.poll(saved).toContain(theirs);
	});

for (const [name, typed] of [
	['a list with asterisks', '\n\n* one\n* two'],
	['italics with underscores', ' _word_']
] as const)
	for (const [place, line] of [
		['a line with a break', 'Harbor\\\nand lights'],
		['a list in a list', '- Harbor\n  - lights']
	] as const)
		test(`the view goes on following the note after ${name} was typed: ${place}`, async ({
			page,
			browser,
			isMobile
		}) => {
			const { other, saved } = await opened(
				page,
				browser,
				isMobile,
				`Top\n\nBetween\n\n${line}\n\nEnd`
			);
			await after(page, 'Top');
			await page.keyboard.type(typed, { delay: 30 });
			await expect(body(other)).toContainText(name === 'a list with asterisks' ? 'two' : 'word');
			await inNote(other, 'Harbor');
			await other.keyboard.press('Enter');
			await other.keyboard.type('Red', { delay: 40 });
			await expect(markdown(page)).toHaveValue(/Red/);
			// What was typed is as it was typed, and the cursor is still there.
			await expect(markdown(page)).toHaveValue(new RegExp(typed.trim().replace(/[*]/g, '\\*')));
			await page.keyboard.type('!');
			await expect(markdown(page)).toHaveValue(
				new RegExp(`${typed.trim().replace(/[*]/g, '\\*')}!`)
			);
			await after(page, 'lights');
			await page.keyboard.type(' that never go out', { delay: 40 });
			await expect.poll(saved).toContain('lights that never go out');
			await expect.poll(saved).toContain('Red');
		});

for (const [name, remove, left] of [
	['in the middle', 'butter\\\n', ['Milk', 'End']],
	['first', 'Milk\\\n', ['butter', 'End']]
] as const)
	for (const how of ['at once', 'one offline'] as const)
		test(`a line deleted as Markdown, ${name}, leaves the others whole for two who write there ${how}`, async ({
			page,
			browser,
			isMobile
		}) => {
			const { other, saved } = await opened(page, browser, isMobile, 'Milk\\\nbutter\\\nEnd');
			await markdown(page).evaluate((el: HTMLTextAreaElement, remove) => {
				el.focus();
				el.setSelectionRange(el.value.indexOf(remove), el.value.indexOf(remove) + remove.length);
			}, remove);
			await page.keyboard.press('Delete');
			const gone = remove.slice(0, -2);
			await expect(body(other)).not.toContainText(gone);
			await toggle(page, isMobile);
			await expect(body(page)).not.toContainText(gone);
			await inNote(page, left[0], true);
			await inNote(other, 'End');
			if (how === 'one offline') {
				await other.context().setOffline(true);
				await other.keyboard.type(' and flour', { delay: 20 });
				await page.keyboard.type('Fresh ', { delay: 20 });
				await expect.poll(saved).toContain('Fresh ');
				await other.context().setOffline(false);
			} else
				await Promise.all([
					page.keyboard.type('Fresh ', { delay: 60 }),
					other.keyboard.type(' and flour', { delay: 40 })
				]);
			await expect.poll(saved, { timeout: 15_000 }).toBe(`Fresh ${left[0]}\\\nEnd and flour`);
			for (const p of [page, other]) await expect(body(p)).toContainText('End and flour');
		});

test('what is typed goes on in its line after a rest, with a new line of theirs right above it', async ({
	page,
	browser,
	isMobile
}) => {
	const { other, saved } = await opened(page, browser, isMobile, 'Top\n\nMiddle\n\nEnd');
	await after(page, 'Middle');
	await page.keyboard.type(' _x_ and so on it went', { delay: 30 });
	await expect(body(other)).toContainText('so on it went');
	await inNote(other, 'Top');
	await other.keyboard.press('Enter');
	await other.keyboard.type('Theirs', { delay: 40 });
	await inNote(other, 'End');
	await other.keyboard.type(' up', { delay: 40 });
	// More than the time after which a line may be written as the note writes it.
	await page.waitForTimeout(3500);
	await page.keyboard.type(' and mine *so', { delay: 30 });
	await inNote(other, 'Theirs');
	await other.keyboard.type(' too', { delay: 40 });
	await page.waitForTimeout(3500);
	await page.keyboard.type('*!');
	await expect
		.poll(saved)
		.toBe('Top\n\nTheirs too\n\nMiddle *x* and so on it went and mine *so*!\n\nEnd up');
	await expect(markdown(page)).toHaveValue(
		/Theirs too\n\nMiddle _x_ and so on it went and mine \*so\*!/
	);
});

test('a line both have changed does not keep the rest from being shown', async ({
	page,
	browser,
	isMobile
}) => {
	const { other, saved } = await opened(
		page,
		browser,
		isMobile,
		'Notes\n\n- Harbor\n  - lights\n\nEnd'
	);
	await after(page, 'Notes');
	await page.keyboard.type(' _x_', { delay: 30 });
	await expect(body(other)).toContainText('Notes x');
	await after(page, 'lights');
	const said = ' that never go out at all, not even in the storm of that winter';
	const theirs = async () => {
		await inNote(other, 'Notes');
		await other.keyboard.type('y');
		await inNote(other, 'End');
		await other.keyboard.type(' up', { delay: 40 });
		await expect(markdown(page)).toHaveValue(/End up/, { timeout: 2000 });
	};
	await Promise.all([page.keyboard.type(said, { delay: 90 }), theirs()]);
	await expect.poll(saved).toContain(`lights${said}`);
	await expect.poll(saved).toContain('Notesy *x*');
});

test('words someone is typing in a line that is deleted as Markdown are in their Recovered text', async ({
	page,
	browser,
	isMobile
}) => {
	const { other, saved } = await opened(page, browser, isMobile, 'Milk\\\nbutter\\\nEnd');
	await inNote(other, 'butter');
	await other.context().setOffline(true);
	await other.keyboard.type(' from the farm over the hill', { delay: 20 });
	await markdown(page).fill('Milk\\\nEnd');
	await expect.poll(saved).toBe('Milk\\\nEnd');
	await other.context().setOffline(false);
	await expect(body(other)).not.toContainText('farm');
	await expect(
		other.getByRole('alert').filter({ hasText: 'Some of your words lost their place' })
	).toBeVisible();
	await other.goto('/recovered');
	await expect(other.getByText('from the farm over the hill')).toBeVisible();
});
