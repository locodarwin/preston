// What was said in a recording, as text under its player: a foldable section, closed, whose
// title says that a machine wrote it. It is text of the note like any other, to change, find
// and take along.
import type { JSONContent } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';

/** The title of that section. */
export const SPOKEN = 'What was said, written down by a machine';

/** About how long a paragraph of it gets, in characters. */
const LONG = 500;

/** The text in paragraphs. A server gives one long line, or a line for each breath. */
export function paragraphsOf(text: string): string[] {
	const out: string[] = [];
	for (const part of text.split(/\n\s*\n/)) {
		let now = '';
		// Sentences end with a mark and a space, or in some scripts with the mark alone.
		for (const sentence of part.replace(/\s+/g, ' ').split(/(?<=[.!?…]["”’»)]?)\s|(?<=[。！？])/)) {
			if (now.length + sentence.length > LONG && now) {
				out.push(now);
				now = '';
			}
			const gap = now && !/[。！？]$/.test(now) ? ' ' : '';
			now += gap + sentence;
		}
		out.push(now);
	}
	return out.map((p) => p.trim()).filter(Boolean);
}

/** The section, as a document has it. */
export const spokenBlock = (text: string): JSONContent => ({
	type: 'fold',
	attrs: { open: false },
	content: [
		{ type: 'foldTitle', content: [{ type: 'text', text: SPOKEN }] },
		...paragraphsOf(text).map((p) => ({
			type: 'paragraph',
			content: [{ type: 'text', text: p }]
		}))
	]
});

/** Whether a block is such a section. */
export const isSpoken = (block: PMNode | null): boolean =>
	block?.type.name === 'fold' && block.firstChild?.textContent === SPOKEN;
