// What takes up room in a notebook's Files, of what this person may delete.
import { isUsedHere, type FileUses } from '../files/uses';
import { session } from '../session.svelte';
import { mayEdit } from '../subnotebookRole';
import { engine } from '../sync/engine.svelte';
import type { FileVersion, StoredFile } from '../sync/entities';
import { deleteItems, deleteVersion } from '../sync/files';

export interface Taking {
	file: StoredFile;
	/** The versions that would go: all of a file's, or its old ones. */
	versions: FileVersion[];
	/** What they hold together. */
	size: number;
}

const sum = (versions: FileVersion[]) => versions.reduce((n, v) => n + v.size, 0);
export const sizeOf = (list: Taking[]) => list.reduce((n, t) => n + t.size, 0);
const largest = (list: Taking[]) =>
	list.filter((t) => t.versions.length).sort((a, b) => b.size - a.size);

/** Whether the server would let this person delete a file or its versions. */
function mayDelete(ws: string, f: StoredFile): boolean {
	const me = engine.user ?? session.user?.id;
	return mayEdit(ws, f.subnotebookId) && (!f.checkedOutBy || f.checkedOutBy === me);
}

/** The files, the one that holds the most first, each with all its versions. */
export function largestFiles(ws: string): Taking[] {
	const replica = engine.replica(ws);
	if (!replica) return [];
	return largest(
		replica
			.allFiles()
			.filter((f) => mayDelete(ws, f))
			.map((file) => {
				const versions = replica.fileVersions(file.id);
				return { file, versions, size: sum(versions) };
			})
	);
}

/** Those of them that nothing uses, by what the server said is used and by what is here. */
export const unusedFiles = (ws: string, all: Taking[], uses: FileUses): Taking[] => {
	const used = new Set(uses.files);
	return all.filter((t) => !used.has(t.file.id) && !isUsedHere(ws, t.file.id));
};

/** The files with old versions, with only those. */
export function oldVersions(all: Taking[]): Taking[] {
	return largest(
		all.map(({ file, versions }) => {
			const old = versions.slice(1);
			return { file, versions: old, size: sum(old) };
		})
	);
}

/** Moves files to the trash as one step. */
export const dropFiles = (ws: string, list: Taking[]) =>
	engine.track(() =>
		deleteItems(
			ws,
			list.map((t) => ({ kind: 'file' as const, id: t.file.id }))
		)
	);

/** Deletes the old versions as one step. One that became a file's newest since stays. */
export const dropVersions = (ws: string, list: Taking[]) =>
	engine.track(() =>
		engine.group(async () => {
			for (const t of list) {
				const newest = engine.replica(ws)?.fileVersions(t.file.id)[0]?.id;
				for (const v of t.versions) if (v.id !== newest) await deleteVersion(ws, v.id);
			}
		})
	);
