import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import {
	makeSubnotebook,
	newPerson,
	noteText,
	noteTitle,
	openNote,
	SIGNED_OUT,
	synced
} from './helpers';

// The caret stays where keys put it. The browser moves it at once and tells
// the editor a moment later; whatever the editor did in between used to put it
// back, and the next words or a pasted picture went in a few letters away
// (docs/readCursor.ts). Each test makes that moment happen every time.

test.skip(({ isMobile }) => isMobile, 'the keys that move it are a computer’s');

interface Live {
	getXmlFragment(name: string): {
		get(i: number): { clone(): unknown };
		push(what: unknown[]): void;
	};
	transact(change: () => void, origin: string): void;
}
interface Shown extends HTMLElement {
	editor: {
		extensionManager: {
			extensions: {
				name: string;
				options: {
					document?: Live;
					provider?: { awareness: { emit(event: 'change', args: unknown[]): void } };
				};
			}[];
		};
	};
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

test('in a note and in a comment on it', async ({ browser }) => {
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

	await page.getByRole('button', { name: /^Comments on this note/ }).click();
	await page.getByRole('button', { name: 'Comment on the note' }).first().click();
	const box = page.getByLabel('Your comment on the note');
	await expect(box).toBeFocused();
	await keepsItsCaret(page, box);
	await goesWhereClicked(page, box);
});

test('in the text a template’s notes start with', async ({ browser }) => {
	const { page, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Bracken');
	const subnotebook = await start(page, notebook.id);
	await page.goto(`/subnotebooks/${subnotebook}?ws=${notebook.id}`);
	await page
		.getByRole('navigation', { name: /^Notes in / })
		.getByRole('button', { name: 'Templates' })
		.click();
	await page.getByRole('button', { name: 'Trip', exact: true }).click();
	const box = page.getByRole('textbox', { name: 'Text notes start with' });
	await box.click();
	await page.keyboard.press('ControlOrMeta+a');
	await page.keyboard.press('Backspace');
	await keepsItsCaret(page, box);
	await goesWhereClicked(page, box);
});

// Left at the end of the second line, for the title or the palette, while a line
// comes in above it: back again, that is still where the cursor is. Firefox puts
// its own a line away.
for (const by of ['its title', 'the palette'] as const)
	test(`back in a note from ${by}, with a line of someone else’s above`, async ({ browser }) => {
		const { page, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Yarrow');
		await openNote(page, notebook.id);
		const lines = (p: Page) => noteText(p).locator('p');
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

		if (by === 'its title') await noteTitle(page).click();
		else await page.keyboard.press('ControlOrMeta+k');
		await expect(noteText(page)).not.toBeFocused();
		await lines(there).first().click();
		await there.keyboard.press('End');
		await there.keyboard.press('Enter');
		await there.keyboard.type('New.');
		await expect(lines(page)).toHaveText(['One.', 'New.', 'Two.', 'Three.']);
		await page.keyboard.press(by === 'its title' ? 'Enter' : 'Escape');
		await expect(noteText(page)).toBeFocused();
		await page.keyboard.type(' Here.');
		await expect(lines(page)).toHaveText(['One.', 'New.', 'Two. Here.', 'Three.']);
		await there.context().close();
	});

// Someone else's cursor is drawn again each time it moves, also in the moment between a
// key and the browser saying where the cursor went.
test('moving it is no step to undo, also as someone else’s moves', async ({ browser }) => {
	const { page, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Tansy');
	await openNote(page, notebook.id);
	const body = noteText(page);
	await body.click();
	await page.keyboard.type('Low tide');
	// Past what undo takes as typed in one go.
	await page.waitForTimeout(700);
	await page.keyboard.type(' at noon');
	await body.evaluate(async (el) => {
		const { extensions } = (el as Shown).editor.extensionManager;
		const { awareness } = extensions.find((e) => e.name === 'collaborationCaret')!.options
			.provider!;
		for (let i = 0; i < 12; i++) {
			getSelection()!.modify('move', i % 4 === 3 ? 'forward' : 'backward', 'character');
			awareness.emit('change', [{ added: [], updated: [], removed: [] }, 'remote']);
			await new Promise((done) => setTimeout(done, 60));
		}
	});
	await page.keyboard.press('ControlOrMeta+z');
	await expect(body).toHaveText('Low tide');
	await page.keyboard.press('ControlOrMeta+Shift+z');
	await expect(body).toHaveText('Low tide at noon');
});
