// What pages and the places they are in are called, and their addresses. A link
// in text is /pages?page=<id>, wherever the page is: it moves from Unfiled to a
// project, or from one project to another, and the link goes on working. That
// address (routes/(app)/pages) finds the page and goes where it is.
import { resolve } from '$app/paths';
import { shownName } from './noteName';
import type { Page } from './sync/entities';
import type { Replica } from './sync/replica.svelte';

/** What the place of a page in no project is called. */
export const UNFILED = 'Unfiled';

/** A page's address for a link: it finds the page wherever that is. */
export const pageHref = (page: { id: string }): string =>
	`${resolve('/(app)/pages')}?page=${page.id}`;

/** The pages of a project, or of Unfiled when it is null, at one of them if one is given. */
export function placeHref(projectId: string | null, pageId?: string | null): string {
	const base =
		projectId === null
			? resolve('/(app)/unfiled')
			: resolve('/(app)/projects/[id]', { id: projectId });
	return pageId ? `${base}?page=${pageId}` : base;
}

/** Where a page is shown now, or null for a page this device does not have. */
export function pageAddress(replica: Replica, pageId: string): string | null {
	const page = replica.page(pageId);
	return page ? placeHref(page.projectId, pageId) : null;
}

/** What a page is called: its title, or the first line of its text. */
export const pageTitle = (page: Pick<Page, 'title' | 'body'>): string => shownName(page);

/** What a page's place is called: a project's name, one in the trash too, or Unfiled. */
export function placeName(replica: Replica, projectId: string | null): string {
	if (projectId === null) return UNFILED;
	return replica.anyProject(projectId)?.name || 'A subnotebook';
}

/** Where a page is, beside its name in a list. */
export const whereIs = (replica: Replica, page: Pick<Page, 'projectId'>): string =>
	placeName(replica, page.projectId);
