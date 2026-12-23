// The notebook Settings is about. Pages under /settings/w/<id> act on the
// notebook their address names, which the picker in the rail's Notebook
// heading chooses, and not on the one open in the sidebar, so changing it leaves
// the rest of the app where it was. Elsewhere in Settings it is the one last
// picked there since Settings was entered (each entry from outside starts again
// from the sidebar's), and anywhere else the sidebar's.
import { page } from '$app/state';
import type { Schemas } from './api/client';
import { session } from './session.svelte';

/** The notebook last picked in the rail, kept while moving between Settings' pages. */
export const settingsPick = $state<{ id: string | null }>({ id: null });

/** The notebook in view in Settings, or null for one this person is not in. */
export function settingsNotebook(): Schemas['Notebook'] | null {
	const id = page.params.ws;
	if (!id) return session.notebooks.find((w) => w.id === settingsPick.id) ?? session.notebook;
	return session.notebooks.find((w) => w.id === id) ?? null;
}
