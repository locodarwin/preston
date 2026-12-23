<script lang="ts">
	// What is being dragged, beside the pointer, and where it lands if it is let go now.
	// The left pane marks that place, and dims those that don't take it.
	import { noteTitle } from '../../notes';
	import { carrying } from './carrying.svelte';

	const load = $derived(carrying.load);
	const words = $derived.by(() => {
		if (!load) return '';
		const all =
			load.notes.length === 1 ? `"${noteTitle(load.notes[0])}"` : `${load.notes.length} notes`;
		// Among its own notes only the one under the pointer moves.
		if (carrying.over === undefined) return `"${noteTitle(load.one)}"`;
		return load.why(carrying.over) ?? `Move ${all} to ${load.name(carrying.over)}`;
	});
	const lands = $derived(!!load && carrying.over !== undefined && load.why(carrying.over) === null);
</script>

{#if load}
	<div
		class="carried"
		class:lands
		aria-hidden="true"
		style:left={`${carrying.at.x + 14}px`}
		style:top={`${carrying.at.y + 12}px`}
	>
		{words}
	</div>
{/if}

<style>
	.carried {
		position: fixed;
		z-index: 100;
		overflow: hidden;
		max-width: 260px;
		padding: var(--space-1) var(--space-2);
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-md);
		background: var(--dialog-bg);
		color: var(--text-primary);
		box-shadow: var(--shadow-lg);
		font-size: var(--text-sm);
		text-overflow: ellipsis;
		white-space: nowrap;
		pointer-events: none;
	}
	.lands {
		border-color: var(--accent);
		font-weight: 550;
	}
	:global(a[data-note-place][data-landing='here'][data-landing]) {
		background: var(--accent-soft);
		color: var(--text-primary);
		box-shadow: inset 0 0 0 2px var(--accent);
	}
	:global(a[data-note-place][data-landing='no']) {
		opacity: 0.45;
	}
</style>
