// Search: every note from this device's own copy, as one types, and opened at what
// was found. What someone may not see is not found, nor counted.
import { expect, test, type Browser, type Page } from './test';
import { axe } from './axe';
import {
	apiCall,
	commandPalette,
	controlled,
	make,
	makeSubnotebook,
	newMember,
	newOwner,
	newPerson,
	noteAt,
	noteText,
	SIGNED_OUT,
	sortKey,
	synced
} from './helpers';

const box = (page: Page) => page.getByRole('dialog', { name: 'Search', exact: true });
const field = (page: Page) => box(page).getByRole('combobox', { name: 'Search the notes' });
const found = (page: Page) => box(page).getByRole('option');
const titles = (page: Page) => found(page).locator('.title');
const marks = (page: Page) => found(page).locator('mark');
const chip = (page: Page, name: RegExp) =>
	box(page).getByRole('group', { name: 'Filters' }).getByRole('button', { name });

/** Opens search as a person does, once the app is there to hear it. */
async function openSearch(page: Page) {
	const tab = page.locator('nav.tabs').getByRole('button', { name: 'Search' });
	await expect(page.getByRole('heading', { level: 1 }).first()).toBeAttached();
	await expect(async () => {
		if (await box(page).isVisible()) return;
		if (await tab.isVisible()) await tab.click({ timeout: 1000 });
		else
			await page
				.getByRole('navigation', { name: 'Main' })
				.getByRole('button', { name: 'Search' })
				.click({ timeout: 1000 });
		await expect(box(page)).toBeVisible({ timeout: 1000 });
	}).toPass();
	await expect(field(page)).toBeFocused();
}
async function search(page: Page, words: string) {
	if (!(await box(page).isVisible())) await openSearch(page);
	await field(page).fill(words);
}

interface Made {
	title: string;
	body?: string;
	tags?: string[];
	aliases?: string[];
}
/** Someone with two subnotebooks of notes: their IDs by title. */
async function shed(browser: Browser, garden: Made[], workshop: Made[] = []) {
	const made = await newPerson(() => browser.newContext(SIGNED_OUT), 'Tess');
	const { page, notebook } = made;
	const ws = notebook.id;
	const ids: Record<string, string> = {};
	const places: Record<string, string> = {};
	for (const [name, notes] of [
		['Garden', garden],
		['Workshop', workshop]
	] as const) {
		places[name] = (
			await makeSubnotebook(page, ws, { name, sort_key: name === 'Garden' ? 'a0' : 'a1' })
		).id;
		for (const [i, n] of notes.entries())
			ids[n.title] = await make(page, ws, 'notes', {
				subnotebook_id: places[name],
				sort_key: sortKey(i),
				...n
			});
	}
	return { ...made, ws, ids, places };
}

test('finds notes by what is in them, and shows where', async ({ browser }) => {
	const { page, ws, ids } = await shed(
		browser,
		[
			{
				title: 'Garden plan',
				body: 'Turn the compost.\n\nMend the **cold** frame. Ask next door.'
			},
			{ title: 'Cold frame, 2024', body: 'The glass is 60 by 45.', tags: ['repairs/glass'] },
			{ title: 'Café', body: 'Nothing about it.', aliases: ['Coffee place'] }
		],
		[{ title: 'Things to borrow', body: 'A frame for the pictures. It is cold there.' }]
	);
	await make(page, ws, 'note-fields', {
		note_id: ids['Café'],
		name: 'Phone',
		kind: 'short_text',
		value: '555 0147',
		sort_key: 'a0'
	});
	await page.goto('/');
	await synced(page);
	await openSearch(page);
	// The newest first before anything is asked.
	await expect(titles(page)).toHaveCount(4);
	await expect(box(page).locator('.count')).toHaveText('4 notes, from this device');

	await search(page, 'COLD fràme');
	await expect(titles(page)).toHaveText(['Cold frame, 2024', /./, /./]);
	const plan = found(page).filter({ hasText: 'Garden plan' });
	await expect(plan.locator('mark')).toHaveText(['cold', 'frame']);
	await expect(plan).toContainText('Mend the cold frame. Ask next door.');
	await expect(plan).toContainText('Garden, today');
	await expect(found(page).first()).toContainText('#repairs/glass');
	await axe(page);

	await search(page, '"cold frame"');
	await expect(titles(page)).toHaveCount(2);
	await search(page, 'cafe');
	await expect(titles(page)).toHaveText(['Café']);
	await search(page, 'coffee');
	await expect(marks(page)).toHaveText(['Coffee']);
	await search(page, '0147');
	await expect(found(page).first()).toContainText('Phone: 555 0147');
	await search(page, '#repairs');
	await expect(titles(page)).toHaveText(['Cold frame, 2024']);
	await search(page, 'cold -glass');
	await expect(titles(page)).toHaveCount(2);
	await search(page, 'nothing at all like it');
	await expect(box(page)).toContainText('No notes found.');
	// Right under the filters, where the first note would be.
	const filters = (await box(page).getByRole('group', { name: 'Filters' }).boundingBox())!;
	const none = (await box(page).getByText('No notes found.').boundingBox())!;
	expect(none.y - filters.y - filters.height).toBeLessThan(40);
	await axe(page);
	await page.keyboard.press('Escape');
	await expect(box(page)).toBeHidden();
	// It goes on from there, with the words picked so that typing begins anew.
	await openSearch(page);
	await expect(field(page)).toHaveValue('nothing at all like it');
	await page.keyboard.type('coffee');
	await expect(titles(page)).toHaveText(['Café']);
});

test('opens a note at what was found, in a closed fold too', async ({ browser }) => {
	const filler = Array.from({ length: 60 }, (_, i) => `Line ${i} says nothing much.`).join('\n\n');
	const { page, ids, ws } = await shed(browser, [
		{
			title: 'Long',
			body: `${filler}\n\nThe quick **wal**nut here.\n\n${filler}\n\n<details>\n<summary>More</summary>\n\nA hidden pomegranate.\n\n</details>`
		},
		{ title: 'Short', body: 'Only this.' }
	]);
	await page.goto(noteAt(ws, ids.Short!));
	await expect(noteText(page)).toBeVisible();
	await search(page, 'walnut');
	await expect(titles(page)).toHaveText(['Long']);
	await page.keyboard.press('Enter');
	await expect(box(page)).toBeHidden();
	const line = noteText(page).getByText('walnut here');
	await expect(line).toBeInViewport();
	const marked = () =>
		page.evaluate(() => [...(CSS.highlights.get('found-words') ?? [])].map((r) => String(r)));
	expect(await marked()).toEqual(['walnut']);
	// The text is as it was, and the mark goes with the next press.
	await expect(noteText(page).locator('strong')).toHaveText('wal');
	await noteText(page).getByText('walnut here').click();
	expect(await marked()).toEqual([]);

	// In the note that is open already.
	await page.evaluate(() => (document.activeElement as HTMLElement).blur());
	await search(page, 'pomegranate');
	await expect(titles(page)).toHaveText(['Long']);
	await found(page).first().click();
	await expect(noteText(page).getByText('A hidden pomegranate')).toBeInViewport();
	expect(await marked()).toEqual(['pomegranate']);
});

test('goes to what was found in a block of code and in a wide table, and keeps its mark', async ({
	browser
}) => {
	const filler = Array.from({ length: 60 }, (_, i) => `Line ${i} says nothing much.`).join('\n\n');
	const wide = Array.from({ length: 14 }, (_, i) => `Column number ${i}`);
	const { page, context, ids, ws } = await shed(browser, [
		{
			title: 'Long',
			body: `${filler}\n\n\`\`\`\nlet zebra = 1;\n${'x = x + 1; '.repeat(40)}okapi();\n\`\`\`\n\n${filler}\n\n| ${wide.join(' | ')} | quagga |\n|${' --- |'.repeat(15)}\n|${' a |'.repeat(15)}\n\n${filler}\n\nThe zzyqx sat there.`
		},
		{ title: 'Short', body: 'Only this.' }
	]);
	await page.goto(noteAt(ws, ids.Short!));
	await expect(noteText(page)).toBeVisible();
	const marked = () =>
		page.evaluate(() => [...(CSS.highlights.get('found-words') ?? [])].map((r) => String(r)));
	/** Whether it is on the screen, and in sight in all that it is in. */
	const isSeen = () =>
		page.evaluate(() => {
			const [range] = [...(CSS.highlights.get('found-words') ?? [])] as Range[];
			const words = range?.getBoundingClientRect();
			if (!words?.height || words.top < 0 || words.bottom > innerHeight) return false;
			for (let box = range!.startContainer.parentElement; box; box = box.parentElement) {
				const { left, right } = box.getBoundingClientRect();
				if (getComputedStyle(box).overflowX === 'visible') continue;
				if (words.left < left - 1 || words.right > right + 1) return false;
			}
			return words.left >= 0 && words.right <= innerWidth;
		});
	for (const word of ['zebra', 'okapi', 'quagga', 'zzyqx']) {
		await page.evaluate(() => (document.activeElement as HTMLElement).blur());
		await search(page, word);
		await expect(titles(page)).toHaveText(['Long']);
		await page.keyboard.press('Enter');
		await expect.poll(marked).toEqual([word]);
		await expect.poll(isSeen, word).toBe(true);
	}
	// The spell checker finds fault with the word, and someone writes in another line.
	await expect(noteText(page).locator('.misspelled', { hasText: 'zzyqx' })).toBeAttached();
	expect(await marked()).toEqual(['zzyqx']);
	const other = await context.newPage();
	await other.goto(noteAt(ws, ids.Long!));
	await noteText(other).getByText('Line 0 says').first().click();
	await other.keyboard.press('End');
	await other.keyboard.type(' But this.');
	await expect(noteText(page)).toContainText('nothing much. But this.');
	expect(await marked()).toEqual(['zzyqx']);
	expect(await isSeen()).toBe(true);
});

test('narrows down by subnotebook, tag, date and person, picked or written', async ({
	browser
}) => {
	const { page } = await shed(
		browser,
		[
			{ title: 'Seeds', body: 'Order by June.', tags: ['plan/spring'] },
			{ title: 'Beds', body: 'Dig by June.' }
		],
		[{ title: 'Saw', body: 'Sharpen by June.', tags: ['plan'] }]
	);
	await page.goto('/');
	await synced(page);
	await search(page, 'june');
	await expect(titles(page)).toHaveCount(3);

	await chip(page, /^Any subnotebook$/).click();
	const choose = page.getByRole('dialog', { name: 'Subnotebook', exact: true });
	await expect(choose.getByRole('option')).toHaveText([
		/Any subnotebook/,
		/Unfiled/,
		/Garden/,
		/Workshop/
	]);
	await axe(page);
	await page.keyboard.type('gar');
	await page.keyboard.press('Enter');
	await expect(choose).toBeHidden();
	await expect(chip(page, /^Subnotebook: Garden$/)).toBeFocused();
	await expect(titles(page)).toHaveCount(2);

	await chip(page, /^Tag$/).click();
	const tags = page.getByRole('dialog', { name: 'Tag', exact: true });
	await tags.getByRole('option', { name: '#plan', exact: true }).click();
	await expect(titles(page)).toHaveText(['Seeds']);
	await chip(page, /Garden/).click();
	await choose.getByRole('option', { name: 'Any subnotebook' }).click();
	await expect(titles(page)).toHaveCount(2);
	// Escape leaves the choosing, not search.
	await chip(page, /plan/).click();
	await page.keyboard.press('Escape');
	await expect(tags).toBeHidden();
	await expect(box(page)).toBeVisible();

	await chip(page, /^Person$/).click();
	const people = page.getByRole('dialog', { name: 'Person', exact: true });
	await expect(people.getByRole('option')).toHaveText([/Anyone/, /Tess/]);
	await people.getByRole('option', { name: 'Tess' }).click();
	await expect(titles(page)).toHaveCount(2);

	await chip(page, /^Date$/).click();
	const date = page.getByRole('dialog', { name: 'Date', exact: true });
	await date.getByRole('radio', { name: 'This week' }).check();
	await expect(chip(page, /Date: Changed this week/)).toBeAttached();
	await expect(titles(page)).toHaveCount(2);
	await date.getByText('Made', { exact: true }).click();
	await expect(chip(page, /Date: Made this week/)).toBeAttached();
	await date.getByRole('radio', { name: 'From one day to another' }).check();
	await date.getByLabel('From', { exact: true }).fill('2020-01-01');
	await date.getByLabel('To', { exact: true }).fill('2020-01-31');
	await axe(page);
	await date.getByRole('button', { name: 'Done' }).click();
	await expect(titles(page)).toHaveCount(0);

	await box(page).getByRole('button', { name: 'Clear' }).click();
	await expect(field(page)).toBeFocused();
	await expect(titles(page)).toHaveCount(3);

	for (const [typed, want] of [
		['june in:garden', 2],
		['june tag:plan', 2],
		['-tag:plan', 1],
		['by:tess', 3],
		['by:me -in:garden', 1],
		['before:2020-01-01', 0],
		['after:2020-01-01', 3],
		['in:nowhere', 0]
	] as const) {
		await search(page, typed);
		await expect(titles(page), typed).toHaveCount(want);
	}
});

test('works offline, and finds what was typed there before the server has it', async ({
	browser
}) => {
	const { page, context, ws, ids } = await shed(browser, [{ title: 'Log', body: 'Began.' }]);
	await page.goto(noteAt(ws, ids.Log!));
	await expect(noteText(page)).toBeVisible();
	await controlled(page);
	await synced(page);
	await context.setOffline(true);
	await noteText(page).click();
	await page.keyboard.press('ControlOrMeta+End');
	await page.keyboard.type(' The heron came back.');
	await page.evaluate(() => (document.activeElement as HTMLElement).blur());
	await search(page, 'heron');
	await expect(titles(page)).toHaveText(['Log']);
	await expect(found(page).first()).toContainText('Began. The heron came back.');
	await context.setOffline(false);
});

test('finds nothing that went out of sight, at once', async ({ browser }) => {
	const owner = await newOwner(browser, 'Ada');
	const ada = owner.page;
	const { page: ben, notebook } = await newMember(ada, () => browser.newContext(SIGNED_OUT), 'Ben');
	const ws = notebook.id;
	const place = (await makeSubnotebook(ada, ws, { name: 'Shared' })).id;
	const note = (title: string) =>
		make(ada, ws, 'notes', { subnotebook_id: place, sort_key: 'a0', title, body: 'The wren.' });
	const moved = await note('Moved');
	await note('Stays');
	const mine = await make(ada, ws, 'notes', {
		subnotebook_id: null,
		sort_key: 'a0',
		title: 'Her own',
		body: 'The wren.'
	});
	expect(mine).toBeTruthy();
	await ben.goto(`/?ws=${ws}`);
	await synced(ben);
	await search(ben, 'wren');
	await expect(titles(ben)).toHaveCount(2);
	await expect(box(ben).locator('.count')).toHaveText('2 notes, from this device');
	// While he looks at it.
	const res = await apiCall(ada, 'PATCH', `/notebooks/${ws}/notes/${moved}`, {
		subnotebook_id: null
	});
	expect(res.status).toBe(200);
	await expect(titles(ben)).toHaveText(['Stays']);
	await expect(box(ben).locator('.count')).toHaveText('1 note, from this device');
	await search(ben, 'moved');
	await expect(titles(ben)).toHaveCount(0);
	await ben.keyboard.press('Escape');
	await openSearch(ben);
	await search(ben, 'wren');
	await expect(titles(ben)).toHaveText(['Stays']);
	// Who made it is offered only for notes he sees.
	await chip(ben, /^Person$/).click();
	await expect(ben.getByRole('dialog', { name: 'Person' }).getByRole('option')).toHaveText([
		/Anyone/,
		/Ada/
	]);
});

test('the palette hands its words over', async ({ browser, isMobile }) => {
	const { page } = await shed(browser, [{ title: 'Seeds', body: 'A trowel by the door.' }]);
	await page.goto('/');
	await synced(page);
	const palette = await commandPalette(page, isMobile);
	await palette.getByRole('combobox').fill('trowel door');
	await palette.getByRole('option', { name: 'Search the notes for “trowel door”' }).click();
	await expect(palette).toBeHidden();
	await expect(field(page)).toHaveValue('trowel door');
	await expect(marks(page)).toHaveText(['trowel', 'door']);
});

test('is one key away, and is worked by keys alone', async ({ browser, isMobile }) => {
	test.skip(isMobile, 'a phone has no keys');
	const { page } = await shed(browser, [{ title: 'One' }, { title: 'Two' }, { title: 'Three' }]);
	await page.goto('/');
	await synced(page);
	await page.keyboard.press('/');
	await expect(field(page)).toBeFocused();
	await expect(titles(page)).toHaveCount(3);
	const second = await titles(page).nth(1).textContent();
	await page.keyboard.press('ArrowDown');
	await expect(found(page).nth(1)).toHaveAttribute('aria-selected', 'true');
	await expect(field(page)).toHaveAttribute(
		'aria-activedescendant',
		(await found(page).nth(1).getAttribute('id'))!
	);
	await page.keyboard.press('Enter');
	await expect(page.locator('.leaf').getByRole('textbox', { name: 'Title' })).toHaveValue(second!);
	await page.keyboard.press('/');
	await page.keyboard.press('ControlOrMeta+k');
	await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
	await expect(box(page)).toBeHidden();
});

test('fills a phone, with everything in reach of a thumb', async ({ browser, isMobile }) => {
	test.skip(!isMobile, 'phone only');
	const { page } = await shed(browser, [
		{ title: 'Seeds', body: 'A trowel.', tags: ['plan', 'spring'] }
	]);
	await page.goto('/');
	await synced(page);
	await openSearch(page);
	const size = await box(page).boundingBox();
	expect(size?.height).toBe(page.viewportSize()!.height);
	await search(page, 'trowel');
	await expect(found(page).first()).toContainText('#plan #spring');
	for (const b of await box(page).getByRole('button').all()) {
		const { height, width } = (await b.boundingBox())!;
		expect(Math.min(height, width), (await b.textContent())!).toBeGreaterThanOrEqual(44);
	}
	await axe(page);
	await box(page).getByRole('button', { name: 'Commands' }).click();
	await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
});

for (const look of ['Standard dark', 'High contrast light', 'Playful dark', 'Lumon dark'])
	test(`can be read in ${look}`, async ({ browser, isMobile }) => {
		const { page } = await shed(browser, [
			{ title: 'Seeds', body: 'A trowel by the door.', tags: ['plan'] }
		]);
		const [, theme, scheme] = /^(.*) (\w+)$/.exec(look)!;
		await page.goto('/');
		await synced(page);
		for (const command of [`Switch to ${scheme}`, `Theme: ${theme}`]) {
			const palette = await commandPalette(page, isMobile);
			await palette.getByRole('combobox').fill(command);
			await palette.getByRole('option', { name: command }).first().click();
			await expect(palette).toBeHidden();
		}
		await expect(page.locator('html')).toHaveAttribute('data-scheme', scheme!);
		if (theme === 'Lumon') await expect(page.locator('html')).toHaveAttribute('data-custom-theme');
		await search(page, 'trowel in:garden');
		await expect(marks(page)).toHaveText(['trowel']);
		await axe(page);
		await chip(page, /^Date$/).click();
		await page.getByRole('radio', { name: 'Today' }).check();
		await axe(page);
	});
