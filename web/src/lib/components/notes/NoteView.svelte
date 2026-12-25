<script lang="ts">
	// A note: its path, the people in it, its Markdown
	// view and its menu above it; its title, what it says of its subject and
	// its live document below; and, in the space left over on its right, its
	// contents, the notes or its comments.
	import Ellipsis from '@lucide/svelte/icons/ellipsis';
	import ListTree from '@lucide/svelte/icons/list-tree';
	import FileCode from '@lucide/svelte/icons/file-code';
	import Eye from '@lucide/svelte/icons/eye';
	import Lock from '@lucide/svelte/icons/lock';
	import LockOpen from '@lucide/svelte/icons/lock-open';
	import Minimize from '@lucide/svelte/icons/minimize';
	import MessageSquare from '@lucide/svelte/icons/message-square';
	import PanelLeft from '@lucide/svelte/icons/panel-left';
	import PanelRight from '@lucide/svelte/icons/panel-right';
	import Pin from '@lucide/svelte/icons/pin';
	import X from '@lucide/svelte/icons/x';
	import type { Editor, JSONContent } from '@tiptap/core';
	import { onDestroy, tick, untrack, type Snippet } from 'svelte';
	import { page as route } from '$app/state';
	import { aboveKeyboard } from '../../aboveKeyboard';
	import { announce } from '../../announce.svelte';
	import { attachmentOf } from '../../attachmentUrl';
	import { copyText } from '../../clipboard';
	import { contextMenu, type MenuItem } from '../../contextMenu.svelte';
	import { formatDate } from '../../dates';
	import { CommentPins } from '../../docs/commentPins.svelte';
	import { revealInFolds } from '../../docs/folds';
	import { atMatch } from '../../find/atMatch.svelte';
	import type { ShownPlace } from '../../find/unlinked';
	import type { ToolbarParts } from '../../docs/toolbar';
	import type { CommandId } from '../../keys/commands';
	import { keymap } from '../../keys/keymap.svelte';
	import { layout, NOTE_WIDTH, NOTE_SIDE_MIN, BESIDE_MIN } from '../../layout.svelte';
	import { slugOf } from '../../mentions';
	import { dayName, UNTITLED } from '../../noteName';
	import { noteDevice } from '../../noteDevice.svelte';
	import { isLocked, LOCKED_MESSAGE, lockReason } from '../../noteLock';
	import { noteHref, noteTitle, placeName } from '../../notes';
	import { anchored } from '../../popover';
	import { preferences } from '../../preferences.svelte';
	import { mayComment, mayEdit } from '../../subnotebookRole';
	import { session } from '../../session.svelte';
	import { engine } from '../../sync/engine.svelte';
	import type { FieldKind, Note, NoteTemplate } from '../../sync/entities';
	import {
		addNoteField,
		setNoteLock,
		setNoteTemplate,
		setNoteTitle,
		setPicture,
		tagsLeftOut
	} from '../../sync/notes';
	import { followHistory } from '../../sync/keptHistory';
	import { isUnmade } from '../../sync/unmade';
	import { toasts } from '../../toasts.svelte';
	import { immersive } from '../../ui.svelte';
	import { noteByItself } from '../../noteWindow';
	import { isDesktop, isNoteWindow, stayOnTop } from '../../desktop';
	import { uuid } from '../../uuid';
	import Avatar from '../Avatar.svelte';
	import Checkbox from '../Checkbox.svelte';
	import DocEditor from '../doc/DocEditor.svelte';
	import LinkedFrom from '../doc/LinkedFrom.svelte';
	import Splitter from '../Splitter.svelte';
	import NoteContents from './NoteContents.svelte';
	import type { Unmade } from './days';
	import { Draft } from './draft.svelte';
	import { freshNote, type TextPlace } from './fresh.svelte';
	import NoteAbout from './NoteAbout.svelte';
	import { above } from './noteList';
	import NotePicture from './NotePicture.svelte';
	import NoteTags from './NoteTags.svelte';
	import { about } from '../../ask/about.svelte';
	import { part } from '../../part';

	interface Props {
		ws: string;
		note: Note;
		/** The notes of the subnotebook or the Unfiled it is in. */
		notes: Note[];
		/** The note's title is the note's h1, or an h2 under a subnotebook's. */
		heading?: 'h1' | 'h2' | 'h3';
		phone: boolean;
		/** Whether the list of notes is beside it, and showing or hiding that. */
		treeOpen: boolean;
		ontree: () => void;
		/** Shows a note; resolves once it is shown. */
		onopen: (noteId: string) => Promise<void> | void;
		/** Asks for a new note under one. */
		onnew: (under: Note) => void;
		onmove: (note: Note) => void;
		onremove: (note: Note) => void;
		/** Asks for tags on it, beside what asked. */
		ontag: (note: Note, by: Element | null) => void;
		/** Opens a template to change it, for those who may. */
		ontemplate?: (id: string) => void;
		/** The list of notes, for the panel beside the note. */
		tree: Snippet;
		/** What else its menu has, as its row's has (Notes.svelte). */
		more?: (note: Note) => MenuItem[];
		/** For a day that is not written in yet: what it starts with, and why some things can't be done. */
		unmade?: Unmade;
		/** Shown over the title, and at the end of the note. */
		over?: Snippet;
		end?: Snippet;
	}

	let {
		ws,
		note,
		notes,
		heading = 'h1',
		phone,
		treeOpen,
		ontree,
		onopen,
		onnew,
		onmove,
		onremove,
		ontag,
		ontemplate,
		tree,
		more,
		unmade,
		over,
		end
	}: Props = $props();

	// The note's width: as dragged, up to the space there is, so the edge never
	// runs off the screen. A phone always uses all of it. The space is taken with
	// the scroll bar in it: whether the note scrolls depends on its width, and
	// a width that depended on that in turn could go back and forth for ever.
	let leafWidth = $state(0);
	const widest = $derived(Math.max(NOTE_WIDTH.min, leafWidth || NOTE_WIDTH.max));
	let leafHeight = $state(0);
	let barHeight = $state(0);
	let leaf = $state<HTMLElement>();
	let doc = $state<HTMLElement>();

	// A link to a part of a note (`/note` in a comment) names its heading after
	// the "#": once the note has drawn, go there.
	$effect(() => {
		const wanted = route.url.hash.slice(1);
		void currentId;
		if (!wanted) return;
		let left = 40;
		// One paragraph of it (docs/paragraphLink.ts).
		const isOne = /^p=[\w.]+$/.test(wanted);
		const look = setInterval(async () => {
			if (isOne) {
				// Not while the text is not there yet, nor as Markdown.
				if (!noteEditor?.open()) return;
				if (await noteEditor?.showParagraph(wanted)) clearInterval(look);
				else if (--left === 0) {
					clearInterval(look);
					toasts.show('The paragraph this link leads to is no longer in the note.');
				}
				return;
			}
			const found = [
				...document.querySelectorAll<HTMLElement>('.notes .doc-body :is(h1, h2, h3, h4, h5, h6)')
			].find((h) => slugOf(h.textContent ?? '') === decodeURIComponent(wanted));
			if (found) {
				revealInFolds(found);
				found.scrollIntoView({ block: 'start' });
			}
			if (found || --left === 0) clearInterval(look);
		}, 100);
		return () => clearInterval(look);
	});
	const replica = $derived(engine.replica(ws));
	const subnotebookId = $derived(note.subnotebookId);
	const placeTitle = $derived(
		unmade ? unmade.place : replica ? placeName(replica, subnotebookId) : ''
	);
	// What the reader may do here. The server holds everyone to it.
	const editable = $derived(!!unmade || mayEdit(ws, subnotebookId));
	const commentable = $derived(!!unmade || mayComment(ws, subnotebookId));
	const byId = $derived(new Map(notes.map((p) => [p.id, p])));
	const currentId = $derived(note.id);
	const title = $derived(noteTitle(note));
	const template = $derived(replica?.template(note.templateId));
	const templates = $derived(replica?.templates() ?? []);
	// Locked against changes (noteLock.ts): shown as it is, with who locked it.
	const locked = $derived(isLocked(note));
	/** Open only to read, for this person on this device. */
	const reading = $derived(!locked && editable && noteDevice.reads(currentId));
	/** Shown to read and not to write: locked, or by somebody who only reads here. */
	const fixed = $derived(locked || reading || !editable);
	async function toggleReading() {
		if (locked || !editable) return;
		const on = !reading;
		if (on) await flush();
		noteDevice.setReads(currentId, on);
		announce(on ? 'Reading view' : 'The note can be written in again');
	}
	const lockedLine = $derived.by(() => {
		if (!note.lockedBy) return '';
		const who = session.personOf(ws, note.lockedBy).name;
		return note.lockedAt
			? `Locked by ${who}, ${formatDate(new Date(note.lockedAt))}`
			: `Locked by ${who}`;
	});
	// The newest of its history is on this device too, for when there is no connection.
	$effect(() => {
		const [notebook, id] = [ws, currentId];
		return untrack(() => followHistory(notebook, id));
	});
	const deleteReason = $derived(unmade?.why ?? lockReason(notes, note.id, 'delete'));
	const moveReason = $derived(unmade?.why ?? lockReason(notes, note.id, 'move'));
	// The path to the note, from the top down.
	const path = $derived(above(byId, note));

	// On a phone, a note being edited has the whole screen: the bar, the note
	// and the formatting row, all above the on-screen keyboard. Done, or focus
	// going anywhere but the note, its tools and their dialogs, gives the frame back.
	let editing = $state(false);
	let toolsHeight = $state(0);
	let seen = $state<{ top: number; height: number } | null>(null);
	$effect(() => {
		if (phone && editing) return untrack(immersive);
	});
	$effect(() => {
		const vv = window.visualViewport;
		if (!phone || !editing || !vv) return;
		const place = () => (seen = { top: vv.offsetTop, height: vv.height });
		place();
		vv.addEventListener('resize', place);
		vv.addEventListener('scroll', place);
		return () => {
			vv.removeEventListener('resize', place);
			vv.removeEventListener('scroll', place);
			seen = null;
		};
	});
	let leaving: ReturnType<typeof setTimeout> | undefined;
	function editFocus(e: FocusEvent) {
		const at = e.target as HTMLElement;
		if (phone && !fixed && (at.isContentEditable || at.matches('textarea, input'))) editing = true;
	}
	// Checked a moment later, once focus has landed: the text, a field, the
	// formatting row, or a menu or dialog from them keeps it; a button in the
	// note (a diagram's Full screen) does not.
	function editLeft() {
		clearTimeout(leaving);
		leaving = setTimeout(() => {
			const at = document.activeElement;
			// The formatting row is drawn outside the notes; a diagram's own tools are inside it.
			const bar = at?.closest('[role="toolbar"]');
			const kept =
				(bar && !leaf?.contains(bar)) ||
				// Done itself, reached by Tab or a screen reader before it is pressed.
				(at instanceof HTMLElement && at.matches('button.done') && leaf?.contains(at)) ||
				(at instanceof HTMLElement &&
					doc?.contains(at) &&
					(at.isContentEditable || at.matches('textarea, input'))) ||
				document.querySelector('dialog[open], :popover-open');
			if (!kept) editing = false;
		}, 250);
	}
	$effect(() => {
		if (!editing) return;
		document.addEventListener('focusout', editLeft);
		return () => {
			document.removeEventListener('focusout', editLeft);
			clearTimeout(leaving);
		};
	});
	function stopEditing() {
		(document.activeElement as HTMLElement | null)?.blur();
		editing = false;
	}
	$effect(() => {
		void currentId;
		editing = false;
	});
	// Focus mode: the note alone fills the window, and what is around it is out of reach.
	let alone = $state(false);
	$effect(() => {
		if (!alone || !leaf) return;
		const around = [
			document.getElementById('sidebar'),
			...[...(leaf.parentElement?.children ?? [])].filter((el) => el !== leaf)
		].filter((el) => el instanceof HTMLElement && !el.inert && !el.matches('dialog, [popover]'));
		for (const el of around) (el as HTMLElement).inert = true;
		const back = untrack(immersive);
		return () => {
			for (const el of around) (el as HTMLElement).inert = false;
			back();
		};
	});
	function setAlone(on: boolean) {
		alone = on;
		if (on) commentsOver = false;
		announce(on ? 'Focus mode. Escape leaves it.' : 'Left focus mode');
	}
	// In a window of its own, in the desktop app, which may stay on top of others.
	const byItself = $derived(noteByItself());
	let onTop = $state(false);
	if (isNoteWindow())
		void stayOnTop().then(
			(on) => (onTop = on),
			() => {}
		);
	async function toggleOnTop() {
		try {
			onTop = await stayOnTop(!onTop);
			announce(onTop ? 'This window stays on top' : 'This window no longer stays on top');
		} catch (e) {
			toasts.error(String(e));
		}
	}
	// The notes that are open, as tabs, for who has turned that on. A phone has no room for them.
	const tabbed = $derived(noteDevice.inTabs && !phone && !unmade && !byItself);
	let noteTabs = $state<{ step(way: 1 | -1): void; closeCurrent(): void }>();
	let tabBefore: string | undefined;
	$effect(() => {
		if (!tabbed) return;
		const [place, id] = [ws, currentId];
		untrack(() => noteDevice.openTab(place, id, tabBefore));
		tabBefore = id;
	});
	// Find, in a row under the bar.
	let finding = $state(false);
	let findAsked = $state(0);
	let findHeight = $state(0);
	function find() {
		source = false;
		finding = true;
		findAsked++;
	}
	function endFind() {
		finding = false;
		// The cursor is at what was found. On a phone that would bring the keyboard.
		if (!phone) doc?.querySelector<HTMLElement>('.doc-body')?.focus();
	}
	// Another note beside this one, in the panel's place, where there is room for two.
	const roomBeside = $derived(!phone && leafWidth >= 2 * BESIDE_MIN);
	const besideId = $derived(noteDevice.beside(ws));
	const besideShown = $derived(besideId !== undefined && roomBeside && !alone);
	let besidePane = $state<{ focus(): void }>();
	async function toggleBeside() {
		if (!roomBeside) return toasts.show('The window is too narrow for two notes side by side.');
		noteDevice.setBeside(ws, besideId === undefined ? null : undefined);
		if (besideId === undefined) return doc?.querySelector<HTMLElement>('.doc-body')?.focus();
		await part(() => import('./BesidePane.svelte'));
		await tick();
		besidePane?.focus();
	}
	// The panel on the note's right takes what is left over, if that is enough.
	const sideShown = $derived(
		!phone &&
			!besideShown &&
			!alone &&
			layout.noteSideOpen &&
			leafWidth - Math.min(layout.noteWidth, widest) >= NOTE_SIDE_MIN
	);
	// Beside the panel, as dragged, up to what leaves the panel its room; with
	// the panel hidden, all the room there is, and no edge to drag.
	const besideWidest = $derived(Math.max(NOTE_WIDTH.min, widest - NOTE_SIDE_MIN));
	const noteWidth = $derived(sideShown || alone ? Math.min(layout.noteWidth, widest) : widest);
	function resizeNote(px: number) {
		layout.setNoteWidth(Math.min(px, besideWidest));
	}
	// Offered whenever it is not showing and could: showing it makes the room.
	const sideOffered = $derived(
		!phone && !besideShown && !sideShown && leafWidth >= NOTE_WIDTH.min + NOTE_SIDE_MIN
	);
	let showSideButton = $state<HTMLButtonElement>();
	let hideSideButton = $state<HTMLButtonElement>();
	async function toggleSide() {
		if (sideShown) {
			layout.setNoteSideOpen(false);
			await tick();
			showSideButton?.focus();
			return;
		}
		layout.setNoteSideOpen(true);
		if (leafWidth - layout.noteWidth < NOTE_SIDE_MIN) {
			layout.setNoteWidth(leafWidth - NOTE_SIDE_MIN);
		}
		await tick();
		hideSideButton?.focus();
	}
	// The comments on the note: beside it when there is
	// room, over its edge when not, and in a sheet on a phone.
	const pins = new CommentPins(showComments);
	pins.all = () => replica?.noteThreads(currentId).map((t) => t.anchor) ?? null;
	let commentsOver = $state(false);
	let commentsSheet = $state<HTMLDialogElement>();
	let commentsSheetOpen = $state(false);
	const commentsShown = $derived(
		commentsOver || (sideShown && layout.noteSide === 'comments') || commentsSheetOpen
	);
	function showComments() {
		if (phone) {
			commentsSheetOpen = true;
			void tick().then(() => {
				if (commentsSheet && !commentsSheet.open) commentsSheet.showModal();
			});
		} else if (!besideShown && leafWidth - layout.noteWidth >= NOTE_SIDE_MIN) {
			layout.setNoteSideOpen(true);
			layout.setNoteSide('comments');
		} else {
			commentsOver = true;
		}
	}
	function toggleComments() {
		if (commentsOver) commentsOver = false;
		else if (sideShown && layout.noteSide === 'comments') layout.setNoteSide('contents');
		else showComments();
	}
	const openThreads = $derived.by(() => {
		const r = replica;
		if (!r) return [];
		const live = new Set(r.noteComments(currentId).map((c) => c.threadId));
		return r.noteThreads(currentId).filter((t) => !t.resolvedAt && live.has(t.id));
	});
	// Each note's threads are drawn in its text; another note starts afresh.
	let pinsOf = '';
	$effect(() => {
		const id = currentId;
		const list = openThreads;
		untrack(() => {
			if (id !== pinsOf) {
				pinsOf = id;
				pins.reset();
				commentsOver = false;
				threadAsked = '';
			}
			// A thread on the note as a whole has no words to draw.
			pins.pins = list
				.filter((t) => t.quote)
				.map((t) => ({ id: t.id, anchor: t.anchor, quote: t.quote }));
		});
	});
	// A link from a notification names a thread: open it once its note is showing.
	let threadAsked = '';
	$effect(() => {
		const wanted = route.url.searchParams.get('thread');
		if (!wanted || wanted === threadAsked || !replica) return;
		if (!replica.noteThreads(currentId).some((t) => t.id === wanted)) return;
		const ready = pins.ready;
		untrack(() => {
			pins.active = wanted;
			if (threadAsked !== wanted) showComments();
			if (ready) {
				threadAsked = wanted;
				pins.reveal?.(wanted);
			}
		});
	});
	let noteEditor = $state<{
		flush(): Promise<void>;
		noteStyle(): { font: string | null; size: string | null };
		setNoteStyle(font: string | null, size: string | null): void;
		toolbar(): ToolbarParts | null;
		currentMarkdown(): string | null;
		showWords(words: string[], place?: ShownPlace): Promise<boolean>;
		open(): Editor | undefined;
		paragraph(): Promise<string | null>;
		showParagraph(hash: string): Promise<boolean>;
		fold(): Promise<boolean>;
		fill(markdown: string): boolean;
		focusAt(at: number | TextPlace[]): void;
	}>();

	// The formatting toolbar, once the note's editor has loaded it: in the
	// bar beside the path, or above the keyboard on a phone. When the bar is
	// short of room the path gives way first, what is above this note
	// becoming "…", and then the toolbar folds (DocToolbar).
	const toolbarParts = $derived(
		preferences.current.noteToolbar ? (noteEditor?.toolbar() ?? null) : null
	);
	//
	// Each step is worked out only from what the later ones can't change: the
	// row the two share, then the path, then what is left for the toolbar.
	// Measured from what either is showing now, they would chase each other,
	// redrawing every frame.
	let rowBox = $state<DOMRectReadOnly>();
	let toolbarBox = $state<DOMRectReadOnly>();
	const toolbarRoom = $derived(toolbarBox?.width ?? 0);
	let toolbarWidest = $state(0);
	let toolbarLeast = $state(0);
	/** The whole path's width, with the space and line that part it from the toolbar. */
	let crumbsFull = $state<DOMRectReadOnly>();
	const crumbsMenuId = `crumbs-menu-${uuid()}`;
	// The note's own font and size, from its menu.
	let typeOpen = $state(false);
	let typeNow = $state<{ font: string | null; size: string | null }>({ font: null, size: null });
	let showButton = $state<HTMLButtonElement>();
	/** Puts focus on the button that shows the list of notes, once it is there. */
	export const focusTree = () => showButton?.focus();
	function keys(e: KeyboardEvent) {
		// A comment, from anywhere on the note but its comments and dialogs: on the
		// words selected, or with none, on the note as a whole. The note's text
		// hears it first (DocTools).
		const at = e.target instanceof Element ? e.target : null;
		if (
			e.defaultPrevented ||
			(at && at !== document.body && !leaf?.contains(at)) ||
			at?.closest('.comments, .pane, dialog')
		)
			return;
		if (e.key === 'Escape' && alone && !document.querySelector('dialog[open], :popover-open')) {
			e.preventDefault();
			return setAlone(false);
		}
		const id = keymap.match('elsewhere', e, { field: true });
		const run = id && HERE[id];
		// The Markdown is one field, which the browser's own Find looks in.
		if (!run || (source && id === 'doc.find')) return;
		// Nor are the others for the note beside: they would act on this one.
		if (id.startsWith('doc.') && at?.closest('.two')) return;
		e.preventDefault();
		run();
	}
	const HERE: Partial<Record<CommandId, () => unknown>> = {
		'doc.comment': () => comment(),
		'doc.find': find,
		'doc.focus': () => setAlone(!alone),
		'doc.read': toggleReading,
		'doc.fold': () => noteEditor?.fold(),
		'note.beside': toggleBeside,
		'tab.next': () => noteTabs?.step(1),
		'tab.before': () => noteTabs?.step(-1),
		'tab.close': () => noteTabs?.closeCurrent()
	};

	const open = (id: string) => onopen(id);

	// The title, saved as it is typed.
	let titleInput = $state<HTMLTextAreaElement>();
	// The note the title being typed belongs to, whatever is shown by the
	// time it is saved.
	let typedFor = '';
	/**
	 * It reads the note's row and not `note`, which is no more once the note has gone to the
	 * trash elsewhere: what was typed until then goes along with it, as its text does.
	 */
	const draft = new Draft(
		(typed, from, own) => {
			const p = replica?.note(typedFor);
			const title = typed.trim();
			// A day not written in yet is made by its title too, also by one typed as it was left.
			const isNew = isUnmade(typedFor) && !!title;
			// What it is a change to may be on its way still, though the note is called this here.
			const isNews = !!p && (title !== p.title || from.trim() !== title);
			if (isNew || (p && isNews && !isLocked(p) && mayEdit(ws, p.subnotebookId)))
				void setNoteTitle(ws, typedFor, typed, {
					typing: true,
					from: { title: from },
					own: { title: own }
				});
		},
		{ title: true }
	);
	// It follows the note shown, and a rename from another device.
	$effect(() => {
		const id = note.id;
		const title = note.title;
		untrack(() => {
			if (id === typedFor) return draft.follow(title);
			// Another note: what was typed for the last one is saved first.
			draft.left();
			typedFor = id;
			draft.begin(title);
		});
	});
	onDestroy(() => draft.left());

	/** Saves what was typed here, before a lock that would refuse its last words. */
	export async function flush() {
		draft.left();
		await noteEditor?.flush();
	}
	async function toggleLock() {
		const on = !locked;
		if (on) await flush();
		await setNoteLock(ws, currentId, on);
		announce(on ? `Locked ${title}` : `Unlocked ${title}`);
	}
	/** Starts a comment, unless the note is locked. */
	function comment(whole = false) {
		if (!commentable) return;
		if (locked) return void toasts.show(LOCKED_MESSAGE);
		if (whole) pins.beginWhole();
		else pins.comment();
	}

	let source = $state(false);
	/** How far down what is under the bar begins. */
	const topHeight = $derived(barHeight + (finding && !source ? findHeight : 0));
	// The note's history, in a dialog loaded when it opens.
	let historyOpen = $state(false);
	// Files from Files this note links to, and choosing more.
	let attachingFiles = $state(false);
	const files = $derived(
		engine
			.replica(ws)
			?.allFiles()
			.filter((f) => f.current) ?? []
	);
	/** Whether each of them is on this note already, which leaves none to attach. */
	const allHere = $derived.by(() => {
		const here = new Set(
			engine
				.replica(ws)
				?.linkedFiles(currentId)
				.map((f) => f.id)
		);
		return files.every((f) => here.has(f.id));
	});
	const noteFiles = $derived(engine.replica(ws)?.linkedFiles(currentId) ?? []);
	let here = $state<string[]>([]);
	const shortPath = $derived(
		!!toolbarParts &&
			!phone &&
			toolbarWidest > 0 &&
			(rowBox?.width ?? 0) - (crumbsFull?.width ?? 0) < toolbarWidest
	);
	const people = $derived(
		here.filter((id) => id !== session.user?.id).map((id) => ({ id, ...session.personOf(ws, id) }))
	);

	/** Puts the cursor in the title, with what it says picked up. */
	export function rename() {
		titleInput?.focus();
		titleInput?.select();
	}
	export const showHistory = () => (historyOpen = true);

	/** Goes from the title to the text, once that is there: a note just made is still loading it. */
	function writeOn(left = 100) {
		const text = doc?.querySelector<HTMLElement>('.doc-body');
		if (text && noteEditor?.currentMarkdown() != null) text.focus();
		else if (left && document.activeElement === titleInput) setTimeout(writeOn, 50, left - 1);
	}

	// A note just made: its template's text is typed into the live document, so
	// it is there offline too, and the cursor goes where writing starts.
	$effect(() => {
		const from = freshNote.note;
		if (!from || from.id !== currentId) return;
		if (!from.named) void tick().then(() => titleInput?.focus());
		let left = 100;
		const look = setInterval(() => {
			const text = doc?.querySelector<HTMLElement>('.doc-body');
			const ready = !!text && noteEditor?.currentMarkdown() != null;
			if (ready && from.body) noteEditor?.fill(from.body);
			// Someone already writing elsewhere, in a field say, stays there.
			const writing = document.activeElement?.matches('input, textarea, select, [contenteditable]');
			if (ready && from.named && !writing && !document.querySelector('dialog[open]'))
				if (from.at === undefined) text.focus();
				else noteEditor?.focusAt(from.at);
			if (!ready && --left) return;
			clearInterval(look);
			freshNote.done(from.id);
		}, 50);
		return () => clearInterval(look);
	});

	// A note opened from search: to the words it was found by, once its text is there,
	// unless someone has done something here first. They may be in no text but a field.
	$effect(() => {
		const found = atMatch.note;
		if (!found || found.id !== currentId) return;
		let left = 100;
		let on = true;
		const end = () => {
			on = false;
			atMatch.done(found.id);
		};
		const look = async () => {
			const ready = noteEditor?.currentMarkdown() != null;
			if (ready && (await noteEditor?.showWords(found.words, found.place))) left = 0;
			// It is drawn from its rows a moment after it is there.
			else if (ready) left = Math.min(left - 1, 10);
			else left--;
			if (!on) return;
			if (left > 0) setTimeout(look, 50);
			else end();
		};
		void look();
		const listening = new AbortController();
		const { signal } = listening;
		setTimeout(() => {
			for (const act of ['keydown', 'pointerdown', 'wheel'])
				addEventListener(act, end, { capture: true, passive: true, signal });
		});
		return () => {
			on = false;
			listening.abort();
		};
	});

	// What the note says of its subject. A note has none of it until asked.
	let naming = $state(false);
	let picturing = $state(false);
	let addingField = $state(false);
	$effect(() => {
		void currentId;
		naming = false;
	});
	async function addField(field: { name: string; kind: FieldKind }) {
		await addNoteField(ws, currentId, field);
		announce(`Added ${field.name}`);
	}
	function follow(t: NoteTemplate | null) {
		const left = t ? tagsLeftOut(ws, currentId, t) : 0;
		const said = t ? `This note uses the ${t.name} template` : 'This note uses no template';
		const more = left ? `. ${left} of its tags ${left === 1 ? 'was' : 'were'} left out` : '';
		return import('../../menus').then((m) =>
			m.tracked(said + more, () => setNoteTemplate(ws, currentId, t))
		);
	}
	function templateItems(): MenuItem[] {
		return [
			{ id: 'none', label: 'None', checked: !template, run: () => follow(null) },
			...templates.map((t) => ({
				id: t.id,
				label: t.name,
				checked: t.id === template?.id,
				run: () => follow(t)
			})),
			...(template && ontemplate
				? [
						'separator' as const,
						{
							id: 'edit-template',
							label: `Edit the ${template.name} template`,
							run: () => ontemplate?.(template.id)
						}
					]
				: [])
		];
	}

	/** The note whose summary is asked for, beside its text. */
	let summing = $state<string | null>(null);
	/** Puts something in at the top of the text, as an edit; false if it can't be now. */
	function putIn(content: JSONContent[]): boolean {
		const editor = noteEditor?.open();
		return !fixed && !!editor && editor.commands.insertContentAt(0, content);
	}

	const menuId = `note-menu-${uuid()}`;
	let menu = $state<HTMLElement>();
	function moreItems(): MenuItem[] {
		const remark: MenuItem[] =
			locked || !commentable
				? []
				: [{ id: 'comment', label: 'Comment on the note', run: () => comment(true) }, 'separator'];
		const change: MenuItem[] = fixed
			? []
			: [
					{ id: 'field', label: 'Add a field…', run: () => (addingField = true) },
					{ id: 'name', label: 'Add another name', run: () => (naming = true) },
					{
						id: 'tags',
						label: 'Tags…',
						run: () => ontag(note, doc?.querySelector('[data-add-tag]') ?? null)
					},
					...(note.pictureId
						? []
						: [{ id: 'picture', label: 'Add a picture…', run: () => (picturing = true) }]),
					...(templates.length ? [{ id: 'template', label: 'Template', sub: templateItems }] : []),
					'separator'
				];
		return [
			...(editable
				? [{ id: 'new', label: 'New note under this one', run: () => onnew(note) }]
				: []),
			...remark,
			...change,
			...(isDesktop() && !byItself
				? [
						{
							id: 'window',
							label: 'Open in its own window',
							run: () => import('../../menus').then((m) => m.openInWindow(note.id)),
							unavailable: unmade?.why
						}
					]
				: []),
			{ id: 'link', label: 'Copy link', run: () => copyLink(), unavailable: unmade?.why },
			...(source
				? []
				: [
						{
							id: 'link-paragraph',
							label: 'Copy link to this paragraph',
							run: () => copyLink(true),
							unavailable: unmade?.why
						}
					]),
			...(editable ? [] : (more?.(note) ?? [])),
			'separator',
			...(about.now.answers && about.isOn(ws) && !unmade
				? [{ id: 'summary', label: 'Summarize', run: () => (summing = currentId) }]
				: []),
			{ id: 'find', label: fixed ? 'Find in the note' : 'Find and replace', run: find },
			...(editable && !locked
				? [
						{
							id: 'read',
							label: reading ? 'Leave the reading view' : 'Reading view',
							run: toggleReading
						}
					]
				: []),
			...(besideShown || roomBeside
				? [
						{
							id: 'beside',
							label: besideShown ? 'Close the note beside' : 'Show another note beside',
							run: toggleBeside
						}
					]
				: []),
			{
				id: 'focus',
				label: alone ? 'Leave focus mode' : 'Focus mode',
				run: () => setAlone(!alone)
			},
			{
				id: 'count',
				label: 'Show the word count',
				checked: noteDevice.counts,
				keep: true,
				run: () => noteDevice.setCounts(!noteDevice.counts)
			},
			{
				id: 'toolbar',
				label: 'Show the formatting toolbar',
				checked: preferences.current.noteToolbar,
				keep: true,
				run: () => preferences.set({ noteToolbar: !preferences.current.noteToolbar })
			},
			...(phone
				? [
						{
							id: 'source',
							label: source ? 'Show formatted' : fixed ? 'Show as Markdown' : 'Edit as Markdown',
							run: () => (source = !source)
						}
					]
				: []),
			...(fixed
				? []
				: [
						{
							id: 'type',
							label: 'Font and size',
							run: () => {
								typeNow = noteEditor?.noteStyle() ?? { font: null, size: null };
								typeOpen = true;
							}
						}
					]),
			...(editable && !unmade
				? [{ id: 'history', label: 'History', run: () => (historyOpen = true) }]
				: []),
			...(fixed || !files.length
				? []
				: [
						{
							id: 'attach',
							label: 'Attach from Files…',
							unavailable: allHere ? 'Every file is on this note already.' : undefined,
							run: () => (attachingFiles = true)
						}
					]),
			...(editable
				? [
						{
							id: 'move',
							label: 'Move to…',
							run: () => onmove(note),
							unavailable: moreWhy(moveReason)
						},
						{ id: 'lock', label: locked ? 'Unlock note' : 'Lock note', run: toggleLock },
						...(more?.(note) ?? []),
						'separator' as const,
						{
							id: 'delete',
							label: 'Move to the trash',
							danger: true,
							run: () => onremove(note),
							unavailable: moreWhy(deleteReason)
						}
					]
				: [])
		];
	}
	const moreWhy = (why: string | null) => why ?? undefined;
	function showMenu(e: MouseEvent, items: () => MenuItem[], kind: string) {
		const at = e.currentTarget as HTMLElement;
		const r = at.getBoundingClientRect();
		void contextMenu.show(
			() => ({ name: title, kind, items: items(), refresh: items }),
			at,
			{ x: r.left, y: r.bottom + 4 },
			phone
		);
	}
	// The path on a phone: one line that scrolls sideways, kept at its end.
	let crumbsEl = $state<HTMLElement>();
	let crumbsCut = $state(false);
	$effect(() => {
		void path;
		if (phone && crumbsEl) crumbsEl.scrollLeft = crumbsEl.scrollWidth;
	});
	/** The note's address, or that of the paragraph the cursor is in. */
	async function copyLink(isParagraph = false) {
		const hash = isParagraph ? await noteEditor?.paragraph() : null;
		if (isParagraph && !hash) return toasts.show('Put the cursor in a paragraph first.');
		await copyText(location.origin + noteHref(note) + (hash ? `#${hash}` : ''));
		toasts.show(hash ? 'Link to the paragraph copied' : 'Link copied');
	}
</script>

<svelte:window onkeydown={keys} />
<svelte:head
	>{#if byItself}<title>{title}</title>{/if}</svelte:head
>

<section
	class="leaf"
	aria-label={title}
	class:folded={!treeOpen || phone}
	class:editing={phone && editing}
	class:alone
	style:top={phone && editing && seen ? `${seen.top}px` : null}
	style:height={phone && editing && seen
		? `${seen.height - (toolbarParts ? toolsHeight : 0)}px`
		: null}
	bind:this={leaf}
	bind:offsetWidth={leafWidth}
	bind:clientHeight={leafHeight}
>
	<div class="bar" bind:offsetHeight={barHeight}>
		{#if tabbed}
			{#await part(() => import('./NoteTabs.svelte')) then { default: NoteTabs }}
				<NoteTabs {ws} current={currentId} bind:this={noteTabs} />
			{/await}
		{/if}
		{#if (!treeOpen || phone) && !byItself}
			<button
				class="icon"
				type="button"
				aria-label="Show the list of notes"
				title="Show the list of notes"
				aria-expanded="false"
				bind:this={showButton}
				onclick={ontree}
				>{#if phone}<ListTree size={20} />{:else}<PanelLeft size={15} />{/if}</button
			>
		{/if}
		<div
			class="row"
			class:shared={!!toolbarParts && !phone}
			style:min-width={`calc(${toolbarLeast}px + 2 * var(--space-2) + var(--border-width))`}
			bind:contentRect={rowBox}
		>
			<nav
				class="crumbs"
				class:tight={!!toolbarParts && !phone}
				class:cut={crumbsCut}
				aria-label="Where this note is"
				bind:this={crumbsEl}
				onscroll={() => (crumbsCut = phone && !!crumbsEl && crumbsEl.scrollLeft > 4)}
			>
				{#if shortPath}
					{#if path.length}
						<button
							type="button"
							popovertarget={crumbsMenuId}
							aria-label={`Notes above: ${path.map(noteTitle).join(', ')}`}
							title={path.map(noteTitle).join(' / ')}>…</button
						>
						<span class="sep" aria-hidden="true">/</span>
					{/if}
				{:else}
					<span class="place" title={placeTitle}>{placeTitle}</span>
					<span class="sep" aria-hidden="true">/</span>
					{#each path as p (p.id)}
						<button type="button" onclick={() => open(p.id)}>{noteTitle(p)}</button>
						<span class="sep" aria-hidden="true">/</span>
					{/each}
				{/if}
				<span class="here-crumb" aria-current="page">{title}</span>
			</nav>
			{#if toolbarParts && !phone}
				<!-- The whole path's width, measured to know when it must give way. -->
				<span class="measure" aria-hidden="true" bind:contentRect={crumbsFull}>
					<span class="crumbs">
						<span class="place">{placeTitle}</span><span class="sep">/</span>
						{#each path as p (p.id)}<span class="crumb">{noteTitle(p)}</span><span class="sep"
								>/</span
							>{/each}<span class="here-crumb">{title}</span>
					</span>
					<span class="parting"></span>
				</span>
				<div
					class="toolbar-room"
					style:min-width={`calc(${toolbarLeast}px + var(--space-2) + var(--border-width))`}
					bind:contentRect={toolbarBox}
				>
					<toolbarParts.Toolbar
						{...toolbarParts}
						room={toolbarRoom}
						bind:widest={toolbarWidest}
						bind:narrowest={toolbarLeast}
					/>
				</div>
			{/if}
		</div>
		{#if people.length}
			<span class="people">
				<span class="faces" aria-hidden="true">
					{#each people as p (p.id)}<Avatar name={p.name} src={p.avatar} size={22} />{/each}
				</span>
				<span class="said" class:visually-hidden={!!toolbarParts && !phone}>
					{people.map((p) => p.name).join(' and ')}
					{people.length === 1 ? 'is' : 'are'} here
				</span>
			</span>
		{/if}
		{#if isNoteWindow()}
			<button
				class="icon"
				type="button"
				aria-pressed={onTop}
				aria-label="Keep this window on top"
				title={onTop ? 'No longer keep this window on top' : 'Keep this window on top'}
				onclick={toggleOnTop}><Pin size={16} fill={onTop ? 'currentColor' : 'none'} /></button
			>
		{/if}
		{#if phone && editing}
			<!-- Kept from taking focus, so the note's own blur ends the editing. -->
			<button
				class="done"
				type="button"
				title="Stop editing"
				onmousedown={(e) => e.preventDefault()}
				onclick={stopEditing}>Done</button
			>
		{:else}
			<button
				class="tool"
				type="button"
				aria-pressed={commentsShown}
				aria-label={openThreads.length
					? `Comments on this note, ${openThreads.length} open`
					: 'Comments on this note'}
				title="Show the comments on this note"
				onclick={toggleComments}
				><MessageSquare size={phone ? 20 : 15} />{#if openThreads.length}<span class="n"
						>{openThreads.length}</span
					>{/if}</button
			>
			{#if !phone}
				<button
					class="tool"
					type="button"
					aria-pressed={source}
					title="Show the note as Markdown"
					onclick={() => (source = !source)}><FileCode size={15} /><span>Markdown</span></button
				>
				{#if editable}
					<button
						class="tool lock"
						type="button"
						aria-pressed={locked}
						aria-label="Lock this note"
						title={locked ? 'Unlock this note' : 'Lock this note'}
						onclick={() => void toggleLock()}
						>{#if locked}<Lock size={15} />{:else}<LockOpen size={15} />{/if}</button
					>
				{/if}
			{/if}
			<button
				class="icon"
				type="button"
				popovertarget={phone ? undefined : menuId}
				aria-label="More for this note"
				title="More"
				onclick={phone ? (e) => showMenu(e, moreItems, 'note actions') : undefined}
				><Ellipsis size={phone ? 20 : 16} /></button
			>
		{/if}
		{#if sideOffered}
			<button
				class="icon"
				type="button"
				aria-label="Show contents and notes"
				title="Show contents and notes"
				aria-expanded="false"
				bind:this={showSideButton}
				onclick={toggleSide}><PanelRight size={15} /></button
			>
		{/if}
	</div>
	{#if finding && !source}
		<div class="finding" style:top={`${barHeight}px`} bind:offsetHeight={findHeight}>
			{#await part( () => import('../doc/FindBar.svelte'), () => (finding = false) ) then { default: FindBar }}
				<FindBar editor={noteEditor?.open()} readOnly={fixed} asked={findAsked} onclose={endFind} />
			{/await}
		</div>
	{/if}
	{#if alone}
		<button
			class="icon leave"
			type="button"
			aria-label="Leave focus mode"
			title="Leave focus mode"
			style:top={`calc(${finding && !source ? findHeight : 0}px + var(--space-2))`}
			onclick={() => setAlone(false)}><Minimize size={16} /></button
		>
	{/if}
	<div class="beside">
		<div
			class="doc"
			id="note-note"
			bind:this={doc}
			onfocusin={editFocus}
			style:flex={phone ? null : besideShown ? '1 1 0' : `0 1 ${noteWidth}px`}
		>
			{#if sideShown}
				<div class="edge">
					<Splitter
						label="Resize the note"
						controls="note-note"
						value={noteWidth}
						min={NOTE_WIDTH.min}
						max={besideWidest}
						grows="right"
						grip
						reset={NOTE_WIDTH.initial}
						onresize={resizeNote}
					/>
				</div>
			{/if}
			{@render over?.()}
			<svelte:element this={heading} class="visually-hidden">{title}</svelte:element>
			<!-- One line of text, but as high as it is when it wraps: a long title is seen whole. -->
			<textarea
				class="title"
				rows="1"
				aria-label="Title"
				placeholder={note.day ? dayName(note.day) : UNTITLED}
				class:day={!!note.day}
				maxlength="200"
				readonly={fixed}
				title={locked ? 'This note is locked. Unlock it to rename it.' : undefined}
				bind:this={titleInput}
				value={draft.text}
				oninput={({ currentTarget: el }) => {
					// Pasted with a line break, say.
					if (el.value.includes('\n')) el.value = el.value.replace(/\s*\n\s*/g, ' ');
					draft.typed(el.value);
				}}
				onblur={() => draft.left()}
				{@attach draft.field}
				onkeydown={(e) => {
					if (e.key === 'Enter') {
						e.preventDefault();
						draft.left();
						writeOn();
					}
				}}
				{@attach (el) => {
					// Where the browser does not do it by itself (field-sizing).
					if (CSS.supports('field-sizing', 'content')) return;
					const fit = () => {
						el.style.height = 'auto';
						el.style.height = `${el.scrollHeight}px`;
					};
					$effect(() => {
						void draft.text;
						fit();
					});
					const seen = new ResizeObserver(fit);
					seen.observe(el.parentElement!);
					return () => seen.disconnect();
				}}></textarea>
			{#if locked}<p class="locked-by"><Lock size={13} />{lockedLine}</p>{/if}
			{#if reading}
				<p class="locked-by">
					<Eye size={13} />Reading view
					<button type="button" onclick={() => void toggleReading()}>Edit</button>
				</p>
			{/if}
			<div class="kind">
				{#if template}
					{#if fixed}
						<span class="chip"
							><span class="dot" style:background="var(--palette-{template.color})"
							></span>{template.name}</span
						>
					{:else}
						<button
							type="button"
							class="chip"
							aria-haspopup="menu"
							aria-label={`Template: ${template.name}`}
							title="This note's template"
							onclick={(e) => showMenu(e, templateItems, 'template')}
							><span class="dot" style:background="var(--palette-{template.color})"
							></span>{template.name}</button
						>
					{/if}
				{/if}
				<NoteTags tags={note.tags} onadd={fixed ? undefined : (by) => ontag(note, by)} />
			</div>
			<div class="subject" class:pictured={!!note.pictureId}>
				{#if note.pictureId}
					<NotePicture {ws} {note} locked={fixed} onchange={() => (picturing = true)} />
				{/if}
				{#key currentId}<NoteAbout
						{ws}
						{note}
						starts={unmade?.fields}
						locked={fixed}
						{naming}
						{phone}
					/>{/key}
			</div>
			{#if summing === currentId}
				{#await part( () => import('../ask/Summary.svelte'), () => (summing = null) ) then { default: Summary }}
					{#key currentId}
						<Summary
							{ws}
							noteId={currentId}
							before={() => noteEditor?.flush()}
							onput={fixed ? undefined : putIn}
							onclose={() => (summing = null)}
						/>
					{/key}
				{/await}
			{/if}
			{#key currentId}
				<DocEditor
					{ws}
					noteId={currentId}
					markdown={note.body}
					label="Note"
					placeholder="Start writing, or type / for a list, table or image."
					note
					begin={unmade?.begin}
					showHere={false}
					bind:source
					bind:here
					bind:this={noteEditor}
					{pins}
					locked={fixed}
					commentable={commentable && !locked}
				/>
			{/key}
			{#if noteFiles.length}
				{#await part(() => import('../files/NoteFiles.svelte')) then { default: NoteFiles }}
					<NoteFiles {ws} noteId={currentId} files={noteFiles} locked={fixed} />
				{/await}
			{/if}
			<LinkedFrom {ws} id={currentId} />
			{@render end?.()}
		</div>
		{#if sideShown}
			<div
				class="side"
				role="group"
				aria-label="Beside the note"
				style:top={`${topHeight}px`}
				style:height={`${leafHeight - topHeight}px`}
			>
				<div class="sidehead">
					<button
						class="tool"
						type="button"
						aria-pressed={layout.noteSide === 'contents'}
						onclick={() => layout.setNoteSide('contents')}>Contents</button
					>
					<button
						class="tool"
						type="button"
						aria-pressed={layout.noteSide === 'notes'}
						onclick={() => layout.setNoteSide('notes')}>Notes</button
					>
					<button
						class="tool"
						type="button"
						aria-pressed={layout.noteSide === 'comments'}
						onclick={() => layout.setNoteSide('comments')}
						>Comments{#if openThreads.length}<span class="count">{openThreads.length}</span
							>{/if}</button
					>
					<button
						class="icon hideside"
						type="button"
						aria-label="Hide contents and notes"
						title="Hide contents and notes"
						aria-expanded="true"
						bind:this={hideSideButton}
						onclick={toggleSide}><PanelRight size={15} /></button
					>
				</div>
				<div class="sidebody">
					{#if layout.noteSide === 'contents'}
						<NoteContents root={doc} scroller={leaf} barHeight={topHeight} {source} />
					{:else if layout.noteSide === 'comments'}
						{#await part(() => import('./NoteComments.svelte')) then { default: NoteComments }}
							<NoteComments {ws} noteId={currentId} {subnotebookId} {pins} {locked} {commentable} />
						{/await}
					{:else}
						{@render tree()}
					{/if}
				</div>
			</div>
		{/if}
		{#if besideShown}
			<section
				class="side two"
				aria-label="Note beside"
				style:top={`${topHeight}px`}
				style:height={`${leafHeight - topHeight}px`}
			>
				{#await part( () => import('./BesidePane.svelte'), () => noteDevice.setBeside(ws, undefined) ) then { default: BesidePane }}
					<BesidePane
						bind:this={besidePane}
						{ws}
						noteId={besideId ?? null}
						onclose={() => void toggleBeside()}
					/>
				{/await}
			</section>
		{/if}
		{#if commentsOver && !sideShown}
			<div
				class="side over"
				role="group"
				aria-label="Comments"
				style:top={`${topHeight}px`}
				style:height={`${leafHeight - topHeight}px`}
			>
				<div class="sidehead">
					<span class="overname">Comments</span>
					<button
						class="icon hideside"
						type="button"
						aria-label="Close comments"
						title="Close comments"
						onclick={() => (commentsOver = false)}><X size={15} /></button
					>
				</div>
				<div class="sidebody">
					{#await part(() => import('./NoteComments.svelte')) then { default: NoteComments }}
						<NoteComments {ws} noteId={currentId} {subnotebookId} {pins} {locked} {commentable} />
					{/await}
				</div>
			</div>
		{/if}
	</div>
	{#if noteDevice.counts}
		{#await part(() => import('../doc/WordCount.svelte')) then { default: WordCount }}
			<WordCount editor={noteEditor?.open()} />
		{/await}
	{/if}
</section>

<div class="menu" popover id={menuId} bind:this={menu} use:anchored>
	{#each moreItems() as item, i (item === 'separator' ? i : item.id)}
		{#if item === 'separator'}
			<hr />
		{:else if item.keep}
			<div class="option toggle">
				<Checkbox
					label={item.label}
					checked={item.checked === true}
					onchange={() => item.run?.()}
				/>
			</div>
		{:else if item.unavailable}
			<p class="note">{item.unavailable}</p>
		{:else}
			<button
				type="button"
				class="option"
				class:danger={item.danger}
				onclick={(e) => {
					const list = item.sub;
					menu?.hidePopover();
					if (list) showMenu(e, templateItems, 'template');
					else void item.run?.();
				}}
				>{item.label}{#if item.sub}…{/if}</button
			>
		{/if}
	{/each}
</div>

{#if shortPath && path.length}
	<div class="menu" popover id={crumbsMenuId} use:anchored>
		{#each path as p (p.id)}
			<button
				type="button"
				class="option"
				onclick={(e) => {
					(e.currentTarget.closest('[popover]') as HTMLElement | null)?.hidePopover();
					void open(p.id);
				}}>{noteTitle(p)}</button
			>
		{/each}
	</div>
{/if}

{#if toolbarParts && phone}
	<toolbarParts.Toolbar {...toolbarParts} docked bind:height={toolsHeight} />
{/if}

{#if typeOpen}
	{#await part( () => import('./NoteType.svelte'), () => (typeOpen = false) ) then { default: NoteType }}
		<NoteType
			bind:open={typeOpen}
			font={typeNow.font}
			size={typeNow.size}
			onchange={(font, size) => {
				typeNow = { font, size };
				noteEditor?.setNoteStyle(font, size);
			}}
		/>
	{/await}
{/if}

{#if historyOpen}
	{#await part( () => import('../history/NoteHistory.svelte'), () => (historyOpen = false) ) then { default: NoteHistory }}
		<NoteHistory {ws} noteId={currentId} {title} bind:open={historyOpen} />
	{/await}
{/if}
{#if attachingFiles}
	{#await part( () => import('../files/FilePicker.svelte'), () => (attachingFiles = false) ) then { default: FilePicker }}
		<FilePicker {ws} noteId={currentId} onclose={() => (attachingFiles = false)} />
	{/await}
{/if}

{#if picturing}
	{#await part( () => import('../doc/ImagePicker.svelte'), () => (picturing = false) ) then { default: ImagePicker }}
		<ImagePicker
			{ws}
			noteId={currentId}
			bind:open={picturing}
			picture
			onpick={(images) => {
				const id = attachmentOf(images[0]?.src ?? '')?.id;
				if (id) void setPicture(ws, currentId, id);
			}}
		/>
	{/await}
{/if}
{#if addingField}
	{#await part( () => import('./AddField.svelte'), () => (addingField = false) ) then { default: AddField }}
		<AddField onclose={() => (addingField = false)} onadd={(f) => void addField(f)} />
	{/await}
{/if}

{#if commentsSheetOpen}
	<dialog
		class="sheet"
		bind:this={commentsSheet}
		use:aboveKeyboard
		aria-label="Comments"
		onclose={() => (commentsSheetOpen = false)}
	>
		<div class="sheethead">
			<h2>
				Comments{#if openThreads.length}<span class="count">{openThreads.length}</span>{/if}
			</h2>
			<button class="icon" type="button" aria-label="Close" onclick={() => commentsSheet?.close()}
				><X size={16} /></button
			>
		</div>
		<div class="sheetbody">
			{#await part(() => import('./NoteComments.svelte')) then { default: NoteComments }}
				<NoteComments {ws} noteId={currentId} {subnotebookId} {pins} {locked} {commentable} />
			{/await}
		</div>
	</dialog>
{/if}

<style>
	.leaf {
		display: flex;
		flex-direction: column;
		min-width: 0;
		min-height: 0;
		overflow-y: auto;
	}
	.bar {
		position: sticky;
		top: 0;
		/* Over the note's edge, which runs the note's whole length. */
		z-index: 6;
		flex: none;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		min-height: calc(46px * var(--control-scale));
		padding: var(--space-1) var(--space-3) calc(var(--space-1) - 1px) var(--space-5);
		border-bottom: var(--border-width) solid var(--border);
		background: var(--surface-0);
	}
	.leaf.folded .bar {
		padding-left: var(--space-3);
	}
	/* With the toolbar the path takes what it needs and gives way to it, in a
	   row whose width is the bar's own, whatever the two of them show. */
	.bar:has(.toolbar-room) {
		flex-wrap: nowrap;
	}
	.row {
		display: contents;
	}
	.row.shared {
		flex: 1 1 0;
		display: flex;
		align-items: center;
		gap: var(--space-2);
	}
	.crumbs.tight {
		flex: 0 1 auto;
		flex-wrap: nowrap;
		overflow: hidden;
		white-space: nowrap;
	}
	.crumbs.tight .here-crumb {
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.measure {
		position: absolute;
		display: flex;
		width: max-content;
		visibility: hidden;
		pointer-events: none;
	}
	.measure .crumbs {
		flex: none;
		flex-wrap: nowrap;
		white-space: nowrap;
	}
	.measure .crumb {
		padding: 0 var(--space-1);
	}
	/* The row's gap, and the toolbar's line and the space after it. */
	.measure .parting {
		flex: none;
		width: calc(2 * var(--space-2) + var(--border-width));
	}
	.toolbar-room {
		box-sizing: border-box;
		flex: 1 1 0;
		display: flex;
		align-items: center;
		min-width: 0;
		padding-left: var(--space-2);
		border-left: var(--border-width) solid var(--border);
	}
	.option.toggle {
		padding: 0 var(--space-2);
	}
	.crumbs {
		flex: 1;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 2px;
		min-width: 0;
		font-size: var(--text-sm);
		color: var(--text-secondary);
	}
	.crumbs button {
		min-height: max(var(--tap-min), 26px);
		padding: 0 var(--space-1);
		border: none;
		border-radius: var(--radius-sm);
		background: none;
		color: inherit;
		font: inherit;
		cursor: pointer;
	}
	.crumbs button:hover {
		background: var(--surface-2);
		color: var(--text-primary);
	}
	.sep {
		color: var(--text-muted);
	}
	.here-crumb {
		padding: 0 var(--space-1);
		color: var(--text-primary);
		font-weight: 550;
	}
	.people {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--text-xs);
		color: var(--text-secondary);
	}
	.faces {
		display: inline-flex;
	}
	.faces > :global(* + *) {
		margin-left: -5px;
	}
	.icon,
	.tool {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: var(--space-1);
		min-width: max(var(--tap-min), 30px);
		min-height: max(var(--tap-min), 30px);
		padding: 0 var(--space-1);
		border: none;
		border-radius: var(--radius-md);
		background: none;
		color: var(--text-secondary);
		font-size: var(--text-sm);
		cursor: pointer;
	}
	.tool {
		padding: 0 var(--space-2);
	}
	.icon:hover,
	.tool:hover,
	.tool[aria-pressed='true'] {
		background: var(--surface-2);
		color: var(--text-primary);
	}
	/* Where a splitter sits: on the right edge of what it resizes. */
	.edge {
		position: absolute;
		top: 0;
		right: 0;
		bottom: 0;
	}
	/* The note has an edge you can see: the space beyond it is a step darker. */
	.beside {
		display: flex;
		flex: 1 0 auto;
		align-items: stretch;
		min-width: 0;
		background: var(--surface-1);
	}
	.doc {
		position: relative;
		flex: 1 1 auto;
		min-width: 0;
		padding: var(--space-6) calc(var(--space-7) - 1px) var(--space-7) var(--space-7);
		border-right: var(--border-width) solid var(--border-strong);
		background: var(--surface-0);
	}
	/* A heading gone to stops clear of the bar. */
	.doc :global(.doc-body :is(h1, h2, h3, h4, h5, h6)) {
		scroll-margin-top: calc(46px * var(--control-scale) + var(--space-3));
	}
	.side {
		position: sticky;
		display: flex;
		flex: 1 1 0;
		flex-direction: column;
		align-self: flex-start;
		min-width: 0;
		overflow: hidden;
	}
	.side.two {
		flex: 1 1 0;
	}
	/* Over the note's edge: there is no room beside it. */
	.side.over {
		flex: 0 0 min(340px, 100%);
		margin-left: calc(-1 * min(340px, 100%));
		z-index: 5;
		border-left: var(--border-width) solid var(--border-strong);
		background: var(--surface-1);
	}
	.overname {
		align-self: center;
		font-size: var(--text-sm);
		font-weight: 600;
	}
	.count {
		margin-left: var(--space-1);
		color: var(--text-secondary);
		font-size: var(--text-xs);
	}
	.sidehead {
		display: flex;
		flex: none;
		flex-wrap: wrap;
		gap: var(--space-1);
		padding: var(--space-3) var(--space-2) var(--space-2);
	}
	/* Three tabs and the hide button fit a narrow panel on one line. */
	.sidehead .tool {
		padding: 0 var(--space-1);
	}
	.hideside {
		margin-left: auto;
	}
	/* Fills the panel at any width, its scroll bar at the panel's right edge. */
	.sidebody {
		flex: 1;
		min-height: 0;
		padding: 0 var(--space-3) var(--space-3) var(--space-2);
		overflow-y: auto;
	}
	.title {
		display: block;
		width: 100%;
		margin-bottom: var(--space-3);
		padding: 0;
		border: none;
		background: none;
		overflow: hidden;
		overflow-wrap: anywhere;
		resize: none;
		field-sizing: content;
		color: var(--text-primary);
		font-family: var(--font-heading);
		font-size: var(--text-3xl);
		font-weight: var(--heading-weight);
		line-height: 1.2;
	}
	/* A day is its note's name, and reads as one, until another is being typed. */
	.title.day:not(:focus)::placeholder {
		color: inherit;
		opacity: 1;
	}
	.title:focus-visible {
		outline: none;
		box-shadow: 0 2px 0 var(--accent);
	}
	/* Its template and its tags. */
	.kind {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		margin: 0 0 var(--space-3);
	}
	.kind:empty {
		display: none;
	}
	.chip {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		min-height: max(var(--tap-min), 24px);
		padding: 0 var(--space-2);
		border: none;
		border-radius: var(--radius-full);
		background: var(--surface-2);
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 550;
	}
	button.chip {
		cursor: pointer;
	}
	button.chip:hover {
		color: var(--text-primary);
	}
	.dot {
		width: 8px;
		height: 8px;
		border-radius: var(--radius-full);
	}
	.subject.pictured {
		display: grid;
		grid-template-columns: 180px minmax(0, 1fr);
		align-items: start;
		gap: var(--space-5);
		margin-bottom: var(--space-4);
	}
	.place {
		overflow: hidden;
		max-width: 180px;
		padding: 0 var(--space-1);
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	hr {
		margin: var(--space-1) 0;
		border: none;
		border-top: var(--border-width) solid var(--border);
	}
	/* Who locked the note, quietly under its title. */
	.locked-by {
		display: flex;
		align-items: center;
		gap: var(--space-1);
		margin: calc(-1 * var(--space-2)) 0 var(--space-3);
		color: var(--text-secondary);
		font-size: var(--text-xs);
	}
	.locked-by button {
		min-height: max(var(--tap-min), 24px);
		padding: 0 var(--space-1);
		border: none;
		border-radius: var(--radius-sm);
		background: none;
		color: var(--accent-text);
		font: inherit;
		cursor: pointer;
	}
	.locked-by button:hover {
		text-decoration: underline;
	}
	.finding {
		position: sticky;
		z-index: 6;
		flex: none;
	}
	/* The note alone, over everything but the menus and messages. */
	.leaf.alone {
		position: fixed;
		inset: 0;
		z-index: 40;
		background: var(--surface-0);
	}
	.alone .bar {
		display: none;
	}
	.alone .beside {
		justify-content: center;
		background: none;
	}
	.alone .doc {
		border: none;
	}
	.alone .leave {
		position: fixed;
		right: var(--space-4);
		z-index: 7;
		background: var(--surface-0);
	}
	/* Long enough for all of it on a laptop's screen. */
	.menu {
		max-height: calc(100vh - 7rem);
	}
	.menu .option {
		width: 100%;
		border: none;
		background: none;
		color: var(--text-primary);
		font-size: var(--text-sm);
		text-align: left;
		min-height: max(var(--tap-min), 30px);
	}
	.menu .danger {
		color: var(--danger);
	}
	.menu .note {
		max-width: 240px;
		padding: var(--space-1) var(--space-2);
		font-size: var(--text-xs);
		color: var(--text-secondary);
	}
	.sheet {
		width: 100%;
		max-width: 100%;
		max-height: 80vh;
		margin: auto 0 0;
		padding: var(--space-3) 0 var(--space-4);
		border: none;
		border-radius: var(--radius-lg) var(--radius-lg) 0 0;
		background: var(--surface-0);
		color: var(--text-primary);
	}
	.sheet::backdrop {
		background: var(--scrim-sheet);
	}
	.sheethead {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 0 var(--space-3) var(--space-2) var(--space-5);
	}
	.sheethead h2 {
		font-size: var(--text-md);
	}
	/* Only on a phone, while the note is edited. */
	.done {
		flex: none;
		min-height: var(--touch-target);
		padding: 0 var(--space-3);
		border: none;
		border-radius: var(--radius-md);
		background: none;
		color: var(--accent-text);
		font-size: var(--text-lg);
		font-weight: 600;
		cursor: pointer;
	}
	@media (max-width: 720px) {
		/* One row: Notes, the path on one line, Comments and More. */
		.bar,
		.leaf.folded .bar {
			flex-wrap: nowrap;
			gap: 0;
			min-height: 52px;
			padding: 0 max(var(--space-1), env(safe-area-inset-right)) 0
				max(var(--space-1), env(safe-area-inset-left));
		}
		.bar .icon,
		.bar .tool {
			flex: none;
			min-width: var(--touch-target);
			min-height: var(--touch-target);
			padding: 0 var(--space-2);
			color: var(--text-primary);
		}
		.bar .tool[aria-pressed='true'] {
			background: none;
		}
		.n {
			font-size: var(--text-sm);
			font-weight: 600;
			color: var(--text-secondary);
		}
		.crumbs {
			flex-wrap: nowrap;
			gap: 0;
			padding: 0 var(--space-1);
			overflow-x: auto;
			overscroll-behavior-x: contain;
			scrollbar-width: none;
			white-space: nowrap;
			font-size: var(--text-md);
		}
		.crumbs::-webkit-scrollbar {
			display: none;
		}
		/* Notes before the ones shown are off to the left. */
		.crumbs.cut {
			mask-image: linear-gradient(to right, transparent, var(--surface-0) var(--space-5));
		}
		.crumbs > * {
			flex: none;
		}
		.crumbs button {
			min-height: var(--touch-target);
			min-width: 0;
		}
		.here-crumb {
			color: var(--text-primary);
			font-size: var(--text-lg);
			font-weight: 600;
		}
		.people {
			flex: none;
			padding: 0 var(--space-1);
		}
		.said {
			display: none;
		}
		/* The note, the whole width with no edge, in a phone's type, its end
		   clear of the tab bar. */
		.beside {
			background: var(--surface-0);
		}
		.subject.pictured {
			grid-template-columns: minmax(0, 1fr);
		}
		.doc {
			padding: var(--space-4) max(var(--space-4), env(safe-area-inset-right))
				calc(2 * var(--space-7)) max(var(--space-4), env(safe-area-inset-left));
			border-right: none;
		}
		/* Every note's title the same, a heading sized for a phone; a field's
		   type is otherwise kept at 16px (base.css). */
		.title {
			margin-bottom: var(--space-3);
			font-size: calc((var(--text-2xl) + var(--text-3xl)) / 2) !important;
			line-height: 1.2;
		}
		/* Being edited: the note over everything, above the keyboard. */
		.leaf.editing {
			position: fixed;
			top: 0;
			right: 0;
			left: 0;
			z-index: 40;
			height: 100%;
			background: var(--surface-0);
		}
		.leaf.editing .doc {
			padding-bottom: var(--space-7);
		}
		/* The sheets: notes and comments. */
		.sheet {
			max-height: 85dvh;
			padding: var(--space-2) 0 calc(var(--space-4) + env(safe-area-inset-bottom));
			overflow-y: auto;
			overscroll-behavior: contain;
		}
		.sheet::before {
			content: '';
			display: block;
			width: 36px;
			height: 4px;
			margin: 0 auto var(--space-2);
			border-radius: 2px;
			background: var(--border-strong);
		}
		.sheetbody {
			padding: 0 max(var(--space-4), env(safe-area-inset-right)) 0
				max(var(--space-4), env(safe-area-inset-left));
		}
		.sheethead {
			gap: var(--space-1);
			padding: 0 var(--space-2) var(--space-2) var(--space-4);
		}
		.sheethead h2 {
			flex: 1;
			font-size: var(--text-lg);
			font-weight: 600;
		}
		.sheethead .icon {
			min-width: var(--touch-target);
			min-height: var(--touch-target);
			color: var(--text-primary);
		}
	}
</style>
