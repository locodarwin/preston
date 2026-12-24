// Preston's own export and import: the server makes and reads the files (server/internal/syncer/exchange.go).
import { ApiError, api, call, type Schemas } from '../api/client';
import { NEEDS_CONNECTION } from '../part';
import type { Exporting } from '../ui.svelte';
import { onServer } from './onServer';

export type ImportLook = Schemas['ImportLook'];
export type ImportInto = Schemas['ImportInto'];

/** The address of an export. */
export function exportHref(what: Exporting, history: boolean): string {
	const q = new URLSearchParams();
	if (what.subnotebookId) q.set('subnotebook', what.subnotebookId);
	for (const id of what.noteIds ?? []) q.append('note', id);
	if (history) q.set('history', 'true');
	const asked = q.toString();
	return `/api/v1/notebooks/${what.ws}/export${asked ? `?${asked}` : ''}`;
}

/** Has the browser save an export, with what was written on this device in it. */
export async function saveExport(what: Exporting, history: boolean) {
	await onServer(what.ws, async () => {});
	const a = document.createElement('a');
	a.href = exportHref(what, history);
	a.download = '';
	a.click();
}

/** Sends a file to be imported, telling how far it is, and hears what an import would make. */
export function sendImport(
	ws: string,
	file: Blob,
	subnotebookId: string,
	{ signal, onProgress }: { signal: AbortSignal; onProgress: (fraction: number) => void }
): Promise<Schemas['StartedImport']> {
	const form = new FormData();
	if (subnotebookId) form.append('subnotebook', subnotebookId);
	form.append('file', file, 'import.zip');
	return new Promise((ok, fail) => {
		signal.throwIfAborted();
		const xhr = new XMLHttpRequest();
		xhr.open('POST', `/api/v1/notebooks/${ws}/imports`);
		xhr.upload.onprogress = (e) => {
			if (e.lengthComputable) onProgress(e.loaded / e.total);
		};
		xhr.onload = () => {
			let body: Partial<Schemas['StartedImport'] & Schemas['Error']> = {};
			try {
				body = JSON.parse(xhr.responseText);
			} catch {
				// Not JSON: a proxy's page, say.
			}
			if (xhr.status === 201 && body.id) return ok(body as Schemas['StartedImport']);
			const large = xhr.status === 413 && !body.message;
			const message = large ? 'This file is larger than the server takes.' : body.message;
			fail(new ApiError(body.error ?? 'failed', message ?? 'The upload failed.', xhr.status));
		};
		xhr.onerror = () => fail(new Error(NEEDS_CONNECTION));
		xhr.onabort = () => fail(signal.reason);
		signal.addEventListener('abort', () => xhr.abort());
		xhr.send(form);
	});
}

const at = (ws: string, id: string) => ({
	params: { path: { notebookId: ws, importId: id } }
});

export const lookAt = (ws: string, id: string, into: ImportInto): Promise<ImportLook> =>
	call(api.POST('/notebooks/{notebookId}/imports/{importId}/look', { ...at(ws, id), body: into }));

export const makeImport = (ws: string, id: string, into: ImportInto) =>
	onServer(ws, () =>
		call(api.POST('/notebooks/{notebookId}/imports/{importId}', { ...at(ws, id), body: into }))
	);

export const undoImport = (ws: string, id: string) =>
	onServer(ws, async () => {
		await call(api.POST('/notebooks/{notebookId}/imports/{importId}/undo', at(ws, id)));
	});

/** Lets go of a file that is not imported after all. If that can't be said, the server does in a day. */
export const dropImport = (ws: string, id: string) =>
	void call(api.DELETE('/notebooks/{notebookId}/imports/{importId}', at(ws, id))).catch(() => {});
