// What every browser test is made with, in place of Playwright's own `test`. Each window a
// test opened is closed after it, passed or failed: one left open holds a whole app in
// memory until its worker ends, and over a run that comes to gigabytes. And a test fails when
// a page it opened did: an error nobody caught, which a person would not be told of.
import { expect, test as base, type BrowserContext } from '@playwright/test';

export * from '@playwright/test';

interface Watched {
	closing: void;
	/** The errors that a test brings about on purpose: `test.use({ allowed: [/.../] })`. */
	allowed: RegExp[];
	noPageErrors: void;
}

export const test = base.extend<Watched>({
	allowed: [[], { option: true }],
	noPageErrors: [
		async ({ browser, allowed }, use) => {
			const errors: string[] = [];
			const watch = (c: BrowserContext) =>
				c.on('weberror', (e) => {
					const err = e.error();
					if (!allowed.some((a) => a.test(String(err)))) errors.push(err.stack || String(err));
				});
			for (const c of browser.contexts()) watch(c);
			const { newContext } = browser;
			browser.newContext = async (...options) => {
				const made = await newContext.apply(browser, options);
				watch(made);
				return made;
			};
			await use();
			browser.newContext = newContext;
			expect(errors, 'errors in the page that nobody caught').toEqual([]);
		},
		{ auto: true }
	],
	closing: [
		async ({ browser }, use) => {
			// Those a whole file shares, made before its first test.
			const shared = new Set(browser.contexts());
			await use();
			await Promise.all(browser.contexts().map((c) => shared.has(c) || c.close()));
		},
		{ auto: true }
	]
});

/**
 * For a test that holds, answers or stops requests itself (page.route): it has no service
 * worker. A page that one comes to control meanwhile sends past that, now and then. Where
 * the worker is needed all the same, wait for it first (controlled, in helpers.ts).
 */
export const routed = test.extend({ serviceWorkers: 'block' });

/** For a test that blocks the app's own code, to see what is there before it. The browser says that it did not load. */
export const unstarted = routed.extend({
	// eslint-disable-next-line no-empty-pattern -- it asks for no other fixture
	allowed: ({}, use) =>
		use([/^TypeError: Failed to fetch dynamically imported module: \S+\/_app\//])
});
