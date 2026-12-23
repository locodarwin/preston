<script lang="ts">
	// How far along a long job is, with its name.
	interface Props {
		label: string;
		/** From 0 to 1. */
		value: number;
	}
	let { label, value }: Props = $props();
	const uid = $props.id();
</script>

<div class="progress">
	<label for={uid}>{label}</label>
	<progress id={uid} max="100" value={Math.round(value * 100)}></progress>
</div>

<style>
	.progress {
		display: grid;
		gap: var(--space-2);
		font-size: var(--text-sm);
	}
	progress {
		width: 100%;
		height: 6px;
		overflow: hidden;
		appearance: none;
		border: none;
		border-radius: 3px;
		background: var(--surface-3);
	}
	progress::-webkit-progress-bar {
		background: var(--surface-3);
	}
	progress::-webkit-progress-value {
		background: var(--accent);
	}
	progress::-moz-progress-bar {
		background: var(--accent);
	}
</style>
