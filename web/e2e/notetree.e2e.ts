import { expect, test, type Page } from '@playwright/test';
import { SYNC_SCHEMA } from '../src/lib/sync/entities';
import { axe } from './axe';
import {
	apiCall,
	make,
	makeSubnotebook,
	newMember,
	newOwner,
	pngBuffer,
	SIGNED_OUT,
	sortKey
} from './helpers';

// A subnotebook's and a series' bible and notes: pages in a tree, templates and
// fields, other names, a picture, and one bible used by several books.

const onPhone = (page: Page) => (page.viewportSize()?.width ?? 1280) <= 720;
const tree = (page: Page) => page.getByRole('navigation', { name: / pages$/ });
const tab = (page: Page, name: string) =>
	page.getByRole('navigation', { name: /^Parts of this/ }).getByRole('link', { name });

/** Back to the list of pages, which on a phone takes the note's place. */
async function list(page: Page) {
	if (onPhone(page)) await page.getByRole('button', { name: 'Show notes' }).click();
}
async function newPage(page: Page, title: string, from?: string) {
	await tree(page).getByRole('button', { name: 'New note', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: 'New note' });
	await dialog.getByLabel('Title').fill(title);
	if (from) await dialog.getByText(from, { exact: true }).click();
	await dialog.getByRole('button', { name: 'Create note' }).click();
	await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(title);
}

/** What the server has. */
async function pages(page: Page, notebook: string) {
	const { body } = await apiCall(page, 'GET', `/notebooks/${notebook}/pages`);
	return body.items as Record<string, unknown>[];
}
/** Someone with a notebook, a subnotebook, and a page of its bible for each title: "Home/Kitchen" is under "Home". */
async function withNotes(page: Page, notebook: string, subnotebook: string, titles: string[]) {
	const space = await make(page, notebook, 'spaces', {
		kind: 'bible',
		subnotebook_id: subnotebook
	});
	const ids: Record<string, string> = {};
	for (const [i, path] of titles.entries()) {
		const [title, parent] = path.split('/').reverse();
		ids[title!] = await make(page, notebook, 'notes', {
			space_id: space,
			parent_id: parent ? ids[parent] : null,
			title,
			sort_key: sortKey(i)
		});
	}
	return { space, ids };
}
const item = (page: Page, name: string) => tree(page).getByRole('treeitem', { name, exact: true });
/** Opens the note's More and chooses from it. */
async function more(page: Page, name: string) {
	// A phone being written on has Done there instead.
	const done = page.getByRole('button', { name: 'Done', exact: true });
	if (onPhone(page) && (await done.isVisible())) await done.click();
	await page.getByRole('button', { name: 'More for this note' }).click();
	if (onPhone(page)) await page.getByRole('menuitem', { name, exact: true }).click();
	else await page.locator('.menu:popover-open').getByRole('button', { name, exact: true }).click();
}

test('a page starts with only a title, and is written at once', async ({ browser }) => {
	const { page, notebook } = await newOwner(browser);
	const book = await makeSubnotebook(page, notebook.id, { name: 'Low Water' });
	await page.goto(`/subnotebooks/${book.id}?ws=${notebook.id}`);
	await tab(page, 'Compendium').click();
	await expect(page.getByText('No pages yet').first()).toBeVisible();
	await axe(page);

	await newPage(page, 'The harbor');
	const text = page.getByRole('textbox', { name: 'Note', exact: true });
	await expect(text).toBeFocused();
	await page.keyboard.type('Two piers, and one of them condemned.');
	// Nothing but the title and the text: no template, no fields.
	await expect(page.getByRole('group', { name: 'Details' })).toHaveCount(0);
	await axe(page);
	await expect
		.poll(async () => (await pages(page, notebook.id)).map((p) => p.body))
		.toEqual(['Two piers, and one of them condemned.']);

	// The tab comes back to it.
	if (onPhone(page)) return;
	await tab(page, 'Write').click();
	await tab(page, 'Compendium').click();
	await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue('The harbor');
});

test('a page made from a template has its fields and headings, and more of its own', async ({
	browser
}) => {
	const { page, notebook } = await newOwner(browser);
	const book = await makeSubnotebook(page, notebook.id, { name: 'Low Water' });
	const { ids } = await withNotes(page, notebook.id, book.id, ['The Breakwater']);
	await page.goto(`/subnotebooks/${book.id}?ws=${notebook.id}&tab=bible`);
	await tree(page).getByRole('button', { name: 'New note', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: 'New note' });
	await expect(dialog.getByRole('radio', { name: 'Blank note' })).toBeChecked();
	await dialog.getByText('Character', { exact: true }).click();
	await expect(dialog.getByText(/Headings:.*Who they are/)).toBeVisible();
	await axe(page);
	await dialog.getByLabel('Title').fill('Maren Voss');
	await dialog.getByRole('button', { name: 'Create note' }).click();

	// The template's headings are typed into the page.
	const text = page.getByRole('textbox', { name: 'Note', exact: true });
	await expect(text.getByRole('heading', { name: 'Who they are' })).toBeVisible();
	const details = page.getByRole('group', { name: 'Details' });
	await details.getByLabel('Born', { exact: true }).fill('March 1887');
	await details.getByLabel('Born', { exact: true }).blur();
	await details.getByLabel('Another name').fill('the Warden');
	await details.getByLabel('Another name').press('Enter');
	await expect(details.getByRole('button', { name: 'Remove the name the Warden' })).toBeVisible();

	// A field of its own, that links to another page.
	await more(page, 'Add a field…');
	const add = page.getByRole('dialog', { name: 'Add a field' });
	await add.getByLabel('Name').fill('Works at');
	await add.getByLabel('Holds').selectOption('Link to a note');
	await add.getByRole('button', { name: 'Add field' }).click();
	await details.getByRole('button', { name: 'Choose a page for Works at' }).click();
	const pick = page.getByRole('dialog', { name: 'Works at' });
	await pick.getByRole('combobox', { name: 'Find a note' }).fill('break');
	await axe(page);
	await pick.getByRole('combobox').press('Enter');
	await expect(details.getByRole('link', { name: 'The Breakwater' })).toBeVisible();

	// A picture, uploaded to the page.
	await more(page, 'Add a picture…');
	await page.locator('dialog[open] input[type=file]').setInputFiles({
		name: 'maren.png',
		mimeType: 'image/png',
		buffer: pngBuffer(90, 120)
	});
	await expect(page.getByRole('img', { name: 'Picture of Maren Voss' })).toBeVisible();
	await axe(page);

	await expect
		.poll(async () => {
			const p = (await pages(page, notebook.id)).find((x) => x.title === 'Maren Voss');
			return [p?.aliases, !!p?.picture_id, String(p?.body).includes('## Who they are')];
		})
		.toEqual([['the Warden'], true, true]);
	await page.reload();
	await expect(details.getByLabel('Born', { exact: true })).toHaveValue('March 1887');
	await expect(text.getByRole('heading', { name: 'Who they are' })).toHaveCount(1);

	// The link goes to the page, in the same book.
	await details.getByRole('link', { name: 'The Breakwater' }).click();
	await expect(page).toHaveURL(
		new RegExp(`/subnotebooks/${book.id}\\?.*page=${ids['The Breakwater']}`)
	);
	await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue('The Breakwater');
});

test('a number that is not one is not saved, and says so', async ({ browser }) => {
	const { page, notebook } = await newOwner(browser);
	const book = await makeSubnotebook(page, notebook.id, { name: 'Low Water' });
	const { ids } = await withNotes(page, notebook.id, book.id, ['The ferry']);
	const field = await make(page, notebook.id, 'note-fields', {
		note_id: ids['The ferry'],
		name: 'Seats',
		kind: 'number',
		value: '40',
		sort_key: 'a1'
	});
	await page.goto(`/subnotebooks/${book.id}?ws=${notebook.id}&tab=bible&note=${ids['The ferry']}`);
	const seats = page.getByLabel('Seats', { exact: true });
	await seats.fill('forty');
	await seats.blur();
	await expect(page.getByRole('alert').filter({ hasText: 'Enter a number' })).toBeVisible();
	await axe(page);
	await seats.fill('44');
	await seats.blur();
	await expect(page.getByRole('alert').filter({ hasText: 'Enter a number' })).toHaveCount(0);
	const value = async () =>
		(await apiCall(page, 'GET', `/notebooks/${notebook.id}/note-fields/${field}`)).body.value;
	await expect.poll(value).toBe('44');
});

test('a template is changed, and its new field offered to the pages there are', async ({
	browser
}) => {
	const { page, notebook } = await newOwner(browser);
	const book = await makeSubnotebook(page, notebook.id, { name: 'Low Water' });
	await page.goto(`/subnotebooks/${book.id}?ws=${notebook.id}&tab=bible`);
	await newPage(page, 'Stavnholm', 'Place');
	await list(page);
	await tree(page).getByRole('button', { name: 'Templates' }).click();
	await expect(page.getByRole('heading', { name: 'Templates', exact: true })).toBeVisible();
	await expect(page.getByRole('listitem').filter({ hasText: 'Place' })).toContainText('1 note');
	await axe(page);
	await page.getByRole('button', { name: 'Place', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Place', exact: true })).toBeVisible();
	await axe(page);

	await page.getByRole('button', { name: 'Add a field' }).click();
	const add = page.getByRole('dialog', { name: 'Add a field' });
	await add.getByLabel('Name').fill('Harbor master');
	await add.getByRole('button', { name: 'Add field' }).click();
	await page.getByRole('button', { name: 'Add to it' }).click();
	await expect(page.getByText('Added Harbor master to 1 note').first()).toBeVisible();

	const start = page.getByRole('textbox', { name: 'Text pages start with' });
	await start.click();
	await page.keyboard.press('ControlOrMeta+End');
	await page.keyboard.press('Enter');
	await page.keyboard.type('## Tides');
	await page.getByLabel('Name', { exact: true }).fill('Port');
	await page.getByLabel('Name', { exact: true }).blur();
	await expect(page.getByRole('heading', { name: 'Port', exact: true })).toBeVisible();

	await page.getByRole('button', { name: 'All templates' }).click();
	await page.getByRole('button', { name: 'Back to the notes' }).click();
	if (onPhone(page)) await item(page, 'Stavnholm').click();
	await expect(page.getByLabel('Harbor master', { exact: true })).toBeVisible();
	await list(page);
	await newPage(page, 'Korrin', 'Port');
	const text = page.getByRole('textbox', { name: 'Note', exact: true });
	await expect(text.getByRole('heading', { name: 'Tides' })).toBeVisible();
	await expect(page.getByLabel('Harbor master', { exact: true })).toBeVisible();
});

test("a template's text keeps what another device wrote while it is being typed in", async ({
	browser
}) => {
	const { page, notebook } = await newOwner(browser);
	const book = await makeSubnotebook(page, notebook.id, { name: 'Low Water' });
	await page.goto(`/subnotebooks/${book.id}?ws=${notebook.id}&tab=bible`);
	await tree(page).getByRole('button', { name: 'Templates' }).click();
	await page.getByRole('button', { name: 'Place', exact: true }).click();
	const start = page.getByRole('textbox', { name: 'Text pages start with' });
	const template = async () => {
		const { body } = await apiCall(page, 'GET', `/notebooks/${notebook.id}/note-templates`);
		return (body.items as { id: string; name: string; body: string }[]).find(
			(t) => t.name === 'Place'
		)!;
	};
	await start.click();
	await page.keyboard.press('ControlOrMeta+End');
	await page.waitForTimeout(100);
	await page.keyboard.press('Enter');
	await page.keyboard.type('Mine first.');
	await expect.poll(async () => (await template()).body).toContain('Mine first.');

	// Still typing there when the change comes.
	const { id, body } = await template();
	await apiCall(page, 'PATCH', `/notebooks/${notebook.id}/note-templates/${id}`, {
		body: `From elsewhere.\n\n${body}`
	});
	await expect(start).toContainText('From elsewhere.');
	await page.keyboard.type(' Mine after.');
	// Kept even when the app goes at once.
	await page.reload();
	await expect(start).toContainText('Mine first. Mine after.');
	await expect
		.poll(async () => (await template()).body)
		.toMatch(/^From elsewhere\.[^]*Mine first\. Mine after\.$/);
});

test('what was typed in a field survives a reload straight after it', async ({ browser }) => {
	const { page, notebook } = await newOwner(browser);
	const book = await makeSubnotebook(page, notebook.id, { name: 'Low Water' });
	await page.goto(`/subnotebooks/${book.id}?ws=${notebook.id}&tab=bible`);
	await newPage(page, 'Maren Voss', 'Character');
	await expect(page.getByLabel('Role', { exact: true })).toBeVisible();
	await page.getByLabel('Role', { exact: true }).fill('Harbor warden');
	await page.reload();
	await expect(page.getByLabel('Role', { exact: true })).toHaveValue('Harbor warden');
});

test('the books of a series share one bible, and have bibles and notes of their own', async ({
	browser
}) => {
	const { page, notebook } = await newOwner(browser);
	const series = await make(page, notebook.id, 'series', {
		name: 'The Cold Coast',
		sort_key: 'a0'
	});
	const first = await makeSubnotebook(page, notebook.id, { name: 'Low Water' });
	await withNotes(page, notebook.id, first.id, ['Maren Voss', 'Places', 'Places/Korrin']);
	const second = await makeSubnotebook(page, notebook.id, {
		name: 'High Water',
		series_id: series,
		sort_key: 'a1'
	});
	const joined = await apiCall(
		page,
		'PATCH',
		`/notebooks/${notebook.id}/subnotebooks/${first.id}`,
		{
			series_id: series
		}
	);
	expect(joined.status).toBe(200);

	// Its own pages come first, then the series', until they are moved in.
	await page.goto(`/subnotebooks/${first.id}?ws=${notebook.id}&tab=bible`);
	await expect(tab(page, 'Compendium')).toHaveAttribute('aria-current', 'note');
	const parts = tree(page).getByRole('heading', { name: /^(Subnotebook|Series) compendium$/ });
	await expect(parts).toHaveText(['Subnotebook compendium', 'Series compendium']);
	await expect(tree(page)).toContainText('Only in Low Water');
	await expect(tree(page)).toContainText('Shared by every book');
	await tree(page).getByRole('button', { name: 'More for Subnotebook compendium' }).click();
	await page.getByRole('menuitem', { name: 'Move into the series compendium…' }).click();
	const ask = page.getByRole('dialog', { name: 'Move into the series compendium?' });
	await expect(ask).toContainText(
		'All 3 pages of this compendium go to the series compendium of The Cold Coast'
	);
	await axe(page);
	await ask.getByRole('button', { name: 'Move the notes' }).click();
	const shared = tree(page).getByRole('tree', { name: 'Series compendium' });
	await expect(shared.getByRole('treeitem', { name: 'Maren Voss' })).toBeVisible();

	// The other book has the same pages.
	const count = async () =>
		(await apiCall(page, 'GET', `/notebooks/${notebook.id}/spaces`)).body.items.find(
			(s: Record<string, unknown>) => s.subnotebook_id === first.id
		)?.moved_to_id;
	await expect.poll(count).toBeTruthy();

	// It can still have pages of its own: New page asks which it goes in, and
	// starts on the one being looked at.
	await expect(parts).toHaveText(['Subnotebook compendium', 'Series compendium']);
	await item(page, 'Maren Voss').click();
	await list(page);
	await tree(page).getByRole('button', { name: 'New note', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: 'New note' });
	// A phone's list has the screen to itself, so nothing is being looked at there.
	const starts = onPhone(page) ? /^Subnotebook compendium/ : /^Series compendium/;
	await expect(dialog.getByRole('radio', { name: starts })).toBeChecked();
	await dialog.getByRole('radio', { name: /^Subnotebook compendium/ }).check();
	await expect(dialog).toContainText('Top of the Subnotebook compendium');
	await axe(page);
	await dialog.getByLabel('Title').fill('The missing boat');
	await dialog.getByRole('button', { name: 'Create note' }).click();
	await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue('The missing boat');
	await list(page);
	const own = tree(page).getByRole('tree', { name: 'Subnotebook compendium' });
	await expect(own.getByRole('treeitem')).toHaveText([/The missing boat/]);
	const spaceOf = async (title: string) =>
		(await pages(page, notebook.id)).find((p) => p.title === title)?.space_id;
	await expect.poll(() => spaceOf('The missing boat')).toBeTruthy();
	expect(await spaceOf('The missing boat')).not.toBe(await spaceOf('Maren Voss'));
	await page.reload();
	await expect(own.getByRole('treeitem')).toHaveText([/The missing boat/]);
	await page.goto(`/subnotebooks/${second.id}?ws=${notebook.id}&tab=bible`);
	await expect(item(page, 'Maren Voss')).toBeVisible();
	await expect(item(page, 'The missing boat')).toHaveCount(0);

	// Notes: this book's, and the series'.
	await tab(page, 'Notes').click();
	await expect(tree(page).getByRole('heading', { name: 'This book' })).toBeVisible();
	await expect(tree(page).getByRole('heading', { name: 'Whole series' })).toBeVisible();
	await tree(page).getByRole('button', { name: 'New note', exact: true }).click();
	await expect(page.getByRole('textbox', { name: 'Note title' })).toBeFocused();
	await page.keyboard.type('Loose ends');
	await expect(page.getByRole('heading', { name: 'Loose ends' }).first()).toBeAttached();

	// The series' own page counts and opens them.
	await page.goto(`/series/${series}?ws=${notebook.id}`);
	const card = page.getByRole('region', { name: 'Series compendium' });
	await expect(card).toContainText('3 notes');
	await axe(page);
	await card.getByRole('link', { name: 'Open the compendium' }).click();
	await expect(item(page, 'Maren Voss')).toBeVisible();
	await axe(page);
});

test('a bible is used by another book, and no longer', async ({ browser }) => {
	const { page, notebook } = await newOwner(browser);
	const book = await makeSubnotebook(page, notebook.id, { name: 'Low Water' });
	const other = await makeSubnotebook(page, notebook.id, { name: 'The Pilot', sort_key: 'a1' });
	const { ids } = await withNotes(page, notebook.id, book.id, ['Korrin']);
	await page.goto(`/subnotebooks/${book.id}?ws=${notebook.id}&tab=bible`);
	const share = async () => {
		await tree(page).getByRole('button', { name: 'More for Subnotebook compendium' }).click();
		await page.getByRole('menuitem', { name: 'Books that use this compendium…' }).click();
	};
	await share();
	const dialog = page.getByRole('dialog', { name: 'Books that use this compendium' });
	await dialog.getByLabel('Add a book or series').selectOption('The Pilot');
	await dialog.getByRole('button', { name: 'Add', exact: true }).click();
	await expect(dialog.getByRole('button', { name: 'Stop using it in The Pilot' })).toBeVisible();
	await axe(page);
	await dialog.getByRole('button', { name: 'Close' }).click();

	await page.goto(`/subnotebooks/${other.id}?ws=${notebook.id}&tab=bible`);
	await expect(
		tree(page).getByRole('heading', { name: 'Low Water: Subnotebook compendium' })
	).toBeVisible();
	await item(page, 'Korrin').click();
	await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue('Korrin');
	// A link to it followed from this book stays in this book.
	await expect(page).toHaveURL(new RegExp(`/subnotebooks/${other.id}\\?.*page=${ids.Korrin}`));

	await page.goto(`/subnotebooks/${book.id}?ws=${notebook.id}&tab=bible`);
	await share();
	await dialog.getByRole('button', { name: 'Stop using it in The Pilot' }).click();
	await expect(dialog.getByRole('button', { name: 'Stop using it in The Pilot' })).toHaveCount(0);
	await dialog.getByRole('button', { name: 'Close' }).click();
	await page.goto(`/subnotebooks/${other.id}?ws=${notebook.id}&tab=bible`);
	await expect(page.getByText('No pages yet').first()).toBeVisible();
});

test('the tree is walked, folded and rearranged from the keyboard', async ({ browser }) => {
	const { page, notebook } = await newOwner(browser);
	test.skip(onPhone(page), 'a phone has no arrow keys');
	const book = await makeSubnotebook(page, notebook.id, { name: 'Low Water' });
	await withNotes(page, notebook.id, book.id, [
		'People',
		'People/Maren',
		'People/Anders',
		'Places'
	]);
	await page.goto(`/subnotebooks/${book.id}?ws=${notebook.id}&tab=bible`);
	await item(page, 'People').focus();
	await expect(item(page, 'Maren')).toHaveCount(0);
	await page.keyboard.press('ArrowRight');
	await expect(item(page, 'Maren')).toBeVisible();
	await page.keyboard.press('ArrowDown');
	await expect(item(page, 'Maren')).toBeFocused();
	await page.keyboard.press('Alt+ArrowDown');
	const order = () => tree(page).getByRole('treeitem').allTextContents();
	await expect
		.poll(async () => (await order()).map((t) => t.trim()))
		.toEqual(['People', 'Anders', 'Maren', 'Places']);
	await page.keyboard.press('Alt+ArrowLeft');
	await expect(item(page, 'Maren')).toHaveAttribute('aria-level', '1');
	await page.keyboard.press('Home');
	await page.keyboard.type('pl');
	await expect(item(page, 'Places')).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue('Places');

	// Out of the bible, into the book's notes.
	await more(page, 'Move to…');
	const dialog = page.getByRole('dialog', { name: 'Move "Places"' });
	await dialog.getByRole('option', { name: 'Top of the Notes' }).click();
	await expect(item(page, 'Places')).toHaveCount(0);
	await tab(page, 'Notes').click();
	await expect(item(page, 'Places')).toBeVisible();
});

test('a page is found by its other name, from anywhere', async ({ browser }) => {
	const { page, notebook } = await newOwner(browser);
	test.skip(onPhone(page), 'a phone has Search, which is the same list');
	const book = await makeSubnotebook(page, notebook.id, { name: 'Low Water' });
	const { ids } = await withNotes(page, notebook.id, book.id, ['Maren Voss']);
	await apiCall(page, 'PATCH', `/notebooks/${notebook.id}/pages/${ids['Maren Voss']}`, {
		aliases: ['the Warden']
	});
	await page.goto(`/archive?ws=${notebook.id}`);
	await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
	await page.keyboard.press('ControlOrMeta+k');
	await page.getByRole('combobox').fill('warden');
	const found = page.getByRole('option', { name: /Maren Voss/ });
	await expect(found).toContainText('Low Water, Subnotebook compendium');
	await found.click();
	await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue('Maren Voss');
	await expect(page).toHaveURL(new RegExp(`/subnotebooks/${book.id}\\?tab=bible&note=`));
});

test('a page is locked, commented on and deleted', async ({ browser }) => {
	const { page, notebook } = await newOwner(browser);
	const book = await makeSubnotebook(page, notebook.id, { name: 'Low Water' });
	const { ids } = await withNotes(page, notebook.id, book.id, ['Korrin', 'Korrin/The light']);
	await page.goto(`/subnotebooks/${book.id}?ws=${notebook.id}&tab=bible&note=${ids.Korrin}`);
	await more(page, 'Comment on the note');
	await page
		.getByRole('textbox', { name: 'Your comment on the note' })
		.fill('Is this the north island?');
	await page.getByRole('button', { name: 'Comment', exact: true }).last().click();
	await expect(page.getByText('Is this the north island?').first()).toBeVisible();
	if (onPhone(page)) await page.getByRole('button', { name: 'Close' }).last().click();
	await more(page, 'Lock note');
	await expect(page.getByText(/^Locked by Owen/)).toBeVisible();
	await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveAttribute('readonly');
	await axe(page);
	await more(page, 'Unlock note');
	await expect(page.getByText(/^Locked by Owen/)).toHaveCount(0);
	await more(page, 'Delete');
	await expect(page.getByText('Deleted "Korrin" and 1 note under it').first()).toBeVisible();
	await page.goto(`/pages?note=${ids.Korrin}`);
	await expect(page.getByText('This page is in the trash')).toBeVisible();
	await page.getByRole('button', { name: 'Restore' }).click();
	await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue('Korrin');
});

test('a bible goes to the trash with its pages, and comes back', async ({ browser }) => {
	const { page, notebook } = await newOwner(browser);
	const book = await makeSubnotebook(page, notebook.id, { name: 'Low Water' });
	await withNotes(page, notebook.id, book.id, ['Korrin']);
	await page.goto(`/subnotebooks/${book.id}?ws=${notebook.id}&tab=bible`);
	await tree(page).getByRole('button', { name: 'More for Subnotebook compendium' }).click();
	await page.getByRole('menuitem', { name: 'Move to the trash…' }).click();
	await page
		.getByRole('dialog', { name: 'Move the Subnotebook compendium to the trash?' })
		.getByRole('button', { name: 'Move to the trash' })
		.click();
	await expect(page.getByText(/The Subnotebook compendium is in the trash/).first()).toBeVisible();
	await axe(page);
	await page.goto('/trash');
	const row = page.getByRole('listitem').filter({ hasText: 'Subnotebook compendium' });
	await expect(row).toContainText('Low Water');
	await row.getByRole('button', { name: /Restore/ }).click();
	await expect(page.getByText('Restored Subnotebook compendium')).toBeVisible();
	await page.goto(`/subnotebooks/${book.id}?tab=bible`);
	await expect(item(page, 'Korrin')).toBeVisible();
});

test('a bible in the trash that another book uses can be emptied, and still restored', async ({
	browser
}) => {
	const { page, notebook } = await newOwner(browser);
	const ws = notebook.id;
	const book = await makeSubnotebook(page, ws, { name: 'Low Water' });
	const other = await makeSubnotebook(page, ws, { name: 'High Water' });
	const { space, ids } = await withNotes(page, ws, book.id, ['People', 'People/Maren', 'Places']);
	await make(page, ws, 'space-links', { space_id: space, subnotebook_id: other.id });
	const locked = await apiCall(page, 'PATCH', `/notebooks/${ws}/pages/${ids.Maren}`, {
		locked_by: (await apiCall(page, 'GET', '/me')).body.id
	});
	expect(locked.status).toBe(200);
	await apiCall(page, 'DELETE', `/notebooks/${ws}/spaces/${space}`);
	await page.goto(`/trash?ws=${ws}`);
	const row = page.getByRole('listitem').filter({ hasText: 'Subnotebook compendium' });
	await expect(row).toContainText('Kept while a book uses it');
	await row.getByRole('button', { name: /^Delete pages/ }).click();
	const ask = page.getByRole('dialog', { name: 'Delete the pages of the Subnotebook compendium?' });
	await expect(ask).toContainText('Its 3 pages, with everything on them, are lost to a book');
	await axe(page);
	await ask.getByRole('button', { name: 'Delete notes' }).click();
	await expect(
		page.getByText('Deleted the pages of the Subnotebook compendium').first()
	).toBeVisible();
	await expect(row).not.toContainText('Kept while');
	await expect(row.getByRole('button', { name: /^Delete pages/ })).toHaveCount(0);
	// The pages are in the trash on the server, and listed only as the bible they were in.
	await expect.poll(async () => (await pages(page, ws)).length).toBe(0);
	await expect(page.getByRole('list', { name: 'Deleted items' }).getByRole('listitem')).toHaveCount(
		1
	);

	await page.reload();
	await row.getByRole('button', { name: /^Restore/ }).click();
	await expect(page.getByText('Restored Subnotebook compendium')).toBeVisible();
	await expect
		.poll(async () => (await pages(page, ws)).map((p) => p.title).sort())
		.toEqual(['Maren', 'People', 'Places']);
	await page.goto(`/subnotebooks/${book.id}?ws=${ws}&tab=bible`);
	await expect(item(page, 'People')).toBeVisible();
});

test('a guest works in the bible of a subnotebook shared with them, without its templates', async ({
	browser
}) => {
	const { page } = await newOwner(browser);
	const guest = await newMember(page, () => browser.newContext(SIGNED_OUT), 'Gus', 'guest');
	const ws = guest.notebook.id;
	const book = await makeSubnotebook(page, ws, { name: 'Low Water' });
	await withNotes(page, ws, book.id, ['Korrin']);
	const me = (await apiCall(guest.page, 'GET', '/me')).body.id;
	const shared = await apiCall(
		page,
		'PUT',
		`/notebooks/${ws}/subnotebooks/${book.id}/guests/${me}`
	);
	expect(shared.status).toBeLessThan(300);
	await guest.page.goto(`/subnotebooks/${book.id}?ws=${ws}&tab=bible`);
	await expect(item(guest.page, 'Korrin')).toBeVisible();
	await expect(tree(guest.page).getByRole('button', { name: 'Templates' })).toHaveCount(0);
	await newPage(guest.page, 'The light');
	await expect
		.poll(async () => (await pages(page, ws)).map((p) => p.title).sort())
		.toEqual(['Korrin', 'The light']);
});

test('two thousand pages open, scroll and are searched without a wait', async ({ browser }) => {
	test.setTimeout(90_000);
	const { page, notebook } = await newOwner(browser);
	const book = await makeSubnotebook(page, notebook.id, { name: 'Low Water' });
	const { space } = await withNotes(page, notebook.id, book.id, []);
	// Forty places of fifty pages each, through the sync a device uses.
	const run = crypto.randomUUID().slice(0, 24);
	const id = (n: number) => run + String(n).padStart(12, '0');
	const at = Date.now();
	for (let from = 0; from < 2000; from += 500) {
		const ops = Array.from({ length: 500 }, (_, k) => {
			const n = from + k;
			const top = n < 40;
			return {
				opId: crypto.randomUUID(),
				entity: 'note',
				id: id(n),
				hlc: `${at}-${n.toString(16).padStart(4, '0')}-test`,
				fields: {
					space_id: space,
					parent_id: top ? null : id(n % 40),
					title: top ? `Place ${n}` : `Person ${n}`,
					body: `The ledger of ${n} had been wet once and dried badly. `.repeat(20),
					sort_key: `b${String(n).padStart(5, '0')}V`,
					deleted_at: null
				}
			};
		});
		const res = await apiCall(page, 'POST', `/notebooks/${notebook.id}/sync/push`, {
			schema: SYNC_SCHEMA,
			ops
		});
		expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
		expect(res.body.results.filter((r: { status: string }) => r.status !== 'applied')).toEqual([]);
	}
	await page.goto(`/subnotebooks/${book.id}?ws=${notebook.id}&tab=bible`);
	await expect(item(page, 'Place 0')).toBeVisible({ timeout: 20_000 });
	await item(page, 'Place 0').click();
	await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue('Place 0');
	await list(page);
	const find = tree(page).getByRole('searchbox', { name: 'Find a note' });
	await find.fill('Person 1999');
	const found = tree(page).getByRole('list', { name: 'Notes found' });
	await expect(found.getByRole('button').first()).toHaveText(/Person 1999/);
	await find.fill('');

	// Every place unfolded: only what is in view is drawn.
	await page.evaluate(
		(ids) => localStorage.setItem('preston.pages.open', JSON.stringify(ids)),
		Array.from({ length: 40 }, (_, n) => id(n))
	);
	await page.reload();
	await expect(item(page, 'Person 40')).toBeVisible({ timeout: 20_000 });
	expect(await tree(page).getByRole('treeitem').count()).toBeLessThan(90);
	// One letter typed, to what it finds drawn.
	const took = await find.evaluate(async (input: HTMLInputElement) => {
		const start = performance.now();
		input.value = 'dried badly';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
		return performance.now() - start;
	});
	expect(took).toBeLessThan(400);
	await find.fill('');
	if (onPhone(page)) return;
	await item(page, 'Place 0').focus();
	await page.keyboard.press('End');
	await expect(item(page, 'Person 1999')).toBeFocused();
	await expect(item(page, 'Person 1999')).toBeInViewport();
});
