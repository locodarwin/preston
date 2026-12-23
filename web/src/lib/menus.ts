// What the right-click menus of a project, a series, a section and a page
// hold, in the same order everywhere. Each is an action the app has
// somewhere else already, done the same way, with the same undo. Someone who
// can't do a thing isn't offered it. Loaded the first time a menu opens.
import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import { KIND_NAMES, sectionName, STATUS_NAMES } from './book/names';
import { mayHold, placeForNew, placeToMove, treeOf, type Direction } from './book/tree';
import type { SectionKind } from './book/types';
import { copyText } from './clipboard';
import type { MenuItem, MenuSpec } from './contextMenu.svelte';
import { isDesktop } from './desktop';
import { mayMakeDrafts, mayReadDrafts } from './drafts/role';
import type { CommandId } from './keys/commands';
import { sectionHref } from './links';
import { folderApp } from './markdownFolder/made.svelte';
import { canOrganize, canShare } from './roles';
import { session } from './session.svelte';
import {
	createSection,
	deleteSection,
	moveProject,
	moveSection,
	moveSeries,
	setProjectArchived,
	setProjectDeleted,
	setSeriesDeleted,
	updateProject,
	updateSection
} from './sync/data';
import { engine } from './sync/engine.svelte';
import { PROJECT_STATUSES, type ProjectStatus } from './sync/entities';
import { toasts } from './toasts.svelte';
import { ui } from './ui.svelte';

const role = () => session.library?.role;
const may = (check: (r: NonNullable<ReturnType<typeof role>>) => boolean) => {
	const r = role();
	return !r || check(r);
};
const sep = 'separator' as const;

/** Does an action, with a message that takes back just it. */
export async function tracked(said: string, fn: () => Promise<unknown>) {
	const { done, undo } = engine.track(fn);
	await done;
	toasts.show(said, { onundo: () => void undo() });
}

async function copyLink(path: string) {
	if (await copyText(location.origin + path)) toasts.show('Link copied');
}

/** Open in a new tab, where there are tabs: the desktop app has one window. */
const newTab = (href: string): MenuItem[] =>
	isDesktop()
		? []
		: [{ id: 'tab', label: 'Open in a new tab', run: () => void window.open(href, '_blank') }];

const projectHref = (id: string) => resolve('/(app)/projects/[id]', { id });
const seriesHref = (id: string) => resolve('/(app)/series/[id]', { id });

/** Sends a project to the trash, with a way back. */
export const trashProject = (ws: string, p: { id: string; name: string }) =>
	tracked(`Moved "${p.name}" to the trash`, () => setProjectDeleted(ws, p.id, true));

/** Puts a project away, or brings it back. */
export const archiveProject = (ws: string, p: { id: string; name: string }, archived: boolean) =>
	tracked(archived ? `Archived "${p.name}"` : `"${p.name}" is back in the library`, () =>
		setProjectArchived(ws, p.id, archived)
	);

/** Sets a project's status. Finishing one is marked, where the theme does that. */
export async function setStatus(
	ws: string,
	p: { id: string; status: ProjectStatus },
	status: ProjectStatus
) {
	if (p.status === status) return;
	await updateProject(ws, p.id, { status });
	if (status === 'finished') void import('./confetti').then((m) => m.confetti());
}

/** A project's menu: in the sidebar, on its card or row, and on its own title. */
export function projectMenu(ws: string, projectId: string): MenuSpec | null {
	const replica = engine.replica(ws);
	const project = replica?.project(projectId);
	if (!replica || !project || project.deletedAt) return null;
	const organize = may(canOrganize);
	const items: MenuItem[] = [
		{
			id: 'open',
			label: 'Open',
			run: () => goto(resolve('/(app)/projects/[id]', { id: project.id }))
		},
		...newTab(projectHref(project.id))
	];
	if (organize) {
		items.push(
			{ id: 'details', label: 'Edit details', run: () => ui.editProject(project.id) },
			{
				id: 'status',
				label: 'Status',
				sub: () =>
					PROJECT_STATUSES.map((s) => ({
						id: s,
						label: STATUS_NAMES[s],
						checked: project.status === s,
						run: () => setStatus(ws, project, s)
					}))
			}
		);
		const series = replica.allSeries();
		if (series.length)
			items.push({
				id: 'series',
				label: 'Series',
				sub: () => [
					{
						id: 'none',
						label: 'None',
						checked: !series.some((s) => s.id === project.seriesId),
						run: () => updateProject(ws, project.id, { seriesId: null, seriesNumber: '' })
					},
					...series.map((s) => ({
						id: s.id,
						label: s.name,
						checked: s.id === project.seriesId,
						run: () => updateProject(ws, project.id, { seriesId: s.id })
					}))
				]
			});
		if (!project.archivedAt) {
			const list = replica.projects();
			const at = list.findIndex((p) => p.id === project.id);
			if (at > 0)
				items.push({
					id: 'earlier',
					label: 'Move earlier in the library',
					run: () => moveProject(ws, project.id, -1)
				});
			if (at < list.length - 1)
				items.push({
					id: 'later',
					label: 'Move later in the library',
					run: () => moveProject(ws, project.id, 1)
				});
		}
	}
	if (
		!session.local &&
		session.library &&
		!session.library.isPersonal &&
		canShare(session.library.role)
	)
		items.push({
			id: 'share',
			label: 'Share with guests',
			run: () => ui.shareProject(project.id)
		});
	if (!project.archivedAt && mayMakeDrafts(ws, project.id))
		items.push({
			id: 'draft',
			label: 'Save draft…',
			command: 'write.draft',
			run: () => ui.saveDraft(project.id)
		});
	items.push(
		{ id: 'export', label: 'Export…', run: () => ui.exportProject(project.id) },
		...(folderApp.known && !project.archivedAt
			? [{ id: 'folder', label: 'Markdown folder…', run: () => ui.markdownFolder(project.id) }]
			: []),
		...(organize
			? [
					{
						id: 'import',
						label: 'Import into this project…',
						run: () => ui.importBook({ projectId: project.id })
					}
				]
			: []),
		{ id: 'link', label: 'Copy link', run: () => copyLink(projectHref(project.id)) }
	);
	if (organize)
		items.push(
			sep,
			{
				id: 'archive',
				label: project.archivedAt ? 'Take out of the archive' : 'Archive',
				run: () => archiveProject(ws, project, !project.archivedAt)
			},
			{
				id: 'delete',
				label: 'Move to the trash',
				danger: true,
				run: () => trashProject(ws, project)
			}
		);
	return { name: project.name, kind: 'project actions', items };
}

/** Sends a series to the trash, with a way back. Its projects stay in the library. */
export const trashSeries = (ws: string, s: { id: string; name: string }) =>
	tracked(`Moved "${s.name}" to the trash. Its projects are still in the library.`, () =>
		setSeriesDeleted(ws, s.id, true)
	);

/** A series' menu: in the sidebar, in the library, and on its own title. */
export function seriesMenu(ws: string, seriesId: string): MenuSpec | null {
	const replica = engine.replica(ws);
	const series = replica?.series(seriesId);
	if (!replica || !series || series.deletedAt) return null;
	const items: MenuItem[] = [
		{ id: 'open', label: 'Open', run: () => goto(resolve('/(app)/series/[id]', { id: series.id })) }
	];
	if (may(canOrganize)) {
		items.push(
			{ id: 'new', label: 'New writing project in it', run: () => ui.newProject(series.id) },
			{
				id: 'import',
				label: 'Import a book into it…',
				run: () => ui.importBook({ seriesId: series.id })
			},
			{ id: 'details', label: 'Edit details', run: () => ui.editSeries(series.id) }
		);
		const list = replica.allSeries();
		const at = list.findIndex((s) => s.id === series.id);
		if (at > 0)
			items.push({ id: 'up', label: 'Move up', run: () => moveSeries(ws, series.id, -1) });
		if (at < list.length - 1)
			items.push({ id: 'down', label: 'Move down', run: () => moveSeries(ws, series.id, 1) });
	}
	items.push({ id: 'link', label: 'Copy link', run: () => copyLink(seriesHref(series.id)) });
	if (may(canOrganize))
		items.push(sep, {
			id: 'delete',
			label: 'Move to the trash',
			danger: true,
			run: () => trashSeries(ws, series)
		});
	return { name: series.name, kind: 'series actions', items };
}

const MOVES: [Direction, string, CommandId][] = [
	['up', 'Move up', 'section.move-up'],
	['down', 'Move down', 'section.move-down'],
	['in', 'Move into the one above', 'section.move-in'],
	['out', 'Move out a level', 'section.move-out']
];

/** Moves a section one step, when there is somewhere for it to go. */
export async function stepSection(ws: string, sectionId: string, way: Direction): Promise<boolean> {
	const replica = engine.replica(ws);
	const s = replica?.section(sectionId);
	if (!replica || !s) return false;
	const place = placeToMove(treeOf(replica.sections(s.projectId)), sectionId, way);
	if (!place) return false;
	await moveSection(ws, sectionId, place);
	return true;
}

/** Sends a section and what is in it to the trash, saying how much went, with a way back. */
export function trashSection(ws: string, sectionId: string) {
	const replica = engine.replica(ws);
	const s = replica?.section(sectionId);
	if (!replica || !s) return Promise.resolve();
	const live = replica.sections(s.projectId).length;
	const { done, undo } = engine.track(() => deleteSection(ws, sectionId));
	return done.then(() => {
		const inside = live - (engine.replica(ws)?.sections(s.projectId).length ?? 0) - 1;
		const name = `"${sectionName(s)}"`;
		toasts.show(
			inside > 0
				? `Moved ${name} and ${inside} ${inside === 1 ? 'section' : 'sections'} in it to the trash`
				: `Moved ${name} to the trash`,
			{ onundo: () => void undo() }
		);
	});
}

/** A section's menu, in a project's contents. */
export function sectionMenu(
	ws: string,
	sectionId: string,
	what: {
		open: () => unknown;
		rename: () => unknown;
		/** Shows a section just made, ready to be named. */
		made: (id: string) => unknown;
	}
): MenuSpec | null {
	const replica = engine.replica(ws);
	const s = replica?.section(sectionId);
	if (!replica || !s || s.deletedAt) return null;
	const tree = treeOf(replica.sections(s.projectId));
	const add = (kind: SectionKind): MenuItem => ({
		id: `add-${kind}`,
		label: `Add a ${KIND_NAMES[kind].toLowerCase()} ${kind !== s.kind && mayHold(s.kind, kind) ? 'in it' : 'after it'}`,
		...(kind === s.kind ? { command: 'section.new' as const } : {}),
		run: async () =>
			what.made(await createSection(ws, s.projectId, { kind }, placeForNew(tree, kind, sectionId)))
	});
	const items: MenuItem[] = [
		{ id: 'open', label: 'Open', command: 'section.open', run: what.open },
		{ id: 'rename', label: 'Rename', command: 'section.rename', run: what.rename },
		sep,
		...(s.kind === 'part' || s.kind === 'chapter'
			? [add('chapter'), add('scene')]
			: s.kind === 'scene'
				? [add('scene'), add('chapter')]
				: [add('chapter')])
	];
	const moves = MOVES.filter(([way]) => placeToMove(tree, sectionId, way));
	if (moves.length)
		items.push(
			sep,
			...moves.map(([way, label, command]) => ({
				id: way,
				label,
				command,
				run: () => stepSection(ws, sectionId, way)
			}))
		);
	items.push(sep);
	if (s.kind === 'part' || s.kind === 'chapter')
		items.push({
			id: 'numbered',
			label: 'Numbered',
			checked: s.numbered,
			run: () => updateSection(ws, sectionId, { numbered: !s.numbered })
		});
	items.push(
		{
			id: 'included',
			label: 'Included in exports',
			command: 'section.include',
			checked: s.included,
			run: () => updateSection(ws, sectionId, { included: !s.included })
		},
		...(mayReadDrafts(ws, s.projectId)
			? [
					{
						id: 'history',
						label: 'History',
						run: () => ui.showHistory(s.projectId, 'scene', sectionId)
					}
				]
			: []),
		{
			id: 'export',
			label: `Export this ${KIND_NAMES[s.kind].toLowerCase()}…`,
			run: () => ui.exportProject(s.projectId, [sectionId])
		},
		{ id: 'link', label: 'Copy link', run: () => copyLink(sectionHref(s)) },
		sep,
		{
			id: 'delete',
			label: 'Move to the trash',
			command: 'section.delete',
			danger: true,
			run: () => trashSection(ws, sectionId)
		}
	);
	return { name: sectionName(s), kind: 'section actions', items };
}

/** A page's menu, in the tree, doing what SpacePages.svelte does. */
export function pageMenu(p: {
	id: string;
	title: string;
	href: string;
	open: () => unknown;
	newUnder: () => unknown;
	rename: () => unknown;
	history: () => unknown;
	/** Asks where it goes: another page, or another bible. */
	move: () => unknown;
	remove: () => unknown;
	/** Whether the page is locked (pageLock.ts), and Lock page or Unlock page. */
	locked: boolean;
	lock: () => unknown;
	/** Why it can't be renamed, moved or deleted just now, or null. */
	why: { rename: string | null; move: string | null; delete: string | null };
}): MenuSpec {
	const items: MenuItem[] = [
		{ id: 'open', label: 'Open', run: p.open },
		...newTab(p.href),
		{ id: 'new', label: 'New page under it', run: p.newUnder },
		{ id: 'rename', label: 'Rename', run: p.rename, unavailable: p.why.rename ?? undefined },
		{ id: 'link', label: 'Copy link', run: () => copyLink(p.href) },
		{ id: 'history', label: 'History', run: p.history },
		{ id: 'move', label: 'Move to…', run: p.move, unavailable: p.why.move ?? undefined },
		{ id: 'lock', label: p.locked ? 'Unlock page' : 'Lock page', run: p.lock },
		sep,
		{
			id: 'delete',
			label: 'Delete',
			danger: true,
			run: p.remove,
			unavailable: p.why.delete ?? undefined
		}
	];
	return { name: p.title, kind: 'page actions', items };
}
