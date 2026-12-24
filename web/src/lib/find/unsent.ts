// The text of a note as its live document has it. The server writes a note's text
// from that, so until it has, what was typed is only there. Loaded only when
// there is such a note.
import { yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import type { JSONContent } from '@tiptap/core';
import * as Y from 'yjs';
import { serverMarkdown } from '../docs/writeMarkdown';
import { docRows, putIn } from '../sync/docRows';
import { FRAGMENT } from '../sync/liveBody';
import type { Row } from '../sync/replica.svelte';

/** A document, as the server writes it, from its rows. */
export function textOfRows(rows: Row[]): string {
	const doc = new Y.Doc();
	try {
		putIn(doc, docRows(rows), null);
		return serverMarkdown(
			yXmlFragmentToProsemirrorJSON(doc.getXmlFragment(FRAGMENT)) as JSONContent
		);
	} finally {
		doc.destroy();
	}
}
