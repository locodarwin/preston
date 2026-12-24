// The lock on this device: a PIN covers Preston after some minutes without use, or when
// asked. All windows here share it. Signing out takes it away with all else kept for the
// person (signout.ts), which is also the way past a forgotten PIN.
import { hashOf, isShut, keptOf, waitFor, type Kept } from './lock';
import { uuid } from './uuid';

const KEY = 'preston.lock';
const USED = 'preston.lock.used';
const TRIES = 'preston.lock.tries';
/** How often use is noted, and looked at. */
const EVERY = 5000;

const read = (key: string) => {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
};
/** False when this browser keeps nothing. */
const write = (key: string, value: string) => {
	try {
		localStorage.setItem(key, value);
		return true;
	} catch {
		return false;
	}
};

class Lock {
	/** How it is set, or null for no lock. */
	kept = $state.raw<Kept | null>(null);
	/** Whether it covers Preston now. */
	on = $state(false);
	#noted = 0;

	look = () => {
		const raw = read(KEY);
		if (JSON.stringify(this.kept) !== raw) this.kept = keptOf(raw);
		this.on = isShut(this.kept, Number(read(USED)), Date.now());
	};

	/** Somebody uses Preston. Once it is time to lock, that alone doesn't open it. */
	#use = () => {
		if (!this.kept || Date.now() - this.#noted < EVERY) return;
		this.look();
		if (this.on) return;
		this.#noted = Date.now();
		write(USED, String(this.#noted));
	};

	/** Watches how Preston is used, until the function it returns is called. */
	follow = (): (() => void) => {
		this.look();
		const uses = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'];
		for (const u of uses) addEventListener(u, this.#use, { capture: true, passive: true });
		// Shown again, or changed in another window.
		const looks = ['visibilitychange', 'focus', 'storage', 'pageshow'];
		for (const l of looks) addEventListener(l, this.look, true);
		const timer = setInterval(this.look, EVERY);
		return () => {
			for (const u of uses) removeEventListener(u, this.#use, true);
			for (const l of looks) removeEventListener(l, this.look, true);
			clearInterval(timer);
		};
	};

	#open() {
		write(TRIES, '');
		this.#noted = Date.now();
		write(USED, String(this.#noted));
		this.look();
	}

	#save(kept: Kept): boolean {
		const done = write(KEY, JSON.stringify(kept));
		this.#open();
		return done;
	}

	/** Sets the PIN, or another one. False when this browser keeps nothing. */
	setPin(pin: string, minutes: number | null): boolean {
		const salt = uuid();
		return this.#save({ salt, hash: hashOf(pin, salt), minutes });
	}

	/** Changes something else about it. */
	change(to: Partial<Pick<Kept, 'minutes' | 'key'>>) {
		if (this.kept) this.#save({ ...this.kept, ...to });
	}

	remove() {
		for (const key of [KEY, USED, TRIES])
			try {
				localStorage.removeItem(key);
			} catch {
				// Nothing was kept.
			}
		this.look();
	}

	/** Locks now. False when there is no PIN to open it again. */
	now(): boolean {
		if (!this.kept) return false;
		write(USED, '0');
		this.look();
		return true;
	}

	#tries() {
		const [n, at] = (read(TRIES) ?? '').split(' ').map(Number);
		return { n: n || 0, at: at || 0 };
	}

	/** How long until another PIN may be tried, in milliseconds. */
	wait = () => waitFor(this.#tries(), Date.now());

	/** Opens it with the PIN. */
	open(pin: string): boolean {
		if (!this.kept || this.wait()) return false;
		if (hashOf(pin, this.kept.salt) !== this.kept.hash) {
			write(TRIES, `${this.#tries().n + 1} ${Date.now()}`);
			return false;
		}
		this.#open();
		return true;
	}

	/** Opens it once this device has said that it is its owner (lockCheck.ts). */
	async openChecked(): Promise<boolean> {
		const key = this.kept?.key;
		if (!key || !(await (await import('./lockCheck')).check(key))) return false;
		this.#open();
		return true;
	}
}

export const lock = new Lock();
