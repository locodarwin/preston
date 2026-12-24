// Which paragraphs show a note (shownNotes.svelte.ts), told by the document alone.
import type { Node as PMNode } from '@tiptap/pm/model';
import { linkTarget } from '../links';

/** The title of a link that shows its note where it is. */
export const SHOWN = 'Shown here';

/** The note that a paragraph shows, if it does. */
export function shownIn(block: PMNode): string | null {
	if (block.type.name !== 'paragraph' || !block.childCount) return null;
	let id: string | null = null;
	for (const child of block.children) {
		if (!child.isText) return null;
		const attrs = child.marks.find((m) => m.type.name === 'link')?.attrs;
		if (!attrs) {
			// A space may be left after it.
			if (child.text!.trim()) return null;
			continue;
		}
		if (attrs.title !== SHOWN || typeof attrs.href !== 'string') return null;
		const target = linkTarget(attrs.href)?.id ?? null;
		if (!target || (id && id !== target)) return null;
		id = target;
	}
	return id;
}
