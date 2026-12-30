// Work done in a worker, so that a page stays quick while files are
// read. A page asks for something by name, hears how far along it is, may call
// it off, and answers what the worker asks back, such as for a picture. Where
// no worker can start, the same code answers in the page. Exports use this
// (run.ts) and so do imports (../import/run.ts).

export interface Port {
	postMessage(message: unknown, transfer?: Transferable[]): void;
	onmessage: ((event: MessageEvent) => void) | null;
}

type ToWorker =
	| { say: 'do'; id: number; name: string; given: unknown }
	| { say: 'stop'; id: number }
	| { say: 'answer'; id: number; value: unknown };
type ToNote =
	| { say: 'ready' }
	| { say: 'progress'; id: number; done: number }
	| { say: 'question'; id: number; of: number; question: unknown }
	| { say: 'done'; id: number; value: unknown }
	/** `message` is one for people, or null for an error nobody expected, told in `why`. */
	| { say: 'failed'; id: number; message: string | null; why: string };

/** What a piece of work has to go by. */
export interface Task {
	signal: AbortSignal;
	onProgress: (done: number) => void;
	/** Asks the page something; null where it has no answer. */
	ask: (question: unknown) => Promise<unknown>;
	/** Hands these over rather than copying them. */
	handOver: (...buffers: ArrayBufferLike[]) => void;
}
export type Work = Record<string, (given: never, task: Task) => unknown>;

/** Whether bytes have a buffer to themselves, and so may be handed over. */
export const isWhole = (b: Uint8Array) =>
	b.byteOffset === 0 && b.byteLength === b.buffer.byteLength;
/** Bytes that take no more with them than themselves when they are copied. */
export const tight = (b: Uint8Array) => (isWhole(b) ? b : b.slice());

/**
 * The worker's half: does what it is asked until the function this returns is
 * called. `forPeople` tells errors made for people from the rest.
 */
export function serve(
	port: Port,
	work: Work,
	forPeople: (err: unknown) => err is Error
): () => void {
	const running = new Map<number, AbortController>();
	const asked = new Map<number, (value: unknown) => void>();
	let questions = 0;
	const post = (message: ToNote, transfer: Transferable[] = []) =>
		port.postMessage(message, transfer);

	const run = async (id: number, name: string, given: unknown) => {
		const stop = new AbortController();
		running.set(id, stop);
		const transfer: Transferable[] = [];
		try {
			const value = await work[name](given as never, {
				signal: stop.signal,
				onProgress: (done) => post({ say: 'progress', id, done }),
				ask: (question) =>
					new Promise((resolve) => {
						asked.set(++questions, resolve);
						post({ say: 'question', id: questions, of: id, question });
					}),
				handOver: (...buffers) => transfer.push(...(buffers as ArrayBuffer[]))
			});
			if (!stop.signal.aborted) post({ say: 'done', id, value }, transfer);
		} catch (err) {
			if (!stop.signal.aborted)
				post({
					say: 'failed',
					id,
					message: forPeople(err) ? err.message : null,
					why: err instanceof Error ? `${err.name}: ${err.message}` : String(err)
				});
		} finally {
			running.delete(id);
		}
	};
	port.onmessage = ({ data }: MessageEvent<ToWorker>) => {
		if (data.say === 'do') void run(data.id, data.name, data.given);
		else if (data.say === 'stop') running.get(data.id)?.abort();
		else {
			asked.get(data.id)?.(data.value);
			asked.delete(data.id);
		}
	};
	post({ say: 'ready' });
	return () => {
		for (const stop of running.values()) stop.abort();
	};
}

/**
 * A copy of plain data that can be posted. A page's own state is wrapped by
 * what watches it for changes, and a wrapped object cannot be.
 */
function unwrapped(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(unwrapped);
	if (typeof value === 'function') return undefined;
	if (typeof value !== 'object' || value === null) return value;
	const kind = Object.getPrototypeOf(value);
	if (kind !== Object.prototype && kind !== null) return value;
	return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, unwrapped(v)]));
}

export interface AskOptions {
	signal?: AbortSignal;
	onProgress?: (done: number) => void;
	/** Answers what the work asks back. */
	answer?: (question: unknown) => Promise<unknown>;
}

interface Waiting extends AskOptions {
	resolve: (value: never) => void;
	reject: (err: unknown) => void;
}

export interface HelperOptions {
	/** Starts the worker. */
	start: () => Worker;
	/** The same work, loaded only when it has to be done in the page. */
	inPage: () => Promise<(port: Port) => () => void>;
	/** Makes the error a person sees. */
	error: new (message: string, options?: ErrorOptions) => Error;
	/** What to say when something nobody expected went wrong. */
	sorry: string;
}

/** The page's half. It starts its worker when it is first asked for something. */
export class Helper {
	#options: HelperOptions;
	/** Its worker, or what stands in for it: none yet, or none any more until the next ask, or for good. */
	#port: Promise<Port> | 'none' | 'closed' = 'none';
	#end = () => {};
	#last = 0;
	#waiting = new Map<number, Waiting>();

	constructor(options: HelperOptions) {
		this.#options = options;
	}

	async ask<T>(name: string, given: unknown, options: AskOptions = {}): Promise<T> {
		const { signal } = options;
		signal?.throwIfAborted();
		const id = ++this.#last;
		let off = () => {};
		try {
			return await new Promise<T>((resolve, reject) => {
				this.#waiting.set(id, { ...options, resolve, reject });
				const stop = () => {
					// What it is doing ends when it next looks; nobody waits for that.
					if (this.#port instanceof Promise)
						void this.#port.then(
							(port) => this.#post(port, { say: 'stop', id }),
							() => {}
						);
					reject(signal!.reason);
				};
				signal?.addEventListener('abort', stop);
				off = () => signal?.removeEventListener('abort', stop);
				this.#connect()
					.then((port) => {
						if (this.#waiting.has(id)) this.#post(port, { say: 'do', id, name, given });
					})
					.catch((err: unknown) => reject(this.#sorry(err)));
			});
		} finally {
			off();
			this.#waiting.delete(id);
		}
	}

	/** Ends the worker, and with it whatever it was doing. */
	close() {
		this.#stop(new DOMException('It was closed.', 'AbortError'));
		this.#port = 'closed';
	}

	#stop(why: unknown) {
		this.#end();
		this.#end = () => {};
		if (this.#port !== 'closed') this.#port = 'none';
		for (const w of this.#waiting.values()) w.reject(why);
		this.#waiting.clear();
	}

	#sorry(cause: unknown): Error {
		return new this.#options.error(this.#options.sorry, { cause });
	}

	#post(port: Port, message: ToWorker) {
		try {
			port.postMessage(message);
		} catch (err) {
			if (!(err instanceof DOMException && err.name === 'DataCloneError')) throw err;
			port.postMessage(unwrapped(message));
		}
	}

	#connect(): Promise<Port> {
		if (this.#port === 'closed') return Promise.reject(new Error('It was closed.'));
		if (this.#port === 'none') this.#port = this.#startWorker().catch(() => this.#stayInPage());
		return this.#port;
	}

	#startWorker(): Promise<Port> {
		return new Promise((resolve, reject) => {
			// It throws, or tells of an error before it is ready, where a browser
			// has no workers of this kind or the script could not be loaded.
			const worker = this.#options.start();
			this.#end = () => worker.terminate();
			let ready = false;
			worker.onerror = (event) => {
				event.preventDefault?.();
				const why = new Error(event.message || 'The worker could not start.');
				if (ready) this.#stop(this.#sorry(why));
				else {
					worker.terminate();
					reject(why);
				}
			};
			worker.onmessage = ({ data }: MessageEvent<ToNote>) => {
				if (data.say === 'ready') {
					ready = true;
					resolve(worker);
				} else this.#hear(worker, data);
			};
		});
	}

	async #stayInPage(): Promise<Port> {
		const answering = await this.#options.inPage();
		if (this.#port === 'closed') throw new Error('It was closed.');
		const { port1, port2 } = new MessageChannel();
		const stop = answering(port2);
		this.#end = () => {
			stop();
			port1.close();
		};
		port1.onmessage = ({ data }: MessageEvent<ToNote>) => this.#hear(port1, data);
		return port1;
	}

	#hear(port: Port, message: ToNote) {
		if (message.say === 'ready') return;
		const of = this.#waiting.get(message.say === 'question' ? message.of : message.id);
		if (!of) return;
		if (message.say === 'progress') of.onProgress?.(message.done);
		else if (message.say === 'done') of.resolve(message.value as never);
		else if (message.say === 'failed')
			of.reject(
				message.message === null
					? this.#sorry(new Error(message.why))
					: new this.#options.error(message.message)
			);
		else {
			const { id } = message;
			const reply = (value: unknown) => this.#post(port, { say: 'answer', id, value });
			// A question that cannot be answered has no answer: the work goes on without.
			Promise.resolve(of.answer?.(message.question) ?? null)
				.then(reply)
				.catch(() => reply(null));
		}
	}
}
