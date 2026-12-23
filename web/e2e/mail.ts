// The emails a test's server sent, which it writes as files.
import { expect } from '@playwright/test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The emails in a folder, newest first. The server writes each under a name that starts
 * with a dot and then renames it: one still under that name can be gone before it is read.
 */
export function emailsIn(dir: string): string[] {
	let files: string[];
	try {
		files = readdirSync(dir);
	} catch {
		// Nothing was sent yet.
		return [];
	}
	return files
		.filter((f) => f.endsWith('.eml') && !f.startsWith('.'))
		.sort()
		.reverse()
		.map((f) => readFileSync(join(dir, f), 'utf8'));
}

/**
 * The newest sign-in or invite link sent to an address, or '' if none. Notification
 * emails, which have no token, are passed over.
 */
export function newestLinkIn(dir: string, to: string): string {
	for (const text of emailsIn(dir)) {
		const found = text.match(/https?:\/\/\S+token=[\w-]+/)?.[0];
		if (text.includes(`To: ${to}\r\n`) && found) return found;
	}
	return '';
}

/** Waits for a link to an address other than the one it had before, and returns it. */
export async function newLinkIn(
	dir: string,
	to: string,
	before = '',
	timeout?: number
): Promise<string> {
	let link = '';
	await expect
		.poll(() => (link = newestLinkIn(dir, to)) !== '' && link !== before, {
			message: `a new link to ${to}`,
			timeout
		})
		.toBe(true);
	return link;
}
