<script lang="ts" generics="T extends string | number | null">
	// A labeled choice of one from a few.
	interface Props {
		label: string;
		value: T;
		options: { value: T; name: string }[];
		onchange?: (value: T) => void;
	}
	let { label, value = $bindable(), options, onchange }: Props = $props();
</script>

<label>
	<span>{label}</span>
	<select bind:value onchange={() => onchange?.(value)}>
		{#each options as o (o.value)}<option value={o.value}>{o.name}</option>{/each}
	</select>
</label>

<style>
	label {
		display: grid;
		align-content: start;
		gap: var(--space-1);
		min-width: 0;
	}
	span {
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 600;
	}
	select {
		width: 100%;
		min-height: max(var(--tap-min), calc(34px * var(--control-scale)));
		padding: 0 calc(var(--space-2) - 1px);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--input-radius);
		background: var(--input-bg);
		color: var(--input-text);
	}
</style>
