// The pictures on their way to a page: pasted, dropped or chosen and still
// uploading, or a drawing's after its editor closes. Each goes into the text
// when its upload ends, so the Markdown view, which writes the whole page
// back, waits for them (DocEditor.svelte).
import { SvelteMap } from 'svelte/reactivity';

const counts = new SvelteMap<string, number>();

/** How many pictures are on their way to a page. */
export const arriving = (pageId: string) => counts.get(pageId) ?? 0;

/** Counts a picture as on its way until `work` is over, when it is in the text or has failed. */
export async function untilIn<T>(pageId: string, work: () => Promise<T>): Promise<T> {
	counts.set(pageId, arriving(pageId) + 1);
	try {
		return await work();
	} finally {
		const left = arriving(pageId) - 1;
		if (left > 0) counts.set(pageId, left);
		else counts.delete(pageId);
	}
}
