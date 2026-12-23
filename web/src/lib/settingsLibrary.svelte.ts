// The library Settings is about. Pages under /settings/w/<id> act on the
// library their address names, which the picker in the rail's Library
// heading chooses, and not on the one open in the sidebar, so changing it leaves
// the rest of the app where it was. Elsewhere in Settings it is the one last
// picked there since Settings was entered (each entry from outside starts again
// from the sidebar's), and anywhere else the sidebar's.
import { page } from '$app/state';
import type { Schemas } from './api/client';
import { session } from './session.svelte';

/** The library last picked in the rail, kept while moving between Settings' pages. */
export const settingsPick = $state<{ id: string | null }>({ id: null });

/** The library in view in Settings, or null for one this person is not in. */
export function settingsLibrary(): Schemas['Library'] | null {
	const id = page.params.ws;
	if (!id) return session.libraries.find((w) => w.id === settingsPick.id) ?? session.library;
	return session.libraries.find((w) => w.id === id) ?? null;
}
