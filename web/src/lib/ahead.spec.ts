import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/env', () => ({ version: '7' }));
import { loadAhead } from './ahead';

const list = (version = '7') => ({
	version,
	modules: ['/a.js', '/b.js', '/c.js'],
	files: ['/a.css', '/workers/w.js']
});
let asked: string[];
let isDown: boolean;
let answer: ReturnType<typeof list>;
let dataset: Record<string, string>;
const nav: { connection?: object; serviceWorker?: object } = {};
/** What the page has loaded by itself, and the server's answer to each. */
let loaded: Record<string, { responseStatus: number }[]>;
let stop = () => {};

beforeEach(() => {
	vi.useFakeTimers();
	[asked, isDown, answer, dataset, loaded] = [[], false, list(), {}, {}];
	delete nav.connection;
	delete nav.serviceWorker;
	vi.stubGlobal('navigator', nav);
	vi.stubGlobal('location', { href: 'http://preston.test/notes' });
	vi.stubGlobal('performance', {
		...performance,
		getEntriesByName: (url: string) => loaded[url] ?? []
	});
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string) => {
			asked.push(url);
			if (isDown) throw new TypeError('Failed to fetch');
			return new Response(JSON.stringify(answer));
		})
	);
	vi.stubGlobal('document', {
		documentElement: { dataset },
		createElement: () => ({}),
		head: {
			append(l: { rel: string; href: string; onload(): void; onerror(): void }) {
				asked.push(`${l.rel} ${l.href}`);
				const isLost = isDown;
				setTimeout(() => (isLost ? l.onerror() : l.onload()), 10);
			}
		}
	});
});
afterEach(() => {
	stop();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

const ALL = [
	'/_app/parts.json',
	...['/a.js', '/b.js', '/c.js'].map((f) => `modulepreload ${f}`),
	'/a.css',
	'/workers/w.js'
];

describe('loading the parts ahead', () => {
	it('starts once the page has settled, and says when all are here', async () => {
		stop = loadAhead();
		await vi.advanceTimersByTimeAsync(2900);
		expect(asked).toEqual([]);
		await vi.advanceTimersByTimeAsync(1000);
		expect(asked).toEqual(ALL);
		expect(dataset.parts).toBe('here');
	});

	it('leaves out the styles that the page has, but not those that did not load', async () => {
		loaded['http://preston.test/a.css'] = [{ responseStatus: 0 }];
		loaded['http://preston.test/workers/w.js'] = [{ responseStatus: 200 }];
		stop = loadAhead();
		await vi.advanceTimersByTimeAsync(4000);
		expect(asked).toEqual(ALL.slice(0, 5));
		expect(dataset.parts).toBe('here');
	});

	it('does nothing where a service worker holds the app', async () => {
		nav.serviceWorker = {};
		stop = loadAhead();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(asked).toEqual([]);
	});

	it('does nothing on a connection that costs money or is slow', async () => {
		for (const c of [{ saveData: true }, { type: 'cellular' }, { effectiveType: '3g' }]) {
			nav.connection = c;
			loadAhead();
			await vi.advanceTimersByTimeAsync(60_000);
		}
		expect(asked).toEqual([]);
	});

	it('asks for none of its own where the server has another build', async () => {
		answer = list('8');
		stop = loadAhead();
		await vi.advanceTimersByTimeAsync(120_000);
		expect(asked).toEqual(['/_app/parts.json']);
		expect(dataset.parts).toBeUndefined();
	});

	it('goes on where it was when the connection comes back, unless there is a new build by then', async () => {
		for (const version of ['7', '8']) {
			asked = [];
			delete dataset.parts;
			answer = list();
			const over = loadAhead();
			await vi.advanceTimersByTimeAsync(3005);
			// The first two are on their way.
			isDown = true;
			await vi.advanceTimersByTimeAsync(100);
			expect(asked).toEqual(ALL.slice(0, 5));
			isDown = false;
			answer = list(version);
			asked = [];
			await vi.advanceTimersByTimeAsync(31_000);
			expect(asked).toEqual(version === '7' ? [ALL[0], ...ALL.slice(3)] : [ALL[0]]);
			expect(dataset.parts).toBe(version === '7' ? 'here' : undefined);
			over();
		}
	});

	it('stops when it is told to', async () => {
		stop = loadAhead();
		await vi.advanceTimersByTimeAsync(3005);
		stop();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(asked).toHaveLength(3);
		expect(dataset.parts).toBeUndefined();
	});
});
