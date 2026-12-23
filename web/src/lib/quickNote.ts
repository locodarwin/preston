// A new note in Unfiled, open and ready to write in: the Quick note button,
// the N key and the phone's tab.
import { goto } from '$app/navigation';
import { freshPage } from './components/notes/fresh.svelte';
import { placeHref } from './pages';
import { session } from './session.svelte';
import { engine } from './sync/engine.svelte';
import { createPage } from './sync/pages';

let making = false;

export async function quickNote(): Promise<void> {
	const ws = session.library?.id;
	if (!ws || !engine.hasCopy(ws) || making) return;
	making = true;
	try {
		const id = await createPage(ws, { projectId: null });
		freshPage.set({ id, named: false, body: '' });
		// The page takes the focus itself: with a reset, going there from Unfiled
		// would take it away again.
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved in placeHref
		await goto(placeHref(null, id), { reset: false });
	} finally {
		making = false;
	}
}
