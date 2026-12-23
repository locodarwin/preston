<script lang="ts">
	// A project: its contents, the book to write in, at the section open in it
	// (?section=<id>), and what is known of that section; and its bible and its
	// notes (?tab=bible, ?tab=notes). Its files are reached by links to them (?tab=files).
	// On a phone the contents, the text and the details take the screen in turn.
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import HistoryIcon from '@lucide/svelte/icons/history';
	import PanelLeft from '@lucide/svelte/icons/panel-left';
	import PanelRight from '@lucide/svelte/icons/panel-right';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { tick, untrack } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import { STATUS_NAMES, TYPE_NAMES } from '#lib/book/names.js';
	import { flat, treeOf } from '#lib/book/tree.js';
	import SpaceTabs from '#lib/components/bible/SpaceTabs.svelte';
	import Button from '#lib/components/Button.svelte';
	import Contents from '#lib/components/contents/Contents.svelte';
	import SectionDetails from '#lib/components/contents/SectionDetails.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import MoreButton from '#lib/components/MoreButton.svelte';
	import type { BookHistory } from '#lib/components/history/index.js';
	import type HistoryPanel from '#lib/components/history/HistoryPanel.svelte';
	import Splitter from '#lib/components/Splitter.svelte';
	import { menu, projectActions } from '#lib/contextMenu.svelte.js';
	import { mayMakeDrafts, mayReadDrafts } from '#lib/drafts/role.js';
	import type { Draft } from '#lib/drafts/types.js';
	import { keymap } from '#lib/keys/keymap.svelte.js';
	import { lastSection, noteOpen } from '#lib/lastOpen.js';
	import { CONTENTS, DETAILS, layout } from '#lib/layout.svelte.js';
	import type { Manuscript } from '#lib/manuscript/manuscript.js';
	import { archiveProject } from '#lib/menus.js';
	import { historyWanted, pagePart } from '#lib/pagePart.js';
	import { canOrganize } from '#lib/roles.js';
	import { session } from '#lib/session.svelte.js';
	import { restoreProject } from '#lib/sync/restoreProject.js';
	import { engine } from '#lib/sync/engine.svelte.js';
	import { toasts } from '#lib/toasts.svelte.js';
	import { typing, ui } from '#lib/ui.svelte.js';

	const phone = new MediaQuery('max-width: 720px');
	const ws = $derived(session.library?.id ?? '');
	const replica = $derived(engine.replica(ws));
	const project = $derived(replica?.anyProject(page.params.id ?? ''));
	const series = $derived(replica?.series(project?.seriesId ?? null));
	const organize = $derived(!session.library || canOrganize(session.library.role));
	const tab = $derived.by(() => {
		const asked = page.url.searchParams.get('tab');
		return asked === 'bible' || asked === 'notes' || asked === 'files' ? asked : 'write';
	});

	const sections = $derived(project ? (replica?.sections(project.id) ?? []) : []);
	const asked = $derived(page.url.searchParams.get('section'));
	const named = $derived(sections.find((s) => s.id === asked));
	// With none in the address: the one last open here, else the first scene.
	// A phone shows the contents until one is chosen.
	const section = $derived.by(() => {
		if (named || !project) return named;
		if (phone.current || asked) return undefined;
		const last = untrack(() => lastSection(project.id));
		const order = flat(treeOf(sections)).map((n) => n.section);
		return order.find((s) => s.id === last) ?? order.find((s) => s.kind === 'scene') ?? order[0];
	});
	/** The section the address names is not here: deleted, or never was. */
	const gone = $derived(!!asked && !named && engine.hasCopy(ws));
	/** In the trash, which the manuscript shows with a way back. */
	const trashed = $derived(
		gone && project && replica?.section(asked!)?.projectId === project.id ? asked : null
	);

	$effect(() => {
		if (project && !project.deletedAt && section && tab === 'write')
			noteOpen(ws, project.id, section.id);
	});

	/** Goes elsewhere in the project, by its address. */
	function go(to: Record<string, string | null>, replace = false) {
		const u = new URL(page.url.href);
		for (const [key, value] of Object.entries(to))
			if (value) u.searchParams.set(key, value);
			else u.searchParams.delete(key);
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- same page, new query
		return goto(u, { reset: false, replace });
	}
	// Going from one section to the next is one step back, not many.
	const open = (id: string, stay = false) => {
		unfocused = stay ? id : null;
		// The manuscript hears of another section by the address, and takes the cursor there.
		if (id === section?.id && !phone.current)
			text?.querySelector<HTMLElement>('.ProseMirror')?.focus();
		opening = id;
		return go({ section: id, tab: null }, !!asked && !phone.current).finally(() => {
			if (opening === id) opening = null;
		});
	};
	let text = $state<HTMLElement>();
	/** The section opened last, when the focus was to stay in the contents. */
	let unfocused = $state<string | null>(null);
	/** The section the address is on its way to, from the contents. */
	let opening = $state<string | null>(null);

	/** Writing went on into another section: the address follows, and nothing moves. */
	const follow = (id: string) => {
		// Also to where it is: it may be on its way to one the writer has left again.
		void go({ section: id }, true);
	};

	/** The history, while it is open. */
	let history = $state.raw<BookHistory | null>(null);
	// A phone starts with the text each time.
	let phoneDetails = $state(false);
	const detailsShow = $derived(
		!!section && !history && (phone.current ? phoneDetails : layout.detailsOpen)
	);
	const toggleDetails = () => {
		// The history has their place: they come back instead of it.
		if (history) {
			closeHistory(false);
			if (phone.current) phoneDetails = true;
			else layout.setDetailsOpen(true);
		} else if (phone.current) phoneDetails = !phoneDetails;
		else layout.setDetailsOpen(!layout.detailsOpen);
	};

	// The history of the scene, and the drafts of the book, in the details' place.
	// Its code comes the first time it is opened.
	let parts = $state.raw<typeof import('#lib/components/history/index.js') | null>(null);
	let panel = $state<HistoryPanel>();
	let historyButton = $state<HTMLButtonElement>();
	let book = $state.raw<Manuscript | null>(null);
	let asking = $state.raw<{ what: 'restore' | 'discard'; draft: Draft } | null>(null);
	const mayHistory = $derived(!!project && mayReadDrafts(ws, project.id));

	/** again: the page has just been loaded anew for this, and is not to be once more. */
	async function openHistory(tab?: 'scene' | 'drafts', again = false) {
		if (!project || !mayHistory) return;
		const id = project.id;
		const load = () => import('#lib/components/history/index.js');
		try {
			parts ??= await (again ? load() : pagePart(load, () => historyWanted.keep(id, tab)));
		} catch {
			return toasts.error("The history can't be loaded while you're offline.");
		}
		if (project?.id !== id) return;
		if (!history) history = new parts.BookHistory(ws, id);
		history.book = book;
		history.setSection(section?.id ?? null);
		if (tab && history.tab !== tab) {
			history.tab = tab;
			history.view = null;
		}
		await tick();
		await panel?.focus();
	}
	function closeHistory(focus = true) {
		history?.close();
		history = asking = null;
		if (focus) void tick().then(() => historyButton?.focus());
	}
	$effect(() => {
		if (history) history.book = book;
	});
	$effect(() => {
		const id = section?.id ?? null;
		// A phone back at the contents starts the next section with its text.
		if (!id && phone.current) untrack(() => history && closeHistory(false));
		else history?.setSection(id);
	});
	// By its ID: what is known of the project is another object with every change to it.
	const projectId = $derived(project?.id);
	$effect(() => {
		void projectId;
		return () => untrack(() => history && closeHistory(false));
	});
	// The page was loaded anew for a new build when the history was asked for.
	$effect(() => {
		if (!projectId || !mayHistory || !section || tab !== 'write') return;
		const wanted = historyWanted.take(projectId);
		if (wanted) untrack(() => void openHistory(wanted.tab, true));
	});
	$effect(() => {
		if (history && !mayHistory) untrack(() => closeHistory(false));
	});
	// Asked for from a menu or the palette.
	$effect(() => {
		const wanted = ui.history;
		if (!wanted || wanted.projectId !== project?.id) return;
		untrack(() => {
			ui.history = null;
			void (async () => {
				const to = wanted.sectionId ?? section?.id ?? sections[0]?.id;
				if (to && (to !== section?.id || tab !== 'write')) await open(to, true);
				await openHistory(wanted.tab);
			})();
		});
	});

	const contentsShow = $derived(phone.current ? !section : layout.contentsOpen);
	let resizing = $state(false);

	/**
	 * Undo with the focus on nothing that has one of its own, as after Replace in
	 * Find or a click beside the text, is the text's. The app's own would take back the last thing done
	 * outside it, which in a new book is making the book.
	 */
	function undoInText(e: KeyboardEvent) {
		if (tab !== 'write' || ui.overlay || typing(e)) return;
		// In the history they are for what was done from it, and for nothing else: the
		// text may be out of sight behind it, and would lose words without a sign.
		if (history && ofHistory(e.target)) {
			const undo =
				keymap.match('anywhere', e, { field: false, handled: e.defaultPrevented }) === 'undo';
			if (!undo && !isRedo(e)) return;
			e.preventDefault();
			e.stopPropagation();
			if (undo) history.undo();
			else history.redo();
			return;
		}
		if (e.target !== document.body && !text?.contains(e.target as Node)) return;
		if (keymap.match('anywhere', e, { field: false, handled: e.defaultPrevented }) !== 'undo')
			return;
		const editor = text?.querySelector<HTMLElement>('.ProseMirror');
		if (!editor) return;
		e.preventDefault();
		e.stopPropagation();
		editor.focus();
		const mod = keymap.apple ? { metaKey: true } : { ctrlKey: true };
		editor.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'z', ...mod, bubbles: true, cancelable: true })
		);
	}

	/** Whether the history was the last thing touched, rather than the text beside it. */
	let inHistory = false;
	function touched(e: Event) {
		const at = e.target as Element | null;
		if (at?.closest?.('[data-history]')) inHistory = true;
		else if (at && text?.contains(at)) inHistory = false;
	}
	/** With the focus on nothing, as after a draft's row is gone, it is where it was last. */
	const ofHistory = (at: EventTarget | null) =>
		at === document.body
			? inHistory || !!history?.view
			: !!(at as Element | null)?.closest?.('[data-history]');
	/** The keys that do it again in the text. */
	const isRedo = (e: KeyboardEvent) =>
		(keymap.apple ? e.metaKey : e.ctrlKey) &&
		!e.altKey &&
		(e.shiftKey ? e.key.toLowerCase() === 'z' : e.key === 'y');

	function keys(e: KeyboardEvent) {
		if (ui.overlay || !project) return;
		const field = typing(e) || !!(e.target as Element | null)?.closest?.('dialog[open]');
		const id = keymap.match('anywhere', e, { field, handled: e.defaultPrevented });
		if (id === 'write.draft' && !project.archivedAt && mayMakeDrafts(ws, project.id)) {
			e.preventDefault();
			ui.saveDraft(project.id);
			return;
		}
		if (tab !== 'write') return;
		if (id === 'write.history' && section && mayHistory) {
			e.preventDefault();
			if (history) closeHistory();
			else void openHistory();
			return;
		}
		if (id !== 'wiki.tree' || phone.current) return;
		e.preventDefault();
		layout.setContentsOpen(!layout.contentsOpen);
	}
</script>

{#snippet tabs()}
	<SpaceTabs
		label="Parts of this project"
		first="Write"
		current={tab === 'bible' || tab === 'notes' ? tab : null}
	/>
{/snippet}

{#snippet detailsEdge(controls: string, label: string)}
	<div class="edge">
		<Splitter
			{label}
			{controls}
			value={layout.detailsWidth}
			min={DETAILS.min}
			max={DETAILS.max}
			reset={DETAILS.initial}
			grows="left"
			onresize={(px) => layout.setDetailsWidth(px)}
			ondragging={(on) => (resizing = on)}
		/>
	</div>
{/snippet}

<svelte:head><title>{project?.name ?? 'Project'} · Preston</title></svelte:head>
<svelte:window
	onkeydowncapture={undoInText}
	onkeydown={keys}
	onfocusincapture={touched}
	onpointerdowncapture={touched}
/>

{#if project && project.deletedAt}
	<EmptyState page title="This project is in the trash" hint="Restore it to open it again." />
	{#if organize}
		<p class="restore">
			<Button onclick={() => void restoreProject(ws, project.id)}>Restore</Button>
		</p>
	{/if}
{:else if project}
	<div class="project" data-screen class:resizing>
		<header class="page" class:wide={!phone.current} use:menu={projectActions(ws, project.id)}>
			{#if (phone.current && section && tab === 'write') || tab === 'files'}
				<button
					type="button"
					class="icon"
					aria-label="Contents"
					title="Contents"
					onclick={() =>
						go({ section: null, tab: null, page: null, folder: null, file: null, thread: null })}
					><ArrowLeft size={18} /></button
				>
			{:else}
				{@const up = series
					? { name: series.name, href: resolve('/(app)/series/[id]', { id: series.id }) }
					: { name: 'Library', href: resolve('/(app)') }}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved above -->
				<a class="icon" href={up.href} aria-label={up.name} title={up.name}
					><ArrowLeft size={18} /></a
				>
			{/if}
			{#if !phone.current && tab === 'write'}
				<button
					type="button"
					class="icon"
					aria-label="Contents"
					title={layout.contentsOpen ? 'Hide the contents' : 'Show the contents'}
					aria-expanded={layout.contentsOpen}
					aria-controls="contents"
					aria-keyshortcuts={keymap.aria('wiki.tree')}
					onclick={() => layout.setContentsOpen(!layout.contentsOpen)}
					><PanelLeft size={18} /></button
				>
			{/if}
			<h1>{project.name}</h1>
			<span class="chip">{TYPE_NAMES[project.type]}</span>
			<span class="chip quiet">{STATUS_NAMES[project.status]}</span>
			{#if !phone.current}{@render tabs()}{/if}
			<div class="tools">
				{#if tab === 'write' && section && mayHistory}
					<button
						type="button"
						class="icon"
						bind:this={historyButton}
						aria-label="History"
						title={history ? 'Hide the history' : 'Show the history'}
						aria-expanded={!!history}
						aria-controls={history ? 'history' : undefined}
						aria-keyshortcuts={keymap.aria('write.history')}
						onclick={() => (history ? closeHistory() : void openHistory())}
						><HistoryIcon size={18} /></button
					>
				{/if}
				{#if tab === 'write' && section}
					<button
						type="button"
						class="icon"
						aria-label="Details"
						title={detailsShow ? 'Hide the details' : 'Show the details'}
						aria-expanded={detailsShow}
						aria-controls="details"
						onclick={toggleDetails}><PanelRight size={18} /></button
					>
				{/if}
				<MoreButton
					class="more"
					label="More for this project"
					menu={projectActions(ws, project.id)}
					omit={['open', 'earlier', 'later']}
				/>
			</div>
		</header>
		{#if phone.current && (tab !== 'write' || !section)}{@render tabs()}{/if}
		{#if project.archivedAt}
			<p class="notice" role="status">
				This project is archived.
				{#if organize}<Button size="sm" onclick={() => void archiveProject(ws, project, false)}
						>Move to library</Button
					>{/if}
			</p>
		{/if}
		<div class="body">
			{#if tab === 'bible' || tab === 'notes'}
				{#await pagePart(() => import('#lib/components/bible/SpacePages.svelte')) then { default: SpacePages }}
					{#key `${project.id} ${tab}`}
						<SpacePages
							{ws}
							owner={{ kind: 'project', id: project.id }}
							kind={tab}
							pageId={page.url.searchParams.get('page')}
							template={page.url.searchParams.get('template')}
							{go}
						/>
					{/key}
				{/await}
			{:else if tab === 'files'}
				{#await pagePart(() => import('#lib/components/files/Files.svelte')) then { default: Files }}
					<Files
						{ws}
						projectId={project.id}
						folder={page.url.searchParams.get('folder')}
						file={page.url.searchParams.get('file')}
						heading="h2"
						go={(to) => go({ tab: 'files', ...to })}
					/>
				{/await}
			{:else}
				{#if contentsShow}
					<div
						class="side"
						id="contents"
						style:width={phone.current ? undefined : `${layout.contentsWidth}px`}
					>
						<Contents
							{ws}
							projectId={project.id}
							current={section?.id ?? null}
							onopen={open}
							touch={phone.current}
						/>
						{#if !phone.current}
							<div class="edge">
								<Splitter
									label="Resize contents"
									controls="contents"
									value={layout.contentsWidth}
									min={CONTENTS.min}
									max={CONTENTS.max}
									reset={CONTENTS.initial}
									grows="right"
									onresize={(px) => layout.setContentsWidth(px)}
									ondragging={(on) => (resizing = on)}
								/>
							</div>
						{/if}
					</div>
				{/if}
				{#if section || trashed}
					{@const over = !!history?.view}
					<!-- Kept while a phone shows the details, so the page is where it was. -->
					<div class="middle" hidden={phone.current && (detailsShow || (!!history && !over))}>
						<!-- And while something from the history is in its place. -->
						<div class="write text" class:under={over} bind:this={text} inert={over}>
							{#key project.id}
								{#await pagePart(() => import('#lib/components/project/ProjectManuscript.svelte')) then { default: ProjectManuscript }}
									<ProjectManuscript
										{ws}
										projectId={project.id}
										section={section?.id ?? trashed}
										phone={phone.current}
										{unfocused}
										{opening}
										history={over ? 'over' : history ? 'beside' : 'closed'}
										onbook={(b) => (book = b)}
										onsection={follow}
									/>
								{/await}
							{/key}
						</div>
						{#if parts && history && over}
							<div class="over" data-history>
								<parts.HistoryView
									{history}
									phone={phone.current}
									onrestore={(draft) => (asking = { what: 'restore', draft })}
								/>
							</div>
						{/if}
					</div>
					{#if parts && history && section}
						<div
							class="side details"
							id="history"
							data-history
							style:width={phone.current ? undefined : `${layout.detailsWidth}px`}
							hidden={phone.current && over}
						>
							{#if !phone.current}{@render detailsEdge('history', 'Resize history')}{/if}
							<parts.HistoryPanel
								bind:this={panel}
								{history}
								onclose={closeHistory}
								onrestore={(draft) => (asking = { what: 'restore', draft })}
								ondiscard={(draft) => (asking = { what: 'discard', draft })}
							/>
						</div>
						{#if asking}
							<parts.HistoryDialogs {history} {asking} onclose={() => (asking = null)} />
						{/if}
					{:else if section && detailsShow}
						<div
							class="side details"
							id="details"
							style:width={phone.current ? undefined : `${layout.detailsWidth}px`}
						>
							{#if !phone.current}{@render detailsEdge('details', 'Resize details')}{/if}
							{#key section.id}<SectionDetails {ws} {section} />{/key}
						</div>
					{/if}
				{:else if gone}
					<div class="write">
						<EmptyState
							title="That section isn't here"
							hint="It may have been deleted. Choose another from the contents."
						/>
					</div>
				{:else if !phone.current}
					<div class="write">
						<EmptyState title="Nothing to write in yet" hint="Add a chapter or a scene." />
					</div>
				{/if}
			{/if}
		</div>
	</div>
{:else if engine.hasCopy(ws)}
	<EmptyState
		page
		title="Project not found"
		hint="It may have been deleted, or not be shared with you."
	/>
{/if}

<style>
	/* One screen tall, less what the layout puts over it. */
	.project {
		display: flex;
		flex-direction: column;
		height: calc(100% - var(--above, 0px));
		min-height: 0;
	}
	.resizing {
		cursor: col-resize;
		user-select: none;
	}
	.page {
		flex: none;
		padding: 0 var(--space-3);
	}
	h1 {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.icon,
	.tools :global(.more) {
		display: grid;
		flex: none;
		place-items: center;
		width: max(var(--tap-min), 32px);
		height: max(var(--tap-min), 32px);
		padding: 0;
		border: none;
		border-radius: var(--radius-md);
		background: none;
		color: var(--text-secondary);
		cursor: pointer;
	}
	.icon:hover,
	.tools :global(.more:hover) {
		background: var(--button-ghost-hover);
	}
	.chip {
		flex: none;
		padding: 2px var(--space-2);
		border-radius: var(--radius-full);
		background: var(--surface-2);
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 550;
	}
	.quiet {
		background: none;
		padding: 0;
	}
	/* The name keeps its room: the chips go before it does, then the tabs draw in. */
	.page {
		container-type: inline-size;
	}
	h1 {
		flex: 0 1 auto;
		min-width: min(120px, 100%);
	}
	@container (max-width: 860px) {
		.chip.quiet {
			display: none;
		}
	}
	@container (max-width: 680px) {
		.wide .chip {
			display: none;
		}
		/* A container's own gap is not its to ask about: its buttons draw in instead. */
		.wide > .icon + .icon,
		.wide > h1 {
			margin-left: calc(-1 * var(--space-2));
		}
	}
	/* Equal room to each side of the tabs keeps them in the middle. */
	.page > :global(.tabs) {
		margin: 0 auto;
	}
	.tools {
		display: flex;
	}
	.notice {
		display: flex;
		flex: none;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-2) var(--space-4);
		border-bottom: var(--border-width) solid var(--border);
		background: var(--surface-2);
		font-size: var(--text-sm);
	}
	.body {
		display: flex;
		flex: 1;
		min-height: 0;
	}
	/* The bible, the notes and the files fill it. */
	.body > :global(*) {
		min-width: 0;
	}
	.side {
		position: relative;
		display: flex;
		flex: none;
		max-width: 60%;
		border-right: var(--border-width) solid var(--border);
		background: var(--sidebar-bg);
	}
	.details {
		max-width: 40%;
		border-right: none;
		border-left: var(--border-width) solid var(--border);
	}
	.details .edge {
		right: auto;
		left: 0;
	}
	.edge {
		position: absolute;
		top: 0;
		right: 0;
		bottom: 0;
	}
	.write {
		flex: 1;
		overflow-y: auto;
	}
	/* It scrolls inside itself. */
	.text {
		display: flex;
		min-width: 0;
		overflow: hidden;
	}
	.middle {
		position: relative;
		display: flex;
		flex: 1;
		min-width: 0;
	}
	.middle[hidden],
	.side[hidden] {
		display: none;
	}
	/* Out of sight, but where it was: nothing in it moves meanwhile. */
	.under {
		visibility: hidden;
	}
	.over {
		position: absolute;
		inset: 0;
		display: flex;
	}
	.restore {
		display: flex;
		justify-content: center;
		margin-top: -18vh;
	}
	@media (max-width: 720px) {
		.side {
			flex: 1;
			max-width: none;
			border: none;
			background: none;
		}
		.quiet {
			display: none;
		}
		.tools {
			margin-left: auto;
		}
	}
</style>
