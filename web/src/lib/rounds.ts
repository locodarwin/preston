// Does one thing at a time. Asked for while it is under way, it is done once more after,
// however often it was asked: what came meanwhile is in the next round.

type At = 'idle' | 'running' | 'running, then again';

export class Rounds {
	#at: At = 'idle';
	/** Settles when the rounds under way are over. */
	done: Promise<void> = Promise.resolve();

	/** Another round follows the one under way. Nothing comes of it when there is none. */
	again() {
		if (this.#at !== 'idle') this.#at = 'running, then again';
	}

	/**
	 * Starts a round, or has another follow the one under way. The rounds after the first
	 * do `next`. One that resolves to false is the last, whatever was asked.
	 */
	run(first: () => Promise<boolean | void>, next = first): Promise<void> {
		if (this.#at !== 'idle') this.again();
		else this.done = this.#go(first, next);
		return this.done;
	}

	async #go(first: () => Promise<boolean | void>, next: () => Promise<boolean | void>) {
		this.#at = 'running';
		try {
			let goesOn = await first();
			while (this.#isAsked() && goesOn !== false) {
				this.#at = 'running';
				goesOn = await next();
			}
		} finally {
			this.#at = 'idle';
		}
	}

	#isAsked = () => this.#at === 'running, then again';
}
