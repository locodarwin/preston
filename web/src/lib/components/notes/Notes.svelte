<script lang="ts">
	// The notes of a subnotebook in a tree, or a person's unfiled ones in a list,
	// which folds away, beside the note shown. On a phone the list and the note
	// take the screen in turn.
	import LayoutTemplate from '@lucide/svelte/icons/layout-template';
	import PanelLeft from '@lucide/svelte/icons/panel-left';
	import Plus from '@lucide/svelte/icons/plus';
	import { tick, untrack } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import { announce } from '../../announce.svelte';
	import type { MenuSource } from '../../contextMenu.svelte';
	import type { CommandId } from '../../keys/commands';
	import { keymap } from '../../keys/keymap.svelte';
	import { layout, WIKI_TREE } from '../../layout.svelte';
	import { isLocked, LOCKED_MESSAGE, lockReason } from '../../pageLock';
	import { pageHref, pageTitle, placeName, whereIs } from '../../pages';
	import { mayEdit, othersSee } from '../../projectRole';
	import { canOrganize } from '../../roles';
	import { session } from '../../session.svelte';
	import { engine } from '../../sync/engine.svelte';
	import type { Page } from '../../sync/entities';
	import { createPage, deletePage, movePage, restorePage, setPageLock } from '../../sync/pages';
	import { toasts } from '../../toasts.svelte';
	import { under } from '../../tree';
	import { typing } from '../../ui.svelte';
	import Button from '../Button.svelte';
	import EmptyState from '../EmptyState.svelte';
	import Splitter from '../Splitter.svelte';
	import { freshPage } from './fresh.svelte';
	import { lastPage, notePage } from './lastPage';
	import type { Picked } from './PageChoice.svelte';
	import { above, findPages } from './pageList';
	import PageList from './PageList.svelte';
	import PageTree, { unfold } from './PageTree.svelte';
	import PageView from './PageView.svelte';

	interface Props {
		ws: string;
		/** The project whose pages these are, or null for this person's Unfiled. */
		projectId: string | null;
		/** The page asked for, or null for the one last open. */
		pageId: string | null;
		/** The template asked for: its ID, or "list" for all of them. */
		template?: string | null;
		heading?: 'h1' | 'h2' | 'h3';
		/** Goes elsewhere here, by its address; resolves once it is shown. */
		go: (
			to: { page?: string | null; template?: string | null; thread?: null },
			replace?: boolean
		) => Promise<void> | void;
	}
	let { ws, projectId, pageId, template = null, heading = 'h2', go }: Props = $props();

	const phoneQuery = new MediaQuery('max-width: 720px');
	const phone = $derived(phoneQuery.current);
	const replica = $derived(engine.replica(ws));
	/** Templates are the whole library's, so its guests only use them. */
	const organize = $derived(!session.library || canOrganize(session.library.role));
	const editable = $derived(mayEdit(ws, projectId));
	const unfiled = $derived(projectId === null);
	const pages = $derived(replica?.pages(projectId) ?? []);
	/** In the order they are listed. */
	const listed = $derived(unfiled ? (replica?.unfiled() ?? []) : pages);
	const place = $derived(replica ? placeName(replica, projectId) : '');
	const emptyHint = $derived(
		unfiled
			? 'A quick note starts here, and stays until you move it to a subnotebook.'
			: 'Anything worth keeping can go here.'
	);
	const colors = $derived(new Map((replica?.templates() ?? []).map((t) => [t.id, t.color])));

	const where = $derived(projectId ?? `unfiled/${ws}`);
	// The page asked for; with none asked, the one last open here, else the
	// first. A phone starts with the list.
	const page = $derived.by((): Page | undefined => {
		if (template) return undefined;
		if (pageId) return pages.find((p) => p.id === pageId);
		if (phone) return undefined;
		const last = untrack(() => lastPage(where));
		return (
			pages.find((p) => p.id === last) ??
			(unfiled ? undefined : listed.find((p) => !p.parentId)) ??
			listed[0]
		);
	});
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

	// The list, folded away or not, remembered on this device.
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
	const found = $derived(words.trim() ? findPages(listed, words) : null);
	$effect(() => {
		if (found) announce(`${found.length} ${found.length === 1 ? 'note' : 'notes'} found`, 500);
	});

	const open = (id: string) => go({ page: id, template: null, thread: null });
	const openTemplates = (id = 'list') => go({ template: id });

	// Making a page. One in Unfiled starts at once; one in a project asks what
	// it starts from.
	let making = $state.raw<{ under: Page | null } | null>(null);
	async function made(id: string, named: boolean, body: string) {
		words = '';
		freshPage.set({ id, named, body });
		await open(id);
	}
	async function newPage(over: Page | null) {
		if (!editable) return;
		if (!unfiled) return void (making = { under: over });
		await made(await createPage(ws, { projectId, parentId: over?.id ?? null }), false, '');
	}
	/** A page beside the one shown, or under it when that is a page of pages. */
	function newHere() {
		if (unfiled) return void newPage(null);
		const kids = page && pages.some((p) => p.parentId === page.id);
		void newPage((kids ? page : pages.find((p) => p.id === page?.parentId)) ?? null);
	}

	let moving = $state.raw<Page | null>(null);
	/** A move out of what others see, asked about before it is done. */
	let asking = $state.raw<{ what: Page; to: Picked } | null>(null);
	/** Where a page can go: here first, then Unfiled and every project its reader may write in. */
	const places = $derived.by((): (string | null)[] => {
		if (!moving || !replica) return [];
		const all = [
			null,
			...replica
				.projects()
				.map((p) => p.id)
				.filter((id) => mayEdit(ws, id))
		];
		return [projectId, ...all.filter((id) => id !== projectId)];
	});
	const inside = $derived(
		new Set(moving ? [moving, ...under(pages, moving.id)].map((p) => p.id) : [])
	);
	function pickPlace(what: Page, to: Picked | null) {
		if (!to) return;
		if (to.projectId === null && what.projectId !== null && othersSee(ws, what.projectId))
			asking = { what, to };
		else void moveTo(what, to);
	}
	async function moveTo(what: Page, to: Picked) {
		const r = replica;
		if (!r) return;
		const parentId = to.page?.id ?? null;
		const kids = r.pages(to.projectId).filter((p) => p.parentId === parentId && p.id !== what.id);
		const shown = page && [page, ...above(new Map(pages.map((p) => [p.id, p])), page)];
		const leaves =
			to.projectId !== what.projectId && !!shown?.some((p) => p.id === what.id) && page;
		if (page && inside.has(page.id)) await view?.flush();
		const { done, undo } = engine.track(() =>
			movePage(ws, what.id, {
				projectId: to.projectId,
				parentId,
				before: kids.at(-1)?.sortKey ?? null,
				after: null
			})
		);
		await done;
		if (parentId) unfold([parentId]);
		// Not waited for: the list may go on to another page before it is over.
		if (leaves) void go({ page: null, template: null, thread: null }, true);
		toasts.show(
			`Moved "${pageTitle(what)}" ${to.page ? `under "${pageTitle(to.page)}"` : `to ${placeName(r, to.projectId)}`}`,
			{ onundo: () => void undo().then((ok) => (ok && leaves ? open(leaves.id) : undefined)) }
		);
	}

	async function remove(what: Page) {
		const why = lockReason(pages, what.id, 'delete');
		if (why) return void toasts.show(why);
		const n = under(pages, what.id).length;
		const shown = page && [page, ...above(new Map(pages.map((p) => [p.id, p])), page)];
		const leaves = shown?.some((p) => p.id === what.id);
		const { done, undo } = engine.track(() => deletePage(ws, what.id));
		await done;
		if (leaves) void go({ page: what.parentId, template: null, thread: null }, true);
		toasts.show(
			n
				? `Moved "${pageTitle(what)}" and ${n} ${n === 1 ? 'note' : 'notes'} under it to the trash`
				: `Moved "${pageTitle(what)}" to the trash`,
			{ onundo: () => void undo().then((ok) => (ok && leaves ? open(what.id) : undefined)) }
		);
	}

	const show = async (id: string, then?: () => void) => {
		await open(id);
		await tick();
		then?.();
	};
	async function toggleLock(p: Page) {
		const on = !isLocked(p);
		if (on && p.id === page?.id) await view?.flush();
		await setPageLock(ws, p.id, on);
		announce(on ? `Locked ${pageTitle(p)}` : `Unlocked ${pageTitle(p)}`);
	}
	function askMove(p: Page) {
		const why = lockReason(pages, p.id, 'move');
		if (why) toasts.show(why);
		else moving = p;
	}
	/** What a key pressed on a row does (keys/commands.ts, "page"). */
	function command(id: CommandId, on: string) {
		const p = pages.find((x) => x.id === on);
		if (!p) return;
		if (id === 'page.open') return void open(on);
		if (!editable) return;
		switch (id) {
			case 'page.new':
				return void newPage(p);
			case 'page.rename':
				return isLocked(p) ? void toasts.show(LOCKED_MESSAGE) : void show(on, () => view?.rename());
			case 'page.move':
				return askMove(p);
			case 'page.lock':
				return void toggleLock(p);
			case 'page.delete':
				return void remove(p);
		}
	}

	/** A page's right-click menu, in the list: its items are menus.ts's. */
	function pageMenu(id: string): MenuSource {
		return () => {
			const p = pages.find((x) => x.id === id);
			if (!p) return null;
			return import('../../menus').then((m) =>
				m.pageMenu({
					id,
					title: pageTitle(p),
					href: pageHref(p),
					may: editable,
					open: () => show(id),
					newUnder: () => newPage(p),
					rename: () => show(id, () => view?.rename()),
					history: () => show(id, () => view?.showHistory()),
					move: () => askMove(p),
					remove: () => remove(p),
					locked: isLocked(p),
					lock: () => toggleLock(p),
					why: {
						rename: lockReason(pages, id, 'rename'),
						move: lockReason(pages, id, 'move'),
						delete: lockReason(pages, id, 'delete')
					}
				})
			);
		};
	}
</script>

<svelte:window onkeydown={keys} />

{#snippet list()}
	{#if unfiled}
		<PageList
			pages={listed}
			current={page?.id ?? null}
			label="Unfiled notes"
			{colors}
			menuOf={pageMenu}
			onopen={(id) => void open(id)}
			oncommand={command}
			touch={phone}
		/>
	{:else if pages.length}
		<PageTree
			{ws}
			{pages}
			current={page?.id ?? null}
			label="Notes"
			{colors}
			fixed={!editable}
			menuOf={pageMenu}
			onopen={(id) => void open(id)}
			oncommand={command}
			touch={phone}
		/>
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
		<nav class="pane" id="place-pages" aria-label={`Notes in ${place}`}>
			{#if !phone}
				<div class="edge">
					<Splitter
						label="Resize the list of notes"
						controls="place-pages"
						value={layout.wikiTreeWidth}
						min={WIKI_TREE.min}
						max={WIKI_TREE.max}
						grows="right"
						onresize={(px) => layout.setWikiTreeWidth(px)}
					/>
				</div>
			{/if}
			<div class="panehead">
				<svelte:element this={phone ? heading : 'span'} class="name"
					>{unfiled
						? `${pages.length.toLocaleString('en-US')} ${pages.length === 1 ? 'note' : 'notes'}`
						: 'Notes'}</svelte:element
				>
				{#if editable}
					<button
						class="tool"
						type="button"
						aria-label="New note"
						title="New note"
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
			{#if pages.length || words}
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
						} else if (e.key === 'Enter' && found?.[0]) void open(found[0].page.id);
					}}
				/>
			{/if}
			<div class="tree">
				{#if found}
					<ul class="found" aria-label="Notes found">
						{#each found as f (f.page.id)}
							<li>
								<button
									type="button"
									aria-current={f.page.id === page?.id ? 'page' : undefined}
									onclick={() => void open(f.page.id)}
								>
									<span class="found-title">{pageTitle(f.page)}</span>
									{#if f.text}<span class="found-in">{f.text}</span>
									{:else if pages.find((p) => p.id === f.page.parentId)}<span class="found-in"
											>in {pageTitle(pages.find((p) => p.id === f.page.parentId)!)}</span
										>{/if}
								</button>
							</li>
						{:else}
							<li class="none">Nothing found.</li>
						{/each}
					</ul>
				{:else if pages.length}
					{@render list()}
				{:else}
					<p class="none">
						No notes yet.
						<!-- A phone has only this list, with nothing beside it to say what goes here. -->
						{#if phone}
							{emptyHint}
							{#if editable}<Button variant="primary" onclick={() => void newPage(null)}
									>Write the first note</Button
								>{/if}
						{/if}
					</p>
				{/if}
			</div>
			{#if organize && !unfiled}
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
	{:else if page}
		<PageView
			bind:this={view}
			{ws}
			{page}
			{pages}
			{heading}
			{phone}
			{treeOpen}
			ontree={() => void toggleTree()}
			onopen={open}
			onnew={(p) => void newPage(p)}
			onmove={askMove}
			onremove={(p) => void remove(p)}
			ontemplate={organize ? (id) => void openTemplates(id) : undefined}
			tree={list}
		/>
	{:else if !listShown || !phone}
		<div class="screen">
			{#if !listShown}
				<p class="back">
					<Button onclick={() => void toggleTree()}>Show the list of notes</Button>
				</p>
			{/if}
			{#if pageId && missing?.deletedAt}
				<EmptyState title="This note is in the trash" hint="Restore it to open it again." />
				{#if mayEdit(ws, missing.projectId)}
					<p class="restore">
						<Button onclick={() => void restorePage(ws, missing.id)}>Restore</Button>
					</p>
				{/if}
			{:else if pageId && missing}
				<EmptyState
					title="This note is somewhere else now"
					hint={`It is in ${whereIs(replica!, missing)}.`}
				/>
				<p class="restore">
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- pageHref resolves it -->
					<a href={pageHref(missing)}>Go to it</a>
				</p>
			{:else if pageId}
				{#if engine.hasCopy(ws)}
					<EmptyState
						title="Note not found"
						hint="It may have been deleted, or not be shared with you."
					/>
				{/if}
			{:else}
				<EmptyState title={unfiled ? 'Nothing unfiled' : 'No notes yet'} hint={emptyHint} />
				{#if editable}
					<p class="restore">
						<Button variant="primary" onclick={() => void newPage(null)}
							>{unfiled ? 'New note' : 'Write the first note'}</Button
						>
					</p>
				{/if}
			{/if}
		</div>
	{/if}
</div>

{#if making && projectId !== null}
	{@const m = making}
	{#await import('./NewPage.svelte') then { default: NewPage }}
		<NewPage
			{ws}
			{projectId}
			under={m.under}
			onclose={() => (making = null)}
			onmade={(id, named, body) => void made(id, named, body)}
			ontemplate={organize ? (id) => void openTemplates(id) : undefined}
		/>
	{/await}
{/if}
{#if moving}
	{@const what = moving}
	{#await import('./PagePicker.svelte') then { default: PagePicker }}
		<PagePicker
			{ws}
			title={`Move "${pageTitle(what)}"`}
			label="Move it to a subnotebook, or under a note"
			{places}
			tops
			except={(p) => inside.has(p.id)}
			onpick={(to) => pickPlace(what, to)}
			onclose={() => (moving = null)}
		/>
	{/await}
{/if}
{#if asking}
	{@const { what, to } = asking}
	{@const n = under(pages, what.id).length}
	{#await import('../files/ConfirmDialog.svelte') then { default: ConfirmDialog }}
		<ConfirmDialog
			title={`Move "${pageTitle(what)}" to your Unfiled?`}
			action="Move it"
			onclose={() => (asking = null)}
			onconfirm={() => {
				// First, since what is asked about goes with the question.
				void moveTo(what, to);
				asking = null;
			}}
		>
			<p>
				Unfiled is only yours. Everyone else in {place} loses this note{n
					? ` and the ${n === 1 ? 'one' : n} under it`
					: ''}.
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
