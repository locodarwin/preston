// The editor, or the pages of a tab, is asked for with the page itself: as the
// pointer comes to a link here, or as the app starts at this address, and not
// once the page is drawn. The page waits for the same import.
import type { PageLoad } from './$types';

export const load: PageLoad = ({ url, untrack }) => {
	// Untracked: going from section to section loads nothing.
	const tab = untrack(() => url.searchParams.get('tab'));
	if (tab === 'files') return;
	const part =
		tab === 'bible' || tab === 'notes'
			? import('#lib/components/bible/SpacePages.svelte')
			: import('#lib/components/project/ProjectManuscript.svelte');
	// The page asks again, and shows what went wrong.
	part.catch(() => {});
};
