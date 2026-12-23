// The Quick note: a small dialog to write a note in, from anywhere in the app. The
// button, the N key, the command palette and the phone's tab bar all open it here.
import { flushSync } from 'svelte';
import { QuickSession } from './components/notes/quickSession.svelte';
import { session } from './session.svelte';
import { engine } from './sync/engine.svelte';
import { ui } from './ui.svelte';

class QuickNotes {
	/** The one that is open, last, and any before it that a picture is still on its way to. */
	list = $state.raw<QuickSession[]>([]);

	begin(ws: string) {
		this.list = [...this.list, new QuickSession(ws)];
	}

	drop(which: QuickSession) {
		which.end();
		this.list = this.list.filter((s) => s !== which);
	}
}

export const quickNotes = new QuickNotes();

/** Opens it, in the notebook that is open. The next key goes into its text. */
export function quickNote(): void {
	const ws = session.notebook?.id;
	if (!ws || !engine.hasCopy(ws)) return;
	// The palette it was chosen in closes first, and gives the focus back.
	flushSync();
	if (ui.overlay === 'quick') return;
	quickNotes.begin(ws);
	ui.open('quick');
	flushSync();
}
