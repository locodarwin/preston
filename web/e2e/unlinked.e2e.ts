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

test('each opens at its own place, and there is none where there can be no link', async ({
	browser
}) => {
	const { page, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Tess');
	const ws = notebook.id;
	const place = (await makeSubnotebook(page, ws, { name: 'Garden' })).id;
	const note = (title: string, body: string) =>
		make(page, ws, 'notes', { subnotebook_id: place, sort_key: 'a0', title, body });
	const frame = await note('Cold frame', 'By the wall.');
	const filler = Array.from({ length: 40 }, (_, i) => `Line ${i} says little.`).join('\n\n');
	const fold = '<details>\n<summary>The cold frame</summary>\n\nNothing about it.\n\n</details>';
	await note(
		'Order',
		`First cold frame.\n\n${filler}\n\nSecond cold frame.\n\n${filler}\n\nThird cold frame.\n\n${fold}`
	);
	await page.goto(noteAt(ws, frame));
	await synced(page);
	await expect(said(page)).toHaveText([/First/, /Second/, /Third/]);
	await rows(page).nth(1).getByRole('link', { name: 'Order' }).click();
	await expect(noteTitle(page)).toHaveValue('Order');
	await expect(noteText(page).getByText('Second cold frame.')).toBeInViewport();
	const marked = () =>
		page.evaluate(() => {
			const [range] = [...(CSS.highlights.get('found-words') ?? [])] as Range[];
			return range?.startContainer.parentElement?.closest('p')?.textContent;
		});
	expect(await marked()).toBe('Second cold frame.');

	// One in a table, in a note that names it before that, and "Link all" with it.
	const table = '| What | Where |\n| --- | --- |\n| Paint | the cold frame there |';
	const list = await note('List', `A cold frame first.\n\n${filler}\n\n${table}`);
	await page.goto(noteAt(ws, frame));
	await expect(rows(page)).toHaveCount(5);
	await rows(page).filter({ hasText: 'there' }).getByRole('link', { name: 'List' }).click();
	await expect(noteText(page).getByText('the cold frame there')).toBeInViewport();
	expect(await marked()).toBe('the cold frame there');
	await page.goto(noteAt(ws, frame));
	await section(page).getByRole('button', { name: 'Link all 5' }).click();
	await expect(toast(page, /^Linked 5 of 5 places/)).toBeVisible();
	await expect(section(page)).toHaveCount(0);
	await expect
		.poll(async () => (await serverNote(page, ws, list)).body)
		.toContain(`| Paint | the [cold frame](/notes?note=${frame}) there |`);
});

test('hundreds are linked while the page goes on: it says how far, and can be left, stopped and undone', async ({
	browser
}) => {
	test.slow();
	const { page, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Tess');
	const ws = notebook.id;
	const place = (await makeSubnotebook(page, ws, { name: 'Garden' })).id;
	const note = (title: string, body: string) =>
		make(page, ws, 'notes', { subnotebook_id: place, sort_key: 'a0', title, body });
	const MANY = 300;
	for (let i = 0; i < MANY; i += 20)
		await Promise.all(
			Array.from({ length: 20 }, (_, k) =>
				note(`Wren ${i + k}`, `Wren ${i + k} by the cold frame.`)
			)
		);
	const frame = await note('Cold frame', 'By the wall.');
	const linked = async () => {
		const { body } = await apiCall(page, 'GET', `/notebooks/${ws}/notes?limit=500`);
		return body.items.filter((n: { body: string }) => n.body.includes('(/notes?note=')).length;
	};
	await page.goto(noteAt(ws, frame));
	await synced(page);
	const slow = await page.context().newCDPSession(page);
	await slow.send('Emulation.setCPUThrottlingRate', { rate: 4 });
	const far = section(page).getByRole('progressbar');
	const all = section(page).getByRole('button', { name: `Link all ${MANY}` });
	await all.click();
	await expect(far).toHaveText(/^Linking: \d+ of 300$/);
	// It goes on while another note is looked at.
	const until = async (n: number) =>
		expect.poll(async () => Number(await far.getAttribute('aria-valuenow'))).toBeGreaterThan(n);
	await until(5);
	await rows(page).first().getByRole('link').click();
	await expect(noteTitle(page)).toHaveValue(/^Wren/);
	await page.goBack();
	await expect(noteTitle(page)).toHaveValue('Cold frame');
	await until(10);
	await section(page).getByRole('button', { name: 'Stop' }).click();
	const message = toast(page, /^Linked \d+ of 300 places/);
	await expect(message).toBeVisible();
	const n = Number(/Linked (\d+)/.exec((await message.textContent())!)![1]);
	expect(n).toBeGreaterThan(10);
	expect(n).toBeLessThan(MANY);
	await expect(section(page).getByRole('button', { name: `Link all ${MANY - n}` })).toBeVisible();
	await message.hover();
	await expect.poll(linked).toBe(n);
	await message.getByRole('button', { name: 'Undo' }).click();
	await expect(all).toBeVisible({ timeout: 30_000 });
	await synced(page);
	await expect.poll(linked).toBe(0);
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
