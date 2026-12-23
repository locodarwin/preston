// Two people who begin to write in the same new line at the same moment: every letter is
// there once, for both, also after an Enter elsewhere. More of it, with letters on their
// way for longer, is in src/lib/docs/liveText.spec.ts.
import { expect, test, type Page } from '@playwright/test';
import { apiCall, makeNote, makeSubnotebook, noteAt, noteText, OWNER, serverNote } from './helpers';

test.use({ storageState: OWNER });

const lines = (page: Page) =>
	noteText(page).evaluate((el) =>
		[...el.querySelectorAll('p')].map((p) => {
			const copy = p.cloneNode(true) as HTMLElement;
			for (const x of copy.querySelectorAll('.peer-caret')) x.remove();
			return copy.textContent!.replaceAll('\u2060', '');
		})
	);

/** Has all that a page sends and hears on its way for a while, as over a distance. */
const slowly = (page: Page, ms: number) =>
	page.routeWebSocket(/.*/, (socket) => {
		const server = socket.connectToServer();
		socket.onMessage((m) => void setTimeout(() => server.send(m), ms));
		server.onMessage((m) => void setTimeout(() => socket.send(m), ms));
	});

test('two people begin the same new line at once', async ({ page, browser }) => {
	await page.goto('/');
	const ws: string = (await apiCall(page, 'POST', '/notebooks', { name: `Line ${Date.now()}` }))
		.body.id;
	const home = await makeSubnotebook(page, ws, { name: 'Shore' });
	const id = await makeNote(page, ws, { title: 'Shells', body: 'Shells', subnotebook_id: home.id });
	const other = await browser.newContext({ storageState: OWNER });
	const there = await other.newPage();
	for (const p of [page, there]) {
		await slowly(p, 300);
		await p.goto(noteAt(ws, id));
		await expect(noteText(p)).toContainText('Shells');
	}
	const end = async (p: Page) => {
		await noteText(p).focus();
		await p.keyboard.press('ControlOrMeta+End');
		await p.waitForTimeout(150);
	};
	await end(page);
	await page.keyboard.press('Enter');
	await expect(noteText(there).locator('p')).toHaveCount(2);
	await end(there);
	const delay = 30;
	await Promise.all([
		page.keyboard.type('abcdefghij', { delay }),
		there.keyboard.type('0123456789', { delay })
	]);
	await page.keyboard.press('ControlOrMeta+Home');
	// As soon as the other's letters are here: what the other's side made of them is not yet.
	await noteText(page).getByText('9').waitFor();
	await page.keyboard.press('Enter');
	for (const p of [page, there]) {
		await expect.poll(async () => (await lines(p)).length).toBe(3);
		await expect.poll(async () => (await lines(p))[2].length).toBe(20);
		const [, , last] = await lines(p);
		expect(last.replace(/\d/g, '')).toBe('abcdefghij');
		expect(last.replace(/\D/g, '')).toBe('0123456789');
	}
	await expect
		.poll(async () => (await serverNote(page, ws, id)).body)
		.toMatch(/(?=.*a.*b.*c.*j)(?=.*0.*1.*2.*9)^.{20}$/m);
	await other.close();
});
