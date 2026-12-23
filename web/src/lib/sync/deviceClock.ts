// The clock of this browser's edits, which all its windows share, set by the server's.
//
// Each window sees that what it writes comes after what the others wrote, and names
// itself in it, so no two edits have the same clock, even of two windows that write at
// the same moment.
//
// The device's own clock may be wrong. Every answer of the server says what time it is
// there (learn), and edits are dated by that from then on. What was written before that
// was known is set right as it is sent (asSent): moved by as much as the clock turned out
// to be wrong. That keeps the order it was written in.
import { uuid } from '../uuid';
import { Clock, HLC_PATTERN } from './hlc';
import type { Op } from './replica.svelte';

const DEVICE_KEY = 'preston.device';
const CLOCK_KEY = 'preston.clock';

/** How wrong the clock may be without being set right, in milliseconds. */
const SLACK = 2000;
/** An answer that took longer than this says too little of what time it is. */
const SLOW = 10_000;
/** How far ahead an edit may be as it is sent. The server takes a minute. */
const AHEAD = 30_000;
/** How far ahead of now a clock seen from elsewhere can be, on a device that is right. */
const SEEN_AHEAD = 70_000;

const random = (length: number) => uuid().replaceAll('-', '').slice(0, length);
const timeOf = (hlc: string) => Number(hlc.slice(0, 13));
const dated = (ms: number, rest: string) => `${String(ms).padStart(13, '0')}-${rest}`;

function deviceId(): string {
	try {
		let id = localStorage.getItem(DEVICE_KEY);
		if (!id) {
			id = random(12);
			localStorage.setItem(DEVICE_KEY, id);
		}
		return id;
	} catch {
		return random(12);
	}
}

/** What the windows share. */
interface Shared {
	/** The last edit's clock. */
	last: string;
	/** What the device's clock said when it was last looked at. */
	at: number;
	/** What to add to it. */
	offset: number;
	/** All that the server's time has changed `offset` by so far. */
	corrected: number;
}

export class DeviceClock extends Clock {
	/** Whether the server has said what time it is since the page opened. */
	isSet = false;
	#shared: Shared = { last: '', at: 0, offset: 0, corrected: 0 };
	#sent = new Map<string, { corrected: number; hlc: string }>();
	#lastCut = 0;

	constructor(readonly device = deviceId()) {
		super(`${device}_${random(6)}`);
	}

	#read() {
		try {
			const v = JSON.parse(localStorage.getItem(CLOCK_KEY) ?? 'null') as Partial<Shared> | null;
			const { last, at, offset, corrected } = v ?? {};
			if (typeof last === 'string' && [at, offset, corrected].every(Number.isFinite))
				this.#shared = v as Shared;
		} catch {
			// Storage blocked: the windows know nothing of each other's edits.
		}
	}
	#write() {
		try {
			localStorage.setItem(CLOCK_KEY, JSON.stringify(this.#shared));
		} catch {
			// As above, or no room.
		}
	}

	/** What time it is by the server, as far as is known. */
	now(): number {
		this.#read();
		const s = this.#shared;
		const at = Date.now();
		// Someone set the clock back. Time goes on from where it was until the server says
		// better: what is written next comes after what was written before. A clock that has
		// gone forward can't be told from a device that was asleep, and is believed.
		if (at < s.at - SLACK) s.offset += s.at - at;
		s.at = at;
		return at + s.offset;
	}

	/** Takes in the server's time, from an answer to what was asked at `began`. */
	learn(server: number, began: number, ended = Date.now()) {
		const took = ended - began;
		if (!Number.isFinite(server) || took < 0 || took > SLOW) return;
		this.isSet = true;
		// Whole milliseconds: the server takes no other clocks.
		const wrong = Math.round(server - (this.now() - took / 2));
		if (Math.abs(wrong) <= Math.max(SLACK, took)) return;
		this.#shared.offset += wrong;
		this.#shared.corrected += wrong;
		this.#write();
	}

	override tick(now = this.now(), after = ''): string {
		this.observe(this.#shared.last);
		if (this.ms > now + SEEN_AHEAD) {
			// It was wrong when it said that. Times it has given already may come again now, so
			// it gives them another name.
			this.ms = this.counter = 0;
			this.node = `${this.device}_${random(6)}`;
		}
		const hlc = super.tick(now, after);
		this.#shared.last = hlc;
		this.#write();
		return hlc;
	}

	override mark(after: string) {
		return { corrected: this.#shared.corrected, ...(after ? { after } : {}) };
	}

	/**
	 * An edit as the server gets it: with its clock set right, if the device's turned out
	 * to be wrong since, and never from the future. It still comes after what it replaced.
	 */
	asSent({ made, ...op }: Op): Op {
		const now = this.now();
		const { corrected } = this.#shared;
		const wrong = corrected - (made?.corrected ?? corrected);
		const was = timeOf(op.hlc);
		if (!wrong && was <= now + AHEAD) return op;
		const before = this.#sent.get(op.opId);
		if (before?.corrected === corrected) return redated(op, before.hlc);
		let ms = was + wrong;
		if (ms > now + AHEAD) ms = this.#lastCut = Math.max(now, this.#lastCut + 1);
		let hlc = dated(ms, op.hlc.slice(14));
		const after = (made?.after && this.#sentAs.get(made.after)) || made?.after || '';
		if (HLC_PATTERN.test(after) && hlc <= after && timeOf(after) <= now + SEEN_AHEAD)
			hlc = dated(timeOf(after) + 1, op.hlc.slice(14));
		this.#sent.set(op.opId, { corrected, hlc });
		this.#sentAs.set(op.hlc, hlc);
		return redated(op, hlc);
	}
	/** What the clocks of edits were sent as. */
	#sentAs = new Map<string, string>();
}

/** An edit with another clock, and with the times in it that were taken as it was made. */
function redated(op: Op, hlc: string): Op {
	if (hlc === op.hlc) return op;
	const fields = { ...op.fields };
	for (const [name, value] of Object.entries(fields)) {
		const at = name.endsWith('_at') && typeof value === 'string' ? Date.parse(value) : NaN;
		if (Math.abs(at - timeOf(op.hlc)) < SLACK * 5)
			fields[name] = new Date(at + timeOf(hlc) - timeOf(op.hlc)).toISOString();
	}
	return { ...op, hlc, fields };
}

/** Whether an edit was made on a device, in any of its windows. */
export function isFrom(hlc: string | undefined, device: string): boolean {
	const node = hlc?.slice(19) ?? '';
	return node === device || node.startsWith(`${device}_`);
}

export const deviceClock = new DeviceClock();

/** The time for what is written now, as rows have it. */
export const rightNow = () => new Date(deviceClock.now()).toISOString();
