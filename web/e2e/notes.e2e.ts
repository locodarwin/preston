// A note in use: the path to it, the list and the panel beside it, their widths,
// the phone's own bar and editing, and two people in one note.
import { expect, test, type Page } from './test';
import { axe } from './axe';
import {
	noteTitle,
	apiCall,
	atHome,
	make,
	makeNote,
	makeSubnotebook,
	newMember,
	openNote,
	OWNER,
	noteAt,
	SIGNED_OUT,
	sortKey
} from './helpers';

test.use({ storageState: OWNER });

/** A notebook of its own, with a subnotebook, so its notes are this test's alone. */
async function seed(page: Page) {
	await page.goto('/');
	const ws: string = (await apiCall(page, 'POST', '/notebooks', { name: `Notes ${Date.now()}` }))
		.body.id;
	const { id: subnotebook } = await makeSubnotebook(page, ws, { name: 'House' });
	return { ws, subnotebook };
}

const list = (page: Page) => page.getByRole('navigation', { name: /^Notes in / });
const tree = (page: Page) => list(page).getByRole('tree', { name: 'Notes' });
const item = (page: Page, name: string) => tree(page).getByRole('treeitem', { name, exact: true });
const body = (page: Page) => page.getByLabel('Note', { exact: true });

/** Makes a note under the one that is open. */
async function noteUnder(page: Page, title: string) {
	await page.getByRole('button', { name: 'More for this note' }).click();
	await page.getByRole('button', { name: 'New note under this one' }).click();
	const making = page.getByRole('dialog', { name: 'New note' });
	await making.getByLabel('Title').fill(title);
	await making.getByRole('button', { name: 'Create note' }).click();
	await expect(noteTitle(page)).toHaveValue(title);
	await expect(item(page, title)).toBeVisible();
	await expect(body(page)).toBeFocused();
}

test.describe('a note and the list beside it', () => {
	test.skip(({ isMobile }) => isMobile, 'phones have their own tests below');

	test('notes go under notes, with the path to each', async ({ page }) => {
		// Room for the whole path beside the toolbar (notetoolbar.e2e.ts tries a short bar).
		await page.setViewportSize({ width: 2000, height: 900 });
		const { ws, subnotebook } = await seed(page);
		await openNote(page, ws, { title: 'Utilities', subnotebook_id: subnotebook });
		await body(page).click();
		await page.keyboard.type('Where to turn things off.');
		await noteUnder(page, 'Water');
		await expect(item(page, 'Water')).toHaveAttribute('aria-level', '2');
		await noteUnder(page, 'Well');
		const path = page.getByRole('navigation', { name: 'Where this note is' });
		await expect(path).toHaveText(/House\s*\/\s*Utilities\s*\/\s*Water\s*\/\s*Well/);

		// It all comes back after a reload, from the server.
		await page.reload();
		await path.getByRole('button', { name: 'Utilities' }).click();
		await expect(body(page)).toContainText('Where to turn things off.');
		await expect
			.poll(async () =>
				(await apiCall(page, 'GET', `/notebooks/${ws}/notes`)).body.items
					.map((p: { title: string }) => p.title)
					.sort()
			)
			.toEqual(['Utilities', 'Water', 'Well']);
		await axe(page);
	});

	test('the list folds away, and a note shows as Markdown and is deleted with undo', async ({
		page
	}) => {
		const { ws, subnotebook } = await seed(page);
		await openNote(page, ws, { title: 'Recipes', subnotebook_id: subnotebook });
		await noteUnder(page, 'Soups');
		await item(page, 'Recipes').click();
		await expect(noteTitle(page)).toHaveValue('Recipes');

		// The list folds away and comes back, from its button or the keys.
		await list(page).getByRole('button', { name: 'Hide the list of notes' }).click();
		await expect(list(page)).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'Show the list of notes' })).toBeFocused();
		await page.keyboard.press('Control+.');
		await expect(tree(page)).toBeVisible();

		// The Markdown view edits the note as Markdown.
		await body(page).click();
		await page.keyboard.type('Weeknight dinners.');
		await page.getByRole('button', { name: 'Markdown' }).click();
		const source = page.getByLabel('Note as Markdown');
		await expect(source).toHaveValue('Weeknight dinners.');
		await source.fill('## Dinners\n\nSheet-pan **chicken**.');
		await page.getByRole('button', { name: 'Markdown' }).click();
		await expect(body(page).getByRole('heading', { name: 'Dinners' })).toBeVisible();
		await expect(body(page).locator('strong')).toHaveText('chicken');

		// Deleting a note takes its notes under it with it; Undo brings both back.
		await page.getByRole('button', { name: 'More for this note' }).click();
		await page.getByRole('button', { name: 'Move to the trash' }).click();
		await expect(
			page.getByText('Moved "Recipes" and 1 note under it to the trash').first()
		).toBeVisible();
		await expect(item(page, 'Recipes')).toHaveCount(0);
		await page.getByRole('button', { name: 'Undo' }).click();
		await expect(item(page, 'Recipes')).toBeVisible();
		await item(page, 'Recipes').focus();
		await page.keyboard.press('ArrowRight');
		await expect(item(page, 'Soups')).toBeVisible();
	});

	test('a deleted note waits in the trash with its notes under it', async ({ page }) => {
		const { ws, subnotebook } = await seed(page);
		const plans = await openNote(page, ws, { title: 'Old plans', subnotebook_id: subnotebook });
		await noteUnder(page, 'Older plans');
		await item(page, 'Old plans').click();
		await page.getByRole('button', { name: 'More for this note' }).click();
		await page.getByRole('button', { name: 'Move to the trash' }).click();
		await expect(item(page, 'Old plans')).toHaveCount(0);

		await page.goto('/trash');
		const deleted = page.getByRole('list', { name: 'Deleted items' });
		await expect(deleted).toContainText('Old plans');
		await expect(deleted).not.toContainText('Older plans');
		await deleted
			.getByRole('listitem')
			.filter({ hasText: 'Old plans' })
			.getByRole('button', { name: 'Restore' })
			.click();
		await expect(page.getByText('Restored Old plans')).toBeVisible();
		await page.goto(noteAt(ws, plans));
		await item(page, 'Old plans').focus();
		await page.keyboard.press('ArrowRight');
		await expect(item(page, 'Older plans')).toBeVisible();
	});
});

test('on a phone a note is found by its title once there are many', async ({ page, isMobile }) => {
	test.skip(!isMobile);
	const { ws, subnotebook } = await seed(page);
	const pantry = await make(page, ws, 'notes', { subnotebook_id: subnotebook, title: 'Pantry' });
	const foods = ['Apples', 'Bread', 'Cheese', 'Dates', 'Eggs', 'Figs', 'Grapes', 'Honey'];
	for (const [i, title] of foods.entries())
		await make(page, ws, 'notes', {
			subnotebook_id: subnotebook,
			parent_id: pantry,
			title,
			sort_key: sortKey(i)
		});
	await page.goto(`/subnotebooks/${subnotebook}?ws=${ws}`);
	await expect(item(page, 'Pantry')).toBeVisible();
	await list(page).getByRole('searchbox', { name: 'Find a note' }).fill('ee');
	const found = list(page).getByRole('list', { name: 'Notes found' });
	await expect(found.getByRole('button')).toHaveText([/^Cheese\s*in Pantry$/]);
	await axe(page);
	await found.getByRole('button', { name: /^Cheese/ }).click();
	await expect(list(page)).toHaveCount(0);
	await expect(noteTitle(page)).toHaveValue('Cheese');
	await page.getByRole('button', { name: 'Show the list of notes' }).click();
	await expect(list(page)).toBeVisible();
});

test('on a phone the bar is one row, with Lock and Markdown in More', async ({
	page,
	isMobile
}) => {
	test.skip(!isMobile);
	const { ws, subnotebook } = await seed(page);
	await openNote(page, ws, { title: 'Pantry', subnotebook_id: subnotebook });
	const bar = page.locator('.leaf .bar');
	expect((await bar.boundingBox())!.height).toBeLessThan(60);
	await expect(bar.getByRole('button', { name: 'Lock this note' })).toHaveCount(0);
	await expect(bar.getByRole('button', { name: 'Markdown' })).toHaveCount(0);
	const more = page.getByRole('menu', { name: 'Pantry, note actions' });
	const choose = async (name: string) => {
		await page.getByRole('button', { name: 'More for this note' }).click();
		await more.getByRole('menuitem', { name, exact: true }).click();
	};
	await page.getByRole('button', { name: 'More for this note' }).click();
	await expect(more.getByRole('menuitem', { name: 'Lock note' })).toBeVisible();
	await axe(page);
	await more.getByRole('menuitem', { name: 'Edit as Markdown' }).click();
	await expect(page.getByLabel('Note as Markdown')).toBeVisible();
	await choose('Show formatted');
	await expect(body(page)).toBeVisible();
	await choose('Lock note');
	await expect(page.getByText(/^Locked by /)).toBeVisible();
	await choose('Unlock note');
	await expect(page.getByText(/^Locked by /)).toHaveCount(0);
});

test('on a phone a note being edited has the whole screen until Done', async ({
	page,
	isMobile
}) => {
	test.skip(!isMobile);
	const { ws, subnotebook } = await seed(page);
	await openNote(page, ws, { title: 'Pantry', subnotebook_id: subnotebook });
	const tabs = page.getByRole('navigation', { name: 'Main' });
	const parts = page.getByRole('navigation', { name: 'Parts of this subnotebook' });
	await expect(tabs).toBeVisible();
	// The subnotebook's tabs are over its list, not over a note.
	await expect(parts).toHaveCount(0);
	await body(page).tap();
	await expect(page.getByRole('button', { name: 'Done' })).toBeVisible();
	await expect(tabs).toHaveCount(0);
	await expect(page.getByRole('toolbar', { name: 'Format and insert' })).toBeVisible();
	const shown = (await page.locator('.leaf').boundingBox())!;
	expect(shown.y).toBe(0);
	await page.keyboard.type('Pears');
	await axe(page);
	await page.getByRole('button', { name: 'Done' }).tap();
	await expect(tabs).toBeVisible();
	await expect(page.getByRole('button', { name: 'Done' })).toHaveCount(0);
	await expect(page.getByRole('toolbar', { name: 'Format and insert' })).toBeHidden();
	await expect(body(page)).toContainText('Pears');
	await page.getByRole('button', { name: 'Show the list of notes' }).tap();
	await expect(parts).toBeVisible();
});

test('the note and the list of notes can be made wider, and stay that way', async ({
	page,
	isMobile
}) => {
	test.skip(isMobile, 'A phone uses all of its width.');
	await page.setViewportSize({ width: 1700, height: 900 });
	const { ws, subnotebook } = await seed(page);
	await openNote(page, ws, { subnotebook_id: subnotebook });
	const doc = page.locator('#note-note');
	const pages = page.locator('#place-notes');
	await expect(doc).toBeVisible();
	const width = async (at: typeof doc) => Math.round((await at.boundingBox())!.width);
	expect(await width(doc)).toBe(760);
	expect(await width(pages)).toBe(240);

	// By keyboard, then by dragging.
	const edge = page.getByRole('separator', { name: 'Resize the note' });
	await edge.focus();
	await page.keyboard.press('Shift+ArrowRight');
	expect(await width(doc)).toBe(760 + 64);
	const box = (await edge.boundingBox())!;
	await page.mouse.move(box.x + box.width / 2, box.y + 100);
	await page.mouse.down();
	await page.mouse.move(box.x + box.width / 2 + 100, box.y + 100, { steps: 4 });
	await page.mouse.up();
	expect(await width(doc)).toBe(760 + 64 + 100);

	const list = page.getByRole('separator', { name: 'Resize the list of notes' });
	await list.focus();
	await page.keyboard.press('ArrowRight');
	expect(await width(pages)).toBe(240 + 16);

	// End goes as wide as leaves the panel beside it its room, and no further,
	// once the note has measured the room the wider list leaves it.
	const leaf = (await page.locator('.leaf').boundingBox())!;
	await expect(edge).toHaveAttribute('aria-valuemax', String(Math.round(leaf.width) - 200));
	await edge.focus();
	await page.keyboard.press('End');
	const wide = (await doc.boundingBox())!;
	expect(wide.x + wide.width).toBeLessThanOrEqual(leaf.x + leaf.width - 200 + 1);
	expect(wide.width).toBeGreaterThan(750);
	await expect(page.getByRole('group', { name: 'Beside the note' })).toBeVisible();
	await axe(page);

	// This device remembers.
	const remembered = await width(doc);
	await page.reload();
	await expect(doc).toBeVisible();
	await expect.poll(() => width(doc)).toBe(remembered);
	expect(await width(pages)).toBe(240 + 16);
});

/** A note long enough to scroll, with headings far apart. */
async function longPage(page: Page) {
	await page.setViewportSize({ width: 1500, height: 800 });
	await body(page).click();
	await page.keyboard.type('## Beds\n');
	for (let i = 0; i < 40; i++) await page.keyboard.type(`Row ${i}\n`);
	await page.keyboard.type('### South fence\n');
	for (let i = 0; i < 40; i++) await page.keyboard.type(`Row ${i}\n`);
	await page.keyboard.type('## Harvest\nThe end.');
}

test("the note's grip stays on screen, shows the width, and goes back", async ({
	page,
	isMobile
}) => {
	test.skip(isMobile, 'A phone uses all of its width.');
	test.slow();
	const { ws, subnotebook } = await seed(page);
	await openNote(page, ws, { subnotebook_id: subnotebook });
	await longPage(page);
	const doc = page.locator('#note-note');
	const edge = page.getByRole('separator', { name: 'Resize the note' });
	const grip = edge.locator('.mark');
	const leaf = page.locator('.leaf');

	// In the note's corner on screen, wherever the note has scrolled to.
	for (const to of [0, 500]) {
		await leaf.evaluate((el, top) => el.scrollTo({ top }), to);
		await expect(grip).toBeVisible();
		const at = (await grip.boundingBox())!;
		const shown = (await leaf.boundingBox())!;
		const note_ = (await doc.boundingBox())!;
		expect(at.y + at.height).toBeLessThanOrEqual(shown.y + shown.height);
		expect(at.y + at.height).toBeGreaterThan(shown.y + shown.height - 12);
		expect(Math.abs(at.x + at.width - (note_.x + note_.width))).toBeLessThan(4);
	}

	const at = (await grip.boundingBox())!;
	await page.mouse.move(at.x + 14, at.y + 14);
	await page.mouse.down();
	await page.mouse.move(at.x + 54, at.y + 14, { steps: 3 });
	await expect(edge.getByText('800 px')).toBeVisible();
	await page.mouse.up();
	await expect(edge.getByText('800 px')).toBeHidden();
	expect(Math.round((await doc.boundingBox())!.width)).toBe(800);

	await edge.dblclick();
	await expect.poll(async () => Math.round((await doc.boundingBox())!.width)).toBe(760);
	await edge.focus();
	await page.keyboard.press('ArrowRight');
	await page.keyboard.press('Enter');
	await expect.poll(async () => Math.round((await doc.boundingBox())!.width)).toBe(760);
});

test('the panel beside a note shows its contents or the notes', async ({ page, isMobile }) => {
	test.skip(isMobile, 'A phone has no room beside the note.');
	test.slow();
	const { ws, subnotebook } = await seed(page);
	await page.setViewportSize({ width: 1500, height: 800 });
	await openNote(page, ws, { subnotebook_id: subnotebook });
	const side = page.getByRole('group', { name: 'Beside the note' });
	await expect(side.getByText('Headings in this note will show here.')).toBeVisible();

	// The headings follow what is typed.
	await longPage(page);
	const contents = side.getByRole('navigation', { name: 'Contents' });
	const entry = (name: string) => contents.getByRole('button', { name, exact: true });
	await expect(contents.getByRole('button')).toHaveText(['Beds', 'South fence', 'Harvest']);

	// A deeper heading goes further in.
	const left = async (name: string) =>
		entry(name).evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft));
	expect(await left('South fence')).toBeGreaterThan(await left('Beds'));

	// Going to one brings it into view below the bar, and marks it.
	await entry('South fence').click();
	const heading = page.locator('.doc-body h3', { hasText: 'South fence' });
	await expect(heading).toBeInViewport();
	const bar = (await page.locator('.leaf .bar').boundingBox())!;
	expect((await heading.boundingBox())!.y).toBeGreaterThanOrEqual(bar.y + bar.height);
	await expect(entry('South fence')).toHaveAttribute('aria-current', 'location');
	await axe(page);

	// The panel stays on screen as the note scrolls.
	await expect(side).toBeInViewport();

	// Markdown has no headings to go to.
	await page.getByRole('button', { name: 'Markdown' }).click();
	await expect(side.getByText('when the note is not showing Markdown')).toBeVisible();
	await page.getByRole('button', { name: 'Markdown' }).click();
	await expect(contents).toBeVisible();

	// Or the notes, the same as on the left, and this device remembers.
	await side.getByRole('button', { name: 'Notes', exact: true }).click();
	await expect(side.getByRole('button', { name: 'Notes', exact: true })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	await expect(side.getByRole('tree', { name: 'Notes' })).toBeVisible();
	await axe(page);
	await page.reload();
	await expect(side.getByRole('tree', { name: 'Notes' })).toBeVisible();

	// Dragged as wide as it goes, the note leaves the panel its room.
	const edge = page.getByRole('separator', { name: 'Resize the note' });
	await edge.focus();
	await page.keyboard.press('End');
	await expect(side).toBeVisible();
	await page.keyboard.press('Enter');
	await expect(side).toBeVisible();
});

test('a note that fits does not scroll, and marks no heading as being read', async ({
	page,
	isMobile
}) => {
	test.skip(isMobile, 'A phone has no room beside the note.');
	const { ws, subnotebook } = await seed(page);
	await page.setViewportSize({ width: 1500, height: 900 });
	await openNote(page, ws, { subnotebook_id: subnotebook });
	await body(page).click();
	await page.keyboard.type('## Only heading\nA short page.');
	const contents = page.getByRole('navigation', { name: 'Contents' });
	await expect(contents.getByRole('button', { name: 'Only heading' })).toBeVisible();
	const leaf = page.locator('.leaf');
	expect(await leaf.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
	await expect(contents.locator('[aria-current]')).toHaveCount(0);
});

test('hiding the panel gives the note all the room, with no edge to drag', async ({
	page,
	isMobile
}) => {
	test.skip(isMobile, 'A phone has no room beside the note.');
	const { ws, subnotebook } = await seed(page);
	await page.setViewportSize({ width: 1500, height: 800 });
	await openNote(page, ws, { subnotebook_id: subnotebook });
	const doc = page.locator('#note-note');
	const leaf = page.locator('.leaf');
	const side = page.getByRole('group', { name: 'Beside the note' });
	const hide = page.getByRole('button', { name: 'Hide contents and notes' });
	const show = page.getByRole('button', { name: 'Show contents and notes' });
	const edge = page.getByRole('separator', { name: 'Resize the note' });
	const widths = async () => ({
		doc: Math.round((await doc.boundingBox())!.width),
		room: await leaf.evaluate((el) => el.clientWidth)
	});

	await expect(side).toBeVisible();
	await expect(show).toHaveCount(0);
	expect((await widths()).doc).toBe(760);

	// Hidden, the note has all the room, and focus stays on the button that moved.
	await hide.click();
	await expect(side).toBeHidden();
	await expect(show).toBeFocused();
	let now = await widths();
	expect(now.doc).toBe(now.room);
	await expect(edge).toHaveCount(0);
	await axe(page);

	// Folding the list of notes too gives it more.
	const before = now.room;
	await page.getByRole('button', { name: 'Hide the list of notes' }).first().click();
	await expect.poll(async () => (await widths()).room).toBeGreaterThan(before);
	const fills = async () => {
		const { doc, room } = await widths();
		return doc === room;
	};
	await expect.poll(fills).toBe(true);
	await page.getByRole('button', { name: 'Show the list of notes' }).first().click();

	// This device remembers.
	await page.reload();
	await expect(side).toBeHidden();
	await expect(doc).toBeVisible();
	await expect.poll(fills).toBe(true);
	await expect(edge).toHaveCount(0);

	// Back again, it is the width it had beside the panel, with its edge.
	await show.click();
	await expect(side).toBeVisible();
	await expect(hide).toBeFocused();
	expect((await widths()).doc).toBe(760);
	await expect(edge).toBeVisible();

	// Where the window leaves too little room for both, the note has it all and
	// no edge; showing the panel makes the room.
	await page.setViewportSize({ width: 1300, height: 800 });
	await expect(side).toBeHidden();
	await expect.poll(fills).toBe(true);
	await expect(edge).toHaveCount(0);
	await show.click();
	await expect(side).toBeVisible();
	now = await widths();
	expect(now.room - now.doc).toBeGreaterThanOrEqual(200);
	await expect(edge).toBeVisible();
});

test('two people edit one note: each sees the other, and undo leaves both with the same text', async ({
	page,
	browser,
	isMobile
}) => {
	test.skip(isMobile, 'the editor is the same on a phone');
	const {
		page: dana,
		context,
		notebook
	} = await newMember(page, () => browser.newContext(SIGNED_OUT), 'Dana');
	const id = await makeNote(page, notebook.id, { title: 'Tides', body: 'ab\n\nThe end.' });
	for (const p of [page, dana]) {
		await p.goto(noteAt(notebook.id, id));
		await expect(body(p)).toContainText('The end.');
	}
	const first = body(page).locator('p').first();
	/** A step of its own for undo, which takes what is typed quickly together. */
	const step = async (...keys: string[]) => {
		await page.waitForTimeout(600);
		for (const key of keys) {
			await page.keyboard.press(key);
			// The editor reads a selection made by keys a moment after them.
			await page.waitForTimeout(80);
		}
	};
	await first.click();
	await step('Home', 'ArrowRight', 'd', 'd');
	// The name is drawn beside the cursor, and is no part of the text.
	const name = body(dana).locator('.peer-name');
	await expect(name).toHaveAttribute('data-name', /\w/);
	await expect(name).toHaveText('');
	await expect(first).toHaveText('addb');

	await step('Home', 'Shift+ArrowRight', 'Shift+ArrowRight', 'Shift+ArrowRight', 'Backspace');
	await expect(first).toHaveText('b');
	await step('ControlOrMeta+z');
	await expect(first).toHaveText('addb');
	await step('Home', 'ArrowRight', 'ArrowRight', 'g');
	await expect(first).toHaveText('adgdb');
	await step('Home', 'Shift+ArrowDown', 'Backspace');
	await expect(body(page)).not.toContainText('adgdb');
	await step('ControlOrMeta+z');
	await expect(first).toHaveText('adgdb');
	await expect(body(dana).locator('p').first()).toHaveText('adgdb');

	// A click beside her name leaves what is typed next in the text.
	await body(dana).locator('p').first().click();
	await dana.keyboard.press('End');
	await dana.keyboard.type(' and on');
	await expect(first).toHaveText('adgdb and on');
	await context.close();
});

test('the history has what was typed the moment before it was opened', async ({
	page,
	isMobile
}) => {
	test.skip(isMobile, 'the same history; a phone leaves editing first');
	const { ws, subnotebook } = await seed(page);
	await openNote(page, ws, { title: 'The harbor', subnotebook_id: subnotebook });
	await body(page).click();
	await page.keyboard.type('Two piers.');
	const more = page.getByRole('button', { name: 'More for this note' });
	const history = page.getByRole('dialog', { name: 'History of The harbor' });
	const open = async () => {
		await more.click();
		await page.getByRole('button', { name: 'History' }).click();
	};
	await open();
	await expect(history.getByRole('region')).toContainText('Two piers.');
	await history.getByRole('button', { name: 'Compared with now' }).click();
	await expect(history.getByText('This is how the note reads now.')).toBeVisible();
	await history.getByRole('button', { name: 'Close' }).click();
	await body(page).click();
	await page.keyboard.press('ControlOrMeta+End');
	await page.keyboard.type(' And a light.');
	await open();
	await expect(history.getByRole('region')).toContainText('And a light.');
	await history.getByRole('button', { name: 'Compared with now' }).click();
	await expect(history.getByText('This is how the note reads now.')).toBeVisible();
});

test('a title too long for one line is seen whole, and stays one line of text', async ({
	page
}) => {
	const { ws, subnotebook } = await seed(page);
	const title =
		'What the harbor master said about the storm of the long winter, and what everybody else in the town remembered of it afterward';
	const id = await openNote(page, ws, { title, subnotebook_id: subnotebook });
	const field = noteTitle(page);
	await expect(field).toHaveValue(title);
	const cut = () =>
		field.evaluate((el) => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight]);
	await expect.poll(cut).toEqual([0, 0]);
	const high = (await field.boundingBox())!.height;
	await field.click();
	await field.fill('Storm');
	await expect.poll(async () => (await field.boundingBox())!.height).toBeLessThan(high / 1.8);
	// Pasted from somewhere with lines, it is one all the same. Enter goes on to the text.
	await field.fill('Storm\n of the winter');
	await expect(field).toHaveValue('Storm of the winter');
	await page.keyboard.press('Enter');
	await expect
		.poll(async () => (await apiCall(page, 'GET', `/notebooks/${ws}/notes/${id}`)).body.title)
		.toBe('Storm of the winter');
});

test('the address of a note without a note leads to the notebook', async ({ page }) => {
	await page.goto('/notes');
	await atHome(page);
	await page.goto(`/notes?note=${crypto.randomUUID()}`);
	await expect(page.getByRole('heading', { name: 'Note not found' })).toBeVisible();
});
