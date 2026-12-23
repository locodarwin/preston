// What the manuscript may hold: every section of the book, one after another,
// and in each the nodes and marks of a live document (docs/extensions.ts).
// "section" is the editor's alone: a section's document holds only its text.
import { Node, type AnyExtension, type NodeViewRenderer } from '@tiptap/core';
import type { Node as PNode } from '@tiptap/pm/model';
import { docExtensions } from '../docs/extensions';

export const Book = Node.create({
	name: 'doc',
	topNode: true,
	content: 'section*',
	// No place between two sections takes a cursor.
	extendNodeSchema: () => ({ allowGapCursor: false })
});

export const Section = Node.create({
	name: 'section',
	content: 'block+',
	isolating: true,
	defining: true,
	selectable: false,
	draggable: false,
	addAttributes: () => ({ id: { default: '' } }),
	// Never read from pasted HTML (paste.ts), and only ever drawn by sectionView.ts.
	parseHTML: () => [],
	renderHTML: () => ['section', 0]
});

/** Embeds of tasks and charts, which a book has no use for. */
const LEFT_OUT = new Set(['viewEmbed', 'reportEmbed']);

export function bookExtensions(nodeViews: Record<string, NodeViewRenderer> = {}): AnyExtension[] {
	const list: AnyExtension[] = [Book, Section];
	for (const ext of docExtensions({ nodeViews })) {
		if (LEFT_OUT.has(ext.name)) continue;
		if (ext.name === 'starterKit')
			// A paragraph is not kept at the book's end: a section always has one.
			list.push(ext.configure({ document: false, trailingNode: false, undoRedo: false }));
		else if (ext.name === 'codeBlock')
			// Its highlighter reads the whole document on every key press.
			list.push(ext.extend({ addProseMirrorPlugins: () => [] }));
		else list.push(ext);
	}
	return list;
}

/** Whether a section has nothing in it but one empty line. */
export const isBlank = (section: PNode): boolean =>
	section.childCount === 1 && section.firstChild!.isTextblock && !section.firstChild!.content.size;
