<script lang="ts">
	// What a token reaches: every notebook of its person, now and later, or
	// the places chosen here. value is null for all of them.
	import type { Schemas } from '../../api/client';
	import type { Place } from '../../agentPlaces';
	import { uuid } from '../../uuid';
	import PlacePicker from './PlacePicker.svelte';

	interface Props {
		/** The notebooks it may reach: its person's. */
		notebooks: Schemas['Notebook'][];
		value: Place[] | null;
		legend: string;
	}

	let { notebooks, value = $bindable(), legend }: Props = $props();
	const id = `reach-${uuid()}`;
</script>

<fieldset class="reach">
	<legend>{legend}</legend>
	<label class="choice">
		<input type="radio" name="{id}-mode" checked={value === null} onchange={() => (value = null)} />
		All your notebooks, and any you join later
	</label>
	<label class="choice">
		<input type="radio" name="{id}-mode" checked={value !== null} onchange={() => (value = [])} />
		These places only
	</label>
	{#if value !== null}
		<div class="list">
			<PlacePicker {notebooks} bind:value={() => value ?? [], (v) => (value = v)} />
		</div>
		{#if !value.length && notebooks.length}
			<p class="hint" role="status">Choose at least one.</p>
		{/if}
	{/if}
</fieldset>

<style>
	.reach {
		display: grid;
		gap: var(--space-1);
		margin: 0;
		padding: 0;
		border: none;
		font-size: var(--text-sm);
	}
	legend {
		padding: 0;
		margin-bottom: var(--space-1);
		font-size: var(--text-xs);
		font-weight: 600;
		color: var(--text-secondary);
	}
	.choice {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-height: max(var(--tap-min), 28px);
	}
	.list {
		padding-left: var(--space-5);
	}
	.hint {
		margin: 0;
	}
</style>
