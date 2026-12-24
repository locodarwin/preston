// What uses a file: the one place that knows, for Files, its Used in, What takes up room and
// Tidy. A note uses the files that are attached to it, and any whose address, or that of one
// of its versions, is in its text, its fields or its comments. So do templates and the
// descriptions of subnotebooks. This device knows of what it has; of what is out of this
// person's sight, and what a note said before, the server does.
import { api, call, type Schemas } from '../api/client';
import { engine } from '../sync/engine.svelte';
import type { FileVersion, StoredFile } from '../sync/entities';

export type FileUses = Schemas['FileUses'];

/** The rows here whose text names a file, or a version of it. */
function namers(ws: string, fileId: string) {
	const replica = engine.replica(ws);
	if (!replica) return [];
	return [fileId, ...replica.fileVersionIds(fileId)].flatMap((id) => replica.namingFile(id));
}

/** The notes that use a file, of those on this device and not in the trash. */
export function notesUsing(ws: string, fileId: string): string[] {
	const replica = engine.replica(ws);
	if (!replica) return [];
	const out = new Set(replica.fileLinks(fileId).map((l) => l.id));
	for (const r of namers(ws, fileId)) {
		const id = r.entity === 'note' ? r.id : r.values.note_id;
		if (typeof id === 'string' && r.values.deleted_at == null && replica.isLive(id)) out.add(id);
	}
	return [...out];
}

/** Whether anything here uses a file: also a note in the trash, a template, or a field taken off a note. */
export const isUsedHere = (ws: string, fileId: string): boolean =>
	!!engine.replica(ws)?.isAttached(fileId) || namers(ws, fileId).length > 0;

/** How long the server may take: whoever pressed Delete is waiting. */
const SOON = 4_000;

/** What the server says is used, once it has what was written here, or null when it can't be asked. */
export async function askUses(ws: string, within = SOON): Promise<FileUses | null> {
	const late = new Promise<null>((ok) => setTimeout(() => ok(null), within));
	const answer = async () => {
		await engine.flush();
		return call(
			api.GET('/notebooks/{notebookId}/file-uses', { params: { path: { notebookId: ws } } })
		);
	};
	return Promise.race([answer().catch(() => null), late]);
}

/** What is to be asked about before it goes. */
export interface InUse {
	/** Those that are used, each with how many notes here do. */
	used: { name: string; notes: number }[];
	/** How many are to go. */
	of: number;
	what: 'file' | 'version';
	/** Whether the server was asked. */
	isKnown: boolean;
}

/** What is used of files that are about to go to the trash, as of now; null when nothing is. */
export async function filesInUse(ws: string, files: StoredFile[]): Promise<InUse | null> {
	if (!files.length) return null;
	const said = await askUses(ws);
	const there = new Set(said?.files);
	const used = files
		.filter((f) => there.has(f.id) || isUsedHere(ws, f.id))
		.map((f) => ({ name: f.name, notes: notesUsing(ws, f.id).length }));
	if (said && !used.length) return null;
	return { used, of: files.length, what: 'file', isKnown: !!said };
}

/** The same for versions: one is used where its own address is. */
export async function versionsInUse(
	ws: string,
	versions: Pick<FileVersion, 'id' | 'number'>[]
): Promise<InUse | null> {
	if (!versions.length) return null;
	const said = await askUses(ws);
	const there = new Set(said?.versions);
	const used = versions
		.filter((v) => there.has(v.id) || engine.replica(ws)?.namingFile(v.id).length)
		.map((v) => ({ name: `Version ${v.number}`, notes: 0 }));
	if (said && !used.length) return null;
	return { used, of: versions.length, what: 'version', isKnown: !!said };
}
