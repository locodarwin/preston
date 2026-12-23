// What pages and the bibles and notes they are in are called, and their
// addresses. A link in text is /pages?page=<id>, whatever the page is in: a
// page moves from a book to its series, and the link goes on working. That
// address (routes/(app)/pages) finds the page and goes where it is.
import { resolve } from '$app/paths';
import type { Page, SpaceKind } from './sync/entities';
import type { Replica } from './sync/replica.svelte';
import {
	placeOfPage,
	spacesShown,
	usersOf,
	type Owner,
	type ShownSpace,
	type SpacePlace
} from './sync/spaces';

/** A page's address for a link: it finds the page wherever that is. */
export const pageHref = (page: { id: string }): string =>
	`${resolve('/(app)/pages')}?page=${page.id}`;

/** The bible or notes of a project or a series, at a page of it if one is given. */
export function spaceHref(owner: Owner, kind: SpaceKind, pageId?: string): string {
	const base =
		owner.kind === 'project'
			? resolve('/(app)/projects/[id]', { id: owner.id })
			: resolve('/(app)/series/[id]', { id: owner.id });
	return `${base}?tab=${kind}${pageId ? `&page=${pageId}` : ''}`;
}

/**
 * Where a page is shown now: in the project or series the person comes from,
 * if that shows the bible it is in, and otherwise in the one it belongs to.
 * Null for a page this device does not have.
 */
export function pageAddress(replica: Replica, pageId: string, from?: Owner | null): string | null {
	const page = replica.page(pageId);
	const place = page && placeOfPage(replica, page);
	if (!place) return null;
	const here = from && spacesShown(replica, from, place.kind).some((s) => s.id === place.id);
	return spaceHref(here ? from : place.owner, place.kind, pageId);
}

/** What a page is called. */
export const pageTitle = (page: Pick<Page, 'title'>): string => page.title.trim() || 'Untitled';

/** The name of a project or a series, one in the trash too. */
export function ownerName(replica: Replica, owner: Owner): string {
	const it = owner.kind === 'project' ? replica.anyProject(owner.id) : replica.anySeries(owner.id);
	return it?.name || (owner.kind === 'project' ? 'A project' : 'A series');
}

/** What a kind of space is called where it belongs: a bible is a "Project compendium" or a "Series compendium". */
export function kindName(kind: SpaceKind, owner: Owner['kind']): string {
	if (kind === 'bible') return owner === 'series' ? 'Series compendium' : 'Project compendium';
	return owner === 'series' ? 'Series notes' : 'Notes';
}

/** What a space is called: the name it was given, or what it is. */
export function spaceName(
	replica: Replica,
	place: SpacePlace & { how?: 'own' | 'series' | 'linked' }
): string {
	const given = replica.space(place.id)?.name.trim();
	if (given) return given;
	const kind = kindName(place.kind, place.owner.kind);
	return place.how === 'linked' ? `${ownerName(replica, place.owner)}: ${kind}` : kind;
}

/** Who uses a bible, in a few words: "Only in Low Water", or "Shared by all 3 books". */
export function usedIn(replica: Replica, space: ShownSpace): string {
	if (space.how === 'linked') return 'Used here too';
	if (space.owner.kind === 'series') {
		const n = replica.seriesProjects(space.owner.id).length;
		return n > 2 ? `Shared by all ${n} books` : 'Shared by every book';
	}
	const others = usersOf(replica, space.id)
		.map((u) => u.owner)
		.filter((o) => (o.kind === 'project' ? replica.project(o.id) : replica.series(o.id)));
	if (!others.length) return `Only in ${ownerName(replica, space.owner)}`;
	return `Shared with ${others.length === 1 ? ownerName(replica, others[0]) : `${others.length} others`}`;
}

/** Where a page is, beside its title in a list: "Low Water, Project compendium". */
export function whereIs(replica: Replica, page: Pick<Page, 'spaceId'>): string {
	const place = placeOfPage(replica, page);
	return place ? `${ownerName(replica, place.owner)}, ${spaceName(replica, place)}` : '';
}
