import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { filled, markTime, median, signIn } from './device';

// Search's budget, on 5,000 notes of 2,000 words, some 60 MB of text: what a key finds
// is there within 100 ms of it (the median of all keys), and no key waits for more than
// 50 ms because of search. The notes get their words on the device alone, for sending as
// many through the server would time that. Shared CI runners hold it at a multiple.
const SCALE = Number(process.env.PRESTON_BUDGET_SCALE ?? 1);
const FIRST_RESULTS = 100 * SCALE;
const LONGEST_TASK = 50 * SCALE;
/** The first search of all, when no note has been read yet. */
const COLD = 1000 * SCALE;
/** What reading the notes for search may take on top of the notes themselves. */
const MEMORY = 100;

/** Gives every note on this device 2,000 words of its own, out of 4,000 there are. */
const lengthen = (page: Page, notebook: string) =>
	page.evaluate(async (ws) => {
		const db = await new Promise<IDBDatabase>((ok, no) => {
			const asked = indexedDB.open('preston');
			asked.onsuccess = () => ok(asked.result);
			asked.onerror = () => no(asked.error);
		});
		let seed = 7;
		const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
		const parts = 'ba co di fu gre ha jo ka li mo ne pra qui ro sa te vu wo xa ze'.split(' ');
		const words = Array.from({ length: 4000 }, (_, i) =>
			[i % 20, Math.floor(i / 20) % 20, Math.floor(i / 400)].map((n) => parts[n]).join('')
		);
		const tx = db.transaction('rows', 'readwrite');
		const rows = tx.objectStore('rows');
		const range = IDBKeyRange.bound([ws, 'note', ''], [ws, 'note', '\uffff']);
		let n = 0;
		const named: string[] = [];
		rows.openCursor(range).onsuccess = (e) => {
			const cursor = (e.target as IDBRequest<IDBCursorWithValue | null>).result;
			if (!cursor) return;
			const lines = Array.from({ length: 40 }, () =>
				Array.from({ length: 50 }, () => words[random(4000)]).join(' ')
			);
			// One word that is in one note alone, and one with an accent in each.
			lines[30] += n === 2500 ? ' The heron.' : ' Déjà.';
			n++;
			const row = cursor.value;
			row.values.body = lines.join('\n\n');
			// One is called by a word that one note has, and one by a word that 2,000 have.
			if (n === 10 || n === 11) {
				row.values.aliases = [n === 10 ? 'Heron' : words[1234]];
				named.push(row.id);
			}
			cursor.update(row);
			cursor.continue();
		};
		await new Promise((ok, no) => {
			tx.oncomplete = ok;
			tx.onerror = no;
		});
		db.close();
		return { n, named };
	}, notebook);

test.describe('search', () => {
	test.setTimeout(180_000);
	let context: BrowserContext;
	let page: Page;
	const results: string[] = [];
	let named: string[] = [];

	test.beforeAll(async ({ browser }) => {
		const notebook = filled();
		context = await browser.newContext();
		await signIn(context, notebook);
		page = await context.newPage();
		await page.goto('/');
		await markTime(page, 'preston:ready');
		await page.evaluate(() => navigator.serviceWorker.ready);
		const made = await lengthen(page, notebook);
		expect(made.n).toBe(5000);
		named = made.named;
	});
	test.afterAll(async () => {
		console.log('\n' + results.join('\n'));
		await context.close();
	});

	/** Bytes in use, once what nobody needs is gone. */
	async function inUse(): Promise<number> {
		const cdp = await context.newCDPSession(page);
		await cdp.send('HeapProfiler.collectGarbage');
		const { usedSize } = await cdp.send('Runtime.getHeapUsage');
		await cdp.detach();
		return usedSize / 1e6;
	}

	/** Presses a key, and says how long until what it finds, or that it finds nothing, is drawn. */
	async function press(key: string, typed: string): Promise<number> {
		await page.evaluate((typed) => {
			const w = window as unknown as { budget: { start: number; end: number } };
			w.budget = { start: 0, end: 0 };
			addEventListener('keydown', (e) => (w.budget.start = e.timeStamp), {
				capture: true,
				once: true
			});
			const last = typed.trim().split(' ').at(-1)!;
			const box = document.querySelector('dialog.search')!;
			const frame = (t: number) => {
				const there =
					box.querySelector('input')!.value === typed &&
					([...box.querySelectorAll('mark')].some(
						(m) => m.textContent!.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase() === last
					) ||
						!!box.querySelector('.none'));
				if (w.budget.start && there) w.budget.end = t;
				else requestAnimationFrame(frame);
			};
			requestAnimationFrame(frame);
		}, typed);
		await page.keyboard.press(key);
		await page.waitForFunction(
			() => (window as unknown as { budget: { end: number } }).budget.end > 0
		);
		return page.evaluate(() => {
			const b = (window as unknown as { budget: { start: number; end: number } }).budget;
			return b.end - b.start;
		});
	}

	test('what a key finds is there at once, and no key waits', async () => {
		// The words came to the copy behind the app's back.
		await page.reload();
		await markTime(page, 'preston:ready');
		// Its parts are loaded before it is asked for.
		await page.waitForLoadState('networkidle');
		const before = await inUse();
		await page.evaluate(() => {
			const w = window as unknown as { long: number[] };
			w.long = [];
			new PerformanceObserver((l) => w.long.push(...l.getEntries().map((e) => e.duration))).observe(
				{
					type: 'longtask'
				}
			);
		});
		await page.keyboard.press('/');
		const box = page.getByRole('dialog', { name: 'Search', exact: true });
		await expect(box.getByRole('combobox')).toBeFocused();
		const cold = await press('h', 'h');
		results.push(`the first key, with nothing read yet: ${cold.toFixed(0)} ms`);
		await expect(box.locator('.count')).toContainText('5,000 notes');
		await box.getByRole('combobox').fill('');
		await expect(box.getByRole('option').first()).toBeVisible();
		results.push(`memory for it: ${((await inUse()) - before).toFixed(0)} MB`);
		await page.evaluate(() => ((window as unknown as { long: number[] }).long = []));

		const times: number[] = [];
		for (const words of ['heron', 'bacodi fugre', 'deja', 'xaxa zeze', 'note 12.3', 'unknown']) {
			await box.getByRole('combobox').fill('');
			let typed = '';
			const each: number[] = [];
			for (const c of words) {
				typed += c;
				if (c === ' ') await page.keyboard.press('Space');
				else each.push(await press(c, typed));
			}
			results.push(`"${words}": ${each.map((t) => t.toFixed(0)).join(', ')} ms`);
			times.push(...each);
		}
		const long = await page.evaluate(() => (window as unknown as { long: number[] }).long);
		results.push(
			`all keys: median ${median(times).toFixed(0)} ms, longest ${Math.max(...times).toFixed(0)} ms; long tasks: ${long.map((t) => t.toFixed(0)).join(', ') || 'none'}`
		);
		const used = (await inUse()) - before;
		results.push(`memory after all of it: ${used.toFixed(0)} MB`);
		expect(median(times), 'the first results (ms)').toBeLessThan(FIRST_RESULTS);
		expect(Math.max(0, ...long), 'the longest that the page was busy (ms)').toBeLessThanOrEqual(
			LONGEST_TASK
		);
		expect(cold, 'the first key (ms)').toBeLessThan(COLD);
		expect(used, 'memory (MB)').toBeLessThan(MEMORY);
	});

	test('where a note is named without a link is found while one types', async () => {
		const section = page.getByRole('region', { name: 'Named without a link' });
		const text = page.getByRole('textbox', { name: 'Note', exact: true });
		for (const [i, id] of named.entries()) {
			await page.goto(`/notes?note=${id}`);
			await expect(text).toBeVisible();
			const began = Date.now();
			await section.scrollIntoViewIfNeeded();
			await expect(section.getByRole('listitem').first()).toBeVisible();
			const all = await section.getByRole('button', { name: /^Link all|^Link it/ }).count();
			results.push(
				`${i ? 'a word in many notes' : 'a name in one note'}: ${Date.now() - began} ms`
			);
			expect(all).toBeGreaterThan(0);
			expect(Date.now() - began, 'the places (ms)').toBeLessThan(5 * COLD);
			await text.click();
			await page.evaluate(() => {
				const w = window as unknown as { long: number[] };
				w.long = [];
				new PerformanceObserver((l) =>
					w.long.push(...l.getEntries().map((e) => e.duration))
				).observe({ type: 'longtask' });
			});
			// It is looked for again as the note changes.
			await page.keyboard.type('Some more words, slowly, so that it is found again.', {
				delay: 60
			});
			const long = await page.evaluate(() => (window as unknown as { long: number[] }).long);
			results.push(
				`typing meanwhile, long tasks: ${long.map((t) => t.toFixed(0)).join(', ') || 'none'}`
			);
			expect(Math.max(0, ...long), 'the longest that a key waited (ms)').toBeLessThanOrEqual(
				LONGEST_TASK
			);
		}
	});
});
