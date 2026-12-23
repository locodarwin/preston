import { expect, test, type Page } from '@playwright/test';
import { SYNC_SCHEMA } from '../src/lib/sync/entities';
import { axe } from './axe';
import {
	apiCall,
	make,
	makeSubnotebook,
	newMember,
	newOwner,
	noteAt,
	noteText,
	noteTitle,
	pngBuffer,
	SIGNED_OUT,
	sortKey
} from './helpers';

// A subnotebook's notes: in a tree, with templates and fields, other names and a
// picture, found, moved, locked and deleted.

const onPhone = (page: Page) => (page.viewportSize()?.width ?? 1280) <= 720;
const tree = (page: Page) => page.getByRole('navigation', { name: /^Notes in / });
const tab = (page: Page, name: string) =>
	page.getByRole('navigation', { name: /^Parts of this/ }).getByRole('link', { name });

/** Back to the list of notes, which on a phone has the screen when no note is open. */
async function list(page: Page) {
	if (onPhone(page)) await page.getByRole('button', { name: 'Show the list of notes' }).click();
}
async function newNote(page: Page, title: string, from?: string) {
	await tree(page).getByRole('button', { name: 'New note', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: 'New note' });
	await dialog.getByLabel('Title').fill(title);
	if (from) await dialog.getByText(from, { exact: true }).click();
	await dialog.getByRole('button', { name: 'Create note' }).click();
	await expect(noteTitle(page)).toHaveValue(title);
}

/** What the server has. */
async function notes(page: Page, notebook: string) {
	const { body } = await apiCall(page, 'GET', `/notebooks/${notebook}/notes`);
	return body.items as Record<string, unknown>[];
}
/** Puts notes in a subnotebook, one for each title: "Home/Kitchen" is under "Home". */
async function withNotes(page: Page, notebook: string, subnotebook: string, titles: string[]) {
	const ids: Record<string, string> = {};
	for (const [i, path] of titles.entries()) {
		const [title, parent] = path.split('/').reverse();
		ids[title!] = await make(page, notebook, 'notes', {
			subnotebook_id: subnotebook,
			parent_id: parent ? ids[parent] : null,
			title,
			sort_key: sortKey(i)
		});
	}
	return ids;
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

test('a note starts with only a title, and is written at once', async ({ browser }) => {
	const { page, notebook } = await newOwner(browser);
	const home = await makeSubnotebook(page, notebook.id, { name: 'Low Water' });
	await page.goto(`/subnotebooks/${home.id}?ws=${notebook.id}`);
	await expect(page.getByText('No notes yet').first()).toBeVisible();
	await axe(page);

	await newNote(page, 'The harbor');
	const text = noteText(page);
	await expect(text).toBeFocused();
	await page.keyboard.type('Two piers, and one of them condemned.');
	// Nothing but the title and the text: no template, no fields.
	await expect(page.getByRole('group', { name: 'Details' })).toHaveCount(0);
	await axe(page);
	await expect
		.poll(async () => (await notes(page, notebook.id)).map((p) => p.body))
		.toEqual(['Two piers, and one of them condemned.']);

	// The tab comes back to it.
	if (onPhone(page)) return;
	await tab(page, 'Files').click();
	await tab(page, 'Notes').click();
	await expect(noteTitle(page)).toHaveValue('The harbor');
});

test('a note made from a template has its fields and headings, and more of its own', async ({
	browser
}) => {
	const { page, notebook } = await newOwner(browser);
	const home = await makeSubnotebook(page, notebook.id, { name: 'Low Water' });
	const ids = await withNotes(page, notebook.id, home.id, ['The Breakwater']);
	await page.goto(`/subnotebooks/${home.id}?ws=${notebook.id}`);
	await tree(page).getByRole('button', { name: 'New note', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: 'New note' });
	await expect(dialog.getByRole('radio', { name: 'Blank note' })).toBeChecked();
	await dialog.getByText('Person', { exact: true }).click();
	await expect(dialog.getByText(/Headings:.*About them/)).toBeVisible();
	await axe(page);
	await dialog.getByLabel('Title').fill('Maren Voss');
	await dialog.getByRole('button', { name: 'Create note' }).click();

	// The template's headings are typed into the note.
	const text = noteText(page);
	await expect(text.getByRole('heading', { name: 'About them' })).toBeVisible();
	const details = page.getByRole('group', { name: 'Details' });
	await details.getByLabel('Lives in', { exact: true }).fill('Korrin');
	await details.getByLabel('Lives in', { exact: true }).blur();
	await more(page, 'Add another name');
	await details.getByLabel('Another name').fill('the Warden');
	await details.getByLabel('Another name').press('Enter');
	await expect(details.getByRole('button', { name: 'Remove the name the Warden' })).toBeVisible();

	// A field of its own, that links to another note.
	await more(page, 'Add a field…');
	const add = page.getByRole('dialog', { name: 'Add a field' });
	await add.getByLabel('Name').fill('Works at');
	await add.getByLabel('Holds').selectOption('Link to a note');
	await add.getByRole('button', { name: 'Add field' }).click();
	await details.getByRole('button', { name: 'Choose a note for Works at' }).click();
	const pick = page.getByRole('dialog', { name: 'Works at' });
	await pick.getByRole('combobox', { name: 'Find a note' }).fill('break');
	await axe(page);
	await pick.getByRole('combobox').press('Enter');
	await expect(details.getByRole('link', { name: 'The Breakwater' })).toBeVisible();

	// A picture, uploaded to the note.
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
			const p = (await notes(page, notebook.id)).find((x) => x.title === 'Maren Voss');
			return [p?.aliases, !!p?.picture_id, String(p?.body).includes('## About them')];
		})
		.toEqual([['the Warden'], true, true]);
	await page.reload();
	await expect(details.getByLabel('Lives in', { exact: true })).toHaveValue('Korrin');
	await expect(text.getByRole('heading', { name: 'About them' })).toHaveCount(1);

	// The link goes to the note, in the same subnotebook.
	await details.getByRole('link', { name: 'The Breakwater' }).click();
	await expect(page).toHaveURL(
		new RegExp(`/subnotebooks/${home.id}\\?.*note=${ids['The Breakwater']}`)
	);
	await expect(noteTitle(page)).toHaveValue('The Breakwater');
});

test('a number that is not one is not saved, and says so', async ({ browser }) => {
	const { page, notebook } = await newOwner(browser);
	const home = await makeSubnotebook(page, notebook.id, { name: 'Low Water' });
	const ids = await withNotes(page, notebook.id, home.id, ['The ferry']);
	const field = await make(page, notebook.id, 'note-fields', {
		note_id: ids['The ferry'],
		name: 'Seats',
		kind: 'number',
		value: '40',
		sort_key: 'a1'
	});
	await page.goto(`/subnotebooks/${home.id}?ws=${notebook.id}&note=${ids['The ferry']}`);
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

test('a template is changed, and its new field offered to the notes there are', async ({
	browser
}) => {
	const { page, notebook } = await newOwner(browser);
	const home = await makeSubnotebook(page, notebook.id, { name: 'Low Water' });
	await page.goto(`/subnotebooks/${home.id}?ws=${notebook.id}`);
	await newNote(page, 'Stavnholm', 'Trip');
	await list(page);
	await tree(page).getByRole('button', { name: 'Templates' }).click();
	await expect(page.getByRole('heading', { name: 'Templates', exact: true })).toBeVisible();
	await expect(page.getByRole('listitem').filter({ hasText: 'Trip' })).toContainText('1 note');
	await axe(page);
	await page.getByRole('button', { name: 'Trip', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Trip', exact: true })).toBeVisible();
	await axe(page);

	await page.getByRole('button', { name: 'Add a field' }).click();
	const add = page.getByRole('dialog', { name: 'Add a field' });
	await add.getByLabel('Name').fill('Harbor master');
	await add.getByRole('button', { name: 'Add field' }).click();
	await page.getByRole('button', { name: 'Add to it' }).click();
	await expect(page.getByText('Added Harbor master to 1 note').first()).toBeVisible();

	const start = page.getByRole('textbox', { name: 'Text notes start with' });
	await start.click();
	await page.keyboard.press('ControlOrMeta+End');
	await page.keyboard.press('Enter');
	await page.keyboard.type('## Tides');
	await page.getByLabel('Name', { exact: true }).fill('Voyage');
	await page.getByLabel('Name', { exact: true }).blur();
	await expect(page.getByRole('heading', { name: 'Voyage', exact: true })).toBeVisible();

	await page.getByRole('button', { name: 'All templates' }).click();
	await page.getByRole('button', { name: 'Back to the notes' }).click();
	if (onPhone(page)) await item(page, 'Stavnholm').click();
	await expect(page.getByLabel('Harbor master', { exact: true })).toBeVisible();
	await list(page);
	await newNote(page, 'Korrin', 'Voyage');
	const text = noteText(page);
	await expect(text.getByRole('heading', { name: 'Tides' })).toBeVisible();
	await expect(page.getByLabel('Harbor master', { exact: true })).toBeVisible();
});

test("a template's text keeps what another device wrote while it is being typed in", async ({
	browser
}) => {
	const { page, notebook } = await newOwner(browser);
	const home = await makeSubnotebook(page, notebook.id, { name: 'Low Water' });
	await page.goto(`/subnotebooks/${home.id}?ws=${notebook.id}`);
	await tree(page).getByRole('button', { name: 'Templates' }).click();
	await page.getByRole('button', { name: 'Trip', exact: true }).click();
	const start = page.getByRole('textbox', { name: 'Text notes start with' });
	const template = async () => {
		const { body } = await apiCall(page, 'GET', `/notebooks/${notebook.id}/note-templates`);
		return (body.items as { id: string; name: string; body: string }[]).find(
			(t) => t.name === 'Trip'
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
	const home = await makeSubnotebook(page, notebook.id, { name: 'Low Water' });
	await page.goto(`/subnotebooks/${home.id}?ws=${notebook.id}`);
	await newNote(page, 'Maren Voss', 'Person');
	await expect(page.getByLabel('Email', { exact: true })).toBeVisible();
	await page.getByLabel('Email', { exact: true }).fill('maren@example.com');
	await page.reload();
	await expect(page.getByLabel('Email', { exact: true })).toHaveValue('maren@example.com');
});

test('a new note leaves the cursor where the person has put it', async ({ browser }) => {
	const { page, notebook } = await newOwner(browser);
	const home = await makeSubnotebook(page, notebook.id, { name: 'Low Water' });
	await page.clock.install();
	await page.goto(`/subnotebooks/${home.id}?ws=${notebook.id}`);
	await expect(tree(page).getByRole('button', { name: 'New note', exact: true })).toBeVisible();
	// Held here, the note waits to put the cursor in its text, as on a slow device.
	await page.clock.pauseAt(new Date(Date.now() + 5000));
	await newNote(page, 'Maren Voss', 'Person');
	const email = page.getByLabel('Email', { exact: true });
	await email.click();
	await page.keyboard.type('maren@');
	await expect(noteText(page)).toBeVisible();
	await page.clock.resume();
	await page.waitForTimeout(500);
	await expect(email).toBeFocused();
	await page.keyboard.type('example.com');
	await expect(email).toHaveValue('maren@example.com');
	await expect(noteText(page)).not.toContainText('example.com');
});

test('a note goes to another subnotebook with those under it, and back with Undo', async ({
	browser
}) => {
	const { page, notebook } = await newOwner(browser);
	const home = await makeSubnotebook(page, notebook.id, { name: 'Low Water' });
	const other = await makeSubnotebook(page, notebook.id, { name: 'High Water', sort_key: 'a1' });
	const ids = await withNotes(page, notebook.id, home.id, ['People', 'People/Maren']);
	const where = async () =>
		Object.fromEntries((await notes(page, notebook.id)).map((n) => [n.title, n.subnotebook_id]));
	await page.goto(`/subnotebooks/${home.id}?ws=${notebook.id}&note=${ids.People}`);
	await more(page, 'Move to…');
	const dialog = page.getByRole('dialog', { name: 'Move "People"' });
	await dialog.getByRole('combobox').fill('high');
	await axe(page);
	await dialog.getByRole('combobox').press('Enter');
	await expect(page.getByText('Moved "People" to High Water').first()).toBeVisible();
	await expect.poll(where).toEqual({ People: other.id, Maren: other.id });
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect.poll(where).toEqual({ People: home.id, Maren: home.id });
});

test('the tree is walked, folded and rearranged from the keyboard', async ({ browser }) => {
	const { page, notebook } = await newOwner(browser);
	test.skip(onPhone(page), 'a phone has no arrow keys');
	const home = await makeSubnotebook(page, notebook.id, { name: 'Low Water' });
	await withNotes(page, notebook.id, home.id, [
		'People',
		'People/Maren',
		'People/Anders',
		'Places'
	]);
	await page.goto(`/subnotebooks/${home.id}?ws=${notebook.id}`);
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
	await page.keyboard.press('End');
	await expect(item(page, 'Places')).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(noteTitle(page)).toHaveValue('Places');

	// Out of the subnotebook, into Unfiled.
	await more(page, 'Move to…');
	const dialog = page.getByRole('dialog', { name: 'Move "Places"' });
	await dialog.getByRole('option', { name: /^Unfiled/ }).click();
	await page
		.getByRole('dialog', { name: 'Move "Places" to your Unfiled?' })
		.getByRole('button', { name: 'Move it' })
		.click();
	await expect(item(page, 'Places')).toHaveCount(0);
	await page.goto(`/unfiled?ws=${notebook.id}`);
	await expect(page.getByRole('navigation', { name: 'Notes in Unfiled' })).toContainText('Places');
});

test('a note is found by its other name, from anywhere', async ({ browser }) => {
	const { page, notebook } = await newOwner(browser);
	test.skip(onPhone(page), 'a phone has Search, which is the same list');
	const home = await makeSubnotebook(page, notebook.id, { name: 'Low Water' });
	const ids = await withNotes(page, notebook.id, home.id, ['Maren Voss']);
	await apiCall(page, 'PATCH', `/notebooks/${notebook.id}/notes/${ids['Maren Voss']}`, {
		aliases: ['the Warden']
	});
	await page.goto(`/archive?ws=${notebook.id}`);
	await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
	await page.keyboard.press('ControlOrMeta+k');
	await page.getByRole('combobox').fill('warden');
	const found = page.getByRole('option', { name: /Maren Voss/ });
	await expect(found).toContainText('Low Water');
	await found.click();
	await expect(noteTitle(page)).toHaveValue('Maren Voss');
	await expect(page).toHaveURL(new RegExp(`/subnotebooks/${home.id}\\?note=`));
});

test('a note is locked, commented on and deleted', async ({ browser }) => {
	const { page, notebook } = await newOwner(browser);
	const home = await makeSubnotebook(page, notebook.id, { name: 'Low Water' });
	const ids = await withNotes(page, notebook.id, home.id, ['Korrin', 'Korrin/The light']);
	await page.goto(`/subnotebooks/${home.id}?ws=${notebook.id}&note=${ids.Korrin}`);
	await more(page, 'Comment on the note');
	await page
		.getByRole('textbox', { name: 'Your comment on the note' })
		.fill('Is this the north island?');
	await page.getByRole('button', { name: 'Comment', exact: true }).last().click();
	await expect(page.getByText('Is this the north island?').first()).toBeVisible();
	if (onPhone(page)) await page.getByRole('button', { name: 'Close' }).last().click();
	await more(page, 'Lock note');
	await expect(page.getByText(/^Locked by Owen/)).toBeVisible();
	await expect(noteTitle(page)).toHaveAttribute('readonly');
	await axe(page);
	await more(page, 'Unlock note');
	await expect(page.getByText(/^Locked by Owen/)).toHaveCount(0);
	await more(page, 'Move to the trash');
	await expect(
		page.getByText('Moved "Korrin" and 1 note under it to the trash').first()
	).toBeVisible();
	await page.goto(noteAt(notebook.id, ids.Korrin!));
	await expect(page.getByText('This note is in the trash')).toBeVisible();
	await page.getByRole('button', { name: 'Restore' }).click();
	await expect(noteTitle(page)).toHaveValue('Korrin');
});

test('a guest works in the notes of a subnotebook shared with them, without its templates', async ({
	browser
}) => {
	const { page } = await newOwner(browser);
	const guest = await newMember(page, () => browser.newContext(SIGNED_OUT), 'Gus', 'guest');
	const ws = guest.notebook.id;
	const home = await makeSubnotebook(page, ws, { name: 'Low Water' });
	await withNotes(page, ws, home.id, ['Korrin']);
	const me = (await apiCall(guest.page, 'GET', '/me')).body.id;
	const shared = await apiCall(
		page,
		'PUT',
		`/notebooks/${ws}/subnotebooks/${home.id}/guests/${me}`
	);
	expect(shared.status).toBeLessThan(300);
	await guest.page.goto(`/subnotebooks/${home.id}?ws=${ws}`);
	await expect(item(guest.page, 'Korrin')).toBeVisible();
	await expect(tree(guest.page).getByRole('button', { name: 'Templates' })).toHaveCount(0);
	await newNote(guest.page, 'The light');
	await expect
		.poll(async () => (await notes(page, ws)).map((p) => p.title).sort())
		.toEqual(['Korrin', 'The light']);
});

test('two thousand notes open, scroll and are searched without a wait', async ({ browser }) => {
	test.setTimeout(90_000);
	const { page, notebook } = await newOwner(browser);
	const home = await makeSubnotebook(page, notebook.id, { name: 'Low Water' });
	// Forty places of fifty notes each, through the sync a device uses.
	const run = crypto.randomUUID().slice(0, 24);
	const id = (n: number) => run + String(n).padStart(12, '0');
	const at = Date.now();
	const created_by = (await apiCall(page, 'GET', '/me')).body.id;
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
					created_by,
					subnotebook_id: home.id,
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
		expect(res.body.results.filter((r: { status: string }) => r.status !== 'applied')).toHaveLength(
			0
		);
	}
	await page.goto(`/subnotebooks/${home.id}?ws=${notebook.id}`);
	await expect(item(page, 'Place 0')).toBeVisible({ timeout: 20_000 });
	await item(page, 'Place 0').click();
	await expect(noteTitle(page)).toHaveValue('Place 0');
	await list(page);
	const find = tree(page).getByRole('searchbox', { name: 'Find a note' });
	await find.fill('Person 1999');
	const found = tree(page).getByRole('list', { name: 'Notes found' });
	await expect(found.getByRole('button').first()).toHaveText(/Person 1999/);
	await find.fill('');

	// Every place unfolded: only what is in view is drawn.
	await page.evaluate(
		(ids) => localStorage.setItem('preston.notes.open', JSON.stringify(ids)),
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
