// Named drafts of a book: saved, read, compared for the whole book, and put
// back, one scene or all of it.
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { axe } from './axe';
import {
	apiCall,
	controlled,
	headerTool,
	make,
	makeProject,
	newMember,
	newPerson,
	SIGNED_OUT,
	sortKey,
	synced
} from './helpers';

test.afterEach(({ browser }) => Promise.all(browser.contexts().map((c) => c.close())));

/** Someone with a book of two chapters, which has a draft of how it was before it was changed. */
async function aBook(newContext: () => Promise<BrowserContext>) {
	const made = await newPerson(newContext, 'Ines');
	return { ...made, ...(await bookIn(made.page, made.library.id)) };
}
async function bookIn(page: Page, library: string) {
	const { id } = await makeProject(page, library, { name: 'Low Water' });
	const add = (kind: string, n: number, title: string, body = '', parent_id?: string) =>
		make(page, library, 'sections', {
			project_id: id,
			kind,
			title,
			body,
			sort_key: sortKey(n),
			...(parent_id ? { parent_id } : {})
		});
	const c1 = await add('chapter', 0, 'The gate');
	const c2 = await add('chapter', 1, 'The coast');
	const arrival = await add('scene', 0, 'Arrival', 'The ferry came in at six.', c1);
	const morning = await add('scene', 1, 'Morning', 'It was light before she slept.', c1);
	const noon = await add('scene', 0, 'Noon', 'Nobody came down to the water.', c2);
	const at = `/projects/${id}?ws=${library}&section=${arrival}`;
	/** Writes in the book, moves a scene, takes one out and adds one. */
	const change = async () => {
		const path = `/libraries/${library}/sections`;
		const all = [
			await apiCall(page, 'PATCH', `${path}/${arrival}`, { body: 'The ferry came in at nine.' }),
			await apiCall(page, 'PATCH', `${path}/${morning}`, { parent_id: c2, sort_key: sortKey(4) }),
			await apiCall(page, 'PATCH', `${path}/${c1}`, { title: 'The quay' }),
			await apiCall(page, 'DELETE', `${path}/${noon}`)
		];
		for (const r of all) expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
		return add('scene', 5, 'Evening', 'The lamps were lit.', c2);
	};
	return { id, c1, c2, arrival, morning, noon, at, change };
}
const panel = (page: Page) => page.getByRole('complementary', { name: 'History' });
const drafts = (page: Page) => panel(page).getByRole('list', { name: 'Drafts' });
const draft = (page: Page, name: string) =>
	drafts(page).locator('li').filter({ hasText: name }).locator('[data-row]');
const changes = (page: Page) => page.getByRole('list', { name: 'Changed sections' });
const changed = (page: Page, name: string) =>
	changes(page).getByRole('button', { name: new RegExp(`^(\\d+\\. )?${name}`) });
const shown = (page: Page, id: string) => page.locator(`.ms-section[data-id="${id}"] .ms-text`);

async function openDrafts(page: Page) {
	await page.getByRole('button', { name: 'History', exact: true }).click();
	await panel(page).getByRole('tab', { name: 'Drafts' }).click();
}
/** Saves a draft from the history, under the name the dialog has or another. */
async function save(page: Page, want: string, name?: string, note?: string) {
	await panel(page).getByRole('button', { name: 'Save draft' }).click();
	const dialog = page.getByRole('dialog', { name: 'Save draft' });
	await expect(dialog.getByLabel('Name')).toHaveValue(want);
	if (name) await dialog.getByLabel('Name').fill(name);
	if (note) await dialog.getByLabel('Note').fill(note);
	await dialog.getByRole('button', { name: 'Save draft' }).click();
	await expect(dialog).toBeHidden();
	await expect(draft(page, name ?? want)).toBeVisible();
}
/** A phone shows the list and what is chosen in turn. */
const back = async (page: Page, isMobile: boolean) => {
	if (isMobile) await page.getByRole('button', { name: 'Back to history' }).click();
};

test('a draft is saved, and says what changed since, section by section', async ({
	browser,
	isMobile
}) => {
	const { page, at, arrival, change } = await aBook(() => browser.newContext(SIGNED_OUT));
	await page.goto(at);
	await openDrafts(page);
	await axe(page);
	await save(page, 'Draft 1', undefined, 'Before the big move');
	await expect(draft(page, 'Draft 1')).toHaveAccessibleName(/Today · 18 words/);
	await expect(draft(page, 'Draft 1')).toContainText('Before the big move');
	await change();
	await expect(shown(page, arrival)).toHaveText('The ferry came in at nine.');
	await draft(page, 'Draft 1').click();
	await expect(changes(page).getByRole('button')).toHaveCount(5);
	await expect(changed(page, 'The quay')).toContainText('Renamed from “The gate”');
	await expect(changed(page, 'Arrival')).toHaveAccessibleName(/1 words? removed, 1 words? added/);
	await expect(changed(page, 'Morning')).toContainText('Moved');
	await expect(changed(page, 'Noon')).toContainText('Removed');
	await expect(changed(page, 'Evening')).toContainText('Added');
	await expect(page.getByText('7 words removed')).toBeVisible();
	await expect(page.getByText('5 words added')).toBeVisible();
	await axe(page);

	// One of them, word by word, and back to them all.
	await changed(page, 'Arrival').click();
	const words = page.getByRole('region', { name: 'Changes in Arrival' });
	await expect(words.locator('del')).toHaveText(/six/);
	await expect(words.locator('ins')).toHaveText(/nine/);
	await page.getByRole('button', { name: 'All changes' }).click();
	await expect(changes(page)).toBeVisible();
	await back(page, isMobile);

	// The next one has its number, and says how it differs from the last.
	await save(page, 'Draft 2');
	await expect(draft(page, 'Draft 2')).toHaveAccessibleName(/5 added and 7 cut since Draft 1/);
	await draft(page, 'Draft 2').click();
	await expect(page.getByText('Nothing changed.')).toBeVisible();
	await page.getByLabel('Compare with').selectOption({ label: 'Draft 1' });
	await expect(changes(page).getByRole('button')).toHaveCount(5);
	// It is in the scene's own history too.
	await back(page, isMobile);
	await panel(page).getByRole('tab', { name: 'This scene' }).click();
	const mine = panel(page).getByRole('list', { name: 'Versions of Arrival' });
	await expect(mine.getByRole('button', { name: /^Draft 1/ })).toContainText('6 words');
	await mine.getByRole('button', { name: /^Draft 1/ }).click();
	await page.getByRole('button', { name: 'Restore this scene' }).click();
	await expect(shown(page, arrival)).toHaveText('The ferry came in at six.');
});

test('a scene that was removed comes back from a draft', async ({ browser }) => {
	const { page, at, change, noon } = await aBook(() => browser.newContext(SIGNED_OUT));
	await page.goto(at);
	await openDrafts(page);
	await save(page, 'Draft 1');
	await change();
	await expect(shown(page, noon)).toHaveCount(0);
	await draft(page, 'Draft 1').click();
	await changed(page, 'Noon').click();
	await page.getByRole('button', { name: 'Restore', exact: true }).click();
	await expect(shown(page, noon)).toHaveText('Nobody came down to the water.');
	await expect(page.getByText('This section is the same')).toBeHidden();
	await expect(page.getByText('Nothing changed here.')).toBeVisible();
});

test('a draft is read as a book', async ({ browser }) => {
	const { page, at, change } = await aBook(() => browser.newContext(SIGNED_OUT));
	await page.goto(at);
	await openDrafts(page);
	await save(page, 'Draft 1');
	await change();
	await draft(page, 'Draft 1').click();
	await page.getByRole('button', { name: 'Read', exact: true }).click();
	const book = page.getByRole('region', { name: 'Draft 1, to read' });
	await expect(book.getByRole('heading', { name: 'The gate' })).toBeVisible();
	await expect(book.getByRole('article')).toContainText('The ferry came in at six.');
	await expect(book.getByRole('article')).toContainText('Nobody came down to the water.');
	await axe(page);
});

test('the whole book goes back to a draft, once that is confirmed, and forward again', async ({
	browser
}) => {
	const { page, library, at, arrival, morning, noon, change } = await aBook(() =>
		browser.newContext(SIGNED_OUT)
	);
	await page.goto(at);
	await openDrafts(page);
	await save(page, 'Draft 1');
	const evening = await change();
	await expect(shown(page, arrival)).toHaveText('The ferry came in at nine.');
	await draft(page, 'Draft 1').click();
	await page.getByRole('button', { name: 'Restore the book…' }).click();
	const dialog = page.getByRole('dialog', { name: 'Restore Draft 1?' });
	await expect(dialog).toContainText('What was added since then moves to the trash.');
	await expect(dialog).toContainText('The book as it is now is kept as a draft first');
	await axe(page);
	await dialog.getByRole('button', { name: 'Cancel' }).click();
	await expect(shown(page, arrival)).toHaveText('The ferry came in at nine.');
	await page.getByRole('button', { name: 'Restore the book…' }).click();
	await dialog.getByRole('button', { name: 'Restore the book' }).click();
	await expect(shown(page, arrival)).toHaveText('The ferry came in at six.');
	await expect(shown(page, noon)).toHaveText('Nobody came down to the water.');
	await expect(shown(page, evening)).toHaveCount(0);
	await expect(draft(page, 'Before restoring')).toBeVisible();

	// The scene that came back from the trash is in it too, as it was there.
	const list = await apiCall(page, 'GET', `/libraries/${library.id}/drafts`);
	const before = list.body.items.find((d: { automatic: boolean }) => d.automatic).id;
	const held = await apiCall(page, 'GET', `/libraries/${library.id}/drafts/${before}/sections`);
	const trashed = held.body.filter((s: { trashed?: boolean }) => s.trashed);
	expect(trashed.map((s: { id: string }) => s.id)).toEqual([noon]);
	await draft(page, 'Before restoring').click();
	await page.getByRole('button', { name: 'Read', exact: true }).click();
	const book = page.getByRole('region', { name: /Before restoring .*, to read/ });
	await expect(book.getByRole('region', { name: 'In the trash' })).toContainText(
		'Nobody came down to the water.'
	);
	await axe(page);

	await page.getByRole('button', { name: 'Undo restore' }).click();
	await expect(shown(page, arrival)).toHaveText('The ferry came in at nine.');
	await expect(shown(page, evening)).toHaveText('The lamps were lit.');
	await expect(shown(page, noon)).toHaveCount(0);
	await expect(shown(page, morning)).toHaveText('It was light before she slept.');
});

test('a draft gets another name and a note, and goes to the trash and back', async ({
	browser
}) => {
	const { page, at, library } = await aBook(() => browser.newContext(SIGNED_OUT));
	await page.goto(at);
	await openDrafts(page);
	await save(page, 'Draft 1');
	const item = async (from: string, name: string) => {
		await page.getByRole('button', { name: `More for ${from}` }).click();
		await page.getByRole('menuitem', { name, exact: true }).click();
	};
	await item('Draft 1', 'Rename or edit note…');
	const dialog = page.getByRole('dialog', { name: 'Edit draft' });
	await dialog.getByLabel('Name').fill('For Bo');
	await dialog.getByLabel('Note').fill('Read this one');
	await dialog.getByRole('button', { name: 'Save' }).click();
	await expect(draft(page, 'For Bo')).toContainText('Read this one');
	await item('For Bo', 'Move to the trash');
	await expect(panel(page).getByText('A draft keeps the whole book')).toBeVisible();
	await page.getByRole('button', { name: 'Undo', exact: true }).click();
	await expect(draft(page, 'For Bo')).toBeVisible();
	await item('For Bo', 'Move to the trash');
	await expect(panel(page).getByText('A draft keeps the whole book')).toBeVisible();
	await synced(page);
	await page.goto(`/trash?ws=${library.id}`);
	const row = page.getByRole('listitem').filter({ hasText: 'For Bo' });
	await expect(row).toContainText('Draft in Low Water');
	await row.getByRole('button', { name: 'Restore' }).click();
	await expect(row).toBeHidden();
	await page.goto(at);
	await openDrafts(page);
	await expect(draft(page, 'For Bo')).toBeVisible();
});

test('the undo keys bring a draft back from the trash, and leave the text alone', async ({
	browser,
	isMobile
}) => {
	test.skip(isMobile, 'a phone has no keys to try');
	const { page, at, arrival } = await aBook(() => browser.newContext(SIGNED_OUT));
	await page.goto(at);
	await shown(page, arrival).click();
	await page.keyboard.press('End');
	await page.keyboard.type(' She had walked the whole night.');
	const typed = 'The ferry came in at six. She had walked the whole night.';
	await openDrafts(page);
	await save(page, 'Draft 1');
	await synced(page);
	await page.getByRole('button', { name: 'More for Draft 1' }).click();
	await page.getByRole('menuitem', { name: 'Move to the trash', exact: true }).click();
	await expect(panel(page).getByText('A draft keeps the whole book')).toBeVisible();
	await page.keyboard.press('ControlOrMeta+z');
	await expect(draft(page, 'Draft 1')).toBeVisible();
	await expect(shown(page, arrival)).toHaveText(typed);
	// Nor the next time, with nothing left to take back.
	await page.keyboard.press('ControlOrMeta+z');
	await page.waitForTimeout(500);
	await expect(shown(page, arrival)).toHaveText(typed);
	await expect(draft(page, 'Draft 1')).toBeVisible();
});

test('what is compared with now keeps up with a co-author', async ({ browser, isMobile }) => {
	test.skip(isMobile, 'the same comparison on a phone');
	const { page } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ines');
	const mate = await newMember(page, () => browser.newContext(SIGNED_OUT), 'Bo');
	const library = mate.library.id;
	const { at, arrival } = await bookIn(page, library);
	await page.goto(at);
	await openDrafts(page);
	await save(page, 'Draft 1');
	await draft(page, 'Draft 1').click();
	await expect(page.getByText('Nothing changed.')).toBeVisible();
	await mate.page.goto(at);
	await expect(shown(mate.page, arrival)).toContainText('six');

	// A word for another as long, and then something else in the library every second.
	await shown(mate.page, arrival).click();
	await mate.page.keyboard.press('End');
	for (let i = 0; i < 4; i++) await mate.page.keyboard.press('Backspace');
	await mate.page.keyboard.type('ten.');
	await expect(shown(page, arrival)).toHaveText('The ferry came in at ten.');
	let on = true;
	const others = (async () => {
		for (let n = 0; on && n < 40; n++) {
			await make(page, library, 'series', { name: `Series ${n}` });
			await page.waitForTimeout(700);
		}
	})();
	await expect(changed(page, 'Arrival')).toHaveAccessibleName(/1 words? removed, 1 words? added/, {
		timeout: 15_000
	});
	// Its own words, opened, catch up too.
	await changed(page, 'Arrival').click();
	const words = page.getByRole('region', { name: 'Changes in Arrival' });
	await expect(words.locator('ins')).toHaveText(/ten/);
	await mate.page.keyboard.type(' Bo saw it.');
	await expect(words.locator('ins').last()).toContainText('Bo saw it', { timeout: 15_000 });
	on = false;
	await others;
});

test('a draft saved offline is kept here, and sent once online', async ({ browser, isMobile }) => {
	const { page, context, at, library } = await aBook(() => browser.newContext(SIGNED_OUT));
	await page.goto(at);
	await openDrafts(page);
	await controlled(page);
	await save(page, 'Draft 1');
	await synced(page);
	const go = async (off: boolean) => {
		await context.setOffline(off);
		await page.evaluate((off) => window.dispatchEvent(new Event(off ? 'offline' : 'online')), off);
	};
	await go(true);
	await save(page, 'Draft 2');
	await expect(panel(page).getByText('Saved on this device.')).toBeVisible();
	await draft(page, 'Draft 2').click();
	await expect(page.getByText('Nothing changed.')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Restore the book…' })).toBeDisabled();
	// A phone has it under what is chosen, and behind that under the list.
	const why = page.getByText('Restoring the book needs a connection.');
	await expect(why.filter({ visible: true })).toHaveCount(1);
	await go(false);
	const names = async () =>
		(await apiCall(page, 'GET', `/libraries/${library.id}/drafts`)).body.items
			.map((d: { name: string }) => d.name)
			.sort();
	await expect.poll(names, { timeout: 20_000 }).toEqual(['Draft 1', 'Draft 2']);
	await back(page, isMobile);
	await expect(drafts(page)).toBeVisible();
	await expect(panel(page).getByText('Saved on this device.')).toHaveCount(0);
});

test('who may do what with drafts', async ({ browser, isMobile }) => {
	test.skip(isMobile, 'the same roles on a phone');
	const owner = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ines');
	const mate = await newMember(owner.page, () => browser.newContext(SIGNED_OUT), 'Bo', 'guest');
	const library = mate.library.id;
	const { id, at } = await bookIn(owner.page, library);
	const me = (await apiCall(mate.page, 'GET', '/me')).body.id as string;
	const as = async (role: string) => {
		const path = `/libraries/${library}/projects/${id}/people/${me}`;
		const res = await apiCall(owner.page, 'PUT', path, { role });
		expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
		await mate.page.goto(at);
		await expect(mate.page.getByRole('heading', { level: 1, name: 'Low Water' })).toBeVisible();
		await synced(mate.page);
	};
	await owner.page.goto(at);
	await openDrafts(owner.page);
	await save(owner.page, 'Draft 1');
	await synced(owner.page);

	await as('co_author');
	await openDrafts(mate.page);
	await mate.page.getByRole('button', { name: 'More for Draft 1' }).click();
	await expect(mate.page.getByRole('menuitem', { name: 'Restore the book…' })).toBeVisible();
	await expect(mate.page.getByRole('menuitem', { name: 'Move to the trash' })).toHaveCount(0);

	await as('editor');
	await openDrafts(mate.page);
	await draft(mate.page, 'Draft 1').click();
	await expect(mate.page.getByText('Nothing changed.')).toBeVisible();
	await expect(mate.page.getByRole('button', { name: 'Save draft' })).toHaveCount(0);
	await expect(mate.page.getByRole('button', { name: 'Restore the book…' })).toHaveCount(0);

	for (const role of ['commenter', 'reader']) {
		await as(role);
		await expect(mate.page.getByRole('button', { name: 'Details', exact: true })).toBeVisible();
		await expect(mate.page.getByRole('button', { name: 'History', exact: true })).toHaveCount(0);
		await headerTool(mate.page, 'More for this project');
		await expect(mate.page.getByRole('menuitem', { name: 'Copy link' })).toBeVisible();
		await expect(mate.page.getByRole('menuitem', { name: 'Save draft…' })).toHaveCount(0);
	}
});
