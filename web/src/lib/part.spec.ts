import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messageOf } from './api/client';
import {
	insist,
	isPartError,
	letGoOfStyles,
	NEEDS_CONNECTION,
	part,
	shown,
	watchParts
} from './part';
import { toasts } from './toasts.svelte';

// As each browser says it, and the bundler's loader of styles.
const WORDS = [
	'Failed to fetch dynamically imported module: http://preston.test/_app/immutable/chunks/a.js',
	'error loading dynamically imported module: http://preston.test/_app/immutable/chunks/a.js',
	'Importing a module script failed.',
	'Unable to preload CSS for /_app/immutable/assets/a.css'
];
const away = () => Promise.reject(new TypeError(WORDS[0]));
const said = () => toasts.items.map((t) => t.message);

/** A page to load in: the links added to it, and what it is told. */
class Link extends EventTarget {
	rel = '';
	href = '';
	crossOrigin = '';
	onload?: () => void;
	onerror?: () => void;
	remove = vi.fn();
	sheet = null;
	constructor() {
		super();
		this.addEventListener('error', () => this.onerror?.());
	}
}
let page: EventTarget;
let links: Link[];
const hasNew = vi.fn<() => Promise<boolean>>();
const offer = vi.fn();
let stop = () => {};

beforeEach(() => {
	vi.useFakeTimers();
	links = [];
	page = Object.assign(new EventTarget(), {
		createElement: () => new Link(),
		head: { append: (l: Link) => links.push(l) },
		querySelectorAll: () => links
	});
	vi.stubGlobal('document', page);
	vi.stubGlobal('window', new EventTarget());
	vi.stubGlobal('HTMLLinkElement', Link);
	hasNew.mockReset().mockResolvedValue(false);
	offer.mockReset();
	stop = watchParts(hasNew, offer);
});
afterEach(() => {
	stop();
	for (const t of toasts.items) toasts.dismiss(t.id);
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe('a part that does not load', () => {
	it('is known by the words of each browser, and says what it needs', () => {
		for (const w of WORDS) {
			expect(isPartError(new TypeError(w))).toBe(true);
			expect(messageOf(new TypeError(w))).toBe(NEEDS_CONNECTION);
		}
		expect(isPartError(new TypeError('Failed to fetch'))).toBe(false);
		expect(isPartError('dynamically imported module')).toBe(false);
	});

	it('is told, puts back what asked for it, and is there when asked again', async () => {
		const undo = vi.fn();
		const settled = vi.fn();
		void part(away, undo).then(settled, settled);
		void part(away, undo).then(settled, settled);
		await vi.advanceTimersByTimeAsync(1000);
		expect(said()).toEqual([NEEDS_CONNECTION]);
		expect(undo).toHaveBeenCalledTimes(2);
		expect(settled).not.toHaveBeenCalled();
		await expect(part(async () => 'history', undo)).resolves.toBe('history');
	});

	it('comes by itself where it is part of the page, told of once', async () => {
		let isBack = false;
		const load = vi.fn(() => (isBack ? Promise.resolve('comments') : away()));
		const got = part(load);
		await vi.advanceTimersByTimeAsync(120_000);
		expect(load.mock.calls.length).toBeGreaterThan(5);
		// Told at the start, and gone from the screen since.
		expect(said()).toEqual([]);
		isBack = true;
		await vi.advanceTimersByTimeAsync(15_000);
		await expect(got).resolves.toBe('comments');
	});

	it('is not asked for again once the server has a new build, which is offered', async () => {
		hasNew.mockResolvedValue(true);
		const load = vi.fn(away);
		void insist(load);
		await vi.advanceTimersByTimeAsync(120_000);
		expect(load).toHaveBeenCalledOnce();
		expect(offer).toHaveBeenCalledOnce();
		const undo = vi.fn();
		void part(away, undo);
		await vi.advanceTimersByTimeAsync(0);
		expect(undo).toHaveBeenCalledOnce();
		expect(offer).toHaveBeenCalledTimes(2);
		expect(said()).toEqual([]);
	});

	it('passes on an error that is not of loading', async () => {
		const fault = () => Promise.reject(new Error('a fault'));
		await expect(part(fault)).rejects.toThrow('a fault');
		await expect(part(fault, () => {})).rejects.toThrow('a fault');
		expect(said()).toEqual([]);
	});

	it('is told of where nobody caught it, and only then', async () => {
		const reject = (reason: unknown) => {
			const e = Object.assign(new Event('unhandledrejection', { cancelable: true }), { reason });
			window.dispatchEvent(e);
			return e.defaultPrevented;
		};
		expect(reject(new Error('a fault'))).toBe(false);
		expect(reject(new TypeError(WORDS[1]))).toBe(true);
		await vi.advanceTimersByTimeAsync(0);
		expect(said()).toEqual([NEEDS_CONNECTION]);
	});
});

it('is not asked for any more once what asked is gone', async () => {
	const load = vi.fn(away);
	const gone = new AbortController();
	const got = vi.fn();
	void insist(load, undefined, gone.signal).then(got, got);
	await vi.advanceTimersByTimeAsync(5000);
	const tries = load.mock.calls.length;
	expect(tries).toBeGreaterThan(1);
	gone.abort();
	await vi.advanceTimersByTimeAsync(120_000);
	expect(load).toHaveBeenCalledTimes(tries);
	expect(got).not.toHaveBeenCalled();
});

describe('styles that did not load', () => {
	// Each test begins with none missing.
	afterEach(async () => {
		await vi.advanceTimersByTimeAsync(20_000);
		for (const l of links) l.onload?.();
		await vi.advanceTimersByTimeAsync(0);
	});
	const fail = (href: string) => {
		const link = Object.assign(new Link(), { rel: 'stylesheet', href });
		// The event is of the link: the page hears it on its way there.
		const e = new Event('error');
		Object.defineProperty(e, 'target', { value: link });
		page.dispatchEvent(e);
		return link;
	};

	it('are loaded with their part before it is shown', async () => {
		expect(fail('/a.css').remove).toHaveBeenCalled();
		const shown = vi.fn();
		void part(
			async () => 'history',
			() => {}
		).then(shown);
		await vi.advanceTimersByTimeAsync(0);
		expect(links.map((l) => l.href)).toEqual(['/a.css']);
		expect(shown).not.toHaveBeenCalled();
		links[0].onload?.();
		await vi.advanceTimersByTimeAsync(0);
		expect(shown).toHaveBeenCalledWith('history');
	});

	it('are tried for once, and what someone wrote is shown without them', async () => {
		fail('/a.css');
		for (const undo of [undefined, () => {}]) {
			const shown = vi.fn();
			void part(async () => 'note', undo).then(shown);
			await vi.advanceTimersByTimeAsync(0);
			expect(shown).not.toHaveBeenCalled();
			for (const l of links) l.onerror?.();
			await vi.advanceTimersByTimeAsync(0);
			expect(shown).toHaveBeenCalledWith('note');
		}
		expect(said()).toEqual([]);
	});

	it('are not waited for where the connection has gone without a word', async () => {
		fail('/a.css');
		const shown = vi.fn();
		void part(async () => 'note').then(shown);
		await vi.advanceTimersByTimeAsync(2900);
		expect(shown).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(200);
		expect(shown).toHaveBeenCalledWith('note');
	});

	it('do not keep the loader from the module, which may well be here', () => {
		const goesOn = (message: string) => {
			const e = new Event('vite:preloadError', { cancelable: true });
			window.dispatchEvent(Object.assign(e, { payload: new Error(message) }));
			return e.defaultPrevented;
		};
		expect(goesOn(WORDS[3])).toBe(true);
		expect(goesOn(WORDS[0])).toBe(false);
	});

	it('are not asked for once the parts that want them are gone', async () => {
		const [one, other] = [new AbortController(), new AbortController()];
		for (const { signal } of [one, other]) {
			void shown(async () => 'note', signal);
			fail('/a.css');
			await vi.advanceTimersByTimeAsync(0);
			for (const l of links) l.onerror?.();
			await vi.advanceTimersByTimeAsync(0);
		}
		one.abort();
		let tries = links.length;
		await vi.advanceTimersByTimeAsync(1000);
		expect(links.length).toBeGreaterThan(tries);
		links.at(-1)!.onerror?.();
		other.abort();
		tries = links.length;
		await vi.advanceTimersByTimeAsync(120_000);
		expect(links).toHaveLength(tries);
	});

	it('are not asked for after signing out, and are again with the next part', async () => {
		fail('/a.css');
		await vi.advanceTimersByTimeAsync(0);
		links[0].onerror?.();
		await vi.advanceTimersByTimeAsync(0);
		letGoOfStyles();
		await vi.advanceTimersByTimeAsync(120_000);
		expect(links).toHaveLength(1);
		void part(async () => 'note');
		await vi.advanceTimersByTimeAsync(0);
		links[1].onerror?.();
		await vi.advanceTimersByTimeAsync(1500);
		expect(links).toHaveLength(3);
	});

	it('of the pages signed out of are not asked for along with the sign-in page', async () => {
		fail('/a.css');
		await vi.advanceTimersByTimeAsync(0);
		letGoOfStyles();
		links[0].onerror?.();
		fail('/sign-in.css');
		await vi.advanceTimersByTimeAsync(1500);
		links[1].onload?.();
		await vi.advanceTimersByTimeAsync(120_000);
		expect(links.map((l) => l.href)).toEqual(['/a.css', '/sign-in.css']);
	});

	it('are asked for until they are there, for a part that shows already', async () => {
		fail('/b.css');
		await vi.advanceTimersByTimeAsync(0);
		links[0].onerror?.();
		await vi.advanceTimersByTimeAsync(1000);
		expect(links.map((l) => l.href)).toEqual(['/b.css', '/b.css']);
		links[1].onload?.();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(links).toHaveLength(2);
	});
});
