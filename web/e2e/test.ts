// What every browser test is made with, in place of Playwright's own `test`. Each window a
// test opened is closed after it, passed or failed: one left open holds a whole app in
// memory until its worker ends, and over a run that comes to gigabytes.
import { test as base } from '@playwright/test';

export * from '@playwright/test';

export const test = base.extend<{ closing: void }>({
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
