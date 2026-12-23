// Asks the worker (search.worker.ts) for a pattern's matches, and gives up on
// one that takes too long.
import { run, type Answer, type Job } from './search';

/** How long a pattern may take over the whole book, in milliseconds. */
export const PATIENCE = 2000;

export class TooSlow extends Error {
	constructor() {
		super('This pattern takes too long. Try a simpler one.');
	}
}

export class Patterns {
	#worker: Worker | null = null;
	#next = 1;
	#waiting = new Map<number, { done: (a: Answer) => void; fail: (e: Error) => void }>();

	constructor(readonly patience = PATIENCE) {}

	ask(job: Omit<Job, 'id'>): Promise<Answer> {
		const id = this.#next++;
		// Only tests outside a browser have no workers.
		if (typeof Worker === 'undefined') return Promise.resolve(run({ ...job, id }));
		this.#worker ??= this.#start();
		const worker = this.#worker;
		return new Promise<Answer>((done, fail) => {
			const timer = setTimeout(() => {
				this.#waiting.delete(id);
				this.#stop(new TooSlow());
				fail(new TooSlow());
			}, this.patience);
			this.#waiting.set(id, {
				done: (a) => (clearTimeout(timer), done(a)),
				fail: (e) => (clearTimeout(timer), fail(e))
			});
			worker.postMessage({ ...job, id });
		});
	}

	#start(): Worker {
		const w = new Worker(new URL('./search.worker.ts', import.meta.url), { type: 'module' });
		w.onmessage = (e: MessageEvent<Answer>) => {
			const asked = this.#waiting.get(e.data.id);
			this.#waiting.delete(e.data.id);
			asked?.done(e.data);
		};
		w.onerror = () => this.#stop(new Error("The search couldn't run."));
		return w;
	}

	/** Ends the worker: whatever else it was asked waits for nothing. */
	#stop(why: Error) {
		this.#worker?.terminate();
		this.#worker = null;
		const all = [...this.#waiting.values()];
		this.#waiting.clear();
		for (const w of all) w.fail(why);
	}

	close() {
		this.#stop(new Error('Closed.'));
	}
}
