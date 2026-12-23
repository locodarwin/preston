<script lang="ts">
	// What a token reaches: every library of its person, now and later, or
	// the ones chosen here. value is null for all of them.
	import { uuid } from '../../uuid';

	interface Props {
		/** The libraries it may reach: its person's. */
		libraries: { id: string; name: string }[];
		value: string[] | null;
		legend: string;
		/** Whose they are, for "All your notebooks" or "All its libraries". */
	}

	let { libraries, value = $bindable(), legend }: Props = $props();
	const id = `reach-${uuid()}`;

	const chosen = $derived(new Set(value ?? []));

	function toggle(ws: string, on: boolean) {
		value = libraries.map((w) => w.id).filter((w) => (w === ws ? on : chosen.has(w)));
	}
</script>

<fieldset class="reach">
	<legend>{legend}</legend>
	<label class="choice">
		<input type="radio" name="{id}-mode" checked={value === null} onchange={() => (value = null)} />
		All your notebooks, and any you join later
	</label>
	<label class="choice">
		<input
			type="radio"
			name="{id}-mode"
			checked={value !== null}
			onchange={() => (value = libraries.length === 1 ? [libraries[0]!.id] : [])}
		/>
		These notebooks only
	</label>
	{#if value !== null}
		<div class="list" role="group" aria-label="Notebooks it reaches">
			{#each libraries as w (w.id)}
				<label class="choice">
					<input
						type="checkbox"
						checked={chosen.has(w.id)}
						onchange={(e) => toggle(w.id, e.currentTarget.checked)}
					/>
					{w.name}
				</label>
			{:else}
				<p class="hint">You are in no notebook yet.</p>
			{/each}
		</div>
		{#if !value.length && libraries.length}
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
		display: grid;
		gap: var(--space-1);
		padding-left: var(--space-5);
	}
	.hint {
		margin: 0;
	}
</style>
