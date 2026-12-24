// The Quick note: a small dialog to write a note in, from anywhere in the app. The
// button, the N key, the command palette and the phone's tab bar all open it here.
import { flushSync } from 'svelte';
import { QuickSession } from './components/notes/quickSession.svelte';
import { session } from './session.svelte';
import type { Given } from './shared';
import { engine } from './sync/engine.svelte';
import { ui } from './ui.svelte';

class QuickNotes {
	/** The one that is open, last, and any before it that a picture is still on its way to. */
	list = $state.raw<QuickSession[]>([]);
	/** One to open as soon as it can, with what goes in it: the app's layout does. */
	asked = $state.raw<Given | null>(null);

	begin(ws: string, given?: Given) {
		const session = new QuickSession(ws);
		if (given?.title) session.titled(given.title);
		if (given?.text) session.typed(given.text);
		this.list = [...this.list, session];
	}

	drop(which: QuickSession) {
		which.end();
		this.list = this.list.filter((s) => s !== which);
	}
}

export const quickNotes = new QuickNotes();

/** Opens it, in the notebook that is open. The next key goes into its text. */
export function quickNote(given?: Given): void {
	const ws = session.notebook?.id;
	if (!ws || !engine.hasCopy(ws)) return;
	// The palette it was chosen in closes first, and gives the focus back.
	flushSync();
	if (ui.overlay === 'quick') return;
	quickNotes.begin(ws, given);
	ui.open('quick');
	flushSync();
}
