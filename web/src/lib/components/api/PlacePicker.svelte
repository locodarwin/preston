<script lang="ts">
	// The places in someone's notebooks that a token or a bot reaches: a whole notebook, or
	// some of its subnotebooks, their Unfiled there and what is the notebook's own.
	import { api, call, type Schemas } from '../../api/client';
	import {
		ALL,
		SHARED,
		UNFILED,
		has,
		same,
		subnotebook,
		toggled,
		type Part,
		type Place
	} from '../../agentPlaces';
	import { showFailure } from '../../signInAgain';
	import Button from '../Button.svelte';

	interface Props {
		notebooks: Schemas['Notebook'][];
		value: Place[];
		disabled?: boolean;
		onchange?: (value: Place[]) => void;
	}

	let { notebooks, value = $bindable(), disabled = false, onchange }: Props = $props();

	let parts = $state<Record<string, { part: Part; name: string }[]>>({});
	let opened = $state<Record<string, boolean>>({});
	const isOpen = (id: string) =>
		opened[id] ?? value.some((p) => p.notebookId === id && !same(p, ALL));

	async function load(w: Schemas['Notebook']) {
		const list: { part: Part; name: string }[] = [];
		let after: string | undefined;
		do {
			const page = await call(
				api.GET('/notebooks/{notebookId}/subnotebooks', {
					params: { path: { notebookId: w.id }, query: { limit: 200, ...(after ? { after } : {}) } }
				})
			);
			for (const s of page.items) list.push({ part: subnotebook(s.id), name: s.name });
			after = page.next ?? undefined;
		} while (after);
		list.sort((a, b) => a.name.localeCompare(b.name));
		if (w.role !== 'guest') list.push({ part: SHARED, name: 'Templates and Notebook Files' });
		parts[w.id] = [{ part: UNFILED, name: 'Unfiled' }, ...list];
	}

	$effect(() => {
		for (const w of notebooks)
			if (isOpen(w.id) && !parts[w.id]) load(w).catch((err) => showFailure(err));
	});

	function toggle(notebookId: string, part: Part, on: boolean) {
		value = toggled(value, notebookId, part, on);
		onchange?.(value);
	}
</script>

<ul class="notebooks">
	{#each notebooks as w (w.id)}
		{@const whole = has(value, w.id, ALL)}
		<li>
			<div class="head">
				<label class="choice">
					<input
						type="checkbox"
						checked={whole}
						{disabled}
						onchange={(e) => toggle(w.id, ALL, e.currentTarget.checked)}
					/>
					<span
						>{w.name}{#if whole}<span class="sub">all of it, and subnotebooks made later</span
							>{/if}</span
					>
				</label>
				{#if !whole}
					<Button
						size="sm"
						aria-expanded={isOpen(w.id)}
						aria-label={`Places in ${w.name}`}
						onclick={() => (opened[w.id] = !isOpen(w.id))}
						>{isOpen(w.id) ? 'Hide places' : 'Places'}</Button
					>
				{/if}
			</div>
			{#if !whole && isOpen(w.id)}
				<div class="places" role="group" aria-label={`Places in ${w.name}`}>
					{#each parts[w.id] ?? [] as p (p.part.subnotebookId ?? p.part.place)}
						<label class="choice">
							<input
								type="checkbox"
								checked={has(value, w.id, p.part)}
								{disabled}
								onchange={(e) => toggle(w.id, p.part, e.currentTarget.checked)}
							/>
							{p.name}
						</label>
					{/each}
				</div>
			{/if}
		</li>
	{:else}
		<li class="hint">You are in no notebook yet.</li>
	{/each}
</ul>

<style>
	.notebooks {
		display: grid;
		gap: var(--space-1);
		margin: 0;
		padding: 0;
		list-style: none;
		font-size: var(--text-sm);
	}
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
	}
	.choice {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-width: 0;
		min-height: max(var(--tap-min), 28px);
		overflow-wrap: anywhere;
	}
	.sub {
		margin-left: var(--space-2);
		font-size: var(--text-xs);
		color: var(--text-secondary);
	}
	.places {
		display: grid;
		padding-left: var(--space-5);
	}
	.hint {
		margin: 0;
	}
</style>
