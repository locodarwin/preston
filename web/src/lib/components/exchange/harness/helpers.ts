// What the dialogs' browser tests share.
import { readFileSync } from 'node:fs';
import JSZip from 'jszip';
import { expect, type Page } from '@playwright/test';
import type { BookSection } from '../../../book/types';

declare global {
	interface Window {
		exchange: {
			stalled: () => number;
			read: (name: string) => Promise<BookSection[]>;
			folder: () => Record<string, string>;
			asked: () => string[];
			change: (title: string) => Promise<unknown>;
			remove: () => void;
		};
	}
}

/** Opens the page, and gives what went wrong in it: errors, blocked loads, and requests to elsewhere. */
export async function open(page: Page, query = '') {
	const wrong: string[] = [];
	page.on('pageerror', (e) => wrong.push(String(e)));
	page.on('console', (m) => {
		if (m.type() === 'error') wrong.push(m.text());
	});
	page.on('request', (r) => {
		if (!/^(?:blob:|data:|about:)|^http:\/\/localhost:5211\//.test(r.url())) wrong.push(r.url());
	});
	page.on('dialog', (d) => {
		wrong.push(`A script ran: ${d.message()}`);
		void d.dismiss();
	});
	await page.goto(`/?${query}`);
	await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeVisible();
	return wrong;
}

export const press = (page: Page, name: string) =>
	page.getByRole('button', { name, exact: true }).click();

/** Does something that downloads a file, and gives the file. */
export async function saved(page: Page, act: () => Promise<unknown>) {
	const waiting = page.waitForEvent('download');
	await act();
	const file = await waiting;
	// WebKit on Linux writes spaces in a file's name as underscores.
	return {
		name: file.suggestedFilename().replaceAll('_', ' '),
		bytes: readFileSync(await file.path())
	};
}

export const file = (name: string, content: string | Uint8Array) => ({
	name,
	mimeType: '',
	buffer: Buffer.from(content)
});
export const pick = (page: Page, ...files: ReturnType<typeof file>[]) =>
	page.locator('dialog input[type=file][multiple]').setInputFiles(files);

export async function zip(files: Record<string, string | Uint8Array>): Promise<Uint8Array> {
	const z = new JSZip();
	for (const [path, content] of Object.entries(files)) z.file(path, content);
	return z.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}
