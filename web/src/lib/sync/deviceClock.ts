// The clock of this browser's edits, which all its windows share, set by the server's.
//
// Each window sees that what it writes comes after what the others wrote, and names
// itself in it, so no two edits have the same clock, even of two windows that write at
// the same moment.
//
// The device's own clock may be wrong. Every answer of the server says what time it is
// there (learn), and edits are dated by that from then on. An answer also makes the clock
// sure, until the page is opened again or the clock jumps. What is written while it is not
// says so, and is set right as it is sent (asSent): moved by as much as the clock turned
// out to be wrong. That keeps the order it was written in. What was written while it was
// sure is not moved. When the clock turns out to have been ahead, the clocks it gave then
// are forgotten: what is written next is dated now, and not after them.
import { uuid } from '../uuid';
import { Clock, HLC_PATTERN, type Made } from './hlc';
import type { Op } from './replica.svelte';

const DEVICE_KEY = 'preston.device';
const CLOCK_KEY = 'preston.clock';

/** How wrong the clock may be without being set right, in milliseconds. */
const SLACK = 2000;
/** An answer that took longer than this says too little of what time it is. */
const SLOW = 10_000;
/**
 * How far ahead an edit may be as it is sent. The server takes a minute, and one that
 * replaces something further ahead than 45 seconds it dates itself (hlc.go).
 */
const AHEAD = 55_000;
/** How far ahead of now a clock seen from elsewhere can be, on a device that is right. */
const SEEN_AHEAD = 70_000;
/** How soon before or after an edit's clock a time in it was taken as it was made. */
const AS_MADE = 10_000;
/** The same for when things were deleted, one time for all that went together. */
const DELETED = 600_000;
/** How many corrections are known, for edits that wait: it takes a wrong clock to make one. */
const KNOWN = 50;
/** The last time a clock has room for. */
const LATEST = 9_999_999_999_999;

const random = (length: number) => uuid().replaceAll('-', '').slice(0, length);
const timeOf = (hlc: string) => Number(hlc.slice(0, 13));
const dated = (ms: number, rest: string) => `${String(Math.max(1, ms)).padStart(13, '0')}-${rest}`;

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
	/** The name of the time since the clock was last sure, or empty while it is. */
	unsure: string;
	/** How wrong it turned out to have been in each such time, for those it was wrong in. */
	wrong: [unsure: string, by: number][];
	/** Another name each time it was set back: no window goes on from the clocks it gave before. */
	back?: string;
}

/** What is kept with an edit that is sent in place of the one before it. */
export function instead(made: Made | undefined, of: Made | undefined): Made | undefined {
	return of ? { ...made, instead: of.instead ?? of } : made;
}

export class DeviceClock extends Clock {
	/** Whether the server has said what time it is since the page opened. */
	#isSet = false;
	#shared: Shared = { last: '', at: 0, offset: 0, unsure: '', wrong: [] };
	/** Whether the other windows could be told of it. */
	#isTold = true;
	/** What edits were sent as, by ID, so that one sent again is the same. */
	#sent = new Map<string, { wrong: number; hlc: string }>();
	/** And by the clock they were made with. */
	#sentAs = new Map<string, string>();
	#lastCut = 0;
	/** The last time it was set back that this window knows of. */
	#back = '';
	/** When the last edit was made, if its clock is further ahead. */
	#madeAt: number | undefined;
	/** The device's time, less how long this page has been open by a clock nobody can set. */
	#opened = NaN;

	constructor(readonly device = deviceId()) {
		super(`${device}_${random(6)}`);
	}

	#read() {
		try {
			const v = JSON.parse(localStorage.getItem(CLOCK_KEY) ?? 'null') as Partial<Shared> | null;
			const { last, at, offset, unsure, wrong } = v ?? {};
			if (typeof last !== 'string' || ![at, offset].every(Number.isFinite)) return;
			if (typeof unsure !== 'string' || !Array.isArray(wrong)) return;
			// With no room to write in, what is there is older than what this window knows.
			if (this.#isTold) this.#shared = v as Shared;
			else if (last > this.#shared.last) this.#shared.last = last;
		} catch {
			// Storage blocked: the windows know nothing of each other's edits.
		}
	}
	#write() {
		try {
			localStorage.setItem(CLOCK_KEY, JSON.stringify(this.#shared));
			this.#isTold = true;
		} catch {
			this.#isTold = false;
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
		const isBack = at < s.at - SLACK;
		if (isBack) s.offset += s.at - at;
		s.at = at;
		// After any jump it is not sure, nor is it when the page has just been opened.
		const opened = at - performance.now();
		const isSteady = Math.abs(opened - this.#opened) <= SLACK;
		this.#opened = opened;
		const isNews = !isSteady && !s.unsure;
		if (isNews) s.unsure = random(6);
		if (isBack || isNews) this.#write();
		return Math.max(1, at + s.offset);
	}

	/** The name of the time since the clock was last sure, or empty while it is. */
	get unsure(): string {
		this.now();
		return this.#shared.unsure || (this.#isSet ? '' : 'new');
	}

	/** Takes in the server's time, from an answer to what was asked at `began`. */
	learn(server: number, began: number, ended = Date.now()) {
		const took = ended - began;
		if (!(server > 0 && server < LATEST) || !(took >= 0 && took <= SLOW)) return;
		// Whole milliseconds: the server takes no other clocks.
		const wrong = Math.round(server - (this.now() - took / 2));
		this.#isSet = true;
		const s = this.#shared;
		const isWrong = Math.abs(wrong) > Math.max(SLACK, took);
		if (!isWrong && !s.unsure) return;
		if (isWrong) s.offset += wrong;
		// What is written next comes after all that was written before, in the same moment too.
		if (isWrong && wrong < 0)
			[s.last, s.back] = [dated(s.at + s.offset + 1, `0000-${this.device}`), random(6)];
		if (isWrong && s.unsure)
			s.wrong = [...s.wrong, [s.unsure, wrong] as [string, number]].slice(-KNOWN);
		s.unsure = '';
		this.#write();
	}
	/** How wrong the clock was when something was made here, as far as is known by now. */
	#wrongIn(made: Made | undefined): number {
		return this.#shared.wrong.find(([unsure]) => unsure === made?.unsure)?.[1] ?? 0;
	}

	/** Moves the clock past one from elsewhere. Its own are in what the windows share. */
	override observe(hlc: string) {
		if (!isFrom(hlc, this.device)) super.observe(hlc);
	}

	override tick(now = this.now(), after = ''): string {
		const { last, back = '' } = this.#shared;
		super.observe(last);
		if (this.ms > now + SEEN_AHEAD || back !== this.#back) {
			this.#back = back;
			// It was wrong when it said that. Times it has given already may come again now, so
			// it gives them another name.
			this.ms = this.counter = 0;
			this.node = `${this.device}_${random(6)}`;
			if (timeOf(last) <= now + SEEN_AHEAD) super.observe(last);
		}
		// What it replaces was dated by a clock that was ahead: only this comes after that.
		if (timeOf(after) > Math.max(now, this.ms) + SLACK) return this.#lifted(now, after);
		super.observe(after);
		const hlc = super.tick(now);
		this.#madeAt = this.ms > now + SLACK ? now : undefined;
		this.#shared.last = hlc;
		this.#write();
		return hlc;
	}

	#last = '';
	#lifted(now: number, after: string): string {
		const { ms, counter } = this;
		super.observe(after > this.#last ? after : this.#last);
		this.#last = super.tick(now);
		this.#madeAt = now;
		[this.ms, this.counter] = [ms, counter];
		return this.#last;
	}

	override mark(after = ''): Made {
		const { unsure } = this.#shared;
		const at = this.#madeAt;
		return {
			...(unsure ? { unsure } : {}),
			...(after ? { after } : {}),
			...(at === undefined ? {} : { at })
		};
	}

	/** The clock an edit would have had if the device's had been right. */
	meant(hlc: string, made: Made | undefined): string {
		const wrong = this.#wrongIn(made);
		if (!wrong && made?.at === undefined) return hlc;
		return dated((made?.at ?? timeOf(hlc)) + wrong, hlc.slice(14));
	}

	/** Another window sent an edit with another clock than the one it was made with. */
	wasSent(hlc: string, as: string) {
		this.#sentAs.set(hlc, as);
	}

	/**
	 * What an edit has to come after on the server, if that is known to be another clock than
	 * the one it was made after. An edit of its field may have gone with its clock set right,
	 * or never have gone, as this one takes its place: then what that one came after counts.
	 */
	#sentAfter(made: Made | undefined): string | undefined {
		const as = made?.after && this.#sentAs.get(made.after);
		if (as) return as;
		const of = made?.instead;
		if (!of || !this.#wrongIn(of)) return undefined;
		return (of.after && this.#sentAs.get(of.after)) || of.after || '';
	}

	/**
	 * An edit as the server gets it: with its clock set right, if the device's turned out
	 * to be wrong since, and never from the future. It still comes after what it replaced.
	 */
	asSent({ made, ...op }: Op): Op {
		const now = this.now();
		const wrong = this.#wrongIn(made);
		const known = this.#sentAfter(made);
		// Its clock is ahead only to be after one that has been set right since.
		const isLifted = made?.at !== undefined && known !== undefined;
		const was = isLifted ? made.at! : timeOf(op.hlc);
		if (!wrong && !isLifted && was <= now + AHEAD) return op;
		const before = this.#sent.get(op.opId);
		if (before?.wrong === wrong) return redated(op, before.hlc, wrong);
		let ms = was + wrong;
		if (ms > now + AHEAD) ms = this.#lastCut = Math.max(now, this.#lastCut + 1);
		let hlc = dated(ms, op.hlc.slice(14));
		const after = known ?? made?.after ?? '';
		// What is further ahead than that was written while the server's clock was wrong. The
		// server knows, and puts this after it.
		if (HLC_PATTERN.test(after) && hlc <= after && timeOf(after) < now + AHEAD)
			hlc = dated(timeOf(after) + 1, op.hlc.slice(14));
		this.#sent.set(op.opId, { wrong, hlc });
		this.#sentAs.set(op.hlc, hlc);
		return redated(op, hlc, wrong);
	}
}

/**
 * An edit with another clock, and with the times in it that were taken as it was made.
 * What was deleted together has the very same time and comes back together, so that moves
 * by as much for all of it.
 */
function redated(op: Op, hlc: string, wrong: number): Op {
	if (hlc === op.hlc) return op;
	const fields = { ...op.fields };
	for (const [name, value] of Object.entries(fields)) {
		const at = name.endsWith('_at') && typeof value === 'string' ? Date.parse(value) : NaN;
		const off = Math.abs(at - timeOf(op.hlc));
		if (name === 'deleted_at' ? off < DELETED : off < AS_MADE) {
			const by = name === 'deleted_at' ? wrong : timeOf(hlc) - timeOf(op.hlc);
			fields[name] = new Date(at + by).toISOString();
		}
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
