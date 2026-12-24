// Every app page needs a signed-in user. With rendering on the client
// only, this runs in the browser before the page shows, and starts the
// sync engine the first time.
import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import { redirect } from '@sveltejs/kit';
import { notifications } from '#lib/notifications.svelte.js';
import { leftOnPage } from '#lib/recovered/leftOnPage.svelte.js';
import { preferences } from '#lib/preferences.svelte.js';
import { isNotebookTheme } from '#lib/theme/follow.svelte.js';
import { isPreset } from '#lib/theme/presetId.js';
import { themes } from '#lib/theme/themes.svelte.js';
import { sessionSays } from '#lib/owner.js';
import { session } from '#lib/session.svelte.js';
import {
	OWNER_KEY,
	claimDevice,
	forgetEnded,
	releaseHeld,
	loadSignout,
	sayLeft,
	signingOut,
	tellWhatWaits
} from '#lib/arriving.js';
import { engine } from '#lib/sync/engine.svelte.js';
import { updates } from '#lib/update.svelte.js';
import type { LayoutLoad } from './$types';

let started = false;
let ending = false;
let stopTelling: (() => void) | undefined;
const startAgain = async () => (await loadSignout()).startAgain();

/**
 * What the server says of the session the browser holds now (`sessionSays`):
 * someone's, nobody's, or, offline or from something in between, unknown.
 */
async function sessionNow(): Promise<'someone' | 'nobody' | 'unknown'> {
	try {
		const res = await fetch('/api/v1/auth/state', { cache: 'no-store' });
		return sessionSays(res.ok, await res.json().catch(() => null));
	} catch {
		return 'unknown';
	}
}

/**
 * The session is over, and with it this device's copy: what was written and not sent
 * waits for the person (signout.ts), and the sign-in page comes.
 */
async function toSignIn(inAnotherTab = false) {
	started = false;
	// Someone else has signed in here meanwhile: it starts again as them.
	if (!(await (await loadSignout()).sessionEnded(inAnotherTab))) return location.reload();
	await goto(resolve('/(auth)/login'), { replaceState: true });
}

/** Runs one way out at a time: a push, a check of the session and another tab can all find out. */
async function once(run: () => Promise<boolean>): Promise<boolean> {
	if (ending) return true;
	ending = true;
	try {
		return await run();
	} finally {
		ending = false;
	}
}

/** Another tab signed out, or in as someone else: this one's copy ends too. */
function ownerChanged(e: StorageEvent) {
	if (e.key !== OWNER_KEY || e.newValue === session.user?.id) return;
	// Nobody is in here: whoever has signed in is, from now on.
	if (!engine.running) {
		// What is only on this page is read first.
		if (e.newValue) void leftOnPage.seen().then(() => location.reload());
		return;
	}
	void once(async () => {
		if (e.newValue) await startAgain();
		else await toSignIn(true);
		return true;
	});
}

export const load: LayoutLoad = async ({ url }) => {
	// Signing out in this tab (from Settings, Security, say) stops the engine,
	// so the next person, or the same one again, starts it afresh here.
	if (!started || !engine.running) {
		await session.load();
		// The session ended while the app was closed, from another device, by
		// an admin or by age: its copy goes now, as it would have had the app
		// been open. Only on the server's own word, never offline.
		await forgetEnded();
		if (session.setupRequired) redirect(307, '/setup');
		if (!session.user) {
			redirect(307, '/login?next=' + encodeURIComponent(url.pathname + url.search));
		}
		// Someone else's copy left on this device goes before this person's
		// starts, and the page starts again from nothing: the page being gone
		// to, since the address still names the one before while a navigation
		// in the app loads (the desktop app's sign-in page, which works once).
		if (await claimDevice(session.user.id)) {
			location.replace(url.href);
			return new Promise<never>(() => {});
		}
		addEventListener('storage', ownerChanged);
		stopTelling?.();
		stopTelling = tellWhatWaits();
		await session.loadNotebooks();
		engine.onSignedOut = () =>
			once(async () => {
				if (signingOut()) return false;
				const now = await sessionNow();
				// The refusal may answer a request sent before another tab signed
				// in, as someone else or the same person again: the session the
				// browser holds now is not this tab's to end. It starts again as
				// whoever that is.
				if (now === 'someone') {
					await startAgain();
					return true;
				}
				// Only the server's own word ends the copy, as at start
				// (forgetEnded): a refusal from a proxy in between, with no answer
				// of Preston's behind it, leaves it, and the engine tries again.
				if (now === 'unknown') return false;
				// The session is gone already; the server's answer still tells
				// the browser to empty its HTTP cache (pictures, attachments).
				// With ended, a session signed in since (another tab, as someone
				// else) stays: the browser may hold it by the time this is sent.
				await fetch('/api/v1/auth/sign-out?ended=true', { method: 'POST' }).catch(() => {});
				await toSignIn();
				return true;
			});
		engine.onNotebooksChanged = async () => {
			// A notebook gone or back takes its notifications with it.
			void notifications.refresh();
			await session.loadNotebooks();
			await engine.setNotebooks(session.notebooks.map((w) => w.id));
			// Someone joined, left or deleted their account.
			void session.refreshPeople();
		};
		notifications.restore(session.user.id);
		engine.onNotify = () => void notifications.refresh();
		// A custom theme put in use on another device comes with its theme.
		engine.onSettings = () =>
			void preferences.refresh().then(() => {
				const id = preferences.current.customTheme;
				if (!isNotebookTheme(id) && !isPreset(id)) themes.follow(id);
			});
		engine.onThemes = (id) => (id ? void themes.onMessage(id) : themes.reconnected());
		engine.onPeopleChanged = () => {
			void session.refreshPeople();
			// Notifications name their actor with a picture too.
			void notifications.refresh();
		};
		engine.onUpdateRequired = () => updates.offer('required');
		engine.user = session.user.id;
		engine.onOtherUser = () => void once(() => startAgain().then(() => true));
		const notebooks = session.notebooks.map((w) => w.id);
		await releaseHeld(session.user.id, notebooks);
		await engine.start(notebooks);
		sayLeft(session.user.id);
		session.syncTimezone();
		started = true;
	} else if (!session.user) {
		started = false;
		redirect(307, '/login?next=' + encodeURIComponent(url.pathname + url.search));
	}
};
