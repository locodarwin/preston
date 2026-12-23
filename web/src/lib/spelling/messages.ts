// What the app and the worker say to each other, and the worker's half of it.
// The half is plain code over a port, so tests run it without a worker.

import { Checker, type SuggestLimits } from './checker.js';
import type { Language } from './languages.js';
import type { WordList } from './wordLists.js';

export type Ask =
	| { kind: 'load'; language: Language; from: string }
	| { kind: 'lists'; lists: readonly WordList[] }
	| { kind: 'check'; keys: string[] }
	| { kind: 'suggest'; key: string; limits: SuggestLimits };

export type Request = Ask & { id: number };
export type Reply = { id: number; value: unknown } | { id: number; error: string };

export interface Port {
	postMessage(message: unknown): void;
	onmessage: ((event: MessageEvent) => void) | null;
}

export type ReadFile = (url: string) => Promise<Uint8Array>;

// Larger than any dictionary there is, so a wrong file cannot fill the memory.
const LARGEST_FILE = 64 * 1024 * 1024;

/** Reads a file of the app's own. It is the only request spelling makes. */
export async function fetchFile(url: string): Promise<Uint8Array> {
	const response = await fetch(url);
	if (!response.ok) throw new Error(`${url}: ${response.status}`);
	// A missing file may be answered with the app's page.
	if (response.headers.get('Content-Type')?.startsWith('text/html'))
		throw new Error(`${url}: not found`);
	const bytes = new Uint8Array(await response.arrayBuffer());
	if (bytes.length > LARGEST_FILE) throw new Error(`${url}: too large`);
	return bytes;
}

/** Answers what is asked over a port, one thing at a time. */
export function answer(port: Port, readFile: ReadFile = fetchFile) {
	let checker: Checker | null = null;
	let lists: readonly WordList[] = [];

	const run = async (ask: Ask): Promise<unknown> => {
		switch (ask.kind) {
			case 'load': {
				const { language, from } = ask;
				const read = (path: string) => readFile(from + path);
				const [affixes, common, ...words] = await Promise.all([
					read(language.affixes),
					language.common ? read(language.common) : new Uint8Array(),
					...language.words.map(read)
				]);
				checker = new Checker({
					tag: language.tag,
					script: language.script,
					affixes,
					words,
					common: new TextDecoder().decode(common)
				});
				checker.setLists(lists);
				return true;
			}
			case 'lists':
				lists = ask.lists;
				checker?.setLists(lists);
				return true;
			case 'check': {
				const now = checker;
				if (!now) throw new Error('No dictionary');
				return ask.keys.map((key) => now.check(key));
			}
			case 'suggest':
				return checker?.suggest(ask.key, ask.limits) ?? [];
		}
	};

	// In the order they came, so a word checked after a list is judged by it.
	let last: Promise<void> = Promise.resolve();
	port.onmessage = (event) => {
		const { id, ...ask } = event.data as Request;
		last = last.then(async () => {
			let reply: Reply;
			try {
				reply = { id, value: await run(ask as Ask) };
			} catch (error) {
				reply = { id, error: error instanceof Error ? error.message : String(error) };
			}
			port.postMessage(reply);
		});
	};
}
