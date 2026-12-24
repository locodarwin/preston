<script lang="ts">
	// While a voice note is recorded: how long it is, of how long it may be, and the two ways
	// to end it.
	import Square from '@lucide/svelte/icons/square';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { recording } from '../../recording/now.svelte';
	import { clockOf, MOST_MINUTES } from '../../recording/sound';
	import Button from '../Button.svelte';

	let { onstop, ondiscard }: { onstop: () => void; ondiscard: () => void } = $props();
	const seconds = $derived(recording.now?.seconds ?? 0);
</script>

<div class="voice" role="group" aria-label="Recording a voice note">
	<span class="dot" aria-hidden="true"></span>
	<span class="time" role="timer">{clockOf(seconds)}</span>
	<span class="most">of {MOST_MINUTES} minutes</span>
	<Button variant="primary" size="sm" onclick={onstop}><Square size={12} />Stop</Button>
	<Button size="sm" onclick={ondiscard}><Trash2 size={13} />Throw away</Button>
</div>

<style>
	.voice {
		position: sticky;
		z-index: 2;
		bottom: var(--space-3);
		display: flex;
		align-items: center;
		gap: var(--space-2);
		width: fit-content;
		max-width: 100%;
		margin: var(--space-2) 0;
		padding: var(--space-2) var(--space-3);
		border: var(--border-width) solid var(--border);
		border-radius: var(--radius-md);
		background: var(--surface-1);
		box-shadow: var(--shadow-md);
		font-family: var(--font-ui);
		font-size: var(--text-sm);
	}
	.dot {
		flex: none;
		width: 9px;
		height: 9px;
		border-radius: 50%;
		background: var(--danger);
	}
	.time {
		min-width: 4ch;
		font-variant-numeric: tabular-nums;
		font-weight: 600;
	}
	.most {
		margin-right: auto;
		color: var(--text-secondary);
		font-size: var(--text-xs);
		white-space: nowrap;
	}
	@media (prefers-reduced-motion: no-preference) {
		.dot {
			animation: recording 1.6s ease-in-out infinite;
		}
	}
	@keyframes recording {
		50% {
			opacity: 0.3;
		}
	}
</style>
