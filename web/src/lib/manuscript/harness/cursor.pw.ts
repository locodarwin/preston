// The browser moves its cursor at a key or a click, and says so a moment
// later. What comes in that moment must go by where the cursor is now: each of
// these does both in one go, so that nothing depends on how fast the machine is.
import { expect, test, type Page } from '@playwright/test';
import { agree, cursor, open, SCENE, text } from './helpers';

/** Moves the browser's cursor to the line's start as Home does, then at once does something else. */
const homeThen = (page: Page, then: 'their letter' | 'their cursor' | 'split') =>
	page.evaluate(
		([what, i]) => {
			const { a, b, ben, ids } = window.bench;
			const id = ids[i as number];
			getSelection()!.modify('move', 'backward', 'lineboundary');
			if (what === 'their letter') {
				const at = b.find(ids[(i as number) + 1])!;
				b.view.dispatch(b.state.tr.insertText('x', at.pos + 2));
			} else if (what === 'their cursor')
				ben.setCursor({
					sectionId: id,
					anchor: { tname: 'default', assoc: -1 },
					head: { tname: 'default', assoc: -1 }
				});
			else
				a.view.dom.dispatchEvent(
					new KeyboardEvent('keydown', {
						key: 'Enter',
						ctrlKey: true,
						shiftKey: true,
						bubbles: true,
						cancelable: true
					})
				);
			return a.place();
		},
		[then, SCENE] as const
	);

async function twoLines(page: Page) {
	await open(page, 'words=6000&two');
	await page.evaluate((i) => {
		const { a, ids } = window.bench;
		const at = a.find(ids[i])!;
		const size = at.node.firstChild!.content.size;
		a.view.dispatch(a.state.tr.insertText('Low tide.', at.pos + 2, at.pos + 2 + size));
	}, SCENE);
	await cursor(page, SCENE, 9);
	await page.waitForTimeout(100);
}

for (const [what, then] of [
	['a letter of theirs in another scene', 'their letter'],
	['their cursor moving', 'their cursor']
] as const)
	test(`a cursor just moved stays where it is with ${what}`, async ({ page }) => {
		await twoLines(page);
		await homeThen(page, then);
		await page.keyboard.type('Zq');
		expect(await text(page, SCENE)).toMatch(/^ZqLow tide\./);
		await agree(page);
	});

test('a split goes by a cursor just moved, with nobody else about', async ({ page }) => {
	await twoLines(page);
	const before = (await text(page, SCENE))!;
	await homeThen(page, 'split');
	// All of the text went to the new scene.
	expect(await text(page, SCENE)).toBe('');
	const made = await page.evaluate((i) => {
		const { a, ids } = window.bench;
		const rows = a.rows();
		return a.find(rows[rows.findIndex((r) => r.id === ids[i]) + 1].id)!.node.textBetween(0, 9);
	}, SCENE);
	expect(before.startsWith(made)).toBe(true);
	await agree(page);
});

test('a click stays where it is with a letter of theirs as the button comes up', async ({
	page
}) => {
	await twoLines(page);
	await page.evaluate((i) => {
		const { b, ids } = window.bench;
		window.addEventListener(
			'mouseup',
			() => {
				const at = b.find(ids[i + 1])!;
				b.view.dispatch(b.state.tr.insertText('x', at.pos + 2));
			},
			true
		);
	}, SCENE);
	const line = page.locator('.manuscript').first().locator('p', { hasText: 'Low tide.' });
	await line.scrollIntoViewIfNeeded();
	const box = (await line.boundingBox())!;
	const start = await page.evaluate((i) => {
		const { a, ids } = window.bench;
		const at = a.view.coordsAtPos(a.find(ids[i])!.pos + 2);
		return at.left;
	}, SCENE);
	for (let k = 0; k < 6; k++) {
		// By turns at the line's start and past its end.
		await page.mouse.click(k % 2 ? start + 1 : start + 200, box.y + box.height / 2);
		await page.keyboard.type('Zq');
		expect(await text(page, SCENE)).toMatch(k % 2 ? /^ZqLow tide\.\|/ : /^Low tide\.Zq\|/);
		await page.keyboard.press('Backspace');
		await page.keyboard.press('Backspace');
	}
	await agree(page);
});

for (const seed of [1, 2, 3])
	test(`a cursor just moved outlasts whatever they do (seed ${seed})`, async ({ page }) => {
		await open(page, 'words=6000&two');
		await cursor(page, SCENE, 0);
		// Just after the focus ProseMirror takes no jump to the start of the book.
		await page.waitForTimeout(250);
		const wrong = await page.evaluate(async (seed) => {
			const { a, b, ben } = window.bench;
			let s = seed * 7919;
			const r = (n: number) => {
				s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
				return Math.floor((s / 0x7fffffff) * n) % n;
			};
			const out: string[] = [];
			/** A line with words in it: its place, and its text. */
			const lineIn = (m: typeof a) => {
				for (;;) {
					const at = m.find(m.rows()[r(m.rows().length)].id);
					if (!at) continue;
					let pos = at.pos + 1;
					const k = r(at.node.childCount);
					for (let i = 0; i < k; i++) pos += at.node.child(i).nodeSize;
					const node = at.node.child(k);
					if (node.isTextblock && node.textContent.length > 2) return { pos: pos + 1, node };
				}
			};
			for (let i = 0; i < 250; i++) {
				const { pos, node } = lineIn(a);
				const offset = r(node.textContent.length + 1);
				const at = a.view.domAtPos(pos + offset);
				getSelection()!.collapse(at.node, at.offset);
				const mine = a.rows().find((row) => {
					const at = a.find(row.id);
					return at && pos > at.pos && pos < at.pos + at.node.nodeSize;
				})!.id;
				let cut = '';
				// At once, before the browser has told the page.
				const what = r(5);
				const theirs = lineIn(b);
				const size = theirs.node.textContent.length;
				if (what < 2) b.view.dispatch(b.state.tr.insertText('ab', theirs.pos + r(size + 1)));
				else if (what === 2) {
					const from = r(size - 1);
					b.view.dispatch(b.state.tr.delete(theirs.pos + from, theirs.pos + from + 1));
				} else {
					b.editor.commands.setTextSelection(theirs.pos + r(size + 1));
					if (what === 4) {
						cut = b.place()!.sectionId;
						b.structure.split();
					} else {
						const end = { tname: 'default', assoc: -1 };
						ben.setCursor(null);
						ben.setCursor({ sectionId: b.place()!.sectionId, anchor: end, head: end });
					}
				}
				// A letter typed now says where the cursor is.
				const { $head } = a.state.selection;
				const words = node.textContent;
				const now = $head.parent.textContent;
				const before = now.slice(0, $head.parentOffset);
				// The same line, at the same letter, give or take what they changed in it.
				const same = [words.slice(0, offset), words.slice(offset)];
				const near = (x: string, y: string) => Math.abs(x.length - y.length) <= 2;
				if (what < 3 && !(near(before, same[0]) && near(now.slice(before.length), same[1])))
					out.push(`${i} (${what}): ${same.join('^')} became ${before}^`);
				// Where they split the cursor's own scene, its line may be gone to the new
				// one, and the cursor stays in the old. Else it is in its line.
				if (cut === mine) {
					if (a.place()!.sectionId !== mine) out.push(`${i} (${what}): out of its scene`);
				} else if (what >= 3 && now !== words) out.push(`${i} (${what}): ${words} became ${now}`);
				if (i % 25 === 0) await new Promise((done) => setTimeout(done, 5));
			}
			return out;
		}, seed);
		expect(wrong).toEqual([]);
		await agree(page);
	});
