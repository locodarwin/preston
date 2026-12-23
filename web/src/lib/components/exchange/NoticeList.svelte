<script lang="ts">
	// What an import left out or changed, said to the person. A long
	// list shows its first few until asked for the rest.
	import type { Notice } from '../../import/types';

	interface Props {
		notices: Notice[];
		title?: string;
	}
	let { notices, title = 'Left out or changed' }: Props = $props();
	const FEW = 6;
	const uid = $props.id();
	let all = $state(false);
	const shown = $derived(all ? notices : notices.slice(0, FEW));
</script>

{#if notices.length}
	<section aria-labelledby="{uid}-title">
		<h3 id="{uid}-title">{title}</h3>
		<ul>
			{#each shown as n, i (i)}
				<li>
					{#if n.where}<strong>{n.where}:</strong>{/if}
					{n.message}
					{#if n.count > 1}<span class="tabular">({n.count.toLocaleString('en-US')})</span>{/if}
				</li>
			{/each}
		</ul>
		{#if !all && notices.length > FEW}
			<button type="button" onclick={() => (all = true)}>Show all {notices.length}</button>
		{/if}
	</section>
{/if}

<style>
	section {
		display: grid;
		gap: var(--space-1);
		font-size: var(--text-sm);
	}
	h3 {
		margin: 0;
		font-size: var(--text-sm);
	}
	ul {
		display: grid;
		gap: var(--space-1);
		margin: 0;
		padding-left: 1.2em;
		color: var(--text-secondary);
		line-height: 1.45;
		overflow-wrap: anywhere;
	}
	strong {
		color: var(--text-primary);
		font-weight: 550;
	}
	button {
		justify-self: start;
		min-height: max(var(--tap-min), 24px);
		padding: 0;
		border: none;
		background: none;
		color: var(--accent-text, var(--accent));
		font-weight: 550;
		cursor: pointer;
	}
</style>
