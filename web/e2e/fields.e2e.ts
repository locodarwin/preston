// A field that is open on one device while another changes it: the title of a note and what
// its fields hold. The change shows at once, the cursor stays, and no words go.
import { expect, test, type Locator, type Page } from './test';
import { apiCall, newPerson, noteTitle, openNote, SIGNED_OUT } from './helpers';

const LONG = Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of what is known of it.`);

async function opened(page: Page, notebook: string) {
	const id = await openNote(page, notebook, { title: 'Harbor plans' });
	const field = async (name: string, kind: string, value: string) =>
		(
			(await apiCall(page, 'POST', `/notebooks/${notebook}/note-fields`, {
				...{ note_id: id, name, kind, value, sort_key: 'a0' }
			})) as { body: { id: string } }
		).body.id;
	const fields = {
		short: await field('Home', 'short_text', 'The mainland'),
		long: await field('Known', 'long_text', LONG.join('\n')),
		number: await field('Boats', 'number', '12')
	};
	const path = `/notebooks/${notebook}/`;
	const elsewhere = async (what: string, change: Record<string, string>) =>
		expect((await apiCall(page, 'PATCH', path + what, change)).status).toBe(200);
	const has = async (what: string, by = page) =>
		(await apiCall(by, 'GET', path + what)).body as Record<string, string>;
	return { id, fields, elsewhere, has };
}
/** Where the cursor is, as the words right before it. */
const before = (field: Locator) =>
	field.evaluate((el: HTMLInputElement) => el.value.slice(0, el.selectionStart!).slice(-8));
const cursorAt = (field: Locator, at: number) =>
	field.evaluate((el: HTMLInputElement, at) => {
		el.focus();
		el.setSelectionRange(at, at);
	}, at);

test('a change from another device shows in a field with the cursor in it', async ({ browser }) => {
	const { page, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Jo');
	const { id, fields, elsewhere } = await opened(page, notebook.id);
	const title = noteTitle(page);
	await expect(title).toHaveValue('Harbor plans');
	await cursorAt(title, 6);
	await elsewhere(`notes/${id}`, { title: 'Old Harbor plans, new' });
	await expect(title).toHaveValue('Old Harbor plans, new');
	await expect(title).toBeFocused();
	expect(await before(title)).toBe('d Harbor');
	// And goes on from there, also once that is saved.
	await page.keyboard.type(' boat');
	await expect
		.poll(
			async () =>
				(await apiCall(page, 'GET', `/notebooks/${notebook.id}/notes/${id}`)).body.title as string
		)
		.toBe('Old Harbor boat plans, new');
	await elsewhere(`notes/${id}`, { title: 'The Old Harbor boat plans' });
	await expect(title).toHaveValue('The Old Harbor boat plans');
	expect(await before(title)).toBe('bor boat');

	const long = page.getByRole('textbox', { name: 'Known' });
	const at = LONG.slice(0, 40).join('\n').length;
	await cursorAt(long, at);
	await elsewhere(`note-fields/${fields.long}`, { value: `First.\n${LONG.join('\n')}\nLast.` });
	await expect(long).toHaveValue(/^First\.[^]*Last\.$/);
	expect(await long.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(at + 7);

	// Nobody wrote anything here, so nothing is written over.
	await page.getByRole('textbox', { name: 'Home' }).focus();
	await elsewhere(`note-fields/${fields.long}`, { value: 'Short now.' });
	await expect(long).toHaveValue('Short now.');
});

test('what is typed and what comes from another device are both kept', async ({ browser }) => {
	const { page, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Jo');
	const { id, fields, elsewhere } = await opened(page, notebook.id);
	const has = async (what: string) =>
		(await apiCall(page, 'GET', `/notebooks/${notebook.id}/${what}`)).body as {
			title: string;
			value: string;
		};
	/** Types on in a field without a pause, while the other device changes it. */
	const both = async (field: Locator, change: () => Promise<void>) => {
		await field.focus();
		await page.keyboard.press('ControlOrMeta+End');
		const typed = page.keyboard.type(' and more of it typed here', { delay: 60 });
		await page.waitForTimeout(500);
		await change();
		await typed;
	};
	const title = noteTitle(page);
	await both(title, () => elsewhere(`notes/${id}`, { title: 'Old Harbor plans' }));
	await expect(title).toHaveValue(/^Old Harbor plans.*typed here$/);
	await expect.poll(async () => (await has(`notes/${id}`)).title).toBe(await title.inputValue());

	const home = page.getByRole('textbox', { name: 'Home' });
	await both(home, () => elsewhere(`note-fields/${fields.short}`, { value: 'On The mainland' }));
	await expect(home).toHaveValue(/^On The mainland.*typed here$/);
	const kept = async () => (await has(`note-fields/${fields.short}`)).value;
	await expect.poll(kept).toBe(await home.inputValue());
});

test('words of two people are both kept, though one left the field before the other’s came', async ({
	browser
}) => {
	const { page, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Jo');
	const { id, fields, has } = await opened(page, notebook.id);
	const context = await browser.newContext({ storageState: await page.context().storageState() });
	const other = await context.newPage();
	await other.goto(page.url());
	for (const [name, what, key] of [
		['Known', `note-fields/${fields.long}`, 'value'],
		['Title', `notes/${id}`, 'title']
	] as const) {
		const [mine, theirs] = [page, other].map((p) => p.getByRole('textbox', { name, exact: true }));
		await expect(mine).not.toHaveValue('');
		await expect(theirs).not.toHaveValue('');
		const was = await mine.inputValue();
		// Neither has what the other writes.
		await page.context().setOffline(true);
		await cursorAt(theirs, 0);
		await other.keyboard.type('Theirs: ');
		await theirs.blur();
		await expect.poll(async () => (await has(what, other))[key]).toBe(`Theirs: ${was}`);
		await mine.focus();
		await page.keyboard.press('ControlOrMeta+End');
		await page.keyboard.type(' and mine', { delay: 30 });
		await mine.blur();
		await page.context().setOffline(false);
		const both = `Theirs: ${was} and mine`;
		await expect.poll(async () => (await has(what, other))[key]).toBe(both);
		await expect(mine).toHaveValue(both);
		await expect(theirs).toHaveValue(both);
	}
});

test('two who type in one place of a title and of a field each have their words whole', async ({
	browser
}) => {
	const { page, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Jo');
	const { id, fields, has } = await opened(page, notebook.id);
	const context = await browser.newContext({ storageState: await page.context().storageState() });
	const other = await context.newPage();
	await other.goto(page.url());
	for (const [name, what, key, at] of [
		['Title', `notes/${id}`, 'title', 7],
		['Known', `note-fields/${fields.long}`, 'value', LONG[0].length + 1],
		['Home', `note-fields/${fields.short}`, 'value', 12]
	] as const) {
		const both = [page, other].map((p) => p.getByRole('textbox', { name, exact: true }));
		for (const field of both) {
			await expect(field).not.toHaveValue('');
			await cursorAt(field, at);
		}
		// At the end of what is there, or before the next word.
		const [first, last] = at === 12 ? [' ', ''] : ['', ' '];
		const words = ['tall ships out at sea', 'deep water in the bay'];
		await Promise.all([
			page.keyboard.type(first + words[0] + last, { delay: 170 }),
			other.keyboard.type(first + words[1] + last, { delay: 230 })
		]);
		for (const w of words)
			await expect.poll(async () => (await has(what))[key], `${name}: ${w}`).toContain(w);
		for (const field of both) await field.blur();
		await expect.poll(() => both[0].inputValue()).toBe(await both[1].inputValue());
		const said = (await has(what))[key];
		expect(await both[0].inputValue()).toBe(said);
		for (const w of words) expect(said.split(w)).toHaveLength(2);
	}
});
