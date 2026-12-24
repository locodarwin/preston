// Writes a text into a note's live document from outside the editor: only the
// paragraphs that differ are replaced, so what someone else is typing in the
// others stays theirs. Loaded only for that: it brings the editor's code.
import type { Node as PNode } from '@tiptap/pm/model';
import * as Y from 'yjs';
import { ApiError } from '../../api/client';
import { replicaOf } from '../../sync/data';
import { docRows, putIn } from '../../sync/docRows';
import { toBase64 } from '../../sync/docs';
import { engine } from '../../sync/engine.svelte';
import { editable, FRAGMENT } from '../../sync/liveBody';
import { saveTyping } from '../../sync/openTexts';
import { undoOf } from '../../docs/undo';
import { uuid } from '../../uuid';
import { compare, restoring, type Row } from './compare';
import { blocksToPut, noteSchema } from './read';
import { writeText } from '../../livetext/write';
import { readText } from '../../livetext/ytext';

const PUT = Symbol('put back');
const FROM_ROWS = Symbol('rows');

export const NOT_READY = 'This note can be restored once this device has synced.';

/** Brings a document up to the note's rows. */
function takeRows(doc: Y.Doc, ws: string, noteId: string) {
	putIn(doc, docRows(replicaOf(ws).noteUpdates(noteId)), FROM_ROWS);
}

/**
 * What a change to a document added to it, saved as a row of the note's. It is
 * no typing, so the note's history has the text as it was until now.
 */
async function save(ws: string, noteId: string, doc: Y.Doc, change: () => void) {
	const made: Uint8Array[] = [];
	const heard = (update: Uint8Array) => void made.push(update);
	doc.on('update', heard);
	change();
	doc.off('update', heard);
	if (!made.length) return false;
	const data = toBase64(made.length > 1 ? Y.mergeUpdates(made) : made[0]);
	await engine.mutate(
		ws,
		'note_update',
		uuid(),
		{ note_id: noteId, data, deleted_at: null },
		{ undoable: false, restore: true }
	);
	return true;
}

/**
 * Makes a note's text what it is given, or only what `only` picks of the rows
 * they differ in. Returns what takes exactly that back, whatever was typed
 * since, or null when there was nothing to change. It throws, and changes
 * nothing, where words of the text would be missing.
 */
export async function putText(
	ws: string,
	noteId: string,
	markdown: string,
	only: (rows: Row[], now: PNode[]) => Row[] = (rows) => rows
): Promise<(() => Promise<boolean>) | null> {
	saveTyping();
	const schema = noteSchema();
	const then = blocksToPut(markdown, schema);
	const replica = replicaOf(ws);
	const rows = replica.noteUpdates(noteId);
	if (!editable(replica.note(noteId)?.body ?? '', rows))
		throw new ApiError('not_ready', NOT_READY, 0);
	const doc = new Y.Doc();
	takeRows(doc, ws, noteId);
	const frag = doc.getXmlFragment(FRAGMENT);
	const now = readText(frag, schema);
	const edits = restoring(only(compare(then, now).rows, now), then);
	const history = undoOf(frag, { trackedOrigins: new Set([PUT]) });
	const changed = await save(ws, noteId, doc, () =>
		doc.transact(() => {
			const blocks: PNode[] = [...now];
			// From the last, a run at a time, so that every block between two of
			// them stays the very same one in the document.
			for (const { from, to, blocks: put } of [...edits].reverse()) {
				blocks.splice(from, to - from, ...put);
				const all = blocks.length ? [...blocks] : [schema.nodes.paragraph.create()];
				writeText(frag, schema.topNodeType.create(null, all));
			}
		}, PUT)
	);
	if (!changed) {
		doc.destroy();
		return null;
	}
	let undone = false;
	return async () => {
		if (undone) return false;
		undone = true;
		saveTyping();
		takeRows(doc, ws, noteId);
		const did = await save(ws, noteId, doc, () => void history.undo());
		doc.destroy();
		return did;
	};
}
