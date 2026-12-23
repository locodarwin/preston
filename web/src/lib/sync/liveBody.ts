// What an editor needs to know of live documents before it loads Yjs
// (docs.ts), which it loads only when a note opens.
import type { Row } from './replica.svelte';

/** The fragment y-tiptap keeps a document under. */
export const FRAGMENT = 'default';

/** How long typing gathers before it is sent, in milliseconds. */
export const SEND_EVERY = 500;

/** What a note's document is known by, where documents are told apart by a name. */
export const docKey = (noteId: string): string => `note:${noteId}`;

/**
 * Whether a body can be edited live here: it can once this device holds the
 * document, or when there is no text to lose. Text with no document yet was
 * written through the API; the server makes its document, and until that
 * arrives the text is shown as it is, since a document made from it here and
 * on another device would merge into two copies.
 */
export function editable(body: string, rows: Row[]): boolean {
	return rows.length > 0 || body.trim() === '';
}
