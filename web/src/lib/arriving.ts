// What the app needs of signing out as it starts. All the rest is in signout.ts, which loads
// once the page has settled, or as soon as it is needed.
import { draftsOfOthers } from './sync/commentDrafts';
import { hasRows, leftUnsent, picturesHere } from './sync/db';
import { held, release } from './sync/held';
import { answerOthers } from './otherWindows';
import { deviceOwner, RESTORED_KEY, setOwner } from './owner';
import { insist } from './part';
import { session } from './session.svelte';
import { engine } from './sync/engine.svelte';
import { toasts } from './toasts.svelte';

export { OWNER_KEY } from './owner';

/** Tried until it is there: what was written waits here for it. */
export const loadSignout = () => insist(() => import('./signout'));

/** This tab is ending the session itself, and what was said of a session that ended. */
export const ending: { going: boolean; notice?: number } = { going: false };
/** Whether this tab is ending the session itself: a refusal it meets meanwhile says nothing new. */
export const signingOut = () => ending.going;

export const changes = (n: number) => (n === 1 ? '1 change' : `${n} changes`);

/**
 * One tab at a time forgets a copy or takes the device: one that went second
 * would otherwise drop what the first held.
 */
export function oneTab(run: () => Promise<void>): Promise<void> {
	return navigator.locks ? navigator.locks.request('preston-ended', run) : run();
}

/** Whether anyone but this person wrote something here that was never sent. */
export async function othersWrote(user: string): Promise<boolean> {
	const owner = deviceOwner();
	const waits = held();
	return (
		(waits !== null && waits.user !== user) ||
		draftsOfOthers(user).length > 0 ||
		(await picturesHere().catch(() => [])).some((p) => p.user && p.user !== user) ||
		(await leftUnsent()).some((p) => (p.user ?? owner ?? user) !== user)
	);
}

/** Since when a copy waits for its person after the server was restored (signout.ts). */
export const WAITS_KEY = 'preston.waits';
/** The device is this person's, who is back if it waited for them. */
export function takeDevice(user: string) {
	setOwner(user);
	try {
		localStorage.removeItem(WAITS_KEY);
	} catch {
		// Nothing was noted.
	}
}

/**
 * Before the app starts for this person: a copy someone else left here, or nobody's, goes first
 * (claimDevice in signout.ts), and what they wrote is kept for them. True if a copy went:
 * the page loads again, from nothing.
 */
export async function claimDevice(user: string): Promise<boolean> {
	let isTheirs = false;
	await oneTab(async () => {
		const owner = deviceOwner();
		isTheirs = [null, user].includes(owner) && !(await othersWrote(user));
		// The owner is forgotten before the copy goes, and the page may have closed in between:
		// a copy that is nobody's is not the next person's.
		if (isTheirs && !owner) isTheirs = !(await hasRows());
		if (isTheirs) takeDevice(user);
	});
	return isTheirs ? false : (await loadSignout()).claimDevice(user);
}

/**
 * The app, or the sign-in page, opened to find the session over, on the server's own word:
 * the copy here goes (forgetEnded in signout.ts). True if there was one to forget.
 */
export async function forgetEnded(): Promise<boolean> {
	const user = deviceOwner();
	if (!session.noSession || (!user && !(await hasRows()))) return false;
	return (await loadSignout()).forgetEnded();
}

export const NEXT_KEY = 'preston.tosay';
/** Says what the page before this one left to say, or closed before it could. */
export function sayLeft(user: string) {
	try {
		if (localStorage.getItem(RESTORED_KEY))
			import('./recovered/restored')
				.then((m) => m.sayAgain(user))
				.catch((err) => console.warn('Preston: not said yet:', err));
		const message = localStorage.getItem(NEXT_KEY);
		if (!message) return;
		localStorage.removeItem(NEXT_KEY);
		toasts.show(message, { sticky: true, closable: true });
	} catch {
		// Storage blocked: nothing was left.
	}
}

/** Back in: what waited for this person goes with the engine's start. */
export async function releaseHeld(user: string, notebooks: string[]) {
	const n = await release(user, notebooks);
	if (ending.notice !== undefined) toasts.dismiss(ending.notice);
	ending.notice = undefined;
	if (n) toasts.show(`Sending ${changes(n)} from before you were signed out.`);
}

/** Has this window tell another that signs out what only it has. */
export const tellWhatWaits = () =>
	answerOthers(
		() => (engine.running ? (engine.user ?? null) : null),
		async () => (await loadSignout()).onlyHere()
	);
