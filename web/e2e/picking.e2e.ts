// Several notes picked in a list, and moved or deleted together, in one step to undo.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { axe } from './axe';
import {
	apiCall,
	controlled,
	hold,
	make,
	makeSubnotebook,
	newMember,
	newPerson,
	noteAt,
	noteText,
	SIGNED_OUT,
	sortKey,
	synced
} from './helpers';

// Each test opens browsers of its own, and one left open goes on syncing beside the rest.
test.afterEach(({ browser }) => Promise.all(browser.contexts().map((c) => c.close())));

const pane = (page: Page) => page.getByRole('navigation', { name: /^Notes in / });
const row = (page: Page, title: string) =>
	pane(page).locator('[data-note-row]').filter({ hasText: title });
/** The box on a note's row, as a pointer finds it. */
const box = (page: Page, title: string) =>
	pane(page).locator('li').filter({ hasText: title }).locator('input[type="checkbox"]');
const bar = (page: Page) => page.getByRole('group', { name: 'Selected notes' });
const picked = (page: Page) => pane(page).locator('input[type="checkbox"]:checked');
const moveTo = (page: Page) => page.getByRole('dialog', { name: /^Move \d+ notes? to$/ });
const toast = (page: Page, text: string | RegExp) =>
	page.locator('.toast').filter({ hasText: text });

interface ServerNote {
	id: string;
	title: string;
	body: string;
	subnotebook_id: string | null;
	parent_id: string | null;
}
async function notes(page: Page, ws: string): Promise<ServerNote[]> {
	const res = await page.context().request.get(`/api/v1/notebooks/${ws}/notes`);
	expect(res.status()).toBe(200);
	return (await res.json()).items;
}
/** Which notes the server has in a place, by title. */
const at = async (page: Page, ws: string, place: string | null) =>
	(await notes(page, ws))
		.filter((n) => n.subnotebook_id === place)
		.map((n) => n.title)
		.sort();

/** Notes for the person whose page it is: "Home/Kitchen" is under "Home". */
async function fill(page: Page, ws: string, place: string | null, titles: string[]) {
	const ids: Record<string, string> = {};
	const me = (await apiCall(page, 'GET', '/me')).body.id as string;
	for (const [i, path] of titles.entries()) {
		const [title, parent] = path.split('/').reverse();
		ids[title!] = await make(page, ws, 'notes', {
			...(place ? { subnotebook_id: place } : { unfiled_by: me }),
			parent_id: parent ? ids[parent] : null,
			title,
			sort_key: sortKey(i)
		});
	}
	return ids;
}
/** Someone with four notes in Unfiled, and two subnotebooks. */
async function unfiled(browser: Browser) {
	const made = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ines');
	const { page, notebook } = made;
	const garden = (await makeSubnotebook(page, notebook.id, { name: 'Garden' })).id;
	const house = (await makeSubnotebook(page, notebook.id, { name: 'House', sort_key: 'a1' })).id;
	const ids = await fill(page, notebook.id, null, ['Gutter', 'Paint', 'Keys', 'Wifi']);
	await page.goto(`/unfiled?ws=${notebook.id}`);
	await expect(pane(page).locator('[data-note-row]')).toHaveCount(4);
	await synced(page);
	return { ...made, ws: notebook.id, garden, house, ids };
}
/** Someone with a tree of notes in Garden, all of it unfolded. */
async function garden(browser: Browser) {
	const made = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ines');
	const { page, notebook } = made;
	const ws = notebook.id;
	const id = (await makeSubnotebook(page, ws, { name: 'Garden' })).id;
	const house = (await makeSubnotebook(page, ws, { name: 'House', sort_key: 'a1' })).id;
	const ids = await fill(page, ws, id, ['Beds', 'Beds/North', 'Beds/South', 'Plants', 'Seeds']);
	await page.evaluate(
		(id) => localStorage.setItem('preston.notes.open', JSON.stringify([id])),
		[ids.Beds][0]
	);
	await page.goto(`/subnotebooks/${id}?ws=${ws}`);
	await expect(pane(page).getByRole('treeitem')).toHaveCount(5);
	await synced(page);
	return { ...made, ws, id, house, ids };
}

test('notes in Unfiled are picked with their boxes and filed together', async ({ browser }) => {
	const { page, ws, garden: place } = await unfiled(browser);
	await box(page, 'Gutter').click();
	await expect(bar(page)).toContainText('1 selected');
	await box(page, 'Keys').click();
	await expect(bar(page)).toContainText('2 selected');
	await expect(picked(page)).toHaveCount(2);
	// Picking is not opening.
	await expect(page).not.toHaveURL(/note=/);
	await axe(page);

	await bar(page).getByRole('button', { name: 'Move to…' }).click();
	await expect(moveTo(page).getByRole('combobox')).toBeFocused();
	await expect(moveTo(page).getByRole('option')).toHaveText(['Garden', 'House', 'New subnotebook']);
	await axe(page);
	await page.keyboard.type('gard');
	await expect(moveTo(page).getByRole('option').first()).toHaveText('Garden');
	await page.keyboard.press('Enter');
	await expect(toast(page, 'Moved 2 notes to Garden')).toBeVisible();
	await expect(bar(page)).toHaveCount(0);
	await expect(pane(page).locator('[data-note-row]')).toHaveCount(2);
	await expect.poll(() => at(page, ws, place)).toEqual(['Gutter', 'Keys']);

	// One Undo has both back.
	await toast(page, 'Moved 2 notes').getByRole('button', { name: 'Undo' }).click();
	await expect(pane(page).locator('[data-note-row]')).toHaveCount(4);
	await expect.poll(() => at(page, ws, place)).toEqual([]);
	await expect.poll(() => at(page, ws, null)).toEqual(['Gutter', 'Keys', 'Paint', 'Wifi']);
});

test('all of them go to the trash and come back with one Undo', async ({ browser }) => {
	const { page, ws } = await unfiled(browser);
	await box(page, 'Paint').click();
	await bar(page).getByRole('button', { name: 'Select all' }).click();
	await expect(bar(page)).toContainText('4 selected');
	await expect(bar(page).getByRole('button', { name: 'Select all' })).toHaveCount(0);
	await box(page, 'Wifi').click();
	await expect(bar(page)).toContainText('3 selected');
	await bar(page).getByRole('button', { name: 'Move to the trash' }).click();
	await expect(toast(page, 'Moved 3 notes to the trash')).toBeVisible();
	await expect.poll(() => at(page, ws, null)).toEqual(['Wifi']);
	await toast(page, 'Moved 3 notes').getByRole('button', { name: 'Undo' }).click();
	await expect.poll(() => at(page, ws, null)).toEqual(['Gutter', 'Keys', 'Paint', 'Wifi']);
	// Cleared by its button.
	await box(page, 'Paint').click();
	await bar(page).getByRole('button', { name: 'Clear' }).click();
	await expect(bar(page)).toHaveCount(0);
	await expect(picked(page)).toHaveCount(0);
});

test('Shift picks a range, and the keyboard does all of it', async ({ browser, isMobile }) => {
	test.skip(isMobile, 'a phone has no Shift');
	const { page, ws, ids, house } = await garden(browser);
	await row(page, 'North').hover();
	await box(page, 'North').click();
	// With one picked, every row has its box.
	await expect(box(page, 'Seeds')).toBeVisible();
	await row(page, 'Seeds').click({ modifiers: ['Shift'] });
	await expect(bar(page)).toContainText('4 selected');
	await expect(row(page, 'Beds')).toHaveAttribute('aria-checked', 'false');
	await expect(row(page, 'South')).toHaveAttribute('aria-checked', 'true');
	await box(page, 'Plants').click({ modifiers: ['Shift'] });
	await expect(bar(page)).toContainText('2 selected');
	expect(await page.evaluate(() => getSelection()?.toString())).toBe('');

	await page.keyboard.press('Escape');
	await expect(bar(page)).toHaveCount(0);
	await expect(row(page, 'Plants')).toBeFocused();
	await page.keyboard.press('Space');
	await expect(row(page, 'Plants')).toHaveAttribute('aria-checked', 'true');
	await page.keyboard.press('Shift+ArrowDown');
	await expect(row(page, 'Seeds')).toBeFocused();
	await expect(bar(page)).toContainText('2 selected');
	await page.keyboard.press('Space');
	await expect(bar(page)).toContainText('1 selected');
	await page.keyboard.press('Control+a');
	await expect(bar(page)).toContainText('5 selected');
	await page.keyboard.press('Escape');

	// M moves the ones picked, wherever the keyboard is among them, and it stays in the list.
	await page.keyboard.press('Space');
	await page.keyboard.press('Shift+ArrowUp');
	await page.keyboard.press('m');
	await expect(moveTo(page)).toBeVisible();
	await expect(moveTo(page).getByRole('option').first()).toHaveText('Unfiled');
	await page.keyboard.press('Escape');
	await expect(moveTo(page)).toHaveCount(0);
	await expect(row(page, 'Plants')).toBeFocused();
	await expect(bar(page)).toContainText('2 selected');
	// Typed with no wait, all of it is for the field: X, on a row, would lock the note.
	await page.keyboard.press('m');
	await page.keyboard.type('xhouse');
	await expect(moveTo(page).getByRole('combobox')).toHaveValue('xhouse');
	await page.keyboard.press('Home');
	await page.keyboard.press('Delete');
	await page.keyboard.press('Enter');
	await expect(toast(page, 'Moved 2 notes to House')).toBeVisible();
	await expect(row(page, 'South')).toBeFocused();
	await expect.poll(() => at(page, ws, house)).toEqual(['Plants', 'Seeds']);
	await page.keyboard.press('Control+z');
	await expect.poll(() => at(page, ws, house)).toEqual([]);
	// Back, and not picked again.
	await expect(row(page, 'Seeds')).toHaveAttribute('aria-checked', 'false');
	await expect(bar(page)).toHaveCount(0);

	// With none picked it moves the one in focus, and lists the same places.
	await row(page, 'South').focus();
	await page.keyboard.press('m');
	await page.keyboard.type('unfiled');
	const one = page.getByRole('dialog', { name: 'Move "South"' });
	await expect(one.getByRole('combobox')).toHaveValue('unfiled');
	await expect(one.getByRole('option').first()).toContainText('Unfiled');
	await page.keyboard.press('Enter');
	// Others see Garden, so it asks.
	await page
		.getByRole('dialog', { name: 'Move "South" to your Unfiled?' })
		.getByRole('button', { name: 'Move it' })
		.press('Enter');
	await expect.poll(() => at(page, ws, null)).toEqual(['South']);

	// And Delete, those picked.
	await row(page, 'Beds').focus();
	await page.keyboard.press('Space');
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('Space');
	await page.keyboard.press('Delete');
	await expect(toast(page, 'Moved "Beds" and 1 note under it to the trash')).toBeVisible();
	await expect(row(page, 'Plants')).toBeFocused();
	await expect.poll(async () => (await notes(page, ws)).some((n) => n.id === ids.Beds)).toBe(false);
});

test('a note picked with the one it is under goes once, and stays under it', async ({
	browser
}) => {
	const { page, ws, id, house, ids } = await garden(browser);
	await pane(page).getByRole('button', { name: 'Select notes' }).click();
	// Picking now: a tap on a row picks it.
	await row(page, 'Beds').click();
	await row(page, 'North').click();
	await row(page, 'Seeds').click();
	await expect(page).not.toHaveURL(/note=/);
	await expect(bar(page)).toContainText('3 selected');
	await axe(page);
	await bar(page).getByRole('button', { name: 'Move to…' }).click();
	await moveTo(page).getByRole('option', { name: 'House' }).click();
	await expect(toast(page, 'Moved 2 notes to House')).toBeVisible();
	await expect.poll(() => at(page, ws, house)).toEqual(['Beds', 'North', 'Seeds', 'South']);
	expect((await notes(page, ws)).find((n) => n.id === ids.North)?.parent_id).toBe(ids.Beds);
	await toast(page, 'Moved 2 notes').getByRole('button', { name: 'Undo' }).click();
	await expect.poll(() => at(page, ws, id)).toHaveLength(5);
	expect((await notes(page, ws)).find((n) => n.id === ids.North)?.parent_id).toBe(ids.Beds);

	// The same for the trash, which brings the two back as they were.
	await pane(page).getByRole('button', { name: 'Select notes' }).click();
	await bar(page).getByRole('button', { name: 'Select all' }).click();
	await bar(page).getByRole('button', { name: 'Move to the trash' }).click();
	await expect(toast(page, 'Moved 3 notes and 2 notes under them to the trash')).toBeVisible();
	await expect.poll(() => notes(page, ws)).toEqual([]);
	await toast(page, 'to the trash').getByRole('button', { name: 'Undo' }).click();
	await expect.poll(() => at(page, ws, id)).toHaveLength(5);
	await expect(pane(page).getByRole('treeitem')).toHaveCount(5);
});

test('locked notes stay, and it says which', async ({ browser }) => {
	const { page, ws, id, house, ids } = await garden(browser);
	const me = (await apiCall(page, 'GET', '/me')).body.id as string;
	const locked = await apiCall(page, 'PATCH', `/notebooks/${ws}/notes/${ids.South}`, {
		locked_by: me
	});
	expect(locked.status, JSON.stringify(locked.body)).toBe(200);
	await expect(pane(page).getByRole('treeitem', { name: 'South, locked' })).toBeVisible();
	await pane(page).getByRole('button', { name: 'Select notes' }).click();
	await row(page, 'Beds').click();
	await row(page, 'Seeds').click();
	await bar(page).getByRole('button', { name: 'Move to…' }).click();
	await moveTo(page).getByRole('option', { name: 'House' }).click();
	await expect(toast(page, 'Moved "Seeds" to House. "Beds" stayed, because')).toBeVisible();
	await expect.poll(() => at(page, ws, house)).toEqual(['Seeds']);
	expect(await at(page, ws, id)).toEqual(['Beds', 'North', 'Plants', 'South']);
	// It is still picked, to be seen.
	await expect(bar(page)).toContainText('1 selected');
	// The message is clear of the bar, which can be used at once.
	const message = (await toast(page, 'Moved "Seeds"').boundingBox())!;
	expect(message.y + message.height).toBeLessThanOrEqual((await bar(page).boundingBox())!.y);
	await bar(page).getByRole('button', { name: 'Move to the trash' }).click();
	await expect(toast(page, 'The note "South" under this one is locked')).toBeVisible();
	expect(await at(page, ws, id)).toHaveLength(4);
});

test('a subnotebook is made for them, and one Undo takes back both', async ({ browser }) => {
	const { page, ws } = await unfiled(browser);
	await box(page, 'Paint').click();
	await box(page, 'Keys').click();
	await bar(page).getByRole('button', { name: 'Move to…' }).click();
	await moveTo(page).getByRole('option', { name: 'New subnotebook' }).click();
	const name = moveTo(page).getByRole('combobox', { name: 'Name of the new subnotebook' });
	await expect(name).toBeFocused();
	// Escape goes back to the list, and then closes it.
	await page.keyboard.press('Escape');
	await expect(moveTo(page).getByRole('combobox', { name: 'Find a subnotebook' })).toBeFocused();
	await page.keyboard.type('Repairs');
	await expect(moveTo(page).getByRole('option')).toHaveText(['New subnotebook “Repairs”']);
	await page.keyboard.press('Enter');
	await expect(toast(page, 'Moved 2 notes to Repairs')).toBeVisible();
	const places = async () =>
		(await apiCall(page, 'GET', `/notebooks/${ws}/subnotebooks`)).body.items as {
			id: string;
			name: string;
		}[];
	await expect.poll(async () => (await places()).map((p) => p.name)).toContain('Repairs');
	const made = (await places()).find((p) => p.name === 'Repairs')!.id;
	await expect.poll(() => at(page, ws, made)).toEqual(['Keys', 'Paint']);
	await toast(page, 'Moved 2 notes').getByRole('button', { name: 'Undo' }).click();
	await expect.poll(() => at(page, ws, null)).toHaveLength(4);
	await expect.poll(async () => (await places()).map((p) => p.name)).not.toContain('Repairs');
});

test('on a phone a note is picked from its menu, and a tap still opens one', async ({
	browser,
	isMobile
}) => {
	test.skip(!isMobile, 'a mouse has the boxes');
	const { page, ws, house, ids } = await garden(browser);
	await hold(row(page, 'Plants'));
	await page.getByRole('menuitem', { name: 'Select', exact: true }).tap();
	await expect(bar(page)).toContainText('1 selected');
	// A finger has room for the box.
	const size = await box(page, 'Seeds').locator('xpath=..').boundingBox();
	expect(Math.min(size!.width, size!.height)).toBeGreaterThanOrEqual(44);
	await box(page, 'Seeds').tap();
	await expect(bar(page)).toContainText('2 selected');
	// The menu of one of them is about both.
	await hold(row(page, 'Seeds'));
	await page.getByRole('menuitem', { name: 'Move to…' }).tap();
	// At the top, clear of the keyboard, which takes the lower half.
	await expect
		.poll(async () => (await moveTo(page).boundingBox())!.y)
		.toBeLessThan(page.viewportSize()!.height / 4);
	await moveTo(page).getByRole('option', { name: 'House' }).tap();
	await expect.poll(() => at(page, ws, house)).toEqual(['Plants', 'Seeds']);
	await row(page, 'North').tap();
	await expect(page).toHaveURL(new RegExp(`note=${ids.North}`));
});

test('notes picked offline are moved there, through a reload, and sent after', async ({
	browser
}) => {
	const { page, context, ws, garden: place } = await unfiled(browser);
	await controlled(page);
	await context.setOffline(true);
	await page.evaluate(() => window.dispatchEvent(new Event('offline')));
	await box(page, 'Gutter').click();
	await box(page, 'Wifi').click();
	await bar(page).getByRole('button', { name: 'Move to…' }).click();
	await moveTo(page).getByRole('option', { name: 'Garden' }).click();
	await expect(pane(page).locator('[data-note-row]')).toHaveCount(2);
	await page.reload();
	await expect(pane(page).locator('[data-note-row]')).toHaveCount(2);
	await context.setOffline(false);
	await page.evaluate(() => window.dispatchEvent(new Event('online')));
	await expect.poll(() => at(page, ws, place)).toEqual(['Gutter', 'Wifi']);
});

test('others are asked about once, and no word of theirs is lost as the notes go', async ({
	browser
}) => {
	const owner = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ines');
	const mate = await newMember(owner.page, () => browser.newContext(SIGNED_OUT), 'Bo');
	const ws = mate.notebook.id;
	const { page } = owner;
	const garden = (await makeSubnotebook(page, ws, { name: 'Garden' })).id;
	const house = (await makeSubnotebook(page, ws, { name: 'House', sort_key: 'a1' })).id;
	const ids = await fill(page, ws, garden, ['Beds', 'Plants', 'Seeds']);
	await mate.page.goto(noteAt(ws, ids.Plants!));
	await expect(noteText(mate.page)).toBeVisible();
	await page.goto(`/subnotebooks/${garden}?ws=${ws}`);
	await pane(page).getByRole('button', { name: 'Select notes' }).click();
	await row(page, 'Plants').click();
	await row(page, 'Seeds').click();
	await bar(page).getByRole('button', { name: 'Move to…' }).click();
	await noteText(mate.page).click();
	const words = 'Leeks by the wall, and peas where the leeks were last year.';
	const typing = mate.page.keyboard.type(words, { delay: 25 });
	await page.waitForTimeout(500);
	await moveTo(page).getByRole('option', { name: 'House' }).click();
	await typing;
	await expect(noteText(mate.page)).toBeFocused();
	await expect.poll(() => at(page, ws, house)).toEqual(['Plants', 'Seeds']);
	await expect
		.poll(async () => (await notes(page, ws)).find((n) => n.id === ids.Plants)?.body)
		.toBe(words);

	// Out of what Bo sees: one question for both.
	await page.goto(`/subnotebooks/${house}?ws=${ws}`);
	await pane(page).getByRole('button', { name: 'Select notes' }).click();
	await row(page, 'Plants').click();
	await row(page, 'Seeds').click();
	await bar(page).getByRole('button', { name: 'Move to…' }).click();
	await moveTo(page).getByRole('option', { name: 'Unfiled' }).click();
	const ask = page.getByRole('dialog', { name: 'Move 2 notes to your Unfiled?' });
	await expect(ask).toContainText('Everyone else in House loses these notes.');
	await axe(page);
	await ask.getByRole('button', { name: 'Cancel' }).click();
	await expect(ask).toHaveCount(0);
	await expect(bar(page)).toContainText('2 selected');
	expect(await at(page, ws, house)).toHaveLength(2);
	await bar(page).getByRole('button', { name: 'Move to…' }).click();
	await moveTo(page).getByRole('option', { name: 'Unfiled' }).click();
	await ask.getByRole('button', { name: 'Move them' }).click();
	await expect.poll(() => at(page, ws, null)).toEqual(['Plants', 'Seeds']);
	expect(await at(mate.page, ws, null)).toEqual([]);
	expect(await at(mate.page, ws, house)).toEqual([]);
});

test('someone who only reads has nothing to pick with', async ({ browser }) => {
	const owner = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ines');
	const guest = await newMember(owner.page, () => browser.newContext(SIGNED_OUT), 'Gwen', 'guest');
	const ws = guest.notebook.id;
	const { id } = await makeSubnotebook(owner.page, ws, { name: 'Garden' }, [{ title: 'Beds' }]);
	const me = (await apiCall(guest.page, 'GET', '/me')).body.id as string;
	const shared = await apiCall(
		owner.page,
		'PUT',
		`/notebooks/${ws}/subnotebooks/${id}/people/${me}`,
		{ role: 'reader' }
	);
	expect(shared.status).toBeLessThan(300);
	await guest.page.goto(`/subnotebooks/${id}?ws=${ws}`);
	await expect(row(guest.page, 'Beds')).toBeVisible();
	await expect(pane(guest.page).locator('input[type="checkbox"]')).toHaveCount(0);
	await expect(pane(guest.page).getByRole('button', { name: 'Select notes' })).toHaveCount(0);
	await expect(row(guest.page, 'Beds')).not.toHaveAttribute('aria-checked');
});

test('the words just typed in the open note go with it when it is moved with another', async ({
	browser,
	isMobile
}) => {
	test.skip(isMobile, 'an open note has the whole screen of a phone');
	const { page, ws, house, ids } = await garden(browser);
	await page.goto(noteAt(ws, ids.Plants!));
	await row(page, 'Plants').hover();
	await box(page, 'Plants').click();
	await row(page, 'Seeds').click({ modifiers: ['Shift'] });
	await noteText(page).click();
	await page.keyboard.type('Leeks');
	await bar(page).getByRole('button', { name: 'Move to…' }).click();
	await page.keyboard.type('house');
	await page.keyboard.press('Enter');
	await expect.poll(() => at(page, ws, house)).toEqual(['Plants', 'Seeds']);
	await expect
		.poll(async () => (await notes(page, ws)).find((n) => n.id === ids.Plants)?.body)
		.toBe('Leeks');
	await expect(page).not.toHaveURL(/note=/);
	// Undo has it open again.
	await toast(page, 'Moved 2 notes').getByRole('button', { name: 'Undo' }).click();
	await expect(noteText(page)).toHaveText('Leeks');
});

test('a note picked in one tab and gone in another is picked no more', async ({ browser }) => {
	const { page, context, ws, garden: place } = await unfiled(browser);
	const other = await context.newPage();
	await other.goto(`/unfiled?ws=${ws}`);
	await box(page, 'Gutter').click();
	await box(page, 'Keys').click();
	await box(other, 'Keys').click();
	await bar(other).getByRole('button', { name: 'Move to…' }).click();
	await moveTo(other).getByRole('option', { name: 'Garden' }).click();
	await expect(bar(page)).toContainText('1 selected');
	await bar(page).getByRole('button', { name: 'Move to the trash' }).click();
	await expect(toast(page, 'Moved "Gutter" to the trash')).toBeVisible();
	await expect.poll(() => at(page, ws, place)).toEqual(['Keys']);
	await expect.poll(() => at(page, ws, null)).toEqual(['Paint', 'Wifi']);
});

// Dragging to the left pane, which a phone does not have.
test.describe('dragged to the left pane', () => {
	test.skip(({ isMobile }) => isMobile, 'a phone has no left pane; the bar moves notes there');

	const place = (page: Page, name: string) =>
		page.locator('[data-note-place]').filter({ hasText: name });
	const carried = (page: Page) => page.locator('.carried');
	/** Takes a row and holds it over something, without letting go. */
	async function drag(page: Page, title: string, to: ReturnType<typeof place>) {
		const a = (await row(page, title).boundingBox())!;
		const b = (await to.boundingBox())!;
		await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
		await page.mouse.down();
		await page.mouse.move(a.x + a.width / 2 - 20, a.y + a.height / 2, { steps: 3 });
		await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 5 });
	}

	test('one note goes where it is let go, and the place is marked before', async ({ browser }) => {
		const { page, ws, id, house } = await garden(browser);
		await drag(page, 'Plants', place(page, 'House'));
		await expect(carried(page)).toHaveText('Move "Plants" to House');
		await expect(place(page, 'House')).toHaveAttribute('data-landing', 'here');
		// Where it is already is no place to go.
		await expect(place(page, 'Garden')).toHaveAttribute('data-landing', 'no');
		await page.mouse.up();
		await expect(carried(page)).toHaveCount(0);
		await expect(toast(page, 'Moved "Plants" to House')).toBeVisible();
		await expect.poll(() => at(page, ws, house)).toEqual(['Plants']);
		// It was not opened, nor was the subnotebook.
		await expect(page).toHaveURL(new RegExp(`/subnotebooks/${id}`));
		await expect(page).not.toHaveURL(/note=/);
		await toast(page, 'Moved "Plants"').getByRole('button', { name: 'Undo' }).click();
		await expect.poll(() => at(page, ws, id)).toHaveLength(5);

		// Let go on its own place, or by Escape, it stays.
		await drag(page, 'Plants', place(page, 'Garden'));
		await expect(carried(page)).toHaveText('Already in Garden');
		await page.mouse.up();
		await drag(page, 'Plants', place(page, 'House'));
		await page.keyboard.press('Escape');
		await expect(carried(page)).toHaveCount(0);
		await page.mouse.up();
		await synced(page);
		expect(await at(page, ws, id)).toHaveLength(5);
		await expect(page).not.toHaveURL(/note=/);
	});

	test('all those picked go together, with one question and one Undo', async ({ browser }) => {
		const { page, ws, id, ids } = await garden(browser);
		await row(page, 'Beds').hover();
		await box(page, 'Beds').click();
		await box(page, 'North').click();
		await box(page, 'Seeds').click();
		await drag(page, 'Seeds', place(page, 'Unfiled'));
		await expect(carried(page)).toHaveText('Move 3 notes to Unfiled');
		// Escape lets go of them and leaves them picked.
		await page.keyboard.press('Escape');
		await page.mouse.up();
		await expect(bar(page)).toContainText('3 selected');
		await drag(page, 'Seeds', place(page, 'Unfiled'));
		await page.mouse.up();
		await page
			.getByRole('dialog', { name: 'Move 2 notes to your Unfiled?' })
			.getByRole('button', { name: 'Move them' })
			.click();
		await expect.poll(() => at(page, ws, null)).toEqual(['Beds', 'North', 'Seeds', 'South']);
		expect((await notes(page, ws)).find((n) => n.id === ids.North)?.parent_id).toBe(ids.Beds);
		await expect(bar(page)).toHaveCount(0);
		await toast(page, 'Moved 2 notes to Unfiled').getByRole('button', { name: 'Undo' }).click();
		await expect.poll(() => at(page, ws, id)).toHaveLength(5);
	});

	test('from Unfiled, offline, and one not picked goes alone', async ({ browser }) => {
		const { page, context, ws, garden: to } = await unfiled(browser);
		await controlled(page);
		await context.setOffline(true);
		await page.evaluate(() => window.dispatchEvent(new Event('offline')));
		await box(page, 'Gutter').click();
		await box(page, 'Keys').click();
		await drag(page, 'Wifi', place(page, 'Garden'));
		await expect(carried(page)).toHaveText('Move "Wifi" to Garden');
		await page.mouse.up();
		await expect(pane(page).locator('[data-note-row]')).toHaveCount(3);
		// The ones picked still are.
		await expect(bar(page)).toContainText('2 selected');
		await drag(page, 'Gutter', place(page, 'Garden'));
		await expect(carried(page)).toHaveText('Move 2 notes to Garden');
		await page.mouse.up();
		await expect(pane(page).locator('[data-note-row]')).toHaveCount(1);
		await context.setOffline(false);
		await page.evaluate(() => window.dispatchEvent(new Event('online')));
		await expect.poll(() => at(page, ws, to)).toEqual(['Gutter', 'Keys', 'Wifi']);
	});

	test('a quick flick is a drag of the row it began on, in the tree and in Unfiled', async ({
		browser
	}) => {
		const { page, ws, id, house } = await garden(browser);
		const flick = async (title: string, to: string) => {
			const a = (await row(page, title).boundingBox())!;
			const b = (await place(page, to).boundingBox())!;
			await page.mouse.move(a.x + 40, a.y + a.height / 2);
			await page.mouse.down();
			// Heard for the first time over the place itself.
			await page.mouse.move(b.x + 60, b.y + b.height / 2);
			await expect(carried(page)).toHaveText(`Move "${title}" to ${to}`);
			await page.mouse.up();
		};
		await flick('Plants', 'House');
		await expect.poll(() => at(page, ws, house)).toEqual(['Plants']);
		const me = (await apiCall(page, 'GET', '/me')).body.id as string;
		await make(page, ws, 'notes', { unfiled_by: me, title: 'Gutter', sort_key: sortKey(1) });
		await page.goto(`/unfiled?ws=${ws}`);
		await flick('Gutter', 'House');
		await expect.poll(() => at(page, ws, house)).toEqual(['Gutter', 'Plants']);
		expect(await at(page, ws, id)).toHaveLength(4);
	});

	test('a subnotebook they only read takes nothing', async ({ browser }) => {
		const owner = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ines');
		const guest = await newMember(
			owner.page,
			() => browser.newContext(SIGNED_OUT),
			'Gwen',
			'guest'
		);
		const ws = guest.notebook.id;
		const { page } = guest;
		const me = (await apiCall(page, 'GET', '/me')).body.id as string;
		for (const [name, role] of [
			['Garden', 'reader'],
			['House', 'editor']
		]) {
			const { id } = await makeSubnotebook(owner.page, ws, { name });
			const res = await apiCall(
				owner.page,
				'PUT',
				`/notebooks/${ws}/subnotebooks/${id}/people/${me}`,
				{
					role
				}
			);
			expect(res.status).toBeLessThan(300);
		}
		await fill(page, ws, null, ['Gutter']);
		await page.goto(`/unfiled?ws=${ws}`);
		await drag(page, 'Gutter', place(page, 'Garden'));
		await expect(carried(page)).toHaveText("You can't add notes to Garden");
		await expect(place(page, 'Garden')).toHaveAttribute('data-landing', 'no');
		await page.mouse.up();
		await synced(page);
		expect(await at(page, ws, null)).toEqual(['Gutter']);
		await drag(page, 'Gutter', place(page, 'House'));
		await page.mouse.up();
		await expect.poll(() => at(page, ws, null)).toEqual([]);
	});

	test('within the tree a note still goes before, after or into another', async ({ browser }) => {
		const { page, ws, ids } = await garden(browser);
		const parent = async (title: string) =>
			(await notes(page, ws)).find((n) => n.title === title)?.parent_id;
		await drag(page, 'Seeds', row(page, 'Plants'));
		await expect(carried(page)).toHaveText('"Seeds"');
		await page.mouse.up();
		await expect.poll(() => parent('Seeds')).toBe(ids.Plants);
		const top = (await row(page, 'Beds').boundingBox())!;
		const from = (await row(page, 'Plants').boundingBox())!;
		await page.mouse.move(from.x + 90, from.y + from.height / 2);
		await page.mouse.down();
		await page.mouse.move(top.x + 90, top.y + 3, { steps: 6 });
		await page.mouse.up();
		await expect(pane(page).getByRole('treeitem').first()).toHaveAccessibleName('Plants');
	});

	test('the words someone else is writing in it go along', async ({ browser }) => {
		const owner = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ines');
		const mate = await newMember(owner.page, () => browser.newContext(SIGNED_OUT), 'Bo');
		const ws = mate.notebook.id;
		const { page } = owner;
		const from = (await makeSubnotebook(page, ws, { name: 'Garden' })).id;
		const house = (await makeSubnotebook(page, ws, { name: 'House', sort_key: 'a1' })).id;
		const ids = await fill(page, ws, from, ['Beds', 'Plants']);
		await page.goto(`/subnotebooks/${from}?ws=${ws}`);
		await expect(row(page, 'Plants')).toBeVisible();
		await mate.page.goto(noteAt(ws, ids.Plants!));
		await noteText(mate.page).click();
		const words = 'Leeks by the wall, and peas where the leeks were last year.';
		const typing = mate.page.keyboard.type(words, { delay: 25 });
		await drag(page, 'Plants', place(page, 'House'));
		await page.mouse.up();
		await typing;
		await expect(noteText(mate.page)).toBeFocused();
		await expect.poll(() => at(page, ws, house)).toEqual(['Plants']);
		await expect
			.poll(async () => (await notes(page, ws)).find((n) => n.id === ids.Plants)?.body)
			.toBe(words);
	});
});
