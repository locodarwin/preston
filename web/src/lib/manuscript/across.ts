// Selections that go over more than one section. Sections are never joined by
// deleting: each gives up the part that was selected and stays, empty if it
// was all of it, since which sections a book has is the outline's to say.
import { Fragment, Slice, type Node as PNode } from '@tiptap/pm/model';
import { Selection, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';

export interface Piece {
	node: PNode;
	/** Where the section's text starts and ends. */
	start: number;
	end: number;
	from: number;
	to: number;
}

/** The sections a range touches, with the part of each that is in it. */
export function pieces(doc: PNode, from: number, to: number): Piece[] {
	const out: Piece[] = [];
	doc.forEach((node, pos) => {
		const start = pos + 1;
		const end = start + node.content.size;
		if (end > from && start < to)
			out.push({ node, start, end, from: Math.max(from, start), to: Math.min(to, end) });
	});
	return out;
}

/** Whether the selection goes over more than one section. */
export function spans(s: EditorState): boolean {
	const { empty, $from, $to } = s.selection;
	if (empty) return false;
	return !$from.depth || !$to.depth || $from.before(1) !== $to.before(1);
}

/** Deletes a range section by section. The cursor is left where the range began. */
export function deleteAcross(tr: Transaction, from: number, to: number): Transaction {
	const all = pieces(tr.doc, from, to);
	for (let i = all.length - 1; i >= 0; i--) {
		const p = all[i];
		const first = Selection.findFrom(tr.doc.resolve(p.start), 1, true)?.from ?? p.start;
		const last = Selection.findFrom(tr.doc.resolve(p.end), -1, true)?.to ?? p.end;
		if (p.from <= first && p.to >= last)
			tr.replaceWith(p.start, p.end, tr.doc.type.schema.nodes.paragraph.create());
		else tr.deleteRange(Math.max(p.from, first), Math.max(first, Math.min(p.to, last)));
	}
	const at = Math.min(from, tr.doc.content.size);
	return tr.setSelection(TextSelection.near(tr.doc.resolve(at), 1));
}

/**
 * What is copied: the text without its sections, a scene break wherever one
 * section ends and the next begins, as it reads on the page.
 */
export function copied(slice: Slice): Slice {
	const { content, openStart, openEnd } = slice;
	const first = content.firstChild;
	if (first?.type.name !== 'section') return slice;
	const blocks: PNode[] = [];
	content.forEach((section, _pos, i) => {
		if (i) blocks.push(section.type.schema.nodes.horizontalRule.create());
		section.forEach((b) => blocks.push(b));
	});
	return new Slice(
		Fragment.fromArray(blocks),
		Math.max(0, openStart - 1),
		Math.max(0, openEnd - 1)
	);
}

/** Copied text as plain text: a blank line between paragraphs, asterisks for a scene break. */
export function copiedText(slice: Slice): string {
	const out: string[] = [];
	const walk = (node: PNode | Fragment) =>
		node.forEach((n) => {
			if (n.isTextblock) out.push(n.textBetween(0, n.content.size, undefined, leaf));
			else if (n.type.name === 'horizontalRule') out.push('* * *');
			else if (n.isInline) out.push(n.isText ? n.text! : leaf(n));
			else walk(n);
		});
	walk(slice.content);
	return out.join('\n\n');
}

const leaf = (n: PNode) => (n.type.name === 'hardBreak' ? '\n' : '');
