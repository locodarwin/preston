// Whose copy of the notebooks this device holds: the person the app last
// started for (claimDevice in signout.ts), and whether that copy outlived
// its session (forgetEnded there). Small, for the sign-in pages.
export const OWNER_KEY = 'preston.owner';

export function deviceOwner(): string | null {
	try {
		return localStorage.getItem(OWNER_KEY);
	} catch {
		return null;
	}
}

/**
 * Whether the browser is someone else's by now than whom this tab runs for, which has yet
 * to hear of it: the copy is theirs, and nothing more that this person may see goes in it.
 */
export const isAnothers = (user: string | null) => !!user && (deviceOwner() ?? user) !== user;

// When this browser last asked for a sign-in link: one it asked for signs
// in as it opens; any other asks first (the link page).
const ASKED_KEY = 'preston.asked';
const ASKED_FOR = 15 * 60 * 1000;

export function askedForLink() {
	try {
		localStorage.setItem(ASKED_KEY, String(Date.now()));
	} catch {
		// Then the link asks before it signs in.
	}
}

/** Whether this browser asked for a link lately, forgetting that it did. */
export function tookAskedLink(): boolean {
	try {
		const at = Number(localStorage.getItem(ASKED_KEY));
		localStorage.removeItem(ASKED_KEY);
		return Date.now() - at < ASKED_FOR;
	} catch {
		return false;
	}
}

/**
 * Whether an answer to GET /auth/state is the server's own word that this
 * browser holds no session. Only that may end the copy here: a proxy's
 * error page or a captive portal's sign-in has not the answer's shape, and
 * offline there is no answer at all.
 */
export function saysNobody(state: unknown): boolean {
	if (typeof state !== 'object' || state === null) return false;
	const { setupRequired, passkeys, user } = state as Record<string, unknown>;
	return typeof setupRequired === 'boolean' && typeof passkeys === 'boolean' && user == null;
}

/**
 * What an answer to GET /auth/state says of the session the browser holds
 * now: someone's (whoever's), nobody's, which only the server's own word
 * (`saysNobody`) can say, or nothing to go by: a proxy's refusal or error
 * page, or no answer at all, for which the copy here stays.
 */
export function sessionSays(ok: boolean, state: unknown): 'someone' | 'nobody' | 'unknown' {
	if (!ok) return 'unknown';
	if (saysNobody(state)) return 'nobody';
	const { setupRequired, user } = (state ?? {}) as Record<string, unknown>;
	return typeof setupRequired === 'boolean' && typeof user === 'object' && user !== null
		? 'someone'
		: 'unknown';
}

/**
 * Whether the copy here outlived its session: someone's copy is on this
 * device, and the server said nobody is signed in (`saysNobody`). Where
 * nobody signed in yet, or the copy went already, there is nothing to end.
 */
export function outlived(noSession: boolean, owner = deviceOwner()): boolean {
	return noSession && owner !== null;
}

/** When the server was restored: an epoch is a UUID of the kind that starts with the time. */
export const epochTime = (epoch: string) =>
	parseInt(epoch.replaceAll('-', '').slice(0, 12), 16) || 0;

/**
 * Holds what is still to be said of a restore of the server: a page can close
 * between putting words in Recovered text and saying so (recovered/restored.ts).
 */
export const RESTORED_KEY = 'preston.restored';

export function setOwner(user: string | null) {
	try {
		if (user) localStorage.setItem(OWNER_KEY, user);
		else localStorage.removeItem(OWNER_KEY);
	} catch {
		// Without storage nothing is kept to mix up.
	}
}
