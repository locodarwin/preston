import { expect, test, type Page } from '@playwright/test';
import type { Trial } from './main.js';

declare const window: Window & { trial: Trial };

const open = async (page: Page, text: string, more = '') => {
	const errors: string[] = [];
	page.on('pageerror', (error) => errors.push(error.message));
	await page.goto(`/?text=${encodeURIComponent(text)}${more}`);
	await page.waitForFunction(() => window.trial.service.status !== 'loading');
	return errors;
};
const marked = (page: Page) => page.locator('.misspelled').allTextContents();
/** Puts the cursor by a word: at its start, or after so many letters. */
const cursorAt = (page: Page, word: string, letters = 0) =>
	page.evaluate(
		([word, letters]) => {
			const { view } = window.trial;
			let at = -1;
			view.state.doc.descendants((node, pos) => {
				if (at < 0 && node.isText && node.text!.includes(word)) at = pos + node.text!.indexOf(word);
			});
			const { tr, selection } = view.state;
			const Selection = selection.constructor as unknown as {
				create(doc: typeof tr.doc, pos: number): typeof selection;
			};
			view.dispatch(tr.setSelection(Selection.create(tr.doc, at + letters)));
			view.focus();
		},
		[word, letters] as const
	);

test('marks misspellings, and only those', async ({ page }) => {
	const errors = await open(
		page,
		'Teh captain crossed the hall.|Ysolde’s well-knwon lantrn, and Mara’s café.|See https://exampel.com'
	);
	await expect(page.locator('.misspelled')).toHaveText(['Teh', 'knwon', 'lantrn']);
	await expect(page.locator('.ProseMirror')).toHaveAttribute('spellcheck', 'false');
	await expect(page.locator('.misspelled').first()).toHaveAttribute('aria-invalid', 'spelling');
	expect(errors).toEqual([]);
});

test('asks only for the app’s own dictionary files', async ({ page, baseURL }) => {
	const asked: string[] = [];
	page.on('request', (request) => asked.push(`${request.method()} ${request.url()}`));
	await open(page, 'Teh secret manuscript.');
	await expect(page.locator('.misspelled')).toHaveCount(1);
	await page.evaluate(() => window.trial.service.suggest('Teh'));
	expect(asked.length).toBeGreaterThan(3);
	// The first is the page itself, whose address carries the text to show.
	for (const one of asked.slice(1)) {
		expect(one).toMatch(new RegExp(`^GET ${baseURL}/`));
		expect(one).not.toMatch(/manuscript|Teh/i);
	}
});

test('leaves the word being typed alone until the cursor moves on', async ({ page }) => {
	await open(page, 'He saw the river.');
	await cursorAt(page, 'river');
	await page.keyboard.type('wrod', { delay: 20 });
	await page.waitForTimeout(700);
	expect(await marked(page)).toEqual([]);
	await page.keyboard.type(' ');
	await expect(page.locator('.misspelled')).toHaveText(['wrod']);
	// Going back to mend it takes the mark away.
	await page.keyboard.press('ArrowLeft');
	await page.keyboard.press('Backspace');
	await expect(page.locator('.misspelled')).toHaveCount(0);
	await page.keyboard.press('ArrowRight');
	await page.keyboard.press('ArrowRight');
	await expect(page.locator('.misspelled')).toHaveText(['wro']);
});

test('marks the last word typed when the editor loses the cursor', async ({ page }) => {
	await open(page, 'He saw the river.');
	await cursorAt(page, 'river');
	await page.keyboard.type('wrod');
	await page.waitForTimeout(500);
	expect(await marked(page)).toEqual([]);
	await page.evaluate(() => (document.activeElement as HTMLElement).blur());
	await expect(page.locator('.misspelled')).toHaveText(['wrodriver']);
});

test('suggests, and replaces a word as one step to undo', async ({ page }) => {
	await open(page, 'He didnt see teh river.');
	await expect(page.locator('.misspelled')).toHaveText(['didnt', 'teh']);
	const text = () => page.evaluate(() => window.trial.view.state.doc.textContent);
	await cursorAt(page, 'river');
	await page.keyboard.type('old ');
	const replaced = await page.evaluate(async () => {
		const { view, spelling } = window.trial;
		const wrong = spelling.misspellingAt(view.state, 6)!;
		const found = await spelling.suggestionsFor(view, wrong);
		return { wrong, first: found[0], done: spelling.replaceMisspelling(view, wrong, found[0]) };
	});
	expect(replaced).toMatchObject({ wrong: { word: 'didnt' }, first: "didn't", done: true });
	expect(await text()).toBe('He didn’t see teh old river.');
	await page.keyboard.type('!');
	await page.evaluate(() => window.trial.undo());
	expect(await text()).toBe('He didn’t see teh old river.');
	await page.evaluate(() => window.trial.undo());
	expect(await text()).toBe('He didnt see teh old river.');
	await expect(page.locator('.misspelled')).toHaveText(['didnt', 'teh']);
	// The place no longer holds the word: nothing is touched.
	const again = await page.evaluate((wrong) => {
		const { view, spelling } = window.trial;
		return spelling.replaceMisspelling(view, { ...wrong, word: 'other' }, 'x');
	}, replaced.wrong);
	expect(again).toBe(false);
});

test('adds a word, ignores one here, and ignores one everywhere', async ({ page }) => {
	await open(page, 'The zorbel saw a zorbel.|Two grelks and a teh. The teh.');
	await expect(page.locator('.misspelled')).toHaveCount(5);
	const lists = (...words: [string, boolean][]) =>
		page.evaluate(
			(words) =>
				window.trial.service.setLists(
					words.map(([word, ignored]) => ({ id: word, words: [word], ignored }))
				),
			words
		);
	await lists(['zorbel', false]);
	await expect(page.locator('.misspelled')).toHaveText(['grelks', 'teh', 'teh']);
	await page.evaluate(() => {
		const { view, spelling } = window.trial;
		let at = 0;
		view.state.doc.descendants((node, pos) => {
			if (node.isText && node.text!.includes('teh')) at = pos + node.text!.indexOf('teh');
		});
		spelling.ignoreHere(view, spelling.misspellingAt(view.state, at)!);
	});
	await expect(page.locator('.misspelled')).toHaveText(['grelks', 'teh']);
	await lists(['zorbel', false], ['teh', true]);
	await expect(page.locator('.misspelled')).toHaveText(['grelks']);
	await lists();
	await expect(page.locator('.misspelled')).toHaveText(['zorbel', 'zorbel', 'grelks', 'teh']);
});

test('goes from one misspelling to the next, and says each', async ({ page }) => {
	await open(page, 'A frist line.|Nothing here.|Then a secnod and a thrid.');
	const go = (direction: 'next' | 'previous') =>
		page.evaluate(async (direction) => {
			const { view, spelling, said } = window.trial;
			await spelling.goToMisspelling(view, direction);
			const { from, to } = view.state.selection;
			return [view.state.doc.textBetween(from, to), said.at(-1)];
		}, direction);
	expect(await go('next')).toEqual(['frist', 'Misspelled: frist']);
	expect(await go('next')).toEqual(['secnod', 'Misspelled: secnod']);
	expect(await go('next')).toEqual(['thrid', 'Misspelled: thrid']);
	expect(await go('next')).toEqual(['frist', 'Misspelled: frist. Continued from the beginning']);
	expect(await go('previous')).toEqual(['thrid', 'Misspelled: thrid. Continued from the end']);
	expect(await go('previous')).toEqual(['secnod', 'Misspelled: secnod']);
	await expect(page.locator('.ProseMirror')).toBeFocused();
});

test('says when there is nothing to go to', async ({ page }) => {
	await open(page, 'A plain line.');
	const said = await page.evaluate(async () => {
		await window.trial.spelling.goToMisspelling(window.trial.view);
		return window.trial.said;
	});
	expect(said).toEqual(['No misspellings']);
});

test('copies the text without the marks', async ({ page }) => {
	await open(page, 'see teh river');
	await expect(page.locator('.misspelled')).toHaveCount(1);
	const html = await page.evaluate(() => {
		const { view } = window.trial;
		return view.serializeForClipboard(view.state.doc.slice(0, view.state.doc.content.size)).dom
			.innerHTML;
	});
	expect(html).toContain('see teh river');
	expect(html).not.toMatch(/misspelled|aria-invalid|span/);
});

test('changes language, turns off and on, and bears a language it lacks', async ({ page }) => {
	await open(page, 'the colour and the color');
	await expect(page.locator('.misspelled')).toHaveText(['colour']);
	await page.evaluate(() => window.trial.service.setLanguage('en-GB'));
	await expect(page.locator('.misspelled')).toHaveText(['color']);
	const enable = (on: boolean) =>
		page.evaluate((on) => window.trial.spelling.setSpellingEnabled(window.trial.view, on), on);
	await enable(false);
	await expect(page.locator('.misspelled')).toHaveCount(0);
	await enable(true);
	await expect(page.locator('.misspelled')).toHaveText(['color']);
	await page.evaluate(() => window.trial.service.setLanguage('fi'));
	await expect(page.locator('.misspelled')).toHaveCount(0);
	await page.evaluate(() => window.trial.service.setLanguage('en-US'));
	await expect(page.locator('.misspelled')).toHaveText(['colour']);
});

test('does not disturb an input method', async ({ page, browserName }) => {
	test.skip(browserName !== 'chromium', 'Composition is driven through Chromium’s own tools');
	await open(page, 'see the river');
	await cursorAt(page, 'river');
	const tools = await page.context().newCDPSession(page);
	for (const text of ['w', 'wr', 'wro', 'wrod'])
		await tools.send('Input.imeSetComposition', { text, selectionStart: 4, selectionEnd: 4 });
	await page.waitForTimeout(800);
	expect(await page.evaluate(() => window.trial.view.composing)).toBe(true);
	expect(await marked(page)).toEqual([]);
	await tools.send('Input.insertText', { text: 'wrod ' });
	await expect(page.locator('.misspelled')).toHaveText(['wrod']);
	expect(await page.evaluate(() => window.trial.view.state.doc.textContent)).toBe(
		'see the wrod river'
	);
});
