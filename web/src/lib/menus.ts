// What the right-click menus of a project and a page hold, in the same order
// everywhere. Each is an action the app has somewhere else already, done the
// same way, with the same undo. Someone who can't do a thing isn't offered it.
// Loaded the first time a menu opens.
import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import { copyText } from './clipboard';
import { freshPage } from './components/notes/fresh.svelte';
import type { MenuItem, MenuSpec } from './contextMenu.svelte';
import { isDesktop } from './desktop';
import { placeHref } from './pages';
import { mayEdit, mayRun } from './projectRole';
import { canOrganize, canShare } from './roles';
import { session } from './session.svelte';
import { createPage } from './sync/pages';
import { moveProject, setProjectArchived, setProjectDeleted } from './sync/data';
import { engine } from './sync/engine.svelte';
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
/** Sends a project to the trash, with a way back. */
export const trashProject = (ws: string, p: { id: string; name: string }) =>
	tracked(`Moved "${p.name}" to the trash`, () => setProjectDeleted(ws, p.id, true));

/** Puts a project away, or brings it back. */
export const archiveProject = (ws: string, p: { id: string; name: string }, archived: boolean) =>
	tracked(archived ? `Archived "${p.name}"` : `"${p.name}" is back in the notebook`, () =>
		setProjectArchived(ws, p.id, archived)
	);

/** A project's menu: in the sidebar, in the list of them, and at its own title. */
export function projectMenu(ws: string, projectId: string): MenuSpec | null {
	const replica = engine.replica(ws);
	const project = replica?.project(projectId);
	if (!replica || !project || project.deletedAt) return null;
	const edits = mayEdit(ws, project.id);
	const items: MenuItem[] = [
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved in projectHref
		{ id: 'open', label: 'Open', run: () => goto(projectHref(project.id)) },
		...newTab(projectHref(project.id))
	];
	if (edits && !project.archivedAt)
		items.push({
			id: 'new',
			label: 'New note in it',
			run: () => newPageIn(ws, project.id)
		});
	if (edits)
		items.push({ id: 'details', label: 'Edit details', run: () => ui.editProject(project.id) });
	if (may(canOrganize) && !project.archivedAt) {
		const list = replica.projects();
		const at = list.findIndex((p) => p.id === project.id);
		if (at > 0)
			items.push({ id: 'up', label: 'Move up', run: () => moveProject(ws, project.id, -1) });
		if (at < list.length - 1)
			items.push({ id: 'down', label: 'Move down', run: () => moveProject(ws, project.id, 1) });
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
	items.push({ id: 'link', label: 'Copy link', run: () => copyLink(projectHref(project.id)) });
	const last: MenuItem[] = [];
	if (edits)
		last.push({
			id: 'archive',
			label: project.archivedAt ? 'Take out of the archive' : 'Archive',
			run: () => archiveProject(ws, project, !project.archivedAt)
		});
	if (mayRun(ws, project.id))
		last.push({
			id: 'delete',
			label: 'Move to the trash',
			danger: true,
			run: () => trashProject(ws, project)
		});
	if (last.length) items.push(sep, ...last);
	return { name: project.name, kind: 'subnotebook actions', items };
}

/** Makes a page at the top of a project and opens it. */
async function newPageIn(ws: string, projectId: string) {
	const id = await createPage(ws, { projectId });
	freshPage.set({ id, named: false, body: '' });
	// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved in placeHref
	await goto(placeHref(projectId, id), { reset: false });
}

/** A page's menu, in the tree, doing what Notes.svelte does. */
export function pageMenu(p: {
	id: string;
	title: string;
	href: string;
	/** Whether it can be changed by the person asking; one who only reads gets the rest. */
	may: boolean;
	open: () => unknown;
	newUnder: () => unknown;
	rename: () => unknown;
	history: () => unknown;
	/** Asks where it goes: another page, or another place. */
	move: () => unknown;
	remove: () => unknown;
	/** Whether the page is locked (pageLock.ts), and locking or unlocking it. */
	locked: boolean;
	lock: () => unknown;
	/** Why it can't be renamed, moved or deleted just now, or null. */
	why: { rename: string | null; move: string | null; delete: string | null };
}): MenuSpec {
	const read: MenuItem[] = [
		{ id: 'open', label: 'Open', command: 'page.open', run: p.open },
		...newTab(p.href)
	];
	const link: MenuItem = { id: 'link', label: 'Copy link', run: () => copyLink(p.href) };
	if (!p.may) return { name: p.title, kind: 'note actions', items: [...read, link] };
	const items: MenuItem[] = [
		...read,
		{ id: 'new', label: 'New note under it', command: 'page.new', run: p.newUnder },
		{
			id: 'rename',
			label: 'Rename',
			command: 'page.rename',
			run: p.rename,
			unavailable: p.why.rename ?? undefined
		},
		link,
		{ id: 'history', label: 'History', run: p.history },
		{
			id: 'move',
			label: 'Move to…',
			command: 'page.move',
			run: p.move,
			unavailable: p.why.move ?? undefined
		},
		{ id: 'lock', label: p.locked ? 'Unlock' : 'Lock', command: 'page.lock', run: p.lock },
		sep,
		{
			id: 'delete',
			label: 'Move to the trash',
			command: 'page.delete',
			danger: true,
			run: p.remove,
			unavailable: p.why.delete ?? undefined
		}
	];
	return { name: p.title, kind: 'note actions', items };
}
