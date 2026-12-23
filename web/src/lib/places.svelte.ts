// Switching notebooks goes somewhere in the new one (places.ts), and a
// link to a subnotebook or note of another notebook the person is in
// switches to it rather than saying it isn't here.
import { goto } from '$app/navigation';
import { untrack } from 'svelte';
import { resolve } from '$app/paths';
import { page } from '$app/state';
import { noteAddress } from './notes';
import {
	landing,
	missing,
	placeFor,
	placeOf,
	remember,
	rememberedIn,
	type Address,
	type Holds
} from './places';
import { session } from './session.svelte';
import { engine } from './sync/engine.svelte';
import type { Replica } from './sync/replica.svelte';
import { toasts } from './toasts.svelte';

/** What a notebook's copy on this device holds. */
function holdsOf(replica: Replica | undefined): Holds {
	return {
		subnotebook: (id) => !!replica?.subnotebook(id),
		note: (id) => !!replica?.note(id)
	};
}

// While a switch is on its way to the new notebook's place, the address
// still shows the old one's: not a link to follow.
let moving = false;

/**
 * Remembers where the person is, if it is a place in the notebook in view.
 * Run from an effect: it reads the notebook's copy, so a place opened
 * before the copy has loaded is remembered once it has.
 */
export function notePlace(url: Address): void {
	const ws = session.notebook?.id;
	if (!ws || !engine.hasCopy(ws)) return;
	const place = placeFor(url, holdsOf(engine.replica(ws)));
	if (place) remember(ws, place);
}

/** Where switching to a notebook goes now. */
export function landingIn(ws: string): string {
	return landing(rememberedIn(ws), holdsOf(engine.replica(ws)));
}

/**
 * Switches to a notebook and goes to its place: the last one there, or its
 * first page. From Settings or Help, which belong to no notebook's content, it
 * stays where it is.
 */
export async function switchNotebook(ws: string): Promise<void> {
	if (ws === session.notebook?.id) return;
	if (!placeOf(page.url.pathname)) return session.select(ws);
	const to = landingIn(ws);
	moving = true;
	try {
		session.select(ws);
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- a place of the notebook, made from resolved paths
		await goto(resolve('/(app)') + to.slice(1));
	} finally {
		moving = false;
	}
}

/**
 * When the address names a subnotebook or note the notebook in view
 * doesn't hold, and another of the person's notebooks does: switches to
 * that one, saying so. A note goes to where it is.
 */
export function followElsewhere(url: Address): void {
	const ws = session.notebook?.id;
	if (!ws || moving || /[?&]ws=/.test(url.search) || !engine.hasCopy(ws)) return;
	const want = missing(url, holdsOf(engine.replica(ws)));
	if (!want) return;
	for (const w of session.notebooks) {
		if (w.id === ws) continue;
		const replica = engine.replica(w.id);
		if (!replica || !holdsOf(replica)[want.kind](want.id)) continue;
		const to = want.kind === 'note' ? noteAddress(replica, want.id) : null;
		untrack(() => {
			session.select(w.id);
			toasts.show(`Switched to ${w.name}`);
			if (!to) return;
			moving = true;
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- noteAddress resolves it
			void goto(to, { replaceState: true }).finally(() => (moving = false));
		});
		return;
	}
}
