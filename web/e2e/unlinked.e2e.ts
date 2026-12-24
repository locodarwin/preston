// Under a note: where other notes name it without a link, and linking them there.
import { expect, test, type Page } from './test';
import { axe } from './axe';
import {
	apiCall,
	controlled,
	make,
	makeSubnotebook,
	newMember,
	newOwner,
	newPerson,
	noteAt,
	noteText,
	noteTitle,
	serverNote,
	SIGNED_OUT,
	synced
} from './helpers';

const section = (page: Page) => page.getByRole('region', { name: 'Named without a link' });
const rows = (page: Page) => section(page).getByRole('listitem');
const said = (page: Page) => rows(page).locator('p');
const toast = (page: Page, text: RegExp) => page.locator('.toast', { hasText: text });

test('names without a link are shown, and linked one at a time or all at once', async ({
	browser
}) => {
	const { page, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Tess');
	const ws = notebook.id;
	const place = (await makeSubnotebook(page, ws, { name: 'Garden' })).id;
	const note = (title: string, body: string, more = {}) =>
		make(page, ws, 'notes', { subnotebook_id: place, sort_key: 'a0', title, body, ...more });
	const frame = await note('Cold frame', 'By the wall.', { aliases: ['Glass box'] });
	const text = 'Buy glass for the **cold frame** today.\n\n- the glass box, and `cold frame`';
	const order = await note('Order', text);
	const locked = await note('Rules', 'Nobody sits on the cold frame.');
	const me = (await apiCall(page, 'GET', '/me')).body.id as string;
	const lock = { locked_by: me, locked_at: new Date().toISOString() };
	await apiCall(page, 'PATCH', `/notebooks/${ws}/notes/${locked}`, lock);
	const bodyOf = async (id: string) => (await serverNote(page, ws, id)).body as string;
	await page.goto(noteAt(ws, frame));
	await synced(page);
	await expect(rows(page)).toHaveCount(3);
	await expect(said(page).filter({ hasText: 'Buy' }).locator('mark')).toHaveText('cold frame');
	await axe(page);
	// One, with its way back.
	const before = await bodyOf(order);
	const one = section(page).getByRole('button', { name: 'Link it in "Order", 2 of 2' });
	await one.click();
	await expect(toast(page, /Linked in "Order"/)).toBeVisible();
	await expect(said(page).filter({ hasText: 'glass box' })).toHaveCount(0);
	// The keyboard goes on with the next.
	await expect(section(page).getByRole('button', { name: 'Link it in "Order"' })).toBeFocused();
	const link = `[glass box](/notes?note=${frame})`;
	await expect.poll(() => bodyOf(order)).toBe(before.replace('glass box', link));
	await expect(page.getByRole('region', { name: 'Linked from' })).toContainText('Order');
	await toast(page, /Linked in "Order"/)
		.getByRole('button', { name: 'Undo' })
		.click();
	await expect.poll(() => bodyOf(order)).toBe(before);
	await expect(rows(page)).toHaveCount(3);
	// All that may be, and the locked one stays.
	await section(page).getByRole('button', { name: 'Link all 2' }).click();
	await expect(rows(page)).toHaveCount(1);
	await expect(rows(page)).toContainText('Locked');
	await expect(section(page).getByRole('button')).toHaveCount(0);
	await expect
		.poll(async () => (await bodyOf(order)).split(`(/notes?note=${frame})`).length)
		.toBe(3);
	expect(await bodyOf(locked)).toContain('Nobody sits on the cold frame.');
	// Opened, it is at the name.
	await section(page).getByRole('link', { name: 'Rules' }).click();
	await expect(noteTitle(page)).toHaveValue('Rules');
});

test('one is linked offline, while the other note is open elsewhere', async ({ browser }) => {
	const { page, context, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Tess');
	const ws = notebook.id;
	const place = (await makeSubnotebook(page, ws, { name: 'Garden' })).id;
	const note = (title: string, body: string) =>
		make(page, ws, 'notes', { subnotebook_id: place, sort_key: 'a0', title, body });
	const frame = await note('Cold frame', 'By the wall.');
	const order = await note('Order', 'Paint the cold frame.');
	const other = await context.newPage();
	await other.goto(noteAt(ws, order));
	await expect(noteText(other)).toContainText('Paint');
	await page.goto(noteAt(ws, frame));
	await synced(page);
	await controlled(page);
	await expect(rows(page)).toHaveCount(1);
	await context.setOffline(true);
	await section(page).getByRole('button', { name: 'Link it in "Order"' }).click();
	await expect(section(page)).toHaveCount(0);
	await context.setOffline(false);
	await expect
		.poll(async () => (await serverNote(page, ws, order)).body)
		.toContain(`Paint the [cold frame](/notes?note=${frame}).`);
	await expect(noteText(other).getByRole('link', { name: 'cold frame' })).toBeVisible();
});

test('nothing is told of a note out of sight, and a reader is offered no links', async ({
	browser
}) => {
	const { page: ada } = await newOwner(browser, 'Ada');
	const { page: ben, notebook } = await newMember(
		ada,
		() => browser.newContext(SIGNED_OUT),
		'Ben',
		'guest'
	);
	const ws = notebook.id;
	const place = (await makeSubnotebook(ada, ws, { name: 'Shared' })).id;
	const him = (await apiCall(ben, 'GET', '/me')).body.id as string;
	const path = `/notebooks/${ws}/subnotebooks/${place}/people/${him}`;
	const given = await apiCall(ada, 'PUT', path, { role: 'reader' });
	expect(given.status).toBeLessThan(300);
	const note = (title: string, body: string, subnotebook_id: string | null = place) =>
		make(ada, ws, 'notes', { subnotebook_id, sort_key: 'a0', title, body });
	const wren = await note('The wren', 'Small.');
	const seen = await note('Seen', 'Saw the wren today.');
	await note('Her own', 'I love the wren.', null);
	await ben.goto(noteAt(ws, wren));
	await expect(rows(ben)).toHaveCount(1);
	await expect(rows(ben)).toContainText('Seen');
	await expect(section(ben).getByRole('button')).toHaveCount(0);
	// While he looks at it.
	const res = await apiCall(ada, 'PATCH', `/notebooks/${ws}/notes/${seen}`, {
		subnotebook_id: null
	});
	expect(res.status).toBe(200);
	await expect(section(ben)).toHaveCount(0);
});
