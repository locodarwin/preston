// Tags: put on a note and on several, taken off, looked up, renamed and merged everywhere,
// by one person on two devices and by people who don't see the same notes.
import { expect, test, type Browser, type Locator, type Page } from './test';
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
	// One like what is typed is taken by going to it.
	await page.keyboard.type('pl');
	await expect(options(page)).toHaveText(['New tag “pl”', 'plan']);
	await page.keyboard.press('ArrowDown');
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

const quick = (page: Page) => page.getByRole('dialog', { name: 'Quick note' });
/** The tags shown in something, in order. */
const tagsIn = (inside: Locator) =>
	inside.getByRole('list', { name: 'Tags', exact: true }).getByRole('listitem');
async function openQuick(page: Page, isMobile: boolean) {
	if (isMobile) await page.locator('nav.tabs').getByRole('button', { name: 'Quick note' }).tap();
	else await page.keyboard.press('n');
	await expect(quick(page)).toBeVisible();
	await expect(quick(page).locator('.doc-body[contenteditable="true"]:visible')).toBeFocused();
}
/** Every note of this person's, in the trash too. */
const everyNote = async (page: Page, ws: string) =>
	(await apiCall(page, 'GET', `/notebooks/${ws}/notes?include_deleted=true`)).body.items as {
		id: string;
		title: string;
		body: string;
		tags: string[];
		subnotebook_id: string | null;
		deleted_at: string | null;
	}[];

test('a quick note is given tags, which stay as it is moved and opened in full', async ({
	browser,
	isMobile
}) => {
	const { page, ws, place } = await house(browser, { Gutter: ['house/roof'] });
	await page.goto(`/unfiled?ws=${ws}`);
	await synced(page);
	await openQuick(page, isMobile);
	// A t is a t here, and the box is one Tab away.
	await page.keyboard.type('that tile');
	const add = quick(page).getByRole('button', { name: 'Add a tag', exact: true });
	if (isMobile) await add.tap();
	else {
		await page.keyboard.press('Tab');
		await expect(add).toBeFocused();
		await page.keyboard.press('Enter');
	}
	await expect(field(page)).toBeFocused();
	await expect(options(page)).toHaveText(['house/roof', 'house']);
	await axe(page);
	await page.keyboard.type('HOUSE/roof,to do,half');
	await expect(on(page)).toHaveCount(2);
	// Escape is the box's, and what was half typed is no tag.
	await page.keyboard.press('Escape');
	await expect(box(page)).toHaveCount(0);
	await expect(quick(page)).toBeVisible();
	await expect(add).toBeFocused();
	await expect(tagsIn(quick(page))).toHaveText(['#house/roof', '#to-do']);
	await expect(quick(page).getByRole('link')).toHaveCount(0);
	await axe(page);
	// All of the dialog is on the screen.
	const [whole, last] = await Promise.all([
		quick(page).boundingBox(),
		quick(page).getByRole('button', { name: 'Done' }).boundingBox()
	]);
	expect(last!.y + last!.height).toBeLessThanOrEqual(whole!.y + whole!.height);
	expect(last!.y + last!.height).toBeLessThanOrEqual(page.viewportSize()!.height);

	const there = async () =>
		(await everyNote(page, ws))
			.filter((n) => n.body.trim() === 'that tile')
			.map((n) => [n.subnotebook_id, ...n.tags]);
	await expect.poll(there).toEqual([[null, 'house/roof', 'to-do']]);
	await quick(page).getByLabel('Subnotebook').selectOption('House');
	await expect.poll(there).toEqual([[place, 'house/roof', 'to-do']]);
	await quick(page).getByRole('button', { name: 'Open in full' }).click();
	await expect(quick(page)).toHaveCount(0);
	await expect(chips(page)).toHaveText(['#house/roof', '#to-do']);
	await expect.poll(there).toEqual([[place, 'house/roof', 'to-do']]);
});

test('a quick note with tags and no words leaves nothing', async ({ browser, isMobile }) => {
	const { page, ws } = await house(browser, { Gutter: ['house'] });
	await page.goto(`/unfiled?ws=${ws}`);
	await synced(page);
	const add = async () => {
		await quick(page).getByRole('button', { name: 'Add a tag', exact: true }).click();
		await page.keyboard.type('house,');
		await page.keyboard.press('Escape');
		await expect(tagsIn(quick(page))).toHaveText(['#house']);
	};
	const only = async () => (await everyNote(page, ws)).map((n) => n.title);
	await openQuick(page, isMobile);
	await add();
	await quick(page).getByRole('button', { name: 'Done' }).click();
	await expect(quick(page)).toHaveCount(0);
	// The next one starts with none of them.
	await openQuick(page, isMobile);
	await expect(tagsIn(quick(page))).toHaveCount(0);
	// And so when it had words, which were taken out again.
	await page.keyboard.type('x');
	await expect.poll(async () => (await only()).length).toBe(2);
	await add();
	await expect
		.poll(async () => (await everyNote(page, ws)).flatMap((n) => n.tags))
		.toEqual(['house', 'house']);
	await quick(page).locator('.doc-body').click();
	await page.keyboard.press('ControlOrMeta+a');
	await page.keyboard.press('Backspace');
	await page.keyboard.press('Escape');
	await expect(quick(page)).toHaveCount(0);
	await synced(page);
	await expect
		.poll(async () => (await everyNote(page, ws)).filter((n) => !n.deleted_at).map((n) => n.title))
		.toEqual(['Gutter']);
	const { body } = await apiCall(page, 'GET', `/notebooks/${ws}/trash`);
	expect(body).toEqual([]);
});

test('a template gives its tags to the notes made from it, and to one that comes to use it', async ({
	browser,
	isMobile
}) => {
	const { page, context, ws, place, ids } = await house(browser, { Gutter: ['mine', 'Plan'] });
	const template = await make(page, ws, 'note-templates', { name: 'Repair', sort_key: 'Zz' });
	const templateTags = async () =>
		(await apiCall(page, 'GET', `/notebooks/${ws}/note-templates/${template}`)).body.tags;
	await page.goto(`/subnotebooks/${place}?ws=${ws}&template=${template}`);
	const editor = page.locator('.template');
	const add = editor.getByRole('button', { name: 'Add a tag', exact: true });
	await add.click();
	await expect(options(page)).toHaveText(['mine', 'Plan']);
	await axe(page);
	await page.keyboard.type('plan,jobs/to do,');
	await expect(on(page)).toHaveCount(2);
	await page.keyboard.press('Escape');
	await expect(tagsIn(editor)).toHaveText(['#Plan', '#jobs/to-do']);
	await axe(page);
	await expect.poll(templateTags).toEqual(['Plan', 'jobs/to-do']);
	expect(await tagsOf(page, ws, ids.Gutter!)).toEqual(['mine', 'Plan']);
	// Taken off, with Undo.
	await add.click();
	await box(page).getByRole('button', { name: 'Take off #Plan' }).click();
	await page.keyboard.press('Escape');
	await expect.poll(templateTags).toEqual(['jobs/to-do']);
	await undo(page, 'Took off #Plan');
	await expect.poll(async () => (await templateTags()).sort()).toEqual(['Plan', 'jobs/to-do']);

	// A note made from it, with no connection.
	await synced(page);
	await controlled(page);
	await page.goto(`/subnotebooks/${place}?ws=${ws}`);
	await synced(page);
	await context.setOffline(true);
	if (isMobile) await expect(row(page, 'Gutter')).toBeVisible();
	await page
		.getByRole('navigation', { name: /^Notes in / })
		.getByRole('button', { name: 'New note', exact: true })
		.click();
	const ask = page.getByRole('dialog', { name: 'New note' });
	await ask.getByLabel('Title').fill('Shelf');
	await ask.getByText('Repair', { exact: true }).click();
	await expect(ask).toContainText(/Tags:\s*#(Plan, #jobs\/to-do|jobs\/to-do, #Plan)/);
	await axe(page);
	await ask.getByRole('button', { name: 'Create note' }).click();
	await expect(chips(page)).toHaveCount(2);
	await context.setOffline(false);
	const shelf = async () => (await everyNote(page, ws)).find((n) => n.title === 'Shelf')?.tags;
	await expect.poll(async () => (await shelf())?.sort()).toEqual(['Plan', 'jobs/to-do']);
	// What the template has later is not the note's.
	await apiCall(page, 'PATCH', `/notebooks/${ws}/note-templates/${template}`, {
		tags: ['Plan', 'later']
	});
	expect((await shelf())?.sort()).toEqual(['Plan', 'jobs/to-do']);

	// One that is there already gets those it lacks, and keeps its own.
	await page.goto(noteAt(ws, ids.Gutter!));
	await expect(chips(page)).toHaveText(['#mine', '#Plan']);
	await synced(page);
	await page.getByRole('button', { name: 'More for this note' }).click();
	if (isMobile) await page.getByRole('menuitem', { name: 'Template', exact: true }).click();
	else
		await page
			.locator('.menu:popover-open')
			.getByRole('button', { name: /^Template/ })
			.click();
	await page.getByRole('menuitemcheckbox', { name: 'Repair', exact: true }).click();
	await expect(chips(page)).toHaveText(['#mine', '#Plan', '#later']);
	await undo(page, 'This note uses the Repair template');
	await expect(chips(page)).toHaveText(['#mine', '#Plan']);
});

test('a template chosen offline brings the tags that fit, whatever the note got meanwhile', async ({
	browser,
	isMobile
}) => {
	const { page, context, ws, ids } = await house(browser, { Gutter: ['mine'], Fence: [] });
	const many = Array.from({ length: 48 }, (_, i) => `t${i}`);
	const template = await make(page, ws, 'note-templates', {
		...{ name: 'Repair', sort_key: 'Zz', tags: many },
		fields: [{ id: 'where', name: 'Where', kind: 'short_text' }]
	});
	const choose = async () => {
		await page.getByRole('button', { name: 'More for this note' }).click();
		if (isMobile) await page.getByRole('menuitem', { name: 'Template', exact: true }).click();
		else
			await page
				.locator('.menu:popover-open')
				.getByRole('button', { name: /^Template/ })
				.click();
		await page.getByRole('menuitemcheckbox', { name: 'Repair', exact: true }).click();
	};
	const { page: phone } = await anotherDevice(context);
	await phone.goto('/');
	await page.goto(noteAt(ws, ids.Gutter!));
	await synced(page);
	await controlled(page);
	await page.reload();
	await expect(chips(page)).toHaveCount(1);
	await context.setOffline(true);
	await choose();
	await expect(chips(page)).toHaveCount(49);
	await expect(toast(page, 'This note uses the Repair template')).toBeVisible();
	await apiCall(phone, 'PATCH', `/notebooks/${ws}/notes/${ids.Gutter}`, {
		tags: ['mine', 'a', 'b', 'c']
	});
	await context.setOffline(false);
	await expect(
		toast(page, "A note has 50 tags at most, so 2 of the template's tags were left out.")
	).toBeVisible();
	await expect(chips(page)).toHaveCount(50);
	await expect(page.locator('.leaf')).toContainText('Where');
	const { tags } = await serverNote(phone, ws, ids.Gutter!);
	expect(tags).toHaveLength(50);
	expect(tags).toEqual(expect.arrayContaining(['mine', 'a', 'b', 'c', 't0']));
	const now = await apiCall(phone, 'GET', `/notebooks/${ws}/notes/${ids.Gutter}`);
	expect(now.body.template_id).toBe(template);
	await page.goto('/recovered');
	await expect(main(page).getByRole('heading', { level: 1 })).toBeVisible();
	await expect(main(page)).not.toContainText('Gutter');
});

test('the words of a long tag stay clear of the ends of its chip', async ({ browser }) => {
	const long = `${'verylongtagwithoutanybreakinit'.repeat(3)}/abcdefg`;
	const { page, ws, ids } = await house(browser, { Paint: ['house', long] });
	await page.goto(noteAt(ws, ids.Paint!));
	await expect(chips(page)).toHaveCount(2);
	/** How far the nearest corner of a line of the words is inside the round ends, in pixels. */
	const clear = await chips(page).evaluateAll((all) =>
		all.map((chip) => {
			const box = chip.getBoundingClientRect();
			const radius = Math.min(parseFloat(getComputedStyle(chip).borderRadius), box.height / 2);
			const range = document.createRange();
			range.selectNodeContents(chip);
			const corners = [...range.getClientRects()].flatMap((r) => [
				[r.left - box.left, r.top - box.top],
				[box.right - r.right, r.top - box.top],
				[r.left - box.left, box.bottom - r.bottom],
				[box.right - r.right, box.bottom - r.bottom]
			]);
			return Math.min(
				...corners.map(([x, y]) =>
					x! >= radius || y! >= radius ? 99 : radius - Math.hypot(radius - x!, radius - y!)
				)
			);
		})
	);
	for (const by of clear) expect(by).toBeGreaterThan(1);
});

test('a tag changed everywhere changes on the templates too, in one Undo', async ({ browser }) => {
	const { page, ws, ids } = await house(browser, { Gutter: ['house'] });
	const template = await make(page, ws, 'note-templates', {
		name: 'Repair',
		sort_key: 'Zz',
		tags: ['house', 'only-here']
	});
	const both = async () => [
		await tagsOf(page, ws, ids.Gutter!),
		(await apiCall(page, 'GET', `/notebooks/${ws}/note-templates/${template}`)).body.tags
	];
	await page.goto(`/tags?ws=${ws}`);
	const list = main(page).getByRole('list', { name: 'Tags' }).getByRole('link');
	// Counted by notes alone, and there though only a template has it.
	await expect(list.first()).toHaveAccessibleName('house, 1 note');
	await expect(list.last()).toHaveAccessibleName('only-here, 0 notes');
	await list.first().click();
	await expect(main(page)).toContainText('New notes start with it from the template Repair.');
	await axe(page);
	await main(page).getByRole('button', { name: 'Rename…' }).click();
	const ask = page.getByRole('dialog');
	await ask.getByLabel('New name').fill('home');
	await expect(ask).toContainText('1 note and 1 template will change.');
	await axe(page);
	await ask.getByRole('button', { name: 'Rename' }).click();
	await expect.poll(both).toEqual([['home'], ['home', 'only-here']]);
	await undo(page, 'Renamed #house to #home on 1 note and 1 template');
	await expect.poll(both).toEqual([['house'], ['house', 'only-here']]);
	// One that only a template has comes off that.
	await page.goto('/tags/only-here');
	await expect(main(page)).toContainText('No note has #only-here');
	await main(page).getByRole('button', { name: 'Take off all notes…' }).click();
	await expect(ask).toContainText('It comes off 1 template.');
	await ask.getByRole('button', { name: 'Take off' }).click();
	await expect.poll(both).toEqual([['house'], ['house']]);
	await undo(page, 'Took #only-here off 1 template');
	await expect.poll(both).toEqual([['house'], ['house', 'only-here']]);
});

test('a guest learns of no tag that only a template has', async ({ browser }) => {
	const { page } = await newOwner(browser, 'Ada');
	const joined = await newMember(page, () => browser.newContext(SIGNED_OUT), 'Gus', 'guest');
	const [guest, ws] = [joined.page, joined.notebook.id];
	const place = (await makeSubnotebook(page, ws, { name: 'House' })).id;
	const me = (await apiCall(guest, 'GET', '/me')).body.id;
	await apiCall(page, 'PUT', `/notebooks/${ws}/subnotebooks/${place}/guests/${me}`, {
		role: 'editor'
	});
	const gutter = await makeNote(page, ws, { title: 'Gutter', subnotebook_id: place });
	await tag(page, ws, gutter, ['house']);
	await make(page, ws, 'note-templates', {
		name: 'Repair',
		sort_key: 'Zz',
		tags: ['house', 'only-here']
	});
	await guest.goto(`/tags?ws=${ws}`);
	const theirs = main(guest).getByRole('list', { name: 'Tags' }).getByRole('link');
	await expect(theirs).toHaveCount(1);
	await expect(theirs).toHaveAccessibleName('house, 1 note');
	expect(JSON.stringify((await apiCall(guest, 'GET', `/notebooks/${ws}/tags`)).body)).not.toContain(
		'only-here'
	);
	await guest.goto('/tags/house');
	await expect(main(guest)).not.toContainText('Repair');
	await main(guest).getByRole('button', { name: 'Rename…' }).click();
	await guest.getByRole('dialog').getByLabel('New name').fill('home');
	await expect(guest.getByRole('dialog')).toContainText('1 note will change.');
	await expect(guest.getByRole('dialog')).not.toContainText('template');
});

test('Enter puts on what is typed, whatever is like it, and a tag may be called new', async ({
	browser
}) => {
	const { page, ws, ids } = await house(browser, {
		Gutter: [],
		Fence: ['cards', 'new', 'scarf'],
		Boat: ['cards'],
		Shelf: []
	});
	await page.goto(noteAt(ws, ids.Gutter!));
	await addTag(page).click();
	for (const key of 'car') await page.keyboard.press(key);
	await expect(options(page)).toHaveText(['New tag “car”', 'cards', 'scarf']);
	await expect(options(page).first()).toHaveAttribute('aria-selected', 'true');
	// The pointer over another chooses nothing until it is pressed.
	await options(page).nth(1).hover();
	await page.keyboard.press('Enter');
	await expect(on(page)).toHaveAccessibleName('Take off #car');
	// The row for a new tag, and the tag called new, are two.
	for (const key of 'ne') await page.keyboard.press(key);
	await expect(options(page)).toHaveText(['New tag “ne”', 'new']);
	for (const key of 'w') await page.keyboard.press(key);
	await expect(options(page)).toHaveText(['new']);
	await page.keyboard.press('Enter');
	await page.keyboard.type('scar');
	await options(page).filter({ hasText: 'scarf' }).click();
	await expect(on(page)).toHaveCount(3);
	// What it has already is not another, though there are some like it.
	await page.keyboard.type('CAR');
	await expect(box(page)).toContainText('It has that tag already.');
	await expect(options(page)).toHaveText(['cards']);
	await page.keyboard.press('Enter');
	await expect(field(page)).toHaveValue('');
	await page.keyboard.press('Escape');
	await expect(chips(page)).toHaveText(['#car', '#new', '#scarf']);
	await expect.poll(() => tagsOf(page, ws, ids.Gutter!)).toEqual(['car', 'new', 'scarf']);
});

test('a tag is found whatever its letters', async ({ browser }) => {
	const words = ['οδός', 'ışık', 'İstanbul', 'Café'];
	const { page, ws, ids } = await house(browser, {
		Fence: words,
		Gutter: [],
		Shelf: []
	});
	await page.goto(noteAt(ws, ids.Gutter!));
	await addTag(page).click();
	for (const [i, word] of words.entries()) {
		await page.keyboard.insertText(word);
		await expect(options(page)).toHaveText([word]);
		await page.keyboard.press('Enter');
		await expect(on(page)).toHaveCount(i + 1);
	}
	await page.keyboard.press('Escape');
	// And by its first letters, on a note that has none of them.
	await page.goto(noteAt(ws, ids.Shelf!));
	await addTag(page).click();
	for (const word of words) {
		await field(page).fill(word.slice(0, 3));
		await expect(options(page)).toHaveText([/New tag/, word]);
	}
	await page.keyboard.press('Escape');
	await expect.poll(() => tagsOf(page, ws, ids.Gutter!)).toEqual(words);
	await page.goto('/tags');
	const list = main(page).getByRole('list', { name: 'Tags' }).getByRole('link');
	for (const word of words) {
		await page.getByRole('searchbox', { name: 'Find a tag' }).fill(word);
		await expect(list).toHaveCount(1);
		await expect(list).toHaveAccessibleName(`${word}, 2 notes`);
	}
	await page.keyboard.press('ControlOrMeta+k');
	const palette = page.getByRole('dialog', { name: 'Command palette' });
	for (const word of words) {
		await palette.getByRole('combobox').fill(word);
		await expect(page.getByRole('option', { name: `#${word}` })).toHaveCount(1);
	}
});

test('the focus is on the page after a change of a tag, and what is typed for one stays', async ({
	browser,
	isMobile
}) => {
	const { page, ws, ids } = await house(browser, { Gutter: ['house'], Fence: ['home'] });
	await page.goto(`/tags/house?ws=${ws}`);
	const heading = (name: string) => page.getByRole('heading', { level: 1, name, exact: true });
	const ask = page.getByRole('dialog');
	await main(page).getByRole('button', { name: 'Rename…' }).click();
	await ask.getByLabel('New name').fill('cottage');
	// Its capitals change on another device meanwhile.
	await tag(page, ws, ids.Gutter!, ['HOUSE']);
	await expect(ask).toHaveAccessibleName('Rename #HOUSE');
	await expect(ask.getByLabel('New name')).toHaveValue('cottage');
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/\/tags\/cottage$/);
	await expect(heading('#cottage')).toBeFocused();
	await undo(page, 'Renamed #HOUSE');
	await expect(heading('#HOUSE')).toBeFocused();
	await main(page).getByRole('button', { name: 'Merge into…' }).click();
	await ask.getByLabel('Merge it into').selectOption('home');
	await ask.getByRole('button', { name: 'Merge' }).click();
	await expect(heading('#home')).toBeFocused();
	await main(page).getByRole('button', { name: 'Take off all notes…' }).click();
	await ask.getByRole('button', { name: 'Take off' }).click();
	await expect(main(page)).toContainText('No note has #home');
	await expect(heading('#home')).toBeFocused();
	await undo(page, 'Took #home off 2 notes');
	await expect(main(page).getByRole('button', { name: 'Rename…' })).toBeVisible();
	await expect(heading('#home')).toBeFocused();

	if (isMobile) return;
	// T with the focus nowhere: Escape leaves it on + Tag.
	await page.goto(noteAt(ws, ids.Gutter!));
	await expect(chips(page)).toHaveText(['#home']);
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
	await page.keyboard.press('t');
	await expect(field(page)).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(box(page)).toHaveCount(0);
	await expect(addTag(page)).toBeFocused();
});

test('the focus is on the page when only the capitals changed, to those in the address', async ({
	browser
}) => {
	const { page, ws, ids } = await house(browser, { Gutter: ['house'] });
	await page.goto(`/tags/HOUSE?ws=${ws}`);
	const heading = page.getByRole('heading', { level: 1 });
	await expect(heading).toHaveText('#house');
	await main(page).getByRole('button', { name: 'Rename…' }).click();
	await page.getByRole('dialog').getByLabel('New name').fill('HOUSE');
	await page.keyboard.press('Enter');
	await expect(heading).toHaveText('#HOUSE');
	await expect(heading).toBeFocused();
	await expect.poll(() => tagsOf(page, ws, ids.Gutter!)).toEqual(['HOUSE']);
});

test('a reader and a commenter are not offered to change a tag', async ({ browser }) => {
	const { page } = await newOwner(browser, 'Ada');
	const joined = await newMember(page, () => browser.newContext(SIGNED_OUT), 'Gus', 'guest');
	const [guest, ws] = [joined.page, joined.notebook.id];
	const shed = (await makeSubnotebook(page, ws, { name: 'Shed' })).id;
	const me = (await apiCall(guest, 'GET', '/me')).body.id;
	const rake = await makeNote(page, ws, { title: 'Rake', subnotebook_id: shed });
	await tag(page, ws, rake, ['tools']);
	for (const role of ['reader', 'commenter', 'editor']) {
		const given = await apiCall(page, 'PUT', `/notebooks/${ws}/subnotebooks/${shed}/people/${me}`, {
			role
		});
		expect(given.status, JSON.stringify(given.body)).toBeLessThan(300);
		await guest.goto(`/tags/tools?ws=${ws}`);
		await expect(main(guest).getByRole('link', { name: /Rake/ })).toBeVisible();
		await expect(main(guest).getByRole('button', { name: /^(Rename|Take off)/ })).toHaveCount(
			role === 'editor' ? 2 : 0
		);
	}
});

test('a tag renamed on a note locked elsewhere meanwhile leaves nothing in Recovered text', async ({
	browser
}) => {
	const { page, context, ws, ids } = await house(browser, { Gutter: ['house'], Fence: ['house'] });
	const { page: phone } = await anotherDevice(context);
	await phone.goto('/');
	const me = (await apiCall(phone, 'GET', '/me')).body.id;
	await page.goto(`/tags/house?ws=${ws}`);
	await synced(page);
	await controlled(page);
	await page.reload();
	await main(page).getByRole('button', { name: 'Rename…' }).click();
	await context.setOffline(true);
	await apiCall(phone, 'PATCH', `/notebooks/${ws}/notes/${ids.Fence}`, { locked_by: me });
	await page.getByRole('dialog').getByLabel('New name').fill('home');
	await expect(page.getByRole('dialog')).toContainText('2 notes will change.');
	await page.getByRole('dialog').getByRole('button', { name: 'Rename' }).click();
	await context.setOffline(false);
	await expect.poll(() => tagsOf(phone, ws, ids.Gutter!)).toEqual(['home']);
	// It says so, and the note has the name it had.
	await expect(toast(page, /locked/)).toBeVisible();
	await expect(
		toast(page, 'Renamed #house to #home on 1 note. 1 note was left as before')
	).toBeVisible();
	expect(await tagsOf(phone, ws, ids.Fence!)).toEqual(['house']);
	await page.goto(noteAt(ws, ids.Fence!));
	await expect(chips(page)).toHaveText(['#house']);
	await page.goto('/recovered');
	await expect(main(page).getByRole('heading', { level: 1 })).toBeVisible();
	await expect(main(page)).not.toContainText('Fence');
	await expect(main(page)).not.toContainText('home');
});

test('the message after a tag is renamed says no more than was, also when nothing was', async ({
	browser
}) => {
	const { page, context, ws, ids } = await house(browser, { Fence: ['house'] });
	const { page: phone } = await anotherDevice(context);
	await phone.goto('/');
	const me = (await apiCall(phone, 'GET', '/me')).body.id;
	await page.goto(`/tags/house?ws=${ws}`);
	await synced(page);
	await controlled(page);
	await page.reload();
	await main(page).getByRole('button', { name: 'Rename…' }).click();
	await context.setOffline(true);
	await apiCall(phone, 'PATCH', `/notebooks/${ws}/notes/${ids.Fence}`, { locked_by: me });
	await page.getByRole('dialog').getByLabel('New name').fill('home');
	await page.getByRole('dialog').getByRole('button', { name: 'Rename' }).click();
	await expect(toast(page, 'Renamed #house to #home on 1 note')).toBeVisible();
	await context.setOffline(false);
	await expect(toast(page, /locked/)).toBeVisible();
	await expect(toast(page, 'Renamed #house')).toHaveCount(0);
	expect(await tagsOf(phone, ws, ids.Fence!)).toEqual(['house']);
});

test('an earlier text put back leaves the tags, and so does undoing that', async ({
	browser,
	isMobile
}) => {
	const { page, ws, ids } = await house(browser, { Gutter: ['house'] });
	const id = ids.Gutter!;
	const say = (body: string) => apiCall(page, 'PATCH', `/notebooks/${ws}/notes/${id}`, { body });
	await say('First words.');
	await tag(page, ws, id, ['house', 'plan']);
	await say('Second words.');
	await tag(page, ws, id, ['plan', 'later']);
	await page.goto(noteAt(ws, id));
	await expect(noteText(page)).toContainText('Second words.');
	await synced(page);
	await page.getByRole('button', { name: 'More for this note' }).click();
	if (isMobile) await page.getByRole('menuitem', { name: 'History' }).click();
	else await page.locator('.menu:popover-open').getByRole('button', { name: 'History' }).click();
	const history = page.getByRole('dialog', { name: 'History of Gutter' });
	const versions = history.getByRole('list', { name: 'Versions' }).getByRole('button');
	await expect(versions).toHaveCount(2);
	await versions.nth(1).click();
	await history.getByRole('button', { name: 'Restore this version' }).click();
	await expect(noteText(page)).toContainText('First words.');
	await expect(chips(page)).toHaveText(['#plan', '#later']);
	await expect.poll(async () => (await serverNote(page, ws, id)).body.trim()).toBe('First words.');
	expect(await tagsOf(page, ws, id)).toEqual(['plan', 'later']);
	await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
	await expect(noteText(page)).toContainText('Second words.');
	await expect(chips(page)).toHaveText(['#plan', '#later']);
	expect(await tagsOf(page, ws, id)).toEqual(['plan', 'later']);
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
