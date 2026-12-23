// A new note in Unfiled, open and ready to write in: the Quick note button,
// the N key and the phone's tab.
import { goto } from '$app/navigation';
import { freshNote } from './components/notes/fresh.svelte';
import { placeHref } from './notes';
import { session } from './session.svelte';
import { engine } from './sync/engine.svelte';
import { createNote } from './sync/notes';

let making = false;

export async function quickNote(): Promise<void> {
	const ws = session.notebook?.id;
	if (!ws || !engine.hasCopy(ws) || making) return;
	making = true;
	try {
		const id = await createNote(ws, { subnotebookId: null });
		freshNote.set({ id, named: false, body: '' });
		// The note takes the focus itself: with a reset, going there from Unfiled
		// would take it away again.
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved in placeHref
		await goto(placeHref(null, id), { reset: false });
	} finally {
		making = false;
	}
}
