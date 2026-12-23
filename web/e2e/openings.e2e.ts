// A paragraph may begin with a short word and a dot, or with a year. None of them is
// a list's marker, however the words get there: typed, pasted, read from Markdown.
import { expect, test, type Page } from '@playwright/test';
import { apiCall, makeNote, noteAt, noteText, OWNER, serverNote } from './helpers';

test.use({ storageState: OWNER });

const WORDS = [
	'Mr. Vale waited.',
	'No. She would not.',
	'St. Ives was far.',
	'Dr. Lind laughed.',
	'A. A. Milne wrote it.',
	'I. Compton came.',
	'IV. The gate',
	'M. Dupont left.',
	'e.g. the tide',
	'vs. the wind',
	'a) or b), she said.'
];
const YEARS = ['1984. It was a hard year.'];
const ALL = [...WORDS, ...YEARS];

async function seed(page: Page, body?: string) {
	await page.goto('/');
	const ws: string = (await apiCall(page, 'POST', '/notebooks', { name: `Words ${Date.now()}` }))
		.body.id;
	const id = await makeNote(page, ws, { title: 'Openings', body });
	await page.goto(noteAt(ws, id));
	await expect(noteText(page)).toBeVisible();
	return { ws, id };
}
/** Each block of the text: what kind it is, and its words. */
const blocks = (page: Page) =>
	noteText(page).evaluate((el) => [...el.children].map((c) => `${c.tagName} ${c.textContent}`));
const paragraphs = (all: string[]) => all.map((w) => `P ${w}`);
/** Pastes plain words into what has the focus. */
const paste = (page: Page, text: string) =>
	page.evaluate((text) => {
		const dt = new DataTransfer();
		dt.setData('text/plain', text);
		const event = new ClipboardEvent('paste', {
			clipboardData: dt,
			bubbles: true,
			cancelable: true
		});
		document.activeElement!.dispatchEvent(event);
	}, text);
async function toggle(page: Page, isMobile: boolean) {
	if (!isMobile) return page.getByRole('button', { name: 'Markdown', exact: true }).click();
	const done = page.getByRole('button', { name: 'Done', exact: true });
	if (await done.isVisible()) await done.click();
	await page.getByRole('button', { name: 'More for this note' }).click();
	await page.getByRole('menuitem', { name: /^(Edit as Markdown|Show formatted)$/ }).click();
}

test('typed, they stay the words they are, in the note, its Markdown and after a reload', async ({
	page,
	isMobile
}) => {
	const { ws, id } = await seed(page);
	await noteText(page).click();
	for (const [i, words] of ALL.entries()) {
		if (i) await page.keyboard.press('Enter');
		await page.keyboard.type(words);
	}
	expect(await blocks(page)).toEqual(paragraphs(ALL));
	const written = ALL.join('\n\n').replace('1984.', '1984\\.');
	await expect.poll(async () => (await serverNote(page, ws, id)).body.trim()).toBe(written);

	// Edited as Markdown and back.
	await toggle(page, isMobile);
	const source = page.getByLabel('Note as Markdown');
	await expect(source).toHaveValue(written);
	await source.focus();
	await page.keyboard.press('ControlOrMeta+End');
	await page.keyboard.type('\n\nMrs. Vale too.');
	await toggle(page, isMobile);
	await expect(noteText(page)).toBeVisible();
	expect(await blocks(page)).toEqual(paragraphs([...ALL, 'Mrs. Vale too.']));
	await expect
		.poll(async () => (await serverNote(page, ws, id)).body.trim())
		.toBe(`${written}\n\nMrs. Vale too.`);
	await page.reload();
	await expect.poll(() => blocks(page)).toEqual(paragraphs([...ALL, 'Mrs. Vale too.']));
});

test('typed at the front of words already there, they stay too', async ({ page }) => {
	await seed(page);
	await noteText(page).click();
	for (const [i, words] of ALL.entries()) {
		const at = words.indexOf(' ');
		if (i) await page.keyboard.press('Enter');
		await page.keyboard.type(words.slice(at + 1));
		await page.keyboard.press('Home');
		await page.keyboard.type(words.slice(0, at + 1));
		await page.keyboard.press('End');
	}
	expect(await blocks(page)).toEqual(paragraphs(ALL));
	// A number that counts starts a list still.
	await page.keyboard.press('Enter');
	await page.keyboard.type('1. Milk');
	expect(await blocks(page)).toContain('OL Milk');
});

test('pasted as plain words, one or several at a time, they stay', async ({ page }) => {
	await seed(page);
	await noteText(page).click();
	for (const [i, words] of ALL.entries()) {
		if (i) await page.keyboard.press('Enter');
		await paste(page, words);
	}
	expect(await blocks(page)).toEqual(paragraphs(ALL));
	await page.keyboard.press('Enter');
	await paste(page, ALL.join('\n'));
	expect(await blocks(page)).toEqual(paragraphs([...ALL, ...ALL]));
});

test('in Markdown the server is given, words stay words', async ({ page }) => {
	const md = WORDS.join('\n\n');
	const { ws, id } = await seed(page, md);
	await expect.poll(() => blocks(page)).toEqual(paragraphs(WORDS));
	expect((await serverNote(page, ws, id)).body.trim()).toBe(md);
	const { body } = await apiCall(page, 'GET', `/notebooks/${ws}/notes/${id}`);
	expect(body.name).toBe('Openings');
});

test('in a comment they stay as they were typed', async ({ page }) => {
	await seed(page);
	await page.getByRole('button', { name: /^Comments on this note/ }).click();
	await page.getByRole('button', { name: 'Comment on the note' }).first().click();
	const box = page.getByLabel('Your comment on the note');
	await expect(box).toBeFocused();
	for (const [i, words] of ALL.entries()) {
		if (i) await page.keyboard.press('Enter');
		await page.keyboard.type(words);
	}
	await page.getByRole('button', { name: 'Comment', exact: true }).click();
	const thread = page.getByRole('article', { name: 'Comments on the note' });
	for (const words of ALL) await expect(thread.getByText(words, { exact: true })).toBeVisible();
	await expect(thread.locator('ol')).toHaveCount(0);
});
