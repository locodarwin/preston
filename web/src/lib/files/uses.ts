// What uses a file: the one place that knows, for Files, its Used in, What takes up room and
// Tidy. A note uses the files that are attached to it, and any whose address, or that of one
// of its versions, is in its text, its fields or its comments. So do templates and the
// descriptions of subnotebooks. This device knows of what it has; of what is out of this
// person's sight, and what a note said before, the server does.
import { untrack } from 'svelte';
import { api, call, type Schemas } from '../api/client';
import { engine } from '../sync/engine.svelte';
import type { Entity, FileVersion, StoredFile } from '../sync/entities';
import type { Replica, Row } from '../sync/replica.svelte';

export type FileUses = Schemas['FileUses'];

/** Where the text of each entity is that a person can put a file's address in. */
const TEXTS: Partial<Record<Entity, string>> = {
	note: 'body',
	note_field: 'value',
	note_comment: 'body',
	note_template: 'body',
	subnotebook: 'description'
};

/** The IDs of the files, and of the versions of files, that a text has the address of. */
function filesIn(text: string): Set<string> {
	const found = text.matchAll(/(?:[?&](?:amp;)?file=|\/file-versions\/)([0-9a-f-]{36})/gi);
	return new Set(Array.from(found, (m) => m[1]!.toLowerCase()));
}

interface Known {
	at: number;
	/** The rows with the address of a file, or of a version of one, in their text, deleted ones too. */
	naming: Map<string, Row[]>;
	/** Every version a file ever had here, those deleted too. */
	versions: Map<string, string[]>;
	/** The files that are attached to a note, one in the trash too. */
	attached: Set<string>;
}
const known = new WeakMap<Replica, Known>();

/** What this device knows of what uses files, gone through once for each change of its rows. */
function read(replica: Replica): Known {
	const at = replica.changes;
	const was = known.get(replica);
	if (was?.at === at) return was;
	const now: Known = { at, naming: new Map(), versions: new Map(), attached: new Set() };
	const put = <T>(to: Map<string, T[]>, id: string, one: T) => {
		const all = to.get(id);
		if (all) all.push(one);
		else to.set(id, [one]);
	};
	untrack(() => {
		for (const r of replica.rows.values()) {
			const v = r.values;
			if (r.entity === 'file_version') put(now.versions, String(v.file_id), r.id);
			else if (r.entity === 'note_file' && v.deleted_at == null)
				now.attached.add(String(v.file_id));
			const text = v[TEXTS[r.entity] ?? ''];
			if (typeof text !== 'string' || !text.includes('file')) continue;
			for (const id of filesIn(text)) put(now.naming, id, r);
		}
	});
	known.set(replica, now);
	return now;
}

/** The rows here whose text names a file, or a version of it. */
function namers(ws: string, fileId: string): Row[] {
	const replica = engine.replica(ws);
	if (!replica) return [];
	const { naming, versions } = read(replica);
	return [fileId, ...(versions.get(fileId) ?? [])].flatMap((id) => naming.get(id) ?? []);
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
export function isUsedHere(ws: string, fileId: string): boolean {
	const replica = engine.replica(ws);
	return !!replica && (read(replica).attached.has(fileId) || namers(ws, fileId).length > 0);
}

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
		.filter((v) => there.has(v.id) || namers(ws, v.id).length)
		.map((v) => ({ name: `Version ${v.number}`, notes: 0 }));
	if (said && !used.length) return null;
	return { used, of: versions.length, what: 'version', isKnown: !!said };
}
