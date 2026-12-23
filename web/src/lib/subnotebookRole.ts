// What the person signed in is in a subnotebook here, and so what the app offers
// them. The rules are the server's, which holds everyone to them. Reactive.
import { isAtLeast, roleInSubnotebook, type SubnotebookRole } from './roles';
import { session } from './session.svelte';
import { engine } from './sync/engine.svelte';

/** Their role in a subnotebook, or in their own Unfiled when it is null; null for a subnotebook not on this device. */
export function roleIn(ws: string, subnotebookId: string | null): SubnotebookRole | null {
	if (subnotebookId === null) return 'owner';
	const subnotebook = engine.replica(ws)?.anySubnotebook(subnotebookId);
	if (!subnotebook) return null;
	return roleInSubnotebook(subnotebook, {
		user: engine.user ?? session.user?.id ?? null,
		given: engine.givenIn(ws, subnotebookId) ?? null,
		notebook: session.notebooks.find((l) => l.id === ws)?.role ?? null
	});
}

/** Changing the notes and files in it and its own name and color, archiving it, and seeing its history. */
export const mayEdit = (ws: string, subnotebookId: string | null) =>
	isAtLeast(roleIn(ws, subnotebookId), 'editor');
/** Writing comments. */
export const mayComment = (ws: string, subnotebookId: string | null) =>
	isAtLeast(roleIn(ws, subnotebookId), 'commenter');
/** Deleting it, saying who is in it, moving it to another notebook, and deleting others' comments. */
export const mayRun = (ws: string, subnotebookId: string | null) =>
	isAtLeast(roleIn(ws, subnotebookId), 'owner');

/**
 * Whether anyone else may see a subnotebook, so that moving a note out of it to
 * one's own Unfiled takes the note from them. Who was let into a private one
 * only the server knows, so there it counts as yes.
 */
export function othersSee(ws: string, subnotebookId: string | null): boolean {
	const notebook = session.notebooks.find((l) => l.id === ws);
	return subnotebookId !== null && !session.local && !!notebook && !notebook.isPersonal;
}
