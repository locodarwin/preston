// The server is restored from an older backup while people have their notes
// open: what they wrote since is not on it, and what their devices still have
// of that is offered back in Recovered text. A real server, backup and restore.
import { expect, routed, test, type Page } from './test';
import { PlainDoc } from '../src/lib/sync/plainDoc';
import { axe } from './axe';
import {
	apiCall,
	make,
	makeSubnotebook,
	noteAt,
	noteText,
	noteTitle,
	serverNote,
	startThread,
	synced
} from './helpers';
import { OwnServer } from './ownServer';
import { files, paste, shows, waitingHere } from './pictures';

test.describe.configure({ timeout: 120_000 });

let server: OwnServer;
test.beforeEach(async () => {
	server = await OwnServer.start(`${test.info().project.name}-${test.info().testId}`);
});
test.afterEach(() => server.end());

const MISSING = 'The server was restored from a backup that does not have this.';
const message = (page: Page) =>
	page.locator('.toast').filter({ hasText: 'The server was restored' });
const entry = (page: Page, name: string) => page.getByRole('article', { name, exact: true });

/** The person's notebook, with The harbor in Low Water. */
async function harbor(page: Page) {
	const ws = (await apiCall(page, 'GET', '/notebooks')).body[0].id as string;
	const { id: sub, notes } = await makeSubnotebook(page, ws, { name: 'Low Water' }, [
		{ title: 'The harbor', body: 'Monday.' }
	]);
	const note = notes[0]!;
	return { ws, sub, note, at: noteAt(ws, note) };
}
/** Opens a note and goes on at its end. */
async function open(page: Page, at: string, says = 'Monday.') {
	await page.goto(at);
	await expect(noteText(page)).toContainText(says);
	await noteText(page).click();
	await page.keyboard.press('Control+End');
}
/** Everything this browser keeps of the notebooks and of Recovered text, with typing as it is stored made readable. */
const stored = (page: Page) =>
	page.evaluate(async () => {
		const all: unknown[] = [];
		for (const name of ['preston', 'preston-recovered'])
			await new Promise<void>((done) => {
				const open = indexedDB.open(name);
				open.onsuccess = () => {
					const db = open.result;
					const stores = [...db.objectStoreNames];
					const tx = db.transaction(stores);
					for (const s of stores)
						tx.objectStore(s).getAll().onsuccess = (e) =>
							all.push((e.target as IDBRequest<unknown>).result);
					tx.oncomplete = () => {
						db.close();
						done();
					};
				};
			});
		const typing: string[] = [];
		const readable = (_: string, v: unknown) => {
			if (v instanceof Uint8Array) return new TextDecoder().decode(v);
			if (typeof v === 'string' && v.length > 20 && /^[\w+/]+=*$/.test(v)) typing.push(atob(v));
			return v;
		};
		return JSON.stringify(all, readable) + typing.join();
	});
/** A notebook that others can be asked into, in place of someone's own. */
async function shared(page: Page) {
	const res = await apiCall(page, 'POST', '/notebooks', { name: 'Harbor Press' });
	expect(res.status).toBe(201);
	return res.body.id as string;
}
async function showComments(page: Page) {
	const button = page.getByRole('button', { name: /^Comments on this note/ });
	if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
}
const says = async (page: Page, ws: string, note: string) =>
	(await serverNote(page, ws, note)).body;
/** What this device's Recovered text says, all of it. */
async function recovered(page: Page): Promise<string> {
	await page.goto('/recovered');
	await expect(
		page.getByRole('article').first().or(page.getByText('No recovered text'))
	).toBeVisible();
	await expect(page.getByText('Reading this text…')).toHaveCount(0);
	return page.locator('#main').innerText();
}

test('nothing written since the backup is lost, of any kind', async ({ browser }) => {
	const { page, context } = await server.setUp(browser);
	const { ws, sub, note, at } = await harbor(page);
	const me = (await apiCall(page, 'GET', '/me')).body.id as string;
	const old = await startThread(page, ws, note, 'Which harbor?');
	const field = { note_id: note, name: 'Tide', kind: 'short_text', value: 'low' };
	const tide = await make(page, ws, 'note-fields', field);
	await open(page, at);
	const backup = server.backup();

	await page.keyboard.type(' Bodyword.');
	await expect.poll(() => says(page, ws, note)).toBe('Monday. Bodyword.');
	await noteTitle(page).fill('Titleword');
	await noteTitle(page).blur();
	expect(
		(await apiCall(page, 'PATCH', `/notebooks/${ws}/note-fields/${tide}`, { value: 'Valueword' }))
			.status
	).toBe(200);
	await make(page, ws, 'note-fields', { ...field, name: 'Fieldword', value: 'high' });
	await make(page, ws, 'note-comments', { note_id: note, thread_id: old, body: 'Replyword' });
	await startThread(page, ws, note, 'Commentword');
	await make(page, ws, 'note-templates', { name: 'Templateword', body: 'Formword' });
	await make(page, ws, 'dictionary-words', { subnotebook_id: sub, word: 'Spellword' });
	const drawing = await make(page, ws, 'note-drawings', { note_id: note, name: 'Drawingword' });
	const box = { x: 1, y: 1, w: 90, h: 90 };
	await make(page, ws, 'drawing-shapes', {
		note_id: note,
		drawing_id: drawing,
		kind: 'rect',
		text: 'Shapeword',
		box
	});
	await makeSubnotebook(page, ws, { name: 'Subnotebookword', description: 'Aboutword' }, [
		{ title: 'Noteword', body: 'Newbodyword' }
	]);
	await make(page, ws, 'notes', { title: 'Unfiledword', body: 'Looseword', unfiled_by: me });
	await expect.poll(() => serverNote(page, ws, note).then((n) => n.title)).toBe('Titleword');
	// The device has it all.
	await expect(page.getByText('Subnotebookword').first()).toBeAttached();
	await synced(page);
	await expect.poll(() => stored(page)).toContain('Looseword');

	await server.restore(backup);
	await expect(noteTitle(page)).toHaveValue('The harbor', { timeout: 30_000 });
	await expect(message(page)).toContainText('is kept in Recovered text');
	expect(await says(page, ws, note)).toBe('Monday.');
	const kept = await recovered(page);
	const words = 'Body Title Value Field Reply Comment Template Form Spell Drawing Shape';
	const lost = `${words} Subnotebook About Note Newbody Unfiled Loose`
		.split(' ')
		.map((w) => `${w}word`)
		.filter((w) => !kept.includes(w));
	expect(lost, 'words that are nowhere any more').toEqual([]);
	await axe(page);
	// The drawing is there to look at, and to save.
	const picture = page.getByRole('img', { name: 'Drawingword' });
	await picture.scrollIntoViewIfNeeded();
	const width = () => picture.evaluate((img: HTMLImageElement) => img.naturalWidth);
	await expect.poll(width).toBeGreaterThan(0);
	const [file] = await Promise.all([
		page.waitForEvent('download'),
		page.getByRole('button', { name: 'Save the file Drawingword.svg' }).click()
	]);
	expect(file.suggestedFilename()).toBe('Drawingword.svg');
	await context.close();
});

test('a note open through the restore shows the server’s text, and typing goes on in it', async ({
	browser
}) => {
	const { page, context } = await server.setUp(browser);
	const { ws, note, at } = await harbor(page);
	await open(page, at);
	const backup = server.backup();
	await page.keyboard.type(' This week.');
	await expect.poll(() => says(page, ws, note)).toBe('Monday. This week.');
	await synced(page);

	await server.restore(backup);
	await expect(message(page)).toContainText('kept in Recovered text', { timeout: 30_000 });
	await expect(noteText(page)).toHaveText('Monday.');
	// Without a click: the cursor is in the text still.
	await page.keyboard.type(' And on.');
	await expect(noteText(page)).toHaveText('Monday. And on.');
	await expect.poll(() => says(page, ws, note)).toBe('Monday. And on.');
	await message(page).getByRole('button', { name: 'Show', exact: true }).click();
	await expect(page.getByRole('article')).toHaveCount(1);
	await expect(entry(page, 'The harbor')).toContainText(MISSING);
	await expect(entry(page, 'The harbor').getByRole('group')).toHaveText('Monday. This week.');
	await context.close();
});

test('what was typed while the server was down is kept, also by a tab opened after', async ({
	browser
}) => {
	const { page, context } = await server.setUp(browser);
	const { ws, note, at } = await harbor(page);
	const other = await server.secondDevice(browser);
	await open(other.page, at);
	await open(page, at);
	const backup = server.backup();
	// The other device has none of this week, and writes something of its own.
	await other.context.setOffline(true);
	await page.keyboard.type(' This week.');
	await expect.poll(() => says(page, ws, note)).toBe('Monday. This week.');
	await synced(page);
	await server.stop();
	await page.keyboard.type(' Not sent.');
	await page.waitForTimeout(1000);
	await page.close();
	await other.page.keyboard.type(' From the train.');
	await other.page.waitForTimeout(1000);
	await server.restore(backup);

	const again = await context.newPage();
	await again.goto(at);
	await expect(message(again)).toContainText('kept in Recovered text');
	await expect(noteText(again)).toHaveText('Monday.');
	await other.context.setOffline(false);
	await other.page.evaluate(() => window.dispatchEvent(new Event('online')));
	for (const p of [again, other.page])
		await expect(noteText(p)).toHaveText('Monday. From the train.');
	await again.goto('/recovered');
	await expect(entry(again, 'The harbor').getByRole('group')).toHaveText(
		'Monday. This week. Not sent.'
	);
	await other.page.goto('/recovered');
	await expect(other.page.getByText('No recovered text')).toBeVisible();
	await other.context.close();
	await context.close();
});

test('someone who signed in after the backup is signed out, and their words wait for them', async ({
	browser
}) => {
	const { page: first } = await server.setUp(browser);
	const { ws, note, at } = await harbor(first);
	const backup = server.backup();
	const { page, context } = await server.secondDevice(browser);
	await open(page, at);
	await page.keyboard.type(' This week.');
	await expect.poll(() => says(first, ws, note)).toBe('Monday. This week.');
	await first.close();
	await synced(page);

	await server.restore(backup);
	await expect(page).toHaveURL(/\/login/, { timeout: 30_000 });
	await expect(message(page)).toContainText(
		'Sign in within 30 days with the same account to keep it.'
	);
	await server.signIn(page);
	await expect(message(page)).toContainText('kept in Recovered text');
	await page.goto('/recovered');
	await expect(entry(page, 'The harbor').getByRole('group')).toHaveText('Monday. This week.');
	await context.close();
});

test('what someone may not see any more is not kept for them, but for their own words', async ({
	browser
}) => {
	const { page: ada, context } = await server.setUp(browser);
	const ws = await shared(ada);
	const link = await server.invite(ada, ws, 'ben@example.com');
	const ben = await server.join(browser, link, 'Ben');
	const me = (await apiCall(ben.page, 'GET', '/me')).body.id as string;
	const { id: attic, notes } = await makeSubnotebook(ada, ws, { name: 'Attic' }, [
		{ title: 'Letters', body: 'In a tin.' },
		{ title: 'Gift', body: 'Ideas.' }
	]);
	const [letters, gift] = notes as string[];
	const at = `/notebooks/${ws}/subnotebooks/${attic}`;
	expect((await apiCall(ada, 'PUT', `${at}/private`, { private: true })).status).toBe(204);
	const backup = server.backup();

	expect((await apiCall(ada, 'PUT', `${at}/people/${me}`, { role: 'editor' })).status).toBeLessThan(
		300
	);
	await open(ben.page, noteAt(ws, letters), 'In a tin.');
	await ben.page.keyboard.type(' Benword.');
	await expect.poll(() => says(ada, ws, letters)).toBe('In a tin. Benword.');
	expect(
		(
			await apiCall(ada, 'PATCH', `/notebooks/${ws}/notes/${gift}`, {
				title: 'Watchword',
				body: 'For Ben, a secretword.'
			})
		).status
	).toBe(200);
	await expect.poll(() => stored(ben.page)).toContain('secretword');
	await synced(ben.page);
	await server.stop();
	await ben.page.keyboard.type(' Unsentword.');
	await ben.page.waitForTimeout(1000);

	await server.restore(backup);
	await expect(message(ben.page)).toContainText('What others wrote is left out', {
		timeout: 30_000
	});
	await expect(noteText(ben.page)).toBeHidden();
	const theirs = /.{0,60}(secretword|Watchword|In a tin|Letters|Attic).{0,60}/;
	await expect.poll(async () => (await stored(ben.page)).match(theirs)?.[0]).toBeUndefined();
	const kept = await recovered(ben.page);
	expect(kept).toMatch(/Benword.*Unsentword/s);
	expect(kept).not.toMatch(theirs);
	await axe(ben.page);
	// Ada, whose it is, has it all.
	const hers = await recovered(ada);
	expect(hers).toContain('secretword');
	expect(hers).toContain('Benword');
	await ben.context.close();
	await context.close();
});

test('words not sent yet are not put where others can read them', async ({ browser }) => {
	const { page, context } = await server.setUp(browser);
	const ws = await shared(page);
	const { notes } = await makeSubnotebook(page, ws, { name: 'For all' }, [
		{ title: 'The harbor', body: 'Monday.' }
	]);
	const note = notes[0]!;
	const { id: attic } = await makeSubnotebook(page, ws, { name: 'Attic' });
	const hide = `/notebooks/${ws}/subnotebooks/${attic}/private`;
	expect((await apiCall(page, 'PUT', hide, { private: true })).status).toBe(204);
	const backup = server.backup();
	const to = { subnotebook_id: attic, parent_id: null };
	expect((await apiCall(page, 'PATCH', `/notebooks/${ws}/notes/${note}`, to)).status).toBe(200);
	await open(page, noteAt(ws, note));
	await synced(page);
	await server.stop();
	await page.keyboard.type(' Between us.');
	await page.waitForTimeout(1000);
	await server.restore(backup);
	await expect(message(page)).toContainText('kept in Recovered text', { timeout: 30_000 });
	await expect(noteText(page)).toHaveText('Monday.');
	await page.keyboard.type(' For all.');
	await expect.poll(() => says(page, ws, note)).toBe('Monday. For all.');
	expect(await recovered(page)).toContain('Between us.');
	await context.close();
});

test('someone who joined after the backup leaves their words to their own account alone', async ({
	browser
}) => {
	const { page: ada, context } = await server.setUp(browser);
	const ws = await shared(ada);
	const { notes } = await makeSubnotebook(ada, ws, { name: 'Low Water' }, [
		{ title: 'The harbor', body: 'Monday.' }
	]);
	const backup = server.backup();
	const ben = await server.join(browser, await server.invite(ada, ws, 'ben@example.com'), 'Ben');
	await open(ben.page, noteAt(ws, notes[0]!));
	await ben.page.keyboard.type(' Benword.');
	await expect.poll(() => says(ada, ws, notes[0]!)).toBe('Monday. Benword.');
	await synced(ben.page);

	await server.restore(backup);
	await expect(ben.page).toHaveURL(/\/login/, { timeout: 30_000 });
	await expect(message(ben.page)).toContainText("A new account can't open it");
	// Asked in once more, with the same address: another account.
	const link = await server.invite(ada, ws, 'ben@example.com');
	const again = await server.join(browser, link, 'Ben', ben.context);
	await expect(
		again.page.locator('.toast').filter({ hasText: 'Only that account can open it' })
	).toBeVisible();
	expect(await recovered(again.page)).not.toContain('Benword');
	// Typed a letter at a time, and stored so until it is read.
	expect(await stored(again.page)).toMatch(new RegExp([...'Benword'].join('[^]{0,12}')));
	await ben.context.close();
	await context.close();
});

test('restored again and again, each time keeps what was new', async ({ browser }) => {
	const { page, context } = await server.setUp(browser);
	const { ws, note, at } = await harbor(page);
	await open(page, at);
	const first = server.backup();
	await page.keyboard.type(' Oneword.');
	await expect.poll(() => says(page, ws, note)).toBe('Monday. Oneword.');
	await synced(page);
	const second = server.backup();
	await page.keyboard.type(' Twoword.');
	await expect.poll(() => says(page, ws, note)).toBe('Monday. Oneword. Twoword.');
	await synced(page);

	await server.restore(second);
	await expect(noteText(page)).toHaveText('Monday. Oneword.', { timeout: 30_000 });
	await page.keyboard.type(' Threeword.');
	await expect.poll(() => says(page, ws, note)).toBe('Monday. Oneword. Threeword.');
	await synced(page);
	await server.restore(first);
	await expect(noteText(page)).toHaveText('Monday.', { timeout: 30_000 });
	await page.keyboard.type(' Fourword.');
	await expect.poll(() => says(page, ws, note)).toBe('Monday. Fourword.');
	await synced(page);
	await server.restore(first);
	await expect(noteText(page)).toHaveText('Monday.', { timeout: 30_000 });
	const kept = await recovered(page);
	for (const word of ['One', 'Two', 'Three', 'Four']) expect(kept).toContain(`${word}word`);
	await context.close();
});

routed(
	'a notebook the backup does not have is kept, however often the page closes meanwhile',
	async ({ browser }) => {
		const { page, context } = await server.setUp(browser);
		const backup = server.backup();
		const ws = await shared(page);
		const { notes } = await makeSubnotebook(
			page,
			ws,
			{ name: 'Low Water' },
			Array.from({ length: 60 }, (_, i) => ({ title: `Note ${i}`, body: `Word${i}.` }))
		);
		await page.goto(noteAt(ws, notes[0]!));
		await expect(noteText(page)).toContainText('Word0.');
		await expect.poll(() => stored(page)).toContain('Word59.');
		await synced(page);
		await page.close();
		await server.restore(backup);

		// Opened with no connection first: nothing can be told yet, and nothing goes.
		const early = await context.newPage();
		await early.route('**/api/**', (route) => route.abort());
		await early.goto(server.url).catch(() => {});
		await early.waitForTimeout(500);
		await early.close();
		for (let i = 0; i < 6; i++) {
			const quick = await context.newPage();
			await quick.goto('/', { waitUntil: 'commit' });
			await quick.waitForTimeout(120 + 60 * i);
			await quick.close();
		}
		const last = await context.newPage();
		await last.goto('/');
		await expect(message(last)).toContainText('kept in Recovered text');
		const kept = await recovered(last);
		for (let i = 0; i < 60; i++) expect(kept.split(`Word${i}.`)).toHaveLength(2);
		await expect
			.poll(() => stored(last).then((s) => s.includes(ws + '"') && s.length))
			.toBeTruthy();
		await context.close();
	}
);

test('with several tabs open every word is kept, and once', async ({ browser }) => {
	const { page, context } = await server.setUp(browser);
	const { ws, note, at } = await harbor(page);
	const { notes } = await makeSubnotebook(page, ws, { name: 'Attic' }, [
		{ title: 'Letters', body: 'In a tin.' }
	]);
	const tabs = [page, await context.newPage(), await context.newPage()];
	await open(tabs[0], at);
	await open(tabs[1], at);
	await open(tabs[2], noteAt(ws, notes[0]!), 'In a tin.');
	const backup = server.backup();
	await tabs[0].keyboard.type(' Oneword.');
	await expect(noteText(tabs[1])).toContainText('Oneword.');
	await tabs[1].keyboard.press('Control+End');
	await tabs[1].keyboard.type(' Twoword.');
	await tabs[2].keyboard.type(' Threeword.');
	await expect.poll(() => says(page, ws, note)).toBe('Monday. Oneword. Twoword.');
	await expect.poll(() => says(page, ws, notes[0]!)).toBe('In a tin. Threeword.');
	for (const tab of tabs) await synced(tab);
	await server.stop();
	await tabs[1].keyboard.type(' Fourword.');
	await tabs[2].keyboard.type(' Fiveword.');
	await tabs[2].waitForTimeout(1000);
	await server.restore(backup);
	for (const tab of tabs) await expect(message(tab)).toBeVisible({ timeout: 30_000 });
	await expect(noteText(tabs[0])).toHaveText('Monday.');
	await expect(noteText(tabs[1])).toHaveText('Monday.');
	await expect(noteText(tabs[2])).toHaveText('In a tin.');
	await tabs[1].bringToFront();
	await noteText(tabs[1]).click();
	await tabs[1].keyboard.press('Control+End');
	await tabs[1].keyboard.type(' Sixword.');
	await expect.poll(() => says(page, ws, note)).toBe('Monday. Sixword.');
	const kept = await recovered(tabs[0]);
	for (const word of ['One', 'Two', 'Three', 'Four', 'Five'])
		expect(kept.split(`${word}word`), word).toHaveLength(2);
	await expect(tabs[0].getByRole('article')).toHaveCount(2);
	await context.close();
});

routed('stopping, starting and going slow is never taken for a restore', async ({ browser }) => {
	const { page, context } = await server.setUp(browser);
	const { ws, note, at } = await harbor(page);
	await open(page, at);
	server.backup();
	await page.keyboard.type(' This week.');
	await expect.poll(() => says(page, ws, note)).toBe('Monday. This week.');
	for (let i = 1; i <= 2; i++) {
		await server.stop();
		await page.keyboard.type(` Down ${i}.`);
		await page.waitForTimeout(700);
		await server.start();
		await expect
			.poll(() => says(page, ws, note).catch(() => ''), { timeout: 40_000 })
			.toContain(`Down ${i}.`);
	}
	await page.route('**/api/v1/**', async (route) => {
		await new Promise((r) => setTimeout(r, 1500));
		await route.continue();
	});
	await page.keyboard.type(' Slowly.');
	await expect
		.poll(() => says(page, ws, note), { timeout: 30_000 })
		.toBe('Monday. This week. Down 1. Down 2. Slowly.');
	await expect(message(page)).toHaveCount(0);
	await page.unroute('**/api/v1/**');
	expect(await recovered(page)).toContain('No recovered text');
	await context.close();
});

test('an old database file put back by hand is noticed too', async ({ browser }) => {
	const { page, context } = await server.setUp(browser);
	const { ws, note, at } = await harbor(page);
	await synced(page);
	await server.stop();
	const copy = server.copyDatabase();
	await server.start();
	await open(page, at);
	await page.keyboard.type(' This week.');
	await expect.poll(() => says(page, ws, note)).toBe('Monday. This week.');
	await synced(page);
	await server.stop();
	server.putDatabase(copy);
	await server.start();
	await expect(message(page)).toContainText('kept in Recovered text', { timeout: 30_000 });
	await expect(noteText(page)).toHaveText('Monday.');
	expect(await recovered(page)).toContain('Monday. This week.');
	await context.close();
});

test('with no room left on the device nothing goes, and it is kept once there is', async ({
	browser
}) => {
	const { page, context } = await server.setUp(browser);
	const { ws, note, at } = await harbor(page);
	// The browser refuses to store more, for as long as `full` is set.
	await page.addInitScript(() => {
		const add = IDBObjectStore.prototype.add;
		IDBObjectStore.prototype.add = function (...args) {
			if (this.name === 'texts' && localStorage.getItem('full'))
				throw new DOMException('No room.', 'QuotaExceededError');
			return add.apply(this, args);
		};
	});
	await open(page, at);
	const backup = server.backup();
	await page.keyboard.type(' This week.');
	await expect.poll(() => says(page, ws, note)).toBe('Monday. This week.');
	await synced(page);
	await page.evaluate(() => localStorage.setItem('full', '1'));
	await server.restore(backup);
	const full = page.locator('.toast').filter({ hasText: 'could not be put in Recovered text' });
	await expect(full).toBeVisible({ timeout: 30_000 });
	await page.keyboard.type(' And on.');
	await page.waitForTimeout(1500);
	await expect(noteText(page)).toHaveText('Monday. This week. And on.');
	expect(await says(page, ws, note)).toBe('Monday.');
	await page.evaluate(() => localStorage.removeItem('full'));
	await page.reload();
	await expect(message(page)).toContainText('kept in Recovered text');
	expect(await recovered(page)).toContain('Monday. This week. And on.');
	await context.close();
});

test('an answer being written to a comment that is gone is kept', async ({ browser }) => {
	const { page, context } = await server.setUp(browser);
	const { ws, note, at } = await harbor(page);
	const backup = server.backup();
	await startThread(page, ws, note, 'Which harbor?');
	await page.goto(at);
	await expect(noteText(page)).toContainText('Monday.');
	await showComments(page);
	const thread = page.getByRole('article', { name: 'Comments on the note' });
	await thread.getByRole('button', { name: 'On the whole note' }).click();
	const reply = thread.getByRole('textbox');
	await reply.click();
	await page.keyboard.type('Replyword');
	await server.restore(backup);
	await expect(message(page)).toContainText('kept in Recovered text', { timeout: 30_000 });
	await expect(thread).toHaveCount(0);
	const kept = await recovered(page);
	expect(kept).toContain('Which harbor?');
	expect(kept).toContain('Replyword');
	expect(
		await page.evaluate(() =>
			Object.keys(localStorage).filter((k) => k.startsWith('preston.drafts'))
		)
	).toEqual([]);
	await context.close();
});

test('a quick note goes on when it was not sent yet, and is kept when it was', async ({
	browser,
	isMobile
}) => {
	const { page, context } = await server.setUp(browser);
	const { ws } = await harbor(page);
	const quick = page.getByRole('dialog', { name: 'Quick note' });
	const start = async () => {
		if (isMobile) await page.locator('nav.tabs').getByRole('button', { name: 'Quick note' }).tap();
		else await page.keyboard.press('n');
		await expect(quick.locator('.doc-body[contenteditable="true"]:visible')).toBeVisible();
	};
	const bodies = async () =>
		(await apiCall(page, 'GET', `/notebooks/${ws}/notes`)).body.items?.map(
			(n: { body: string }) => n.body
		);
	await page.goto('/');
	await synced(page);
	const backup = server.backup();
	await start();
	await server.stop();
	await page.keyboard.type('Oneword.');
	await page.waitForTimeout(1000);
	await server.restore(backup);
	await expect(message(page)).toBeVisible({ timeout: 30_000 });
	await page.keyboard.type(' Twoword.');
	// The first request may still go to the server that was stopped: then it asks again.
	await expect.poll(() => bodies().catch(() => [])).toContain('Oneword. Twoword.');
	await expect(quick).toBeVisible();

	// The backup is from before it: by now it was sent, and it is gone.
	await server.restore(backup);
	await expect(quick).toBeHidden({ timeout: 30_000 });
	expect(await bodies()).not.toContain('Oneword. Twoword.');
	expect(await recovered(page)).toContain('Oneword. Twoword.');
	await context.close();
});

test('today’s note, begun after the backup, is kept by its day, and begins again', async ({
	browser
}) => {
	const { page } = await server.setUp(browser);
	const { ws } = await harbor(page);
	const backup = server.backup();
	const daily = async (): Promise<{ id: string; name: string; body: string }[]> =>
		(await apiCall(page, 'GET', `/notebooks/${ws}/notes`)).body.items.filter(
			(n: { day: string | null }) => n.day
		);
	await page.goto('/today');
	await noteText(page).click();
	await page.keyboard.type('Dayword.');
	await expect.poll(async () => (await daily()).map((n) => n.body.trim())).toEqual(['Dayword.']);
	const [{ id, name }] = await daily();
	await synced(page);

	await server.restore(backup);
	await expect(message(page)).toBeVisible();
	// The page is ready for the day again, and what is written is one note, by the same ID.
	await page.goto('/today');
	await noteText(page).click();
	await page.keyboard.type('Afterword.');
	await expect.poll(async () => (await daily()).map((n) => n.body.trim())).toEqual(['Afterword.']);
	expect((await daily())[0].id).toBe(id);
	const kept = await recovered(page);
	expect(kept).toContain('Dayword.');
	expect(kept).toContain(name);
	expect(kept).not.toContain('Untitled');
});

test('thousands of notes are kept without freezing the page', async ({ browser }) => {
	const { page, context } = await server.setUp(browser);
	const { ws, sub, at } = await harbor(page);
	const backup = server.backup();
	// As another device would send them, with the app not there to take in each as it comes.
	await page.goto('/healthz');
	const typed = Array.from({ length: 2000 }, (_, i) => {
		const text = new PlainDoc(i + 1);
		text.set(`Line${i}. The boat is in the harbor, and the paint is on the shelf.`);
		return text.take();
	});
	await page.evaluate(
		async ({ ws, sub, typed }) => {
			const created_by = (await (await fetch('/api/v1/me')).json()).id;
			for (let from = 0; from < typed.length; from += 100) {
				const op = (i: number, entity: string, id: string, fields: object) => ({
					opId: crypto.randomUUID(),
					entity,
					id,
					hlc: `${Date.now()}-${i.toString(16).padStart(4, '0')}-another`,
					fields: { ...fields, deleted_at: null }
				});
				const ops = typed.slice(from, from + 100).flatMap((data, i) => {
					const id = crypto.randomUUID();
					const place = { subnotebook_id: sub, unfiled_by: null, parent_id: null, created_by };
					return [
						op(i, 'note', id, { ...place, title: `Word${from + i}.`, sort_key: 'a1' }),
						op(i, 'note_update', crypto.randomUUID(), { note_id: id, data })
					];
				});
				const res = await fetch(`/api/v1/notebooks/${ws}/sync/push`, {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ schema: 1, ops })
				});
				const { results } = await res.json();
				const bad = results?.find((r: { status: string }) => r.status !== 'applied');
				if (!res.ok || bad) throw new Error(`${res.status} ${JSON.stringify(bad)}`);
			}
		},
		{ ws, sub, typed }
	);
	await open(page, at);
	await expect.poll(() => stored(page), { timeout: 30_000 }).toContain('Word1999.');
	await synced(page);
	// The longest the page stood still, from here on.
	await page.evaluate(() => {
		const w = window as unknown as { longest: number };
		w.longest = 0;
		let last = performance.now();
		setInterval(() => {
			const now = performance.now();
			w.longest = Math.max(w.longest, now - last);
			last = now;
		}, 10);
	});
	await server.restore(backup);
	await expect(message(page)).toBeVisible({ timeout: 60_000 });
	await expect(noteText(page)).toHaveText('Monday.');
	await noteText(page).click();
	await page.keyboard.press('Control+End');
	await page.keyboard.type(' And on.');
	await expect(noteText(page)).toHaveText('Monday. And on.');
	await expect(message(page)).toContainText('is kept in Recovered text', { timeout: 60_000 });
	const longest = await page.evaluate(() => (window as unknown as { longest: number }).longest);
	console.log(`the page stood still for ${Math.round(longest)} ms at most`);
	expect(longest).toBeLessThan(1000);
	const all = await stored(page);
	expect(all.split(MISSING)).toHaveLength(2001);
	for (const i of [0, 999, 1999]) expect(all).toContain(`Line${i}. The boat is in the harbor`);
	await context.close();
});

routed(
	'a picture not sent yet goes where its note is, or to Recovered text without it',
	async ({ browser }) => {
		const { page, context } = await server.setUp(browser);
		const { ws, at } = await harbor(page);
		const backup = server.backup();
		const later = await make(page, ws, 'notes', { title: 'Later', body: 'Since.' });
		await context.route('**/notes/*/attachments*', (route) => route.abort());
		for (const [to, name, says] of [
			[at, 'boat.png', 'Monday.'],
			[noteAt(ws, later), 'map.png', 'Since.']
		]) {
			await open(page, to!, says);
			await paste(page, name!);
			await shows(page, name!.replace('.png', ''));
			await synced(page);
		}
		expect(await waitingHere(page)).toBe(2);
		await server.restore(backup);
		await expect(message(page)).toBeVisible();
		await context.unroute('**/notes/*/attachments*');
		await page.reload();
		await expect.poll(() => files(page, ws)).toEqual(['boat.png']);
		await expect.poll(() => waitingHere(page)).toBe(0);
		await page.goto('/recovered');
		const map = page.getByRole('article', { name: 'map.png' });
		await expect(map).toHaveCount(1);
		await expect
			.poll(() => map.locator('img').evaluate((i: HTMLImageElement) => i.naturalWidth))
			.toBe(40);
		await expect(page.getByRole('article', { name: 'boat.png' })).toHaveCount(0);
	}
);
