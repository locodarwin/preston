// The tags of a quick note, which may not be made yet.
import { mayTag, retagged, withTag, type Retagged } from '../../sync/tags';
import type { QuickSession } from './quickSession.svelte';

/** Puts a tag on a quick note or takes one off. */
export function setQuickTag(quick: QuickSession, tag: string, on: boolean): Retagged {
	const { ws, note } = quick;
	if (note && !mayTag(ws, note)) return { ...retagged('same'), kept: 1 };
	const tags = withTag(ws, quick.tags, tag, on);
	if (Array.isArray(tags)) quick.setTags(tags);
	return retagged(tags);
}
