// Which paragraphs show a player (audioLines.ts), told by the document.
import type { Node as PMNode } from '@tiptap/pm/model';
import { keptAt } from '../attachmentUrl';

/** The title of a link to a sound that is shown as a player, also before its file is here. */
export const AUDIO = 'Audio';

/** The sound that a paragraph is, as a link alone in it: its address and its words. */
export function audioIn(
	block: PMNode,
	isSound: (src: string) => boolean
): { src: string; name: string } | null {
	if (block.type.name !== 'paragraph' || !block.childCount) return null;
	let src: string | null = null;
	let name = '';
	for (const child of block.children) {
		if (!child.isText) return null;
		const attrs = child.marks.find((m) => m.type.name === 'link')?.attrs;
		if (!attrs) {
			// A space may be left after it.
			if (child.text!.trim()) return null;
			continue;
		}
		const { href, title } = attrs;
		if (typeof href !== 'string' || !keptAt(href) || (src && src !== href)) return null;
		if (title !== AUDIO && !isSound(href)) return null;
		src = href;
		name += child.text;
	}
	return src ? { src, name: name.trim() } : null;
}
