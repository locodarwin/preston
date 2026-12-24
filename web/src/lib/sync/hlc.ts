// Hybrid logical clocks: "<13-digit ms>-<4 hex counter>-<device>". They
// sort as strings in the order events happened, as far as any device can
// tell, and every device's are distinct (deviceClock.ts). A device moves its clock past
// every HLC it sees, so its next edit always outranks what it has seen.
// The server's checks are in server/internal/syncer/hlc.go.

export const HLC_PATTERN = /^(\d{13})-([0-9a-f]{4})-([A-Za-z0-9_-]{1,32})$/;

/**
 * The clock of how a row starts that two devices may both make: older than any edit's, so
 * that what anyone wrote in it stands, whichever of them made it last and whichever is
 * heard of first. The server has the same (hlc.go).
 */
export const startOf = (hlc: string) => `0000000000000-0000${hlc.slice(18)}`;

/** What is kept with an edit until it is sent, to set its clock right if the device's was wrong. */
export interface Made {
	/** The name of the time in which the clock was not sure, if it was not. */
	unsure?: string;
	/** The clock of what it replaced. */
	after?: string;
	/** When it was made, where its clock is further ahead than that, to be after what it replaced. */
	at?: number;
	/** The same of the edit that this one is sent in place of, if that was not sent. */
	instead?: Made;
}

export class Clock {
	ms = 0;
	counter = 0;

	constructor(public node: string) {}

	/** The HLC for a new local event, later than that of what it replaces. */
	tick(now = Date.now(), after = ''): string {
		this.observe(after);
		if (now > this.ms) {
			this.ms = now;
			this.counter = 0;
		} else {
			this.counter++;
			if (this.counter > 0xffff) {
				// 65,536 edits in one millisecond: borrow the next one.
				this.ms++;
				this.counter = 0;
			}
		}
		return this.toString();
	}

	/** What an edit says of when it was made, besides its clock (deviceClock.ts). */
	mark(after: string): Made | undefined {
		void after;
		return undefined;
	}

	/** Moves the clock past an HLC seen from elsewhere. */
	observe(hlc: string) {
		const m = HLC_PATTERN.exec(hlc);
		if (!m) return;
		const ms = Number(m[1]);
		const counter = parseInt(m[2], 16);
		if (ms > this.ms || (ms === this.ms && counter > this.counter)) {
			this.ms = ms;
			this.counter = counter;
		}
	}

	toString(): string {
		return `${String(this.ms).padStart(13, '0')}-${this.counter.toString(16).padStart(4, '0')}-${this.node}`;
	}
}
