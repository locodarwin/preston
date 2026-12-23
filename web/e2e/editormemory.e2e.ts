// An editor goes with the note it was for. One that is held on to keeps its note, and
// everything drawn of it, for as long as the app is open.
import { expect, test, type Page } from '@playwright/test';
import { makeNote, newOwner, noteAt, noteText, SIGNED_OUT } from './helpers';

test.use(SIGNED_OUT);
test.afterEach(({ browser }) => Promise.all(browser.contexts().map((c) => c.close())));

/** The editors in the page's memory once it has been tidied, shown or not, and its size. */
async function kept(page: Page) {
	const cdp = await page.context().newCDPSession(page);
	const proto = await cdp.send('Runtime.evaluate', { expression: 'HTMLDivElement.prototype' });
	await cdp.send('HeapProfiler.collectGarbage');
	// It tidies up itself before it looks.
	const { objects } = await cdp.send('Runtime.queryObjects', {
		prototypeObjectId: proto.result.objectId!
	});
	const { result } = await cdp.send('Runtime.callFunctionOn', {
		objectId: objects.objectId,
		functionDeclaration: `function () { return this.filter((d) => d.classList.contains('ProseMirror')).length }`,
		returnByValue: true
	});
	const { usedSize } = await cdp.send('Runtime.getHeapUsage');
	await cdp.detach();
	return { editors: result.value as number, mb: Math.round(usedSize / 1e5) / 10 };
}

/** Goes to an address inside the app, as a link does. */
const go = (page: Page, href: string) =>
	page.evaluate((href) => {
		const a = document.createElement('a');
		a.href = href;
		document.body.append(a);
		a.click();
		a.remove();
	}, href);

test('notes opened one after the other leave no editor behind', async ({ browser }) => {
	const { page, notebook } = await newOwner(browser, 'Lena');
	const two: { at: string; says: string }[] = [];
	for (const title of ['Harbor', 'Lighthouse']) {
		const says = `${title} first.`;
		const body = `${says}\n\n${'A line of words.\n\n'.repeat(60)}`;
		two.push({
			at: noteAt(notebook.id, await makeNote(page, notebook.id, { title, body })),
			says
		});
	}
	await page.goto(two[1].at);
	await expect(noteText(page)).toContainText(two[1].says);
	const byTurns = async (times: number) => {
		for (let i = 0; i < times; i++)
			for (const { at, says } of two) {
				await go(page, at);
				await expect(noteText(page)).toContainText(says);
			}
	};
	await byTurns(3);
	const before = await kept(page);
	await byTurns(15);
	const after = await kept(page);
	// The one that is shown, and one that may be on its way out.
	const measured = `${JSON.stringify(before)}, and after 30 more ${JSON.stringify(after)}`;
	expect(after.editors, measured).toBeLessThanOrEqual(2);
});
