// What the browser tests share: opening the harness, and reading and moving
// about in its book.
import { expect, type Page } from '@playwright/test';
import type { Manuscript } from '../manuscript';
import type { MemorySource } from '../memory';

interface Bench {
	a: Manuscript;
	b: Manuscript;
	anna: MemorySource;
	ben: MemorySource;
	ids: string[];
	lost: () => { text: string }[];
}
declare global {
	interface Window {
		bench: Bench;
	}
}

export async function open(page: Page, query = 'words=6000') {
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(String(e)));
	await page.goto(`/?${query}`);
	await page.waitForFunction(() => window.bench?.a);
	if (query.includes('two')) await page.waitForFunction(() => window.bench.b);
	await page.evaluate(() => {
		window.bench.ids = window.bench.a.rows().map((r) => r.id);
	});
	return errors;
}
/** The texts of the page's sections, by row. */
export const text = (page: Page, i: number, who: 'a' | 'b' = 'a') =>
	page.evaluate(
		([n, w]) => {
			const m = window.bench[w as 'a'];
			const at = m.find(window.bench.ids[n as number]);
			return at && at.node.textBetween(0, at.node.content.size, '|');
		},
		[i, who]
	);
/** Puts the cursor in a row's text. Negative counts from its end. */
export const cursor = (page: Page, i: number, offset: number, to?: [number, number]) =>
	page.evaluate(
		([n, off, t]) => {
			const { a, ids } = window.bench;
			const place = (k: number, o: number) => {
				const at = a.find(ids[k])!;
				const start = at.pos + 2;
				return o < 0 ? at.pos + at.node.nodeSize - 2 + o + 1 : start + o;
			};
			const from = place(n as number, off as number);
			const end = t ? place((t as number[])[0], (t as number[])[1]) : from;
			a.editor.commands.setTextSelection({ from, to: end });
			a.view.focus();
			a.reveal();
		},
		[i, offset, to ?? null] as const
	);
/** Where the cursor is, once the browser has said where a key took it. */
export const place = (page: Page) =>
	page.evaluate(async () => {
		await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
		return window.bench.a.place();
	});
export const ids = (page: Page) => page.evaluate(() => window.bench.a.rows().map((r) => r.id));
export const agree = async (page: Page) => {
	const bad = await page.evaluate(() => {
		const { a, b } = window.bench;
		return [
			...a.disagreements(),
			...(b ? b.disagreements() : []),
			// What the browser shows is what the editor holds.
			...[...a.view.dom.querySelectorAll('.ms-text')]
				.filter((el, i) => {
					const shown = el.cloneNode(true) as HTMLElement;
					for (const caret of shown.querySelectorAll('.peer-caret')) caret.remove();
					return shown.textContent !== a.state.doc.child(i).textContent;
				})
				.map((_, i) => `page ${i}`)
		];
	});
	expect(bad).toEqual([]);
};

/** The row the tests write in: the first scene of the first chapter. */
export const SCENE = 2;
