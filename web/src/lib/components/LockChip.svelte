<script lang="ts">
	// Says beside a title that only the person signed in sees what is under it.
	import Lock from '@lucide/svelte/icons/lock';

	let { label }: { label: string } = $props();
</script>

<span class="lockchip"><Lock size={12} />{label}</span>

<style>
	.lockchip {
		display: inline-flex;
		flex: none;
		align-items: center;
		gap: var(--space-1);
		padding: 2px var(--space-2);
		border-radius: var(--radius-full);
		background: var(--surface-2);
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 550;
		white-space: nowrap;
	}
</style>
