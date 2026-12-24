// Telling the person a new version of Preston is out, and reloading into it.
//
// Two things say so. The server has another build than the page's: it is asked now and
// then, and when it no longer has a part that the page asks for (part.ts). That offers a
// reload, which gives the new build.
// And the server refuses a push from an app that syncs another version of the
// data (update_required): the sync engine stops sending and keeps every edit,
// and the toast asks for the reload that sends them. Both stay on screen;
// only the first can be closed, since the second means edits are waiting.
import { CLAIM } from './appCache';
import { toasts } from './toasts.svelte';

export type UpdateReason = 'deployed' | 'required';

export const UPDATE_MESSAGES: Record<UpdateReason, string> = {
	deployed: 'A new version of Preston is ready.',
	required: 'Preston has been updated. Reload to keep syncing; your changes are kept until then.'
};

/** How often an open app asks whether a new build is out. */
export const CHECK_MS = 30 * 60_000;

export class Updates {
	reason = $state<UpdateReason | null>(null);
	#toast = 0;
	/** What reloading does; tests replace it. */
	reload: () => void = () => location.reload();

	/**
	 * Offers the reload, once: a second offer for the same reason changes
	 * nothing, and one saying sync has stopped replaces one that only says
	 * a new version is ready. `again`: also where the person closed it, for one
	 * who asks for what only the new version has.
	 */
	offer(reason: UpdateReason, again = false) {
		const isOpen = toasts.items.some((t) => t.id === this.#toast);
		if (this.reason === 'required' || (this.reason === reason && (isOpen || !again))) return;
		if (this.#toast) toasts.dismiss(this.#toast);
		this.reason = reason;
		this.#toast = toasts.show(UPDATE_MESSAGES[reason], {
			sticky: true,
			// Edits are waiting once sync has stopped: no closing that one.
			closable: reason === 'deployed',
			action: { label: 'Reload', run: () => this.reload() }
		});
	}
}

export const updates = new Updates();

/** What watchUpdates needs from the browser, so tests can stand in for it. */
export interface UpdateEnv {
	serviceWorker?: {
		controller: unknown;
		getRegistration(): Promise<{ update(): Promise<unknown> } | undefined>;
		ready: Promise<{ active: { postMessage(message: unknown): void } | null }>;
	};
	window: EventTarget;
	every(fn: () => void, ms: number): () => void;
}

function browserEnv(): UpdateEnv {
	return {
		serviceWorker: 'serviceWorker' in navigator ? navigator.serviceWorker : undefined,
		window,
		every: (fn, ms) => {
			const id = setInterval(fn, ms);
			return () => clearInterval(id);
		}
	};
}

/**
 * Looks for a new build every half hour and when the connection comes back: `isNew` asks
 * the server which it has, and the browser asks for the service worker, which fetches the
 * new build for when there is no connection. Returns what stops it.
 */
export function watchUpdates(
	isNew: () => Promise<boolean>,
	env: UpdateEnv = browserEnv(),
	into: Updates = updates
): () => void {
	const sw = env.serviceWorker;
	const check = () => {
		void isNew()
			.then((is) => is && into.offer('deployed'))
			.catch(() => {});
		void sw
			?.getRegistration()
			.then((r) => r?.update())
			.catch(() => {});
	};
	// A page that was opening just as the first worker started is left out when that
	// takes the pages there are, and would have no parts to load later offline: it asks.
	void sw?.ready.then((r) => {
		if (!sw.controller) r.active?.postMessage(CLAIM);
	});
	env.window.addEventListener('online', check);
	const stop = env.every(check, CHECK_MS);
	return () => {
		env.window.removeEventListener('online', check);
		stop();
	};
}
