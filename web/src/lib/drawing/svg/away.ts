// Has SVG files read in a worker, which is ended when it takes too long. The file is anyone's,
// and a small one can be made to take minutes, so it is never read in the page: where a browser
// starts no worker, it is not read.
import { READY, type Answer, type Ask } from './answer';
import type { Opened } from './read';
import { SvgError } from './xml';

/** How long one file may take, and how long the worker may take to load, in milliseconds. */
export const TIME = 5000;
const LOADS = 20_000;
/** How long all the pictures of a drawing may take together. */
const ALL = 10_000;

const TOO_MUCH = 'There is too much in this SVG to open it here.';

type Port = Pick<Worker, 'postMessage' | 'terminate'> & {
	onmessage: ((e: MessageEvent) => void) | null;
	onerror: ((e: ErrorEvent) => void) | null;
};
/** What starts one. Tests put another in its place, where there are none. */
export const workers = {
	start: (): Port =>
		new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'svg' })
};

/** Reads one file after another in the same worker. Close it after. */
export class Away {
	#port: Port | null = null;

	async ask(ask: Ask, time = TIME): Promise<Answer> {
		const port = (this.#port ??= await this.#start());
		try {
			const answered = heard<Answer>(port, time, TOO_MUCH);
			port.postMessage(ask);
			return await answered;
		} catch (err) {
			// It is at it still, or has stopped: the next file gets another.
			this.close();
			throw err;
		}
	}
	async #start(): Promise<Port> {
		const port = workers.start();
		try {
			await heard<typeof READY>(port, LOADS, 'This needs a connection.');
			return port;
		} catch (err) {
			port.terminate();
			throw err;
		}
	}
	close() {
		this.#port?.terminate();
		this.#port = null;
	}
}

/** What a worker says next, or an error in words for a person. */
const heard = <T>(port: Port, time: number, late: string) =>
	new Promise<T>((done, failed) => {
		const timer = setTimeout(() => failed(new SvgError(late)), time);
		port.onmessage = (e) => {
			clearTimeout(timer);
			done(e.data as T);
		};
		// Out of memory, perhaps.
		port.onerror = (e) => {
			e.preventDefault();
			clearTimeout(timer);
			failed(new SvgError(late));
		};
	});

/** Opens a file as shapes. Throws an SvgError with why it can't be. */
export async function openAway(file: Blob): Promise<Opened> {
	const away = new Away();
	try {
		const answer = await away.ask({ do: 'open', file });
		if ('opened' in answer) return answer.opened;
		throw new SvgError('wrong' in answer ? answer.wrong : TOO_MUCH);
	} finally {
		away.close();
	}
}

/**
 * Writes the SVG pictures of a drawing anew, one after another. One that can't be, or takes too
 * long, is null, and so are the rest once all of them have.
 */
export class PictureCleaner {
	readonly #away = new Away();
	#left = ALL;

	async clean(file: Blob): Promise<string | null> {
		if (this.#left <= 0) return null;
		const start = performance.now();
		try {
			const answer = await this.#away.ask({ do: 'clean', file }, Math.min(TIME, this.#left));
			return 'clean' in answer ? answer.clean : null;
		} catch {
			return null;
		} finally {
			this.#left -= performance.now() - start;
		}
	}
	close() {
		this.#away.close();
	}
}
