// A note's earlier versions: comparing one with the note now, and putting it
// back, or one paragraph of it, with someone else writing meanwhile.
import { expect, test, type BrowserContext, type Page } from './test';
import { axe } from './axe';
import {
	apiCall,
	controlled,
	newMember,
	newPerson,
	noteAt,
	noteText,
	openNote,
	SIGNED_OUT,
	synced
} from './helpers';

const FIRST = [
	'The ferry came in at six, an hour late.',
	'She counted the lamps along the quay. There were nine.',
	'Nobody had waited for her.'
];
const SECOND = [
	'The ferry came in at six, two hours late.',
	'She counted the lamps along the quay. There were nine.',
	'Then the rain began.',
	'Nobody had waited for her.'
];

/** Writes a note's text through the API, which keeps it as a version of its own. */
async function say(page: Page, notebook: string, id: string, body: string) {
	const res = await apiCall(page, 'PATCH', `/notebooks/${notebook}/notes/${id}`, { body });
	expect(res.status, JSON.stringify(res.body)).toBe(200);
}
/** Someone with a note that has been written twice, open. */
async function aNote(newContext: () => Promise<BrowserContext>) {
	const made = await newPerson(newContext, 'Ines');
	const { page, notebook } = made;
	const id = await openNote(page, notebook.id, { title: 'Arrival' });
	await say(page, notebook.id, id, FIRST.join('\n\n'));
	await say(page, notebook.id, id, SECOND.join('\n\n'));
	await reads(page, SECOND);
	return { ...made, id };
}
const reads = (page: Page, want: string[]) =>
	expect
		.poll(
			() =>
				noteText(page).evaluate((el) =>
					[...el.querySelectorAll(':scope > p')].map((p) => p.textContent)
				),
			{ timeout: 15_000 }
		)
		.toEqual(want);

const history = (page: Page) => page.getByRole('dialog', { name: 'History of Arrival' });
const versions = (page: Page) =>
	history(page).getByRole('list', { name: 'Versions' }).getByRole('button');
async function openHistory(page: Page) {
	// A phone being written on has Done there instead.
	const done = page.getByRole('button', { name: 'Done', exact: true });
	if (await done.isVisible()) await done.click();
	await page.getByRole('button', { name: 'More for this note' }).click();
	await page
		.getByRole('menuitem', { name: 'History', exact: true })
		.or(page.getByRole('button', { name: 'History', exact: true }))
		.click();
	await expect(history(page)).toBeVisible();
}
const withNow = (page: Page) =>
	history(page).getByRole('button', { name: 'Compared with now' }).click();

test('an earlier version is compared with now, put back, and undone', async ({ browser }) => {
	const { page } = await aNote(() => browser.newContext(SIGNED_OUT));
	await openHistory(page);
	await expect(versions(page)).toHaveCount(2);
	await expect(versions(page).first()).toContainText('Ines');
	await expect(history(page).locator('del')).toHaveText([/an hour/]);
	await expect(history(page).getByRole('button', { name: 'Restore this version' })).toHaveCount(0);
	await axe(page);

	await versions(page).nth(1).click();
	await expect(history(page).getByText('The first version.')).toBeVisible();
	await withNow(page);
	await expect(history(page).locator('del')).toHaveText([/an hour/]);
	await expect(history(page).locator('ins')).toHaveText([/two hours/, /Then the rain began\./]);
	await axe(page);

	await history(page).getByRole('button', { name: 'Restore this version' }).click();
	await expect(history(page)).toBeHidden();
	await reads(page, FIRST);
	await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
	await reads(page, SECOND);
});

test('what was typed a moment before a restore stays in the history', async ({ browser }) => {
	const { page } = await aNote(() => browser.newContext(SIGNED_OUT));
	await noteText(page).locator('p').last().click();
	await page.keyboard.press('End');
	await page.keyboard.type(' The tide had turned.');
	await openHistory(page);
	await expect(history(page).locator('ins').last()).toContainText('The tide had turned.');
	await versions(page).last().click();
	await history(page).getByRole('button', { name: 'Restore this version' }).click();
	await reads(page, FIRST);
	await synced(page);
	// The typing is a version still, under what was put back.
	await openHistory(page);
	await versions(page).nth(1).click();
	await withNow(page);
	await expect(history(page).locator('del').last()).toContainText('The tide had turned.');
});

test('one paragraph is put back by itself', async ({ browser }) => {
	const { page } = await aNote(() => browser.newContext(SIGNED_OUT));
	await openHistory(page);
	await versions(page).nth(1).click();
	await withNow(page);
	await history(page)
		.getByRole('button', { name: /^Restore this paragraph: The ferry/ })
		.click();
	await expect(history(page).locator('del')).toHaveCount(0);
	await expect(history(page).locator('ins')).toHaveText([/Then the rain began\./]);
	await reads(page, [FIRST[0]!, ...SECOND.slice(1)]);
	await history(page)
		.getByRole('button', { name: /^Remove this paragraph: Then the rain/ })
		.click();
	await expect(history(page).getByText('This is how the note reads now.')).toBeVisible();
	await reads(page, FIRST);
});

test('someone else goes on typing in the note while a version is put back', async ({
	browser,
	isMobile
}) => {
	test.skip(isMobile, 'the same note and the same restore on a phone');
	const { page } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ines');
	const mate = await newMember(page, () => browser.newContext(SIGNED_OUT), 'Bo');
	const notebook = mate.notebook.id;
	const id = await openNote(page, notebook, { title: 'Arrival' });
	for (const body of [FIRST, SECOND]) await say(page, notebook, id, body.join('\n\n'));
	await reads(page, SECOND);
	await mate.page.goto(noteAt(notebook, id));
	await reads(mate.page, SECOND);
	await openHistory(page);
	await versions(page).nth(1).click();
	await withNow(page);
	await expect(history(page).locator('del')).toHaveText([/an hour/]);

	// Bo writes at the end of a paragraph that the restore has no need to touch.
	await noteText(mate.page).locator('p').nth(1).click();
	await mate.page.keyboard.press('End');
	await mate.page.keyboard.type(' Nine');
	await expect(history(page).locator('ins').nth(1)).toHaveText(/Nine/, { timeout: 15_000 });
	await mate.page.keyboard.type(' of them.');
	await history(page)
		.getByRole('button', { name: /^Restore this paragraph: The ferry/ })
		.click();
	await history(page)
		.getByRole('button', { name: /^Remove this paragraph: Then/ })
		.click();
	await mate.page.keyboard.type(' All lit.');
	const both = [FIRST[0]!, `${FIRST[1]} Nine of them. All lit.`, FIRST[2]!];
	await reads(page, both);
	await reads(mate.page, both);
});

test('a version from elsewhere loads nothing, and has no link to follow', async ({ browser }) => {
	const { page, notebook, id } = await aNote(() => browser.newContext(SIGNED_OUT));
	await say(
		page,
		notebook.id,
		id,
		'See [the chart](https://charts.example/x) and [this](javascript:alert(1)).\n\n' +
			'![A pier](https://pictures.example/pier.png)\n\n<img src=x onerror=alert(1)>'
	);
	await say(page, notebook.id, id, 'All of it gone.');
	await reads(page, ['All of it gone.']);
	const asked: string[] = [];
	page.on('request', (r) => asked.push(r.url()));
	page.on('dialog', (d) => asked.push(d.message()));
	await openHistory(page);
	await versions(page).nth(1).click();
	await withNow(page);
	await expect(history(page).getByText('Picture: A pier')).toBeVisible();
	await expect(history(page).getByText('the chart')).toBeVisible();
	await expect(history(page).locator('.text').locator('a, img, script')).toHaveCount(0);
	expect(asked.filter((u) => !u.startsWith(new URL(page.url()).origin))).toEqual([]);
});

test('with no connection there are the newest versions, to compare and to put back', async ({
	browser
}) => {
	const { page, context, notebook, id } = await aNote(() => browser.newContext(SIGNED_OUT));
	await controlled(page);
	await page.goto(noteAt(notebook.id, id));
	await reads(page, SECOND);
	const go = async (off: boolean) => {
		await context.setOffline(off);
		await page.evaluate((off) => window.dispatchEvent(new Event(off ? 'offline' : 'online')), off);
	};
	// It is kept soon after the note is opened, with nobody asking for it.
	await expect
		.poll(
			() =>
				page.evaluate(
					() =>
						new Promise<number>((done) => {
							const open = indexedDB.open('preston');
							open.onsuccess = () => {
								const all = open.result.transaction('histories').objectStore('histories').getAll();
								all.onsuccess = () => {
									open.result.close();
									done(Math.max(0, ...all.result.map((h) => h.versions.length)));
								};
							};
						})
				),
			{ timeout: 15_000 }
		)
		.toBe(2);
	await go(true);
	await noteText(page).locator('p').last().click();
	await page.keyboard.press('End');
	await page.keyboard.type(' Typed offline.');
	await openHistory(page);
	await expect(
		history(page).getByText(/^No connection\.\s+This is the history as of/)
	).toBeVisible();
	await expect(versions(page)).toHaveCount(2);
	await expect(history(page).getByRole('button', { name: /^Name / })).toHaveCount(0);
	await versions(page).last().click();
	await withNow(page);
	// The note now has what was typed here, which the server has not heard of.
	await expect(history(page).locator('ins').last()).toContainText('Typed offline.');
	await axe(page);
	await history(page).getByRole('button', { name: 'Restore this version' }).click();
	await reads(page, FIRST);
	await go(false);
	await synced(page);
	// What it replaced is in the history once that has heard of it.
	await openHistory(page);
	await expect(versions(page)).toHaveCount(3, { timeout: 20_000 });
	await expect(history(page).getByText(/^No connection/)).toHaveCount(0);
	await versions(page).nth(1).click();
	await withNow(page);
	await expect(history(page).locator('del').last()).toContainText('Typed offline.');
});

test('a version is given a name, which stays with it, and so is the note as it is now', async ({
	browser
}) => {
	const { page } = await aNote(() => browser.newContext(SIGNED_OUT));
	const dialog = history(page);
	const call = async (name: string) => {
		await dialog.getByLabel('Name', { exact: true }).fill(name);
		await page.keyboard.press('Enter');
	};
	await noteText(page).locator('p').last().click();
	await page.keyboard.press('End');
	await page.keyboard.type(' Not yet.');
	// It joins the version there is, as whoever wrote that goes on.
	await openHistory(page);
	await expect(versions(page)).toHaveCount(2);
	await versions(page).last().click();
	await dialog.getByRole('button', { name: 'Name this version…' }).click();
	// Escape is out of the naming, not of the history.
	await page.keyboard.press('Escape');
	await expect(dialog).toBeVisible();
	await dialog.getByRole('button', { name: 'Name this version…' }).click();
	await call('First try');
	await expect(versions(page).last()).toContainText('First try');
	await dialog.getByRole('button', { name: 'Name it as it is now…' }).click();
	await axe(page);
	await call('Before the rewrite');
	await expect(versions(page).first()).toContainText('Before the rewrite');
	await expect(versions(page)).toHaveCount(2);
	await dialog.getByRole('button', { name: 'Close' }).click();

	// What is typed next leaves it as it was, however soon.
	await noteText(page).locator('p').last().click();
	await page.keyboard.press('End');
	await page.keyboard.type(' Or was it?');
	await openHistory(page);
	await expect(versions(page)).toHaveCount(3);
	await versions(page).nth(1).click();
	await withNow(page);
	await dialog.getByRole('button', { name: 'Restore this version' }).click();
	await reads(page, [...SECOND.slice(0, 3), `${SECOND[3]} Not yet.`]);
	await expect(page.getByText('Restored “Before the rewrite”')).toBeVisible();
	await openHistory(page);
	await versions(page).last().click();
	await dialog.getByRole('button', { name: 'Rename…' }).click();
	await dialog.getByRole('button', { name: 'Remove the name' }).click();
	await expect(versions(page).last()).not.toContainText('First try');
});
