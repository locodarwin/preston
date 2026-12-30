// One thing a form or a page does at a time: idle, at work, or failed and why. The next try
// clears what went wrong with the last, and there is no other while one is at work.
import { messageOf } from './api/client';

type At = { is: 'idle' } | { is: 'at work'; on: string } | { is: 'failed'; cause: unknown };

export class Doing {
	#at = $state.raw<At>({ is: 'idle' });

	get busy(): boolean {
		return this.#at.is === 'at work';
	}
	/** What it is at work on, where that was said. */
	get on(): string {
		return this.#at.is === 'at work' ? this.#at.on : '';
	}
	/** What it failed with. */
	get cause(): unknown {
		return this.#at.is === 'failed' ? this.#at.cause : undefined;
	}
	/** The same in words for people, or '' when it did not fail. */
	get error(): string {
		const { cause } = this;
		return typeof cause === 'string' ? cause : cause === undefined ? '' : messageOf(cause);
	}

	/** Failed, with an error or in words. */
	fail(cause: unknown) {
		this.#at = { is: 'failed', cause };
	}
	clear() {
		this.#at = { is: 'idle' };
	}

	/** Does it, unless something is being done. Work may also say itself that it failed. */
	async run(work: () => Promise<unknown>, on = ''): Promise<void> {
		if (this.busy) return;
		this.#at = { is: 'at work', on };
		try {
			await work();
			if (this.busy) this.clear();
		} catch (err) {
			this.fail(err);
		}
	}
}
