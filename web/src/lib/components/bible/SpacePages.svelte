<script lang="ts">
	// A project's or a series' bible, or its notes: the pages in a tree, which
	// folds away, beside the page shown. A book in a series shows its own bible,
	// then the series', which every book of it shares, and any other it uses. On
	// a phone the list and the page take the screen in turn.
	import Ellipsis from '@lucide/svelte/icons/ellipsis';
	import LayoutTemplate from '@lucide/svelte/icons/layout-template';
	import PanelLeft from '@lucide/svelte/icons/panel-left';
	import Plus from '@lucide/svelte/icons/plus';
	import { tick, untrack } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import { announce } from '../../announce.svelte';
	import type { MenuItem, MenuSource } from '../../contextMenu.svelte';
	import { keymap } from '../../keys/keymap.svelte';
	import { layout, WIKI_TREE } from '../../layout.svelte';
	import { isLocked, lockReason } from '../../pageLock';
	import { kindName, pageHref, pageTitle, spaceName, usedIn, whereIs } from '../../pages';
	import { canOrganize } from '../../roles';
	import { session } from '../../session.svelte';
	import { engine } from '../../sync/engine.svelte';
	import type { Page, SpaceKind } from '../../sync/entities';
	import {
		createPage,
		deletePage,
		moveIntoSeries,
		movePage,
		restorePage,
		setPageLock,
		setSpaceDeleted
	} from '../../sync/pages';
	import { spacesShown, usersOf, type Owner, type ShownSpace } from '../../sync/spaces';
	import { toasts } from '../../toasts.svelte';
	import { typing } from '../../ui.svelte';
	import { under } from '../../book/tree';
	import Button from '../Button.svelte';
	import EmptyState from '../EmptyState.svelte';
	import SheetButton from '../SheetButton.svelte';
	import Splitter from '../Splitter.svelte';
	import { lastPage, notePage } from './lastPage';
	import type { Picked } from './PageChoice.svelte';
	import { above, findPages } from './pageList';
	import PageTree, { unfold } from './PageTree.svelte';
	import PageView from './PageView.svelte';

	interface Props {
		ws: string;
		/** The project or series whose tab this is. */
		owner: Owner;
		kind: SpaceKind;
		/** The page asked for, or null for the one last open. */
		pageId: string | null;
		/** The template asked for: its ID, or "list" for all of them. */
		template?: string | null;
		heading?: 'h1' | 'h2' | 'h3';
		/** Goes elsewhere in the tab, by its address; resolves once it is shown. */
		go: (
			to: { page?: string | null; template?: string | null; thread?: null },
			replace?: boolean
		) => Promise<void> | void;
	}
	let { ws, owner, kind, pageId, template = null, heading = 'h2', go }: Props = $props();

	const phoneQuery = new MediaQuery('max-width: 720px');
	const phone = $derived(phoneQuery.current);
	const replica = $derived(engine.replica(ws));
	const organize = $derived(!session.library || canOrganize(session.library.role));
	const spaces = $derived(replica ? spacesShown(replica, owner, kind) : []);
	const series = $derived(
		owner.kind === 'project' ? replica?.series(replica.project(owner.id)?.seriesId ?? null) : null
	);

	interface Group {
		space: ShownSpace;
		name: string;
		/** Who uses it, under its name when there are several. */
		note: string;
		pages: Page[];
	}
	const groups = $derived(
		spaces.map((space): Group => {
			const name =
				kind === 'notes' && series
					? space.how === 'own'
						? 'This book'
						: 'Whole series'
					: replica
						? spaceName(replica, space)
						: '';
			const note = kind === 'bible' && replica ? usedIn(replica, space) : '';
			return { space, name, note, pages: space.trashed ? [] : (replica?.pages(space.id) ?? []) };
		})
	);
	const all = $derived(groups.flatMap((g) => g.pages));
	const main = $derived(groups[0]);
	const emptyHint = $derived(
		kind === 'notes'
			? 'Keep plans, research and loose ends here.'
			: 'Keep people, places and anything else about the story here.'
	);
	const tabName = $derived(
		kind === 'bible' && groups.length > 1
			? 'Compendium'
			: main
				? spaceName(replica!, main.space)
				: kindName(kind, owner.kind)
	);
	const colors = $derived(new Map((replica?.templates() ?? []).map((t) => [t.id, t.color])));

	const where = $derived(`${owner.id}/${kind}`);
	// The page asked for; with none asked, the one last open here, else the
	// first. A phone starts with the list.
	const page = $derived.by((): Page | undefined => {
		if (template) return undefined;
		if (pageId) return all.find((p) => p.id === pageId);
		if (phone) return undefined;
		const last = untrack(() => lastPage(where));
		return (
			all.find((p) => p.id === last) ??
			groups.flatMap((g) => g.pages.filter((p) => !p.parentId)).at(0) ??
			all[0]
		);
	});
	const group = $derived(page && groups.find((g) => g.pages.some((p) => p.id === page.id)));
	$effect(() => {
		if (page) notePage(where, page.id);
	});
	// Words of this person's that lose their place on a page are kept, the page open or not.
	$effect(() => {
		const library = ws;
		let stop: (() => void) | undefined;
		let gone = false;
		void import('../../sync/lostInPages.svelte').then(({ followPages }) => {
			if (!gone) stop = followPages(library);
		});
		return () => {
			gone = true;
			stop?.();
		};
	});
	/** The page asked for is not among these: deleted, moved, or never here. */
	const missing = $derived(pageId && !page && !template ? replica?.page(pageId) : undefined);

	// The tree, folded away or not, remembered on this device.
	const TREE = 'preston.wiki.tree';
	let treeOpen = $state(read() !== 'closed');
	function read(): string | null {
		try {
			return localStorage.getItem(TREE);
		} catch {
			return null;
		}
	}
	const listShown = $derived(phone ? !page && !template && !pageId : treeOpen);
	let view = $state<{
		flush(): Promise<void>;
		rename(): void;
		showHistory(): void;
		focusTree(): void;
	}>();
	let hideButton = $state<HTMLButtonElement>();
	async function toggleTree() {
		if (phone) return void go({ page: null, template: null, thread: null });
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
	function keys(e: KeyboardEvent) {
		const field = typing(e) || !!(e.target as Element | null)?.closest?.('dialog[open]');
		if (keymap.match('anywhere', e, { field, handled: e.defaultPrevented }) !== 'wiki.tree') return;
		e.preventDefault();
		void toggleTree();
	}

	let words = $state('');
	const found = $derived(words.trim() ? findPages(all, words) : null);
	$effect(() => {
		if (found) announce(`${found.length} ${found.length === 1 ? 'page' : 'pages'} found`, 500);
	});

	const open = (id: string) => go({ page: id, template: null, thread: null });
	const openTemplates = (id = 'list') => go({ template: id });

	// Making a page. A note starts at once; a page of a bible asks what it
	// starts from.
	let making = $state.raw<{ space: ShownSpace; under: Page | null } | null>(null);
	let start = $state.raw<{ id: string; body: string; named: boolean } | null>(null);
	async function made(id: string, named: boolean, body: string) {
		words = '';
		start = { id, named, body };
		await open(id);
	}
	async function newPage(space: ShownSpace, over: Page | null) {
		if (kind === 'notes') {
			const id = await createPage(ws, space, { title: '', parentId: over?.id ?? null });
			if (over) unfold([over.id]);
			return made(id, false, '');
		}
		making = { space, under: over };
	}
	/** A page beside the one shown, or under it when that is a page of pages. */
	function newHere() {
		const at = group && !group.space.trashed ? group : groups.find((g) => !g.space.trashed);
		if (!at) return;
		const kids = page && at.pages.some((p) => p.parentId === page.id);
		const over = kids ? page : at.pages.find((p) => p.id === page?.parentId);
		void newPage(at.space, over ?? null);
	}

	let moving = $state.raw<Page | null>(null);
	/** Where a page can go: the bibles and notes this project or series shows. */
	const homes = $derived.by(() => {
		if (!moving || !replica) return [];
		const other = kind === 'bible' ? 'notes' : 'bible';
		return [...spaces, ...spacesShown(replica, owner, other)].filter((s) => !s.trashed);
	});
	const inside = $derived(
		new Set(moving ? [moving, ...under(all, moving.id)].map((p) => p.id) : [])
	);
	async function moveTo(what: Page, to: Picked | null) {
		const r = replica;
		if (!r || !to) return;
		const space = to.place ?? homes.find((s) => s.id === r.homeOf(to.page!.spaceId));
		if (!space) return;
		const parentId = to.page?.id ?? null;
		const kids = r.pages(space.id).filter((p) => p.parentId === parentId && p.id !== what.id);
		if (what.id === page?.id) await view?.flush();
		const { done, undo } = engine.track(() =>
			movePage(ws, what.id, { space, parentId, before: kids.at(-1)?.sortKey ?? null, after: null })
		);
		await done;
		if (parentId) unfold([parentId]);
		toasts.show(
			`Moved "${pageTitle(what)}" ${to.page ? `under "${pageTitle(to.page)}"` : `to the ${spaceName(r, space)}`}`,
			{ onundo: () => void undo() }
		);
	}

	async function remove(what: Page) {
		const at = groups.find((g) => g.pages.some((p) => p.id === what.id));
		if (!at) return;
		const why = lockReason(at.pages, what.id, 'delete');
		if (why) return void toasts.show(why);
		const n = under(at.pages, what.id).length;
		const shown = page && [page, ...above(new Map(at.pages.map((p) => [p.id, p])), page)];
		const leaves = shown?.some((p) => p.id === what.id);
		const { done, undo } = engine.track(() => deletePage(ws, what.id));
		await done;
		if (leaves) void go({ page: what.parentId, template: null, thread: null }, true);
		toasts.show(
			n
				? `Deleted "${pageTitle(what)}" and ${n} ${n === 1 ? 'subpage' : 'subpages'}`
				: `Deleted "${pageTitle(what)}"`,
			{ onundo: () => void undo().then((ok) => (ok && leaves ? open(what.id) : undefined)) }
		);
	}

	/** A page's right-click menu, in the tree: its items are menus.ts's. */
	function pageMenu(id: string): MenuSource {
		return () => {
			const at = groups.find((g) => g.pages.some((p) => p.id === id));
			const p = at?.pages.find((x) => x.id === id);
			if (!at || !p) return null;
			const show = async (then?: () => void) => {
				await open(id);
				await tick();
				then?.();
			};
			return import('../../menus').then((m) =>
				m.pageMenu({
					id,
					title: pageTitle(p),
					href: pageHref(p),
					open: () => show(),
					newUnder: () => newPage(at.space, p),
					rename: () => show(() => view?.rename()),
					history: () => show(() => view?.showHistory()),
					move: () => (moving = p),
					remove: () => remove(p),
					locked: isLocked(p),
					lock: async () => {
						const on = !isLocked(p);
						if (on && p.id === page?.id) await view?.flush();
						await setPageLock(ws, id, on);
						announce(on ? `Locked ${pageTitle(p)}` : `Unlocked ${pageTitle(p)}`);
					},
					why: {
						rename: lockReason(at.pages, id, 'rename'),
						move: lockReason(at.pages, id, 'move'),
						delete: lockReason(at.pages, id, 'delete')
					}
				})
			);
		};
	}

	// What is done with a whole bible, or notes.
	let sharing = $state.raw<ShownSpace | null>(null);
	let joining = $state.raw<Group | null>(null);
	let trashing = $state.raw<Group | null>(null);
	/** Its own pages, in a book that has a series to put them in. */
	const canJoin = (g: Group) =>
		organize && !!series && g.space.how === 'own' && kind === 'bible' && g.pages.length > 0;
	function spaceItems(g: Group): MenuItem[] {
		return [
			{ id: 'new', label: 'New page at the top', run: () => newPage(g.space, null) },
			...(kind === 'bible' && organize
				? [
						{
							id: 'share',
							label: 'Books that use this compendium…',
							run: () => (sharing = g.space)
						}
					]
				: []),
			...(canJoin(g)
				? [{ id: 'join', label: 'Move into the series compendium…', run: () => (joining = g) }]
				: []),
			...(organize && g.pages.length
				? [
						'separator' as const,
						{
							id: 'trash',
							label: 'Move to the trash…',
							danger: true,
							run: () => (trashing = g)
						}
					]
				: [])
		];
	}
	async function join(g: Group) {
		joining = null;
		if (!series) return;
		await view?.flush();
		await moveIntoSeries(ws, g.space.owner.id, kind);
		toasts.show(`The pages are now in the series compendium of ${series.name}`);
	}
	async function trash(g: Group) {
		trashing = null;
		const { done, undo } = engine.track(() => setSpaceDeleted(ws, g.space.id, true));
		await done;
		void go({ page: null, template: null, thread: null }, true);
		toasts.show(`Moved the ${g.name} to the trash`, { onundo: () => void undo() });
	}
	const usersNote = (g: Group) => {
		const n = replica ? usersOf(replica, g.space.id).length : 0;
		const books =
			g.space.owner.kind === 'series' ? (replica?.seriesProjects(g.space.owner.id).length ?? 0) : 0;
		if (books + n === 0) return '';
		return books
			? 'Every book of the series uses it, so none of them will show it.'
			: `${n === 1 ? 'Another book or series uses' : `${n} other books and series use`} it, and will not show it either.`;
	};
</script>

<svelte:window onkeydown={keys} />

{#snippet trees(pane: boolean)}
	{#each groups as g (g.space.id)}
		{#if pane && groups.length > 1}
			<div class="group">
				<div class="what">
					<svelte:element this={phone ? 'h3' : heading} class="part">{g.name}</svelte:element>
					{#if g.note}<p class="note">{g.note}</p>{/if}
				</div>
				{@render tools(g)}
			</div>
		{/if}
		{#if g.space.trashed}
			<p class="none">
				The {g.name} is in the trash.
				{#if organize}<Button size="sm" onclick={() => void setSpaceDeleted(ws, g.space.id, false)}
						>Restore</Button
					>{/if}
			</p>
		{:else if g.pages.length}
			<PageTree
				{ws}
				pages={g.pages}
				current={page?.id ?? null}
				onopen={(id) => void open(id)}
				label={groups.length > 1 ? g.name : 'Pages'}
				{colors}
				menuOf={pageMenu}
				touch={phone}
			/>
		{:else if pane}
			<p class="none">
				No pages yet.
				<!-- A phone has only this list, with nothing beside it to say what goes here. -->
				{#if phone && groups.length === 1}
					{emptyHint}
					<Button variant="primary" onclick={() => void newPage(g.space, null)}
						>Make the first page</Button
					>
				{/if}
			</p>
		{/if}
	{/each}
{/snippet}

{#snippet tools(g: Group)}
	{#if !g.space.trashed}
		<SheetButton
			class="tool"
			label={`More for ${g.name}`}
			title="More"
			sheet={phone}
			menu={() => ({ name: g.name, kind: `${kind} actions`, items: spaceItems(g) })}
			><Ellipsis size={phone ? 20 : 15} /></SheetButton
		>
	{/if}
{/snippet}

<div
	class="wiki"
	class:folded={!listShown || phone}
	style:grid-template-columns={listShown && !phone
		? `${layout.wikiTreeWidth}px minmax(0, 1fr)`
		: null}
>
	{#if listShown}
		<nav class="pane" id="space-pages" aria-label={`${tabName} pages`}>
			{#if !phone}
				<div class="edge">
					<Splitter
						label="Resize the list of pages"
						controls="space-pages"
						value={layout.wikiTreeWidth}
						min={WIKI_TREE.min}
						max={WIKI_TREE.max}
						grows="right"
						onresize={(px) => layout.setWikiTreeWidth(px)}
					/>
				</div>
			{/if}
			<div class="panehead">
				<svelte:element this={phone ? heading : 'span'} class="name">{tabName}</svelte:element>
				{#if groups.length === 1}{@render tools(groups[0])}{/if}
				<button class="tool" type="button" aria-label="New page" title="New page" onclick={newHere}
					><Plus size={phone ? 20 : 15} /></button
				>
				{#if !phone}
					<button
						class="tool"
						type="button"
						aria-label="Hide pages"
						title="Hide pages"
						aria-expanded="true"
						bind:this={hideButton}
						onclick={toggleTree}><PanelLeft size={15} /></button
					>
				{/if}
			</div>
			{#if all.length > 8 || words}
				<input
					class="find"
					type="search"
					placeholder="Find a page"
					aria-label="Find a page"
					bind:value={words}
					onkeydown={(e) => {
						if (e.key === 'Escape' && words) {
							e.stopPropagation();
							words = '';
						} else if (e.key === 'Enter' && found?.[0]) void open(found[0].page.id);
					}}
				/>
			{/if}
			<div class="tree">
				{#if found}
					<ul class="found" aria-label="Pages found">
						{#each found as f (f.page.id)}
							<li>
								<button
									type="button"
									aria-current={f.page.id === page?.id ? 'page' : undefined}
									onclick={() => void open(f.page.id)}
								>
									<span class="found-title">{pageTitle(f.page)}</span>
									{#if f.text}<span class="found-in">{f.text}</span>
									{:else if f.page.parentId}<span class="found-in"
											>in {pageTitle(
												all.find((p) => p.id === f.page.parentId) ?? { title: '' }
											)}</span
										>{/if}
								</button>
							</li>
						{:else}
							<li class="none">Nothing found.</li>
						{/each}
					</ul>
				{:else}
					{@render trees(true)}
				{/if}
			</div>
			{#if kind === 'bible' && organize}
				<button class="foot" type="button" onclick={() => void openTemplates()}
					><LayoutTemplate size={phone ? 18 : 14} />Templates</button
				>
			{/if}
		</nav>
	{/if}
	{#if template}
		<div class="screen">
			{#if template === 'list' || !replica?.template(template)}
				{#await import('./Templates.svelte') then { default: Templates }}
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
				{#await import('./TemplateEditor.svelte') then { default: TemplateEditor }}
					{#key shown.id}
						<TemplateEditor {ws} template={shown} {heading} onclose={() => void openTemplates()} />
					{/key}
				{/await}
			{/if}
		</div>
	{:else if page && group}
		<PageView
			bind:this={view}
			{ws}
			{page}
			space={group.space}
			spaceTitle={group.name}
			pages={group.pages}
			{heading}
			{phone}
			{treeOpen}
			ontree={() => void toggleTree()}
			onopen={open}
			onnew={(p) => void newPage(group.space, p)}
			onmove={(p) => (moving = p)}
			onremove={(p) => void remove(p)}
			ontemplate={(id) => void openTemplates(id)}
			{start}
			onstarted={() => (start = null)}
		>
			{#snippet tree()}{@render trees(false)}{/snippet}
		</PageView>
	{:else if !listShown || !phone}
		<div class="screen">
			{#if !listShown}
				<p class="back"><Button onclick={() => void toggleTree()}>Show pages</Button></p>
			{/if}
			{#if pageId && missing?.deletedAt}
				<EmptyState title="This page is in the trash" hint="Restore it to open it again." />
				<p class="restore">
					<Button onclick={() => void restorePage(ws, missing.id)}>Restore</Button>
				</p>
			{:else if pageId && missing}
				<EmptyState title="This page is somewhere else now" hint={whereIs(replica!, missing)} />
				<p class="restore">
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- pageHref resolves it -->
					<a href={pageHref(missing)}>Go to it</a>
				</p>
			{:else if pageId}
				{#if engine.hasCopy(ws)}
					<EmptyState
						title="Page not found"
						hint="It may have been deleted, or not be shared with you."
					/>
				{/if}
			{:else if main?.space.trashed}
				<EmptyState
					title={`The ${main.name} is in the trash`}
					hint="Restore it to open its pages again."
				/>
				{#if organize}
					<p class="restore">
						<Button onclick={() => void setSpaceDeleted(ws, main.space.id, false)}>Restore</Button>
					</p>
				{/if}
			{:else if main}
				<EmptyState title="No pages yet" hint={emptyHint} />
				<p class="restore">
					<Button variant="primary" onclick={() => void newPage(main.space, null)}
						>Make the first page</Button
					>
				</p>
			{/if}
		</div>
	{/if}
</div>

{#if making}
	{@const m = making}
	{#await import('./NewPage.svelte') then { default: NewPage }}
		<NewPage
			{ws}
			spaces={spaces.filter((s) => !s.trashed)}
			place={m.space}
			under={m.under}
			onclose={() => (making = null)}
			onmade={(id, named, body) => void made(id, named, body)}
			ontemplate={(id) => void openTemplates(id)}
		/>
	{/await}
{/if}
{#if moving}
	{@const what = moving}
	{#await import('./PagePicker.svelte') then { default: PagePicker }}
		<PagePicker
			{ws}
			title={`Move "${pageTitle(what)}"`}
			label="Move it under"
			spaces={homes}
			tops
			except={(p) => inside.has(p.id)}
			onpick={(to) => void moveTo(what, to)}
			onclose={() => (moving = null)}
		/>
	{/await}
{/if}
{#if sharing}
	{@const place = sharing}
	{#await import('./SharedWith.svelte') then { default: SharedWith }}
		<SharedWith {ws} {place} onclose={() => (sharing = null)} />
	{/await}
{/if}
{#if joining && series}
	{@const g = joining}
	{#await import('../files/ConfirmDialog.svelte') then { default: ConfirmDialog }}
		<ConfirmDialog
			title="Move into the series compendium?"
			action="Move the pages"
			onclose={() => (joining = null)}
			onconfirm={() => void join(g)}
		>
			<p>
				{g.pages.length === 1 ? 'The page' : `All ${g.pages.length} pages`} of this compendium {g
					.pages.length === 1
					? 'goes'
					: 'go'} to the series compendium of {series.name}, with links, comments and history. Every
				book of the series will use them. This cannot be undone: pages can only be moved back one at
				a time.
			</p>
		</ConfirmDialog>
	{/await}
{/if}
{#if trashing}
	{@const g = trashing}
	{#await import('../files/ConfirmDialog.svelte') then { default: ConfirmDialog }}
		<ConfirmDialog
			title={`Move the ${g.name} to the trash?`}
			action="Move to the trash"
			onclose={() => (trashing = null)}
			onconfirm={() => void trash(g)}
		>
			<p>
				{g.pages.length === 1 ? 'Its page goes' : `Its ${g.pages.length} pages go`} with it. {usersNote(
					g
				)} It can be restored from the trash.
			</p>
		</ConfirmDialog>
	{/await}
{/if}

<style>
	.wiki {
		display: grid;
		grid-template-columns: 240px minmax(0, 1fr);
		width: 100%;
		height: 100%;
		min-height: 0;
	}
	.wiki.folded {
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
	.panehead,
	.group {
		display: flex;
		flex: none;
		align-items: center;
		gap: 2px;
		padding: var(--space-2) var(--space-2) var(--space-1) var(--space-4);
	}
	.name,
	.what {
		flex: 1;
		min-width: 0;
	}
	.name,
	.part {
		margin: 0;
		overflow: hidden;
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 600;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.note {
		margin: 0;
		overflow: hidden;
		color: var(--text-secondary);
		font-size: var(--text-xs);
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	/* A line between one and the next. */
	.group:not(:first-child) {
		margin-top: var(--space-3);
		padding-top: var(--space-3);
		border-top: var(--border-width) solid var(--border);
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
