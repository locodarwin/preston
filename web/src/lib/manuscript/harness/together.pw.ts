// Two people in one book, in two windows of one page: whose words go where,
// what is drawn again, and composing (accents, Japanese) while others write.
import { expect, test, type CDPSession, type Page } from '@playwright/test';
import { agree, cursor, open, SCENE, text } from './helpers';

/** Ben puts words in a row's text at a place in one of its lines. */
const ben = (page: Page, i: number, words: string, line = 0, offset = 0) =>
	page.evaluate(
		([n, w, l, o]) => {
			const { b, ids } = window.bench;
			const at = b.find(ids[n as number])!;
			let pos = at.pos + 1;
			for (let k = 0; k < (l as number); k++) pos += at.node.child(k).nodeSize;
			b.view.dispatch(b.state.tr.insertText(w as string, pos + 1 + (o as number)));
		},
		[i, words, line, offset] as const
	);

test("someone else's words above leave the cursor and the page where they are", async ({
	page
}) => {
	await open(page, 'words=6000&two');
	await page.evaluate((i) => window.bench.a.goTo(window.bench.ids[i]), SCENE + 1);
	await page.waitForTimeout(400);
	await cursor(page, SCENE + 1, 20);
	await page.keyboard.type('here');
	const top = () =>
		page.evaluate(() => {
			const { a } = window.bench;
			return Math.round(a.view.coordsAtPos(a.state.selection.head).top);
		});
	const was = await top();
	for (let i = 0; i < 5; i++)
		await ben(page, SCENE, 'A whole sentence more, so that lines are added. ');
	await page.waitForTimeout(200);
	expect(Math.abs((await top()) - was)).toBeLessThanOrEqual(2);
	await page.keyboard.type(' still');
	expect(await text(page, SCENE + 1)).toContain('here still');
	await agree(page);
});

test('fast typing while someone writes in the same line keeps every letter', async ({ page }) => {
	await open(page, 'words=6000&two');
	await cursor(page, SCENE, 30);
	await page.evaluate((i) => {
		const { b, ids } = window.bench;
		let n = 0;
		const step = () => {
			const at = b.find(ids[i])!;
			b.view.dispatch(b.state.tr.insertText(`${n % 10}`, at.pos + 2 + (n % 5)));
			if (++n < 150) setTimeout(step, 8);
			else (window as unknown as { bens: boolean }).bens = true;
		};
		step();
	}, SCENE);
	const words =
		'the quick brown fox jumps over the lazy dog and keeps on going until the page ends';
	await page.keyboard.type(words, { delay: 6 });
	await page.waitForFunction(() => (window as unknown as { bens?: boolean }).bens);
	expect(await text(page, SCENE)).toContain(words);
	expect(await text(page, SCENE, 'b')).toBe(await text(page, SCENE));
	await agree(page);
	// Undo takes back these words and none of theirs.
	const digits = (s: string | null) => s!.replace(/\D/g, '').length;
	const theirs = digits(await text(page, SCENE));
	while (await page.evaluate(() => window.bench.a.undo()));
	expect(await text(page, SCENE)).not.toContain('quick');
	expect(digits(await text(page, SCENE))).toBe(theirs);
	await agree(page);
});

test('only the letters that changed are drawn again', async ({ page }) => {
	await open(page, 'words=6000&two');
	await page.evaluate((i) => window.bench.a.goTo(window.bench.ids[i]), SCENE);
	await page.waitForTimeout(400);
	const drawn = await page.evaluate(async (i) => {
		const { a, b, ids } = window.bench;
		const seen: string[] = [];
		const o = new MutationObserver((all) => {
			for (const m of all) {
				const el = m.target as HTMLElement;
				seen.push(`${m.type} ${el.nodeName}`);
			}
		});
		o.observe(a.view.dom, { childList: true, characterData: true, subtree: true });
		const at = b.find(ids[i])!;
		b.view.dispatch(b.state.tr.insertText('x', at.pos + 8));
		await new Promise((r) => setTimeout(r, 100));
		o.disconnect();
		return seen;
	}, SCENE);
	expect(drawn.length).toBeGreaterThan(0);
	expect(drawn.length).toBeLessThanOrEqual(3);
	expect(drawn.filter((d) => /DIV|SECTION/.test(d))).toEqual([]);
});

test("someone else's cursor and selection show with their name", async ({ page }) => {
	await open(page, 'words=6000&two');
	await page.evaluate((i) => {
		const { b, ids } = window.bench;
		b.goTo(ids[i], { offset: 12 });
	}, SCENE);
	const caret = page.locator('.manuscript').first().locator('.peer-caret');
	await expect(caret).toHaveCount(1);
	await expect(caret.locator('.peer-name')).toHaveAttribute('data-name', 'Ben');
	await expect(caret).toHaveText('');
	await page.keyboard.press('Shift+ArrowRight');
	await page.keyboard.press('Shift+ArrowRight');
	await expect(page.locator('.manuscript').first().locator('.peer-selection')).toHaveCount(1);
	const where = () =>
		page.evaluate(() => {
			const { a, b } = window.bench;
			return [a.carets()[0].head, b.state.selection.head];
		});
	await expect.poll(async () => (await where())[0] - (await where())[1]).toBe(0);
	// It keeps its place as Anna types before it.
	await page.evaluate((i) => {
		const { a, ids } = window.bench;
		a.view.dispatch(a.state.tr.insertText('abc', a.find(ids[i])!.pos + 2));
	}, SCENE);
	expect((await where())[0]).toBe((await where())[1]);
	await agree(page);
});

test('words typed offline in a part that moved are said to be lost', async ({ page }) => {
	await open(page, 'words=6000&two');
	await page.evaluate((i) => {
		const { a, b, ben, ids } = window.bench;
		ben.online = false;
		const at = b.find(ids[i])!;
		b.view.dispatch(b.state.tr.insertText('UNSENT', at.pos + at.node.nodeSize - 4));
		a.goTo(ids[i], { offset: 9 });
		a.structure.split();
		ben.online = true;
	}, SCENE);
	expect(await page.evaluate(() => window.bench.lost().map((l) => l.text))).toContain('UNSENT');
	await expect(page.getByTestId('lost')).not.toHaveText('0 lost');
	await agree(page);
});

/** Composes as an input method does, by the browser's own means. */
async function compose(cdp: CDPSession, words: string) {
	await cdp.send('Input.imeSetComposition', {
		text: words,
		selectionStart: words.length,
		selectionEnd: words.length
	});
}

test.describe('composing', () => {
	test.skip(({ browserName }) => browserName !== 'chromium', 'only Chromium can be driven to');

	const state = (page: Page) =>
		page.evaluate(() => ({ composing: window.bench.a.composing, text: '' }));

	test('goes on while someone writes in the same line, and both stay', async ({ page }) => {
		await open(page, 'words=6000&two');
		const cdp = await page.context().newCDPSession(page);
		const was = (await text(page, SCENE))!;
		await cursor(page, SCENE, 10);
		await compose(cdp, 'に');
		await compose(cdp, 'にほ');
		await ben(page, SCENE, 'BEN ');
		await ben(page, SCENE, 'more ', 0, 4);
		expect((await state(page)).composing).toBe(true);
		// Held back, not drawn in the middle of the word.
		expect(await text(page, SCENE)).toBe(`${was.slice(0, 10)}にほ${was.slice(10)}`);
		await compose(cdp, 'にほん');
		await compose(cdp, '日本');
		await cdp.send('Input.insertText', { text: '日本' });
		await expect
			.poll(() => text(page, SCENE))
			.toBe(`BEN more ${was.slice(0, 10)}日本${was.slice(10)}`);
		await page.keyboard.type('!');
		expect(await text(page, SCENE)).toContain('日本!');
		await expect.poll(() => text(page, SCENE, 'b')).toBe(await text(page, SCENE));
		await agree(page);
	});

	test('is not held up by what is written in another line', async ({ page }) => {
		await open(page, 'words=6000&two');
		const cdp = await page.context().newCDPSession(page);
		await cursor(page, SCENE, 10);
		await compose(cdp, 'か');
		await ben(page, SCENE, 'BEN ', 1);
		await ben(page, SCENE + 1, 'BEN ');
		expect(await text(page, SCENE)).toContain('|BEN ');
		expect(await text(page, SCENE + 1)).toMatch(/^BEN /);
		expect((await state(page)).composing).toBe(true);
		await compose(cdp, '書');
		await cdp.send('Input.insertText', { text: '書' });
		await expect.poll(() => text(page, SCENE, 'b')).toContain('書');
		await agree(page);
	});

	test('over a line someone deletes says so and keeps the rest', async ({ page }) => {
		await open(page, 'words=6000&two');
		const cdp = await page.context().newCDPSession(page);
		await cursor(page, SCENE, 10);
		await compose(cdp, 'ka');
		await page.evaluate((i) => {
			const { b, ids } = window.bench;
			const at = b.find(ids[i])!;
			b.view.dispatch(b.state.tr.delete(at.pos + 1, at.pos + 1 + at.node.child(0).nodeSize));
		}, SCENE);
		await cdp.send('Input.insertText', { text: '家' });
		await expect
			.poll(async () => (await text(page, SCENE)) === (await text(page, SCENE, 'b')))
			.toBe(true);
		await expect
			.poll(async () => {
				const there = (await text(page, SCENE))!.includes('家');
				const said = await page.evaluate(() => window.bench.lost().map((l) => l.text));
				return there || said.join().includes('家');
			})
			.toBe(true);
		await agree(page);
	});

	test('over a selection of several scenes takes their place', async ({ page }) => {
		await open(page, 'words=6000&two');
		const cdp = await page.context().newCDPSession(page);
		const was = (await text(page, SCENE))!;
		await cursor(page, SCENE, 5, [SCENE + 1, 4]);
		await compose(cdp, 'é');
		await cdp.send('Input.insertText', { text: 'é' });
		await expect.poll(() => text(page, SCENE)).toBe(`${was.slice(0, 5)}é`);
		await agree(page);
	});
});

// Where no input method can be driven, the events and the changes to the page
// that one makes, by hand.
test('a composed word stays whole while someone writes in its line', async ({ page }) => {
	await open(page, 'words=6000&two');
	const was = (await text(page, SCENE))!;
	await cursor(page, SCENE, 10);
	const during = await page.evaluate(async (i) => {
		const { a, b, ids } = window.bench;
		const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
		const dom = a.view.dom;
		const fire = (type: string, data: string) =>
			dom.dispatchEvent(new CompositionEvent(type, { data, bubbles: true }));
		fire('compositionstart', '');
		const { node, offset } = a.view.domAtPos(a.state.selection.head);
		const line = node as Text;
		const put = async (words: string, over: number) => {
			fire('compositionupdate', words);
			line.replaceData(offset, over, words);
			getSelection()!.collapse(line, offset + words.length);
			await wait(20);
		};
		await put('ni', 0);
		const at = b.find(ids[i])!;
		b.view.dispatch(b.state.tr.insertText('BEN ', at.pos + 2));
		await wait(20);
		const held = [a.composing, line.isConnected, line.data.startsWith('BEN')];
		await put('日本', 2);
		fire('compositionend', '日本');
		await wait(200);
		return held;
	}, SCENE);
	expect(during).toEqual([true, true, false]);
	expect(await text(page, SCENE)).toBe(`BEN ${was.slice(0, 10)}日本${was.slice(10)}`);
	expect(await text(page, SCENE, 'b')).toBe(await text(page, SCENE));
	await agree(page);
});

for (const seed of [7, 99, 31337])
	test(`anything two people do shows as it is held (seed ${seed})`, async ({ page }) => {
		const errors = await open(page, 'words=1200&two');
		await page.evaluate((from) => {
			let s = from;
			const r = () => {
				s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
				return s / 0x7fffffff;
			};
			const { a, b, anna, ben } = window.bench;
			for (let i = 0; i < 500; i++) {
				if (r() < 0.05) anna.online = r() < 0.5;
				if (r() < 0.05) ben.online = r() < 0.5;
				const m = r() < 0.5 ? a : b;
				const lines: number[] = [];
				m.state.doc.descendants((n, pos) => {
					if (n.isTextblock) lines.push(pos + 1 + Math.floor(r() * (n.content.size + 1)));
				});
				const pos = lines[Math.floor(r() * lines.length)];
				m.editor.commands.setTextSelection(pos);
				const what = r();
				if (what < 0.4) m.view.dispatch(m.state.tr.insertText(`w${i} `, pos));
				else if (what < 0.5) m.editor.commands.splitBlock();
				else if (what < 0.56) m.structure.split();
				else if (what < 0.62) m.structure.mergeBack();
				else if (what < 0.7) {
					const end = m.state.doc.resolve(pos).end();
					m.view.dispatch(m.state.tr.delete(pos, Math.min(end, pos + 9)));
				} else if (what < 0.76) {
					const end = m.state.doc.resolve(pos).end();
					m.editor
						.chain()
						.setTextSelection({ from: pos, to: Math.min(end, pos + 9) })
						.toggleBold()
						.run();
				} else if (what < 0.8) m.editor.commands.toggleBulletList();
				else if (what < 0.92) m.undo();
				else m.redo();
			}
			anna.online = ben.online = true;
		}, seed);
		expect(
			await page.evaluate(() => {
				const { a, b } = window.bench;
				return (
					a.state.doc.eq(b.state.schema.nodeFromJSON(b.state.doc.toJSON())) ||
					JSON.stringify(a.state.doc) === JSON.stringify(b.state.doc)
				);
			})
		).toBe(true);
		await agree(page);
		expect(errors).toEqual([]);
	});
