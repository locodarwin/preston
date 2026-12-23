<script lang="ts">
	// The notes an import would make, each with those under it.
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import type { NoteRow } from './noteTree';
	import NoteTree from './NoteTree.svelte';

	interface Props {
		rows: NoteRow[];
	}
	let { rows }: Props = $props();
</script>

<ul>
	{#each rows as r (r.path)}
		<li>
			{#if r.children.length}
				<details open>
					<summary><ChevronRight size={14} />{r.title}</summary>
					<NoteTree rows={r.children} />
				</details>
			{:else}
				<div>{r.title}</div>
			{/if}
		</li>
	{/each}
</ul>

<style>
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	ul :global(ul) {
		padding-left: 18px;
	}
	li {
		font-size: var(--text-sm);
		overflow-wrap: anywhere;
	}
	summary,
	div {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-height: max(var(--tap-min), 26px);
		padding: 3px var(--space-2);
		border-radius: var(--radius-sm);
	}
	div {
		padding-left: calc(var(--space-2) + 14px + var(--space-2));
	}
	summary {
		list-style: none;
		cursor: pointer;
	}
	summary::-webkit-details-marker {
		display: none;
	}
	summary > :global(svg) {
		flex: none;
		color: var(--text-secondary);
	}
	details[open] > summary > :global(svg) {
		transform: rotate(90deg);
	}
	summary:hover {
		background: var(--surface-3);
	}
	summary:focus-visible {
		box-shadow: var(--focus-ring);
	}
</style>
