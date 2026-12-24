// What the budgets have in common: a device signed in to the filled notebook, and its times.
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUDGET_DATA, BUDGET_SERVER } from '../../playwright.budgets.config';

const root = join(import.meta.dirname, '../..');
const data = join(root, BUDGET_DATA);

/** The ID of the notebook that fill.setup.ts filled. */
export function filled(): string {
	const notebook = readFileSync(join(data, 'notebook'), 'utf8');
	expect(notebook, 'the filled notebook').not.toBe('');
	return notebook;
}

/** Signs the notebook's owner in to a context, through a one-time link. */
export async function signIn(context: BrowserContext, notebook: string) {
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
export async function markTime(page: Page, name: string): Promise<number> {
	await page.waitForFunction((n) => performance.getEntriesByName(n).length > 0, name, {
		timeout: 30_000
	});
	return page.evaluate((n) => performance.getEntriesByName(n)[0].startTime, name);
}

export const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
