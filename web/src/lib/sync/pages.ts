// What the app can do with the pages of bibles and notes: made, from a
// template or blank, moved, locked, deleted and brought back; their fields,
// other names and pictures; the templates; and who uses a bible. Apart from
// data.ts, so what never shows a page never loads it. spaces.ts says which
// space is whose.
import { under } from '../book/tree';
import { PALETTE } from '../theme/palette';
import { session } from '../session.svelte';
import { uuid } from '../uuid';
import { comeBack, keyAfter, keyIn, replicaOf, setDeleted } from './data';
import { engine } from './engine.svelte';
import type { FieldKind, Page, PageTemplate, SpaceKind, TemplateField, Values } from './entities';
import { pageFieldId, placeOf, spaceLinkId, type Owner, type SpacePlace } from './spaces';

const now = () => new Date().toISOString();

const ownerFields = (owner: Owner): Values => ({
	project_id: owner.kind === 'project' ? owner.id : null,
	series_id: owner.kind === 'series' ? owner.id : null
});

/**
 * Makes a space that nobody has written in yet. Any other device that does the
 * same makes the same row. Not a step to undo: an empty bible is no different
 * from none.
 */
function ensureSpace(ws: string, place: SpacePlace): Promise<void> {
	if (replicaOf(ws).get('space', place.id)) return Promise.resolve();
	return engine.mutate(
		ws,
		'space',
		place.id,
		{ kind: place.kind, ...ownerFields(place.owner), deleted_at: null },
		{ undoable: false }
	);
}

/**
 * Makes a space ready for a page put in it by name. A project whose pages all
 * went to its series has no more of them there to follow, and starts afresh
 * with this one: it would go to the series too otherwise.
 */
async function openSpace(ws: string, place: SpacePlace): Promise<void> {
	await ensureSpace(ws, place);
	if (replicaOf(ws).homeOf(place.id) === place.id) return;
	await engine.mutate(ws, 'space', place.id, { moved_to_id: null }, { undoable: false });
}

export interface NewPage {
	title: string;
	/** The page it is under, or null for the top. */
	parentId?: string | null;
	/** What it starts from: its fields are made, all empty. */
	template?: PageTemplate | null;
	/** Text of its own, for one that starts with some. */
	body?: string;
}

/**
 * Makes a page in a space, last among its siblings, and the space if there is
 * none. Undone as one. A template's text is not put in: whoever shows the page
 * types it into the live document, so that it can be edited offline
 * (DocEditor's fill).
 */
export async function createPage(ws: string, place: SpacePlace, page: NewPage): Promise<string> {
	const id = uuid();
	const parentId = page.parentId ?? null;
	const template = page.template ?? null;
	await engine.group(async () => {
		await openSpace(ws, place);
		await engine.together(ws, () => {
			void engine.mutate(ws, 'page', id, (replica) => ({
				space_id: place.id,
				parent_id: parentId,
				...(template ? { template_id: template.id } : {}),
				title: page.title.trim(),
				body: page.body ?? '',
				sort_key: keyAfter(replica.pages(place.id).filter((p) => p.parentId === parentId)),
				deleted_at: null
			}));
			if (template) addFields(ws, id, template.fields);
		});
	});
	return id;
}

/** Gives a page the fields it lacks of those given, after the ones it has. */
function addFields(ws: string, pageId: string, fields: TemplateField[]) {
	for (const f of fields) {
		const id = pageFieldId(pageId, f.id);
		const old = replicaOf(ws).get('page_field', id);
		if (old && old.values.deleted_at == null) continue;
		void engine.mutate(ws, 'page_field', id, (replica) => ({
			...(old ? {} : { page_id: pageId, field_id: f.id, kind: f.kind, value: '' }),
			name: f.name,
			sort_key: keyAfter(replica.pageFields(pageId)),
			deleted_at: null
		}));
	}
}

export function setPageTitle(ws: string, pageId: string, title: string) {
	return engine.mutate(ws, 'page', pageId, { title: title.trim() });
}

/**
 * Locks a page against changes in the name of whoever is signed in, or
 * unlocks it (pageLock.ts). The two fields go together.
 */
export function setPageLock(ws: string, pageId: string, locked: boolean) {
	const who = locked ? (session.user?.id ?? null) : null;
	return engine.mutate(ws, 'page', pageId, {
		locked_by: who,
		locked_at: who ? now() : null
	});
}

/** Where a page goes: a space, a page of it or the top, and the siblings' keys around it. */
export interface PagePlace {
	/** The space, or none for the one it is in. */
	space?: SpacePlace;
	parentId: string | null;
	before: string | null;
	after: string | null;
}

/**
 * Puts a page, with everything under it, at a place, in another space perhaps.
 * The server refuses a place inside itself. Everything under it is given the
 * space too, so that it shows there before the server has heard.
 */
export async function movePage(ws: string, pageId: string, to: PagePlace): Promise<void> {
	const replica = replicaOf(ws);
	const page = replica.page(pageId);
	if (!page) return;
	const from = replica.homeOf(page.spaceId);
	const space = to.space?.id ?? from;
	const inside = space === from ? [] : under(replica.everyPage(from), pageId);
	await engine.group(async () => {
		if (to.space) await openSpace(ws, to.space);
		await engine.together(ws, () => {
			void engine.mutate(ws, 'page', pageId, {
				space_id: space,
				parent_id: to.parentId,
				sort_key: keyIn(to.before, to.after)
			});
			for (const p of inside) void engine.mutate(ws, 'page', p.id, { space_id: space });
		});
	});
}

/** Deletes a page and its subpages, as one edit to undo. */
export function deletePage(ws: string, pageId: string) {
	const replica = replicaOf(ws);
	const page = replica.page(pageId);
	if (!page) return Promise.resolve();
	const gone = [page, ...under(replica.pages(replica.homeOf(page.spaceId)), pageId)];
	return setDeleted(ws, 'page', gone, now());
}

/**
 * Writes a page's body whole, as a restore from its history does: the
 * server makes it an edit of the page's live document, and keeps it as a
 * version of its own.
 */
export function restorePageBody(ws: string, pageId: string, body: string) {
	return engine.mutate(ws, 'page', pageId, { body });
}

/**
 * Brings a page back from the trash: with the subpages deleted with it, the
 * pages above it, and the bible it is in, so it has somewhere to be.
 */
export async function restorePage(ws: string, pageId: string): Promise<void> {
	const replica = replicaOf(ws);
	const page = replica.page(pageId);
	if (!page?.deletedAt) return;
	const home = replica.homeOf(page.spaceId);
	const back = comeBack(replica.everyPage(home), page);
	await engine.group(async () => {
		if (replica.space(home)?.deletedAt) await showSpace(ws, home);
		await setDeleted(ws, 'page', back, null);
	});
}

// What a page is about: its other names, its picture and its fields

/** The names in a list, each once, as the server takes them. */
export function cleanNames(names: string[]): string[] {
	const out: string[] = [];
	for (const n of names) {
		const name = n.replace(/\s+/g, ' ').trim().slice(0, 200).trim();
		if (name && !out.includes(name)) out.push(name);
	}
	return out.slice(0, 50);
}

export function setAliases(ws: string, pageId: string, names: string[]) {
	return engine.mutate(ws, 'page', pageId, { aliases: cleanNames(names) });
}

/** Gives a page one of its own files as its picture, or none. */
export function setPicture(ws: string, pageId: string, attachmentId: string | null) {
	return engine.mutate(ws, 'page', pageId, { picture_id: attachmentId });
}

export function setFieldValue(ws: string, fieldId: string, value: string) {
	return engine.mutate(ws, 'page_field', fieldId, { value });
}

export function renameField(ws: string, fieldId: string, name: string) {
	return engine.mutate(ws, 'page_field', fieldId, { name: name.trim() });
}

/** A field of a page's own, last. */
export async function addPageField(
	ws: string,
	pageId: string,
	field: { name: string; kind: FieldKind }
): Promise<string> {
	const id = uuid();
	await engine.mutate(ws, 'page_field', id, (replica) => ({
		page_id: pageId,
		field_id: null,
		name: field.name.trim(),
		kind: field.kind,
		value: '',
		sort_key: keyAfter(replica.pageFields(pageId)),
		deleted_at: null
	}));
	return id;
}

export function deletePageField(ws: string, fieldId: string) {
	return engine.mutate(ws, 'page_field', fieldId, { deleted_at: now() });
}

/** The sort key that takes one of a list a step earlier (-1) or later (1), or null at an end. */
function keyStep(list: { id: string; sortKey: string }[], id: string, by: -1 | 1): string | null {
	const at = list.findIndex((x) => x.id === id);
	const to = at + by;
	if (at < 0 || to < 0 || to >= list.length) return null;
	const [before, after] = by < 0 ? [list[to - 1], list[to]] : [list[to], list[to + 1]];
	return keyIn(before?.sortKey ?? null, after?.sortKey ?? null);
}

export async function moveField(ws: string, pageId: string, fieldId: string, by: -1 | 1) {
	const key = keyStep(replicaOf(ws).pageFields(pageId), fieldId, by);
	if (key) await engine.mutate(ws, 'page_field', fieldId, { sort_key: key });
}

/**
 * Has a page go by another template, or by none. It gets the fields it lacks.
 * What it says stays: only fields of the old one that were never filled in go.
 */
export function setPageTemplate(ws: string, pageId: string, template: PageTemplate | null) {
	const replica = replicaOf(ws);
	const keep = new Set((template?.fields ?? []).map((f) => f.id));
	const empty = replica
		.pageFields(pageId)
		.filter((f) => f.fieldId && !f.value && !keep.has(f.fieldId));
	return engine.together(ws, () => {
		void engine.mutate(ws, 'page', pageId, { template_id: template?.id ?? null });
		for (const f of empty) void deletePageField(ws, f.id);
		if (template) addFields(ws, pageId, template.fields);
	});
}

// Templates

export type TemplateChange = Partial<
	Pick<PageTemplate, 'name' | 'color' | 'recognized' | 'fields' | 'body'>
>;

export async function createTemplate(ws: string, name: string): Promise<string> {
	const id = uuid();
	await engine.mutate(ws, 'page_template', id, (replica) => ({
		name: name.trim(),
		color: PALETTE[replica.templates().length % PALETTE.length],
		recognized: false,
		fields: [],
		body: '',
		sort_key: keyAfter(replica.templates()),
		deleted_at: null
	}));
	return id;
}

/** Changes a template. No page made from it changes. */
export function updateTemplate(ws: string, id: string, change: TemplateChange) {
	return engine.mutate(ws, 'page_template', id, { ...change });
}

export function deleteTemplate(ws: string, id: string) {
	return engine.mutate(ws, 'page_template', id, { deleted_at: now() });
}

export async function moveTemplate(ws: string, id: string, by: -1 | 1) {
	const key = keyStep(replicaOf(ws).templates(), id, by);
	if (key) await engine.mutate(ws, 'page_template', id, { sort_key: key });
}

/** The live pages that go by each template, by its ID. */
export function pagesByTemplate(pages: Page[]): Map<string, Page[]> {
	const out = new Map<string, Page[]>();
	for (const p of pages) {
		if (!p.templateId) continue;
		const list = out.get(p.templateId);
		if (list) list.push(p);
		else out.set(p.templateId, [p]);
	}
	return out;
}

/** Gives a template's new field, empty, to pages that go by it already. */
export function addFieldToPages(ws: string, field: TemplateField, pageIds: string[]) {
	return engine.together(ws, () => {
		for (const id of pageIds) addFields(ws, id, [field]);
	});
}

// Bibles as a whole

/** Sends a bible or notes to the trash with every page, or brings it back. */
export async function setSpaceDeleted(ws: string, id: string, deleted: boolean) {
	if (deleted) return engine.mutate(ws, 'space', id, { deleted_at: now() });
	const replica = replicaOf(ws);
	const emptied = emptiedPages(replica.everyPage(id), replica.space(id)?.deletedAt);
	await engine.group(async () => {
		await showSpace(ws, id);
		if (emptied.length) await setDeleted(ws, 'page', emptied, null);
	});
}

const showSpace = (ws: string, id: string) => engine.mutate(ws, 'space', id, { deleted_at: null });

/** The pages that were deleted once their bible was in the trash (emptySpace): they come back with it. */
export function emptiedPages<T extends { deletedAt: string | null }>(
	pages: T[],
	since: string | null | undefined
): T[] {
	const at = Date.parse(since ?? '');
	return pages.filter((p) => p.deletedAt && Date.parse(p.deletedAt) > at);
}

/**
 * Deletes the pages of a bible that is in the trash. While others use it the
 * server keeps a trashed bible for as long as it has pages; without them it
 * goes 30 days from now, and until then all of it can be restored. Locked
 * pages are unlocked first, as the server refuses to delete one.
 */
export async function emptySpace(ws: string, id: string): Promise<void> {
	const replica = replicaOf(ws);
	const since = replica.space(id)?.deletedAt;
	const pages = replica.pages(id);
	if (!since || !pages.length) return;
	// Always after the bible itself, even if this device's clock is behind.
	const at = new Date(Math.max(Date.now(), Date.parse(since) + 1)).toISOString();
	await engine.group(async () => {
		await engine.together(ws, () => {
			for (const p of pages) if (p.lockedBy) void setPageLock(ws, p.id, false);
		});
		await setDeleted(ws, 'page', pages, at);
	});
}

/** Has a project or a series use a bible of another's, or no longer. */
export async function useBible(ws: string, place: SpacePlace, owner: Owner, on: boolean) {
	const id = spaceLinkId(place.id, owner.id);
	const old = replicaOf(ws).get('space_link', id);
	if (!old && !on) return;
	await engine.group(async () => {
		await (on ? openSpace(ws, place) : ensureSpace(ws, place));
		await engine.mutate(ws, 'space_link', id, {
			...(old ? {} : { space_id: place.id, ...ownerFields(owner) }),
			deleted_at: on ? null : now()
		});
	});
}

/**
 * Makes a project's bible or notes part of its series': every page goes to
 * the series, with its links, comments and history. The server moves them; no
 * undo brings them back, so ask first.
 */
export async function moveIntoSeries(ws: string, projectId: string, kind: SpaceKind) {
	const seriesId = replicaOf(ws).project(projectId)?.seriesId;
	if (!seriesId) return;
	const from = placeOf({ kind: 'project', id: projectId }, kind);
	const to = placeOf({ kind: 'series', id: seriesId }, kind);
	await ensureSpace(ws, to);
	await ensureSpace(ws, from);
	await engine.mutate(ws, 'space', from.id, { moved_to_id: to.id }, { undoable: false });
}
