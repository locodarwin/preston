import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { make, makeSubnotebook, newPerson, openNote, pageAt, SIGNED_OUT, synced } from './helpers';

// The caret stays where keys put it. The browser moves it at once and tells
// the editor a moment later; whatever the editor did in between used to put it
// back, and the next words or a pasted picture went in a few letters away
// (manuscript/readCursor.ts). Each test makes that moment happen every time.

test.skip(({ isMobile }) => isMobile, 'the keys that move it are a computer’s');

interface Live {
	getXmlFragment(name: string): {
		get(i: number): { clone(): unknown };
		push(what: unknown[]): void;
	};
	transact(change: () => void, origin: string): void;
}
interface Shown extends HTMLElement {
	editor: { extensionManager: { extensions: { name: string; options: { document?: Live } }[] } };
}

/**
 * Four presses of an arrow just as the focus comes to an editor, in a browser
 * too busy to say so until the editor has done all it does about its focus.
 */
async function focusAndBack(box: Locator) {
	await box.evaluate((el) => el.blur());
	await expect(box).not.toBeFocused();
	await box.evaluate(async (el) => {
		const back = (letters: number) => {
			for (; letters > 0; letters--) getSelection()!.modify('move', 'backward', 'character');
		};
		const later = (e: Event) => e.stopImmediatePropagation();
		window.addEventListener('selectionchange', later, true);
		// The last press comes right after the first of what the editor left for later.
		let last = 1;
		const { setTimeout } = window;
		window.setTimeout = ((work: () => void, ms?: number) =>
			setTimeout(() => {
				work();
				if (ms === 20) back(last--);
			}, ms)) as typeof setTimeout;
		el.focus();
		window.setTimeout = setTimeout;
		// No key comes before what the editor does at once.
		await Promise.resolve();
		back(3);
		await new Promise((done) => setTimeout(done, 60));
		back(last);
		window.removeEventListener('selectionchange', later, true);
		document.dispatchEvent(new Event('selectionchange'));
	});
}

/** Types a word, and a letter in the middle of it. */
async function keepsItsCaret(page: Page, box: Locator, text = box) {
	await page.keyboard.type('Look here');
	await expect(text).toHaveText('Look here');
	await focusAndBack(box);
	await page.keyboard.type('t');
	await expect(text).toHaveText('Look there');
}

/** A click puts the cursor where it lands, and not where the editor last had its own. */
async function goesWhereClicked(page: Page, box: Locator, text = box) {
	const was = (await text.innerText()).trim();
	await box.evaluate((el) => el.blur());
	await expect(box).not.toBeFocused();
	await text
		.locator('p')
		.first()
		.click({ position: { x: 1, y: 8 } });
	await page.keyboard.type('So: ');
	await expect(text).toHaveText(`So: ${was}`);
}

/** The same person's other device, at the same place. */
async function another(browser: Browser, page: Page): Promise<Page> {
	const context = await browser.newContext({
		storageState: await page.context().storageState(),
		baseURL: test.info().project.use.baseURL
	});
	const there = await context.newPage();
	await there.goto(page.url());
	return there;
}

async function start(page: Page, notebook: string) {
	return (await makeSubnotebook(page, notebook, { name: 'Low Water' })).id;
}

test('in a page and in a comment on it', async ({ browser }) => {
	const { page, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Sorrel');
	await openNote(page, notebook.id, { subnotebook_id: await start(page, notebook.id) });
	const body = page.getByLabel('Note', { exact: true });
	await body.click();
	await keepsItsCaret(page, body);

	// Someone else's line comes in between the keys and the browser saying so.
	await page.keyboard.press('End');
	await body.evaluate((el) => {
		const { extensions } = (el as Shown).editor.extensionManager;
		const doc = extensions.find((e) => e.name === 'collaboration')!.options.document!;
		const text = doc.getXmlFragment('default');
		for (let i = 0; i < 5; i++) getSelection()!.modify('move', 'backward', 'character');
		doc.transact(() => text.push([text.get(0).clone()]), 'elsewhere');
	});
	await page.keyboard.type('in ');
	await expect(body.locator('p')).toHaveText(['Look in there', 'Look there']);

	await page.getByRole('button', { name: /^Comments on this page/ }).click();
	await page.getByRole('button', { name: 'Comment on the note' }).first().click();
	const box = page.getByLabel('Your comment on the note');
	await expect(box).toBeFocused();
	await keepsItsCaret(page, box);
	await goesWhereClicked(page, box);
});

test('in the text a template’s pages start with', async ({ browser }) => {
	const { page, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Bracken');
	const subnotebook = await start(page, notebook.id);
	await page.goto(`/subnotebooks/${subnotebook}?ws=${notebook.id}&tab=bible`);
	await page
		.getByRole('navigation', { name: / pages$/ })
		.getByRole('button', { name: 'Templates' })
		.click();
	await page.getByRole('button', { name: 'Place', exact: true }).click();
	const box = page.getByRole('textbox', { name: 'Text pages start with' });
	await box.click();
	await page.keyboard.press('ControlOrMeta+a');
	await page.keyboard.press('Backspace');
	await keepsItsCaret(page, box);
	await goesWhereClicked(page, box);
});

test('in a scene', async ({ browser }) => {
	const { page, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Tansy');
	const subnotebook = await start(page, notebook.id);
	const scene = await make(page, notebook.id, 'sections', {
		subnotebook_id: subnotebook,
		kind: 'scene',
		sort_key: 'aA'
	});
	await page.goto(`/subnotebooks/${subnotebook}?ws=${notebook.id}&section=${scene}`);
	const text = page.locator(`.ms-section[data-id="${scene}"] .ms-text`);
	await text.click();
	const box = page.getByRole('textbox', { name: 'Low Water' });
	await expect(box).toBeFocused();
	await keepsItsCaret(page, box, text);
	await goesWhereClicked(page, box, text);
});

// Left at the end of the second line, for the title or the palette, while a line
// comes in above it: back again, that is still where the cursor is. Firefox puts
// its own a line away.
for (const [where, by] of [
	['a note', 'its title'],
	['a note', 'the palette'],
	['a scene', 'the palette']
] as const)
	test(`back in ${where} from ${by}, with a line of someone else’s above`, async ({ browser }) => {
		const { page, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Yarrow');
		const subnotebook = await start(page, notebook.id);
		const paged = where === 'a note';
		if (paged)
			await page.goto(
				pageAt(notebook.id, await openNote(page, notebook.id, { subnotebook_id: subnotebook }))
			);
		else {
			const scene = await make(page, notebook.id, 'sections', {
				subnotebook_id: subnotebook,
				kind: 'scene',
				sort_key: 'aA'
			});
			await page.goto(`/subnotebooks/${subnotebook}?ws=${notebook.id}&section=${scene}`);
		}
		const box = (p: Page) =>
			p.getByRole('textbox', { name: paged ? 'Note' : 'Low Water', exact: true });
		const lines = (p: Page) => (paged ? box(p) : p.locator('.ms-text')).locator('p');
		await lines(page).first().click();
		await page.keyboard.type('One.');
		await page.keyboard.press('Enter');
		await page.keyboard.type('Two.');
		await page.keyboard.press('Enter');
		await page.keyboard.type('Three.');
		await synced(page);
		const there = await another(browser, page);
		await expect(lines(there)).toHaveText(['One.', 'Two.', 'Three.']);
		await page.keyboard.press('ArrowUp');
		await page.keyboard.press('End');

		if (by === 'its title') await page.getByLabel('Note title').click();
		else await page.keyboard.press('ControlOrMeta+k');
		await expect(box(page)).not.toBeFocused();
		await lines(there).first().click();
		await there.keyboard.press('End');
		await there.keyboard.press('Enter');
		await there.keyboard.type('New.');
		await expect(lines(page)).toHaveText(['One.', 'New.', 'Two.', 'Three.']);
		await page.keyboard.press(by === 'its title' ? 'Enter' : 'Escape');
		await expect(box(page)).toBeFocused();
		await page.keyboard.type(' Here.');
		await expect(lines(page)).toHaveText(['One.', 'New.', 'Two. Here.', 'Three.']);
		await there.context().close();
	});
