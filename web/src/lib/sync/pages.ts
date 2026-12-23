// What the app can do with pages: made, from a template or blank, moved,
// locked, deleted and brought back; their fields, other names and pictures;
// and the templates. Apart from data.ts, so what never shows a page never
// loads it. A page is in a project or in its owner's Unfiled, and what is
// under it is always in the same place.
import { lockedUnder } from '../pageLock';
import { PALETTE } from '../theme/palette';
import { session } from '../session.svelte';
import { comeBack, outermost, under } from '../tree';
import { uuid } from '../uuid';
import { keyAfter, keyIn, replicaOf, setDeleted, setProjectDeleted } from './data';
import { engine } from './engine.svelte';
import type { FieldKind, Page, PageTemplate, TemplateField, Values } from './entities';
import { pageFieldId } from './workedids';

const now = () => new Date().toISOString();

/** Whoever is signed in. */
const me = () => engine.user ?? session.user?.id ?? '';

/** The columns that say a page is in a project, or, null, in this person's Unfiled. */
const placed = (projectId: string | null): Values =>
	projectId === null
		? { project_id: null, unfiled_by: me() }
		: { project_id: projectId, unfiled_by: null };

export interface NewPage {
	/** The project it is in, or null for Unfiled. The page it is under decides, if there is one. */
	projectId: string | null;
	title?: string;
	/** The page it is under, or null for the top. */
	parentId?: string | null;
	/** What it starts from: its fields are made, all empty. */
	template?: PageTemplate | null;
	/** Text of its own, for one that starts with some. */
	body?: string;
}

/**
 * Makes a page, last among its siblings, as one step to undo. A template's
 * text is not put in: whoever shows the page types it into the live document,
 * so that it can be edited offline (DocEditor's fill).
 */
export async function createPage(ws: string, page: NewPage): Promise<string> {
	const id = uuid();
	const template = page.template ?? null;
	const above = page.parentId ? replicaOf(ws).page(page.parentId) : undefined;
	const parentId = above?.id ?? null;
	const projectId = above ? above.projectId : page.projectId;
	await engine.together(ws, () => {
		void engine.mutate(ws, 'page', id, (replica) => ({
			...placed(projectId),
			parent_id: parentId,
			created_by: me(),
			...(template ? { template_id: template.id } : {}),
			title: page.title?.trim() ?? '',
			body: page.body ?? '',
			sort_key: keyAfter(replica.pages(projectId).filter((p) => p.parentId === parentId)),
			deleted_at: null
		}));
		if (template) addFields(ws, id, template.fields);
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
	const who = locked ? me() || null : null;
	return engine.mutate(ws, 'page', pageId, {
		locked_by: who,
		locked_at: who ? now() : null
	});
}

/** Where a page goes: a place, a page of it or the top, and the siblings' keys around it. */
export interface PagePlace {
	/** A project, null for Unfiled, or left out for the place it is in. */
	projectId?: string | null;
	parentId: string | null;
	before: string | null;
	after: string | null;
}

/**
 * Puts a page, with everything under it, at a place. The server refuses one
 * inside itself. What is under it, in the trash too, is told the place as
 * well, so that it shows there before the server has heard.
 */
export function movePage(ws: string, pageId: string, to: PagePlace): Promise<void> {
	const replica = replicaOf(ws);
	const page = replica.page(pageId);
	if (!page) return Promise.resolve();
	const target = to.projectId === undefined ? page.projectId : to.projectId;
	return engine.together(ws, () =>
		put(ws, page, target, { parent_id: to.parentId, sort_key: keyIn(to.before, to.after) })
	);
}

/** Moves one page to a place, inside together(). */
function put(ws: string, page: Page, projectId: string | null, own: Values) {
	const same = page.projectId === projectId;
	const inside = same ? [] : under(replicaOf(ws).everyPage(page.projectId), page.id);
	void engine.mutate(ws, 'page', page.id, { ...(same ? {} : placed(projectId)), ...own });
	for (const p of inside) void engine.mutate(ws, 'page', p.id, placed(projectId));
}

/** What a move of several pages did. */
export interface MovedPages {
	/** The pages moved, without those under them. */
	moved: Page[];
	/** Those that stayed, being locked or having a locked page under them. */
	stayed: Page[];
}

/**
 * Moves pages, with everything under each, to a project or to Unfiled, at the
 * end of its list or of a page's in it: one step to undo, however many. One
 * inside another of those picked goes along with that one.
 */
export async function movePages(
	ws: string,
	pageIds: Iterable<string>,
	to: { projectId: string | null; parentId?: string | null }
): Promise<MovedPages> {
	const replica = replicaOf(ws);
	const above = to.parentId ? replica.page(to.parentId) : undefined;
	const parentId = above?.id ?? null;
	const projectId = above ? above.projectId : to.projectId;
	const live = replica.allPages();
	const out: MovedPages = { moved: [], stayed: [] };
	for (const page of outermost(live, pageIds)) {
		// A page is never put inside itself.
		if (above && (above.id === page.id || under(live, page.id).some((p) => p.id === above.id)))
			continue;
		out[page.lockedBy || lockedUnder(live, page.id) ? 'stayed' : 'moved'].push(page);
	}
	if (out.moved.length)
		await engine.together(ws, () => {
			for (const page of out.moved) {
				const others = replica
					.pages(projectId)
					.filter((p) => p.parentId === parentId && p.id !== page.id);
				put(ws, page, projectId, { parent_id: parentId, sort_key: keyAfter(others) });
			}
		});
	return out;
}

/** Deletes a page and those under it, as one edit to undo. */
export function deletePage(ws: string, pageId: string) {
	const replica = replicaOf(ws);
	const page = replica.page(pageId);
	if (!page) return Promise.resolve();
	return setDeleted(ws, 'page', [page, ...under(replica.pages(page.projectId), pageId)], now());
}

/**
 * Brings a page back from the trash: with those under it that were deleted
 * with it, the pages above it, and the project it is in, so it has somewhere
 * to be.
 */
export async function restorePage(ws: string, pageId: string): Promise<void> {
	const replica = replicaOf(ws);
	const page = replica.page(pageId);
	if (!page?.deletedAt) return;
	const back = comeBack(replica.everyPage(page.projectId), page);
	await engine.together(ws, () => {
		if (page.projectId && replica.anyProject(page.projectId)?.deletedAt)
			void setProjectDeleted(ws, page.projectId, false);
		void setDeleted(ws, 'page', back, null);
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

export type TemplateChange = Partial<Pick<PageTemplate, 'name' | 'color' | 'fields' | 'body'>>;

export async function createTemplate(ws: string, name: string): Promise<string> {
	const id = uuid();
	await engine.mutate(ws, 'page_template', id, (replica) => ({
		name: name.trim(),
		color: PALETTE[replica.templates().length % PALETTE.length],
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
