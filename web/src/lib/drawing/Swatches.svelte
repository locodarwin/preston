<script lang="ts">
	// Colors to pick from: the theme's, none where that makes sense, and any other.
	import Pipette from '@lucide/svelte/icons/pipette';
	import { isHex } from './model';
	import { FIRST } from './svg/color';

	interface Choice {
		/** What it sets: undefined for the standard one. */
		value: string | undefined;
		name: string;
		/** As CSS. */
		color: string;
	}
	interface Props {
		legend: string;
		choices: Choice[];
		/** The one there is now, or 'mixed'. */
		value: string | undefined;
		/** Lines are shown as a line, and fills full. */
		line?: boolean;
		/** What the choice of none is called, if there is one. */
		none?: string;
		/** Names the button for any other color. */
		other: string;
		onset: (value: string | undefined, name: string) => void;
		/** While a color is being chosen. */
		onshow: (value: string) => void;
	}
	let { legend, choices, value, line = false, none, other, onset, onshow }: Props = $props();
	const own = $derived(isHex(value) ? value.slice(0, 7) : null);
</script>

<fieldset>
	<legend>{legend}</legend>
	<div class="swatches">
		{#each choices as c (c.value ?? '')}
			<button
				type="button"
				class="swatch"
				class:line
				class:on={value === c.value}
				aria-pressed={value === c.value}
				aria-label={c.name}
				title={c.name}
				onclick={() => onset(c.value, c.name)}
				style:background={line ? undefined : c.color}
				style:color={line ? c.color : undefined}
			></button>
		{/each}
		{#if none}
			<button
				type="button"
				class="swatch none"
				class:on={value === 'none'}
				aria-pressed={value === 'none'}
				aria-label={none}
				title={none}
				onclick={() => onset('none', none)}
			></button>
		{/if}
		<label class="swatch any" class:on={!!own} title={other} style:background={own}>
			{#if !own}<Pipette size={14} aria-hidden="true" />{/if}
			<input
				type="color"
				aria-label={other}
				value={own ?? FIRST}
				oninput={(e) => onshow(e.currentTarget.value)}
				onchange={(e) => onset(e.currentTarget.value, `Color ${e.currentTarget.value}`)}
			/>
		</label>
	</div>
</fieldset>

<style>
	fieldset {
		margin: 0 0 var(--space-3);
		padding: 0;
		border: 0;
	}
	legend {
		margin-bottom: var(--space-1);
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 600;
	}
	.swatches {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1);
	}
	.swatch {
		position: relative;
		display: inline-grid;
		place-items: center;
		width: max(var(--tap-min), 26px);
		height: max(var(--tap-min), 26px);
		padding: 0;
		border: var(--border-width) solid var(--border-control);
		border-radius: var(--radius-sm);
		color: var(--text-secondary);
		cursor: pointer;
	}
	.swatch.line {
		background: linear-gradient(
			135deg,
			transparent 42%,
			currentColor 42%,
			currentColor 58%,
			transparent 58%
		);
	}
	.swatch.none {
		background: linear-gradient(
			135deg,
			transparent 46%,
			var(--danger) 46%,
			var(--danger) 54%,
			transparent 54%
		);
	}
	.swatch.on {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
	}
	.any input {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		margin: 0;
		padding: 0;
		border: 0;
		opacity: 0;
		cursor: pointer;
	}
	.any:focus-within {
		outline: 2px solid var(--focus-ring-color);
		outline-offset: 1px;
	}
</style>
