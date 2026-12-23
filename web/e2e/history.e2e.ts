// A scene's earlier versions beside the book: comparing one with the scene
// now, and putting it back, with a co-author writing meanwhile.
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { axe } from './axe';
import {
	apiCall,
	controlled,
	make,
	makeSubnotebook,
	newMember,
	newPerson,
	SIGNED_OUT,
	sortKey,
	synced
} from './helpers';

test.afterEach(({ browser }) => Promise.all(browser.contexts().map((c) => c.close())));

const FIRST = [
	'The ferry came in at six, an hour late.',
	'She counted the lamps along the quay. There were nine.',
	'Nobody had waited for her.'
].join('\n\n');
const SECOND = [
	'The ferry came in at six, two hours late.',
	'She counted the lamps along the quay. There were nine.',
	'Then the rain began.',
	'Nobody had waited for her.'
].join('\n\n');

/** Someone with a book whose first scene has been written twice. */
async function aBook(newContext: () => Promise<BrowserContext>) {
	const made = await newPerson(newContext, 'Ines');
	const { page, notebook } = made;
	const { id } = await makeSubnotebook(page, notebook.id, { name: 'Low Water' });
	const add = (kind: string, n: number, title: string, parent_id?: string) =>
		make(page, notebook.id, 'sections', {
			subnotebook_id: id,
			kind,
			title,
			sort_key: sortKey(n),
			...(parent_id ? { parent_id } : {})
		});
	const chapter = await add('chapter', 0, 'The gate');
	const s1 = await add('scene', 0, 'Arrival', chapter);
	const s2 = await add('scene', 1, 'Morning', chapter);
	const say = async (section: string, body: string) => {
		const path = `/notebooks/${notebook.id}/sections/${section}`;
		const res = await apiCall(page, 'PATCH', path, { body });
		expect(res.status, JSON.stringify(res.body)).toBe(200);
	};
	await say(s1, FIRST);
	await say(s1, SECOND);
	const at = (section = s1) => `/subnotebooks/${id}?ws=${notebook.id}&section=${section}`;
	return { ...made, id, chapter, s1, s2, say, at };
}
/** A section's text, in the page. */
const part = (page: Page, id: string) => page.locator(`.ms-section[data-id="${id}"] .ms-text`);
const lines = (page: Page, id: string) =>
	part(page, id).evaluate((el) => [...el.children].map((p) => p.textContent));
const inBook = (page: Page, id: string, want: string[]) =>
	expect.poll(() => lines(page, id), { timeout: 15_000 }).toEqual(want);

const panel = (page: Page) => page.getByRole('complementary', { name: 'History' });
const versions = (page: Page) => panel(page).locator('[data-row]');
const compared = (page: Page) => page.getByRole('region', { name: /^Changes in / });
async function openHistory(page: Page) {
	await page.getByRole('button', { name: 'History', exact: true }).click();
	await expect(panel(page)).toBeVisible();
}

test('an earlier version is compared with now, put back, and undone', async ({ browser }) => {
	const { page, s1, at } = await aBook(() => browser.newContext(SIGNED_OUT));
	await page.goto(at());
	await inBook(page, s1, SECOND.split('\n\n'));
	await openHistory(page);
	await expect(versions(page)).toHaveCount(2);
	await expect(versions(page).first()).toHaveAccessibleName(/Now.*Ines · 28 words/);
	await expect(versions(page).nth(1)).toHaveAccessibleName(/Today, .*Ines · 24 words/);
	await axe(page);

	await versions(page).nth(1).click();
	const view = compared(page);
	await expect(view.getByRole('heading', { name: /^Arrival.* compared with now$/ })).toBeVisible();
	await expect(view.getByText('2 words removed')).toBeVisible();
	await expect(view.getByText('6 words added')).toBeVisible();
	await expect(view.locator('del')).toHaveText([/an hour/]);
	await expect(view.locator('ins')).toHaveText([/two hours/, /Then the rain began\./]);
	await expect(part(page, s1)).toBeHidden();
	await axe(page);

	await page.getByRole('button', { name: 'Restore this version' }).click();
	await expect(view).toBeHidden();
	await inBook(page, s1, FIRST.split('\n\n'));
	await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
	await inBook(page, s1, SECOND.split('\n\n'));
});

test('what was typed a moment before a restore stays in the history', async ({ browser }) => {
	const { page, s1, at } = await aBook(() => browser.newContext(SIGNED_OUT));
	await page.goto(at());
	await inBook(page, s1, SECOND.split('\n\n'));
	await part(page, s1).locator('p').last().click();
	await page.keyboard.press('End');
	await page.keyboard.type(' The tide had turned.');
	await synced(page);
	await openHistory(page);
	await expect(versions(page).first()).toHaveAccessibleName(/Now.*32 words/);
	await expect(versions(page).last()).toHaveAccessibleName(/24 words/);
	await versions(page).last().click();
	await page.getByRole('button', { name: 'Restore this version' }).click();
	await inBook(page, s1, FIRST.split('\n\n'));
	await synced(page);
	// The typing is a version still, under what was put back.
	await expect(versions(page).nth(1)).toHaveAccessibleName(/32 words/, { timeout: 15_000 });
	await expect(versions(page).first()).toHaveAccessibleName(/Now.*24 words/);
	await versions(page).nth(1).click();
	await expect(compared(page).locator('del').last()).toContainText('The tide had turned.');
});

test('one paragraph is put back by itself', async ({ browser }) => {
	const { page, s1, at } = await aBook(() => browser.newContext(SIGNED_OUT));
	await page.goto(at());
	await openHistory(page);
	await versions(page).nth(1).click();
	const view = compared(page);
	await view.getByRole('button', { name: /^Restore this paragraph: The ferry/ }).click();
	await expect(view.locator('del')).toHaveCount(0);
	await expect(view.locator('ins')).toHaveText([/Then the rain began\./]);
	const [, ...rest] = SECOND.split('\n\n');
	await expect
		.poll(() => lines(page, s1))
		.toEqual(['The ferry came in at six, an hour late.', ...rest]);
	// The keys for undo take it back, with the text still out of sight.
	await page.keyboard.press('ControlOrMeta+z');
	await expect(view.locator('del')).toHaveText([/an hour/]);
	await view.getByRole('button', { name: /^Remove this paragraph: Then the rain/ }).click();
	await expect(view.locator('ins')).toHaveText([/two hours/]);
});

test('a co-author goes on typing in the scene while a version is put back', async ({
	browser,
	isMobile
}) => {
	test.skip(isMobile, 'the same book and the same restore on a phone');
	const { page, s1, at } = await aBook(() => browser.newContext(SIGNED_OUT));
	const mate = await newMember(page, () => browser.newContext(SIGNED_OUT), 'Bo');
	const notebook = mate.notebook.id;
	const { id } = await makeSubnotebook(page, notebook, { name: 'Shared Water' });
	const scene = await make(page, notebook, 'sections', {
		subnotebook_id: id,
		kind: 'scene',
		title: 'Arrival',
		sort_key: 'a0V'
	});
	for (const body of [FIRST, SECOND])
		await apiCall(page, 'PATCH', `/notebooks/${notebook}/sections/${scene}`, { body });
	const book = `/subnotebooks/${id}?ws=${notebook}&section=${scene}`;
	expect(at()).not.toBe(book);
	expect(scene).not.toBe(s1);
	await page.goto(book);
	await inBook(page, scene, SECOND.split('\n\n'));
	await mate.page.goto(book);
	await inBook(mate.page, scene, SECOND.split('\n\n'));
	await openHistory(page);
	await versions(page).nth(1).click();
	await expect(compared(page).locator('del')).toHaveText([/an hour/]);

	// Bo writes at the end of a paragraph that the restore has no need to touch.
	await part(mate.page, scene).locator('p').nth(1).click();
	await mate.page.keyboard.press('End');
	await mate.page.keyboard.type(' Nine');
	await expect(compared(page).locator('ins').nth(1)).toHaveText(/Nine/, { timeout: 15_000 });
	await page
		.locator('.ms-text')
		.first()
		.evaluate(() => null);
	await mate.page.keyboard.type(' of them.');
	await compared(page)
		.getByRole('button', { name: /^Restore this paragraph: The ferry/ })
		.click();
	await compared(page)
		.getByRole('button', { name: /^Remove this paragraph: Then/ })
		.click();
	await mate.page.keyboard.type(' All lit.');
	const both = [
		'The ferry came in at six, an hour late.',
		'She counted the lamps along the quay. There were nine. Nine of them. All lit.',
		'Nobody had waited for her.'
	];
	await inBook(page, scene, both);
	await inBook(mate.page, scene, both);
});

test('a version from elsewhere loads nothing, and has no link to follow', async ({ browser }) => {
	const { page, s1, say, at } = await aBook(() => browser.newContext(SIGNED_OUT));
	await say(
		s1,
		'See [the chart](https://charts.example/x) and [this](javascript:alert(1)).\n\n' +
			'![A pier](https://pictures.example/pier.png)\n\n<img src=x onerror=alert(1)>'
	);
	await say(s1, 'All of it gone.');
	const asked: string[] = [];
	page.on('request', (r) => asked.push(r.url()));
	page.on('dialog', (d) => asked.push(d.message()));
	await page.goto(at());
	await openHistory(page);
	await versions(page).nth(1).click();
	const view = compared(page);
	await expect(view.getByText('Picture: A pier')).toBeVisible();
	await expect(view.getByText('the chart')).toBeVisible();
	await expect(view.locator('a, img, script')).toHaveCount(0);
	expect(asked.filter((u) => !u.startsWith(new URL(page.url()).origin))).toEqual([]);
});

test('the history by keyboard, and back to the text', async ({ browser, isMobile }) => {
	test.skip(isMobile, 'a phone has no keys to try');
	const { page, s1, at } = await aBook(() => browser.newContext(SIGNED_OUT));
	await page.goto(at());
	await part(page, s1).locator('p').first().click();
	await page.keyboard.press('ControlOrMeta+Shift+h');
	await expect(versions(page).first()).toBeFocused();
	await expect(versions(page)).toHaveCount(2);
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('Enter');
	await expect(compared(page)).toBeVisible();
	await expect(versions(page).nth(1)).toBeFocused();
	// From the list, Escape goes back to the text first, and only then closes it.
	await page.keyboard.press('Escape');
	await expect(compared(page)).toBeHidden();
	await expect(versions(page).nth(1)).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(compared(page)).toBeVisible();
	// Nothing typed now lands in the text behind it.
	await page.keyboard.type('xyz');
	await compared(page).getByRole('button', { name: 'Next change' }).click();
	await expect(compared(page).getByRole('group', { name: 'Changed' })).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(compared(page)).toBeHidden();
	await expect(versions(page).nth(1)).toBeFocused();
	await inBook(page, s1, SECOND.split('\n\n'));
	await page.keyboard.press('Escape');
	await expect(panel(page)).toBeHidden();
	await expect(page.getByRole('button', { name: 'History', exact: true })).toBeFocused();
});

test('writing goes on with the history open beside it', async ({ browser, isMobile }) => {
	test.skip(isMobile, 'a phone shows one of them at a time');
	const { page, s1, at } = await aBook(() => browser.newContext(SIGNED_OUT));
	await page.goto(at());
	await openHistory(page);
	await expect(versions(page)).toHaveCount(2);
	await part(page, s1).locator('p').first().click();
	await page.keyboard.press('End');
	// Past the save, and the list that is asked for again after it.
	for (const words of [' It was', ' cold', ' on deck.']) {
		await page.keyboard.type(words);
		await synced(page);
		await page.waitForTimeout(1200);
	}
	const [first, ...rest] = SECOND.split('\n\n');
	await inBook(page, s1, [`${first} It was cold on deck.`, ...rest]);
	await expect(page.getByRole('textbox', { name: 'Low Water' })).toBeFocused();
	await expect(versions(page).first()).toHaveAccessibleName(/33 words/);
	await expect(versions(page).nth(1)).toHaveAccessibleName(/28 words/);
});

test('it follows the scene that is open, from the menu of another too', async ({
	browser,
	isMobile
}) => {
	test.skip(isMobile, 'a phone shows one of them at a time');
	const { page, s2, say, at } = await aBook(() => browser.newContext(SIGNED_OUT));
	await say(s2, 'It was light before she slept.');
	await page.goto(at());
	await openHistory(page);
	await versions(page).nth(1).click();
	await page.getByRole('treeitem', { name: /^Morning/ }).click({ button: 'right' });
	await page.getByRole('menuitem', { name: 'History', exact: true }).click();
	await expect(compared(page)).toBeHidden();
	await expect(panel(page).getByRole('list', { name: 'Versions of Morning' })).toBeVisible();
	await expect(versions(page).first()).toHaveAccessibleName(/6 words/);
	await expect(panel(page).getByText('Earlier versions of this scene')).toBeVisible();
	// The details take its place, and it takes theirs.
	await page.getByRole('button', { name: 'Details', exact: true }).click();
	await expect(panel(page)).toBeHidden();
	await expect(page.locator('#details')).toBeVisible();
});

test('the undo keys leave what was typed alone while the text is out of sight', async ({
	browser,
	isMobile
}) => {
	test.skip(isMobile, 'a phone has no keys to try');
	const { page, s1, at } = await aBook(() => browser.newContext(SIGNED_OUT));
	await page.goto(at());
	await part(page, s1).locator('p').last().click();
	await page.keyboard.press('End');
	await page.keyboard.type(' She had walked the whole night.');
	await synced(page);
	const [first, ...rest] = [
		...SECOND.split('\n\n').slice(0, -1),
		'Nobody had waited for her. She had walked the whole night.'
	];
	await openHistory(page);
	await expect(versions(page)).toHaveCount(2);
	const press = async () => {
		for (const keys of ['z', 'z', 'Shift+z', 'y'])
			await page.keyboard.press(`ControlOrMeta+${keys}`);
		await page.waitForTimeout(300);
	};
	await press();
	await inBook(page, s1, [first, ...rest]);
	await versions(page).last().click();
	await expect(compared(page).locator('del')).toHaveText([/an hour/]);
	await press();
	await inBook(page, s1, [first, ...rest]);

	// What is put back from here is all that they take back, and do again.
	await compared(page)
		.getByRole('button', { name: /^Restore this paragraph: The ferry/ })
		.click();
	const restored = ['The ferry came in at six, an hour late.', ...rest];
	await inBook(page, s1, restored);
	await page.keyboard.press('ControlOrMeta+z');
	await inBook(page, s1, [first, ...rest]);
	await page.keyboard.press('ControlOrMeta+z');
	await page.keyboard.press('ControlOrMeta+Shift+z');
	await inBook(page, s1, restored);
	await page.keyboard.press('ControlOrMeta+z');
	await inBook(page, s1, [first, ...rest]);

	// In the text they are the text's again.
	await page.getByRole('button', { name: 'Close history' }).click();
	await part(page, s1).locator('p').last().click();
	await page.keyboard.press('ControlOrMeta+z');
	await expect(part(page, s1)).not.toContainText('She had walked');
});

test('a draft can’t be restored before it is shown, nor into another scene', async ({
	browser,
	isMobile
}) => {
	test.skip(isMobile, 'a phone has no other scene to go to meanwhile');
	const { page, notebook, id, s1, s2, say, at } = await aBook(() => browser.newContext(SIGNED_OUT));
	await say(s2, 'It was light before she slept.');
	const made = await apiCall(page, 'POST', `/notebooks/${notebook.id}/subnotebooks/${id}/drafts`, {
		name: 'Draft 1'
	});
	expect(made.status).toBe(201);
	await say(s1, 'The ferry never came.');
	await say(s2, 'Morning, all written anew.');
	let release = () => {};
	const held = new Promise<void>((r) => (release = r));
	await page.route(/\/drafts\/[^/]+\/texts/, async (r) => {
		await held;
		await r.continue();
	});
	await page.goto(at());
	await inBook(page, s1, ['The ferry never came.']);
	await openHistory(page);
	await panel(page)
		.getByRole('button', { name: /^Draft 1/ })
		.click();
	const restore = page.getByRole('button', { name: 'Restore this scene' });
	await expect(restore).toBeDisabled();
	await page.getByRole('treeitem', { name: /^Morning/ }).click();
	await expect(panel(page).getByRole('list', { name: 'Versions of Morning' })).toBeVisible();
	await expect(compared(page)).toBeHidden();
	await expect(restore).toHaveCount(0);
	release();
	await panel(page)
		.getByRole('button', { name: /^Draft 1/ })
		.click();
	await expect(compared(page).locator('ins')).not.toHaveCount(0);
	await restore.click();
	await inBook(page, s2, ['It was light before she slept.']);
	await inBook(page, s1, ['The ferry never came.']);
});

test('it stays open, and follows the writing into the next scene', async ({
	browser,
	isMobile
}) => {
	test.skip(isMobile, 'a phone shows one of them at a time');
	const { page, notebook, id, s1, s2, say, at } = await aBook(() => browser.newContext(SIGNED_OUT));
	await say(s2, 'It was light before she slept.');
	await page.goto(at());
	await inBook(page, s1, SECOND.split('\n\n'));
	await openHistory(page);
	const of = (name: string) =>
		panel(page).getByRole('list', { name: `Versions of ${name}`, exact: true });
	await expect(of('Arrival')).toBeVisible();
	// The cursor goes on into the next scene.
	await part(page, s2).click();
	await expect(of('Morning')).toBeVisible();
	// Another is chosen in the contents, with a version open in place of the text.
	await page.getByRole('treeitem', { name: /^Arrival/ }).click();
	await expect(of('Arrival')).toBeVisible();
	await versions(page).last().click();
	await expect(compared(page)).toBeVisible();
	await page.getByRole('treeitem', { name: /^Morning/ }).click();
	await expect(of('Morning')).toBeVisible();
	await expect(compared(page)).toBeHidden();
	await expect(part(page, s2)).toBeVisible();
	// The subnotebook's details change under it.
	const path = `/notebooks/${notebook.id}/subnotebooks/${id}`;
	expect((await apiCall(page, 'PATCH', path, { name: 'High Water' })).status).toBe(200);
	await expect(page.getByRole('heading', { level: 1, name: 'High Water' })).toBeVisible();
	await expect(of('Morning')).toBeVisible();
});

test('it opens after all when the page had to start again for a new build', async ({ browser }) => {
	const { page, s1, at } = await aBook(() =>
		browser.newContext({ ...SIGNED_OUT, serviceWorkers: 'block' })
	);
	await page.goto(at());
	await inBook(page, s1, SECOND.split('\n\n'));
	let started = false;
	page.on('request', (r) => (started ||= r.isNavigationRequest()));
	await page.route('**/_app/version.json', (r) =>
		started ? r.continue() : r.fulfill({ json: { version: 'newer' } })
	);
	await page.route('**/_app/immutable/**', (r) =>
		started ? r.continue() : r.fulfill({ status: 404 })
	);
	await page.getByRole('button', { name: 'History', exact: true }).click();
	await expect(panel(page)).toBeVisible();
	expect(started).toBe(true);
	await expect(versions(page)).toHaveCount(2);
	// Once: closed, it stays closed the next time.
	await page.getByRole('button', { name: 'Close history' }).click();
	await page.reload();
	await inBook(page, s1, SECOND.split('\n\n'));
	await expect(panel(page)).toBeHidden();
});

test('offline it says that the versions can’t be loaded, and loads them after', async ({
	browser
}) => {
	const { page, context, s1, at } = await aBook(() => browser.newContext(SIGNED_OUT));
	await page.goto(at());
	await inBook(page, s1, SECOND.split('\n\n'));
	await controlled(page);
	await synced(page);
	const go = async (off: boolean) => {
		await context.setOffline(off);
		await page.evaluate((off) => window.dispatchEvent(new Event(off ? 'offline' : 'online')), off);
	};
	// Opened once, so that its code is on the device; the versions are not kept.
	await openHistory(page);
	await expect(versions(page)).toHaveCount(2);
	await page.getByRole('button', { name: 'Close history' }).click();
	await go(true);
	await openHistory(page);
	await expect(panel(page).getByRole('alert')).toContainText(
		"Earlier versions can't be loaded while you're offline."
	);
	await expect(versions(page).first()).toHaveAccessibleName(/28 words/);
	await go(false);
	await expect(versions(page)).toHaveCount(2, { timeout: 20_000 });
	await expect(panel(page).getByRole('alert')).toBeHidden();
});
