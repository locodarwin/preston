// Tags: put on a note and on several, taken off, looked up, renamed and merged everywhere,
// by one person on two devices and by people who don't see the same notes.
import { expect, test, type Browser, type Page } from './test';
import { axe } from './axe';
import {
	anotherDevice,
	apiCall,
	controlled,
	hold,
	make,
	makeNote,
	makeSubnotebook,
	newMember,
	newOwner,
	newPerson,
	noteAt,
	noteText,
	serverNote,
	SIGNED_OUT,
	sortKey,
	synced
} from './helpers';

const chips = (page: Page) =>
	page.locator('.leaf').getByRole('list', { name: 'Tags' }).getByRole('link');
const addTag = (page: Page) =>
	page.locator('.leaf').getByRole('button', { name: 'Add a tag', exact: true });
const box = (page: Page) => page.getByRole('dialog', { name: /^Tags of / });
const field = (page: Page) => box(page).getByRole('combobox', { name: 'Add a tag' });
const on = (page: Page) => box(page).getByRole('button', { name: /^Take off/ });
const options = (page: Page) => box(page).getByRole('option');
const row = (page: Page, title: string) =>
	page
		.getByRole('navigation', { name: /^Notes in / })
		.locator('[data-note-row]')
		.filter({ hasText: title });
const bar = (page: Page) => page.getByRole('group', { name: 'Selected notes' });
const toast = (page: Page, text: string | RegExp) =>
	page.locator('.toast').filter({ hasText: text });
const undo = (page: Page, text: string | RegExp) =>
	toast(page, text).getByRole('button', { name: 'Undo' }).click();
const main = (page: Page) => page.getByRole('main');

const tagsOf = async (page: Page, ws: string, id: string) => (await serverNote(page, ws, id)).tags;
const tag = (page: Page, ws: string, id: string, tags: string[]) =>
	apiCall(page, 'PATCH', `/notebooks/${ws}/notes/${id}`, { tags });

/** Someone with a subnotebook of notes, each with the tags given: their IDs by title. */
async function house(browser: Browser, notes: Record<string, string[]>) {
	const made = await newPerson(() => browser.newContext(SIGNED_OUT), 'Tess');
	const { page, notebook } = made;
	const ws = notebook.id;
	const place = (await makeSubnotebook(page, ws, { name: 'House' })).id;
	const ids: Record<string, string> = {};
	for (const [i, [title, tags]] of Object.entries(notes).entries())
		ids[title] = await make(page, ws, 'notes', {
			subnotebook_id: place,
			sort_key: sortKey(i),
			title,
			tags
		});
	return { ...made, ws, place, ids };
}

test('a tag goes on a note under its title, and comes off', async ({ browser }) => {
	const { page, ws, ids } = await house(browser, {
		Gutter: [],
		Paint: ['Garden', 'plan'],
		Fence: ['plan']
	});
	await apiCall(page, 'PATCH', `/notebooks/${ws}/notes/${ids.Gutter}`, {
		body: 'Not a tag: #loft.'
	});
	const id = ids.Gutter!;
	await page.goto(noteAt(ws, id));
	await addTag(page).click();
	await expect(field(page)).toBeFocused();
	// Those there are, the most used first.
	await expect(options(page)).toHaveText(['plan', 'Garden']);
	await axe(page);
	await page.keyboard.type('two words');
	await expect(options(page)).toHaveText(['New tag “two-words”']);
	await page.keyboard.press('Enter');
	await expect(on(page)).toHaveCount(1);
	// The way it is written already, and ended by a comma.
	await page.keyboard.type('garden,');
	await expect(on(page)).toHaveCount(2);
	await expect(field(page)).toHaveValue('');
	await page.keyboard.type('pl');
	await page.keyboard.press('Enter');
	await expect(on(page)).toHaveCount(3);
	// One it has is not offered again, nor put on twice.
	await page.keyboard.type('PLAN');
	await expect(box(page)).toContainText('It has that tag already.');
	await page.keyboard.press('Enter');
	await expect(on(page)).toHaveCount(3);
	// Enter with nothing typed ends it, and the keyboard is where it was.
	await page.keyboard.press('Enter');
	await expect(box(page)).toHaveCount(0);
	await expect(addTag(page)).toBeFocused();
	await expect(chips(page)).toHaveText(['#two-words', '#Garden', '#plan']);
	await expect.poll(() => tagsOf(page, ws, id)).toEqual(['two-words', 'Garden', 'plan']);
	await axe(page);

	await addTag(page).click();
	await box(page).getByRole('button', { name: 'Take off #Garden' }).click();
	await box(page).getByRole('button', { name: 'Done' }).click();
	await expect(chips(page)).toHaveText(['#two-words', '#plan']);
	await expect.poll(() => tagsOf(page, ws, id)).toEqual(['two-words', 'plan']);
	await undo(page, 'Took off #Garden');
	await expect
		.poll(async () => (await tagsOf(page, ws, id)).sort())
		.toEqual(['Garden', 'plan', 'two-words']);
	// Its text was never touched, nor read.
	expect((await serverNote(page, ws, id)).body.trim()).toBe('Not a tag: #loft.');
	const there = (await apiCall(page, 'GET', `/notebooks/${ws}/tags`)).body as { tag: string }[];
	expect(JSON.stringify(there)).not.toContain('loft');

	// A chip leads to every note with the tag.
	await chips(page).filter({ hasText: '#plan' }).click();
	await expect(page).toHaveURL(/\/tags\/plan$/);
	await expect(page.getByRole('list', { name: 'Notes with #plan' }).getByRole('link')).toHaveCount(
		3
	);
});

test('a tag that is only half typed is never put on', async ({ browser }) => {
	const { page, ws, ids } = await house(browser, { Gutter: [], Paint: ['plan'] });
	const id = ids.Gutter!;
	await page.goto(noteAt(ws, id));
	const type = async (words: string) => {
		await addTag(page).click();
		await expect(field(page)).toHaveValue('');
		await page.keyboard.type(words);
		await expect(options(page).last()).toContainText('New tag');
	};
	// The box closed.
	await type('hou');
	await page.keyboard.press('Escape');
	await expect(box(page)).toHaveCount(0);
	// The page lost.
	await type('gar');
	await page.reload();
	await expect(addTag(page)).toBeVisible();
	// Another note, by the browser's own way back, with the box open.
	await page.goto(noteAt(ws, ids.Paint!));
	await expect(chips(page)).toHaveText(['#plan']);
	await page.goto(noteAt(ws, id));
	await type('fen');
	await page.goBack();
	await expect(chips(page)).toHaveText(['#plan']);
	await expect(box(page)).toHaveCount(0);
	await synced(page);
	expect(await tagsOf(page, ws, id)).toEqual([]);
	expect(await tagsOf(page, ws, ids.Paint!)).toEqual(['plan']);
});

test('T asks for a tag for the note in the list or the one open, and never while writing', async ({
	browser,
	isMobile
}) => {
	test.skip(isMobile, 'a phone has no keys');
	const { page, ws, place, ids } = await house(browser, { Gutter: [], Paint: [] });
	await page.goto(`/subnotebooks/${place}?ws=${ws}&note=${ids.Gutter}`);
	await row(page, 'Paint').focus();
	await page.keyboard.press('t');
	await expect(box(page)).toHaveAccessibleName('Tags of Paint');
	await page.keyboard.type('blue');
	await page.keyboard.press('Enter');
	await page.keyboard.press('Escape');
	await expect(row(page, 'Paint')).toBeFocused();
	await expect.poll(() => tagsOf(page, ws, ids.Paint!)).toEqual(['blue']);

	// With the keyboard nowhere, the note that is open.
	await page.evaluate(() => (document.activeElement as HTMLElement).blur());
	await page.keyboard.press('t');
	await expect(box(page)).toHaveAccessibleName('Tags of Gutter');
	await page.keyboard.press('Escape');

	await noteText(page).click();
	await page.keyboard.type('to the tip');
	await expect(box(page)).toHaveCount(0);
	await expect(noteText(page)).toContainText('to the tip');

	// The second key of G then T is not a T.
	await page.evaluate(() => (document.activeElement as HTMLElement).blur());
	await page.keyboard.press('g');
	await page.keyboard.press('t');
	await expect(page).toHaveURL(/\/trash$/);
	await expect(box(page)).toHaveCount(0);
	// And with no note about, T is nothing.
	await page.keyboard.press('t');
	await expect(box(page)).toHaveCount(0);
});

test('several notes get a tag and lose one together, with one Undo', async ({
	browser,
	isMobile
}) => {
	const { page, ws, place, ids } = await house(browser, {
		Gutter: ['house', 'old'],
		Paint: ['House', 'blue'],
		Fence: ['old', 'house']
	});
	const all = async () =>
		Promise.all(['Gutter', 'Paint', 'Fence'].map((t) => tagsOf(page, ws, ids[t]!)));
	await page.goto(`/subnotebooks/${place}?ws=${ws}`);
	await expect(row(page, 'Fence')).toBeVisible();
	await page.getByRole('button', { name: 'Select notes' }).click();
	await bar(page).getByRole('button', { name: 'Select all' }).click();
	// All that the bar has is in it, however narrow the list.
	const [whole, last] = await Promise.all([
		bar(page).boundingBox(),
		bar(page).getByRole('button', { name: 'Move to the trash' }).boundingBox()
	]);
	expect(last!.x + last!.width).toBeLessThanOrEqual(whole!.x + whole!.width);
	await bar(page).getByRole('button', { name: 'Tags…' }).click();
	await expect(box(page)).toHaveAccessibleName('Tags of 3 notes');
	// In common, whatever the capitals.
	await expect(box(page)).toContainText('On all 3 notes');
	await expect(on(page)).toHaveCount(1);
	await axe(page);
	await page.keyboard.type('plan');
	await page.keyboard.press('Enter');
	await expect(on(page)).toHaveCount(2);
	await box(page).getByRole('button', { name: 'Take off #house' }).click();
	await expect(on(page)).toHaveCount(1);
	if (isMobile) await box(page).getByRole('button', { name: 'Done' }).tap();
	else await page.keyboard.press('Escape');
	await expect.poll(all).toEqual([
		['old', 'plan'],
		['blue', 'plan'],
		['old', 'plan']
	]);
	// They are still selected, for whatever is next.
	await expect(bar(page)).toContainText('3 selected');
	await undo(page, 'Added #plan and took off #house');
	await expect
		.poll(async () => (await all()).map((t) => t.sort()))
		.toEqual([
			['house', 'old'],
			['House', 'blue'],
			['house', 'old']
		]);
});

test('a note in the list is tagged from its menu, and a locked one is not', async ({
	browser,
	isMobile
}) => {
	const { page, ws, place, ids } = await house(browser, { Gutter: ['house'], Paint: [] });
	await page.goto(`/subnotebooks/${place}?ws=${ws}`);
	const menu = async (title: string) => {
		if (isMobile) await hold(row(page, title));
		else await row(page, title).click({ button: 'right' });
	};
	await menu('Paint');
	await page.getByRole('menuitem', { name: /^Tags…/ }).click();
	await expect(box(page)).toHaveAccessibleName('Tags of Paint');
	await options(page).filter({ hasText: 'house' }).click();
	await box(page).getByRole('button', { name: 'Done' }).click();
	await expect.poll(() => tagsOf(page, ws, ids.Paint!)).toEqual(['house']);

	const me = (await apiCall(page, 'GET', '/me')).body.id;
	await apiCall(page, 'PATCH', `/notebooks/${ws}/notes/${ids.Gutter}`, {
		locked_by: me,
		locked_at: new Date().toISOString()
	});
	await page.goto(noteAt(ws, ids.Gutter!));
	await expect(page.locator('.locked-by')).toBeVisible();
	await expect(chips(page)).toHaveText(['#house']);
	await expect(addTag(page)).toHaveCount(0);
});

test('the tags page has them as a tree, and one is found by typing', async ({
	browser,
	isMobile
}) => {
	const { page, ws, ids } = await house(browser, {
		Gutter: ['house/roof', 'plan'],
		Paint: ['house', 'house/walls'],
		Boat: ['2027']
	});
	await page.goto(`/tags?ws=${ws}`);
	const list = main(page).getByRole('list', { name: 'Tags' }).getByRole('link');
	await expect(list).toHaveText([
		/^\s*2027\s*1 note$/,
		/^\s*house\s*2 notes$/,
		/^\s*roof\s*1 note$/,
		/^\s*walls\s*1 note$/,
		/^\s*plan\s*1 note$/
	]);
	await expect(list.nth(2)).toHaveAccessibleName('house/roof, 1 note');
	await axe(page);
	if (!isMobile) {
		// One Tab stop, and the arrows from there.
		await list.first().focus();
		await page.keyboard.press('ArrowDown');
		await expect(list.nth(1)).toBeFocused();
		await page.keyboard.press('End');
		await expect(list.last()).toBeFocused();
	}
	await main(page).getByLabel('Find a tag').fill('ROOF');
	await expect(list).toHaveCount(1);
	await list.click();
	await expect(page).toHaveURL(/\/tags\/house\/roof$/);
	await expect(page).toHaveTitle('#house/roof · Preston');

	// Up to the one it is in, which has its notes and those of the tags in it.
	const where = page.getByRole('navigation', { name: 'Where this tag is' });
	await where.getByRole('link', { name: 'house' }).click();
	await expect(page.getByRole('heading', { level: 1 })).toHaveText('#house');
	const notes = page.getByRole('list', { name: 'Notes with #house' }).getByRole('link');
	await expect(notes).toHaveText([/Gutter.*#house\/roof.*House/s, /Paint.*House/s]);
	await expect(page.getByRole('region', { name: 'Tags in it' }).getByRole('link')).toHaveText([
		/roof/,
		/walls/
	]);
	await axe(page);
	await notes.first().click();
	await expect(page).toHaveURL(new RegExp(`note=${ids.Gutter}`));

	// From the palette, a tag by its name and the page of all of them.
	await page.keyboard.press('Escape');
	await page.keyboard.press('ControlOrMeta+k');
	const search = page.getByRole('dialog', { name: 'Command palette' });
	await search.getByRole('combobox').fill('#house/w');
	await search.getByRole('option', { name: /#house\/walls Tag, 1 note/ }).click();
	await expect(page).toHaveURL(/\/tags\/house\/walls$/);
	await page.keyboard.press('ControlOrMeta+k');
	await search.getByRole('combobox').fill('go to tags');
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/\/tags$/);
	// One nobody has.
	await page.goto('/tags/nothing');
	await expect(main(page)).toContainText('No note has #nothing');
	await axe(page);
});

test('a tag is renamed, merged and taken off everywhere, offline too, each with one Undo', async ({
	browser
}) => {
	const { page, context, ws, ids } = await house(browser, {
		Gutter: ['house', 'plan'],
		Paint: ['House/walls'],
		Fence: ['home', 'house'],
		Boat: ['house']
	});
	const me = (await apiCall(page, 'GET', '/me')).body.id;
	await apiCall(page, 'PATCH', `/notebooks/${ws}/notes/${ids.Gutter}`, { body: 'The #house.' });
	await apiCall(page, 'PATCH', `/notebooks/${ws}/notes/${ids.Boat}`, {
		locked_by: me,
		locked_at: new Date().toISOString()
	});
	const all = () =>
		Promise.all(['Gutter', 'Paint', 'Fence', 'Boat'].map((t) => tagsOf(page, ws, ids[t]!)));
	const before = await all();
	await page.goto(`/tags/house?ws=${ws}`);
	await synced(page);
	await controlled(page);
	await page.reload();
	await expect(main(page).getByRole('button', { name: 'Rename…' })).toBeVisible();
	await context.setOffline(true);

	await main(page).getByRole('button', { name: 'Rename…' }).click();
	const ask = page.getByRole('dialog');
	await expect(ask.getByLabel('New name')).toBeFocused();
	await expect(ask.getByLabel('New name')).toHaveValue('house');
	await page.keyboard.type('cottage/house');
	await expect(ask).toContainText('3 notes will change.');
	await expect(ask).toContainText('1 note with it stays as before');
	await axe(page);
	// Not into itself.
	await ask.getByLabel('New name').fill('house/old');
	await expect(ask).toContainText('A tag cannot go inside itself.');
	await ask.getByRole('button', { name: 'Rename' }).click({ force: true });
	await expect(ask).toBeVisible();
	// Nor is another there without a word of it.
	await ask.getByLabel('New name').fill('HOME');
	await expect(ask).toContainText('There is a #home already, so the two become one.');
	await expect(ask.getByRole('button', { name: 'Merge' })).toBeVisible();
	await ask.getByLabel('New name').fill('cottage');
	await ask.getByRole('button', { name: 'Rename' }).click();
	await expect(page).toHaveURL(/\/tags\/cottage$/);
	await expect(toast(page, 'Renamed #house to #cottage on 3 notes')).toBeVisible();
	await expect(
		page.getByRole('list', { name: 'Notes with #cottage' }).getByRole('link')
	).toHaveCount(3);
	expect(await all().catch(() => before)).toEqual(before);
	await context.setOffline(false);
	await expect
		.poll(all)
		.toEqual([['cottage', 'plan'], ['cottage/walls'], ['home', 'cottage'], ['house']]);
	expect((await serverNote(page, ws, ids.Gutter!)).body.trim()).toBe('The #house.');
	await undo(page, 'Renamed #house');
	await expect(page).toHaveURL(/\/tags\/house$/);
	await expect.poll(all).toEqual(before);

	await main(page).getByRole('button', { name: 'Merge into…' }).click();
	await ask.getByLabel('Merge it into').selectOption('home');
	await expect(ask).toContainText('3 notes will change.');
	await axe(page);
	await ask.getByRole('button', { name: 'Merge' }).click();
	await expect(page).toHaveURL(/\/tags\/home$/);
	await expect.poll(all).toEqual([['home', 'plan'], ['home/walls'], ['home'], ['house']]);
	await undo(page, 'Merged #house into #home');
	await expect
		.poll(async () => (await all()).map((t) => t.sort()))
		.toEqual(before.map((t) => [...t].sort()));

	await page.goto('/tags/house');
	await main(page).getByRole('button', { name: 'Take off all notes…' }).click();
	await expect(ask).toContainText('It comes off 3 notes.');
	await expect(ask).toContainText('The tags inside it come off too.');
	await axe(page);
	await ask.getByRole('button', { name: 'Take off' }).click();
	await expect.poll(all).toEqual([['plan'], [], ['home'], ['house']]);
	await undo(page, 'Took #house off 3 notes');
	await expect
		.poll(async () => (await all()).map((t) => t.sort()))
		.toEqual(before.map((t) => [...t].sort()));
});

test('two devices each add a tag while apart, and both are there', async ({ browser }) => {
	const { page, context, ws, ids } = await house(browser, { Gutter: ['house'] });
	const id = ids.Gutter!;
	const { other, page: phone } = await anotherDevice(context);
	for (const p of [page, phone]) {
		await p.goto(noteAt(ws, id));
		await expect(chips(p)).toHaveText(['#house']);
		await synced(p);
	}
	const add = async (p: Page, name: string) => {
		await addTag(p).click();
		await p.keyboard.type(`${name},`);
		await expect(on(p).filter({ has: p.locator('svg') })).not.toHaveCount(1);
		await p.keyboard.press('Escape');
	};
	await other.setOffline(true);
	await add(phone, 'roof');
	await add(page, 'plan');
	await expect.poll(() => tagsOf(page, ws, id)).toEqual(['house', 'plan']);
	await other.setOffline(false);
	await expect.poll(() => tagsOf(page, ws, id)).toEqual(['house', 'plan', 'roof']);
	for (const p of [page, phone]) await expect(chips(p)).toHaveText(['#house', '#plan', '#roof']);
});

test('nobody learns of a tag that is only on notes they cannot see', async ({ browser }) => {
	const { page: ada } = await newOwner(browser, 'Ada');
	const { page: ben, notebook } = await newMember(ada, () => browser.newContext(SIGNED_OUT), 'Ben');
	const ws = notebook.id;
	const shed = (await makeSubnotebook(ada, ws, { name: 'Shed' })).id;
	const attic = (await makeSubnotebook(ada, ws, { name: 'Attic', sort_key: 'a1' })).id;
	await apiCall(ada, 'PUT', `/notebooks/${ws}/subnotebooks/${attic}/private`, { private: true });
	const me = (await apiCall(ada, 'GET', '/me')).body.id;
	const shared = await makeNote(ada, ws, { title: 'Rake', subnotebook_id: shed });
	await tag(ada, ws, shared, ['tools']);
	const hidden = await makeNote(ada, ws, { title: 'Will', subnotebook_id: attic });
	await tag(ada, ws, hidden, ['tools/secret-one']);
	await make(ada, ws, 'notes', {
		unfiled_by: me,
		title: 'Gift',
		tags: ['secret-two'],
		sort_key: 'a0'
	});

	for (const [page, all] of [
		[ada, ['secret-two', 'tools', 'tools/secret-one']],
		[ben, ['tools']]
	] as const) {
		const from = await apiCall(page, 'GET', `/notebooks/${ws}/tags`);
		expect(JSON.stringify(from.body).includes('secret')).toBe(page === ada);
		await page.goto(`/tags?ws=${ws}`);
		const list = main(page).getByRole('list', { name: 'Tags' }).getByRole('link');
		await expect(list).toHaveCount(all.length);
		await expect(list.filter({ hasText: /^\s*tools\s*\d/ })).toContainText(
			page === ada ? '2 notes' : '1 note'
		);
		await page.goto(noteAt(ws, shared));
		await addTag(page).click();
		await expect(options(page)).toHaveText(all.filter((t) => t !== 'tools'));
		await page.keyboard.press('Escape');
		await page.keyboard.press('ControlOrMeta+k');
		await page
			.getByRole('dialog', { name: 'Command palette' })
			.getByRole('combobox')
			.fill('secret');
		await expect(page.getByRole('option', { name: /#.*secret/ })).toHaveCount(page === ada ? 2 : 0);
		await page.keyboard.press('Escape');
	}
	// He renames what he sees, and the count he is told is of that alone.
	await ben.goto('/tags/tools');
	await main(ben).getByRole('button', { name: 'Rename…' }).click();
	const ask = ben.getByRole('dialog');
	await ask.getByLabel('New name').fill('kit');
	await expect(ask).toContainText('1 note will change.');
	await expect(ask).not.toContainText('as before');
	await ask.getByRole('button', { name: 'Rename' }).click();
	await expect.poll(() => tagsOf(ada, ws, shared)).toEqual(['kit']);
	expect(await tagsOf(ada, ws, hidden)).toEqual(['tools/secret-one']);
	// The one that is on none of his now is gone from his list.
	await ben.goto('/tags/tools');
	await expect(main(ben)).toContainText('No note has #tools');
});

test('a note says in its history who changed its tags', async ({ browser }) => {
	const { page, ws, ids } = await house(browser, { Gutter: [] });
	const id = ids.Gutter!;
	await tag(page, ws, id, ['house', 'plan']);
	await tag(page, ws, id, ['plan']);
	await page.goto(noteAt(ws, id));
	await page.getByRole('button', { name: 'More for this note' }).click();
	await page
		.getByRole('button', { name: 'History', exact: true })
		.or(page.getByRole('menuitem', { name: 'History', exact: true }))
		.click();
	const history = page.getByRole('dialog', { name: 'History of Gutter' });
	await expect(history.locator('.event')).toHaveText([
		/Took off #house, by Tess/,
		/Added #house and #plan, by Tess/
	]);
	await axe(page);
});

for (const look of ['Standard dark', 'High contrast light', 'Playful dark', 'Lumon dark'])
	test(`tags can be read in ${look}`, async ({ browser }) => {
		const { page, ws, ids } = await house(browser, {
			Gutter: ['house', 'house/roof'],
			Paint: ['plan']
		});
		const [, theme, scheme] = /^(.*) (\w+)$/.exec(look)!;
		await page.goto(noteAt(ws, ids.Gutter!));
		for (const command of [`Switch to ${scheme}`, `Theme: ${theme}`]) {
			await expect(chips(page)).toHaveCount(2);
			await page.evaluate(() => (document.activeElement as HTMLElement).blur());
			await page.keyboard.press('ControlOrMeta+k');
			await page
				.getByRole('dialog', { name: 'Command palette' })
				.getByRole('combobox')
				.fill(command);
			await page.getByRole('option', { name: command, exact: false }).first().click();
		}
		await expect(page.locator('html')).toHaveAttribute('data-scheme', scheme!);
		if (theme === 'Lumon') await expect(page.locator('html')).toHaveAttribute('data-custom-theme');
		await addTag(page).click();
		await page.keyboard.type('pl');
		await axe(page);
		await page.keyboard.press('Escape');
		await axe(page);
		await page.goto('/tags');
		await axe(page);
		await page.goto('/tags/house');
		await main(page).getByRole('button', { name: 'Rename…' }).click();
		await page.keyboard.type('house/x');
		await axe(page);
	});

test('Help is found by the word tag', async ({ browser }) => {
	const { page } = await house(browser, { Gutter: [] });
	await page.goto('/help');
	await main(page).getByRole('searchbox').fill('tag');
	await main(page)
		.getByRole('link', { name: /^Tags\b/ })
		.first()
		.click();
	await expect(page).toHaveURL(/\/help\/tags/);
	await expect(main(page)).toContainText('It gives the note no tag');
	await axe(page);
});
