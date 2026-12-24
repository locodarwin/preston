// What the right-click menus of a subnotebook and a note hold, in the same order
// everywhere. Each is an action the app has somewhere else already, done the
// same way, with the same undo. Someone who can't do a thing isn't offered it.
// Loaded the first time a menu opens.
import { goto } from '$app/navigation';
import { copyText } from './clipboard';
import { freshNote } from './components/notes/fresh.svelte';
import type { MenuAction, MenuItem, MenuSpec } from './contextMenu.svelte';
import { isDesktop, openNoteWindow } from './desktop';
import { noteHref, noteTitle, placeHref, searchHref, subnotebookHref } from './notes';
import { mayEdit, mayRun } from './subnotebookRole';
import { canOrganize, canShare } from './roles';
import { session } from './session.svelte';
import { createNote, unarchiveNote } from './sync/notes';
import { moveSubnotebook, setSubnotebookArchived, setSubnotebookDeleted } from './sync/data';
import { engine } from './sync/engine.svelte';
import type { Note } from './sync/entities';
import { addFavorite, atHand, isFavorite, moveFavorite, removeFavorite } from './sync/favorites';
import { deleteSearch, moveSearch } from './sync/searches';
import { toasts } from './toasts.svelte';
import { ui, type Exporting } from './ui.svelte';

const role = () => session.notebook?.role;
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

/** Opens a note in a window of its own, in the desktop app. */
export const openInWindow = (id: string) =>
	openNoteWindow(id).catch((e) => toasts.error(`Couldn't open a window for it. ${String(e)}`));

/** Sends a subnotebook to the trash, with a way back. */
export const trashSubnotebook = (ws: string, p: { id: string; name: string }) =>
	tracked(`Moved "${p.name}" to the trash`, () => setSubnotebookDeleted(ws, p.id, true));

/** Puts a subnotebook away, or brings it back. */
export const archiveSubnotebook = (
	ws: string,
	p: { id: string; name: string },
	archived: boolean
) =>
	tracked(archived ? `Archived "${p.name}"` : `"${p.name}" is back in the notebook`, () =>
		setSubnotebookArchived(ws, p.id, archived)
	);

/** Takes a note out of the archive, with what went there with it. */
export const takeOutNote = (ws: string, note: Note) =>
	tracked(`"${noteTitle(note)}" is back in its list`, () => unarchiveNote(ws, note.id));

/** Takes a saved search away, with a way back. */
export const removeSearch = (ws: string, s: { id: string; name: string }) =>
	tracked(`Removed the saved search "${s.name}"`, () => deleteSearch(ws, s.id));

/** A saved search's menu: in the sidebar, and in the list a phone has. */
export function searchMenu(ws: string, id: string): MenuSpec | null {
	const list = engine.replica(ws)?.searches() ?? [];
	const at = list.findIndex((s) => s.id === id);
	const search = list[at];
	if (!search) return null;
	const href = searchHref(id);
	const items: MenuItem[] = [
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved in searchHref
		{ id: 'open', label: 'Open', run: () => goto(href) },
		...newTab(href),
		{ id: 'rename', label: 'Rename', run: () => ui.saveSearch({ id }) }
	];
	if (at > 0) items.push({ id: 'up', label: 'Move up', run: () => moveSearch(ws, id, -1) });
	if (at < list.length - 1)
		items.push({ id: 'down', label: 'Move down', run: () => moveSearch(ws, id, 1) });
	items.push(sep, {
		id: 'remove',
		label: 'Remove',
		danger: true,
		run: () => removeSearch(ws, search)
	});
	return { name: search.name, kind: 'saved search actions', items };
}

/** Keeps a note or a subnotebook at hand, or no longer. */
export function favoriteItem(ws: string, kind: 'note' | 'subnotebook', id: string): MenuAction {
	return isFavorite(ws, id)
		? {
				id: 'favorite',
				label: 'Remove from favorites',
				run: () => tracked('Removed from favorites', () => removeFavorite(ws, id))
			}
		: {
				id: 'favorite',
				label: 'Add to favorites',
				run: () => tracked('Added to favorites', () => addFavorite(ws, kind, id))
			};
}

/** Asks how a subnotebook or some notes are to be exported. */
export const exportItem = (what: Exporting): MenuAction => ({
	id: 'export',
	label: 'Export…',
	run: () => ui.exportFrom(what)
});

/** A favorite's menu: in the sidebar, and in the list a phone has. */
export function favoriteMenu(ws: string, id: string): MenuSpec | null {
	const list = atHand(ws);
	const at = list.findIndex((f) => f.id === id);
	const f = list[at];
	if (!f) return null;
	const href = f.note ? noteHref(f.note) : subnotebookHref(id);
	const items: MenuItem[] = [
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved above
		{ id: 'open', label: 'Open', run: () => goto(href) },
		...newTab(href)
	];
	if (at > 0) items.push({ id: 'up', label: 'Move up', run: () => moveFavorite(ws, id, -1) });
	if (at < list.length - 1)
		items.push({ id: 'down', label: 'Move down', run: () => moveFavorite(ws, id, 1) });
	items.push(sep, favoriteItem(ws, f.note ? 'note' : 'subnotebook', id));
	return { name: f.name, kind: 'favorite actions', items };
}

/** A subnotebook's menu: in the sidebar, in the list of them, and at its own title. */
export function subnotebookMenu(ws: string, subnotebookId: string): MenuSpec | null {
	const replica = engine.replica(ws);
	const subnotebook = replica?.subnotebook(subnotebookId);
	if (!replica || !subnotebook || subnotebook.deletedAt) return null;
	const edits = mayEdit(ws, subnotebook.id);
	const items: MenuItem[] = [
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved in subnotebookHref
		{ id: 'open', label: 'Open', run: () => goto(subnotebookHref(subnotebook.id)) },
		...newTab(subnotebookHref(subnotebook.id))
	];
	if (edits && !subnotebook.archivedAt)
		items.push({
			id: 'new',
			label: 'New note in it',
			run: () => newNoteIn(ws, subnotebook.id)
		});
	if (edits)
		items.push({
			id: 'details',
			label: 'Edit details',
			run: () => ui.editSubnotebook(subnotebook.id)
		});
	if (may(canOrganize) && !subnotebook.archivedAt) {
		const list = replica.subnotebooks();
		const at = list.findIndex((p) => p.id === subnotebook.id);
		if (at > 0)
			items.push({
				id: 'up',
				label: 'Move up',
				run: () => moveSubnotebook(ws, subnotebook.id, -1)
			});
		if (at < list.length - 1)
			items.push({
				id: 'down',
				label: 'Move down',
				run: () => moveSubnotebook(ws, subnotebook.id, 1)
			});
	}
	if (
		!session.local &&
		session.notebook &&
		!session.notebook.isPersonal &&
		canShare(session.notebook.role)
	)
		items.push({
			id: 'share',
			label: 'Share with guests',
			run: () => ui.shareSubnotebook(subnotebook.id)
		});
	items.push({
		id: 'link',
		label: 'Copy link',
		run: () => copyLink(subnotebookHref(subnotebook.id))
	});
	items.push(favoriteItem(ws, 'subnotebook', subnotebook.id));
	items.push(sep, exportItem({ ws, name: subnotebook.name, subnotebookId: subnotebook.id }));
	if (edits && !subnotebook.archivedAt)
		items.push({
			id: 'import',
			label: 'Import into it…',
			run: () => ui.importInto({ ws, name: subnotebook.name, subnotebookId: subnotebook.id })
		});
	const last: MenuItem[] = [];
	if (edits)
		last.push({
			id: 'archive',
			label: subnotebook.archivedAt ? 'Take out of the archive' : 'Archive',
			run: () => archiveSubnotebook(ws, subnotebook, !subnotebook.archivedAt)
		});
	if (mayRun(ws, subnotebook.id))
		last.push({
			id: 'delete',
			label: 'Move to the trash',
			danger: true,
			run: () => trashSubnotebook(ws, subnotebook)
		});
	if (last.length) items.push(sep, ...last);
	return { name: subnotebook.name, kind: 'subnotebook actions', items };
}

/** Makes a note at the top of a subnotebook and opens it. */
async function newNoteIn(ws: string, subnotebookId: string) {
	const id = await createNote(ws, { subnotebookId });
	freshNote.set({ id, named: false, body: '' });
	// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved in placeHref
	await goto(placeHref(subnotebookId, id), { reset: false });
}

/** What several notes picked in the list can do together, from the menu of any of them. */
export function pickedMenu(p: {
	count: number;
	move: () => unknown;
	tag: () => unknown;
	/** What is not done to daily notes. */
	arrange: {
		/** Whether all of them are pinned, and pinning those that aren't, or unpinning them. */
		pinned: boolean;
		pin: () => unknown;
		merge: () => unknown;
		archive: () => unknown;
	} | null;
	export: () => unknown;
	remove: () => unknown;
	clear: () => unknown;
}): MenuSpec {
	return {
		name: `${p.count} selected`,
		kind: 'selection actions',
		items: [
			{ id: 'move', label: 'Move to…', command: 'note.move', run: p.move },
			{ id: 'tags', label: 'Tags…', command: 'note.tag', run: p.tag },
			...(p.arrange
				? [
						{
							id: 'pin',
							label: p.arrange.pinned ? 'Unpin' : 'Pin to the top',
							command: 'note.pin' as const,
							run: p.arrange.pin
						},
						{ id: 'merge', label: 'Merge…', run: p.arrange.merge },
						{ id: 'archive', label: 'Archive', run: p.arrange.archive }
					]
				: []),
			{ id: 'export', label: 'Export…', run: p.export },
			{ id: 'none', label: 'Select none', command: 'note.pick-none', run: p.clear },
			sep,
			{
				id: 'delete',
				label: 'Move to the trash',
				command: 'note.delete',
				danger: true,
				run: p.remove
			}
		]
	};
}

/** A note's menu, in the tree, doing what Notes.svelte does. */
export function noteMenu(p: {
	id: string;
	title: string;
	href: string;
	/** Whether it can be changed by the person asking; one who only reads gets the rest. */
	may: boolean;
	open: () => unknown;
	newUnder: () => unknown;
	rename: () => unknown;
	history: () => unknown;
	/** Asks where it goes: another note, or another place. */
	move: () => unknown;
	/** Asks which tags it has. */
	tag: () => unknown;
	remove: () => unknown;
	/** Whether it is among those picked in the list, and picking or unpicking it. */
	picked: boolean;
	pick: () => unknown;
	/** Whether the note is locked (noteLock.ts), and locking or unlocking it. */
	locked: boolean;
	lock: () => unknown;
	/** What else is done to it, the same here and in its own menu (Notes.svelte). */
	more: MenuItem[];
	/** Why it can't be renamed, moved or deleted just now, or null. */
	why: { rename: string | null; move: string | null; delete: string | null };
}): MenuSpec {
	const read: MenuItem[] = [
		{ id: 'open', label: 'Open', command: 'note.open', run: p.open },
		...(isDesktop()
			? [{ id: 'window', label: 'Open in its own window', run: () => openInWindow(p.id) }]
			: newTab(p.href))
	];
	const link: MenuItem = { id: 'link', label: 'Copy link', run: () => copyLink(p.href) };
	if (!p.may) return { name: p.title, kind: 'note actions', items: [...read, link, ...p.more] };
	const items: MenuItem[] = [
		...read,
		{
			id: 'pick',
			label: p.picked ? 'Unselect' : 'Select',
			command: 'note.pick',
			run: p.pick
		},
		{ id: 'new', label: 'New note under it', command: 'note.new', run: p.newUnder },
		{
			id: 'rename',
			label: 'Rename',
			command: 'note.rename',
			run: p.rename,
			unavailable: p.why.rename ?? undefined
		},
		link,
		{ id: 'history', label: 'History', run: p.history },
		{
			id: 'move',
			label: 'Move to…',
			command: 'note.move',
			run: p.move,
			unavailable: p.why.move ?? undefined
		},
		{
			id: 'tags',
			label: 'Tags…',
			command: 'note.tag',
			run: p.tag,
			unavailable: p.locked ? 'This note is locked. Unlock it to change its tags.' : undefined
		},
		{ id: 'lock', label: p.locked ? 'Unlock' : 'Lock', command: 'note.lock', run: p.lock },
		...p.more,
		sep,
		{
			id: 'delete',
			label: 'Move to the trash',
			command: 'note.delete',
			danger: true,
			run: p.remove,
			unavailable: p.why.delete ?? undefined
		}
	];
	return { name: p.title, kind: 'note actions', items };
}
