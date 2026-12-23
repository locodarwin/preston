// The notes are asked for with the page itself, as a subnotebook's are.
import type { PageLoad } from './$types';

export const load: PageLoad = () => {
	// The page asks again, and shows what went wrong.
	import('#lib/components/notes/Notes.svelte').catch(() => {});
};
