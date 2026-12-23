// Writes a text into a section's live document from outside the editor: only
// the paragraphs that differ are replaced, so what someone else is typing in
// the others stays theirs. Loaded only for that: it brings the editor's code.
import type { Node as PNode } from '@tiptap/pm/model';
import * as Y from 'yjs';
import { compare, restoring } from '../components/history/compare';
import { blocksToPut, bookSchema } from '../components/history/read';
import { writeSection } from '../manuscript/write';
import { blocksOf, readBlock } from '../manuscript/ytext';
import { FROM_ROWS } from '../sync/book/sectionDoc';
import { docRows, putIn } from '../sync/docRows';
import { replicaOf } from '../sync/data';
import { toBase64 } from '../sync/docs';
import { engine } from '../sync/engine.svelte';
import { FRAGMENT } from '../sync/liveBody';
import { saveTyping } from '../sync/openBooks.svelte';
import { uuid } from '../uuid';

const PUT = Symbol('put back');

/** Brings a document up to the section's rows. */
function takeRows(doc: Y.Doc, ws: string, sectionId: string) {
	putIn(doc, docRows(replicaOf(ws).sectionUpdates(sectionId)), FROM_ROWS);
}

/**
 * What a change to a document added to it, saved as a row of the section's. It
 * is no typing, so the section's history has the text as it was until now.
 */
async function save(ws: string, sectionId: string, doc: Y.Doc, change: () => void) {
	const made: Uint8Array[] = [];
	const heard = (update: Uint8Array) => void made.push(update);
	doc.on('update', heard);
	change();
	doc.off('update', heard);
	if (!made.length) return false;
	const data = toBase64(made.length > 1 ? Y.mergeUpdates(made) : made[0]);
	await engine.mutate(
		ws,
		'section_update',
		uuid(),
		{ section_id: sectionId, data, deleted_at: null },
		{ undoable: false, restore: true }
	);
	return true;
}

/**
 * Makes a section's text what it is given. Returns what takes exactly that
 * back, whatever was typed since, or null when there was nothing to change.
 * It throws, and changes nothing, where words of the text would be missing.
 */
export async function putText(
	ws: string,
	sectionId: string,
	markdown: string
): Promise<(() => Promise<boolean>) | null> {
	const replica = replicaOf(ws);
	const { body } = replica.section(sectionId)!;
	if (!replica.sectionUpdates(sectionId).length && body.trim()) {
		// Written without a document, which the server makes: it takes the text too.
		if (body === markdown) return null;
		const put = (text: string) =>
			engine.mutate(ws, 'section', sectionId, { body: text }, { undoable: false });
		await put(markdown);
		return async () => {
			await put(body);
			return true;
		};
	}
	const schema = bookSchema();
	const then = blocksToPut(markdown, schema);
	const doc = new Y.Doc();
	takeRows(doc, ws, sectionId);
	const frag = doc.getXmlFragment(FRAGMENT);
	const now = blocksOf(frag).flatMap((el) => readBlock(el, schema));
	const edits = restoring(compare(then, now).rows, then);
	const history = new Y.UndoManager(frag, { trackedOrigins: new Set([PUT]) });
	const changed = await save(ws, sectionId, doc, () =>
		doc.transact(() => {
			const blocks: PNode[] = [...now];
			// From the last, a run at a time, so that every block between two of
			// them stays the very same one in the document.
			for (const { from, to, blocks: put } of [...edits].reverse()) {
				blocks.splice(from, to - from, ...put);
				const all = blocks.length ? [...blocks] : [schema.nodes.paragraph.create()];
				writeSection(frag, new Map(), schema.nodes.section.create(null, all));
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
		takeRows(doc, ws, sectionId);
		const did = await save(ws, sectionId, doc, () => void history.undo());
		doc.destroy();
		return did;
	};
}
