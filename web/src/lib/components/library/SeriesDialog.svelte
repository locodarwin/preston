<script lang="ts">
	// A new series, or the name and description of one there is.
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { session } from '../../session.svelte';
	import { createSeries, updateSeries } from '../../sync/data';
	import { engine } from '../../sync/engine.svelte';
	import { ui } from '../../ui.svelte';
	import Button from '../Button.svelte';
	import Modal from '../files/Modal.svelte';
	import TextInput from '../TextInput.svelte';

	const ws = session.library?.id ?? '';
	// Read once, as it opens: what is typed stays whatever syncs meanwhile.
	const id = 'id' in ui.series ? ui.series.id : null;
	const had = id ? engine.replica(ws)?.series(id) : undefined;
	let name = $state(had?.name ?? '');
	let description = $state(had?.description ?? '');

	async function save() {
		const fields = { name: name.trim(), description: description.trim() };
		if (!fields.name) return;
		ui.close();
		if (had) {
			if (fields.name !== had.name || fields.description !== had.description)
				await updateSeries(ws, had.id, fields);
			return;
		}
		const made = await createSeries(ws, fields.name, fields.description);
		await goto(resolve('/(app)/series/[id]', { id: made }));
	}
</script>

<Modal
	title={had ? 'Edit series' : 'New series'}
	top
	onclose={() => ui.close()}
	onsubmit={() => void save()}
>
	<TextInput label="Name" bind:value={name} required maxlength={200} />
	<label class="area">
		<span>Description (optional)</span>
		<textarea rows="3" maxlength="10000" bind:value={description}></textarea>
	</label>
	{#snippet foot()}
		<Button onclick={() => ui.close()}>Cancel</Button>
		<Button type="submit" variant="primary" disabled={!name.trim()}
			>{had ? 'Save' : 'Create series'}</Button
		>
	{/snippet}
</Modal>

<style>
	.area {
		display: grid;
		gap: var(--space-1);
	}
	.area span {
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 600;
	}
	textarea {
		padding: var(--space-2) calc(var(--space-3) - 1px);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--input-radius);
		background: var(--input-bg);
		color: var(--input-text);
		resize: vertical;
	}
</style>
