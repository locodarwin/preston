// What someone is in a book, and what that lets them do with its drafts. The
// rules are the server's (authz/book.go), which holds everyone to them; here
// they say what to show.
import { session } from '../session.svelte';
import { engine } from '../sync/engine.svelte';
import type { BookRole } from './types';

const RANK: Record<BookRole, number> = {
	reader: 1,
	commenter: 2,
	editor: 3,
	co_author: 4,
	owner: 5
};

/** What this person is in a book; null for a book that is not on this device. Reactive. */
export function bookRole(ws: string, projectId: string): BookRole | null {
	const row = engine.replica(ws)?.get('project', projectId);
	if (!row) return null;
	const me = session.user?.id;
	if (me && row.values.owner_id === me) return 'owner';
	const given = engine.givenIn(ws, projectId) ?? null;
	// In a private book the library's roles count for nothing.
	if (row.values.private === true) return given;
	const role = session.libraries.find((l) => l.id === ws)?.role;
	const through: BookRole | null =
		role === 'owner' || role === 'admin' ? 'owner' : role === 'member' ? 'co_author' : null;
	if (!given || !through) return given ?? through;
	return RANK[given] > RANK[through] ? given : through;
}

const atLeast = (ws: string, projectId: string, least: BookRole): boolean => {
	const role = bookRole(ws, projectId);
	return !!role && RANK[role] >= RANK[least];
};

/** Seeing the book's drafts at all. */
export const mayReadDrafts = (ws: string, projectId: string) => atLeast(ws, projectId, 'editor');
/** Making drafts, naming them, and putting back what is in one. */
export const mayMakeDrafts = (ws: string, projectId: string) => atLeast(ws, projectId, 'co_author');
/** Putting a draft in the trash, and taking it out. */
export const mayDeleteDrafts = (ws: string, projectId: string) => atLeast(ws, projectId, 'owner');
