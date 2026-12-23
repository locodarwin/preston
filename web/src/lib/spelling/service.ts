// The app's side of spelling: one worker, one language and the word lists that
// go with it. An editor asks about words; answers it already has come at once.

import type { SuggestLimits } from './checker.js';
import { DICTIONARIES, languageFor, type Language } from './languages.js';
import { fetchFile, type Ask, type Port, type ReadFile, type Reply } from './messages.js';
import type { WordList } from './wordLists.js';

export type SpellingStatus =
	// No language asked for yet.
	| 'off'
	| 'loading'
	| 'ready'
	// The book's language has no dictionary.
	| 'no-dictionary'
	// Its files could not be read, or the worker stopped.
	| 'failed';

type Connection = Port & { terminate?: () => void; onerror?: unknown };

export interface SpellingOptions {
	// The folder that holds index.json, with a slash at its end.
	from?: string;
	connect?: () => Connection;
	readFile?: ReadFile;
}

// More words than a long book has. Past it the answers start afresh.
const MOST_ANSWERS = 100_000;
// Added to what a search for suggestions is given, before it is given up on.
const GRACE = 1500;

function startWorker(): Connection {
	return new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'spelling' });
}

export class Spelling {
	#from: string;
	#connect: () => Connection;
	#readFile: ReadFile;
	#port: Connection | null = null;
	#languages: Promise<Language[]> | null = null;
	#waiting = new Map<number, { resolve: (value: unknown) => void; reject: (e: Error) => void }>();
	#lastId = 0;
	#answers = new Map<string, number>();
	#lists: readonly WordList[] = [];
	#listsText = '[]';
	#status: SpellingStatus = 'off';
	#language: Language | null = null;
	#wanted = '';
	#turn = 0;
	#listeners = new Set<() => void>();
	/** Goes up whenever earlier answers may no longer hold. */
	version = 0;

	constructor({
		from = DICTIONARIES,
		connect = startWorker,
		readFile = fetchFile
	}: SpellingOptions = {}) {
		this.#from = from;
		this.#connect = connect;
		this.#readFile = readFile;
	}

	get status(): SpellingStatus {
		return this.#status;
	}

	/** The dictionary in use, which may be a near one: "en-AU" is checked by "en-GB". */
	get language(): Language | null {
		return this.#language;
	}

	/** Calls back when the status, the language or the lists change. */
	subscribe(listener: () => void): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	/** Every language there is a dictionary for. */
	languages(): Promise<Language[]> {
		this.#languages ??= this.#readFile(this.#from + 'index.json').then(
			(bytes) =>
				(JSON.parse(new TextDecoder().decode(bytes)) as { languages: Language[] }).languages
		);
		// A failure is not kept: the next ask tries again.
		this.#languages.catch(() => (this.#languages = null));
		return this.#languages;
	}

	/** Checks in a book's language from now on, given as a BCP 47 tag. */
	async setLanguage(tag: string): Promise<SpellingStatus> {
		if (tag === this.#wanted && this.#status !== 'failed' && this.#status !== 'off')
			return this.#status;
		this.#wanted = tag;
		const turn = ++this.#turn;
		this.#become('loading', this.#language);
		try {
			const language = languageFor(await this.languages(), tag);
			if (turn !== this.#turn) return this.#status;
			if (!language) this.#become('no-dictionary', null);
			else {
				await this.#ask({ kind: 'load', language, from: this.#address() });
				if (turn === this.#turn) this.#become('ready', language);
			}
		} catch {
			if (turn === this.#turn) this.#become('failed', null);
		}
		return this.#status;
	}

	/**
	 * The words that are right besides the dictionary's: all the lists at once,
	 * each time any of them changes. Nothing happens when they are the same.
	 */
	setLists(lists: readonly WordList[]) {
		const text = JSON.stringify(lists.map(({ id, words, ignored }) => [id, words, !!ignored]));
		if (text === this.#listsText) return;
		this.#listsText = text;
		this.#lists = lists.map((list) => ({ ...list, words: [...list.words] }));
		if (this.#port) this.#ask({ kind: 'lists', lists: this.#lists }).catch(() => {});
		this.#forget();
		this.#tell();
	}

	get lists(): readonly WordList[] {
		return this.#lists;
	}

	/** What is wrong with a word (checker.ts), if that is known already. */
	known(key: string): number | undefined {
		return this.#answers.get(key);
	}

	/** Finds out about words, so that known() has them. False when it could not. */
	async check(keys: Iterable<string>): Promise<boolean> {
		if (this.#status !== 'ready') return false;
		const unknown = [...new Set(keys)].filter((key) => !this.#answers.has(key));
		if (unknown.length === 0) return true;
		const { version } = this;
		try {
			const answers = (await this.#ask({ kind: 'check', keys: unknown })) as number[];
			// A list or the language changed meanwhile: these are old answers.
			if (version !== this.version) return false;
			if (this.#answers.size > MOST_ANSWERS) this.#answers.clear();
			unknown.forEach((key, i) => this.#answers.set(key, answers[i]));
			return true;
		} catch {
			return false;
		}
	}

	/** Better spellings for a word, the best first. Empty when there are none in time. */
	async suggest(key: string, limits: SuggestLimits = {}): Promise<string[]> {
		if (this.#status !== 'ready') return [];
		let timer: ReturnType<typeof setTimeout> | undefined;
		const tooLate = new Promise<string[]>((resolve) => {
			timer = setTimeout(() => resolve([]), (limits.milliseconds ?? 300) + GRACE);
		});
		const found = this.#ask({ kind: 'suggest', key, limits }).catch(() => []) as Promise<string[]>;
		return Promise.race([found, tooLate]).finally(() => clearTimeout(timer));
	}

	/** Stops the worker. setLanguage starts another. */
	close() {
		this.#turn++;
		this.#wanted = '';
		this.#stop('Closed');
		this.#become('off', null);
	}

	// A worker resolves addresses from its own file, so it is given a whole one.
	#address(): string {
		return typeof location === 'undefined' ? this.#from : new URL(this.#from, location.href).href;
	}

	#become(status: SpellingStatus, language: Language | null) {
		if (status === this.#status && language === this.#language) return;
		this.#status = status;
		this.#language = language;
		this.#forget();
		this.#tell();
	}

	#forget() {
		this.#answers.clear();
		this.version++;
	}

	#tell() {
		for (const listener of [...this.#listeners]) listener();
	}

	#ask(ask: Ask): Promise<unknown> {
		const port = this.#open();
		const id = ++this.#lastId;
		return new Promise((resolve, reject) => {
			this.#waiting.set(id, { resolve, reject });
			port.postMessage({ ...ask, id });
		});
	}

	#open(): Connection {
		if (this.#port) return this.#port;
		const port = this.#connect();
		this.#port = port;
		port.onmessage = (event) => {
			const reply = event.data as Reply;
			const waiting = this.#waiting.get(reply.id);
			this.#waiting.delete(reply.id);
			if ('error' in reply) waiting?.reject(new Error(reply.error));
			else waiting?.resolve(reply.value);
		};
		port.onerror = () => {
			if (this.#port !== port) return;
			this.#stop('The spelling worker stopped');
			this.#become('failed', null);
		};
		if (this.#lists.length > 0) this.#ask({ kind: 'lists', lists: this.#lists }).catch(() => {});
		return port;
	}

	#stop(why: string) {
		const port = this.#port;
		this.#port = null;
		port?.terminate?.();
		for (const { reject } of this.#waiting.values()) reject(new Error(why));
		this.#waiting.clear();
	}
}
