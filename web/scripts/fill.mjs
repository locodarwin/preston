// The made-up library the budgets are measured on, for a new, empty server
// just started: ../scripts/fill-library.mjs, with the setup link's token
// from what the server printed.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Fills it, as perf@example.com, and gives the library's ID.
 * @param {string} base the server's address
 * @param {string} log the file with what it printed
 * @param {number} sections how many sections, in novels of 120
 * @param {Record<string, string>} env more environment for the program that fills it
 * @returns {string}
 */
export function fill(base, log, sections, env = {}) {
	const token = readFileSync(log, 'utf8').match(/setup\?token=([\w-]+)/)?.[1];
	if (!token) throw new Error(`no setup link in ${log}`);
	const script = join(import.meta.dirname, '../../scripts/fill-library.mjs');
	return execFileSync(process.execPath, [script, base, token, String(sections)], {
		encoding: 'utf8',
		env: { ...process.env, ...env }
	}).trim();
}
