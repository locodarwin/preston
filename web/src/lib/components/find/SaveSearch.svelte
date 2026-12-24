<script lang="ts">
	// Asks what a search is to be called: one to save, or a saved one.
	import { goto } from '$app/navigation';
	import { untrack } from 'svelte';
	import { sameTag as sameName } from '../../tags';
	import { searchHref } from '../../notes';
	import { session } from '../../session.svelte';
	import { engine } from '../../sync/engine.svelte';
	import { changeSearch, saveSearch } from '../../sync/searches';
	import { toasts } from '../../toasts.svelte';
	import { ui } from '../../ui.svelte';
	import Button from '../Button.svelte';
	import Modal from '../files/Modal.svelte';
	import { saySearch } from './sayFilter';

	const uid = $props.id();
	const ws = untrack(() => session.notebook?.id ?? '');
	const what = untrack(() => ui.saving);
	const searches = $derived(engine.replica(ws)?.searches() ?? []);
	const old = $derived('id' in what ? searches.find((s) => s.id === what.id) : undefined);

	let name = $state(untrack(() => old?.name ?? ''));
	const wanted = $derived(name.trim());
	/** Another there is by that name, which this one would take the place of. */
	const same = $derived(
		wanted ? searches.find((s) => s !== old && sameName(s.name, wanted)) : undefined
	);
	const ready = $derived(!!wanted && !('id' in what && same));

	let field = $state<HTMLInputElement>();
	$effect(() => {
		field?.focus();
		field?.select();
	});
	function save() {
		if (!ready) return field?.focus();
		ui.close();
		if ('id' in what) return void changeSearch(ws, what.id, { name: wanted });
		const { query, filters } = what;
		const to = same;
		let id = to?.id ?? '';
		const step = engine.track(async () => {
			if (to) await changeSearch(ws, id, { name: wanted, query, filters });
			else id = await saveSearch(ws, { name: wanted, query, filters });
		});
		void step.done.then(() => {
			toasts.show(to ? `Changed "${wanted}"` : `Saved "${wanted}"`, {
				onundo: () => void step.undo()
			});
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- searchHref resolves it
			void goto(searchHref(id));
		});
	}
</script>

<Modal
	title={'id' in what ? 'Rename the saved search' : 'Save this search'}
	onclose={() => ui.overlay === 'save' && ui.close()}
	onsubmit={save}
	top
>
	<label class="field">
		<span>Name</span>
		<input
			type="text"
			autocomplete="off"
			maxlength="100"
			bind:this={field}
			bind:value={name}
			aria-describedby="{uid}-what"
		/>
	</label>
	<div id="{uid}-what" class="what" aria-live="polite">
		{#if same}
			<p>
				{'id' in what
					? `There is a "${same.name}" already.`
					: `There is a "${same.name}" already. It will look for this from now on.`}
			</p>
		{:else if !('id' in what)}
			<p>{saySearch(what, ws)}. Only you see your saved searches.</p>
		{/if}
	</div>
	{#snippet foot()}
		<Button onclick={() => ui.close()}>Cancel</Button>
		<Button type="submit" variant="primary" aria-disabled={!ready}
			>{'id' in what ? 'Rename' : 'Save'}</Button
		>
	{/snippet}
</Modal>

<style>
	.field {
		display: grid;
		gap: var(--space-1);
	}
	.field span {
		font-size: var(--text-sm);
		font-weight: 550;
	}
	input {
		width: 100%;
		min-width: 0;
		min-height: max(var(--tap-min), 34px);
		padding: 0 var(--space-3);
		border: var(--border-width) solid var(--input-border);
		border-radius: var(--radius-md);
		background: var(--input-bg);
	}
	.what {
		color: var(--text-secondary);
		font-size: var(--text-sm);
		overflow-wrap: anywhere;
	}
	.what p {
		margin: 0;
	}
</style>
