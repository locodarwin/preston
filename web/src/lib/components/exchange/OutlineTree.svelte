<script lang="ts">
	// The sections an import would make. Chapters fold, to look over a long book.
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import type { OutlineRow } from './outline';
	import OutlineTree from './OutlineTree.svelte';

	interface Props {
		rows: OutlineRow[];
	}
	let { rows }: Props = $props();
</script>

{#snippet line(r: OutlineRow)}
	<span class="name"
		>{r.name}{#if r.start}<span class="start">{r.start}</span>{/if}</span
	>
	<span class="words tabular"
		>{r.words.toLocaleString('en-US')}<span class="visually-hidden">
			{r.words === 1 ? 'word' : 'words'}</span
		></span
	>
{/snippet}

<ul>
	{#each rows as r (r.id)}
		<li class={r.kind}>
			{#if r.children.length}
				<details open>
					<summary><ChevronRight size={14} />{@render line(r)}</summary>
					<OutlineTree rows={r.children} />
				</details>
			{:else}
				<div>{@render line(r)}</div>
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
	}
	summary,
	div {
		display: flex;
		align-items: baseline;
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
		align-self: center;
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
	.part > details > summary,
	.chapter > details > summary,
	.chapter > div {
		font-weight: 600;
	}
	.name {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.start {
		margin-left: var(--space-2);
		color: var(--text-secondary);
		font-weight: 400;
	}
	.words {
		flex: none;
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 400;
	}
</style>
