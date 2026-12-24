<script lang="ts">
	// The notebook's own page: its subnotebooks. A phone, which has no sidebar, gets
	// the sidebar's rows above them.
	import Archive from '@lucide/svelte/icons/archive';
	import CalendarDays from '@lucide/svelte/icons/calendar-days';
	import FileText from '@lucide/svelte/icons/file-text';
	import Folder from '@lucide/svelte/icons/folder';
	import Inbox from '@lucide/svelte/icons/inbox';
	import Notebook from '@lucide/svelte/icons/notebook';
	import Plus from '@lucide/svelte/icons/plus';
	import Search from '@lucide/svelte/icons/search';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { resolve } from '$app/paths';
	import { MediaQuery } from 'svelte/reactivity';
	import Button from '#lib/components/Button.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import NameIcon from '#lib/components/NameIcon.svelte';
	import SubnotebookTable from '#lib/components/notebook/SubnotebookTable.svelte';
	import { favoriteActions, menu, searchActions } from '#lib/contextMenu.svelte.js';
	import { isDailyHome } from '#lib/daily/where.js';
	import { noteHref, searchHref, subnotebookHref, UNFILED } from '#lib/notes.js';
	import { canOrganize } from '#lib/roles.js';
	import { session } from '#lib/session.svelte.js';
	import { subnotebookColor } from '#lib/subnotebookColor.js';
	import { moveSubnotebook } from '#lib/sync/data.js';
	import { engine } from '#lib/sync/engine.svelte.js';
	import { atHand } from '#lib/sync/favorites.js';
	import { ui } from '#lib/ui.svelte.js';

	const phone = new MediaQuery('max-width: 720px');
	const ws = $derived(session.notebook?.id ?? '');
	const name = $derived(session.notebook?.name ?? 'Notebook');
	const replica = $derived(engine.replica(ws));
	const subnotebooks = $derived(
		(replica?.subnotebooks() ?? []).filter((p) => !isDailyHome(ws, p.id))
	);
	const favorites = $derived(atHand(ws));
	const searches = $derived(replica?.searches() ?? []);
	const organize = $derived(!session.notebook || canOrganize(session.notebook.role));
	const places = $derived([
		{
			href: resolve('/(app)/unfiled'),
			label: UNFILED,
			icon: Inbox,
			count: replica?.noteCount(null) ?? 0
		},
		{ href: resolve('/(app)/today'), label: 'Today', icon: CalendarDays, count: 0 },
		{ href: resolve('/(app)/files'), label: 'Files', icon: Folder, count: 0 },
		{ href: resolve('/(app)/archive'), label: 'Archive', icon: Archive, count: 0 },
		{ href: resolve('/(app)/trash'), label: 'Trash', icon: Trash2, count: 0 }
	]);
</script>

<svelte:head><title>{name} · Preston</title></svelte:head>

{#snippet add()}
	<Button variant="primary" onclick={() => ui.newSubnotebook()}
		><Plus size={16} />New subnotebook</Button
	>
{/snippet}

{#if phone.current}
	<h1 class="visually-hidden">{name}</h1>
	<nav class="places" aria-label="In this notebook">
		<!-- eslint-disable svelte/no-navigation-without-resolve -- resolved above -->
		{#each places as p (p.href)}
			<a href={p.href}
				><p.icon size={20} /><span>{p.label}</span>{#if p.count}<span class="count tabular"
						>{p.count.toLocaleString('en-US')}</span
					>{/if}</a
			>
		{/each}
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
	</nav>
	{#if favorites.length}
		<div class="head"><h2 id="favorites">Favorites</h2></div>
		<nav class="places" aria-labelledby="favorites">
			<!-- eslint-disable svelte/no-navigation-without-resolve -- they resolve it -->
			{#each favorites as f (f.id)}
				<a
					href={f.note ? noteHref(f.note) : subnotebookHref(f.id)}
					use:menu={favoriteActions(ws, f.id)}
					><NameIcon
						icon={(f.note ?? f.subnotebook)?.icon ?? ''}
						usual={f.note ? FileText : Notebook}
						size={20}
						color={f.subnotebook
							? `var(--palette-${subnotebookColor(f.subnotebook.color)})`
							: undefined}
					/><span class="name">{f.name}</span></a
				>
			{/each}
			<!-- eslint-enable svelte/no-navigation-without-resolve -->
		</nav>
	{/if}
	{#if searches.length}
		<div class="head"><h2 id="saved">Saved searches</h2></div>
		<nav class="places" aria-labelledby="saved">
			<!-- eslint-disable svelte/no-navigation-without-resolve -- searchHref resolves it -->
			{#each searches as s (s.id)}
				<a href={searchHref(s.id)} use:menu={searchActions(ws, s.id)}
					><Search size={20} /><span class="name">{s.name}</span></a
				>
			{/each}
			<!-- eslint-enable svelte/no-navigation-without-resolve -->
		</nav>
	{/if}
	<div class="head">
		<h2>Subnotebooks</h2>
		{#if organize}
			<button
				type="button"
				aria-label="New subnotebook"
				title="New subnotebook"
				onclick={() => ui.newSubnotebook()}><Plus size={20} /></button
			>
		{/if}
	</div>
{:else}
	<header class="page">
		<h1>{name}</h1>
		{#if organize && subnotebooks.length}<div class="tools">{@render add()}</div>{/if}
	</header>
{/if}

{#if subnotebooks.length}
	<div class="notebook">
		<SubnotebookTable
			{ws}
			{subnotebooks}
			label="Subnotebooks"
			countIn={(id) => replica?.noteCount(id) ?? 0}
			onmove={organize ? (id, by) => moveSubnotebook(ws, id, by) : undefined}
		/>
	</div>
{:else if phone.current}
	<p class="none">
		{organize ? 'None yet. Make one to keep notes about one thing together.' : 'None yet.'}
	</p>
{:else}
	<EmptyState
		title={organize ? 'Make your first subnotebook' : 'No subnotebooks yet'}
		hint={organize
			? 'Notes about one thing go in one: a trip, the house, a job. A quick note needs none.'
			: 'The ones shared with you show here.'}
	/>
	{#if organize}<p class="start">{@render add()}</p>{/if}
{/if}

<style>
	.tools {
		margin-left: auto;
	}
	.start {
		display: flex;
		justify-content: center;
		margin-top: -18vh;
	}
	.notebook {
		max-width: 960px;
		padding: var(--space-3) var(--space-4) var(--space-7);
	}
	.places {
		display: grid;
		/* A long name is cut, not the page made wider. */
		grid-template-columns: minmax(0, 1fr);
		padding: var(--space-2) var(--space-3);
		border-bottom: var(--border-width) solid var(--border);
	}
	.places a {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-height: 48px;
		padding: 0 var(--space-2);
		border-radius: var(--radius-md);
		font-size: var(--text-lg);
	}
	.places a > :global(svg) {
		flex: none;
		color: var(--text-secondary);
	}
	.name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.count {
		margin-left: auto;
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: var(--space-3) var(--space-4) 0 var(--space-5);
	}
	h2 {
		color: var(--text-secondary);
		font-size: var(--text-sm);
		font-weight: 600;
	}
	.head button {
		display: grid;
		place-items: center;
		width: var(--touch-target);
		height: var(--touch-target);
		border: none;
		border-radius: var(--radius-md);
		background: none;
		color: var(--text-secondary);
		cursor: pointer;
	}
	.none {
		padding: var(--space-2) var(--space-5);
		color: var(--text-secondary);
	}
	@media (max-width: 720px) {
		.notebook {
			padding: 0 var(--space-2) var(--space-5);
		}
	}
</style>
