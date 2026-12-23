<script lang="ts">
	// Options most people leave as they are, folded away.
	import type { Snippet } from 'svelte';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';

	interface Props {
		label?: string;
		children: Snippet;
	}
	let { label = 'More options', children }: Props = $props();
</script>

<details>
	<summary><ChevronRight size={16} />{label}</summary>
	<div>{@render children()}</div>
</details>

<style>
	summary {
		display: flex;
		align-items: center;
		gap: var(--space-1);
		min-height: max(var(--tap-min), 28px);
		border-radius: var(--radius-sm);
		font-size: var(--text-sm);
		font-weight: 600;
		list-style: none;
		cursor: pointer;
	}
	summary::-webkit-details-marker {
		display: none;
	}
	summary:focus-visible {
		box-shadow: var(--focus-ring);
	}
	summary > :global(svg) {
		transition: transform calc(var(--dur-micro) * var(--motion)) var(--ease);
	}
	details[open] > summary > :global(svg) {
		transform: rotate(90deg);
	}
	div {
		display: grid;
		gap: var(--space-3);
		padding-top: var(--space-2);
	}
</style>
