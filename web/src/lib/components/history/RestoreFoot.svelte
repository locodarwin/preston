<script lang="ts">
	// The button that puts back what is chosen in the history: under the list,
	// or on a phone under what is chosen, which has the screen then.
	import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
	import type { Draft } from '../../drafts';
	import type { BookHistory } from './history.svelte';

	let { history, onrestore }: { history: BookHistory; onrestore: (draft: Draft) => void } =
		$props();
	const uid = $props.id();
	const chosen = $derived(history.view?.kind === 'version' || history.view?.kind === 'scene');
	const picked = $derived(
		history.tab === 'drafts' && history.mayMake
			? history.drafts.find((d) => d.id === history.draft)
			: undefined
	);
	const why = $derived(picked ? history.whyNot(picked) : '');
</script>

{#if history.mayWrite && (picked || (history.tab === 'scene' && chosen))}
	<footer>
		{#if picked}
			<button
				type="button"
				disabled={history.busy || !!why}
				aria-describedby={why ? `${uid}-why` : undefined}
				onclick={() => onrestore(picked)}><RotateCcw size={16} />Restore the book…</button
			>
			{#if why}
				<p id="{uid}-why">{why}</p>
			{/if}
		{:else}
			<button
				type="button"
				disabled={history.busy || history.compared !== history.view}
				onclick={() => void history.restoreChosen()}
				><RotateCcw size={16} />{history.view?.kind === 'scene'
					? `Restore this ${history.kindName}`
					: 'Restore this version'}</button
			>
		{/if}
	</footer>
{/if}

<style>
	footer {
		flex: none;
		padding: var(--space-3);
		padding-bottom: calc(var(--space-3) + env(safe-area-inset-bottom));
	}
	button {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: var(--space-2);
		width: 100%;
		min-height: max(var(--tap-min), 34px);
		border: none;
		border-radius: var(--button-radius);
		background: var(--button-primary-bg);
		color: var(--button-primary-text);
		font-size: var(--text-sm);
		font-weight: 550;
		cursor: pointer;
	}
	button:hover:not(:disabled) {
		background: var(--button-primary-hover);
	}
	button:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
	p {
		margin: var(--space-2) 0 0;
		color: var(--text-secondary);
		font-size: var(--text-xs);
		text-align: center;
	}
</style>
