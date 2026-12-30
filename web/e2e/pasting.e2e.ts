// Rendered Markdown copied from other apps' pages, with the browser's own copy and paste, is
// in the note what it was: nobody has to put it right in the Markdown view.
import { expect, test, type Page } from './test';
import katex from 'katex';
import { readFileSync } from 'node:fs';
import { PAGES, SOURCE } from './pasted';
import { apiCall, makeNote, newPerson, noteAt, noteText, SIGNED_OUT } from './helpers';

type Paste = (page: Page) => Promise<void>;

/** Copies a page as a person does: all of it, with the keys. */
const copied =
	(html: string): Paste =>
	async (page) => {
		const from = await page.context().newPage();
		await from.setContent(html);
		await from.keyboard.press('ControlOrMeta+a');
		await from.keyboard.press('ControlOrMeta+c');
		await from.close();
		await page.bringToFront();
		await page.keyboard.press('ControlOrMeta+v');
	};
/** Pastes what an app puts on the clipboard by itself. */
const given =
	(data: Record<string, string>): Paste =>
	(page) =>
		noteText(page).evaluate((el, data) => {
			const clipboardData = new DataTransfer();
			for (const [type, text] of Object.entries(data)) clipboardData.setData(type, text);
			const init = { clipboardData, bubbles: true, cancelable: true };
			el.dispatchEvent(new ClipboardEvent('paste', init));
		}, data);

/** Pastes in the last item or block of code: a note keeps an empty line below one at its end. */
const inside =
	(paste: Paste): Paste =>
	async (page) => {
		await noteText(page).locator('li p, pre code').last().click();
		await page.keyboard.press('End');
		// The browser says that the cursor moved a moment after it did. Nobody pastes sooner.
		await page.waitForTimeout(100);
		await paste(page);
	};

/** What a new note says after each of these pastes, as Markdown. */
async function check(page: Page, ws: string, all: [string, Paste, string, string?][]) {
	for (const [title, paste, markdown, body = ''] of all) {
		const id = await makeNote(page, ws, { title, body });
		await page.goto(noteAt(ws, id));
		await noteText(page).click();
		await page.keyboard.press('ControlOrMeta+End');
		await paste(page);
		const read = async () =>
			(await apiCall(page, 'GET', `/notebooks/${ws}/notes/${id}`)).body.body.trim();
		await expect.poll(read, { message: title, timeout: 8000 }).toBe(markdown);
	}
}

test('a page of rendered Markdown pasted from other apps is the note it was', async ({
	browser
}) => {
	const { page, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Pia');
	const pages = Object.entries(PAGES);
	await check(page, notebook.id, [
		...pages.map(([name, html]): [string, Paste, string] => [name, copied(html), SOURCE]),
		['words', given({ 'text/plain': SOURCE }), SOURCE],
		// What an editor with colors of its own copies.
		[
			'colors',
			given({
				'text/plain': SOURCE,
				'text/html': `<div style="font-family: monospace"><span>## The plan</span></div>`
			}),
			SOURCE
		]
	]);
	// The boxes can be ticked, as any of the note's.
	await expect(noteText(page).getByRole('checkbox', { name: 'Open' })).not.toBeChecked();
	await noteText(page).getByRole('checkbox', { name: 'Open' }).click();
	await expect(noteText(page).getByRole('checkbox', { name: 'Open' })).toBeChecked();
});

test('checklists pasted by themselves, and among others', async ({ browser }) => {
	const { page, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Pia');
	const box = (on: boolean) => `<input type="checkbox" disabled=""${on ? ' checked=""' : ''}>`;
	const list = `<ul><li>${box(false)} Milk</li><li>${box(true)} <strong>Rye</strong> bread</li></ul>`;
	await check(page, notebook.id, [
		['alone', copied(list), '- [ ] Milk\n- [x] **Rye** bread'],
		['one', copied(`<ul><li>${box(true)} Milk</li></ul>`), '- [x] Milk'],
		[
			'in an empty item',
			inside(copied(list)),
			'Buy:\n\n- [ ] Milk\n- [x] **Rye** bread',
			'Buy:\n\n- [ ] '
		],
		[
			'both kinds',
			copied(`<ul><li>${box(true)} Milk</li><li>Not a box</li><li>${box(false)} Tea</li></ul>`),
			'- [x] Milk\n\n* Not a box\n\n- [ ] Tea'
		],
		[
			'numbered',
			copied(`<ol><li>${box(true)} Milk</li><li>${box(false)} Tea</li></ol>`),
			'1. \\[x\\] Milk\n2. \\[ \\] Tea'
		],
		[
			'more in an item',
			copied(`<ul><li>${box(true)}<p>Milk</p><p>Whole</p><pre><code>1 l</code></pre></li></ul>`),
			'- [x] Milk\n\n  Whole\n\n  ```\n  1 l\n  ```'
		],
		[
			'a box in the middle of words',
			copied(`<ul><li>Tick ${box(true)} here</li></ul>`),
			'- Tick here'
		]
	]);
});

test('formulas, code and boxes pasted from pages, and tables from a terminal', async ({
	browser
}) => {
	const { page, notebook } = await newPerson(() => browser.newContext(SIGNED_OUT), 'Pia');
	const css = readFileSync('node_modules/katex/dist/katex.min.css', 'utf8');
	const math = (tex: string, displayMode = false) => katex.renderToString(tex, { displayMode });
	await check(page, notebook.id, [
		[
			'formulas',
			copied(
				`<style>${css}</style><p>So ${math('x^2 + \\frac{a_1}{\\sqrt{b}}')} is.</p>${math('\\sum_{i=1}^{n} i \\le \\sin(\\alpha)', true)}<p>End</p>`
			),
			'So $`x^{2}+\\frac{a_{1}}{\\sqrt{b}}`$ is.\n\n```math\n∑_{i=1}^{n}i≤\\sin(α)\n```\n\nEnd'
		],
		[
			'a box of GitHub’s',
			copied(
				`<div class="markdown-alert markdown-alert-tip" dir="auto"><p class="markdown-alert-title"><svg width="16"></svg>Tip</p><p>Salt it.</p></div><p>End</p>`
			),
			'> [!TIP]\n> Salt it.\n\nEnd'
		],
		[
			'code with a line in each box',
			copied(
				`<div class="code" data-language="python"><pre><div>def a():</div><div></div><div>    return 1</div></pre></div><p>End</p>`
			),
			'```python\ndef a():\n\n    return 1\n```\n\nEnd'
		],
		[
			'words that only look like a bar',
			copied(`<div>Run</div><pre><code class="language-sh">make</code></pre><div>Copy</div>`),
			'Run\n\n```sh\nmake\n```\n\nCopy'
		],
		[
			'a terminal’s table',
			given({
				'text/plain':
					'  ┌──────┬───┐\n  │ Name │ N │\n  ├──────┼───┤\n  │ Milk │ 1 │\n  ├──────┼───┤\n  │ Tea  │ 2 │\n  └──────┴───┘\n'
			}),
			'| Name | N |\n| --- | --- |\n| Milk | 1 |\n| Tea | 2 |'
		],
		['only words', given({ 'text/plain': 'a - b\n# c' }), 'a - b\n\n\\# c'],
		['in code', inside(given({ 'text/plain': '- [ ] x' })), '```\ny- [ ] x\n```', '```\ny\n```']
	]);
	// One step to undo.
	await page.keyboard.press('ControlOrMeta+z');
	await expect(noteText(page)).toHaveText('y');
});
