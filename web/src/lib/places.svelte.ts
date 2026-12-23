// Switching libraries goes somewhere in the new one (places.ts), and a
// link to a project, series or section of another library the person is in
// switches to it rather than saying it isn't here.
import { goto } from '$app/navigation';
import { untrack } from 'svelte';
import { resolve } from '$app/paths';
import { page } from '$app/state';
import { sectionHref } from './links';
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

/** What a library's copy on this device holds. */
function holdsOf(replica: Replica | undefined): Holds {
	return {
		project: (id) => !!replica?.project(id),
		series: (id) => !!replica?.series(id),
		section: (id) => !!replica?.section(id),
		page: (id) => !!replica?.page(id)
	};
}

// While a switch is on its way to the new library's place, the address
// still shows the old one's: not a link to follow.
let moving = false;

/**
 * Remembers where the person is, if it is a place in the library in view.
 * Run from an effect: it reads the library's copy, so a place opened
 * before the copy has loaded is remembered once it has.
 */
export function notePlace(url: Address): void {
	const ws = session.library?.id;
	if (!ws || !engine.hasCopy(ws)) return;
	const place = placeFor(url, holdsOf(engine.replica(ws)));
	if (place) remember(ws, place);
}

/** Where switching to a library goes now. */
export function landingIn(ws: string): string {
	return landing(rememberedIn(ws), holdsOf(engine.replica(ws)));
}

/**
 * Switches to a library and goes to its place: the last one there, or its
 * first page. From Settings or Help, which belong to no library's content, it
 * stays where it is.
 */
export async function switchLibrary(ws: string): Promise<void> {
	if (ws === session.library?.id) return;
	if (!placeOf(page.url.pathname)) return session.select(ws);
	const to = landingIn(ws);
	moving = true;
	try {
		session.select(ws);
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- a place of the library, made from resolved paths
		await goto(resolve('/(app)') + to.slice(1));
	} finally {
		moving = false;
	}
}

/**
 * When the address names a project, series or section the library in view
 * doesn't hold, and another of the person's libraries does: switches to
 * that one, saying so. A section goes to its own project's page.
 */
export function followElsewhere(url: Address): void {
	const ws = session.library?.id;
	if (!ws || moving || /[?&]ws=/.test(url.search) || !engine.hasCopy(ws)) return;
	const want = missing(url, holdsOf(engine.replica(ws)));
	if (!want) return;
	for (const w of session.libraries) {
		if (w.id === ws) continue;
		const replica = engine.replica(w.id);
		if (!replica || !holdsOf(replica)[want.kind](want.id)) continue;
		const section = want.kind === 'section' ? replica.section(want.id) : undefined;
		untrack(() => {
			session.select(w.id);
			toasts.show(`Switched to ${w.name}`);
			if (!section) return;
			moving = true;
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved, with a query
			void goto(resolve('/(app)') + sectionHref(section).slice(1), {
				replaceState: true
			}).finally(() => (moving = false));
		});
		return;
	}
}
