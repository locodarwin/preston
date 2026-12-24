import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUDGET_DATA, BUDGET_SERVER } from '../../playwright.budgets.config';

// The browser's budgets, on a made-up notebook of 5,000 notes in 42 subnotebooks
// (playwright.budgets.config.ts):
//
// - first sync: a first visit, signed in on a device with nothing stored,
//   is ready (the preston:ready mark, see web/src/lib/perf.ts) in < 2 s;
// - warm start: opening the app again on that device is ready in < 500 ms;
// - interactions: going between pages, opening a subnotebook, and folding and
//   choosing notes in its list, the tags and one tag's notes, show their result within 50 ms of the input (the median of five
//   tries is held to the budget; every try is reported);
// - dragging a note through the list holds 60 fps: the 95th percentile
//   frame lasts under 20 ms (a frame at 60 fps is 16.7 ms, plus the jitter of
//   a headless browser's clock) and no frame takes over 50 ms.
// Shared CI runners hold them at a multiple of the budget (PRESTON_BUDGET_SCALE,
// 2 in .github/workflows/ci.yml); here they are held to the budget itself.
const SCALE = Number(process.env.PRESTON_BUDGET_SCALE ?? 1);
const FIRST_SYNC = 2000 * SCALE;
const WARM_START = 500 * SCALE;
const INTERACTION = 50 * SCALE;
const FRAME_P95 = 20 * SCALE;
const LONG_FRAME = 50 * SCALE;

const root = join(import.meta.dirname, '../..');
const data = join(root, BUDGET_DATA);
// Its ID, once fill.setup.ts has filled it.
let notebook = '';

/** Signs the notebook's owner in to a context, through a one-time link. */
async function signIn(context: BrowserContext) {
	const link = execFileSync(
		join(root, '../bin/preston'),
		[
			'user',
			'login-link',
			'perf@example.com',
			'--data-dir',
			join(data, 'data'),
			'--base-url',
			BUDGET_SERVER
		],
		{ encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
	).trim();
	const token = new URL(link).searchParams.get('token');
	const res = await context.request.post('/api/v1/auth/magic-link/verify', {
		data: { token },
		headers: { Origin: BUDGET_SERVER }
	});
	expect(res.ok()).toBe(true);
	// Open the filled notebook rather than the owner's personal one.
	await context.addInitScript((ws) => localStorage.setItem('preston.notebook', ws), notebook);
}

/** Milliseconds from the start of this page load to a user-timing mark. */
async function markTime(page: Page, name: string): Promise<number> {
	await page.waitForFunction((n) => performance.getEntriesByName(n).length > 0, name, {
		timeout: 30_000
	});
	return page.evaluate((n) => performance.getEntriesByName(n)[0].startTime, name);
}

type Done = { selector: string; text?: string; min?: number; changed?: boolean };
// changed: the elements matching are other ones than before.

/**
 * Milliseconds from the input that starts an action (the pointer going
 * down, or a key) to the first frame showing its result: `done` names an
 * element that must be there (with the text, or at least `min` of them, or
 * other ones than before).
 */
async function timeTo(page: Page, act: () => Promise<unknown>, done: Done): Promise<number> {
	await settle(page);
	await page.evaluate((d) => {
		const w = window as unknown as { budget: { start: number; end: number } };
		w.budget = { start: 0, end: 0 };
		// What the matching elements are, by their note or link.
		const which = () =>
			[...document.querySelectorAll<HTMLElement>(d.selector)]
				.map((e) => e.dataset.noteRow ?? e.getAttribute('href') ?? '')
				.join();
		const before = which();
		const start = (e: Event) => {
			w.budget.start ||= e.timeStamp;
		};
		addEventListener('pointerdown', start, { capture: true, once: true });
		addEventListener('keydown', start, { capture: true, once: true });
		const there = () => {
			const all = [...document.querySelectorAll(d.selector)];
			if (d.text !== undefined) return all.some((e) => e.textContent?.trim() === d.text);
			if (d.min !== undefined) return all.length >= d.min;
			if (d.changed) return which() !== before;
			return all.length > 0;
		};
		const frame = (t: number) => {
			if (w.budget.start && there()) w.budget.end = t;
			else requestAnimationFrame(frame);
		};
		requestAnimationFrame(frame);
	}, done);
	await act();
	await page.waitForFunction(
		() => (window as unknown as { budget: { end: number } }).budget.end > 0
	);
	return page.evaluate(() => {
		const b = (window as unknown as { budget: { start: number; end: number } }).budget;
		return b.end - b.start;
	});
}

/** Waits for the page to stop changing: no rows drawn or taken away for ten frames. */
async function settle(page: Page) {
	await page.evaluate(
		() =>
			new Promise<void>((done) => {
				let last = -1;
				let still = 0;
				const frame = () => {
					const n = document.querySelectorAll('[data-note-row], #main a, #main tr').length;
					still = n === last ? still + 1 : 0;
					last = n;
					if (still >= 10) done();
					else requestAnimationFrame(frame);
				};
				requestAnimationFrame(frame);
			})
	);
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const quantile = (xs: number[], q: number) =>
	[...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * q))];
const fmt = (xs: number[]) => xs.map((x) => x.toFixed(0)).join(', ');

// Each budget is a test of its own, so one missed never keeps the others
// from being measured: they run in order in one worker, and after a failure
// Playwright starts a fresh one (a new device, synced again in beforeAll's
// page by whichever test comes next).
test.describe('budgets', () => {
	test.setTimeout(120_000);
	let context: BrowserContext;
	let page: Page;
	const results: string[] = [];

	test.beforeAll(async ({ browser }) => {
		notebook = readFileSync(join(data, 'notebook'), 'utf8');
		expect(notebook, 'the filled notebook').not.toBe('');
		context = await browser.newContext();
		await signIn(context);
		page = await context.newPage();
		if (process.env.BUDGET_NO_VT)
			await page.addInitScript(() => {
				(Document.prototype as unknown as { startViewTransition?: unknown }).startViewTransition =
					undefined;
			});
	});

	test.afterAll(async () => {
		console.log('\n' + results.join('\n'));
		await context.close();
	});

	/** Opens a path of the app and waits until it is drawn with its data. */
	async function open(path: string) {
		await page.goto(path);
		await markTime(page, 'preston:ready');
	}

	/**
	 * Times an interaction five times (or as many as `tries` asks), each try
	 * reported, and holds each named measurement's median to the budget.
	 */
	async function interaction(
		tries: number,
		run: (record: (name: string, ms: number) => void) => Promise<void>
	) {
		const measured: Record<string, number[]> = {};
		for (let i = 0; i < tries; i++)
			await run((name, ms) => {
				(measured[name] ??= []).push(ms);
				if (process.env.BUDGET_VERBOSE) console.log(name, ms.toFixed(0));
			});
		const over: string[] = [];
		for (const [name, times] of Object.entries(measured)) {
			results.push(`${name}: ${fmt(times)} ms (median ${median(times).toFixed(0)})`);
			if (median(times) >= INTERACTION) over.push(`${name} ${median(times).toFixed(0)} ms`);
		}
		expect(over, `interactions over ${INTERACTION} ms`).toEqual([]);
	}

	const nav = () => page.locator('#sidebar');
	/** The rows of the list of notes, as they stand. */
	const rows = { selector: '[data-note-row]', changed: true };

	test('first sync of 5,000 notes', async () => {
		await page.goto('/');
		const ready = await markTime(page, 'preston:ready');
		const synced = await page.evaluate(
			(ws) =>
				performance
					.getEntriesByName('preston:synced')
					.find((m) => (m as PerformanceMark).detail?.ws === ws)?.startTime ?? -1,
			notebook
		);
		await expect(page.locator('#main [data-subnotebook] a').first()).toBeVisible();
		results.push(`first sync: synced at ${synced.toFixed(0)} ms, ready at ${ready.toFixed(0)} ms`);
		expect(synced).toBeGreaterThan(0);
		expect(ready, 'first visit ready (ms)').toBeLessThan(FIRST_SYNC);
	});

	test('warm start', async () => {
		// After a failure this is a new device: synced first, untimed.
		if (page.url() === 'about:blank') await open('/');
		// The service worker holds the shell once it has taken over.
		await page.evaluate(() => navigator.serviceWorker.ready);
		const times: number[] = [];
		for (let i = 0; i < 5; i++) {
			await page.reload();
			times.push(await markTime(page, 'preston:ready'));
		}
		results.push(`warm start: ${fmt(times)} ms (median ${median(times).toFixed(0)})`);
		expect(median(times), 'warm start ready (ms)').toBeLessThan(WARM_START);
	});

	test('going between the archive and the trash', async () => {
		await open('/');
		await interaction(5, async (record) => {
			for (const name of ['Archive', 'Trash'])
				record(
					`to ${name}`,
					await timeTo(page, () => nav().getByRole('link', { name, exact: true }).click(), {
						selector: 'h1',
						text: name
					})
				);
		});
	});

	/** Opens a subnotebook of 120 notes from the notebook, once its first note is there. */
	async function openSubnotebook(n: number) {
		await open('/');
		await page
			.locator('#main')
			.getByRole('link', { name: `Subnotebook ${n}`, exact: true })
			.click();
		await expect.poll(() => page.locator('[data-note-row]').count()).toBeGreaterThan(5);
		await expect(page.locator('.ProseMirror').first()).toBeVisible();
	}

	test('opening a subnotebook', async () => {
		// Its parts load on the first visit.
		await openSubnotebook(1);
		await interaction(5, async (record) => {
			await page.goBack();
			const link = page.locator('#main').getByRole('link', { name: 'Subnotebook 2', exact: true });
			await expect(link).toBeVisible();
			record(
				'opening a subnotebook',
				await timeTo(page, () => link.click(), { selector: '[data-note-row]', min: 5 })
			);
		});
	});

	test('folding a note and choosing notes in the list', async () => {
		await openSubnotebook(3);
		const row = (n: number) => page.locator('[data-note-row]').nth(n);
		let at = 0;
		await interaction(5, async (record) => {
			await row(0).focus();
			record('unfolding', await timeTo(page, () => page.keyboard.press('ArrowRight'), rows));
			record('folding', await timeTo(page, () => page.keyboard.press('ArrowLeft'), rows));
			at++;
			const to = row(at);
			record(
				'choosing a note',
				await timeTo(page, () => to.click(), {
					selector: '[data-note-row][aria-selected="true"]',
					changed: true
				})
			);
		});
	});

	test('the tags, one of them, and the box for a tag', async () => {
		await open('/tags');
		const tag = page.locator('#main').getByRole('link', { name: 'area-1, 250 notes' });
		await tag.click();
		await expect(page.getByRole('heading', { level: 1, name: '#area-1' })).toBeVisible();
		await page.goBack();
		await interaction(5, async (record) => {
			await expect(tag).toBeVisible();
			record(
				'a tag of 250 notes',
				await timeTo(page, () => tag.click(), { selector: 'h1', text: '#area-1' })
			);
			record(
				'back to 500 tags',
				await timeTo(
					page,
					() =>
						page
							.getByRole('navigation', { name: 'Where this tag is' })
							.getByRole('link', { name: 'Tags' })
							.click(),
					{ selector: 'h1', text: 'Tags' }
				)
			);
		});
		await openSubnotebook(5);
		await interaction(5, async (record) => {
			await page.locator('[data-note-row]').first().focus();
			record(
				'asking for a tag',
				await timeTo(page, () => page.keyboard.press('t'), {
					selector: 'dialog[open] [role="option"]',
					min: 50
				})
			);
			record(
				'finding a tag',
				await timeTo(page, () => page.keyboard.press('9'), {
					selector: 'dialog[open] [role="option"][aria-selected="true"]'
				})
			);
			await page.keyboard.press('Escape');
			await expect(page.locator('dialog[open]')).toHaveCount(0);
		});
	});

	test('dragging a note through the list', async () => {
		await openSubnotebook(4);
		const list = page.getByRole('tree', { name: 'Notes' });
		const from = (await page.locator('[data-note-row]').nth(2).boundingBox())!;

		// Count frames from here on: their spacing, and any long one.
		await page.evaluate(() => {
			const w = window as unknown as { frames: number[]; long: number[]; going: boolean };
			w.frames = [];
			w.long = [];
			w.going = true;
			new PerformanceObserver((list) => {
				for (const e of list.getEntries()) w.long.push(e.duration);
			}).observe({ type: 'long-animation-frame', buffered: false });
			let last = 0;
			const frame = (t: number) => {
				if (last) w.frames.push(t - last);
				last = t;
				if (w.going) requestAnimationFrame(frame);
			};
			requestAnimationFrame(frame);
		});

		// Whether a place to drop it showed, so the drag is known to be real.
		await page.evaluate(() => {
			const w = window as unknown as { places: number };
			w.places = 0;
			new MutationObserver(() => {
				if (document.querySelector('[data-note-row]:is(.before, .after, .into)')) w.places++;
			}).observe(document.body, { attributes: true, attributeFilter: ['class'], subtree: true });
		});
		const frame = () => page.evaluate(() => new Promise(requestAnimationFrame));
		await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
		await page.mouse.down();
		// Down the list and back, as a hand would wander, a frame between moves.
		const box = (await list.boundingBox())!;
		const bottom = Math.min(box.y + box.height, page.viewportSize()!.height) - 20;
		for (let i = 0; i <= 120; i++) {
			const share = 1 - Math.abs(60 - i) / 60;
			await page.mouse.move(box.x + box.width / 2, box.y + 10 + share * (bottom - box.y - 10));
			await frame();
		}
		await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
		await frame();
		await page.mouse.up();
		expect(
			await page.evaluate(() => (window as unknown as { places: number }).places),
			'places to drop it shown'
		).toBeGreaterThan(0);

		const { frames, long } = await page.evaluate(() => {
			const w = window as unknown as { frames: number[]; long: number[]; going: boolean };
			w.going = false;
			return { frames: w.frames, long: w.long };
		});
		const p95 = quantile(frames, 0.95);
		const worst = Math.max(0, ...long);
		results.push(
			`list drag: ${frames.length} frames, p95 ${p95.toFixed(1)} ms, longest ${Math.max(...frames).toFixed(1)} ms, ${long.length} long animation frames (worst ${worst.toFixed(0)} ms)`
		);
		expect(frames.length).toBeGreaterThan(60);
		expect(p95, 'p95 frame (ms)').toBeLessThan(FRAME_P95);
		expect(worst, 'longest animation frame (ms)').toBeLessThan(LONG_FRAME);
	});
});
