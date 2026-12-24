// What a new day starts with, and whether a day has anything more than that. A template's
// text is put in as one fixed Yjs update, the same on every device, so that two that are
// apart put in the same thing and Yjs takes it once. Loaded with the page of daily
// notes: it brings the editor's code.
import * as Y from 'yjs';
import { arriving } from '../docs/arriving.svelte';
import { hashId } from '../hashid';
import { blocksOfText, noteSchema } from '../components/history/read';
import { writeText } from '../livetext/write';
import { saidIn, saysNothing } from '../sync/blankNotes';
import { docRows, fromBase64, putIn, toBase64 } from '../sync/docRows';
import { engine } from '../sync/engine.svelte';
import type { Note } from '../sync/entities';
import { FRAGMENT } from '../sync/liveBody';
import type { Row } from '../sync/replica.svelte';
import { waiting } from '../sync/waiting.svelte';
import { hasTag } from '../tags';

/**
 * Where the client IDs of such updates begin (ydoc.SeedClients): a window and the server
 * type under numbers of 32 bits, so that none of these is ever theirs.
 */
export const SEED_CLIENTS = 2 ** 32;

function written(markdown: string, client: number): Uint8Array | null {
	const blocks = blocksOfText(markdown);
	if (!blocks.length) return null;
	const doc = new Y.Doc();
	doc.clientID = client;
	const text = noteSchema().topNodeType.create(null, blocks);
	doc.transact(() => writeText(doc.getXmlFragment(FRAGMENT), text));
	return Y.encodeStateAsUpdate(doc);
}

const made = new Map<string, string | null>();
/** A template's text as the update it is put in as, for a row of the note, or null for none. */
export function seedOf(markdown: string): string | null {
	let seed = made.get(markdown);
	if (seed !== undefined) return seed;
	const first = written(markdown, 1);
	seed = null;
	if (first) {
		// 48 bits of what it says, so that another text is another client's.
		const own = parseInt(hashId(toBase64(first)).replaceAll('-', '').slice(0, 12), 16);
		seed = toBase64(written(markdown, SEED_CLIENTS + own)!);
	}
	made.set(markdown, seed);
	return seed;
}

/** Whether a row of a note is only a template's text, as it was put in. */
function isSeed(data: string): boolean {
	try {
		const { structs, ds } = Y.decodeUpdate(fromBase64(data));
		return (
			structs.length > 0 && !ds.clients.size && structs.every((s) => s.id.client >= SEED_CLIENTS)
		);
	} catch {
		return false;
	}
}

const docOf = (rows: Row[]): Y.Doc => {
	const doc = new Y.Doc();
	putIn(doc, docRows(rows), null);
	return doc;
};
const says = (doc: Y.Doc) => saidIn(doc.getXmlFragment(FRAGMENT));

/**
 * Whether a day has nothing in it but what its template gave, as far as this device knows.
 * Unlike a quick note's, its tags are something, but for the template's. The server
 * judges it the same way (untouchedDay), and has the last word.
 */
export function isUntouched(ws: string, note: Note): boolean {
	const replica = engine.replica(ws);
	if (!replica) return false;
	if (note.title.trim() || note.aliases.length || note.pictureId || note.lockedBy) return false;
	if (arriving(note.id) || waiting.on(note.id)) return false;
	const its = replica.get('note_template', note.templateId ?? '')?.values.tags;
	if (note.tags.some((t) => !hasTag(Array.isArray(its) ? (its as string[]) : [], t))) return false;
	const on = replica.rowsOnNote(note.id).filter((r) => r.values.deleted_at == null);
	const isGiven = (r: Row) => r.entity === 'note_field' && !!r.values.field_id && !r.values.value;
	if (on.some((r) => r.entity !== 'note_update' && !isGiven(r))) return false;
	if (replica.everyNote(note.subnotebookId).some((n) => n.parentId === note.id)) return false;
	const rows = on.filter((r) => r.entity === 'note_update');
	// Its text has not come yet.
	if (!rows.length) return !note.body.trim();
	const doc = docOf(rows);
	if (saysNothing(doc)) return true;
	const seeds = rows.filter((r) => isSeed(String(r.values.data)));
	return seeds.length > 0 && says(doc) === says(docOf(seeds));
}
