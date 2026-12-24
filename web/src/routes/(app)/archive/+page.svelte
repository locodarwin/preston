<script lang="ts">
	// Subnotebooks and notes put away: out of the notebook's lists, with everything in them.
	import FileText from '@lucide/svelte/icons/file-text';
	import Notebook from '@lucide/svelte/icons/notebook';
	import { resolve } from '$app/paths';
	import Button from '#lib/components/Button.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import NameIcon from '#lib/components/NameIcon.svelte';
	import { menu, subnotebookActions } from '#lib/contextMenu.svelte.js';
	import { noteHref, noteTitle, whereIs } from '#lib/notes.js';
	import { mayEdit } from '#lib/subnotebookRole.js';
	import { session } from '#lib/session.svelte.js';
	import { engine } from '#lib/sync/engine.svelte.js';
	import { relative } from '#lib/time.js';

	const ws = $derived(session.notebook?.id ?? '');
	const replica = $derived(engine.replica(ws));
	const subnotebooks = $derived(replica?.archivedSubnotebooks() ?? []);
	/** Without those that went along with the one they are under. */
	const notes = $derived(
		(replica?.archivedNotes() ?? [])
			.filter((n) => replica?.note(n.parentId ?? '')?.archivedAt !== n.archivedAt)
			.sort((a, b) => (a.archivedAt! < b.archivedAt! ? 1 : -1))
	);
</script>

<svelte:head><title>Archive · Preston</title></svelte:head>

<header class="page"><h1>Archive</h1></header>
{#if subnotebooks.length && notes.length}<h2>Subnotebooks</h2>{/if}
{#if subnotebooks.length}
	<ul aria-label="Archived subnotebooks">
		{#each subnotebooks as p (p.id)}
			<li use:menu={subnotebookActions(ws, p.id)}>
				<a href={resolve('/(app)/subnotebooks/[id]', { id: p.id })}
					><NameIcon icon={p.icon} usual={Notebook} /><span class="name">{p.name}</span></a
				>
				<span class="when">Archived {relative(p.archivedAt ?? '')}</span>
				{#if mayEdit(ws, p.id)}
					<Button
						size="sm"
						onclick={() =>
							void import('#lib/menus.js').then((m) => m.archiveSubnotebook(ws, p, false))}
						>Take it out<span class="visually-hidden">: {p.name}</span></Button
					>
				{/if}
			</li>
		{/each}
	</ul>
{/if}
{#if notes.length}
	{#if subnotebooks.length}<h2>Notes</h2>{/if}
	<ul aria-label="Archived notes">
		{#each notes as n (n.id)}
			<li>
				<!-- eslint-disable svelte/no-navigation-without-resolve -- noteHref resolves it -->
				<a href={noteHref(n)}
					><NameIcon icon={n.icon} usual={FileText} /><span class="name">{noteTitle(n)}</span></a
				>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
				<span class="when">{whereIs(replica!, n)}, archived {relative(n.archivedAt ?? '')}</span>
				{#if mayEdit(ws, n.subnotebookId)}
					<Button
						size="sm"
						onclick={() => void import('#lib/menus.js').then((m) => m.takeOutNote(ws, n))}
						>Take it out<span class="visually-hidden">: {noteTitle(n)}</span></Button
					>
				{/if}
			</li>
		{/each}
	</ul>
{/if}
{#if !subnotebooks.length && !notes.length}
	<EmptyState
		title="Nothing is archived"
		hint="Archive a note or a subnotebook from its menu to put it away without deleting it."
	/>
{/if}

<style>
	h2 {
		margin: var(--space-4) var(--space-5) var(--space-1);
		color: var(--text-secondary);
		font-size: var(--text-sm);
		font-weight: 600;
	}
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
