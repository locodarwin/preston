<script lang="ts">
	// A block of math, drawn from its source (docs/mathDraw.ts), which is the block's own text
	// and shows beside or under this while the cursor is in it (nodeviews.svelte.ts).
	import Pencil from '@lucide/svelte/icons/pencil';

	interface Props {
		source: string;
		/** Whether its source shows, the cursor being in it. */
		editing: boolean;
		/** Whether the document can be changed here. */
		editable: boolean;
		/** Puts the cursor in the source. */
		onedit: () => void;
	}
	let { source, editing, editable, onedit }: Props = $props();

	let mistake = $state('');
	let drawing = $state<HTMLElement>();
	$effect(() => {
		const [text, into] = [source, drawing];
		if (!into) return;
		let gone = false;
		void import('../../docs/mathDraw').then(
			({ drawMath, mathMistake }) => {
				if (gone) return;
				mistake = '';
				try {
					into.replaceChildren(...(text.trim() ? [drawMath(text, true)] : []));
				} catch (e) {
					// What was drawn last stays while a mistake is put right.
					mistake = mathMistake(e);
				}
			},
			() => (into.textContent = text)
		);
		return () => (gone = true);
	});
</script>

<div class="math-card">
	<!-- A click on it writes in it, as one in a line does; the button is for the keyboard. -->
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
	<div class="drawn" bind:this={drawing} onclick={() => editable && !editing && onedit()}></div>
	{#if !source.trim() && !editing}<p class="none">Empty math</p>{/if}
	{#if mistake}<p class="mistake" role={editing ? undefined : 'note'}>{mistake}</p>{/if}
	{#if editable && !editing}
		<button type="button" aria-label="Edit the math" title="Edit the math" onclick={onedit}
			><Pencil size={14} /></button
		>
	{/if}
</div>

<style>
	.math-card {
		position: relative;
		min-height: max(var(--tap-min), 28px);
		padding: var(--space-1) 0;
	}
	.drawn {
		overflow-x: auto;
		overflow-y: hidden;
		padding: var(--space-1) 0;
		font-size: 1.15em;
		text-align: center;
	}
	p {
		margin: 0;
		font-family: var(--font-ui);
		font-size: var(--text-sm);
		text-align: center;
	}
	.none {
		color: var(--text-muted);
	}
	.mistake {
		color: var(--danger);
	}
	button {
		position: absolute;
		top: 0;
		right: 0;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: max(var(--tap-min), 28px);
		height: max(var(--tap-min), 28px);
		border: none;
		border-radius: var(--radius-sm);
		background: var(--surface-0);
		color: var(--text-secondary);
		cursor: pointer;
		opacity: 0;
	}
	.math-card:hover button,
	button:focus-visible {
		opacity: 1;
	}
	button:hover {
		background: var(--surface-2);
		color: var(--text-primary);
	}
	@media (hover: none) {
		button {
			opacity: 1;
		}
	}
</style>
