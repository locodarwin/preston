// The pictures on their way to a note: pasted, dropped or chosen and still
// uploading, or a drawing's after its editor closes. Each goes into the text
// when its upload ends, so the Markdown view, which writes the whole note
// back, waits for them (DocEditor.svelte).
import { SvelteMap } from 'svelte/reactivity';

const counts = new SvelteMap<string, number>();

/** How many pictures are on their way to a note. */
export const arriving = (noteId: string) => counts.get(noteId) ?? 0;

/** Counts a picture as on its way until `work` is over, when it is in the text or has failed. */
export async function untilIn<T>(noteId: string, work: () => Promise<T>): Promise<T> {
	counts.set(noteId, arriving(noteId) + 1);
	try {
		return await work();
	} finally {
		const left = arriving(noteId) - 1;
		if (left > 0) counts.set(noteId, left);
		else counts.delete(noteId);
	}
}
