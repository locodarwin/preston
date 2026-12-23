// What the app does when notes leave this device: moved where this person can't
// see them, or deleted for good. One that is open closes, onto what was around
// it, and the person is told which it was.
import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import { page } from '$app/state';
import { placeHref } from './notes';
import { engine } from './sync/engine.svelte';
import { toasts } from './toasts.svelte';

export function notesGone(
	ws: string,
	notes: { id: string; subnotebookId: string | null; name: string }[],
	/** Whether the person has been told already, of words of theirs that were kept. */
	said: boolean
): void {
	const shown = notes.find((p) => p.id === page.url.searchParams.get('note'));
	if (!shown) return;
	// Out of its text first: a focused editor that is taken off the screen is told so
	// halfway through, when it can no longer change anything.
	(document.activeElement as HTMLElement | null)?.blur();
	const there =
		shown.subnotebookId === null || !!engine.replica(ws)?.anySubnotebook(shown.subnotebookId);
	// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved in placeHref
	void goto(there ? placeHref(shown.subnotebookId) : resolve('/(app)'), { replace: true });
	if (!said) toasts.show(`"${shown.name}" was moved or deleted, so it closed here.`);
}
