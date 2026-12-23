// Writing the server refuses is kept on the device: Recovered text, reached
// from the message and from the link by the sync status, survives a reload
// and signing out and in, and goes only when the person deletes it.
import { expect, routed, test, type Page } from './test';
import { readFileSync } from 'node:fs';
import { axe } from './axe';
import {
	addSubnotebook,
	apiCall,
	atHome,
	freshSignIn,
	makeSubnotebook,
	newMember,
	newOwner,
	newPerson,
	openNote,
	noteAt,
	noteText,
	SIGNED_OUT,
	synced
} from './helpers';

test.use(SIGNED_OUT);

/** Has the server's answer to every push say the edits were refused, and why (or not). */
async function refuseAll(page: Page, message?: string) {
	await page.route('**/sync/push', async (route) => {
		const { ops } = route.request().postDataJSON() as { ops: { opId: string }[] };
		await route.fulfill({
			json: { results: ops.map((op) => ({ opId: op.opId, status: 'rejected', message })) }
		});
	});
}

routed(
	'refused words and a refused subnotebook are kept, to save and delete',
	async ({ browser, isMobile }) => {
		test.skip(!!isMobile, 'the phone has its own test');
		const { page, context, notebook, email } = await newPerson(
			() => browser.newContext(SIGNED_OUT),
			'Reva'
		);
		await openNote(page, notebook.id, { title: 'The harbor' });
		const link = page.getByRole('link', { name: /^Recovered text \(\d+\)$/ });
		await expect(link).toHaveCount(0);

		await refuseAll(page, 'This subnotebook takes no more changes.');
		await noteText(page).click();
		await page.keyboard.type('Ines looks for her brother.');
		const toast = page.getByRole('alert').filter({ hasText: 'kept in Recovered text' });
		await expect(toast).toContainText('This subnotebook takes no more changes.');
		await expect(link).toHaveAccessibleName('Recovered text (1)');
		await page.getByRole('button', { name: 'Show', exact: true }).click();
		await expect(page).toHaveURL(/\/recovered$/);
		const item = page.getByRole('article', { name: 'The harbor' });
		await expect(item).toContainText('Home');
		await expect(item).toContainText('This subnotebook takes no more changes.');
		await expect(item.getByRole('group')).toHaveText('Ines looks for her brother.');
		await axe(page);

		// A new subnotebook, refused with no reason.
		await page.unroute('**/sync/push');
		await refuseAll(page);
		await page.goto('/');
		await addSubnotebook(page, 'Windfall');
		await expect(link).toHaveAccessibleName('Recovered text (2)');
		await link.click();
		await expect(page.getByRole('article', { name: 'Windfall' })).toContainText(
			'The server gave no reason.'
		);

		// Still there after a reload, and after signing out and in again.
		await page.unroute('**/sync/push');
		await page.reload();
		await expect(page.getByRole('article')).toHaveCount(2);
		await page.getByRole('button', { name: 'Sign out', exact: true }).click();
		await expect(page).toHaveURL(/\/login/);
		const back = await freshSignIn(context, email);
		await back.goto('/recovered');
		await expect(back.getByRole('article')).toHaveCount(2);

		const kept = back.getByRole('article', { name: 'The harbor' });
		const saving = back.waitForEvent('download');
		await kept.getByRole('button', { name: 'Save The harbor as text' }).click();
		const file = await saving;
		expect(file.suggestedFilename()).toBe('The harbor.txt');
		expect(readFileSync(await file.path(), 'utf8')).toBe('Ines looks for her brother.\n');

		await kept.getByRole('button', { name: /^Delete/ }).click();
		await expect(kept).toHaveCount(0);
		await back.getByRole('button', { name: 'Undo', exact: true }).click();
		await expect(kept).toBeVisible();
		await kept.getByRole('button', { name: /^Delete/ }).click();
		await back
			.getByRole('article', { name: 'Windfall' })
			.getByRole('button', { name: /^Delete/ })
			.click();
		await expect(back.getByText('No recovered text')).toBeVisible();
		await expect(back.getByRole('link', { name: /^Recovered text \(/ })).toHaveCount(0);
		await context.close();
	}
);

routed('a phone has the link in its top bar', async ({ browser, isMobile }) => {
	test.skip(!isMobile, 'a phone');
	const { page, context, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Rhea');
	await openNote(page, notebook.id, { title: 'The harbor' });
	await refuseAll(page, 'No.');
	await noteText(page).click();
	await page.keyboard.type('Ines looks for her brother.');
	await expect(page.getByRole('alert').filter({ hasText: 'Recovered text' })).toBeVisible();
	await page.goto('/');
	await page.getByRole('link', { name: 'Recovered text (1)' }).tap();
	await expect(page.getByRole('article', { name: 'The harbor' })).toBeVisible();
	await axe(page);
	await context.close();
});

test('a note put in the trash long after everyone had its words says nothing is lost', async ({
	browser,
	isMobile
}) => {
	test.skip(!!isMobile, 'the same notes on a phone');
	const { page: owner } = await newOwner(browser, 'Owen');
	const ada = await newMember(owner, () => browser.newContext(SIGNED_OUT), 'Ada');
	const { page, notebook } = ada;
	const { id } = await makeSubnotebook(page, notebook.id, { name: 'Low Water' });
	const at = await openNote(page, notebook.id, { subnotebook_id: id, title: 'The harbor' });
	await noteText(page).click();
	await page.keyboard.type('Everyone has read this.');
	// Straight on to somewhere with no notes, in the app.
	const go = (href: string) =>
		page.evaluate((to) => {
			const a = document.createElement('a');
			a.href = to;
			document.body.append(a);
			a.click();
			a.remove();
		}, href);
	await go('/');
	await atHome(page);
	await synced(page);
	await page.waitForTimeout(6000);
	const gone = { deleted_at: new Date().toISOString() };
	const done = await apiCall(owner, 'PATCH', `/notebooks/${notebook.id}/notes/${at}`, gone);
	expect(done.status).toBeLessThan(300);
	await page.waitForTimeout(1000);
	await go(`/subnotebooks/${id}?ws=${notebook.id}`);
	await expect(page.getByRole('navigation', { name: 'Notes in Low Water' })).toBeVisible();
	await page.waitForTimeout(1500);
	await expect(page.getByRole('link', { name: /^Recovered text/ })).toHaveCount(0);
	await expect(page.getByRole('alert').filter({ hasText: 'lost their place' })).toHaveCount(0);
});

test('words moved into a line of a note that is deleted meanwhile are in Recovered text', async ({
	browser,
	isMobile
}) => {
	test.skip(!!isMobile, 'the same notes on a phone');
	const { page, context, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Ines');
	const { id } = await makeSubnotebook(page, notebook.id, { name: 'Low Water' });
	const at = await openNote(page, notebook.id, { subnotebook_id: id, title: 'The harbor' });
	const other = await browser.newContext({
		storageState: await context.storageState(),
		baseURL: test.info().project.use.baseURL
	});
	const laptop = await other.newPage();
	const says = (p: Page, want: string[]) =>
		expect(noteText(p).locator('p')).toHaveText(want, { timeout: 15_000 });
	await noteText(page).click();
	await page.keyboard.type('Low tide.');
	await page.keyboard.press('Enter');
	await page.keyboard.type('Two piers.');
	await laptop.goto(noteAt(notebook.id, at));
	await says(laptop, ['Low tide.', 'Two piers.']);

	// On the laptop, offline: the last words of the second line are cut and put at the end of the first.
	await other.setOffline(true);
	await noteText(laptop).locator('p').nth(1).click();
	await laptop.keyboard.press('End');
	for (let i = 0; i < ' piers.'.length; i++) await laptop.keyboard.press('Shift+ArrowLeft');
	await laptop.keyboard.press('ControlOrMeta+x');
	await says(laptop, ['Low tide.', 'Two']);
	await noteText(laptop).locator('p').first().click();
	await laptop.keyboard.press('End');
	await laptop.keyboard.press('ControlOrMeta+v');
	await says(laptop, ['Low tide. piers.', 'Two']);
	await laptop.waitForTimeout(700);

	// Meanwhile that first line goes.
	await noteText(page).locator('p').first().click({ clickCount: 3 });
	await page.keyboard.press('Backspace');
	await page.keyboard.press('Delete');
	await says(page, ['Two piers.']);
	await synced(page);
	await other.setOffline(false);
	await laptop.evaluate(() => window.dispatchEvent(new Event('online')));
	for (const p of [page, laptop]) await says(p, ['Two']);
	await expect(
		laptop.getByRole('alert').filter({ hasText: 'Some of your words lost their place' })
	).toBeVisible();
	await laptop.getByRole('button', { name: 'Show', exact: true }).click();
	await expect(laptop.getByRole('article', { name: 'The harbor' })).toContainText('piers.');
	// Said where they were moved, and nowhere else.
	await expect(page.getByRole('link', { name: /^Recovered text/ })).toHaveCount(0);
	await other.close();
	await context.close();
});

routed(
	'words still to be read say so, and never that the page has to be loaded again',
	async ({ browser }) => {
		const { page, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Wren');
		const id = await openNote(page, notebook.id);
		await synced(page);
		await refuseAll(page, 'Not this time.');
		await noteText(page).click();
		await page.keyboard.type('Low tide at six.');
		await page.goto('/recovered');
		const kept = page.getByRole('article');
		await expect(kept).toContainText('Low tide at six.');
		// As when the page closed before they were read: put back to how they were kept at first.
		await page.evaluate(async (note) => {
			const done = <T>(r: IDBRequest<T>) =>
				new Promise<T>((ok, no) => {
					r.onsuccess = () => ok(r.result);
					r.onerror = () => no(r.error);
				});
			const { name } = (await indexedDB.databases()).find((d) => /recovered/.test(d.name!))!;
			const db = await done(indexedDB.open(name!));
			const texts = db.transaction('texts', 'readwrite').objectStore('texts');
			for (const r of await done(texts.getAll()))
				if (r.key === `note:${note}`) await done(texts.put({ ...r, parts: [], fresh: true }));
			db.close();
		}, id);
		await page.addInitScript(() => {
			const said: string[] = ((window as { said?: string[] }).said = []);
			new MutationObserver(() => {
				const text = document.querySelector('main article')?.textContent;
				if (text && said.at(-1) !== text) said.push(text);
			}).observe(document, { childList: true, subtree: true, characterData: true });
		});
		await page.reload();
		await expect(kept).toContainText('Low tide at six.');
		const said = await page.evaluate(() => (window as { said?: string[] }).said!);
		expect(said.length).toBeGreaterThan(1);
		expect(said.filter((s) => s.includes('Reload the page'))).toEqual([]);
	}
);
