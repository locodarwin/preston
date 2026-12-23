<script lang="ts">
	// Projects put away: out of the library's lists, with everything in them.
	import { resolve } from '$app/paths';
	import { TYPE_ICONS } from '#lib/book/icons.js';
	import { TYPE_NAMES } from '#lib/book/names.js';
	import Button from '#lib/components/Button.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import { menu, projectActions } from '#lib/contextMenu.svelte.js';
	import { archiveProject } from '#lib/menus.js';
	import { canOrganize } from '#lib/roles.js';
	import { session } from '#lib/session.svelte.js';
	import { engine } from '#lib/sync/engine.svelte.js';
	import { relative } from '#lib/time.js';

	const ws = $derived(session.library?.id ?? '');
	const projects = $derived(engine.replica(ws)?.archivedProjects() ?? []);
	const organize = $derived(!session.library || canOrganize(session.library.role));
</script>

<svelte:head><title>Archive · Preston</title></svelte:head>

<header class="page"><h1>Archive</h1></header>
{#if projects.length}
	<ul aria-label="Archived writing projects">
		{#each projects as p (p.id)}
			{@const Icon = TYPE_ICONS[p.type]}
			<li use:menu={projectActions(ws, p.id)}>
				<a href={resolve('/(app)/projects/[id]', { id: p.id })}
					><Icon size={16} /><span class="name">{p.name}</span></a
				>
				<span class="when">{TYPE_NAMES[p.type]}, archived {relative(p.archivedAt ?? '')}</span>
				{#if organize}
					<Button size="sm" onclick={() => void archiveProject(ws, p, false)}
						>Move to library<span class="visually-hidden">: {p.name}</span></Button
					>
				{/if}
			</li>
		{/each}
	</ul>
{:else}
	<EmptyState
		title="Nothing is archived"
		hint="Archive a writing project from its menu to put it away without deleting it."
	/>
{/if}

<style>
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-height: calc(var(--row-height) + var(--space-2));
		padding: var(--pad-y) var(--space-5) calc(var(--pad-y) + 1px - var(--border-width));
		border-bottom: var(--border-width) solid var(--row-divider);
	}
	li:hover {
		background: var(--row-hover-bg);
	}
	a {
		display: flex;
		flex: 1;
		align-items: center;
		gap: var(--space-3);
		min-width: 0;
		font-weight: 550;
	}
	a:hover {
		color: var(--accent-text);
	}
	a > :global(svg) {
		flex: none;
		color: var(--text-secondary);
	}
	.name {
		overflow-wrap: anywhere;
	}
	.when {
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}
	@media (max-width: 720px) {
		li {
			display: grid;
			grid-template-columns: minmax(0, 1fr) auto;
			gap: 0 var(--space-3);
			padding: var(--space-2) var(--space-4);
		}
		.when {
			grid-row: 2;
		}
		li > :global(button) {
			grid-row: 1 / span 2;
			grid-column: 2;
		}
	}
</style>
