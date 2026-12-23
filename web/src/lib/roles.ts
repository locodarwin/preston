// The server's permission rules (internal/authz), mirrored so the UI can
// hide controls a role cannot use. The server still enforces every one.
import type { Role } from './api/client';

const rank: Record<Role, number> = { owner: 4, admin: 3, member: 2, guest: 1 };

export const canRename = (r: Role) => rank[r] >= rank.admin;
export const canDelete = (r: Role) => r === 'owner';
export const canViewMembers = (r: Role) => rank[r] >= rank.member;
export const canInvite = (r: Role) => rank[r] >= rank.admin;
/** Publishing, suggesting and unpublishing the notebook's themes. */
export const canPublishThemes = (r: Role) => rank[r] >= rank.admin;
/**
 * Making subnotebooks, ordering them, and changing the templates. A guest works on
 * what is in the subnotebooks shared with them.
 */
export const canOrganize = (r: Role) => rank[r] >= rank.member;
/** Deleting a comment someone else wrote. */
export const canDeleteOthersComments = (r: Role) => rank[r] >= rank.admin;
/** Giving guests subnotebooks, and taking them away. */
export const canShare = (r: Role) => rank[r] >= rank.admin;
/** Ending someone else's check-out of a file, which guards their unsaved work. */
export const canReleaseCheckouts = (r: Role) => rank[r] >= rank.admin;

/** Roles the actor may hand out in an invite. */
export function invitableRoles(actor: Role): Role[] {
	if (!canInvite(actor)) return [];
	return actor === 'owner' ? ['owner', 'admin', 'member', 'guest'] : ['admin', 'member', 'guest'];
}

/** Roles the actor may move a member with role `from` to; empty if none. */
export function assignableRoles(actor: Role, from: Role): Role[] {
	if (actor === 'owner') return ['owner', 'admin', 'member', 'guest'];
	if (actor === 'admin' && rank[from] < rank.admin) return ['admin', 'member', 'guest'];
	return [];
}

export function canRemove(actor: Role, target: Role): boolean {
	if (actor === 'owner') return true;
	return actor === 'admin' && rank[target] < rank.admin;
}

/** What someone is in a subnotebook, the least first. */
export const SUBNOTEBOOK_ROLES = ['reader', 'commenter', 'editor', 'owner'] as const;
export type SubnotebookRole = (typeof SUBNOTEBOOK_ROLES)[number];

/** Whether a role is at least another. Nobody is anything where they have none. */
export const isAtLeast = (role: SubnotebookRole | null, least: SubnotebookRole): boolean =>
	!!role && SUBNOTEBOOK_ROLES.indexOf(role) >= SUBNOTEBOOK_ROLES.indexOf(least);

/**
 * What someone is in a subnotebook (internal/authz/subnotebook.go): its owner; what
 * they were given in it themselves; and, unless it is private, what they are in
 * its notebook: a member edits, and an owner or admin has the owner's say. The
 * highest of those counts.
 */
export function roleInSubnotebook(
	subnotebook: { ownerId: string | null; private: boolean },
	who: { user: string | null; given: SubnotebookRole | null; notebook: Role | null }
): SubnotebookRole | null {
	if (who.user && subnotebook.ownerId === who.user) return 'owner';
	const through: SubnotebookRole | null =
		subnotebook.private || !who.notebook || who.notebook === 'guest'
			? null
			: who.notebook === 'member'
				? 'editor'
				: 'owner';
	if (!who.given || !through) return who.given ?? through;
	return isAtLeast(who.given, through) ? who.given : through;
}
