// The cursor of someone writing in a note, when the note's editor is made again under
// them: as someone else locks and unlocks it, and as the server refuses what they typed.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { apiCall, makeNote, newPerson, noteAt, noteText, SIGNED_OUT, synced } from './helpers';

test.use(SIGNED_OUT);
test.afterEach(({ browser }) => Promise.all(browser.contexts().map((c) => c.close())));

/** A note open with the cursor after some of its words. */
async function writing(browser: Browser, body: string, after: string) {
	const { page, context, notebook } = await newPerson(
		() => browser.newContext({ ...SIGNED_OUT, serviceWorkers: 'block' }),
		'Ada'
	);
	const id = await makeNote(page, notebook.id, { title: 'Harbor log', body });
	// The editor comes back within some milliseconds; `slow` makes it that many.
	await page.addInitScript(() => {
		const all = Promise.all.bind(Promise);
		Promise.all = (async (of: Iterable<unknown>) => {
			const list = [...of];
			const { slow } = window as { slow?: number };
			if (slow && list.length > 15) await new Promise((go) => setTimeout(go, slow));
			return all(list);
		}) as typeof Promise.all;
	});
	await page.goto(noteAt(notebook.id, id));
	await expect(noteText(page)).toHaveText(body);
	await synced(page);
	await noteText(page).click();
	await page.keyboard.press('Control+Home');
	for (let i = 0; i < after.length; i++) await page.keyboard.press('ArrowRight');
	const me = (await apiCall(page, 'GET', '/me')).body.id as string;
	const lock = async (locked: boolean) => {
		const path = `/notebooks/${notebook.id}/notes/${id}`;
		const { status } = await apiCall(page, 'PATCH', path, { locked_by: locked ? me : null });
		expect(status).toBe(200);
		await expect(noteText(page)).toHaveAttribute('contenteditable', `${!locked}`);
	};
	return { page, context, lock };
}

/** Refuses the next words sent, once `go` is called. */
async function refuseNext(page: Page) {
	let go = () => {};
	const until = new Promise<void>((done) => (go = done));
	let heard = () => {};
	const asked = new Promise<void>((done) => (heard = done));
	let refused = false;
	await page.context().route('**/sync/push', async (route) => {
		const { ops } = route.request().postDataJSON() as { ops: { opId: string; entity: string }[] };
		if (refused || !ops.some((o) => o.entity === 'note_update')) return route.continue();
		refused = true;
		heard();
		await until;
		const results = ops.map(({ opId }) => ({
			...{ opId, status: 'rejected', code: 'invalid', message: 'Not this time.' }
		}));
		await route.fulfill({ json: { results } });
	});
	return { asked, go };
}

const inText = (page: Page) =>
	page.evaluate(() => !!document.activeElement?.closest('.doc-body[contenteditable="true"]'));

test('is back where it was once a note someone locked is unlocked', async ({ browser }) => {
	const { page, lock } = await writing(browser, 'High tide at six.', 'High');
	await lock(true);
	// What they go on typing for a moment does nothing: N would open a Quick note.
	await page.keyboard.type('n/n');
	await expect(page.getByRole('dialog')).toHaveCount(0);
	await lock(false);
	await expect.poll(() => inText(page)).toBe(true);
	await page.keyboard.type('est');
	await expect(noteText(page)).toHaveText('Highest tide at six.');
});

test('stays away when they went elsewhere while the note was locked', async ({ browser }) => {
	const { page, lock } = await writing(browser, 'High tide at six.', 'High');
	await lock(true);
	await noteText(page).click();
	await lock(false);
	await page.waitForTimeout(300);
	expect(await inText(page)).toBe(false);
});

test('is by the same words when those typed before it were refused, with every key since', async ({
	browser
}) => {
	const { page, context } = await writing(browser, 'High tide at six.', 'High');
	const { asked, go } = await refuseNext(page);
	await page.keyboard.type('er and higher');
	await asked;
	await page.evaluate(() => ((window as { slow?: number }).slow = 700));
	const keys = await context.newCDPSession(page);
	// A letter is two events, and the editor can go between them.
	const half = (type: 'rawKeyDown' | 'char') =>
		keys.send('Input.dispatchKeyEvent', {
			...{ type, key: 'y', code: 'KeyY', windowsVirtualKeyCode: 89 },
			...(type === 'char' ? { text: 'y' } : {})
		});
	await half('rawKeyDown');
	go();
	await page.waitForFunction(() => document.activeElement === document.body);
	await half('char');
	await page.keyboard.type('zq');
	await page.keyboard.press('Backspace');
	await page.keyboard.press('Enter');
	await page.keyboard.type('n');
	await expect(noteText(page)).toHaveAttribute('contenteditable', 'true');
	await expect.poll(() => inText(page)).toBe(true);
	await page.keyboard.type('o');
	await expect(noteText(page).locator('p')).toHaveText(['Highyz', 'no tide at six.']);
});

test('is not waited for once a note is closed, and the next key is a shortcut again', async ({
	browser,
	isMobile
}) => {
	test.skip(isMobile, 'a phone has no such keys');
	const { page } = await writing(browser, 'High tide at six.', 'High');
	await page.evaluate(() => (document.activeElement as HTMLElement).blur());
	const quick = page.getByRole('dialog', { name: 'Quick note' });
	for (let i = 0; i < 2; i++) {
		await page.keyboard.press('n');
		await expect(quick).toBeVisible();
		await expect.poll(() => inText(page)).toBe(true);
		await page.keyboard.press('Escape');
		await expect(quick).toHaveCount(0);
	}
});
