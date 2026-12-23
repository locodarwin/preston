// The notes are asked for with the page itself: as the pointer comes to a link
// here, or as the app starts at this address, and not once the page is drawn.
// The page waits for the same import.
import type { PageLoad } from './$types';

export const load: PageLoad = ({ url, untrack }) => {
	// Untracked: going from one note of the subnotebook to the next loads nothing.
	if (untrack(() => url.searchParams.get('tab')) === 'files') return;
	// The page asks again, and shows what went wrong.
	import('#lib/components/notes/Notes.svelte').catch(() => {});
};
