// Spaces: whose bible or notes a project or a series shows, and where what is
// written there goes; and the IDs of rows, theirs among them, that are worked
// out. Reading only: sync/pages.ts writes.
//
// The IDs of rows that are worked out from what the rows are, so that two
// devices making the same one offline make one: a project's or a series'
// bible, a template's field on a page, a word in a list. The server works
// them out the same way (server/internal/syncer/workedids.go) and refuses a
// row given another; shared/id-vectors.json holds both to the same answers.

import { hashId } from '../hashid';
import { pairId, type Entity, type Page, type SpaceKind, type Values } from './entities';
import type { Replica } from './replica.svelte';

/** The ID of a project's or a series' bible or notes. */
export function spaceId(ownerId: string, kind: SpaceKind): string {
	return pairId(ownerId, kind);
}

/** The ID of the link by which a project or a series uses a bible. */
export function spaceLinkId(space: string, ownerId: string): string {
	return pairId(space, ownerId);
}

/** The ID of a page's row for a template's field. A field of the page's own has one that is drawn. */
export function pageFieldId(pageId: string, fieldId: string): string {
	return pairId(pageId, fieldId);
}

/**
 * The ID of a word in a list: a person's (their user ID), a project's or a
 * series'. "Mara" and "mara" are two words. The library is part of it, since
 * a person has a list in each.
 */
export function wordId(libraryId: string, listId: string, word: string): string {
	return listId && word ? hashId(`word\n${libraryId}\n${listId}\n${word}`) : '';
}

/** The ID of a template that came with the library. */
export function builtInTemplateId(libraryId: string, key: string): string {
	return hashId(`page template\n${libraryId}\n${key}`);
}

type Text = (field: string) => string;

const WORKED_OUT: Partial<Record<Entity, (libraryId: string, v: Text) => string>> = {
	page_file: (_, v) => pairId(v('page_id'), v('file_id')),
	space: (_, v) => pairId(v('project_id') + v('series_id'), v('kind')),
	space_link: (_, v) => spaceLinkId(v('space_id'), v('project_id') + v('series_id')),
	page_field: (_, v) => pageFieldId(v('page_id'), v('field_id')),
	dictionary_word: (libraryId, v) =>
		wordId(libraryId, v('user_id') + v('project_id') + v('series_id'), v('word'))
};

/** The entities with rows whose ID is worked out. */
export const WORKED_OUT_ENTITIES = Object.keys(WORKED_OUT) as Entity[];

/** The ID a new row's fields make, or empty for one whose ID is drawn. */
export function workedOutId(entity: Entity, libraryId: string, fields: Values): string {
	const text: Text = (field) => {
		const value = fields[field];
		return typeof value === 'string' ? value : '';
	};
	return WORKED_OUT[entity]?.(libraryId, text) ?? '';
}

/** Whose a space is: a project, or a series. */
export interface Owner {
	kind: 'project' | 'series';
	id: string;
}

/** A space, which there may be no row of yet: it is made when first written in. */
export interface SpacePlace {
	id: string;
	kind: SpaceKind;
	owner: Owner;
}

/** A space as a project or a series shows it. */
export interface ShownSpace extends SpacePlace {
	/** Its own; that of the series it is in; or another's that it uses. */
	how: 'own' | 'series' | 'linked';
	/** In the trash: nothing can be written in it until it is restored. */
	trashed: boolean;
}

export const placeOf = (owner: Owner, kind: SpaceKind): SpacePlace => ({
	id: spaceId(owner.id, kind),
	kind,
	owner
});

/** Where a space is, by its ID: undefined for one this device does not have. */
export function placeById(replica: Replica, id: string): SpacePlace | undefined {
	const s = replica.space(id);
	const owner: Owner | null = s?.projectId
		? { kind: 'project', id: s.projectId }
		: s?.seriesId
			? { kind: 'series', id: s.seriesId }
			: null;
	return s && owner ? { id, kind: s.kind, owner } : undefined;
}

/** The space a page is in, or its pages moved to. */
export const placeOfPage = (replica: Replica, page: Pick<Page, 'spaceId'>) =>
	placeById(replica, replica.homeOf(page.spaceId));

/**
 * The bibles or the notes a project or a series shows. A project in a series
 * has its own first, however long the series' is, and then the series'. Its
 * own is left out only while its pages are on their way into the series'. A
 * bible is shown once, however many ways it is reached. A guest has no series
 * and no links, and so sees a project's own.
 */
export function spacesShown(replica: Replica, owner: Owner, kind: SpaceKind): ShownSpace[] {
	const out: ShownSpace[] = [];
	const add = (place: SpacePlace | undefined, how: ShownSpace['how']) => {
		if (!place || out.some((s) => s.id === place.id)) return;
		out.push({ ...place, how, trashed: !!replica.space(place.id)?.deletedAt });
	};
	const own = placeOf(owner, kind);
	const series =
		owner.kind === 'project'
			? replica.series(replica.anyProject(owner.id)?.seriesId ?? null)
			: undefined;
	const theirs = series && placeOf({ kind: 'series', id: series.id }, kind);
	if (!theirs || !replica.hasWaiting(own.id)) add(own, 'own');
	add(theirs, 'series');
	if (kind === 'notes') return out;
	for (const link of replica.spaceLinks()) {
		if (link.projectId !== owner.id && link.seriesId !== owner.id && link.seriesId !== series?.id)
			continue;
		if (!link.projectId && !link.seriesId) continue;
		const place = placeById(replica, replica.homeOf(link.spaceId));
		if (place && !replica.space(place.id)?.deletedAt) add(place, 'linked');
	}
	return out;
}

/** Where a page made while writing goes, with no one asked: the series' bible, for one in a series. */
export function bibleOf(replica: Replica, projectId: string): SpacePlace {
	const shown = spacesShown(replica, { kind: 'project', id: projectId }, 'bible');
	return shown.find((s) => s.how === 'series') ?? shown[0];
}

/**
 * How many others use a space that is in the trash: while it has pages, the
 * server keeps it for them past its 30 days (spaceHeld, syncer/trash.go).
 */
export function neededBy(replica: Replica, place: SpacePlace): { books: number; series: number } {
	const users = usersOf(replica, place.id).map((u) => u.owner);
	const books = new Set(users.filter((o) => o.kind === 'project').map((o) => o.id));
	if (place.owner.kind === 'series')
		for (const b of replica.seriesProjects(place.owner.id)) books.add(b.id);
	return { books: books.size, series: users.filter((o) => o.kind === 'series').length };
}

/** The projects and series that use a bible through a link, with the link of each. */
export function usersOf(replica: Replica, id: string): { linkId: string; owner: Owner }[] {
	return replica
		.spaceLinks()
		.filter((l) => replica.homeOf(l.spaceId) === id)
		.map((l) => ({
			linkId: l.id,
			owner: l.projectId
				? { kind: 'project', id: l.projectId }
				: { kind: 'series', id: l.seriesId ?? '' }
		}));
}
