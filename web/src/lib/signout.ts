// Leaving a device: end the session, stop syncing, delete this device's
// copy of every notebook and what Cache Storage holds besides the app.
// Nothing the person wrote and did not agree to lose goes with it. Also run when the server says the session is already
// gone.
import { tick } from 'svelte';
import { APP_CACHE } from './appCache';
import { engine } from './sync/engine.svelte';
import {
	draftId,
	draftsOf,
	draftsOfOthers,
	dropDrafts,
	roomlessDrafts
} from './sync/commentDrafts';
import * as journal from './sync/journal';
import {
	leftUnsent,
	local,
	once,
	picturesHere,
	wipeLocal,
	type Pending,
	type Waits
} from './sync/db';
import { dropHeld, held, heldFor, hold, namesOf, release } from './sync/held';
import { saveTyping } from './sync/openTexts';
import type { Replica } from './sync/replica.svelte';
import { toasts } from './toasts.svelte';
import { notifications } from './notifications.svelte';
import { letGoOfStyles } from './part';
import { session, NOTEBOOK_KEY } from './session.svelte';
import { deviceOwner, outlived, RESTORED_KEY, setOwner } from './owner';
import { forgetRegistered } from './forgetting';
import { leaving } from './leaving.svelte';
import {
	agreedElsewhere,
	answerOthers,
	askOthers,
	tellAgreed,
	type OnlyThere
} from './otherWindows';
import { leftOnPage } from './recovered/leftOnPage.svelte';
import { inWords } from './recovered/unkept';

export { OWNER_KEY } from './owner';

/**
 * What the person was told that signing out deletes, and agreed to, by ID: edits not
 * sent, pictures not uploaded and comments not posted. `all` when the account goes.
 */
export type Agreed = ReadonlySet<string> | 'all';
const NOTHING: Agreed = new Set();
const may = (agreed: Agreed, id: string) =>
	agreed === 'all' || agreed.has(id) || agreedElsewhere(id);

/**
 * Deletes this device's copy, once the session is over. What was written here since
 * the person agreed to lose what had not been sent is kept for them (endCopy).
 */
export async function forgetDevice(agreed: Agreed = NOTHING) {
	const user = session.user?.id ?? deviceOwner();
	await closePage();
	await oneTab(() => endCopy(user, agreed));
}

/**
 * Takes the page from the screen: everything open in it is saved, and nothing more
 * can be written that would go nowhere.
 */
async function closePage() {
	if (!engine.running) return;
	saveTyping(true);
	leaving.on = true;
	await tick();
}

/**
 * The copy goes, and all that is kept with it. What this person wrote and has not
 * agreed to lose waits for them to sign in again, and they are told.
 */
async function endCopy(user: string | null, agreed: Agreed) {
	// What is being put in Recovered text gets there first.
	await engine.kept();
	await engine.lastWords();
	if (user && agreed !== 'all') await othersFirst(user);
	// A picture stays where it is for whoever added it, who alone is shown it or sends it.
	const staying = (p: Waits) => !!p.user && (p.user !== user || !may(agreed, pictureId(p)));
	const pictures = (await picturesOf(user)).filter(staying).length;
	const rows = user && agreed !== 'all' ? await namesOf(await leftUnsent()) : [];
	// What it knows of the notes that anything was written in, to say so if it can't be kept.
	const replicas = new Map(engine.replicas);
	engine.stop();
	// Another tab hears of this, and saves its own last words after this one is done.
	setOwner(null);
	const left = await wipeLocal(staying);
	await clearCaches();
	letGoOfStyles();
	session.forget();
	notifications.forget();
	forgetRegistered();
	if (user) dropDrafts((d) => d.user === user && may(agreed, draftId(d)));
	forgetKept(agreed === 'all' ? [] : WAITING);
	if (agreed === 'all') return;
	// None, unless they could not be put in Recovered text (othersFirst).
	const others = left.filter((p) => p.user && p.user !== user);
	if (others.length) await local.outbox.bulkAdd(others);
	if (!user) return;
	const mine = left.filter((p) => !p.user || p.user === user);
	const edits = once([...heldFor(user), ...mine]).filter((p) => !may(agreed, p.op.opId));
	const kept = !edits.length || hold(user, edits, [...(held()?.rows ?? []), ...rows]);
	if (!edits.length && held()?.user === user) dropHeld();
	const shown = await showUnkept(user, kept ? [] : edits, replicas);
	const comments = draftsOf(user).length - roomlessDrafts(user).length;
	saySignedOut(edits.length, kept, pictures, comments, shown);
}

/** Shows what was written that is in this page only. False when there is nothing to read in it. */
async function showUnkept(user: string, edits: Pending[], replicas: Map<string, Replica>) {
	try {
		const comments = roomlessDrafts(user).filter((d) => !agreedElsewhere(draftId(d)));
		const words = await inWords(user, edits, comments, replicas);
		leftOnPage.show(words);
		return words.length > 0;
	} catch (err) {
		console.warn('Preston: what could not be kept could not be read either:', err);
		return false;
	}
}

/** What waits for whoever wrote it to sign in again (held.ts, commentDrafts.ts). */
const WAITING = ['preston.unsent', 'preston.drafts'];

/**
 * Everything else Preston keeps in this browser for the person: preferences,
 * their themes, the notebook's theme, what is folded and how the notebook is
 * laid out. Signing out takes it too, so the next person to
 * sign in here finds none of it.
 */
function forgetKept(but: string[]) {
	try {
		for (const key of Object.keys(localStorage)) {
			if (key.startsWith('preston.') && !but.includes(key)) localStorage.removeItem(key);
		}
	} catch {
		// Storage blocked: nothing was kept.
	}
}

/**
 * What anyone but this person wrote here and never sent goes to their own Recovered
 * text, before anything here is this person's.
 */
async function othersFirst(user: string) {
	const owner = deviceOwner();
	const waits = held();
	const others =
		(waits !== null && waits.user !== user) ||
		draftsOfOthers(user).length > 0 ||
		(await picturesHere().catch(() => [])).some((p) => p.user && p.user !== user) ||
		(await leftUnsent()).some((p) => (p.user ?? owner ?? user) !== user);
	if (!others) return;
	try {
		await (await import('./recovered/others')).keepOthers(user, owner);
	} catch (err) {
		// Each says whose it is, so it is never sent as this person's.
		console.warn('Preston: what someone else wrote here waits:', err);
	}
}

/**
 * Before the app starts for this person: a copy someone else left here
 * (signed out without this device knowing, or another tab signed in as
 * someone else) goes first, as at a sign-out, so nobody starts on another's
 * notebooks or sends their edits. What had not been sent goes to the Recovered
 * text of whoever wrote it. True if a copy went: the page loads again, from nothing.
 */
export async function claimDevice(user: string): Promise<boolean> {
	let went = false;
	await oneTab(async () => {
		const owner = deviceOwner();
		const waited = !!owner && owner !== user && (await isBehind(session.epoch));
		const message = waited ? await setAside(owner) : '';
		await othersFirst(user);
		if (owner && owner !== user) {
			await endCopy(null, NOTHING);
			if (message) sayNext(message);
			went = true;
		} else {
			setOwner(user);
			forgetWaiting();
		}
	});
	return went;
}

/**
 * Puts what the owner of a copy that waited for them (waitForThem) wrote in Recovered
 * text, where only their own account can open it, and gives the words that say so. It may
 * be all there is of that. Someone whose account was made after the backup and is made
 * again has another one, with the same email address perhaps. An address says who may
 * sign in, and not who wrote what is here, so it opens nothing.
 */
async function setAside(owner: string): Promise<string> {
	try {
		const { keepForLater } = await import('./recovered/restored');
		const { dropEdits } = await import('./recovered/others');
		const unsent = (await leftUnsent()).filter((p) => !p.user || p.user === owner);
		const any = await keepForLater(owner, session.epoch, engine.device, unsent);
		await dropEdits(unsent);
		return any
			? "Another account's writing from before the server was restored is still on this device, in Recovered text. Only that account can open it. A new account with the same email address can't."
			: 'Another account was on this device before the server was restored. Its copy is gone from here. Nothing in it was written on this device.';
	} catch (err) {
		console.warn('Preston: what waited here could not be kept:', err);
		return "Another account's writing from before the server was restored was on this device. It could not be kept, as the device may be out of room.";
	}
}

const NEXT_KEY = 'preston.tosay';

/** Leaves a message for the page that comes after this one. */
function sayNext(message: string) {
	try {
		localStorage.setItem(NEXT_KEY, message);
	} catch {
		// Storage blocked: there was no copy either.
	}
}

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
		// As above.
	}
}

let going = false;
/** Whether this tab is ending the session itself: a refusal it meets meanwhile says nothing new. */
export const signingOut = () => going;

/** Ends the session, with `end` where that is not the plain way, and forgets this device's copy. */
export async function signOutHere(
	agreed: Agreed = NOTHING,
	end: () => Promise<unknown> = () => session.signOut()
) {
	going = true;
	try {
		await end();
		const user = session.user?.id ?? deviceOwner();
		if (user && agreed !== 'all') tellAgreed(user, agreed);
		await forgetDevice(agreed);
	} finally {
		going = false;
	}
}

/** A person's pictures that are not uploaded yet. */
const picturesOf = async (user: string | null): Promise<Waits[]> =>
	(await picturesHere().catch(() => [])).filter((p) => !p.user || p.user === user);
const pictureId = (p: Waits) => `picture ${p.id}`;

let unsentNotice: number | undefined;

/** What waits here to be sent, or posted. */
export interface Waiting {
	/** Edits, with pictures not uploaded yet. */
	changes: number;
	comments: number;
	/** Whether there is writing from before a restore of the server that could not be kept yet. */
	restored?: boolean;
	ids: ReadonlySet<string>;
}
type Counts = Pick<Waiting, 'changes' | 'comments' | 'restored'>;

/** What only this window has, once it has saved and sent what it can in a moment. */
async function onlyHere(): Promise<OnlyThere> {
	const user = engine.user ?? '';
	saveTyping(true);
	await engine.lastWords();
	await Promise.race([engine.flush(), new Promise((done) => setTimeout(done, 2000))]);
	const those = journal.onPage().filter((e) => !e.user || e.user === user);
	return {
		changes: those.flatMap((e) => e.ops.map((op) => op.opId)),
		comments: roomlessDrafts(user).map(draftId)
	};
}

/** Has this window tell another that signs out what only it has. */
export const tellWhatWaits = () =>
	answerOthers(() => (engine.running ? (engine.user ?? null) : null), onlyHere);

/** What would go with this device's copy, whether or not the app is running. */
export async function waitingHere(): Promise<Waiting> {
	const user = session.user?.id ?? deviceOwner();
	const edits = (await leftUnsent()).filter((p) => !user || !p.user || p.user === user);
	const pictures = (await picturesOf(user)).map(pictureId);
	const theirs = user ? await askOthers(user) : { changes: [], comments: [] };
	const changes = new Set([...edits.map((p) => p.op.opId), ...pictures, ...theirs.changes]);
	const comments = new Set([...(user ? draftsOf(user).map(draftId) : []), ...theirs.comments]);
	return {
		changes: changes.size,
		comments: comments.size,
		restored: engine.notKept,
		ids: new Set([...changes, ...comments, ...(engine.notKept ? ['restored'] : [])])
	};
}

/** "2 changes not sent yet and 1 comment not posted yet" */
export function whatWaits({ changes: n, comments: c, restored }: Counts) {
	return [
		n && `${changes(n)} not sent yet`,
		c && `${c === 1 ? '1 comment' : `${c} comments`} not posted yet`,
		restored && 'newer writing that the server lost and Recovered text had no room for'
	]
		.filter(Boolean)
		.join(' and ');
}
const begun = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const them = (w: Counts) => (w.changes + w.comments + (w.restored ? 1 : 0) === 1 ? 'it' : 'them');

/** What signing out here would do to edits not sent yet, as the warning says it. */
export function notSentYet(w: Waiting): string {
	return `${begun(whatWaits(w))}. Signing out here deletes ${them(w)}.`;
}
/** The same of deleting the account. */
export function notSentBeforeDeleting(w: Waiting): string {
	return `${begun(whatWaits(w))}. Deleting your account loses ${them(w)}, in shared notebooks too.`;
}

const changes = (n: number) => (n === 1 ? '1 change' : `${n} changes`);

/**
 * Before signing out: sends what it can, and if edits still have not gone, or a
 * comment is not posted, warns that signing out deletes them and offers `anyway`,
 * which hears what was agreed to. Asked again with that, it warns only if there is
 * more by now. True if it warned.
 */
export async function warnOfUnsent(
	anyway: (agreed: Agreed) => void,
	{ say = notSentYet, label = 'Sign out anyway', agreed = NOTHING } = {}
): Promise<boolean> {
	// What was typed in the last half second is an edit too, and so is what is
	// typed while the rest goes.
	saveTyping(true);
	// The other windows save theirs too, and it goes with this.
	const user = session.user?.id ?? deviceOwner();
	if (user) await askOthers(user);
	await engine.flush();
	await engine.lastWords();
	await engine.keepComments();
	await lastPictures();
	const waits = await waitingHere();
	if ([...waits.ids].every((id) => may(agreed, id))) return false;
	if (unsentNotice !== undefined) toasts.dismiss(unsentNotice);
	unsentNotice = toasts.show(say(waits), {
		tone: 'error',
		sticky: true,
		closable: true,
		action: { label, run: () => anyway(waits.ids) }
	});
	return true;
}

/** Sends the pictures that wait, as far as that goes in a moment. */
async function lastPictures() {
	if (!engine.running || !(await picturesOf(session.user?.id ?? null)).length) return;
	// With no connection there may be nothing here to send them with. They are counted all the same.
	const pictures = await import('./sync/pictures').catch(() => null);
	if (pictures)
		await Promise.race([pictures.sendPictures(), new Promise((done) => setTimeout(done, 5000))]);
}

/** How long a copy waits for its person after the server was restored. */
const WAITS = 30 * 24 * 60 * 60 * 1000;
/** Since when it does: from when this device first found out, whenever the restore was. */
const WAITS_KEY = 'preston.waits';

/** Whether the copy here is from before the server was restored from a backup. */
async function isBehind(epoch: string | null): Promise<boolean> {
	if (!epoch) return false;
	try {
		return (await local.meta.toArray()).some((m) => (m.epoch ?? m.was ?? epoch) !== epoch);
	} catch {
		// Storage blocked: there is no copy.
		return false;
	}
}

/**
 * Whether the session is over because the server was restored from a backup
 * made before it began. The copy here may then be all there is of what was
 * written since, and only once the person is signed in again can that be told
 * and kept (recovered/restored.ts). So it waits for them, for a time.
 */
async function restoredSince(epoch: string | null): Promise<'no' | 'waits' | 'waited'> {
	if (!(await isBehind(epoch))) return 'no';
	try {
		const now = Date.now();
		const since = Number(localStorage.getItem(WAITS_KEY)) || now;
		// A clock put back starts it again.
		localStorage.setItem(WAITS_KEY, String(Math.min(since, now)));
		return now - since > WAITS ? 'waited' : 'waits';
	} catch {
		return 'waits';
	}
}

/** Its person is back. */
function forgetWaiting() {
	try {
		localStorage.removeItem(WAITS_KEY);
	} catch {
		// Nothing was noted.
	}
}

/** Stops the app as at a sign-out, and leaves the copy for the same person to come back to. */
async function waitForThem() {
	await engine.lastWords();
	engine.stop();
	letGoOfStyles();
	session.forget();
	notifications.forget();
	forgetRegistered();
	// The page that was opened and the sign-in page after it both find out.
	if (toasts.items.some((t) => t.id === endedNotice && t.message === RESTORED)) return;
	if (endedNotice !== undefined) toasts.dismiss(endedNotice);
	endedNotice = toasts.show(RESTORED, { tone: 'error', sticky: true, closable: true });
}

const RESTORED =
	"The server was restored or set up again, and you were signed out. What you wrote is still on this device. Sign in within 30 days with the same account to keep it. A new account can't open it, even with the same email address.";

let endedNotice: number | undefined;

/**
 * The session ended while the app was open, from another device, in another
 * tab or by age. The device's copy goes, as at a sign-out, but what the person
 * wrote and never sent waits for them to sign in again. False if someone else has
 * signed in here since: the copy is theirs now, and the page must start again. So it
 * is when it ended in another tab and anyone, this person too, is back in there.
 */
export async function sessionEnded(inAnotherTab = false): Promise<boolean> {
	const user = session.user?.id ?? null;
	await closePage();
	let ended = true;
	await oneTab(async () => {
		const owner = deviceOwner();
		if (owner && (inAnotherTab || owner !== user)) {
			ended = false;
			await handOver(owner);
			return;
		}
		const since = user ? await restoredSince(await engine.epochNow()) : 'no';
		if (since === 'waits') await waitForThem();
		else await endedFor(user, since === 'waited');
	});
	// The page loads again next, and what is only on it would go.
	if (!ended) await leftOnPage.seen();
	return ended;
}

/** The browser is someone else's now: what was written in this tab stays theirs. */
async function handOver(owner: string | null) {
	await engine.lastWords();
	// Until whoever it is has started here, the copy is still this tab's to leave.
	if (owner && owner !== session.user?.id) await othersFirst(owner);
	const { user } = engine;
	const mine = journal.onPage().filter((e) => !e.user || e.user === user);
	const edits = mine.flatMap(({ ws, ops, schema }) => ops.map((op) => ({ ws, op, schema })));
	if (user) await showUnkept(user, edits, new Map(engine.replicas));
	engine.stop();
}

/**
 * The page loads again, as whoever is signed in now: someone else may be, or this
 * person again. What was typed here is saved first.
 */
export async function startAgain(): Promise<void> {
	await closePage();
	await oneTab(() => handOver(deviceOwner()));
	await leftOnPage.seen();
	location.reload();
}

/**
 * The app, or the sign-in page, opened to find the session over: ended
 * from another device, by an admin or by age while the app was closed.
 * Only once the server itself said so (`session.noSession`): offline, or
 * with the server out of reach, the copy stays and the app opens from it.
 * The copy goes as when the open app finds out (sessionEnded), unsent
 * edits held for the same person. True if there was a copy to forget.
 */
export async function forgetEnded(): Promise<boolean> {
	const user = deviceOwner();
	if (!user || !outlived(session.noSession, user)) return false;
	const since = await restoredSince(session.epoch);
	if (since === 'waits') {
		await waitForThem();
		return false;
	}
	// The session is gone already; the server's answer still tells the
	// browser to empty its HTTP cache (pictures, attachments).
	// With ended, a session signed in since (another tab, as someone
	// else) stays: the browser may hold it by the time this is sent.
	await fetch('/api/v1/auth/sign-out?ended=true', { method: 'POST' }).catch(() => {});
	await oneTab(async () => {
		// Another tab got there first, or someone else signed in since and
		// claimed the device (claimDevice), which forgot the copy itself.
		if (deviceOwner() !== user) return;
		await endedFor(user, since === 'waited');
	});
	return true;
}

/**
 * One tab at a time forgets a copy or takes the device: one that went second
 * would otherwise drop what the first held.
 */
function oneTab(run: () => Promise<void>): Promise<void> {
	return navigator.locks ? navigator.locks.request('preston-ended', run) : run();
}

/** `waited` is for a copy that waited for its person long enough. */
async function endedFor(user: string | null, waited = false) {
	// The person is likely back soon, to the notebook they were in.
	let notebook: string | null = null;
	try {
		notebook = localStorage.getItem(NOTEBOOK_KEY);
	} catch {
		// Without storage there is none to keep.
	}
	await endCopy(user, NOTHING);
	if (waited)
		toasts.show(
			'What was written on this device before the server was restored waited for you for 30 days, and is deleted now.',
			{ tone: 'error', sticky: true, closable: true }
		);
	try {
		if (notebook) localStorage.setItem(NOTEBOOK_KEY, notebook);
	} catch {
		// As above.
	}
}

/** Says what waits for the person after a copy went, and what could not be kept. */
function saySignedOut(
	edits: number,
	kept: boolean,
	pictures: number,
	comments: number,
	shown: boolean
) {
	if (!edits && !pictures && !comments && !shown) return;
	const said = ['You were signed out.'];
	const count = pictures === 1 ? '1 picture' : `${pictures} pictures`;
	const waits = [kept && edits && changes(edits), pictures && count].filter(Boolean);
	if (waits.length) said.push(`Sign in again to send ${waits.join(' and ')} not sent yet.`);
	if (edits && !kept) said.push(`${changes(edits)} not sent yet could not be kept.`);
	if (shown) said.push('What you wrote is on this page. Copy it or save it before you close it.');
	if (comments)
		said.push(
			`${comments === 1 ? 'A comment' : `${comments} comments`} you had not posted will be there when you sign in again.`
		);
	if (endedNotice !== undefined) toasts.dismiss(endedNotice);
	endedNotice = toasts.show(said.join(' '), { tone: 'error', sticky: true, closable: true });
}

/** Back in: what waited for this person goes with the engine's start. */
export async function releaseHeld(user: string, notebooks: string[]) {
	const n = await release(user, notebooks);
	if (endedNotice !== undefined) toasts.dismiss(endedNotice);
	endedNotice = undefined;
	if (n) toasts.show(`Sending ${changes(n)} from before you were signed out.`);
}

/**
 * Empties Cache Storage except for the app itself, which is nobody's data
 * and keeps the sign-in page opening offline. Deleting it too would leave
 * nothing to open offline until the service worker could fetch it again.
 */
async function clearCaches() {
	try {
		if (typeof caches === 'undefined') return;
		for (const key of await caches.keys()) if (key !== APP_CACHE) await caches.delete(key);
	} catch {
		// Storage blocked: there is nothing cached to clear.
	}
}
