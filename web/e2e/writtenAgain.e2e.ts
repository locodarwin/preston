// The server is updated to one that writes notes' texts otherwise, and writes those it
// has again, while devices have the older words, a history that is open and typing that
// they have not sent. A real server, stopped and started.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from './test';
import { apiCall, held, makeSubnotebook, noteAt, noteText, serverNote, synced } from './helpers';
import { OwnServer } from './ownServer';

test.describe.configure({ timeout: 120_000 });

let server: OwnServer;
test.beforeEach(async () => {
	server = await OwnServer.start(`${test.info().project.name}-${test.info().testId}`);
});
test.afterEach(() => server.end());

const FOLD =
	'\n\n- Harbor\n\n  <details open>\n  <summary>Nets</summary>\n\n  Mended by May\n\n  </details>\n\nBy the quay.';
const OLD = 'It was *not—*&#97;nd **never** again.\n\n- Harbor\n\nBy the quay.';
const NEW = OLD.replace(/\n\n- Harbor[^]*/, FOLD);

/** Changes the database while the server is stopped. */
function change(edit: (db: DatabaseSync) => void) {
	const db = new DatabaseSync(join(server.dir, 'data/preston.db'));
	edit(db);
	db.close();
}
const log = () => readFileSync(join(server.dir, 'server.log'), 'utf8');

/** The words are there with their looks, and the fold in the list. */
async function whole(page: Page, typed: string) {
	const text = noteText(page);
	await expect(text.locator('p').first()).toHaveText(`It was not—and never again.${typed}`);
	await expect(text.locator('em')).toHaveText('not—');
	await expect(text.locator('strong')).toHaveText('never');
	await expect(text.locator('li')).toContainText('Mended by May');
}
async function typeInFirst(page: Page, words: string) {
	await noteText(page).locator('p').first().click();
	await page.keyboard.press('End');
	await page.keyboard.type(words);
}
async function nothingRecovered(page: Page) {
	await page.goto('/recovered');
	await expect(page.getByText('No recovered text')).toBeVisible();
}

test('texts written again reach every device, with what was typed meanwhile, and take nothing from it', async ({
	browser
}) => {
	const { page: first } = await server.setUp(browser);
	const ws = (await apiCall(first, 'GET', '/notebooks')).body[0].id as string;
	const { notes } = await makeSubnotebook(first, ws, { name: 'Low Water' }, [
		{ title: 'Arrival', body: NEW },
		{ title: 'Departure', body: NEW }
	]);
	const [arrival, departure] = notes as [string, string];
	const written = (await serverNote(first, ws, arrival)).body as string;
	expect(written).toContain('Mended by May');
	await apiCall(first, 'PATCH', `/notebooks/${ws}/notes/${arrival}`, { body: 'Only this.' });
	await apiCall(first, 'PATCH', `/notebooks/${ws}/notes/${arrival}`, { body: NEW });
	await first.context().close();

	// As a Preston before the last renderer left them.
	await server.stop();
	change((db) => {
		db.prepare('UPDATE notes SET body = ? WHERE body = ?').run(OLD, written);
		db.prepare('UPDATE note_versions SET body = ? WHERE body = ?').run(OLD, written);
	});
	await server.start();

	// One device has the note open, and another its history.
	const { page: one } = await server.secondDevice(browser);
	await one.goto(noteAt(ws, arrival));
	await whole(one, '');
	expect((await serverNote(one, ws, arrival)).body).toBe(OLD);
	const { page: two } = await server.secondDevice(browser);
	await two.goto(noteAt(ws, arrival));
	await whole(two, '');
	await synced(one);
	await synced(two);
	await two.getByRole('button', { name: 'More for this note' }).click();
	await two
		.getByRole('menuitem', { name: 'History', exact: true })
		.or(two.getByRole('button', { name: 'History', exact: true }))
		.click();
	const history = two.getByRole('dialog', { name: 'History of Arrival' });
	const versions = history.getByRole('list', { name: 'Versions' }).getByRole('button');
	await expect(versions).toHaveCount(3);
	await versions.last().click();
	await history.getByRole('button', { name: 'Compared with now' }).click();

	// The server is away for its update, and the first types on.
	await server.stop();
	await typeInFirst(one, ' Low tide.');
	change((db) => db.prepare("DELETE FROM instance_setting WHERE key = 'body_renderer'").run());
	await expect.poll(async () => (await held(one)).outbox).toBe(1);
	await server.start();
	expect(log()).toMatch(/texts again.*written=2/);

	const says = async (id: string) => (await serverNote(one, ws, id)).body as string;
	await expect
		.poll(() => says(arrival), { timeout: 30_000 })
		.toBe(written.replace('again.', 'again. Low tide.'));
	expect(await says(departure)).toBe(written);
	await synced(one);
	await whole(one, ' Low tide.');

	// The version in the history that is open has the words it has now: only what was typed
	// since is another, and putting it back takes nothing else.
	await expect(history.locator('ins')).toHaveText([/Low tide\./], { timeout: 30_000 });
	await expect(history.locator('del')).toHaveCount(0);
	await history.getByRole('button', { name: 'Restore this version' }).click();
	await expect(history).toBeHidden();
	await whole(two, '');
	await expect.poll(() => says(arrival)).toBe(written);
	await whole(one, '');

	// One that no device had open yet.
	await one.goto(noteAt(ws, departure));
	await whole(one, '');
	await typeInFirst(one, ' High tide.');
	await expect.poll(() => says(departure)).toBe(written.replace('again.', 'again. High tide.'));
	for (const page of [one, two]) await nothingRecovered(page);
});
