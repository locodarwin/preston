<script lang="ts">
	import { goto, onNavigate } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { untrack, type Component } from 'svelte';
	import CalendarDays from '@lucide/svelte/icons/calendar-days';
	import Archive from '@lucide/svelte/icons/archive';
	import CircleQuestionMark from '@lucide/svelte/icons/circle-question-mark';
	import LifeBuoy from '@lucide/svelte/icons/life-buoy';
	import Folder from '@lucide/svelte/icons/folder';
	import Inbox from '@lucide/svelte/icons/inbox';
	import Lock from '@lucide/svelte/icons/lock';
	import LogOut from '@lucide/svelte/icons/log-out';
	import Palette from '@lucide/svelte/icons/palette';
	import PanelLeft from '@lucide/svelte/icons/panel-left';
	import Plus from '@lucide/svelte/icons/plus';
	import Search from '@lucide/svelte/icons/search';
	import Settings from '@lucide/svelte/icons/settings';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { messageOf } from '#lib/api/client.js';
	import { about } from '#lib/ask/about.svelte.js';
	import NotificationBell from '#lib/components/NotificationBell.svelte';
	import { notifications, placeOf } from '#lib/notifications.svelte.js';
	import SidebarLink from '#lib/components/SidebarLink.svelte';
	import SyncDot from '#lib/components/SyncDot.svelte';
	import NotebookSwitcher from '#lib/components/NotebookSwitcher.svelte';
	import FavoriteNav from '#lib/components/FavoriteNav.svelte';
	import SubnotebookNav from '#lib/components/SubnotebookNav.svelte';
	import SearchNav from '#lib/components/find/SearchNav.svelte';
	import TabBar from '#lib/components/TabBar.svelte';
	import { carrying } from '#lib/components/notes/carrying.svelte.js';
	import QuickNote from '#lib/components/notes/QuickNote.svelte';
	import Splitter from '#lib/components/Splitter.svelte';
	import { layout, SIDEBAR } from '#lib/layout.svelte.js';
	import { arrive } from '#lib/motion.js';
	import { contextMenu } from '#lib/contextMenu.svelte.js';
	import { immersive, phoneChrome, typing, ui } from '#lib/ui.svelte.js';
	import { lock } from '#lib/lock.svelte.js';
	import { ACTIONS } from '#lib/keys/actions.js';
	import { keymap } from '#lib/keys/keymap.svelte.js';
	import { UNFILED } from '#lib/notes.js';
	import { noteByItself } from '#lib/noteWindow.js';
	import { notesGone } from '#lib/notesGone.js';
	import { followElsewhere, notePlace } from '#lib/places.svelte.js';
	import { preferences } from '#lib/preferences.svelte.js';
	import { quickNote, quickNotes } from '#lib/quickNote.svelte.js';
	import { session } from '#lib/session.svelte.js';
	import { followQuickNote, keepLinksInWindow } from '#lib/desktop.js';
	import { loadSignout } from '#lib/arriving.js';
	import { recovered } from '#lib/recovered/recovered.svelte.js';
	import { engine } from '#lib/sync/engine.svelte.js';
	import { waiting } from '#lib/sync/waiting.svelte.js';
	import { followOffered, followNotebookTheme, themeNotice } from '#lib/theme/follow.svelte.js';
	import { presets } from '#lib/theme/presets.svelte.js';
	import { toasts } from '#lib/toasts.svelte.js';
	import { announce } from '#lib/announce.svelte.js';
	import type { LayoutProps } from './$types';
	import { insist, part } from '#lib/part.js';

	let { children }: LayoutProps = $props();

	// The sidebar's collapse and width are remembered per device (layout.svelte.ts).
	const collapsed = $derived(layout.collapsed);

	// The palette is not part of a first load: it comes when the browser has a
	// moment, so opening it is still immediate, or at once if asked for first.
	let CommandPalette = $state.raw<Component | null>(null);
	const loadPalette = () =>
		import('#lib/components/CommandPalette.svelte').then((m) => (CommandPalette = m.default));
	// Search the same way.
	let NoteSearch = $state.raw<Component | null>(null);
	const loadSearch = () =>
		import('#lib/components/find/NoteSearch.svelte').then((m) => (NoteSearch = m.default));
	// The shortcut sheet and the dialogs for a subnotebook the same way.
	let ShortcutHelp = $state.raw<Component | null>(null);
	let SubnotebookDialog = $state.raw<Component | null>(null);
	let ShareDialog = $state.raw<Component | null>(null);
	let SaveSearch = $state.raw<Component | null>(null);
	let ExportDialog = $state.raw<Component | null>(null);
	let ImportDialog = $state.raw<Component | null>(null);
	const loadHelp = () =>
		import('#lib/components/ShortcutHelp.svelte').then((m) => (ShortcutHelp = m.default));
	const loadDialog = () =>
		import('#lib/components/notebook/SubnotebookDialog.svelte').then(
			(m) => (SubnotebookDialog = m.default)
		);
	const loadShare = () =>
		import('#lib/components/notebook/ShareDialog.svelte').then((m) => (ShareDialog = m.default));
	const loadSave = () =>
		import('#lib/components/find/SaveSearch.svelte').then((m) => (SaveSearch = m.default));
	let AskNotes = $state.raw<Component | null>(null);
	const loadAsk = () =>
		import('#lib/components/ask/AskNotes.svelte').then((m) => (AskNotes = m.default));
	const loads: Partial<Record<NonNullable<typeof ui.overlay>, () => Promise<unknown>>> = {
		palette: loadPalette,
		search: loadSearch,
		help: loadHelp,
		subnotebook: loadDialog,
		share: loadShare,
		save: loadSave,
		ask: loadAsk,
		export: () =>
			import('#lib/components/exchange/ExportDialog.svelte').then(
				(m) => (ExportDialog = m.default)
			),
		import: () =>
			import('#lib/components/exchange/ImportDialog.svelte').then((m) => (ImportDialog = m.default))
	};
	$effect(() => {
		const asked = ui.overlay;
		const load = asked && loads[asked];
		if (load) untrack(() => void part(load, () => ui.overlay === asked && ui.close()));
	});
	// The notification panel the same way: when the browser has a moment, or
	// at once if a bell is pressed first, which then opens it.
	let NotificationPanel =
		$state.raw<typeof import('#lib/components/NotificationPanel.svelte').default>();
	const loadPanel = () =>
		import('#lib/components/NotificationPanel.svelte').then((m) => (NotificationPanel = m.default));
	// Not a part to show, which would wait for styles that are missing. If it can't be had, that is said (part.ts).
	const loadLeave = () => import('#lib/leave.js');
	let resizing = $state(false);
	// A notebook theme in use follows its notebook's copy; the theme
	// notice is the notebook's suggestion, or that the theme went away.
	$effect(followNotebookTheme);
	$effect(followOffered);
	// A theme made from Omarchy's keeps this version's copy, and comes when chosen on another device.
	$effect(() => presets.follow(preferences.current.customTheme));
	const notice = $derived(themeNotice());
	// Each of these comes once the browser has a moment, all in one go, so
	// opening any of them is still immediate.
	$effect(() => {
		const all = () => {
			// One that doesn't come is asked for again when it is opened.
			for (const load of [loadPalette, loadSearch, loadHelp, loadDialog, loadPanel, loadLeave])
				load().catch(() => {});
			// Whether there is a language model, for the menus that offer what it does.
			void about.look();
			// The session may end with the server out of reach.
			void loadSignout();
		};
		if (typeof requestIdleCallback !== 'function') return void setTimeout(all, 1000);
		const idle = requestIdleCallback(all);
		return () => cancelIdleCallback(idle);
	});

	// Without a service worker, all the other parts too, for when there is no connection.
	$effect(() => {
		let stop: (() => void) | undefined;
		let gone = false;
		if (!('serviceWorker' in navigator))
			void insist(() => import('#lib/ahead.js')).then((m) => {
				if (!gone) stop = m.loadAhead();
			});
		return () => {
			gone = true;
			stop?.();
		};
	});

	// A picture that waits here goes once there is a connection, whatever page is open,
	// and once its note can take it.
	$effect(() => waiting.follow(session.user?.id));
	$effect(() => {
		if (waiting.ready)
			void import('#lib/sync/pictures.js').then((m) => m.sendPictures('new reason'));
	});

	// The connection going and coming back is said once, not shown as a
	// toast: the sync dot shows it all the time.
	let lastState = engine.state;
	$effect(() => {
		const now = engine.state;
		untrack(() => {
			if (now === 'offline' && lastState !== 'offline')
				announce('Offline. Changes are kept here and sync when the connection is back.');
			// Paused and unsaved are said by toasts, which stay on screen.
			else if (!['offline', 'paused', 'unsaved'].includes(now) && lastState === 'offline')
				announce(
					engine.pending || waiting.count
						? 'Back online. Syncing your changes.'
						: 'Back online. Everything is synced.'
				);
			lastState = now;
		});
	});

	// Moving between views: the new page rises a little and fades in (only
	// fades with reduced motion; arrive in motion.ts). The sidebar and
	// tab bar stay put. Opening a note or tidying the query is not a new view.
	onNavigate((nav) => {
		if (!nav.to || nav.from?.url.pathname === nav.to.url.pathname) return;
		nav.complete.then(
			() => {
				const main = document.getElementById('main');
				if (main) arrive(main);
			},
			() => {}
		);
	});

	$effect(() => {
		if (session.notebook) session.loadMembers(session.notebook.id);
	});

	// Hiding read notifications: the one opened goes once the person leaves where it led.
	const place = $derived(placeOf(page.url));
	$effect(() => {
		const here = place;
		untrack(() => notifications.at(here));
	});

	// Links from notifications and emails carry the notebook (&ws=<id>):
	// switch to it if the user belongs to it, then drop it from the URL. One
	// from an email also names its notification (&n=<id>), which opening it
	// marks read.
	const linkedNotebook = $derived(page.url.searchParams.get('ws'));
	const linkedNotice = $derived(page.url.searchParams.get('n'));
	$effect(() => {
		const n = linkedNotice;
		if (n) untrack(() => void notifications.readOpened(n));
	});
	$effect(() => {
		const ws = linkedNotebook;
		if (ws) untrack(() => void followNotebookLink(ws));
	});

	// Where the person is in each notebook, for switching back to it; and a
	// link to another notebook's subnotebook or note switches to it.
	$effect(() => notePlace(page.url));
	$effect(() => followElsewhere(page.url));
	// A note moved where this person can't see it, or deleted for good, closes.
	$effect(() => {
		engine.onNotesGone = notesGone;
		return () => (engine.onNotesGone = () => {});
	});

	async function followNotebookLink(ws: string) {
		if (!session.notebooks.some((w) => w.id === ws)) {
			// Maybe joined since the list was loaded.
			await session.loadNotebooks().catch(() => {});
		}
		if (session.notebooks.some((w) => w.id === ws)) session.select(ws);
		else toasts.error('That link is for a notebook you are not in.');
		const u = new URL(page.url.href);
		if (u.searchParams.get('ws') !== ws) return;
		u.searchParams.delete('ws');
		u.searchParams.delete('n');
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- same page, one query parameter fewer
		await goto(u, { replace: true, reset: false });
	}

	// The app's keyboard: the commands that work anywhere (COMMANDS in
	// keys/commands.ts), as the person has them. Keys typed into a field,
	// an overlay or a dialog belong to it, except the palette's; so do
	// keys a focused row took first.
	function keys(e: KeyboardEvent) {
		const field =
			typing(e) || ui.overlay !== null || !!(e.target as Element | null)?.closest?.('dialog[open]');
		const id = keymap.match('anywhere', e, { field, handled: e.defaultPrevented });
		const run = id && ACTIONS[id];
		if (run) {
			e.preventDefault();
			void run();
		}
	}

	// One notebook switcher at a time: in the sidebar, or on phones (where
	// the sidebar is hidden) in a bar above the page.
	const phoneQuery = matchMedia('(max-width: 720px)');
	let phone = $state(phoneQuery.matches);
	// The height of the phone's bar and the theme notice over the page.
	let above = $state(0);
	$effect(() => {
		const update = (e: MediaQueryListEvent) => (phone = e.matches);
		phoneQuery.addEventListener('change', update);
		return () => phoneQuery.removeEventListener('change', update);
	});

	const replica = $derived(engine.replica(session.notebook?.id ?? ''));
	const nav = $derived([
		{
			href: resolve('/(app)/unfiled'),
			label: UNFILED,
			icon: Inbox,
			count: replica?.noteCount(null) ?? 0
		},
		{ href: resolve('/(app)/today'), label: 'Today', icon: CalendarDays },
		{ href: resolve('/(app)/files'), label: 'Files', icon: Folder },
		{ href: resolve('/(app)/archive'), label: 'Archive', icon: Archive },
		{ href: resolve('/(app)/trash'), label: 'Trash', icon: Trash2 }
	]);
	// Writing the server refused, kept on this device (lib/recovered).
	const recoveredHref = resolve('/(app)/recovered');
	const recoveredLabel = $derived(`Recovered text (${recovered.count})`);
	$effect(() => recovered.follow(session.user?.id));
	const settingsHref = resolve('/(app)/settings');
	const inSettings = $derived(page.url.pathname.startsWith(settingsHref));
	const helpHref = resolve('/(app)/help');
	const inHelp = $derived(page.url.pathname.startsWith(helpHref));

	$effect(keepLinksInWindow);
	// The lock on this device (lock.svelte.ts). What is behind it is hidden at once.
	const locked = $derived(lock.on && !session.local);
	$effect(lock.follow);
	$effect(() => {
		if (!locked) return;
		const root = document.documentElement;
		root.dataset.locked = '';
		return () => delete root.dataset.locked;
	});
	// The app's window for one note has nothing around it: no sidebar, and no phone's bars.
	const byItself = $derived(noteByItself());
	$effect(() => {
		if (byItself) return immersive();
	});
	// A quick note asked for while it is locked opens once it no longer is: over the lock it
	// would be in the way of the PIN. One with what a phone shared waits for the notebook too.
	$effect(() =>
		followQuickNote(
			() => (untrack(() => locked) ? (quickNotes.asked = { title: '', text: '' }) : quickNote()),
			() => ui.overlay === 'quick' && ui.close()
		)
	);
	$effect(() => {
		const { asked } = quickNotes;
		if (locked || !asked || !session.notebook || !engine.hasCopy(session.notebook.id)) return;
		quickNotes.asked = null;
		untrack(() => quickNote(asked));
	});
</script>

<svelte:window onkeydown={keys} />
{#if locked}
	{#await insist(() => import('#lib/components/security/LockScreen.svelte')) then { default: LockScreen }}
		<LockScreen />
	{/await}
{/if}
<!-- Before the palette, which may open over it: it closes first. -->
{#each quickNotes.list as session, i (session.id)}
	<QuickNote
		{session}
		open={ui.overlay === 'quick' && i === quickNotes.list.length - 1}
		onover={() => quickNotes.drop(session)}
	/>
{/each}
{#if CommandPalette}<CommandPalette />{/if}
{#if NoteSearch}<NoteSearch />{/if}
{#if AskNotes && ui.overlay === 'ask'}<AskNotes />{/if}

<!-- The first stop for Tab: past the sidebar, straight to the page. -->
<a
	class="skip"
	href="#main"
	onclick={(e) => {
		// Focus without the router or a #main left in the address.
		e.preventDefault();
		document.getElementById('main')?.focus();
	}}>Skip to content</a
>
<!-- After the skip link, which must come before the page's first link
     (the sheet's All shortcuts) for screen readers and axe to treat it as one. -->
{#if ShortcutHelp}<ShortcutHelp />{/if}
{#if SubnotebookDialog && ui.overlay === 'subnotebook'}<SubnotebookDialog />{/if}
{#if ShareDialog && ui.overlay === 'share'}<ShareDialog />{/if}
{#if SaveSearch && ui.overlay === 'save'}<SaveSearch />{/if}
{#if ExportDialog && ui.overlay === 'export'}<ExportDialog />{/if}
{#if ImportDialog && ui.overlay === 'import'}<ImportDialog />{/if}

<div
	class="shell"
	class:collapsed
	class:resizing
	class:by-itself={byItself}
	style:--sidebar-width={collapsed ? undefined : `${layout.sidebarWidth}px`}
>
	<nav class="sidebar" id="sidebar" aria-label="Main">
		<!-- The part that scrolls; the resize edge stays put beside it. -->
		<div class="sidebar-body">
			<div class="top">
				{#if !phone}<NotebookSwitcher />{/if}
				<button
					class="icon"
					type="button"
					aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
					aria-expanded={!collapsed}
					onclick={() => layout.toggleSidebar()}
				>
					<PanelLeft size={16} />
				</button>
			</div>

			<button
				class="quick"
				type="button"
				title={collapsed ? 'Quick note' : undefined}
				aria-keyshortcuts={keymap.aria('note.quick')}
				onclick={() => quickNote()}
			>
				<Plus size={16} /><span class="name">Quick note</span>
				{#if keymap.label('note.quick') && !collapsed}<kbd aria-hidden="true"
						>{keymap.label('note.quick')}</kbd
					>{/if}
			</button>

			<ul class="links">
				<li>
					<button
						class="search"
						type="button"
						title={collapsed ? 'Search' : undefined}
						aria-keyshortcuts={keymap.aria('search')}
						onclick={() => ui.search()}><Search size={16} /><span class="name">Search</span></button
					>
				</li>
				{#each nav as item (item.href)}
					<li>
						<SidebarLink
							href={item.href}
							label={item.label}
							icon={item.icon}
							count={item.count}
							current={page.url.pathname === item.href ||
								page.url.pathname.startsWith(`${item.href}/`)}
							{collapsed}
							{...item.href === resolve('/(app)/unfiled') ? carrying.place(null) : {}}
						/>
					</li>
				{/each}
				{#if !phone}
					<li>
						<NotificationBell
							unread={notifications.unread}
							target="notifications"
							load={loadPanel}
						/>
					</li>
				{/if}
			</ul>

			<FavoriteNav />
			<SearchNav />
			<SubnotebookNav />

			<footer>
				{#if !phone}<SyncDot
						state={engine.state}
						pending={engine.pending}
						pictures={waiting.count}
					/>{/if}
				{#if recovered.count}
					<a
						class="footer-link recovered"
						href={recoveredHref}
						aria-current={page.url.pathname === recoveredHref ? 'page' : undefined}
						title={collapsed ? recoveredLabel : undefined}
						><LifeBuoy size={16} /><span class="name">{recoveredLabel}</span></a
					>
				{/if}
				<a
					class="footer-link"
					href={settingsHref}
					aria-current={inSettings ? 'page' : undefined}
					title={collapsed ? 'Settings' : session.user?.email}
					><Settings size={16} /><span class="name">{session.user?.name ?? 'Settings'}</span></a
				>
				<a
					class="footer-link"
					href={helpHref}
					aria-current={inHelp ? 'page' : undefined}
					title={collapsed ? 'Help' : undefined}
					><CircleQuestionMark size={16} /><span class="name">Help</span></a
				>
				{#if lock.kept && !session.local}
					<button
						class="footer-link"
						type="button"
						title={collapsed ? 'Lock Preston' : undefined}
						onclick={() => lock.now()}
					>
						<Lock size={16} /><span class="name">Lock Preston</span>
					</button>
				{/if}
				{#if !session.local}
					<button
						class="footer-link"
						type="button"
						title={collapsed ? 'Sign out' : undefined}
						onclick={() => void loadLeave().then((m) => m.leave())}
					>
						<LogOut size={16} /><span class="name">Sign out</span>
					</button>
				{/if}
				{#if import.meta.env.DEV}
					<a class="footer-link" href={resolve('/dev/ui')}
						><Palette size={16} /><span class="name">Style guide</span></a
					>
				{/if}
			</footer>
		</div>
		{#if !phone && !collapsed}
			<div class="sidebar-edge">
				<Splitter
					label="Resize sidebar"
					controls="sidebar"
					value={layout.sidebarWidth}
					min={SIDEBAR.min}
					max={SIDEBAR.max}
					grows="right"
					onresize={(px) => layout.setSidebarWidth(px)}
					ondragging={(on) => (resizing = on)}
				/>
			</div>
		{/if}
	</nav>

	<!-- tabindex: the skip link's target, and where focus goes when what had it is gone. -->
	<main id="main" tabindex="-1" style:--above="{phone || notice ? above : 0}px">
		{#if phone || notice}
			<!-- What sits over the page: a page one screen tall takes its height
			     from what is left (--above), so main never scrolls with it. -->
			<div class="above" bind:offsetHeight={above}>
				{#if phone && !phoneChrome.immersive}
					<div class="phone-bar">
						<NotebookSwitcher />
						<SyncDot
							state={engine.state}
							pending={engine.pending}
							pictures={waiting.count}
							compact
						/>
						{#if recovered.count}
							<a
								class="gear recovered"
								href={recoveredHref}
								aria-label={recoveredLabel}
								aria-current={page.url.pathname === recoveredHref ? 'page' : undefined}
								><LifeBuoy size={20} /></a
							>
						{/if}
						<NotificationBell
							unread={notifications.unread}
							target="notifications"
							variant="icon"
							load={loadPanel}
						/>
						<a
							class="gear"
							href={helpHref}
							aria-label="Help"
							aria-current={inHelp ? 'page' : undefined}><CircleQuestionMark size={20} /></a
						>
						<a
							class="gear"
							href={settingsHref}
							aria-label="Settings"
							aria-current={inSettings ? 'page' : undefined}><Settings size={20} /></a
						>
					</div>
				{/if}
				{#if notice}
					{#await insist(() => import('#lib/components/themes/ThemeNotice.svelte')) then { default: ThemeNotice }}
						<ThemeNotice {notice} />
					{/await}
				{/if}
			</div>
		{/if}
		{@render children()}
	</main>

	{#if contextMenu.open && ui.overlay !== 'quick'}
		<!-- Right-click menus: drawn the first time one opens. The Quick note draws its own. -->
		{#await part( () => import('#lib/components/ContextMenu.svelte'), () => contextMenu.close() ) then { default: ContextMenu }}
			<ContextMenu open={contextMenu.open} />
		{/await}
	{/if}

	{#if NotificationPanel}
		<NotificationPanel
			id="notifications"
			items={notifications.visible(preferences.current.hideRead)}
			unread={notifications.unread}
			hasMore={notifications.next !== null}
			hideRead={preferences.current.hideRead}
			onhideread={(on) => preferences.set({ hideRead: on })}
			onshow={() => void notifications.refresh()}
			onhide={() => notifications.panelClosed()}
			onopen={(n) => {
				notifications.opened(n, placeOf(page.url));
				void notifications.read(n.id);
			}}
			onreadall={() => void notifications.readAll()}
			onclear={(n) => void notifications.clear(n.id).catch((err) => toasts.error(messageOf(err)))}
			onclearall={() => void notifications.clearAll().catch((err) => toasts.error(messageOf(err)))}
			onmore={() =>
				notifications
					.more(preferences.current.hideRead)
					.catch((err) => void toasts.error(messageOf(err)))}
		/>
	{/if}

	{#if !(phone && phoneChrome.immersive)}
		<TabBar />
	{/if}
</div>

<style>
	.shell {
		--sidebar-width: 248px;
		position: relative;
		display: grid;
		grid-template-columns: var(--sidebar-width) 1fr;
		/* One screen tall: each column scrolls on its own, never the page. */
		grid-template-rows: minmax(0, 1fr);
		height: 100dvh;
		/* A page arriving slides up from a little below (arrive in motion.ts), and
		   what is moved still counts toward the page's size: unclipped, the page grew
		   by those pixels for the length of the move, and Windows drew a scrollbar
		   for it. */
		overflow: clip;
		transition: grid-template-columns var(--dur-panel) var(--ease);
	}
	/* Columns that change width move: under reduced motion they jump. */
	@media (prefers-reduced-motion: reduce) {
		.shell {
			transition: none;
		}
	}
	.shell.by-itself {
		grid-template-columns: minmax(0, 1fr);
	}
	.by-itself > .sidebar {
		display: none;
	}
	.shell.resizing {
		transition: none;
		cursor: col-resize;
		user-select: none;
	}
	.sidebar-edge {
		position: absolute;
		top: 0;
		right: 0;
		bottom: 0;
	}
	.shell.collapsed {
		--sidebar-width: 56px;
	}
	.sidebar {
		position: relative;
		display: flex;
		min-height: 0;
		background: var(--sidebar-bg);
		border-right: var(--border-width) solid var(--sidebar-border);
	}
	.sidebar-body {
		/* Holds the sync dot's hidden text, which otherwise hangs off the
		   page once enough subnotebooks push the footer below the fold. */
		position: relative;
		display: flex;
		flex: 1;
		flex-direction: column;
		gap: var(--space-4);
		min-width: 0;
		padding: var(--space-3) var(--space-2);
		overflow: hidden auto;
	}
	.top {
		display: flex;
		align-items: center;
		gap: var(--space-1);
	}
	.icon:hover {
		background: var(--sidebar-item-hover);
	}
	.icon {
		display: grid;
		place-items: center;
		width: 28px;
		height: 28px;
		border: none;
		border-radius: var(--radius-md);
		background: none;
		color: var(--sidebar-text);
		cursor: pointer;
	}
	.links {
		display: grid;
		gap: 2px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.footer-link {
		position: relative;
		display: flex;
		align-items: center;
		gap: var(--space-3);
		height: calc(32px * var(--control-scale));
		padding: 0 var(--space-2);
		border-radius: var(--radius-md);
		color: var(--sidebar-text);
		white-space: nowrap;
		transition: background-color var(--dur-micro) var(--ease);
	}
	.footer-link:hover,
	.footer-link[aria-current='page'] {
		background: var(--sidebar-item-hover);
		color: var(--sidebar-text-active);
	}
	footer {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		margin-top: auto;
		padding: 0 var(--space-2);
	}
	.footer-link {
		width: 100%;
		margin: 0 calc(-1 * var(--space-2));
		border: none;
		background: none;
		font-size: var(--text-sm);
		cursor: pointer;
	}
	/* Collapsed, the names go out of sight but not out of the page: screen
	   readers and voice control still find each link by them, and a
	   tooltip shows them on hover. The sections' headings go the same way. */
	.collapsed .sidebar :global(.name),
	.collapsed .sidebar :global(.section h2),
	.collapsed .sidebar :global(.section > p),
	.collapsed :global(.sync .text) {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
	.collapsed :global(.trigger svg) {
		display: none;
	}
	/* Collapsed, the sidebar is too narrow for the notebook button beside
	   the one that expands it: that one goes on top, the notebook's below
	   (GitHub issue #3). The order in the page stays, so the button keeps
	   focus as it is pressed. */
	.collapsed .top {
		flex-direction: column-reverse;
		align-items: center;
		gap: var(--space-2);
	}
	.collapsed .top :global(.trigger) {
		flex: none;
		justify-content: center;
		padding-inline: var(--space-2);
	}
	.collapsed .sidebar :global(.section .heading) {
		justify-content: center;
		padding: 0;
	}
	/* Everything on one line down the middle of the collapsed sidebar. */
	.collapsed footer {
		padding: 0;
	}
	.collapsed .footer-link {
		margin: 0;
	}
	.collapsed .footer-link,
	.collapsed .quick,
	.collapsed .search,
	.collapsed :global(.sidebar-link),
	.collapsed .sidebar :global(.bell),
	.collapsed .sidebar :global(.section a),
	.collapsed .sidebar :global(.section form) {
		justify-content: center;
		padding: 0;
	}
	.collapsed :global(.sync) {
		justify-content: center;
	}
	.skip {
		position: fixed;
		top: var(--space-2);
		left: var(--space-2);
		z-index: 300;
		padding: var(--space-2) var(--space-4);
		border-radius: var(--radius-md);
		background: var(--surface-0);
		color: var(--accent-text);
		font-weight: 600;
		transform: translateY(calc(-100% - var(--space-4)));
	}
	/* The shadow only while it shows: hidden above the page, its blur
	   still reached down into the corner. */
	.skip:focus-visible {
		box-shadow: var(--shadow-lg);
		transform: none;
	}
	/* Focused only as a starting point; what is in it shows its own focus. */
	main:focus-visible {
		outline: none;
		box-shadow: none;
	}
	main {
		position: relative;
		min-width: 0;
		overflow: auto;
		/* A focused row is scrolled clear of the toasts at the bottom. */
		scroll-padding-bottom: calc(var(--space-7) + var(--space-5));
	}
	.quick {
		position: relative;
		display: flex;
		align-items: center;
		gap: var(--space-3);
		height: calc(32px * var(--control-scale));
		padding: 0 var(--space-2);
		border: none;
		border-radius: var(--radius-md);
		background: none;
		color: var(--accent-text);
		font-weight: 600;
		cursor: pointer;
	}
	.quick:hover {
		background: var(--sidebar-item-hover);
	}
	.quick kbd {
		margin-left: auto;
		font-family: var(--font-ui);
		font-size: var(--text-xs);
		color: var(--text-muted);
	}
	.search {
		position: relative;
		display: flex;
		align-items: center;
		gap: var(--space-3);
		width: 100%;
		height: calc(32px * var(--control-scale));
		padding: 0 var(--space-2);
		border: none;
		border-radius: var(--radius-md);
		background: none;
		color: var(--sidebar-text);
		cursor: pointer;
	}
	.search:hover {
		background: var(--sidebar-item-hover);
		color: var(--sidebar-text-active);
	}
	/* Margins inside count toward its height. */
	.above {
		display: flow-root;
	}
	.phone-bar {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-3) 0;
		padding-top: calc(var(--space-2) + env(safe-area-inset-top));
	}
	.gear {
		display: grid;
		flex: none;
		place-items: center;
		width: var(--touch-target);
		height: var(--touch-target);
		border-radius: var(--radius-md);
		color: var(--text-secondary);
	}
	.recovered:not([aria-current='page']) {
		color: var(--danger);
	}
	.gear[aria-current='page'] {
		color: var(--accent-text);
	}

	/* Phone: the sidebar becomes a bottom tab bar. */
	@media (max-width: 720px) {
		/* The page and the tabs. */
		.shell,
		.shell.collapsed {
			grid-template-columns: 1fr;
			grid-template-rows: minmax(0, 1fr) auto;
		}
		.sidebar {
			display: none;
		}
	}
</style>
