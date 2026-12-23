// What an editor needs to know of live documents before it loads Yjs
// (docs.ts), which it loads only when a section or page opens.
import type { Row } from './replica.svelte';

/** The fragment y-tiptap keeps a document under. */
export const FRAGMENT = 'default';

/** What has a live document. */
export type DocKind = 'section' | 'page';

/** The entity of a document's rows, and the field naming what they belong to. */
export const ROWS = {
	section: { entity: 'section_update', field: 'section_id' },
	page: { entity: 'page_update', field: 'page_id' }
} as const;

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
