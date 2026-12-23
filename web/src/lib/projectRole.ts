// What the person signed in is in a project here, and so what the app offers
// them. The rules are the server's, which holds everyone to them. Reactive.
import { isAtLeast, roleInProject, type ProjectRole } from './roles';
import { session } from './session.svelte';
import { engine } from './sync/engine.svelte';

/** Their role in a project, or in their own Unfiled when it is null; null for a project not on this device. */
export function roleIn(ws: string, projectId: string | null): ProjectRole | null {
	if (projectId === null) return 'owner';
	const project = engine.replica(ws)?.anyProject(projectId);
	if (!project) return null;
	return roleInProject(project, {
		user: engine.user ?? session.user?.id ?? null,
		given: engine.givenIn(ws, projectId) ?? null,
		library: session.libraries.find((l) => l.id === ws)?.role ?? null
	});
}

/** Changing the pages and files in it and its own name and color, archiving it, and seeing its history. */
export const mayEdit = (ws: string, projectId: string | null) =>
	isAtLeast(roleIn(ws, projectId), 'editor');
/** Writing comments. */
export const mayComment = (ws: string, projectId: string | null) =>
	isAtLeast(roleIn(ws, projectId), 'commenter');
/** Deleting it, saying who is in it, moving it to another library, and deleting others' comments. */
export const mayRun = (ws: string, projectId: string | null) =>
	isAtLeast(roleIn(ws, projectId), 'owner');

/**
 * Whether anyone else may see a project, so that moving a page out of it to
 * one's own Unfiled takes the page from them. Who was let into a private one
 * only the server knows, so there it counts as yes.
 */
export function othersSee(ws: string, projectId: string | null): boolean {
	const library = session.libraries.find((l) => l.id === ws);
	return projectId !== null && !session.local && !!library && !library.isPersonal;
}
