// Where a picture goes that takes a while to read, as a large one from a slow disk, with the person writing on and
// somebody else writing in the same line: where it was asked for. Longer random runs
// are in src/lib/docs/imagePlace.spec.ts.
import { expect, test, type Browser, type Page } from '@playwright/test';
import {
	anotherDevice,
	apiCall,
	makeNote,
	makeSubnotebook,
	newPerson,
	noteAt,
	noteText,
	pngBuffer,
	SIGNED_OUT,
	synced
} from './helpers';

/** A note open on two devices, by someone of their own: uploads are limited for each person. */
async function open(browser: Browser, body: string) {
	const { context, page } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Wren');
	await page.goto('/');
	const ws: string = (await apiCall(page, 'POST', '/notebooks', { name: `Place ${Date.now()}` }))
		.body.id;
	const home = await makeSubnotebook(page, ws, { name: 'Shore' });
	const id = await makeNote(page, ws, { title: 'Shells', body, subnotebook_id: home.id });
	const { other, page: there } = await anotherDevice(context);
	for (const p of [page, there]) {
		await p.goto(noteAt(ws, id));
		await expect(noteText(p)).toContainText(/\w+/.exec(body)![0]);
	}
	return { ws, id, page, there, close: () => Promise.all([other.close(), context.close()]) };
}

type Held = { held?: ((ok: boolean) => void)[] };
/** Holds the reading of each file until it is let go, by its number; or has it fail. */
async function holdFiles(page: Page) {
	await page.evaluate(() => {
		const held: ((ok: boolean) => void)[] = ((window as Held).held = []);
		const read = File.prototype.arrayBuffer;
		File.prototype.arrayBuffer = async function () {
			if (await new Promise<boolean>((go) => held.push(go))) return read.call(this);
			throw new DOMException('The file could not be read', 'NotReadableError');
		};
	});
	return {
		begun: (n: number) =>
			expect.poll(() => page.evaluate(() => (window as Held).held!.length)).toBe(n),
		letGo: (i: number, ok = true) =>
			page.evaluate(([i, ok]) => (window as Held).held![i as number](ok as boolean), [i, ok])
	};
}

/** Pastes pictures, or drops them right before a word. */
async function give(page: Page, names: string[], before?: string) {
	const data = pngBuffer(40, 30).toString('base64');
	await noteText(page).evaluate(
		(el, { data, names, before }) => {
			const dt = new DataTransfer();
			const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
			for (const name of names) dt.items.add(new File([bytes], name, { type: 'image/png' }));
			const init = { bubbles: true, cancelable: true };
			if (!before)
				return el.dispatchEvent(new ClipboardEvent('paste', { ...init, clipboardData: dt }));
			const all = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
			while (all.nextNode()) {
				const at = all.currentNode.textContent!.indexOf(before);
				if (at < 0) continue;
				const range = document.createRange();
				range.setStart(all.currentNode, at);
				range.setEnd(all.currentNode, at + 1);
				const { left, top, height } = range.getBoundingClientRect();
				const clientX = left + 1;
				const clientY = top + height / 2;
				el.dispatchEvent(new DragEvent('drop', { ...init, dataTransfer: dt, clientX, clientY }));
				return;
			}
		},
		{ data, names, before }
	);
}

/**
 * Puts the caret right before a word, and sees that it stays there: an editor that draws the
 * other's caret anew before it has read this move puts it back.
 */
async function caret(page: Page, before: string) {
	await noteText(page).focus();
	await expect(async () => {
		await noteText(page).evaluate((el, before) => {
			const all = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
			while (all.nextNode()) {
				const at = all.currentNode.textContent!.indexOf(before);
				if (at >= 0) return getSelection()!.collapse(all.currentNode, at);
			}
		}, before);
		await page.waitForTimeout(150);
		const after = await noteText(page).evaluate((el) => {
			const range = getSelection()!.getRangeAt(0).cloneRange();
			range.setEndAfter(el.lastChild!);
			const rest = range.cloneContents();
			for (const x of rest.querySelectorAll('[class*="caret"], [class*="cursor"]')) x.remove();
			return rest.textContent!.replaceAll('\u2060', '');
		});
		expect(after.slice(0, before.length)).toBe(before);
	}).toPass({ timeout: 5000 });
}
async function type(page: Page, before: string, words: string) {
	await caret(page, before);
	await page.keyboard.type(words);
}

/** The words of each line that has any, a picture as its name. */
const lines = (page: Page) =>
	noteText(page).evaluate((el) =>
		[...el.querySelectorAll('p')]
			.map((p) => {
				const copy = p.cloneNode(true) as HTMLElement;
				for (const img of copy.querySelectorAll('img')) {
					const name = img.alt ? `[${img.alt}]` : '';
					(img.closest('.doc-image') ?? img).replaceWith(name);
				}
				return copy.textContent!.trim();
			})
			.filter(Boolean)
	);
async function are(pages: Page[], want: string[]) {
	for (const p of pages) await expect.poll(() => lines(p)).toEqual(want);
}

test('pasted: where the caret was, with both writing on in the line', async ({ browser }) => {
	const { page, there, close } = await open(browser, 'The grey shell on the sand');
	const { begun, letGo } = await holdFiles(page);
	await caret(page, 'shell');
	await give(page, ['shot.png']);
	await begun(1);
	await page.keyboard.type('small ');
	await type(there, 'grey', 'very ');
	await expect(noteText(page)).toContainText('very grey small');
	await type(there, 'sand', 'wet ');
	await expect(noteText(page)).toContainText('wet sand');
	await type(page, 'The', 'So. ');
	await expect(noteText(there)).toContainText('So. The');
	await letGo(0);
	await are([page, there], ['So. The very grey [shot]', 'small shell on the wet sand']);
	// The caret is where the person took it.
	await page.keyboard.type('Then. ');
	await are([page, there], ['So. Then. The very grey [shot]', 'small shell on the wet sand']);
	await close();
});

test('several: each at its own place, in the order they were pasted', async ({ browser }) => {
	const { page, there, close } = await open(browser, 'One two three four');
	const { begun, letGo } = await holdFiles(page);
	await caret(page, 'three');
	await give(page, ['a.png']);
	await give(page, ['b.png']);
	await caret(page, 'four');
	await give(page, ['c.png']);
	await begun(3);
	await type(there, 'two', 'and ');
	await expect(noteText(page)).toContainText('One and two');
	for (const i of [2, 1, 0]) await letGo(i);
	await are([page, there], ['One and two [a]', '[b]', 'three [c]', 'four']);
	await close();
});

test('dropped: before the word it was dropped at', async ({ browser }) => {
	const { page, there, close } = await open(browser, 'The grey shell on the sand');
	const { begun, letGo } = await holdFiles(page);
	await give(page, ['shot.png'], 'shell');
	await begun(1);
	await type(there, 'grey', 'very ');
	await expect(noteText(page)).toContainText('very grey');
	await letGo(0);
	await are([page, there], ['The very grey [shot]', 'shell on the sand']);
	await close();
});

test('in a list and in a table', async ({ browser }) => {
	const { page, there, close } = await open(
		browser,
		'- red weed\n- green weed\n\n| Kind | Found |\n| --- | --- |\n| Crab | under stones |'
	);
	const { begun, letGo } = await holdFiles(page);
	await caret(page, 'weed');
	await give(page, ['weed.png']);
	await caret(page, 'stones');
	await give(page, ['crab.png']);
	await begun(2);
	await type(there, 'red', 'dark ');
	await type(there, 'under', 'mostly ');
	await expect(noteText(page)).toContainText('mostly under');
	await letGo(1);
	await letGo(0);
	await are(
		[page, there],
		[
			'dark red [weed]',
			'weed',
			'green weed',
			'Kind',
			'Found',
			'Crab',
			'mostly under [crab]',
			'stones'
		]
	);
	await close();
});

test('a picture that can’t be read leaves the words, and one that comes too late says so', async ({
	browser
}) => {
	const { page, there, close } = await open(browser, 'The grey shell on the sand');
	const { begun, letGo } = await holdFiles(page);
	await caret(page, 'shell');
	await give(page, ['shot.png']);
	await begun(1);
	await type(there, 'grey', 'very ');
	await expect(noteText(page)).toContainText('very grey');
	await letGo(0, false);
	await expect(page.getByRole('alert').first()).toBeVisible();
	await are([page, there], ['The very grey shell on the sand']);

	await give(page, ['late.png']);
	await begun(2);
	await synced(page);
	const others = page.locator('a[href="/trash"], a[href^="/subnotebooks/"]');
	await others.first().evaluate((a: HTMLElement) => a.click());
	await expect(noteText(page)).toBeHidden();
	await letGo(1);
	await expect(page.getByText('came too late to go in the text').first()).toBeAttached();
	await are([there], ['The very grey shell on the sand']);
	await close();
});

test('chosen in the dialog: where the caret was when it opened, also when it closed meanwhile', async ({
	browser
}) => {
	const { page, there, close } = await open(browser, 'The grey shell on the sand');
	const { begun, letGo } = await holdFiles(page);
	const picker = page.getByRole('dialog', { name: 'Insert an image' });
	const choose = async (name: string) => {
		await type(page, 'The', '/image');
		await page.keyboard.press('Enter');
		await expect(picker).toBeVisible();
		await picker.locator('input[type="file"]').setInputFiles({
			name,
			mimeType: 'image/png',
			buffer: pngBuffer(40, 30)
		});
	};
	await choose('early.png');
	await begun(1);
	await picker.getByRole('button', { name: 'Cancel' }).click();
	await expect(picker).toBeHidden();
	await choose('yes.png');
	await begun(2);
	// The first one goes in where it was asked for, and leaves the dialog open now alone.
	await letGo(0);
	await are([page, there], ['[early]', 'The grey shell on the sand']);
	await expect(picker).toBeVisible();
	// The other writes in the line, and one above it.
	await type(there, 'grey', 'very ');
	await caret(there, 'The');
	await there.keyboard.press('Enter');
	await there.keyboard.press('ArrowUp');
	await there.keyboard.type('Today:');
	await expect(noteText(page)).toContainText('Today:');
	await letGo(1);
	await expect(picker).toBeHidden();
	await are([page, there], ['[early]', 'Today:', '[yes]', 'The very grey shell on the sand']);
	await page.keyboard.type('Oh. ');
	await are([page, there], ['[early]', 'Today:', '[yes]', 'Oh. The very grey shell on the sand']);
	await close();
});
