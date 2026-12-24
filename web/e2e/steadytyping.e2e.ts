// Typing without a pause. It is saved all the while, so a tab that dies in the middle of it
// (out of memory, a crash, a power cut) takes only the last moment along: nothing hears of
// that, and all there is afterwards is what was saved. And saving disturbs no typing.
import { expect, test, type Page } from './test';
import {
	apiCall,
	make,
	makeNote,
	makeSubnotebook,
	newOwner,
	noteAt,
	noteText,
	noteTitle,
	serverNote
} from './helpers';

const WORDS = 'the boats came home before the storm broke over the bay and nobody could say how';
/** How much may be gone: half a second's typing, and a key or two on their way. */
const LAST = 14;

/** Types without a pause, and ends the tab with the last key. Returns another in its place. */
async function dies(page: Page): Promise<Page> {
	await page.keyboard.type(WORDS, { delay: 60 });
	const crashed = page.waitForEvent('crash');
	const cdp = await page.context().newCDPSession(page);
	void cdp.send('Page.crash').catch(() => {});
	// One opened before this could be in the process that dies.
	await crashed;
	return page.context().newPage();
}
/** How much of the words is in a text, from the first on. */
function kept(text: string): number {
	let n = 0;
	while (n < WORDS.length && text.includes(WORDS.slice(0, n + 1))) n++;
	return n;
}

test.beforeEach(({ browserName, isMobile }) => {
	test.skip(isMobile || browserName !== 'chromium', 'it is the same code there');
});

/** A person with a note open that has a field on it. */
async function at(browser: Parameters<typeof newOwner>[0]) {
	const { page, notebook } = await newOwner(browser, 'Owen');
	const shore = await makeSubnotebook(page, notebook.id, { name: 'Shore' });
	const id = await makeNote(page, notebook.id, { title: 'Boats', subnotebook_id: shore.id });
	const field = await make(page, notebook.id, 'note-fields', {
		note_id: id,
		name: 'Tide',
		kind: 'long_text',
		value: '',
		sort_key: 'a0'
	});
	await page.goto(noteAt(notebook.id, id));
	await expect(noteText(page)).toBeVisible();
	return { page, notebook: notebook.id, id, field };
}
/** What was typed comes to the server from the tab opened next. */
const comes = (read: () => Promise<string>) =>
	expect.poll(async () => kept(await read())).toBeGreaterThan(WORDS.length - LAST);

test('the text of a note', async ({ browser }) => {
	const { page, notebook, id } = await at(browser);
	await noteText(page).click();
	const other = await dies(page);
	await other.goto(noteAt(notebook, id));
	await comes(async () => (await serverNote(other, notebook, id)).body);
	await comes(() => noteText(other).innerText());
});

test('the text of a note as Markdown', async ({ browser }) => {
	const { page, notebook, id } = await at(browser);
	await page.getByRole('button', { name: 'Markdown', exact: true }).click();
	await page.getByRole('textbox', { name: 'Note as Markdown' }).click();
	const other = await dies(page);
	await other.goto(noteAt(notebook, id));
	await comes(async () => (await serverNote(other, notebook, id)).body);
});

test('its title', async ({ browser }) => {
	const { page, notebook, id } = await at(browser);
	await noteTitle(page).fill('');
	const other = await dies(page);
	await other.goto(noteAt(notebook, id));
	await comes(async () => (await serverNote(other, notebook, id)).title);
});

test('a field on it', async ({ browser }) => {
	const { page, notebook, field } = await at(browser);
	await page.getByRole('textbox', { name: 'Tide' }).click();
	const other = await dies(page);
	await other.goto('/');
	await comes(
		async () =>
			(await apiCall(other, 'GET', `/notebooks/${notebook}/note-fields/${field}`)).body.value
	);
});

test('a comment being written', async ({ browser }) => {
	const { page, notebook, id } = await at(browser);
	const comments = page.getByRole('button', { name: /^Comments on this note/ });
	if ((await comments.getAttribute('aria-pressed')) !== 'true') await comments.click();
	await page.getByRole('button', { name: 'Comment on the note' }).first().click();
	await expect(page.getByLabel('Your comment on the note')).toBeFocused();
	const other = await dies(page);
	await other.goto(noteAt(notebook, id));
	await expect(noteText(other)).toBeVisible();
	await comes(() =>
		other.evaluate(() =>
			Object.entries(localStorage)
				.filter(([k]) => k.startsWith('preston.drafts/'))
				.join()
		)
	);
});

test('the text of a template', async ({ browser }) => {
	const { page, notebook } = await at(browser);
	const template = await make(page, notebook, 'note-templates', { name: 'Voyage', sort_key: 'a0' });
	await page.goto(`/unfiled?ws=${notebook}&template=${template}`);
	await page.getByRole('textbox', { name: 'Text notes start with' }).click();
	const other = await dies(page);
	await other.goto('/');
	await comes(
		async () =>
			(await apiCall(other, 'GET', `/notebooks/${notebook}/note-templates/${template}`)).body.body
	);
});

test('the words in a shape of a drawing', async ({ browser }) => {
	const { page, notebook } = await at(browser);
	await noteText(page).click();
	await page.keyboard.type('/draw');
	await page.getByRole('option', { name: 'Drawing' }).click();
	await page
		.getByRole('dialog', { name: 'Insert a drawing' })
		.getByRole('button', { name: /Flowchart/ })
		.click();
	const editor = page.getByRole('dialog', { name: 'Edit Flowchart' });
	await editor
		.getByRole('application')
		.getByRole('button', { name: 'Diamond: Approved?' })
		.dblclick();
	await expect(editor.getByLabel('Words in the shape')).toBeFocused();
	const other = await dies(page);
	await other.goto('/');
	await comes(async () =>
		JSON.stringify((await apiCall(other, 'GET', `/notebooks/${notebook}/drawing-shapes`)).body)
	);
});

test('a word composed for longer than saving waits is not disturbed, wherever it is', async ({
	browser
}) => {
	const { page, notebook, id, field } = await at(browser);
	const cdp = await page.context().newCDPSession(page);
	const compose = async () => {
		await page.keyboard.type('Sea ', { delay: 60 });
		for (const text of ['う', 'うみ', 'うみへ', '海へ']) {
			await cdp.send('Input.imeSetComposition', {
				text,
				selectionStart: text.length,
				selectionEnd: text.length
			});
			await page.waitForTimeout(400);
		}
		await cdp.send('Input.insertText', { text: '海へ' });
		await page.keyboard.type(' again', { delay: 60 });
	};
	await noteText(page).click();
	await compose();
	await noteTitle(page).fill('');
	await compose();
	const tide = page.getByRole('textbox', { name: 'Tide' });
	await tide.click();
	await compose();
	const all = 'Sea 海へ again';
	await expect(noteText(page)).toHaveText(all);
	await expect(noteTitle(page)).toHaveValue(all);
	await expect(tide).toHaveValue(all);
	await expect
		.poll(async () => {
			const { title, body } = await serverNote(page, notebook, id);
			const res = await apiCall(page, 'GET', `/notebooks/${notebook}/note-fields/${field}`);
			return [title, body, res.body.value];
		})
		.toEqual([all, all, all]);
});
