// The lock's rules, apart from the page: what is kept of it on this device, when it closes,
// and whether a PIN is the one. It hides Preston from whoever picks the device up. It
// encrypts nothing, and what is kept here could be taken away by whoever knows how.
import { sha256 } from './hashid';

export interface Kept {
	salt: string;
	hash: string;
	/** After how many minutes without use it locks by itself, or null for never. */
	minutes: number | null;
	/** What this device's own fingerprint or face check is known by, if it may open it. */
	key?: string;
}

/** A PIN is digits, so that a phone shows its number keys. */
export const isPin = (pin: string) => /^\d{4,12}$/.test(pin);

/** A number of minutes as typed, or null when it is none. */
export function minutesOf(typed: string): number | null {
	const n = Number(typed);
	return Number.isInteger(n) && n >= 1 && n <= 999_999 ? n : null;
}

const ROUNDS = 2000;
export function hashOf(pin: string, salt: string): string {
	let at = new TextEncoder().encode(`${salt} ${pin}`);
	for (let i = 0; i < ROUNDS; i++) at = new Uint8Array(sha256(at));
	return Array.from(at, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** What was read from the device, if it is a lock. */
export function keptOf(raw: string | null): Kept | null {
	try {
		const k = JSON.parse(raw ?? 'null') as Kept | null;
		if (typeof k?.salt !== 'string' || typeof k.hash !== 'string') return null;
		const minutes = k.minutes === null ? null : minutesOf(String(k.minutes));
		return { ...k, minutes, key: typeof k.key === 'string' ? k.key : undefined };
	} catch {
		return null;
	}
}

/**
 * Whether it is locked: `used` is when Preston was last used here, and 0 once it was locked.
 * A clock that was set back doesn't keep it open.
 */
export function isShut(kept: Kept | null, used: number, now: number): boolean {
	if (!kept) return false;
	if (!used) return true;
	return kept.minutes !== null && Math.abs(now - used) >= kept.minutes * 60_000;
}

/** After five wrong PINs in a row, each has to wait half a minute after the one before. */
export const FREE_TRIES = 5;
const WAIT = 30_000;
export const waitFor = (tries: { n: number; at: number }, now: number): number =>
	tries.n < FREE_TRIES ? 0 : Math.min(WAIT, Math.max(0, tries.at + WAIT - now));
