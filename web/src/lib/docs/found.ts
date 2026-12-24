// Find and replace in a note: where some words are in it, marking them as they are, and
// putting others in their place. Loaded with the editor.
import { Extension, type Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { yUndoPluginKey } from '@tiptap/y-tiptap';
import type { UndoManager } from 'yjs';
import { compile, matches, type Query } from '../find/inText';

export interface Match {
	from: number;
	to: number;
	/** The start of the line it is in, which tells one line's from another's. */
	line: number;
	/** What is there. */
	text: string;
}

/** What each thing in a line that is not words counts as: one character, as it does in the document. */
const NOT_WORDS = '\ufffc';

export function findIn(doc: PMNode, query: Query): Match[] {
	const re = compile(query);
	const out: Match[] = [];
	if (!re) return out;
	doc.descendants((node, pos) => {
		if (!node.isTextblock) return true;
		const text = node.textBetween(0, node.content.size, undefined, NOT_WORDS);
		for (const m of matches(text, re))
			out.push({
				from: pos + 1 + m.from,
				to: pos + 1 + m.to,
				line: pos + 1,
				text: text.slice(m.from, m.to)
			});
		return false;
	});
	return out;
}

/**
 * Puts a text in place of the matches given, as one step of undo, and returns how many.
 *
 * It is done a round at a time, with one match of each line in each. The live document is
 * given one stretch of a line for each change, so with two in one line the words between them
 * would be written anew: a comment on them would lose its place, and so would what somebody
 * else is typing there.
 */
export function replaceIn(editor: Editor, found: Match[], text: string): number {
	const undo = undoOf(editor.state);
	const wait = undo?.captureTimeout ?? 0;
	undo?.stopCapturing();
	let left = found;
	let count = 0;
	try {
		if (undo) undo.captureTimeout = Infinity;
		while (left.length) {
			const { tr } = editor.state;
			const later: Match[] = [];
			for (let i = left.length - 1, line = -1; i >= 0; i--) {
				const m = left[i];
				if (m.line === line) {
					later.unshift(m);
					continue;
				}
				line = m.line;
				const is = m.to <= tr.doc.content.size && tr.doc.textBetween(m.from, m.to, '\n', NOT_WORDS);
				if (is !== m.text) continue;
				if (text) tr.insertText(text, m.from, m.to);
				else tr.delete(m.from, m.to);
				count++;
			}
			// What the editor adds to it of its own accord moves words too.
			let steps = [tr];
			const heard = (e: { appendedTransactions: Transaction[] }) =>
				(steps = [tr, ...e.appendedTransactions]);
			editor.on('transaction', heard);
			editor.view.dispatch(tr.setMeta('preventAutolink', true));
			editor.off('transaction', heard);
			const at = (pos: number, side: number) => steps.reduce((p, t) => t.mapping.map(p, side), pos);
			left = later.map((m) => ({
				...m,
				from: at(m.from, 1),
				to: at(m.to, -1),
				line: at(m.line, -1)
			}));
		}
	} finally {
		if (undo) undo.captureTimeout = wait;
		undo?.stopCapturing();
	}
	return count;
}

const undoOf = (state: EditorState) =>
	(yUndoPluginKey.getState(state) as { undoManager?: UndoManager } | undefined)?.undoManager;

interface Marked {
	found: Match[];
	current: number;
}
const key = new PluginKey<DecorationSet>('foundMarks');

/** Marks the matches in the text, and one of them as the one that is meant; none of them with null. */
export function markFound(editor: Editor, marked: Marked | null) {
	if (!editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(key, marked ?? 'none'));
}

/** Draws them. The document never holds them. */
export const FoundMarks = Extension.create({
	name: 'foundMarks',
	addProseMirrorPlugins: () => [
		new Plugin<DecorationSet>({
			key,
			state: {
				init: () => DecorationSet.empty,
				apply(tr, had) {
					const now = tr.getMeta(key) as Marked | 'none' | undefined;
					if (now === 'none') return DecorationSet.empty;
					if (!now) return tr.docChanged ? had.map(tr.mapping, tr.doc) : had;
					return DecorationSet.create(
						tr.doc,
						now.found.map((m, i) =>
							Decoration.inline(m.from, m.to, {
								class: i === now.current ? 'found-mark now' : 'found-mark'
							})
						)
					);
				}
			},
			props: { decorations: (state) => key.getState(state) }
		})
	]
});
