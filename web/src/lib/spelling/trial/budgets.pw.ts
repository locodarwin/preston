// What spelling costs in a text of 200,000 words on a processor ten times
// slower: the time from a key press until the page is drawn, with checking on
// and off, and what the dictionary takes to load and to keep.
import { readFileSync, statSync } from 'node:fs';
import { brotliCompressSync } from 'node:zlib';
import { expect, test, type Page } from '@playwright/test';
import type { Trial } from './main.js';

declare const window: Window & { trial: Trial; keys: number[]; slices: number[] };

const BUDGET = 50;
const WORDS = 200_000;
const PROSE =
	'the lantern swung over the narrow bridge and wrod by wrod teh captain read the letter again before the storm came down from the hills '.repeat(
		2
	);

const at = (sorted: number[], part: number) => sorted[Math.floor((sorted.length - 1) * part)];

async function slow(page: Page, rate: number) {
	const tools = await page.context().newCDPSession(page);
	await tools.send('Emulation.setCPUThrottlingRate', { rate });
}

/** Types into the middle of the text, with the pauses a person makes. */
async function type(page: Page, words = Infinity) {
	await page.evaluate(() => {
		const { view } = window.trial;
		let middle = 0;
		view.state.doc.descendants((node, pos) => {
			if (!middle && node.isTextblock && pos > view.state.doc.content.size / 2) middle = pos + 1;
			return !middle;
		});
		const { tr, selection } = view.state;
		const Selection = selection.constructor as unknown as {
			create(doc: typeof tr.doc, pos: number): typeof selection;
		};
		view.dispatch(tr.setSelection(Selection.create(tr.doc, middle)).scrollIntoView());
		view.focus();
		const first = !window.keys;
		window.keys = [];
		if (!first) return;
		const drawn = new MessageChannel();
		const waiting: number[] = [];
		drawn.port1.onmessage = () => {
			const now = performance.now();
			for (const from of waiting.splice(0)) window.keys.push(now - from);
		};
		// From when the key was pressed, so time spent waiting for the page counts.
		window.addEventListener(
			'keydown',
			(event) => {
				waiting.push(event.timeStamp);
				requestAnimationFrame(() => drawn.port2.postMessage(0));
			},
			{ capture: true }
		);
	});
	for (const word of PROSE.split(' ').slice(0, words)) {
		await page.keyboard.type(word + ' ', { delay: 60 });
		if (/[aeiou]$/.test(word)) await page.waitForTimeout(350);
	}
	await page.waitForTimeout(300);
	const keys = (await page.evaluate(() => window.keys)).sort((a, b) => a - b);
	const [count, over] = [keys.length, keys.filter((ms) => ms > BUDGET).length];
	return { keys, count, median: at(keys, 0.5), p95: at(keys, 0.95), max: keys.at(-1)!, over };
}

const show = (found: Record<string, number | number[]>) =>
	Object.entries(found)
		.filter((entry): entry is [string, number] => typeof entry[1] === 'number')
		.map(([name, value]) => `${name} ${Math.round(value * 10) / 10}`)
		.join(', ');

/** What the page and the worker hold once their garbage is collected, in MB. */
async function memory(page: Page) {
	const [worker] = page.workers();
	const collect = () => (globalThis as unknown as { gc: () => void }).gc();
	await page.evaluate(collect);
	await worker?.evaluate(collect);
	const inPage = await page.context().newCDPSession(page);
	const { usedSize } = await inPage.send('Runtime.getHeapUsage');
	return { page: usedSize / 1e6, worker: worker ? (await workerHeap(page)) / 1e6 : 0 };
}

/** A worker answers through a line of its own to the browser. */
async function workerHeap(page: Page): Promise<number> {
	const browser = await page.context().browser()!.newBrowserCDPSession();
	const { targetInfos } = await browser.send('Target.getTargets', {
		filter: [{ type: 'worker' }]
	});
	const { targetId } = targetInfos.find(({ url }) => url.includes('worker'))!;
	const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: false });
	const answer = new Promise<number>((resolve) =>
		browser.on('Target.receivedMessageFromTarget', ({ message }) => {
			const { id, result } = JSON.parse(message);
			if (id === 1) resolve(result.usedSize);
		})
	);
	const message = JSON.stringify({ id: 1, method: 'Runtime.getHeapUsage' });
	await browser.send('Target.sendMessageToTarget', { sessionId, message });
	return answer;
}

test.setTimeout(150_000);

// Everything else on the machine weighs on both halves alike, so the
// difference is the plugin's.
test('typing with checking on and off by turns, in one page', async ({ page }) => {
	await page.addInitScript(() => {
		const idle = window.requestIdleCallback.bind(window);
		window.slices = [];
		window.requestIdleCallback = (then, options) =>
			idle((deadline) => {
				const from = performance.now();
				then(deadline);
				window.slices.push(performance.now() - from);
			}, options);
	});
	await page.goto(`/?words=${WORDS}`);
	await page.waitForFunction(() => window.trial?.done(), null, { timeout: 60_000 });
	await slow(page, 10);
	const times: Record<'on' | 'off', number[]> = { on: [], off: [] };
	const slices: number[] = [];
	// The first keys on a page are slow whoever handles them: they are not counted.
	await type(page, 6);
	for (let turn = 0; turn < 8; turn++) {
		const on = turn % 2 === 0;
		await page.evaluate(
			(on) => window.trial.spelling.setSpellingEnabled(window.trial.view, on),
			on
		);
		if (on) await page.waitForFunction(() => window.trial.done(), null, { timeout: 60_000 });
		await page.waitForTimeout(500);
		await page.evaluate(() => (window.slices = []));
		const { keys } = await type(page, 12);
		times[on ? 'on' : 'off'].push(...keys);
		if (on) slices.push(...(await page.evaluate(() => window.slices)));
	}
	const sum = (keys: number[]) => {
		keys.sort((a, b) => a - b);
		return { count: keys.length, median: at(keys, 0.5), p95: at(keys, 0.95), max: keys.at(-1)! };
	};
	const [on, off] = [sum(times.on), sum(times.off)];
	console.log(`  off: ms from key to page: ${show(off)}`);
	console.log(`  on: ms from key to page: ${show(on)}`);
	console.log(`  the plugin's own idle slices, ms: ${show(sum(slices))}`);
	expect(on.median).toBeLessThan(BUDGET);
	expect(on.median - off.median).toBeLessThan(10);
});

test('typing while the whole text is being checked for the first time', async ({ page }) => {
	await page.goto(`/?words=${WORDS}&spelling=on`);
	await page.waitForFunction(() => !!window.trial);
	await slow(page, 10);
	const began = await page.evaluate(() => window.trial.done());
	expect(began).toBe(false);
	const found = await type(page);
	console.log(`  during the first check: ms from key to page: ${show(found)}`);
	expect(found.median).toBeLessThan(BUDGET);
});

test('loading, and memory', async ({ page }) => {
	await page.goto(`/?words=${WORDS}&spelling=off`);
	await page.waitForFunction(() => !!window.trial);
	const before = await memory(page);
	for (const rate of [1, 10]) {
		await slow(page, rate);
		await page.goto(`/?words=${WORDS}`);
		await page.waitForFunction(() => window.trial?.times.all > 0, null, { timeout: 90_000 });
		const times = await page.evaluate(() => window.trial.times);
		const marks = await page.evaluate(() => window.trial.marks());
		console.log(`  ${rate} times slower: ms to ${show(times)}; ${marks} words marked`);
	}
	await slow(page, 1);
	const after = await memory(page);
	console.log(`  MB without: ${show(before)}`);
	console.log(`  MB with: ${show(after)}`);
	expect(after.worker).toBeLessThan(40);
	expect(after.page - before.page).toBeLessThan(40);
});

test('the size of a dictionary', () => {
	const folder = new URL('../../../../static/dictionaries/', import.meta.url);
	const { languages } = JSON.parse(readFileSync(new URL('index.json', folder), 'utf8'));
	for (const { tag, affixes, words, common } of languages) {
		const files: URL[] = [affixes, common, ...words].map((file: string) => new URL(file, folder));
		const raw = files.reduce((sum, file) => sum + statSync(file).size, 0);
		const sent = files.reduce(
			(sum, file) => sum + brotliCompressSync(readFileSync(file)).length,
			0
		);
		console.log(
			`  ${tag}: ${Math.round(sent / 1024)} KB to download, ${Math.round(raw / 1024)} KB kept`
		);
		expect(sent).toBeLessThan(250 * 1024);
	}
});
