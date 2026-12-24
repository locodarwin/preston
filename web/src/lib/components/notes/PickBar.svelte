<script lang="ts">
	// What can be done with the notes picked in the list, under it.
	import FolderInput from '@lucide/svelte/icons/folder-input';
	import Tag from '@lucide/svelte/icons/tag';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import Button from '../Button.svelte';

	interface Props {
		count: number;
		/** Whether all there are to pick are. */
		every: boolean;
		touch: boolean;
		onmove: () => void;
		ontag: () => void;
		ondelete: () => void;
		onall: () => void;
		onclear: () => void;
		onkeys: (e: KeyboardEvent) => void;
	}
	let { count, every, touch, onmove, ontag, ondelete, onall, onclear, onkeys }: Props = $props();

	// Messages show above it. The one about the notes just moved, with its Undo, would
	// otherwise lie over the buttons for the next ones.
	let height = $state(0);
	$effect(() => {
		document.documentElement.style.setProperty('--under-toasts', `${height}px`);
		return () => document.documentElement.style.removeProperty('--under-toasts');
	});
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
	class="bar"
	class:touch
	role="group"
	aria-label="Selected notes"
	data-pick-bar
	bind:offsetHeight={height}
	onkeydown={onkeys}
>
	<div class="line">
		<strong>{count} selected</strong>
		{#if !every}<button class="plain" type="button" onclick={onall}>Select all</button>{/if}
		<button class="plain" type="button" onclick={onclear}>Clear</button>
	</div>
	<div class="line">
		{#if count}
			<Button size={touch ? undefined : 'sm'} variant="primary" onclick={onmove}
				><FolderInput size={16} />Move to…</Button
			>
			<!-- The bar is as narrow as the list, which has no room for its name beside a mouse. -->
			<Button size={touch ? undefined : 'sm'} aria-label="Tags…" title="Tags…" onclick={ontag}
				><Tag size={16} />{#if touch}Tags…{/if}</Button
			>
			<Button
				size={touch ? undefined : 'sm'}
				aria-label="Move to the trash"
				title="Move to the trash"
				onclick={ondelete}><Trash2 size={16} /></Button
			>
		{/if}
	</div>
</div>

<style>
	.bar {
		display: grid;
		flex: none;
		gap: var(--space-2);
		padding: var(--space-3) var(--space-3);
		border-top: var(--border-width) solid var(--border);
		background: var(--surface-0);
	}
	.line {
		display: flex;
		align-items: center;
		gap: var(--space-2);
	}
	.line + .line {
		flex-wrap: wrap;
	}
	.line:empty {
		display: none;
	}
	strong {
		flex: 1;
		font-size: var(--text-sm);
	}
	.plain {
		min-height: max(var(--tap-min), 24px);
		padding: 0 var(--space-1);
		border: none;
		border-radius: var(--radius-sm);
		background: none;
		color: var(--accent-text);
		font-size: var(--text-sm);
		cursor: pointer;
	}
	.plain:hover {
		text-decoration: underline;
	}
	.touch :global(.button) {
		min-width: var(--touch-target);
		height: var(--touch-target);
		font-size: var(--text-md);
	}
	.touch .plain {
		min-height: var(--touch-target);
		padding: 0 var(--space-2);
	}
</style>
