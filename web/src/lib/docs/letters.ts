// Where a text may be cut. An emoji is two units long or more, and Yjs, cut between the
// two halves of one, writes a mark for what it can't read in the place of both, for everyone.
import * as Y from 'yjs';

/** What belongs to the letter before it: an accent, a skin color, the sign that joins emoji. */
const JOINS = /^(?:\p{M}|\p{Emoji_Modifier}|\u200d|\ufe0f)/u;

/** Whether a cut there would part the two halves of one sign, which destroys it. */
export const isHalved = (text: string, at: number): boolean =>
	/^[\ud800-\udbff][\udc00-\udfff]$/.test(text.slice(Math.max(0, at - 1), at + 1));

/** Whether a cut at a place in a text would fall inside a letter. */
export function isInside(text: string, at: number): boolean {
	if (at <= 0 || at >= text.length) return false;
	const code = text.charCodeAt(at);
	if (isHalved(text, at)) return true;
	// Most of what is written has nothing of the kind.
	if (code < 0x300) return false;
	return text[at - 1] === '\u200d' || JOINS.test(text.slice(at, at + 2));
}

/** The nearest place to cut a text at that is in no letter, that way. */
export function cutOf(text: string, at: number, by: 1 | -1): number {
	while (isInside(text, at)) at += by;
	return at;
}

export const textOf = (item: Y.Item | Y.GC): string | null =>
	item instanceof Y.Item && item.content instanceof Y.ContentString ? item.content.str : null;

/** The same for a letter of the live text: where its item may be cut, from there that way. */
export function cutIn(store: Y.Doc['store'], id: Y.ID, by: 1 | -1): Y.ID {
	if (id.clock >= Y.getState(store, id.client)) return id;
	const item = Y.getItem(store, id) as Y.Item | Y.GC;
	const text = textOf(item);
	if (text === null) return id;
	const at = cutOf(text, id.clock - item.id.clock, by);
	return at === id.clock - item.id.clock ? id : Y.createID(id.client, item.id.clock + at);
}
