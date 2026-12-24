// What the server alone can tell of a notebook: what is gone for good, what is empty in
// its history too, and which files no note uses, those out of this person's sight included.
import { api, call, type Schemas } from '../api/client';
import { engine } from '../sync/engine.svelte';

export type Untidy = Schemas['Untidy'];

/** Asks it, once it has what was changed here. Fails without a connection. */
export async function untidy(ws: string): Promise<Untidy> {
	await engine.flush();
	return call(api.GET('/notebooks/{notebookId}/untidy', { params: { path: { notebookId: ws } } }));
}
