<script lang="ts">
	// The notes of a subnotebook in a tree, or a person's unfiled ones in a list,
	// which folds away, beside the note shown. On a phone the list and the note
	// take the screen in turn.
	import ArrowDownUp from '@lucide/svelte/icons/arrow-down-up';
	import Ellipsis from '@lucide/svelte/icons/ellipsis';
	import LayoutTemplate from '@lucide/svelte/icons/layout-template';
	import ListChecks from '@lucide/svelte/icons/list-checks';
	import PanelLeft from '@lucide/svelte/icons/panel-left';
	import Plus from '@lucide/svelte/icons/plus';
	import { tick, untrack } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import { goto } from '$app/navigation';
	import { announce } from '../../announce.svelte';
	import { messageOf } from '../../api/client';
	import type { MenuItem, MenuSource } from '../../contextMenu.svelte';
	import type { CommandId } from '../../keys/commands';
	import { here } from '../../keys/here.svelte';
	import { keymap } from '../../keys/keymap.svelte';
	import { layout, NOTE_TREE } from '../../layout.svelte';
	import { isLocked, LOCKED_MESSAGE, lockReason } from '../../noteLock';
	import { noteByItself } from '../../noteWindow';
	import { noteHref, noteTitle, placeHref, placeName, whereIs } from '../../notes';
	import { listedNotes, SORT_NAMES } from '../../noteOrder';
	import { mayEdit } from '../../subnotebookRole';
	import { canOrganize } from '../../roles';
	import { session } from '../../session.svelte';
	import { createSubnotebook, updateSubnotebook } from '../../sync/data';
	import { engine } from '../../sync/engine.svelte';
	import { SORTS, type Note } from '../../sync/entities';
	import {
		archiveNotes,
		createNote,
		deleteNotes,
		moveNotes,
		pinNotes,
		restoreNote,
		setNoteLock,
		whatGoes
	} from '../../sync/notes';
	import { makeNote } from '../../sync/unmade';
	import { toasts } from '../../toasts.svelte';
	import { under } from '../../tree';
	import { typing, ui } from '../../ui.svelte';
	import Button from '../Button.svelte';
	import EmptyState from '../EmptyState.svelte';
	import FileText from '@lucide/svelte/icons/file-text';
	import NameIcon from '../NameIcon.svelte';
	import SheetButton from '../SheetButton.svelte';
	import Splitter from '../Splitter.svelte';
	import type { Days } from './days';
	import { isFavorite } from '../../sync/favorites';
	import { way } from '../../opened.svelte';
	import { freshNote } from './fresh.svelte';
	import { lastNote, rememberNote } from './lastNote';
	import { leavesOthers } from './leaving';
	import type { Picked } from './NoteChoice.svelte';
	import { findNotes } from './noteList';
	import NoteList from './NoteList.svelte';
	import NoteTree, { unfold } from './NoteTree.svelte';
	// Not loaded when asked for: what is typed right after M or T is for their fields, and
	// until they had the keyboard it would be keys pressed on the list.
	import MoveTo from './MoveTo.svelte';
	import NotePicker from './NotePicker.svelte';
	import CarriedNotes from './CarriedNotes.svelte';
	import { carrying, type Load } from './carrying.svelte';
	import NoteView from './NoteView.svelte';
	import PickBar from './PickBar.svelte';
	import TagBox from './TagBox.svelte';
	import { Picking, treeOrder } from './picking.svelte';
	import { insist, part } from '../../part';

	interface Props {
		ws: string;
		/** The subnotebook whose notes these are, or null for this person's Unfiled. */
		subnotebookId: string | null;
		/** The note asked for, or null for the one last open. */
		noteId: string | null;
		/** The template asked for: its ID, or "list" for all of them. */
		template?: string | null;
		heading?: 'h1' | 'h2' | 'h3';
		/** For this person's daily notes: the days, and the one shown (DailyNotes.svelte). */
		days?: Days | null;
		/** Goes elsewhere here, by its address; resolves once it is shown. */
		go: (
			to: { note?: string | null; template?: string | null; thread?: null },
			replace?: boolean
		) => Promise<void> | void;
	}
	let {
		ws,
		subnotebookId,
		noteId,
		template = null,
		heading = 'h2',
		days = null,
		go
	}: Props = $props();

	const phoneQuery = new MediaQuery('max-width: 720px');
	const phone = $derived(phoneQuery.current);
	const replica = $derived(engine.replica(ws));
	/** Templates are the whole notebook's, so its guests only use them. */
	const organize = $derived(!session.notebook || canOrganize(session.notebook.role));
	const editable = $derived(!!days || mayEdit(ws, subnotebookId));
	const unfiled = $derived(!days && subnotebookId === null);
	/** In the order they are listed. */
	const notes = $derived(days?.list ?? (replica ? listedNotes(replica, subnotebookId) : []));
	const sortBy = $derived(replica?.anySubnotebook(subnotebookId ?? '')?.sortBy ?? 'hand');
	const sortMenu = () => ({
		name: 'Sort the notes',
		kind: 'for everyone who sees this subnotebook',
		items: SORTS.map((by) => ({
			id: by,
			label: SORT_NAMES[by],
			checked: by === sortBy,
			run: async () => {
				await updateSubnotebook(ws, subnotebookId!, { sort_by: by });
				announce(`Sorted: ${SORT_NAMES[by]}`);
			}
		}))
	});
	const place = $derived(days ? 'Daily notes' : replica ? placeName(replica, subnotebookId) : '');
	const emptyHint = $derived(
		unfiled
			? 'A quick note starts here, and stays until you move it to a subnotebook.'
			: 'Anything worth keeping can go here.'
	);
	const colors = $derived(new Map((replica?.templates() ?? []).map((t) => [t.id, t.color])));

	const where = $derived(subnotebookId ?? `unfiled/${ws}`);
	// The note asked for; with none asked, the one last open here, else the
	// first. A phone starts with the list.
	const note = $derived.by((): Note | undefined => {
		if (template) return undefined;
		if (days) return days.note;
		// One that someone moves elsewhere stays open: it may be in the middle of a sentence.
		const at = untrack(() => shown);
		const moved = at && (noteId ? noteId === at : !phone) ? replica?.note(at) : undefined;
		if (moved && !moved.deletedAt && moved.subnotebookId !== subnotebookId) return moved;
		if (noteId) return notes.find((p) => p.id === noteId) ?? putAway(noteId);
		if (phone) return undefined;
		const last = untrack(() => lastNote(where));
		return (
			notes.find((p) => p.id === last) ??
			(unfiled ? undefined : notes.find((p) => !p.parentId)) ??
			notes[0]
		);
	});
	/** One in the archive is in no list, and opens from there, from search and by a link. */
	function putAway(id: string): Note | undefined {
		const p = replica?.note(id);
		return p?.archivedAt && !p.deletedAt && p.subnotebookId === subnotebookId ? p : undefined;
	}
	$effect(() => {
		if (note?.archivedAt) return;
		if (note && !days && note.subnotebookId === subnotebookId) rememberNote(where, note.id);
	});
	/** The note shown, once it is one: a day not written in yet is none. */
	const visited = $derived(note && replica?.isLive(note.id) ? note.id : null);
	$effect(() => {
		const [notebook, id] = [ws, visited];
		if (id) return untrack(() => way.show(notebook, id));
	});
	/** The note on the screen, unless it is this person who takes it elsewhere. */
	let shown: string | null = null;
	let told: string | null = null;
	$effect(() => {
		shown = note?.id ?? null;
		const to =
			note && !days && note.subnotebookId !== subnotebookId ? note.subnotebookId : undefined;
		if (to === undefined || !note || !replica) return void (told = null);
		if (told === `${note.id} ${to}`) return;
		told = `${note.id} ${to}`;
		toasts.show(`"${noteTitle(note)}" was moved to ${placeName(replica, to)}`);
	});
	/** The notes beside one: those here, or those where it was moved to. */
	const beside = (p: Note): Note[] =>
		p.archivedAt
			? (replica?.withArchived(p.subnotebookId) ?? [])
			: !days && p.subnotebookId === subnotebookId
				? notes
				: replica
					? listedNotes(replica, p.subnotebookId)
					: [];
	// Words of this person's that lose their place on a note are kept, the note open or not.
	$effect(() => {
		const notebook = ws;
		let stop: (() => void) | undefined;
		let gone = false;
		void insist(() => import('../../sync/lostInNotes.svelte')).then(({ followNotes }) => {
			if (!gone) stop = followNotes(notebook);
		});
		return () => {
			gone = true;
			stop?.();
		};
	});
	/** The note asked for is not among these: deleted, moved, or never here. */
	const missing = $derived(noteId && !note && !template ? replica?.note(noteId) : undefined);

	// The list, folded away or not, remembered on this device.
	const TREE = 'preston.note.tree';
	let treeOpen = $state(read() !== 'closed');
	function read(): string | null {
		try {
			return localStorage.getItem(TREE);
		} catch {
			return null;
		}
	}
	const listShown = $derived(
		!noteByItself() && (phone ? (days ? days.listed : !note && !noteId) && !template : treeOpen)
	);
	let view = $state<{
		flush(): Promise<void>;
		rename(): void;
		showHistory(): void;
		focusTree(): void;
	}>();
	let hideButton = $state<HTMLButtonElement>();
	async function toggleTree() {
		if (phone && days) return void days.showList();
		if (phone) return void go({ note: null, template: null, thread: null });
		treeOpen = !treeOpen;
		try {
			localStorage.setItem(TREE, treeOpen ? 'open' : 'closed');
		} catch {
			// Kept for this visit only.
		}
		await tick();
		if (treeOpen) hideButton?.focus();
		else view?.focusTree();
	}
	/** Keys on the bar about those picked do what they do on a row. */
	function barKeys(e: KeyboardEvent) {
		const id = keymap.match('note', e);
		if (id === 'note.move') movingPicked = true;
		else if (id === 'note.delete') void remove(picking.picked);
		else if (id === 'note.pick-all') picking.all();
		else return;
		e.preventDefault();
	}
	function clearPicked() {
		const next = rowAfter(new Set());
		picking.clear();
		void refocus(next);
	}
	function keys(e: KeyboardEvent) {
		if (e.key === 'Escape' && !e.defaultPrevented && picking.on && !typing(e)) {
			if ((e.target as Element | null)?.closest?.('dialog[open], [role="menu"]')) return;
			e.preventDefault();
			return clearPicked();
		}
	}
	$effect(() => here.set('tree', () => void toggleTree()));

	let words = $state('');
	const found = $derived(words.trim() ? findNotes(notes, words) : null);
	$effect(() => {
		if (found) announce(`${found.length} ${found.length === 1 ? 'note' : 'notes'} found`, 500);
	});

	const open = (id: string) =>
		days ? days.open(id) : go({ note: id, template: null, thread: null });
	const openTemplates = (id = 'list') => go({ template: id });

	// Making a note. One in Unfiled starts at once; one in a subnotebook asks what
	// it starts from.
	let making = $state.raw<{ under: Note | null } | null>(null);
	async function made(id: string, named: boolean, body: string) {
		words = '';
		freshNote.set({ id, named, body });
		await open(id);
	}
	async function newNote(over: Note | null) {
		if (days && !over) return days.showToday();
		// Under one that was moved elsewhere while it was open: there.
		if (!days && over && over.subnotebookId !== subnotebookId)
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- placeHref resolves it
			return void goto(placeHref(over.subnotebookId, over.id));
		if (!editable) return;
		if (days && over) makeNote(over.id);
		if (over ? over.subnotebookId : !unfiled) return void (making = { under: over });
		await made(
			await createNote(ws, { subnotebookId: null, parentId: over?.id ?? null }),
			false,
			''
		);
	}
	/** A note beside the one shown, or under it when that is a note of notes. */
	function newHere() {
		if (unfiled || days) return void newNote(null);
		const kids = note && notes.some((p) => p.parentId === note.id);
		void newNote((kids ? note : notes.find((p) => p.id === note?.parentId)) ?? null);
	}

	// Picking several, to move or delete them together.
	const picking = new Picking(
		() => (!editable ? [] : unfiled || days ? notes : treeOrder(notes)),
		(n) => announce(n ? `${n} selected` : 'None selected')
	);
	const pick = $derived(editable ? picking : null);
	const plural = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'note' : 'notes'}`;

	/** The notes whose tags are asked about, by their IDs, and what it is asked beside. */
	let tagging = $state.raw<{ ids: string[]; by: Element | null } | null>(null);
	const askTags = (ids: string[], by: Element | null) => (tagging = { ids, by });
	const tagPicked = () =>
		askTags(
			picking.picked.map((p) => p.id),
			pickBar()
		);
	function tagOne(p: Note, by: Element | null) {
		if (isLocked(p)) return void toasts.show(LOCKED_MESSAGE);
		makeNote(p.id);
		askTags([p.id], by);
	}
	/** Those picked, else the note the keyboard is on in the list, else the one shown. */
	function tagHere() {
		if (picking.picked.length) return tagPicked();
		const row = document.activeElement?.closest<HTMLElement>('[data-note-row]');
		const on = notes.find((p) => p.id === row?.dataset.noteRow);
		if (on) return tagOne(on, row!);
		if (note && mayEdit(ws, note.subnotebookId))
			tagOne(note, document.querySelector('[data-add-tag]'));
	}
	$effect(() => {
		if (editable) return here.set('tag', tagHere);
	});
	// Another note shown, or none: what was being typed for the last one goes with it.
	const shownId = $derived(note?.id);
	$effect(() => {
		void shownId;
		void subnotebookId;
		untrack(() => (tagging = null));
	});

	let moving = $state.raw<Note | null>(null);
	/** Asking where the notes picked go. */
	let movingPicked = $state(false);
	/** A move out of what others see, asked about before it is done. */
	let asking = $state.raw<{ what: Note[]; moved: Note[]; to: Picked } | null>(null);
	/** Where a note can go: here first, then Unfiled and every subnotebook its reader may write in. */
	const places = $derived.by((): (string | null)[] => {
		if (!moving || !replica) return [];
		const all = [
			null,
			...replica
				.subnotebooks()
				.map((p) => p.id)
				.filter((id) => mayEdit(ws, id))
		];
		return [subnotebookId, ...all.filter((id) => id !== subnotebookId)];
	});
	const inside = $derived(
		new Set(moving ? [moving, ...under(beside(moving), moving.id)].map((p) => p.id) : [])
	);

	/** What goes when these do: they and all that is under them, by ID, and whether the note shown does. */
	function going(what: Note[]) {
		const { moved, stayed } = whatGoes(
			ws,
			what.map((p) => p.id)
		);
		const ids = new Set(moved.flatMap((p) => [p, ...under(beside(p), p.id)].map((x) => x.id)));
		return {
			moved,
			stayed,
			ids,
			along: ids.size - moved.length,
			leaves: !!note && ids.has(note.id)
		};
	}
	/** Why some of several did not go. */
	const whyStayed = (stayed: Note[]) =>
		stayed.length === 1
			? `"${noteTitle(stayed[0])}" stayed, because it or a note under it is locked`
			: `${plural(stayed.length)} stayed, because they or notes under them are locked`;
	/** One locked note is told of in its own words, as from its menu. */
	const refused = (what: Note[], stayed: Note[], action: 'move' | 'delete') =>
		toasts.show(
			(what.length === 1 && lockReason(beside(what[0]), what[0].id, action)) || whyStayed(stayed)
		);

	/** Asks first if someone else loses them. */
	function askThenMove(what: Note[], to: Picked) {
		if (!what.length) return;
		const { moved } = going(what);
		if (leavesOthers(ws, moved, to.subnotebookId)) asking = { what, moved, to };
		else void moveTo(what, to);
	}
	/** Moves them, first making the subnotebook they go to when it is given by a name. */
	async function moveTo(what: Note[], to: Picked | { note: null; name: string }) {
		const r = replica;
		if (!r) return;
		const { moved, stayed, ids, ...gone } = going(what);
		if (!moved.length) return refused(what, stayed, 'move');
		const parentId = to.note?.id ?? null;
		const were = what.some((p) => picking.has(p.id));
		const elsewhere = 'name' in to || moved.some((p) => p.subnotebookId !== to.subnotebookId);
		// A day is shown wherever its note is.
		const leaves = elsewhere && gone.leaves && !days ? note : undefined;
		const next = elsewhere ? rowAfter(ids) : undefined;
		if (note && ids.has(note.id)) await view?.flush();
		if (leaves) shown = null;
		let place = 'name' in to ? null : to.subnotebookId;
		// One step to undo, the subnotebook made for them too.
		const { done, undo } = engine.track(async () => {
			if ('name' in to) place = await createSubnotebook(ws, { name: to.name });
			await moveNotes(
				ws,
				what.map((p) => p.id),
				{ subnotebookId: place, parentId }
			);
		});
		await done;
		if (parentId) unfold([parentId]);
		settle(were, stayed);
		// Not waited for: the list may go on to another note before it is over.
		if (leaves) void go({ note: null, template: null, thread: null }, true);
		await refocus(next);
		toasts.show(
			[
				`Moved ${moved.length === 1 ? `"${noteTitle(moved[0])}"` : plural(moved.length)} ${to.note ? `under "${noteTitle(to.note)}"` : `to ${placeName(r, place)}`}`,
				...(stayed.length ? [whyStayed(stayed)] : [])
			].join('. '),
			{ onundo: () => void undo().then((ok) => (ok && leaves ? open(leaves.id) : undefined)) }
		);
	}
	/** Moves the notes picked to a subnotebook, or to one made for them. */
	function movePicked(to: { subnotebookId: string | null } | { name: string }) {
		if ('name' in to) void moveTo(picking.picked, { note: null, ...to });
		else askThenMove(picking.picked, { note: null, ...to });
	}

	/** What a note dragged from the list takes along to a place in the left pane. */
	function carry(id: string): Load | null {
		const one = notes.find((p) => p.id === id);
		const r = replica;
		if (!one || !r || !editable) return null;
		const what = picking.has(id) ? picking.picked : [one];
		const name = (place: string | null) => placeName(r, place);
		return {
			one,
			notes: what,
			name,
			why: (place) =>
				place === subnotebookId
					? `Already in ${name(place)}`
					: mayEdit(ws, place)
						? null
						: `You can't add notes to ${name(place)}`,
			drop: (place) => askThenMove(what, { note: null, subnotebookId: place })
		};
	}
	$effect(() => () => carrying.cancel());

	async function remove(what: Note[]) {
		const { moved, stayed, ids, along, leaves } = going(what);
		if (!moved.length) return refused(what, stayed, 'delete');
		const were = what.some((p) => picking.has(p.id));
		const next = rowAfter(ids);
		const at = note;
		const { done, undo } = engine.track(() =>
			deleteNotes(
				ws,
				what.map((p) => p.id)
			)
		);
		await done;
		settle(were, stayed);
		if (leaves && !note?.day)
			await go(
				{ note: moved.length === 1 ? moved[0].parentId : null, template: null, thread: null },
				true
			);
		await refocus(next);
		const under = moved.length === 1 ? 'it' : 'them';
		toasts.show(
			[
				`Moved ${moved.length === 1 ? `"${noteTitle(moved[0])}"` : plural(moved.length)}${along ? ` and ${plural(along)} under ${under}` : ''} to the trash`,
				...(stayed.length ? [whyStayed(stayed)] : [])
			].join('. '),
			{
				onundo: () =>
					void undo().then((ok) =>
						ok && leaves ? open(moved.length === 1 ? moved[0].id : at!.id) : undefined
					)
			}
		);
	}
	/**
	 * After those picked went: none is but those that stayed, also once Undo has them
	 * back. `were` is whether they were the ones picked, asked before they went.
	 */
	function settle(were: boolean, stayed: Note[]) {
		if (!were) return;
		picking.byRow = false;
		picking.only(stayed.map((p) => p.id));
	}

	const rowOf = (id: string) =>
		document.querySelector<HTMLElement>(`[data-note-row="${CSS.escape(id)}"]`);
	const pickBar = () => document.querySelector<HTMLElement>('[data-pick-bar]');
	/**
	 * When the keyboard is on a row that goes, on the bar about those picked or in a
	 * dialog that asks about them, the row it goes to once they are gone. Null when
	 * there is none, undefined when the keyboard is somewhere else.
	 */
	function rowAfter(ids: Set<string>): string | null | undefined {
		const rows = [...document.querySelectorAll<HTMLElement>('[data-note-row]')].map(
			(el) => el.dataset.noteRow!
		);
		const at = Math.max(
			0,
			rows.findIndex((r) => ids.has(r))
		);
		const focused = document.activeElement;
		const here =
			!!pickBar()?.contains(focused) ||
			!!focused?.closest('dialog[open]') ||
			rows.some((r) => ids.has(r) && rowOf(r)?.contains(focused));
		if (!here) return undefined;
		const stays = (r: string) => !ids.has(r);
		return rows.slice(at).find(stays) ?? rows.slice(0, at).findLast(stays) ?? null;
	}
	async function refocus(next: string | null | undefined) {
		if (next === undefined) return;
		await tick();
		// Not taken from anything that has it by now.
		const now = document.activeElement;
		if (now && now !== document.body && now.isConnected && !pickBar()?.contains(now)) return;
		(next ? rowOf(next) : document.querySelector<HTMLElement>('#place-notes .tool.new'))?.focus();
	}

	const show = async (id: string, then?: () => void) => {
		await open(id);
		await tick();
		then?.();
	};
	async function toggleLock(p: Note) {
		const on = !isLocked(p);
		if (on && p.id === note?.id) await view?.flush();
		await setNoteLock(ws, p.id, on);
		announce(on ? `Locked ${noteTitle(p)}` : `Unlocked ${noteTitle(p)}`);
	}
	function askMove(p: Note) {
		const why = lockReason(beside(p), p.id, 'move');
		if (why) toasts.show(why);
		else moving = p;
	}
	/** Pins notes to the top of their list, or unpins them if all are. */
	async function pin(what: Note[]) {
		const on = what.some((p) => !p.pinnedAt);
		await pinNotes(
			ws,
			what.filter((p) => !p.pinnedAt === on).map((p) => p.id),
			on
		);
		const said = what.length === 1 ? noteTitle(what[0]) : plural(what.length);
		announce(on ? `Pinned ${said} to the top` : `Unpinned ${said}`);
	}
	/** Puts notes in the archive, with what is under each. */
	async function archive(what: Note[]) {
		const ids = new Set(what.flatMap((p) => [p, ...under(beside(p), p.id)]).map((p) => p.id));
		const were = what.some((p) => picking.has(p.id));
		const next = rowAfter(ids);
		const at = note && ids.has(note.id) ? note : undefined;
		if (at) await view?.flush();
		const top = what.length === 1 ? what[0] : null;
		const { done, undo } = engine.track(() =>
			archiveNotes(
				ws,
				what.map((p) => p.id)
			)
		);
		await done;
		settle(were, []);
		if (at) await go({ note: top?.parentId ?? null, template: null, thread: null }, true);
		await refocus(next);
		toasts.show(`Archived ${top ? `"${noteTitle(top)}"` : plural(what.length)}`, {
			onundo: () => void undo().then((ok) => (ok && at ? open(at.id) : undefined))
		});
	}
	const takeOut = (p: Note) => void import('../../menus').then((m) => m.takeOutNote(ws, p));
	/** The note whose icon is being chosen. */
	let marking = $state.raw<Note | null>(null);
	/** Makes a copy of a note, with what is under it, and opens that. */
	async function duplicate(p: Note) {
		try {
			if (p.id === note?.id) await view?.flush();
			const { duplicateNote } = await import('../../sync/onServer');
			const id = await duplicateNote(ws, p);
			await open(id);
			toasts.show(`Made a copy of "${noteTitle(p)}"`, {
				onundo: () => void remove([replica!.note(id)!])
			});
		} catch (err) {
			toasts.error(messageOf(err));
		}
	}
	/** The notes about to be merged, and the one about to be split. */
	let merging = $state.raw<Note[] | null>(null);
	let splitting = $state.raw<Note | null>(null);
	async function merge(into: Note, others: Note[]) {
		try {
			await view?.flush();
			const { mergeNotes } = await import('../../sync/onServer');
			await mergeNotes(
				ws,
				into.id,
				others.map((n) => n.id)
			);
			picking.clear();
			await open(into.id);
			toasts.show(
				`Merged ${plural(others.length)} into "${noteTitle(into)}". ${others.length === 1 ? 'It is' : 'They are'} in the trash.`
			);
		} catch (err) {
			toasts.error(messageOf(err));
		}
	}
	async function split(p: Note) {
		splitting = null;
		try {
			await view?.flush();
			const { splitNote } = await import('../../sync/onServer');
			const made = await splitNote(ws, p.id);
			await open(p.id);
			toasts.show(`Made ${plural(made.length)} under "${noteTitle(p)}"`);
		} catch (err) {
			toasts.error(messageOf(err));
		}
	}
	/** What else is done to a note, the same in its row's menu and in its own. */
	function more(p: Note): MenuItem[] {
		const always: MenuItem[] = [
			...(replica?.isLive(p.id) ? [favorite(p)] : []),
			{ id: 'export', label: 'Export…', run: () => exportNotes([p]) }
		];
		if (days || !mayEdit(ws, p.subnotebookId)) return always;
		return [
			...always,
			{
				id: 'pin',
				label: p.pinnedAt ? 'Unpin' : 'Pin to the top',
				command: 'note.pin',
				run: () => pin([p])
			},
			{
				id: 'icon',
				label: 'Icon…',
				unavailable: isLocked(p) ? 'This note is locked. Unlock it to change its icon.' : undefined,
				run: () => (marking = p)
			},
			...(p.day ? [] : [{ id: 'duplicate', label: 'Duplicate', run: () => duplicate(p) }]),
			...(p.day || !/^#{1,6} /m.test(p.body)
				? []
				: [
						{
							id: 'split',
							label: 'Split at its headings…',
							unavailable: isLocked(p) ? 'This note is locked. Unlock it to split it.' : undefined,
							run: () => (splitting = p)
						}
					]),
			p.archivedAt
				? { id: 'archive', label: 'Take out of the archive', run: () => takeOut(p) }
				: { id: 'archive', label: 'Archive', run: () => archive([p]) }
		];
	}
	const exportNotes = (what: Note[]) =>
		ui.exportFrom({
			ws,
			name: what.length === 1 ? noteTitle(what[0]) : plural(what.length),
			noteIds: what.map((n) => n.id)
		});
	/** Keeps a note at hand in the left pane, or no longer (menus.ts has it for the rest). */
	const favorite = (p: Note): MenuItem => ({
		id: 'favorite',
		label: isFavorite(ws, p.id) ? 'Remove from favorites' : 'Add to favorites',
		run: () => import('../../menus').then((m) => m.favoriteItem(ws, 'note', p.id).run?.())
	});
	/** What a key pressed on a row does (keys/commands.ts, "note"). */
	function command(id: CommandId, on: string) {
		const p = notes.find((x) => x.id === on);
		if (!p) return;
		if (id === 'note.open') return void open(on);
		if (!editable) return;
		switch (id) {
			case 'note.new':
				return void newNote(p);
			case 'note.rename':
				return isLocked(p) ? void toasts.show(LOCKED_MESSAGE) : void show(on, () => view?.rename());
			case 'note.pick':
				return picking.set(on, !picking.has(on), []);
			case 'note.move':
				return picking.picked.length ? void (movingPicked = true) : askMove(p);
			case 'note.lock':
				return void toggleLock(p);
			case 'note.pin':
				return days ? undefined : void pin([p]);
			case 'note.delete':
				return void remove(picking.picked.length ? picking.picked : [p]);
		}
	}

	/** A note's right-click menu, in the list: its items are menus.ts's. */
	function noteMenu(id: string): MenuSource {
		return () => {
			const p = notes.find((x) => x.id === id);
			if (!p) return null;
			// One picked with others: what is done, is done to all of them.
			if (picking.has(id) && picking.picked.length > 1)
				return import('../../menus').then((m) =>
					m.pickedMenu({
						count: picking.picked.length,
						move: () => (movingPicked = true),
						tag: tagPicked,
						arrange: days
							? null
							: {
									pinned: picking.picked.every((p) => p.pinnedAt),
									pin: () => pin(picking.picked),
									merge: () => (merging = notes.filter((n) => picking.has(n.id))),
									archive: () => archive(picking.picked)
								},
						export: () => exportNotes(picking.picked),
						remove: () => remove(picking.picked),
						clear: picking.clear
					})
				);
			return import('../../menus').then((m) =>
				m.noteMenu({
					id,
					title: noteTitle(p),
					href: noteHref(p),
					may: editable,
					open: () => show(id),
					newUnder: () => newNote(p),
					rename: () => show(id, () => view?.rename()),
					history: () => show(id, () => view?.showHistory()),
					move: () => askMove(p),
					tag: () => tagOne(p, rowOf(id)),
					remove: () => remove([p]),
					picked: picking.has(id),
					pick: () => picking.set(id, !picking.has(id), []),
					locked: isLocked(p),
					lock: () => toggleLock(p),
					more: more(p),
					why: {
						rename: lockReason(notes, id, 'rename'),
						move: lockReason(notes, id, 'move'),
						delete: lockReason(notes, id, 'delete')
					}
				})
			);
		};
	}
</script>

<svelte:window onkeydown={keys} />

{#snippet list(pick: Picking | null = null)}
	{#if unfiled || days}
		<NoteList
			{notes}
			current={note?.id ?? null}
			label={days ? 'Days' : 'Unfiled notes'}
			under={days?.under}
			{colors}
			menuOf={noteMenu}
			{pick}
			onopen={(id) => void open(id)}
			oncommand={command}
			{carry}
			touch={phone}
		/>
	{:else if notes.length}
		<NoteTree
			{ws}
			{notes}
			current={note?.id ?? null}
			label="Notes"
			{colors}
			fixed={!editable}
			menuOf={noteMenu}
			{pick}
			onopen={(id) => void open(id)}
			oncommand={command}
			{carry}
			touch={phone}
			byHand={sortBy === 'hand'}
		/>
	{/if}
{/snippet}

{#snippet overTitle()}
	{#if note?.archivedAt}{@render archivedNotice()}{/if}
	{@render days?.over?.()}
	{#if note?.icon}<p class="mark"><NameIcon icon={note.icon} usual={FileText} size={28} /></p>{/if}
{/snippet}
{#snippet archivedNotice()}
	<p class="notice" role="status">
		This note is archived.
		{#if note && mayEdit(ws, note.subnotebookId)}
			<Button size="sm" onclick={() => note && takeOut(note)}>Take it out</Button>
		{/if}
	</p>
{/snippet}

<div
	class="notes"
	class:folded={!listShown || phone}
	style:grid-template-columns={listShown && !phone
		? `${layout.noteTreeWidth}px minmax(0, 1fr)`
		: null}
>
	{#if listShown}
		<nav class="pane" id="place-notes" aria-label={`Notes in ${place}`}>
			{#if !phone}
				<div class="edge">
					<Splitter
						label="Resize the list of notes"
						controls="place-notes"
						value={layout.noteTreeWidth}
						min={NOTE_TREE.min}
						max={NOTE_TREE.max}
						grows="right"
						onresize={(px) => layout.setNoteTreeWidth(px)}
					/>
				</div>
			{/if}
			<div class="panehead">
				<svelte:element this={phone ? heading : 'span'} class="name"
					>{unfiled
						? `${notes.length.toLocaleString('en-US')} ${notes.length === 1 ? 'note' : 'notes'}`
						: days
							? 'Days'
							: 'Notes'}</svelte:element
				>
				{#if days?.menu}
					<SheetButton class="tool" label="More for daily notes" sheet={phone} menu={days.menu}
						><Ellipsis size={phone ? 20 : 15} /></SheetButton
					>
				{/if}
				{#if editable && !unfiled && !days && notes.length}
					<SheetButton
						class="tool"
						label="Sort the notes"
						title={`Sort the notes. Now: ${SORT_NAMES[sortBy]}`}
						sheet={phone}
						menu={sortMenu}><ArrowDownUp size={phone ? 20 : 15} /></SheetButton
					>
					<button
						class="tool"
						type="button"
						aria-label="Select notes"
						title="Select notes"
						aria-pressed={picking.byRow}
						onclick={() => {
							if (picking.on) picking.clear();
							else picking.byRow = true;
						}}><ListChecks size={phone ? 20 : 15} /></button
					>
				{/if}
				{#if editable}
					<button
						class="tool new"
						type="button"
						aria-label={days ? "Today's note" : 'New note'}
						title={days ? "Today's note" : 'New note'}
						onclick={newHere}><Plus size={phone ? 20 : 15} /></button
					>
				{/if}
				{#if !phone}
					<button
						class="tool"
						type="button"
						aria-label="Hide the list of notes"
						title="Hide the list of notes"
						aria-expanded="true"
						bind:this={hideButton}
						onclick={toggleTree}><PanelLeft size={15} /></button
					>
				{/if}
			</div>
			{#if notes.length || words}
				<input
					class="find"
					type="search"
					placeholder="Find a note"
					aria-label="Find a note"
					bind:value={words}
					onkeydown={(e) => {
						if (e.key === 'Escape' && words) {
							e.stopPropagation();
							words = '';
						} else if (e.key === 'Enter' && found?.[0]) void open(found[0].note.id);
					}}
				/>
			{/if}
			<div class="tree">
				{#if found}
					<ul class="found" aria-label="Notes found">
						{#each found as f (f.note.id)}
							<li>
								<button
									type="button"
									aria-current={f.note.id === note?.id ? 'page' : undefined}
									onclick={() => void open(f.note.id)}
								>
									<span class="found-title">{noteTitle(f.note)}</span>
									{#if f.text}<span class="found-in">{f.text}</span>
									{:else if notes.find((p) => p.id === f.note.parentId)}<span class="found-in"
											>in {noteTitle(notes.find((p) => p.id === f.note.parentId)!)}</span
										>{/if}
								</button>
							</li>
						{:else}
							<li class="none">Nothing found.</li>
						{/each}
					</ul>
				{:else if notes.length}
					{@render list(pick)}
				{:else}
					<p class="none">
						{days ? 'No days yet. The first starts with what you write today.' : 'No notes yet.'}
						<!-- A phone has only this list, with nothing beside it to say what goes here. -->
						{#if phone && !days}
							{emptyHint}
							{#if editable}<Button variant="primary" onclick={() => void newNote(null)}
									>Write the first note</Button
								>{/if}
						{/if}
					</p>
				{/if}
			</div>
			{#if picking.on}
				<PickBar
					count={picking.picked.length}
					every={picking.picked.length === notes.length}
					touch={phone}
					onkeys={barKeys}
					onmove={() => (movingPicked = true)}
					ontag={tagPicked}
					ondelete={() => void remove(picking.picked)}
					onall={picking.all}
					onclear={clearPicked}
				/>
			{:else if organize && !unfiled}
				<button class="foot" type="button" onclick={() => void openTemplates()}
					><LayoutTemplate size={phone ? 18 : 14} />Templates</button
				>
			{/if}
		</nav>
	{/if}
	{#if template}
		<div class="screen">
			{#if template === 'list' || !replica?.template(template)}
				{#await part(() => import('./Templates.svelte')) then { default: Templates }}
					<Templates
						{ws}
						{heading}
						{phone}
						onopen={(id) => void openTemplates(id)}
						onclose={() => void go({ template: null })}
					/>
				{/await}
			{:else}
				{@const shown = replica.template(template)!}
				{#await part(() => import('./TemplateEditor.svelte')) then { default: TemplateEditor }}
					{#key shown.id}
						<TemplateEditor {ws} template={shown} {heading} onclose={() => void openTemplates()} />
					{/key}
				{/await}
			{/if}
		</div>
	{:else if note}
		<NoteView
			bind:this={view}
			{ws}
			{note}
			notes={beside(note)}
			{heading}
			{phone}
			treeOpen={treeOpen && !noteByItself()}
			ontree={() => void toggleTree()}
			onopen={open}
			onnew={(p) => void newNote(p)}
			onmove={askMove}
			onremove={(p) => void remove([p])}
			ontag={tagOne}
			ontemplate={organize ? (id) => void openTemplates(id) : undefined}
			tree={list}
			{more}
			unmade={days?.unmade}
			over={note.archivedAt || note.icon ? overTitle : days?.over}
			end={days?.end}
		/>
	{:else if !listShown || !phone}
		<div class="screen">
			{#if !listShown}
				<p class="back">
					<Button onclick={() => void toggleTree()}>Show the list of notes</Button>
				</p>
			{/if}
			{#if days && !noteId}
				{@render days.gone?.()}
			{:else if noteId && missing?.deletedAt}
				<EmptyState
					page={heading === 'h1'}
					title="This note is in the trash"
					hint="Restore it to open it again."
				/>
				{#if mayEdit(ws, missing.subnotebookId)}
					<p class="restore">
						<Button onclick={() => void restoreNote(ws, missing.id)}>Restore</Button>
					</p>
				{/if}
			{:else if noteId && missing}
				<EmptyState
					page={heading === 'h1'}
					title="This note is somewhere else now"
					hint={`It is in ${whereIs(replica!, missing)}.`}
				/>
				<p class="restore">
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- noteHref resolves it -->
					<a href={noteHref(missing)}>Go to it</a>
				</p>
			{:else if noteId}
				{#if engine.hasCopy(ws)}
					<EmptyState
						page={heading === 'h1'}
						title="Note not found"
						hint="It may have been deleted, or not be shared with you."
					/>
				{/if}
			{:else}
				<EmptyState title={unfiled ? 'Nothing unfiled' : 'No notes yet'} hint={emptyHint} />
				{#if editable}
					<p class="restore">
						<Button variant="primary" onclick={() => void newNote(null)}
							>{unfiled ? 'New note' : 'Write the first note'}</Button
						>
					</p>
				{/if}
			{/if}
		</div>
	{/if}
</div>

<CarriedNotes />

{#if making && (making.under?.subnotebookId ?? subnotebookId) !== null}
	{@const m = making}
	{#await part( () => import('./NewNote.svelte'), () => (making = null) ) then { default: NewNote }}
		<NewNote
			{ws}
			subnotebookId={(m.under?.subnotebookId ?? subnotebookId)!}
			under={m.under}
			onclose={() => (making = null)}
			onmade={(id, named, body) => void made(id, named, body)}
			ontemplate={organize ? (id) => void openTemplates(id) : undefined}
		/>
	{/await}
{/if}
{#if merging}
	{@const what = merging}
	{#await part( () => import('./MergeNotes.svelte'), () => (merging = null) ) then { default: MergeNotes }}
		<MergeNotes notes={what} onclose={() => (merging = null)} onmerge={merge} />
	{/await}
{/if}
{#if splitting}
	{@const what = splitting}
	{#await part( () => import('../files/ConfirmDialog.svelte'), () => (splitting = null) ) then { default: ConfirmDialog }}
		<ConfirmDialog
			title={`Split "${noteTitle(what)}"?`}
			action="Split"
			variant="primary"
			onclose={() => (splitting = null)}
			onconfirm={() => void split(what)}
		>
			<p>
				Each of its main headings becomes a note under this one, with the text below it. What comes
				before the first one stays. This note's history keeps the whole text.
			</p>
		</ConfirmDialog>
	{/await}
{/if}
{#if marking}
	{@const what = marking}
	{#await part( () => import('./NoteIcon.svelte'), () => (marking = null) ) then { default: NoteIcon }}
		<NoteIcon {ws} note={what} onclose={() => (marking = null)} />
	{/await}
{/if}
{#if moving}
	{@const what = moving}
	<NotePicker
		{ws}
		title={`Move "${noteTitle(what)}"`}
		label="Move it to a subnotebook, or under a note"
		{places}
		tops
		except={(p) => inside.has(p.id)}
		onpick={(to) => to && askThenMove([what], to)}
		onclose={() => (moving = null)}
	/>
{/if}
{#if movingPicked}
	<MoveTo
		{ws}
		count={picking.picked.length}
		from={subnotebookId}
		over={pickBar()}
		onpick={movePicked}
		onclose={() => (movingPicked = false)}
	/>
{/if}
{#if tagging}
	<TagBox {ws} ids={tagging.ids} by={tagging.by} onclose={() => (tagging = null)} />
{/if}
{#if asking}
	{@const { what, moved, to } = asking}
	{#await part( () => import('./ToUnfiled.svelte'), () => (asking = null) ) then { default: ToUnfiled }}
		<ToUnfiled
			{ws}
			notes={moved}
			onclose={() => (asking = null)}
			onconfirm={() => {
				// First, since what is asked about goes with the question.
				void moveTo(what, to);
				asking = null;
			}}
		/>
	{/await}
{/if}

<style>
	.mark {
		margin: 0 0 var(--space-2);
	}
	.notice {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		margin: 0 0 var(--space-3);
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	.notes {
		display: grid;
		grid-template-columns: 240px minmax(0, 1fr);
		width: 100%;
		height: 100%;
		min-height: 0;
	}
	.notes.folded {
		grid-template-columns: minmax(0, 1fr);
	}
	.pane {
		position: relative;
		display: flex;
		flex-direction: column;
		min-width: 0;
		min-height: 0;
		border-right: var(--border-width) solid var(--border);
	}
	.edge {
		position: absolute;
		top: 0;
		right: 0;
		bottom: 0;
	}
	.panehead {
		display: flex;
		flex: none;
		align-items: center;
		gap: 2px;
		padding: var(--space-2) var(--space-2) var(--space-1) var(--space-4);
	}
	.name {
		flex: 1;
		min-width: 0;
		margin: 0;
		overflow: hidden;
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 600;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.pane :global(.tool) {
		display: grid;
		flex: none;
		place-items: center;
		width: max(var(--tap-min), 28px);
		height: max(var(--tap-min), 28px);
		padding: 0;
		border: none;
		border-radius: var(--radius-md);
		background: none;
		color: var(--text-secondary);
		cursor: pointer;
	}
	.pane :global(.tool:hover) {
		background: var(--surface-2);
		color: var(--text-primary);
	}
	.find {
		flex: none;
		min-height: max(var(--tap-min), 30px);
		margin: 0 var(--space-3) var(--space-2);
		padding: 0 var(--space-2);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--radius-md);
		background: var(--input-bg);
		color: var(--input-text);
		font-size: var(--text-sm);
	}
	.tree {
		flex: 1;
		min-height: 0;
		padding-bottom: var(--space-3);
		overflow-y: auto;
	}
	.none {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		margin: 0;
		padding: var(--space-1) var(--space-4) var(--space-2);
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	.found {
		margin: 0;
		padding: 0 var(--space-2);
		list-style: none;
	}
	.found .none {
		padding: var(--space-1) var(--space-2);
	}
	.found button {
		display: grid;
		align-content: center;
		width: 100%;
		min-height: max(var(--tap-min), 34px);
		padding: var(--space-1) var(--space-2);
		border: none;
		border-radius: var(--radius-md);
		background: none;
		color: var(--text-primary);
		font-size: var(--text-sm);
		text-align: left;
		cursor: pointer;
	}
	.found button:hover {
		background: var(--surface-2);
	}
	.found button[aria-current='page'] {
		background: var(--accent-soft);
	}
	.found-title,
	.found-in {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.found-in {
		color: var(--text-secondary);
		font-size: var(--text-xs);
	}
	.foot {
		display: flex;
		flex: none;
		align-items: center;
		gap: var(--space-2);
		min-height: max(var(--tap-min), 36px);
		padding: 0 var(--space-4);
		border: none;
		border-top: var(--border-width) solid var(--border);
		background: none;
		color: var(--text-secondary);
		font-size: var(--text-sm);
		cursor: pointer;
	}
	.foot:hover {
		background: var(--surface-2);
		color: var(--text-primary);
	}
	.screen {
		min-width: 0;
		overflow-y: auto;
	}
	.back {
		margin: 0;
		padding: var(--space-3);
	}
	.restore {
		display: flex;
		justify-content: center;
		margin-top: -18vh;
	}
	@media (max-width: 720px) {
		.pane {
			border: none;
		}
		.name {
			color: var(--text-primary);
			font-size: var(--text-lg);
		}
		.find {
			margin-inline: var(--space-4);
			font-size: var(--text-md);
		}
		.found button {
			min-height: 56px;
			font-size: var(--text-lg);
		}
		.found-in {
			font-size: var(--text-sm);
		}
	}
</style>
