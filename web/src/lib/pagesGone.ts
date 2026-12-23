// What the app does when pages leave this device: moved where this person can't
// see them, or deleted for good. One that is open closes, onto what was around
// it, and the person is told which it was.
import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import { page } from '$app/state';
import { placeHref } from './pages';
import { engine } from './sync/engine.svelte';
import { toasts } from './toasts.svelte';

export function pagesGone(
	ws: string,
	pages: { id: string; projectId: string | null; name: string }[],
	/** Whether the person has been told already, of words of theirs that were kept. */
	said: boolean
): void {
	const shown = pages.find((p) => p.id === page.url.searchParams.get('page'));
	if (!shown) return;
	const there = shown.projectId === null || !!engine.replica(ws)?.anyProject(shown.projectId);
	// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved in placeHref
	void goto(there ? placeHref(shown.projectId) : resolve('/(app)'), { replace: true });
	if (!said) toasts.show(`"${shown.name}" was moved or deleted, so it closed here.`);
}
