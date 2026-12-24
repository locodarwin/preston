// Where `:` and the beginning of a word ask for an emoji.
import type { Editor } from '@tiptap/core';

/**
 * What is typed after a `:` that starts a word, once it is two letters long: a time, an
 * address and most faces made of signs, such as :) and :D, ask for nothing.
 */
export function askedEmoji(before: string): string | null {
	return (
		/(?:^|[\s([{"'“‘\ufffc])(?<!\w):([\p{L}\p{N}+-][\p{L}\p{N}_+-]{1,30})$/u.exec(before)?.[1] ??
		null
	);
}

export function emojiAt(editor: Editor): { query: string; from: number; to: number } | null {
	const { selection } = editor.state;
	const { $from } = selection;
	if (!selection.empty || !$from.parent.isTextblock || $from.parent.type.spec.code) return null;
	if (editor.isActive('code')) return null;
	const query = askedEmoji($from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc'));
	return query ? { query, from: $from.pos - query.length - 1, to: $from.pos } : null;
}
