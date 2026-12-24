// Naming a version of a note, or the note as it is now: the server does it, on what it has,
// so what was typed here goes there first.
import { api, call, type Schemas } from '../../api/client';
import { onServer } from '../../sync/onServer';

export type Version = Schemas['NoteVersion'];

/** How long a name may be. */
export const LONGEST_NAME = 100;

/** Names a version, or the note's text as it is now where none is given. Empty takes a name off. */
export function nameVersion(
	ws: string,
	noteId: string,
	version: string | null,
	name: string
): Promise<Version> {
	const path = { notebookId: ws, noteId };
	if (version)
		return call(
			api.PATCH('/notebooks/{notebookId}/notes/{noteId}/versions/{noteVersionId}', {
				params: { path: { ...path, noteVersionId: version } },
				body: { name }
			})
		);
	return onServer(ws, () =>
		call(
			api.POST('/notebooks/{notebookId}/notes/{noteId}/versions', {
				params: { path },
				body: { name }
			})
		)
	);
}
