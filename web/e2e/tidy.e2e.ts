// What takes up room, and Tidy: what is lost, unused or empty is found, goes in one step,
// and comes back with one Undo. The rule for what is empty is proved with the server's
// own tests; it waits an hour, so here its answer has the notes put in.
import { expect, routed, test, type Browser, type BrowserContext, type Page } from './test';
import { axe } from './axe';
import {
	apiCall,
	commandPalette,
	controlled,
	makeNote,
	newPerson,
	noteAt,
	noteText,
	SIGNED_OUT,
	synced
} from './helpers';

const LINK = '/notes?note=';
const GONE = '00000000-0000-4000-8000-00000000dead';

async function someone(browser: Browser) {
	const made = await newPerson(() => browser.newContext(SIGNED_OUT), 'Tilda');
	await synced(made.page);
	return { ...made, ws: made.notebook.id };
}
async function offline(context: BrowserContext, on: boolean) {
	await context.setOffline(on);
	for (const p of context.pages())
		await p.evaluate((on) => window.dispatchEvent(new Event(on ? 'offline' : 'online')), on);
}
/** Puts up a file with as many versions as there are sizes: its ID. */
const put = (page: Page, ws: string, name: string, sizes: number[]) =>
	page.evaluate(
		async ({ ws, name, sizes }) => {
			const send = async (path: string, size: number) => {
				const form = new FormData();
				form.append('file', new Blob([new Uint8Array(size)]), name);
				const res = await fetch(`/api/v1/notebooks/${ws}/${path}`, { method: 'POST', body: form });
				if (!res.ok) throw new Error(`${path}: ${res.status}`);
				return res.json();
			};
			const { file } = await send('file-uploads', sizes[0]!);
			for (const size of sizes.slice(1)) await send(`files/${file.id}/versions`, size);
			return file.id as string;
		},
		{ ws, name, sizes }
	);
const filesOf = async (page: Page, ws: string) => {
	const res = await page.context().request.get(`/api/v1/notebooks/${ws}/files`);
	const body = await res.json();
	return ((body.items ?? body) as { name: string }[]).map((f) => f.name).sort();
};
const isLive = async (page: Page, ws: string, id: string) => {
	const res = await page.context().request.get(`/api/v1/notebooks/${ws}/notes/${id}`);
	return res.status() === 200 && (await res.json()).deleted_at == null;
};
const list = (page: Page, name: string) => page.getByRole('list', { name });
const undo = (page: Page) => page.getByRole('button', { name: 'Undo' }).first();

test('old versions and unused files go, with what that frees, and come back', async ({
	browser
}) => {
	test.slow();
	const { page, context, ws } = await someone(browser);
	const used = await put(page, ws, 'used.txt', [3000, 2000, 1000]);
	await put(page, ws, 'loose.txt', [500]);
	await makeNote(page, ws, { title: 'Uses it', body: `[f](/files?file=${used})` });
	await page.goto(`/files/space?ws=${ws}`);
	const old = list(page, 'Old versions');
	const unused = list(page, 'Files no note uses');
	await expect(old.getByRole('listitem')).toHaveCount(1);
	await expect(old).toContainText('2 old versions');
	await expect(unused.getByRole('listitem')).toHaveCount(1);
	await expect(unused).toContainText('loose.txt');
	await expect(list(page, 'Largest files').getByRole('listitem').first()).toContainText('used.txt');
	await axe(page);

	// With the keyboard alone.
	await old.getByRole('checkbox', { name: 'used.txt' }).focus();
	await page.keyboard.press('Space');
	const drop = page.getByRole('button', { name: /^Delete 2 old versions, .+: Old versions$/ });
	await drop.focus();
	await page.keyboard.press('Enter');
	await expect(page.getByText(/Deleted 2 old versions, which frees/)).toBeVisible();
	await expect(page.getByText('No file has an old version.')).toBeVisible();
	const versions = async () => {
		const all = await apiCall(page, 'GET', `/notebooks/${ws}/file-versions`);
		return (all.body.items as { file_id: string }[]).filter((v) => v.file_id === used).length;
	};
	await expect.poll(versions).toBe(1);
	await undo(page).click();
	await expect(old).toContainText('2 old versions');
	await expect.poll(versions).toBe(3);

	await unused.getByRole('checkbox', { name: 'loose.txt' }).check();
	await page.getByRole('button', { name: /^Delete 1 file, .+: Files no note uses$/ }).click();
	await expect(page.getByText(/Moved 1 file to the trash/)).toBeVisible();
	await expect.poll(() => filesOf(page, ws)).toEqual(['used.txt']);
	await undo(page).click();
	await expect.poll(() => filesOf(page, ws)).toEqual(['loose.txt', 'used.txt']);

	// One that a note's text links to is asked about first.
	await list(page, 'Largest files').getByRole('checkbox', { name: 'used.txt' }).check();
	await page.getByRole('button', { name: /^Delete 1 file, .+: Largest files$/ }).click();
	const ask = page.getByRole('dialog', { name: "Delete what's in use?" });
	await expect(ask).toContainText('used.txt is used in 1 note.');
	await expect(ask).toContainText('It will show the file as deleted.');
	await ask.getByRole('button', { name: 'Cancel' }).click();
	expect(await filesOf(page, ws)).toEqual(['loose.txt', 'used.txt']);
	await context.close();
});

test('lost links and files are found and lead to their notes, also from the palette', async ({
	browser,
	isMobile
}) => {
	test.slow();
	const { page, context, ws } = await someone(browser);
	const binned = await makeNote(page, ws, { title: 'Binned' });
	const there = await makeNote(page, ws, { title: 'Still there' });
	const file = await put(page, ws, 'plan.txt', [10]);
	await makeNote(page, ws, {
		title: 'Has links',
		body: `[in the trash](${LINK}${binned}) [lost](${LINK}${GONE}) [fine](${LINK}${there}) [plan](/files?file=${file})`
	});
	for (const path of [`notes/${binned}`, `files/${file}`])
		expect((await apiCall(page, 'DELETE', `/notebooks/${ws}/${path}`)).status).toBeLessThan(300);
	await page.goto(`/?ws=${ws}`);
	const palette = await commandPalette(page, isMobile);
	await palette.getByRole('combobox').fill('Tidy');
	await palette.getByRole('option', { name: /^Tidy: lost links/ }).click();
	await expect(page.getByRole('heading', { level: 1, name: 'Tidy' })).toBeVisible();
	const links = list(page, 'Links that lead nowhere');
	await expect(links.getByRole('listitem')).toHaveCount(2);
	await expect(links).toContainText('“in the trash” leads to a note that is in the trash');
	await expect(links).toContainText('“lost” leads to a note that is gone for good');
	await expect(list(page, 'Missing pictures and files')).toContainText('plan.txt');
	await axe(page);
	await links.getByRole('link', { name: 'Has links' }).first().click();
	await expect(noteText(page)).toContainText('in the trash');
	await context.close();
});

routed(
	'empty notes go in one step with one undo, and one with words stays',
	async ({ browser }) => {
		test.slow();
		const { page, context, ws } = await someone(browser);
		const empty = [
			await makeNote(page, ws, { title: '' }),
			await makeNote(page, ws, { title: '' })
		];
		const typed = await makeNote(page, ws, { title: '' });
		const words = await makeNote(page, ws, { title: '', body: 'Words' });
		await page.route('**/untidy', async (route) => {
			const res = await route.fetch();
			const body = await res.json();
			await route.fulfill({
				response: res,
				json: { ...body, empty_notes: [...empty, typed, words] }
			});
		});
		await page.goto(`/tidy?ws=${ws}`);
		const notes = list(page, 'Empty notes');
		// This device sees the words in the last one, whatever it is told.
		await expect(notes.getByRole('listitem')).toHaveCount(3);
		await axe(page);

		// Words come to one from another device.
		const sent = await apiCall(page, 'PATCH', `/notebooks/${ws}/notes/${typed}`, {
			body: 'Typed elsewhere'
		});
		expect(sent.status, JSON.stringify(sent.body)).toBe(200);
		await page.getByRole('button', { name: /^Move \d empty notes to the trash$/ }).click();
		await expect(page.getByText(/^Moved \d empty notes to the trash$/)).toBeVisible();
		for (const id of empty) await expect.poll(() => isLive(page, ws, id)).toBe(false);
		expect(await isLive(page, ws, typed)).toBe(true);
		expect(await isLive(page, ws, words)).toBe(true);
		await undo(page).click();
		for (const id of empty) await expect.poll(() => isLive(page, ws, id)).toBe(true);
		await page.goto(noteAt(ws, typed));
		await expect(noteText(page)).toContainText('Typed elsewhere');
		await context.close();
	}
);

test('whether a file is in use is looked at as Delete is pressed, wherever that is', async ({
	browser,
	isMobile
}) => {
	test.slow();
	const { page, context, ws } = await someone(browser);
	const [plan, map] = [
		await put(page, ws, 'plan.txt', [30, 20]),
		await put(page, ws, 'map.txt', [40, 10])
	];
	const said = await makeNote(page, ws, { title: 'Says it', body: 'Nothing yet.' });
	const all = await apiCall(page, 'GET', `/notebooks/${ws}/file-versions`);
	const old = (all.body.items as { id: string; file_id: string; number: number }[]).find(
		(v) => v.file_id === map && v.number === 1
	)!;
	await page.goto(`/files/space?ws=${ws}`);
	const unused = list(page, 'Files no note uses');
	await expect(unused.getByRole('listitem')).toHaveCount(2);
	await unused.getByRole('checkbox', { name: 'plan.txt' }).check();
	await list(page, 'Old versions').getByRole('checkbox', { name: 'map.txt' }).check();
	// Another device writes it into a note and takes it out again: only the note's history has it.
	const says = (body: string) => apiCall(page, 'PATCH', `/notebooks/${ws}/notes/${said}`, { body });
	expect((await says(`[plan](/files?file=${plan})`)).status).toBe(200);
	const drop = page.getByRole('button', { name: /^Delete 1 file, .+: Files no note uses$/ });
	const ask = page.getByRole('dialog', { name: "Delete what's in use?" });
	await expect(async () => {
		// Its list has let go of it once the edit has come, and with it the button.
		if (await drop.isVisible()) await drop.click({ timeout: 1_000 });
		else await expect(unused.getByText('plan.txt')).toHaveCount(0);
		if (await ask.isVisible()) await ask.getByRole('button', { name: 'Cancel' }).click();
	}).toPass();
	expect(await filesOf(page, ws)).toEqual(['map.txt', 'plan.txt']);

	// An old version that a note shows by its own address.
	expect((await says(`![map](/api/v1/notebooks/${ws}/file-versions/${old.id}/file)`)).status).toBe(
		200
	);
	await page.getByRole('button', { name: /^Delete 1 old version,/ }).click();
	await expect(ask).toContainText('Version 1 is used by itself');
	await ask.getByRole('button', { name: 'Cancel' }).click();

	// In Files: the note is in Used in, and Delete asks, also for a folder around it.
	await page.goto(`/files?ws=${ws}&file=${map}`);
	if (isMobile) {
		await page.getByRole('button', { name: 'More for this file' }).click();
		await page.getByRole('menuitem', { name: 'Versions and details' }).click();
	}
	const about = page.getByRole('complementary', { name: 'About this file' });
	await expect(about.getByRole('link', { name: 'Says it' })).toBeVisible();
	await about.getByRole('button', { name: 'Delete version 1' }).click();
	await expect(ask).toContainText('Version 1 is used by itself');
	await ask.getByRole('button', { name: 'Cancel' }).click();
	await about.getByRole('button', { name: 'Delete file' }).click();
	await expect(ask).toContainText('map.txt is used in 1 note.');
	await ask.getByRole('button', { name: 'Delete' }).click();
	await expect.poll(() => filesOf(page, ws)).toEqual(['plan.txt']);
	await context.close();
});

test('without a connection both pages say what they know and what they do not', async ({
	browser
}) => {
	test.slow();
	const { page, context, ws } = await someone(browser);
	await put(page, ws, 'big.txt', [4000, 10]);
	const binned = await makeNote(page, ws, { title: 'Binned' });
	await makeNote(page, ws, {
		title: 'Has links',
		body: `[old](${LINK}${binned}) [lost](${LINK}${GONE})`
	});
	expect((await apiCall(page, 'DELETE', `/notebooks/${ws}/notes/${binned}`)).status).toBeLessThan(
		300
	);
	await page.goto(`/tidy?ws=${ws}`);
	await expect(list(page, 'Links that lead nowhere').getByRole('listitem')).toHaveCount(2);
	await controlled(page);
	await synced(page);
	await offline(context, true);
	await page.reload();
	await expect(page.getByText("The server can't be reached")).toBeVisible();
	await expect(list(page, 'Links that lead nowhere').getByRole('listitem')).toHaveCount(1);
	await page.goto(`/files/space?ws=${ws}`);
	await expect(page.getByText('Finding these needs a connection.')).toBeVisible();
	await page.getByRole('checkbox', { name: 'big.txt' }).first().check();
	await page.getByRole('button', { name: /^Delete 1 old version,/ }).click();
	// Whether something else uses it isn't known here.
	const ask = page.getByRole('dialog', { name: 'Delete anyway?' });
	await expect(ask).toContainText("Without a connection, Preston can't tell");
	await ask.getByRole('button', { name: 'Delete' }).click();
	await expect(page.getByText('No file has an old version.')).toBeVisible();
	await offline(context, false);
	// Asked again once it is there.
	await expect(list(page, 'Files no note uses')).toContainText('big.txt');
	await context.close();
});
