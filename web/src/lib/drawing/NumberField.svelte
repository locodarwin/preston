<script lang="ts">
	// A number that can be typed, or stepped with the arrow keys: a place, a size, an angle.
	interface Props {
		label: string;
		value: number;
		/** What is written after it. */
		unit?: string;
		min?: number;
		max?: number;
		disabled?: boolean;
		onset: (value: number) => void;
	}
	let {
		label,
		value,
		unit = '',
		min = -Infinity,
		max = Infinity,
		disabled,
		onset
	}: Props = $props();
	const shown = $derived(`${Math.round(value * 10) / 10 + 0}${unit}`);
	let typed = $state<string | null>(null);

	function set(text: string) {
		typed = null;
		const n = Number(text.replace(unit, '').replace(',', '.').trim());
		if (!text.trim() || !Number.isFinite(n)) return;
		const next = Math.min(max, Math.max(min, n));
		if (next !== Math.round(value * 10) / 10) onset(next);
	}
	function onkeydown(e: KeyboardEvent & { currentTarget: HTMLInputElement }) {
		if (e.key === 'Enter') set(e.currentTarget.value);
		else if (e.key === 'Escape' && typed !== null) {
			e.preventDefault();
			e.stopPropagation();
			typed = null;
		} else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
			e.preventDefault();
			const by = (e.shiftKey ? 10 : 1) * (e.key === 'ArrowUp' ? 1 : -1);
			const n = Number.parseFloat(e.currentTarget.value.replace(',', '.'));
			set(String((Number.isFinite(n) ? n : value) + by));
		}
	}
</script>

<label>
	<span>{label}</span>
	<input
		type="text"
		inputmode="decimal"
		autocomplete="off"
		{disabled}
		value={typed ?? shown}
		oninput={(e) => (typed = e.currentTarget.value)}
		onfocus={(e) => e.currentTarget.select()}
		onblur={() => typed !== null && set(typed)}
		{onkeydown}
	/>
</label>

<style>
	label {
		display: grid;
		gap: 2px;
		min-width: 0;
		color: var(--text-secondary);
		font-size: var(--text-xs);
	}
	input {
		width: 100%;
		min-width: 0;
		height: max(var(--tap-min), 28px);
		padding: 0 calc(var(--space-2) - 1px);
		border: var(--border-width) solid var(--border-control);
		border-radius: var(--input-radius);
		background: var(--input-bg);
		color: var(--text-primary);
		font-size: var(--text-xs);
		font-variant-numeric: tabular-nums;
	}
	input:disabled {
		opacity: 0.5;
	}
</style>
