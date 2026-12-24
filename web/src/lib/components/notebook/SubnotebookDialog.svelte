<script lang="ts">
	// A new subnotebook: its name, its color and its icon. For one there is, the rest of its
	// details too.
	import Notebook from '@lucide/svelte/icons/notebook';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { mergeWords } from '../../mergeWords';
	import { nextColor, subnotebookColor } from '../../subnotebookColor';
	import { session } from '../../session.svelte';
	import { createSubnotebook, updateSubnotebook } from '../../sync/data';
	import { engine } from '../../sync/engine.svelte';
	import { PALETTE } from '../../theme/palette';
	import { toasts } from '../../toasts.svelte';
	import { ui } from '../../ui.svelte';
	import Button from '../Button.svelte';
	import Modal from '../files/Modal.svelte';
	import IconChoice from '../IconChoice.svelte';
	import TextInput from '../TextInput.svelte';

	/** A language tag: "en-US". */
	const LANGUAGE = '[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*';
	const uid = $props.id();
	const ws = session.notebook?.id ?? '';
	const replica = engine.replica(ws);

	// Read once, as it opens: what is typed stays whatever syncs meanwhile.
	const id = 'id' in ui.subnotebook ? ui.subnotebook.id : null;
	const had = id ? replica?.subnotebook(id) : undefined;

	let name = $state(had?.name ?? '');
	let language = $state(had?.language ?? '');
	let description = $state(had?.description ?? '');
	let color = $state(
		had
			? subnotebookColor(had.color)
			: nextColor(
					[...(replica?.subnotebooks() ?? []), ...(replica?.archivedSubnotebooks() ?? [])].map(
						(p) => p.color
					)
				)
	);
	let icon = $state(had?.icon ?? '');
	let busy = $state(false);
	const ready = $derived(!!name.trim() && !busy);

	async function save() {
		if (!ready) return;
		busy = true;
		const fields = { name: name.trim(), color, icon };
		try {
			if (had) {
				// Only what changed, so an edit made elsewhere to another field stays.
				const all = { ...fields, language: language.trim(), description: description.trim() };
				const changed = Object.fromEntries(
					Object.entries(all).filter(([k, v]) => v !== had[k as keyof typeof all])
				);
				// And what someone wrote in the same one meanwhile is in it with that.
				const now = replica?.subnotebook(had.id) ?? had;
				for (const k of ['name', 'description'] as const)
					if (k in changed) changed[k] = mergeWords(had[k], all[k], now[k]);
				if (Object.keys(changed).length) await updateSubnotebook(ws, had.id, changed);
				ui.close();
			} else {
				const made = await createSubnotebook(ws, fields);
				ui.close();
				await goto(resolve('/(app)/subnotebooks/[id]', { id: made }));
			}
		} catch (err) {
			busy = false;
			toasts.error(err instanceof Error ? err.message : 'The subnotebook could not be saved.');
		}
	}
</script>

<Modal
	title={had ? 'Subnotebook details' : 'New subnotebook'}
	wide
	onclose={() => ui.close()}
	onsubmit={() => void save()}
>
	<TextInput label="Name" bind:value={name} required maxlength={200} autocomplete="off" />
	{#if had}
		<TextInput
			label="Language for the spell check, as a code"
			bind:value={language}
			maxlength={35}
			placeholder="en-US"
			pattern={LANGUAGE}
			title="A language code, such as en-US or fr"
		/>
		<label class="select">
			<span>Description</span>
			<textarea rows="4" maxlength="10000" bind:value={description}></textarea>
		</label>
	{/if}

	<fieldset>
		<legend>Color</legend>
		<div class="swatches">
			{#each PALETTE as c (c)}
				<label class="swatch" title={c}>
					<input
						class="visually-hidden"
						type="radio"
						name="{uid}-color"
						value={c}
						bind:group={color}
						aria-label={c}
					/>
					<span style:background={`var(--palette-${c})`}></span>
				</label>
			{/each}
		</div>
	</fieldset>
	<IconChoice bind:value={icon} usual={Notebook} />

	{#snippet foot()}
		<Button onclick={() => ui.close()}>Cancel</Button>
		<Button type="submit" variant="primary" disabled={!ready}
			>{had ? 'Save' : 'Create subnotebook'}</Button
		>
	{/snippet}
</Modal>

<style>
	fieldset {
		min-width: 0;
		margin: 0;
		padding: 0;
		border: none;
	}
	legend,
	.select > span {
		padding: 0;
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-weight: 600;
	}
	.swatch input:focus-visible + span {
		box-shadow: var(--focus-ring);
	}
	.swatch {
		position: relative;
	}
	.select {
		display: grid;
		align-content: start;
		gap: var(--space-1);
	}
	textarea {
		width: 100%;
		min-height: max(var(--tap-min), calc(34px * var(--control-scale)));
		padding: 0 calc(var(--space-2) - 1px);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--input-radius);
		background: var(--input-bg);
		color: var(--input-text);
	}
	textarea {
		padding: var(--space-2) calc(var(--space-3) - 1px);
		resize: vertical;
	}
	.swatches {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
		margin-top: var(--space-1);
	}
	.swatch {
		display: grid;
		place-items: center;
	}
	.swatch span {
		width: 26px;
		height: 26px;
		border: 2px solid var(--dialog-bg);
		border-radius: 50%;
		cursor: pointer;
	}
	.swatch input:checked + span {
		outline: 2px solid var(--accent);
	}
</style>
