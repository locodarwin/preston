<script lang="ts">
	// A page: its path, the people in it, its Markdown
	// view and its menu above it; its title, what it says of its subject and
	// its live document below; and, in the space left over on its right, its
	// contents, the pages or its comments.
	import Ellipsis from '@lucide/svelte/icons/ellipsis';
	import ListTree from '@lucide/svelte/icons/list-tree';
	import FileCode from '@lucide/svelte/icons/file-code';
	import Lock from '@lucide/svelte/icons/lock';
	import LockOpen from '@lucide/svelte/icons/lock-open';
	import MessageSquare from '@lucide/svelte/icons/message-square';
	import PanelLeft from '@lucide/svelte/icons/panel-left';
	import PanelRight from '@lucide/svelte/icons/panel-right';
	import X from '@lucide/svelte/icons/x';
	import { tick, untrack, type Snippet } from 'svelte';
	import { page as route } from '$app/state';
	import { aboveKeyboard } from '../../aboveKeyboard';
	import { announce } from '../../announce.svelte';
	import { attachmentOf } from '../../attachmentUrl';
	import { copyText } from '../../clipboard';
	import { contextMenu, type MenuItem } from '../../contextMenu.svelte';
	import { formatDate } from '../../dates';
	import { CommentPins } from '../../docs/commentPins.svelte';
	import { revealInFolds } from '../../docs/folds';
	import type { ToolbarParts } from '../../docs/toolbar';
	import { keymap } from '../../keys/keymap.svelte';
	import { layout, WIKI_PAGE, WIKI_SIDE_MIN } from '../../layout.svelte';
	import { slugOf } from '../../mentions';
	import { UNTITLED } from '../../noteName';
	import { isLocked, LOCKED_MESSAGE, lockReason } from '../../pageLock';
	import { pageHref, pageTitle, placeName } from '../../pages';
	import { anchored } from '../../popover';
	import { preferences } from '../../preferences.svelte';
	import { mayComment, mayEdit } from '../../projectRole';
	import { session } from '../../session.svelte';
	import { engine } from '../../sync/engine.svelte';
	import type { FieldKind, Page, PageTemplate } from '../../sync/entities';
	import { openText } from '../../sync/openTexts';
	import {
		addPageField,
		setPageLock,
		setPageTemplate,
		setPageTitle,
		setPicture
	} from '../../sync/pages';
	import { toasts } from '../../toasts.svelte';
	import { immersive } from '../../ui.svelte';
	import { uuid } from '../../uuid';
	import Avatar from '../Avatar.svelte';
	import Checkbox from '../Checkbox.svelte';
	import DocEditor from '../doc/DocEditor.svelte';
	import LinkedFrom from '../doc/LinkedFrom.svelte';
	import Splitter from '../Splitter.svelte';
	import WikiContents from '../wiki/WikiContents.svelte';
	import { freshPage } from './fresh.svelte';
	import PageAbout from './PageAbout.svelte';
	import { above } from './pageList';
	import PagePicture from './PagePicture.svelte';

	interface Props {
		ws: string;
		page: Page;
		/** The pages of the project or the Unfiled it is in. */
		pages: Page[];
		/** The page's title is the page's h1, or an h2 under a project's. */
		heading?: 'h1' | 'h2' | 'h3';
		phone: boolean;
		/** Whether the list of pages is beside it, and showing or hiding that. */
		treeOpen: boolean;
		ontree: () => void;
		/** Shows a page; resolves once it is shown. */
		onopen: (pageId: string) => Promise<void> | void;
		/** Asks for a new page under one. */
		onnew: (under: Page) => void;
		onmove: (page: Page) => void;
		onremove: (page: Page) => void;
		/** Opens a template to change it, for those who may. */
		ontemplate?: (id: string) => void;
		/** The list of pages, for the panel beside the page. */
		tree: Snippet;
	}

	let {
		ws,
		page,
		pages,
		heading = 'h1',
		phone,
		treeOpen,
		ontree,
		onopen,
		onnew,
		onmove,
		onremove,
		ontemplate,
		tree
	}: Props = $props();

	// The page's width: as dragged, up to the space there is, so the edge never
	// runs off the screen. A phone always uses all of it. The space is taken with
	// the scroll bar in it: whether the page scrolls depends on its width, and
	// a width that depended on that in turn could go back and forth for ever.
	let leafWidth = $state(0);
	const widest = $derived(Math.max(WIKI_PAGE.min, leafWidth || WIKI_PAGE.max));
	let leafHeight = $state(0);
	let barHeight = $state(0);
	let leaf = $state<HTMLElement>();
	let doc = $state<HTMLElement>();

	// A link to a part of a page (`/page` in a comment) names its heading after
	// the "#": once the page has drawn, go there.
	$effect(() => {
		const wanted = route.url.hash.slice(1);
		void currentId;
		if (!wanted) return;
		let left = 40;
		const look = setInterval(() => {
			const found = [
				...document.querySelectorAll<HTMLElement>('.wiki .doc-body :is(h1, h2, h3, h4, h5, h6)')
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
	const projectId = $derived(page.projectId);
	const placeTitle = $derived(replica ? placeName(replica, projectId) : '');
	// What the reader may do here. The server holds everyone to it.
	const editable = $derived(mayEdit(ws, projectId));
	const commentable = $derived(mayComment(ws, projectId));
	const byId = $derived(new Map(pages.map((p) => [p.id, p])));
	const currentId = $derived(page.id);
	const title = $derived(pageTitle(page));
	const template = $derived(replica?.template(page.templateId));
	const templates = $derived(replica?.templates() ?? []);
	// Locked against changes (pageLock.ts): shown as it is, with who locked it.
	const locked = $derived(isLocked(page));
	/** Shown to read and not to write: locked, or by somebody who only reads here. */
	const fixed = $derived(locked || !editable);
	const lockedLine = $derived.by(() => {
		if (!page.lockedBy) return '';
		const who = session.personOf(ws, page.lockedBy).name;
		return page.lockedAt
			? `Locked by ${who}, ${formatDate(new Date(page.lockedAt))}`
			: `Locked by ${who}`;
	});
	const deleteReason = $derived(lockReason(pages, page.id, 'delete'));
	const moveReason = $derived(lockReason(pages, page.id, 'move'));
	// The path to the page, from the top down.
	const path = $derived(above(byId, page));

	// On a phone, a page being edited has the whole screen: the bar, the page
	// and the formatting row, all above the on-screen keyboard. Done, or focus
	// going anywhere but the page, its tools and their dialogs, gives the frame back.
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
	// page (a diagram's Full screen) does not.
	function editLeft() {
		clearTimeout(leaving);
		leaving = setTimeout(() => {
			const at = document.activeElement;
			// The formatting row is drawn outside the wiki; a diagram's own tools are inside it.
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
	// The panel on the page's right takes what is left over, if that is enough.
	const sideShown = $derived(
		!phone &&
			layout.wikiSideOpen &&
			leafWidth - Math.min(layout.wikiPageWidth, widest) >= WIKI_SIDE_MIN
	);
	// Beside the panel, as dragged, up to what leaves the panel its room; with
	// the panel hidden, all the room there is, and no edge to drag.
	const besideWidest = $derived(Math.max(WIKI_PAGE.min, widest - WIKI_SIDE_MIN));
	const pageWidth = $derived(sideShown ? Math.min(layout.wikiPageWidth, widest) : widest);
	function resizePage(px: number) {
		layout.setWikiPageWidth(Math.min(px, besideWidest));
	}
	// Offered whenever it is not showing and could: showing it makes the room.
	const sideOffered = $derived(!phone && !sideShown && leafWidth >= WIKI_PAGE.min + WIKI_SIDE_MIN);
	let showSideButton = $state<HTMLButtonElement>();
	let hideSideButton = $state<HTMLButtonElement>();
	async function toggleSide() {
		if (sideShown) {
			layout.setWikiSideOpen(false);
			await tick();
			showSideButton?.focus();
			return;
		}
		layout.setWikiSideOpen(true);
		if (leafWidth - layout.wikiPageWidth < WIKI_SIDE_MIN) {
			layout.setWikiPageWidth(leafWidth - WIKI_SIDE_MIN);
		}
		await tick();
		hideSideButton?.focus();
	}
	// The comments on the page: beside it when there is
	// room, over its edge when not, and in a sheet on a phone.
	const pins = new CommentPins(showComments);
	let commentsOver = $state(false);
	let commentsSheet = $state<HTMLDialogElement>();
	let commentsSheetOpen = $state(false);
	const commentsShown = $derived(
		commentsOver || (sideShown && layout.wikiSide === 'comments') || commentsSheetOpen
	);
	function showComments() {
		if (phone) {
			commentsSheetOpen = true;
			void tick().then(() => {
				if (commentsSheet && !commentsSheet.open) commentsSheet.showModal();
			});
		} else if (leafWidth - layout.wikiPageWidth >= WIKI_SIDE_MIN) {
			layout.setWikiSideOpen(true);
			layout.setWikiSide('comments');
		} else {
			commentsOver = true;
		}
	}
	function toggleComments() {
		if (commentsOver) commentsOver = false;
		else if (sideShown && layout.wikiSide === 'comments') layout.setWikiSide('contents');
		else showComments();
	}
	const openThreads = $derived.by(() => {
		const r = replica;
		if (!r) return [];
		const live = new Set(r.pageComments(currentId).map((c) => c.threadId));
		return r.pageThreads(currentId).filter((t) => !t.resolvedAt && live.has(t.id));
	});
	// Each page's threads are drawn in its text; another page starts afresh.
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
			// A thread on the page as a whole has no words to draw.
			pins.pins = list
				.filter((t) => t.quote)
				.map((t) => ({ id: t.id, anchor: t.anchor, quote: t.quote }));
		});
	});
	// A link from a notification names a thread: open it once its page is showing.
	let threadAsked = '';
	$effect(() => {
		const wanted = route.url.searchParams.get('thread');
		if (!wanted || wanted === threadAsked || !replica) return;
		if (!replica.pageThreads(currentId).some((t) => t.id === wanted)) return;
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
	let pageEditor = $state<{
		flush(): Promise<void>;
		pageStyle(): { font: string | null; size: string | null };
		setPageStyle(font: string | null, size: string | null): void;
		toolbar(): ToolbarParts | null;
		currentMarkdown(): string | null;
		fill(markdown: string): boolean;
	}>();

	// The formatting toolbar, once the page's editor has loaded it: in the
	// bar beside the path, or above the keyboard on a phone. When the bar is
	// short of room the path gives way first, what is above this page
	// becoming "…", and then the toolbar folds (DocToolbar).
	const toolbarParts = $derived(
		preferences.current.wikiToolbar ? (pageEditor?.toolbar() ?? null) : null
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
	// The page's own font and size, from its menu.
	let typeOpen = $state(false);
	let typeNow = $state<{ font: string | null; size: string | null }>({ font: null, size: null });
	let showButton = $state<HTMLButtonElement>();
	/** Puts focus on the button that shows the list of pages, once it is there. */
	export const focusTree = () => showButton?.focus();
	function keys(e: KeyboardEvent) {
		// A comment, from anywhere on the page but its comments and dialogs: on the
		// words selected, or with none, on the page as a whole. The page's text
		// hears it first (DocTools).
		const at = e.target instanceof Element ? e.target : null;
		if (
			!e.defaultPrevented &&
			(!at ||
				at === document.body ||
				(leaf?.contains(at) && !at.closest('.comments, .pane, dialog'))) &&
			keymap.match('elsewhere', e, { field: true }) === 'doc.comment'
		) {
			e.preventDefault();
			comment();
		}
	}

	const open = (id: string) => onopen(id);

	// The title, saved as it is typed.
	let draft = $state('');
	let titleInput = $state<HTMLInputElement>();
	let saving: ReturnType<typeof setTimeout> | undefined;
	// It follows the page shown, and a rename from another device while
	// the title is not being edited; never what is being typed.
	let titleOfShown = '';
	$effect(() => {
		const id = page.id;
		const title = page.title;
		untrack(() => {
			if (id !== titleOfShown) {
				// Another page: what was typed for the last one is saved first.
				if (saving) saveTitle();
				draft = title;
			} else if (document.activeElement !== titleInput) draft = title;
			titleOfShown = id;
			typedFor = id;
		});
	});
	// The page the title being typed belongs to, whatever is shown by the
	// time it is saved.
	let typedFor = '';
	function saveTitle() {
		clearTimeout(saving);
		const p = replica?.page(typedFor);
		saving = undefined;
		if (p && !isLocked(p) && editable && draft.trim() !== p.title)
			void setPageTitle(ws, p.id, draft);
	}

	$effect(() => openText({ save: () => saving && saveTitle() }));

	/** Saves what was typed here, before a lock that would refuse its last words. */
	export async function flush() {
		if (saving) saveTitle();
		await pageEditor?.flush();
	}
	async function toggleLock() {
		const on = !locked;
		if (on) await flush();
		await setPageLock(ws, currentId, on);
		announce(on ? `Locked ${title}` : `Unlocked ${title}`);
	}
	/** Starts a comment, unless the page is locked. */
	function comment(whole = false) {
		if (!commentable) return;
		if (locked) return void toasts.show(LOCKED_MESSAGE);
		if (whole) pins.beginWhole();
		else pins.comment();
	}

	let source = $state(false);
	// The page's history, in a dialog loaded when it opens.
	let historyOpen = $state(false);
	// Files from Files this page links to, and choosing more.
	let attachingFiles = $state(false);
	const files = $derived(
		engine
			.replica(ws)
			?.allFiles()
			.filter((f) => f.current) ?? []
	);
	/** Whether each of them is on this page already, which leaves none to attach. */
	const allHere = $derived.by(() => {
		const here = new Set(
			engine
				.replica(ws)
				?.linkedFiles(currentId)
				.map((f) => f.id)
		);
		return files.every((f) => here.has(f.id));
	});
	const pageFiles = $derived(engine.replica(ws)?.linkedFiles(currentId) ?? []);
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

	// A page just made: its template's text is typed into the live document, so
	// it is there offline too, and the cursor goes where writing starts.
	$effect(() => {
		const from = freshPage.page;
		if (!from || from.id !== currentId) return;
		if (!from.named) void tick().then(() => titleInput?.focus());
		let left = 100;
		const look = setInterval(() => {
			const text = doc?.querySelector<HTMLElement>('.doc-body');
			const ready = !!text && pageEditor?.currentMarkdown() != null;
			if (ready && from.body) pageEditor?.fill(from.body);
			if (ready && from.named && !document.querySelector('dialog[open]')) text.focus();
			if (!ready && --left) return;
			clearInterval(look);
			freshPage.done(from.id);
		}, 50);
		return () => clearInterval(look);
	});

	// What the page says of its subject. A page has none of it until asked.
	let naming = $state(false);
	let picturing = $state(false);
	let addingField = $state(false);
	$effect(() => {
		void currentId;
		naming = false;
	});
	async function addField(field: { name: string; kind: FieldKind }) {
		await addPageField(ws, currentId, field);
		announce(`Added ${field.name}`);
	}
	function follow(t: PageTemplate | null) {
		return import('../../menus').then((m) =>
			m.tracked(t ? `This note uses the ${t.name} template` : 'This note uses no template', () =>
				setPageTemplate(ws, currentId, t)
			)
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

	const menuId = `page-menu-${uuid()}`;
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
					...(page.pictureId
						? []
						: [{ id: 'picture', label: 'Add a picture…', run: () => (picturing = true) }]),
					...(templates.length ? [{ id: 'template', label: 'Template', sub: templateItems }] : []),
					'separator'
				];
		return [
			...(editable
				? [{ id: 'new', label: 'New note under this one', run: () => onnew(page) }]
				: []),
			...remark,
			...change,
			{ id: 'link', label: 'Copy link', run: copyLink },
			{
				id: 'toolbar',
				label: 'Show the formatting toolbar',
				checked: preferences.current.wikiToolbar,
				keep: true,
				run: () => preferences.set({ wikiToolbar: !preferences.current.wikiToolbar })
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
								typeNow = pageEditor?.pageStyle() ?? { font: null, size: null };
								typeOpen = true;
							}
						}
					]),
			...(editable ? [{ id: 'history', label: 'History', run: () => (historyOpen = true) }] : []),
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
							run: () => onmove(page),
							unavailable: moreWhy(moveReason)
						},
						{ id: 'lock', label: locked ? 'Unlock note' : 'Lock note', run: toggleLock },
						'separator' as const,
						{
							id: 'delete',
							label: 'Move to the trash',
							danger: true,
							run: () => onremove(page),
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
	async function copyLink() {
		await copyText(location.origin + pageHref(page));
		toasts.show('Link copied');
	}
</script>

<svelte:window onkeydown={keys} />

<section
	class="leaf"
	aria-label={title}
	class:folded={!treeOpen || phone}
	class:editing={phone && editing}
	style:top={phone && editing && seen ? `${seen.top}px` : null}
	style:height={phone && editing && seen
		? `${seen.height - (toolbarParts ? toolsHeight : 0)}px`
		: null}
	bind:this={leaf}
	bind:offsetWidth={leafWidth}
	bind:clientHeight={leafHeight}
>
	<div class="bar" bind:offsetHeight={barHeight}>
		{#if !treeOpen || phone}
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
							aria-label={`Notes above: ${path.map(pageTitle).join(', ')}`}
							title={path.map(pageTitle).join(' / ')}>…</button
						>
						<span class="sep" aria-hidden="true">/</span>
					{/if}
				{:else}
					<span class="place" title={placeTitle}>{placeTitle}</span>
					<span class="sep" aria-hidden="true">/</span>
					{#each path as p (p.id)}
						<button type="button" onclick={() => open(p.id)}>{pageTitle(p)}</button>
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
						{#each path as p (p.id)}<span class="crumb">{pageTitle(p)}</span><span class="sep"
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
		{#if phone && editing}
			<!-- Kept from taking focus, so the page's own blur ends the editing. -->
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
	<div class="beside">
		<div
			class="doc"
			id="wiki-page"
			bind:this={doc}
			onfocusin={editFocus}
			style:flex={phone ? null : `0 1 ${pageWidth}px`}
		>
			{#if sideShown}
				<div class="edge">
					<Splitter
						label="Resize the note"
						controls="wiki-page"
						value={pageWidth}
						min={WIKI_PAGE.min}
						max={besideWidest}
						grows="right"
						grip
						reset={WIKI_PAGE.initial}
						onresize={resizePage}
					/>
				</div>
			{/if}
			<svelte:element this={heading} class="visually-hidden">{title}</svelte:element>
			<input
				class="title"
				aria-label="Title"
				placeholder={UNTITLED}
				maxlength="200"
				readonly={fixed}
				title={locked ? 'This note is locked. Unlock it to rename it.' : undefined}
				bind:this={titleInput}
				bind:value={draft}
				oninput={() => {
					clearTimeout(saving);
					saving = setTimeout(saveTitle, 600);
				}}
				onblur={saveTitle}
				onkeydown={(e) => {
					if (e.key === 'Enter') {
						e.preventDefault();
						saveTitle();
						doc?.querySelector<HTMLElement>('.doc-body')?.focus();
					}
				}}
			/>
			{#if locked}<p class="locked-by"><Lock size={13} />{lockedLine}</p>{/if}
			{#if template}
				<p class="kind">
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
				</p>
			{/if}
			<div class="subject" class:pictured={!!page.pictureId}>
				{#if page.pictureId}
					<PagePicture {ws} {page} locked={fixed} onchange={() => (picturing = true)} />
				{/if}
				{#key currentId}<PageAbout {ws} {page} locked={fixed} {naming} {phone} />{/key}
			</div>
			{#key currentId}
				<DocEditor
					{ws}
					pageId={currentId}
					markdown={page.body}
					label="Note"
					placeholder="Start writing, or type / for a list, table or image."
					page
					showHere={false}
					bind:source
					bind:here
					bind:this={pageEditor}
					{pins}
					locked={fixed}
					commentable={commentable && !locked}
				/>
			{/key}
			{#if pageFiles.length}
				{#await import('../files/PageFiles.svelte') then { default: PageFiles }}
					<PageFiles {ws} pageId={currentId} files={pageFiles} locked={fixed} />
				{/await}
			{/if}
			<LinkedFrom {ws} id={currentId} />
		</div>
		{#if sideShown}
			<div
				class="side"
				role="group"
				aria-label="Beside the note"
				style:top={`${barHeight}px`}
				style:height={`${leafHeight - barHeight}px`}
			>
				<div class="sidehead">
					<button
						class="tool"
						type="button"
						aria-pressed={layout.wikiSide === 'contents'}
						onclick={() => layout.setWikiSide('contents')}>Contents</button
					>
					<button
						class="tool"
						type="button"
						aria-pressed={layout.wikiSide === 'pages'}
						onclick={() => layout.setWikiSide('pages')}>Notes</button
					>
					<button
						class="tool"
						type="button"
						aria-pressed={layout.wikiSide === 'comments'}
						onclick={() => layout.setWikiSide('comments')}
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
					{#if layout.wikiSide === 'contents'}
						<WikiContents root={doc} scroller={leaf} {barHeight} {source} />
					{:else if layout.wikiSide === 'comments'}
						{#await import('../wiki/PageComments.svelte') then { default: PageComments }}
							<PageComments {ws} pageId={currentId} {projectId} {pins} {locked} {commentable} />
						{/await}
					{:else}
						{@render tree()}
					{/if}
				</div>
			</div>
		{/if}
		{#if commentsOver && !sideShown}
			<div
				class="side over"
				role="group"
				aria-label="Comments"
				style:top={`${barHeight}px`}
				style:height={`${leafHeight - barHeight}px`}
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
					{#await import('../wiki/PageComments.svelte') then { default: PageComments }}
						<PageComments {ws} pageId={currentId} {projectId} {pins} {locked} {commentable} />
					{/await}
				</div>
			</div>
		{/if}
	</div>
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
				}}>{pageTitle(p)}</button
			>
		{/each}
	</div>
{/if}

{#if toolbarParts && phone}
	<toolbarParts.Toolbar {...toolbarParts} docked bind:height={toolsHeight} />
{/if}

{#if typeOpen}
	{#await import('../wiki/PageType.svelte') then { default: PageType }}
		<PageType
			bind:open={typeOpen}
			font={typeNow.font}
			size={typeNow.size}
			onchange={(font, size) => {
				typeNow = { font, size };
				pageEditor?.setPageStyle(font, size);
			}}
		/>
	{/await}
{/if}

{#if historyOpen}
	{#await import('../history/PageHistory.svelte') then { default: PageHistory }}
		<PageHistory {ws} pageId={currentId} {title} bind:open={historyOpen} />
	{/await}
{/if}
{#if attachingFiles}
	{#await import('../files/FilePicker.svelte') then { default: FilePicker }}
		<FilePicker {ws} pageId={currentId} onclose={() => (attachingFiles = false)} />
	{/await}
{/if}

{#if picturing}
	{#await import('../doc/ImagePicker.svelte') then { default: ImagePicker }}
		<ImagePicker
			{ws}
			pageId={currentId}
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
	{#await import('./AddField.svelte') then { default: AddField }}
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
			{#await import('../wiki/PageComments.svelte') then { default: PageComments }}
				<PageComments {ws} pageId={currentId} {projectId} {pins} {locked} {commentable} />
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
		/* Over the page's edge, which runs the page's whole length. */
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
	/* The page has an edge you can see: the space beyond it is a step darker. */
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
	/* Over the page's edge: there is no room beside it. */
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
		color: var(--text-primary);
		font-family: var(--font-heading);
		font-size: var(--text-3xl);
		font-weight: var(--heading-weight);
		line-height: 1.2;
	}
	.title:focus-visible {
		outline: none;
		box-shadow: 0 2px 0 var(--accent);
	}
	.kind {
		margin: 0 0 var(--space-3);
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
	/* Who locked the page, quietly under its title. */
	.locked-by {
		display: flex;
		align-items: center;
		gap: var(--space-1);
		margin: calc(-1 * var(--space-2)) 0 var(--space-3);
		color: var(--text-secondary);
		font-size: var(--text-xs);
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
	/* Only on a phone, while the page is edited. */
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
		/* One row: Pages, the path on one line, Comments and More. */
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
		/* Pages before the ones shown are off to the left. */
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
		/* The page, the whole width with no edge, in a phone's type, its end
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
		/* Every page's title the same, a heading sized for a phone; a field's
		   type is otherwise kept at 16px (base.css). */
		.title {
			margin-bottom: var(--space-3);
			font-size: calc((var(--text-2xl) + var(--text-3xl)) / 2) !important;
			line-height: 1.2;
			text-overflow: ellipsis;
		}
		/* Being edited: the page over everything, above the keyboard. */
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
		/* The sheets: pages and comments. */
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
